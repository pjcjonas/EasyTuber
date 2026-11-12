/* Runtime image cache: decoded images, alpha masks (for click hit-testing), content bounding boxes,
   and v2 content-addressed asset resolution (`asset:<sha256>`). */
import { PART } from '../shared/defs.ts';
import { extractAssetHash, sha256Hex } from '../shared/schema.ts';
import type { PartId, PartState, Project } from '../shared/types.ts';
import { loadImage, readFileAsDataURL } from './dom.ts';
import { makePlaceholders } from './placeholder.ts';

const MAX_DIM = 2048; // uploads larger than this are downscaled
const MASK_DIM = 256; // resolution of the alpha mask used for hit testing / bbox

export interface AlphaMask {
  w: number;
  h: number;
  sx: number;
  sy: number;
  alpha: Uint8Array;
}

export interface BBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AssetEntry {
  source: CanvasImageSource;
  w: number;
  h: number;
  isPlaceholder: boolean;
  mask: AlphaMask;
  bbox: BBox;
  url?: string;
}

export interface ResolvedAsset {
  entry: AssetEntry;
  squash: number;
  state: PartState;
}

function analyze(source: CanvasImageSource, w: number, h: number): { mask: AlphaMask; bbox: BBox } {
  const k = Math.min(1, MASK_DIM / Math.max(w, h));
  const mw = Math.max(1, Math.round(w * k));
  const mh = Math.max(1, Math.round(h * k));
  const c = document.createElement('canvas');
  c.width = mw;
  c.height = mh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D context unavailable');
  ctx.drawImage(source, 0, 0, mw, mh);
  const data = ctx.getImageData(0, 0, mw, mh).data;
  const alpha = new Uint8Array(mw * mh);
  let x0 = mw;
  let y0 = mh;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      const a = data[(y * mw + x) * 4 + 3] ?? 0;
      alpha[y * mw + x] = a;
      if (a > 12) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  const sx = w / mw;
  const sy = h / mh;
  const bbox: BBox =
    x1 < 0 ? { x: 0, y: 0, w, h } : { x: x0 * sx, y: y0 * sy, w: (x1 - x0 + 1) * sx, h: (y1 - y0 + 1) * sy };
  return { mask: { w: mw, h: mh, sx, sy, alpha }, bbox };
}

function makeEntry(source: CanvasImageSource, w: number, h: number, isPlaceholder = false): AssetEntry {
  return { source, w, h, isPlaceholder, ...analyze(source, w, h) };
}

export type AssetResolver = (hash: string) => Promise<string | null>;

