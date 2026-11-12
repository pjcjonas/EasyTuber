/* Rig definition: body parts, hierarchy, default layout, default settings, filename routing. */
import type {
  ArmPartId,
  AvatarEntry,
  AvatarLook,
  FrameAdjustment,
  MicSettings,
  MotionSettings,
  PartConfig,
  PartDef,
  PartId,
  PartLayout,
  PartsMap,
  Project,
  RootTransform,
  RouteResult,
  SpriteBox,
  SpriteSheet,
  StageBgKind,
  StageSettings,
} from './types.ts';

export const STAGE_W = 1000;
export const STAGE_H = 1000;

export const PARTS: readonly PartDef[] = [
  {
    id: 'torso',
    label: 'Torso',
    group: 'Body',
    parent: null,
    pivot: 'bottom',
    states: ['main'],
    hint: 'Chest, shoulders and clothing. Breathes from the bottom up.',
  },
  {
    id: 'neck',
    label: 'Neck',
    group: 'Body',
    parent: 'torso',
    pivot: 'bottom',
    states: ['main'],
    hint: 'Sits behind the torso and face. Pivot = base of the neck.',
  },
  {
    id: 'face',
    label: 'Face',
    group: 'Head',
    parent: 'neck',
    pivot: 'bottom',
    states: ['main'],
    hint: 'Head / skin without eyes or mouth. Pivot = chin, where the head tilts from.',
  },
  {
    id: 'eyes',
    label: 'Eyes',
    group: 'Head',
    parent: 'face',
    pivot: 'center',
    states: ['open', 'half', 'closed'],
    stateLabels: { open: 'Open', half: 'Half', closed: 'Closed' },
    hint: 'Both eyes in one image. "Half" is optional and makes blinks smoother.',
  },
  {
    id: 'mouth',
    label: 'Mouth',
    group: 'Head',
    parent: 'face',
    pivot: 'center',
    states: ['closed', 'half', 'open'],
    stateLabels: { closed: 'Closed', half: 'Half', open: 'Open' },
    hint: 'Closed = quiet, Half = soft sounds, Open = talking loudly. Half is optional.',
  },
  {
    id: 'hairFront',
    label: 'Hair (front)',
    group: 'Head',
    parent: 'face',
    pivot: 'top',
    states: ['main'],
    hint: 'Bangs / fringe drawn over the face. Swings a little when the head moves.',
  },
  {
    id: 'hairBack',
    label: 'Hair (back)',
    group: 'Head',
    parent: 'face',
    pivot: 'top',
    states: ['main'],
    hint: 'Hair behind the head and body. Optional.',
  },
  {
    id: 'armLUpper',
    label: 'Upper arm',
    group: 'Left arm',
    parent: 'torso',
    pivot: 'shoulder',
    states: ['main'],
    side: 1,
    hint: 'Arm on the LEFT side of the screen. Pivot = shoulder.',
  },
  {
    id: 'armLLower',
    label: 'Forearm + hand',
    group: 'Left arm',
    parent: 'armLUpper',
    pivot: 'shoulder',
    states: ['main'],
    side: 1,
    hint: 'Pivot = elbow. Should overlap the bottom of the upper arm.',
  },
  {
    id: 'armRUpper',
    label: 'Upper arm',
    group: 'Right arm',
    parent: 'torso',
    pivot: 'shoulder',
    states: ['main'],
    side: -1,
    hint: 'Arm on the RIGHT side of the screen. Pivot = shoulder.',
  },
  {
    id: 'armRLower',
    label: 'Forearm + hand',
    group: 'Right arm',
    parent: 'armRUpper',
    pivot: 'shoulder',
    states: ['main'],
    side: -1,
    hint: 'Pivot = elbow. Should overlap the bottom of the upper arm.',
  },
] as const;

export const PART: Readonly<Record<PartId, PartDef>> = Object.fromEntries(
  PARTS.map((p) => [p.id, p]),
) as unknown as Readonly<Record<PartId, PartDef>>;

export function isPartId(v: unknown): v is PartId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(PART, v);
}

export const MIRROR: Readonly<Record<ArmPartId, ArmPartId>> = {
  armLUpper: 'armRUpper',
  armLLower: 'armRLower',
  armRUpper: 'armLUpper',
  armRLower: 'armLLower',
};

export const DEFAULT_ORDER: readonly PartId[] = [
  'hairBack',
  'neck',
  'torso',
  'armLUpper',
  'armLLower',
  'armRUpper',
  'armRLower',
  'face',
  'eyes',
  'mouth',
  'hairFront',
];

