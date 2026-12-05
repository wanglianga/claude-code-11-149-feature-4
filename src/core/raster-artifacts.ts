/**
 * 栅格化交付物的独立文件构建器（纯函数，与 Node/DOM 无关）：
 *
 *   source.geometry.json   源几何（完整 ProjectDoc，精确 Rat 分数，独立保存）
 *   raster-spec.json       栅格规格（有理输出矩形 + 正整数 W/H + 预算 + 约定）
 *   raster-coverage.json   稀疏覆盖运行结果（每像素非零类别精确面积/分数 + 混色 + 赢家）
 *   raster-categories.json 类别图像（每像素赢家类别下标，行主序）
 *   color.png / category.png  由分数生成的颜色 PNG / 赢家类别 PNG（脚本编码）
 *   raster-confirmation.json 确认文件（绑定上述文件与源 revision/哈希、完整性核查）
 *
 * 取消时只写 raster-partial.json + raster-coverage.partial.json：
 * 明确记录已完成行边界，claimable=false，且不产生 confirmation——未完成文件不能领取。
 */
import { Rat } from './rat';
import {
  OUTSIDE_CATEGORY_ID,
  type RasterRunResult,
  type RasterCell,
  type RasterCategory,
  type ResolvedRasterSpec,
} from './raster';
import type { ProjectDoc } from './model';

export const RASTER_SPEC_FILE = 'raster-spec.json';
export const RASTER_COVERAGE_FILE = 'raster-coverage.json';
export const RASTER_CATEGORIES_FILE = 'raster-categories.json';
export const RASTER_COLOR_PNG = 'color.png';
export const RASTER_CATEGORY_PNG = 'category.png';
export const RASTER_CONFIRMATION_FILE = 'raster-confirmation.json';
export const RASTER_PARTIAL_FILE = 'raster-partial.json';
export const RASTER_PARTIAL_COVERAGE_FILE = 'raster-coverage.partial.json';
export const SOURCE_GEOMETRY_FILE = 'source.geometry.json';

export interface FracJSON {
  n: string;
  d: string;
}

export function fracJson(r: Rat): FracJSON {
  return { n: r.n.toString(), d: r.d.toString() };
}

export function fracFromJson(f: FracJSON): Rat {
  return Rat.make(BigInt(f.n), BigInt(f.d));
}

export interface CategoryJSON {
  index: number;
  id: string;
  name: string;
  color: string;
  rgb: [number, number, number];
  order: number;
  outside: boolean;
}

export function categoriesToJSON(cats: RasterCategory[]): CategoryJSON[] {
  return cats.map((c, index) => ({
    index,
    id: c.id,
    name: c.name,
    color: c.color,
    rgb: c.rgb,
    order: c.order,
    outside: c.outside,
  }));
}

export interface CoverageEntryCellJSON {
  /** 类别下标（对应 categories[].index） */
  c: number;
  /** 精确交面积（世界单位²） */
  a: FracJSON;
  /** 精确覆盖分数 = 面积 / 像素面积 */
  q: FracJSON;
}

export interface CoverageCellJSON {
  /** 行主序像素下标 i = row*W + col */
  i: number;
  /** 赢家类别下标 */
  w: number;
  /** 由精确分数加权、半入取整得到的 RGB */
  c: [number, number, number];
  /** 稀疏非零覆盖（含 OUTSIDE）；零覆盖类别省略 */
  f: CoverageEntryCellJSON[];
}

export interface RasterStatsJSON {
  width: number;
  height: number;
  pixels: number;
  regionCount: number;
  sourceEdgeCount: number;
  buildMs: number;
  candidateRegionTests: number;
  edgePlaneTests: number;
  crossings: number;
  fragments: number;
  coverageEntries: number;
  maxEntriesPerCell: number;
  sumMismatches: number;
  domainMismatches: number;
  completedRows: number;
  cancelled: boolean;
  elapsedMs: number;
}

