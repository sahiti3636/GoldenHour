// Record a deterministic daylight sweep from the standalone build.
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
const dir = process.argv[2] || 'dist/frames';
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await p.goto(pathToFileURL('dist/GoldenHour.html').href);
  await p.waitForSelector('#loading', { state: 'hidden' });
  await p.locator('#date').fill('2026-12-17');
  await p.locator('#arc').click();
  await p.mouse.move(2, 2);
  for (let i = 0; i <= 144; i++) {
    await p.evaluate(
      async (minute) => {
        const range = document.querySelector('#slider');
        range.value = minute;
        range.dispatchEvent(new Event('input'));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      },
      String(Math.round(404 + (668 * i) / 144)),
    );
    await p.screenshot({ path: dir + '/' + String(i).padStart(3, '0') + '.jpg', quality: 94 });
    if (i % 16 === 0) console.log(i, Date.now());
  }
} finally {
  await browser.close();
}
