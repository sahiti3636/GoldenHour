import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
const dir = process.env.GH_CAPTURE || 'dist/winter';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const p = await browser.newPage({
    viewport: { width: 490, height: 790 },
    hasTouch: true,
    offline: true,
  });
  const errors = [];
  p.on('console', (e) => {
    if (e.type() === 'error') {
      errors.push(e.text().slice(0, 450));
      console.log(errors.at(-1));
    }
  });
  p.on('pageerror', (e) => {
    errors.push(e.message);
    console.log(e.message);
  });
  await p.goto(pathToFileURL('dist/GoldenHour-Walk.html').href + '?still');
  await p.waitForSelector('[data-ready]', { timeout: 90000 });
  const photo = p.locator('#photos');
  const wait = async (n = 2) =>
    p.evaluate(async (n) => {
      while (n-- > 0) await new Promise((r) => requestAnimationFrame(r));
    }, n);
  const shot = async (n) => {
    await wait();
    console.log(n, await p.locator('#road').innerText(), await photo.getAttribute('href'));
    return p.screenshot({ type: 'jpeg', quality: 94, path: dir + '/' + n + '.jpg' });
  };
  const entry = await shot('winter');
  await p.tap('#street');
  await shot('street');
  const href = await photo.getAttribute('href');
  assert.match(href, /google.com.*map_action=pano.*viewpoint=12.9/);
  await p.tap('#next');
  await wait();
  assert.notEqual(href, await photo.getAttribute('href'));
  await p.mouse.move(310, 340);
  await p.mouse.down();
  await p.mouse.move(160, 355);
  await p.mouse.up();
  await shot('across');
  await p.tap('#return');
  await p.touchscreen.tap(205, 603);
  await photo.waitFor({ state: 'visible' });
  await shot('path');
  await p.keyboard.press('Escape');
  await p.mouse.click(116, 201);
  await photo.waitFor({ state: 'visible' });
  await shot('building');
  await p.keyboard.press('Escape');
  await p.tap('#weather');
  await wait(10);
  const clear = await shot('clear');
  assert(!entry.equals(clear));
  assert.equal(await p.locator('#weather').getAttribute('aria-pressed'), 'false');
  await p.setViewportSize({ width: 1072, height: 660 });
  await p.keyboard.press('f');
  await p.keyboard.press('d');
  await wait(13);
  await shot('day');
  await p.click('#street');
  await shot('daystreet');
  assert.deepEqual(errors, []);
  console.log(
    'Offline access, road, path and facade picks, street movement, Google URL, fog and daylight passed',
  );
} finally {
  await browser.close();
}
