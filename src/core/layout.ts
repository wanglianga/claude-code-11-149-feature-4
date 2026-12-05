/**
 * SVG 显示用坐标变换：世界有理坐标 → SVG 用户单位（CSS 像素量级）。
 * 这里的 number 只服务渲染；指针反算经 Rat.of(double) 回到精确有理域，
 * 随后在核心层用精确投影把端点吸附到被点边上（非浮点容差近点合并）。
 */
import { Rat, ratFromDouble } from './rat';
import type { DomainRect } from './model';
import type { Pt } from './geom';
import { pt } from './geom';

export interface ViewTransform {
  width: number;
  height: number;
  zoom: number;
  scale: number;
  ox: number; // 域 minX 在屏幕上的 x
  oy: number; // 域 maxY 在屏幕上的 y（y 翻转）
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  toScreenX: (x: Rat) => number;
  toScreenY: (y: Rat) => number;
  toScreen: (p: Pt) => { x: number; y: number };
  toWorld: (sx: number, sy: number) => Pt;
}

export function computeView(domain: DomainRect, width: number, height: number, zoom = 1): ViewTransform {
  const pad = 64;
  const minX = domain.minX.toNumber();
  const minY = domain.minY.toNumber();
  const maxX = domain.maxX.toNumber();
  const maxY = domain.maxY.toNumber();
  const w = Math.max(maxX - minX, 1e-9);
  const h = Math.max(maxY - minY, 1e-9);
  const fit = Math.min(Math.max(width - pad * 2, 100) / w, Math.max(height - pad * 2, 100) / h);
  const scale = fit * zoom;
  const drawW = w * scale;
  const drawH = h * scale;
  const ox = (width - drawW) / 2;
  const oy = (height - drawH) / 2;

  return {
    width, height, zoom, scale, ox, oy, minX, minY, maxX, maxY,
    toScreenX: (x) => ox + (x.toNumber() - minX) * scale,
    toScreenY: (y) => oy + (maxY - y.toNumber()) * scale,
    toScreen: (p) => ({ x: ox + (p.x.toNumber() - minX) * scale, y: oy + (maxY - p.y.toNumber()) * scale }),
    toWorld: (sx, sy) =>
      pt(
        ratFromDouble((sx - ox) / scale + minX),
        ratFromDouble(maxY - (sy - oy) / scale),
      ),
  };
}

/** 把指针事件的客户端坐标换算为 SVG viewBox 用户坐标。 */
export function clientToSvg(svg: SVGSVGElement, clientX: number, clientY: number, viewW: number, viewH: number): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  return {
    x: ((clientX - rect.left) / Math.max(rect.width, 1)) * viewW,
    y: ((clientY - rect.top) / Math.max(rect.height, 1)) * viewH,
  };
}

export { Rat };
