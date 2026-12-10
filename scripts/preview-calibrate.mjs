// Serves the calibration page with the chrome.* APIs stubbed, so the real UI
// can be exercised against the real corpus without loading the extension.
import * as esbuild from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, 'dist-dev');

await esbuild.build({
  entryPoints: { 'preview-calibrate': resolve(root, 'src/dev/preview-calibrate.ts') },
  outdir: out, bundle: true, format: 'esm', target: 'chrome120',
  sourcemap: 'inline', logLevel: 'warning',
});

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];

  if (path === '/' ) {
    // Same markup as the extension page, but booting through the stub.
    const html = readFileSync(resolve(root, 'src/calibrate/index.html'), 'utf8')
      .replace('src="calibrate.js"', 'src="/preview-calibrate.js"')
      .replace('href="calibrate.css"', 'href="/calibrate.css"');
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(html);
  }
  const candidates = [
    resolve(out, path.slice(1)),
    resolve(root, 'src/calibrate', path.slice(1)),
    resolve(root, path.slice(1)),
  ];
  const file = candidates.find((f) => existsSync(f) && !f.endsWith('/'));
  if (!file) return res.writeHead(404).end('not found');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(8788, '127.0.0.1', () => console.log('calibration preview: http://127.0.0.1:8788'));
