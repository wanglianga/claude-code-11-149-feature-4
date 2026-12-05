/**
 * 审计与常驻关系面板：
 *  - 真实共边访问计数（点选/邻区查询/跳转/基准演练反复访问同一接边）；
 *  - 操作与修补日志（切边传播、合并退役、拒绝原因、旧作业作废）；
 *  - 常驻关系：稳定 edgeId 注册表（含退役边与来源链）、区域墓碑/血缘。
 */
import { useMemo } from 'react';
import { workbench, useWorkbench } from '../store/workbench';
import type { AuditKind } from '../core/audit';

const KIND_LABEL: Record<AuditKind, string> = {
  op: '操作',
  repair: '修补',
  'edge-access': '边访问',
  'neighbor-query': '邻区查询',
  validate: '核验',
  persist: '持久化',
  'stale-job': '旧作业',
  error: '拒绝/错误',
  info: '信息',
};

const KIND_TONE: Record<AuditKind, string> = {
  op: 'blue',
  repair: 'purple',
  'edge-access': 'cyan',
  'neighbor-query': 'cyan',
  validate: 'green',
  persist: 'slate',
  'stale-job': 'amber',
  error: 'red',
  info: 'slate',
};

export function AuditPanel() {
  const state = useWorkbench();
  const audit = workbench.audit;
  // auditTick 变化驱动重渲染（AuditLog 为可变实例）
  void state.auditTick;

  const accessEntries = useMemo(
    () => [...audit.edgeAccessCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.auditTick],
  );
  const logs = useMemo(() => [...audit.entries].reverse(), [audit.entries.length, state.auditTick]);
  const registry = useMemo(() => Object.values(state.doc.edgeRegistry).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })), [state.doc]);
  const graveyard = state.doc.regionGraveyard;

  return (
    <div className="panel-section audit-panel">
      <div className="panel-head">
        <h2>审计 · 关系</h2>
        <span className="count-badge">{audit.entries.length} 条日志</span>
      </div>

      <div className="audit-sub">
        <h3>真实共边访问（累计计数）</h3>
        {accessEntries.length === 0 ? (
          <p className="muted small">在画布点选边、选择区域或沿邻区跳转后，这里记录对同一接边的反复访问。</p>
        ) : (
          <ul className="access-list">
            {accessEntries.map(([key, count]) => (
              <li key={key}>
                <span className="mono small access-key">{key}</span>
                <span className="access-count">×{count}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="audit-sub">
        <h3>操作 / 修补 / 拒绝日志</h3>
        <ul className="audit-log">
          {logs.length === 0 && <li className="muted small">暂无记录。</li>}
          {logs.map((e) => (
            <li key={e.seq} className={`audit-entry tone-${KIND_TONE[e.kind]}`}>
              <div className="audit-entry-head">
                <span className={`badge badge-${KIND_TONE[e.kind]}`}>{KIND_LABEL[e.kind]}</span>
                <span className="mono muted small">#{e.seq}{e.revision ? ` · rev${e.revision}` : ''}</span>
              </div>
              <p>{e.message}</p>
            </li>
          ))}
        </ul>
      </div>

      <details className="audit-sub" open>
        <summary>常驻边身份注册表（{registry.length} 条，含退役）</summary>
        <ul className="registry-list">
          {registry.map((rec) => (
            <li key={rec.id} className={rec.retired ? 'retired' : ''}>
              <div className="registry-row">
                <span className="mono"><strong>{rec.id}</strong> {rec.key}</span>
                {rec.retired ? <span className="badge badge-red">退役</span> : <span className="badge badge-green">在用</span>}
              </div>
              {rec.provenance && (
                <div className="provenance-line">
                  <Badge2 tone={rec.provenance.kind} />
                  {rec.provenance.fromEdgeId && <span className="mono">← {rec.provenance.fromEdgeId}</span>}
                  {rec.provenance.atVertexId && <span className="mono">@ {rec.provenance.atVertexId}</span>}
                  {rec.provenance.opId && <span className="mono muted">{rec.provenance.opId}</span>}
                </div>
              )}
            </li>
          ))}
        </ul>
      </details>

      <details className="audit-sub">
        <summary>区域身份墓碑与来源（{graveyard.length}）</summary>
        <ul className="graveyard-list">
          {graveyard.length === 0 && <li className="muted small">尚无身份删除。</li>}
          {graveyard.map((g) => (
            <li key={`${g.id}-${g.opId}`}>
              <div>
                <span className="swatch" style={{ background: g.color }} />
                <strong>{g.name}</strong> <span className="mono muted">{g.id}</span>
                <span className={`badge ${g.reason === 'merge-deleted' ? 'badge-amber' : 'badge-purple'}`}>
                  {g.reason === 'merge-deleted' ? '合并删除' : '切分替换'}
                </span>
              </div>
              <div className="mono small muted">面积 {g.area.n}/{g.area.d} → 后继 {g.successorIds.join('、')}；{g.note}</div>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function Badge2({ tone }: { tone: string }) {
  const map: Record<string, string> = {
    'seed-domain': '初始外边',
    'split-created': '切分新边',
    'split-subdivided': '切边细分',
    'cut-chain': '折线共边',
    'merge-removed': '合并删除',
  };
  return <span className={`badge badge-blue`}>{map[tone] ?? tone}</span>;
}
