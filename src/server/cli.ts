/* Standalone CLI entrypoint for running EASY-TUBER's local server (used by `pnpm start` / `pnpm dev:web` and Tauri). */
import { exec } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from './server.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

function resolveUserDataDir(): string {
  if (process.platform === 'win32') {
    return path.join(process.env['APPDATA'] || path.join(os.homedir(), 'AppData', 'Roaming'), 'EASY-TUBER');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'EASY-TUBER');
  }
  return path.join(process.env['XDG_CONFIG_HOME'] || path.join(os.homedir(), '.config'), 'EASY-TUBER');
}

function resolveAvatarFile(): string {
  const dir = resolveUserDataDir();
  const file = path.join(dir, 'avatar.easytuber.json');
  if (!fs.existsSync(file)) {
    const legacy = path.join(ROOT, 'saved', 'avatar.pngtuber.json');
    try {
      if (fs.existsSync(legacy)) {
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(legacy, file);
      }
    } catch {
      /* ignore */
    }
  }
  return file;
}

async function main(): Promise<void> {
  const srv = await start({
    root: ROOT,
    saveFile: resolveAvatarFile(),
    port: 8777,
  });
  const url = `http://localhost:${srv.port}/`;
  console.log(`EASY-TUBER running at ${url}`);
  console.log(`OBS Browser Source URL: ${url}?stage=1`);

  if (process.argv.includes('--open')) {
    const cmd =
      process.platform === 'win32'
        ? `start "" "${url}"`
        : process.platform === 'darwin'
          ? `open "${url}"`
          : `xdg-open "${url}"`;
    exec(cmd);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
