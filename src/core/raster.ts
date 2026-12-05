/**
 * 分区面积栅格化（精确有理）。
 *
 * 输入：唯一事实来源 ProjectDoc（CCW 有向环恰好铺满有理域矩形）+
 *      用户指定的有理输出矩形与正整数宽高 W/H。
 * 输出：每个像素对应世界中的半开小矩形 [x0,x1)×[yBottom,yTop)（输出第 0 行在顶部），
 *      用精确 Rat 多边形裁剪计算它与每个区域的**精确交面积**，除以像素面积得到稀疏覆盖分数；
 *      域矩形之外的部分独立归 OUTSIDE（绝不补给最近区）。
 *
 * 不变量（每个像素逐条核验）：
 *   Σ_区 area(P_r ∩ cell) + area(domainᶜ ∩ cell) == cellArea（精确 Rat 相等），
 *   因而 Σ 覆盖分数（含 OUTSIDE）== 1。
 *
 * 路线（题目允许的第一种）：逐像素挑选包围盒候选区域后做精确裁剪；
 * 不维护长期边事件条带，拖拽改源后整版重建即可，单像素检查走同一裁剪函数。
 * 凹区裁剪可能产生多片，片段全部保留并合计面积；绝不用包围盒当交集。
 * 所有面积/分数/混色通道均为 bigint 有理数；number 只出现在最终 RGB 与显示。
 */
import { Rat, R, type Ratish } from './rat';
import { pt, ptEq, signedArea, type Pt } from './geom';
import { ringPoints } from './topology';
import type { ProjectDoc, Region } from './model';

export const OUTSIDE_CATEGORY_ID = 'OUTSIDE';
/** OUTSIDE 的预览色（写入规格/覆盖 JSON，外部复算用同一 RGB 还原混色）。 */
export const OUTSIDE_COLOR = '#f3f5f9';

/** 默认像素预算：W*H 不得超过它（可在规格中调高，但不得超过硬上限）。 */
export const DEFAULT_RASTER_BUDGET = 1_000_000;
export const HARD_RASTER_BUDGET = 8_000_000;
export const RASTER_DIM_MAX = 200_000;

export interface RasterRect {
  minX: Rat;
  minY: Rat;
  maxX: Rat;
  maxY: Rat;
}

export interface RasterSpecInput {
  minX: Ratish;
  minY: Ratish;
  maxX: Ratish;
  maxY: Ratish;
  /** 输出列数（正整数） */
  width: number;
  /** 输出行数（正整数；row 0 对应世界矩形顶部） */
  height: number;
  /** 像素总数预算，默认 DEFAULT_RASTER_BUDGET，硬上限 HARD_RASTER_BUDGET */
  maxPixels?: number;
  /** 可选标签（样例名/运行说明），不参与几何 */
  label?: string;
}

export interface ResolvedRasterSpec {
  rect: RasterRect;
  width: number;
  height: number;
  maxPixels: number;
  label?: string;
  /** 单像素世界宽/高（Rat） */
  cellW: Rat;
  cellH: Rat;
  pixelArea: Rat;
  pixelCount: number;
}

export type SpecResolution =
  | { ok: true; spec: ResolvedRasterSpec }
  | { ok: false; code: string; message: string };