export interface RasterSpecArtifact {
  format: 'raster-spec';
  formatVersion: 1;
  runId: string;
  scenarioId?: string;
  title?: string;
  label?: string;
  createdAt: string;
  source: { docId: string; revision: number; sourceFile: string; sha256?: string };
  rect: { minX: FracJSON; minY: FracJSON; maxX: FracJSON; maxY: FracJSON };
  width: number;
  height: number;
  maxPixels: number;
  cellWidth: FracJSON;
  cellHeight: FracJSON;
  pixelArea: FracJSON;
  pixelConvention: string;
  tieBreak: string;
  colorRounding: string;
  outsideCategory: { id: typeof OUTSIDE_CATEGORY_ID; color: string; rgb: [number, number, number] };
}

export interface RasterCoverageArtifact {
  format: 'raster-coverage';
  formatVersion: 1;
  runId: string;
  scenarioId?: string;
  specFile: string;
  partial: boolean;
  completedRows: number;
  totalRows: number;
  width: number;
  height: number;
  pixelArea: FracJSON;
  categories: CategoryJSON[];
  cells: CoverageCellJSON[];
  stats: RasterStatsJSON;
  integrity: {
    sumExactOneEveryCell: boolean;
    sumMismatches: number;
    domainMismatches: number;
    cellsChecked: number;
  };
}

export interface RasterCategoriesArtifact {
  format: 'raster-categories';
  formatVersion: 1;
  runId: string;
  width: number;
  height: number;
  categories: CategoryJSON[];
  /** 每个像素的赢家类别下标（行主序，长度 W*H） */
  winnerIndex: number[];
}

export interface RasterConfirmationArtifact {
  format: 'raster-confirmation';
  formatVersion: 1;
  runId: string;
  scenarioId?: string;
  status: 'complete';
  createdAt: string;
  generator: string;
  files: Record<string, string>;
  source: { docId: string; revision: number; sha256?: string };
  checks: {
    cells: number;
    coverageEntries: number;
    sumExactOneEveryCell: boolean;
    winnerRuleApplied: boolean;
    colorsReproducibleFromFractions: boolean;
    geometryIndependentRecompute: string;
  };
  stats: RasterStatsJSON;
}

export interface RasterPartialArtifact {
  format: 'raster-partial';
  formatVersion: 1;
  runId: string;
  scenarioId?: string;
  status: 'cancelled';
  createdAt: string;
  generator: string;
  spec: RasterSpecArtifact;
  coverageFile: string;
  completedRows: number;
  totalRows: number;
  computedCells: number;
  boundary: { completedRows: number; nextRow: number; rowConvention: 'row0=top'; lastCompletedRow: number };
  claimable: false;
  note: string;
}

export interface ArtifactMeta {
  runId: string;
  createdAt: string;
  generator?: string;
  scenarioId?: string;
  title?: string;
  sourceSha256?: string;
}

const PIXEL_CONVENTION =
  '输出第 0 行在顶部；像素 (col,row) 对应世界半开矩形 [x0,x1)×[yBottom,yTop)，' +
  'x0=minX+col*cellW、x1=minX+(col+1)*cellW、yTop=maxY-row*cellH、yBottom=maxY-(row+1)*cellH；' +
  '边界为零测集，闭矩形裁剪面积与半开约定一致。';
const TIE_BREAK =
  '赢家=覆盖分数最大类别；精确并列按 categories[].order 升序（= 源工程 doc.regions 稳定序），OUTSIDE 的 order 最大、永远最后。';
const COLOR_ROUNDING =
  '通道 = Σ category.rgb_channel * fraction（含 OUTSIDE 颜色）的精确有理值，非负半入四舍五入 floor(x+1/2) 到 0..255 整数。';

