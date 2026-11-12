/* Avatar layouts controller (editor window): switching, global hotkeys, random mix, and file imports. */
import {
  acceleratorFromEvent,
  blankLook,
  hasArt,
  mix,
  MIX_GROUPS,
  prettyKey,
  putLook,
  RANDOM,
  takeLook,
  uidAvatar,
} from '../shared/avatars.ts';
import { deepClone } from '../shared/math.ts';
import type {
  AvatarEntry,
  AvatarLook,
  HotkeyAction,
  HotkeyBinding,
  HotkeyRegistrationResult,
  Project,
} from '../shared/types.ts';
import type { AppController } from './app.ts';
import { Assets } from './assets.ts';
import { toast } from './dom.ts';
import { Panels } from './panels.ts';
import { Storage } from './storage.ts';
import { Transition } from './transition.ts';

export const Avatars = {
  RANDOM,
  MIX_GROUPS,
  acceleratorFromEvent,
  prettyKey,
  takeLook,
  putLook,
  blankLook,
  mix,
  hasArt,
  appRef: null as AppController | null,
  status: {} as Record<string, boolean>,
  supported: false,
  busy: false,
  queued: null as string | null,
  lastPicks: null as number[] | null,

  get app(): AppController {
    if (!this.appRef) throw new Error('Avatars.app accessed before init');
    return this.appRef;
  },

  get project(): Project {
    return this.app.project;
  },

  list(): AvatarEntry[] {
    return this.project.avatars;
  },

  active(): AvatarEntry | null {
    return this.project.avatars.find((a) => a.id === this.project.activeAvatar) ?? null;
  },

  activeName(): string {
    const a = this.active();
    return a ? a.name : 'Random mix';
  },

  looks(): AvatarLook[] {
    return this.list().map((a) =>
      a.look ? a.look : a.id === this.project.activeAvatar ? takeLook(this.project) : blankLook(),
    );
  },

  /* ---- global hotkeys ---- */
  bindings(): HotkeyBinding[] {
    const p = this.project;
    const out: HotkeyBinding[] = [];
    for (const a of p.avatars) {
      if (a.hotkey) out.push({ accelerator: a.hotkey, action: `avatar:${a.id}` });
    }
    if (p.hotkeys.next) out.push({ accelerator: p.hotkeys.next, action: 'next' });
    if (p.hotkeys.random) out.push({ accelerator: p.hotkeys.random, action: 'random' });
    return out;
  },

  async register(bindings?: HotkeyBinding[]): Promise<HotkeyRegistrationResult[] | null> {
    const res = await Storage.setHotkeys(bindings ?? this.bindings());
    this.supported = !!res;
    this.status = {};
    if (res) {
      for (const r of res) this.status[r.accelerator] = r.ok;
    }
    Panels.renderAvatars();
    return res;
  },

  pause(): Promise<HotkeyRegistrationResult[] | null> {
    return Storage.setHotkeys([]);
  },

  keyInUse(acc: string, except: AvatarEntry | 'next' | 'random'): boolean {
    const p = this.project;
    if (p.avatars.some((a) => a.hotkey === acc && a !== except)) return true;
    return (['next', 'random'] as const).some((k) => k !== except && p.hotkeys[k] === acc);
  },

  handle(action: HotkeyAction | string): void {
    if (action === 'next' || action === RANDOM) {
      void this.switchTo(action);
      return;
    }
    if (action.startsWith('avatar:')) {
      void this.switchTo(action.slice(7));
    }
  },

  /* ---- switching ---- */
  async switchTo(
    target: string,
    opts: { animate?: boolean; showToast?: boolean } = {},
  ): Promise<void> {
    const animate = opts.animate ?? this.project.switchFx;
    const showToast = opts.showToast ?? true;
    if (this.busy) {
      this.queued = target;
      return;
    }
    const p = this.project;
    let id = target;
    if (target === 'next') {
      const list = p.avatars;
      const i = list.findIndex((a) => a.id === p.activeAvatar);
      if (list.length < 2 && i >= 0) return;
      const nextEntry = list[(i + 1) % list.length];
      if (!nextEntry) return;
      id = nextEntry.id;
    }
    if (id !== RANDOM) {
      if (!p.avatars.some((a) => a.id === id)) return;
      if (id === p.activeAvatar) return;
    } else if (p.avatars.length < 2) {
      if (showToast) {
        toast('Add a second avatar to mix them. Random mix takes each part from a different avatar.', 'warn', 6000);
      }
      return;
    }

    this.busy = true;
    try {
      if (animate) {
        Transition.out();
        Storage.live({ type: 'switch-out' });
        await new Promise((r) => setTimeout(r, Transition.OUT_MS));
      }
      let look: AvatarLook = blankLook();
      if (id === RANDOM) {
        const avatarLooks = this.looks();
        const base = this.active() ? takeLook(p) : (avatarLooks[0] ?? blankLook());
        const same = (a: number[], b: number[] | null): boolean => !!b && a.join() === b.join();
        let m = mix(avatarLooks, Math.random, base);
        for (let tries = 0; tries < 8; tries++) {
          m = mix(avatarLooks, Math.random, base);
          const whole = m.picks.every((x) => x === m.picks[0]);
          if (!same(m.picks, this.lastPicks) && !whole) break;
        }
        look = m.look;
        this.lastPicks = m.picks;
      }
      const cur = this.active();
      if (cur) cur.look = takeLook(p);
      if (id !== RANDOM) {
        const next = p.avatars.find((a) => a.id === id);
        if (next) {
          look = next.look ?? blankLook();
          next.look = null;
        }
      }
      putLook(p, look);
      p.activeAvatar = id;
      await Assets.loadProject(p);
      this.app.afterLookChange();
      void Storage.save(p);
      if (animate) Transition.in();
      if (showToast) toast((id === RANDOM ? '🎲 ' : '') + this.activeName());
    } finally {
      this.busy = false;
    }
    if (this.queued) {
      const q = this.queued;
      this.queued = null;
      void this.switchTo(q);
    }
  },

  /* ---- managing the list ---- */
  add(name: string | null, look: AvatarLook | null): AvatarEntry {
    const p = this.project;
    const a: AvatarEntry = {
      id: uidAvatar(),
      name: (name || `Avatar ${p.avatars.length + 1}`).slice(0, 60),
      hotkey: '',
      look,
    };
    p.avatars.push(a);
    return a;
  },

  async addBlank(): Promise<void> {
    const a = this.add(null, blankLook());
    await this.switchTo(a.id, { showToast: false });
  },

  async duplicate(): Promise<void> {
    const cur = this.active();
    const a = this.add(`${cur ? cur.name : 'Random mix'} copy`, deepClone(takeLook(this.project)));
    await this.switchTo(a.id, { showToast: false });
  },

  keepMix(): void {
    const p = this.project;
    if (p.activeAvatar !== RANDOM) return;
    const a = this.add(`Mix ${p.avatars.length + 1}`, null);
    p.activeAvatar = a.id;
    this.app.changed({ settings: true });
    Panels.renderAvatars();
    toast(`Saved the mix as "${a.name}".`);
  },

  async remove(a: AvatarEntry): Promise<void> {
    const p = this.project;
    if (p.avatars.length < 2) return;
    if (this.busy) {
      toast('Wait for the avatar switch to finish, then delete.', 'warn');
      return;
    }
    if (a.id === p.activeAvatar) {
      const replacement = p.avatars.find((x) => x !== a);
      if (replacement) {
        await this.switchTo(replacement.id, { animate: false, showToast: false });
      }
    }
    p.avatars = p.avatars.filter((x) => x !== a);
    this.app.changed({ settings: true });
    await this.register();
  },

  rename(a: AvatarEntry, name: string): void {
    a.name = (name || '').trim().slice(0, 60) || a.name;
    this.app.changed({ settings: true });
  },

  async setHotkey(a: AvatarEntry | 'next' | 'random', acc: string): Promise<void> {
    if (a === 'next' || a === 'random') this.project.hotkeys[a] = acc;
    else a.hotkey = acc;
    this.app.changed({ settings: true });
    await this.register();
  },

  async importFile(file: File): Promise<void> {
    const data = await Storage.importProjectJson(await file.text());
    let n = 0;
    for (const a of data.avatars) {
      this.add(a.name, a.id === data.activeAvatar ? takeLook(data) : (a.look ?? blankLook()));
      n++;
    }
    if (data.activeAvatar === RANDOM) {
      this.add('Imported mix', takeLook(data));
      n++;
    }
    this.app.changed({ settings: true });
    Panels.renderAvatars();
    toast(`Added ${n} avatar${n === 1 ? '' : 's'} from ${file.name}.`);
  },
};
