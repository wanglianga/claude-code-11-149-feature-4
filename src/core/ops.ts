/**
 * 编辑事务操作：
 *  - splitRegionByPolyline：有理简单折线分区，端点切在现有边内部，
 *    切出的共享顶点会传播插入所有引用该边的环（邻区一起改）；
 *  - mergeRegions：合并共至少一条正长边且并集为单环无孔的两区；
 *  - proposeVertexMove / commitVertexMove：拖非域角顶点，候选整检；
 *  - commitRegionMeta：改名/设色（同样产生可撤销版本）。
 *
 * 所有函数都不修改入参 doc（先精确克隆）；校验失败返回错误，
 * 调用方保留原稿——“整次通过才采用”。
 */
import { Rat } from './rat';
import {
  classifySegments,
  onSegment,
  segmentParam,
  pointInRing,
  ptEq,
  addPt,
  subPt,
  mulPt,
  signedArea,
  type Pt,
} from './geom';
import { cloneDoc } from './serialize';
import {
  buildEdgeTable,
  ringPoints,
  syncEdgeRegistry,
  validateDoc,
  type ValidationReport,
} from './topology';
import {
  canonicalKey,
  type AreaSnapshot,
  type EdgeProvenance,
  type OpRecord,
  type ProjectDoc,
  type Region,
} from './model';

export interface OpError {
  code: string;
  message: string;
  report?: ValidationReport;
}

export interface OpEvent {
  kind: 'repair' | 'info';
  message: string;
  edgeIds?: string[];
  vertexIds?: string[];
}

export type OpResult = { ok: true; doc: ProjectDoc; events: OpEvent[] } | { ok: false; error: OpError };

export function areaSnapshot(area: Rat): AreaSnapshot {
  return { n: area.n.toString(), d: area.d.toString() };
}

export function logOp(
  doc: ProjectDoc,
  rec: Omit<OpRecord, 'seq' | 'at'> & { at?: string },
): OpRecord {
  const entry: OpRecord = {
    seq: doc.opLog.length + 1,
    at: rec.at ?? new Date().toISOString(),
    ...rec,
  };
  doc.opLog.push(entry);
  return entry;
}

function nextSeqId(doc: ProjectDoc, prefix: string): string {
  doc.seq += 1;
  return `${prefix}${doc.seq}`;
}

function isOnDomainBoundary(p: Pt, doc: ProjectDoc): boolean {
  const d = doc.domain;
  return (
    (p.y.equals(d.minY) && p.x.greaterEqual(d.minX) && p.x.lessEqual(d.maxX)) ||
    (p.y.equals(d.maxY) && p.x.greaterEqual(d.minX) && p.x.lessEqual(d.maxX)) ||
    (p.x.equals(d.minX) && p.y.greaterEqual(d.minY) && p.y.lessEqual(d.maxY)) ||
    (p.x.equals(d.maxX) && p.y.greaterEqual(d.minY) && p.y.lessEqual(d.maxY))
  );
}

interface InteriorEdgeHit {
  index: number;
  uId: string;
  vId: string;
  key: string;
  a: Pt;
  b: Pt;
  q: Pt; // 精确落在边上的端点位置（由参数重建）
}

function findInteriorEdge(region: Region, doc: ProjectDoc, p: Pt): InteriorEdgeHit | null {
  const pts = ringPoints(region.ring, doc.vertices);
  for (let i = 0; i < region.ring.length; i++) {
    const uId = region.ring[i];
    const vId = region.ring[(i + 1) % region.ring.length];
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (onSegment(p, a, b) && !ptEq(p, a) && !ptEq(p, b)) {
      const t = segmentParam(p, a, b);
      return {
        index: i,
        uId,
        vId,
        key: canonicalKey(uId, vId),
        a,
        b,
        q: addPt(a, mulPt(subPt(b, a), t)),
      };
    }
  }
  return null;
}

interface InsertSpec {
  key: string; // 被切的原始规范边键
  vid: string; // 新共享顶点 id
  p: Pt; // 精确位置
}

