/**
 * 平面分区编辑台主应用：布局、工具状态、交互编排、快捷键、
 * IndexedDB / JSON 导入导出、基准演练与核验弹窗。
 * 几何判定全部在 src/core（精确有理 TS），React 只负责展示与交互编排。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapCanvas } from './components/MapCanvas';
import { RegionPanel } from './components/RegionPanel';
import { Inspector } from './components/Inspector';
import { AuditPanel } from './components/AuditPanel';
import { SavedProjectsModal, VerifyModal } from './components/Modals';
import { RasterModal } from './components/RasterModal';
import { useWorkbench, workbench } from './store/workbench';
import { serializeDoc, parseDoc, sourceFileName } from './core/serialize';
import { rebuildAndVerify, buildEdgeTable, classifyPoint, validateDoc } from './core/topology';
import { proposeVertexMove } from './core/ops';
import { projectOntoSegment, ptEq, type Pt } from './core/geom';
import { Rat } from './core/rat';
import { CANONICAL } from './core/scenario';
import type { Selection, Tool, DragState } from './components/types';

type LeftTab = 'regions' | 'audit';

export default function App() {
  const state = useWorkbench();
  const doc = state.doc;

  const [tool, setTool] = useState<Tool>('select');
  const [selection, setSelection] = useState<Selection>(null);
  const [leftTab, setLeftTab] = useState<LeftTab>('regions');
  const [splitPoints, setSplitPoints] = useState<Pt[]>([]);
  const [splitTarget, setSplitTarget] = useState<string | null>(null);
  const [mergePicks, setMergePicks] = useState<string[]>([]);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [showVerify, setShowVerify] = useState(false);
  const [showRaster, setShowRaster] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [demoStep, setDemoStep] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    void workbench.init();
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 7000);
  }, []);

  useEffect(() => {
    if (state.error) showToast(state.error);
  }, [state.error, showToast]);

  const liveReport = useMemo(() => validateDoc(doc, false), [doc]);
  const mergeReady = useMemo(() => {
    if (mergePicks.length !== 2) return false;
    const table = buildEdgeTable(doc);
    return table.some(
      (e) =>
        e.uses.length === 2 &&
        e.uses.some((u) => u.regionId === mergePicks[0]) &&
        e.uses.some((u) => u.regionId === mergePicks[1]),
    );
  }, [doc, mergePicks]);

  const changeTool = (t: Tool) => {
    setTool(t);
    setSplitPoints([]);
    setSplitTarget(null);
    setMergePicks([]);
    setSelection(null);
  };

  const jumpToRegion = useCallback((id: string) => {
    setTool('select');
    setMergePicks([]);
    setSplitPoints([]);
    setSplitTarget(null);
    setSelection({ kind: 'region', id });
    workbench.logNeighborQuery(id, '检查器邻区跳转');
  }, []);

  const handleRowClick = (id: string) => {
    if (tool === 'merge') {
      setMergePicks((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (prev.length >= 2) return [prev[1], id];
        return [...prev, id];
      });
      setSelection({ kind: 'region', id });
      return;
    }
    if (tool === 'split') {
      showToast('折线分区请先用边的命中条点击起点，再点击区域内部添加折点');
      return;
    }
    setSelection({ kind: 'region', id });
    workbench.logNeighborQuery(id, '区域清单选择');
  };

  const handleRegionClick = (rid: string, world: Pt) => {
    if (tool === 'merge') {
      handleRowClick(rid);
      return;
    }
    if (tool === 'split') {
      if (splitPoints.length === 0) {
        showToast('请先点击一条边的内部作为折线起点（边有较宽的透明命中条）');
        return;
      }
      const cls = classifyPoint(doc, world);
      const inside = cls.regions.filter((r) => r.relation === 'inside');
      if (inside.length !== 1) {
        showToast(`该点精确判定不在任一区域内部（inside=${inside.map((r) => r.id).join(',') || '无'}）；请点击目标区域内部`);
        return;
      }
      const targetId = inside[0].id;
      if (splitTarget && splitTarget !== targetId) {
        const name = doc.regions.find((r) => r.id === splitTarget)?.name ?? splitTarget;
        showToast(`折线其余部分必须严格位于同一区域；已锁定「${name}」，不能跨入别的区`);
        return;
      }
      setSplitTarget(targetId);
      setSplitPoints((prev) => [...prev, world]);
      return;
    }
    setSelection({ kind: 'region', id: rid });
    workbench.logNeighborQuery(rid, '画布点选区域');
  };

  const handleEdgeClick = (entry: ReturnType<typeof buildEdgeTable>[number], world: Pt) => {
    if (tool !== 'split') {
      workbench.recordEdgePick(entry);
      setSelection({ kind: 'edge', key: entry.key });
      return;
    }
    // 切分端点：把指针位置精确正交投影到被点边，得到严格位于边上的有理点
    const proj = projectOntoSegment(world, entry.a, entry.b);
    const q = proj.q;
    if (ptEq(q, entry.a) || ptEq(q, entry.b) || proj.t.sign() === 0 || proj.t.cmp(Rat.ONE) === 0) {
      showToast('切分端点必须落在边的内部，请避开已有顶点');
      return;
    }
    if (splitPoints.length === 0) {
      setSplitPoints([q]);
      setSplitTarget(null);
      setSelection({ kind: 'edge', key: entry.key });
      showToast('起点已落在边上；点击目标区域内部添加折点（也可直接点击另一条边完成直线切分）');
      return;
    }
    // 完成折线：确定目标区域（有内部折点用锁定值；直线切分取两端边共同所属的唯一区）
    let targetId = splitTarget;
    if (!targetId) {
      const aCls = classifyPoint(doc, splitPoints[0]);
      const bCls = classifyPoint(doc, q);
      const aBoundary = new Set(aCls.regions.filter((r) => r.relation === 'boundary').map((r) => r.id));
      const common = bCls.regions.filter((r) => r.relation === 'boundary' && aBoundary.has(r.id)).map((r) => r.id);
      if (common.length === 1) targetId = common[0];
      else {
        showToast(common.length === 0
          ? '首尾两条边不属于同一个区域；折线必须位于单一区域内部'
          : '首尾边同时属于多个区域，请先点击区域内部指定切分目标侧');
        return;
      }
    }
    const points = [...splitPoints, q];
    const opId = `OP-UI-SPLIT-${Date.now().toString(36)}`;
    const res = workbench.split({ regionId: targetId, points, opId, source: 'ui-split' });
    if (res.ok) {
      const created = res.doc.regions.find((r) => r.lineage.opId === opId);
      setSplitPoints([]);
      setSplitTarget(null);
      setTool('select');
      if (created) setSelection({ kind: 'region', id: created.id });
      showToast(`切分成功：${res.events.find((e) => e.kind === 'info')?.message ?? '已提交'}`);
    }
    // 失败时 workbench.state.error 会弹 toast，草稿保留以便修改
  };

  const handleMerge = () => {
    if (mergePicks.length !== 2) return;
    const opId = `OP-UI-MERGE-${Date.now().toString(36)}`;
    const res = workbench.merge({ regionIds: [mergePicks[0], mergePicks[1]], opId });
    if (res.ok) {
      const merged = res.doc.regions.find((r) => r.lineage.opId === opId);
      setMergePicks([]);
      setTool('select');
      if (merged) setSelection({ kind: 'region', id: merged.id });
      showToast(res.events.find((e) => e.kind === 'info')?.message ?? '合并成功');
    }
  };

  const handleVertexMove = useCallback((vid: string, world: Pt) => {
    const preview = proposeVertexMove(workbench.state.doc, vid, world);
    if ('code' in preview) {
      setDrag(null);
      return;
    }
    setDrag({ vid, candidate: preview.candidate, report: preview.report });
  }, []);

  const handleVertexEnd = (moved: boolean) => {
    // 纯点击顶点（未移动）只完成选择，不产生零位移历史条目
    if (drag && moved) {
      if (drag.report.ok) {
        const v = drag.candidate.vertices[drag.vid];
        const res = workbench.dragVertex(drag.vid, { x: v.x, y: v.y }, `OP-UI-DRAG-${Date.now().toString(36)}`);
        if (res.ok) setSelection({ kind: 'vertex', id: drag.vid });
        else showToast(res.error.message);
      } else {
        showToast(`拖动候选未通过校验，原稿保留：${drag.report.errors[0] ?? '拓扑非法'}`);
      }
    }
    setDrag(null);
  };

  const handleVertexCancel = () => setDrag(null);

  const handleExport = () => {
    const json = serializeDoc(doc);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = sourceFileName(doc);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    workbench.logInfo('persist', `导出源工程 JSON：${a.download}（精确分数与拓扑）`);
    showToast('已导出源工程 JSON（精确分数 + 拓扑 + 身份注册表）');
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseDoc(text);
      const rebuilt = rebuildAndVerify(parsed);
      if (!rebuilt.report.ok) {
        showToast(`导入工程校验未通过：${rebuilt.report.errors.slice(0, 3).join('；')}`);
        return;
      }
      workbench.loadDoc(parsed, `导入源工程「${parsed.name}」并独立重建环/共边表（探针覆盖 ${rebuilt.report.probe?.ok ? '通过' : '未通过'}）`);
      setSelection(null);
      setTool('select');
      setSplitPoints([]);
      setMergePicks([]);
      showToast(`导入成功：${parsed.regions.length} 个区域，拓扑与精确覆盖校验通过`);
    } catch (e) {
      showToast(`导入失败：${(e as Error).message}`);
    }
  };

  const handleSaveIdb = async () => {
    const r = await workbench.saveNamed();
    showToast(r.ok ? `已保存到 IndexedDB（工程 id ${doc.id}）` : `保存失败：${r.error}`);
  };

  const handleDemo = async () => {
    setDemoStep('准备中…');
    const ok = await workbench.runCanonicalDemo((label) => setDemoStep(label));
    setDemoStep(null);
    if (ok) {
      setTool('select');
      setSelection({ kind: 'region', id: CANONICAL.ids.mergedMid });
      setLeftTab('regions');
      showToast('基准流程完成：三条竖带 → 中带横分 → 拖点 → 邻区查询 → 合并；总面积精确为 72');
    } else {
      showToast('基准演练中途被拒绝（详见审计日志），当前原稿保留');
    }
  };

  // 快捷键：撤销/重做/Esc/Backspace
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (typing) return;
        e.preventDefault();
        if (e.shiftKey) workbench.redo();
        else workbench.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (typing) return;
        e.preventDefault();
        workbench.redo();
        return;
      }
      if (e.key === 'Escape') {
        if (showRaster) { setShowRaster(false); return; }
        if (showSaved) { setShowSaved(false); return; }
        if (showVerify) { setShowVerify(false); return; }
        if (drag) { setDrag(null); return; }
        if (splitPoints.length > 0) { setSplitPoints([]); setSplitTarget(null); return; }
        if (mergePicks.length > 0) { setMergePicks([]); return; }
        setSelection(null);
        return;
      }
      if (e.key === 'Backspace' && tool === 'split' && !typing && splitPoints.length > 0) {
        e.preventDefault();
        setSplitPoints((p) => p.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tool, splitPoints.length, mergePicks.length, drag, showSaved, showVerify, showRaster]);

  const saveLabel =
    state.saveState === 'saving' ? '自动保存中…' : state.saveState === 'saved' ? `已自动保存 ${state.savedAt ? new Date(state.savedAt).toLocaleTimeString() : ''}` : state.saveState === 'error' ? '保存异常' : '未保存';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
            <rect x="2" y="2" width="30" height="30" rx="5" fill="#eef2ff" stroke="#4f46e5" strokeWidth="1.6" />
            <path d="M12 2 L12 32 M22 2 L22 32 M2 17 L32 17" stroke="#4f46e5" strokeWidth="1.4" />
            <circle cx="12" cy="17" r="2.4" fill="#dc2626" />
            <circle cx="22" cy="17" r="2.4" fill="#059669" />
          </svg>
          <div className="brand-text">
            <h1>有理平面分区编辑台</h1>
            <span>Exact-Rational Subdivision Workbench · React + TypeScript + SVG + IndexedDB · 虚构地块，不连在线地图</span>
          </div>
        </div>

        <input
          className="project-name-input"
          key={doc.id}
          defaultValue={doc.name}
          aria-label="工程名称"
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== doc.name) workbench.setProjectName(v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />

        <div className="tool-segment" role="group" aria-label="编辑工具">
          <button type="button" className={tool === 'select' ? 'active' : ''} onClick={() => changeTool('select')} title="选择 / 拖顶点">
            <span className="tool-ico">➤</span> 选择
          </button>
          <button type="button" className={tool === 'split' ? 'active' : ''} onClick={() => changeTool('split')} title="有理折线分区">
            <span className="tool-ico">✂</span> 折线分区
          </button>
          <button type="button" className={tool === 'merge' ? 'active' : ''} onClick={() => changeTool('merge')} title="合并两个共边区域">
            <span className="tool-ico">⧉</span> 合并
          </button>
        </div>

        <div className="history-btns">
          <button type="button" className="icon-btn" onClick={() => workbench.undo()} disabled={state.past.length === 0} title="撤销 Ctrl/⌘+Z">↶ 撤销</button>
          <button type="button" className="icon-btn" onClick={() => workbench.redo()} disabled={state.future.length === 0} title="重做 Ctrl/⌘+Shift+Z">↷ 重做</button>
        </div>

        <div className="header-actions">
          <button type="button" className="btn btn-primary" onClick={handleDemo} disabled={state.demoRunning}>
            {state.demoRunning ? `演练中：${demoStep ?? ''}` : '▶ 基准演练（题目流程）'}
          </button>
          <button type="button" className="btn" onClick={() => setShowRaster(true)} title="按精确面积把分区栅格化为覆盖分数/类别/PNG/JSON">▦ 面积栅格导出</button>
          <button type="button" className="btn" onClick={() => setShowVerify(true)}>✔ 交付核验</button>
          <button type="button" className="btn" onClick={handleSaveIdb}>💾 保存 IDB</button>
          <button type="button" className="btn" onClick={() => setShowSaved(true)}>📂 已存工程</button>
          <button type="button" className="btn" onClick={handleExport}>⬇ 导出 JSON</button>
          <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>⬆ 导入 JSON</button>
          <button type="button" className="btn btn-ghost" onClick={() => { if (window.confirm('新建工程将清空当前撤销栈（IndexedDB 自动保存草稿会被新工程覆盖，命名保存的工程不受影响）。继续？')) workbench.newProject(); }}>新建</button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <div className="workspace">
        <aside className="left-panel">
          <div className="tabs">
            <button type="button" className={leftTab === 'regions' ? 'active' : ''} onClick={() => setLeftTab('regions')}>区域清单</button>
            <button type="button" className={leftTab === 'audit' ? 'active' : ''} onClick={() => setLeftTab('audit')}>审计 / 关系</button>
          </div>
          <div className="left-scroll">
            {leftTab === 'regions' ? (
              <RegionPanel
                doc={doc}
                selection={selection}
                tool={tool}
                mergePicks={mergePicks}
                mergeReady={mergeReady}
                onRowClick={handleRowClick}
                onColor={(id, color) => workbench.setRegionColor(id, color)}
                onRename={(id, name) => workbench.renameRegion(id, name)}
                onMerge={handleMerge}
                onCancelMerge={() => { setMergePicks([]); setTool('select'); }}
              />
            ) : (
              <AuditPanel />
            )}
          </div>
        </aside>

        <main className="canvas-area">
          <MapCanvas
            doc={doc}
            tool={tool}
            selection={selection}
            splitPoints={splitPoints}
            mergePicks={mergePicks}
            drag={drag}
            onSelect={(s) => setSelection(s)}
            onBackground={() => setSelection(null)}
            onEdgeClick={handleEdgeClick}
            onRegionClick={handleRegionClick}
            onVertexMove={handleVertexMove}
            onVertexEnd={handleVertexEnd}
            onVertexCancel={handleVertexCancel}
          />
          <footer className="statusbar">
            <span className={`status-dot ${liveReport.ok ? 'ok' : 'bad'}`} />
            <span>{liveReport.ok ? '拓扑校验通过：域覆盖恰一次、无填缝/重叠' : `校验问题 ${liveReport.errors.length} 项`}</span>
            <span className="status-sep">|</span>
            <span className="mono">rev {doc.revision}</span>
            <span className="status-sep">|</span>
            <span>{doc.regions.length} 区 · {Object.keys(doc.vertices).length} 顶点 · {liveReport.innerEdgeCount} 内边 / {liveReport.outerEdgeCount} 外边</span>
            <span className="status-spacer" />
            {state.demoRunning && demoStep && <span className="demo-step">{demoStep}</span>}
            <span className="save-state">{saveLabel}</span>
          </footer>
        </main>

        <Inspector
          doc={doc}
          selection={selection}
          onJumpRegion={jumpToRegion}
          onSelectEdge={(key) => setSelection({ kind: 'edge', key })}
          onSelectVertex={(id) => setSelection({ kind: 'vertex', id })}
        />
      </div>

      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button type="button" className="icon-btn" onClick={() => setToast(null)}>✕</button>
        </div>
      )}

      <SavedProjectsModal open={showSaved} onClose={() => setShowSaved(false)} onOpened={() => setSelection(null)} />
      <VerifyModal open={showVerify} onClose={() => setShowVerify(false)} />
      <RasterModal open={showRaster} onClose={() => setShowRaster(false)} />
    </div>
  );
}
