import * as T from 'three';
import { atmosphere } from './environment.ts';
import { walking } from './walk.ts';
import { updateTrim } from './frontage.ts';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createIcons,
  createElement,
  Trees,
  Footprints,
  ArrowUp,
  ArrowDown,
  ExternalLink,
  Radar,
  Layers,
  Info,
  Maximize,
  MapPin,
  Plus,
  Minus,
  LocateFixed,
  Orbit,
  X,
  Download,
  Scan,
  Play,
  Pause,
  CalendarDays,
  Sun,
  Navigation,
  Sunrise,
  Sunset,
  Armchair,
} from 'lucide';
import { accents, forest, makeScene, ring, setTrees } from './scenery.ts';
import { trajectory } from './trajectory.ts';
import { benches, core, buildings } from './district.ts';
import { daylight, sunAt, intervalsForSpot } from './solar.ts';
const $ = (id: string) => document.getElementById(id)!;
const input = (id: string) => $(id) as HTMLInputElement;
const bind = (id: string, fn: () => void) => {
  $(id).onclick = fn;
};
createIcons({
  icons: {
    Trees,
    Footprints,
    ArrowUp,
    ArrowDown,
    ExternalLink,
    Radar,
    Layers,
    Info,
    Maximize,
    MapPin,
    Plus,
    Minus,
    LocateFixed,
    Orbit,
    X,
    Download,
    Scan,
    Play,
    CalendarDays,
    Sun,
    Navigation,
    Sunrise,
    Sunset,
  },
  nameAttr: 'data-icon',
});
document
  .querySelectorAll('button[title]')
  .forEach((el) => el.setAttribute('aria-label', el.getAttribute('title')!));
const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(41, 1, 1, 9000);
const canvas = document.createElement('canvas');
if (
  !canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' })
) {
  $('loading').textContent =
    'This model needs WebGL 2. Enable hardware acceleration or open the file in a current browser.';
  throw Error('WebGL 2 is unavailable');
}
const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
$('viewport').append(canvas);
const V = T.Vector3;
const controls = new OrbitControls(camera, canvas);
controls.minDistance = 30;
controls.maxDistance = 4600;
controls.maxPolarAngle = Math.PI * 0.437;
controls.screenSpacePanning = false;
controls.enableDamping = true;
controls.dampingFactor = 0.13;
controls.autoRotateSpeed = 0.68;
controls.rotateSpeed = 0.73;
const key = new T.DirectionalLight(),
  sky = new T.HemisphereLight('#c2dfff', '#dbc4ac', 1.55);
key.castShadow = true;
key.shadow.mapSize.setScalar(
  Math.min(innerWidth < 700 ? 2048 : 4096, renderer.capabilities.maxTextureSize),
);
key.shadow.bias = -0.000045;
key.shadow.normalBias = 0.105;
key.shadow.radius = 2.2;
scene.add(key, key.target, sky, makeScene());
const arc = trajectory();
scene.add(arc.group);
const fog = new T.Fog('#f8deb9', 100, 900);
scene.fog = fog;
const dome = atmosphere();
scene.add(dome);
let dirty = true,
  wide = false,
  minute = 16 * 60 + 20,
  playing = false,
  selected = -1;
const date = input('date'),
  slider = input('slider');
date.value = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
let sun = sunAt(date.value, minute);
function shadows() {
  const d = walk.active ? 0 : camera.position.distanceTo(controls.target);
  const span = Math.min(1070, Math.max(105, d * 0.73));
  const c = key.shadow.camera;
  Object.assign(c, { near: 10, far: 3650, left: -span, right: span, top: span, bottom: -span });
  c.updateProjectionMatrix();
  key.target.position.copy(walk.active ? camera.position : controls.target);
  if (span > 995) key.target.position.set(0, 0, 0);
  const alt = Math.max(0.005, sun.altitude);
  key.position
    .set(sun.e * Math.cos(alt), Math.sin(alt), -sun.n * Math.cos(alt))
    .multiplyScalar(1800)
    .add(key.target.position);
  renderer.shadowMap.needsUpdate = true;
  dirty = true;
}
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const time = (m: number) =>
  [Math.floor(m / 60), m % 60].map((v) => String(v).padStart(2, '0')).join(':');
