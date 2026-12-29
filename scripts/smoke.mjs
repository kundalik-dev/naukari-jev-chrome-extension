// ---------------------------------------------------------------------------
// Builds a PRECONFIGURED copy of the extension (offline mode on, a sample
// profile baked into the defaults) and loads it into a throwaway Chrome
// profile, so the paint pipeline can be checked end-to-end on a real Naukri
// page without an API key and without touching your own Chrome.
//
//   node scripts/smoke.mjs [url]
//
// Nothing here is shipped: it copies src/ to a temp dir and patches the copy.
// ---------------------------------------------------------------------------
import * as esbuild from 'esbuild';
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '..');
const stage = resolve(tmpdir(), 'njv-smoke-src');
const out = resolve(root, 'dist-smoke');
const profileDir = resolve(tmpdir(), 'njv-smoke-chrome');
const url = process.argv[2] ?? 'https://www.naukri.com/sdet-jobs';

const SAMPLE_PROFILE = {
  yearsExperience: 7,
  currentTitle: 'Senior QA Automation Engineer',
  baseLocation: 'Pune',
  skillsStrong: ['Playwright', 'TypeScript', 'Next.js', 'Python', 'pytest', 'PostgreSQL', 'Docker', 'GitHub Actions'],
  skillsRusty: ['Selenium', 'Java', 'Jenkins', 'AWS'],
  hardConstraints: {
    locationsAllowed: ['Pune', 'Remote'],
    relocation: false,
    minSalaryLpa: 28,
    excludedRoleTypes: ['manual qa', 'support', 'bpo'],
    noNightShift: true,
  },
  targetRoles: ['SDET', 'QA Architect', 'Platform QA'],
  companyPreference: 'product over services',
};

await rm(stage, { recursive: true, force: true });
await rm(out, { recursive: true, force: true });
await cp(resolve(root, 'src'), stage, { recursive: true });

// Patch the staged defaults so a fresh profile starts ready to paint.
const typesPath = resolve(stage, 'shared/types.ts');
let types = await readFile(typesPath, 'utf8');
types = types
  .replace("  profileJson: null,", `  profileJson: ${JSON.stringify(SAMPLE_PROFILE)} as Profile,`)
  .replace("  profileVersion: '',", "  profileVersion: 'smoke',")
  .replace('  offlineMode: false,', '  offlineMode: true,');
await writeFile(typesPath, types);

const common = {
  outdir: out, bundle: true, target: 'chrome120', platform: 'browser',
  sourcemap: 'inline', logLevel: 'warning',
};
await esbuild.build({
  ...common, format: 'iife',
  entryPoints: {
    'content/listing': resolve(stage, 'content/listing.ts'),
    'content/detail': resolve(stage, 'content/detail.ts'),
    'content/applied': resolve(stage, 'content/applied.ts'),
    'ui/theme': resolve(stage, 'ui/theme.ts'),
  },
});
await esbuild.build({
  ...common, format: 'esm',
  entryPoints: {
    'background/worker': resolve(stage, 'background/worker.ts'),
    'options/options': resolve(stage, 'options/options.ts'),
    'popup/popup': resolve(stage, 'popup/popup.ts'),
    'calibrate/calibrate': resolve(stage, 'calibrate/calibrate.ts'),
    'manage/manage': resolve(stage, 'manage/manage.ts'),
  },
});

for (const [from, to] of [
  ['public/manifest.json', 'manifest.json'],
  ['src/content/overlay.css', 'content/overlay.css'],
  ['src/ui/ui.css', 'ui/ui.css'],
  ['src/calibrate/index.html', 'calibrate/index.html'],
  ['src/calibrate/calibrate.css', 'calibrate/calibrate.css'],
  ['src/manage/index.html', 'manage/index.html'],
  ['src/manage/manage.css', 'manage/manage.css'],
  ['src/options/index.html', 'options/index.html'],
  ['src/options/options.css', 'options/options.css'],
  ['src/popup/index.html', 'popup/index.html'],
  ['src/popup/popup.css', 'popup/popup.css'],
]) {
  const dest = resolve(out, to);
  await mkdir(resolve(dest, '..'), { recursive: true });
  await cp(resolve(root, from), dest);
}
await cp(resolve(root, 'public/icons'), resolve(out, 'icons'), { recursive: true });

console.log(`built -> ${out}`);

if (process.argv.includes('--build-only')) process.exit(0);

await rm(profileDir, { recursive: true, force: true });
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const child = spawn(chrome, [
  `--user-data-dir=${profileDir}`,        // throwaway profile: your Chrome is untouched
  `--load-extension=${out}`,
  `--disable-extensions-except=${out}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1280,1000',
  '--window-position=40,40',
  url,
], { detached: true, stdio: 'ignore' });
child.unref();
console.log(`launched isolated Chrome (pid ${child.pid}) at ${url}`);
console.log(`profile: ${profileDir}  — delete it when done`);
