/**
 * 拓扑层：由「有向区域环」重建共边表，做严格的无缝覆盖校验，
 * 以及精确点分类 / 邻接查询 / 有理探针覆盖。
 *
 * 不变量（校验器逐条强制）：
 *  - 每个环简单、面积正（CCW）、无零长边、无自交；
 *  - 任意两条不同几何边不得交叉/共线重叠；接触必须发生在双方共有的顶点 id 上
 *    （即 T 接必须已切出共享顶点，不允许“长边跨过 T 点”）；
 *  - 每个规范顶点对（共边）在全部环中出现 1 次（外边，仅邻一个区）或 2 次
 *    （内边，恰邻两区且方向相反）；
 *  - 单边集合恰好把域矩形四条边无间隙、无重叠地铺满；
 *  - 各区有向面积之和 == 域面积（精确分数相等）；
 *  - 有理探针网格逐点判定：内部点恰属一区，边上点恰由该边两侧区覆盖。
 */
import { Rat, R } from './rat';
import {
  classifySegments,
  onSegment,
  pointInRing,
  signedArea,
  lengthSq,
  ptEq,
  type Pt,
} from './geom';
import {
  canonicalKey,
  keyEndpoints,
  type EdgeRecord,
  type EdgeProvenance,
  type ProjectDoc,
  type Region,
  type Vertex,
} from './model';

export interface EdgeUse {
  regionId: string;
  regionName: string;
  fromId: string;
  toId: string;
  /** 相对规范方向（key 中较小 id -> 较大 id）：同向 +1，反向 -1 */
  dir: 1 | -1;
  ringIndex: number;
}

export interface EdgeTableEntry {
  key: string;
  edgeId: string | null;
  aId: string; // 规范端点（key 较小）
  bId: string;
  a: Pt;
  b: Pt;
  lengthSq: Rat;
  uses: EdgeUse[];
  record?: EdgeRecord;
}

export interface RegionArea {
  region: Region;
  area: Rat;
}

export interface ProbeFailure {
  x: string;
  y: string;
  reason: string;
}

export interface ProbeReport {
  probes: number;
  failures: ProbeFailure[];
  ok: boolean;
}

export interface ValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  domainArea: Rat;
  regionAreas: RegionArea[];
  sumArea: Rat;
  areaMatches: boolean;
  edgeEntries: EdgeTableEntry[];
  outerEdgeCount: number;
  innerEdgeCount: number;
  probe?: ProbeReport;
}

export function ringPoints(ring: string[], vertices: Record<string, Vertex>): Pt[] {
  return ring.map((id) => ({ x: vertices[id].x, y: vertices[id].y }));
}

/** 重建共边表（纯读，不写注册表；edgeId 尽量从索引解析）。 */
export function buildEdgeTable(doc: ProjectDoc): EdgeTableEntry[] {
  const byKey = new Map<string, EdgeTableEntry>();
  for (const region of doc.regions) {
    const ring = region.ring;
    for (let i = 0; i < ring.length; i++) {
      const uId = ring[i];
      const vId = ring[(i + 1) % ring.length];
      if (!doc.vertices[uId] || !doc.vertices[vId]) continue;
      const key = canonicalKey(uId, vId);
      let entry = byKey.get(key);
      if (!entry) {
        const [aId, bId] = keyEndpoints(key);
        const va = doc.vertices[aId];
        const vb = doc.vertices[bId];
        entry = {
          key,
          edgeId: doc.edgeKeyIndex[key] ?? null,
          aId,
          bId,
          a: { x: va.x, y: va.y },
          b: { x: vb.x, y: vb.y },
          lengthSq: lengthSq({ x: va.x, y: va.y }, { x: vb.x, y: vb.y }),
          uses: [],
        };
        const recId = doc.edgeKeyIndex[key];
        if (recId && doc.edgeRegistry[recId]) entry.record = doc.edgeRegistry[recId];
        byKey.set(key, entry);
      }
      const dir: 1 | -1 = uId === entry.aId && vId === entry.bId ? 1 : -1;
      entry.uses.push({
        regionId: region.id,
        regionName: region.name,
        fromId: uId,
        toId: vId,
        dir,
        ringIndex: i,
      });
    }
  }
  return [...byKey.values()].sort((e1, e2) => (e1.key < e2.key ? -1 : 1));
}