const windows = new Map<number, ReturnType<typeof intervalsForSpot>>();
function ranges(i: number) {
  if (!windows.has(i)) windows.set(i, intervalsForSpot(benches[i].p, buildings, date.value));
  return windows.get(i)!;
}
function describe() {
  if (selected < 0) return;
  const b = benches[selected],
    periods = ranges(selected);
  $('spotName').textContent = b.name;
  $('status').textContent =
    sun.height < 5
      ? 'SUN BELOW MODEL LIMIT'
      : periods.some((r) => r.startMin <= minute && r.endMin > minute)
        ? 'DIRECT SUN POSSIBLE'
        : 'BUILDING SHADE';
  $('coords').textContent = b.lat.toFixed(5) + '° N, ' + b.lon.toFixed(5) + '° E';
  $('windows').textContent =
    periods.map((r) => time(r.startMin) + ' – ' + time(r.endMin)).join('  ·  ') || 'No clear interval';
}
function update() {
  sun = sunAt(date.value, minute);
  const mix = clamp(sun.height / 32);
  key.color.set('#ff883e').lerp(new T.Color('#fff4da'), mix);
  key.intensity = (3.3 + 1.15 * (1 - mix)) * clamp((sun.height + 0.5) / 8);
  sky.intensity = 1.25 + 0.49 * mix;
  fog.color.set('#ffba7e').lerp(new T.Color('#d7e4ed'), mix * 0.76);
  $('clock').textContent = time(minute);
  $('alt').textContent = sun.height.toFixed(1) + '°';
  $('az').textContent = sun.bearing.toFixed(0) + '°';
  slider.value = String(minute);
  slider.setAttribute('aria-valuetext', time(minute) + ' IST');
  $('cursor').style.left = (100 * (minute - +slider.min)) / (+slider.max - +slider.min) + '%';
  arc.change(date.value, sun);
  describe();
  shadows();
}
function newDay() {
  if (!date.value || !date.validity.valid) return;
  windows.clear();
  const [start, end] = daylight(date.value);
  slider.min = String(start);
  slider.max = String(end);
  minute = Math.max(start, Math.min(end, minute));
  document.querySelector('#dateBox span')!.textContent = new Date(
    date.value + 'T12:00:00Z',
  ).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  $('rise').textContent = time(start);
  $('set').textContent = time(end);
  const hours = document.querySelector('.hours')!;
  hours.querySelectorAll('i').forEach((e) => e.remove());
  $('ticks').replaceChildren();
  for (let m = Math.ceil(start / 10) * 10; m <= end; m += 10) {
    const p = (100 * (m - start)) / (end - start);
    const tick = document.createElement('i');
    tick.style.left = p + '%';
    if (m % 60 === 0) tick.className = 'major';
    $('ticks').append(tick);
    if (m % 120 === 0 && p > 11 && p < 89) {
      const label = tick.cloneNode() as HTMLElement;
      label.textContent = time(m);
      label.classList.toggle('mobileHour', m % 120 === 0 && p > 26 && p < 74);
      hours.append(label);
    }
  }
  update();
}
function play(run: boolean) {
  playing = run;
  $('play').replaceChildren(createElement(run ? Pause : Play));
  $('play').title = run ? 'Pause daylight' : 'Play daylight';
  $('play').setAttribute('aria-label', $('play').title);
}
bind('play', () => {
  if (!playing && minute >= +slider.max) {
    minute = +slider.min;
    update();
  }
  play(!playing);
});
slider.oninput = () => {
  play(false);
  minute = +slider.value;
  update();
};
date.onchange = () => {
  if (!date.value || !date.validity.valid) {
    date.value = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
  }
  newDay();
};
const cards = ['layerPanel', 'about', 'spot'];
function panel(id = '') {
  for (const c of cards) $(c).hidden = id !== c;
  if (id !== 'spot') selected = -1;
  dirty = true;
}
for (const c of cards) $(c).querySelector('button')!.onclick = () => panel();
for (const [b, c] of [
  ['layers', 'layerPanel'],
  ['info', 'about'],
])
  bind(b, () => panel($(c).hidden ? c : ''));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') panel();
});
bind('full', async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
});
if (!document.fullscreenEnabled) $('full').hidden = true;
$('counts').textContent =
  core.length.toLocaleString('en-US') +
  ' mapped buildings within 1 km by vertex, ' +
  core.filter((b) => b.heightSource.startsWith('osm')).length +
  ' with mapped floor counts. Google Open Buildings supplies 6,259 satellite estimates from 2023. The remaining 191 heights are assumed. The 67 bench locations are mapped. Trees and architectural details are illustrative.';
