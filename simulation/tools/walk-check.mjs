import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';

const mod = await build({
  stdin: {
    contents:
      "export * from './promenade/path.ts';export {park,roads,segDist,width} from './district.ts';export {inside} from './solar.ts'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { length, at, heading, spots, inside, park, roads, segDist, width } = await import(
  'data:text/javascript;base64,' + Buffer.from(mod.outputFiles[0].contents).toString('base64')
);
const walkways = roads.filter((r) => width(r.type) < 3 && r.p.some(([x, y]) => Math.hypot(x, y) < 175));
const segments = walkways.flatMap((r) => r.p.slice(1).map((v, i) => [r.p[i], v]));
assert(length > 320 && length < 340);
assert(at(0).distanceTo(at(length)) < 1e-5);
let maxOffset = 0;
for (let m = 0; m < length; m += 0.25) {
  const v = at(m),
    p = [v.x, -v.z];
  assert(inside(p, park), 'outside park at ' + m);
  assert(heading(m, 1.67).length() > 0.99);
  const d = Math.min(...segments.map(([a, b]) => segDist(p, a, b)));
  maxOffset = Math.max(d, maxOffset);
}
console.log('Loop length', length, 'm. Maximum centreline offset', maxOffset, 'm.');
assert(maxOffset < 1.15, 'route extends past a walking path');
assert(spots.length === 6);
for (const s of spots) assert(at(s.distance).distanceTo(s.v) < 7);
const b = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-crash-reporter', '--no-zygote', '--single-process'],
});
try {
  const p = await b.newPage({ viewport: { width: 440, height: 720 }, hasTouch: true, offline: true });
  const errors = [];
  p.on('console', (e) => {
    if (e.type() === 'error') errors.push(e.text().slice(0, 300));
  });
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(pathToFileURL('dist/GoldenHour-Walk.html').href + '?still');
  await p.waitForSelector('[data-ready]', { timeout: 60000 });
  const wait = () =>
    p.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
    );
  const shot = async (n) => {
    await wait();
    return p.screenshot({
      quality: 91,
      type: 'jpeg',
      path: process.env.GH_CAPTURE ? process.env.GH_CAPTURE + '/' + n + '.jpg' : undefined,
      timeout: 45000,
    });
  };
  if (process.env.GH_CAPTURE) await mkdir(process.env.GH_CAPTURE, { recursive: true });
  const entry = await shot('entry');
  await p.keyboard.press('h');
  assert(!entry.equals(await shot('hidden')));
  await p.keyboard.press('h');
  await p.keyboard.press('b');
  const first = await shot('0000');
  for (let i = 1; i <= 6; i++) {
    await p.keyboard.press('b');
    const frame = await shot('000' + i);
    assert.equal(first.equals(frame), i === 6);
  }
  await p.keyboard.press('r');
  assert(entry.equals(await shot('reset')));
  await p.tap('#play');
  await p.waitForTimeout(700);
  assert(!entry.equals(await shot('moving')));
  await p.keyboard.press('Space');
  await p.keyboard.press('r');
  await p.keyboard.press('d');
  for (let i = 0; i < 6; i++) await wait();
  assert(!entry.equals(await shot('day')));
  await p.keyboard.press('v');
  for (let i = 0; i < 9; i++) await wait();
  await shot('overhead');
  assert.deepEqual(errors, []);
  console.log(
    'Passed offline WebGL, overlay toggle, bench cycle, reset, tap, pause and daylight checks.',
  );
} finally {
  await b.close();
}
