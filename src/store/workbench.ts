/**
 * 工作台状态：当前工程文档 + 撤销/重做快照栈 + 审计日志 + IndexedDB 自动保存。
 * 框架无关的可观察类，React 经 useSyncExternalStore 订阅。
 * 所有几何变更都走 core 的事务操作（整候选校验通过才进入 doc）。
 */
import { useSyncExternalStore } from 'react';
import type { ProjectDoc } from '../core/model';
import { createInitialProject } from '../core/project';
import { AuditLog, GeometryJobRunner } from '../core/audit';
import { cloneDoc } from '../core/serialize';
import {
  buildEdgeTable,
  neighborsOf,
  type EdgeTableEntry,
} from '../core/topology';
import {
  commitRegionMeta,
  commitVertexMove,
  mergeRegions,
  splitRegionByPolyline,
  type MergeRequest,
  type OpResult,
  type SplitRequest,
} from '../core/ops';
import {
  canonicalInitialDoc,
  stepDragMiddlePoint,
  stepMiddleHorizontal,
  stepMergeMiddle,
  stepVertical4,
  stepVertical8,
  canonicalNeighborQuery,
} from '../core/scenario';
import { runAllChecks, type CheckResult } from '../core/verification';
import { autosaveDoc, loadAutosave, saveProjectDoc } from './idb';

export type SaveState = 'loading' | 'idle' | 'saving' | 'saved' | 'error';

export interface WorkbenchState {
  doc: ProjectDoc;
  past: ProjectDoc[];
  future: ProjectDoc[];
  auditTick: number;
  saveState: SaveState;
  savedAt: string | null;
  error: string | null;
  busy: boolean;
  demoRunning: boolean;
}

const HISTORY_LIMIT = 100;

class Workbench {
  state: WorkbenchState;
  readonly audit = new AuditLog();
  readonly jobRunner = new GeometryJobRunner();
  private listeners = new Set<() => void>();
  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private initStarted = false;

  constructor() {
    this.state = {
      doc: createInitialProject(),
      past: [],
      future: [],
      auditTick: 0,
      saveState: 'loading',
      savedAt: null,
      error: null,
      busy: false,
      demoRunning: false,
    };
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): WorkbenchState => this.state;

  private patch(p: Partial<WorkbenchState>): void {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }

  private bumpAudit(): void {
    this.patch({ auditTick: this.state.auditTick + 1 });
  }

  /** 启动时从 IndexedDB 恢复自动保存；无则使用初始 12×6 单区域工程。 */
  async init(): Promise<void> {
    if (this.initStarted) return;
    this.initStarted = true;
    try {
      const auto = await loadAutosave();
      if (auto) {
        this.patch({ doc: auto, saveState: 'saved', savedAt: auto.updatedAt });
        this.audit.add('persist', `已从 IndexedDB 恢复上次工程（revision ${auto.revision}，${auto.regions.length} 个区域）`);
      } else {
        this.audit.add('info', '本地工作区就绪：初始为 12×6 有理闭矩形，仅一个区域');
        this.patch({ saveState: 'idle' });
      }
    } catch (err) {
      this.audit.add('error', `IndexedDB 恢复失败，使用初始工程：${(err as Error).message}`);
      this.patch({ saveState: 'idle' });
    }
    this.bumpAudit();
  }

  clearError(): void {
    this.patch({ error: null });
  }

  /** 记录一条自定义审计（如导出文件），并刷新审计面板。 */
  logInfo(kind: 'persist' | 'info' | 'validate', message: string): void {
    this.audit.add(kind, message, { revision: this.state.doc.revision });
    this.bumpAudit();
  }

  private scheduleAutosave(): void {
    if (this.autosaveTimer) clearTimeout(this.autosaveTimer);
    this.patch({ saveState: 'saving' });
    this.autosaveTimer = setTimeout(() => {
      autosaveDoc(this.state.doc)
        .then(() => this.patch({ saveState: 'saved', savedAt: new Date().toISOString() }))
        .catch((err) => this.patch({ saveState: 'error', error: `自动保存失败：${(err as Error).message}` }));
    }, 500);
  }