export const LAYOUT: Readonly<Record<PartId, PartLayout>> = {
  torso: { x: 500, y: 1000, rot: 0, w: 400, h: 330, px: 200, py: 326 },
  neck: { x: 500, y: 705, rot: 0, w: 76, h: 100, px: 38, py: 98 },
  face: { x: 500, y: 650, rot: 0, w: 290, h: 330, px: 145, py: 318 },
  eyes: { x: 500, y: 505, rot: 0, w: 210, h: 70, px: 105, py: 35 },
  mouth: { x: 500, y: 590, rot: 0, w: 90, h: 56, px: 45, py: 28 },
  hairFront: { x: 500, y: 302, rot: 0, w: 330, h: 200, px: 165, py: 12 },
  hairBack: { x: 500, y: 300, rot: 0, w: 360, h: 420, px: 180, py: 20 },
  armLUpper: { x: 340, y: 712, rot: 7, w: 78, h: 175, px: 39, py: 30 },
  armLLower: { x: 325, y: 831, rot: 3, w: 72, h: 170, px: 36, py: 26 },
  armRUpper: { x: 660, y: 712, rot: -7, w: 78, h: 175, px: 39, py: 30 },
  armRLower: { x: 675, y: 831, rot: -3, w: 72, h: 170, px: 36, py: 26 },
};

export const DEFAULT_MOTION: Readonly<MotionSettings> = {
  breathSpeed: 4.2,
  breathAmount: 1,
  idleSway: 1,
  blinkInterval: 4,
  doubleBlink: 0.15,
  headBob: 1,
  headTilt: 1,
  bodyBounce: 1,
  armSway: 1,
  gesture: 1,
  hairPhysics: 1,
};

export const DEFAULT_MIC: Readonly<MicSettings> = {
  deviceId: '',
  sensitivity: 50,
  talk: 0.32,
  open: 0.58,
  hold: 140,
};

export const DEFAULT_STAGE: Readonly<StageSettings> = {
  bg: 'transparent',
  color: '#20202a',
  placeholders: true,
  skeleton: true,
  moveChildren: true,
  onion: true,
};

export const BG_COLORS: Readonly<Record<string, string>> = {
  green: '#00ff00',
  blue: '#0000ff',
  magenta: '#ff00ff',
};

export const LOOK_KEYS = ['parts', 'order', 'root', 'sheets'] as const;

export function defaultPart(id: PartId): PartConfig {
  const L = LAYOUT[id];
  return {
    images: {},
    adj: {},
    x: L.x,
    y: L.y,
    rot: L.rot,
    scale: 1,
    px: L.px,
    py: L.py,
    flip: false,
    visible: true,
  };
}

export function defaultPartsMap(): PartsMap {
  return Object.fromEntries(PARTS.map((p) => [p.id, defaultPart(p.id)])) as unknown as PartsMap;
}

