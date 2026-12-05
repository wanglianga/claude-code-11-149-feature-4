/**
 * 工程源数据模型（唯一事实来源）。
 *
 * 设计取舍（题目允许的两种方案之一）：
 *  - 区域保存「有向环」（稳定顶点 id 的有序序列，CCW 正面积）；
 *  - 共边表每次由所有环的相邻顶点对重建（buildEdgeTable），
 *    并通过 edgeRegistry / edgeKeyIndex 为每条几何边分配稳定 edgeId；
 *  - 切边时把新共享顶点传播插入到所有引用该顶点对的环（含邻区），
 *    因此 T 接处天然切成共享顶点，不存在“长边跨过 T 点”的缝。
 *
 * SVG 只是这份源数据的图形交付，不能反过来作为几何依据。
 */
import type { Rat } from './rat';

export const PROJECT_FORMAT = 'rational-subdivision-project';
export const PROJECT_FORMAT_VERSION = 1;

export type VertexKind = 'corner' | 'boundary' | 'interior';

export interface Vertex {
  id: string;
  x: Rat;
  y: Rat;
  /** corner = 域四角（禁止拖动）；boundary = 落在域外边界上；interior = 其余 */
  kind: VertexKind;
  note?: string;
}

export interface AreaSnapshot {
  n: string;
  d: string;
}

export interface LineageMergedFrom {
  id: string;
  name: string;
  color: string;
  area: AreaSnapshot;
}

export interface RegionLineage {
  /** seed = 初始全域；split = 由切分产生；merge = 由明确合并产生 */
  bornBy: 'seed' | 'split' | 'merge';
  opId?: string;
  /** split 时的父区域 id（一个） */
  parentId?: string;
  /** merge 时被合并删除的区域身份（两个或更多），永久保来源说明 */
  mergedFrom?: LineageMergedFrom[];
  note?: string;
}

export interface Region {
  id: string;
  /** 稳定区域名（身份是 id；名称可改，设色按 id 持久化） */
  name: string;
  color: string;
  /** CCW 有向环：顶点 id 顺序，不含闭合重复点 */
  ring: string[];
  lineage: RegionLineage;
}

export type EdgeProvenanceKind =
  | 'seed-domain' // 初始域外边界
  | 'split-created' // 切分/切边产生的新边
  | 'split-subdivided' // 旧边被切后保留的分段（来源链）
  | 'cut-chain' // 折线切分产生的内部折线段
  | 'merge-removed'; // 合并后退役的共边

export interface EdgeProvenance {
  kind: EdgeProvenanceKind;
  opId?: string;
  /** 被切分/退役的旧 edgeId */
  fromEdgeId?: string;
  /** 切分位置产生的共享顶点 id */
  atVertexId?: string;
  note?: string;
}

export interface EdgeRecord {
  id: string;
  /** 规范顶点对键：两个顶点 id 按字典序拼接 */
  key: string;
  a: string; // 规范方向端点（key 中的较小 id）
  b: string; // 规范方向端点（key 中的较大 id）
  /** 当前没有任何环使用（如合并删除的共边）；记录保留用于来源追溯 */
  retired: boolean;
  provenance?: EdgeProvenance;
}

export type OpKind =
  | 'create'
  | 'split'
  | 'merge'
  | 'drag-vertex'
  | 'rename'
  | 'color'
  | 'import'
  | 'load';

export interface OpRecord {
  seq: number;
  opId: string;
  kind: OpKind;
  label: string;
  at: string; // ISO 时间戳（仅审计展示，不参与几何）
  regionIds?: string[];
  vertexIds?: string[];
  edgeIds?: string[];
  detail?: string;
}

/** 被删除的区域身份墓碑：只有明确合并（及切分替换）才会写入。 */
export interface RegionTombstone {
  id: string;
  name: string;
  color: string;
  area: AreaSnapshot;
  reason: 'split-replaced' | 'merge-deleted';
  successorIds: string[];
  opId?: string;
  at: string;
  note?: string;
}

export interface DomainRect {
  minX: Rat;
  minY: Rat;
  maxX: Rat;
  maxY: Rat;
}

export interface ProjectDoc {
  format: typeof PROJECT_FORMAT;
  formatVersion: number;
  id: string;
  name: string;
  domain: DomainRect;
  vertices: Record<string, Vertex>;
  regions: Region[];
  /** 稳定边身份注册表（含退役边与来源） */
  edgeRegistry: Record<string, EdgeRecord>;
  /** 规范键 -> edgeId 的冗余索引，便于重建 */
  edgeKeyIndex: Record<string, string>;
  regionGraveyard: RegionTombstone[];
  opLog: OpRecord[];
  /** id 生成计数器 */
  seq: number;
  /** 每次提交 +1；异步几何任务据此判定新旧版本，旧任务不得回填 */
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export function canonicalKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function keyEndpoints(key: string): [string, string] {
  const [a, b] = key.split('|');
  return [a, b];
}

let idCounter = 0;
export function localId(prefix: string): string {
  idCounter += 1;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/** 确定性 id（基准场景/测试用）。 */
export function fixedId(prefix: string, tag: string): string {
  return `${prefix}-${tag}`;
}