  /** 把一个 core 操作结果提交进历史与审计。失败只记录，不改动 doc。 */
  private commitResult(res: OpResult, label: string): boolean {
    if (!res.ok) {
      this.patch({ error: res.error.message });
      this.audit.add('error', `${label}被拒绝：${res.error.message}`);
      this.bumpAudit();
      return false;
    }
    const { doc, events } = res;
    const past = [...this.state.past, this.state.doc].slice(-HISTORY_LIMIT);
    this.patch({ doc, past, future: [], error: null });
    this.audit.add('op', label, { revision: doc.revision });
    for (const ev of events) {
      this.audit.add(ev.kind === 'repair' ? 'repair' : 'info', ev.message, {
        edgeId: ev.edgeIds?.[0],
        regionIds: undefined,
        revision: doc.revision,
      });
    }
    this.bumpAudit();
    this.scheduleAutosave();
    return true;
  }

  split(req: SplitRequest): OpResult {
    const res = splitRegionByPolyline(this.state.doc, req);
    this.commitResult(res, `折线分区（目标 ${req.regionId}）`);
    return res;
  }

  merge(req: MergeRequest): OpResult {
    const res = mergeRegions(this.state.doc, req);
    this.commitResult(res, `合并区域 ${req.regionIds.join(' + ')}`);
    return res;
  }

  dragVertex(vertexId: string, pos: Parameters<typeof commitVertexMove>[2], opId?: string): OpResult {
    const res = commitVertexMove(this.state.doc, vertexId, pos, opId);
    this.commitResult(res, `拖动顶点 ${vertexId}`);
    return res;
  }

  renameRegion(regionId: string, name: string): void {
    const res = commitRegionMeta(this.state.doc, regionId, { name });
    this.commitResult(res, `重命名区域 ${regionId} → ${name}`);
  }

  setRegionColor(regionId: string, color: string): void {
    const res = commitRegionMeta(this.state.doc, regionId, { color });
    this.commitResult(res, `设置区域颜色 ${regionId} ${color}`);
  }

  setProjectName(name: string): void {
    const doc = cloneDoc(this.state.doc);
    doc.name = name;
    doc.updatedAt = new Date().toISOString();
    doc.revision += 1;
    this.patch({ doc });
    this.audit.add('op', `工程重命名为「${name}」`, { revision: doc.revision });
    this.bumpAudit();
    this.scheduleAutosave();
  }

  undo(): void {
    const { past, future, doc } = this.state;
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    this.patch({ doc: prev, past: past.slice(0, -1), future: [doc, ...future].slice(0, HISTORY_LIMIT), error: null });
    this.audit.add('op', `撤销（回到 revision ${prev.revision}）`, { revision: prev.revision });
    this.bumpAudit();
    this.scheduleAutosave();
  }

  redo(): void {
    const { past, future, doc } = this.state;
    if (future.length === 0) return;
    const next = future[0];
    this.patch({ doc: next, past: [...past, doc].slice(-HISTORY_LIMIT), future: future.slice(1), error: null });
    this.audit.add('op', `重做（到 revision ${next.revision}）`, { revision: next.revision });
    this.bumpAudit();
    this.scheduleAutosave();
  }

  /** 整体载入一份文档（新建/导入/打开/演练重置）。 */
  loadDoc(doc: ProjectDoc, label: string, resetHistory = true): void {
    this.jobRunner.invalidate();
    this.patch({
      doc,
      past: resetHistory ? [] : this.state.past,
      future: [],
      error: null,
    });
    this.audit.add('op', label, { revision: doc.revision });
    this.bumpAudit();
    this.scheduleAutosave();
  }

  newProject(): void {
    this.loadDoc(createInitialProject({ now: new Date().toISOString() }), '新建空白 12×6 工程（初始单区域）');
  }

  async saveNamed(): Promise<{ ok: boolean; error?: string }> {
    try {
      await saveProjectDoc(this.state.doc);
      this.patch({ saveState: 'saved', savedAt: new Date().toISOString() });
      this.audit.add('persist', `工程「${this.state.doc.name}」已写入 IndexedDB（id=${this.state.doc.id}）`, {
        revision: this.state.doc.revision,
      });
      this.bumpAudit();
      return { ok: true };
    } catch (err) {
      const message = (err as Error).message;
      this.patch({ saveState: 'error', error: `保存到 IndexedDB 失败：${message}` });
      this.audit.add('error', `IndexedDB 保存失败：${message}`);
      this.bumpAudit();
      return { ok: false, error: message };
    }
  }

  /** 记录一次真实共边访问（画布点边）。 */
  recordEdgePick(entry: EdgeTableEntry): void {
    this.audit.recordEdgeAccess(entry, '画布点选边', this.state.doc.revision);
    this.bumpAudit();
  }

