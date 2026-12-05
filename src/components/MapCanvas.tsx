/**
 * SVG 地图画布：源数据（ProjectDoc）的图形交付层。
 *  - 区域面可点选；边有宽透明命中条，点边即给出该边与全部相邻区；
 *  - 非域角顶点可拖拽，拖拽中显示精确候选，非法候选红色提示且松手不提交；
 *  - 折线分区草稿、合并候选高亮、方向箭头、坐标网格与缩放。
 * 所有坐标变换仅用于显示；交互坐标反算为 Rat 后交核心精确处理。
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type MouseEvent as RMouseEvent } from 'react';
import { Rat } from '../core/rat';
import { ringPoints, buildEdgeTable, type EdgeTableEntry } from '../core/topology';
import { ringLabelPoint, signedArea } from '../core/geom';
import { computeView, clientToSvg } from '../core/layout';
import type { Pt } from '../core/geom';
import type { ProjectDoc } from '../core/model';
import type { DragState, Selection, Tool } from './types';

interface MapCanvasProps {
  doc: ProjectDoc;
  tool: Tool;
  selection: Selection;
  splitPoints: Pt[];
  mergePicks: string[];
  drag: DragState | null;
  onSelect: (s: NonNullable<Selection>) => void;
  onBackground: () => void;
  onEdgeClick: (entry: EdgeTableEntry, world: Pt) => void;
  onRegionClick: (regionId: string, world: Pt) => void;
  onVertexMove: (vid: string, world: Pt) => void;
  onVertexEnd: (moved: boolean) => void;
  onVertexCancel: () => void;
}

interface ScreenPt {
  x: number;
  y: number;
}

function chevron(cx: number, cy: number, dx: number, dy: number, size: number): string {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const tipX = cx + ux * size * 0.8;
  const tipY = cy + uy * size * 0.8;
  const backX = cx - ux * size * 0.7;
  const backY = cy - uy * size * 0.7;
  return `${backX + nx * size * 0.6},${backY + ny * size * 0.6} ${tipX},${tipY} ${backX - nx * size * 0.6},${backY - ny * size * 0.6}`;
}

export function MapCanvas(props: MapCanvasProps) {
  const { doc, tool, selection, splitPoints, mergePicks, drag } = props;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const draggingRef = useRef<string | null>(null);
  const dragMovedRef = useRef(false);
  const dragStartClientRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const [size, setSize] = useState({ w: 900, h: 620 });
  const [zoom, setZoom] = useState(1);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const [draggingVid, setDraggingVid] = useState<string | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Pt | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0].contentRect;
      setSize({ w: Math.max(200, rect.width), h: Math.max(200, rect.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const displayDoc = drag?.candidate ?? doc;
  const view = useMemo(
    () => computeView(displayDoc.domain, size.w, size.h, zoom),
    [displayDoc.domain, size.w, size.h, zoom],
  );
  const table = useMemo(() => buildEdgeTable(displayDoc), [displayDoc]);
  const colorOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of displayDoc.regions) m.set(r.id, r.color);
    return m;
  }, [displayDoc]);

  const referencedVertices = useMemo(() => {
    const s = new Set<string>();
    for (const r of displayDoc.regions) for (const vid of r.ring) s.add(vid);
    return s;
  }, [displayDoc]);

  const worldFromEvent = (e: RPointerEvent | RMouseEvent): Pt => {
    const svg = svgRef.current!;
    const p = clientToSvg(svg, e.clientX, e.clientY, size.w, size.h);
    return view.toWorld(p.x, p.y);
  };

  const handleSvgPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const world = worldFromEvent(e);
    setCursorWorld(world);
    const vid = draggingRef.current;
    if (vid) {
      const start = dragStartClientRef.current;
      if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) {
        dragMovedRef.current = true;
      }
      props.onVertexMove(vid, world);
    }
  };

  const endDrag = (cancel: boolean) => {
    if (!draggingRef.current) return;
    const moved = dragMovedRef.current;
    draggingRef.current = null;
    dragMovedRef.current = false;
    dragStartClientRef.current = null;
    setDraggingVid(null);
    suppressClickRef.current = true; // 拖拽后的 click 不再触发背景取消选择
    setTimeout(() => { suppressClickRef.current = false; }, 0);
    if (cancel) props.onVertexCancel();
    else props.onVertexEnd(moved);
  };

  const handleVertexPointerDown = (e: RPointerEvent<SVGCircleElement>, vid: string, kind: string) => {
    e.stopPropagation();
    props.onSelect({ kind: 'vertex', id: vid });
    if (kind === 'corner') return; // 域角固定，不启动拖动
    e.preventDefault();
    svgRef.current?.setPointerCapture(e.pointerId);
    draggingRef.current = vid;
    dragMovedRef.current = false;
    dragStartClientRef.current = { x: e.clientX, y: e.clientY };
    setDraggingVid(vid);
    props.onVertexMove(vid, worldFromEvent(e));
  };

  const selectedEdgeKey = selection?.kind === 'edge' ? selection.key : null;
  const selectedRegionId = selection?.kind === 'region' ? selection.id : null;
  const selectedVertexId = selection?.kind === 'vertex' ? selection.id : null;

  const domainCorners: ScreenPt[] = [
    view.toScreen({ x: displayDoc.domain.minX, y: displayDoc.domain.minY }),
    view.toScreen({ x: displayDoc.domain.maxX, y: displayDoc.domain.minY }),
    view.toScreen({ x: displayDoc.domain.maxX, y: displayDoc.domain.maxY }),
    view.toScreen({ x: displayDoc.domain.minX, y: displayDoc.domain.maxY }),
  ];
  const domainRectD = `M ${domainCorners[0].x} ${domainCorners[0].y} L ${domainCorners[1].x} ${domainCorners[1].y} L ${domainCorners[2].x} ${domainCorners[2].y} L ${domainCorners[3].x} ${domainCorners[3].y} Z`;

  // 整数网格（仅显示）
  const gridLines: Array<{ x1: number; y1: number; x2: number; y2: number; label?: string; lx?: number; ly?: number; anchor?: 'start' | 'middle' | 'end' }> = [];
  const gMinX = Math.ceil(view.minX);
  const gMaxX = Math.floor(view.maxX);
  const gMinY = Math.ceil(view.minY);
  const gMaxY = Math.floor(view.maxY);
  for (let x = gMinX; x <= gMaxX; x++) {
    const sx = view.toScreenX(Rat.of(x));
    const yb = view.toScreenY(displayDoc.domain.minY);
    const yt = view.toScreenY(displayDoc.domain.maxY);
    gridLines.push({ x1: sx, y1: yt, x2: sx, y2: yb, label: String(x), lx: sx, ly: yb + 15, anchor: 'middle' });
  }
  for (let y = gMinY; y <= gMaxY; y++) {
    const sy = view.toScreenY(Rat.of(y));
    const xl = view.toScreenX(displayDoc.domain.minX);
    const xr = view.toScreenX(displayDoc.domain.maxX);
    gridLines.push({ x1: xl, y1: sy, x2: xr, y2: sy, label: String(y), lx: xl - 8, ly: sy + 3, anchor: 'end' });
  }

  const zoomClamp = (z: number) => Math.min(24, Math.max(0.5, z));
  const toolHint =
    tool === 'split'
      ? '折线分区：先点击一条边的内部作为起点 → 点击区域内部添加折点（可多个）→ 点击另一条边内部完成；Backspace 撤销上一点，Esc 取消'
      : tool === 'merge'
        ? '合并模式：依次点击两个共享正长边的区域，然后在左侧面板点击「合并所选两区」'
        : '选择模式：点击区域查看清单与邻区；点击边查看两侧身份；拖动非域角顶点同步改两边；Esc 取消选择';

  return (
    <div className="canvas-wrap" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="map-svg"
        width={size.w}
        height={size.h}
        viewBox={`0 0 ${size.w} ${size.h}`}
        style={{ touchAction: 'none', cursor: tool === 'split' ? 'crosshair' : 'default' }}
        onPointerMove={handleSvgPointerMove}
        onPointerUp={() => endDrag(false)}
        onPointerCancel={() => endDrag(true)}
        onClick={() => {
          if (suppressClickRef.current) return;
          if (!draggingRef.current) props.onBackground();
        }}
      >
        <defs>
          <pattern id="dotgrid" width="26" height="26" patternUnits="userSpaceOnUse">
            <circle cx="1.5" cy="1.5" r="1" fill="#dbe3ee" />
          </pattern>
        </defs>

        {/* 背景与域 */}
        <rect x={0} y={0} width={size.w} height={size.h} fill="url(#dotgrid)" />
        <path d={domainRectD} fill="#f8fafc" stroke="none" />
        {gridLines.map((g, i) => (
          <g key={`grid-${i}`}>
            <line x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} stroke="#e6ebf3" strokeWidth={1} />
            {g.label !== undefined && (
              <text x={g.lx} y={g.ly} fontSize={10} fill="#9aa7bb" textAnchor={g.anchor ?? 'middle'}>
                {g.label}
              </text>
            )}
          </g>
        ))}
        <path d={domainRectD} fill="none" stroke="#cbd5e1" strokeWidth={1.5} strokeDasharray="2 4" />

        {/* 区域面 */}
        {displayDoc.regions.map((region) => {
          const pts = ringPoints(region.ring, displayDoc.vertices);
          const scr = pts.map((p) => view.toScreen(p));
          const d = scr.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ') + ' Z';
          const screenArea2 = scr.reduce((acc, p, i) => {
            const q = scr[(i + 1) % scr.length];
            return acc + p.x * q.y - p.y * q.x;
          }, 0);
          const screenArea = Math.abs(screenArea2) / 2;
          const isSelected = selectedRegionId === region.id;
          const isMergePick = mergePicks.includes(region.id);
          const area = signedArea(pts);
          const label = ringLabelPoint(pts);
          const lp = view.toScreen(label);
          return (
            <g key={region.id}>
              <path
                d={d}
                fill={region.color}
                fillOpacity={isSelected ? 0.42 : isMergePick ? 0.4 : 0.26}
                stroke="none"
                className="region-face"
                style={{ cursor: tool === 'select' ? 'pointer' : tool === 'merge' ? 'pointer' : 'crosshair' }}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onRegionClick(region.id, worldFromEvent(e));
                }}
              >
                <title>{`${region.name}（${region.id}）面积 ${area.toString()}`}</title>
              </path>
              {(isSelected || isMergePick) && (
                <path
                  d={d}
                  fill="none"
                  stroke={isMergePick ? '#dc2626' : '#2563eb'}
                  strokeWidth={3.5}
                  strokeDasharray={isMergePick ? '9 5' : undefined}
                  pointerEvents="none"
                />
              )}
              {screenArea > 420 && (
                <g pointerEvents="none" className="region-label">
                  <text x={lp.x} y={lp.y - 4} textAnchor="middle" fontSize={13} fontWeight={700} fill="#0f172a" stroke="#ffffff" strokeWidth={3.5} paintOrder="stroke">
                    {region.name}
                  </text>
                  <text x={lp.x} y={lp.y + 12} textAnchor="middle" fontSize={10.5} fill="#334155" stroke="#ffffff" strokeWidth={3} paintOrder="stroke">
                    面积 {area.toDisplay(3)}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* 可见边 */}
        {table.map((entry) => {
          const a = view.toScreen(entry.a);
          const b = view.toScreen(entry.b);
          const isSelected = selectedEdgeKey === entry.key;
          const isHover = hoverEdge === entry.key;
          const isOuter = entry.uses.length === 1;
          const stroke = isSelected ? '#1d4ed8' : isHover ? '#2563eb' : isOuter ? '#111827' : '#475569';
          const width = isSelected ? 4.5 : isHover ? 3.2 : isOuter ? 2.6 : 1.8;
          const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          return (
            <g key={`edge-${entry.key}`}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={stroke} strokeWidth={width} strokeLinecap="round" />
              {/* 方向箭头：普通内边一个规范方向箭头；选中边按两侧使用方向各画一个并染区域色 */}
              {entry.uses.length === 2 && !isSelected && (
                <polyline points={chevron(mid.x, mid.y, dx, dy, 6)} fill="none" stroke="#334155" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
              )}
              {isSelected &&
                entry.uses.map((u, idx) => {
                  const t = u.dir === 1 ? 0.38 : 0.62;
                  const c = { x: a.x + dx * t, y: a.y + dy * t };
                  const color = colorOf.get(u.regionId) ?? '#1d4ed8';
                  return (
                    <g key={`arrow-${entry.key}-${idx}`} pointerEvents="none">
                      <polyline points={chevron(c.x, c.y, dx * u.dir, dy * u.dir, 8)} fill="none" stroke="#ffffff" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
                      <polyline points={chevron(c.x, c.y, dx * u.dir, dy * u.dir, 8)} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
                    </g>
                  );
                })}
              {/* 宽命中条：点边即选中/放置端点，不做最近区猜测 */}
              <line
                x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                stroke="transparent"
                strokeWidth={20}
                strokeLinecap="round"
                pointerEvents="stroke"
                style={{ cursor: tool === 'split' ? 'crosshair' : 'pointer' }}
                onMouseEnter={() => setHoverEdge(entry.key)}
                onMouseLeave={() => setHoverEdge((k) => (k === entry.key ? null : k))}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onEdgeClick(entry, worldFromEvent(e));
                }}
              >
                <title>{`共边 ${entry.edgeId ?? entry.key}：${entry.uses.map((u) => `${u.regionName}(${u.dir > 0 ? '正向' : '反向'})`).join(' / ')}`}</title>
              </line>
            </g>
          );
        })}

        {/* 顶点 */}
        {[...referencedVertices].map((vid) => {
          const v = displayDoc.vertices[vid];
          if (!v) return null;
          const p = view.toScreen(v);
          const isCorner = v.kind === 'corner';
          const isSelected = selectedVertexId === vid;
          const isDragging = draggingVid === vid || drag?.vid === vid;
          if (isCorner) {
            return (
              <rect
                key={`v-${vid}`}
                x={p.x - 6} y={p.y - 6} width={12} height={12} rx={2}
                fill="#ffffff" stroke="#0f172a" strokeWidth={2}
                style={{ cursor: 'default' }}
                onClick={(e) => { e.stopPropagation(); props.onSelect({ kind: 'vertex', id: vid }); }}
              >
                <title>{`域角 ${vid} (${v.x}, ${v.y}) — 固定不可拖动`}</title>
              </rect>
            );
          }
          return (
            <g key={`v-${vid}`}>
              <circle
                cx={p.x} cy={p.y} r={isDragging || isSelected ? 7 : 5}
                fill={isDragging ? '#fca5a5' : isSelected ? '#fde68a' : '#ffffff'}
                stroke={isDragging && drag && !drag.report.ok ? '#dc2626' : '#1d4ed8'}
                strokeWidth={isSelected || isDragging ? 3 : 2}
                style={{ cursor: isDragging ? 'grabbing' : 'grab' }}
                onPointerDown={(e) => handleVertexPointerDown(e, vid, v.kind)}
                onClick={(e) => { e.stopPropagation(); props.onSelect({ kind: 'vertex', id: vid }); }}
              >
                <title>{`顶点 ${vid} (${v.x}, ${v.y}) — 可拖动`}</title>
              </circle>
              {isSelected && (
                <text x={p.x + 10} y={p.y - 10} fontSize={10.5} fontWeight={600} fill="#92400e" stroke="#fff" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
                  {`${vid} (${v.x}, ${v.y})`}
                </text>
              )}
            </g>
          );
        })}

        {/* 折线分区草稿 */}
        {splitPoints.length > 0 && (
          <g pointerEvents="none">
            {splitPoints.length > 1 && (
              <polyline
                points={splitPoints.map((p) => { const s = view.toScreen(p); return `${s.x},${s.y}`; }).join(' ')}
                fill="none" stroke="#7c3aed" strokeWidth={2.5} strokeDasharray="7 5" strokeLinejoin="round"
              />
            )}
            {cursorWorld && tool === 'split' && splitPoints.length > 0 && (
              <line
                x1={view.toScreen(splitPoints[splitPoints.length - 1]).x}
                y1={view.toScreen(splitPoints[splitPoints.length - 1]).y}
                x2={view.toScreen(cursorWorld).x}
                y2={view.toScreen(cursorWorld).y}
                stroke="#7c3aed" strokeWidth={1.5} strokeDasharray="3 5" opacity={0.55}
              />
            )}
            {splitPoints.map((p, i) => {
              const s = view.toScreen(p);
              return <circle key={`draft-${i}`} cx={s.x} cy={s.y} r={i === 0 ? 5.5 : 4} fill={i === 0 ? '#16a34a' : '#7c3aed'} stroke="#fff" strokeWidth={1.5} />;
            })}
          </g>
        )}
      </svg>

      {/* 缩放控件 */}
      <div className="zoom-controls">
        <button type="button" onClick={() => setZoom((z) => zoomClamp(z * 1.25))} title="放大">＋</button>
        <button type="button" onClick={() => setZoom((z) => zoomClamp(z / 1.25))} title="缩小">－</button>
        <button type="button" onClick={() => setZoom(1)} title="适应窗口">适应</button>
        <span className="zoom-level">{Math.round(zoom * 100)}%</span>
      </div>

      {/* 坐标读数 */}
      <div className="coord-readout">
        {cursorWorld ? `x=${cursorWorld.x.toString()}  y=${cursorWorld.y.toString()}` : '有理坐标（精确分数）'}
      </div>

      {/* 拖拽非法候选提示 */}
      {drag && !drag.report.ok && (
        <div className="canvas-alert error">
          候选未通过校验，松手将保留原稿：{drag.report.errors[0] ?? '拓扑非法'}
        </div>
      )}
      {drag && drag.report.ok && (
        <div className="canvas-alert ok">候选合法：覆盖恰一次、环简单正面积、无交叉/零长边；松手提交</div>
      )}

      {/* 工具提示条 */}
      <div className="tool-hint">{toolHint}</div>
    </div>
  );
}
