// Walks the six screens in Chromium. Run after npm run build.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch({
  args: process.platform === 'darwin' ? ['--use-angle=metal', '--ignore-gpu-blocklist'] : ['--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-17T07:40:00+05:30'));
  const url = new URL('../dist/index.html', import.meta.url).href;
  await page.goto(url);
  const act = (a, v) => page.locator(`[data-act="${a}"]${v ? `[data-v="${v}"]` : ''}:visible`).last().click();
  const at = (name) => page.waitForSelector(`#phone[data-screen=${name}]`);
  const has = async (text) => assert.ok((await page.locator('#phone').innerText()).includes(text), 'Missing: ' + text);
  const find = async () => {
    await page.click('button[type=submit]');
    await at('map');
    await page.waitForSelector('#mapLoad', { state: 'hidden' });
    await page.waitForSelector('.pin.chosen .disc');
  };

  // Names are escaped, and a bad window is refused.
  await act('add');
  await page.fill('[name=name]', '<img src=x>');
  await page.fill('[name=until]', '07:00');
  await act('close');
  await act('add');
  await page.fill('[name=name]', '<i>Dev</i>');
  await page.fill('[name=until]', '07:00');
  await page.click('#friendForm .main');
  await has('Back by must be later');
  await page.fill('[name=until]', '09:00');
  await page.click('#friendForm .main');
  await has('<i>Dev</i>');
  await page.locator('.friends button').last().click();
  await act('remove');
  assert.equal(await page.locator('.friends li').count(), 3);

  await find();
  await page.locator('#slider').fill('520');
  assert.match(await page.locator('.pin[aria-label^=Courtyard]').getAttribute('class'), /shaded/);
  await page.locator('#slider').fill('496');
  await page.locator('.pin.chosen .disc').click();
  await at('spot');
  await has('shade at 8:31 am');
  await act('meet');
  await at('plan');
  await has('Meet at Courtyard');

  await act('late');
  await act('late-check');
  await at('late');
  await has('Kabir is 6 min late');
  await act('accept');
  await at('plan');
  await has('Meet at Central Walk');
  await page.reload();
  await at('plan');
  await has('Meet at Central Walk');

  // Bench taken: one tap moves the plan to another bench, and says why.
  await act('taken');
  await act('taken-yes');
  await at('plan');
  await has('The central walk is taken. Moving to the');
  assert.ok(!(await page.locator('#phone').innerText()).includes('Meet at Central Walk'));
  await page.reload();
  await at('plan');
  await has('The central walk is taken.');

  await act('go', 'map');
  await at('map');
  await act('go', 'setup');
  await find();
  await act('plan');
  await act('late');
  await act('late-check');
  await act('keep');
  await at('short');
  await has('Only 9 sunny minutes');
  await act('times');
  assert.ok((await page.locator('[data-act=shift]').count()) > 0);
  await page.keyboard.press('Escape');
  await act('shorten');
  await at('plan');
  await has('9 min break');

  // Reporting shade (planning ahead) never moves the group by itself.
  await act('check');
  await has('Is it in direct sun right now, at 7:40 am?');
  await act('report-yes');
  await at('short');
  await act('switch');
  await at('plan');

  // A sun check: kept with the prediction for 7:40 am, and counted under Prediction checks.
  await act('check');
  await page.locator('[data-act="check-yes"][data-v="sun"]').click();
  await act('check');
  await page.locator('[data-act="check-yes"][data-v="shade"]').click();
  await page.goto(url + '#map');
  await at('map');
  await act('layers');
  await act('checks');
  await has('Prediction checks');
  await has('2 checks.');
  assert.equal(await page.locator('.checklist li').count(), 2);
  await page.keyboard.press('Escape');
  await at('map').catch(() => {});

  for (const mode of ['run', 'destination']) {
    await page.goto(url + '#setup');
    await at('setup');
    await act('mode', mode);
    await find();
    await act('plan');
    await page.waitForSelector('#phone[data-screen=plan],#phone[data-screen=short]');
    await has(mode === 'run' ? 'Run 2 km first' : 'in the sun');
  }
  // Street view: choose a place, look, walk, change the time, and come back.
  await page.goto(url + '#setup');
  await act('mode', 'break');
  await find();
  await act('street');
  await has('Tap a road, path or building');
  await act('street');
  assert.equal(await page.locator('#hint').isVisible(), false);
  await act('street');
  await act('street-here');
  await page.waitForSelector('#phone.looking');
  const photo = async () => new URL(await page.locator('#streetPhoto').getAttribute('href')).searchParams;
  const first = await photo();
  assert.equal(first.get('map_action'), 'pano');
  await page.waitForTimeout(1700);
  await page.mouse.move(120, 300);
  await page.mouse.down();
  await page.mouse.move(260, 320, { steps: 4 });
  await page.mouse.up();
  assert.notEqual((await photo()).get('heading'), first.get('heading'));
  assert.equal((await photo()).get('viewpoint'), first.get('viewpoint'));
  await act('step', '1');
  const moved = (await photo()).get('viewpoint');
  assert.notEqual(moved, first.get('viewpoint'));
  await page.keyboard.press('w');
  assert.notEqual((await photo()).get('viewpoint'), moved);
  await page.locator('#slider').fill('720');
  await has('12:00 pm');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#phone.looking').count(), 0);
  await page.waitForSelector('.pin.chosen .disc');
  // A tap on the ground goes there. A tap on a photo pick opens Google instead.
  await page.waitForTimeout(400);
  await act('street');
  await page.mouse.click(200, 330);
  await page.waitForSelector('#phone.looking');
  await act('street-exit');
  await page.context().route('https://www.google.com/**', (r) => r.fulfill({ body: 'ok' }));
  await act('street');
  await act('photos');
  const opened = page.context().waitForEvent('page');
  await page.mouse.click(200, 330);
  const tab = await opened;
  await tab.waitForURL(/map_action=pano/);
  await tab.close();
  assert.equal(await page.locator('#phone.looking').count(), 0);

  // Looks and fog are remembered, and never touch the sun times.
  const pinsNow = () => page.locator('.pin').evaluateAll((all) => all.map((p) => p.className + p.getAttribute('aria-label')));
  await page.locator('#slider').fill('520');
  const lit = await pinsNow();
  await act('looks');
  for (const look of ['dark', 'festive']) {
    await act('look', look);
    await page.waitForTimeout(900);
    assert.deepEqual(await pinsNow(), lit);
  }
  await act('fog');
  await page.reload();
  await at('map');
  await act('looks');
  assert.equal(await page.locator('[data-act=look][data-v=festive]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-act=fog]').getAttribute('aria-checked'), 'true');
  await act('look', 'light');
  await act('fog');

  // On your own: a round, a later departure, another route, then the walk itself.
  await page.goto(url + '#setup');
  await at('setup');
  await act('who', 'solo');
  await act('mode', 'round');
  await page.click('button[type=submit]');
  await at('map');
  assert.equal(await page.locator('.actor').count(), 1);
  await act('plan');
  await at('round');
  await has('min in the sun');
  const leave = page.locator('.departures button').first();
  await leave.click();
  assert.equal(await leave.getAttribute('aria-pressed'), 'true');
  await has('8:00 am');
  const other = await page.locator('.others b').first().innerText();
  await page.locator('.others button').first().click();
  assert.equal(await page.locator('.name').innerText(), other);
  await act('preview');
  await page.waitForSelector('#phone.street');
  await page.waitForTimeout(600);
  await act('view');
  await page.goBack();
  await at('round');
  await act('start');
  await at('map');
  await page.clock.setFixedTime(new Date('2026-12-17T07:48:00+05:30'));
  await page.waitForFunction(() => document.querySelector('#liveTime').textContent === '8:00');
  await act('live-pause');
  await page.clock.setFixedTime(new Date('2026-12-17T07:53:00+05:30'));
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#liveTime').innerText(), '8:00');
  await act('live-pause');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#liveTime').textContent === '8:00');
  await act('live-end');
  await has('8 min');
  await act('end');
  await at('setup');

  // Solo walk to a chosen spot uses the same planner as a group of one.
  await act('mode', 'destination');
  await page.selectOption('#dest', 'garden');
  await find();
  await act('plan');
  await at('plan');
  await has('Your walk');
  await act('late');
  await act('late-check');
  await at('late');
  await has('You are 6 min late');
  // A window with no room explains itself.
  await page.goto(url + '#setup');
  await act('mode', 'round');
  await page.fill('#soloUntil', '08:05');
  await page.locator('#soloUntil').blur();
  await page.click('button[type=submit]');
  await at('round');
  await has('needs');
  await act('go', 'setup');
  await page.fill('#soloUntil', '09:30');
  await page.locator('#soloUntil').blur();
  await page.click('button[type=submit]');
  await at('map');
  await act('plan');
  await at('round');

  // Nothing sticks out sideways on a narrow phone.
  await page.setViewportSize({ width: 340, height: 640 });
  await act('go', 'map');
  await at('map');
  await act('street');
  await act('street-here');
  await page.waitForSelector('#phone.looking');
  await act('looks');
  const out = await page.evaluate(() => [...document.querySelectorAll('.dock *, #looks, #looks *, #steps, #steps *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > 341 || b.left < -1); }).map((e) => e.id || e.className));
  assert.deepEqual(out, []);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await act('street-exit');
  await act('plan');
  await at('round');
  const wide = await page.evaluate(() => [...document.querySelectorAll('#screen *')].filter((e) => e.getBoundingClientRect().right > 341).map((e) => e.className));
  assert.deepEqual(wide, []);
  const emoji = await page.evaluate(() => /\p{Extended_Pictographic}/u.test(document.body.innerText.replaceAll('©', '')));
  assert.equal(emoji, false);
  assert.deepEqual(errors, []);
  console.log('Browser test passed');
} finally {
  await browser.close();
}
