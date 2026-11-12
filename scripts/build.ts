/* Builds the TypeScript renderer into a minimal, tree-shaken ESM bundle using esbuild,
   and prepares dist-web/ for Tauri v2 packaging. */
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST_WEB = path.join(ROOT, 'dist-web');

async function build(): Promise<void> {
  await fs.promises.mkdir(DIST_WEB, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'renderer', 'app.ts')],
    bundle: true,
    format: 'esm',
    target: ['es2022'],
    outfile: path.join(DIST_WEB, 'renderer.js'),
    sourcemap: true,
    minify: true,
    treeShaking: true,
    logLevel: 'info',
  });

  // Also stage static assets inside dist-web/ for Tauri v2 frontendDist
  for (const dir of ['css', 'build', 'media']) {
    const srcDir = path.join(ROOT, dir);
    const dstDir = path.join(DIST_WEB, dir);
    if (fs.existsSync(srcDir)) {
      await fs.promises.cp(srcDir, dstDir, { recursive: true, force: true });
    }
  }
  const indexHtml = await fs.promises.readFile(path.join(ROOT, 'index.html'), 'utf8');
  const distHtml = indexHtml.replace('src="dist-web/renderer.js"', 'src="renderer.js"');
  await fs.promises.writeFile(path.join(DIST_WEB, 'index.html'), distHtml, 'utf8');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
