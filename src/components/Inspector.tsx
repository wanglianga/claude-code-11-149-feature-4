/**
 * 右侧检查器：
 *  - 未选择时显示当前文档实时拓扑校验摘要；
 *  - 选区域：稳定身份、精确面积、环顶点序、血缘来源、邻区跳转；
 *  - 选边：edgeId/规范键、端点精确坐标、长度平方、两侧区域身份与方向、共边来源；
 *  - 选顶点：精确坐标、类型、经过的共边与区域。
 * 点边永远展示全部相邻区，不擅自选最近区。
 */
import { useMemo, type ReactNode } from 'react';
import type { ProjectDoc } from '../core/model';
import { buildEdgeTable, edgesAtVertex, neighborsOf, validateDoc, ringPoints } from '../core/topology';
import { signedArea, lengthDisplay } from '../core/geom';
import { CANONICAL } from '../core/scenario';
import type { Selection } from './types';

interface InspectorProps {
  doc: ProjectDoc;
  selection: Selection;
  onJumpRegion: (id: string) => void;
  onSelectEdge: (key: string) => void;
  onSelectVertex: (id: string) => void;
}

function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'green' | 'red' | 'blue' | 'amber' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

function LineageBlock({ doc, regionId }: { doc: ProjectDoc; regionId: string }) {
  const r = doc.regions.find((x) => x.id === regionId);
  if (!r) return null;
  const lin = r.lineage;
  return (
    <div className="inspector-block">
      <h4>身份来源（血缘）</h4>
      {lin.bornBy === 'seed' && <p className="muted">初始种子区域，即整个工作域。</p>}
      {lin.bornBy === 'split' && (
        <p>
          由父区域 <span className="mono">{lin.parentId}</span> 经折线切分产生（op <span className="mono">{lin.opId}</span>）。
          {lin.note ? ` ${lin.note}` : ''}
        </p>
      )}
      {lin.bornBy === 'merge' && (
        <div>
          <p>明确合并产生（op <span className="mono">{lin.opId}</span>），以下区域身份已按授权删除并保来源：</p>
          <ul className="lineage-list">
            {lin.mergedFrom?.map((m) => (
              <li key={m.id}>
                <span className="swatch" style={{ background: m.color }} />
                <span>{m.name}</span>
                <span className="mono muted">{m.id}</span>
                <Badge tone="amber">面积 {m.area.n}/{m.area.d}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function Inspector(props: InspectorProps) {
  const { doc, selection } = props;
  const report = useMemo(() => validateDoc(doc, false), [doc]);
  const table = useMemo(() => buildEdgeTable(doc), [doc]);

  if (!selection) {
    return (
      <aside className="inspector">
        <div className="panel-head"><h2>检查器</h2></div>
        <div className="inspector-block">
          <h4>当前工程拓扑核验（实时）</h4>
          <div className={`validate-banner ${report.ok ? 'ok' : 'bad'}`}>
            {report.ok ? '✓ 覆盖恰一次，拓扑无缝，面积守恒' : `✗ ${report.errors.length} 个问题`}
          </div>
          <ul className="stat-list">
            <li><span>区域</span><strong>{doc.regions.length}</strong></li>
            <li><span>顶点</span><strong>{Object.keys(doc.vertices).length}</strong></li>
            <li><span>共边表条目</span><strong>{table.length}（外 {report.outerEdgeCount} / 内 {report.innerEdgeCount}）</strong></li>
            <li><span>区面积和</span><strong className="mono">{report.sumArea.toString()}</strong></li>
            <li><span>域面积</span><strong className="mono">{report.domainArea.toString()}</strong></li>
            <li><span>版本 revision</span><strong className="mono">{doc.revision}</strong></li>
          </ul>
          {!report.ok && (
            <ul className="error-list">
              {report.errors.slice(0, 8).map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}
        </div>
        <div className="inspector-block">
          <h4>操作指引</h4>
          <ol className="hint-list">
            <li>顶部切换「折线分区」：首尾点落在边内部，中间点在同一区域内部。</li>
            <li>切换「合并」：点选两个共边区域后合并。</li>
            <li>选择模式下拖动蓝色非域角顶点；非法候选不会提交。</li>
            <li>点边查看两侧身份，点邻区 chips 沿接边跳转。</li>
            <li>Ctrl/⌘+Z 撤销，Ctrl/⌘+Shift+Z 重做；工程自动存入 IndexedDB。</li>
          </ol>
        </div>
        <div className="inspector-block">
          <h4>题目基准验收路径</h4>
          <p className="muted">
            点击顶部「▶ 基准演练」自动执行：12×6 三竖带 → 中带横分 → 拖 V-MW 到 (9/2, 5/2)
            → 查询邻区 → 合并两中块。终态面积 西 51/2 + 中 45/2 + 东 24 = <strong>72</strong>。
            命令行 <code>npm run verify</code> 可跑全部 35 项断言。
          </p>
        </div>
      </aside>
    );
  }

  if (selection.kind === 'region') {
    const r = doc.regions.find((x) => x.id === selection.id);
    if (!r) return <aside className="inspector"><div className="panel-head"><h2>检查器</h2></div><p className="muted">选择的区域已不存在（可能已被合并）。</p></aside>;
    const pts = ringPoints(r.ring, doc.vertices);
    const area = signedArea(pts);
    const nbs = neighborsOf(doc, r.id);
    return (
      <aside className="inspector">
        <div className="panel-head"><h2>区域详情</h2><Badge tone="blue">REGION</Badge></div>
        <div className="inspector-block">
          <div className="detail-title">
            <span className="swatch large" style={{ background: r.color }} />
            <div>
              <div className="detail-name">{r.name}</div>
              <div className="mono muted">{r.id}</div>
            </div>
          </div>
          <ul className="stat-list">
            <li><span>精确面积</span><strong className="mono">{area.toString()}</strong></li>
            <li><span>小数近似</span><strong>{area.toDisplay(6)}</strong></li>
            <li><span>环顶点数</span><strong>{r.ring.length}</strong></li>
          </ul>
        </div>
        <div className="inspector-block">
          <h4>环边序（CCW 稳定顶点）</h4>
          <ol className="ring-order">
            {r.ring.map((vid, i) => {
              const v = doc.vertices[vid];
              return (
                <li key={`${vid}-${i}`}>
                  <button type="button" className="mono link-btn" onClick={() => props.onSelectVertex(vid)}>
                    {vid}
                  </button>
                  <span className="muted">({v?.x.toString()}, {v?.y.toString()})</span>
                </li>
              );
            })}
          </ol>
        </div>
        <div className="inspector-block">
          <h4>邻区（沿共边跳转）</h4>
          {nbs.length === 0 ? <p className="muted">无邻区（初始全域）。</p> : (
            <div className="chip-wrap">
              {nbs.map((n) => {
                const nr = doc.regions.find((x) => x.id === n.regionId);
                return (
                  <button key={n.regionId} type="button" className="neighbor-chip-btn" onClick={() => props.onJumpRegion(n.regionId)}>
                    <span className="swatch" style={{ background: nr?.color ?? '#999' }} />
                    {n.regionName} <span className="mono muted">{n.regionId}</span>
                    <Badge tone="slate">{n.keys.length} 边</Badge>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <LineageBlock doc={doc} regionId={r.id} />
      </aside>
    );
  }

  if (selection.kind === 'edge') {
    const entry = table.find((e) => e.key === selection.key);
    if (!entry) return <aside className="inspector"><div className="panel-head"><h2>检查器</h2></div><p className="muted">边已不在当前共边表中。</p></aside>;
    const rec = entry.record ?? (entry.edgeId ? doc.edgeRegistry[entry.edgeId] : undefined);
    return (
      <aside className="inspector">
        <div className="panel-head"><h2>共边详情</h2><Badge tone={entry.uses.length === 2 ? 'green' : 'amber'}>{entry.uses.length === 2 ? '内边 · 2 区' : '外边 · 1 区'}</Badge></div>
        <div className="inspector-block">
          <ul className="stat-list">
            <li><span>稳定 edgeId</span><strong className="mono">{entry.edgeId ?? '—'}</strong></li>
            <li><span>规范键</span><strong className="mono small">{entry.key}</strong></li>
            <li><span>端点</span><strong className="mono">{entry.aId} ↔ {entry.bId}</strong></li>
            <li><span>端点坐标</span><strong className="mono small">({entry.a.x.toString()}, {entry.a.y.toString()})<br />({entry.b.x.toString()}, {entry.b.y.toString()})</strong></li>
            <li><span>长度²（精确）</span><strong className="mono">{entry.lengthSq.toString()}</strong></li>
            <li><span>长度（显示）</span><strong>{lengthDisplay(entry.a, entry.b)}</strong></li>
            {rec?.retired && <li><span>状态</span><Badge tone="red">已退役（保留来源）</Badge></li>}
          </ul>
        </div>
        <div className="inspector-block">
          <h4>两侧区域身份与方向（不做最近区猜测）</h4>
          <ul className="edge-uses">
            {entry.uses.map((u, i) => {
              const r = doc.regions.find((x) => x.id === u.regionId);
              return (
                <li key={i}>
                  <button type="button" className="edge-use-card" onClick={() => props.onJumpRegion(u.regionId)}>
                    <span className="swatch large" style={{ background: r?.color ?? '#999' }} />
                    <div className="edge-use-main">
                      <div><strong>{u.regionName}</strong> <span className="mono muted">{u.regionId}</span></div>
                      <div className="mono small">{u.fromId} → {u.toId} 方向 {u.dir > 0 ? '+' : '−'}（相对规范方向）</div>
                    </div>
                    <span className="jump-arrow">跳转 →</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {entry.uses.length === 2 && (
            <p className="muted small">两条有向环在该边上方向相反，满足内边拓扑不变量。</p>
          )}
        </div>
        <div className="inspector-block">
          <h4>共边来源</h4>
          {rec?.provenance ? (
            <div className="provenance">
              <Badge tone="blue">{rec.provenance.kind}</Badge>
              {rec.provenance.opId && <p className="mono small">op: {rec.provenance.opId}</p>}
              {rec.provenance.fromEdgeId && <p className="small">继承/细分自边 <button className="link-btn mono" onClick={() => { const oldKey = Object.entries(doc.edgeKeyIndex).find(([, id]) => id === rec.provenance!.fromEdgeId)?.[0]; if (oldKey) props.onSelectEdge(oldKey); }}>{rec.provenance.fromEdgeId}</button></p>}
              {rec.provenance.atVertexId && <p className="small">切分顶点：<button className="link-btn mono" onClick={() => props.onSelectVertex(rec.provenance!.atVertexId!)}>{rec.provenance.atVertexId}</button></p>}
              {rec.provenance.note && <p className="muted small">{rec.provenance.note}</p>}
            </div>
          ) : (
            <p className="muted small">该边为环序列直接导出的共边，无额外来源标记。</p>
          )}
        </div>
      </aside>
    );
  }

  // vertex
  const v = doc.vertices[selection.id];
  if (!v) return <aside className="inspector"><div className="panel-head"><h2>检查器</h2></div><p className="muted">顶点不存在。</p></aside>;
  const incident = edgesAtVertex(doc, selection.id);
  const regionIds = new Set<string>();
  for (const e of incident) for (const u of e.uses) regionIds.add(u.regionId);
  return (
    <aside className="inspector">
      <div className="panel-head"><h2>顶点详情</h2><Badge tone={v.kind === 'corner' ? 'red' : 'blue'}>{v.kind === 'corner' ? '域角·固定' : '可拖动'}</Badge></div>
      <div className="inspector-block">
        <ul className="stat-list">
          <li><span>稳定 id</span><strong className="mono">{v.id}</strong></li>
          <li><span>精确坐标</span><strong className="mono">({v.x.toString()}, {v.y.toString()})</strong></li>
          <li><span>类型</span><strong>{v.kind}</strong></li>
          {v.note && <li><span>备注</span><strong className="small">{v.note}</strong></li>}
        </ul>
      </div>
      <div className="inspector-block">
        <h4>经过的共边（{incident.length}）</h4>
        <ul className="edge-uses">
          {incident.map((e) => (
            <li key={e.key}>
              <button type="button" className="edge-use-card" onClick={() => props.onSelectEdge(e.key)}>
                <div className="edge-use-main">
                  <div className="mono small">{e.key}</div>
                  <div className="muted small">{e.uses.map((u) => u.regionName).join(' / ')}</div>
                </div>
                <span className="jump-arrow">查看边 →</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="inspector-block">
        <h4>关联区域</h4>
        <div className="chip-wrap">
          {[...regionIds].map((rid) => {
            const r = doc.regions.find((x) => x.id === rid);
            return (
              <button key={rid} type="button" className="neighbor-chip-btn" onClick={() => props.onJumpRegion(rid)}>
                <span className="swatch" style={{ background: r?.color ?? '#999' }} />
                {r?.name ?? rid}
              </button>
            );
          })}
        </div>
        {v.kind !== 'corner' && <p className="muted small">回到画布直接拖动该顶点；所有引用它的环与共边会同版更新。</p>}
      </div>
      {selection.id === CANONICAL.ids.mw && (
        <div className="inspector-block">
          <p className="inline-ok">这是基准流程的中部 T 接共享点：三条共边、三个区域在此交汇。</p>
        </div>
      )}
    </aside>
  );
}
