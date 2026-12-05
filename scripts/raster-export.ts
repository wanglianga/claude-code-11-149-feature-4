/**
 * 栅格化交付导出脚本（无需浏览器/网络）：
 *   npm run raster:export
 *
 * 产出 raster-output/<runId>/ 下互相独立保存的四类文件：
 *   source.geometry.json     源几何（ProjectDoc 精确分数 JSON 的副本，按内容哈希绑定）
 *   raster-spec.json         栅格规格（有理矩形 + 正整数 W/H + 预算 + 坐标/并列/取整约定）
 *   raster-coverage.json    稀疏覆盖运行（每像素非零类别精确面积/分数、混色 RGB、赢家下标）
 *   raster-categories.json   类别导出（每像素赢家类别下标，行主序）
 *   color.png                由覆盖分数混色并半入取整生成的颜色 PNG
 *   category.png             赢家类别纯色 PNG
 *   raster-confirmation.json 确认文件（文件清单 + 源 revision/sha256 + 完整性核查）
 *
 * 取消演示产出 cancel-boundary/（raster-partial.json + raster-coverage.partial.json），
 * 只有明确行边界、claimable=false，且没有 confirmation——未完成文件不能领取。
 * 超大预算产出 oversized-budget/rejection.json（被预算守卫拒绝的记录）。
 *
 * 脚本先运行 runRasterChecks 的全部题面断言，再逐作业导出并做产物级复核；
 * 任一失败进程退出码 1。独立复算请运行：npm run raster:recompute
 * （scripts/recompute-raster.py，用 Python Fraction 独立裁剪并解码 PNG 逐像素核对）。
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { runRasterChecks } from '../src/core/raster-verification';
import {
  rasterizeDoc,
  resolveRasterSpec,
  type RasterRunResult,
  type RasterSpecInput,
} from '../src/core/raster';
import {
  buildCompleteArtifacts,
  buildPartialArtifacts,
  verifyCoverageArtifact,
  SOURCE_GEOMETRY_FILE,
  RASTER_SPEC_FILE,
  RASTER_COVERAGE_FILE,
  RASTER_CATEGORIES_FILE,
  RASTER_COLOR_PNG,
  RASTER_CATEGORY_PNG,
  RASTER_CONFIRMATION_FILE,
  RASTER_PARTIAL_FILE,
  RASTER_PARTIAL_COVERAGE_FILE,
  type ArtifactMeta,
} from '../src/core/raster-artifacts';
import { serializeDoc } from '../src/core/serialize';
import { encodePngRgb } from './png-encode';
import {
  diagonalScenario,
  sliverScenario,
  concaveUScenario,
  outsideScenario,
  collinearScenario,
  CANCEL_DEMO_SPEC,
  OVERSIZED_SPEC,
  type RasterScenario,
} from '../src/core/raster-scenarios';
import { canonicalInitialDoc } from '../src/core/scenario';
import type { CheckResult } from '../src/core/verification';

const OUT_DIR = resolve(process.env.RASTER_OUT ?? join(process.cwd(), 'raster-output'));

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

function writeJson(path: string, obj: unknown, pretty = true): void {
  writeFileSync(path, JSON.stringify(obj, null, pretty ? 2 : 0), 'utf8');
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

interface JobReport {
  dir: string;
  kind: 'complete' | 'cancelled-partial' | 'rejected';
  scenarioId?: string;
  spec?: { width: number; height: number };
  status: string;
  cells?: number;
  completedRows?: number;
  claimable?: boolean;
  artifactCheck?: { ok: boolean; sumFailures: number; winnerFailures: number; colorFailures: number };
  files: string[];
  sha256?: Record<string, string>;
  error?: string;
  elapsedMs?: number;
}

interface ExportJob {
  dir: string;
  scenario: RasterScenario;
  spec: RasterSpecInput;
}

function completeJobs(): ExportJob[] {
  const diag = diagonalScenario();
  const slip = sliverScenario();
  const concave = concaveUScenario();
  const outside = outsideScenario();
  const collinear = collinearScenario();
  const pick = (sc: RasterScenario, label: string) => sc.specs.find((s) => s.label === label)!;
  return [
    { dir: 'diagonal-1x1', scenario: diag, spec: pick(diag, 'diag-1x1') },
    { dir: 'diagonal-2x2', scenario: diag, spec: pick(diag, 'diag-2x2') },
    { dir: 'sliver-64', scenario: slip, spec: pick(slip, 'sliver-64') },
    { dir: 'sliver-512', scenario: slip, spec: pick(slip, 'sliver-512') },
    { dir: 'concave-u-1x2', scenario: concave, spec: pick(concave, 'u-1x2') },
    { dir: 'concave-u-4x4', scenario: concave, spec: pick(concave, 'u-4x4') },
    { dir: 'negative-1x1', scenario: outside, spec: pick(outside, 'neg-1x1') },
    { dir: 'shift-2x2', scenario: outside, spec: pick(outside, 'shift-2x2') },
    { dir: 'collinear-13x7', scenario: collinear, spec: pick(collinear, 'collinear-13x7') },
    { dir: 'collinear-25x13', scenario: collinear, spec: pick(collinear, 'collinear-25x13') },
  ];
}

async function exportCompleteJob(job: ExportJob, createdAt: string): Promise<JobReport> {
  const dirPath = join(OUT_DIR, job.dir);
  ensureDir(dirPath);
  const runId = job.dir;
  const run: RasterRunResult = await rasterizeDoc(job.scenario.doc, job.spec, {
    yieldEveryRows: job.spec.width >= 512 ? 32 : 8,
    onProgress: (done, total) => {
      if (done === total || done % Math.max(1, Math.floor(total / 10)) === 0) {
        process.stdout.write(`\r  ${job.dir}: 行 ${done}/${total}   `);
      }
    },
  });
  process.stdout.write('\n');
  if (run.status !== 'complete') throw new Error(`${job.dir} 运行未完成: ${run.status}`);

  const sourceJson = serializeDoc(job.scenario.doc);
  const sourceHash = sha256Text(sourceJson);
  const meta: ArtifactMeta = {
    runId, createdAt,
    generator: 'scripts/raster-export.ts',
    scenarioId: job.scenario.id,
    title: job.scenario.title,
    sourceSha256: sourceHash,
  };
  const files = buildCompleteArtifacts(run, meta);
  const check = verifyCoverageArtifact(files.coverage);

  const written: string[] = [];
  writeFileSync(join(dirPath, SOURCE_GEOMETRY_FILE), sourceJson, 'utf8');
  written.push(SOURCE_GEOMETRY_FILE);
  writeJson(join(dirPath, RASTER_SPEC_FILE), files.spec);
  written.push(RASTER_SPEC_FILE);
  writeJson(join(dirPath, RASTER_COVERAGE_FILE), files.coverage, false);
  written.push(RASTER_COVERAGE_FILE);
  writeJson(join(dirPath, RASTER_CATEGORIES_FILE), files.categories, false);
  written.push(RASTER_CATEGORIES_FILE);
  writeFileSync(join(dirPath, RASTER_COLOR_PNG), encodePngRgb(run.spec.width, run.spec.height, files.colorRgb));
  written.push(RASTER_COLOR_PNG);
  writeFileSync(join(dirPath, RASTER_CATEGORY_PNG), encodePngRgb(run.spec.width, run.spec.height, files.categoryRgb));
  written.push(RASTER_CATEGORY_PNG);

  // 确认文件补充全部产物的 sha256，再落盘（确认文件自身不计入哈希表）
  const hashes: Record<string, string> = { [SOURCE_GEOMETRY_FILE]: sourceHash };
  for (const name of [RASTER_SPEC_FILE, RASTER_COVERAGE_FILE, RASTER_CATEGORIES_FILE, RASTER_COLOR_PNG, RASTER_CATEGORY_PNG]) {
    hashes[name] = createHash('sha256').update(readFileSync(join(dirPath, name))).digest('hex');
  }
  const confirmationWithHashes = { ...files.confirmation, fileSha256: hashes };
  writeJson(join(dirPath, RASTER_CONFIRMATION_FILE), confirmationWithHashes);
  written.push(RASTER_CONFIRMATION_FILE);

  return {
    dir: job.dir, kind: 'complete', scenarioId: job.scenario.id,
    spec: { width: run.spec.width, height: run.spec.height },
    status: 'complete', cells: run.cells.length,
    artifactCheck: { ok: check.ok, sumFailures: check.sumFailures, winnerFailures: check.winnerFailures, colorFailures: check.colorFailures },
    files: written, sha256: hashes, elapsedMs: run.stats.elapsedMs,
  };
}

async function exportCancelDemo(createdAt: string): Promise<JobReport> {
  const dir = join(OUT_DIR, 'cancel-boundary');
  ensureDir(dir);
  const doc = canonicalInitialDoc();
  const signal = { cancelled: false };
  const run = await rasterizeDoc(doc, CANCEL_DEMO_SPEC, {
    signal,
    yieldEveryRows: 1,
    onProgress: (done) => { if (done >= 2) signal.cancelled = true; },
  });
  const partial = buildPartialArtifacts(run, { runId: 'cancel-boundary', createdAt, generator: 'scripts/raster-export.ts' });
  const check = verifyCoverageArtifact(partial.coverage);
  // 取消运行同样独立保存源几何与规格，供外部复算核查已算行；只是不产生确认/PNG
  const sourceJson = serializeDoc(doc);
  writeFileSync(join(dir, SOURCE_GEOMETRY_FILE), sourceJson, 'utf8');
  writeJson(join(dir, RASTER_SPEC_FILE), partial.spec);
  writeJson(join(dir, RASTER_PARTIAL_FILE), partial.partial);
  writeJson(join(dir, RASTER_PARTIAL_COVERAGE_FILE), partial.coverage, false);
  // 明确不写 RASTER_CONFIRMATION_FILE / PNG
  const confirmationExists = existsSync(join(dir, RASTER_CONFIRMATION_FILE));
  return {
    dir: 'cancel-boundary', kind: 'cancelled-partial', scenarioId: 'cancel-demo',
    spec: { width: run.spec.width, height: run.spec.height },
    status: run.status, cells: run.cells.length, completedRows: run.stats.completedRows,
    claimable: partial.partial.claimable,
    artifactCheck: { ok: check.ok, sumFailures: check.sumFailures, winnerFailures: check.winnerFailures, colorFailures: check.colorFailures },
    files: [SOURCE_GEOMETRY_FILE, RASTER_SPEC_FILE, RASTER_PARTIAL_FILE, RASTER_PARTIAL_COVERAGE_FILE],
    error: confirmationExists ? '不应存在 confirmation 文件' : undefined,
    elapsedMs: run.stats.elapsedMs,
  };
}

function exportOversizedRejection(createdAt: string): JobReport {
  const dir = join(OUT_DIR, 'oversized-budget');
  ensureDir(dir);
  const resolved = resolveRasterSpec(OVERSIZED_SPEC);
  const record = {
    format: 'raster-rejection', formatVersion: 1,
    runId: 'oversized-budget', createdAt,
    request: {
      rect: { minX: OVERSIZED_SPEC.minX, minY: OVERSIZED_SPEC.minY, maxX: OVERSIZED_SPEC.maxX, maxY: OVERSIZED_SPEC.maxY },
      width: OVERSIZED_SPEC.width, height: OVERSIZED_SPEC.height, maxPixels: OVERSIZED_SPEC.maxPixels,
      pixelCount: OVERSIZED_SPEC.width * OVERSIZED_SPEC.height,
    },
    resolution: resolved.ok ? { ok: true } : { ok: false, code: resolved.code, message: resolved.message },
    note: '超大输出预算被规格守卫拒绝；未创建栅格运行、未生成覆盖/PNG，避免 OOM 与长任务。',
  };
  writeJson(join(dir, 'rejection.json'), record);
  return {
    dir: 'oversized-budget', kind: 'rejected', scenarioId: 'budget-guard',
    spec: { width: OVERSIZED_SPEC.width, height: OVERSIZED_SPEC.height },
    status: resolved.ok ? 'unexpected-accepted' : `rejected:${resolved.code}`,
    files: ['rejection.json'],
    error: resolved.ok ? '超大规格竟被放行' : undefined,
  };
}

function printChecks(checks: CheckResult[]): number {
  let failed = 0;
  console.log(`\n=== 栅格核心断言（${checks.length} 项）===`);
  for (const c of checks) {
    if (!c.pass) failed += 1;
    console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`);
    if (!c.pass) console.log(`       ${c.detail}`);
  }
  return failed;
}

async function main(): Promise<void> {
  console.log('分区面积栅格化 — 交付导出');
  console.log(`Node ${process.version}；输出目录 ${OUT_DIR}；时间 ${new Date().toISOString()}`);
  ensureDir(OUT_DIR);

  const checks = await runRasterChecks();
  const checkFailed = printChecks(checks);

  const createdAt = new Date().toISOString();
  const reports: JobReport[] = [];
  for (const job of completeJobs()) {
    process.stdout.write(`\n导出 ${job.dir}（${job.spec.width}×${job.spec.height}）…\n`);
    try {
      reports.push(await exportCompleteJob(job, createdAt));
    } catch (err) {
      reports.push({ dir: job.dir, kind: 'complete', status: 'error', files: [], error: (err as Error).message });
    }
  }
  console.log('\n导出取消边界演示…');
  reports.push(await exportCancelDemo(createdAt));
  reports.push(exportOversizedRejection(createdAt));

  const jobFailed = reports.filter((r) => r.error || (r.artifactCheck && !r.artifactCheck.ok) || r.status !== 'complete' && r.kind === 'complete');
  const summary = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    outDir: OUT_DIR,
    rasterChecks: { total: checks.length, failed: checkFailed, results: checks },
    jobs: reports,
    note: '独立复算：/opt/python-3.12/bin/python3 scripts/recompute-raster.py raster-output',
  };
  writeJson(join(OUT_DIR, 'export-report.json'), summary);

  console.log('\n------------------------------------------------------------');
  for (const r of reports) {
    const ac = r.artifactCheck ? ` artifact=${r.artifactCheck.ok ? 'OK' : `FAIL(sum${r.artifactCheck.sumFailures}/win${r.artifactCheck.winnerFailures}/color${r.artifactCheck.colorFailures})`}` : '';
    console.log(`${r.error ? 'ERROR' : 'OK   '}  ${r.dir} [${r.kind}/${r.status}] cells=${r.cells ?? '-'} rows=${r.completedRows ?? '-'}${ac}${r.error ? ` — ${r.error}` : ''}`);
  }
  const totalFailed = checkFailed + jobFailed.length;
  console.log(`\n栅格断言 ${checks.length - checkFailed}/${checks.length} 通过；导出作业 ${reports.length - jobFailed.length}/${reports.length} 成功`);
  if (totalFailed === 0) {
    console.log('RASTER_EXPORT_RESULT: ALL_PASS');
    console.log('下一步运行独立复算：npm run raster:recompute');
  } else {
    console.log(`RASTER_EXPORT_RESULT: HAS_FAILURES (${totalFailed})`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('栅格导出异常:', err);
  process.exitCode = 1;
});
