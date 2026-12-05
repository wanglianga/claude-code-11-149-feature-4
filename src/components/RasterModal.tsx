/**
 * 面积栅格化弹窗：规格输入（有理矩形 + 正整数 W/H + 像素预算）、
 * 分块运行/取消/进度、由精确分数生成的像素颜色预览（canvas）、
 * 点像素查看世界框与各区交片/精确分数、构造/边测试/片段/驻留统计、
 * 以及 PNG + 类别 + 稀疏覆盖 JSON + 规格 + 确认文件导出。
 *
 * 预览的每个像素颜色都来自 raster.ts 的精确分数混色；SVG 地图上的平滑颜色
 * 只是编辑示意，不能充当覆盖证据——覆盖证据是 raster-coverage JSON 与外部复算。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkbench, workbench } from '../store/workbench';
import { rasterController, useRasterController } from '../store/raster';
import {
  inspectPixelCell,
  resolveRasterSpec,
  type RasterSpecInput,
} from '../core/raster';
import {
  buildCompleteArtifacts,
  serializeArtifact,
  SOURCE_GEOMETRY_FILE,
  RASTER_SPEC_FILE,
  RASTER_COVERAGE_FILE,
  RASTER_CATEGORIES_FILE,
  RASTER_CONFIRMATION_FILE,
  RASTER_COLOR_PNG,
  RASTER_CATEGORY_PNG,
} from '../core/raster-artifacts';
import { serializeDoc } from '../core/serialize';
import {
  diagonalScenario,
  sliverScenario,
  concaveUScenario,
  outsideScenario,
} from '../core/raster-scenarios';
import type { Pt } from '../core/geom';

interface PickedPixel {
  col: number;
  row: number;
}

function downloadText(filename: string, text: string, mime = 'application/json;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** 把行主序 RGB 编码为 PNG Blob（离屏 canvas；浏览器原生编码，像素即精确混色结果）。 */
async function rgbToPngBlob(width: number, height: number, rgb: Uint8Array): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前环境不支持 canvas 2d，无法导出 PNG（可使用命令行 npm run raster:export）');
  const image = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    image.data[i * 4] = rgb[i * 3];
    image.data[i * 4 + 1] = rgb[i * 3 + 1];
    image.data[i * 4 + 2] = rgb[i * 3 + 2];
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG 编码失败'))), 'image/png');
  });
}

/** 交片 SVG 示意：cell 坐标 → 180×180 视图（y 翻转；仅显示用 number，分数以文本为准）。 */
function FragmentSketch({ cell, regions }: {
  cell: { x0: { toNumber(): number }; y0: { toNumber(): number }; x1: { toNumber(): number }; y1: { toNumber(): number } };
  regions: Array<{ color: string; fragments: Array<{ points: Pt[] }> }>;
}) {
  const W = 180;
  const H = 180;
  const x0 = cell.x0.toNumber();
  const y0 = cell.y0.toNumber();
  const cw = Math.max(cell.x1.toNumber() - x0, 1e-12);
  const ch = Math.max(cell.y1.toNumber() - y0, 1e-12);
  const sx = (x: number) => ((x - x0) / cw) * W;
  const sy = (y: number) => H - ((y - y0) / ch) * H;
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="fragment-svg" role="img" aria-label="像素内交片示意">
      <rect x={0} y={0} width={W} height={H} fill="#f3f5f9" />
      {regions.map((r) =>
        r.fragments.map((f, fi) => (
          <polygon
            key={`${r.color}-${fi}`}
            points={f.points.map((p) => `${sx(p.x.toNumber()).toFixed(2)},${sy(p.y.toNumber()).toFixed(2)}`).join(' ')}
            fill={r.color}
            fillOpacity={0.42}
            stroke={r.color}
            strokeWidth={1.4}
            strokeLinejoin="round"
          />
        )),
      )}
      <rect x={0.5} y={0.5} width={W - 1} height={H - 1} fill="none" stroke="#334155" strokeWidth={1.2} />
    </svg>
  );
}

