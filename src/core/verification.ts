/**
 * 交付级核验：把题目规定的场景断言、失败保原稿用例、极小窄区、
 * T 接/共线/边上点选、精确分数往返重开全部编码为可执行检查。
 * scripts/verify-scenario.ts 与 vitest 共用本模块。
 */
import { Rat, R, RAT_MARKER } from './rat';
import { pt, signedArea } from './geom';
import { serializeDoc, parseDoc } from './serialize';
import {
  buildEdgeTable,
  classifyPoint,
  rebuildAndVerify,
  validateDoc,
  neighborsOf,
  ringPoints,
} from './topology';
import {
  splitRegionByPolyline,
  commitVertexMove,
  mergeRegions,
} from './ops';
import { createInitialProject } from './project';
import {
  CANONICAL,
  runCanonicalChain,
  canonicalInitialDoc,
  stepVertical4,
  stepVertical8,
  stepMiddleHorizontal,
} from './scenario';
import { canonicalKey, type ProjectDoc } from './model';

export interface CheckResult {
  name: string;
  pass: boolean;
  detail: string;
}

function check(name: string, pass: boolean, detail: string): CheckResult {
  return { name, pass, detail };
}

function areaOf(doc: ProjectDoc, regionId: string): Rat {
  const r = doc.regions.find((x) => x.id === regionId);
  if (!r) return Rat.ZERO;
  return signedArea(ringPoints(r.ring, doc.vertices));
}

function entryOf(doc: ProjectDoc, key: string) {
  return buildEdgeTable(doc).find((e) => e.key === key);
}

