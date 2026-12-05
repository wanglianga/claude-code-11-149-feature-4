/**
 * 题目规定的基准演练流程（与 UI「一键基准演练」、scripts/verify-scenario.ts、
 * vitest 共用同一份确定性步骤，全部使用精确有理坐标与稳定 id）：
 *
 *  1. 12×6 域，初始一个区域；
 *  2. x=4、x=8 两条竖切 → 三条竖带（西 24 / 中 24 / 东 24）；
 *  3. 中带在 y=3 横分 → 中带·南 12、中带·北 12（切端点成为 T 接共享顶点，
 *     并传播切进西带/东带的环）；
 *  4. 拖动中部共享点 V-MW：(4,3) → (9/2, 5/2)（非轴对齐有理移动，
 *     所有相邻环一起变形，总面积仍 72）；
 *  5. 查询所有邻区 / 中部共享点的三条接边；
 *  6. 明确合并两个中块 → 中带（合并），删除内部共边 V-ME|V-MW 并留来源。
 *
 * 最终面积：西 51/2 + 中合并 45/2 + 东 24 = 72。
 */
import { R } from './rat';
import { pt } from './geom';
import { createInitialProject } from './project';
import {
  commitVertexMove,
  mergeRegions,
  splitRegionByPolyline,
  type OpResult,
} from './ops';
import { edgesAtVertex, neighborsOf } from './topology';
import type { ProjectDoc } from './model';

export const CANONICAL = {
  projectId: 'proj-canonical-12x6',
  domainName: '基准域 12×6（三条竖带→中带横分→拖点→合并）',
  ids: {
    cBL: 'V-D00', cBR: 'V-D10', cTR: 'V-D11', cTL: 'V-D01',
    b4: 'V-B4', t4: 'V-T4', b8: 'V-B8', t8: 'V-T8',
    mw: 'V-MW', me: 'V-ME',
    west: 'R-W',
    rest1: 'R-REST',
    east: 'R-E',
    mid: 'R-M',
    midSouth: 'R-M-S',
    midNorth: 'R-M-N',
    mergedMid: 'R-MG',
  },
  dragTarget: { x: R(9, 2), y: R(5, 2) },
  expectedFinalAreas: {
    'R-W': { n: '51', d: '2' },
    'R-MG': { n: '45', d: '2' },
    'R-E': { n: '24', d: '1' },
    total: { n: '72', d: '1' },
  },
};

export function canonicalInitialDoc(): ProjectDoc {
  return createInitialProject({
    id: CANONICAL.projectId,
    name: CANONICAL.domainName,
    width: R(12),
    height: R(6),
    cornerIds: [CANONICAL.ids.cBL, CANONICAL.ids.cBR, CANONICAL.ids.cTR, CANONICAL.ids.cTL],
    regionId: 'R-DOMAIN',
    regionName: '全域地块',
    color: '#7c9eff',
    now: '2026-01-01T00:00:00.000Z',
  });
}

/** 步骤 1：x=4 竖切，分出西带与东余带。 */
export function stepVertical4(doc: ProjectDoc): OpResult {
  const I = CANONICAL.ids;
  return splitRegionByPolyline(doc, {
    opId: 'OP-CUT-V4',
    source: 'canonical',
    regionId: 'R-DOMAIN',
    points: [pt(R(4), R(0)), pt(R(4), R(6))],
    ids: {
      a: I.b4,
      b: I.t4,
      regionFirst: I.rest1, // 弧侧（右）= 东余带
      regionSecond: I.west, // 弧侧（左）= 西带
      nameFirst: '东余带',
      nameSecond: '西带',
      colorFirst: '#ffb86b',
      colorSecond: '#7c9eff',
    },
  });
}

