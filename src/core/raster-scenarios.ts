/**
 * 栅格化题面规定的确定性样例（CLI 导出、npm 核验、vitest、UI 一键载入共用）：
 *
 *  D1 单位方域 [0,1]² 被直线 x+y=1 分成两个三角区（端点正是域对角）：
 *     - 1×1 输出：两区各 1/2（完全并列 → 稳定区域号 R-SW 胜）；
 *     - 2×2 输出：左下/右上两角格整区，右下/左上两格各 1/2。
 *  D2 单位方域被 x=1/1000 分成千分之一窄条与余区（走真实 split 事务，拓扑合法）：
 *     - 64×64 与 512×512 导出中窄条每一行首列都有非零精确覆盖
 *       （64 时分数 8/125，512 时 64/125），中心采样会漏掉窄条。
 *  D3 凹形 U 区 + 矩形缺口：单像素横跨两臂时裁剪得到两片，面积合计。
 *  D4 负世界坐标 / 部分域外输出矩形。
 *  D5 共线连续边（基准流程拖 V-MW→(4,2)）。
 */
import { R } from './rat';
import { pt } from './geom';
import { createInitialProject } from './project';
import { syncEdgeRegistry, rebuildAndVerify } from './topology';
import { splitRegionByPolyline, commitVertexMove } from './ops';
import { canonicalInitialDoc, stepVertical4, stepVertical8, stepMiddleHorizontal, CANONICAL } from './scenario';
import type { ProjectDoc, Region } from './model';
import type { RasterSpecInput } from './raster';

export interface RasterScenario {
  id: string;
  title: string;
  doc: ProjectDoc;
  specs: RasterSpecInput[];
}

const NOW = '2026-12-05T00:00:00.000Z';

/** 单位方域 + 对角 x+y=1 两个 CCW 三角区（共享对角顶点即域角，拓扑与探针校验通过）。 */
export function diagonalDoc(): ProjectDoc {
  const doc = createInitialProject({
    id: 'raster-diagonal-x+y=1',
    name: '单位方域·直线 x+y=1 两区',
    width: R(1),
    height: R(1),
    cornerIds: ['V-D00', 'V-D10', 'V-D11', 'V-D01'],
    regionId: 'R-DOMAIN',
    regionName: '初始全域',
    color: '#94a3b8',
    now: NOW,
  });
  const sw: Region = {
    id: 'R-SW',
    name: '西南三角（x+y≤1）',
    color: '#ff0000', // (255,0,0)：混色与四舍五入可精确复算
    ring: ['V-D00', 'V-D10', 'V-D01'], // BL(0,0)→BR(1,0)→TL(0,1)，CCW，面积 1/2
    lineage: { bornBy: 'seed', note: '栅格样例：x+y=1 左下侧三角' },
  };
  const ne: Region = {
    id: 'R-NE',
    name: '东北三角（x+y≥1）',
    color: '#0000ff', // (0,0,255)
    ring: ['V-D10', 'V-D11', 'V-D01'], // BR(1,0)→TR(1,1)→TL(0,1)，CCW，面积 1/2
    lineage: { bornBy: 'seed', note: '栅格样例：x+y=1 右上侧三角' },
  };
  doc.regions = [sw, ne];
  doc.regionGraveyard.push({
    id: 'R-DOMAIN', name: '初始全域', color: '#94a3b8',
    area: { n: '1', d: '1' }, reason: 'split-replaced', successorIds: ['R-SW', 'R-NE'],
    at: NOW, note: '栅格对角样例直接以共享域角构造两区，身份顺序 R-SW(0) < R-NE(1)',
  });
  syncEdgeRegistry(doc);
  const rebuilt = rebuildAndVerify(doc);
  if (!rebuilt.report.ok) throw new Error(`对角样例文档校验失败: ${rebuilt.report.errors.slice(0, 5).join(' | ')}`);
  return doc;
}

