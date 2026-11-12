/* Canvas editing (select / move / pivot / rotate / scale), uploads + auto-placement, mirroring, undo. */
import { defaultPart, LAYOUT, PART, PARTS, routeFilename, STAGE_W } from '../shared/defs.ts';
import { clamp, deepClone, DEG, M } from '../shared/math.ts';
import type {
  ArmPartId,
  Mat2D,
  PartConfig,
  PartId,
  PartState,
  PivotKind,
  Project,
  RootTransform,
  Vec2,
} from '../shared/types.ts';
import type { AppController } from './app.ts';
import { Assets, type AssetEntry, type BBox } from './assets.ts';
import { toast } from './dom.ts';
import { Renderer, type RigPose } from './renderer.ts';
import { SheetEditor } from './sheet.ts';

const PRIORITY: readonly PartId[] = [
  'torso',
  'face',
  'neck',
  'hairBack',
  'hairFront',
  'eyes',
  'mouth',
  'armLUpper',
  'armRUpper',
  'armLLower',
  'armRLower',
];

interface MoveDrag {
  kind: 'move';
  id: PartId;
  start: Vec2;
  toChar: Mat2D;
  toStage: Mat2D;
  pose: RigPose;
  ids: readonly (readonly [PartId, number, number])[];
  c0: Vec2;
}

interface RootDrag {
  kind: 'root';
  id: 'root';
  start: Vec2;
  toChar: Mat2D;
  toStage: Mat2D;
  pose: RigPose;
  r0: RootTransform;
  s0: Vec2;
}

interface TransformDrag {
  kind: 'pivot' | 'rotate' | 'scale';
  id: PartId;
  start: Vec2;
  toChar: Mat2D;
  toStage: Mat2D;
  pose: RigPose;
  pv: Vec2;
  rot0: number;
  scale0: number;
  a0: number;
  r0: number;
}

type DragState = MoveDrag | RootDrag | TransformDrag;

export interface PartHandles {
  corners: Vec2[];
  pivot: Vec2;
  top: Vec2;
  rotate: Vec2;
  scale: Vec2;
}

interface UndoSnapshot {
  parts: Record<PartId, Omit<PartConfig, 'images'>>;
  root: RootTransform;
  order: PartId[];
}