/**
 * 同步边身份注册表：为当前所有规范键补稳定 edgeId 与来源，
 * 不再被任何环使用的旧边标记 retired（记录保留）。
 * 直接修改传入 doc（调用方应在克隆体上操作）。
 */
export function syncEdgeRegistry(
  doc: ProjectDoc,
  provenanceForNew?: Map<string, EdgeProvenance>,
): { created: EdgeRecord[]; retired: EdgeRecord[] } {
  const activeKeys = new Set<string>();
  for (const region of doc.regions) {
    const ring = region.ring;
    for (let i = 0; i < ring.length; i++) {
      activeKeys.add(canonicalKey(ring[i], ring[(i + 1) % ring.length]));
    }
  }

  const created: EdgeRecord[] = [];
  for (const key of activeKeys) {
    let edgeId = doc.edgeKeyIndex[key];
    let rec = edgeId ? doc.edgeRegistry[edgeId] : undefined;
    if (!rec || rec.key !== key) {
      doc.seq += 1;
      edgeId = `E${doc.seq}`;
      const [a, b] = keyEndpoints(key);
      rec = {
        id: edgeId,
        key,
        a,
        b,
        retired: false,
        provenance: provenanceForNew?.get(key),
      };
      doc.edgeRegistry[edgeId] = rec;
      doc.edgeKeyIndex[key] = edgeId;
      created.push(rec);
    }
    rec.retired = false;
  }

  const retired: EdgeRecord[] = [];
  for (const rec of Object.values(doc.edgeRegistry)) {
    if (!activeKeys.has(rec.key) && !rec.retired) {
      rec.retired = true;
      retired.push(rec);
    }
  }
  return { created, retired };
}

/** 把所有环统一为 CCW（面积正）；返回被翻转的区域 id。 */
export function normalizeRingOrientations(doc: ProjectDoc): string[] {
  const flipped: string[] = [];
  for (const region of doc.regions) {
    const pts = ringPoints(region.ring, doc.vertices);
    if (pts.length === region.ring.length && signedArea(pts).sign() < 0) {
      region.ring = [...region.ring].reverse();
      flipped.push(region.id);
    }
  }
  return flipped;
}

function sideOfDomain(
  p: Pt,
  doc: ProjectDoc,
): 'bottom' | 'top' | 'left' | 'right' | null {
  const d = doc.domain;
  if (p.y.equals(d.minY) && p.x.greaterEqual(d.minX) && p.x.lessEqual(d.maxX)) return 'bottom';
  if (p.y.equals(d.maxY) && p.x.greaterEqual(d.minX) && p.x.lessEqual(d.maxX)) return 'top';
  if (p.x.equals(d.minX) && p.y.greaterEqual(d.minY) && p.y.lessEqual(d.maxY)) return 'left';
  if (p.x.equals(d.maxX) && p.y.greaterEqual(d.minY) && p.y.lessEqual(d.maxY)) return 'right';
  return null;
}

interface RingEdgeRef {
  regionId: string;
  index: number;
  uId: string;
  vId: string;
  a: Pt;
  b: Pt;
}

function collectRingEdges(doc: ProjectDoc): RingEdgeRef[] {
  const out: RingEdgeRef[] = [];
  for (const region of doc.regions) {
    const ring = region.ring;
    for (let i = 0; i < ring.length; i++) {
      const uId = ring[i];
      const vId = ring[(i + 1) % ring.length];
      const vu = doc.vertices[uId];
      const vv = doc.vertices[vId];
      out.push({ regionId: region.id, index: i, uId, vId, a: { x: vu.x, y: vu.y }, b: { x: vv.x, y: vv.y } });
    }
  }
  return out;
}

