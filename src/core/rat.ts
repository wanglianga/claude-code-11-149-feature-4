/**
 * 精确有理算术：所有几何坐标、面积、参数均以 bigint 分子/分母表示，
 * 归一化（分母为正、gcd=1）。全程不使用浮点做任何拓扑判定。
 *
 * 仅在 SVG 渲染与指针映射边界使用 toNumber()（有损），
 * 且指针坐标会先经 Rat.fromNumber() 转回精确有理数后再参与几何计算。
 */

export const RAT_MARKER = '__rat_rational__';

export type Ratish = Rat | bigint | number | string;

function gcdBig(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** 把任意有限 JS number（IEEE-754 double）精确还原为有理数。 */
export function ratFromDouble(x: number): Rat {
  if (!Number.isFinite(x)) throw new Error(`无法把非有限数转为有理数: ${x}`);
  if (x === 0) return Rat.ZERO;
  const buf = new ArrayBuffer(8);
  const f64 = new Float64Array(buf);
  const u64 = new BigUint64Array(buf);
  f64[0] = x;
  const bits = u64[0];
  const sign = bits >> 63n;
  const exp = Number((bits >> 52n) & 0x7ffn);
  const mant = bits & ((1n << 52n) - 1n);
  let n: bigint;
  let d: bigint;
  if (exp === 0) {
    // 非规格化数：value = mant / 2^52
    n = mant;
    d = 1n << 52n;
  } else {
    // 规格化数：value = (2^52 + mant) * 2^(exp - 1075)
    n = mant | (1n << 52n);
    const e = exp - 1075;
    if (e >= 0) {
      n *= 1n << BigInt(e);
      d = 1n;
    } else {
      d = 1n << BigInt(-e);
    }
  }
  if (sign === 1n) n = -n;
  return Rat.make(n, d);
}

/** 解析 "3"、"9/2"、"-1/3"、"1.5" 形式的有理数字符串。 */
export function parseRat(text: string): Rat {
  const s = text.trim();
  if (s === '') throw new Error('空有理数字符串');
  if (s.includes('/')) {
    const [a, b] = s.split('/');
    return Rat.make(BigInt(a.trim()), BigInt(b.trim()));
  }
  if (s.includes('.') || s.includes('e') || s.includes('E')) {
    return ratFromDouble(Number(s));
  }
  return Rat.make(BigInt(s), 1n);
}

export class Rat {
  readonly n: bigint;
  readonly d: bigint; // 恒为正，且与 n 互素

  private constructor(n: bigint, d: bigint) {
    this.n = n;
    this.d = d;
  }

  static readonly ZERO = new Rat(0n, 1n);
  static readonly ONE = new Rat(1n, 1n);

  /** 由 bigint 分子/分母构造并归一化。 */
  static make(n: bigint, d: bigint): Rat {
    if (d === 0n) throw new Error('有理数分母不能为 0');
    let nn = n;
    let dd = d;
    if (dd < 0n) {
      nn = -nn;
      dd = -dd;
    }
    if (nn === 0n) return Rat.ZERO;
    const g = gcdBig(nn, dd);
    return new Rat(nn / g, dd / g);
  }

  /** 由 Rat|bigint|number|string 构造。number 走精确 double 还原。 */
  static of(v: Ratish): Rat {
    if (v instanceof Rat) return v;
    if (typeof v === 'bigint') return Rat.make(v, 1n);
    if (typeof v === 'number') return ratFromDouble(v);
    return parseRat(v);
  }

  static fromJSON(v: unknown): Rat {
    if (v instanceof Rat) return v;
    if (typeof v === 'string') return parseRat(v);
    if (v && typeof v === 'object' && RAT_MARKER in (v as Record<string, unknown>)) {
      const o = v as { n: string; d: string };
      return Rat.make(BigInt(o.n), BigInt(o.d));
    }
    if (typeof v === 'number') return ratFromDouble(v);
    throw new Error(`无法反序列化为 Rat: ${String(v)}`);
  }

  toJSON(): { [RAT_MARKER]: true; n: string; d: string } {
    return { [RAT_MARKER]: true, n: this.n.toString(), d: this.d.toString() };
  }

  add(o: Ratish): Rat {
    const r = Rat.of(o);
    return Rat.make(this.n * r.d + r.n * this.d, this.d * r.d);
  }

  sub(o: Ratish): Rat {
    const r = Rat.of(o);
    return Rat.make(this.n * r.d - r.n * this.d, this.d * r.d);
  }

  mul(o: Ratish): Rat {
    const r = Rat.of(o);
    return Rat.make(this.n * r.n, this.d * r.d);
  }

  div(o: Ratish): Rat {
    const r = Rat.of(o);
    if (r.n === 0n) throw new Error('有理数除以 0');
    return Rat.make(this.n * r.d, this.d * r.n);
  }

  neg(): Rat {
    return new Rat(-this.n, this.d);
  }

  abs(): Rat {
    return this.n < 0n ? new Rat(-this.n, this.d) : this;
  }

  sign(): -1 | 0 | 1 {
    return this.n > 0n ? 1 : this.n < 0n ? -1 : 0;
  }

  isZero(): boolean {
    return this.n === 0n;
  }

  /** 精确比较：返回 -1 / 0 / 1。 */
  cmp(o: Ratish): -1 | 0 | 1 {
    const r = Rat.of(o);
    const lhs = this.n * r.d;
    const rhs = r.n * this.d;
    return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
  }

  equals(o: Ratish): boolean {
    return this.cmp(o) === 0;
  }

  lessThan(o: Ratish): boolean {
    return this.cmp(o) < 0;
  }

  greaterThan(o: Ratish): boolean {
    return this.cmp(o) > 0;
  }

  lessEqual(o: Ratish): boolean {
    return this.cmp(o) <= 0;
  }

  greaterEqual(o: Ratish): boolean {
    return this.cmp(o) >= 0;
  }

  min(o: Ratish): Rat {
    return this.cmp(o) <= 0 ? this : Rat.of(o);
  }

  max(o: Ratish): Rat {
    return this.cmp(o) >= 0 ? this : Rat.of(o);
  }

  /** 有损转换，仅用于 SVG 坐标与显示。 */
  toNumber(): number {
    return Number(this.n) / Number(this.d);
  }

  /** 精确分数文本：整数显示 "12"，否则 "9/2"。 */
  toString(): string {
    return this.d === 1n ? this.n.toString() : `${this.n.toString()}/${this.d.toString()}`;
  }

  /** 展示用小数（最多 6 位，去尾零），仅用于 UI。 */
  toDisplay(scale = 6): string {
    if (this.d === 1n) return this.n.toString();
    const neg = this.n < 0n;
    const num = neg ? -this.n : this.n;
    const factor = 10n ** BigInt(scale);
    const scaled = (num * factor) / this.d;
    let s = scaled.toString().padStart(scale + 1, '0');
    const intPart = s.slice(0, s.length - scale);
    let frac = s.slice(s.length - scale).replace(/0+$/, '');
    s = frac ? `${intPart}.${frac}` : intPart;
    return (neg ? '-' : '') + s;
  }
}

/** 便捷构造：R(4)、R(9, 2) 表示 9/2、R('1/3')。两参数均按整数分子/分母处理。 */
export function R(n: Ratish, d?: bigint | number): Rat {
  if (d === undefined) return Rat.of(n);
  const nn =
    typeof n === 'bigint' ? n :
    typeof n === 'number' ? BigInt(Math.trunc(n)) :
    typeof n === 'string' ? BigInt(n.trim()) :
    n.n; // Rat
  const dd = typeof d === 'bigint' ? d : BigInt(d);
  return Rat.make(nn, dd);
}
