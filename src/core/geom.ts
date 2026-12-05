/**
 * 精确有理几何：点、向量、方向、共线/在线段上、线段相交分类、
 * 射线法点在环内、有向鞋带面积、线段投影参数。
 * 所有判定均为 Rat 精确运算，不使用浮点 epsilon。
 */
import { Rat, R, type Ratish } from './rat';

export interface Pt {
  x: Rat;
  y: Rat;
}

export function pt(x: Ratish, y: Ratish): Pt {
  return { x: Rat.of(x), y: Rat.of(y) };
}

export function ptEq(a: Pt, b: Pt): boolean {
  return a.x.equals(b.x) && a.y.equals(b.y);
}

export function ptClone(p: Pt): Pt {
  return { x: p.x, y: p.y };
}

export function addPt(a: Pt, b: Pt): Pt {
  return { x: a.x.add(b.x), y: a.y.add(b.y) };
}

export function subPt(a: Pt, b: Pt): Pt {
  return { x: a.x.sub(b.x), y: a.y.sub(b.y) };
}

export function mulPt(a: Pt, k: Ratish): Pt {
  const r = Rat.of(k);
  return { x: a.x.mul(r), y: a.y.mul(r) };
}

/** 向量点积。 */
export function dot(a: Pt, b: Pt): Rat {
  return a.x.mul(b.x).add(a.y.mul(b.y));
}

/** 向量叉积（二维标量）。 */
export function cross(a: Pt, b: Pt): Rat {
  return a.x.mul(b.y).sub(a.y.mul(b.x));
}

/**
 * 有向方向值 cross(b-a, c-a)：
 *  >0 表示 c 在有向直线 a→b 左侧（CCW），<0 右侧，=0 共线。
 */
export function orient(a: Pt, b: Pt, c: Pt): Rat {
  return cross(subPt(b, a), subPt(c, a));
}

/** 线段长度平方（有理；>0 即正长边，避免开方）。 */
export function lengthSq(a: Pt, b: Pt): Rat {
  const d = subPt(b, a);
  return dot(d, d);
}

export function lengthDisplay(a: Pt, b: Pt): string {
  return Math.sqrt(lengthSq(a, b).toNumber()).toFixed(4).replace(/\.?0+$/, '');
}

/** 判断 p 是否严格/恰好落在闭线段 a-b 上（精确，无容差）。 */
export function onSegment(p: Pt, a: Pt, b: Pt): boolean {
  if (!orient(a, b, p).isZero()) return false;
  return (
    p.x.cmp(a.x.min(b.x)) >= 0 &&
    p.x.cmp(a.x.max(b.x)) <= 0 &&
    p.y.cmp(a.y.min(b.y)) >= 0 &&
    p.y.cmp(a.y.max(b.y)) <= 0
  );
}

/** p 是否为线段端点。 */
export function isSegmentEndpoint(p: Pt, a: Pt, b: Pt): boolean {
  return ptEq(p, a) || ptEq(p, b);
}

/**
 * 点在有向线段 a→b 上的参数 t（p = a + t(b-a)），要求共线；
 * 沿 a→b 方向计算，t∈[0,1]。
 */
export function segmentParam(p: Pt, a: Pt, b: Pt): Rat {
  const d = subPt(b, a);
  const den = dot(d, d);
  if (den.isZero()) throw new Error('零长线段无参数');
  return dot(subPt(p, a), d).div(den);
}

/** 点 p 到线段 a-b 的正交投影点与参数（投影本身为有理坐标）。 */
export function projectOntoSegment(p: Pt, a: Pt, b: Pt): { q: Pt; t: Rat } {
  const d = subPt(b, a);
  const den = dot(d, d);
  if (den.isZero()) return { q: ptClone(a), t: Rat.ZERO };
  let t = dot(subPt(p, a), d).div(den);
  if (t.sign() < 0) t = Rat.ZERO;
  else if (t.cmp(Rat.ONE) > 0) t = Rat.ONE;
  return { q: addPt(a, mulPt(d, t)), t };
}

export type SegRelation =
  | { kind: 'none' }
  | { kind: 'proper' } // 严格穿越（内部相交）
  | { kind: 'endpoint' } // 仅在端点处接触（含端点落在另一线段内部的 T 接）
  | { kind: 'collinear-overlap'; overlapStart: Pt; overlapEnd: Pt } // 共线且有正长度重叠
  | { kind: 'collinear-touch' }; // 共线但仅端点相接

/**
 * 精确分类两条闭线段的关系。
 * 用于环自交/跨环交叉/折线越界校验。
 */