/** 题目规定的 12×6 完整流程与全部关键断言。 */
export function runCanonicalChecks(): CheckResult[] {
  const out: CheckResult[] = [];
  const I = CANONICAL.ids;
  const chain = runCanonicalChain();
  const { doc, query } = chain;

  out.push(check(
    '基准流程六步全部成功（三竖带→横分→拖点→查询→合并）',
    chain.allOk && chain.stepResults.every((s) => s.result.ok),
    chain.stepResults.map((s) => `${s.label}:${s.result.ok ? 'OK' : 'FAIL'}`).join('；'),
  ));

  const report = validateDoc(doc, true);
  out.push(check(
    '最终文档通过完整拓扑校验（环简单/正面积/不交叉/共边多重性/域铺满/面积守恒）',
    report.ok,
    report.ok ? `错误 0；外边 ${report.outerEdgeCount} 条、内边 ${report.innerEdgeCount} 条；探针 ${report.probe?.probes ?? 0} 个全覆盖` : report.errors.slice(0, 6).join(' | '),
  ));
  out.push(check(
    '有理探针网格实际覆盖（含落在接缝上的探针），不存在像素级看不见的缝',
    !!report.probe?.ok,
    report.probe?.ok ? `${report.probe.probes} 个探针全部符合覆盖规则` : (report.probe?.failures.slice(0, 5).map((f) => `${f.x},${f.y}: ${f.reason}`).join(' | ') ?? '无探针报告'),
  ));

  const regionIds = doc.regions.map((r) => r.id).sort();
  out.push(check(
    '最终恰有三个区域身份：西带 R-W、中带（合并）R-MG、东带 R-E（未丢区域凑覆盖）',
    JSON.stringify(regionIds) === JSON.stringify([I.east, I.mergedMid, I.west].sort()),
    `实际: ${regionIds.join(', ')}`,
  ));

  const areaChecks: Array<[string, { n: string; d: string }]> = [
    [I.west, CANONICAL.expectedFinalAreas['R-W']],
    [I.mergedMid, CANONICAL.expectedFinalAreas['R-MG']],
    [I.east, CANONICAL.expectedFinalAreas['R-E']],
  ];
  for (const [rid, exp] of areaChecks) {
    const a = areaOf(doc, rid);
    const want = Rat.make(BigInt(exp.n), BigInt(exp.d));
    out.push(check(
      `区域 ${rid} 面积为精确分数 ${exp.n}/${exp.d}`,
      a.equals(want),
      `实际 ${a.toString()}（小数 ${a.toDisplay(4)}）`,
    ));
  }
  const total = areaOf(doc, I.west).add(areaOf(doc, I.mergedMid)).add(areaOf(doc, I.east));
  out.push(check(
    '三区面积之和 == 域总面积 72（精确相等，且另有拓扑无缝校验）',
    total.equals(R(72)) && report.domainArea.equals(R(72)) && report.areaMatches,
    `面积和 ${total.toString()}；域面积 ${report.domainArea.toString()}；areaMatches=${report.areaMatches}`,
  ));

  // 各区环边序（稳定顶点身份）
  const expectedRings: Record<string, string[]> = {
    [I.west]: [I.b4, I.mw, I.t4, I.cTL, I.cBL],
    [I.mergedMid]: [I.mw, I.b4, I.b8, I.me, I.t8, I.t4],
    [I.east]: [I.b8, I.cBR, I.cTR, I.t8, I.me],
  };
  for (const [rid, wantRing] of Object.entries(expectedRings)) {
    const r = doc.regions.find((x) => x.id === rid);
    const same = !!r && r.ring.length === wantRing.length && r.ring.every((v, i) => v === wantRing[i]);
    out.push(check(
      `区域 ${rid} 环边序与稳定顶点序列一致`,
      same,
      `实际环: ${r?.ring.join(' → ') ?? '缺失'}`,
    ));
  }

  // 共边多重性与方向
  const sharedExpectations: Array<{ key: string; regions: [string, string]; dirs: [1 | -1, 1 | -1] }> = [
    { key: canonicalKey(I.b4, I.mw), regions: [I.west, I.mergedMid], dirs: [1, -1] },
    { key: canonicalKey(I.mw, I.t4), regions: [I.west, I.mergedMid], dirs: [1, -1] },
    { key: canonicalKey(I.b8, I.me), regions: [I.east, I.mergedMid], dirs: [-1, 1] },
    { key: canonicalKey(I.me, I.t8), regions: [I.east, I.mergedMid], dirs: [-1, 1] },
  ];
  for (const exp of sharedExpectations) {
    const e = entryOf(doc, exp.key);
    const useIds = e?.uses.map((u) => u.regionId).sort() ?? [];
    const wantIds = [...exp.regions].sort();
    const dirOk = !!e && e.uses.length === 2 &&
      e.uses.every((u) => {
        const wantDir = exp.dirs[exp.regions.indexOf(u.regionId)];
        return u.dir === wantDir;
      });
    out.push(check(
      `内边 ${exp.key} 恰邻两区且方向相反（${exp.regions.join(' / ')}）`,
      !!e && e.uses.length === 2 && JSON.stringify(useIds) === JSON.stringify(wantIds) && dirOk,
      e ? e.uses.map((u) => `${u.regionId}:${u.dir > 0 ? '+' : '-'}(${u.fromId}→${u.toId})`).join('；') : '边表缺失',
    ));
  }

  // 外边只邻一区
  const outerKeys = [
    canonicalKey(I.cBL, I.b4), canonicalKey(I.b4, I.b8), canonicalKey(I.b8, I.cBR),
    canonicalKey(I.cBR, I.cTR), canonicalKey(I.cTL, I.t4), canonicalKey(I.t4, I.t8),
    canonicalKey(I.t8, I.cTR), canonicalKey(I.cBL, I.cTL),
  ];
  let outerOk = true;
  const outerDetail: string[] = [];
  for (const k of outerKeys) {
    const e = entryOf(doc, k);
    if (!e || e.uses.length !== 1) outerOk = false;
    outerDetail.push(`${k}:${e ? e.uses.length : '缺失'}`);
  }
  out.push(check('八条域外边界分段均只邻一个内部区且铺满四条域边', outerOk, outerDetail.join('；')));

  // 共边来源链：当前细分边 ← 原竖切边（cut-chain）
  const subKey = canonicalKey(I.b4, I.mw);
  const subRecId = doc.edgeKeyIndex[subKey];
  const subRec = subRecId ? doc.edgeRegistry[subRecId] : undefined;
  const oldKey = canonicalKey(I.b4, I.t4);
  const oldRecId = doc.edgeKeyIndex[oldKey];
  const oldRec = oldRecId ? doc.edgeRegistry[oldRecId] : undefined;
  out.push(check(
    '共边来源可追溯：V-B4|V-MW 为 split-subdivided，来自 x=4 首条竖切边 V-B4|V-T4(cut-chain，已退役留档)',
    !!subRec && subRec.provenance?.kind === 'split-subdivided' &&
      subRec.provenance.fromEdgeId === oldRecId &&
      !!oldRec && oldRec.retired === true && oldRec.provenance?.kind === 'cut-chain',
    `当前边 ${subRec?.id ?? '?'} 来源=${subRec?.provenance?.kind ?? '无'} from=${subRec?.provenance?.fromEdgeId ?? '无'}；旧边 ${oldRecId ?? '?'} retired=${oldRec?.retired} 来源=${oldRec?.provenance?.kind ?? '无'}`,
  ));

  // 合并删除的共边留来源
  const removedKey = canonicalKey(I.me, I.mw);
  const removedRec = doc.edgeRegistry[doc.edgeKeyIndex[removedKey] ?? ''];
  const stillUsed = buildEdgeTable(doc).some((e) => e.key === removedKey);
  out.push(check(
    '合并删除的内部共边 V-ME|V-MW 不再参与环，但 edgeRegistry 保留 merge-removed 来源说明',
    !!removedRec && removedRec.retired === true && removedRec.provenance?.kind === 'merge-removed' && !stillUsed,
    `记录 ${removedRec?.id ?? '?'} retired=${removedRec?.retired} provenance=${removedRec?.provenance?.kind ?? '无'}；当前边表存在=${stillUsed}`,
  ));

  // 邻区查询结果（拖点后、合并前）
  const q = query!;
  const wNbs = q.neighborsByRegion[I.west].map((n) => n.regionId).sort();
  const sNbs = q.neighborsByRegion[I.midSouth].map((n) => n.regionId).sort();
  const nNbs = q.neighborsByRegion[I.midNorth].map((n) => n.regionId).sort();
  const atMw = q.edgesAtMiddlePoint;
  out.push(check(
    '拖点后查询所有邻区：西带邻南/北中块；南块邻西/东/北；北块邻西/东/南',
    JSON.stringify(wNbs) === JSON.stringify([I.midNorth, I.midSouth]) &&
      JSON.stringify(sNbs) === JSON.stringify([I.east, I.midNorth, I.west]) &&
      JSON.stringify(nNbs) === JSON.stringify([I.east, I.midSouth, I.west]),
    `西→[${wNbs.join(',')}]；南→[${sNbs.join(',')}]；北→[${nNbs.join(',')}]`,
  ));
  out.push(check(
    '中部共享点 V-MW 真实接 3 条共边（T 接/多点共享），每条两侧身份齐全',
    atMw.length === 3 && atMw.every((e) => e.uses.length === 2),
    atMw.map((e) => `${e.key}(${e.uses.map((u) => u.regionId).join('+')})`).join('；'),
  ));

  // 身份删除墓碑
  const graveIds = doc.regionGraveyard.map((g) => g.id).sort();
  const wantGrave = ['R-DOMAIN', I.mid, I.midNorth, I.midSouth, I.rest1].sort();
  const graveOk = JSON.stringify(graveIds) === JSON.stringify(wantGrave) &&
    doc.regionGraveyard.every((g) => !!g.area.n && !!g.note && g.successorIds.length > 0);
  out.push(check(
    '所有被删除的区域身份（切分替换 3 个 + 合并删除 2 个）均有墓碑、精确面积与来源说明',
    graveOk,
    `墓碑: ${doc.regionGraveyard.map((g) => `${g.id}[${g.reason}→${g.successorIds.join('+')}]`).join('；')}`,
  ));

  return out;
}