/** 完整拓扑/几何校验。transaction 采纳候选前必须 ok。 */
export function validateDoc(doc: ProjectDoc, runProbes = false): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const d = doc.domain;

  if (d.minX.greaterEqual(d.maxX) || d.minY.greaterEqual(d.maxY)) {
    errors.push('域矩形必须满足 minX < maxX 且 minY < maxY');
  }

  // 顶点表基本完整性
  for (const [vid, v] of Object.entries(doc.vertices)) {
    if (v.id !== vid) errors.push(`顶点记录键与 id 不一致: ${vid}`);
  }

  const regionAreas: RegionArea[] = [];
  let sumArea = Rat.ZERO;

  for (const region of doc.regions) {
    const tag = `区域「${region.name}」(${region.id})`;
    const ring = region.ring;
    if (ring.length < 3) {
      errors.push(`${tag}: 环至少需要 3 个顶点，当前 ${ring.length}`);
      continue;
    }
    for (const vid of ring) {
      if (!doc.vertices[vid]) {
        errors.push(`${tag}: 引用了不存在的顶点 ${vid}`);
      }
    }
    if (errors.some((e) => e.includes(region.id))) continue;

    // 重复顶点 / 零长边
    const seen = new Set<string>();
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i];
      const v = ring[(i + 1) % ring.length];
      if (u === v) errors.push(`${tag}: 存在零长边（${u} → ${v}）`);
      if (seen.has(u)) errors.push(`${tag}: 环重复经过顶点 ${u}（环必须简单）`);
      seen.add(u);
      const vu = doc.vertices[u];
      const vv = doc.vertices[v];
      if (vu && vv && lengthSq({ x: vu.x, y: vu.y }, { x: vv.x, y: vv.y }).isZero()) {
        errors.push(`${tag}: 边 ${u}-${v} 长度为 0`);
      }
    }

    const pts = ringPoints(ring, doc.vertices);
    const area = signedArea(pts);
    regionAreas.push({ region, area });
    sumArea = sumArea.add(area.abs());
    if (area.isZero()) errors.push(`${tag}: 面积为 0（退化环）`);
    else if (area.sign() < 0) errors.push(`${tag}: 环为顺时针方向，要求 CCW 正面积`);

    // 顶点必须在闭域内（域是凸矩形，边自然也在域内）
    for (const v of Object.values(doc.vertices)) {
      if (
        v.x.lessThan(d.minX) || v.x.greaterThan(d.maxX) ||
        v.y.lessThan(d.minY) || v.y.greaterThan(d.maxY)
      ) {
        // 只报被本环引用的，避免孤立顶点噪音？全部顶点都应在域内
        errors.push(`顶点 ${v.id}(${v.x}, ${v.y}) 落在域矩形之外`);
      }
    }

    // 环自身简单性：非相邻边不得相交；相邻边不得共线回叠
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const e1 = { a: pts[i], b: pts[(i + 1) % n] };
      for (let j = i + 1; j < n; j++) {
        const adjacent = j === i + 1 || (i === 0 && j === n - 1);
        const e2 = { a: pts[j], b: pts[(j + 1) % n] };
        const rel = classifySegments(e1.a, e1.b, e2.a, e2.b);
        if (rel.kind === 'proper') {
          errors.push(`${tag}: 环边 ${ring[i]}-${ring[(i + 1) % n]} 与 ${ring[j]}-${ring[(j + 1) % n]} 交叉`);
        } else if (rel.kind === 'collinear-overlap') {
          errors.push(`${tag}: 环边 ${ring[i]}-${ring[(i + 1) % n]} 与 ${ring[j]}-${ring[(j + 1) % n]} 共线重叠`);
        } else if (rel.kind === 'endpoint' && !adjacent) {
          errors.push(`${tag}: 环非相邻边在端点外接触（自交/自触）`);
        }
      }
    }
  }

  // 全局边交叉 / 未共享身份的 T 接检查
  const allEdges = collectRingEdges(doc);
  for (let i = 0; i < allEdges.length; i++) {
    for (let j = i + 1; j < allEdges.length; j++) {
      const e1 = allEdges[i];
      const e2 = allEdges[j];
      const key1 = canonicalKey(e1.uId, e1.vId);
      const key2 = canonicalKey(e2.uId, e2.vId);
      if (key1 === key2) continue; // 同一条共享几何，由共边表核对方向
      const rel = classifySegments(e1.a, e1.b, e2.a, e2.b);
      if (rel.kind === 'proper') {
        errors.push(`边 ${e1.uId}-${e1.vId} 与 ${e2.uId}-${e2.vId} 严格交叉（${e1.regionId} / ${e2.regionId}）`);
      } else if (rel.kind === 'collinear-overlap') {
        errors.push(`边 ${e1.uId}-${e1.vId} 与 ${e2.uId}-${e2.vId} 共线重叠，会产生缝/重叠`);
      } else if (rel.kind === 'endpoint' || rel.kind === 'collinear-touch') {
        // 接触点必须是两条边共有的顶点 id（T 接已切顶点）
        const sharedId =
          e1.uId === e2.uId || e1.uId === e2.vId ? e1.uId :
          e1.vId === e2.uId || e1.vId === e2.vId ? e1.vId : null;
        if (!sharedId) {
          errors.push(
            `边 ${e1.uId}-${e1.vId} 与 ${e2.uId}-${e2.vId} 在非共享顶点处接触（未切分 T 接或几何缝）`,
          );
        }
      }
    }
  }

  // 共边表多重性与方向
  const table = buildEdgeTable(doc);
  let outerCount = 0;
  let innerCount = 0;
  for (const entry of table) {
    if (entry.uses.length === 1) {
      outerCount += 1;
      const side = sideOfDomain(entry.a, doc) ?? sideOfDomain(entry.b, doc);
      if (!side) {
        errors.push(`单边 ${entry.key} 仅邻「${entry.uses[0].regionName}」但不在域矩形边界上`);
      }
    } else if (entry.uses.length === 2) {
      innerCount += 1;
      const [u1, u2] = entry.uses;
      if (u1.regionId === u2.regionId) {
        errors.push(`共边 ${entry.key} 的两次使用属于同一区域 ${u1.regionId}（环重复边）`);
      }
      if (u1.dir === u2.dir) {
        errors.push(`内边 ${entry.key} 两侧方向相同，必须方向相反`);
      }
    } else {
      errors.push(`共边 ${entry.key} 被 ${entry.uses.length} 个环使用（合法值为 1 或 2）`);
    }
  }

  // 域外边逐侧无缝铺满检查（一维区间链接）
  const sides: Array<{ name: string; axis: 'x' | 'y'; fixed: Rat; lo: Rat; hi: Rat; at: (p: Pt) => Rat }> = [
    { name: 'bottom', axis: 'x', fixed: d.minY, lo: d.minX, hi: d.maxX, at: (p) => p.x },
    { name: 'top', axis: 'x', fixed: d.maxY, lo: d.minX, hi: d.maxX, at: (p) => p.x },
    { name: 'left', axis: 'y', fixed: d.minX, lo: d.minY, hi: d.maxY, at: (p) => p.y },
    { name: 'right', axis: 'y', fixed: d.maxX, lo: d.minY, hi: d.maxY, at: (p) => p.y },
  ];
  for (const side of sides) {
    const intervals: Array<{ lo: Rat; hi: Rat; key: string }> = [];
    for (const entry of table) {
      if (entry.uses.length !== 1) continue;
      const onSide =
        side.axis === 'x'
          ? entry.a.y.equals(side.fixed) && entry.b.y.equals(side.fixed)
          : entry.a.x.equals(side.fixed) && entry.b.x.equals(side.fixed);
      if (!onSide) continue;
      const c1 = side.at(entry.a);
      const c2 = side.at(entry.b);
      intervals.push({ lo: c1.min(c2), hi: c1.max(c2), key: entry.key });
    }
    if (intervals.length === 0) {
      errors.push(`域 ${side.name} 侧没有任何外边覆盖`);
      continue;
    }
    intervals.sort((p, q) => (p.lo.cmp(q.lo) < 0 ? -1 : p.lo.cmp(q.lo) > 0 ? 1 : 0));
    if (intervals[0].lo.cmp(side.lo) !== 0) {
      errors.push(`域 ${side.name} 侧起点未接到域角（缺口/越界）`);
    }
    if (intervals[intervals.length - 1].hi.cmp(side.hi) !== 0) {
      errors.push(`域 ${side.name} 侧终点未接到域角（缺口/越界）`);
    }
    for (let k = 1; k < intervals.length; k++) {
      const prev = intervals[k - 1];
      const cur = intervals[k];
      if (cur.lo.cmp(prev.hi) > 0) {
        errors.push(`域 ${side.name} 侧在 ${prev.hi} 与 ${cur.lo} 之间存在缝`);
      } else if (cur.lo.cmp(prev.hi) < 0) {
        errors.push(`域 ${side.name} 侧边 ${prev.key} 与 ${cur.key} 区间重叠`);
      }
    }
  }
  // 四个域角必须有顶点
  const corners: Pt[] = [
    { x: d.minX, y: d.minY }, { x: d.maxX, y: d.minY },
    { x: d.maxX, y: d.maxY }, { x: d.minX, y: d.maxY },
  ];
  for (const c of corners) {
    const found = Object.values(doc.vertices).some((v) => v.x.equals(c.x) && v.y.equals(c.y));
    if (!found) errors.push(`域角 ${c.x},${c.y} 缺少顶点`);
  }

  const domainArea = d.maxX.sub(d.minX).mul(d.maxY.sub(d.minY));
  const areaMatches = sumArea.equals(domainArea);
  if (!areaMatches) {
    errors.push(
      `面积不守恒：各区面积和 ${sumArea.toString()} != 域面积 ${domainArea.toString()}`,
    );
  }

  let probe: ProbeReport | undefined;
  if (runProbes) probe = probeCoverage(doc);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    domainArea,
    regionAreas,
    sumArea,
    areaMatches,
    edgeEntries: table,
    outerEdgeCount: outerCount,
    innerEdgeCount: innerCount,
    probe,
  };
}

