import { build } from 'esbuild';
import { readFileSync as read, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
const { outputFiles } = await build({
  entryPoints: ['main.ts'],
  bundle: true,
  write: false,
  minify: true,
  format: 'iife',
  target: 'es2022',
  legalComments: 'none',
});
const fonts = [
  '@fontsource-variable/manrope/files/manrope-latin-wght-normal',
  '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal',
];
const css =
  fonts
    .map(
      (path, i) =>
        '@font-face{font-family:' +
        (i ? 'Plex' : 'Manrope') +
        ';font-weight:' +
        (i ? '500' : '200 800') +
        ';src:url(data:font/woff2;base64,' +
        read('node_modules/' + path + '.woff2').toString('base64') +
        ') format("woff2")}',
    )
    .join('') + read('style.css', 'utf8');
const credits = [
  'suncalc',
  'three',
  'lucide',
  '@fontsource-variable/manrope',
  '@fontsource/ibm-plex-mono',
]
  .map((name) => name + '\n' + read('node_modules/' + name + '/LICENSE', 'utf8'))
  .join('\n\n');
const html = read('index.html', 'utf8')
  .replace('/*styles*/', () => css)
  .replace('/*script*/', () => outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'))
  .replace('<!--credits-->', () => credits.replaceAll('&', '&amp;').replaceAll('<', '&lt;'));
mkdirSync('dist', { recursive: true });
writeFileSync('dist/GoldenHour.html', html);
console.log('Built dist/GoldenHour.html');
if (process.argv.includes('--serve')) {
  const port = Number(process.env.PORT || 5173);
  createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  }).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
}
