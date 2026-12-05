/**
 * 工程创建：题目规定工作域为有理坐标闭矩形，起初只有一个区域。
 * 默认即题目基准的 12 × 6 虚构地块（无在线地图）。
 */
import { Rat, R, type Ratish } from './rat';
import { canonicalKey, PROJECT_FORMAT, PROJECT_FORMAT_VERSION, type ProjectDoc } from './model';
import { syncEdgeRegistry } from './topology';

export interface CreateProjectOptions {
  width?: Ratish;
  height?: Ratish;
  minX?: Ratish;
  minY?: Ratish;
  name?: string;
  id?: string;
  now?: string;
  /** [左下, 右下, 右上, 左上] 四个域角的稳定 id */
  cornerIds?: [string, string, string, string];
  regionId?: string;
  regionName?: string;
  color?: string;
}

export const DEFAULT_PALETTE = [
  '#7c9eff', // 蓝
  '#7ee0a8', // 绿
  '#ffb86b', // 橙
  '#f28bb8', // 粉
  '#b79cff', // 紫
  '#6fd8e0', // 青
  '#f4d35e', // 黄
  '#e8836b', // 砖红
];

export function createInitialProject(opts: CreateProjectOptions = {}): ProjectDoc {
  const minX = Rat.of(opts.minX ?? R(0));
  const minY = Rat.of(opts.minY ?? R(0));
  const maxX = minX.add(Rat.of(opts.width ?? R(12)));
  const maxY = minY.add(Rat.of(opts.height ?? R(6)));
  const [cBL, cBR, cTR, cTL] = opts.cornerIds ?? ['V-D00', 'V-D10', 'V-D11', 'V-D01'];
  const regionId = opts.regionId ?? 'R-DOMAIN';
  const now = opts.now ?? new Date().toISOString();

  const doc: ProjectDoc = {
    format: PROJECT_FORMAT,
    formatVersion: PROJECT_FORMAT_VERSION,
    id: opts.id ?? 'proj-local',
    name: opts.name ?? '12×6 虚构地块',
    domain: { minX, minY, maxX, maxY },
    vertices: {
      [cBL]: { id: cBL, x: minX, y: minY, kind: 'corner', note: '域角（固定，不可拖动）' },
      [cBR]: { id: cBR, x: maxX, y: minY, kind: 'corner', note: '域角（固定，不可拖动）' },
      [cTR]: { id: cTR, x: maxX, y: maxY, kind: 'corner', note: '域角（固定，不可拖动）' },
      [cTL]: { id: cTL, x: minX, y: maxY, kind: 'corner', note: '域角（固定，不可拖动）' },
    },
    regions: [
      {
        id: regionId,
        name: opts.regionName ?? '全域地块',
        color: opts.color ?? DEFAULT_PALETTE[0],
        ring: [cBL, cBR, cTR, cTL], // CCW：左下→右下→右上→左上
        lineage: { bornBy: 'seed', note: '初始唯一区域，即整个工作域闭矩形' },
      },
    ],
    edgeRegistry: {},
    edgeKeyIndex: {},
    regionGraveyard: [],
    opLog: [
      {
        seq: 1,
        opId: 'OP-CREATE',
        kind: 'create',
        label: '创建工程：12×6 有理闭矩形，初始一个区域',
        at: now,
        regionIds: [regionId],
        vertexIds: [cBL, cBR, cTR, cTL],
        detail: `域面积 ${maxX.sub(minX).mul(maxY.sub(minY)).toString()}`,
      },
    ],
    seq: 0,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };

  // 为四条域外边分配稳定 edgeId 与来源
  const seedProvenance = new Map();
  for (const [u, v] of [
    [cBL, cBR],
    [cBR, cTR],
    [cTR, cTL],
    [cTL, cBL],
  ]) {
    seedProvenance.set(canonicalKey(u, v), {
      kind: 'seed-domain' as const,
      opId: 'OP-CREATE',
      note: '初始域外边',
    });
  }
  syncEdgeRegistry(doc, seedProvenance);
  return doc;
}