export const Editor = {
  appRef: null as AppController | null,
  canvas: null as HTMLCanvasElement | null,
  drag: null as DragState | null,
  hover: null as PartId | null,
  undoStack: [] as string[],
  redoStack: [] as string[],
  lastPush: 0,

  get app(): AppController {
    if (!this.appRef) throw new Error('Editor.app accessed before initialization');
    return this.appRef;
  },

  get project(): Project {
    return this.app.project;
  },

  /* ---------------- undo ---------------- */
  snapshot(): string {
    const p = this.project;
    const parts = {} as Record<PartId, Omit<PartConfig, 'images'>>;
    for (const [id, v] of Object.entries(p.parts) as [PartId, PartConfig][]) {
      const { images: _images, ...rest } = v;
      parts[id] = deepClone(rest);
    }
    return JSON.stringify({ parts, root: p.root, order: p.order });
  },

  restore(json: string): void {
    const s = JSON.parse(json) as UndoSnapshot;
    const p = this.project;
    for (const [id, v] of Object.entries(s.parts) as [PartId, Omit<PartConfig, 'images'>][]) {
      if (p.parts[id]) Object.assign(p.parts[id], v);
    }
    p.root = s.root;
    p.order = s.order;
    this.app.changed({ structure: true });
  },

  pushUndo(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastPush < 700) return;
    this.lastPush = now;
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  },

  undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.redoStack.push(this.snapshot());
    this.restore(snap);
    this.lastPush = 0;
  },

  redo(): void {
    const snap = this.redoStack.pop();
    if (!snap) return;
    this.undoStack.push(this.snapshot());
    this.restore(snap);
    this.lastPush = 0;
  },

  resetHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
  },

  /* ---------------- hierarchy helpers ---------------- */
  descendants(id: PartId): PartId[] {
    const out: PartId[] = [];
    const walk = (pid: PartId): void => {
      for (const d of PARTS) {
        if (d.parent === pid) {
          out.push(d.id);
          walk(d.id);
        }
      }
    };
    walk(id);
    return out;
  },

  /* ---------------- uploads ---------------- */
  pivotFromBBox(bb: BBox, kind: PivotKind): Vec2 {
    const cx = bb.x + bb.w / 2;
    switch (kind) {
      case 'bottom':
        return [cx, bb.y + bb.h * 0.97];
      case 'top':
        return [cx, bb.y + bb.h * 0.06];
      case 'shoulder':
        return [cx, bb.y + Math.min(bb.w, bb.h) * 0.42];
      case 'center':
        return [cx, bb.y + bb.h / 2];
    }
  },

  primaryState(id: PartId): PartState | null {
    const set = Assets.user[id];
    if (!set) return null;
    return PART[id].states.find((s) => set[s]) ?? null;
  },

  autoPlace(id: PartId, entry: AssetEntry, noAlign = false): 'aligned' | 'fitted' {
    const p = this.project.parts[id];
    const def = PART[id];
    const L = LAYOUT[id];
    const [px, py] = this.pivotFromBBox(entry.bbox, def.pivot);
    for (const rid of noAlign ? [] : PRIORITY) {
      if (rid === id || !Assets.hasUser(rid)) continue;
      const e = Assets.primary(rid, false);
      if (e && e.w === entry.w && e.h === entry.h) {
        const rp = this.project.parts[rid];
        const rest = Renderer.restMatrix(rp);
        Object.assign(p, { rot: rp.rot, scale: rp.scale, flip: rp.flip, px, py });
        const [nx, ny] = M.apply(rest, px, py);
        p.x = nx;
        p.y = ny;
        return 'aligned';
      }
    }
    Object.assign(p, {
      scale: Math.min(L.w / entry.bbox.w, L.h / entry.bbox.h),
      rot: 0,
      flip: false,
      px,
      py,
    });
    return 'fitted';
  },

  async uploadOne(id: PartId, state: string, file: File): Promise<'aligned' | 'fitted' | 'added'> {
    return this.uploadData(id, state, await Assets.fileToDataURL(file));
  },

  async uploadData(
    id: PartId,
    state: string,
    url: string,
    { noAlign = false }: { noAlign?: boolean } = {},
  ): Promise<'aligned' | 'fitted' | 'added'> {
    const p = this.project.parts[id];
    const hadUser = Assets.hasUser(id);
    const oldPrimState = this.primaryState(id);
    const oldPrim = hadUser ? Assets.primary(id, false) : null;
    const entry = await Assets.load(id, state, url);
    p.images[state] = url;
    const newPrim = Assets.primary(id, false);

    if (!hadUser) return this.autoPlace(id, entry, noAlign);
    if (oldPrimState === state && oldPrim) {
      if (oldPrim.w !== entry.w || oldPrim.h !== entry.h) return this.autoPlace(id, entry, noAlign);
    } else if (newPrim === entry && oldPrim) {
      p.px += (entry.w - oldPrim.w) / 2;
      p.py += (entry.h - oldPrim.h) / 2;
    }
    return 'added';
  },

  clearSlot(id: PartId, state: string): void {
    const p = this.project.parts[id];
    const oldPrimState = this.primaryState(id);
    const oldPrim = Assets.primary(id, false);
    Assets.remove(id, state);
    delete p.images[state];
    if (p.adj) delete p.adj[state];
    if (!Assets.hasUser(id)) {
      const d = defaultPart(id);
      Object.assign(p, { x: d.x, y: d.y, rot: d.rot, scale: d.scale, px: d.px, py: d.py, flip: false });
    } else if (oldPrimState === state && oldPrim) {
      const np = Assets.primary(id, false);
      if (np) {
        p.px -= (oldPrim.w - np.w) / 2;
        p.py -= (oldPrim.h - np.h) / 2;
      }
    }
    this.resetHistory();
    this.app.changed({ structure: true });
  },

  async importFiles(
    fileList: FileList | readonly File[],
    target: { part: PartId; state?: PartState } | null = null,
  ): Promise<void> {
    let files = Array.from(fileList).filter(
      (f) => /^image\//.test(f.type) || /\.(png|webp|gif|jpe?g)$/i.test(f.name),
    );
    const sheets = files.filter((f) => /sheet|sprite|atlas/i.test(f.name));
    if (sheets.length && sheets[0]) {
      files = files.filter((f) => !sheets.includes(f));
      const r = routeFilename(sheets[0].name.replace(/sheet|sprites?|atlas/gi, ''));
      void SheetEditor.openFile(sheets[0], (target && target.part) || r.part || null);
      if (!files.length) return;
    }
    if (!files.length) {
      toast('No image files found.', 'warn');
      return;
    }

    const jobs: { part: PartId; state: string; file: File }[] = [];
    const unmatched: string[] = [];

    if (target && target.part) {
      const def = PART[target.part];
      if (target.state && files.length === 1 && files[0]) {
        jobs.push({ part: target.part, state: target.state, file: files[0] });
      } else {
        const free = def.states.filter((s) => !Assets.user[target.part]?.[s]);
        const used = new Set<string>();
        for (const f of files) {
          let st: string | null = null;
          if (def.states.length > 1) {
            const r = routeFilename(f.name);
            if (r.part === target.part && r.state && !used.has(r.state)) st = r.state;
          }
          if (!st) st = free.find((s) => !used.has(s)) ?? def.states.find((s) => !used.has(s)) ?? null;
          if (!st) break;
          used.add(st);
          jobs.push({ part: target.part, state: st, file: f });
        }
      }
    } else {
      for (const f of files) {
        const r = routeFilename(f.name);
        if (r.part && r.state) jobs.push({ part: r.part, state: r.state, file: f });
        else unmatched.push(f.name + (r.reason ? ` (${r.reason})` : ''));
      }
      jobs.sort((a, b) => PRIORITY.indexOf(a.part) - PRIORITY.indexOf(b.part));
    }

    let aligned = 0;
    let done = 0;
    let last: PartId | null = null;
    for (const j of jobs) {
      try {
        const res = await this.uploadOne(j.part, j.state, j.file);
        if (res === 'aligned') aligned++;
        done++;
        last = j.part;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        toast(`Could not load ${j.file.name}: ${msg}`, 'error');
      }
    }
    this.resetHistory();
    if (last) this.app.select(last);
    this.app.changed({ structure: true });

    if (done) {
      let msg = `Added ${done} image${done > 1 ? 's' : ''}.`;
      if (aligned) msg += ` ${aligned} lined up automatically (same canvas size).`;
      toast(msg);
    }
    if (unmatched.length) {
      toast(
        `Couldn't tell which part these are, drop them on a part instead: ${unmatched.join(', ')}`,
        'warn',
        7000,
      );
    }
  },

  /* ---------------- mirroring ---------------- */
  async mirrorArm(id: PartId): Promise<void> {
    const side = id.startsWith('armL') ? 'L' : 'R';
    const other = side === 'L' ? 'R' : 'L';
    this.pushUndo(true);
    for (const seg of ['Upper', 'Lower'] as const) {
      const src = `arm${side}${seg}` as ArmPartId;
      const dst = `arm${other}${seg}` as ArmPartId;
      const a = this.project.parts[src];
      const b = this.project.parts[dst];
      for (const st of Object.keys(b.images)) Assets.remove(dst, st);
      b.images = { ...a.images };
      b.adj = deepClone(a.adj || {});
      for (const [st, url] of Object.entries(b.images)) {
        await Assets.load(dst, st, url);
      }
      Object.assign(b, {
        x: STAGE_W - a.x,
        y: a.y,
        rot: -a.rot,
        scale: a.scale,
        px: a.px,
        py: a.py,
        flip: Assets.hasUser(dst) ? !a.flip : false,
        visible: a.visible,
      });
      if (!Assets.hasUser(dst)) {
        const d = defaultPart(dst);
        Object.assign(b, { px: d.px, py: d.py });
      }
    }
    this.resetHistory();
    this.app.changed({ structure: true });
    toast(`Mirrored the ${side === 'L' ? 'left' : 'right'} arm onto the ${other === 'L' ? 'left' : 'right'} side.`);
  },

  /* ---------------- canvas interaction ---------------- */
  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', () => this.onUp());
    canvas.addEventListener('pointerleave', () => {
      if (!this.drag) this.hover = null;
    });
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('dblclick', () => {
      if (this.app.mode === 'edit' && !this.hover) this.app.select('root');
    });
  },

  canvasPoint(e: PointerEvent | WheelEvent): Vec2 {
    if (!this.canvas) return [0, 0];
    const r = this.canvas.getBoundingClientRect();
    const dpr = this.app.renderer.dpr;
    return [(e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr];
  },

  handles(pose: RigPose): PartHandles | null {
    const id = this.app.selected;
    if (!id || id === 'root' || !pose[id]) return null;
    const entry = Assets.primary(id, this.project.stage.placeholders);
    if (!entry) return null;
    const p = this.project.parts[id];
    const m = pose[id].world;
    const bb = entry.bbox;
    const dpr = this.app.renderer.dpr;
    const corners: Vec2[] = (
      [
        [bb.x, bb.y],
        [bb.x + bb.w, bb.y],
        [bb.x + bb.w, bb.y + bb.h],
        [bb.x, bb.y + bb.h],
      ] as const
    ).map(([x, y]) => M.apply(m, x, y));
    const pivot = M.apply(pose.base, p.x, p.y);
    const top = M.apply(m, bb.x + bb.w / 2, bb.y);
    let [ux, uy] = M.applyVec(m, 0, -1);
    const len = Math.hypot(ux, uy) || 1;
    ux /= len;
    uy /= len;
    const rotate: Vec2 = [top[0] + ux * 30 * dpr, top[1] + uy * 30 * dpr];
    const scaleCorner = corners[2] ?? corners[0] ?? ([0, 0] as Vec2);
    return { corners, pivot, top, rotate, scale: scaleCorner };
  },

  onDown(e: PointerEvent): void {
    const app = this.app;
    if (app.mode !== 'edit' || e.button !== 0 || !this.canvas || !app.lastPose) return;
    this.canvas.setPointerCapture(e.pointerId);
    const pt = this.canvasPoint(e);
    const dpr = app.renderer.dpr;
    const R = 11 * dpr;
    const pose = app.lastPose;
    const near = (a: Vec2): boolean => Math.hypot(a[0] - pt[0], a[1] - pt[1]) < R;
    const h = this.handles(pose);
    const id = app.selected;

    if (h && id && id !== 'root') {
      if (near(h.pivot)) {
        this.startPartDrag('pivot', id, pt, pose);
        return;
      }
      if (near(h.rotate)) {
        this.startPartDrag('rotate', id, pt, pose);
        return;
      }
      if (near(h.scale)) {
        this.startPartDrag('scale', id, pt, pose);
        return;
      }
    }

    const hit = app.renderer.hitTest(this.project, pose, app.previewStates, pt[0], pt[1]);
    if (id === 'root' && (hit || e.altKey)) {
      this.startRootDrag(pt, pose);
      return;
    }
    if (e.altKey) {
      app.select('root');
      this.startRootDrag(pt, pose);
      return;
    }
    if (hit) {
      if (hit !== id) app.select(hit);
      this.startPartDrag('move', hit, pt, pose);
      return;
    }
    app.select(null);
  },

  startRootDrag(pt: Vec2, pose: RigPose): void {
    this.pushUndo(true);
    const toChar = M.inv(pose.base);
    const toStage = M.inv(this.app.renderer.view());
    this.drag = {
      kind: 'root',
      id: 'root',
      start: pt,
      toChar,
      toStage,
      pose,
      r0: { ...this.project.root },
      s0: M.apply(toStage, pt[0], pt[1]),
    };
  },

  startPartDrag(kind: 'move' | 'pivot' | 'rotate' | 'scale', id: PartId, pt: Vec2, pose: RigPose): void {
    this.pushUndo(true);
    const p = this.project.parts[id];
    const toChar = M.inv(pose.base);
    const toStage = M.inv(this.app.renderer.view());
    if (kind === 'move') {
      const ids: PartId[] = [id, ...(this.project.stage.moveChildren ? this.descendants(id) : [])];
      this.drag = {
        kind: 'move',
        id,
        start: pt,
        toChar,
        toStage,
        pose,
        ids: ids.map((i) => [i, this.project.parts[i].x, this.project.parts[i].y] as const),
        c0: M.apply(toChar, pt[0], pt[1]),
      };
    } else {
      const pv = M.apply(pose.base, p.x, p.y);
      this.drag = {
        kind,
        id,
        start: pt,
        toChar,
        toStage,
        pose,
        pv,
        rot0: p.rot,
        scale0: p.scale,
        a0: Math.atan2(pt[1] - pv[1], pt[0] - pv[0]),
        r0: Math.hypot(pt[0] - pv[0], pt[1] - pv[1]) || 1,
      };
    }
  },

  onMove(e: PointerEvent): void {
    const app = this.app;
    if (!this.canvas) return;
    if (app.mode !== 'edit') {
      this.canvas.style.cursor = 'default';
      return;
    }
    const pt = this.canvasPoint(e);
    const d = this.drag;
    if (!d) {
      const pose = app.lastPose;
      if (!pose) return;
      const h = this.handles(pose);
      const R = 11 * app.renderer.dpr;
      const near = (a: Vec2): boolean => Math.hypot(a[0] - pt[0], a[1] - pt[1]) < R;
      this.hover = app.renderer.hitTest(this.project, pose, app.previewStates, pt[0], pt[1]);
      this.canvas.style.cursor =
        h && near(h.pivot)
          ? 'crosshair'
          : h && near(h.rotate)
            ? 'grab'
            : h && near(h.scale)
              ? 'nwse-resize'
              : this.hover
                ? 'move'
                : 'default';
      return;
    }

    if (d.kind === 'root') {
      const s = M.apply(d.toStage, pt[0], pt[1]);
      this.project.root.x = d.r0.x + s[0] - d.s0[0];
      this.project.root.y = d.r0.y + s[1] - d.s0[1];
    } else if (d.kind === 'move') {
      const c = M.apply(d.toChar, pt[0], pt[1]);
      let dx = c[0] - d.c0[0];
      let dy = c[1] - d.c0[1];
      if (e.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      for (const [i, x, y] of d.ids) {
        this.project.parts[i].x = x + dx;
        this.project.parts[i].y = y + dy;
      }
    } else {
      const p = this.project.parts[d.id];
      if (d.kind === 'pivot') {
        const [u, v] = M.apply(M.inv(d.pose[d.id].world), pt[0], pt[1]);
        const [cx, cy] = M.apply(d.toChar, pt[0], pt[1]);
        p.px = u;
        p.py = v;
        p.x = cx;
        p.y = cy;
      } else if (d.kind === 'rotate') {
        const a = Math.atan2(pt[1] - d.pv[1], pt[0] - d.pv[0]);
        let r = d.rot0 + (a - d.a0) / DEG;
        if (e.shiftKey) r = Math.round(r / 15) * 15;
        p.rot = Math.round(r * 10) / 10;
      } else if (d.kind === 'scale') {
        const r = Math.hypot(pt[0] - d.pv[0], pt[1] - d.pv[1]);
        p.scale = clamp((d.scale0 * r) / d.r0, 0.01, 20);
      }
    }
    app.changed({ transform: true });
  },

  onUp(): void {
    if (this.drag) {
      this.drag = null;
      this.app.changed({ transform: true, commit: true });
    }
  },

  onWheel(e: WheelEvent): void {
    const app = this.app;
    if (app.mode !== 'edit' || !app.selected) return;
    e.preventDefault();
    this.pushUndo();
    const up = e.deltaY < 0;
    if (app.selected === 'root') {
      this.project.root.scale = clamp(this.project.root.scale * (up ? 1.04 : 1 / 1.04), 0.05, 10);
    } else {
      const p = this.project.parts[app.selected];
      if (e.shiftKey || e.altKey) p.rot = Math.round((p.rot + (up ? -2 : 2)) * 10) / 10;
      else p.scale = clamp(p.scale * (up ? 1.04 : 1 / 1.04), 0.01, 20);
    }
    app.changed({ transform: true, commit: true });
  },

  nudge(dx: number, dy: number): void {
    const app = this.app;
    if (!app.selected) return;
    this.pushUndo();
    if (app.selected === 'root') {
      this.project.root.x += dx;
      this.project.root.y += dy;
    } else {
      const ids: PartId[] = [
        app.selected,
        ...(this.project.stage.moveChildren ? this.descendants(app.selected) : []),
      ];
      for (const i of ids) {
        this.project.parts[i].x += dx;
        this.project.parts[i].y += dy;
      }
    }
    app.changed({ transform: true, commit: true });
  },

  /* ---------------- overlay ---------------- */
  drawOverlay(pose: RigPose): void {
    const app = this.app;
    const ctx = app.renderer.ctx;
    const dpr = app.renderer.dpr;
    const proj = this.project;
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (proj.stage.skeleton) {
      ctx.lineWidth = 2 * dpr;
      for (const def of PARTS) {
        const p = proj.parts[def.id];
        if (!p.visible) continue;
        const j = M.apply(pose.base, p.x, p.y);
        if (def.parent) {
          const pp = proj.parts[def.parent];
          const pj = M.apply(pose.base, pp.x, pp.y);
          ctx.strokeStyle = 'rgba(139,123,255,.45)';
          ctx.beginPath();
          ctx.moveTo(pj[0], pj[1]);
          ctx.lineTo(j[0], j[1]);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(179,168,255,.8)';
        ctx.beginPath();
        ctx.arc(j[0], j[1], 3.2 * dpr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (this.hover && this.hover !== app.selected && !this.drag) {
      this.outline(pose, this.hover, 'rgba(255,255,255,.35)', [4, 4]);
    }

    const h = this.handles(pose);
    if (!h || !app.selected || app.selected === 'root') return;
    this.outline(pose, app.selected, '#8b7bff', [6, 4]);
    ctx.strokeStyle = '#8b7bff';
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(h.top[0], h.top[1]);
    ctx.lineTo(h.rotate[0], h.rotate[1]);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(h.rotate[0], h.rotate[1], 6 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const s = 6 * dpr;
    ctx.fillRect(h.scale[0] - s, h.scale[1] - s, s * 2, s * 2);
    ctx.strokeRect(h.scale[0] - s, h.scale[1] - s, s * 2, s * 2);

    const [x, y] = h.pivot;
    const r = 8 * dpr;
    ctx.strokeStyle = '#ffb547';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - r * 1.6, y);
    ctx.lineTo(x + r * 1.6, y);
    ctx.moveTo(x, y - r * 1.6);
    ctx.lineTo(x, y + r * 1.6);
    ctx.stroke();
  },

  outline(pose: RigPose, id: PartId, color: string, dash: readonly number[]): void {
    const entry = Assets.primary(id, this.project.stage.placeholders);
    if (!entry || !pose[id]) return;
    const ctx = this.app.renderer.ctx;
    const dpr = this.app.renderer.dpr;
    const bb = entry.bbox;
    const m = pose[id].world;
    const pts = (
      [
        [bb.x, bb.y],
        [bb.x + bb.w, bb.y],
        [bb.x + bb.w, bb.y + bb.h],
        [bb.x, bb.y + bb.h],
      ] as const
    ).map(([x, y]) => M.apply(m, x, y));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash(dash.map((v) => v * dpr));
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
  },
};
