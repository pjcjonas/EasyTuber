/* TypeScript unit tests for avatar normalization, mixing, hotkeys, and v2 <-> v1 format compatibility. */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as Avatars from '../src/shared/avatars.ts';
import { defaultProject, normalizeProject } from '../src/shared/defs.ts';
import { packV2Bundle, parseProjectPayload, toLegacyV1Project, validBinding } from '../src/shared/schema.ts';
import type { AvatarLook, PartId } from '../src/shared/types.ts';

const plain = <T>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

void test('a file from before avatars gets one avatar holding its look', () => {
  const old = plain(defaultProject()) as unknown as Record<string, unknown>;
  delete old['avatars'];
  delete old['activeAvatar'];
  delete old['hotkeys'];
  delete old['switchFx'];
  old['name'] = 'Papa';
  (old['parts'] as Record<string, { images: Record<string, string> }>)['face']!.images['main'] = 'data:face';
  const p = normalizeProject(old);
  assert.equal(p.avatars.length, 1);
  assert.equal(p.avatars[0]?.name, 'Papa');
  assert.equal(p.avatars[0]?.look, null);
  assert.equal(p.activeAvatar, p.avatars[0]?.id);
  assert.equal(p.parts.face.images['main'], 'data:face');
  assert.deepEqual(plain(p.hotkeys), { next: '', random: '' });
  assert.equal(p.switchFx, true);
});

void test('normalize keeps the library and never stores the active look twice', () => {
  const p = normalizeProject({
    parts: {},
    avatars: [
      { id: 'x', name: 'One', hotkey: 'Ctrl+Alt+1', look: { parts: {} } },
      { id: 'y', name: 'Two', hotkey: '', look: { parts: { face: { images: { main: 'data:two' } } } } },
      { id: 'y', name: 'Duplicate id', look: null },
      { name: 'No id' },
    ],
    activeAvatar: 'x',
  });
  assert.deepEqual(
    p.avatars.map((a) => a.id),
    ['x', 'y'],
  );
  assert.equal(p.avatars[0]?.look, null);
  assert.equal(p.avatars[1]?.look?.parts.face.images['main'], 'data:two');
  assert.equal(p.avatars[0]?.hotkey, 'Ctrl+Alt+1');
});

void test('an unknown active avatar falls back to the one without a stored look', () => {
  const p = normalizeProject({
    avatars: [
      { id: 'a', name: 'A', look: { parts: {} } },
      { id: 'b', name: 'B', look: null },
    ],
    activeAvatar: 'gone',
  });
  assert.equal(p.activeAvatar, 'b');

  const r = normalizeProject({
    avatars: [
      { id: 'a', name: 'A', look: { parts: {} } },
      { id: 'b', name: 'B', look: { parts: {} } },
    ],
    activeAvatar: 'random',
  });
  assert.equal(r.activeAvatar, 'random');
  assert.ok(r.avatars.every((a) => a.look));

  const m = normalizeProject({
    avatars: [
      { id: 'a', name: 'A', look: { parts: {} } },
      { id: 'b', name: 'B', look: null },
    ],
    activeAvatar: 'random',
  });
  assert.equal(m.activeAvatar, 'b');
});

function lookWith(tag: string): AvatarLook {
  const look = Avatars.blankLook();
  for (const id of Object.keys(look.parts) as PartId[]) {
    look.parts[id].images = { main: `data:${tag}-${id}` };
    look.parts[id].x = tag.charCodeAt(0);
  }
  return look;
}

void test('a random mix takes each group from one avatar and keeps both arm pieces together', () => {
  const looks = [lookWith('A'), lookWith('B'), lookWith('C')];
  let seq = 0;
  const rng = (): number => [0.1, 0.5, 0.9][seq++ % 3] ?? 0.1;
  const { look, picks } = Avatars.mix(looks, rng, looks[0]);
  assert.equal(picks.length, Avatars.MIX_GROUPS.length);
  Avatars.MIX_GROUPS.forEach((group, i) => {
    const pickIdx = picks[i] ?? 0;
    const tag = 'ABC'[pickIdx] ?? 'A';
    for (const id of group) {
      assert.equal(look.parts[id].images['main'], `data:${tag}-${id}`, id);
    }
  });
  assert.equal(
    look.parts.armLUpper.images['main']?.split('-')[0],
    look.parts.armLLower.images['main']?.split('-')[0],
  );
  look.parts.face.x = 999;
  const facePick = picks[2] ?? 0;
  assert.notEqual(looks[facePick]?.parts.face.x, 999);
});