bind('export', async () => {
  const b = $('export') as HTMLButtonElement;
  b.disabled = true;
  const day = date.value,
    rows = [];
  try {
    for (let i = 0; i < benches.length; i++) {
      if (i % 6 === 0) {
        b.textContent = 'Calculating ' + i + ' / 67';
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      if (date.value !== day) return;
      const { p, ...spot } = benches[i];
      rows.push({ ...spot, date: day, intervals: ranges(i) });
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            {
              source: '© OpenStreetMap contributors, ODbL https://www.openstreetmap.org/copyright',
              model:
                'Buildings only, OSM floor counts, Open Buildings 2023 and assumed heights, elevation >=5 degrees, minutes from midnight IST, exclusive end',
              spots: rows.map(({ date, intervals, ...metadata }) => metadata),
              sunIntervals: rows.map(({ spotId, date, intervals, confidence }) => ({
                spotId,
                date,
                intervals,
                confidence,
              })),
            },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      ),
    );
    a.download = 'Swabhiman-' + day + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } finally {
    b.disabled = false;
    b.replaceChildren(createElement(Download), 'Save bench estimates');
  }
});
for (const [name, obj] of [
  ['edge', accents],
  ['distance', ring],
  ['trees', forest],
] as const) {
  input(name).onchange = () => {
    obj.visible = input(name).checked;
    if (obj === forest) setTrees(obj.visible);
    shadows();
    $('model').textContent = forest.visible ? 'Simulated shade' : 'Building shade · estimated';
  };
}
input('labels').onchange = input('all').onchange = () => {
  dirty = true;
};
const picks = new Map([
  [41, 'West pond'],
  [56, 'North garden'],
  [36, 'Central walk'],
  [26, 'East walk'],
]);
const pins = benches.map(({ p: [x, y], name }, i) => {
  const el = document.createElement('button');
  el.title = name;
  el.setAttribute('aria-label', name);
  el.onclick = () => {
    selected = i;
    panel('spot');
    describe();
  };
  $('markers').append(el);
  return { el, point: new V(x, 1, -y) };
});
const pt = new V();
function bearing() {
  const visible = controls.getDistance() > 1600;
  $('bearing').hidden = !visible;
  if (!visible) return;
  const line = $('guide').querySelector('line')!;
  for (const [i, el, x, z] of [
    [1, 'beacon', 0, 0],
    [2, 'sunPoint', sun.e * 1020, -sun.n * 1020],
  ] as const) {
    pt.set(x, 13, z).project(camera);
    const px = ((pt.x + 1) * innerWidth) / 2,
      py = ((1 - pt.y) * innerHeight) / 2;
    $(el).style.left = px + 'px';
    $(el).style.top = py + 'px';
    line.setAttribute('x' + i, String(px));
    line.setAttribute('y' + i, String(py));
  }
}
function project() {
  bearing();
  const used: number[][] = [];
  const dist = controls.getDistance();
  const order = [...new Set([selected, ...picks.keys(), ...pins.keys()])];
  for (const i of order) {
    if (i === -1) continue;
    const { el, point } = pins[i];
    const label = i === selected || (!arc.group.visible && input('labels').checked && picks.has(i));
    if ((!label && !input('all').checked) || dist > 1080) {
      el.hidden = true;
      continue;
    }
    pt.copy(point).project(camera);
    const x = ((pt.x + 1) * innerWidth) / 2,
      y = ((1 - pt.y) * innerHeight) / 2;
    if (pt.z > 1 || pt.z < 0 || x < 10 || x > innerWidth - 10 || y < 55 || y > innerHeight - 60) {
      el.hidden = true;
      continue;
    }
    if (
      label &&
      i !== selected &&
      (x < 60 ||
        x > innerWidth - 61 ||
        used.some(([a, b]) => Math.abs(a - x) < 131 && Math.abs(b - y) < 65))
    ) {
      el.hidden = true;
      continue;
    }
    if (label) used.push([x, y]);
    const cls = label ? 'pin' + (i === selected ? ' selected' : '') : 'point';
    if (el.className !== cls) {
      el.className = cls;
      if (label)
        el.replaceChildren(createElement(Armchair), i === selected ? benches[i].name : picks.get(i)!);
      else el.replaceChildren();
    }
    el.hidden = false;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
  }
}
type Flight = { from: T.Vector3; to: T.Vector3; a: T.Spherical; b: T.Spherical; start: number };
let flight: Flight | undefined;
function orbit(active: boolean) {
  controls.autoRotate = active;
  $('orbit').classList.toggle('on', active);
}
bind('arc', () => {
  const enabled = $('arc').classList.toggle('on');
  $('arc').setAttribute('aria-pressed', String(enabled));
  if (enabled && controls.getDistance() > 1080) view(false);
  dirty = true;
});
bind('orbit', () => orbit(!controls.autoRotate));
function fly(to: T.Vector3, d: number, tilt: number, angle: number, instant = false) {
  orbit(false);
  const a = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
  const b = new T.Spherical(d, tilt, angle);
  b.theta = a.theta + Math.atan2(Math.sin(angle - a.theta), Math.cos(angle - a.theta));
  if (instant) {
    controls.target.copy(to);
    camera.position.setFromSpherical(b).add(to);
    controls.update();
    shadows();
    return;
  }
  flight = { from: controls.target.clone(), to, a, b, start: performance.now() };
}
const lastPos = new V(),
  lastTarget = new V();
