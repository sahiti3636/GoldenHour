// Camera, pins, routes and moving people on top of the park.
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { updateTrim } from '../../simulation/frontage.ts';
import { trajectory } from '../../simulation/trajectory.ts';
import { benches } from '../../simulation/district.ts';
import { sunAt, spots, trackAt, type Point, type Track } from './model.ts';
import { buildPark, light, misty, ribbon } from './park.ts';
import { createStreet, type StreetInfo } from './street.ts';
import { icon } from './icons.ts';

export type PinState = 'sunny' | 'shaded' | 'low';
export type Look = 'light' | 'dark' | 'festive';
export type StreetHooks = { enter: () => void; change: (info: StreetInfo) => void; miss: () => void; photo: () => void };
export type Layers = { trees: boolean; edge: boolean; benches: boolean; sunPath: boolean };
/** lit marks, point by point, whether that stretch is in the sun. */
export type Line = { path: Point[]; color: string; lit?: boolean[] };
export type Actor = { id: string; label: string; color: string; track: Track };

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const V = T.Vector3;

/** A small walking figure, about 1.7 m tall. */
function walker() {
  const group = new T.Group();
  const paint = (color: string) => new T.MeshStandardMaterial({ color, roughness: 0.85 });
  const coat = paint('#8a4a5c'),
    skin = paint('#b98563'),
    dark = paint('#4a4252'),
    scarf = paint('#eeae4b');
  const part = (g: T.BufferGeometry, m: T.Material, x: number, y: number, z = 0, parent: T.Object3D = group) => {
    const mesh = new T.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };
  part(new T.CapsuleGeometry(0.185, 0.46, 6, 14), coat, 0, 1.13).scale.z = 0.72;
  part(new T.CylinderGeometry(0.17, 0.235, 0.3, 14), coat, 0, 0.82).scale.z = 0.78;
  part(new T.TorusGeometry(0.1, 0.048, 8, 18), scarf, 0, 1.47).rotation.x = Math.PI / 2;
  part(new T.SphereGeometry(0.118, 18, 14), skin, 0, 1.63, 0.01);
  part(new T.SphereGeometry(0.128, 18, 12, 0, 6.3, 0, 1.75), dark, 0, 1.655, -0.02);
  const limb = (x: number, y: number, r: number, l: number, m: T.Material, foot = false) => {
    const pivot = new T.Group();
    pivot.position.set(x, y, 0);
    group.add(pivot);
    part(new T.CapsuleGeometry(r, l, 4, 10), m, 0, -l / 2 - r * 0.6, 0, pivot);
    if (foot) part(new T.BoxGeometry(0.1, 0.07, 0.25), scarf, 0, -l - r - 0.03, 0.05, pivot);
    return pivot;
  };
  const limbs = [
    limb(-0.095, 0.82, 0.073, 0.62, dark, true),
    limb(0.095, 0.82, 0.073, 0.62, dark, true),
    limb(-0.235, 1.38, 0.052, 0.5, coat),
    limb(0.235, 1.38, 0.052, 0.5, coat),
  ];
  return {
    group,
    stride(metres: number, moving: boolean) {
      const s = moving ? Math.sin(metres * 4.3) * 0.5 : 0;
      limbs.forEach((l, i) => (l.rotation.x = (i % 2 ? -s : s) * (i < 2 ? 1 : -0.8)));
      group.position.y = 0.06 + (moving ? Math.abs(Math.cos(metres * 4.3)) * 0.03 : 0);
    },
  };
}

