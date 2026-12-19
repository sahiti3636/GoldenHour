// Draws the home-screen icons from the GoldenHour logo (the sun and its rays over the horizon, as in
// src/icons.ts) and saves them as PNGs in assets/icons/. Run after changing the design:
//   node tools/icons.mjs
// Needs Chromium: npx playwright install chromium
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const out = new URL('../assets/icons/', import.meta.url);
mkdirSync(out, { recursive: true });

// The logo's geometry (viewBox 0 0 64 32), as in src/icons.ts.
const rays = [-72, -48, -24, 0, 24, 48, 72]
  .map((a) => `<path d="M32 13V${a % 48 ? 7 : 3.5}" transform="rotate(${a} 32 30)"/>`)
  .join('');
const sun = `<g fill="none" stroke="#f0b04a" stroke-width="2.2" stroke-linecap="round"><g>${rays}</g>` +
  `<path d="M19.5 29.5a12.5 12.5 0 0 1 25 0Z" fill="#eeae4b" stroke="none"/><path d="M8 30h48"/></g>`;

/**
 * One square icon. `share` is how much of the width the logo takes: Android may crop a maskable icon
 * to a circle, so its logo stays inside the middle 80% (the "safe zone"); iPhones round the corners
 * themselves, so every icon is a full square with no transparency.
 */
const svg = (size, share) => {
  const w = size * share;
  const h = w / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a3f4c"/><stop offset="1" stop-color="#2f1f29"/></linearGradient></defs>
  <rect width="${size}" height="${size}" fill="url(#sky)"/>
  <svg x="${(size - w) / 2}" y="${(size - h) / 2 + size * 0.03}" width="${w}" height="${h}" viewBox="0 0 64 32">${sun}</svg>
</svg>`;
};

const icons = [
  ['icon-192.png', 192, 0.72],
  ['icon-512.png', 512, 0.72],
  ['maskable-512.png', 512, 0.58],
  ['apple-touch-icon.png', 180, 0.68],
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, size, share] of icons) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0">${svg(size, share)}</body></html>`);
  await page.locator('svg').first().screenshot({ path: new URL(name, out).pathname.replace(/^\/([A-Za-z]:)/, '$1'), omitBackground: false });
  console.log('assets/icons/' + name);
}
await browser.close();