const walk = walking(
  camera,
  canvas,
  (active) => {
    flight = undefined;
    orbit(false);
    panel();
    if (active) {
      lastPos.copy(camera.position);
      lastTarget.copy(controls.target);
      controls.enabled = false;
      accents.visible = false;
      ring.visible = false;
    } else {
      controls.enabled = true;
      controls.target.copy(lastTarget);
      camera.position.copy(lastPos);
      controls.update();
      accents.visible = input('edge').checked;
      ring.visible = input('distance').checked;
      scene.background = null;
      dome.visible = false;
      camera.updateMatrixWorld();
    }
    $('park').classList.toggle('on', !active && !wide);
    $('area').classList.toggle('on', !active && wide);
    dirty = true;
    renderer.shadowMap.needsUpdate = true;
  },
  () => {
    dirty = true;
  },
);
function view(area: boolean, quick = false) {
  walk.leave();
  wide = area;
  $('park').classList.toggle('on', !wide);
  $('area').classList.toggle('on', wide);
  const portrait = innerWidth / innerHeight;
  fly(
    new V(0, 0, area ? 215 : 24),
    area ? Math.max(3900, 3330 / portrait) : Math.max(333, 395 / portrait),
    area ? 0.48 : 0.81,
    area ? -0.12 : 0.32,
    quick,
  );
}
bind('focus', () => {
  if (selected >= 0) fly(pins[selected].point.clone().setY(0), 82, 0.94, controls.getAzimuthalAngle());
});
bind('returnPark', () => view(false));
bind('park', () => view(false));
bind('area', () => {
  panel();
  view(true);
});
bind('reset', () => view(wide));
bind('north', () => fly(controls.target.clone(), controls.getDistance(), controls.getPolarAngle(), 0));
for (const [id, factor] of [
  ['plus', 0.63],
  ['minus', 1.6],
] as const)
  bind(id, () =>
    fly(
      controls.target.clone(),
      Math.max(30, Math.min(controls.maxDistance, controls.getDistance() * factor)),
      controls.getPolarAngle(),
      controls.getAzimuthalAngle(),
    ),
  );
