/**
 * 左侧区域清单：稳定区域身份列表、按稳定 id 设色、改名、面积/邻接概览、
 * 合并模式下的两选区与合并按钮。
 */
import { useEffect, useMemo, useState } from 'react';
import type { ProjectDoc } from '../core/model';
import { signedArea } from '../core/geom';
import { neighborsOf, ringPoints } from '../core/topology';
import type { Selection, Tool } from './types';

interface RegionPanelProps {
  doc: ProjectDoc;
  selection: Selection;
  tool: Tool;
  mergePicks: string[];
  mergeReady: boolean;
  onRowClick: (id: string) => void;
  onColor: (id: string, color: string) => void;
  onRename: (id: string, name: string) => void;
  onMerge: () => void;
  onCancelMerge: () => void;
}

function NameField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  useEffect(() => {
    if (!editing) setText(value);
  }, [value, editing]);

  if (!editing) {
    return (
      <button
        type="button"
        className="region-name"
        title="点击按稳定身份改名（不改变 id 与拓扑）"
        onClick={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
      >
        {value}
      </button>
    );
  }
  return (
    <input
      className="region-name-input"
      autoFocus
      value={text}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setEditing(false);
        if (text.trim() && text.trim() !== value) onCommit(text.trim());
        else setText(value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(value);
          setEditing(false);
        }
      }}
    />
  );
}

export function RegionPanel(props: RegionPanelProps) {
  const { doc, selection, tool, mergePicks, mergeReady } = props;
  const areas = useMemo(() => {
    const m = new Map<string, number>();
    const exact = new Map<string, string>();
    for (const r of doc.regions) {
      const a = signedArea(ringPoints(r.ring, doc.vertices));
      m.set(r.id, a.toNumber());
      exact.set(r.id, a.toString());
    }
    return { num: m, exact };
  }, [doc]);

  const neighborCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of doc.regions) m.set(r.id, neighborsOf(doc, r.id).length);
    return m;
  }, [doc]);

  const totalArea = useMemo(
    () => doc.domain.maxX.sub(doc.domain.minX).mul(doc.domain.maxY.sub(doc.domain.minY)),
    [doc.domain],
  );

  return (
    <div className="panel-section">
      <div className="panel-head">
        <h2>区域清单</h2>
        <span className="count-badge">{doc.regions.length} 区</span>
      </div>

      {tool === 'merge' && (
        <div className={`merge-bar ${mergeReady ? 'ready' : ''}`}>
          <div className="merge-picks">
            {[0, 1].map((i) => {
              const id = mergePicks[i];
              const r = id ? doc.regions.find((x) => x.id === id) : undefined;
              return (
                <span key={i} className={`merge-slot ${r ? 'filled' : ''}`}>
                  {r ? (
                    <>
                      <span className="swatch" style={{ background: r.color }} />
                      {r.name}
                    </>
                  ) : (
                    `待选第 ${i + 1} 区`
                  )}
                </span>
              );
            })}
          </div>
          <div className="merge-actions">
            <button type="button" className="btn btn-primary btn-sm" disabled={!mergeReady} onClick={props.onMerge}>
              合并所选两区
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={props.onCancelMerge}>
              退出合并
            </button>
          </div>
          {mergePicks.length === 2 && !mergeReady && (
            <p className="inline-error">两区不共享正长边，或合并后会产生孔/多环，不能合并</p>
          )}
        </div>
      )}

      <ul className="region-list">
        {doc.regions.map((r) => {
          const active = selection?.kind === 'region' && selection.id === r.id;
          const picked = mergePicks.includes(r.id);
          return (
            <li
              key={r.id}
              className={`region-row ${active ? 'active' : ''} ${picked ? 'picked' : ''}`}
              onClick={() => props.onRowClick(r.id)}
            >
              <label className="color-dot" title="按稳定区域身份设置颜色（随工程保存）" onClick={(e) => e.stopPropagation()}>
                <input
                  type="color"
                  value={r.color}
                  onChange={(e) => props.onColor(r.id, e.target.value)}
                  aria-label={`设置 ${r.name} 颜色`}
                />
                <span style={{ background: r.color }} />
              </label>
              <div className="region-row-main">
                <NameField value={r.name} onCommit={(name) => props.onRename(r.id, name)} />
                <div className="region-meta">
                  <span className="mono" title="精确有向鞋带面积">
                    {areas.exact.get(r.id)}
                  </span>
                  <span className="muted">≈ {areas.num.get(r.id)?.toFixed(2)}</span>
                  <span className="neighbor-chip" title="相邻区域数量（点击后在右侧查看并跳转）">
                    邻 {neighborCount.get(r.id) ?? 0}
                  </span>
                </div>
                <div className="region-id mono">{r.id}</div>
              </div>
              {picked && <span className="pick-flag">合并选</span>}
            </li>
          );
        })}
      </ul>

      <div className="panel-foot">
        <span>域总面积（精确）</span>
        <strong className="mono">{totalArea.toString()}</strong>
      </div>
    </div>
  );
}