void test('a random mix only picks avatars that have art for that part', () => {
  const a = lookWith('A');
  const b = Avatars.blankLook();
  b.parts.eyes.images = { open: 'data:B-eyes' };
  for (let i = 0; i < 20; i++) {
    const { look } = Avatars.mix([a, b], Math.random, a);
    assert.equal(look.parts.face.images['main'], 'data:A-face');
  }
});

void test('key presses become accelerators, and bare letters are refused', () => {
  const ev = (o: Avatars.KeyEventLike): Avatars.KeyEventLike => ({
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    key: '',
    code: '',
    ...o,
  });
  const acc = (o: Avatars.KeyEventLike, mac = false): Avatars.AcceleratorParseResult =>
    Avatars.acceleratorFromEvent(ev(o), mac);
  assert.deepEqual(plain(acc({ ctrlKey: true, altKey: true, code: 'Digit1', key: '1' })), {
    accelerator: 'Ctrl+Alt+1',
  });
  assert.deepEqual(plain(acc({ code: 'F9', key: 'F9' })), { accelerator: 'F9' });
  assert.deepEqual(plain(acc({ code: 'Numpad3', key: '3' })), { accelerator: 'num3' });
  assert.deepEqual(plain(acc({ metaKey: true, code: 'KeyK', key: 'k' }, true)), { accelerator: 'Cmd+K' });
  assert.deepEqual(plain(acc({ metaKey: true, code: 'KeyK', key: 'k' }, false)), { accelerator: 'Super+K' });
  assert.ok(acc({ code: 'KeyA', key: 'a' })?.error);
  assert.equal(acc({ ctrlKey: true, code: 'ControlLeft', key: 'Control' }), null);
  assert.equal(Avatars.prettyKey('Ctrl+Alt+num3'), 'Ctrl + Alt + Num 3');
});

void test('every accelerator the editor can produce passes the server check', () => {
  const codes = [
    'KeyQ',
    'Digit7',
    'Numpad0',
    'NumpadAdd',
    'F1',
    'F12',
    'ArrowUp',
    'Space',
    'Minus',
    'Backslash',
    'Backquote',
    'PageDown',
    'Delete',
  ];
  for (const code of codes) {
    for (const mods of [{ ctrlKey: true }, { altKey: true, shiftKey: true }, { metaKey: true }]) {
      const r = Avatars.acceleratorFromEvent(
        { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, key: 'x', code, ...mods },
        false,
      );
      assert.ok(r && r.accelerator, code);
      assert.ok(validBinding({ accelerator: r.accelerator, action: 'next' }), r.accelerator);
    }
  }
});

void test('v2 content-addressed bundle packs, deduplicates, and round-trips to legacy v1 format', async () => {
  const proj = defaultProject();
  const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  proj.parts.face.images['main'] = samplePng;
  proj.parts.torso.images['main'] = samplePng; // duplicate image across two parts

  const bundle = await packV2Bundle(proj);
  assert.equal(bundle.format, 'easytuber-v2');
  assert.equal(bundle.version, 2);
  const hashes = Object.keys(bundle.assets);
  assert.equal(hashes.length, 1, 'duplicate images should be stored only once in v2 bundle');
  assert.equal(bundle.project.parts.face.images['main'], `asset:${hashes[0]}`);
  assert.equal(bundle.project.parts.torso.images['main'], `asset:${hashes[0]}`);

  // Parse v2 bundle and convert back to backward-compatible v1 project
  const parsed = parseProjectPayload(bundle);
  assert.equal(parsed.project.parts.face.images['main'], `asset:${hashes[0]}`);
  assert.equal(parsed.assets[hashes[0]!], samplePng);

  const legacyV1 = await toLegacyV1Project(bundle);
  assert.equal(legacyV1.version, 1);
  assert.equal(legacyV1.parts.face.images['main'], samplePng);
  assert.equal(legacyV1.parts.torso.images['main'], samplePng);
});
