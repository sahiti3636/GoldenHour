import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const b = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message.slice(0, 200));
  });
  p.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 300));
  });
  await p.goto(pathToFileURL('dist/GoldenHour.html').href);
  await p.waitForSelector('#loading', { state: 'hidden' });
  const snap = async (name) => {
    if (process.env.GH_CAPTURE)
      await p.screenshot({ path: process.env.GH_CAPTURE + '/' + name + '.jpg', quality: 93 });
  };
  await snap('air');
  async function spot(x, y, name) {
    await p.waitForTimeout(600);
    console.log(
      'at',
      x,
      y,
      await p.evaluate(([x, y]) => document.elementFromPoint(x, y).outerHTML.slice(0, 90), [x, y]),
    );
    await p.mouse.click(x, y);
    await p.waitForSelector('#streetPanel', { state: 'visible', timeout: 12000 });
    await p.waitForTimeout(380);
    const link = new URL(await p.getAttribute('#photos', 'href'));
    console.log(name, await p.textContent('#address'), link.searchParams.get('viewpoint'));
    assert.equal(link.searchParams.get('map_action'), 'pano');
    const [lat, lon] = link.searchParams.get('viewpoint').split(',').map(Number);
    assert(Math.hypot((lat - 12.9110991) * 110630, (lon - 77.6405108) * 108526) <= 1000);
    if (name === 'facade') assert.match(await p.textContent('#address'), /Satellite estimate/);

    await snap(name);
    await p.mouse.move(840, 485);
    await p.mouse.down();
    await p.mouse.move(520, 440, { steps: 3 });
    await p.mouse.up();
    assert.notEqual(await p.getAttribute('#photos', 'href'), link.href);
    await p.click('#next');
    if (name === 'road')
      assert.notEqual(
        new URL(await p.getAttribute('#photos', 'href')).searchParams.get('viewpoint'),
        link.searchParams.get('viewpoint'),
      );
    await snap(name + 'Ahead');
    await p.click('#back');
    await p.waitForSelector('#streetPanel', { state: 'hidden' });
  }
  await p.click('#street');
  await p.click('#photoMode');
  await p
    .context()
    .route('https://www.google.com/maps/**', (route) => route.fulfill({ body: 'URL check' }));
  const opened = p.context().waitForEvent('page');
  await p.mouse.click(780, 245);
  const child = await opened;
  await child.waitForLoadState();
  assert.match(child.url(), /map_action=pano/);
  await child.close();
  console.log('Direct photo link passed');
  await spot(780, 245, 'facade');
  await p.click('#street');
  await spot(630, 430, 'path');
  await spot(882, 200, 'road');
  await p.click('#area');
  await p.waitForSelector('#bearing', { state: 'visible' });
  await p.waitForTimeout(1600);
  await spot(525, 415, 'districtWalk');
  await p.setViewportSize({ width: 390, height: 844 });
  await p.click('#park');
  await p.waitForTimeout(2000);
  await p.click('#street');
  await p.mouse.click(220, 410);
  await p.waitForSelector('#streetPanel', { state: 'visible', timeout: 5000 });
  await snap('walkMobile');
  await p.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log('Street tests passed');
} finally {
  await b.close();
}
