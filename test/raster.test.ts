import { describe, it, expect } from 'vitest';
import { Rat, R } from '../src/core/rat';
import { signedArea } from '../src/core/geom';
import { ringPoints } from '../src/core/topology';
import {
  rasterizeDoc,
  resolveRasterSpec,
  inspectPixelCell,
  chooseWinner,
  mixPixelColor,
} from '../src/core/raster';
import {
  diagonalScenario,
  sliverScenario,
  concaveUScenario,
  outsideScenario,
  collinearScenario,
  OVERSIZED_SPEC,
  CANCEL_DEMO_SPEC,
} from '../src/core/raster-scenarios';
import {
  buildCompleteArtifacts,
  buildPartialArtifacts,
  verifyCoverageArtifact,
  serializeArtifact,
} from '../src/core/raster-artifacts';
import { RasterController } from '../src/store/raster';

describe('栅格 D1：x+y=1 单位方域规定样例', () => {
  it('1×1 输出两区精确各 1/2，并列按稳定区域号 R-SW 胜，混色半入为 [128,0,128]', async () => {
    const sc = diagonalScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[0], { yieldEveryRows: 100 });
    expect(res.status).toBe('complete');
    expect(res.stats.sumMismatches).toBe(0);
    expect(res.stats.domainMismatches).toBe(0);
    const cell = res.cells[0];
    const sw = cell.entries.find((e) => e.categoryId === 'R-SW')!;
    const ne = cell.entries.find((e) => e.categoryId === 'R-NE')!;
    expect(sw.fraction.equals(R(1, 2))).toBe(true);
    expect(ne.fraction.equals(R(1, 2))).toBe(true);
    expect(cell.winnerId).toBe('R-SW'); // 完全并列：order 0 < 1
    expect(cell.color).toEqual([128, 0, 128]); // 127.5 四舍五入
  });

  it('2×2 输出：左下/右上两角整区，左上/右下两格各 1/2，赢家与颜色均来自分数', async () => {
    const sc = diagonalScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[1], { yieldEveryRows: 100 });
    const byI = new Map(res.cells.map((c) => [c.index, c]));
    const f = (i: number, id: string) =>
      byI.get(i)!.entries.find((e) => e.categoryId === id)?.fraction ?? Rat.ZERO;
    // row 0 = 顶部：i0 左上(切)、i1 右上(NE 整)；row1：i2 左下(SW 整)、i3 右下(切)
    expect(f(0, 'R-SW').equals(R(1, 2))).toBe(true);
    expect(f(0, 'R-NE').equals(R(1, 2))).toBe(true);
    expect(byI.get(0)!.winnerId).toBe('R-SW');
    expect(byI.get(0)!.color).toEqual([128, 0, 128]);
    expect(f(1, 'R-NE').equals(R(1))).toBe(true);
    expect(f(1, 'R-SW').isZero()).toBe(true);
    expect(byI.get(1)!.winnerId).toBe('R-NE');
    expect(byI.get(1)!.color).toEqual([0, 0, 255]);
    expect(f(2, 'R-SW').equals(R(1))).toBe(true);
    expect(byI.get(2)!.winnerId).toBe('R-SW');
    expect(byI.get(2)!.color).toEqual([255, 0, 0]);
    expect(f(3, 'R-SW').equals(R(1, 2))).toBe(true);
    expect(f(3, 'R-NE').equals(R(1, 2))).toBe(true);
    expect(byI.get(3)!.winnerId).toBe('R-SW');
    expect(byI.get(3)!.color).toEqual([128, 0, 128]);
    // 每像素总和精确为 1
    for (const c of res.cells) {
      const sum = c.entries.reduce((s, e) => s.add(e.fraction), Rat.ZERO);
      expect(sum.equals(Rat.ONE)).toBe(true);
    }
  });
});

