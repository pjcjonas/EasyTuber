/* The avatar-switch animation: every part hops, spins and drops off the bottom of the screen,
   then the new avatar's parts climb back up from below, base first, with a little overshoot. */
import { PARTS } from '../shared/defs.ts';
import type { PartId } from '../shared/types.ts';

const OUT_MS = 650;
const IN_MS = 950;
const HIDDEN_MAX_MS = 6000;
const G = 5200;

const IN_DELAY: Readonly<Record<PartId, number>> = {
  torso: 0,
  neck: 0.05,
  armLUpper: 0.08,
  armRUpper: 0.08,
  armLLower: 0.13,
  armRLower: 0.13,
  hairBack: 0.12,
  face: 0.14,
  eyes: 0.24,
  mouth: 0.26,
  hairFront: 0.3,
};

const easeOutBack = (u: number): number => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
};

const rand = (a: number, b: number): number => a + Math.random() * (b - a);

export type TransitionPhase = 'idle' | 'out' | 'hidden' | 'in';

interface PartAnimParams {
  delay: number;
  vy?: number;
  vx?: number;
  spin?: number;
  rot?: number;
}

export type TransitionFx = { hide: true; dx?: undefined; dy?: undefined; rot?: undefined } | { hide?: false; dx: number; dy: number; rot: number };

export const Transition = {
  OUT_MS,
  IN_MS,
  phase: 'idle' as TransitionPhase,
  t0: 0,
  parts: {} as Partial<Record<PartId, PartAnimParams>>,

  get active(): boolean {
    return this.phase !== 'idle';
  },

  get falling(): boolean {
    return this.phase === 'out' && performance.now() - this.t0 < OUT_MS;
  },

  out(): void {
    if (this.phase === 'out' || this.phase === 'hidden') return;
    this.phase = 'out';
    this.t0 = performance.now();
    this.parts = {};
    for (const def of PARTS) {
      this.parts[def.id] = {
        delay: rand(0, 0.12),
        vy: rand(-650, -250),
        vx: rand(-180, 180),
        spin: rand(-260, 260),
      };
    }
  },

  in(): void {
    this.phase = 'in';
    this.t0 = performance.now();
    this.parts = {};
    for (const def of PARTS) {
      this.parts[def.id] = {
        delay: (IN_DELAY[def.id] ?? 0) + rand(0, 0.05),
        rot: rand(-14, 14),
      };
    }
  },

  play(): void {
    if (this.active) return;
    this.out();
    setTimeout(() => this.in(), OUT_MS + 120);
  },

  fx(id: PartId, now = performance.now()): TransitionFx | null {
    if (this.phase === 'idle') return null;
    const elapsed = now - this.t0;
    const p = this.parts[id];
    if (this.phase === 'out' && elapsed > OUT_MS) this.phase = 'hidden';
    if (this.phase === 'hidden') {
      if (elapsed > HIDDEN_MAX_MS) this.in();
      return { hide: true };
    }
    if (this.phase === 'in' && elapsed > IN_MS) {
      this.phase = 'idle';
      return null;
    }
    if (!p) return null;
    const t = elapsed / 1000 - p.delay;
    if (this.phase === 'out') {
      if (t <= 0) return null;
      return {
        dx: (p.vx ?? 0) * t,
        dy: (p.vy ?? 0) * t + 0.5 * G * t * t,
        rot: (p.spin ?? 0) * t,
      };
    }
    if (t <= 0) return { hide: true };
    const u = Math.min(1, t / 0.55);
    const e = easeOutBack(u);
    return {
      dx: 0,
      dy: (1 - e) * 1100,
      rot: (1 - Math.min(1, u * 1.4)) * (p.rot ?? 0),
    };
  },
};