/**
 * 把若干切边插入点展开进一个环：每条被切的相邻对按沿环方向的参数排序，
 * 插入新顶点。返回不含闭合重复点的新环序列。
 */
function expandRingWithInsertions(
  ring: string[],
  doc: ProjectDoc,
  inserts: InsertSpec[],
): string[] {
  const byKey = new Map<string, InsertSpec[]>();
  for (const ins of inserts) {
    const list = byKey.get(ins.key) ?? [];
    list.push(ins);
    byKey.set(ins.key, list);
  }
  const out: string[] = [];
  for (let i = 0; i < ring.length; i++) {
    const u = ring[i];
    const v = ring[(i + 1) % ring.length];
    if (i === 0) out.push(u);
    const key = canonicalKey(u, v);
    const list = byKey.get(key);
    if (list && list.length > 0) {
      const pu = { x: doc.vertices[u].x, y: doc.vertices[u].y };
      const pv = { x: doc.vertices[v].x, y: doc.vertices[v].y };
      const ordered = list
        .map((ins) => ({ ins, t: segmentParam(ins.p, pu, pv) }))
        .sort((x, y) => x.t.cmp(y.t));
      for (const { ins } of ordered) out.push(ins.vid);
    }
    out.push(v);
  }
  if (out.length > 1 && out[out.length - 1] === out[0]) out.pop();
  return out;
}

function arcForward(seq: string[], from: number, to: number): string[] {
  const n = seq.length;
  const out: string[] = [];
  let i = from;
  let guard = 0;
  while (guard++ <= n + 1) {
    out.push(seq[i]);
    if (i === to) break;
    i = (i + 1) % n;
  }
  return out;
}

export interface SplitRequest {
  regionId: string;
  /** 完整有理折线：points[0]、points[last] 为落边端点，其余为严格区内折点 */
  points: Pt[];
  opId?: string;
  source?: string;
  ids?: {
    a?: string;
    b?: string;
    interior?: string[];
    regionFirst?: string;
    regionSecond?: string;
    nameFirst?: string;
    nameSecond?: string;
    colorFirst?: string;
    colorSecond?: string;
  };
}

const SPLIT_PALETTE = ['#7c9eff', '#7ee0a8', '#ffb86b', '#f28bb8', '#b79cff', '#6fd8e0', '#f4d35e', '#e8836b'];

