import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
const b = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  p.on('console', (msg) => console.log(msg.text().slice(0, 300)));
  p.on('pageerror', (e) => console.log(e.message.slice(0, 300)));
  await p.goto(pathToFileURL('dist/GoldenHour.html').href);
  await p.waitForSelector('#loading', { state: 'hidden', timeout: 20000 });
  const snap = async (name) => {
    await p.screenshot({ path: 'dist/' + name + '.jpg', quality: 88, timeout: 55000 });
    console.log(name);
  };
  await snap('full');
  if (process.argv[2]) {
    await p.click('#area');
    await p.waitForTimeout(2500);
    await snap('area');
    await p.setViewportSize({ width: 390, height: 844 });
    await p.click('#park');
    await p.waitForTimeout(2600);
    await snap('mobile');
  }
} finally {
  await b.close();
}
