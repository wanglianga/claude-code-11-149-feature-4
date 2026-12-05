#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
栅格导出物的**外部独立复算程序**（仅用 Python 标准库，Fraction 精确有理数）。

用法：
    python3 scripts/recompute-raster.py [raster-output 目录]
    npm run raster:recompute            （默认 raster-output）

它不读取 src/core 的任何 TS 实现，而是：
  1. 读 source.geometry.json（ProjectDoc，Rat 以 {__rat_rational__,n,d} 落盘），
     用 Fraction 独立重建区域环与域矩形；
  2. 按 raster-spec.json 的有理矩形与 W/H，自行用 Sutherland-Hodgman 精确裁剪
     计算每个像素与每个区的交面积/分数，OUTSIDE 取像素减域交集；
  3. 与 raster-coverage.json 的稀疏分数逐项比对，核查每像素总和精确为 1、
     赢家（最大分数；并列按 categories.order，OUTSIDE 最后）与半入混色；
  4. 解码 color.png / category.png（自带 PNG 解码与反滤波）逐像素核对；
  5. 对 cancel-boundary 的 partial 核查行边界与 claimable=false 且无 confirmation；
     对 oversized-budget/rejection.json 核查预算拒绝；
  6. 校验 raster-confirmation.json 中记录的产物 sha256。