  /** 区域选择/邻区跳转时的邻接查询：逐条访问相关共边并累计计数。 */
  logNeighborQuery(regionId: string, source = '区域清单/检查器'): void {
    const nbs = neighborsOf(this.state.doc, regionId);
    this.audit.recordNeighborQuery(regionId, nbs, this.state.doc.revision);
    const table = buildEdgeTable(this.state.doc);
    for (const e of table) {
      if (e.uses.some((u) => u.regionId === regionId) && e.uses.length === 2) {
        this.audit.recordEdgeAccess(e, source, this.state.doc.revision);
      }
    }
    this.bumpAudit();
  }

  /**
   * 一键执行题目基准流程（每步独立提交，可逐步撤销）。
   * 返回最终文档与是否成功；UI 负责设置选择。
   */
  async runCanonicalDemo(onStep?: (label: string) => void): Promise<boolean> {
    if (this.state.demoRunning) return false;
    this.patch({ demoRunning: true, error: null });
    try {
      this.loadDoc(canonicalInitialDoc(), '基准演练：载入 12×6 初始域');
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const steps: Array<{ label: string; run: (d: ProjectDoc) => OpResult }> = [
        { label: '① x=4 竖切 → 西带/东余带', run: stepVertical4 },
        { label: '② x=8 竖切 → 三条竖带', run: stepVertical8 },
        { label: '③ 中带 y=3 横分（T 接共享顶点传播）', run: stepMiddleHorizontal },
        { label: '④ 拖动中部共享点 V-MW → (9/2, 5/2)', run: stepDragMiddlePoint },
      ];
      for (const s of steps) {
        onStep?.(s.label);
        const res = s.run(this.state.doc);
        if (!res.ok) {
          this.commitResult(res, `基准演练 ${s.label}`);
          return false;
        }
        this.commitResult(res, `基准演练：${s.label}`);
        await wait(260);
      }
      // ⑤ 查询所有邻区与中部点接边（真实访问留痕）
      const q = canonicalNeighborQuery(this.state.doc);
      for (const e of q.edgesAtMiddlePoint) {
        this.audit.recordEdgeAccess(e, '基准演练·中部共享点查询', this.state.doc.revision);
      }
      for (const [rid, nbs] of Object.entries(q.neighborsByRegion)) {
        this.audit.recordNeighborQuery(rid, nbs, this.state.doc.revision);
      }
      this.bumpAudit();
      onStep?.('⑤ 查询所有邻区（见审计面板）');
      await wait(260);
      // ⑥ 合并两中块
      onStep?.('⑥ 合并两个中块');
      const merge = stepMergeMiddle(this.state.doc);
      if (!merge.ok) {
        this.commitResult(merge, '基准演练 ⑥ 合并');
        return false;
      }
      this.commitResult(merge, '基准演练：⑥ 合并两中块 → 中带（合并），总面积 72');
      this.audit.add('info', '基准演练完成：西 51/2 + 中合并 45/2 + 东 24 = 72（精确），拓扑无缝校验通过');
      this.bumpAudit();
      return true;
    } finally {
      this.patch({ demoRunning: false });
    }
  }

  /** 运行 35 项交付核验；带版本守卫，文档在运行期间变更则结果作废不回填。 */
  async runVerification(): Promise<CheckResult[] | null> {
    const rev = this.state.doc.revision;
    this.patch({ busy: true });
    const outcome = await this.jobRunner.submit(rev, async () => {
      await new Promise((r) => setTimeout(r, 120));
      return runAllChecks();
    });
    this.patch({ busy: false });
    if (outcome.status !== 'applied') {
      this.audit.add('stale-job', `核验作业基于 revision ${outcome.revision} 但已有更新作业，结果丢弃`);
      this.bumpAudit();
      return null;
    }
    if (this.state.doc.revision !== rev) {
      this.audit.add(
        'stale-job',
        `核验结果基于 revision ${rev}，当前文档已是 revision ${this.state.doc.revision}：旧几何任务结果不得回填，已丢弃，请重新核验`,
        { revision: rev },
      );
      this.bumpAudit();
      return null;
    }
    this.audit.add('validate', `交付核验完成：${outcome.value.filter((c) => c.pass).length}/${outcome.value.length} 项通过`, { revision: rev });
    this.bumpAudit();
    return outcome.value;
  }
}

export const workbench = new Workbench();

export function useWorkbench(): WorkbenchState {
  return useSyncExternalStore(workbench.subscribe, workbench.getSnapshot, workbench.getSnapshot);
}