export function splitRegionByPolyline(input: ProjectDoc, req: SplitRequest): OpResult {
  const doc = cloneDoc(input);
  const opId = req.opId ?? `OP-SPLIT-${doc.opLog.length + 1}`;
  const target = doc.regions.find((r) => r.id === req.regionId);
  if (!target) return { ok: false, error: { code: 'region-not-found', message: `目标区域不存在: ${req.regionId}` } };

  const pts = req.points;
  if (!Array.isArray(pts) || pts.length < 2) {
    return { ok: false, error: { code: 'bad-polyline', message: '折线至少需要首尾两个点' } };
  }
  if (ptEq(pts[0], pts[pts.length - 1])) {
    return { ok: false, error: { code: 'bad-polyline', message: '折线首尾不能重合（必须是开放简单折线）' } };
  }
  for (let i = 0; i < pts.length - 1; i++) {
    if (ptEq(pts[i], pts[i + 1])) {
      return { ok: false, error: { code: 'zero-segment', message: `折线第 ${i + 1} 段为零长` } };
    }
  }

  const eA = findInteriorEdge(target, doc, pts[0]);
  const eB = findInteriorEdge(target, doc, pts[pts.length - 1]);
  if (!eA) {
    return { ok: false, error: { code: 'endpoint-not-on-edge', message: '折线起点必须精确落在目标区域某条边的内部（不能是已有顶点或区域外）' } };
  }
  if (!eB) {
    return { ok: false, error: { code: 'endpoint-not-on-edge', message: '折线终点必须精确落在目标区域某条边的内部（不能是已有顶点或区域外）' } };
  }

  const targetRingPts = ringPoints(target.ring, doc.vertices);

  // 中间折点必须严格位于目标区域内部
  for (let i = 1; i < pts.length - 1; i++) {
    const rel = pointInRing(pts[i], targetRingPts);
    if (rel === 'boundary') {
      return { ok: false, error: { code: 'interior-on-boundary', message: `折线中间点 ${i}(${pts[i].x}, ${pts[i].y}) 落在边界上；除首尾外必须严格在单一区域内部` } };
    }
    if (rel === 'outside') {
      return { ok: false, error: { code: 'interior-outside', message: `折线中间点 ${i}(${pts[i].x}, ${pts[i].y}) 在目标区域「${target.name}」之外——切线穿过了别的区域，已拒绝且原稿保留` } };
    }
  }

  // 折线自身简单性
  const segCount = pts.length - 1;
  for (let i = 0; i < segCount; i++) {
    for (let j = i + 1; j < segCount; j++) {
      const adjacent = j === i + 1;
      const rel = classifySegments(pts[i], pts[i + 1], pts[j], pts[j + 1]);
      if (rel.kind === 'proper') {
        return { ok: false, error: { code: 'polyline-self-cross', message: '折线自身交叉，已拒绝' } };
      }
      if (rel.kind === 'collinear-overlap') {
        return { ok: false, error: { code: 'polyline-overlap', message: '折线存在共线重叠段，已拒绝' } };
      }
      if (rel.kind === 'endpoint' && !adjacent) {
        return { ok: false, error: { code: 'polyline-self-touch', message: '折线非相邻段接触（自触），已拒绝' } };
      }
    }
  }

  // 折线与目标环边界：只允许首尾在指定边内部的锚点接触
  for (let k = 0; k < segCount; k++) {
    const psA = pts[k];
    const psB = pts[k + 1];
    for (let r = 0; r < targetRingPts.length; r++) {
      const ra = targetRingPts[r];
      const rb = targetRingPts[(r + 1) % targetRingPts.length];
      const rel = classifySegments(psA, psB, ra, rb);
      if (rel.kind === 'proper') {
        return { ok: false, error: { code: 'cut-crosses-boundary', message: `折线第 ${k + 1} 段与「${target.name}」环边 ${target.ring[r]}-${target.ring[(r + 1) % target.ring.length]} 严格交叉：切线穿过别区，已拒绝并保留原稿` } };
      }
      if (rel.kind === 'collinear-overlap') {
        return { ok: false, error: { code: 'cut-overlaps-boundary', message: `折线第 ${k + 1} 段与环边共线重叠，已拒绝` } };
      }
      if (rel.kind === 'endpoint' || rel.kind === 'collinear-touch') {
        const allowedA = k === 0 && r === eA.index;
        const allowedB = k === segCount - 1 && r === eB.index;
        let anchorOk = false;
        if (allowedA) anchorOk = onSegment(pts[0], psA, psB) && onSegment(pts[0], ra, rb);
        if (allowedB) anchorOk = onSegment(pts[pts.length - 1], psA, psB) && onSegment(pts[pts.length - 1], ra, rb);
        if (!anchorOk) {
          return { ok: false, error: { code: 'cut-touches-boundary', message: `折线在非首尾指定位置接触区域边界（第 ${k + 1} 段 × 环边 ${r}），存在穿过别区/经过旧顶点的风险，已拒绝` } };
        }
      }
    }
  }

  // 分配稳定 id
  const aId = req.ids?.a ?? nextSeqId(doc, 'V');
  const bId = req.ids?.b ?? nextSeqId(doc, 'V');
  const interiorCount = pts.length - 2;
  const interiorIds: string[] = [];
  for (let i = 0; i < interiorCount; i++) {
    const forced = req.ids?.interior?.[i];
    interiorIds.push(forced ?? nextSeqId(doc, 'V'));
  }
  const r1Id = req.ids?.regionFirst ?? nextSeqId(doc, 'R');
  const r2Id = req.ids?.regionSecond ?? nextSeqId(doc, 'R');
  for (const id of [aId, bId, ...interiorIds, r1Id, r2Id]) {
    if (doc.vertices[id] || doc.regions.some((r) => r.id === id)) {
      return { ok: false, error: { code: 'id-collision', message: `稳定 id 已存在: ${id}` } };
    }
  }

  // 写入新顶点（端点坐标用边上精确重建点）
  const now = new Date().toISOString();
  doc.vertices[aId] = {
    id: aId, x: eA.q.x, y: eA.q.y,
    kind: isOnDomainBoundary(eA.q, doc) ? 'boundary' : 'interior',
    note: `切分端点（op ${opId}），位于边 ${eA.uId}-${eA.vId} 内部`,
  };
  doc.vertices[bId] = {
    id: bId, x: eB.q.x, y: eB.q.y,
    kind: isOnDomainBoundary(eB.q, doc) ? 'boundary' : 'interior',
    note: `切分端点（op ${opId}），位于边 ${eB.uId}-${eB.vId} 内部`,
  };
  for (let i = 0; i < interiorCount; i++) {
    const p = pts[i + 1];
    doc.vertices[interiorIds[i]] = {
      id: interiorIds[i], x: p.x, y: p.y, kind: 'interior',
      note: `折线内部折点（op ${opId}）`,
    };
  }

  const inserts: InsertSpec[] = [
    { key: eA.key, vid: aId, p: eA.q },
    { key: eB.key, vid: bId, p: eB.q },
  ];

  // 目标环展开（用于构造两个子环）；其他所有环同步传播插入共享顶点
  const targetExpanded = expandRingWithInsertions(target.ring, doc, inserts);
  const events: OpEvent[] = [];
  for (const region of doc.regions) {
    if (region.id === target.id) continue;
    const before = region.ring.join('>');
    const expanded = expandRingWithInsertions(region.ring, doc, inserts);
    region.ring = expanded;
    if (expanded.join('>') !== before) {
      events.push({
        kind: 'repair',
        message: `切边传播：共享顶点 ${aId}${eB.key === eA.key ? `、${bId}` : ''} 已插入邻区「${region.name}」(${region.id}) 的环，公共边两侧同步细分`,
        vertexIds: [aId, bId],
      });
    }
  }

  const ia = targetExpanded.indexOf(aId);
  const ib = targetExpanded.indexOf(bId);
  if (ia < 0 || ib < 0) return { ok: false, error: { code: 'internal', message: '展开环中找不到切分端点' } };

  const arcAB = arcForward(targetExpanded, ia, ib); // a → 沿原 CCW 边界 → b
  const arcBA = arcForward(targetExpanded, ib, ia); // b → 沿另一边界弧 → a
  const interiorRev = [...interiorIds].reverse();

  // 环一：边界弧 a…b + 反向折线 b→…→a（去掉两端重复）
  let ring1 = [...arcAB, ...interiorRev];
  // 环二：正向折线 a→…→b + 另一边界弧 b…a（去掉闭合重复 a）
  let ring2 = [aId, ...interiorIds, ...arcBA.slice(0, -1)];

  const orientAndCheck = (ring: string[], label: string): string[] => {
    const rp = ringPoints(ring, doc.vertices);
    const area = signedArea(rp);
    if (area.isZero()) throw new Error(`${label} 面积为 0`);
    return area.sign() < 0 ? [...ring].reverse() : ring;
  };
  try {
    ring1 = orientAndCheck(ring1, '子环一');
    ring2 = orientAndCheck(ring2, '子环二');
  } catch (err) {
    return { ok: false, error: { code: 'degenerate-child', message: (err as Error).message } };
  }

  const targetArea = signedArea(ringPoints(target.ring, doc.vertices));
  const color1 = req.ids?.colorFirst ?? target.color;
  const color2 = req.ids?.colorSecond ?? SPLIT_PALETTE[doc.regions.length % SPLIT_PALETTE.length];
  const name1 = req.ids?.nameFirst ?? `${target.name}·切分A`;
  const name2 = req.ids?.nameSecond ?? `${target.name}·切分B`;

  const region1: Region = {
    id: r1Id, name: name1, color: color1, ring: ring1,
    lineage: { bornBy: 'split', opId, parentId: target.id, note: `由「${target.name}」沿有理折线切分产生（弧侧一）` },
  };
  const region2: Region = {
    id: r2Id, name: name2, color: color2, ring: ring2,
    lineage: { bornBy: 'split', opId, parentId: target.id, note: `由「${target.name}」沿有理折线切分产生（弧侧二）` },
  };

  // 替换目标区域（保持列表位置）
  const idx = doc.regions.findIndex((r) => r.id === target.id);
  doc.regions = doc.regions.filter((r) => r.id !== target.id);
  doc.regions.splice(Math.min(idx, doc.regions.length), 0, region1, region2);

  doc.regionGraveyard.push({
    id: target.id,
    name: target.name,
    color: target.color,
    area: areaSnapshot(targetArea),
    reason: 'split-replaced',
    successorIds: [r1Id, r2Id],
    opId,
    at: now,
    note: '区域身份仅在切分替换时移除，来源由两个子区 lineage.parentId 与本墓碑保留',
  });

  // 边来源提示：原边细分件 + 折线链
  const hints = new Map<string, EdgeProvenance>();
  const groupByKey = new Map<string, InsertSpec[]>();
  for (const ins of inserts) {
    const list = groupByKey.get(ins.key) ?? [];
    list.push(ins);
    groupByKey.set(ins.key, list);
  }
  for (const [key, list] of groupByKey) {
    const [ka, kb] = key.split('|');
    const pa = { x: doc.vertices[ka].x, y: doc.vertices[ka].y };
    const pb = { x: doc.vertices[kb].x, y: doc.vertices[kb].y };
    const ordered = list
      .map((ins) => ({ ins, t: segmentParam(ins.p, pa, pb) }))
      .sort((x, y) => x.t.cmp(y.t));
    const chain = [ka, ...ordered.map((o) => o.ins.vid), kb];
    const fromEdgeId = doc.edgeKeyIndex[key];
    for (let i = 0; i < chain.length - 1; i++) {
      hints.set(canonicalKey(chain[i], chain[i + 1]), {
        kind: 'split-subdivided',
        opId,
        fromEdgeId,
        atVertexId: chain[i + 1],
        note: `原边 ${key} 被切分点细分`,
      });
    }
  }
  const cutChain = [aId, ...interiorIds, bId];
  for (let i = 0; i < cutChain.length - 1; i++) {
    hints.set(canonicalKey(cutChain[i], cutChain[i + 1]), {
      kind: 'cut-chain',
      opId,
      note: '分区折线产生的内部共边',
    });
  }

  const sync = syncEdgeRegistry(doc, hints);
  const report = validateDoc(doc);
  if (!report.ok) {
    return {
      ok: false,
      error: { code: 'candidate-invalid', message: `切分候选未通过拓扑校验，原稿保留：${report.errors.slice(0, 4).join('；')}`, report },
    };
  }

  logOp(doc, {
    opId,
    kind: 'split',
    label: `折线分区：「${target.name}」→「${name1}」+「${name2}」`,
    at: now,
    regionIds: [target.id, r1Id, r2Id],
    vertexIds: [aId, bId, ...interiorIds],
    edgeIds: sync.created.map((e) => e.id),
    detail: `折线 ${pts.length} 点；新增边身份 ${sync.created.length} 条；传播修补邻环 ${events.length} 个`,
  });
  doc.revision += 1;
  doc.updatedAt = now;

  events.unshift({
    kind: 'info',
    message: `切分成功：新增区域「${name1}」(面积 ${report.regionAreas.find((a) => a.region.id === r1Id)?.area.toString()}) 与「${name2}」(面积 ${report.regionAreas.find((a) => a.region.id === r2Id)?.area.toString()})`,
  });
  return { ok: true, doc, events };
}

