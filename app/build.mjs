// Bundles the app into one offline HTML file. Simulation modules are imported as they are.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync as read, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const here = import.meta.dirname;
const at = (...p) => resolve(here, ...p);
const b64 = (p) => read(p).toString('base64');
export const shared = {
  absWorkingDir: here,
  bundle: true,
  write: false,
  // The sky photographs belong to the separate walk. This app draws its own sky.
  // The shared bench file is GeoJSON, which is JSON under another extension.
  loader: { '.jpg': 'empty', '.geojson': 'json' },
  // One copy of each library, whichever folder the import comes from.
  plugins: [
    {
      name: 'one-copy',
      setup(b) {
        b.onResolve({ filter: /^(three|suncalc)(\/|$)/ }, ({ path, kind, pluginData }) =>
          pluginData === here ? undefined : b.resolve(path, { kind, resolveDir: here, pluginData: here }),
        );
      },
    },
  ],
};

/**
 * The deployed backend's settings as JSON, or "null" when there is no backend.
 * `ampx pipeline-deploy` and `ampx sandbox` write amplify_outputs.json to the repo root; a copy in app/ wins.
 */
const outputs = () => {
  const file = [at('amplify_outputs.json'), at('../amplify_outputs.json')].find((f) => existsSync(f));
  return file ? JSON.stringify(JSON.parse(read(file, 'utf8'))) : 'null';
};

export async function bundle() {
  const walk = at('../simulation/dist/GoldenHour-Walk.html');
  const hasWalk = existsSync(walk);
  const images = Object.fromEntries(
    readdirSync(at('assets'))
      .filter((f) => f.endsWith('.jpg'))
      .map((f) => [f.slice(0, -4), 'data:image/jpeg;base64,' + b64(at('assets', f))]),
  );
  const { outputFiles } = await build({
    ...shared,
    entryPoints: ['src/main.ts'],
    minify: true,
    format: 'iife',
    target: 'es2022',
    legalComments: 'none',
    define: { WALK: String(hasWalk) },
    // amplify_outputs.json is written by `ampx pipeline-deploy` on Amplify Hosting. Without it (a local
    // build with no backend) the app runs as before, with no sign-in.
    banner: { js: 'const IMAGES=' + JSON.stringify(images) + ';const AMPLIFY_OUTPUTS=' + outputs() + ';' },
  });
  const fonts = [
    ['Hanken', 'hanken-grotesk', '100 900'],
    ['Newsreader', 'newsreader', '200 800'],
  ]
    .map(
      ([name, pkg, weight]) =>
        `@font-face{font-family:${name};font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${b64(at(`node_modules/@fontsource-variable/${pkg}/files/${pkg}-latin-wght-normal.woff2`))}) format("woff2")}`,
    )
    .join('');
  const licences = ['three', 'suncalc', 'lucide', '@fontsource-variable/hanken-grotesk', '@fontsource-variable/newsreader', 'aws-amplify']
    .map((n) => n + '\n' + read(at('node_modules', n, 'LICENSE'), 'utf8'))
    .join('\n\n');
  const html = read(at('index.html'), 'utf8')
    .replace('/*styles*/', () => fonts + read(at('src/style.css'), 'utf8'))
    .replace('<!--licences-->', () => licences.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
    .replace('/*script*/', () => outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'));
  mkdirSync(at('dist'), { recursive: true });
  writeFileSync(at('dist/index.html'), html);
  if (hasWalk) copyFileSync(walk, at('dist/GoldenHour-Walk.html'));
  installable([html, hasWalk ? read(walk) : '', read(at('src/sw.js'))]);
  return html;
}

/**
 * The installable app (a Progressive Web App): the manifest, the home-screen icons and the service
 * worker that lets it open with no signal. `parts` (the page, the walk, the worker) identify this build,
 * so phones replace their saved copy whenever any of them changes.
 */
function installable(parts) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  const build = hash.digest('hex').slice(0, 12);
  const manifest = {
    name: 'GoldenHour',
    short_name: 'GoldenHour',
    description: 'Plan an outdoor break around real sunlight.',
    id: './',
    start_url: './',
    scope: './',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#35242f',
    theme_color: '#4a3540',
    lang: 'en-IN',
    categories: ['health', 'lifestyle', 'navigation'],
    icons: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  writeFileSync(at('dist/manifest.json'), JSON.stringify(manifest, null, 2));
  mkdirSync(at('dist/icons'), { recursive: true });
  for (const f of readdirSync(at('assets/icons'))) copyFileSync(at('assets/icons', f), at('dist/icons', f));
  writeFileSync(at('dist/sw.js'), read(at('src/sw.js'), 'utf8').replace('__BUILD__', build));
}

if (process.argv[1] === import.meta.filename) {
  const html = await bundle();
  console.log(`Built dist/index.html (${(html.length / 1e6).toFixed(1)} MB)`);
  if (process.argv.includes('--serve')) {
    const port = Number(process.env.PORT || 5180);
    createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://localhost');
      // The page, the walk, and the installable app's files (manifest, service worker, icons).
      const file = { '/': 'index.html', '/index.html': 'index.html', '/GoldenHour-Walk.html': 'GoldenHour-Walk.html', '/manifest.json': 'manifest.json', '/sw.js': 'sw.js' }[pathname] ??
        (/^\/icons\/[a-z0-9-]+\.png$/.test(pathname) ? pathname.slice(1) : null);
      if (!file || !existsSync(at('dist', file))) return res.writeHead(404).end();
      const type = { html: 'text/html; charset=utf-8', json: 'application/json', js: 'text/javascript', png: 'image/png' }[file.split('.').pop()];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(read(at('dist', file)));
    }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
  }
}
