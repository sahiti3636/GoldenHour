import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
const b = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const p = await b.newPage({ viewport: { width: 1152, height: 744 } });
  p.on('console', (e) => {
    if (['warning', 'error'].includes(e.type())) console.log(e.text().slice(0, 700));
  });
  p.on('pageerror', (e) => console.log(e.message.slice(0, 250)));
  await p.goto(pathToFileURL('dist/GoldenHour-Walk.html').href + '?still&' + (process.argv[2] || ''));
  await p.waitForSelector('[data-ready]', { timeout: 60000 });
  const shot = async (n) => {
    await p.screenshot({
      path: (process.env.GH_CAPTURE || 'dist') + '/' + n + '.jpg',
      quality: 93,
      timeout: 45000,
    });
    console.log(n);
  };
  await shot('vista');
  await p.setViewportSize({ width: 520, height: 900 });
  await shot('vertical');
  if (!process.argv[3]) {
    await p.keyboard.press('d');
    await p.waitForTimeout(5500);
    await shot('daytime');
    await p.keyboard.press('v');
    await p.waitForTimeout(5700);
    await shot('above');
    await p.keyboard.press('b');
    await p.waitForTimeout(500);
    await shot('seat');
  }
} finally {
  await b.close();
}