/** 解析并校验栅格规格：有理矩形严格正向、宽高为正整数、像素预算 guard。 */
export function resolveRasterSpec(input: RasterSpecInput): SpecResolution {
  let rect: RasterRect;
  try {
    rect = {
      minX: Rat.of(input.minX),
      minY: Rat.of(input.minY),
      maxX: Rat.of(input.maxX),
      maxY: Rat.of(input.maxY),
    };
  } catch (err) {
    return { ok: false, code: 'bad-rational', message: `输出矩形坐标不是合法有理数：${(err as Error).message}` };
  }
  if (rect.minX.greaterEqual(rect.maxX) || rect.minY.greaterEqual(rect.maxY)) {
    return { ok: false, code: 'bad-rect', message: '输出矩形必须满足 minX < maxX 且 minY < maxY（有理精确比较）' };
  }
  const { width: W, height: H } = input;
  if (!Number.isSafeInteger(W) || !Number.isSafeInteger(H) || W <= 0 || H <= 0) {
    return { ok: false, code: 'bad-dimensions', message: `宽高必须是正整数，收到 width=${String(W)} height=${String(H)}` };
  }
  if (W > RASTER_DIM_MAX || H > RASTER_DIM_MAX) {
    return { ok: false, code: 'dimension-too-large', message: `单边像素数超过硬上限 ${RASTER_DIM_MAX}（收到 ${W}×${H}）` };
  }
  const pixelCount = W * H; // SafeInteger 范围内，且有 dim 上限保护
  const maxPixels = input.maxPixels ?? DEFAULT_RASTER_BUDGET;
  if (!Number.isSafeInteger(maxPixels) || maxPixels <= 0) {
    return { ok: false, code: 'bad-budget', message: `像素预算必须是正整数，收到 ${String(input.maxPixels)}` };
  }
  if (maxPixels > HARD_RASTER_BUDGET) {
    return {
      ok: false,
      code: 'budget-too-large',
      message: `像素预算 ${maxPixels} 超过硬上限 ${HARD_RASTER_BUDGET}，拒绝超大输出（避免 OOM/长任务）`,
    };
  }
  if (pixelCount > maxPixels) {
    return {
      ok: false,
      code: 'budget-exceeded',
      message: `输出 ${W}×${H}=${pixelCount} 像素超过预算 ${maxPixels}；请减小宽高或显式调高 maxPixels（≤ ${HARD_RASTER_BUDGET}）`,
    };
  }
  const cellW = rect.maxX.sub(rect.minX).div(R(W));
  const cellH = rect.maxY.sub(rect.minY).div(R(H));
  return {
    ok: true,
    spec: { rect, width: W, height: H, maxPixels, label: input.label, cellW, cellH, pixelArea: cellW.mul(cellH), pixelCount },
  };
}

/**
 * 第 (col,rowTopDown) 个像素对应的世界小矩形（y0=下边，y1=上边）。
 * 几何裁剪按闭矩形处理；半开约定只影响落在边界上的零测集，面积完全一致。
 */
export interface CellBox {
  col: number;
  row: number;
  x0: Rat;
  y0: Rat; // bottom
  x1: Rat;
  y1: Rat; // top
  width: Rat;
  height: Rat;
  area: Rat;
}

export function pixelCellBox(spec: ResolvedRasterSpec, col: number, row: number): CellBox {
  const { rect, cellW, cellH, width: W, height: H } = spec;
  if (col < 0 || col >= W || row < 0 || row >= H) {
    throw new Error(`像素坐标越界: col=${col} row=${row}（网格 ${W}×${H}，row 0=顶部）`);
  }
  const x0 = rect.minX.add(cellW.mul(R(col)));
  const x1 = rect.minX.add(cellW.mul(R(col + 1)));
  // row 0 贴输出矩形顶部
  const y1 = rect.maxY.sub(cellH.mul(R(row)));
  const y0 = rect.maxY.sub(cellH.mul(R(row + 1)));
  return { col, row, x0, y0, x1, y1, width: cellW, height: cellH, area: cellW.mul(cellH) };
}

/** 域矩形与像素矩形的精确交集面积（轴对齐矩形，直接有理数区间求交）。 */
export function domainCellOverlapArea(domain: RasterRect, cell: CellBox): Rat {
  const ix0 = domain.minX.max(cell.x0);
  const ix1 = domain.maxX.min(cell.x1);
  const iy0 = domain.minY.max(cell.y0);
  const iy1 = domain.maxY.min(cell.y1);
  if (ix0.greaterEqual(ix1) || iy0.greaterEqual(iy1)) return Rat.ZERO;
  return ix1.sub(ix0).mul(iy1.sub(iy0));
}

/* ------------------------------------------------------------------ */
/* 精确多边形 × 矩形裁剪（Sutherland–Hodgman，全程 Rat，无 epsilon）     */
/* ------------------------------------------------------------------ */

interface ClipCounters {
  /** 每条输入边对每个裁剪半平面的求值次数（实际边测试） */
  planeTests: number;
  /** 精确计算出的跨线交点数 */
  crossings: number;
}

function dedupeRing(poly: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || !ptEq(last, p)) out.push(p);
  }
  while (out.length > 1 && ptEq(out[0], out[out.length - 1])) out.pop();
  return out;
}

/** 线段 a→b 与水平/垂直裁剪线（坐标 line）的精确交点；调用方保证跨线。 */
function intersectLine(a: Pt, b: Pt, axis: 'x' | 'y', line: Rat): Pt {
  if (axis === 'y') {
    // y = line：t = (line - a.y)/(b.y - a.y)
    const dy = b.y.sub(a.y);
    const t = line.sub(a.y).div(dy);
    return { x: a.x.add(b.x.sub(a.x).mul(t)), y: line };
  }
  const dx = b.x.sub(a.x);
  const t = line.sub(a.x).div(dx);
  return { x: line, y: a.y.add(b.y.sub(a.y).mul(t)) };
}