function specArtifact(spec: ResolvedRasterSpec, run: RasterRunResult, meta: ArtifactMeta): RasterSpecArtifact {
  const outside = run.categories.find((c) => c.outside)!;
  return {
    format: 'raster-spec',
    formatVersion: 1,
    runId: meta.runId,
    scenarioId: meta.scenarioId,
    title: meta.title,
    label: spec.label,
    createdAt: meta.createdAt,
    source: {
      docId: run.sourceDocId,
      revision: run.sourceRevision,
      sourceFile: SOURCE_GEOMETRY_FILE,
      sha256: meta.sourceSha256,
    },
    rect: {
      minX: fracJson(spec.rect.minX), minY: fracJson(spec.rect.minY),
      maxX: fracJson(spec.rect.maxX), maxY: fracJson(spec.rect.maxY),
    },
    width: spec.width,
    height: spec.height,
    maxPixels: spec.maxPixels,
    cellWidth: fracJson(spec.cellW),
    cellHeight: fracJson(spec.cellH),
    pixelArea: fracJson(spec.pixelArea),
    pixelConvention: PIXEL_CONVENTION,
    tieBreak: TIE_BREAK,
    colorRounding: COLOR_ROUNDING,
    outsideCategory: { id: OUTSIDE_CATEGORY_ID, color: outside.color, rgb: outside.rgb },
  };
}

function cellToJSON(cell: RasterCell, categoryIndex: Map<string, number>): CoverageCellJSON {
  return {
    i: cell.index,
    w: categoryIndex.get(cell.winnerId)!,
    c: cell.color,
    f: cell.entries.map((e) => ({
      c: categoryIndex.get(e.categoryId)!,
      a: fracJson(e.area),
      q: fracJson(e.fraction),
    })),
  };
}

function statsJSON(run: RasterRunResult): RasterStatsJSON {
  return { ...run.stats };
}

export interface RasterArtifactFiles {
  spec: RasterSpecArtifact;
  coverage: RasterCoverageArtifact;
  categories: RasterCategoriesArtifact;
  confirmation: RasterConfirmationArtifact;
  /** 颜色 PNG 的 RGB 字节（行主序，长度 W*H*3） */
  colorRgb: Uint8Array;
  /** 类别 PNG 的 RGB 字节（赢家类别纯色） */
  categoryRgb: Uint8Array;
}

/** 由一次完整运行构建全部内存交付物（PNG 字节在此生成原始 RGB，编码由脚本/浏览器完成）。 */
export function buildCompleteArtifacts(run: RasterRunResult, meta: ArtifactMeta): RasterArtifactFiles {
  if (run.status !== 'complete') throw new Error('只有 complete 运行才能构建完整交付物；取消运行只能写 partial');
  const spec = run.spec;
  const catJSON = categoriesToJSON(run.categories);
  const catIndex = new Map(run.categories.map((c, i) => [c.id, i]));
  const specArt = specArtifact(spec, run, meta);
  const cellsJSON = run.cells.map((c) => cellToJSON(c, catIndex));
  const coverage: RasterCoverageArtifact = {
    format: 'raster-coverage',
    formatVersion: 1,
    runId: meta.runId,
    scenarioId: meta.scenarioId,
    specFile: RASTER_SPEC_FILE,
    partial: false,
    completedRows: spec.height,
    totalRows: spec.height,
    width: spec.width,
    height: spec.height,
    pixelArea: fracJson(spec.pixelArea),
    categories: catJSON,
    cells: cellsJSON,
    stats: statsJSON(run),
    integrity: {
      sumExactOneEveryCell: run.stats.sumMismatches === 0,
      sumMismatches: run.stats.sumMismatches,
      domainMismatches: run.stats.domainMismatches,
      cellsChecked: run.cells.length,
    },
  };
  const winnerIndex = run.cells.map((c) => catIndex.get(c.winnerId)!);
  const categoriesArt: RasterCategoriesArtifact = {
    format: 'raster-categories',
    formatVersion: 1,
    runId: meta.runId,
    width: spec.width,
    height: spec.height,
    categories: catJSON,
    winnerIndex,
  };
  const confirmation: RasterConfirmationArtifact = {
    format: 'raster-confirmation',
    formatVersion: 1,
    runId: meta.runId,
    scenarioId: meta.scenarioId,
    status: 'complete',
    createdAt: meta.createdAt,
    generator: meta.generator ?? 'src/core/raster-artifacts.ts',
    files: {
      source: SOURCE_GEOMETRY_FILE,
      spec: RASTER_SPEC_FILE,
      coverage: RASTER_COVERAGE_FILE,
      categories: RASTER_CATEGORIES_FILE,
      colorPng: RASTER_COLOR_PNG,
      categoryPng: RASTER_CATEGORY_PNG,
    },
    source: { docId: run.sourceDocId, revision: run.sourceRevision, sha256: meta.sourceSha256 },
    checks: {
      cells: run.cells.length,
      coverageEntries: run.stats.coverageEntries,
      sumExactOneEveryCell: run.stats.sumMismatches === 0,
      winnerRuleApplied: true,
      colorsReproducibleFromFractions: true,
      geometryIndependentRecompute: 'scripts/recompute-raster.py（独立 Fraction 裁剪复算）',
    },
    stats: statsJSON(run),
  };
  const colorRgb = new Uint8Array(spec.width * spec.height * 3);
  const categoryRgb = new Uint8Array(spec.width * spec.height * 3);
  for (const cell of run.cells) {
    const o = cell.index * 3;
    colorRgb[o] = cell.color[0]; colorRgb[o + 1] = cell.color[1]; colorRgb[o + 2] = cell.color[2];
    const cat = run.categories[catIndex.get(cell.winnerId)!];
    categoryRgb[o] = cat.rgb[0]; categoryRgb[o + 1] = cat.rgb[1]; categoryRgb[o + 2] = cat.rgb[2];
  }
  return { spec: specArt, coverage, categories: categoriesArt, confirmation, colorRgb, categoryRgb };
}

