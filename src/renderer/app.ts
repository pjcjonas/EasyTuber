/* Boot, main loop, top bar, meter, keyboard, drag & drop, stage window. */
import { defaultProject, normalizeProject, PART, routeFilename } from '../shared/defs.ts';
import { clamp } from '../shared/math.ts';
import type { AnimatorResult, PartId, Project, SelectionId } from '../shared/types.ts';
import { Animator } from './animator.ts';
import { Assets } from './assets.ts';
import { AudioEngine } from './audio.ts';
import { Avatars } from './avatars.ts';
import { $, debounce, download, mustGet, toast } from './dom.ts';
import { Editor } from './editor.ts';
import { initIntro } from './intro.ts';
import { Panels } from './panels.ts';
import { Renderer, type RigPose } from './renderer.ts';
import { SheetEditor } from './sheet.ts';
import { Storage } from './storage.ts';
import { Transition } from './transition.ts';

interface SimTalkState {
  next: number;
  start: number;
  dur: number;
  peak: number;
}

export const App = {
  project: defaultProject() as Project,
  selected: null as SelectionId,
  mode: 'edit' as 'edit' | 'live',
  previewStates: { eyes: 'open', mouth: 'closed' } as Partial<Record<PartId, string>>,
  level: 0,
  simTalk: false,
  stageMode: false,
  inOBS: false,
  remote: { v: 0, t: -1e9 },
  lastPose: null as RigPose | null,
  lastAnim: null as AnimatorResult | null,
  renderer: null as unknown as Renderer,
  animator: null as unknown as Animator,
  save: (() => {}) as () => void,
  last: 0,
  sim: null as SimTalkState | null,
  lastMarkTalk: -1,
  lastMarkOpen: -1,

  async init(): Promise<void> {
    initIntro();

    // Wire cross-module references
    Editor.appRef = this;
    SheetEditor.appRef = this;
    Avatars.appRef = this;
    Panels.appRef = this;

    this.stageMode = new URLSearchParams(location.search).has('stage');
    Assets.initPlaceholders();
    await Storage.init();
    const loaded = await Storage.load();
    this.project = normalizeProject(loaded.project);
    await Assets.loadProject(this.project);

    const stageCanvas = mustGet<HTMLCanvasElement>('stage');
    this.renderer = new Renderer(stageCanvas);
    this.renderer.stageMode = this.stageMode;
    this.animator = new Animator();
    this.save = debounce(() => Storage.save(this.project), 500);
    if (!this.stageMode && loaded.pushToServer) {
      void Storage.save(this.project);
    }

    if (this.stageMode) this.initStage();
    else this.initEditor();

    this.renderer.resize();
    this.last = performance.now();
    requestAnimationFrame((t) => this.frame(t));
  },

  /* ---------------- stage window (for OBS) ---------------- */
  initStage(): void {
    document.body.classList.add('stage-mode');
    document.title = 'EASY-TUBER Stage';
    this.mode = 'live';
    this.inOBS = 'obsstudio' in window;
    let switching = false;
    const reload = debounce(async () => {
      const p = (await Storage.load()).project;
      if (!p) return;
      const np = normalizeProject(p);
      if (switching) {
        while (Transition.falling) await new Promise((r) => setTimeout(r, 30));
      }
      await Assets.loadProject(np);
      this.project = np;
      if (switching) {
        switching = false;
        if (Transition.phase === 'out' || Transition.phase === 'hidden') Transition.in();
      }
    }, 150);

    Storage.onMessage((msg) => {
      if (msg.type === 'project-saved') reload();
      else if (msg.type === 'level') {
        this.remote.v = msg.v;
        this.remote.t = performance.now();
      } else if (msg.type === 'blink') {
        this.animator.blink();
      } else if (msg.type === 'switch-out') {
        if (msg.test) Transition.play();
        else {
          switching = true;
          Transition.out();
        }
      }
    });

    const btn = mustGet<HTMLButtonElement>('clickToStart');
    btn.addEventListener('click', async () => {
      if (AudioEngine.running) await AudioEngine.resume();
      else await this.startMic();
    });
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((s) => {
          if (s.state === 'granted' && !this.inOBS) void this.startMic(true);
        })
        .catch(() => {});
    }
  },

  /* ---------------- editor ---------------- */
  initEditor(): void {
    const stageCanvas = mustGet<HTMLCanvasElement>('stage');
    Editor.attach(stageCanvas);
    if ((/Electron/.test(navigator.userAgent) || '__TAURI_INTERNALS__' in window) && location.port && location.port !== '8777') {
      toast(
        `Port 8777 was busy. The OBS URL is now ${location.origin}/?stage=1`,
        'error',
        12000,
      );
    }

    AudioEngine.onTick = (dt) => {
      if (performance.now() - this.last < 200) return;
      const v = AudioEngine.read(dt, this.project.mic.sensitivity);
      Storage.live({ type: 'level', v });
    };
    Panels.init();

    mustGet('modeEdit').onclick = () => this.setMode('edit');
    mustGet('modeLive').onclick = () => this.setMode('live');
    mustGet('btnUndo').onclick = () => Editor.undo();
    mustGet('btnRedo').onclick = () => Editor.redo();
    mustGet('btnMic').onclick = () => this.toggleMic();
    mustGet('btnStage').onclick = () => {
      const base = location.href.split('?')[0]?.split('#')[0] ?? location.href;
      window.open(`${base}?stage=1`, 'easytuber-stage', 'width=640,height=720');
    };

    // Fast v2 `.easytuber` export
    mustGet('btnExport').onclick = async () => {
      const name = (this.project.name || 'easy-tuber').toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const v2Text = await Storage.exportV2(this.project);
      download(`${name}.easytuber`, v2Text);
      toast('Saved fast .easytuber (v2) file.');
    };

    // Backward-compatible v1 `.easytuber.json` export
    const btnExportLegacy = $('btnExportLegacy');
    if (btnExportLegacy) {
      btnExportLegacy.onclick = async () => {
        const name = (this.project.name || 'easy-tuber').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const v1Text = await Storage.exportLegacyV1(this.project);
        download(`${name}.easytuber.json`, v1Text);
        toast('Exported backward-compatible .easytuber.json (v1) file.');
      };
    }

    mustGet('btnSheet').onclick = () =>
      SheetEditor.pick(
        this.selected && this.selected !== 'root' && PART[this.selected].states.length > 1 ? this.selected : null,
      );
    const importInput = mustGet<HTMLInputElement>('importInput');
    mustGet('btnImport').onclick = () => importInput.click();
    importInput.onchange = async () => {
      const f = importInput.files?.[0];
      importInput.value = '';
      if (!f) return;
      try {
        const project = await Storage.importProjectJson(await f.text());
        await this.loadProject(project);
        toast(`Loaded ${f.name}`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        toast('Could not open file: ' + msg, 'error');
      }
    };

    mustGet('btnReset').onclick = async () => {
      if (!confirm('Remove all avatars and uploaded images, and reset every setting?')) return;
      await this.loadProject(defaultProject());
      toast('Reset to the placeholder character.');
    };

    const dz = mustGet('dropAll');
    const dzIn = mustGet<HTMLInputElement>('dropAllInput');
    dz.onclick = () => dzIn.click();
    dz.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') dzIn.click();
    };
    dzIn.onchange = () => {
      if (dzIn.files?.length) void Editor.importFiles(dzIn.files);
      dzIn.value = '';
    };
    Panels.makeDroppable(dz, (files) => void Editor.importFiles(files));

    const wrap = mustGet('stageWrap');
    Panels.makeDroppable(wrap, (files) => {
      const routed = Array.from(files).some((f) => routeFilename(f.name).part);
      const sel = this.selected && this.selected !== 'root' ? this.selected : null;
      if (!routed && sel) void Editor.importFiles(files, { part: sel });
      else void Editor.importFiles(files);
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());

    const tt = mustGet('btnTalkTest');
    tt.addEventListener('pointerdown', () => {
      this.simTalk = true;
    });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel'] as const) {
      tt.addEventListener(ev, () => {
        this.simTalk = false;
      });
    }

    this.initMeter();
    this.initKeys();
    this.setMode('edit');

    Storage.onHotkey((action) => Avatars.handle(action));
    void Avatars.register();
    if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
      navigator.mediaDevices.addEventListener('devicechange', () => void Panels.refreshDevices());
    }
    if (!window.isSecureContext) {
      toast(
        'Microphone needs a secure page. Close this tab, run start.bat and use the localhost address it opens.',
        'warn',
        10000,
      );
    }
  },

  async loadProject(p: Project): Promise<void> {
    await Assets.loadProject(p);
    this.project = p;
    this.selected = null;
    Editor.resetHistory();
    Panels.syncers = [];
    Panels.init();
    this.save();
    void Avatars.register();
  },

  afterLookChange(): void {
    this.selected = null;
    this.previewStates = { eyes: 'open', mouth: 'closed' };
    Editor.resetHistory();
    Panels.renderPartList();
    Panels.renderInspector();
    Panels.renderStageTab();
    Panels.renderAvatars();
  },

  setMode(mode: 'edit' | 'live'): void {
    this.mode = mode;
    mustGet('modeEdit').classList.toggle('active', mode === 'edit');
    mustGet('modeLive').classList.toggle('active', mode === 'live');
    mustGet('stageHint').textContent =
      mode === 'edit'
        ? 'Edit: rest pose. Click a part to select. Drag to move · square = scale · circle = rotate · orange cross = joint'
        : 'Live: breathing, blinking and talking. Hold Space to test without a mic.';
    Editor.hover = null;
  },

  select(id: SelectionId): void {
    this.selected = id;
    if (this.stageMode) return;
    Panels.renderPartList();
    Panels.renderInspector();
    Panels.renderStageTab();
    if (id) Panels.showTab('part');
  },

  changed(o: { structure?: boolean; transform?: boolean; settings?: boolean; commit?: boolean } = {}): void {
    this.save();
    if (this.stageMode) return;
    if (o.structure) {
      Panels.renderPartList();
      Panels.renderInspector();
      Panels.renderStageTab();
    } else if (o.transform || o.settings) {
      Panels.syncInspector();
    }
  },

  /* ---------------- mic ---------------- */
  async startMic(quiet = false): Promise<void> {
    try {
      await AudioEngine.start(this.project.mic.deviceId);
      if (!this.stageMode) {
        void Panels.refreshDevices();
        if (!quiet) toast('Microphone on. Talk and watch the meter.');
      }
    } catch (e) {
      const err = e as DOMException;
      const msg =
        err.name === 'NotAllowedError'
          ? 'Microphone permission was blocked. Allow it from the icon in the address bar.'
          : err.name === 'NotFoundError'
            ? 'No microphone found.'
            : err.message;
      if (!quiet) toast(msg, 'error', 7000);
    }
    this.updateMicButton();
  },

  toggleMic(): void {
    if (AudioEngine.running) {
      AudioEngine.stop();
      this.updateMicButton();
    } else {
      void this.startMic();
    }
  },

  updateMicButton(): void {
    const b = $('btnMic');
    if (!b) return;
    b.textContent = AudioEngine.running ? '🎤 Mic on' : '🎤 Start mic';
    b.classList.toggle('on', AudioEngine.running);
  },

  simLevel(t: number): number {
    const s = this.sim ?? (this.sim = { next: 0, start: 0, dur: 0.2, peak: 0.7 });
    if (t >= s.next) {
      s.start = t;
      s.dur = 0.11 + Math.random() * 0.16;
      s.next = t + s.dur;
      s.peak = Math.random() < 0.12 ? 0.15 : 0.45 + Math.random() * 0.55;
    }
    const ph = (t - s.start) / s.dur;
    return s.peak * (0.3 + 0.7 * Math.sin(Math.PI * clamp(ph, 0, 1)));
  },

  /* ---------------- meter ---------------- */
  initMeter(): void {
    const meter = mustGet('meter');
    const meterFill = mustGet('meterFill');
    meterFill.style.width = '100%';
    meterFill.style.transformOrigin = 'left center';
    meterFill.style.transform = 'scaleX(0)';

    const bind = (mark: HTMLElement, key: 'talk' | 'open'): void => {
      mark.addEventListener('pointerdown', (e: PointerEvent) => {
        e.preventDefault();
        mark.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent): void => {
          const r = meter.getBoundingClientRect();
          const mic = this.project.mic;
          let v = clamp((ev.clientX - r.left) / r.width, 0.02, 1);
          if (key === 'talk') v = Math.min(v, mic.open - 0.02);
          else v = Math.max(v, mic.talk + 0.02);
          mic[key] = Math.round(v * 100) / 100;
          this.changed({ settings: true });
        };
        const up = (): void => {
          mark.removeEventListener('pointermove', move);
          mark.removeEventListener('pointerup', up);
        };
        mark.addEventListener('pointermove', move);
        mark.addEventListener('pointerup', up);
      });
    };
    bind(mustGet('markTalk'), 'talk');
    bind(mustGet('markOpen'), 'open');
  },

  updateMeter(anim: AnimatorResult): void {
    // P4: Use compositor-only transform: scaleX(...) instead of layout-thrashing style.width
    const meterFill = $('meterFill');
    if (meterFill) {
      meterFill.style.transform = `scaleX(${this.level.toFixed(3)})`;
    }
    if (this.lastMarkTalk !== this.project.mic.talk) {
      this.lastMarkTalk = this.project.mic.talk;
      const mt = $('markTalk');
      if (mt) mt.style.left = `${this.project.mic.talk * 100}%`;
    }
    if (this.lastMarkOpen !== this.project.mic.open) {
      this.lastMarkOpen = this.project.mic.open;
      const mo = $('markOpen');
      if (mo) mo.style.left = `${this.project.mic.open * 100}%`;
    }
    const cm = $('chipMouth');
    const ce = $('chipEyes');
    const mouth = `mouth: ${anim.states.mouth}`;
    const eyes = `eyes: ${anim.states.eyes}`;
    if (cm && cm.textContent !== mouth) {
      cm.textContent = mouth;
      cm.classList.toggle('hot', anim.states.mouth !== 'closed');
    }
    if (ce && ce.textContent !== eyes) {
      ce.textContent = eyes;
    }
  },

  /* ---------------- keyboard ---------------- */
  initKeys(): void {
    const typing = (e: KeyboardEvent): boolean => {
      const tgt = e.target as HTMLElement | null;
      return !!tgt && /^(INPUT|SELECT|TEXTAREA)$/.test(tgt.tagName);
    };
    window.addEventListener('keydown', (e: KeyboardEvent) => {
      if (typing(e)) return;
      const k = e.key;
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) Editor.redo();
        else Editor.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') {
        e.preventDefault();
        Editor.redo();
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      if (k === ' ') {
        e.preventDefault();
        this.simTalk = true;
        return;
      }
      if (k === 'b' || k === 'B') {
        this.animator.blink();
        Storage.live({ type: 'blink' });
        return;
      }
      if (k === 'Tab') {
        e.preventDefault();
        this.setMode(this.mode === 'edit' ? 'live' : 'edit');
        return;
      }
      if (k === 'Escape') {
        this.select(null);
        return;
      }
      if (this.mode === 'edit' && k.startsWith('Arrow')) {
        e.preventDefault();
        const s = e.shiftKey ? 10 : 1;
        Editor.nudge(
          k === 'ArrowLeft' ? -s : k === 'ArrowRight' ? s : 0,
          k === 'ArrowUp' ? -s : k === 'ArrowDown' ? s : 0,
        );
      }
    });
    window.addEventListener('keyup', (e: KeyboardEvent) => {
      if (e.key === ' ') this.simTalk = false;
    });
    window.addEventListener('blur', () => {
      this.simTalk = false;
    });
  },

  /* ---------------- main loop ---------------- */
  frame(now: number): void {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const t = now / 1000;
    const p = this.project;

    const ownMic = AudioEngine.running && !AudioEngine.suspended;
    const micLevel = AudioEngine.read(dt, p.mic.sensitivity);
    const remoteFresh = now - this.remote.t < 400;
    let level = 0;
    if (this.simTalk) level = this.simLevel(t);
    else if (this.stageMode && remoteFresh) level = this.remote.v;
    else if (ownMic) level = micLevel;
    this.level = level;

    if (!this.stageMode && (ownMic || this.simTalk)) {
      Storage.live({ type: 'level', v: level });
    }
    if (this.stageMode) {
      const cts = $('clickToStart');
      if (cts) cts.hidden = ownMic || remoteFresh || this.inOBS;
    }

    const anim = this.animator.update(dt, level, p.motion, p.mic);
    this.lastAnim = anim;

    const editing = !this.stageMode && this.mode === 'edit';
    const R = this.renderer;
    R.resize();
    const pose = R.computePose(p, editing ? null : anim.deltas);
    this.lastPose = pose;
    R.clear(p, editing);
    const switching = Transition.active;
    const onionPart =
      editing && p.stage.onion && this.selected && this.selected !== 'root' ? this.selected : null;
    R.drawRig(p, pose, editing ? this.previewStates : anim.states, {
      dimPlaceholders: editing,
      onionPart,
      fx: switching ? (id, time) => Transition.fx(id, time) : null,
    });
    if (editing && !switching) Editor.drawOverlay(pose);
    if (!this.stageMode) this.updateMeter(anim);

    requestAnimationFrame((tt) => this.frame(tt));
  },
};

export type AppController = typeof App;

// Expose PT namespace for debugging/inspecting if desired
if (typeof window !== 'undefined') {
  (window as unknown as { PT: unknown }).PT = {
    App,
    Assets,
    Audio: AudioEngine,
    Avatars,
    Editor,
    Panels,
    Renderer,
    SheetEditor,
    Storage,
    Transition,
  };
  window.addEventListener('DOMContentLoaded', () => {
    void App.init().catch((e) => {
      console.error(e);
      const msg = e instanceof Error ? e.message : String(e);
      toast('Startup error: ' + msg, 'error', 10000);
    });
  });
}
