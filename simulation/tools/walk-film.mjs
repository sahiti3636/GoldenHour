import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
const dir = process.env.GH_CAPTURE || 'dist/frames';
await mkdir(dir, { recursive: true });
const b = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const page = await b.newPage({ viewport: { width: 560, height: 896 } });
  page.on('console', (e) => {
    if (e.type() === 'error') console.log(e.text().slice(0, 700));
  });
  page.on('pageerror', (e) => console.log(e.message.slice(0, 250)));
  await page.goto(pathToFileURL('dist/GoldenHour-Walk.html').href + '?still&capture');
  await page.waitForSelector('[data-ready]', { timeout: 60000 });
  const frame = async (i, params) => {
    const data = await page.evaluate((params) => window.renderWalk(...params), params);
    await writeFile(
      dir + '/' + String(i).padStart(4, '0') + '.jpg',
      Buffer.from(data.split(',')[1], 'base64'),
    );
    if (i % 10 === 0) console.log(i, Date.now());
  };
  if (process.argv.includes('--test')) {
    for (const [i, p] of [
      [5, 15.6, 0, 1],
      [10, 10, 4, 1],
      [165, 2.2, 0, 0],
      [169, 2.2, 3, 0],
      [158, 6, 0, 1],
      [144, 98, 0, 0],
      [60, 13, 0, 1],
      [180, 5, 0, 1],
      [48, 22, 0, 0],
      [6, 145, 0, 0],
    ].entries())
      await frame(i, p);
  } else {
    for (let i = 0; i < 144; i++) {
      const t = i / 18;
      // Four continuous camera moves, sampled at fixed times for consistent offline playback.
      if (t < 3) await frame(i, [5 + t * 1.34, 15.6 - 1.6 * t, t, 1]);
      else if (t < 5) await frame(i, [12 + (t - 3) * 1.34, 1.72, t, 1, 0, 0.063]);
      else if (t < 6.5) await frame(i, [5, 2.6 - (t - 5) * 0.35, t, 1, 0.12 * (t - 5), 0, true]);
      else
        await frame(i, [5, 1.68, t, 0.84, 55 - (t - 6.5) * 81, 0, false, [-42 + (t - 6.5) * 1.34, -86]]);
    }
  }
} finally {
  await b.close();
}
