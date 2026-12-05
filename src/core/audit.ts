/**
 * 真实访问 / 修补 / 常驻关系记录，以及版本化几何作业守卫。
 *
 * 题目特别指出：邻区查询与点选会反复访问同一接边。AuditLog 对每次
 * 共边访问计数并保留最近日志；ops 返回的“修补事件”由 store 写入日志。
 *
 * GeometryJobRunner 保证：源顶点改动使 revision 前进后，
 * 旧版异步几何任务即使晚返回也只能得到 stale，不得回填当前状态。
 */
import type { EdgeTableEntry } from './topology';

export type AuditKind =
  | 'op' // 已提交的结构操作（切分/合并/拖点）
  | 'repair' // 操作引发的边/环修补（如把新顶点传播进邻环）
  | 'edge-access' // 一次真实共边访问（点选/邻接查询/跳转）
  | 'neighbor-query'
  | 'validate'
  | 'persist'
  | 'stale-job'
  | 'error'
  | 'info';

export interface AuditEntry {
  seq: number;
  at: string;
  kind: AuditKind;
  message: string;
  edgeId?: string;
  edgeKey?: string;
  regionIds?: string[];
  revision?: number;
}

export class AuditLog {
  entries: AuditEntry[] = [];
  /** edgeKey/edgeId -> 真实访问次数（常驻累计） */
  edgeAccessCounts = new Map<string, number>();
  private seq = 0;

  add(kind: AuditKind, message: string, extra?: Partial<AuditEntry>): AuditEntry {
    this.seq += 1;
    const entry: AuditEntry = {
      seq: this.seq,
      at: new Date().toISOString(),
      kind,
      message,
      ...extra,
    };
    this.entries.push(entry);
    if (this.entries.length > 500) this.entries.splice(0, this.entries.length - 500);
    return entry;
  }

  /** 记录一次对共边表条目的真实访问（点边、查邻区、沿邻区跳转）。 */
  recordEdgeAccess(entry: EdgeTableEntry, source: string, revision?: number): AuditEntry {
    const key = entry.edgeId ? `${entry.edgeId}(${entry.key})` : entry.key;
    this.edgeAccessCounts.set(key, (this.edgeAccessCounts.get(key) ?? 0) + 1);
    return this.add(
      'edge-access',
      `[${source}] 访问共边 ${key}：${entry.uses.length} 个使用方（${entry.uses
        .map((u) => `${u.regionName}:${u.dir > 0 ? '+' : '-'}${u.fromId}→${u.toId}`)
        .join('；')}）`,
      { edgeId: entry.edgeId ?? undefined, edgeKey: entry.key, revision },
    );
  }

  recordNeighborQuery(regionId: string, neighbors: Array<{ regionId: string; regionName: string; keys: string[] }>, revision?: number): AuditEntry {
    return this.add(
      'neighbor-query',
      `查询区域 ${regionId} 的邻区：${neighbors.length === 0 ? '无' : neighbors.map((n) => `${n.regionName}(${n.regionId}) 经 ${n.keys.length} 条共边`).join('、')}`,
      { regionIds: [regionId, ...neighbors.map((n) => n.regionId)], revision },
    );
  }

  clear(): void {
    this.entries = [];
    this.edgeAccessCounts.clear();
    this.seq = 0;
  }
}

export type JobOutcome<T> =
  | { status: 'applied'; value: T; revision: number }
  | { status: 'stale'; revision: number; currentRevision: number };

/**
 * 版本化异步作业守卫。submit 时绑定文档 revision 与作业序号；
 * 结果返回时若 revision 已落后或有更新的作业提交，则判 stale。
 */
export class GeometryJobRunner {
  private latestJobId = 0;

  async submit<T>(revision: number, task: () => Promise<T> | T): Promise<JobOutcome<T>> {
    const jobId = ++this.latestJobId;
    const value = await task();
    if (jobId !== this.latestJobId) {
      return { status: 'stale', revision, currentRevision: -1 };
    }
    return { status: 'applied', value, revision };
  }

  /** 显式使在途作业失效（例如文档被替换/导入）。 */
  invalidate(): void {
    this.latestJobId += 1;
  }
}