任一不一致退出码 1，并写 <out>/recompute-report.json。
"""
import json
import os
import sys
import zlib
import struct
import hashlib
from fractions import Fraction

RAT_MARKER = '__rat_rational__'
OUTSIDE_ID = 'OUTSIDE'
FAIL_LIMIT_DETAIL = 12


# ---------------------------------------------------------------- 基础 IO

def rat_object_hook(obj):
    if isinstance(obj, dict) and obj.get(RAT_MARKER) is True:
        return Fraction(int(obj['n']), int(obj['d']))
    return obj


def load_json(path, rat_markers=False):
    with open(path, 'r', encoding='utf-8') as f:
        text = f.read()
    if rat_markers:
        return json.loads(text, object_hook=rat_object_hook)
    return json.loads(text)


def frac(j):
    """产物 JSON 里的 {n,d} -> Fraction。"""
    return Fraction(int(j['n']), int(j['d']))


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


# ---------------------------------------------------------------- 独立几何

def dedupe(poly):
    out = []
    for p in poly:
        if not out or p[0] != out[-1][0] or p[1] != out[-1][1]:
            out.append(p)
    while len(out) > 1 and out[0] == out[-1]:
        out.pop()
    return out


def clip_polygon_area(ring, x0, y0, x1, y1):
    """Sutherland-Hodgman 把 CCW 环裁到闭矩形，返回鞋带面积绝对值（Fraction）。"""
    poly = dedupe([(Fraction(p[0]), Fraction(p[1])) for p in ring])

    def clip_y_ge(poly, line):
        out = []
        n = len(poly)
        for i in range(n):
            s, e = poly[i], poly[(i + 1) % n]
            s_in, e_in = s[1] >= line, e[1] >= line
            if e_in:
                if not s_in:
                    t = (line - s[1]) / (e[1] - s[1])
                    out.append((s[0] + t * (e[0] - s[0]), line))
                out.append(e)
            elif s_in:
                t = (line - s[1]) / (e[1] - s[1])
                out.append((s[0] + t * (e[0] - s[0]), line))
        return dedupe(out)

    def clip_x_le(poly, line):
        out = []
        n = len(poly)
        for i in range(n):
            s, e = poly[i], poly[(i + 1) % n]
            s_in, e_in = s[0] <= line, e[0] <= line
            if e_in:
                if not s_in:
                    t = (line - s[0]) / (e[0] - s[0])
                    out.append((line, s[1] + t * (e[1] - s[1])))
                out.append(e)
            elif s_in:
                t = (line - s[0]) / (e[0] - s[0])
                out.append((line, s[1] + t * (e[1] - s[1])))
        return dedupe(out)

    def clip_y_le(poly, line):
        out = []
        n = len(poly)
        for i in range(n):
            s, e = poly[i], poly[(i + 1) % n]
            s_in, e_in = s[1] <= line, e[1] <= line
            if e_in:
                if not s_in:
                    t = (line - s[1]) / (e[1] - s[1])
                    out.append((s[0] + t * (e[0] - s[0]), line))
                out.append(e)
            elif s_in:
                t = (line - s[1]) / (e[1] - s[1])
                out.append((s[0] + t * (e[0] - s[0]), line))
        return dedupe(out)

    def clip_x_ge(poly, line):
        out = []
        n = len(poly)
        for i in range(n):
            s, e = poly[i], poly[(i + 1) % n]
            s_in, e_in = s[0] >= line, e[0] >= line
            if e_in:
                if not s_in:
                    t = (line - s[0]) / (e[0] - s[0])
                    out.append((line, s[1] + t * (e[1] - s[1])))
                out.append(e)
            elif s_in:
                t = (line - s[0]) / (e[0] - s[0])
                out.append((line, s[1] + t * (e[1] - s[1])))
        return dedupe(out)

    for fn, line in (
        (clip_y_ge, y0), (clip_x_le, x1), (clip_y_le, y1), (clip_x_ge, x0),
    ):
        poly = fn(poly, line)
        if len(poly) < 3:
            return Fraction(0)
    twice = Fraction(0)
    for i in range(len(poly)):
        a, b = poly[i], poly[(i + 1) % len(poly)]
        twice += a[0] * b[1] - a[1] * b[0]
    return abs(twice) / 2


def half_up_nonneg(x):
    """非负 Fraction 的四舍五入（半入）：floor(x + 1/2)。"""
    return (2 * x.numerator + x.denominator) // (2 * x.denominator)


# ---------------------------------------------------------------- PNG 解码

PNG_SIG = b'\x89PNG\r\n\x1a\n'


def decode_png(path):
    data = open(path, 'rb').read()
    if data[:8] != PNG_SIG:
        raise ValueError(f'不是 PNG: {path}')
    pos = 8
    width = height = bitdepth = colortype = None
    idat = b''
    while pos + 8 <= len(data):
        length = struct.unpack('>I', data[pos:pos + 4])[0]
        ctype = data[pos + 4:pos + 8]
        cdata = data[pos + 8:pos + 8 + length]
        if ctype == b'IHDR':
            width, height, bitdepth, colortype, _comp, _filt, _inter = struct.unpack('>IIBBBBB', cdata)
        elif ctype == b'IDAT':
            idat += cdata
        elif ctype == b'IEND':
            break
        pos += 12 + length
    if bitdepth != 8:
        raise ValueError(f'仅支持 8-bit PNG，得到 {bitdepth}')
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[colortype]
    raw = zlib.decompress(idat)
    stride = width * channels
    bpp = channels
    out_rows = []
    prev = bytearray(stride)
    p = 0
    for _y in range(height):
        ftype = raw[p]
        p += 1
        line = bytearray(raw[p:p + stride])
        p += stride
        if ftype == 1:  # Sub
            for i in range(stride):
                left = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + left) & 0xFF
        elif ftype == 2:  # Up
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif ftype == 3:  # Average
            for i in range(stride):
                left = line[i - bpp] if i >= bpp else 0
                line[i] = (line[i] + (left + prev[i]) // 2) & 0xFF
        elif ftype == 4:  # Paeth
            for i in range(stride):
                left = line[i - bpp] if i >= bpp else 0
                up = prev[i]
                ul = prev[i - bpp] if i >= bpp else 0
                pred = left + up - ul
                pa, pb, pc = abs(pred - left), abs(pred - up), abs(pred - ul)
                if pa <= pb and pa <= pc:
                    pr = left
                elif pb <= pc:
                    pr = up
                else:
                    pr = ul
                line[i] = (line[i] + pr) & 0xFF
        elif ftype != 0:
            raise ValueError(f'未知 PNG 过滤器 {ftype}')
        out_rows.append(bytes(line))
        prev = line
    return width, height, channels, b''.join(out_rows)


# ---------------------------------------------------------------- 单运行复算

def recompute_run(run_dir):
    failures = []
    spec = load_json(os.path.join(run_dir, 'raster-spec.json'))
    cov_path = os.path.join(run_dir, 'raster-coverage.json')
    partial_cov_path = os.path.join(run_dir, 'raster-coverage.partial.json')
    is_partial = os.path.exists(partial_cov_path) and not os.path.exists(cov_path)
    cov = load_json(partial_cov_path if is_partial else cov_path)
    doc = load_json(os.path.join(run_dir, 'source.geometry.json'), rat_markers=True)

    cats = cov['categories']
    cat_by_index = {c['index']: c for c in cats}
    order_by_index = {c['index']: c['order'] for c in cats}
    rgb_by_index = {c['index']: tuple(c['rgb']) for c in cats}
    outside_index = next(c['index'] for c in cats if c['id'] == OUTSIDE_ID)

    r = spec['rect']
    rx0, ry0 = frac(r['minX']), frac(r['minY'])
    rx1, ry1 = frac(r['maxX']), frac(r['maxY'])
    W, H = int(spec['width']), int(spec['height'])
    cw, ch = (rx1 - rx0) / W, (ry1 - ry0) / H
    cell_area = cw * ch
    if frac(cov['pixelArea']) != cell_area:
        failures.append(f"pixelArea 不一致: 产物 {cov['pixelArea']} vs 复算 {cell_area}")

    dom = doc['domain']
    dx0, dy0 = dom['minX'], dom['minY']
    dx1, dy1 = dom['maxX'], dom['maxY']
    vertices = doc['vertices']
    region_rings = []
    for reg in doc['regions']:
        ring = [(vertices[vid]['x'], vertices[vid]['y']) for vid in reg['ring']]
        bbox = (
            min(p[0] for p in ring), max(p[0] for p in ring),
            min(p[1] for p in ring), max(p[1] for p in ring),
        )
        region_rings.append((reg['id'], ring, bbox))

    cells = cov['cells']
    expected_cell_count = cov['completedRows'] * W if cov.get('partial') else W * H
    if len(cells) != expected_cell_count:
        failures.append(f"像素记录数 {len(cells)} != 期望 {expected_cell_count}")

    sum_bad = win_bad = color_bad = entry_bad = png_bad = 0
    color_png = os.path.join(run_dir, 'color.png')
    category_png = os.path.join(run_dir, 'category.png')
    png_color = decode_png(color_png) if os.path.exists(color_png) else None
    png_cat = decode_png(category_png) if os.path.exists(category_png) else None
    if png_color and (png_color[0] != W or png_color[1] != H):
        failures.append(f"color.png 尺寸 {png_color[0]}x{png_color[1]} != {W}x{H}")
    if png_cat and (png_cat[0] != W or png_cat[1] != H):
        failures.append(f"category.png 尺寸 {png_cat[0]}x{png_cat[1]} != {W}x{H}")

    for cell in cells:
        i = int(cell['i'])
        col = i % W
        row = i // W
        if cov.get('partial') and row >= cov['completedRows']:
            failures.append(f"partial 中出现越界行 cell i={i} row={row}")
            continue
        x0 = rx0 + col * cw
        x1 = rx0 + (col + 1) * cw
        y_top = ry1 - row * ch
        y_bot = ry1 - (row + 1) * ch

        expected = {}  # cat index -> (area, fraction)
        for _rid, ring, bbox in region_rings:
            bx0, bx1, by0, by1 = bbox
            if bx1 < x0 or bx0 > x1 or by1 < y_bot or by0 > y_top:
                continue  # 包围盒候选预筛（仅优化；命中后仍精确裁剪）
            area = clip_polygon_area(ring, x0, y_bot, x1, y_top)
            if area > 0:
                # 区域在 categories 中的下标按 id 映射
                ci = next(c['index'] for c in cats if c['id'] == _rid)
                expected[ci] = (area, area / cell_area)

        ix0, ix1 = max(dx0, x0), min(dx1, x1)
        iy0, iy1 = max(dy0, y_bot), min(dy1, y_top)
        dom_area = max(Fraction(0), ix1 - ix0) * max(Fraction(0), iy1 - iy0) if ix1 > ix0 and iy1 > iy0 else Fraction(0)
        out_area = cell_area - dom_area
        if out_area > 0:
            expected[outside_index] = (out_area, out_area / cell_area)

        # 比对稀疏条目
        actual = {}
        for e in cell['f']:
            ci = int(e['c'])
            actual[ci] = (frac(e['a']), frac(e['q']))
            if frac(e['q']) != frac(e['a']) / cell_area:
                entry_bad += 1
                if len(failures) < FAIL_LIMIT_DETAIL:
                    failures.append(f"cell {i} cat {ci}: q != a/pixelArea")
        if set(actual.keys()) != set(expected.keys()):
            entry_bad += 1
            if len(failures) < FAIL_LIMIT_DETAIL:
                missing = set(expected) - set(actual)
                extra = set(actual) - set(expected)
                failures.append(f"cell {i}: 类别集合不一致 missing={missing} extra={extra}")
        else:
            for ci, (ea, eq) in expected.items():
                aa, aq = actual[ci]
                if aa != ea or aq != eq:
                    entry_bad += 1
                    if len(failures) < FAIL_LIMIT_DETAIL:
                        failures.append(
                            f"cell {i} cat {cat_by_index[ci]['id']}: 产物 a={aa} q={aq} 复算 a={ea} q={eq}")

        total_q = sum((q for _a, q in actual.values()), Fraction(0))
        if total_q != 1:
            sum_bad += 1
            if len(failures) < FAIL_LIMIT_DETAIL:
                failures.append(f"cell {i}: 分数和={total_q} != 1")

        # 赢家
        want_w = None
        want_f = None
        want_order = None
        for ci, (_a, q) in expected.items():
            order = order_by_index[ci]
            if want_f is None or q > want_f or (q == want_f and order < want_order):
                want_w, want_f, want_order = ci, q, order
        if want_w != int(cell['w']):
            win_bad += 1
            if len(failures) < FAIL_LIMIT_DETAIL:
                failures.append(f"cell {i}: 赢家产物 {cell['w']} 复算 {want_w}")

        # 混色
        ch_rgb = [Fraction(0), Fraction(0), Fraction(0)]
        for ci, (_a, q) in expected.items():
            rgb = rgb_by_index[ci]
            for k in range(3):
                ch_rgb[k] += Fraction(rgb[k]) * q
        want_color = [half_up_nonneg(v) for v in ch_rgb]
        if want_color != list(cell['c']):
            color_bad += 1
            if len(failures) < FAIL_LIMIT_DETAIL:
                failures.append(f"cell {i}: 颜色产物 {cell['c']} 复算 {want_color}")

        # PNG 像素（decode_png 返回 (width, height, channels, 行主序像素字节)）
        if png_color:
            px = (row * png_color[0] + col) * png_color[2]
            got = tuple(png_color[3][px:px + 3])
            if got != tuple(cell['c']):
                png_bad += 1
                if len(failures) < FAIL_LIMIT_DETAIL:
                    failures.append(f"color.png pixel ({col},{row})={got} != JSON {tuple(cell['c'])}")
        if png_cat and want_w is not None:
            px = (row * png_cat[0] + col) * png_cat[2]
            got = tuple(png_cat[3][px:px + 3])
            want_cat_rgb = rgb_by_index[want_w]
            if got != want_cat_rgb:
                png_bad += 1
                if len(failures) < FAIL_LIMIT_DETAIL:
                    failures.append(f"category.png pixel ({col},{row})={got} != 赢家色 {want_cat_rgb}")

    # confirmation / partial / 哈希
    confirmation_path = os.path.join(run_dir, 'raster-confirmation.json')
    partial_path = os.path.join(run_dir, 'raster-partial.json')
    if is_partial or os.path.exists(partial_path):
        partial = load_json(partial_path)
        if partial.get('claimable') is not False:
            failures.append('partial 文件 claimable 必须为 false')
        if os.path.exists(confirmation_path):
            failures.append('取消运行目录不得存在 raster-confirmation.json（未完成不能领取）')
        boundary = partial.get('boundary', {})
        if boundary.get('completedRows') != cov.get('completedRows') or boundary.get('nextRow') != cov.get('completedRows'):
            failures.append('partial 行边界与覆盖文件 completedRows 不一致')
        kind = 'cancelled-partial'
    elif os.path.exists(confirmation_path):
        conf = load_json(confirmation_path)
        if conf.get('status') != 'complete':
            failures.append(f"confirmation status={conf.get('status')}")
        for name, expected_hash in (conf.get('fileSha256') or {}).items():
            p = os.path.join(run_dir, name)
            if not os.path.exists(p):
                failures.append(f"confirmation 记录的文件不存在: {name}")
            elif sha256_file(p) != expected_hash:
                failures.append(f"sha256 不匹配: {name}")
        kind = 'complete'
    else:
        failures.append('目录缺少 raster-confirmation.json 或 raster-partial.json')
        kind = 'unknown'

    ok = not failures and sum_bad == 0 and win_bad == 0 and color_bad == 0 and entry_bad == 0 and png_bad == 0
    return {
        'dir': os.path.basename(run_dir.rstrip(os.sep)),
        'kind': kind,
        'ok': ok,
        'cellsChecked': len(cells),
        'failures': failures[:FAIL_LIMIT_DETAIL],
        'failureCount': len(failures) + sum_bad + win_bad + color_bad + entry_bad + png_bad,
        'counts': {'sum': sum_bad, 'winner': win_bad, 'color': color_bad, 'entries': entry_bad, 'png': png_bad},
    }


def recompute_rejection(dir_path):
    rej = os.path.join(dir_path, 'rejection.json')
    if not os.path.exists(rej):
        return None
    rec = load_json(rej)
    ok = rec.get('resolution', {}).get('ok') is False and rec['resolution'].get('code') == 'budget-exceeded'
    return {'dir': os.path.basename(dir_path.rstrip(os.sep)), 'kind': 'rejected', 'ok': ok,
            'cellsChecked': 0, 'failures': [] if ok else ['超大预算拒绝记录不正确'],
            'failureCount': 0 if ok else 1, 'counts': {}}


def main(argv):
    out_dir = argv[1] if len(argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'raster-output')
    out_dir = os.path.abspath(out_dir)
    if not os.path.isdir(out_dir):
        print(f'找不到导出目录: {out_dir}（先运行 npm run raster:export）')
        return 2
    report_runs = []
    for name in sorted(os.listdir(out_dir)):
        run_dir = os.path.join(out_dir, name)
        if not os.path.isdir(run_dir):
            continue
        if os.path.exists(os.path.join(run_dir, 'raster-spec.json')) and (
            os.path.exists(os.path.join(run_dir, 'raster-coverage.json'))
            or os.path.exists(os.path.join(run_dir, 'raster-coverage.partial.json'))
        ):
            print(f'复算 {name} …', flush=True)
            report_runs.append(recompute_run(run_dir))
        elif os.path.exists(os.path.join(run_dir, 'rejection.json')):
            print(f'核查拒绝记录 {name} …', flush=True)
            r = recompute_rejection(run_dir)
            if r:
                report_runs.append(r)

    total_fail = sum(r['failureCount'] for r in report_runs)
    report = {'program': 'scripts/recompute-raster.py', 'outDir': out_dir,
              'runs': report_runs, 'allOk': total_fail == 0}
    with open(os.path.join(out_dir, 'recompute-report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    print('\n------------------------------------------------------------')
    for r in report_runs:
        print(f"{'PASS' if r['ok'] else 'FAIL'}  {r['dir']} [{r['kind']}] cells={r['cellsChecked']} "
              f"counts={r['counts']}")
        for msg in r['failures'][:8]:
            print(f'       {msg}')
    print(f'\n外部复算 {len(report_runs)} 个作业；失败计数 {total_fail}')
    print('RECOMPUTE_RESULT: ALL_PASS' if total_fail == 0 else 'RECOMPUTE_RESULT: HAS_FAILURES')
    return 0 if total_fail == 0 else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv))
