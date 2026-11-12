/* Side panels: part list, part inspector, motion / mic / stage / avatars settings. */
import { DEFAULT_MOTION, defaultPart, PART, PARTS } from '../shared/defs.ts';
import { clamp, M } from '../shared/math.ts';
import type {
  AvatarEntry,
  MicSettings,
  MotionSettings,
  PartConfig,
  PartId,
  PartState,
  Project,
  StageBgKind,
} from '../shared/types.ts';
import type { AppController } from './app.ts';
import { Assets } from './assets.ts';
import { AudioEngine } from './audio.ts';
import { Avatars } from './avatars.ts';
import { type ChildNodeLike, el, mustGet, toast } from './dom.ts';
import { Editor } from './editor.ts';
import { Renderer } from './renderer.ts';
import { SheetEditor } from './sheet.ts';
import { Storage } from './storage.ts';
import { Transition } from './transition.ts';

interface TaggedSyncer {
  (): void;
  inspector?: boolean;
  stageTab?: boolean;
}

export const Panels = {
  appRef: null as AppController | null,
  syncers: [] as TaggedSyncer[],
  tabsBound: false,
  micSelect: null as HTMLSelectElement | null,
  capture: null as { cancel: () => void } | null,

  get app(): AppController {
    if (!this.appRef) throw new Error('Panels.app accessed before init');
    return this.appRef;
  },

  get project(): Project {
    return this.app.project;
  },

  init(): void {
    if (!this.tabsBound) {
      this.tabsBound = true;
      document.querySelectorAll<HTMLElement>('.tab').forEach((b) =>
        b.addEventListener('click', () => {
          if (b.dataset['tab']) this.showTab(b.dataset['tab']);
        }),
      );
    }
    this.renderPartList();
    this.renderInspector();
    this.renderMotion();
    this.renderMic();
    this.renderStageTab();
    this.renderAvatars();
  },

  showTab(name: string): void {
    document.querySelectorAll<HTMLElement>('.tab').forEach((b) => b.classList.toggle('active', b.dataset['tab'] === name));
    document.querySelectorAll<HTMLElement>('.tab-body').forEach((d) => {
      d.hidden = d.id !== `tab-${name}`;
    });
  },

  /* ---------- generic controls ---------- */
  field(
    label: string,
    {
      min,
      max,
      step = 1,
      get,
      set,
      suffix = '',
      title,
    }: {
      min: number;
      max: number;
      step?: number;
      get: () => number;
      set: (v: number) => void;
      suffix?: string;
      title?: string;
    },
  ): HTMLDivElement {
    const range = el('input', { type: 'range', min, max, step });
    const num = el('input', { type: 'number', step });
    const sync: TaggedSyncer = () => {
      const v = get();
      range.value = String(v);
      if (document.activeElement !== num) {
        num.value = String(+(+v).toFixed(step < 1 ? 2 : 0));
      }
    };
    const apply = (raw: string): void => {
      const v = parseFloat(raw);
      if (!Number.isFinite(v)) return;
      set(v);
      sync();
    };
    range.addEventListener('input', () => apply(range.value));
    num.addEventListener('change', () => apply(num.value));
    sync();
    this.syncers.push(sync);
    return el('div', { class: 'field', title }, el('label', {}, label + (suffix ? ` (${suffix})` : '')), range, num);
  },

  check(label: string, get: () => boolean, set: (v: boolean) => void, title?: string): HTMLLabelElement {
    const input = el('input', { type: 'checkbox' });
    input.checked = !!get();
    input.addEventListener('change', () => set(input.checked));
    const sync: TaggedSyncer = () => {
      input.checked = !!get();
    };
    this.syncers.push(sync);
    return el('label', { class: 'check', title }, input, label);
  },

  section(title: string, ...children: ChildNodeLike[]): HTMLDivElement {
    return el('div', { class: 'section' }, title ? el('h3', {}, title) : null, ...children);
  },

  note(text: string): HTMLParagraphElement {
    return el('p', { class: 'note' }, text);
  },

  makeDroppable(node: HTMLElement, onFiles: (files: FileList) => void): void {
    node.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      node.classList.add('over');
    });
    node.addEventListener('dragleave', () => node.classList.remove('over'));
    node.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove('over');
      if (e.dataTransfer?.files.length) onFiles(e.dataTransfer.files);
    });
  },

  pickFiles(target: { part: PartId; state?: PartState }): void {
    const input = mustGet<HTMLInputElement>('slotInput');
    input.multiple = !target.state;
    input.onchange = () => {
      if (input.files?.length) void Editor.importFiles(input.files, target);
      input.value = '';
    };
    input.click();
  },

  thumbFor(id: PartId): HTMLDivElement {
    const entry = Assets.primary(id, true);
    const t = el('div', { class: 'thumb' + (entry && entry.isPlaceholder ? ' placeholder' : '') });
    if (entry) t.append(Assets.thumb(entry, 80));
    return t;
  },

  /* ---------- left: part list ---------- */
  renderPartList(): void {
    const host = document.getElementById('partList');
    if (!host) return;
    host.replaceChildren();
    const app = this.app;

    const rootRow = el(
      'div',
      {
        class: 'part-row' + (app.selected === 'root' ? ' selected' : ''),
        onclick: () => app.select('root'),
      },
      el('div', { class: 'thumb' }, '🧍'),
      el(
        'div',
        { class: 'part-meta' },
        el('div', { class: 'part-name' }, 'Whole character'),
        el('div', { class: 'part-sub' }, 'Move / scale everything'),
      ),
    );
    host.append(rootRow);

    let group: string | null = null;
    for (const def of PARTS) {
      if (def.group !== group) {
        group = def.group;
        host.append(el('div', { class: 'group-title' }, group));
      }
      const p = this.project.parts[def.id];
      const user = Assets.user[def.id] || {};
      const count = def.states.filter((s) => user[s]).length;
      const sub =
        count === 0
          ? 'empty, using placeholder'
          : def.states.length > 1
            ? `${count}/${def.states.length} images`
            : 'uploaded';

      const eye = el(
        'button',
        {
          class: 'icon-btn' + (p.visible ? '' : ' off'),
          title: p.visible ? 'Hide' : 'Show',
          onclick: (e: MouseEvent) => {
            e.stopPropagation();
            Editor.pushUndo(true);
            p.visible = !p.visible;
            app.changed({ structure: true });
          },
        },
        p.visible ? '👁' : '—',
      );

      const row = el(
        'div',
        {
          class: 'part-row' + (app.selected === def.id ? ' selected' : ''),
          title: 'Click to select. Drop an image here to upload.',
          onclick: () => app.select(def.id),
        },
        this.thumbFor(def.id),
        el(
          'div',
          { class: 'part-meta' },
          el('div', { class: 'part-name' }, def.label),
          el('div', { class: 'part-sub' + (count ? ' ok' : '') }, sub),
        ),
        eye,
      );
      this.makeDroppable(row, (files) => void Editor.importFiles(files, { part: def.id }));
      host.append(row);
    }
  },

  /* ---------- right: Part tab ---------- */
  renderInspector(): void {
    this.syncers = this.syncers.filter((s) => !s.inspector);
    const host = document.getElementById('tab-part');
    if (!host) return;
    host.replaceChildren();
    const app = this.app;
    const id = app.selected;
    const before = this.syncers.length;
    const mark = (): void => {
      for (let i = before; i < this.syncers.length; i++) {
        const s = this.syncers[i];
        if (s) s.inspector = true;
      }
    };

    if (!id) {
      host.append(
        el('div', { class: 'title-row' }, el('h2', {}, 'Getting started')),
        this.section(
          '',
          el(
            'ol',
            { class: 'help-list' },
            el('li', {}, 'Drop all your layer PNGs on the box at the top left, or drop each one on its part.'),
            el('li', {}, 'Layers exported from the same canvas size line up automatically.'),
            el(
              'li',
              {},
              'Click a part on the stage to select it. Drag to move, use the square to scale, the circle to rotate.',
            ),
            el(
              'li',
              {},
              'Drag the orange cross to set the joint (shoulder, elbow, chin…). Parts bend and rotate around it.',
            ),
            el('li', {}, 'Start the mic, then switch to Live to watch it breathe, blink and talk.'),
          ),
        ),
        this.section(
          'Shortcuts',
          el(
            'ul',
            { class: 'help-list' },
            el('li', {}, el('span', { class: 'kbd' }, 'Space'), ' hold to fake talking'),
            el('li', {}, el('span', { class: 'kbd' }, 'B'), ' blink'),
            el('li', {}, el('span', { class: 'kbd' }, 'Arrows'), ' nudge (Shift = 10px)'),
            el('li', {}, el('span', { class: 'kbd' }, 'Wheel'), ' scale, Shift+wheel rotate'),
            el('li', {}, el('span', { class: 'kbd' }, 'Alt+drag'), ' move the whole character'),
            el('li', {}, el('span', { class: 'kbd' }, 'Shift+drag'), ' lock to an axis / snap rotation'),
            el('li', {}, el('span', { class: 'kbd' }, 'Tab'), ' switch Edit / Live'),
            el('li', {}, el('span', { class: 'kbd' }, 'Ctrl+Z'), ' undo'),
          ),
        ),
      );
      return;
    }

    if (id === 'root') {
      const r = this.project.root;
      const set =
        (k: 'x' | 'y' | 'scale') =>
        (v: number): void => {
          Editor.pushUndo();
          r[k] = v;
          app.changed({ transform: true });
        };
      host.append(
        el('div', { class: 'title-row' }, el('h2', {}, 'Whole character')),
        this.note('Moves and scales the full rig inside the stage frame. Scaling happens from the bottom center.'),
        this.section(
          'Transform',
          this.field('X', { min: -800, max: 800, get: () => r.x, set: set('x') }),
          this.field('Y', { min: -800, max: 800, get: () => r.y, set: set('y') }),
          this.field('Scale', {
            min: 5,
            max: 300,
            suffix: '%',
            get: () => Math.round(r.scale * 100),
            set: (v) => set('scale')(v / 100),
          }),
        ),
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            {
              class: 'btn',
              onclick: () => {
                Editor.pushUndo(true);
                Object.assign(r, { x: 0, y: 0, scale: 1 });
                app.changed({ transform: true });
              },
            },
            'Reset',
          ),
        ),
      );
      mark();
      return;
    }

    const def = PART[id];
    const p = this.project.parts[id];
    const set =
      (k: 'x' | 'y' | 'scale' | 'rot') =>
      (v: number): void => {
        Editor.pushUndo();
        p[k] = v;
        app.changed({ transform: true });
      };

    const slots = el('div', { class: 'slots' + (def.states.length === 1 ? ' single' : '') });
    for (const st of def.states) {
      const entry = Assets.user[id]?.[st];
      const previewing = def.states.length > 1 && (app.previewStates[id] || def.states[0]) === st;
      const slot = el(
        'div',
        {
          class: 'slot' + (entry ? ' filled' : '') + (previewing ? ' previewing' : ''),
          title: entry ? 'Click to preview this state. Drop or double-click to replace.' : 'Click or drop an image',
          onclick: () => {
            if (def.states.length > 1) {
              app.previewStates[id] = st;
              this.renderInspector();
            }
            if (!entry) this.pickFiles({ part: id, state: st });
          },
          ondblclick: () => this.pickFiles({ part: id, state: st }),
        },
        el('div', { class: 'slot-img' }, entry ? Assets.thumb(entry, 128) : el('span', { class: 'plus' }, '+')),
        el('div', { class: 'slot-label' }, def.states.length > 1 && def.stateLabels ? (def.stateLabels[st] ?? st) : 'Image'),
        el(
          'button',
          {
            class: 'slot-clear',
            title: 'Remove',
            onclick: (e: MouseEvent) => {
              e.stopPropagation();
              Editor.clearSlot(id, st);
            },
          },
          '×',
        ),
      );
      this.makeDroppable(slot, (files) => {
        const f = files[0];
        if (f) void Editor.importFiles([f], { part: id, state: st });
      });
      slots.append(slot);
    }

    const order = this.project.order;
    const idx = order.indexOf(id);
    const moveLayer = (dir: number): void => {
      const j = idx + dir;
      const curItem = order[idx];
      const targetItem = order[j];
      if (j < 0 || j >= order.length || !curItem || !targetItem) return;
      Editor.pushUndo(true);
      order[idx] = targetItem;
      order[j] = curItem;
      app.changed({ structure: true });
    };

    host.append(
      el('div', { class: 'title-row' }, el('h2', {}, def.label), el('span', { class: 'part-sub' }, def.group)),
      this.note(def.hint),
      this.section(
        'Images',
        slots,
        def.states.length > 1 ? this.note('Click a filled slot to preview that state on the stage while editing.') : null,
        el(
          'div',
          { class: 'row', style: { marginTop: '8px' } },
          el(
            'button',
            {
              class: 'btn',
              onclick: () => SheetEditor.forPart(id),
              title:
                def.states.length > 1
                  ? 'Crop all frames for this part out of one image'
                  : 'Crop this part out of a bigger image',
            },
            (this.project.sheets || []).some((s) => s.boxes.some((b) => b.part === id))
              ? 'Edit sprite sheet crop…'
              : 'From sprite sheet…',
          ),
        ),
      ),
      this.frameAdjust(id) ?? '',
      this.section(
        'Position',
        this.field('X', { min: -500, max: 1500, get: () => Math.round(p.x), set: set('x'), title: 'Joint position' }),
        this.field('Y', { min: -500, max: 1500, get: () => Math.round(p.y), set: set('y'), title: 'Joint position' }),
        this.field('Scale', {
          min: 1,
          max: 400,
          suffix: '%',
          get: () => Math.round(p.scale * 1000) / 10,
          set: (v) => set('scale')(Math.max(0.01, v / 100)),
          step: 0.5,
        }),
        this.field('Rotation', { min: -180, max: 180, suffix: '°', get: () => p.rot, set: set('rot'), step: 0.5 }),
        this.check(
          'Flip horizontally',
          () => p.flip,
          (v) => {
            Editor.pushUndo(true);
            p.flip = v;
            app.changed({ transform: true });
          },
        ),
        this.check(
          'Visible',
          () => p.visible,
          (v) => {
            Editor.pushUndo(true);
            p.visible = v;
            app.changed({ structure: true });
          },
        ),
      ),
      this.section(
        'Joint (pivot)',
        this.note('The point this part rotates around and attaches to its parent with. You can also drag the orange cross.'),
        this.field('Pivot X', { min: -200, max: 2400, get: () => Math.round(p.px), set: (v) => this.setPivot(p, v, p.py) }),
        this.field('Pivot Y', { min: -200, max: 2400, get: () => Math.round(p.py), set: (v) => this.setPivot(p, p.px, v) }),
      ),
      this.section(
        'Layer',
        el(
          'div',
          { class: 'row' },
          el('button', { class: 'btn', onclick: () => moveLayer(-1), disabled: idx === 0 }, '↓ Send back'),
          el(
            'button',
            { class: 'btn', onclick: () => moveLayer(1), disabled: idx === order.length - 1 },
            '↑ Bring forward',
          ),
        ),
        this.note(`Layer ${idx + 1} of ${order.length} (1 = furthest back).`),
      ),
      this.section(
        'Tools',
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            {
              class: 'btn',
              title: 'Re-fit the image and recompute the pivot',
              onclick: () => {
                Editor.pushUndo(true);
                const e = Assets.primary(id, false);
                if (e) Editor.autoPlace(id, e);
                else {
                  const d = defaultPart(id);
                  Object.assign(p, { x: d.x, y: d.y, rot: d.rot, scale: d.scale, px: d.px, py: d.py, flip: false });
                }
                app.changed({ transform: true });
              },
            },
            'Auto-place',
          ),
          id.startsWith('arm')
            ? el(
                'button',
                {
                  class: 'btn',
                  title: 'Copy this arm (both segments) to the other side, mirrored',
                  onclick: () => void Editor.mirrorArm(id),
                },
                'Mirror to other arm',
              )
            : null,
        ),
      ),
    );
    mark();
  },

  sheetList(): HTMLDivElement {
    const sheets = this.project.sheets || [];
    const app = this.app;
    const wrap = el('div', {});
    if (!sheets.length) {
      wrap.append(this.note('None yet. Use "Sprite sheet" in the top bar, or "From sprite sheet…" on a part.'));
    }
    for (const s of sheets) {
      const used = s.boxes.filter((b) => b.part).length;
      wrap.append(
        el(
          'div',
          { class: 'sheet-row' },
          el('span', { class: 'sheet-row-name', title: s.name }, s.name),
          el('span', { class: 'part-sub' }, `${used} crop${used === 1 ? '' : 's'}`),
          el('button', { class: 'btn small', onclick: () => void SheetEditor.show({ sheet: s }) }, 'Edit'),
          el(
            'button',
            {
              class: 'icon-btn',
              title: 'Forget this sheet (cropped images stay)',
              onclick: () => {
                this.project.sheets = sheets.filter((x) => x !== s);
                app.changed({ structure: true });
              },
            },
            '🗑',
          ),
        ),
      );
    }
    wrap.append(
      el(
        'div',
        { class: 'row', style: { marginTop: '6px' } },
        el('button', { class: 'btn', onclick: () => SheetEditor.pick() }, 'Add sprite sheet…'),
      ),
    );
    return wrap;
  },

  frameAdjust(id: PartId): HTMLDivElement | null {
    const def = PART[id];
    const p = this.project.parts[id];
    const app = this.app;
    if (def.states.length < 2 || !Assets.hasUser(id)) return null;
    const st = app.previewStates[id] || def.states[0] || 'main';
    const entry = Assets.user[id]?.[st];
    const stLabel = def.stateLabels?.[st] ?? st;
    if (!entry) {
      return this.section(
        'Frame adjust',
        this.note(`No "${stLabel}" image yet. Click a filled slot to adjust that frame.`),
      );
    }
    p.adj = p.adj || {};
    const A = (): { dx: number; dy: number; s: number } => p.adj[st] ?? { dx: 0, dy: 0, s: 1 };
    const set =
      (k: 'dx' | 'dy' | 's') =>
      (v: number): void => {
        Editor.pushUndo();
        p.adj[st] = { ...A(), [k]: v };
        app.changed({ transform: true });
      };
    const lim = Math.round(Math.max(entry.w, entry.h) / 2);
    return this.section(
      `Frame adjust: ${stLabel}`,
      this.note(
        'Nudges and scales only this frame, so it lines up with the others. The first frame is shown faintly underneath (onion skin).',
      ),
      this.field('Offset X', { min: -lim, max: lim, get: () => Math.round(A().dx * 10) / 10, set: set('dx'), step: 0.5 }),
      this.field('Offset Y', { min: -lim, max: lim, get: () => Math.round(A().dy * 10) / 10, set: set('dy'), step: 0.5 }),
      this.field('Scale', {
        min: 25,
        max: 300,
        suffix: '%',
        get: () => Math.round(A().s * 1000) / 10,
        set: (v) => set('s')(Math.max(0.05, v / 100)),
        step: 0.5,
      }),
      el(
        'div',
        { class: 'row' },
        el(
          'button',
          {
            class: 'btn',
            onclick: () => {
              Editor.pushUndo(true);
              delete p.adj[st];
              app.changed({ transform: true });
            },
          },
          'Reset this frame',
        ),
        el(
          'button',
          {
            class: 'btn',
            title: 'Cycle through the frames to check alignment',
            onclick: () => {
              const have = def.states.filter((s) => Assets.user[id]?.[s]);
              const nextState = have[(have.indexOf(st as PartState) + 1) % have.length];
              if (nextState) app.previewStates[id] = nextState;
              this.renderInspector();
            },
          },
          'Next frame →',
        ),
      ),
    );
  },

  setPivot(p: PartConfig, px: number, py: number): void {
    Editor.pushUndo();
    const rest = Renderer.restMatrix(p);
    const [x, y] = M.apply(rest, px, py);
    Object.assign(p, { px, py, x, y });
    this.app.changed({ transform: true });
  },

  syncInspector(): void {
    for (const s of this.syncers) s();
  },

  /* ---------- Motion tab ---------- */
  renderMotion(): void {
    const host = document.getElementById('tab-motion');
    if (!host) return;
    const m = this.project.motion;
    const app = this.app;
    const f = (
      label: string,
      key: keyof MotionSettings,
      min: number,
      max: number,
      step: number,
      title?: string,
      suffix?: string,
    ): HTMLDivElement =>
      this.field(label, {
        min,
        max,
        step,
        suffix: suffix ?? '',
        title: title ?? '',
        get: () => m[key],
        set: (v) => {
          m[key] = v;
          app.changed({ settings: true });
        },
      });
    host.replaceChildren(
      this.note('All motion is built in. These sliders only change how strong it is. Switch to Live to see it.'),
      this.section(
        'Breathing',
        f('Speed', 'breathSpeed', 1.5, 9, 0.1, 'Seconds per breath (higher = slower)', 's'),
        f('Amount', 'breathAmount', 0, 3, 0.05),
        f('Idle sway', 'idleSway', 0, 3, 0.05, 'Gentle head and body drift while idle'),
      ),
      this.section(
        'Blinking',
        f('Every', 'blinkInterval', 1, 12, 0.1, 'Average seconds between blinks', 's'),
        f('Double blink', 'doubleBlink', 0, 0.8, 0.01, 'Chance of a double blink'),
        el('div', { class: 'row' }, el('button', { class: 'btn', onclick: () => app.animator.blink() }, 'Blink now (B)')),
      ),
      this.section(
        'Talking',
        f('Head bob', 'headBob', 0, 3, 0.05, 'Head hops on each syllable'),
        f('Head tilt', 'headTilt', 0, 3, 0.05, 'Head rocks side to side while talking'),
        f('Body bounce', 'bodyBounce', 0, 3, 0.05),
        f('Gestures', 'gesture', 0, 3, 0.05, 'Arms move when you talk'),
      ),
      this.section(
        'Secondary motion',
        f('Arm sway', 'armSway', 0, 3, 0.05, 'Idle arm movement'),
        f('Hair physics', 'hairPhysics', 0, 3, 0.05, 'How much the hair swings after the head moves'),
      ),
      el(
        'div',
        { class: 'row' },
        el(
          'button',
          {
            class: 'btn',
            onclick: () => {
              Object.assign(m, DEFAULT_MOTION);
              this.syncInspector();
              app.changed({ settings: true });
            },
          },
          'Reset motion to defaults',
        ),
      ),
    );
  },

  /* ---------- Mic tab ---------- */
  renderMic(): void {
    const host = document.getElementById('tab-mic');
    if (!host) return;
    const mic = this.project.mic;
    const app = this.app;
    const f = (
      label: string,
      key: Exclude<keyof MicSettings, 'deviceId'>,
      min: number,
      max: number,
      step: number,
      title?: string,
      suffix?: string,
    ): HTMLDivElement =>
      this.field(label, {
        min,
        max,
        step,
        suffix: suffix ?? '',
        title: title ?? '',
        get: () => mic[key],
        set: (v) => {
          mic[key] = v;
          app.changed({ settings: true });
        },
      });

    const select = el('select', { id: 'micSelect' }, el('option', { value: '' }, 'Default microphone'));
    select.addEventListener('change', () => {
      mic.deviceId = select.value;
      app.changed({ settings: true });
      if (AudioEngine.running) void app.startMic();
    });
    this.micSelect = select;

    const tuneBtn = el('button', { class: 'btn', onclick: () => void this.tune(tuneBtn) }, 'Tune to my voice');

    host.replaceChildren(
      this.section(
        'Input',
        select,
        el(
          'div',
          { class: 'row', style: { marginTop: '8px' } },
          el('button', { class: 'btn', id: 'btnMic2', onclick: () => app.toggleMic() }, 'Start / stop mic'),
          tuneBtn,
        ),
      ),
      this.section(
        'Sensitivity',
        f('Sensitivity', 'sensitivity', 0, 100, 1, 'Boosts or lowers the input level'),
        f('Talk at', 'talk', 0.02, 0.95, 0.01, 'Level where the mouth starts to open (half)'),
        f('Open at', 'open', 0.05, 1, 0.01, 'Level where the mouth fully opens'),
        f('Hold', 'hold', 0, 600, 10, 'How long the mouth stays open after you stop. Longer = calmer', 'ms'),
        this.note('You can also drag the white and purple markers on the meter under the stage.'),
      ),
      this.section(
        'Tips',
        el(
          'ul',
          { class: 'help-list' },
          el(
            'li',
            {},
            'Talk normally and watch the meter. The bar should pass "talk" on every word and "open" on louder syllables.',
          ),
          el('li', {}, 'If the mouth flaps on background noise, raise "Talk at" or lower Sensitivity.'),
          el('li', {}, 'No "Half" mouth image? The rig uses the open mouth for both.'),
        ),
      ),
    );
    void this.refreshDevices();
  },

  async refreshDevices(): Promise<void> {
    const sel = this.micSelect;
    if (!sel) return;
    const list = await AudioEngine.devices();
    const cur = this.project.mic.deviceId;
    sel.replaceChildren(el('option', { value: '' }, 'Default microphone'));
    list.forEach((d, i) => {
      if (d.deviceId && d.deviceId !== 'default') {
        sel.append(el('option', { value: d.deviceId }, d.label || `Microphone ${i + 1}`));
      }
    });
    sel.value = Array.from(sel.options).some((o) => o.value === cur) ? cur : '';
  },

  async tune(btn: HTMLButtonElement): Promise<void> {
    const app = this.app;
    const mic = this.project.mic;
    if (!AudioEngine.running) {
      await app.startMic();
      if (!AudioEngine.running) return;
    }
    const sample = (ms: number): Promise<number[]> =>
      new Promise((res) => {
        const vals: number[] = [];
        const t0 = performance.now();
        const tick = (): void => {
          vals.push(app.level);
          if (performance.now() - t0 < ms) requestAnimationFrame(tick);
          else res(vals);
        };
        tick();
      });
    btn.disabled = true;
    btn.textContent = 'Stay quiet…';
    const quiet = await sample(1500);
    btn.textContent = 'Now talk normally…';
    const talk = await sample(3000);
    btn.disabled = false;
    btn.textContent = 'Tune to my voice';
    const sorted = (a: number[]): number[] => a.slice().sort((x, y) => x - y);
    const q = sorted(quiet);
    const t = sorted(talk);
    const noise = q[Math.floor(q.length * 0.95)] || 0;
    const speech = t[Math.floor(t.length * 0.7)] || 0;
    if (speech - noise < 0.08) {
      toast(
        "Couldn't hear much difference between quiet and talking. Try raising Sensitivity and tune again.",
        'warn',
        6000,
      );
      return;
    }
    mic.talk = clamp(noise + (speech - noise) * 0.3, 0.03, 0.9);
    mic.open = clamp(noise + (speech - noise) * 0.85, mic.talk + 0.05, 0.98);
    this.syncInspector();
    app.changed({ settings: true });
    toast('Mic tuned to your voice.');
  },

  /* ---------- Stage tab ---------- */
  obsUrl(): HTMLDivElement {
    const base = Storage.apiBase ? Storage.apiBase.replace(/\/$/, '') : location.origin;
    const url = `${base}/?stage=1`;
    const input = el('input', {
      class: 'obs-url',
      value: url,
      readonly: true,
      onfocus: (e: FocusEvent) => (e.target as HTMLInputElement).select(),
    });
    const copy = el(
      'button',
      {
        class: 'btn',
        onclick: async () => {
          try {
            await navigator.clipboard.writeText(url);
          } catch {
            input.select();
            document.execCommand('copy');
          }
          toast('OBS URL copied');
        },
      },
      'Copy',
    );
    return el('div', { class: 'obs-row' }, input, copy);
  },

  renderStageTab(): void {
    const host = document.getElementById('tab-stageTab');
    if (!host) return;
    const st = this.project.stage;
    const app = this.app;
    this.syncers = this.syncers.filter((s) => !s.stageTab);
    const before = this.syncers.length;

    const opts: readonly [StageBgKind, string, string][] = [
      ['transparent', 'Transparent', 'checker'],
      ['green', 'Green screen', '#00ff00'],
      ['blue', 'Blue screen', '#0000ff'],
      ['magenta', 'Magenta', '#ff00ff'],
    ];
    const sw = el('div', { class: 'swatches' });
    for (const [k, label, color] of opts) {
      sw.append(
        el('button', {
          class: 'swatch' + (color === 'checker' ? ' checker' : '') + (st.bg === k ? ' active' : ''),
          title: label,
          style: color === 'checker' ? null : { background: color },
          onclick: () => {
            st.bg = k;
            app.changed({ settings: true });
            this.renderStageTab();
          },
        }),
      );
    }
    const colorIn = el('input', {
      type: 'color',
      value: st.color,
      title: 'Custom color',
      class: 'swatch' + (st.bg === 'custom' ? ' active' : ''),
      style: { padding: '0' },
    });
    colorIn.addEventListener('input', () => {
      st.bg = 'custom';
      st.color = colorIn.value;
      app.changed({ settings: true });
    });
    colorIn.addEventListener('change', () => this.renderStageTab());
    sw.append(colorIn);

    const list = el('ol', { class: 'order-list' });
    const order = this.project.order;
    for (let i = order.length - 1; i >= 0; i--) {
      const id = order[i];
      if (!id) continue;
      const def = PART[id];
      const mv = (dir: number): void => {
        const j = i + dir;
        const curItem = order[i];
        const targetItem = order[j];
        if (j < 0 || j >= order.length || !curItem || !targetItem) return;
        Editor.pushUndo(true);
        order[i] = targetItem;
        order[j] = curItem;
        app.changed({ structure: true });
      };
      list.append(
        el(
          'li',
          { class: app.selected === id ? 'selected' : '' },
          el(
            'span',
            { onclick: () => app.select(id), style: { cursor: 'pointer' } },
            (def.group.includes('arm') ? def.group.replace(' arm', '') + ' ' : '') + def.label,
          ),
          el('button', { class: 'icon-btn', title: 'Bring forward', onclick: () => mv(1), disabled: i === order.length - 1 }, '↑'),
          el('button', { class: 'icon-btn', title: 'Send back', onclick: () => mv(-1), disabled: i === 0 }, '↓'),
        ),
      );
    }

    host.replaceChildren(
      this.section('Background', sw, this.note('Used by the stage window. Transparent shows a checkerboard here.')),
      this.section(
        'Editor',
        this.check(
          'Show placeholder art for empty parts',
          () => st.placeholders,
          (v) => {
            st.placeholders = v;
            app.changed({ structure: true });
          },
        ),
        this.check(
          'Show joints and bones',
          () => st.skeleton,
          (v) => {
            st.skeleton = v;
            app.changed({ settings: true });
          },
        ),
        this.check(
          'Dragging a part moves the parts attached to it',
          () => st.moveChildren,
          (v) => {
            st.moveChildren = v;
            app.changed({ settings: true });
          },
          'e.g. moving the face also moves eyes, mouth and hair',
        ),
        this.check(
          'Onion skin when lining up eye / mouth frames',
          () => st.onion,
          (v) => {
            st.onion = v;
            app.changed({ settings: true });
          },
        ),
      ),
      this.section('Sprite sheets', this.sheetList()),
      this.section('Draw order (top = front)', list),
      this.section(
        'Streaming with OBS',
        this.obsUrl(),
        el(
          'ol',
          { class: 'help-list' },
          el('li', {}, 'In OBS: + → Browser. Paste the URL above, width 1000, height 1000.'),
          el('li', {}, 'Leave Background on Transparent: no chroma key needed.'),
          el('li', {}, 'Keep EASY-TUBER open with the mic on. It can be minimized.'),
        ),
        this.note(
          'Or use Window Capture: pick Green screen, click "Open stage window" and capture "EASY-TUBER Stage" with a Chroma Key filter.',
        ),
      ),
    );
    for (let i = before; i < this.syncers.length; i++) {
      const s = this.syncers[i];
      if (s) s.stageTab = true;
    }
  },

  /* ---------- Avatars tab ---------- */
  captureKey(btn: HTMLButtonElement, onKey: (acc: string) => Promise<void> | void): void {
    if (this.capture) this.capture.cancel();
    const A = Avatars;
    btn.textContent = 'Press keys…';
    btn.classList.add('capturing');
    void A.pause();
    let finished = false;
    const done = async (acc?: string): Promise<void> => {
      if (finished) return;
      finished = true;
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('blur', onBlur);
      this.capture = null;
      if (acc === undefined) await A.register();
      else await onKey(acc);
    };
    const onDown = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
      if (e.key === 'Escape') {
        void done();
        return;
      }
      if (plain && (e.key === 'Backspace' || e.key === 'Delete')) {
        void done('');
        return;
      }
      const r = A.acceleratorFromEvent(e);
      if (!r) return;
      if (r.error) {
        toast(r.error, 'warn', 6000);
        return;
      }
      void done(r.accelerator);
    };
    const onBlur = (): void => {
      void done();
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('blur', onBlur);
    this.capture = {
      cancel: () => {
        void done();
      },
    };
  },

  hotkeyRow(target: AvatarEntry | 'next' | 'random', current: string): HTMLDivElement {
    const A = Avatars;
    const bad = Boolean(current && A.supported && A.status[current] === false);
    const cap = el(
      'span',
      {
        class: 'keycap' + (current ? '' : ' none') + (bad ? ' bad' : ''),
        title: bad ? 'Another program is already using this key combination. Pick a different one.' : '',
      },
      current ? A.prettyKey(current) : 'No hotkey',
    );
    const set = el(
      'button',
      {
        class: 'btn small',
        title: 'Press the key combination to use. Esc cancels, Backspace removes it.',
      },
      current ? 'Change' : 'Set key',
    );
    set.onclick = () =>
      this.captureKey(set, async (acc) => {
        if (acc && A.keyInUse(acc, target)) {
          toast(`${A.prettyKey(acc)} is already used for another avatar or action.`, 'warn', 5000);
          await A.register();
          return;
        }
        await A.setHotkey(target, acc);
        if (acc) toast(`Hotkey set: ${A.prettyKey(acc)}`);
      });
    const clear = current
      ? el('button', { class: 'icon-btn', title: 'Remove hotkey', onclick: () => void A.setHotkey(target, '') }, '✕')
      : null;
    return el('div', { class: 'key-row' }, cap, set, clear);
  },

  renderAvatars(): void {
    const host = document.getElementById('tab-avatars');
    if (!host || this.app.stageMode) return;
    if (this.capture) this.capture.cancel();
    const A = Avatars;
    const p = this.project;
    const app = this.app;

    const rows = el('div', { class: 'avatar-list' });
    for (const a of p.avatars) {
      const on = a.id === p.activeAvatar;
      const name = el('input', { class: 'av-name', value: a.name, maxlength: 60, title: 'Avatar name' });
      name.addEventListener('change', () => A.rename(a, name.value));
      name.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') name.blur();
      });
      rows.append(
        el(
          'div',
          { class: 'avatar-row' + (on ? ' active' : '') },
          el(
            'div',
            { class: 'av-top' },
            el('span', { class: 'av-dot', title: on ? 'On screen now' : '' }),
            name,
            on
              ? el('span', { class: 'av-badge' }, 'On screen')
              : el(
                  'button',
                  { class: 'btn small', title: 'Switch to this avatar', onclick: () => void A.switchTo(a.id) },
                  'Show',
                ),
          ),
          el(
            'div',
            { class: 'av-bottom' },
            this.hotkeyRow(a, a.hotkey),
            el(
              'button',
              {
                class: 'icon-btn',
                title: 'Delete this avatar',
                disabled: p.avatars.length < 2,
                onclick: () => {
                  if (confirm(`Delete "${a.name}" and its images?`)) void A.remove(a);
                },
              },
              '🗑',
            ),
          ),
        ),
      );
    }

    const fileIn = el('input', {
      type: 'file',
      accept: '.easytuber,.json,application/json',
      hidden: true,
    });
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      try {
        await A.importFile(f);
        await A.register();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        toast('Could not read that file: ' + msg, 'error');
      }
    });

    const random = p.activeAvatar === A.RANDOM;
    const anyBad = A.supported && Object.values(A.status).some((ok) => ok === false);

    host.replaceChildren(
      this.section(
        'Your avatars',
        random
          ? el('p', { class: 'note' }, '🎲 A random mix is on screen. Keep it as an avatar, or switch to one below.')
          : null,
        rows,
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            { class: 'btn', title: 'Start a new avatar from the placeholder', onclick: () => void A.addBlank() },
            '+ New avatar',
          ),
          el(
            'button',
            {
              class: 'btn',
              title: 'Copy what is on screen into a new avatar, e.g. for an outfit change',
              onclick: () => void A.duplicate(),
            },
            'Duplicate',
          ),
        ),
        el(
          'div',
          { class: 'row', style: { marginTop: '6px' } },
          el(
            'button',
            {
              class: 'btn',
              title: 'Add the avatars from a saved .easytuber or .easytuber.json file',
              onclick: () => fileIn.click(),
            },
            'Add from file…',
          ),
          fileIn,
        ),
        this.note('Each avatar has its own images, positions and draw order. Motion, mic and stage settings are shared.'),
      ),
      this.section(
        'Random mix',
        this.note(
          'Builds a new look from your avatars: each part (both pieces of an arm together) comes from a random avatar. Works best when your avatars were drawn on the same canvas.',
        ),
        this.hotkeyRow('random', p.hotkeys.random),
        el(
          'div',
          { class: 'row', style: { marginTop: '8px' } },
          el('button', { class: 'btn', onclick: () => void A.switchTo(A.RANDOM) }, '🎲 Mix now'),
          random
            ? el(
                'button',
                { class: 'btn', title: 'Keep the mix on screen as a new avatar', onclick: () => A.keepMix() },
                'Keep this mix',
              )
            : null,
        ),
      ),
      this.section('Next avatar', this.note('Steps through your avatars in order.'), this.hotkeyRow('next', p.hotkeys.next)),
      this.section(
        'Switch animation',
        this.check(
          'Parts drop off the screen, then the new avatar climbs back in',
          () => p.switchFx,
          (v) => {
            p.switchFx = v;
            app.changed({ settings: true });
          },
        ),
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            {
              class: 'btn',
              title: 'Play the animation here and in OBS',
              onclick: () => {
                Transition.play();
                Storage.live({ type: 'switch-out', test: true });
              },
            },
            'Test the animation',
          ),
        ),
      ),
      this.section(
        'About hotkeys',
        A.supported
          ? el(
              'ul',
              { class: 'help-list' },
              el(
                'li',
                {},
                "They work everywhere, even while you're in a game, as long as EASY-TUBER is running.",
              ),
              el(
                'li',
                {},
                "While EASY-TUBER is running, the keys you bind don't reach other programs. Use combinations you don't need elsewhere, like Ctrl+Alt+1 or the numpad.",
              ),
              el('li', {}, 'OBS shows the switch too: the stage page follows along.'),
            )
          : this.note('Global hotkeys work in the EASY-TUBER desktop app.'),
        anyBad
          ? el(
              'p',
              { class: 'note warn-text' },
              "A hotkey shown in red is taken by another program, so it won't work. Pick a different one.",
            )
          : null,
      ),
    );
  },
};