export const Assets = {
  user: {} as Partial<Record<PartId, Partial<Record<string, AssetEntry>>>>,
  placeholders: {} as Partial<Record<PartId, Record<string, AssetEntry>>>,
  /** In-memory content-addressed cache: sha256 -> data URL */
  blobCache: new Map<string, string>(),
  externalResolver: null as AssetResolver | null,

  initPlaceholders(): void {
    const ph = makePlaceholders();
    for (const [id, states] of Object.entries(ph) as [PartId, Record<string, HTMLCanvasElement>][]) {
      const partPlaceholders: Record<string, AssetEntry> = {};
      for (const [st, cv] of Object.entries(states)) {
        partPlaceholders[st] = makeEntry(cv, cv.width, cv.height, true);
      }
      this.placeholders[id] = partPlaceholders;
    }
  },

  /** Registers an inline data URL in the content-addressed cache and returns its SHA-256 hash. */
  async registerDataUrl(dataUrl: string): Promise<string> {
    const hash = await sha256Hex(dataUrl);
    this.blobCache.set(hash, dataUrl);
    return hash;
  },

  /** Resolves either a `data:` URL or an `asset:<sha256>` reference to a loadable `data:` URL. */
  async resolveDataUrl(ref: string): Promise<string> {
    const hash = extractAssetHash(ref);
    if (!hash) return ref;
    const cached = this.blobCache.get(hash);
    if (cached) return cached;
    if (this.externalResolver) {
      const resolved = await this.externalResolver(hash);
      if (resolved) {
        this.blobCache.set(hash, resolved);
        return resolved;
      }
    }
    throw new Error(`Missing asset ${hash}`);
  },

  async fileToDataURL(file: File, maxDim = MAX_DIM): Promise<string> {
    let url = await readFileAsDataURL(file);
    const img = await loadImage(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (Math.max(w, h) > maxDim) {
      const k = maxDim / Math.max(w, h);
      const c = document.createElement('canvas');
      c.width = Math.round(w * k);
      c.height = Math.round(h * k);
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('2D context unavailable');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      url = c.toDataURL('image/png');
    }
    await this.registerDataUrl(url);
    return url;
  },

  async load(partId: PartId, state: string, refOrDataURL: string): Promise<AssetEntry> {
    const dataURL = await this.resolveDataUrl(refOrDataURL);
    if (dataURL.startsWith('data:')) {
      await this.registerDataUrl(dataURL);
    }
    const img = await loadImage(dataURL);
    const entry = makeEntry(img, img.naturalWidth, img.naturalHeight);
    entry.url = refOrDataURL;
    const bucket = this.user[partId] ?? (this.user[partId] = {});
    bucket[state] = entry;
    return entry;
  },

  thumb(entry: AssetEntry, size = 96): HTMLCanvasElement {
    const bb = entry.bbox;
    const pad = Math.max(bb.w, bb.h) * 0.06;
    const sw = bb.w + pad * 2;
    const sh = bb.h + pad * 2;
    const k = size / Math.max(sw, sh);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * k));
    c.height = Math.max(1, Math.round(sh * k));
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(entry.source, bb.x - pad, bb.y - pad, sw, sh, 0, 0, c.width, c.height);
    }
    return c;
  },

  remove(partId: PartId, state: string): void {
    if (this.user[partId]) {
      delete this.user[partId][state];
    }
  },

  clearAll(): void {
    this.user = {};
  },

  async loadProject(project: Project): Promise<void> {
    const next: Partial<Record<PartId, Partial<Record<string, AssetEntry>>>> = {};
    const jobs: Promise<void>[] = [];
    for (const [id, part] of Object.entries(project.parts) as [PartId, Project['parts'][PartId]][]) {
      for (const [st, ref] of Object.entries(part.images || {})) {
        if (!ref) continue;
        const old = this.user[id]?.[st];
        if (old && old.url === ref) {
          const b = next[id] ?? (next[id] = {});
          b[st] = old;
          continue;
        }
        jobs.push(
          this.resolveDataUrl(ref)
            .then(async (dataUrl) => {
              if (dataUrl.startsWith('data:')) await this.registerDataUrl(dataUrl);
              const img = await loadImage(dataUrl);
              const e = makeEntry(img, img.naturalWidth, img.naturalHeight);
              e.url = ref;
              const b = next[id] ?? (next[id] = {});
              b[st] = e;
            })
            .catch(() => {
              delete part.images[st];
            }),
        );
      }
    }
    await Promise.all(jobs);
    this.user = next;
  },

  hasUser(partId: PartId): boolean {
    const u = this.user[partId];
    return !!u && Object.keys(u).length > 0;
  },

  primary(partId: PartId, usePlaceholder = true): AssetEntry | null {
    const def = PART[partId];
    const set = this.hasUser(partId) ? this.user[partId] : usePlaceholder ? this.placeholders[partId] : null;
    if (!set) return null;
    for (const st of def.states) {
      if (set[st]) return set[st] ?? null;
    }
    return null;
  },

  resolve(partId: PartId, want: string, usePlaceholder = true): ResolvedAsset | null {
    const user = this.hasUser(partId);
    const set = user ? this.user[partId] : usePlaceholder ? this.placeholders[partId] : null;
    if (!set) return null;
    const def = PART[partId];
    if (def.states.length === 1) {
      return set['main'] ? { entry: set['main'], squash: 1, state: 'main' } : null;
    }

    const chains: Record<string, Record<string, readonly PartState[]>> = {
      eyes: {
        open: ['open', 'half', 'closed'],
        half: ['half', 'closed', 'open'],
        closed: ['closed', 'half', 'open'],
      },
      mouth: {
        closed: ['closed', 'half', 'open'],
        half: ['half', 'open', 'closed'],
        open: ['open', 'half', 'closed'],
      },
    };
    const partChains = chains[partId];
    const chain = (partChains ? partChains[want] : undefined) ?? def.states;
    for (const st of chain) {
      const found = set[st];
      if (found) {
        let squash = 1;
        if (partId === 'eyes' && st === 'open' && want !== 'open') squash = want === 'closed' ? 0.1 : 0.5;
        if (partId === 'mouth' && st === 'closed' && want !== 'closed') squash = want === 'open' ? 2.2 : 1.6;
        return { entry: found, squash, state: st };
      }
    }
    return null;
  },
};
