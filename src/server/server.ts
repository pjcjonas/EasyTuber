/* EASY-TUBER local server (TypeScript ESM).
   - Serves the app on http://127.0.0.1:<port>/ so OBS can load it as a Browser Source.
   - Manages both the project manifest and the v2 content-addressed asset store (`assets/<sha256>`).
   - Relays the editor's mic level / blinks / avatar switches to stage pages with Server-Sent Events.
   - Enforces Host/Origin validation, safe static path resolution, and per-route payload limits. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parseProjectPayload, validBinding } from '../shared/schema.ts';
import type { HotkeyBinding, HotkeyRegistrationResult } from '../shared/types.ts';

export { validBinding };

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4',
};

const STATIC_DIRS = new Set(['css', 'js', 'dist-web', 'build', 'media']);
const MAX_PROJECT_BODY = 256 * 1024 * 1024; // 256 MiB max for project / asset uploads
const MAX_CONTROL_BODY = 64 * 1024; // 64 KiB max for /api/live and /api/hotkeys

export type HotkeysHandler = (
  bindings: HotkeyBinding[],
) => Promise<HotkeyRegistrationResult[]> | HotkeyRegistrationResult[];

export interface ServerOptions {
  root: string;
  saveFile: string;
  port?: number;
  tries?: number;
  onHotkeys?: HotkeysHandler | null;
}

export interface RunningServer {
  port: number;
  server: http.Server;
  broadcast: (event: string, data: unknown) => void;
  close: () => void;
}

function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(hostHeader.trim());
}

function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  return /^(https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/i.test(
    originHeader.trim(),
  );
}

export function start({
  root,
  saveFile,
  port = 8777,
  tries = 10,
  onHotkeys = null,
}: ServerOptions): Promise<RunningServer> {
  const resolvedRoot = path.resolve(root);
  const assetsDir = path.join(path.dirname(saveFile), 'assets');
  let version = 0;
  const listeners = new Set<http.ServerResponse>();

  const broadcast = (event: string, data: unknown): void => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of listeners) {
      try {
        res.write(msg);
      } catch {
        listeners.delete(res);
      }
    }
  };

  const sendJson = (res: http.ServerResponse, code: number, obj: unknown): void => {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  };

  const readBody = (req: http.IncomingMessage, maxBytes: number): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) {
          reject(new Error('payload too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });

  const serveStatic = (req: http.IncomingMessage, res: http.ServerResponse, urlPath: string): void => {
    let decoded: string;
    try {
      decoded = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
    } catch {
      res.writeHead(400, { 'X-Content-Type-Options': 'nosniff' });
      res.end('Bad URL');
      return;
    }

    const rel = path.normalize(decoded).replace(/^(\.\.[/\\])+/, '');
    const top = rel.split(/[/\\]/)[0] ?? '';
    if (rel !== 'index.html' && !STATIC_DIRS.has(top)) {
      res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' });
      res.end('Not found');
      return;
    }

    const file = path.resolve(resolvedRoot, rel);
    const relativeToRoot = path.relative(resolvedRoot, file);
    if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
      res.writeHead(403, { 'X-Content-Type-Options': 'nosniff' });
      res.end();
      return;
    }

    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' });
        res.end('Not found');
        return;
      }
      const rangeHeader = req.headers.range ?? '';
      const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (m && (m[1] || m[2])) {
        const g1 = m[1] ?? '';
        const g2 = m[2] ?? '';
        let startB = g1 ? parseInt(g1, 10) : st.size - parseInt(g2, 10);
        let endB = g1 && g2 ? parseInt(g2, 10) : st.size - 1;
        startB = Math.max(0, startB);
        endB = Math.min(endB, st.size - 1);
        if (startB > endB) {
          res.writeHead(416, {
            'Content-Range': `bytes */${st.size}`,
            'X-Content-Type-Options': 'nosniff',
          });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Type': type,
          'Cache-Control': 'no-store',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${startB}-${endB}/${st.size}`,
          'Content-Length': endB - startB + 1,
          'X-Content-Type-Options': 'nosniff',
        });
        fs.createReadStream(file, { start: startB, end: endB }).pipe(res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
        'Content-Length': st.size,
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(file).pipe(res);
    });
  };

  const server = http.createServer(async (req, res) => {
    // S2: Defeat DNS rebinding and cross-origin attacks
    if (!isAllowedHost(req.headers.host) || !isAllowedOrigin(req.headers.origin)) {
      res.writeHead(403, { 'X-Content-Type-Options': 'nosniff' });
      res.end('Forbidden');
      return;
    }

    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0] ?? '/';
    try {
      if (urlPath === '/api/ping' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, version, format: 'v2' });
        return;
      }

      // v2 Content-Addressed Asset Store: GET / PUT /api/assets/<sha256>
      const assetMatch = /^\/api\/assets\/([a-f0-9]{64})$/i.exec(urlPath);
      if (assetMatch?.[1]) {
        const hash = assetMatch[1].toLowerCase();
        const assetFile = path.join(assetsDir, `${hash}.asset`);
        if (req.method === 'GET') {
          fs.readFile(assetFile, 'utf8', (err, dataUrl) => {
            if (err) {
              sendJson(res, 404, { error: 'asset not found' });
              return;
            }
            const body = Buffer.from(dataUrl, 'utf8');
            res.writeHead(200, {
              'Content-Type': 'text/plain; charset=utf-8',
              'Content-Length': body.length,
              'Cache-Control': 'public, max-age=31536000, immutable',
              'X-Content-Type-Options': 'nosniff',
            });
            res.end(body);
          });
          return;
        }
        if (req.method === 'PUT') {
          const body = (await readBody(req, MAX_PROJECT_BODY)).toString('utf8');
          if (!body.startsWith('data:image/')) {
            sendJson(res, 400, { error: 'invalid image data URL' });
            return;
          }
          await fs.promises.mkdir(assetsDir, { recursive: true });
          const tmp = `${assetFile}.tmp`;
          await fs.promises.writeFile(tmp, body, 'utf8');
          await fs.promises.rename(tmp, assetFile);
          sendJson(res, 200, { ok: true, hash });
          return;
        }
      }

      if (urlPath === '/api/project') {
        if (req.method === 'GET') {
          fs.readFile(saveFile, (err, data) => {
            if (err) {
              sendJson(res, 404, { error: 'no avatar saved yet' });
              return;
            }
            res.writeHead(200, {
              'Content-Type': 'application/json',
              'Content-Length': data.length,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            });
            res.end(data);
          });
          return;
        }
        if (req.method === 'PUT') {
          const body = await readBody(req, MAX_PROJECT_BODY);
          let rawData: unknown;
          try {
            rawData = JSON.parse(body.toString('utf8'));
          } catch {
            sendJson(res, 400, { error: 'bad json' });
            return;
          }

          let parsed: ReturnType<typeof parseProjectPayload>;
          try {
            parsed = parseProjectPayload(rawData);
          } catch {
            sendJson(res, 400, { error: 'not an EASY-TUBER project' });
            return;
          }

          // Persist any embedded v2 assets into the content-addressed store
          const assetEntries = Object.entries(parsed.assets);
          if (assetEntries.length > 0) {
            await fs.promises.mkdir(assetsDir, { recursive: true });
            await Promise.all(
              assetEntries.map(async ([hash, dataUrl]) => {
                const assetFile = path.join(assetsDir, `${hash}.asset`);
                if (!fs.existsSync(assetFile)) {
                  await fs.promises.writeFile(assetFile, dataUrl, 'utf8');
                }
              }),
            );
          }

          await fs.promises.mkdir(path.dirname(saveFile), { recursive: true });
          const tmp = `${saveFile}.tmp`;
          await fs.promises.writeFile(tmp, body);
          await fs.promises.rename(tmp, saveFile);
          version++;
          broadcast('project', { version, savedAt: parsed.project.savedAt ?? 0 });
          sendJson(res, 200, { ok: true, version });
          return;
        }
      }

      if (urlPath === '/api/live' && req.method === 'POST') {
        let data: unknown = {};
        try {
          const raw = (await readBody(req, MAX_CONTROL_BODY)).toString('utf8');
          data = JSON.parse(raw || '{}');
        } catch {
          sendJson(res, 400, { error: 'bad json' });
          return;
        }
        broadcast('live', data);
        res.writeHead(204, { 'X-Content-Type-Options': 'nosniff' });
        res.end();
        return;
      }

      if (urlPath === '/api/hotkeys' && req.method === 'POST') {
        if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
          sendJson(res, 415, { error: 'json only' });
          return;
        }
        if (!onHotkeys) {
          sendJson(res, 501, { error: 'global hotkeys are not available' });
          return;
        }
        let data: unknown;
        try {
          data = JSON.parse((await readBody(req, MAX_CONTROL_BODY)).toString('utf8'));
        } catch {
          sendJson(res, 400, { error: 'bad json' });
          return;
        }
        const rec = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
        const list = rec && Array.isArray(rec['bindings']) ? rec['bindings'] : null;
        if (!list || list.length > 64 || !list.every(validBinding)) {
          sendJson(res, 400, { error: 'bad hotkeys' });
          return;
        }
        const results = await onHotkeys(list.map((b) => ({ accelerator: b.accelerator, action: b.action })));
        sendJson(res, 200, { results });
        return;
      }

      if (urlPath === '/api/events' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(`retry: 1000\nevent: hello\ndata: ${JSON.stringify({ version })}\n\n`);
        listeners.add(res);
        const ka = setInterval(() => {
          try {
            res.write(': keep-alive\n\n');
          } catch {
            /* closed */
          }
        }, 15000);
        req.on('close', () => {
          clearInterval(ka);
          listeners.delete(res);
        });
        return;
      }

      if (req.method === 'GET') {
        serveStatic(req, res, urlPath);
        return;
      }
      res.writeHead(405, { 'X-Content-Type-Options': 'nosniff' });
      res.end();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === 'payload too large') {
        if (!res.headersSent) sendJson(res, 413, { error: msg });
        else res.end();
        return;
      }
      console.error(e);
      if (!res.headersSent) sendJson(res, 500, { error: msg });
      else res.end();
    }
  });

  return new Promise((resolve, reject) => {
    let p = port;
    const attempt = (): void => {
      server.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && p < port + tries - 1) {
          p++;
          attempt();
        } else {
          reject(err);
        }
      });
      server.listen(p, '127.0.0.1', () =>
        resolve({
          port: p,
          server,
          broadcast,
          close: () => server.close(),
        }),
      );
    };
    attempt();
  });
}
