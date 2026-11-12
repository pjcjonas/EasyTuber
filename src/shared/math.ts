/* 2D affine matrix math, interpolation helpers, and frame-rate independent spring physics. */
import type { Mat2D, Vec2 } from './types.ts';

export const DEG: number = Math.PI / 180;

const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

export const M = {
  id(): Mat2D {
    return IDENTITY;
  },
  t(x: number, y: number): Mat2D {
    return [1, 0, 0, 1, x, y];
  },
  s(x: number, y?: number): Mat2D {
    return [x, 0, 0, y === undefined ? x : y, 0, 0];
  },
  r(deg: number): Mat2D {
    const c = Math.cos(deg * DEG);
    const s = Math.sin(deg * DEG);
    return [c, s, -s, c, 0, 0];
  },
  mul(m: Mat2D, n: Mat2D): Mat2D {
    return [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  },
  chain(...ms: readonly [Mat2D, ...Mat2D[]]): Mat2D {
    let acc = ms[0];
    for (let i = 1; i < ms.length; i++) {
      const next = ms[i];
      if (next) acc = M.mul(acc, next);
    }
    return acc;
  },
  apply(m: Mat2D, x: number, y: number): Vec2 {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  },
  applyVec(m: Mat2D, x: number, y: number): Vec2 {
    return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
  },
  inv(m: Mat2D): Mat2D {
    const det = m[0] * m[3] - m[1] * m[2] || 1e-9;
    return [
      m[3] / det,
      -m[1] / det,
      -m[2] / det,
      m[0] / det,
      (m[2] * m[5] - m[3] * m[4]) / det,
      (m[1] * m[4] - m[0] * m[5]) / det,
    ];
  },
};

export function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Frame-rate independent exponential approach. */
export function approach(cur: number, target: number, rate: number, dt: number): number {
  return target + (cur - target) * Math.exp(-rate * dt);
}

export class Spring {
  public k: number;
  public c: number;
  public x = 0;
  public v = 0;

  constructor(stiffness = 120, damping = 12) {
    this.k = stiffness;
    this.c = damping;
  }

  step(target: number, dt: number): number {
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      const a = this.k * (target - this.x) - this.c * this.v;
      this.v += a * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

export function deepClone<T>(o: T): T {
  return typeof structuredClone === 'function' ? structuredClone(o) : (JSON.parse(JSON.stringify(o)) as T);
}