export function createMap(host: HTMLElement, onPick: (id: string) => void, hooks: StreetHooks) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D model of Swabhiman Park. Drag to orbit, pinch or scroll to zoom.');
  if (!canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' }))
    throw Error('WebGL 2 is unavailable');
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.toneMapping = T.NeutralToneMapping;
  renderer.toneMappingExposure = 1.02;
  const touch = matchMedia('(pointer: coarse)').matches;

  const { scene, fog, dome, key, forest, edge, lamps, breeze, relight, party } = buildPark();
  const arc = trajectory();
  scene.add(arc.group);
  key.shadow.mapSize.setScalar(Math.min(touch ? 2048 : 4096, renderer.capabilities.maxTextureSize));
  Object.assign(key.shadow, { bias: -0.0002, normalBias: 0.12, radius: 2.4 });

  const camera = new T.PerspectiveCamera(48, 1, 1, 6000);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, {
    minDistance: 30,
    maxDistance: 900,
    maxPolarAngle: 1.42,
    screenSpacePanning: false,
    enableDamping: true,
    dampingFactor: 0.12,
    rotateSpeed: 0.7,
  });

  let sun = sunAt('2026-01-01', 720),
    date = '',
    minute = 0,
    lastShadow = -99,
    dirty = true,
    shown = false,
    selected = '',
    chosenSunny = false,
    sunPath = false,
    allBenches = false,
    width = 0,
    height = 0,
    lead = 0;

  /* pins and people */
  const layer = document.createElement('div');
  layer.className = 'pins';
  host.append(canvas, layer);
  const pins = spots.map((s) => {
    const el = document.createElement('button');
    el.innerHTML = `<span class="disc">${icon('bench')}</span><i></i>`;
    el.onclick = () => onPick(s.id);
    layer.append(el);
    return { s, el, at: new V(s.p[0], 1, -s.p[1]) };
  });
  const dots = benches.map((b) => {
    const el = document.createElement('span');
    el.className = 'dot';
    el.hidden = true;
    layer.append(el);
    return { el, at: new V(b.p[0], 0.6, -b.p[1]) };
  });
  let actors: (Actor & { el: HTMLElement; at: T.Vector3; resting: boolean })[] = [];
  const figure = walker();
  figure.group.visible = false;
  misty(figure.group);
  scene.add(figure.group);

  const v = new V();
  const place = (el: HTMLElement, at: T.Vector3, margin: number, top = margin, dx = 0) => {
    v.copy(at).project(camera);
    const x = ((v.x + 1) * width) / 2 + dx,
      y = ((1 - v.y) * height) / 2;
    const off = v.z > 1 || x < margin || x > width - margin || y < top || y > height - 30;
    el.hidden = off;
    if (!off) el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    return off ? null : ([x, y] as const);
  };
  function project() {
    const used: (readonly [number, number])[] = [];
    const top = Math.min(185, height * 0.36);
    for (const p of [...pins].sort((a, b) => +(b.s.id === selected) - +(a.s.id === selected))) {
      if (low()) {
        p.el.hidden = true;
        continue;
      }
      const at = place(p.el, p.at, 18, top);
      if (!at) continue;
      if (used.some(([x, y]) => Math.abs(x - at[0]) < 38 && Math.abs(y - at[1]) < 46)) p.el.hidden = true;
      else used.push(at);
    }
    const resting = actors.filter((a) => a.resting);
    for (const a of actors) {
      if (low()) a.el.hidden = true;
      // People sitting together fan out below the pin.
      else place(a.el, a.at, 10, 110, a.resting ? (resting.indexOf(a) - (resting.length - 1) / 2) * 24 : 0);
    }
    for (const d of dots) {
      if (allBenches && !low()) place(d.el, d.at, 4);
      else d.el.hidden = true;
    }
  }

  /* light */
  const toSun = new V();
  function shadows() {
    const span = low() ? 95 : Math.min(520, Math.max(110, controls.getDistance() * 0.8));
    Object.assign(key.shadow.camera, { near: 10, far: 3650, left: -span, right: span, top: span, bottom: -span });
    key.shadow.camera.updateProjectionMatrix();
    key.target.position.copy(controls.target).setY(0);
    key.position.copy(toSun).setY(Math.max(0.03, toSun.y)).multiplyScalar(1800).add(key.target.position);
    key.target.updateMatrixWorld();
    renderer.shadowMap.needsUpdate = true;
    lastShadow = minute;
    dirty = true;
  }
  const glow = new T.Mesh(
    new T.CircleGeometry(9, 48),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      vertexShader: 'varying vec2 u;void main(){u=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:
        'varying vec2 u;void main(){float d=length(u)*2.;gl_FragColor=vec4(1.,.72,.3,(1.-smoothstep(.0,1.,d))*.5+.55*smoothstep(.05,.0,abs(d-.86)));}',
    }),
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.3;
  glow.visible = false;
  scene.add(glow);

  function setTime(day: string, at: number) {
    if (day === date && at === minute) return;
    const jump = day !== date || Math.abs(at - lastShadow) >= 0.5;
    if (day !== date) arc.group.userData.date = '';
    date = day;
    minute = at;
    sun = sunAt(date, minute);
    toSun.set(sun.e * Math.cos(sun.altitude), Math.sin(sun.altitude), -sun.n * Math.cos(sun.altitude));
    relight(toSun, sun.height);
    if (sunPath) arc.change(date, sun);
    movePeople();
    if (jump) shadows();
    dirty = true;
  }

  /* routes */
  const lines = new T.Group(),
    trail = new T.Group();
  scene.add(lines, trail);
  let routes: Line[] = [],
    thick = 1;
  const gold = new T.Color('#ffc14d'),
    grey = new T.Color('#8f95a8');
  const empty = (g: T.Group) => {
    for (const o of g.children as T.Mesh[]) {
      o.geometry.dispose();
      (o.material as T.Material).dispose();
    }
    g.clear();
  };
  function setLines(list: Line[]) {
    routes = list;
    drawLines();
    // At street level only your own route shows, as a slim line on the path.
    empty(trail);
    if (list[0]) {
      const { path, color, lit } = list[0];
      const pts = path.map(([a, b]) => new V(a, 0.13, -b));
      trail.add(ribbon(pts, lit ? null : color, 0.34, 0.95, lit?.map((on) => (on ? gold : grey))));
    }
  }
  function drawLines() {
    empty(lines);
    routes.forEach(({ path, color, lit }, i) => {
      const y = 0.32 + i * 0.03;
      const pts = path.map(([a, b]) => new V(a, y, -b));
      const tint = lit?.map((on) => (on ? gold : grey));
      // Keep the line readable from any height. Shared streets nest one colour inside another.
      const w = (2.1 - i * 0.42) * thick;
      const casing = ribbon(pts, '#fffaf0', w + 1.1 * thick, 0.95);
      const main = ribbon(pts.map((p) => p.clone().setY(y + 0.015)), tint ? null : color, w, 1, tint);
      // The same line again, fainter, wherever something stands in front of it.
      const behind = ribbon(pts, tint ? null : color, w, 0.62, tint);
      Object.assign(behind.material as T.Material, { depthFunc: T.GreaterDepth });
      casing.renderOrder = 1;
      main.renderOrder = 2 + i;
      behind.renderOrder = 8;
      lines.add(...(i ? [] : [casing]), main, behind);
    });
    dirty = true;
  }
  function setActors(list: Actor[]) {
    for (const a of actors) a.el.remove();
    actors = list.map((a) => {
      const el = document.createElement('span');
      el.className = 'actor';
      el.style.setProperty('--c', a.color);
      el.textContent = a.label;
      layer.append(el);
      return { ...a, el, at: new V(), resting: false };
    });
    movePeople();
  }
  const ahead = new V(0, 0, 1);
  let wantTurn = 0;
  function movePeople() {
    for (const a of actors) {
      const at = trackAt(a.track, minute);
      a.at.set(at.p[0], 0.6, -at.p[1]);
      a.resting = at.resting;
    }
    const a = actors[0];
    figure.group.visible = !!a && (low() || controls.getDistance() < 140);
    if (!a) return;
    const at = trackAt(a.track, minute);
    figure.group.position.set(at.p[0], 0.06, -at.p[1]);
    if (at.moving) {
      ahead.set(at.dir[0], 0, -at.dir[1]);
      wantTurn = Math.atan2(ahead.x, ahead.z);
    }
    const turn = Math.atan2(Math.sin(wantTurn - figure.group.rotation.y), Math.cos(wantTurn - figure.group.rotation.y));
    figure.group.rotation.y += turn * 0.22;
    figure.stride(at.metres, at.moving);
    dirty = true;
  }

  /* camera */
  let follow = false,
    touched = -1e9;
  type Flight = { from: T.Vector3; to: T.Vector3; a: T.Spherical; b: T.Spherical; start: number };
  let flight: Flight | undefined;
  function fly(to: T.Vector3, d: number, tilt: number, turn: number, instant = calm.matches) {
    const a = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    const b = new T.Spherical(d, tilt, a.theta + Math.atan2(Math.sin(turn - a.theta), Math.cos(turn - a.theta)));
    if (instant) {
      controls.target.copy(to);
      camera.position.setFromSpherical(b).add(to);
      flight = undefined;
      controls.update();
      shadows();
    } else flight = { from: controls.target.clone(), to, a, b, start: performance.now() };
    dirty = true;
  }
  const TILT = 1.09,
    TURN = 0.34;
  let frameOn: Point[] = [];
  /** Fit a set of points, or the chosen spot and its neighbours. */
  function resetView(instant = false) {
    const aspect = Math.min(1, Math.max(0.5, camera.aspect));
    if (frameOn.length) {
      const xs = frameOn.map((p) => p[0]),
        ys = frameOn.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const d = Math.min(700, Math.max(170, ((x1 - x0) * 1.12) / aspect, (y1 - y0) * 1.12 + 70));
      return fly(new V((x0 + x1) / 2, 0, -(y0 + y1) / 2 - 12), d, 0.72, TURN * 0.5, instant || calm.matches);
    }
    const s = spots.find((x) => x.id === selected);
    const to = s ? new V(s.p[0] * 0.84, 0, -s.p[1] * 0.45 - 8) : new V(-4, 0, 4);
    fly(to, 182 / aspect ** 0.5, TILT, TURN, instant || calm.matches);
  }
  function setFollow(on: boolean) {
    if (follow === on) return;
    follow = on;
    controls.minDistance = on ? 3.2 : 30;
    controls.maxDistance = on ? 40 : 900;
    controls.enablePan = !on;
    controls.maxPolarAngle = on ? 1.55 : 1.42;
    camera.near = on ? 0.15 : 1;
    camera.fov = on ? 58 : 48;
    camera.updateProjectionMatrix();
    flight = undefined;
    touched = -1e9;
    movePeople();
    if (on && actors[0]) {
      controls.target.copy(figure.group.position).setY(1.45);
      camera.position.copy(controls.target).addScaledVector(ahead, -7).setY(3.4);
      figure.group.rotation.y = wantTurn;
      shadows();
    } else {
      camera.position.copy(controls.target).add(new V(40, 160, 140));
      resetView();
    }
    dirty = true;
  }
  /* street view */
  let before: { eye: T.Vector3; target: T.Vector3 } | undefined;
  const low = () => follow || street.active;
  const street = createStreet(camera, canvas, () => calm.matches, {
    ...hooks,
    tappable: () => !follow && tappable,
    enter() {
      before = follow ? undefined : { eye: camera.position.clone(), target: controls.target.clone() };
      follow = false;
      flight = undefined;
      controls.enabled = false;
      camera.near = 0.12;
      camera.updateProjectionMatrix();
      aim();
      shadows();
      hooks.enter();
    },
    change(info) {
      dirty = true;
      hooks.change(info);
    },
  });
  let tappable = true;
  /** Shadows, trim and mist follow the point just ahead of you. */
  const aim = () => controls.target.copy(street.eye).setY(0);
  function leaveStreet() {
    if (!street.active) return;
    street.leave();
    controls.enabled = true;
    controls.minDistance = 30;
    controls.maxDistance = 900;
    controls.enablePan = true;
    controls.maxPolarAngle = 1.42;
    camera.near = 1;
    camera.fov = 48;
    camera.updateProjectionMatrix();
    if (before) {
      camera.position.copy(before.eye);
      controls.target.copy(before.target);
    } else {
      camera.position.copy(controls.target).add(new V(40, 160, 140));
      resetView();
    }
    controls.update();
    movePeople();
    shadows();
  }

  /* light, dark, festive, fog */
  const want = { dark: 0, snow: 0, mist: 0 };
  let moodSet = false;
  function ease(dt: number) {
    let moving = false;
    for (const k of ['dark', 'snow', 'mist'] as const) {
      const gap = want[k] - light[k].value;
      if (!gap) continue;
      const by = dt * 1.5;
      light[k].value = !moodSet || calm.matches || Math.abs(gap) <= by ? want[k] : light[k].value + Math.sign(gap) * by;
      moving = true;
    }
    if (!moving) return;
    relight(toSun, sun.height);
    dirty = true;
    if (party.power.value === 0 || light.snow.value === want.snow) renderer.shadowMap.needsUpdate = true;
  }

  const s0 = new T.Spherical();
  function chase(dt: number, now: number) {
    const goal = v.copy(figure.group.position).setY(1.45);
    const shift = goal.clone().sub(controls.target);
    controls.target.add(shift);
    camera.position.add(shift);
    if (now - touched < 2600) return;
    // Ease back behind the walker once the person stops looking around.
    s0.setFromVector3(camera.position.clone().sub(controls.target));
    const want = Math.atan2(-ahead.x, -ahead.z);
    const k = 1 - Math.exp(-dt * 2.2);
    s0.theta += Math.atan2(Math.sin(want - s0.theta), Math.cos(want - s0.theta)) * k;
    s0.phi += (1.3 - s0.phi) * k;
    s0.radius += (6.6 - s0.radius) * k;
    camera.position.setFromSpherical(s0).add(controls.target);
  }
  controls.addEventListener('start', () => {
    flight = undefined;
    touched = Infinity;
  });
  controls.addEventListener('end', () => (touched = performance.now()));
  controls.addEventListener('change', () => (dirty = true));

  function resize() {
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height || (r.width === width && r.height === height)) return;
    width = r.width;
    height = r.height;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(width, height);
    lamps.material.uniforms.pixels.value = renderer.domElement.height * 0.7;
    dirty = true;
  }
  new ResizeObserver(resize).observe(host);
  resize();
  camera.position.set(60, 420, 420);
  controls.update();

  function frame(now: number) {
    if (!shown) return;
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - lead) / 1000);
    lead = now;
    if (flight) {
      const t = clamp((now - flight.start) / 1500),
        f = t * t * (3 - 2 * t),
        { from, to, a, b } = flight;
      controls.target.lerpVectors(from, to, f);
      camera.position
        .setFromSphericalCoords(
          a.radius * Math.pow(b.radius / a.radius, f),
          a.phi + (b.phi - a.phi) * f,
          a.theta + (b.theta - a.theta) * f,
        )
        .add(controls.target);
      if (t === 1) flight = undefined;
      dirty = true;
    }
    ease(dt);
    moodSet = true;
    if (street.active) {
      if (street.update(now)) dirty = true;
      aim();
    } else {
      if (follow) chase(dt, now);
      controls.update();
    }
    // Leaves and water keep moving, at a gentler rate when nothing else is.
    if (!calm.matches) {
      breeze.value += dt;
      light.clock.value += dt;
      dirty = true;
    }
    if (!dirty) return;
    if (!street.active && controls.target.length() > 560) {
      const t = controls.target.clone().setLength(560);
      camera.position.add(t).sub(controls.target);
      controls.target.copy(t);
    }
    const d = controls.getDistance();
    const { x: ex, z: ez } = figure.group.position;
    if (street.active) figure.group.visible = !!actors[0] && Math.hypot(street.eye.x - ex, street.eye.z - ez) > 1.6;
    if (updateTrim(controls.target.x, -controls.target.z, low() ? 150 : Math.min(400, Math.max(170, d))))
      renderer.shadowMap.needsUpdate = true;
    const span = low() ? 95 : Math.min(520, Math.max(110, d * 0.8));
    if (
      Math.abs(key.shadow.camera.right - span) > span * 0.15 ||
      Math.hypot(key.target.position.x - controls.target.x, key.target.position.z - controls.target.z) > span * 0.2
    )
      shadows();
    const wide = Math.min(3.4, Math.max(0.8, d / 240));
    if (!low() && Math.abs(wide - thick) > thick * 0.2) {
      thick = wide;
      drawLines();
    }
    lines.visible = !low();
    trail.visible = low();
    const high = camera.position.y;
    fog.near = low() ? Math.max(60, high * 1.4) : d * 1.05;
    fog.far = low() ? Math.max(620, high * 5) : d * 2.6 + 420;
    if (party.power.value) {
      party.clock.value = light.clock.value;
      party.pixels.value = lamps.material.uniforms.pixels.value;
      party.box.value = low() ? 40 : Math.min(420, Math.max(60, d * 1.5));
      camera.getWorldDirection(party.focus.value).multiplyScalar(party.box.value * 0.34).add(camera.position);
    }
    dome.position.copy(camera.position);
    const s = spots.find((x) => x.id === selected);
    glow.visible = !!s && chosenSunny && !low();
    if (s) glow.position.set(s.p[0], 0.3, -s.p[1]);
    arc.group.visible = sunPath && !low();
    if (arc.group.visible) {
      arc.group.scale.setScalar(Math.min(110, d * 0.36 * Math.max(0.7, camera.aspect)));
      arc.group.position.copy(controls.target).setY(1.3);
    }
    renderer.render(scene, camera);
    project();
    dirty = false;
  }

  return {
    setTime,
    setLines,
    setActors,
    setFollow,
    setLook(look: Look, fog: boolean) {
      Object.assign(want, { dark: { light: 0, dark: 1, festive: 0.86 }[look], snow: look === 'festive' ? 1 : 0, mist: fog ? 1 : 0 });
      dirty = true;
    },
    street: {
      enter: street.enter,
      /** In a live walk the map is not a way into street view. */
      allow: (on: boolean) => (tappable = on),
      photos: street.setPhotos,
      step: street.step,
      turn: street.turn,
      leave: leaveStreet,
      /** Where the walker is now. */
      here: (): Point => [figure.group.position.x, -figure.group.position.z],
    },
    resetView: () => resetView(),
    focus(points: Point[] = []) {
      frameOn = points;
      if (!low()) resetView();
    },
    setPins(states: Map<string, PinState>, chosen: string) {
      selected = chosen;
      chosenSunny = !!chosen && states.get(chosen) !== 'shaded';
      const words = { sunny: 'sunny', shaded: 'shaded', low: 'sunny, low confidence' };
      for (const { s, el } of pins) {
        const state = states.get(s.id)!;
        const cls = `pin ${state}${s.id === chosen ? ' chosen' : ''}`;
        if (el.className === cls) continue;
        el.className = cls;
        el.setAttribute('aria-label', `${s.name}, ${words[state]}${s.id === chosen ? ', your meeting spot' : ''}`);
      }
      dirty = true;
    },
    setLayers(l: Layers) {
      forest.visible = l.trees;
      edge.visible = l.edge;
      allBenches = l.benches;
      sunPath = l.sunPath;
      if (sunPath) arc.change(date, sun);
      shadows();
    },
    show(on: boolean) {
      if (on === shown) return;
      shown = on;
      if (!on) return;
      resize();
      dirty = true;
      lead = performance.now();
      requestAnimationFrame(frame);
    },
  };
}