describe('栅格 D2：x=1/1000 极窄条在低/高分辨率下均保非零面积覆盖', () => {
  it('64×64：64 个首列像素各得 8/125，窄条面积合计精确 1/1000', async () => {
    const sc = sliverScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs.find((s) => s.width === 64)!, { yieldEveryRows: 64 });
    const cells = res.cells.filter((c) => c.entries.some((e) => e.categoryId === 'R-SLIVER'));
    expect(cells).toHaveLength(64);
    expect(cells.every((c) => c.col === 0)).toBe(true);
    expect(cells[0].entries.find((e) => e.categoryId === 'R-SLIVER')!.fraction.equals(R(8, 125))).toBe(true);
    const total = res.cells.reduce(
      (s, c) => s.add(c.entries.find((e) => e.categoryId === 'R-SLIVER')?.area ?? Rat.ZERO),
      Rat.ZERO,
    );
    expect(total.equals(R(1, 1000))).toBe(true);
  });

  it('512×512：512 个首列像素各得 64/125，仍非零（中心采样会漏）', async () => {
    const sc = sliverScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs.find((s) => s.width === 512)!, { yieldEveryRows: 64 });
    const cells = res.cells.filter((c) => c.entries.some((e) => e.categoryId === 'R-SLIVER'));
    expect(cells).toHaveLength(512);
    expect(cells[0].entries.find((e) => e.categoryId === 'R-SLIVER')!.fraction.equals(R(64, 125))).toBe(true);
    const total = res.cells.reduce(
      (s, c) => s.add(c.entries.find((e) => e.categoryId === 'R-SLIVER')?.area ?? Rat.ZERO),
      Rat.ZERO,
    );
    expect(total.equals(R(1, 1000))).toBe(true);
    expect(res.stats.sumMismatches).toBe(0);
  }, 60000);
});

describe('栅格 D3/D4/D5：凹区多片、负坐标域外、共线边守恒', () => {
  it('凹 U 区 1×2 顶部像素裁出两片各 3/20，合计 3/10，身份不重复', () => {
    const sc = concaveUScenario();
    const spec = resolveRasterSpec(sc.specs[0]);
    expect(spec.ok).toBe(true);
    if (!spec.ok) throw new Error(spec.message);
    const insp = inspectPixelCell(sc.doc, spec.spec, 0, 0);
    const u = insp.regions.find((r) => r.regionId === 'R-U')!;
    expect(u.fragments).toHaveLength(2);
    expect(u.fragments.every((f) => f.area.equals(R(3, 20)))).toBe(true);
    expect(u.fragments.reduce((s, f) => s.add(f.area), Rat.ZERO).equals(R(3, 10))).toBe(true);
    expect(u.fraction.equals(R(3, 5))).toBe(true);
    expect(insp.sumFraction.equals(Rat.ONE)).toBe(true);
    // 片段顶点均为精确有理点
    for (const f of u.fragments) for (const p of f.points) expect(p.x).toBeInstanceOf(Rat);
  });

  it('负世界坐标 [-1/2,1/2]² 单像素：R-SW=1/4、OUTSIDE=3/4 且 OUTSIDE 胜出', async () => {
    const sc = outsideScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[0], { yieldEveryRows: 10 });
    const cell = res.cells[0];
    expect(cell.entries.find((e) => e.categoryId === 'R-SW')!.fraction.equals(R(1, 4))).toBe(true);
    expect(cell.entries.find((e) => e.categoryId === 'OUTSIDE')!.fraction.equals(R(3, 4))).toBe(true);
    expect(cell.winnerId).toBe('OUTSIDE');
    expect(cell.color).toEqual([246, 184, 187]);
  });

  it('共线连续边地图在域对齐栅格下各区面积合计精确等于源环面积', async () => {
    const sc = collinearScenario();
    for (const input of sc.specs) {
      const res = await rasterizeDoc(sc.doc, input, { yieldEveryRows: 20 });
      const got = new Map<string, Rat>();
      for (const c of res.cells) for (const e of c.entries) {
        if (e.categoryId === 'OUTSIDE') continue;
        got.set(e.categoryId, (got.get(e.categoryId) ?? Rat.ZERO).add(e.area));
      }
      for (const r of sc.doc.regions) {
        const src = signedArea(ringPoints(r.ring, sc.doc.vertices));
        expect((got.get(r.id) ?? Rat.ZERO).equals(src)).toBe(true);
      }
      expect(res.stats.domainMismatches).toBe(0);
    }
  });

  it('所有小规格样例逐像素总和精确为 1、区域面积与域交集一致', async () => {
    const scenarios = [diagonalScenario(), sliverScenario(), concaveUScenario(), outsideScenario(), collinearScenario()];
    for (const sc of scenarios) {
      for (const input of sc.specs) {
        if (input.width >= 512) continue; // 512 已在专用用例验证
        const res = await rasterizeDoc(sc.doc, input, { yieldEveryRows: 16 });
        if (res.stats.sumMismatches !== 0) throw new Error(`${sc.id} ${input.label} sumMismatches=${res.stats.sumMismatches}`);
        if (res.stats.domainMismatches !== 0) throw new Error(`${sc.id} ${input.label} domainMismatches=${res.stats.domainMismatches}`);
        expect(res.stats.sumMismatches).toBe(0);
        expect(res.stats.domainMismatches).toBe(0);
      }
    }
  });
});

