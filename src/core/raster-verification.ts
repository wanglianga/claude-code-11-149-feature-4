/**
 * 栅格化交付核验：把题面全部硬性断言编码为可执行检查，
 * 由 scripts/verify-scenario.ts（npm run verify）与 test/raster.test.ts 共用。
 * 所有分数断言都是精确 Rat 相等；颜色断言走同一套半入精确取整。
 */
import { Rat, R } from './rat';
import { signedArea } from './geom';
import { ringPoints } from './topology';
import {
  rasterizeDoc,
  resolveRasterSpec,
  chooseWinner,
  mixPixelColor,
  inspectPixelCell,
  type RasterCategory,
} from './raster';
import {
  buildCompleteArtifacts,
  buildPartialArtifacts,
  verifyCoverageArtifact,
  serializeArtifact,
  fracFromJson,
} from './raster-artifacts';
import {
  diagonalScenario,
  sliverScenario,
  concaveUScenario,
  outsideScenario,
  collinearScenario,
  OVERSIZED_SPEC,
  CANCEL_DEMO_SPEC,
} from './raster-scenarios';
import { createInitialProject } from './project';
import type { CheckResult } from './verification';

function check(name: string, pass: boolean, detail: string): CheckResult {
  return { name, pass, detail };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 题面规定场景 + 边界/预算/取消/产物自洽的完整栅格检查。 */
export async function runRasterChecks(): Promise<CheckResult[]> {
  const out: CheckResult[] = [];

  // —— D1a：x+y=1 单位方域，1×1 各 1/2，并列按稳定区域号 R-SW 胜，混色精确 ——
  {
    const sc = diagonalScenario();
    const input = sc.specs[0];
    const res = await rasterizeDoc(sc.doc, input, { yieldEveryRows: 100 });
    const cell = res.cells[0];
    const sw = cell.entries.find((e) => e.categoryId === 'R-SW')!;
    const ne = cell.entries.find((e) => e.categoryId === 'R-NE')!;
    const colorOk = cell.color[0] === 128 && cell.color[1] === 0 && cell.color[2] === 128;
    out.push(check(
      '栅格 D1：x+y=1 单位方域 1×1 输出，两区精确各占 1/2（非中心采样）',
      res.status === 'complete' && sw.fraction.equals(R(1, 2)) && ne.fraction.equals(R(1, 2)) &&
        cell.winnerId === 'R-SW' && colorOk && res.stats.sumMismatches === 0,
      `R-SW=${sw.fraction} R-NE=${ne.fraction}；赢家=${cell.winnerId}（并列按 order 0<1）；颜色=[${cell.color.join(',')}]（127.5 半入=128）；和校验=${res.stats.sumMismatches}`,
    ));
  }

  // —— D1b：2×2：两角整区，另两格各 1/2；赢家与混色全部从分数产生 ——
  {
    const sc = diagonalScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[1], { yieldEveryRows: 100 });
    const byI = new Map(res.cells.map((c) => [c.index, c]));
    const f = (i: number, id: string) => byI.get(i)!.entries.find((e) => e.categoryId === id)?.fraction ?? Rat.ZERO;
    const c0 = byI.get(0)!; // col0,row0 = 左上（NW 被对角线切）
    const c1 = byI.get(1)!; // col1,row0 = 右上（NE 整区）
    const c2 = byI.get(2)!; // col0,row1 = 左下（SW 整区）
    const c3 = byI.get(3)!; // col1,row1 = 右下（SE 被对角线切）
    const patternOk =
      f(0, 'R-SW').equals(R(1, 2)) && f(0, 'R-NE').equals(R(1, 2)) &&
      f(1, 'R-NE').equals(R(1)) && f(1, 'R-SW').isZero() && c1.winnerId === 'R-NE' &&
      f(2, 'R-SW').equals(R(1)) && f(2, 'R-NE').isZero() && c2.winnerId === 'R-SW' &&
      f(3, 'R-SW').equals(R(1, 2)) && f(3, 'R-NE').equals(R(1, 2)) &&
      c0.winnerId === 'R-SW' && c3.winnerId === 'R-SW'; // 并列时稳定区域号小者胜
    const colorOk =
      JSON.stringify(c0.color) === '[128,0,128]' &&
      JSON.stringify(c1.color) === '[0,0,255]' &&
      JSON.stringify(c2.color) === '[255,0,0]' &&
      JSON.stringify(c3.color) === '[128,0,128]';
    out.push(check(
      '栅格 D1：2×2 输出——左下/右上两角整区，左上/右下两格各 1/2；赢家与混色均由精确分数产生',
      patternOk && colorOk && res.stats.sumMismatches === 0,
      `行序 row0=顶：左上${c0.color}/${c0.winnerId}(${f(0, 'R-SW')},${f(0, 'R-NE')})；右上${c1.color}/${c1.winnerId}；左下${c2.color}/${c2.winnerId}；右下${c3.color}/${c3.winnerId}`,
    ));
  }

  // —— D2：x=1/1000 窄条，64 与 512 都保非零覆盖且总面积精确 1/1000 ——
  for (const [size, wantF] of [[64, R(8, 125)], [512, R(64, 125)]] as const) {
    const sc = sliverScenario();
    const input = sc.specs.find((s) => s.width === size)!;
    const res = await rasterizeDoc(sc.doc, input, { yieldEveryRows: size });
    const sliverCells = res.cells.filter((c) => c.entries.some((e) => e.categoryId === 'R-SLIVER'));
    const first = sliverCells[0]?.entries.find((e) => e.categoryId === 'R-SLIVER')?.fraction;
    let totalArea = Rat.ZERO;
    for (const c of res.cells) for (const e of c.entries) if (e.categoryId === 'R-SLIVER') totalArea = totalArea.add(e.area);
    const allRows = sliverCells.length === size && sliverCells.every((c) => c.col === 0);
    out.push(check(
      `栅格 D2：x=1/1000 窄条在 ${size}×${size} 导出中每一行首列都有非零覆盖（中心采样会漏掉）`,
      res.status === 'complete' && allRows && first?.equals(wantF) === true && totalArea.equals(R(1, 1000)) &&
        res.stats.sumMismatches === 0 && res.stats.domainMismatches === 0,
      `非零窄条像素=${sliverCells.length}/${size}（均 col0）；首格分数=${first?.toString()}（期望 ${wantF}）；` +
        `窄条交面积合计=${totalArea.toString()}（期望 1/1000）；耗时 ${res.stats.elapsedMs.toFixed(0)}ms`,
    ));
  }

  // —— D3：凹 U 区单像素两片段合计 ——
  {
    const sc = concaveUScenario();
    const specRes = resolveRasterSpec(sc.specs[0]);
    if (!specRes.ok) throw new Error(specRes.message);
    const res = await rasterizeDoc(sc.doc, sc.specs[0], { yieldEveryRows: 10 });
    const insp = inspectPixelCell(sc.doc, specRes.spec, 0, 0); // row0=顶部行，横跨两臂
    const u = insp.regions.find((r) => r.regionId === 'R-U')!;
    const fragSum = u.fragments.reduce((s, f) => s.add(f.area), Rat.ZERO);
    out.push(check(
      '栅格 D3：凹 U 区在 1×2 顶部像素被精确裁成两片（各 3/20），多片面积合计 3/10，身份仍为 R-U 不重复计',
      res.stats.sumMismatches === 0 &&
        u.fragments.length === 2 &&
        u.fragments.every((f) => f.area.equals(R(3, 20))) &&
        fragSum.equals(R(3, 10)) && u.area.equals(R(3, 10)) && u.fraction.equals(R(3, 5)) &&
        insp.regions.find((r) => r.regionId === 'R-NOTCH')!.fraction.equals(R(2, 5)) &&
        insp.sumFraction.equals(Rat.ONE),
      `U 片段数=${u.fragments.length}；各片面积=${u.fragments.map((f) => f.area.toString()).join('+')}；合计=${fragSum}；` +
        `U 分数=${u.fraction}；缺口=${insp.regions.find((r) => r.regionId === 'R-NOTCH')!.fraction}；总和=${insp.sumFraction}`,
    ));
  }

  // —— D4：负坐标 + 部分域外，OUTSIDE 独立 ——
  {
    const sc = outsideScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[0], { yieldEveryRows: 10 });
    const cell = res.cells[0];
    const sw = cell.entries.find((e) => e.categoryId === 'R-SW')!;
    const outEntry = cell.entries.find((e) => e.categoryId === 'OUTSIDE')!;
    out.push(check(
      '栅格 D4：负世界坐标输出矩形 [-1/2,1/2]² 与单位域部分相交；域外 3/4 归 OUTSIDE 且为赢家，不补给最近区',
      sw.fraction.equals(R(1, 4)) && outEntry.fraction.equals(R(3, 4)) && cell.winnerId === 'OUTSIDE' &&
        JSON.stringify(cell.color) === '[246,184,187]' && res.stats.sumMismatches === 0,
      `R-SW=${sw.fraction}；OUTSIDE=${outEntry.fraction}；赢家=${cell.winnerId}；颜色=[${cell.color.join(',')}]（红 1/4 + 域外色 #f3f5f9 的 3/4 精确混色）`,
    ));
    // 2×2 平移矩形：全部像素总和仍精确为 1，且至少有 OUTSIDE 与区域两类
    const res2 = await rasterizeDoc(sc.doc, sc.specs[1], { yieldEveryRows: 10 });
    const hasOutside = res2.cells.some((c) => c.entries.some((e) => e.categoryId === 'OUTSIDE'));
    out.push(check(
      '栅格 D4b：平移输出矩形 [-1/4,5/4]×[-1/4,5/4] 的 2×2 网格逐像素总和为 1 且含真实 OUTSIDE 覆盖',
      res2.stats.sumMismatches === 0 && res2.stats.domainMismatches === 0 && hasOutside && res2.cells.length === 4,
      `sumMismatch=${res2.stats.sumMismatches} domainMismatch=${res2.stats.domainMismatches}；含 OUTSIDE 像素=${res2.cells.filter((c) => c.entries.some((e) => e.categoryId === 'OUTSIDE')).length}/4`,
    ));
  }

  // —— D5：共线连续边地图，域对齐规格下各区栅格面积合计 == 源环精确面积 ——
  {
    const sc = collinearScenario();
    for (const specInput of sc.specs) {
      const res = await rasterizeDoc(sc.doc, specInput, { yieldEveryRows: 20 });
      const got = new Map<string, Rat>();
      for (const c of res.cells) for (const e of c.entries) {
        if (e.categoryId === 'OUTSIDE') continue;
        got.set(e.categoryId, (got.get(e.categoryId) ?? Rat.ZERO).add(e.area));
      }
      let allMatch = true;
      const detail: string[] = [];
      for (const r of sc.doc.regions) {
        const src = signedArea(ringPoints(r.ring, sc.doc.vertices));
        const g = got.get(r.id) ?? Rat.ZERO;
        if (!g.equals(src)) allMatch = false;
        detail.push(`${r.id}:源${src} 栅格${g}`);
      }
      out.push(check(
        `栅格 D5：共线边地图 ${specInput.width}×${specInput.height} 域对齐栅格，各区交面积合计精确等于源环面积（共线边不重复计身份）`,
        allMatch && res.stats.sumMismatches === 0 && res.stats.domainMismatches === 0,
        detail.join('；'),
      ));
    }
  }

  // —— 预算守卫与非法规格 ——
  {
    const big = resolveRasterSpec(OVERSIZED_SPEC);
    const badDim = resolveRasterSpec({ minX: 0, minY: 0, maxX: 1, maxY: 1, width: 0, height: 4 });
    const badRect = resolveRasterSpec({ minX: 1, minY: 0, maxX: 0, maxY: 1, width: 2, height: 2 });
    out.push(check(
      '栅格预算：100000×100000（1e10 像素）被 budget-exceeded 精确拒绝，不进入计算',
      !big.ok && big.code === 'budget-exceeded',
      big.ok ? '错误放行超大输出' : `code=${big.code}；${big.message}`,
    ));
    out.push(check(
      '栅格规格校验：宽高非正整数与反向有理矩形均被拒绝（bad-dimensions / bad-rect）',
      !badDim.ok && badDim.code === 'bad-dimensions' && !badRect.ok && badRect.code === 'bad-rect',
      `width=0 → ${badDim.ok ? 'OK?' : badDim.code}；反向矩形 → ${badRect.ok ? 'OK?' : badRect.code}`,
    ));
  }

  // —— 取消：明确整行边界 + partial 不可领取 ——
  {
    const doc = createInitialProject({ width: R(12), height: R(6), now: '2026-12-05T00:00:00.000Z' });
    const signal = { cancelled: false };
    const res = await rasterizeDoc(doc, CANCEL_DEMO_SPEC, {
      signal,
      yieldEveryRows: 1,
      onProgress: (done) => { if (done >= 2) signal.cancelled = true; },
    });
    const partial = buildPartialArtifacts(res, { runId: 'cancel-boundary-test', createdAt: '2026-12-05T00:00:00.000Z' });
    const artifactCheck = verifyCoverageArtifact(partial.coverage);
    out.push(check(
      '栅格取消：第 2 行后取消，结果 status=cancelled、completedRows=2、已算 4096 像素，partial 记录明确行边界且 claimable=false',
      res.status === 'cancelled' && res.stats.completedRows === 2 && res.cells.length === 2 * 2048 &&
        partial.partial.claimable === false && partial.partial.boundary.nextRow === 2 &&
        artifactCheck.ok && partial.coverage.partial === true,
      `status=${res.status} completedRows=${res.stats.completedRows} cells=${res.cells.length}；边界 nextRow=${partial.partial.boundary.nextRow}；partial 自检 ok=${artifactCheck.ok}`,
    ));
  }

  // —— 赢家并列规则的纯函数边界：三区并列取最小 order；OUTSIDE 与区并列时区胜 ——
  {
    const cats: RasterCategory[] = [
      { id: 'A', name: 'A', color: '#ff0000', rgb: [255, 0, 0], order: 0, outside: false },
      { id: 'B', name: 'B', color: '#00ff00', rgb: [0, 255, 0], order: 1, outside: false },
      { id: 'C', name: 'C', color: '#0000ff', rgb: [0, 0, 255], order: 2, outside: false },
      { id: 'OUTSIDE', name: '域外', color: '#f3f5f9', rgb: [243, 245, 249], order: Number.MAX_SAFE_INTEGER, outside: true },
    ];
    const tie3 = new Map([['A', R(1, 3)], ['B', R(1, 3)], ['C', R(1, 3)]]);
    const tieOut = new Map([['A', R(1, 2)], ['OUTSIDE', R(1, 2)]]);
    const outsideWin = new Map([['A', R(1, 4)], ['OUTSIDE', R(3, 4)]]);
    out.push(check(
      '赢家规则：三区完全并列取稳定区域号最小者 A；区与 OUTSIDE 并列时区胜（OUTSIDE 最后）；OUTSIDE 多数时 OUTSIDE 胜',
      chooseWinner(cats, tie3) === 'A' && chooseWinner(cats, tieOut) === 'A' && chooseWinner(cats, outsideWin) === 'OUTSIDE',
      `三并列→${chooseWinner(cats, tie3)}；区/外并列→${chooseWinner(cats, tieOut)}；外多数→${chooseWinner(cats, outsideWin)}`,
    ));
    const mix = mixPixelColor(cats, new Map([['A', R(1, 2)], ['C', R(1, 2)]]));
    out.push(check(
      '混色精确半入：红(255,0,0) 与蓝(0,0,255) 各半 → [128,0,128]（四舍五入，非浮点平均截断）',
      mix[0] === 128 && mix[1] === 0 && mix[2] === 128,
      `mix=[${mix.join(',')}]`,
    ));
  }

  // —— 完整产物 JSON 自洽 + 可往返解析 ——
  {
    const sc = diagonalScenario();
    const res = await rasterizeDoc(sc.doc, sc.specs[1], { yieldEveryRows: 100 });
    const files = buildCompleteArtifacts(res, { runId: 'artifact-selfcheck', createdAt: '2026-12-05T00:00:00.000Z' });
    const checkArt = verifyCoverageArtifact(files.coverage);
    const roundtrip = JSON.parse(serializeArtifact(files.coverage)) as typeof files.coverage;
    const pixelAreaBack = fracFromJson(roundtrip.pixelArea);
    const catCount = files.categories.categories.length;
    out.push(check(
      '交付产物：spec/coverage/categories/confirmation 结构完整，覆盖 JSON 复核总和/赢家/混色全对且可 JSON 往返',
      checkArt.ok && roundtrip.cells.length === 4 && pixelAreaBack.equals(R(1, 4)) &&
        catCount === 3 && files.confirmation.status === 'complete' &&
        files.colorRgb.length === 4 * 3 && files.categoryRgb.length === 4 * 3,
      `artifactCheck=${checkArt.ok}（sum=${checkArt.sumFailures} winner=${checkArt.winnerFailures} color=${checkArt.colorFailures}）；类别数=${catCount}；RGB 字节=${files.colorRgb.length}`,
    ));
  }

  // 让出事件循环，避免长检查连续占用（也模拟 UI 分块）
  await sleep(1);
  return out;
}