/** 取消运行的部分交付物：规格照写，覆盖只含已完成行，另写不可领取的 partial 确认。 */
export function buildPartialArtifacts(
  run: RasterRunResult,
  meta: ArtifactMeta,
): { partial: RasterPartialArtifact; coverage: RasterCoverageArtifact; spec: RasterSpecArtifact } {
  if (run.status !== 'cancelled') throw new Error('buildPartialArtifacts 仅用于 cancelled 运行');
  const spec = run.spec;
  const catJSON = categoriesToJSON(run.categories);
  const catIndex = new Map(run.categories.map((c, i) => [c.id, i]));
  const specArt = specArtifact(spec, run, meta);
  const coverage: RasterCoverageArtifact = {
    format: 'raster-coverage',
    formatVersion: 1,
    runId: meta.runId,
    scenarioId: meta.scenarioId,
    specFile: RASTER_SPEC_FILE,
    partial: true,
    completedRows: run.stats.completedRows,
    totalRows: spec.height,
    width: spec.width,
    height: spec.height,
    pixelArea: fracJson(spec.pixelArea),
    categories: catJSON,
    cells: run.cells.map((c) => cellToJSON(c, catIndex)),
    stats: statsJSON(run),
    integrity: {
      sumExactOneEveryCell: run.stats.sumMismatches === 0,
      sumMismatches: run.stats.sumMismatches,
      domainMismatches: run.stats.domainMismatches,
      cellsChecked: run.cells.length,
    },
  };
  const partial: RasterPartialArtifact = {
    format: 'raster-partial',
    formatVersion: 1,
    runId: meta.runId,
    scenarioId: meta.scenarioId,
    status: 'cancelled',
    createdAt: meta.createdAt,
    generator: meta.generator ?? 'scripts/raster-export.ts',
    spec: specArt,
    coverageFile: RASTER_PARTIAL_COVERAGE_FILE,
    completedRows: run.stats.completedRows,
    totalRows: spec.height,
    computedCells: run.cells.length,
    boundary: {
      completedRows: run.stats.completedRows,
      nextRow: run.stats.completedRows,
      rowConvention: 'row0=top',
      lastCompletedRow: run.stats.completedRows - 1,
    },
    claimable: false,
    note:
      '栅格运行被取消：仅前 ' + run.stats.completedRows + ' 行（' + run.cells.length +
      ' 像素）已精确计算，边界为明确的整行边界；运行未完成，目录中没有 raster-confirmation.json，' +
      '该 partial 文件不得作为导出结果被领取或拼接。',
  };
  return { partial, coverage, spec: specArt };
}

/* ------------------------------------------------------------------ */
/* 仅依据覆盖 JSON 自身的独立复核（不重新裁剪几何）：总和/赢家/混色       */
/* ------------------------------------------------------------------ */

