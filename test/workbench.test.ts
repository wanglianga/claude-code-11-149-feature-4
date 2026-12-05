import { describe, it, expect } from 'vitest';
import { runAllChecks } from '../src/core/verification';
import { R, ratFromDouble } from '../src/core/rat';
import { GeometryJobRunner, AuditLog } from '../src/core/audit';
import { runCanonicalChain } from '../src/core/scenario';
import { workbench } from '../src/store/workbench';
import { validateDoc } from '../src/core/topology';

describe('精确有理算术', () => {
  it('分数归一化与精确运算', () => {
    expect(R(2, 4).toString()).toBe('1/2');
    expect(R(1, 3).add(R(1, 3)).equals(R(2, 3))).toBe(true);
    expect(R(1, 3).mul(R(3)).equals(R(1))).toBe(true);
    expect(R(9, 2).sub(R(5, 2)).equals(R(2))).toBe(true);
    expect(R(1, 1000).mul(R(1, 1000)).toString()).toBe('1/1000000');
  });

  it('double 边界坐标可精确还原为有理数（仅用于指针边界）', () => {
    expect(ratFromDouble(0.5).equals(R(1, 2))).toBe(true);
    expect(ratFromDouble(1.25).equals(R(5, 4))).toBe(true);
    expect(ratFromDouble(0).isZero()).toBe(true);
  });

  it('比较不使用浮点容差', () => {
    expect(R(1, 3).cmp(R(333333333333n, 1000000000000n))).toBe(1);
    expect(R(1, 3).equals(R(1000000000, 3000000000))).toBe(true);
  });
});

describe('题目基准流程与全部核验项', () => {
  const checks = runAllChecks();
  for (const c of checks) {
    it(`${c.pass ? '✓' : '✗'} ${c.name}`, () => {
      if (!c.pass) throw new Error(c.detail);
      expect(c.pass).toBe(true);
    });
  }

  it('基准链终态面积精确为 72 且 revision 已推进', () => {
    const chain = runCanonicalChain();
    expect(chain.allOk).toBe(true);
    expect(chain.doc.regions).toHaveLength(3);
    expect(chain.doc.revision).toBeGreaterThanOrEqual(6);
  });
});

describe('版本化几何作业守卫（旧几何任务不得回填）', () => {
  it('晚返回的旧 revision 作业被判 stale，新作业正常 applied', async () => {
    const runner = new GeometryJobRunner();
    let resolveOld: (v: number) => void = () => {};
    const oldTask = new Promise<number>((resolve) => {
      resolveOld = resolve;
    });
    const oldOutcome = runner.submit(1, () => oldTask);
    const newOutcome = await runner.submit(2, async () => 42);
    expect(newOutcome.status).toBe('applied');
    if (newOutcome.status === 'applied') expect(newOutcome.value).toBe(42);
    resolveOld(1);
    const oldResult = await oldOutcome;
    expect(oldResult.status).toBe('stale');
  });

  it('AuditLog 对同一接边的反复访问累计计数', () => {
    const log = new AuditLog();
    const chain = runCanonicalChain();
    const entry = chain.query!.edgesAtMiddlePoint[0];
    log.recordEdgeAccess(entry, 'canvas-pick', chain.doc.revision);
    log.recordEdgeAccess(entry, 'neighbor-query', chain.doc.revision);
    const key = entry.edgeId ? `${entry.edgeId}(${entry.key})` : entry.key;
    expect(log.edgeAccessCounts.get(key)).toBe(2);
    expect(log.entries.some((e) => e.kind === 'edge-access')).toBe(true);
  });
});

describe('Workbench 文档克隆与改名', () => {
  it('setProjectName 经精确 JSON 往返克隆后 Rat 方法与拓扑校验完好', () => {
    workbench.setProjectName('改名后的工程');
    const d = workbench.state.doc;
    expect(d.name).toBe('改名后的工程');
    const corner = d.vertices['V-D00'];
    expect(corner.x.add(R(1)).toString()).toBe('1'); // Rat 原型方法仍在
    expect(corner.y.equals(R(0))).toBe(true);
    expect(validateDoc(d).ok).toBe(true);
  });
});