export function classifySegments(a: Pt, b: Pt, c: Pt, d: Pt): SegRelation {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  const abZero = lengthSq(a, b).isZero();
  const cdZero = lengthSq(c, d).isZero();
  if (abZero || cdZero) {
    // 零长线段按点处理（上游应已拒绝零长边，这里给出保守分类）
    const p = abZero ? a : c;
    const s = abZero ? [c, d] : [a, b];
    if (onSegment(p, s[0], s[1])) return { kind: 'endpoint' };
    return { kind: 'none' };
  }

  const collinear = o1.isZero() && o2.isZero() && o3.isZero() && o4.isZero();
  if (collinear) {
    // 投影到主轴做一维区间重叠
    const horizontal = a.y.equals(b.y);
    const coord = (p: Pt): Rat => (horizontal ? p.x : p.y);
    const ia: [Rat, Rat] = [coord(a).min(coord(b)), coord(a).max(coord(b))];
    const ic: [Rat, Rat] = [coord(c).min(coord(d)), coord(c).max(coord(d))];
    const lo = ia[0].max(ic[0]);
    const hi = ia[1].min(ic[1]);
    if (lo.cmp(hi) < 0) {
      const mk = (v: Rat): Pt =>
        horizontal ? pt(v, a.y) : pt(a.x, v);
      return { kind: 'collinear-overlap', overlapStart: mk(lo), overlapEnd: mk(hi) };
    }
    if (lo.equals(hi)) return { kind: 'collinear-touch' };
    return { kind: 'none' };
  }

  const straddleAB = (o1.sign() * o2.sign()) <= 0 && !(o1.isZero() && o2.isZero());
  const straddleCD = (o3.sign() * o4.sign()) <= 0 && !(o3.isZero() && o4.isZero());
  // 端点落在线上的情形由 onSegment 精确判定
  const cOnAB = o1.isZero() && onSegment(c, a, b);
  const dOnAB = o2.isZero() && onSegment(d, a, b);
  const aOnCD = o3.isZero() && onSegment(a, c, d);
  const bOnCD = o4.isZero() && onSegment(b, c, d);

  if (cOnAB || dOnAB || aOnCD || bOnCD) {
    // 有共线方向为零的端点接触（T 接或端点相接）
    if ((o1.sign() * o2.sign() < 0) || (o3.sign() * o4.sign() < 0)) {
      // 一条线段端点落在另一条内部，且另一线段两端分居两侧 => 真正穿越点即该端点
      return { kind: 'endpoint' };
    }
    return { kind: 'endpoint' };
  }

  if (straddleAB && straddleCD) return { kind: 'proper' };
  return { kind: 'none' };
}

/** 有向鞋带面积的两倍（精确 Rat）；环按顶点顺序，CCW 为正。 */
export function shoelace2(ring: Pt[]): Rat {
  let sum = Rat.ZERO;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum = sum.add(a.x.mul(b.y).sub(a.y.mul(b.x)));
  }
  return sum;
}

export function signedArea(ring: Pt[]): Rat {
  return shoelace2(ring).div(R(2));
}

export type PointRingRelation = 'inside' | 'boundary' | 'outside';

/**
 * 精确点在简单环内判定：先做边界精确命中，再用整数/有理射线法
 * （向右水平射线，严格处理顶点跨越规则）。
 */
export function pointInRing(p: Pt, ring: Pt[]): PointRingRelation {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    if (onSegment(p, ring[i], ring[(i + 1) % n])) return 'boundary';
  }
  let inside = false;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    // 标准射线法：端点 y 跨越 p.y 时才计边（一个严格、一个非严格）
    const aAbove = a.y.greaterThan(p.y);
    const bAbove = b.y.greaterThan(p.y);
    if (aAbove === bAbove) continue;
    // 求交点 x：xint = a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y)
    // 用精确比较 p.x < xint，分母符号统一后交叉相乘
    const dy = b.y.sub(a.y);
    const xNum = a.x.mul(dy).add(p.y.sub(a.y).mul(b.x.sub(a.x))); // xint * dy
    // p.x < xNum / dy  <=>  按 dy 符号处理
    const lhs = p.x.mul(dy);
    const intersectsRight = dy.sign() > 0 ? lhs.lessThan(xNum) : lhs.greaterThan(xNum);
    if (intersectsRight) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

/** 环的几何中心（顶点平均，仅用于 SVG 标签定位）。 */
export function ringLabelPoint(ring: Pt[]): Pt {
  let sx = Rat.ZERO;
  let sy = Rat.ZERO;
  for (const p of ring) {
    sx = sx.add(p.x);
    sy = sy.add(p.y);
  }
  return { x: sx.div(R(ring.length)), y: sy.div(R(ring.length)) };
}

/** 把有理点格式化为 "x, y" 精确分数文本。 */
export function fmtPt(p: Pt): string {
  return `(${p.x.toString()}, ${p.y.toString()})`;
}