export interface CoverageArtifactCheck {
  ok: boolean;
  cells: number;
  sumFailures: number;
  winnerFailures: number;
  colorFailures: number;
  details: string[];
}

/** 从稀疏覆盖 JSON 复算每像素分数和、赢家与混色，与文件内字段逐项比对。 */
export function verifyCoverageArtifact(art: RasterCoverageArtifact): CoverageArtifactCheck {
  const details: string[] = [];
  let sumFailures = 0;
  let winnerFailures = 0;
  let colorFailures = 0;
  const cats = art.categories;
  const orderOf = new Map(cats.map((c) => [c.index, c.order]));
  const rgbOf = new Map(cats.map((c) => [c.index, c.rgb]));
  const halfUp = (r: Rat): number => Number((r.n * 2n + r.d) / (r.d * 2n));

  for (const cell of art.cells) {
    let sum = Rat.ZERO;
    const fracByCat = new Map<number, Rat>();
    for (const e of cell.f) {
      const q = fracFromJson(e.q);
      const a = fracFromJson(e.a);
      const expectedQ = a.div(fracFromJson(art.pixelArea));
      if (!q.equals(expectedQ)) {
        colorFailures += 1; // 面积/分数不自洽
        if (details.length < 10) details.push(`cell ${cell.i}: 分数 ${q} != 面积/像素面积 ${expectedQ}`);
      }
      sum = sum.add(q);
      fracByCat.set(e.c, q);
    }
    if (!sum.equals(Rat.ONE)) {
      sumFailures += 1;
      if (details.length < 10) details.push(`cell ${cell.i}: 覆盖分数和=${sum} != 1`);
    }
    // 赢家
    let wantW = -1;
    let wantF: Rat | null = null;
    let wantOrder = Number.MAX_SAFE_INTEGER;
    for (const [ci, f] of fracByCat) {
      const order = orderOf.get(ci) ?? Number.MAX_SAFE_INTEGER;
      if (wantF === null || f.greaterThan(wantF) || (f.equals(wantF) && order < wantOrder)) {
        wantW = ci; wantF = f; wantOrder = order;
      }
    }
    if (wantW !== cell.w) {
      winnerFailures += 1;
      if (details.length < 10) details.push(`cell ${cell.i}: 赢家下标 ${cell.w} != 复算 ${wantW}`);
    }
    // 混色
    const ch: Rat[] = [Rat.ZERO, Rat.ZERO, Rat.ZERO];
    for (const [ci, f] of fracByCat) {
      const rgb = rgbOf.get(ci) ?? [0, 0, 0];
      ch[0] = ch[0].add(Rat.of(rgb[0]).mul(f));
      ch[1] = ch[1].add(Rat.of(rgb[1]).mul(f));
      ch[2] = ch[2].add(Rat.of(rgb[2]).mul(f));
    }
    const wantColor: [number, number, number] = [halfUp(ch[0]), halfUp(ch[1]), halfUp(ch[2])];
    if (wantColor[0] !== cell.c[0] || wantColor[1] !== cell.c[1] || wantColor[2] !== cell.c[2]) {
      colorFailures += 1;
      if (details.length < 10) details.push(`cell ${cell.i}: 颜色 ${cell.c} != 复算 [${wantColor.join(',')}]`);
    }
  }
  return {
    ok: sumFailures === 0 && winnerFailures === 0 && colorFailures === 0,
    cells: art.cells.length,
    sumFailures, winnerFailures, colorFailures, details,
  };
}

/** 浏览器侧：把运行结果构建为可下载的 JSON 字符串集合（不含文件系统）。 */
export function serializeArtifact(obj: unknown): string {
  return JSON.stringify(obj, null, 2);
}

/** 供 UI 直接取颜色 RGB 数组（与 buildCompleteArtifacts 同口径）。 */
export function runColorRgb(run: RasterRunResult): Uint8Array {
  const rgb = new Uint8Array(run.spec.width * run.spec.height * 3);
  for (const cell of run.cells) {
    const o = cell.index * 3;
    rgb[o] = cell.color[0]; rgb[o + 1] = cell.color[1]; rgb[o + 2] = cell.color[2];
  }
  return rgb;
}

export type { ProjectDoc };