export function diagonalScenario(): RasterScenario {
  return {
    id: 'diagonal-x-y-1',
    title: '单位方域被 x+y=1 平分（1×1 各 1/2；2×2 两角整区、两格各 1/2）',
    doc: diagonalDoc(),
    specs: [
      { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1, maxPixels: 100_000, label: 'diag-1x1' },
      { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 2, height: 2, maxPixels: 100_000, label: 'diag-2x2' },
    ],
  };
}

/** 单位方域 x=1/1000 窄条（真实切分事务），64 与 512 两档分辨率。 */
export function sliverScenario(): RasterScenario {
  const doc0 = createInitialProject({
    id: 'raster-sliver-1-1000',
    name: '单位方域·x=1/1000 千分之一窄条',
    width: R(1),
    height: R(1),
    now: NOW,
  });
  const res = splitRegionByPolyline(doc0, {
    opId: 'RASTER-CUT-SLIVER',
    source: 'raster-scenario',
    regionId: 'R-DOMAIN',
    points: [pt(R(1, 1000), R(0)), pt(R(1, 1000), R(1))],
    ids: {
      a: 'V-SA', b: 'V-SB',
      regionFirst: 'R-BIG', regionSecond: 'R-SLIVER',
      nameFirst: '余区（x≥1/1000）', nameSecond: '千分之一窄条（x≤1/1000）',
      colorFirst: '#2563eb', colorSecond: '#e11d48',
    },
  });
  if (!res.ok) throw new Error(`窄条样例切分失败: ${res.error.message}`);
  return {
    id: 'sliver-1-1000',
    title: 'x=1/1000 窄条：64×64 与 512×512 均保非零面积覆盖',
    doc: res.doc,
    specs: [
      { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 64, height: 64, maxPixels: 1_000_000, label: 'sliver-64' },
      { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 512, height: 512, maxPixels: 1_000_000, label: 'sliver-512' },
    ],
  };
}

/** 凹 U 区（底梁 + 两臂）与矩形缺口区；1×2 输出的顶部行像素把 U 切成两片。 */
export function concaveUScenario(): RasterScenario {
  const doc = createInitialProject({
    id: 'raster-concave-u',
    name: '凹形 U 区 + 矩形缺口（多片合计）',
    width: R(1),
    height: R(1),
    cornerIds: ['V-D00', 'V-D10', 'V-D11', 'V-D01'],
    now: NOW,
  });
  doc.vertices['V-UA'] = { id: 'V-UA', x: R(7, 10), y: R(1), kind: 'boundary', note: 'U 右臂顶内点（域顶边）' };
  doc.vertices['V-UB'] = { id: 'V-UB', x: R(7, 10), y: R(3, 10), kind: 'interior', note: 'U 凹角（右）' };
  doc.vertices['V-UC'] = { id: 'V-UC', x: R(3, 10), y: R(3, 10), kind: 'interior', note: 'U 凹角（左）' };
  doc.vertices['V-UD'] = { id: 'V-UD', x: R(3, 10), y: R(1), kind: 'boundary', note: 'U 左臂顶内点（域顶边）' };
  const u: Region = {
    id: 'R-U',
    name: '凹形 U 区',
    color: '#7c3aed',
    // BL→BR→TR→UA→UB→UC→UD→TL（CCW，凹点 UB/UC）
    ring: ['V-D00', 'V-D10', 'V-D11', 'V-UA', 'V-UB', 'V-UC', 'V-UD', 'V-D01'],
    lineage: { bornBy: 'seed', note: '栅格凹区样例：简单凹多边形，与缺口区共三条边' },
  };
  const notch: Region = {
    id: 'R-NOTCH',
    name: '矩形缺口区',
    color: '#0d9488',
    ring: ['V-UC', 'V-UB', 'V-UA', 'V-UD'], // (0.3,0.3)→(0.7,0.3)→(0.7,1)→(0.3,1) CCW
    lineage: { bornBy: 'seed', note: 'U 的缺口矩形，顶边在域边界，其余三边与 U 共边反向' },
  };
  doc.regions = [u, notch];
  syncEdgeRegistry(doc);
  const rebuilt = rebuildAndVerify(doc);
  if (!rebuilt.report.ok) throw new Error(`U 样例文档校验失败: ${rebuilt.report.errors.slice(0, 5).join(' | ')}`);
  return {
    id: 'concave-u-fragments',
    title: '凹区裁剪多片合计：1×2 顶部行像素中 U 区交两片（各 0.15，合计 0.3）',
    doc,
    specs: [
      { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 2, maxPixels: 100_000, label: 'u-1x2' },
      { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 4, height: 4, maxPixels: 100_000, label: 'u-4x4' },
    ],
  };
}

