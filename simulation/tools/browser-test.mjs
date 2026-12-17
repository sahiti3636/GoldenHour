import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
const browser = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 130));
  });
  await page.goto(pathToFileURL('dist/GoldenHour.html').href);
  await page.waitForSelector('#loading', { state: 'hidden' });
  const shot = async (name) => {
    if (process.env.GH_CAPTURE)
      await page.screenshot({
        path: process.env.GH_CAPTURE + '/' + name + '.jpg',
        quality: 92,
        timeout: 45000,
      });
  };
  const click = (s) => page.locator(s).click();
  const time = async (m) => await page.locator('#slider').fill(String(m));
  await page.locator('#date').fill('2026-12-17');
  await shot('park');
  await click('#arc');
  await shot('arc');
  await click('#arc');
  await click('[aria-label="Bench 42"]');
  await time(1034);
  assert.equal(await page.textContent('#status'), 'DIRECT SUN POSSIBLE');
  await time(1035);
  assert.equal(await page.textContent('#status'), 'BUILDING SHADE');
  await shot('spot');
  await click('[aria-label="Bench 37"]');
  assert.equal(await page.textContent('#status'), 'DIRECT SUN POSSIBLE');
  console.log('Bench timing passed');
  await click('#layers');
  await click('#trees');
  await click('#all');
  await click('#layerPanel button');
  await page.waitForFunction(
    () => document.querySelectorAll('#markers button:not([hidden])').length >= 60,
  );
  console.log('Layers passed');
  await click('#info');
  const dl = page.waitForEvent('download');
  await click('#export');
  const file = await dl;
  const payload = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.equal(payload.spots.length, 67);
  assert.equal(payload.sunIntervals.length, 67);
  assert.equal(payload.sunIntervals[41].intervals.at(-1).endMin, 1035);
  console.log('Export passed');
  await click('#about h2 button');
  await click('#play');
  await page.waitForFunction(() => Number(document.querySelector('#slider').value) > 1035);
  await click('#play');
  await page.locator('#date').fill('2026-06-21');
  await time(500);
  await click('#area');
  await page.waitForSelector('#bearing', { state: 'visible' });
  await page.waitForTimeout(1800);
  await shot('district');
  await click('#returnPark');
  await page.waitForSelector('#bearing', { state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log('Time, date, district and return passed');
} finally {
  await browser.close();
}