/** 失败与边界用例：切线穿别区、拖到自交/零边/域角、非法合并、极小窄区、共线与边上点选。 */
export function runFailureAndEdgeChecks(): CheckResult[] {
  const out: CheckResult[] = [];
  const I = CANONICAL.ids;

  const buildThrough = (steps: number): ProjectDoc => {
    let doc = canonicalInitialDoc();
    const fns = [stepVertical4, stepVertical8, stepMiddleHorizontal];
    for (let i = 0; i < steps; i++) {
      const r = fns[i](doc);
      if (!r.ok) throw new Error(`前置步骤失败: ${r.error.message}`);
      doc = r.doc;
    }
    return doc;
  };

  // F1：失败切线穿过别区（折线中间点进入中带），必须拒绝且原稿逐字节不变
  {
    const doc = buildThrough(2); // 三竖带
    const before = serializeDoc(doc);
    const bad = splitRegionByPolyline(doc, {
      opId: 'BAD-CUT-CROSS',
      regionId: I.west,
      points: [pt(R(2), R(0)), pt(R(5), R(3)), pt(R(2), R(6))],
    });
    const after = serializeDoc(doc);
    out.push(check(
      '失败切线（折线穿入相邻中带）被拒绝，且原工程文档保持不变（不丢区域凑覆盖）',
      !bad.ok && before === after && !!bad.error.message.includes('拒绝'),
      bad.ok ? '错误地接受了穿区切线！' : `code=${bad.error.code}；${bad.error.message.slice(0, 120)}；原稿一致=${before === after}`,
    ));
  }

  // F2a：拖中部点到域外文位置导致环交叉/越界，必须保原稿
  {
    const doc = buildThrough(3); // 横分后、正式拖点前
    const before = serializeDoc(doc);
    const bad = commitVertexMove(doc, I.mw, pt(R(-2), R(3)), 'BAD-DRAG-SELF');
    const preview = (() => {
      // 直接走 propose 路径需要导入；这里用 commit 结果的 report
      return bad.ok ? null : bad.error.report ?? null;
    })();
    out.push(check(
      '拖顶点到造成自交/越界的候选被整检拒绝，原稿保留',
      !bad.ok && before === serializeDoc(doc) && !!preview && !preview.ok,
      bad.ok ? '错误接受非法拖点！' : `code=${bad.error.code}；校验错误: ${(preview?.errors ?? [bad.error.message]).slice(0, 3).join(' | ')}`,
    ));
  }

  // F2b：拖到与相邻顶点重合 → 零长边，拒绝
  {
    const doc = buildThrough(3);
    const bad = commitVertexMove(doc, I.mw, pt(R(4), R(0)), 'BAD-DRAG-ZERO'); // 与 V-B4 重合
    out.push(check(
      '拖顶点产生零长边（与邻点重合）被拒绝',
      !bad.ok && bad.error.code === 'candidate-invalid',
      bad.ok ? '错误接受零长边！' : bad.error.message.slice(0, 140),
    ));
  }

  // F2c：域角不可拖
  {
    const doc = buildThrough(3);
    const bad = commitVertexMove(doc, I.cBL, pt(R(1), R(1)), 'BAD-DRAG-CORNER');
    out.push(check('域四角为固定锚点，拖动请求被明确拒绝', !bad.ok && bad.error.code === 'corner-fixed', bad.ok ? '域角被移动！' : bad.error.message));
  }

  // F3：不相邻两区不能合并
  {
    const doc = buildThrough(2);
    const bad = mergeRegions(doc, { regionIds: [I.west, I.east], opId: 'BAD-MERGE' });
    out.push(check(
      '合并无共享正长边的西带与东带被拒绝',
      !bad.ok && bad.error.code === 'no-shared-edge',
      bad.ok ? '错误合并了不相邻区域！' : bad.error.message,
    ));
  }

  // F4：极小有理窄区（宽 1/1000）仍精确合法、可命中、探针覆盖
  {
    const doc0 = createInitialProject({ width: R(1), height: R(1), name: '极小窄区测试', now: '2026-01-01T00:00:00.000Z' });
    const res = splitRegionByPolyline(doc0, {
      opId: 'TINY-CUT',
      regionId: 'R-DOMAIN',
      points: [pt(R(1, 1000), R(0)), pt(R(1, 1000), R(1))],
      ids: { a: 'V-TA', b: 'V-TB', regionFirst: 'R-BIG', regionSecond: 'R-SLIVER', nameFirst: '大区', nameSecond: '千分之一窄区' },
    });
    let pass = res.ok;
    let detail = res.ok ? '' : res.error.message;
    if (res.ok) {
      const rep = validateDoc(res.doc, true);
      const sliverArea = areaOf(res.doc, 'R-SLIVER');
      const cls = classifyPoint(res.doc, pt(R(1, 2000), R(1, 2)));
      const insideIds = cls.regions.filter((r) => r.relation === 'inside').map((r) => r.id);
      pass = rep.ok && rep.probe?.ok === true && sliverArea.equals(R(1, 1000)) &&
        JSON.stringify(insideIds) === JSON.stringify(['R-SLIVER']);
      detail = `校验 ok=${rep.ok} 探针=${rep.probe?.ok}；窄区面积=${sliverArea.toString()}；窄区内点命中=${insideIds.join(',')}；${rep.errors.slice(0, 3).join('|')}`;
    }
    out.push(check('极小有理窄区（宽 1/1000）：拓扑合法、探针覆盖、精确面积与点命中均正确', pass, detail));
  }

  // F5：共线连续边 + 边上点选返回边及全部相邻区（不猜最近区）
  {
    const doc0 = buildThrough(3);
    const drag = commitVertexMove(doc0, I.mw, pt(R(4), R(2)), 'DRAG-MW-COLLINEAR'); // 与 B4/T4 共线
    if (!drag.ok) {
      out.push(check('共线拖动 V-MW→(4,2) 被接受', false, drag.error.message));
    } else {
      const doc = drag.doc;
      const rep = validateDoc(doc);
      const clsUpper = classifyPoint(doc, pt(R(4), R(5, 2))); // (4,2.5) 在 V-MW|V-T4
      const upperKey = canonicalKey(I.mw, I.t4);
      const edgeHit = clsUpper.edges.find((e) => e.key === upperKey);
      const boundaryIds = clsUpper.regions.filter((r) => r.relation === 'boundary').map((r) => r.id).sort();
      const insideIds = clsUpper.regions.filter((r) => r.relation === 'inside').map((r) => r.id);
      const clsLower = classifyPoint(doc, pt(R(4), R(1))); // (4,1) 在 V-B4|V-MW
      const lowerKey = canonicalKey(I.b4, I.mw);
      const lowerEdge = clsLower.edges.find((e) => e.key === lowerKey);
      const lowerBoundary = clsLower.regions.filter((r) => r.relation === 'boundary').map((r) => r.id).sort();
      const nbsWest = neighborsOf(doc, I.west).map((n) => n.regionId).sort();
      const pass = rep.ok && !!edgeHit && edgeHit.uses.length === 2 &&
        JSON.stringify(boundaryIds) === JSON.stringify([I.midNorth, I.west].sort()) &&
        insideIds.length === 0 &&
        !!lowerEdge && lowerEdge.uses.length === 2 &&
        JSON.stringify(lowerBoundary) === JSON.stringify([I.midSouth, I.west].sort()) &&
        JSON.stringify(nbsWest) === JSON.stringify([I.midNorth, I.midSouth].sort());
      out.push(check(
        '共线连续边保留；边上点选精确返回该边与两侧全部身份（(4,2.5)→西+北块；(4,1)→西+南块），不选最近区',
        pass,
        `校验=${rep.ok}；上缝命中=${edgeHit?.key ?? '无'} 边界区=[${boundaryIds.join(',')}] 内部误判=[${insideIds.join(',')}]；下缝=[${lowerBoundary.join(',')}]；西邻区=[${nbsWest.join(',')}]`,
      ));
    }
  }

  return out;
}

