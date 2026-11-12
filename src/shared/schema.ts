/* Validation schemas, hotkey accelerator verification, and v1 <-> v2 content-addressed format converters. */
import { deepClone } from './math.ts';
import { normalizeProject } from './defs.ts';
import type { AvatarLook, HotkeyBinding, PartsMap, Project, ProjectV2Bundle, SpriteSheet } from './types.ts';

const MODIFIERS = new Set([
  'Ctrl',
  'Control',
  'Alt',
  'Shift',
  'Super',
  'Cmd',
  'Command',
  'CommandOrControl',
  'CmdOrCtrl',
  'Option',
  'Meta',
]);
const SOLO_KEY = /^(F([1-9]|1\d|2[0-4])|num(\d|add|sub|mult|div|dec))$/;
const KEY =
  /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|num(\d|add|sub|mult|div|dec)|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Plus|[-=[\];',./\\`])$/;

export function validBinding(b: unknown): b is HotkeyBinding {
  if (!b || typeof b !== 'object') return false;
  const rec = b as Record<string, unknown>;
  if (typeof rec['accelerator'] !== 'string' || typeof rec['action'] !== 'string') return false;
  const accelerator = rec['accelerator'];
  const action = rec['action'];
  if (accelerator.length > 64 || !/^(next|random|avatar:[\w-]{1,40})$/.test(action)) return false;
  const parts = accelerator.split('+');
  const key = parts.pop();
  const mods = parts;
  if (!key || !KEY.test(key) || !mods.every((m) => MODIFIERS.has(m)) || new Set(mods).size !== mods.length) {
    return false;
  }
  return mods.length > 0 || SOLO_KEY.test(key);
}

export function isAssetRef(ref: string): boolean {
  return /^asset:[a-f0-9]{64}$/i.test(ref);
}

export function extractAssetHash(ref: string): string | null {
  const m = /^(?:asset:|\/?api\/assets\/)([a-f0-9]{64})$/i.exec(ref);
  return m?.[1] ? m[1].toLowerCase() : null;
}

/**
 * Pure FNV-1a / SHA-like or WebCrypto SHA-256 helper.
 * Uses WebCrypto `crypto.subtle.digest('SHA-256', ...)` which is available in both
 * modern browsers/WebView2 and Node.js 24/25 (`globalThis.crypto.subtle`).
 */
export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes: Uint8Array<ArrayBuffer> =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += (arr[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

async function replaceLookImages(
  parts: PartsMap,
  sheets: SpriteSheet[],
  mapRef: (ref: string) => Promise<string>,
): Promise<void> {
  for (const part of Object.values(parts)) {
    for (const [st, ref] of Object.entries(part.images)) {
      if (ref) part.images[st] = await mapRef(ref);
    }
  }
  for (const sheet of sheets) {
    if (sheet.url) sheet.url = await mapRef(sheet.url);
  }
}

/**
 * Converts a project (with inline `data:` URLs and/or `asset:<hash>` refs) into a
 * deduplicated v2 `.easytuber` bundle (`ProjectV2Bundle`).
 * `resolveAsset` is called if the project already references `asset:<hash>` that isn't inline.
 */
export async function packV2Bundle(
  project: Project,
  resolveAsset?: (hash: string) => Promise<string | null>,
): Promise<ProjectV2Bundle> {
  const cloned = deepClone(project);
  const assets: Record<string, string> = {};

  const mapRef = async (ref: string): Promise<string> => {
    const existingHash = extractAssetHash(ref);
    if (existingHash) {
      if (!assets[existingHash] && resolveAsset) {
        const dataUrl = await resolveAsset(existingHash);
        if (dataUrl) assets[existingHash] = dataUrl;
      }
      return `asset:${existingHash}`;
    }
    if (ref.startsWith('data:')) {
      const hash = await sha256Hex(ref);
      assets[hash] = ref;
      return `asset:${hash}`;
    }
    return ref;
  };

  await replaceLookImages(cloned.parts, cloned.sheets, mapRef);
  for (const av of cloned.avatars) {
    if (av.look) {
      const look = av.look as AvatarLook;
      if (look.parts && look.sheets) {
        await replaceLookImages(look.parts, look.sheets, mapRef);
      }
    }
  }

  const savedAt = cloned.savedAt ?? Date.now();
  cloned.version = 2;
  cloned.savedAt = savedAt;

  return {
    format: 'easytuber-v2',
    version: 2,
    savedAt,
    project: cloned,
    assets,
  };
}

/**
 * Converts a project or `ProjectV2Bundle` into a 100% backward-compatible v1 `Project`
 * where all `asset:<hash>` references are inlined back as `data:` URLs.
 */
export async function toLegacyV1Project(
  input: Project | ProjectV2Bundle,
  resolveAsset?: (hash: string) => Promise<string | null>,
): Promise<Project> {
  const isBundle = (input as ProjectV2Bundle).format === 'easytuber-v2';
  const bundleAssets = isBundle ? (input as ProjectV2Bundle).assets || {} : {};
  const project = deepClone(isBundle ? (input as ProjectV2Bundle).project : (input as Project));

  const mapRef = async (ref: string): Promise<string> => {
    const hash = extractAssetHash(ref);
    if (!hash) return ref;
    if (bundleAssets[hash]) return bundleAssets[hash];
    if (resolveAsset) {
      const resolved = await resolveAsset(hash);
      if (resolved) return resolved;
    }
    return ref;
  };

  await replaceLookImages(project.parts, project.sheets, mapRef);
  for (const av of project.avatars) {
    if (av.look) {
      const look = av.look as AvatarLook;
      if (look.parts && look.sheets) {
        await replaceLookImages(look.parts, look.sheets, mapRef);
      }
    }
  }
  project.version = 1;
  return normalizeProject(project);
}

/**
 * Parses any imported `.easytuber` (v2) or `.easytuber.json` / `.pngtuber.json` (v1) file payload.
 * Returns normalized Project and any embedded v2 assets table.
 */
export function parseProjectPayload(raw: unknown): { project: Project; assets: Record<string, string> } {
  if (raw && typeof raw === 'object' && (raw as Record<string, unknown>)['format'] === 'easytuber-v2') {
    const bundle = raw as ProjectV2Bundle;
    const assets: Record<string, string> = {};
    if (bundle.assets && typeof bundle.assets === 'object') {
      for (const [k, v] of Object.entries(bundle.assets)) {
        if (/^[a-f0-9]{64}$/i.test(k) && typeof v === 'string' && v.startsWith('data:')) {
          assets[k.toLowerCase()] = v;
        }
      }
    }
    const project = normalizeProject(bundle.project);
    return { project, assets };
  }
  if (!raw || typeof raw !== 'object' || !(raw as Record<string, unknown>)['parts']) {
    throw new Error('not an EASY-TUBER project');
  }
  return { project: normalizeProject(raw), assets: {} };
}
