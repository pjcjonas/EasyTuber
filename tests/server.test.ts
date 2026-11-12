/* TypeScript tests for the local server, global hotkeys, v2 content-addressed asset store, and security checks. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { start, validBinding } from '../src/server/server.ts';
import { defaultProject } from '../src/shared/defs.ts';
import { packV2Bundle } from '../src/shared/schema.ts';
import type { HotkeyBinding } from '../src/shared/types.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

void test('validBinding accepts what the editor produces', () => {
  for (const accelerator of [
    'Ctrl+Alt+1',
    'Ctrl+Shift+A',
    'Alt+F5',
    'F9',
    'F24',
    'num7',
    'numadd',
    'Super+Space',
    'Cmd+Shift+Up',
    'Ctrl+Alt+-',
  ]) {
    assert.ok(validBinding({ accelerator, action: 'next' }), accelerator);
  }
  assert.ok(validBinding({ accelerator: 'Ctrl+1', action: 'avatar:a1' }));
  assert.ok(validBinding({ accelerator: 'Ctrl+1', action: 'avatar:almx0k3ab9z' }));
  assert.ok(validBinding({ accelerator: 'Ctrl+1', action: 'random' }));
});

void test('validBinding refuses bare keys, junk and unknown actions', () => {
  const bad: unknown[] = [
    { accelerator: 'A', action: 'next' },
    { accelerator: '1', action: 'next' },
    { accelerator: 'Space', action: 'next' },
    { accelerator: 'Ctrl+Ctrl+A', action: 'next' },
    { accelerator: 'Hyper+A', action: 'next' },
    { accelerator: 'Ctrl+', action: 'next' },
    { accelerator: 'Ctrl+F25', action: 'next' },
    { accelerator: 'Ctrl+1', action: 'quit' },
    { accelerator: 'Ctrl+1', action: 'avatar:' },
    { accelerator: 'Ctrl+1', action: 'avatar:../../x' },
    { accelerator: 'x'.repeat(70), action: 'next' },
    { accelerator: 1, action: 'next' },
    null,
  ];
  for (const b of bad) assert.equal(validBinding(b), false, JSON.stringify(b));
});

function request(
  port: number,
  method: string,
  p: string,
  body?: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let data = '';
      res.on('data', (c: Buffer) => {
        data += c.toString('utf8');
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data, headers: res.headers }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

void test('/api/hotkeys registers through the app and the press reaches the pages', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easytuber-test-'));
  let got: HotkeyBinding[] | null = null;
  const srv = await start({
    root: ROOT,
    saveFile: path.join(dir, 'avatar.json'),
    port: 18777,
    onHotkeys: (list) => {
      got = list;
      return list.map((b) => ({ accelerator: b.accelerator, ok: b.accelerator !== 'Ctrl+Alt+9' }));
    },
  });
  t.after(() => {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const json = { 'Content-Type': 'application/json' };

  const bindings: HotkeyBinding[] = [
    { accelerator: 'Ctrl+Alt+1', action: 'avatar:a1' },
    { accelerator: 'Ctrl+Alt+9', action: 'random' },
  ];
  const ok = await request(srv.port, 'POST', '/api/hotkeys', JSON.stringify({ bindings }), json);
  assert.equal(ok.status, 200);
  assert.deepEqual((JSON.parse(ok.body) as { results: unknown }).results, [
    { accelerator: 'Ctrl+Alt+1', ok: true },
    { accelerator: 'Ctrl+Alt+9', ok: false },
  ]);
  assert.deepEqual(got, bindings);

  // Not JSON (what another website could send without a preflight): refused, nothing registered
  got = null;
  const plain = await request(srv.port, 'POST', '/api/hotkeys', JSON.stringify({ bindings }), {
    'Content-Type': 'text/plain',
  });
  assert.equal(plain.status, 415);
  assert.equal(got, null);

  const bare = await request(
    srv.port,
    'POST',
    '/api/hotkeys',
    JSON.stringify({ bindings: [{ accelerator: 'A', action: 'next' }] }),
    json,
  );
  assert.equal(bare.status, 400);
  assert.equal(got, null);

  // A press, broadcast by the app, arrives on the event stream
  const event = await new Promise<unknown>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: srv.port, path: '/api/events' }, (res) => {
      let buf = '';
      res.on('data', (c: Buffer) => {
        buf += c.toString('utf8');
        if (buf.includes('event: hello')) srv.broadcast('hotkey', { action: 'next' });
        const m = /event: hotkey\ndata: (.*)\n/.exec(buf);
        if (m?.[1]) {
          req.destroy();
          resolve(JSON.parse(m[1]));
        }
      });
    });
    req.on('error', reject);
  });
  assert.deepEqual(event, { action: 'next' });
});

void test('/api/hotkeys says so when the app has no global hotkeys', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easytuber-test-'));
  const srv = await start({ root: ROOT, saveFile: path.join(dir, 'avatar.json'), port: 18790 });
  t.after(() => {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const r = await request(srv.port, 'POST', '/api/hotkeys', JSON.stringify({ bindings: [] }), {
    'Content-Type': 'application/json',
  });
  assert.equal(r.status, 501);
});

void test('v2 content-addressed project save stores and serves immutable assets and rejects cross-origin/DNS rebinding', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easytuber-v2-test-'));
  const srv = await start({ root: ROOT, saveFile: path.join(dir, 'avatar.easytuber.json'), port: 18810 });
  t.after(() => {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // DNS rebinding / untrusted Origin is rejected with 403
  const badHost = await request(srv.port, 'GET', '/api/ping', undefined, { Host: 'evil.example.com' });
  assert.equal(badHost.status, 403);
  const badOrigin = await request(srv.port, 'POST', '/api/live', '{}', { Origin: 'https://evil.example.com' });
  assert.equal(badOrigin.status, 403);

  // Malformed URI returns 400 instead of 500
  const badUri = await request(srv.port, 'GET', '/%E0%A4%A');
  assert.equal(badUri.status, 400);

  // Save a v2 bundle and fetch its content-addressed asset
  const proj = defaultProject();
  const dataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  proj.parts.face.images['main'] = dataUrl;
  const bundle = await packV2Bundle(proj);
  const hash = Object.keys(bundle.assets)[0]!;

  const putRes = await request(srv.port, 'PUT', '/api/project', JSON.stringify(bundle), {
    'Content-Type': 'application/json',
  });
  assert.equal(putRes.status, 200);

  const assetRes = await request(srv.port, 'GET', `/api/assets/${hash}`);
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.body, dataUrl);
  assert.match(String(assetRes.headers['cache-control']), /immutable/);
});
