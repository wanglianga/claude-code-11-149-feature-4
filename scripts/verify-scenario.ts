/**
 * 本题交付验证脚本（无需浏览器、无网络）：
 *   npm run verify
 * 执行：
 *   1) 12×6 基准流程（三竖带→中带横分→拖中部共享点→查询邻区→合并两中块）
 *      并逐条断言环边序、共边来源、方向、面积 72、探针无缝覆盖；
 *   2) 失败用例（切线穿别区、拖到自交/零边/域角、非法合并）保原稿；
 *   3) T 接/共线连续边/边上点选/极小有理窄区；
 *   4) 源工程精确分数 JSON 独立读入重建；
 *   5) IndexedDB 保存/列表/读回/自动保存/删除往返（fake-indexeddb）。
 * 任一断言失败则进程退出码 1。
 */
import 'fake-indexeddb/auto';
import { runAllChecks, type CheckResult } from '../src/core/verification';
import { runRasterChecks } from '../src/core/raster-verification';
import { runCanonicalChain, CANONICAL } from '../src/core/scenario';
import { signedArea } from '../src/core/geom';
import { ringPoints } from '../src/core/topology';
import { Rat } from '../src/core/rat';
import {
  saveProjectDoc,
  listSavedProjects,
  loadSavedProject,
  deleteSavedProject,
  autosaveDoc,
  loadAutosave,
} from '../src/store/idb';

function printChecks(title: string, checks: CheckResult[]): number {
  let failed = 0;
  console.log(`\n=== ${title}（${checks.length} 项）===`);
  for (const c of checks) {
    if (!c.pass) failed += 1;
    console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}`);
    if (!c.pass || process.env.VERBOSE) console.log(`       ${c.detail}`);
  }
  return failed;
}

async function idbChecks(): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const chain = runCanonicalChain();
  const doc = chain.doc;

  await saveProjectDoc(doc, '2026-12-04T00:00:00.000Z');
  const list = await listSavedProjects();
  results.push({
    name: 'IndexedDB 保存工程后可在工程列表中看到记录',
    pass: list.some((p) => p.id === doc.id && p.name === doc.name),
    detail: `列表: ${list.map((p) => `${p.id}@rev${p.revision}`).join(', ') || '空'}`,
  });

  const loaded = await loadSavedProject(doc.id);
  const areaOk = loaded
    ? signedArea(ringPoints(loaded.regions.find((r) => r.id === CANONICAL.ids.mergedMid)!.ring, loaded.vertices))
        .equals(Rat.make(45n, 2n))
    : false;
  const ringOk = !!loaded && loaded.regions.length === 3 && loaded.vertices[CANONICAL.ids.mw].x.equals(Rat.make(9n, 2n));
  results.push({
    name: 'IndexedDB 读回源工程并重建：三区、合并区面积 45/2、拖点坐标 9/2 精确一致',
    pass: areaOk && ringOk,
    detail: `loaded=${!!loaded} 面积45/2=${areaOk} 坐标9/2=${ringOk}`,
  });

  await autosaveDoc(doc);
  const auto = await loadAutosave();
  results.push({
    name: '自动保存草稿可在“中止/重开”后恢复同版工程（revision 与拓扑一致）',
    pass: !!auto && auto.revision === doc.revision && auto.regions.length === 3,
    detail: `autosave revision=${auto?.revision}，当前 revision=${doc.revision}`,
  });

  await deleteSavedProject(doc.id);
  const listAfter = await listSavedProjects();
  results.push({
    name: '删除 IndexedDB 工程记录生效',
    pass: !listAfter.some((p) => p.id === doc.id),
    detail: `删除后列表: ${listAfter.map((p) => p.id).join(', ') || '空'}`,
  });

  return results;
}

async function main(): Promise<void> {
  console.log('有理平面分区编辑台 — 交付验证');
  console.log(`Node ${process.version}；时间 ${new Date().toISOString()}`);

  const coreChecks = runAllChecks();
  const idb = await idbChecks();
  const raster = await runRasterChecks();
  const all = [...coreChecks, ...idb, ...raster];

  printChecks('核心几何/拓扑/事务/场景/往返', coreChecks);
  printChecks('IndexedDB 持久化往返', idb);
  printChecks('分区面积栅格化（精确覆盖/规定样例/预算/取消/产物）', raster);

  const passed = all.filter((c) => c.pass).length;
  const failed = all.length - passed;
  console.log('\n------------------------------------------------------------');
  console.log(`合计 ${all.length} 项：通过 ${passed}，失败 ${failed}`);
  if (failed === 0) {
    console.log('VERIFY_RESULT: ALL_PASS');
  } else {
    console.log('VERIFY_RESULT: HAS_FAILURES');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('验证脚本异常:', err);
  process.exitCode = 1;
});