interface HalfPlane {
  inside: (p: Pt, cell: CellBox) => boolean;
  intersect: (a: Pt, b: Pt, cell: CellBox) => Pt;
}

/**
 * 依次按像素矩形四条边的内侧半平面裁剪。
 * 顺序对应 CCW 矩形 BL→BR→TR→TL 的四条有向边左侧：
 *   底边 y≥y0；右边 x≤x1；顶边 y≤y1；左边 x≥x0。
 */
const CLIP_PLANES: Array<{ axis: 'x' | 'y'; kind: 'ge' | 'le'; bound: (c: CellBox) => Rat }> = [
  { axis: 'y', kind: 'ge', bound: (c) => c.y0 },
  { axis: 'x', kind: 'le', bound: (c) => c.x1 },
  { axis: 'y', kind: 'le', bound: (c) => c.y1 },
  { axis: 'x', kind: 'ge', bound: (c) => c.x0 },
];

function clipOnce(poly: Pt[], plane: HalfPlane, cell: CellBox, stats: ClipCounters): Pt[] {
  if (poly.length === 0) return poly;
  const out: Pt[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const s = poly[i];
    const e = poly[(i + 1) % n];
    const sIn = plane.inside(s, cell);
    const eIn = plane.inside(e, cell);
    stats.planeTests += 1;
    if (eIn) {
      if (!sIn) {
        out.push(plane.intersect(s, e, cell));
        stats.crossings += 1;
      }
      out.push(e);
    } else if (sIn) {
      out.push(plane.intersect(s, e, cell));
      stats.crossings += 1;
    }
  }
  return dedupeRing(out);
}

/** Sutherland–Hodgman 裁剪结果（可能是带像素边闭合桥的弱简单环；面积仍精确）。 */
export interface ClippedRing {
  /** 裁剪后顶点序列（Cyclic，可能含沿像素边的桥接段） */
  ring: Pt[];
  /** 鞋带面积绝对值（精确；凹区多片的合计面积） */
  area: Rat;
  stats: ClipCounters;
}

export function clipPolygonToCell(ring: Pt[], cell: CellBox): ClippedRing {
  const stats: ClipCounters = { planeTests: 0, crossings: 0 };
  let poly = dedupeRing(ring.map((p) => ({ x: p.x, y: p.y })));
  for (const cp of CLIP_PLANES) {
    const line = cp.bound(cell);
    const plane: HalfPlane = {
      inside: (p) => (cp.kind === 'ge' ? (cp.axis === 'y' ? p.y.greaterEqual(line) : p.x.greaterEqual(line))
        : cp.axis === 'y' ? p.y.lessEqual(line) : p.x.lessEqual(line)),
      intersect: (a, b) => intersectLine(a, b, cp.axis, line),
    };
    poly = clipOnce(poly, plane, cell, stats);
    if (poly.length === 0) break;
  }
  const area = poly.length >= 3 ? signedArea(poly).abs() : Rat.ZERO;
  return { ring: poly, area, stats };
}

/* ------------------------------------------------------------------ */
/* 交片重建：把 S-H 弱环拆成若干 CCW 片段多边形（供像素检查器展示）      */
/* ------------------------------------------------------------------ */

export interface Fragment {
  /** 片段多边形顶点（CCW，有理精确；SVG 显示时才转 number） */
  points: Pt[];
  /** 该片段精确面积 */
  area: Rat;
}

/** 点在像素 CCW 周长上的参数（沿 BL→BR→TR→TL，世界单位长度；BL 归一为 0）。 */
function perimeterParam(p: Pt, cell: CellBox): Rat | null {
  const w = cell.x1.sub(cell.x0);
  const h = cell.y1.sub(cell.y0);
  // 底边 y=y0, x∈[x0,x1]
  if (p.y.equals(cell.y0) && p.x.greaterEqual(cell.x0) && p.x.lessEqual(cell.x1)) return p.x.sub(cell.x0);
  // 右边 x=x1, y∈[y0,y1]
  if (p.x.equals(cell.x1) && p.y.greaterEqual(cell.y0) && p.y.lessEqual(cell.y1)) return w.add(p.y.sub(cell.y0));
  // 顶边 y=y1, x∈[x0,x1]（沿 x1→x0）
  if (p.y.equals(cell.y1) && p.x.greaterEqual(cell.x0) && p.x.lessEqual(cell.x1)) return w.add(h).add(cell.x1.sub(p.x));
  // 左边 x=x0, y∈[y0,y1]（沿 y1→y0）；BL 点归一到周长 0
  if (p.x.equals(cell.x0) && p.y.greaterEqual(cell.y0) && p.y.lessEqual(cell.y1)) {
    const t = w.add(h).add(w).add(cell.y1.sub(p.y));
    return t.greaterEqual(w.add(h).add(w).add(h)) ? Rat.ZERO : t;
  }
  return null;
}

