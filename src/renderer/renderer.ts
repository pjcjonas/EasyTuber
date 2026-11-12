/* Builds the pose (world matrix per part) from the rig hierarchy and draws it to the canvas. */
import { BG_COLORS, PART, PARTS, STAGE_H, STAGE_W } from '../shared/defs.ts';
import { M } from '../shared/math.ts';
import type {
  FrameAdjustment,
  Mat2D,
  PartConfig,
  PartDelta,
  PartId,
  PoseDeltas,
  Project,
} from '../shared/types.ts';
import { Assets, type AssetEntry } from './assets.ts';
import type { TransitionFx } from './transition.ts';

const ZERO: PartDelta = { ox: 0, oy: 0, rot: 0, sx: 1, sy: 1 };

export interface PartPose {
  delta: Mat2D;
  rotAcc: number;
  rest: Mat2D;
  world: Mat2D;
}

export type RigPose = {
  base: Mat2D;
} & Record<PartId, PartPose>;

export interface DrawRigOptions {
  dimPlaceholders?: boolean;
  onionPart?: PartId | null;
  fx?: ((id: PartId, now: number) => TransitionFx | null) | null;
}

export class Renderer {
  public canvas: HTMLCanvasElement;
  public ctx: CanvasRenderingContext2D;
  public dpr = 1;
  public stageMode = false;
  public checker: CanvasPattern | null = null;
  private resizeDirty = true;
  private resizeObserver: ResizeObserver | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    this.ctx = ctx;