describe('栅格规格守卫、取消与赢家规则', () => {
  it('100000×100000 超大预算被 budget-exceeded 拒绝；非法宽高/反向矩形被拒', () => {
    expect(resolveRasterSpec(OVERSIZED_SPEC)).toMatchObject({ ok: false, code: 'budget-exceeded' });
    expect(resolveRasterSpec({ minX: 0, minY: 0, maxX: 1, maxY: 1, width: 0, height: 4 }))
      .toMatchObject({ ok: false, code: 'bad-dimensions' });
    expect(resolveRasterSpec({ minX: 1, minY: 0, maxX: 0, maxY: 1, width: 2, height: 2 }))
      .toMatchObject({ ok: false, code: 'bad-rect' });
  });

  it('取消在第 2 行边界停止：completedRows=2、cells=4096，partial 不可领取且自检通过', async () => {
    const { createInitialProject } = await import('../src/core/project');
    const doc = createInitialProject({ width: R(12), height: R(6), now: '2026-12-05T00:00:00.000Z' });
    const signal = { cancelled: false };
    const res = await rasterizeDoc(doc, CANCEL_DEMO_SPEC, {
      signal,
      yieldEveryRows: 1,
      onProgress: (done) => { if (done >= 2) signal.cancelled = true; },
    });
    expect(res.status).toBe('cancelled');
    expect(res.stats.completedRows).toBe(2);
    expect(res.cells).toHaveLength(2 * 2048);
    const partial = buildPartialArtifacts(res, { runId: 'test-cancel', createdAt: '2026-12-05T00:00:00.000Z' });
    expect(partial.partial.claimable).toBe(false);
    expect(partial.partial.boundary.nextRow).toBe(2);
    expect(verifyCoverageArtifact(partial.coverage).ok).toBe(true);
  });

  it('赢家并列：三区并列取最小 order；区与 OUTSIDE 并列时区胜；OUTSIDE 多数时 OUTSIDE 胜', () => {
    const cats = [
      { id: 'A', name: 'A', color: '#ff0000', rgb: [255, 0, 0] as [number, number, number], order: 0, outside: false },
      { id: 'B', name: 'B', color: '#00ff00', rgb: [0, 255, 0] as [number, number, number], order: 1, outside: false },
      { id: 'OUTSIDE', name: '外', color: '#f3f5f9', rgb: [243, 245, 249] as [number, number, number], order: Number.MAX_SAFE_INTEGER, outside: true },
    ];
    expect(chooseWinner(cats, new Map([['A', R(1, 2)], ['B', R(1, 2)]]))).toBe('A');
    expect(chooseWinner(cats, new Map([['A', R(1, 2)], ['OUTSIDE', R(1, 2)]]))).toBe('A');
    expect(chooseWinner(cats, new Map([['A', R(1, 4)], ['OUTSIDE', R(3, 4)]]))).toBe('OUTSIDE');
    expect(mixPixelColor(cats, new Map([['A', R(1, 2)], ['B', R(1, 2)]]))).toEqual([128, 128, 0]);
  });

  it('RasterController：成功运行后源 revision 前进即落 stale（拖边/撤销/刷新失效语义）', async () => {
    const controller = new RasterController();
    const sc = diagonalScenario();
    await controller.start(sc.doc, sc.specs[1]);
    expect(controller.state.phase).toBe('done');
    expect(controller.state.run?.sourceRevision).toBe(sc.doc.revision);
    // 模拟拖边提交 / 撤销 / 刷新恢复带来的新 revision
    controller.noteRevision(sc.doc.revision + 1);
    expect(controller.state.phase).toBe('stale');
    expect(controller.state.staleRevision).toBe(sc.doc.revision + 1);
    // 非法规格进入 error，不产生 run
    const c2 = new RasterController();
    await c2.start(sc.doc, OVERSIZED_SPEC);
    expect(c2.state.phase).toBe('error');
    expect(c2.state.run).toBeNull();
  });
});

describe('栅格产物构建与自洽复核', () => {
  it('完整产物 JSON 通过总和/赢家/混色复核且可往返', async () => {
    const sc = diagonalScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[1], { yieldEveryRows: 100 });
    const files = buildCompleteArtifacts(res, { runId: 'vitest-artifact', createdAt: '2026-12-05T00:00:00.000Z' });
    const check = verifyCoverageArtifact(files.coverage);
    expect(check.ok).toBe(true);
    expect(check.cells).toBe(4);
    const parsed = JSON.parse(serializeArtifact(files.coverage)) as typeof files.coverage;
    expect(parsed.cells).toHaveLength(4);
    expect(files.colorRgb).toHaveLength(4 * 3);
    expect(files.categoryRgb).toHaveLength(4 * 3);
    expect(files.confirmation.status).toBe('complete');
    expect(files.spec.tieBreak).toContain('OUTSIDE');
  });
});
