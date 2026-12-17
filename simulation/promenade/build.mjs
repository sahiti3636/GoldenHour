import { build } from 'esbuild';
import { readFileSync as read, mkdirSync, writeFileSync } from 'node:fs';
const output = await build({
  entryPoints: ['promenade/scene.ts'],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  minify: true,
  loader: { '.jpg': 'dataurl' },
  legalComments: 'inline',
});
const credits = read('promenade/CREDITS.md', 'utf8') + '\n' + read('node_modules/three/LICENSE', 'utf8');
const html = read('promenade/index.html', 'utf8')
  .replace('<!--notices-->', () => credits.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
  .replace('/*bundle*/', () => output.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'));
mkdirSync('dist', { recursive: true });
writeFileSync('dist/GoldenHour-Walk.html', html);
