// Renders the app's photography from the simulation's evening scene.
// The simulation source is read and instrumented in memory. It is never written to.
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readFileSync as read, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../simulation');
const out = process.env.STILLS_OUT || resolve(import.meta.dirname, '../assets');
mkdirSync(out, { recursive: true });

const hook = `
Object.assign(window, { still: (eye, look, o = {}) => {
  street.leave(); selected = null; run = false; tour.visible = ribbon.visible = false;
  dusk = goal = o.dusk ?? 0.4; mist = fogGoal = o.mist ?? 0.35; mood(); pose();
  sun.position.set(...(o.sun ?? [40, 52, -190]));
  sun.color.set(o.tone ?? 0xffa04a); sun.intensity = o.power ?? 9;
  fill.intensity *= o.fill ?? 1;
  trees.mats.forEach((m) => m.color.setRGB(...(o.leaf ?? [2.5, 1.3, 0.42])));
  garden.mat.color.setRGB(...(o.leaf ?? [1.9, 1.25, 0.5]));
  renderer.shadowMap.needsUpdate = true;
  camera.position.set(eye[0], eye[2], -eye[1]);
  camera.lookAt(look[0], look[2], -look[1]);
  camera.fov = o.fov ?? 46; camera.updateProjectionMatrix();
  skybox.position.copy(camera.position);
  updateTrim(eye[0], eye[1], 200);
  renderer.render(scene, camera);
  const c = document.createElement('canvas');
  c.width = canvas.width; c.height = canvas.height;
  const x = c.getContext('2d');
  x.drawImage(canvas, 0, 0);
  const grade = o.grade ?? 1;
  x.globalCompositeOperation = 'soft-light';
  x.fillStyle = 'rgba(255,166,74,' + 0.62 * grade + ')';
  x.fillRect(0, 0, c.width, c.height);
  x.globalCompositeOperation = 'screen';
  const g = x.createRadialGradient(c.width * 0.42, c.height * 0.3, 0, c.width * 0.42, c.height * 0.3, c.width * 0.62);
  g.addColorStop(0, 'rgba(255,176,84,' + 0.42 * grade + ')');
  g.addColorStop(1, 'rgba(255,150,60,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
} });
canvas.dataset.ready = '1';`;

const { outputFiles } = await build({
  absWorkingDir: root,
  entryPoints: ['promenade/scene.ts'],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  loader: { '.jpg': 'dataurl' },
  plugins: [
    {
      name: 'instrument',
      setup(b) {
        b.onLoad({ filter: /promenade\/scene\.ts$/ }, ({ path }) => {
          const source = read(path, 'utf8');
          const mark = "canvas.dataset.ready = '1';";
          if (!source.includes(mark)) throw Error('Scene changed: ready marker not found');
          return { contents: source.replace(mark, () => hook), loader: 'ts' };
        });
      },
    },
  ],
});
const html = read(root + '/promenade/index.html', 'utf8').replace('/*bundle*/', () =>
  outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'),
);

export const benchView = ([x, y], { turn = 0, back = 5.2, side = 0, up = 1.75, aim = 0.9 } = {}) => {
  const a = 0.2 + turn; // clockwise from north, towards the low sun
  const e = Math.sin(a), n = Math.cos(a);
  return [
    [x - e * back + n * side, y - n * back - e * side, up],
    [x + e * 4, y + n * 4, aim],
  ];
};
const shots = process.env.SHOTS
  ? (await import(resolve(process.env.SHOTS))).default(benchView)
  : (await import('./shots.mjs')).default(benchView);

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error(e.message));
  const file = resolve(out, '.stills.html');
  await page.route('http://stills.local/**', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  for (const { name, size, view, look } of shots) {
    await page.setViewportSize({ width: size[0], height: size[1] });
    await page.goto('http://stills.local/?still&fog=0.35');
    await page.waitForSelector('[data-ready]', { timeout: 90000 });
    const url = await page.evaluate(([v, l]) => window.still(...v, l), [view, look ?? {}]);
    writeFileSync(resolve(out, name + '.jpg'), Buffer.from(url.split(',')[1], 'base64'));
    console.log(name);
  }
} finally {
  await browser.close();
}