/**
 * 有理网格探针覆盖：每维 24/12 个半格偏移点（坐标均为精确分数）。
 * 边上探针必须被对应共边的全部使用区以 boundary 命中；
 * 非边上探针必须恰在一个区域内部。
 */
export function probeCoverage(doc: ProjectDoc, cols = 24, rows = 12): ProbeReport {
  const failures: ProbeFailure[] = [];
  let probes = 0;
  const table = buildEdgeTable(doc);
  const w = doc.domain.maxX.sub(doc.domain.minX);
  const h = doc.domain.maxY.sub(doc.domain.minY);

  const check = (p: Pt) => {
    probes += 1;
    const edgeHits = table.filter((e) => onSegment(p, e.a, e.b));
    const rels = doc.regions.map((r) => ({
      region: r,
      relation: pointInRing(p, ringPoints(r.ring, doc.vertices)),
    }));
    const inside = rels.filter((r) => r.relation === 'inside');
    const boundary = rels.filter((r) => r.relation === 'boundary');

    if (edgeHits.length === 0) {
      if (inside.length !== 1 || boundary.length !== 0) {
        failures.push({
          x: p.x.toString(),
          y: p.y.toString(),
          reason: `非边探针覆盖异常：内部区 ${inside.map((r) => r.region.id).join(',') || '无'}，边界区 ${boundary.map((r) => r.region.id).join(',') || '无'}`,
        });
      }
      return;
    }

    // 边上探针：收集这些边的全部使用区
    const expectedRegionIds = new Set<string>();
    for (const e of edgeHits) for (const u of e.uses) expectedRegionIds.add(u.regionId);
    const boundaryIds = new Set(boundary.map((r) => r.region.id));
    const insideIds = new Set(inside.map((r) => r.region.id));
    const missing = [...expectedRegionIds].filter((id) => !boundaryIds.has(id));
    const extraBoundary = [...boundaryIds].filter((id) => !expectedRegionIds.has(id));
    if (inside.length !== 0 || missing.length > 0 || extraBoundary.length > 0) {
      failures.push({
        x: p.x.toString(),
        y: p.y.toString(),
        reason: `边上探针覆盖异常：命中边 ${edgeHits.map((e) => e.key).join('+')}，应邻区 ${[...expectedRegionIds].join(',')}，边界命中 ${[...boundaryIds].join(',')}，内部误判 ${[...insideIds].join(',')}`,
      });
    }
  };

  for (let i = 0; i < cols; i++) {
    const x = doc.domain.minX.add(w.mul(R(2 * i + 1, 2 * cols)));
    for (let j = 0; j < rows; j++) {
      const y = doc.domain.minY.add(h.mul(R(2 * j + 1, 2 * rows)));
      check({ x, y });
    }
  }
  return { probes, failures, ok: failures.length === 0 };
}

