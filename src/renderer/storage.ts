/* Persistence, Content-Addressed v2 Asset Sync, Tauri v2 IPC Bridge, and OBS Stage Messaging. */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { packV2Bundle, parseProjectPayload, toLegacyV1Project } from '../shared/schema.ts';
import type {
  HotkeyAction,
  HotkeyBinding,
  HotkeyRegistrationResult,
  LiveMessage,
  Project,
  ProjectV2Bundle,
} from '../shared/types.ts';
import { Assets } from './assets.ts';
import { toast } from './dom.ts';

const DB = 'easy-tuber';
const STORE = 'kv';
const ASSET_STORE = 'assets';
const KEY = 'project';

let dbp: Promise<IDBDatabase> | null = null;

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function openDB(name: string): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const req = indexedDB.open(name, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
      if (!d.objectStoreNames.contains(ASSET_STORE)) d.createObjectStore(ASSET_STORE);
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error ?? new Error('IndexedDB open error'));
  });
}

function db(): Promise<IDBDatabase> {
  return dbp ?? (dbp = openDB(DB));
}

async function loadLegacy(): Promise<Project | null> {
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases();
      if (!dbs.some((d) => d.name === 'pngtuber-rig')) return null;
    }
    const d = await new Promise<IDBDatabase>((res, rej) => {
      const req = indexedDB.open('pngtuber-rig', 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    return await new Promise<Project | null>((res) => {
      const r = d.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      r.onsuccess = () => {
        res((r.result as Project) || null);
        d.close();
      };
      r.onerror = () => {
        res(null);
        d.close();
      };
    });
  } catch {
    return null;
  }
}

async function tx<T>(storeName: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(storeName, mode);
    const r = fn(t.objectStore(storeName));
    t.oncomplete = () => res(r.result);
    t.onerror = () => rej(t.error ?? new Error('IndexedDB transaction failed'));
  });
}

async function fetchTimeout(url: string, opts: RequestInit = {}, ms = 1500): Promise<Response> {
  const ctl = new AbortController();
  const id = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctl.signal });
  } finally {
    clearTimeout(id);
  }
}

let channel: BroadcastChannel | null = null;
try {
  channel = new BroadcastChannel('easy-tuber');
} catch {
  /* unsupported */
}