/** 边是否完全落在像素的某条边上（区域边与像素边共线重合也算）。 */
function edgeOnCellSide(a: Pt, b: Pt, cell: CellBox): boolean {
  const onBottom = a.y.equals(cell.y0) && b.y.equals(cell.y0);
  const onTop = a.y.equals(cell.y1) && b.y.equals(cell.y1);
  const onRight = a.x.equals(cell.x1) && b.x.equals(cell.x1);
  const onLeft = a.x.equals(cell.x0) && b.x.equals(cell.x0);
  return onBottom || onTop || onRight || onLeft;
}

/** 像素 CCW 周长的四个角点及其规范参数（BL=0，BR=w，TR=w+h，TL=2w+h；周长 P=2w+2h）。 */
function perimeterCorners(cell: CellBox): Array<{ t: Rat; p: Pt }> {
  const w = cell.x1.sub(cell.x0);
  const h = cell.y1.sub(cell.y0);
  return [
    { t: Rat.ZERO, p: pt(cell.x0, cell.y0) }, // BL
    { t: w, p: pt(cell.x1, cell.y0) }, // BR
    { t: w.add(h), p: pt(cell.x1, cell.y1) }, // TR
    { t: w.add(h).add(w), p: pt(cell.x0, cell.y1) }, // TL
  ];
}

/**
 * 沿像素周长 CCW（参数递增）从 b 走到 a 的弧，含端点与途经角点。
 * 参数空间按周长 P 展开处理绕回；途经角点按展开参数排序，保证弧的几何顺序正确。
 */
function ccwPerimeterArc(b: Pt, a: Pt, cell: CellBox): Pt[] {
  const w = cell.x1.sub(cell.x0);
  const h = cell.y1.sub(cell.y0);
  const P = w.mul(R(2)).add(h.mul(R(2)));
  const corners = perimeterCorners(cell);
  const tb = perimeterParam(b, cell) ?? Rat.ZERO;
  const ta = perimeterParam(a, cell) ?? Rat.ZERO;
  const end = ta.greaterThan(tb) ? ta : ta.add(P);
  const events: Array<{ t: Rat; p: Pt }> = [];
  for (const c of corners) {
    // 每个角的规范参数 t∈[0,P)；同时考察 t 与 t+P 两个展开位置（BL 的 0/P 同点）
    for (const tc of [c.t, c.t.add(P)]) {
      if (tc.greaterThan(tb) && tc.lessThan(end)) events.push({ t: tc, p: c.p });
    }
  }
  events.sort((x, y) => x.t.cmp(y.t));
  return dedupeRing([b, ...events.map((e) => e.p), a]);
}

/**
 * 用一条「区域边链」（游走方向 A→…→B，来自 CCW 裁剪环）与像素周长弧闭合出片段。
 * 区域环为 CCW、S-H 裁剪保持方向，因此链的内侧（区域一侧）在行进方向左侧；
 * 像素内部也在像素 CCW 周长弧的左侧——故唯一正确闭合是从链端 B 沿像素周长
 * **CCW 递增弧**回到链首 A（不靠面积大小/符号猜弧，避免凹区双臂时选错补弧）。
 */
function fragmentFromChain(chain: Pt[], cell: CellBox): Fragment | null {
  if (chain.length < 2) return null;
  const a = chain[0];
  const b = chain[chain.length - 1];
  let loop: Pt[];
  if (ptEq(a, b)) {
    loop = dedupeRing(chain);
  } else {
    const arc = ccwPerimeterArc(b, a, cell);
    loop = dedupeRing([...chain, ...arc.slice(1)]);
  }
  if (loop.length < 3) return null;
  const sa = signedArea(loop);
  if (sa.isZero()) return null;
  if (sa.sign() < 0) loop = [...loop].reverse();
  return { points: loop, area: signedArea(loop).abs() };
}