export function RasterModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const wb = useWorkbench();
  const doc = wb.doc;
  const rc = useRasterController();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [picked, setPicked] = useState<PickedPixel | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const [minX, setMinX] = useState(() => doc.domain.minX.toString());
  const [minY, setMinY] = useState(() => doc.domain.minY.toString());
  const [maxX, setMaxX] = useState(() => doc.domain.maxX.toString());
  const [maxY, setMaxY] = useState(() => doc.domain.maxY.toString());
  const [width, setWidth] = useState('192');
  const [height, setHeight] = useState('96');
  const [budget, setBudget] = useState(String(1_000_000));

  // 源 revision 变化（拖边提交/撤销/重做/载入/恢复）后，旧覆盖先失效。
  useEffect(() => {
    rasterController.noteRevision(doc.revision);
  }, [doc.revision]);

  const formInput = (): RasterSpecInput => ({
    minX, minY, maxX, maxY,
    width: Number(width), height: Number(height),
    maxPixels: Number(budget),
    label: `ui-${width}x${height}`,
  });

  const specCheck = resolveRasterSpec(formInput());

  const handleRun = async () => {
    setNotice(null);
    setPicked(null);
    if (!specCheck.ok) {
      setNotice(specCheck.message);
      return;
    }
    await rasterController.start(doc, formInput());
    const phase = rasterController.state.phase;
    if (phase === 'done') {
      const s = rasterController.state.run?.stats;
      workbench.logInfo('info', `面积栅格化完成：${s?.width}×${s?.height}=${s?.pixels} 像素，稀疏覆盖记录 ${s?.coverageEntries} 条，边测试 ${s?.edgePlaneTests} 次，片段 ${s?.fragments} 片，和校验异常 ${s?.sumMismatches}`);
      setNotice(`栅格完成：${s?.pixels} 像素，每像素分数和精确为 1（异常 ${s?.sumMismatches}）。点击预览像素查看交片与分数。`);
    } else if (phase === 'cancelled') {
      setNotice(`已取消：仅前 ${rasterController.state.run?.stats.completedRows} 行已精确计算（明确行边界），未完成运行不能导出领取。`);
    } else if (phase === 'error') {
      setNotice(rasterController.state.error ?? '栅格化失败');
    }
  };

  const loadScenario = (kind: 'diag' | 'sliver' | 'u' | 'outside') => {
    setNotice(null);
    setPicked(null);
    if (kind === 'diag') {
      const sc = diagonalScenario();
      workbench.loadDoc(sc.doc, '栅格样例：单位方域 x+y=1 两区（1×1 各 1/2；2×2 两角整区）');
      setMinX('0'); setMinY('0'); setMaxX('1'); setMaxY('1'); setWidth('2'); setHeight('2'); setBudget('100000');
    } else if (kind === 'sliver') {
      const sc = sliverScenario();
      workbench.loadDoc(sc.doc, '栅格样例：单位方域 x=1/1000 千分之一窄条');
      setMinX('0'); setMinY('0'); setMaxX('1'); setMaxY('1'); setWidth('64'); setHeight('64'); setBudget('1000000');
    } else if (kind === 'u') {
      const sc = concaveUScenario();
      workbench.loadDoc(sc.doc, '栅格样例：凹 U 区 + 矩形缺口（多片合计）');
      setMinX('0'); setMinY('0'); setMaxX('1'); setMaxY('1'); setWidth('1'); setHeight('2'); setBudget('100000');
    } else {
      const sc = outsideScenario();
      workbench.loadDoc(sc.doc, '栅格样例：负坐标输出矩形与部分域外');
      const s = sc.specs[0];
      setMinX(String(s.minX)); setMinY(String(s.minY)); setMaxX(String(s.maxX)); setMaxY(String(s.maxY));
      setWidth('1'); setHeight('1'); setBudget('100000');
    }
  };

  // 绘制分数预览（含已选像素红框）。未计算行（取消）铺灰。
  useEffect(() => {
    const canvas = canvasRef.current;
    const run = rc.run;
    if (!canvas || !run) return;
    const W = run.spec.width;
    const H = run.spec.height;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      const image = ctx.createImageData(W, H);
      for (let i = 0; i < W * H; i++) {
        image.data[i * 4] = 226; image.data[i * 4 + 1] = 232; image.data[i * 4 + 2] = 240; image.data[i * 4 + 3] = 255;
      }
      for (const cell of run.cells) {
        const o = cell.index * 4;
        image.data[o] = cell.color[0];
        image.data[o + 1] = cell.color[1];
        image.data[o + 2] = cell.color[2];
      }
      ctx.putImageData(image, 0, 0);
      if (picked && (run.status === 'complete' || picked.row < run.stats.completedRows)) {
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = Math.max(1, Math.min(W, H) / 120);
        ctx.strokeRect(picked.col + 0.5, picked.row + 0.5, 1, 1);
      }
    } catch {
      // 无 canvas/ImageData 环境（如 jsdom）：统计与 JSON 仍可用
    }
  }, [rc.run, picked]);

  const inspection = useMemo(() => {
    const run = rc.run;
    const sourceDoc = rc.sourceDoc;
    if (!run || !sourceDoc || !picked) return null;
    const { col, row } = picked;
    if (col < 0 || col >= run.spec.width || row < 0 || row >= run.spec.height) return null;
    if (run.status === 'cancelled' && row >= run.stats.completedRows) return { incomplete: true as const };
    return { incomplete: false as const, data: inspectPixelCell(sourceDoc, run.spec, col, row) };
  }, [rc.run, rc.sourceDoc, picked]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const run = rc.run;
    if (!canvas || !run) return;
    const rect = canvas.getBoundingClientRect();
    const col = Math.floor(((e.clientX - rect.left) / rect.width) * run.spec.width);
    const row = Math.floor(((e.clientY - rect.top) / rect.height) * run.spec.height);
    if (col < 0 || col >= run.spec.width || row < 0 || row >= run.spec.height) return;
    setPicked({ col, row });
  };

  const canExport = rc.phase === 'done' && rc.run && rc.sourceDoc;

  const buildBundle = async () => {
    const run = rc.run!;
    const sourceDoc = rc.sourceDoc!;
    const sourceJson = serializeDoc(sourceDoc);
    let sha: string | undefined;
    try {
      if (globalThis.crypto?.subtle) {
        const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(sourceJson));
        sha = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch { sha = undefined; }
    const runId = `ui-${sourceDoc.id}-rev${run.sourceRevision}-${run.spec.width}x${run.spec.height}`;
    return {
      runId,
      files: buildCompleteArtifacts(run, {
        runId,
        createdAt: rc.startedAt ?? new Date().toISOString(),
        generator: 'RasterModal（浏览器）',
        sourceSha256: sha,
      }),
      sourceJson,
    };
  };

  const handleExportOne = async (kind: 'png' | 'category' | 'categories' | 'coverage' | 'spec' | 'confirmation' | 'source') => {
    if (!canExport) return;
    setExporting(true);
    try {
      const { runId, files, sourceJson } = await buildBundle();
      if (kind === 'source') downloadText(`${runId}-${SOURCE_GEOMETRY_FILE}`, sourceJson);
      else if (kind === 'spec') downloadText(`${runId}-raster-spec.json`, serializeArtifact(files.spec));
      else if (kind === 'coverage') downloadText(`${runId}-raster-coverage.json`, serializeArtifact(files.coverage));
      else if (kind === 'categories') downloadText(`${runId}-raster-categories.json`, serializeArtifact(files.categories));
      else if (kind === 'confirmation') downloadText(`${runId}-raster-confirmation.json`, serializeArtifact(files.confirmation));
      else if (kind === 'png') {
        const blob = await rgbToPngBlob(rc.run!.spec.width, rc.run!.spec.height, files.colorRgb);
        downloadBlob(`${runId}-color.png`, blob);
      } else {
        const blob = await rgbToPngBlob(rc.run!.spec.width, rc.run!.spec.height, files.categoryRgb);
        downloadBlob(`${runId}-category.png`, blob);
      }
      workbench.logInfo('persist', `栅格导出 ${kind}（run ${runId}，绑定 revision ${rc.run!.sourceRevision}）`);
      setNotice(`已导出 ${kind} 文件（run ${runId}）。`);
    } catch (err) {
      setNotice(`导出失败：${(err as Error).message}；可改用命令行 npm run raster:export 生成全部文件。`);
    } finally {
      setExporting(false);
    }
  };

  const handleExportAll = async () => {
    if (!canExport) return;
    setExporting(true);
    try {
      const { runId, files, sourceJson } = await buildBundle();
      downloadText(`${runId}-${RASTER_SPEC_FILE}`, serializeArtifact(files.spec));
      await new Promise((r) => setTimeout(r, 250));
      downloadText(`${runId}-${RASTER_COVERAGE_FILE}`, serializeArtifact(files.coverage));
      await new Promise((r) => setTimeout(r, 250));
      downloadText(`${runId}-${RASTER_CATEGORIES_FILE}`, serializeArtifact(files.categories));
      await new Promise((r) => setTimeout(r, 250));
      downloadText(`${runId}-${SOURCE_GEOMETRY_FILE}`, sourceJson);
      await new Promise((r) => setTimeout(r, 250));
      const colorPng = await rgbToPngBlob(rc.run!.spec.width, rc.run!.spec.height, files.colorRgb);
      downloadBlob(`${runId}-${RASTER_COLOR_PNG}`, colorPng);
      await new Promise((r) => setTimeout(r, 250));
      const catPng = await rgbToPngBlob(rc.run!.spec.width, rc.run!.spec.height, files.categoryRgb);
      downloadBlob(`${runId}-${RASTER_CATEGORY_PNG}`, catPng);
      await new Promise((r) => setTimeout(r, 250));
      downloadText(`${runId}-${RASTER_CONFIRMATION_FILE}`, serializeArtifact(files.confirmation));
      workbench.logInfo('persist', `栅格全套文件已导出（run ${runId}，${rc.run!.cells.length} 像素，revision ${rc.run!.sourceRevision}）`);
      setNotice('已触发全套文件下载（源几何/规格/覆盖/类别/两张 PNG/确认）。');
    } catch (err) {
      setNotice(`全套导出失败：${(err as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  const handleExportToDirectory = async () => {
    if (!canExport) return;
    const picker = (globalThis as { showDirectoryPicker?: (opts?: unknown) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (!picker) {
      setNotice('当前浏览器不支持目录直写（File System Access），已改用逐文件下载。');
      await handleExportAll();
      return;
    }
    setExporting(true);
    try {
      const dirHandle = await picker.call(globalThis, { mode: 'readwrite' });
      const { runId, files, sourceJson } = await buildBundle();
      const colorPng = await rgbToPngBlob(rc.run!.spec.width, rc.run!.spec.height, files.colorRgb);
      const catPng = await rgbToPngBlob(rc.run!.spec.width, rc.run!.spec.height, files.categoryRgb);
      const entries: Array<[string, Blob]> = [
        [SOURCE_GEOMETRY_FILE, new Blob([sourceJson], { type: 'application/json' })],
        [RASTER_SPEC_FILE, new Blob([serializeArtifact(files.spec)], { type: 'application/json' })],
        [RASTER_COVERAGE_FILE, new Blob([serializeArtifact(files.coverage)], { type: 'application/json' })],
        [RASTER_CATEGORIES_FILE, new Blob([serializeArtifact(files.categories)], { type: 'application/json' })],
        [RASTER_COLOR_PNG, colorPng],
        [RASTER_CATEGORY_PNG, catPng],
        [RASTER_CONFIRMATION_FILE, new Blob([serializeArtifact(files.confirmation)], { type: 'application/json' })],
      ];
      for (const [name, blob] of entries) {
        const fh = await dirHandle.getFileHandle(name, { create: true });
        const writable = await fh.createWritable();
        await writable.write(blob);
        await writable.close();
      }
      workbench.logInfo('persist', `栅格全套文件已直接写入所选目录（run ${runId}）`);
      setNotice(`已把 7 个独立文件写入所选目录（${dirHandle.name}）。`);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setNotice(`写入目录失败：${(err as Error).message}`);
    } finally {
      setExporting(false);
    }
  };

  const stats = rc.run?.stats;
  const progressPct = rc.progress && rc.progress.totalRows > 0
    ? Math.round((rc.progress.doneRows / rc.progress.totalRows) * 100)
    : 0;

  // 关闭时不渲染弹窗；控制器结果保留，重开可见结果/失效状态。
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide raster-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="分区面积栅格化">
        <div className="modal-head">
          <h3>▦ 分区面积栅格化（精确有理裁剪 · 面积覆盖而非中心采样）</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="modal-body raster-body">
          <div className="raster-grid">
            {/* 左列：规格与运行 */}
            <section className="raster-col raster-form-col">
              <h4 className="raster-h">栅格规格（有理输出矩形 + 正整数宽高）</h4>
              <div className="raster-scenario-row">
                <button type="button" className="btn btn-sm" onClick={() => loadScenario('diag')}>样例 x+y=1</button>
                <button type="button" className="btn btn-sm" onClick={() => loadScenario('sliver')}>样例 1/1000 窄条</button>
                <button type="button" className="btn btn-sm" onClick={() => loadScenario('u')}>样例凹 U</button>
                <button type="button" className="btn btn-sm" onClick={() => loadScenario('outside')}>负坐标/域外</button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setMinX(doc.domain.minX.toString());
                    setMinY(doc.domain.minY.toString());
                    setMaxX(doc.domain.maxX.toString());
                    setMaxY(doc.domain.maxY.toString());
                    setNotice('输出矩形已填为当前工程域（有理精确坐标）。');
                  }}
                  title="把输出矩形设为当前源工程的域矩形"
                >
                  矩形=当前域
                </button>
              </div>
              <div className="raster-rect-grid">
                <label>minX <input className="mono" value={minX} onChange={(e) => setMinX(e.target.value)} /></label>
                <label>minY <input className="mono" value={minY} onChange={(e) => setMinY(e.target.value)} /></label>
                <label>maxX <input className="mono" value={maxX} onChange={(e) => setMaxX(e.target.value)} /></label>
                <label>maxY <input className="mono" value={maxY} onChange={(e) => setMaxY(e.target.value)} /></label>
              </div>
              <div className="raster-dim-grid">
                <label>宽 W（像素）<input type="number" min={1} step={1} value={width} onChange={(e) => setWidth(e.target.value)} /></label>
                <label>高 H（像素）<input type="number" min={1} step={1} value={height} onChange={(e) => setHeight(e.target.value)} /></label>
                <label>像素预算<input type="number" min={1} step={1} value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
              </div>
              {!specCheck.ok && <p className="inline-error">{specCheck.message}</p>}
              {specCheck.ok && (
                <p className="muted small">
                  像素 {specCheck.spec.width}×{specCheck.spec.height}={specCheck.spec.pixelCount}；
                  单像素世界尺寸 {specCheck.spec.cellW.toString()} × {specCheck.spec.cellH.toString()}；
                  row 0 = 矩形顶部。
                </p>
              )}
              <div className="raster-run-row">
                {rc.phase === 'running' ? (
                  <button type="button" className="btn btn-danger" onClick={() => rasterController.cancel()}>■ 取消（在整行边界停止）</button>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={handleRun}>▶ 运行面积栅格化</button>
                )}
                <button type="button" className="btn" onClick={() => { rasterController.reset(); setPicked(null); setNotice(null); }}>清空结果</button>
              </div>
              {rc.phase === 'running' && (
                <div className="raster-progress">
                  <div className="raster-progress-bar"><div style={{ width: `${progressPct}%` }} /></div>
                  <span className="mono small">{rc.progress?.doneRows}/{rc.progress?.totalRows} 行（{progressPct}%）</span>
                </div>
              )}
              {rc.phase === 'stale' && (
                <p className="inline-error">旧覆盖基于 revision {rc.run?.sourceRevision}，当前源已是 revision {doc.revision}：<strong>旧覆盖已先失效</strong>，请重新运行（导出已禁用）。</p>
              )}
              {rc.phase === 'error' && <p className="inline-error">{rc.error}</p>}
              {notice && <p className="inline-ok">{notice}</p>}

              {stats && (
                <div className="raster-stats">
                  <h4 className="raster-h">构造与驻留统计（本次真实运行）</h4>
                  <ul className="stat-list">
                    <li><span>首次构造：候选索引/源环边</span><strong>{stats.sourceEdgeCount} 边 · {stats.buildMs.toFixed(2)} ms</strong></li>
                    <li><span>候选区×像素包围盒测试</span><strong>{stats.candidateRegionTests}</strong></li>
                    <li><span>实际边-半平面测试</span><strong>{stats.edgePlaneTests}</strong></li>
                    <li><span>精确跨线交点</span><strong>{stats.crossings}</strong></li>
                    <li><span>面积片段（凹区多片合计）</span><strong>{stats.fragments}</strong></li>
                    <li><span>驻留量：稀疏覆盖记录</span><strong>{stats.coverageEntries} 条（每像素最多 {stats.maxEntriesPerCell}）</strong></li>
                    <li><span>总和≠1 / 域交集不符像素</span><strong className={stats.sumMismatches || stats.domainMismatches ? 'bad-text' : 'ok-text'}>{stats.sumMismatches} / {stats.domainMismatches}</strong></li>
                    <li><span>耗时 / 状态</span><strong>{stats.elapsedMs.toFixed(0)} ms · {stats.cancelled ? '已取消(前' + stats.completedRows + '行)' : '完整'}</strong></li>
                  </ul>
                </div>
              )}

              <div className="raster-export">
                <h4 className="raster-h">导出（固定本运行绑定的地图/矩形/分辨率）</h4>
                <div className="raster-export-btns">
                  <button type="button" className="btn btn-primary btn-sm" disabled={!canExport || exporting} onClick={handleExportAll}>⬇ 全套文件</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportToDirectory()}>📁 写入目录</button>
                </div>
                <div className="raster-export-btns raster-export-grid">
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('png')}>color.png</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('categories')}>categories.json</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('coverage')}>coverage.json</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('spec')}>spec.json</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('confirmation')}>confirmation.json</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('source')}>source.geometry.json</button>
                  <button type="button" className="btn btn-sm" disabled={!canExport || exporting} onClick={() => void handleExportOne('category')}>category.png</button>
                </div>
                <p className="muted small">命令行等价产物在 <code>raster-output/&lt;run&gt;/</code>；外部复算：<code>npm run raster:recompute</code>（Python Fraction 独立裁剪并解码 PNG）。取消运行只留 partial 边界文件，无 confirmation，不能领取。</p>
              </div>
            </section>

            {/* 中列：分数预览 */}
            <section className="raster-col raster-preview-col">
              <h4 className="raster-h">颜色预览（每像素 = Σ 各区 RGB×精确分数，半入取整）</h4>
              <div className="raster-canvas-wrap">
                {rc.run ? (
                  <canvas
                    ref={canvasRef}
                    className="raster-canvas"
                    onClick={handleCanvasClick}
                    style={{ aspectRatio: `${rc.run.spec.width} / ${rc.run.spec.height}` }}
                    aria-label="栅格颜色预览，点击像素查看覆盖详情"
                  />
                ) : (
                  <div className="raster-placeholder">
                    尚未运行。设置规格后点「运行面积栅格化」；<br />
                    预览像素由精确面积分数生成，<strong>不是</strong>中心采样或 SVG 平滑色。
                  </div>
                )}
              </div>
              <p className="muted small">
                {rc.run
                  ? `网格 ${rc.run.spec.width}×${rc.run.spec.height}；点击任意像素查看世界框、各区交片与精确分数。${rc.phase === 'stale' ? '（当前为已失效旧版）' : ''}`
                  : '题面样例：x+y=1 的 2×2 应见两角整区、两格各 1/2；x=1/1000 窄条在 64/512 下首列仍有非零覆盖。'}
              </p>
            </section>

            {/* 右列：像素检查器 */}
            <section className="raster-col raster-inspect-col">
              <h4 className="raster-h">像素检查器（世界框 · 交片 · 精确分数）</h4>
              {!picked && <p className="empty-hint">点击中间预览的某个像素，这里显示它对应的半开世界矩形、每个区域的裁剪片段多边形与精确面积/分数，以及 OUTSIDE 份额、总和、赢家与混色。</p>}
              {inspection?.incomplete && (
                <p className="inline-error">该像素位于尚未计算的行（取消边界：仅前 {rc.run?.stats.completedRows} 行已算），无覆盖结果。</p>
              )}
              {inspection && !inspection.incomplete && (
                <PixelInspector data={inspection.data} />
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function PixelInspector({ data }: { data: ReturnType<typeof inspectPixelCell> }) {
  const { box } = data;
  const nonzeroRegions = data.regions.filter((r) => !r.area.isZero());
  return (
    <div className="pixel-inspector">
      <div className="pixel-box mono">
        <div>像素 ({data.col}, {data.row})（row 0=顶）</div>
        <div>x ∈ [{box.x0.toString()}, {box.x1.toString()})</div>
        <div>y ∈ [{box.y0.toString()}, {box.y1.toString()})</div>
        <div>像素面积 = {data.pixelArea.toString()}</div>
      </div>
      <FragmentSketch cell={box} regions={nonzeroRegions.map((r) => ({ color: r.color, fragments: r.fragments }))} />
      <ul className="stat-list raster-frac-list">
        {data.regions.map((r) => (
          <li key={r.regionId} className={r.area.isZero() ? 'zero-row' : ''}>
            <span>
              <span className="swatch" style={{ background: r.color }} />
              {r.regionName} <span className="mono muted small">{r.regionId}</span>
              {r.fragments.length > 0 && <span className="badge badge-purple">{r.fragments.length} 片</span>}
            </span>
            <strong>
              {r.fraction.toString()}
              <span className="muted small">（{r.fraction.toDisplay(4)}）</span>
              <div className="mono small muted">面积 {r.area.toString()}</div>
            </strong>
          </li>
        ))}
        <li>
          <span><span className="swatch" style={{ background: '#f3f5f9', borderColor: '#94a3b8' }} />OUTSIDE 域外</span>
          <strong>
            {data.outsideFraction.toString()}
            <span className="muted small">（{data.outsideFraction.toDisplay(4)}）</span>
            <div className="mono small muted">面积 {data.outsideArea.toString()}</div>
          </strong>
        </li>
        <li>
          <span>分数总和（含 OUTSIDE）</span>
          <strong className={data.sumFraction.equals(1) ? 'ok-text' : 'bad-text'}>{data.sumFraction.toString()}</strong>
        </li>
        <li>
          <span>赢家类别（最大覆盖；并列按稳定区域号，OUTSIDE 最后）</span>
          <strong>{data.winnerId}</strong>
        </li>
        <li>
          <span>精确混色（半入）</span>
          <strong>
            <span className="swatch large" style={{ background: `rgb(${data.color.join(',')})` }} />
            <span className="mono">[{data.color.join(', ')}]</span>
          </strong>
        </li>
      </ul>
      <p className="muted small">交片 SVG 为坐标示意（number 有损）；片段顶点与面积的精确值见上方分数与 coverage JSON。</p>
    </div>
  );
}