export const Storage = {
  server: false,
  apiBase: '',
  _putBusy: false,
  _putNext: null as string | null,
  _putWarned: false,
  _liveLast: 0,
  _lastLevelSent: -1,
  _es: null as EventSource | null,
  _uploadedHashes: new Set<string>(),

  async init(): Promise<void> {
    // Wire up Assets external resolver (checks IndexedDB asset store, then HTTP /api/assets/<hash>)
    Assets.externalResolver = (hash: string) => this.resolveAsset(hash);

    if (isTauri()) {
      try {
        const port = await invoke<number>('get_obs_port');
        if (port) this.apiBase = `http://127.0.0.1:${port}/`;
      } catch {
        /* fallback to relative URL */
      }
    }

    if (location.protocol === 'file:') return;
    try {
      const r = await fetchTimeout(`${this.apiBase}api/ping`);
      if (r.ok) {
        const data = (await r.json()) as { ok?: boolean };
        this.server = data.ok === true;
      }
    } catch {
      this.server = false;
    }
  },

  async resolveAsset(hash: string): Promise<string | null> {
    try {
      const local = await tx<string | undefined>(ASSET_STORE, 'readonly', (s) => s.get(hash));
      if (local) return local;
    } catch {
      /* ignore */
    }
    if (this.server) {
      try {
        const r = await fetchTimeout(`${this.apiBase}api/assets/${hash}`, {}, 5000);
        if (r.ok) {
          const dataUrl = await r.text();
          if (dataUrl.startsWith('data:')) {
            try {
              await tx(ASSET_STORE, 'readwrite', (s) => s.put(dataUrl, hash));
            } catch {
              /* ignore */
            }
            return dataUrl;
          }
        }
      } catch {
        /* ignore */
      }
    }
    return null;
  },

  async storeAssetsLocally(assets: Record<string, string>): Promise<void> {
    const entries = Object.entries(assets);
    if (!entries.length) return;
    for (const [hash, dataUrl] of entries) {
      Assets.blobCache.set(hash, dataUrl);
    }
    try {
      const d = await db();
      await new Promise<void>((res, rej) => {
        const t = d.transaction(ASSET_STORE, 'readwrite');
        const s = t.objectStore(ASSET_STORE);
        for (const [hash, dataUrl] of entries) {
          s.put(dataUrl, hash);
        }
        t.oncomplete = () => res();
        t.onerror = () => rej(t.error);
      });
    } catch {
      /* ignore */
    }
  },

  async loadServer(): Promise<Project | null> {
    if (!this.server) return null;
    try {
      const r = await fetchTimeout(`${this.apiBase}api/project`, {}, 10000);
      if (!r.ok) return null;
      const raw: unknown = await r.json();
      const { project, assets } = parseProjectPayload(raw);
      await this.storeAssetsLocally(assets);
      return project;
    } catch (e) {
      console.warn(e);
      return null;
    }
  },

  async loadLocal(): Promise<Project | null> {
    try {
      const raw = (await tx<unknown>(STORE, 'readonly', (s) => s.get(KEY))) ?? (await loadLegacy());
      if (!raw) return null;
      const { project, assets } = parseProjectPayload(raw);
      await this.storeAssetsLocally(assets);
      return project;
    } catch (e) {
      console.warn(e);
      return null;
    }
  },

  async load(): Promise<{ project: Project | null; pushToServer: boolean }> {
    const [srv, loc] = await Promise.all([this.loadServer(), this.loadLocal()]);
    const at = (p: Project | null): number => (p && p.savedAt) || 0;
    if (srv && (!loc || at(srv) >= at(loc))) return { project: srv, pushToServer: false };
    return { project: loc, pushToServer: !!(loc && this.server) };
  },

  async save(project: Project): Promise<void> {
    project.savedAt = Date.now();
    // Convert to fast v2 content-addressed bundle so images are stored once by SHA-256 hash
    const bundle = await packV2Bundle(project, (h) => Assets.resolveDataUrl(`asset:${h}`).catch(() => null));
    await this.storeAssetsLocally(bundle.assets);

    try {
      // Save lightweight v2 manifest in KV store (assets are already in ASSET_STORE)
      const lightManifest: ProjectV2Bundle = {
        ...bundle,
        assets: {},
      };
      await tx(STORE, 'readwrite', (s) => s.put(lightManifest, KEY));
    } catch (e) {
      console.warn(e);
      if (!this.server) {
        const msg = e instanceof Error ? e.message : String(e);
        toast('Could not save to browser storage: ' + msg, 'error');
      }
    }
    this.post({ type: 'project-saved' });
    if (this.server) {
      // Only include assets that haven't been uploaded to the server in this session yet
      const unuploadedAssets: Record<string, string> = {};
      for (const [hash, dataUrl] of Object.entries(bundle.assets)) {
        if (!this._uploadedHashes.has(hash)) {
          unuploadedAssets[hash] = dataUrl;
        }
      }
      const payload: ProjectV2Bundle = {
        ...bundle,
        assets: unuploadedAssets,
      };
      void this.putServer(JSON.stringify(payload), Object.keys(unuploadedAssets));
    }
  },

  async putServer(body: string, uploadedHashes: string[] = []): Promise<void> {
    if (this._putBusy) {
      this._putNext = body;
      return;
    }
    this._putBusy = true;
    try {
      const r = await fetch(`${this.apiBase}api/project`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      if (!r.ok) throw new Error('server said ' + r.status);
      for (const h of uploadedHashes) this._uploadedHashes.add(h);
      this._putWarned = false;
    } catch (e) {
      console.warn(e);
      if (!this._putWarned) {
        this._putWarned = true;
        toast('Could not save the avatar file for OBS. Try restarting EASY-TUBER.', 'error', 7000);
      }
    }
    this._putBusy = false;
    if (this._putNext) {
      const next = this._putNext;
      this._putNext = null;
      void this.putServer(next);
    }
  },

  /** Builds a full self-contained v2 `.easytuber` bundle string for fast saving/sharing. */
  async exportV2(project: Project): Promise<string> {
    const bundle = await packV2Bundle(project, (h) => Assets.resolveDataUrl(`asset:${h}`).catch(() => null));
    return JSON.stringify(bundle);
  },

  /** Builds a 100% backward-compatible v1 `.easytuber.json` string with inline Base64 data URLs. */
  async exportLegacyV1(project: Project): Promise<string> {
    const v1 = await toLegacyV1Project(project, (h) => Assets.resolveDataUrl(`asset:${h}`).catch(() => null));
    return JSON.stringify(v1);
  },

  /** Parses any imported `.easytuber` (v2) or `.easytuber.json` (v1) JSON string and caches its assets. */
  async importProjectJson(text: string): Promise<Project> {
    const raw: unknown = JSON.parse(text);
    const { project, assets } = parseProjectPayload(raw);
    await this.storeAssetsLocally(assets);
    return project;
  },

  async clear(): Promise<void> {
    try {
      await tx(STORE, 'readwrite', (s) => s.delete(KEY));
      this.post({ type: 'project-saved' });
    } catch {
      /* ignore */
    }
  },

  post(msg: LiveMessage): void {
    if (channel) {
      try {
        channel.postMessage(msg);
      } catch {
        /* ignore */
      }
    }
  },

  live(msg: LiveMessage): void {
    if (msg.type === 'level') {
      const now = performance.now();
      if (now - this._liveLast < 33) return;
      // P2 optimization: skip sending redundant HTTP/IPC messages when level hasn't changed meaningfully
      if (Math.abs(msg.v - this._lastLevelSent) < 0.004 && !(msg.v === 0 && this._lastLevelSent !== 0)) {
        return;
      }
      this._liveLast = now;
      this._lastLevelSent = msg.v;
    }
    this.post(msg);
    if (isTauri()) {
      void invoke('live_update', { payload: msg }).catch(() => {});
      return;
    }
    if (!this.server) return;
    void fetch(`${this.apiBase}api/live`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
      keepalive: true,
    }).catch(() => {});
  },

  events(): EventSource | null {
    if (!this._es && this.server && typeof window.EventSource === 'function') {
      this._es = new EventSource(`${this.apiBase}api/events`);
    }
    return this._es;
  },

  async openStageWindow(): Promise<void> {
    if (isTauri()) {
      try {
        await invoke('open_stage_window');
        return;
      } catch (e) {
        console.warn(e);
      }
    }
    const base = location.href.split('?')[0]?.split('#')[0] ?? location.href;
    window.open(`${base}?stage=1`, 'easytuber-stage', 'width=640,height=720');
  },

  async setHotkeys(bindings: HotkeyBinding[]): Promise<HotkeyRegistrationResult[] | null> {
    if (isTauri()) {
      try {
        return await invoke<HotkeyRegistrationResult[]>('set_hotkeys', { bindings });
      } catch {
        /* fall through to HTTP server if Tauri command not registered */
      }
    }
    if (!this.server) return null;
    try {
      const r = await fetch(`${this.apiBase}api/hotkeys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bindings }),
      });
      if (!r.ok) return null;
      const data = (await r.json()) as { results?: HotkeyRegistrationResult[] };
      return data.results ?? null;
    } catch {
      return null;
    }
  },

  onHotkey(fn: (action: HotkeyAction) => void): void {
    if (isTauri()) {
      void listen<{ action: HotkeyAction }>('hotkey', (event) => {
        if (event.payload?.action) fn(event.payload.action);
      });
    }
    const es = this.events();
    if (es) {
      es.addEventListener('hotkey', (e: MessageEvent<string>) => {
        try {
          const parsed = JSON.parse(e.data) as { action?: HotkeyAction };
          if (parsed.action) fn(parsed.action);
        } catch {
          /* ignore */
        }
      });
    }
  },

  onMessage(fn: (msg: LiveMessage) => void): void {
    if (channel) {
      channel.addEventListener('message', (e: MessageEvent<LiveMessage>) => fn(e.data));
    }
    const es = this.events();
    if (!es) return;
    let first = true;
    es.addEventListener('hello', () => {
      if (!first) fn({ type: 'project-saved' });
      first = false;
    });
    es.addEventListener('project', () => fn({ type: 'project-saved' }));
    es.addEventListener('live', (e: MessageEvent<string>) => {
      try {
        fn(JSON.parse(e.data) as LiveMessage);
      } catch {
        /* ignore */
      }
    });
  },
};