/** 仅统计裁剪结果中的交片数（整版运行热路径用，不构造片段多边形）。 */
export function countFragments(clipped: ClippedRing, cell: CellBox): number {
  const ring = clipped.ring;
  const m = ring.length;
  if (m < 3) return 0;
  const arcEdge = new Array<boolean>(m).fill(false);
  for (let i = 0; i < m; i++) arcEdge[i] = edgeOnCellSide(ring[i], ring[(i + 1) % m], cell);
  if (arcEdge.every(Boolean) || arcEdge.every((v) => !v)) return 1;
  let count = 0;
  let inChain = false;
  for (let i = 0; i < m; i++) {
    if (!arcEdge[i]) {
      if (!inChain) {
        count += 1;
        inChain = true;
      }
    } else {
      inChain = false;
    }
  }
  return count;
}

/**
 * 把裁剪弱环重建为交片列表。
 * 规则：去掉完全沿像素边的弧段后，剩余的“区域边链”各自用像素周长弧闭合；
 * 同一原区域在同一像素内的多片（凹区/双臂）由此成为多个 Fragment，身份仍是同一 regionId。
 */
export function reconstructFragments(clipped: ClippedRing, cell: CellBox): Fragment[] {
  const ring = clipped.ring;
  const m = ring.length;
  if (m < 3) return [];
  const arcEdge = new Array<boolean>(m).fill(false);
  for (let i = 0; i < m; i++) {
    arcEdge[i] = edgeOnCellSide(ring[i], ring[(i + 1) % m], cell);
  }
  // 全部边都沿像素边：交集即整个像素矩形（区域包含整格或裁剪退化）
  if (arcEdge.every(Boolean)) {
    const rect = [pt(cell.x0, cell.y0), pt(cell.x1, cell.y0), pt(cell.x1, cell.y1), pt(cell.x0, cell.y1)];
    return [{ points: rect, area: cell.area }];
  }
  // 没有任何像素边弧：裁剪环本身就是完整片段（区域完全在格内）
  if (arcEdge.every((v) => !v)) {
    const area = signedArea(ring).abs();
    return area.isZero() ? [] : [{ points: ring, area }];
  }
  // 从一条弧边之后开始扫描，把连续非弧边组成链
  let start = 0;
  for (let i = 0; i < m; i++) {
    if (arcEdge[i]) {
      start = (i + 1) % m;
      break;
    }
  }
  const fragments: Fragment[] = [];
  let chain: Pt[] | null = null;
  const flush = () => {
    if (chain && chain.length >= 2) {
      const f = fragmentFromChain(chain, cell);
      if (f) fragments.push(f);
    }
    chain = null;
  };
  for (let k = 0; k < m; k++) {
    const idx = (start + k) % m;
    const edgeIsArc = arcEdge[idx];
    if (!edgeIsArc) {
      if (!chain) chain = [ring[idx]];
      chain.push(ring[(idx + 1) % m]);
    } else {
      flush();
    }
  }
  flush();
  return fragments;
}

/** 单像素 × 单区域的完整精确裁剪（面积 + 交片 + 计数），供运行与像素检查器共用。 */
export interface RegionCellIntersection {
  regionId: string;
  area: Rat;
  fragments: Fragment[];
  stats: ClipCounters;
}

export function intersectRegionCell(region: Region, doc: ProjectDoc, cell: CellBox): RegionCellIntersection {
  const ring = ringPoints(region.ring, doc.vertices);
  const clipped = clipPolygonToCell(ring, cell);
  const fragments = reconstructFragments(clipped, cell);
  // 以裁剪鞋带面积为权威面积；片段面积之和应与之精确相等（测试与产物校验会核对）。
  return { regionId: region.id, area: clipped.area, fragments, stats: clipped.stats };
}

/* ------------------------------------------------------------------ */
/* 类别、混色、赢家                                                      */
/* ------------------------------------------------------------------ */

export interface RasterCategory {
  id: string;
  name: string;
  color: string; // #rrggbb
  rgb: [number, number, number];
  /** 稳定区域号：doc.regions 数组序；OUTSIDE 恒为最后 */
  order: number;
  outside: boolean;
}