export function defaultProject(): Project {
  return {
    version: 1,
    name: 'My avatar',
    parts: defaultPartsMap(),
    order: DEFAULT_ORDER.slice(),
    root: { x: 0, y: 0, scale: 1 },
    sheets: [],
    motion: { ...DEFAULT_MOTION },
    mic: { ...DEFAULT_MIC },
    stage: { ...DEFAULT_STAGE },
    avatars: [{ id: 'a1', name: 'Avatar 1', hotkey: '', look: null }],
    activeAvatar: 'a1',
    hotkeys: { next: '', random: '' },
    switchFx: true,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isSafeImageRef(v: unknown): v is string {
  if (typeof v !== 'string' || !v) return false;
  // Allow data: URLs, asset:<sha256> content-addressed refs, or /api/assets/<sha256>
  return v.startsWith('data:') || /^asset:[a-f0-9]{64}$/i.test(v) || /^\/?api\/assets\/[a-f0-9]{64}$/i.test(v);
}

function numOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function normalizeParts(rawParts: unknown): PartsMap {
  const out = defaultPartsMap();
  const src = isRecord(rawParts) ? rawParts : {};
  for (const def of PARTS) {
    const d = out[def.id];
    const rawPart = src[def.id];
    const rp: Record<string, unknown> = isRecord(rawPart) ? rawPart : {};
    const rawImages = isRecord(rp['images']) ? rp['images'] : {};
    const images: Record<string, string> = {};
    for (const [k, url] of Object.entries(rawImages)) {
      if (isSafeImageRef(url)) images[k] = url;
    }
    const rawAdj = isRecord(rp['adj']) ? rp['adj'] : {};
    const adj: Record<string, FrameAdjustment> = {};
    for (const [k, a] of Object.entries(rawAdj)) {
      if (isRecord(a)) {
        adj[k] = {
          dx: numOr(a['dx'], 0),
          dy: numOr(a['dy'], 0),
          s: numOr(a['s'], 1),
        };
      }
    }
    out[def.id] = {
      images,
      adj,
      x: numOr(rp['x'], d.x),
      y: numOr(rp['y'], d.y),
      rot: numOr(rp['rot'], d.rot),
      scale: numOr(rp['scale'], d.scale),
      px: numOr(rp['px'], d.px),
      py: numOr(rp['py'], d.py),
      flip: boolOr(rp['flip'], d.flip),
      visible: boolOr(rp['visible'], d.visible),
    };
  }
  return out;
}

function normalizeOrder(rawOrder: unknown): PartId[] {
  const order: PartId[] = Array.isArray(rawOrder) ? rawOrder.filter(isPartId) : [];
  for (const id of DEFAULT_ORDER) {
    if (!order.includes(id)) order.push(id);
  }
  return order;
}

function normalizeRoot(rawRoot: unknown, fallback: RootTransform): RootTransform {
  const r = isRecord(rawRoot) ? rawRoot : {};
  return {
    x: numOr(r['x'], fallback.x),
    y: numOr(r['y'], fallback.y),
    scale: numOr(r['scale'], fallback.scale),
  };
}

function normalizeSheets(rawSheets: unknown): SpriteSheet[] {
  if (!Array.isArray(rawSheets)) return [];
  const out: SpriteSheet[] = [];
  for (const s of rawSheets) {
    if (!isRecord(s) || !isSafeImageRef(s['url']) || !Array.isArray(s['boxes'])) continue;
    const boxes: SpriteBox[] = [];
    for (const b of s['boxes']) {
      if (!isRecord(b)) continue;
      boxes.push({
        id: typeof b['id'] === 'string' && b['id'] ? b['id'] : 'b',
        part: isPartId(b['part']) ? b['part'] : null,
        state: (typeof b['state'] === 'string' ? b['state'] : null) as SpriteBox['state'],
        x: numOr(b['x'], 0),
        y: numOr(b['y'], 0),
        w: numOr(b['w'], 2),
        h: numOr(b['h'], 2),
      });
    }
    out.push({
      id: typeof s['id'] === 'string' && s['id'] ? s['id'] : 's',
      name: typeof s['name'] === 'string' && s['name'] ? s['name'] : 'Sprite sheet',
      url: s['url'],
      w: numOr(s['w'], 0),
      h: numOr(s['h'], 0),
      boxes,
    });
  }
  return out;
}

function normalizeLook(rawLook: unknown): AvatarLook | null {
  if (!isRecord(rawLook)) return null;
  const d = defaultProject();
  return {
    parts: normalizeParts(rawLook['parts']),
    order: normalizeOrder(rawLook['order']),
    root: normalizeRoot(rawLook['root'], d.root),
    sheets: normalizeSheets(rawLook['sheets']),
  };
}

/** Fill in anything missing and sanitize untrusted fields (older files / partial imports). */
export function normalizeProject(p: unknown): Project {
  const d = defaultProject();
  if (!isRecord(p)) return d;

  // Transparently unwrap if a v2 bundle object was passed directly to normalizeProject
  if (p['format'] === 'easytuber-v2' && isRecord(p['project'])) {
    return normalizeProject(p['project']);
  }

  const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

  const rawMotion = isRecord(p['motion']) ? p['motion'] : {};
  const motion: MotionSettings = {
    breathSpeed: numOr(rawMotion['breathSpeed'], d.motion.breathSpeed),
    breathAmount: numOr(rawMotion['breathAmount'], d.motion.breathAmount),
    idleSway: numOr(rawMotion['idleSway'], d.motion.idleSway),
    blinkInterval: numOr(rawMotion['blinkInterval'], d.motion.blinkInterval),
    doubleBlink: numOr(rawMotion['doubleBlink'], d.motion.doubleBlink),
    headBob: numOr(rawMotion['headBob'], d.motion.headBob),
    headTilt: numOr(rawMotion['headTilt'], d.motion.headTilt),
    bodyBounce: numOr(rawMotion['bodyBounce'], d.motion.bodyBounce),
    armSway: numOr(rawMotion['armSway'], d.motion.armSway),
    gesture: numOr(rawMotion['gesture'], d.motion.gesture),
    hairPhysics: numOr(rawMotion['hairPhysics'], d.motion.hairPhysics),
  };

  const rawMic = isRecord(p['mic']) ? p['mic'] : {};
  const mic: MicSettings = {
    deviceId: str(rawMic['deviceId'], 256),
    sensitivity: numOr(rawMic['sensitivity'], d.mic.sensitivity),
    talk: numOr(rawMic['talk'], d.mic.talk),
    open: numOr(rawMic['open'], d.mic.open),
    hold: numOr(rawMic['hold'], d.mic.hold),
  };

  const rawStage = isRecord(p['stage']) ? p['stage'] : {};
  const validBgs: readonly StageBgKind[] = ['transparent', 'green', 'blue', 'magenta', 'custom'];
  const bg = validBgs.includes(rawStage['bg'] as StageBgKind) ? (rawStage['bg'] as StageBgKind) : d.stage.bg;
  const stage: StageSettings = {
    bg,
    color: str(rawStage['color'], 32) || d.stage.color,
    placeholders: boolOr(rawStage['placeholders'], d.stage.placeholders),
    skeleton: boolOr(rawStage['skeleton'], d.stage.skeleton),
    moveChildren: boolOr(rawStage['moveChildren'], d.stage.moveChildren),
    onion: boolOr(rawStage['onion'], d.stage.onion),
  };

  const seen = new Set<string>();
  const rawAvatars = Array.isArray(p['avatars']) ? p['avatars'] : [];
  let avatars: AvatarEntry[] = [];
  for (const a of rawAvatars) {
    if (!isRecord(a) || typeof a['id'] !== 'string' || !a['id'] || seen.has(a['id'])) continue;
    seen.add(a['id']);
    avatars.push({
      id: a['id'],
      name: str(a['name'], 60) || 'Avatar',
      hotkey: str(a['hotkey'], 64),
      look: isRecord(a['look']) ? (a['look'] as unknown as AvatarLook) : null,
    });
  }
  if (!avatars.length) {
    avatars = [{ id: 'a1', name: str(p['name'], 60) || 'Avatar 1', hotkey: '', look: null }];
  }

  const rawActive = typeof p['activeAvatar'] === 'string' ? p['activeAvatar'] : '';
  const known = avatars.some((a) => a.id === rawActive);
  const randomOk = rawActive === 'random' && avatars.every((a) => a.look);
  const fallbackAvatar = avatars.find((a) => !a.look) ?? avatars[0];
  const activeAvatar = known || randomOk ? rawActive : (fallbackAvatar ? fallbackAvatar.id : 'a1');

  for (const a of avatars) {
    if (a.id === activeAvatar) a.look = null;
  }

  const rawHotkeys = isRecord(p['hotkeys']) ? p['hotkeys'] : {};
  const out: Project = {
    version: numOr(p['version'], 1),
    name: str(p['name'], 60) || d.name,
    parts: normalizeParts(p['parts']),
    order: normalizeOrder(p['order']),
    root: normalizeRoot(p['root'], d.root),
    sheets: normalizeSheets(p['sheets']),
    motion,
    mic,
    stage,
    avatars,
    activeAvatar,
    hotkeys: {
      next: str(rawHotkeys['next'], 64),
      random: str(rawHotkeys['random'], 64),
    },
    switchFx: p['switchFx'] !== false,
  };
  if (typeof p['savedAt'] === 'number' && Number.isFinite(p['savedAt'])) {
    out.savedAt = p['savedAt'];
  }
  return out;
}

export { normalizeLook };

/* ---------- filename -> part/state routing for bulk drops ---------- */
export function routeFilename(name: string): RouteResult {
  const base = name.toLowerCase().replace(/\.[a-z0-9]+$/, '');
  const tokens = base.split(/[^a-z0-9]+/).filter(Boolean);
  const has = (...w: string[]): boolean => w.some((x) => tokens.includes(x));
  const re = (r: RegExp): boolean => r.test(base);

  if (re(/eye|blink/)) {
    if (re(/half|mid|squint/)) return { part: 'eyes', state: 'half' };
    if (re(/clos|blink|shut/)) return { part: 'eyes', state: 'closed' };
    return { part: 'eyes', state: 'open' };
  }
  if (re(/mouth|lip|talk/)) {
    if (re(/half|mid|small/)) return { part: 'mouth', state: 'half' };
    if (re(/clos|shut|idle|quiet/)) return { part: 'mouth', state: 'closed' };
    if (re(/open|talk|wide|big/)) return { part: 'mouth', state: 'open' };
    return { part: 'mouth', state: 'closed' };
  }
  if (re(/hair|bang|fringe/)) {
    if (re(/back|behind|rear/)) return { part: 'hairBack', state: 'main' };
    return { part: 'hairFront', state: 'main' };
  }
  if (re(/arm|hand|elbow|shoulder|bicep/)) {
    let side: 'L' | 'R' | null = null;
    if (has('l', 'left', 'lft') || re(/left|(^|[^a-z])l(upper|lower|top|bottom)/)) side = 'L';
    else if (has('r', 'right', 'rgt') || re(/right|(^|[^a-z])r(upper|lower|top|bottom)/)) side = 'R';
    const lower = re(/lower|fore|bottom|low|hand|bot/);
    const seg = lower ? 'Lower' : 'Upper';
    if (!side) return { part: null, reason: 'arm side (left/right) not found in name' };
    return { part: `arm${side}${seg}`, state: 'main' };
  }
  if (re(/neck/)) return { part: 'neck', state: 'main' };
  if (re(/torso|body|chest|shirt|bust|outfit|cloth/)) return { part: 'torso', state: 'main' };
  if (re(/face|head|skin/)) return { part: 'face', state: 'main' };
  return { part: null };
}
