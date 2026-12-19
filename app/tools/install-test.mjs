// Checks the installable app in Chromium, served from this computer like a website. Run after npm run build:
//   npm run test:install
// Needs Chromium: npx playwright install chromium
import { chromium, devices } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const PORT = 5199;
const url = `http://127.0.0.1:${PORT}/`;
const server = spawn(process.execPath, ['build.mjs', '--serve'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => String(d).includes(`:${PORT}`) && ok());
  server.on('exit', (code) => fail(new Error('server stopped: ' + code)));
});

const profile = mkdtempSync(join(tmpdir(), 'gh-install-'));
const results = [];
const check = (name, pass, detail = '') => {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
};
try {
  // A normal (not incognito) profile, as on a phone: browsers do not install apps from incognito.
  const context = await chromium.launchPersistentContext(profile, { viewport: { width: 390, height: 844 }, args: ['--enable-unsafe-swiftshader'] });
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(120000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('#phone[data-screen=setup]');

  const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel=manifest]').href)).json());
  check('The manifest names the app and opens it full screen', manifest.name === 'GoldenHour' && manifest.display === 'standalone' && manifest.start_url === './');
  check('Icons for Android (192, 512, maskable)', ['192x192', '512x512'].every((s) => manifest.icons.some((i) => i.sizes === s)) && manifest.icons.some((i) => i.purpose === 'maskable'));
  const apple = await page.evaluate(async () => {
    const link = document.querySelector('link[rel=apple-touch-icon]');
    return link && (await fetch(link.href)).ok && document.querySelector('meta[name=apple-mobile-web-app-capable]')?.content === 'yes';
  });
  check('Icon and full-screen settings for iPhone', apple);

  const active = await page.evaluate(() => navigator.serviceWorker.ready.then((r) => !!r.active));
  check('The service worker starts', active);
  await page.reload();
  await page.waitForSelector('#phone[data-screen=setup]');
  check('The service worker looks after the page', await page.evaluate(() => !!navigator.serviceWorker.controller));

  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  check('Chrome can install it', installabilityErrors.length === 0, installabilityErrors.map((e) => e.errorId).join(', ') || 'no problems reported');

  // No signal at all: the app still opens, and still plans (the planner runs on the phone).
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('#phone[data-screen=setup]');
  check('With no signal, the app still opens', true);
  await page.click('button[type=submit]');
  await page.waitForSelector('#phone[data-screen=map]');
  await page.waitForSelector('#mapLoad', { state: 'hidden' });
  await page.locator('[data-act="plan"]:visible').last().click();
  await page.waitForSelector('#phone[data-screen=plan]');
  const meet = (await page.locator('.meet b').innerText()).trim();
  check('With no signal, it still makes a plan', meet === 'Meet at Courtyard', meet);
  await context.setOffline(false);

  // The install button appears when the browser offers an install, and asks the browser.
  await page.goto(url + '#setup');
  await page.waitForSelector('#phone[data-screen=setup]');
  const asked = await page.evaluate(() => {
    window.__asked = false;
    const e = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(e, { prompt: async () => (window.__asked = true), userChoice: Promise.resolve({ outcome: 'accepted' }) });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  await page.waitForSelector('.hero .install');
  check('"Install app" appears when the browser offers it', asked);
  await page.click('.hero .install');
  await page.waitForFunction(() => window.__asked === true);
  check('Tapping it opens the browser\'s own install prompt', true);
  check('No errors on the page', errors.length === 0, errors.join(' | '));
  await context.close();

  // iPhone: no install prompt exists, so the button shows the Share > Add to Home Screen steps.
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const iphone = await browser.newContext({ ...devices['iPhone 13'] });
  const ip = await iphone.newPage();
  await ip.goto(url);
  await ip.waitForSelector('.hero .install');
  await ip.click('.hero .install');
  const steps = await ip.locator('.steps').innerText();
  check('On iPhone, "Install app" shows how to add it to the Home Screen', /Add to Home Screen/.test(steps));
  await ip.click('[data-act="install-later"]');
  check('"Not now" hides the button', (await ip.locator('.hero .install').count()) === 0);
  await browser.close();
} finally {
  server.kill();
  rmSync(profile, { recursive: true, force: true });
}
console.log(results.every(Boolean) ? '\nAll install checks passed.' : '\nSome install checks failed.');
process.exit(results.every(Boolean) ? 0 : 1);