export function parseHexColor(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new Error(`非法 RGB 颜色: ${hex}`);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToHex(rgb: [number, number, number]): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(rgb[0])}${h(rgb[1])}${h(rgb[2])}`;
}

/** 精确有理值的四舍五入（非负，半入：floor(x+1/2)），返回整数。 */
export function roundRatHalfUp(r: Rat): number {
  // r = n/d >= 0；floor((2n+d)/(2d))
  const num = r.n * 2n + r.d;
  const den = r.d * 2n;
  return Number(num / den); // BigInt 除法为向下取整；结果在 0..255 量级
}

/** 由精确覆盖分数按各类 RGB 加权求和后逐通道四舍五入。 */
export function mixPixelColor(
  categories: RasterCategory[],
  fractions: ReadonlyMap<string, Rat>,
): [number, number, number] {
  const channels: Rat[] = [Rat.ZERO, Rat.ZERO, Rat.ZERO];
  for (const cat of categories) {
    const f = fractions.get(cat.id);
    if (!f || f.isZero()) continue;
    channels[0] = channels[0].add(R(cat.rgb[0]).mul(f));
    channels[1] = channels[1].add(R(cat.rgb[1]).mul(f));
    channels[2] = channels[2].add(R(cat.rgb[2]).mul(f));
  }
  return [roundRatHalfUp(channels[0]), roundRatHalfUp(channels[1]), roundRatHalfUp(channels[2])];
}

/**
 * 赢家类别：覆盖分数最大者；完全并列时按稳定区域号 order 升序，OUTSIDE 永远最后。
 * 分数为精确 Rat，并列判定无容差。
 */
export function chooseWinner(
  categories: RasterCategory[],
  fractions: ReadonlyMap<string, Rat>,
): string {
  let winnerId: string = OUTSIDE_CATEGORY_ID;
  let winnerF: Rat | null = null;
  let winnerOrder = Number.MAX_SAFE_INTEGER;
  for (const cat of categories) {
    const f = fractions.get(cat.id) ?? Rat.ZERO;
    if (f.isZero()) continue;
    if (
      winnerF === null ||
      f.greaterThan(winnerF) ||
      (f.equals(winnerF) && cat.order < winnerOrder)
    ) {
      winnerId = cat.id;
      winnerF = f;
      winnerOrder = cat.order;
    }
  }
  return winnerId;
}

/** 由工程构造类别表（区域按 doc.regions 稳定序，OUTSIDE 追加在最后）。 */
export function buildCategories(doc: ProjectDoc, outsideColor: string = OUTSIDE_COLOR): RasterCategory[] {
  const cats: RasterCategory[] = doc.regions.map((r, i) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    rgb: parseHexColor(r.color),
    order: i,
    outside: false,
  }));
  cats.push({
    id: OUTSIDE_CATEGORY_ID,
    name: '域外 OUTSIDE',
    color: outsideColor,
    rgb: parseHexColor(outsideColor),
    order: Number.MAX_SAFE_INTEGER,
    outside: true,
  });
  return cats;
}

/* ------------------------------------------------------------------ */
/* 整版运行（逐像素候选裁剪 + 进度 + 取消 + 统计）                        */
/* ------------------------------------------------------------------ */

export interface CoverageEntry {
  categoryId: string;
  /** 精确交面积（世界单位²） */
  area: Rat;
  /** area / pixelArea（精确分数） */
  fraction: Rat;
}

export interface RasterCell {
  index: number;
  col: number;
  row: number;
  box: CellBox;
  /** 仅非零类别，按类别 order 排序 */
  entries: CoverageEntry[];
  /** 类别 id -> 分数（便于混色/赢家） */
  fractions: Map<string, Rat>;
  winnerId: string;
  color: [number, number, number];
  /** 本像素裁剪计数（调试/审计） */
  edgePlaneTests: number;
  crossings: number;
  fragments: number;
  candidateRegions: number;
}

export interface RasterRunStats {
  width: number;
  height: number;
  pixels: number;
  regionCount: number;
  /** 首次构造：源环边总数（候选几何索引一次性构建） */
  sourceEdgeCount: number;
  /** 首次构造耗时 ms（构建类别/包围盒索引） */
  buildMs: number;
  candidateRegionTests: number;
  edgePlaneTests: number;
  crossings: number;
  fragments: number;
  /** 驻留量：稀疏覆盖记录条数（运行结果中长期驻留的覆盖关系） */
  coverageEntries: number;
  maxEntriesPerCell: number;
  /** 每像素分数和 != 1 的像素数（必须为 0） */
  sumMismatches: number;
  /** Σ区域交面积 != 域-像素交集面积 的像素数（必须为 0） */
  domainMismatches: number;
  completedRows: number;
  cancelled: boolean;
  elapsedMs: number;
}

export interface RasterRunResult {
  status: 'complete' | 'cancelled';
  spec: ResolvedRasterSpec;
  categories: RasterCategory[];
  /** 仅含已完成行的像素（取消时为前 completedRows 行） */
  cells: RasterCell[];
  stats: RasterRunStats;
  sourceDocId: string;
  sourceRevision: number;
  outsideColor: string;
}

export interface RasterRunOptions {
  signal?: { cancelled: boolean };
  onProgress?: (completedRows: number, totalRows: number) => void;
  /** 每多少行让出一次事件循环（UI 保持响应/可取消）；默认 4 */
  yieldEveryRows?: number;
  /** 注入当前时间戳函数（测试可固定）；默认 performance/Date */
  nowMs?: () => number;
}

export class RasterSpecError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RasterSpecError';
    this.code = code;
  }
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * 执行整版面积栅格化。纯计算 + 可选异步让出；结果绑定调用方传入的 doc 快照，
 * 运行期间源文档即使变化也不影响本运行（不拼接不同版像素）。
 */
export async function rasterizeDoc(
  doc: ProjectDoc,
  input: RasterSpecInput | ResolvedRasterSpec,
  options: RasterRunOptions = {},
): Promise<RasterRunResult> {
  const resolved: ResolvedRasterSpec =
    'cellW' in input ? input : (() => {
      const r = resolveRasterSpec(input);
      if (!r.ok) throw new RasterSpecError(r.code, r.message);
      return r.spec;
    })();

  const nowMs = options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const t0 = nowMs();

  // —— 首次构造：类别表 + 每区精确包围盒候选索引（一次构建，整版复用） ——
  const categories = buildCategories(doc);
  const regionGeoms = doc.regions.map((region) => {
    const pts = ringPoints(region.ring, doc.vertices);
    let minX = pts[0].x, maxX = pts[0].x, minY = pts[0].y, maxY = pts[0].y;
    for (const p of pts) {
      minX = minX.min(p.x); maxX = maxX.max(p.x);
      minY = minY.min(p.y); maxY = maxY.max(p.y);
    }
    return { region, pts, bbox: { minX, maxX, minY, maxY }, edgeCount: pts.length };
  });
  const sourceEdgeCount = regionGeoms.reduce((s, g) => s + g.edgeCount, 0);
  const buildMs = nowMs() - t0;

  const { width: W, height: H } = resolved;
  const cells: RasterCell[] = [];
  const stats: RasterRunStats = {
    width: W, height: H, pixels: W * H, regionCount: doc.regions.length,
    sourceEdgeCount, buildMs,
    candidateRegionTests: 0, edgePlaneTests: 0, crossings: 0, fragments: 0,
    coverageEntries: 0, maxEntriesPerCell: 0, sumMismatches: 0, domainMismatches: 0,
    completedRows: 0, cancelled: false, elapsedMs: 0,
  };

  const signal = options.signal;
  const yieldEvery = options.yieldEveryRows ?? 4;
  let cancelled = false;

  for (let row = 0; row < H; row++) {
    if (signal?.cancelled) { cancelled = true; break; }
    for (let col = 0; col < W; col++) {
      const box = pixelCellBox(resolved, col, row);
      const cellArea = box.area;
      const fractions = new Map<string, Rat>();
      const entries: CoverageEntry[] = [];
      let cellPlaneTests = 0;
      let cellCrossings = 0;
      let cellFragments = 0;
      let candidates = 0;
      let regionAreaSum = Rat.ZERO;

      for (const g of regionGeoms) {
        // 候选预筛：区域精确包围盒与像素矩形不相交则跳过（包围盒只用于候选，不用于面积）
        const b = g.bbox;
        const bboxHits =
          b.minX.lessEqual(box.x1) && b.maxX.greaterEqual(box.x0) &&
          b.minY.lessEqual(box.y1) && b.maxY.greaterEqual(box.y0);
        if (!bboxHits) continue;
        candidates += 1;
        stats.candidateRegionTests += 1;

        const clipped = clipPolygonToCell(g.pts, box);
        cellPlaneTests += clipped.stats.planeTests;
        cellCrossings += clipped.stats.crossings;
        const fragCount = countFragments(clipped, box);
        cellFragments += fragCount;
        stats.fragments += fragCount;
        if (clipped.area.isZero()) continue;

        regionAreaSum = regionAreaSum.add(clipped.area);
        const fraction = clipped.area.div(cellArea);
        fractions.set(g.region.id, fraction);
        entries.push({ categoryId: g.region.id, area: clipped.area, fraction });
      }

      // OUTSIDE = 像素中不在域矩形内的部分（独立轴对齐精确求交，不补给最近区）
      const domainOverlap = domainCellOverlapArea(doc.domain, box);
      const outsideArea = cellArea.sub(domainOverlap);
      if (!outsideArea.isZero()) {
        fractions.set(OUTSIDE_CATEGORY_ID, outsideArea.div(cellArea));
        entries.push({ categoryId: OUTSIDE_CATEGORY_ID, area: outsideArea, fraction: outsideArea.div(cellArea) });
      }

      // 校验 1：Σ区域交面积 == 域∩像素面积
      if (!regionAreaSum.equals(domainOverlap)) stats.domainMismatches += 1;
      // 校验 2：所有类别分数之和（含 OUTSIDE）精确为 1
      let sum = Rat.ZERO;
      for (const e of entries) sum = sum.add(e.fraction);
      if (!sum.equals(Rat.ONE)) stats.sumMismatches += 1;

      entries.sort((a, b2) => {
        const oa = categories.find((c) => c.id === a.categoryId)!.order;
        const ob = categories.find((c) => c.id === b2.categoryId)!.order;
        return oa - ob;
      });
      const color = mixPixelColor(categories, fractions);
      const winnerId = chooseWinner(categories, fractions);
      const index = row * W + col;
      cells.push({
        index, col, row, box, entries, fractions, winnerId, color,
        edgePlaneTests: cellPlaneTests, crossings: cellCrossings,
        fragments: cellFragments, candidateRegions: candidates,
      });
      stats.edgePlaneTests += cellPlaneTests;
      stats.crossings += cellCrossings;
      stats.coverageEntries += entries.length;
      if (entries.length > stats.maxEntriesPerCell) stats.maxEntriesPerCell = entries.length;
    }
    stats.completedRows = row + 1;
    options.onProgress?.(stats.completedRows, H);
    if ((row + 1) % yieldEvery === 0) await yieldToEventLoop();
    if (signal?.cancelled) { cancelled = true; break; }
  }

  stats.cancelled = cancelled;
  stats.elapsedMs = nowMs() - t0;
  return {
    status: cancelled ? 'cancelled' : 'complete',
    spec: resolved,
    categories,
    cells,
    stats,
    sourceDocId: doc.id,
    sourceRevision: doc.revision,
    outsideColor: OUTSIDE_COLOR,
  };
}

/** 像素检查器：对已完成的单个像素重算各区交片与精确分数（不依赖整版结果的缓存）。 */
export interface PixelInspection {
  col: number;
  row: number;
  box: CellBox;
  pixelArea: Rat;
  domainOverlapArea: Rat;
  outsideArea: Rat;
  outsideFraction: Rat;
  regions: Array<{
    regionId: string;
    regionName: string;
    color: string;
    area: Rat;
    fraction: Rat;
    fragments: Fragment[];
  }>;
  sumFraction: Rat;
  winnerId: string;
  color: [number, number, number];
}

export function inspectPixelCell(
  doc: ProjectDoc,
  spec: ResolvedRasterSpec,
  col: number,
  row: number,
): PixelInspection {
  const box = pixelCellBox(spec, col, row);
  const categories = buildCategories(doc);
  const fractions = new Map<string, Rat>();
  const regions = doc.regions.map((region) => {
    const hit = intersectRegionCell(region, doc, box);
    const fraction = hit.area.div(box.area);
    if (!hit.area.isZero()) fractions.set(region.id, fraction);
    return {
      regionId: region.id,
      regionName: region.name,
      color: region.color,
      area: hit.area,
      fraction,
      fragments: hit.fragments,
    };
  });
  const domainOverlap = domainCellOverlapArea(doc.domain, box);
  const outsideArea = box.area.sub(domainOverlap);
  const outsideFraction = outsideArea.div(box.area);
  if (!outsideArea.isZero()) fractions.set(OUTSIDE_CATEGORY_ID, outsideFraction);
  const sumFraction: Rat = regions.reduce((s, r) => s.add(r.fraction), Rat.ZERO).add(outsideFraction);
  return {
    col, row, box, pixelArea: box.area, domainOverlapArea: domainOverlap,
    outsideArea, outsideFraction, regions, sumFraction,
    winnerId: chooseWinner(categories, fractions),
    color: mixPixelColor(categories, fractions),
  };
}