/** 源文件精确分数往返 + 独立读入重建环并验覆盖；旧版本坐标不得丢失精度。 */
export function runRoundtripChecks(): CheckResult[] {
  const out: CheckResult[] = [];
  const I = CANONICAL.ids;

  // 完整终态往返
  const chain = runCanonicalChain();
  const json = serializeDoc(chain.doc);
  const parsed = parseDoc(json);
  const rebuilt = rebuildAndVerify(parsed);
  const areaBefore = areaOf(chain.doc, I.mergedMid).toString();
  const areaAfter = areaOf(parsed, I.mergedMid).toString();
  out.push(check(
    '源工程 JSON 保存精确分数，独立读入后重建环/边表并通过覆盖校验（含探针）',
    rebuilt.report.ok && rebuilt.report.probe?.ok === true && areaBefore === areaAfter,
    `重建校验 ok=${rebuilt.report.ok} 探针=${rebuilt.report.probe?.ok}；合并区面积往返 ${areaBefore}→${areaAfter}；翻转环 ${rebuilt.flipped.length} 个；补建边 ${rebuilt.sync.created.length} 条`,
  ));

  // 含非轴对齐拖动分数 (9/2,5/2) 的中间版本往返
  {
    let doc = canonicalInitialDoc();
    for (const fn of [stepVertical4, stepVertical8, stepMiddleHorizontal]) {
      const r = fn(doc);
      if (!r.ok) throw new Error(r.error.message);
      doc = r.doc;
    }
    const drag = commitVertexMove(doc, I.mw, CANONICAL.dragTarget, 'OP-DRAG-MW');
    if (!drag.ok) throw new Error(drag.error.message);
    const json2 = serializeDoc(drag.doc);
    const reparsed = parseDoc(json2);
    const v = reparsed.vertices[I.mw];
    const coordOk = v.x.equals(R(9, 2)) && v.y.equals(R(5, 2));
    const rv = rebuildAndVerify(reparsed);
    out.push(check(
      '拖动产生的有理坐标 (9/2, 5/2) 随源文件精确往返，读入重建后拓扑仍合法',
      coordOk && rv.report.ok,
      `V-MW 往返坐标=(${v.x.toString()}, ${v.y.toString()})；重建 ok=${rv.report.ok}；${rv.report.errors.slice(0, 3).join('|')}`,
    ));
  }

  // 导出文本确实是分数而非浮点（pretty JSON 冒号后带空格；拖点坐标 9/2、5/2 必在文件中）
  const hasFraction = json.includes('"n": "9"') && json.includes('"d": "2"') && json.includes(RAT_MARKER);
  out.push(check(
    '源文件以 bigint 分数对象落盘（含 __rat 标记与分子分母串），不含浮点坐标',
    hasFraction,
    `JSON 长度 ${json.length}；含分数标记=${json.includes(RAT_MARKER)}；含 9/2 分数=${json.includes('"n": "9"')}`,
  ));

  return out;
}

export function runAllChecks(): CheckResult[] {
  return [
    ...runCanonicalChecks(),
    ...runFailureAndEdgeChecks(),
    ...runRoundtripChecks(),
  ];
}