export interface MergeRequest {
  regionIds: [string, string];
  opId?: string;
  mergedId?: string;
  name?: string;
  color?: string;
}

export function mergeRegions(input: ProjectDoc, req: MergeRequest): OpResult {
  const doc = cloneDoc(input);
  const opId = req.opId ?? `OP-MERGE-${doc.opLog.length + 1}`;
  const [idA, idB] = req.regionIds;
  const a = doc.regions.find((r) => r.id === idA);
  const b = doc.regions.find((r) => r.id === idB);
  if (!a || !b) return { ok: false, error: { code: 'region-not-found', message: '合并必须选择两个存在的区域' } };
  if (idA === idB) return { ok: false, error: { code: 'same-region', message: '不能合并同一个区域' } };

  const table = buildEdgeTable(doc);
  const shared = table.filter(
    (e) => e.uses.length === 2 && e.uses.some((u) => u.regionId === idA) && e.uses.some((u) => u.regionId === idB),
  );
  const positiveShared = shared.filter((e) => !e.lengthSq.isZero());
  if (positiveShared.length === 0) {
    return { ok: false, error: { code: 'no-shared-edge', message: `「${a.name}」与「${b.name}」没有共享的正长边，不能合并` } };
  }
  const sharedKeys = new Set(shared.map((e) => e.key));

  const areaA = signedArea(ringPoints(a.ring, doc.vertices));
  const areaB = signedArea(ringPoints(b.ring, doc.vertices));

  // 去掉两环中的全部共边有向段，拼接剩余有向边为并集外环
  interface KeptEdge { from: string; to: string; regionId: string }
  const kept: KeptEdge[] = [];
  for (const region of [a, b]) {
    const ring = region.ring;
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i];
      const v = ring[(i + 1) % ring.length];
      if (!sharedKeys.has(canonicalKey(u, v))) kept.push({ from: u, to: v, regionId: region.id });
    }
  }

  const outgoing = new Map<string, Array<{ edge: KeptEdge; used: boolean }>>();
  kept.forEach((edge) => {
    const list = outgoing.get(edge.from) ?? [];
    list.push({ edge, used: false });
    outgoing.set(edge.from, list);
  });

  const start = kept[0].from;
  const mergedRing: string[] = [start];
  let cur = start;
  let consumed = 0;
  let closed = false;
  const safety = kept.length + 4;
  for (let step = 0; step < safety; step++) {
    const candidates = (outgoing.get(cur) ?? []).filter((c) => !c.used);
    if (candidates.length === 0) break;
    if (candidates.length > 1) {
      return { ok: false, error: { code: 'merge-branch', message: '合并边界在顶点处出现分叉，合并后不是单一环（可能含孔），已拒绝' } };
    }
    const pick = candidates[0];
    pick.used = true;
    consumed += 1;
    if (pick.edge.to === start) {
      closed = true;
      break;
    }
    mergedRing.push(pick.edge.to);
    cur = pick.edge.to;
  }
  if (!closed) {
    return { ok: false, error: { code: 'merge-not-closed', message: '合并后边界未能闭合为单环，已拒绝并保留原稿' } };
  }
  if (consumed !== kept.length) {
    return { ok: false, error: { code: 'merge-multiple-rings', message: `合并后存在未接入的边（${kept.length - consumed} 条），结果含孔或多环，已拒绝` } };
  }
  if (mergedRing.length < 3) {
    return { ok: false, error: { code: 'merge-degenerate', message: '合并环顶点数不足 3' } };
  }

  let mergedArea = signedArea(ringPoints(mergedRing, doc.vertices));
  if (mergedArea.isZero()) {
    return { ok: false, error: { code: 'merge-zero-area', message: '合并后面积为 0' } };
  }
  if (mergedArea.sign() < 0) {
    mergedRing.reverse();
    mergedArea = signedArea(ringPoints(mergedRing, doc.vertices));
  }
  if (!mergedArea.equals(areaA.add(areaB))) {
    return { ok: false, error: { code: 'merge-area-mismatch', message: `合并面积 ${mergedArea} 不等于两区面积和 ${areaA.add(areaB)}，拒绝` } };
  }

  const mergedId = req.mergedId ?? nextSeqId(doc, 'R');
  if (doc.regions.some((r) => r.id === mergedId) || doc.vertices[mergedId]) {
    return { ok: false, error: { code: 'id-collision', message: `合并区域 id 已存在: ${mergedId}` } };
  }
  const now = new Date().toISOString();
  const merged: Region = {
    id: mergedId,
    name: req.name ?? `${a.name}+${b.name}`,
    color: req.color ?? a.color,
    ring: mergedRing,
    lineage: {
      bornBy: 'merge',
      opId,
      mergedFrom: [
        { id: a.id, name: a.name, color: a.color, area: areaSnapshot(areaA) },
        { id: b.id, name: b.name, color: b.color, area: areaSnapshot(areaB) },
      ],
      note: `明确合并共边 ${[...sharedKeys].join('、')}；两区身份删除，来源永久保留`,
    },
  };

  const insertAt = Math.min(doc.regions.findIndex((r) => r.id === idA), doc.regions.findIndex((r) => r.id === idB));
  doc.regions = doc.regions.filter((r) => r.id !== idA && r.id !== idB);
  doc.regions.splice(Math.max(0, insertAt), 0, merged);

  for (const [r, area] of [[a, areaA], [b, areaB]] as Array<[Region, Rat]>) {
    doc.regionGraveyard.push({
      id: r.id,
      name: r.name,
      color: r.color,
      area: areaSnapshot(area),
      reason: 'merge-deleted',
      successorIds: [mergedId],
      opId,
      at: now,
      note: `用户明确合并：与另一区共享 ${sharedKeys.size} 条边后身份删除`,
    });
  }

  syncEdgeRegistry(doc);
  // 被删除的共边标记为 merge-removed 并写入来源
  const removedEdgeIds: string[] = [];
  for (const key of sharedKeys) {
    const edgeId = doc.edgeKeyIndex[key];
    const rec = edgeId ? doc.edgeRegistry[edgeId] : undefined;
    if (rec) {
      rec.retired = true;
      rec.provenance = {
        kind: 'merge-removed',
        opId,
        note: `合并「${a.name}」「${b.name}」后删除的内部共边`,
      };
      removedEdgeIds.push(rec.id);
    }
  }
  // 合并后不再被任何环引用的顶点（如折线内部折点）留档说明
  const referenced = new Set<string>();
  for (const r of doc.regions) for (const vid of r.ring) referenced.add(vid);
  const orphanVertices: string[] = [];
  for (const [vid, v] of Object.entries(doc.vertices)) {
    if (!referenced.has(vid) && !v.note?.includes('合并退役')) {
      v.note = `${v.note ?? ''}；合并 op ${opId} 后不再属于任何环（身份与坐标保留备查）`.trim();
      orphanVertices.push(vid);
    }
  }

  const report = validateDoc(doc);
  if (!report.ok) {
    return { ok: false, error: { code: 'candidate-invalid', message: `合并候选未通过拓扑校验，原稿保留：${report.errors.slice(0, 4).join('；')}`, report } };
  }

  logOp(doc, {
    opId,
    kind: 'merge',
    label: `合并：「${a.name}」+「${b.name}」→「${merged.name}」`,
    at: now,
    regionIds: [idA, idB, mergedId],
    edgeIds: removedEdgeIds,
    vertexIds: orphanVertices,
    detail: `删除共边 ${sharedKeys.size} 条（${removedEdgeIds.join(',')}）；合并面积 ${mergedArea.toString()}`,
  });
  doc.revision += 1;
  doc.updatedAt = now;

  return {
    ok: true,
    doc,
    events: [
      { kind: 'info', message: `合并成功：「${merged.name}」面积 ${mergedArea.toString()}（= ${areaA.toString()} + ${areaB.toString()}），无孔单环` },
      { kind: 'repair', message: `共边 ${removedEdgeIds.join('、')} 已退役并记录 merge-removed 来源；对偶/环关系已重建`, edgeIds: removedEdgeIds, vertexIds: orphanVertices },
    ],
  };
}