/** 步骤 2：x=8 竖切东余带，分出东带与中带。 */
export function stepVertical8(doc: ProjectDoc): OpResult {
  const I = CANONICAL.ids;
  return splitRegionByPolyline(doc, {
    opId: 'OP-CUT-V8',
    source: 'canonical',
    regionId: I.rest1,
    points: [pt(R(8), R(0)), pt(R(8), R(6))],
    ids: {
      a: I.b8,
      b: I.t8,
      regionFirst: I.east, // 右 = 东带
      regionSecond: I.mid, // 左 = 中带
      nameFirst: '东带',
      nameSecond: '中带',
      colorFirst: '#7ee0a8',
      colorSecond: '#b79cff',
    },
  });
}

/** 步骤 3：中带 y=3 横分；端点 V-MW/V-ME 切在两条竖共边内部并传播邻环。 */
export function stepMiddleHorizontal(doc: ProjectDoc): OpResult {
  const I = CANONICAL.ids;
  return splitRegionByPolyline(doc, {
    opId: 'OP-CUT-MID-H',
    source: 'canonical',
    regionId: I.mid,
    points: [pt(R(4), R(3)), pt(R(8), R(3))],
    ids: {
      a: I.mw,
      b: I.me,
      regionFirst: I.midSouth, // 边界弧 a→b 下方弧 = 南块
      regionSecond: I.midNorth, // 北块
      nameFirst: '中带·南',
      nameSecond: '中带·北',
      colorFirst: '#f28bb8',
      colorSecond: '#6fd8e0',
    },
  });
}

/** 步骤 4：拖动中部 T 接共享点 V-MW 到 (9/2, 5/2)。 */
export function stepDragMiddlePoint(doc: ProjectDoc): OpResult {
  return commitVertexMove(doc, CANONICAL.ids.mw, CANONICAL.dragTarget, 'OP-DRAG-MW');
}

/** 步骤 5：邻区/接边查询（纯读，返回结构化结果并可记录访问）。 */
export function canonicalNeighborQuery(doc: ProjectDoc) {
  const I = CANONICAL.ids;
  return {
    neighborsByRegion: {
      [I.west]: neighborsOf(doc, I.west),
      [I.midSouth]: neighborsOf(doc, I.midSouth),
      [I.midNorth]: neighborsOf(doc, I.midNorth),
      [I.east]: neighborsOf(doc, I.east),
    },
    edgesAtMiddlePoint: edgesAtVertex(doc, I.mw),
  };
}

/** 步骤 6：合并两个中块。 */
export function stepMergeMiddle(doc: ProjectDoc): OpResult {
  const I = CANONICAL.ids;
  return mergeRegions(doc, {
    opId: 'OP-MERGE-MID',
    regionIds: [I.midSouth, I.midNorth],
    mergedId: I.mergedMid,
    name: '中带（合并）',
    color: '#b79cff',
  });
}

export interface CanonicalChainResult {
  doc: ProjectDoc;
  stepResults: Array<{ label: string; result: OpResult }>;
  query: ReturnType<typeof canonicalNeighborQuery> | null;
  allOk: boolean;
}

/** 在一份全新初始文档上顺序执行完整基准流程（查询夹在拖点与合并之间）。 */
export function runCanonicalChain(): CanonicalChainResult {
  let doc = canonicalInitialDoc();
  const steps: Array<{ label: string; run: (d: ProjectDoc) => OpResult }> = [
    { label: '竖切 x=4', run: stepVertical4 },
    { label: '竖切 x=8', run: stepVertical8 },
    { label: '中带横分 y=3', run: stepMiddleHorizontal },
    { label: '拖动中部共享点', run: stepDragMiddlePoint },
  ];
  const stepResults: Array<{ label: string; result: OpResult }> = [];
  let allOk = true;
  for (const s of steps) {
    const result = s.run(doc);
    stepResults.push({ label: s.label, result });
    if (!result.ok) {
      allOk = false;
      return { doc, stepResults, query: null, allOk };
    }
    doc = result.doc;
  }
  const query = canonicalNeighborQuery(doc);
  const merge = stepMergeMiddle(doc);
  stepResults.push({ label: '合并两中块', result: merge });
  if (!merge.ok) {
    allOk = false;
    return { doc, stepResults, query, allOk };
  }
  doc = merge.doc;
  return { doc, stepResults, query, allOk };
}