export interface PointClassification {
  point: Pt;
  regions: Array<{ id: string; name: string; relation: 'inside' | 'boundary' | 'outside' }>;
  edges: EdgeTableEntry[];
}

/** 精确点分类：不做“最近区”猜测；边上即返回边及其全部相邻区。 */
export function classifyPoint(doc: ProjectDoc, p: Pt): PointClassification {
  const table = buildEdgeTable(doc);
  const edges = table.filter((e) => onSegment(p, e.a, e.b));
  const regions = doc.regions.map((r) => ({
    id: r.id,
    name: r.name,
    relation: pointInRing(p, ringPoints(r.ring, doc.vertices)),
  }));
  return { point: p, regions, edges };
}

/** 与指定区域共边的所有邻区（含经由的 edge key 与方向）。 */
export function neighborsOf(
  doc: ProjectDoc,
  regionId: string,
): Array<{ regionId: string; regionName: string; keys: string[]; edgeIds: string[] }> {
  const table = buildEdgeTable(doc);
  const map = new Map<string, { regionId: string; regionName: string; keys: string[]; edgeIds: string[] }>();
  for (const entry of table) {
    const mine = entry.uses.filter((u) => u.regionId === regionId);
    if (mine.length === 0) continue;
    for (const u of entry.uses) {
      if (u.regionId === regionId) continue;
      let nb = map.get(u.regionId);
      if (!nb) {
        nb = { regionId: u.regionId, regionName: u.regionName, keys: [], edgeIds: [] };
        map.set(u.regionId, nb);
      }
      nb.keys.push(entry.key);
      if (entry.edgeId) nb.edgeIds.push(entry.edgeId);
    }
  }
  return [...map.values()];
}

/** 经过某顶点的全部共边条目（T 接点通常有 3 条）。 */
export function edgesAtVertex(doc: ProjectDoc, vertexId: string): EdgeTableEntry[] {
  return buildEdgeTable(doc).filter((e) => e.aId === vertexId || e.bId === vertexId);
}

/** 读入外部源文件后的独立重建：方向归一 + 边身份同步 + 全量验证。 */
export function rebuildAndVerify(doc: ProjectDoc): { report: ValidationReport; flipped: string[]; sync: ReturnType<typeof syncEdgeRegistry> } {
  const flipped = normalizeRingOrientations(doc);
  const sync = syncEdgeRegistry(doc);
  const report = validateDoc(doc, true);
  return { report, flipped, sync };
}

/** 仅供测试/脚本：断言两点几何相等的便捷比较。 */
export function samePoint(a: Pt, b: Pt): boolean {
  return ptEq(a, b);
}