export interface DragPreview {
  candidate: ProjectDoc;
  report: ValidationReport;
}

/** 拖动候选：只克隆改坐标并完整校验，不写日志、不升 revision（用于拖拽实时预览）。 */
export function proposeVertexMove(input: ProjectDoc, vertexId: string, pos: Pt): DragPreview | OpError {
  const v = input.vertices[vertexId];
  if (!v) return { code: 'vertex-not-found', message: `顶点不存在: ${vertexId}` };
  if (v.kind === 'corner') {
    return { code: 'corner-fixed', message: '域四角是工作域边界锚点，不允许拖动；可拖动非域角顶点' };
  }
  const referenced = input.regions.some((r) => r.ring.includes(vertexId));
  if (!referenced) return { code: 'vertex-orphan', message: '该顶点当前不属于任何区域环，不能拖动' };
  const candidate = cloneDoc(input);
  candidate.vertices[vertexId].x = pos.x;
  candidate.vertices[vertexId].y = pos.y;
  const report = validateDoc(candidate);
  return { candidate, report };
}

/** 正式提交拖点（指针释放且候选合法时）。 */
export function commitVertexMove(
  input: ProjectDoc,
  vertexId: string,
  pos: Pt,
  opId?: string,
): OpResult {
  const preview = proposeVertexMove(input, vertexId, pos);
  if ('code' in preview) return { ok: false, error: preview };
  if (!preview.report.ok) {
    return {
      ok: false,
      error: {
        code: 'candidate-invalid',
        message: `拖动候选被拒绝，原稿保留：${preview.report.errors.slice(0, 5).join('；')}`,
        report: preview.report,
      },
    };
  }
  const doc = preview.candidate;
  const op = opId ?? `OP-DRAG-${doc.opLog.length + 1}`;
  const from = input.vertices[vertexId];
  const now = new Date().toISOString();
  logOp(doc, {
    opId: op,
    kind: 'drag-vertex',
    label: `拖动顶点 ${vertexId} → (${pos.x}, ${pos.y})`,
    at: now,
    vertexIds: [vertexId],
    detail: `从 (${from.x}, ${from.y}) 移动；所有引用该顶点的区环与共边同版更新`,
  });
  doc.revision += 1;
  doc.updatedAt = now;
  return {
    ok: true,
    doc,
    events: [
      { kind: 'info', message: `顶点 ${vertexId} 已移动到 (${pos.x.toString()}, ${pos.y.toString()})，面积/命中/导出同版更新` },
      { kind: 'repair', message: '共享顶点移动后，共边表键（顶点 id 对）不变、几何与两侧环同步刷新' },
    ],
  };
}

/** 区域改名/设色（按稳定 id；颜色随工程持久化）。 */
export function commitRegionMeta(
  input: ProjectDoc,
  regionId: string,
  patch: { name?: string; color?: string },
  label?: string,
): OpResult {
  const doc = cloneDoc(input);
  const region = doc.regions.find((r) => r.id === regionId);
  if (!region) return { ok: false, error: { code: 'region-not-found', message: `区域不存在: ${regionId}` } };
  if (patch.name !== undefined) region.name = patch.name.trim() || region.name;
  if (patch.color !== undefined) region.color = patch.color;
  const now = new Date().toISOString();
  logOp(doc, {
    opId: `OP-META-${doc.opLog.length + 1}`,
    kind: patch.name !== undefined ? 'rename' : 'color',
    label: label ?? (patch.name !== undefined ? `重命名区域为「${region.name}」` : `设置区域颜色 ${region.color}`),
    at: now,
    regionIds: [regionId],
  });
  doc.revision += 1;
  doc.updatedAt = now;
  return { ok: true, doc, events: [] };
}
