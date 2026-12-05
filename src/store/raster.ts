/**
 * 栅格运行控制器（框架无关可观察类，React 经 useSyncExternalStore 订阅）。
 *
 * 关键纪律：
 *  - start 时对当前 doc 做精确 JSON 快照，整版运行绑定该版本；运行中源文档变化
 *    不影响本运行像素（不拼接不同版像素）；
 *  - 源 revision 一旦前进（拖边提交/撤销/重做/导入/刷新恢复），noteRevision
 *    立即把已有覆盖标记为 stale——“拖边后旧覆盖先失效”，stale/done 之外禁止导出；
 *  - cancel 置信号，运行在整行边界停止，结果为 cancelled（只含已完成行），
 *    UI 与产物层都不得把它当作完整交付。
 */
import { useSyncExternalStore } from 'react';
import type { ProjectDoc } from '../core/model';
import { cloneDoc } from '../core/serialize';
import {
  rasterizeDoc,
  resolveRasterSpec,
  type RasterRunResult,
  type RasterSpecInput,
} from '../core/raster';

export type RasterPhase = 'idle' | 'running' | 'done' | 'cancelled' | 'error' | 'stale';

export interface RasterControllerState {
  phase: RasterPhase;
  run: RasterRunResult | null;
  /** 本次运行绑定的源文档快照（像素检查器与导出都用它） */
  sourceDoc: ProjectDoc | null;
  input: RasterSpecInput | null;
  progress: { doneRows: number; totalRows: number } | null;
  error: string | null;
  /** 使当前运行失效的当前文档 revision（null = 未失效） */
  staleRevision: number | null;
  startedAt: string | null;
}

const INITIAL_STATE: RasterControllerState = {
  phase: 'idle',
  run: null,
  sourceDoc: null,
  input: null,
  progress: null,
  error: null,
  staleRevision: null,
  startedAt: null,
};

export class RasterController {
  state: RasterControllerState = INITIAL_STATE;
  private listeners = new Set<() => void>();
  private signal: { cancelled: boolean } | null = null;
  private runSeq = 0;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): RasterControllerState => this.state;

  private patch(p: Partial<RasterControllerState>): void {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l());
  }

  /** 启动一次整版栅格化；规格非法时进入 error 且不运行。 */
  async start(doc: ProjectDoc, input: RasterSpecInput): Promise<void> {
    const resolved = resolveRasterSpec(input);
    if (!resolved.ok) {
      this.runSeq += 1;
      this.signal = null;
      this.patch({ phase: 'error', error: resolved.message, input, progress: null });
      return;
    }
    const seq = ++this.runSeq;
    this.signal = { cancelled: false };
    const snapshot = cloneDoc(doc);
    this.patch({
      phase: 'running',
      run: null,
      sourceDoc: snapshot,
      input,
      progress: { doneRows: 0, totalRows: resolved.spec.height },
      error: null,
      staleRevision: null,
      startedAt: new Date().toISOString(),
    });
    try {
      const result = await rasterizeDoc(snapshot, resolved.spec, {
        signal: this.signal,
        yieldEveryRows: 4,
        onProgress: (doneRows, totalRows) => {
          if (seq === this.runSeq) this.patch({ progress: { doneRows, totalRows } });
        },
      });
      if (seq !== this.runSeq) return; // 已被更新的一次启动取代
      const invalidatedDuringRun = this.state.staleRevision !== null &&
        this.state.staleRevision !== snapshot.revision;
      const phase: RasterPhase =
        result.status === 'cancelled' ? 'cancelled' : invalidatedDuringRun ? 'stale' : 'done';
      this.patch({
        phase,
        run: result,
        progress: { doneRows: result.stats.completedRows, totalRows: result.spec.height },
      });
    } catch (err) {
      if (seq !== this.runSeq) return;
      this.patch({ phase: 'error', error: `栅格化失败：${(err as Error).message}` });
    }
  }

  /** 请求取消（在当前行完成后的行边界生效）。 */
  cancel(): void {
    if (this.signal) this.signal.cancelled = true;
  }

  /** 源文档 revision 变化时调用：旧覆盖立即失效（运行中则在完成时落为 stale）。 */
  noteRevision(currentRevision: number): void {
    const run = this.state.run;
    if (!run) return;
    if (run.sourceRevision === currentRevision) return;
    if (this.state.phase === 'running') {
      this.patch({ staleRevision: currentRevision });
    } else if (this.state.phase === 'done' || this.state.phase === 'stale') {
      this.patch({ phase: 'stale', staleRevision: currentRevision });
    }
  }

  /** 清空运行结果（关闭弹窗/切换样例时可选）。 */
  reset(): void {
    this.runSeq += 1;
    this.signal = null;
    this.patch(INITIAL_STATE);
  }
}

export const rasterController = new RasterController();

export function useRasterController(): RasterControllerState {
  return useSyncExternalStore(rasterController.subscribe, rasterController.getSnapshot, rasterController.getSnapshot);
}
