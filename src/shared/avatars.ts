/* Pure avatar layouts, hotkey accelerator parsing, and random-mix logic (shared with tests & renderer). */
import { deepClone } from './math.ts';
import { defaultProject, LOOK_KEYS, normalizeProject } from './defs.ts';
import type { AvatarLook, PartId, Project } from './types.ts';

export const RANDOM = 'random' as const;

export const MIX_GROUPS: readonly (readonly PartId[])[] = [
  ['torso'],
  ['neck'],
  ['face'],
  ['eyes'],
  ['mouth'],
  ['hairFront'],
  ['hairBack'],
  ['armLUpper', 'armLLower'],
  ['armRUpper', 'armRLower'],
];

export function uidAvatar(): string {
  return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function hasArt(look: AvatarLook | Project | null | undefined, id: PartId): boolean {
  if (!look || !look.parts || !look.parts[id]) return false;
  return Object.values(look.parts[id].images || {}).some(Boolean);
}

const CODE_KEYS: Readonly<Record<string, string>> = {
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Space: 'Space',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Insert: 'Insert',
  Delete: 'Delete',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Backquote: '`',
};

const SOLO_OK = /^(F([1-9]|1\d|2[0-4])|num(\d|add|sub|mult|div|dec))$/;

export interface KeyEventLike {
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
  key?: string;
  code?: string;
}

export function keyFromEvent(e: KeyEventLike): string | null {
  const c = e.code || '';
  if (/^Key[A-Z]$/.test(c)) return c.slice(3);
  if (/^Digit\d$/.test(c)) return c.slice(5);
  if (/^Numpad\d$/.test(c)) return 'num' + c.slice(6);
  if (/^F([1-9]|1\d|2[0-4])$/.test(c)) return c;
  return CODE_KEYS[c] ?? null;
}

export type AcceleratorParseResult = { accelerator: string; error?: undefined } | { error: string; accelerator?: undefined } | null;

export function acceleratorFromEvent(
  e: KeyEventLike,
  isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform),
): AcceleratorParseResult {
  const key = keyFromEvent(e);
  if (!key) {
    return /^(Control|Shift|Alt|Meta|AltGraph|OS)$/.test(e.key || '')
      ? null
      : { error: "That key can't be used as a hotkey." };
  }
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push(isMac ? 'Cmd' : 'Super');
  if (!mods.length && !SOLO_OK.test(key)) {
    return {
      error:
        'Add Ctrl, Alt or Shift, so the key still works in your other programs. F-keys and numpad keys can be used on their own.',
    };
  }
  return { accelerator: [...mods, key].join('+') };
}

const NUM_LABELS: Readonly<Record<string, string>> = {
  add: '+',
  sub: '−',
  mult: '×',
  div: '÷',
  dec: '.',
};

export function prettyKey(acc: string): string {
  if (!acc) return '';
  return acc
    .replace(/num(\w+)/, (_, k: string) => 'Num ' + (NUM_LABELS[k] ?? k))
    .split('+')
    .join(' + ');
}

export function takeLook(project: Project): AvatarLook {
  return {
    parts: project.parts,
    order: project.order,
    root: project.root,
    sheets: project.sheets,
  };
}

export function putLook(project: Project, look: Partial<AvatarLook> | null | undefined): void {
  const n = normalizeProject({ ...(look ?? {}) });
  for (const k of LOOK_KEYS) {
    (project as unknown as Record<string, unknown>)[k] = n[k];
  }
}

export function blankLook(): AvatarLook {
  return takeLook(defaultProject());
}

export function mix(
  looks: readonly AvatarLook[],
  rng: () => number = Math.random,
  base: AvatarLook = looks[0] ?? blankLook(),
): { look: AvatarLook; picks: number[] } {
  const look: AvatarLook = {
    parts: {} as AvatarLook['parts'],
    order: deepClone(base.order),
    root: deepClone(base.root),
    sheets: [],
  };
  const picks: number[] = [];
  for (const group of MIX_GROUPS) {
    const firstPart = group[0];
    const withArt = firstPart ? looks.filter((l) => hasArt(l, firstPart)) : [];
    const pool = withArt.length ? withArt : looks;
    const src = pool[Math.floor(rng() * pool.length) % pool.length] ?? base;
    picks.push(looks.indexOf(src));
    for (const id of group) {
      look.parts[id] = deepClone(src.parts[id]);
    }
  }
  return { look, picks };
}
