import type { Pt } from '../core/geom';
import type { ProjectDoc } from '../core/model';
import type { ValidationReport } from '../core/topology';

export type Tool = 'select' | 'split' | 'merge';

export type Selection =
  | { kind: 'region'; id: string }
  | { kind: 'edge'; key: string }
  | { kind: 'vertex'; id: string }
  | null;

/** 拖拽中的候选文档与校验报告（未提交，非法时松手即弃，原稿不动）。 */
export interface DragState {
  vid: string;
  candidate: ProjectDoc;
  report: ValidationReport;
}

export interface SplitDraftState {
  points: Pt[];
  targetRegionId: string | null;
}