controls.addEventListener('start', () => {
  flight = undefined;
  orbit(false);
});
controls.addEventListener('change', () => {
  dirty = true;
});
function size() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.65));
  renderer.setSize(innerWidth, innerHeight);
  controls.maxDistance = Math.max(4600, 3150 / camera.aspect);
  dirty = true;
}
window.onresize = () => {
  size();
  if (!walk.active) view(wide, true);
};
size();
newDay();
view(false, true);
let last = 0;
function render(now: number) {
  requestAnimationFrame(render);
  if (playing && now - last > 60) {
    minute = Math.min(+slider.max, minute + Math.min(12, Math.max(1, Math.round((now - last) * 0.028))));
    if (minute >= +slider.max) play(false);
    last = now;
    update();
  } else if (!playing) last = now;
  if (flight) {
    const { start, from, to, a, b } = flight,
      t = clamp((now - start) / 1170),
      f = t * t * (3 - 2 * t);
    controls.target.lerpVectors(from, to, f);
    camera.position
      .setFromSphericalCoords(
        a.radius * Math.pow(b.radius / a.radius, f),
        a.phi + (b.phi - a.phi) * f,
        a.theta + (b.theta - a.theta) * f,
      )
      .add(controls.target);
    if (t === 1) flight = undefined;
  }
  if (!walk.active) controls.update();
  if (!dirty) return;
  if (controls.target.length() > 1000) {
    const target = controls.target.clone().setLength(1000);
    camera.position.add(target).sub(controls.target);
    controls.target.copy(target);
  }
  const d = controls.getDistance();
  const target = walk.active ? camera.position : controls.target;
  if (updateTrim(target.x, -target.z, walk.active ? 155 : Math.min(420, Math.max(155, d * 0.98))))
    renderer.shadowMap.needsUpdate = true;
  if (walk.active) {
    arc.group.visible = false;
    accents.visible = false;
    ring.visible = false;
    $('bearing').hidden = true;
    if (
      Math.hypot(key.target.position.x - target.x, key.target.position.z - target.z) > 13 ||
      key.shadow.camera.right !== 105
    )
      shadows();
    dome.visible = true;
    dome.position.copy(camera.position);
    dome.material.uniforms.dir.value.copy(key.position).sub(key.target.position).normalize();
    dome.material.uniforms.horizon.value.copy(fog.color);
    scene.background = fog.color;
    fog.near = 42;
    fog.far = 270;
    renderer.render(scene, camera);
    dirty = false;
    return;
  }
  const span = Math.min(1070, Math.max(105, d * 0.73));
  if (
    Math.abs(key.shadow.camera.right - span) > span * 0.15 ||
    (span < 995 && key.target.position.distanceTo(controls.target) > span * 0.22)
  )
    shadows();
  arc.group.visible = $('arc').classList.contains('on') && d < 1100;
  if (arc.group.visible) {
    arc.group.scale.setScalar(Math.min(116, d * 0.32, camera.aspect * d * 0.32));
    arc.group.position.copy(selected < 0 ? controls.target : pins[selected].point).setY(1.3);
  }
  fog.near = d * 0.89;
  fog.far = d * 1.77 + Math.max(100, 390 - d * 0.92);

  $('north').querySelector('svg')!.style.transform = 'rotate(' + -controls.getAzimuthalAngle() + 'rad)';
  renderer.render(scene, camera);
  project();
  dirty = false;
  $('loading').hidden = true;
}
requestAnimationFrame(render);