/** 负世界坐标 + 部分域外：输出矩形 [-1/2,-1/2]→[1/2,1/2] 的单像素。 */
export function outsideScenario(): RasterScenario {
  return {
    id: 'negative-partial-outside',
    title: '负世界坐标输出矩形与部分域外（OUTSIDE 独立计 3/4，不补给最近区）',
    doc: diagonalDoc(),
    specs: [
      { minX: R(-1, 2), minY: R(-1, 2), maxX: R(1, 2), maxY: R(1, 2), width: 1, height: 1, maxPixels: 100_000, label: 'neg-1x1' },
      { minX: R(-1, 4), minY: R(-1, 4), maxX: R(5, 4), maxY: R(5, 4), width: 2, height: 2, maxPixels: 100_000, label: 'shift-2x2' },
    ],
  };
}

/** 共线连续边：基准三竖带→横分→把 V-MW 拖到 (4,2)，上下两段共线。 */
export function collinearScenario(): RasterScenario {
  let doc = canonicalInitialDoc();
  for (const fn of [stepVertical4, stepVertical8, stepMiddleHorizontal]) {
    const r = fn(doc);
    if (!r.ok) throw new Error(`共线样例前置步骤失败: ${r.error.message}`);
    doc = r.doc;
  }
  const drag = commitVertexMove(doc, CANONICAL.ids.mw, pt(R(4), R(2)), 'RASTER-COLLINEAR-DRAG');
  if (!drag.ok) throw new Error(`共线样例拖点失败: ${drag.error.message}`);
  return {
    id: 'collinear-edges-12x6',
    title: '共线连续边地图（V-MW=(4,2)）在 13×7 栅格下面积仍精确守恒',
    doc: drag.doc,
    specs: [
      { minX: 0, minY: 0, maxX: 12, maxY: 6, width: 13, height: 7, maxPixels: 1_000_000, label: 'collinear-13x7' },
      { minX: 0, minY: 0, maxX: 12, maxY: 6, width: 25, height: 13, maxPixels: 1_000_000, label: 'collinear-25x13' },
    ],
  };
}

/** 全部规定样例（CLI 与核验共用）。 */
export function buildRasterScenarios(): RasterScenario[] {
  return [diagonalScenario(), sliverScenario(), concaveUScenario(), outsideScenario(), collinearScenario()];
}

/** 超大输出预算：必须被预算守卫拒绝（不进入计算）。 */
export const OVERSIZED_SPEC: RasterSpecInput = {
  minX: 0, minY: 0, maxX: 12, maxY: 6,
  width: 100_000, height: 100_000, // 1e10 像素
  maxPixels: 1_000_000,
  label: 'oversized-budget',
};

/** 取消演示用的大网格规格（预算内），运行在第 2 行后取消并留下明确行边界。 */
export const CANCEL_DEMO_SPEC: RasterSpecInput = {
  minX: 0, minY: 0, maxX: 12, maxY: 6,
  width: 2048, height: 2048, // 4,194,304 ≤ HARD_RASTER_BUDGET
  maxPixels: 8_000_000,
  label: 'cancel-boundary-2048',
};
