/* Strict domain types for EASY-TUBER (shared across Renderer, Node Server, and Tests). */

export type SingleStatePartId =
  | 'torso'
  | 'neck'
  | 'face'
  | 'hairFront'
  | 'hairBack'
  | 'armLUpper'
  | 'armLLower'
  | 'armRUpper'
  | 'armRLower';

export type MultiStatePartId = 'eyes' | 'mouth';

export type PartId = SingleStatePartId | MultiStatePartId;

export type ArmPartId = 'armLUpper' | 'armLLower' | 'armRUpper' | 'armRLower';

export type SelectionId = PartId | 'root' | null;

export type EyeState = 'open' | 'half' | 'closed';
export type MouthState = 'closed' | 'half' | 'open';
export type SingleState = 'main';
export type PartState = EyeState | MouthState | SingleState;

export type PivotKind = 'bottom' | 'top' | 'shoulder' | 'center';

export type PartGroup = 'Body' | 'Head' | 'Left arm' | 'Right arm';

export interface PartDef {
  readonly id: PartId;
  readonly label: string;
  readonly group: PartGroup;
  readonly parent: PartId | null;
  readonly pivot: PivotKind;
  readonly states: readonly PartState[];
  readonly stateLabels?: Readonly<Record<string, string>>;
  readonly side?: 1 | -1;
  readonly hint: string;
}

export interface PartLayout {
  readonly x: number;
  readonly y: number;
  readonly rot: number;
  readonly w: number;
  readonly h: number;
  readonly px: number;
  readonly py: number;
}

export interface FrameAdjustment {
  dx: number;
  dy: number;
  s: number;
}

/**
 * Image reference: either an inline Base64 data URL (`data:image/png;base64,...`)
 * or a v2 content-addressed reference (`asset:<sha256>`).
 */
export type ImageRef = string;

export interface PartConfig {
  images: Record<string, ImageRef>;
  adj: Record<string, FrameAdjustment>;
  x: number;
  y: number;
  rot: number;
  scale: number;
  px: number;
  py: number;
  flip: boolean;
  visible: boolean;
}

export type PartsMap = Record<PartId, PartConfig>;

export interface RootTransform {
  x: number;
  y: number;
  scale: number;
}

export interface SpriteBox {
  id: string;
  part: PartId | null;
  state: PartState | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpriteSheet {
  id: string;
  name: string;
  url: ImageRef;
  w: number;
  h: number;
  boxes: SpriteBox[];
}

export interface MotionSettings {
  breathSpeed: number;
  breathAmount: number;
  idleSway: number;
  blinkInterval: number;
  doubleBlink: number;
  headBob: number;
  headTilt: number;
  bodyBounce: number;
  armSway: number;
  gesture: number;
  hairPhysics: number;
}

export interface MicSettings {
  deviceId: string;
  sensitivity: number;
  talk: number;
  open: number;
  hold: number;
}

export type StageBgKind = 'transparent' | 'green' | 'blue' | 'magenta' | 'custom';

export interface StageSettings {
  bg: StageBgKind;
  color: string;
  placeholders: boolean;
  skeleton: boolean;
  moveChildren: boolean;
  onion: boolean;
}

export interface AvatarLook {
  parts: PartsMap;
  order: PartId[];
  root: RootTransform;
  sheets: SpriteSheet[];
}

export interface AvatarEntry {
  id: string;
  name: string;
  hotkey: string;
  look: AvatarLook | null;
}

export interface GlobalHotkeysConfig {
  next: string;
  random: string;
}

export type ActiveAvatarId = string | 'random';

export interface Project {
  version: number;
  name: string;
  parts: PartsMap;
  order: PartId[];
  root: RootTransform;
  sheets: SpriteSheet[];
  motion: MotionSettings;
  mic: MicSettings;
  stage: StageSettings;
  avatars: AvatarEntry[];
  activeAvatar: ActiveAvatarId;
  hotkeys: GlobalHotkeysConfig;
  switchFx: boolean;
  savedAt?: number;
}

/**
 * Fast v2 `.easytuber` container format:
 * Deduplicates all binary/data-URL assets by SHA-256 hash into a top-level `assets` map,
 * while `project` stores `asset:<sha256>` pointers.
 */
export interface ProjectV2Bundle {
  format: 'easytuber-v2';
  version: 2;
  savedAt: number;
  project: Project;
  assets: Record<string, string>;
}

export type HotkeyAction = 'next' | 'random' | `avatar:${string}`;

export interface HotkeyBinding {
  accelerator: string;
  action: HotkeyAction;
}

export interface HotkeyRegistrationResult {
  accelerator: string;
  ok: boolean;
}

export type LiveMessage =
  | { type: 'project-saved' }
  | { type: 'level'; v: number }
  | { type: 'blink' }
  | { type: 'switch-out'; test?: boolean };

export type Mat2D = readonly [number, number, number, number, number, number];
export type Vec2 = readonly [number, number];

export interface PartDelta {
  ox: number;
  oy: number;
  rot: number;
  sx: number;
  sy: number;
}

export type PoseDeltas = Partial<Record<PartId, PartDelta>>;

export interface ActiveStates {
  eyes: EyeState;
  mouth: MouthState;
}

export interface AnimatorResult {
  deltas: Record<PartId, PartDelta>;
  states: ActiveStates;
  vol: number;
  level: number;
}

export interface RouteResult {
  part: PartId | null;
  state?: PartState;
  reason?: string;
}