    // P4: Use ResizeObserver so we don't call getBoundingClientRect() on every animation frame
    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => {
        this.resizeDirty = true;
      });
      this.resizeObserver.observe(canvas);
    }
    window.addEventListener('resize', () => {
      this.resizeDirty = true;
    });
  }

  markResizeDirty(): void {
    this.resizeDirty = true;
  }

  resize(): void {
    const currentDpr = window.devicePixelRatio || 1;
    if (!this.resizeDirty && currentDpr === this.dpr && this.canvas.width > 0 && this.canvas.height > 0) {
      return;
    }
    this.resizeDirty = false;
    const r = this.canvas.getBoundingClientRect();
    this.dpr = currentDpr;
    const w = Math.max(1, Math.round(r.width * this.dpr));
    const h = Math.max(1, Math.round(r.height * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  view(): Mat2D {
    const { width: w, height: h } = this.canvas;
    const pad = this.stageMode ? 0 : 28 * this.dpr;
    const k = Math.max(0.01, Math.min((w - pad * 2) / STAGE_W, (h - pad * 2) / STAGE_H));
    return M.mul(M.t((w - STAGE_W * k) / 2, (h - STAGE_H * k) / 2), M.s(k));
  }

  rootMatrix(project: Project): Mat2D {
    const r = project.root;
    const cx = STAGE_W / 2;
    const cy = STAGE_H;
    return M.chain(M.t(cx + r.x, cy + r.y), M.s(r.scale), M.t(-cx, -cy));
  }

  static restMatrix(p: PartConfig): Mat2D {
    return M.chain(
      M.t(p.x, p.y),
      M.r(p.rot),
      M.s(p.scale * (p.flip ? -1 : 1), p.scale),
      M.t(-p.px, -p.py),
    );
  }

  computePose(project: Project, deltas: PoseDeltas | null): RigPose {
    const base = M.mul(this.view(), this.rootMatrix(project));
    const pose: Partial<RigPose> & { base: Mat2D } = { base };
    for (const def of PARTS) {
      const p = project.parts[def.id];
      const d = (deltas && deltas[def.id]) || ZERO;
      const parent = def.parent ? pose[def.parent] : null;
      const [jx, jy] = parent ? M.apply(parent.delta, p.x, p.y) : [p.x, p.y];
      const rotAcc = (parent ? parent.rotAcc : 0) + d.rot;
      const delta = M.chain(
        M.t(jx + d.ox, jy + d.oy),
        M.r(rotAcc),
        M.s(d.sx, d.sy),
        M.t(-p.x, -p.y),
      );
      const rest = Renderer.restMatrix(p);
      pose[def.id] = { delta, rotAcc, rest, world: M.chain(base, delta, rest) };
    }
    return pose as RigPose;
  }

  entryMatrix(
    pose: RigPose,
    partId: PartId,
    entry: AssetEntry,
    squash: number,
    usePlaceholder: boolean,
    adj?: FrameAdjustment,
  ): Mat2D {
    const prim = Assets.primary(partId, usePlaceholder) || entry;
    let m = pose[partId].world;
    if (entry !== prim) {
      m = M.mul(m, M.t((prim.w - entry.w) / 2, (prim.h - entry.h) / 2));
    }
    if (adj && !entry.isPlaceholder && (adj.dx || adj.dy || (adj.s && adj.s !== 1))) {
      const cx = entry.w / 2;
      const cy = entry.h / 2;
      const s = adj.s || 1;
      m = M.chain(m, M.t(cx + (adj.dx || 0), cy + (adj.dy || 0)), M.s(s), M.t(-cx, -cy));
    }
    if (squash !== 1) {
      const cx = entry.bbox.x + entry.bbox.w / 2;
      const cy = entry.bbox.y + entry.bbox.h / 2;
      m = M.chain(m, M.t(cx, cy), M.s(1, squash), M.t(-cx, -cy));
    }
    return m;
  }

  clear(project: Project, editing: boolean): void {
    const { ctx, canvas } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const st = project.stage;
    const color = st.bg === 'custom' ? st.color : BG_COLORS[st.bg];

    if (this.stageMode) {
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      return;
    }

    const v = this.view();
    const [x0, y0] = M.apply(v, 0, 0);
    const [x1, y1] = M.apply(v, STAGE_W, STAGE_H);
    if (color) {
      ctx.fillStyle = color;
    } else {
      if (!this.checker) {
        const c = document.createElement('canvas');
        c.width = 24;
        c.height = 24;
        const g = c.getContext('2d');
        if (g) {
          g.fillStyle = '#26232f';
          g.fillRect(0, 0, 24, 24);
          g.fillStyle = '#1e1b27';
          g.fillRect(0, 0, 12, 12);
          g.fillRect(12, 12, 12, 12);
          this.checker = ctx.createPattern(c, 'repeat');
        }
      }
      if (this.checker) ctx.fillStyle = this.checker;
    }
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    if (editing) {
      ctx.strokeStyle = 'rgba(255,255,255,.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
    }
  }

  drawRig(project: Project, pose: RigPose, states: Partial<Record<PartId, string>>, opts: DrawRigOptions = {}): void {
    const { ctx } = this;
    const usePH = project.stage.placeholders;
    const k = this.view()[0];
    const now = performance.now();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    for (const id of project.order) {
      const p = project.parts[id];
      if (!p.visible) continue;
      const def = PART[id];
      const want = def.states.length > 1 ? (states[id] || def.states[0] || 'main') : 'main';
      const r = Assets.resolve(id, want, usePH);
      if (!r) continue;
      const fx = opts.fx ? opts.fx(id, now) : null;
      if (fx && fx.hide) continue;

      if (!fx && opts.onionPart === id && !r.entry.isPlaceholder) {
        const refState = def.states.find((s) => s !== r.state && Assets.user[id]?.[s]);
        if (refState) {
          const ref = Assets.user[id]?.[refState];
          if (ref) {
            const rm = this.entryMatrix(pose, id, ref, 1, usePH, p.adj?.[refState]);
            ctx.setTransform(rm[0], rm[1], rm[2], rm[3], rm[4], rm[5]);
            ctx.globalAlpha = 0.3;
            ctx.drawImage(ref.source, 0, 0, ref.w, ref.h);
          }
        }
      }
      let m = this.entryMatrix(pose, id, r.entry, r.squash, usePH, p.adj?.[r.state]);
      if (fx && !fx.hide) {
        const bb = r.entry.bbox;
        const [cx, cy] = M.apply(m, bb.x + bb.w / 2, bb.y + bb.h / 2);
        m = M.chain(M.t(cx + fx.dx * k, cy + fx.dy * k), M.r(fx.rot), M.t(-cx, -cy), m);
      }
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.globalAlpha = r.entry.isPlaceholder && opts.dimPlaceholders ? 0.55 : 1;
      ctx.drawImage(r.entry.source, 0, 0, r.entry.w, r.entry.h);
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  hitTest(
    project: Project,
    pose: RigPose,
    states: Partial<Record<PartId, string>>,
    cx: number,
    cy: number,
  ): PartId | null {
    const usePH = project.stage.placeholders;
    for (let i = project.order.length - 1; i >= 0; i--) {
      const id = project.order[i];
      if (!id || !project.parts[id].visible) continue;
      const def = PART[id];
      const want = def.states.length > 1 ? (states[id] || def.states[0] || 'main') : 'main';
      const r = Assets.resolve(id, want, usePH);
      if (!r) continue;
      const adj = project.parts[id].adj;
      const m = this.entryMatrix(pose, id, r.entry, r.squash, usePH, adj?.[r.state]);
      const [u, v] = M.apply(M.inv(m), cx, cy);
      const e = r.entry;
      if (u < 0 || v < 0 || u >= e.w || v >= e.h) continue;
      const mx = Math.min(e.mask.w - 1, Math.floor(u / e.mask.sx));
      const my = Math.min(e.mask.h - 1, Math.floor(v / e.mask.sy));
      const alphaVal = e.mask.alpha[my * e.mask.w + mx] ?? 0;
      if (alphaVal > 24) return id;
    }
    return null;
  }
}
