import * as esbuild from 'esbuild';
import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, 'dist');
const watch = process.argv.includes('--watch');

// Content scripts declared in the manifest are CLASSIC scripts: Chrome will
// not load an ES module that way. They are bundled as IIFE so a stray
// top-level export can never silently break them.
const classic = {
  'content/listing': 'src/content/listing.ts',
  'content/detail': 'src/content/detail.ts',
  'content/applied': 'src/content/applied.ts',
  // Blocking <head> script on every extension page; see the file for why.
  'ui/theme': 'src/ui/theme.ts',
};

// The service worker ("type": "module") and the extension pages load as
// modules, so these stay ESM.
const modules = {
  'background/worker': 'src/background/worker.ts',
  'options/options': 'src/options/options.ts',
  'popup/popup': 'src/popup/popup.ts',
  'calibrate/calibrate': 'src/calibrate/calibrate.ts',
  'manage/manage': 'src/manage/manage.ts',
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

const common = {
  outdir: out,
  bundle: true,
  target: 'chrome120',
  platform: 'browser',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  logLevel: 'info',
};

const entryMap = (m) =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, resolve(root, v)]));

const contexts = await Promise.all([
  esbuild.context({ ...common, entryPoints: entryMap(classic), format: 'iife' }),
  esbuild.context({ ...common, entryPoints: entryMap(modules), format: 'esm' }),
]);

async function copyStatic() {
  for (const f of ['manifest.json']) {
    await cp(resolve(root, 'public', f), resolve(out, f));
  }
  for (const [from, to] of [
    ['src/content/overlay.css', 'content/overlay.css'],
    ['src/ui/ui.css', 'ui/ui.css'],
    ['src/options/index.html', 'options/index.html'],
    ['src/options/options.css', 'options/options.css'],
    ['src/popup/index.html', 'popup/index.html'],
    ['src/popup/popup.css', 'popup/popup.css'],
    ['src/calibrate/index.html', 'calibrate/index.html'],
    ['src/calibrate/calibrate.css', 'calibrate/calibrate.css'],
    ['src/manage/index.html', 'manage/index.html'],
    ['src/manage/manage.css', 'manage/manage.css'],
  ]) {
    const dest = resolve(out, to);
    await mkdir(dirname(dest), { recursive: true });
    await cp(resolve(root, from), dest);
  }
  await cp(resolve(root, 'public/icons'), resolve(out, 'icons'), { recursive: true });

  // Keep manifest version in step with package.json so there is one source of truth.
  const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
  const mf = JSON.parse(await readFile(resolve(out, 'manifest.json'), 'utf8'));
  if (mf.version !== pkg.version) {
    mf.version = pkg.version;
    await writeFile(resolve(out, 'manifest.json'), JSON.stringify(mf, null, 2));
  }
}

if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
  await copyStatic();
  console.log('watching… load dist/ as an unpacked extension');
} else {
  await Promise.all(contexts.map((c) => c.rebuild()));
  await copyStatic();
  await Promise.all(contexts.map((c) => c.dispose()));
  console.log('built -> dist/');
}
