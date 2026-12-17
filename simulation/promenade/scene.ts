import * as T from 'three';
import { world, city, cityMesh, fixtures } from '../scenery.ts';
import { streetFurniture, trim, updateTrim } from '../frontage.ts';
import { length, at, heading, spots, trail } from './path.ts';
import { layout, grove } from './grove.ts';
import { sky, lanterns, landSurface, reflections } from './evening.ts';

import { planting } from './planting.ts';
import { winter } from './winter.ts';
import { explore } from './explore.ts';
const canvas = document.querySelector('canvas')!;
const clamp = T.MathUtils.clamp,
  PI = Math.PI,
  V = T.Vector3;
const params = new URLSearchParams(location.search);
const number = (name: string, def: number) =>
  params.has(name) && Number.isFinite(+params.get(name)!) ? +params.get(name)! : def;
async function boot() {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(49, 1, 0.17, 3700);
  const skybox = await sky();
  scene.add(skybox);
  // Prepare street furniture first so the glow lands at the modelled light heads.
  const heads: [number, number][] = [];
  const lamps = lanterns(),
    vegetation = layout(),
    trees = grove(vegetation);
  const surfaces = [
    landSurface(2000, 3072, vegetation, lamps.lamps),
    landSurface(352, 3072, vegetation, lamps.lamps),
  ];
  const ribbon = trail(),
    pond = reflections(skybox);
  scene.add(...surfaces, ribbon, pond.water, trees.root, lamps.group);
  const garden = planting(vegetation);
  scene.add(garden.group);
  city();
  fixtures(true);
  streetFurniture(heads);
  lamps.addStreetLights(heads);
  updateTrim(0, 0, 186);
  scene.add(world, trim);
  const sun = new T.DirectionalLight(),
    fill = new T.HemisphereLight('#bfd6ff', '#c88f68');
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(2048);
  Object.assign(sun.shadow.camera, {
    left: -174,
    right: 174,
    bottom: -174,
    top: 174,
    near: 2,
    far: 640,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.055;
  sun.shadow.bias = -0.00013;
  sun.shadow.radius = 2.4;
  const windows = { value: 1 };
  const cityMat = cityMesh.material as T.MeshStandardMaterial;
  const base = cityMat.onBeforeCompile;
  cityMat.onBeforeCompile = function (s, renderer) {
    base.call(this, s, renderer);
    s.uniforms.twilight = windows;
    s.fragmentShader = s.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
     vec2 fc=fract(vWall);
     if(vWall.y>0.){
      float age=.043*sin(30.*vWall.x+sin(6.*vWall.y))+.033*sin(71.*vWall.x);
      diffuseColor.rgb*=1.+age-.14*pow(1.-fc.y,9.);
      if(abs(fc.x-.5)<.245&&abs(fc.y-.52)<.23){
        roughnessFactor=.18;
        diffuseColor.rgb+=vec3(.07,.108,.157)*fc.y*(1.-twilight)*.8;
      }
     }
    `,
    );

    s.fragmentShader =
      'uniform float twilight;\n' +
      s.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
    vec2 rect0=abs(fract(vWall)-vec2(.5,.52));
    if(vWall.y>.1&&rect0.x<.26&&rect0.y<.247){
     float chance=fract(sin(dot(floor(vWall+.0001),vec2(8.28,42.1))+floor(vColor.b/vColor.g*94.)*12.9)*3181.);
     float curtain=step(.13,rect0.x)*.4*(.7+.3*sin(vWall.x*74.));
     float grille=(rect0.x<.014||abs(rect0.y-.126)<.008)? .14:1.;
     if(chance>.59)totalEmissiveRadiance+=mix(vec3(1.,.49,.131),vec3(.87,.91,1.),step(.94,chance))*twilight*grille*(1.-curtain)*(.3+pow(chance,9.)*2.4);
    }`,
      );
  };
  scene.add(sun, fill);
  const fog = new T.FogExp2(0x637184, 0.0026);
  scene.fog = fog;
  const tint = new T.Color(),
    light = new T.Color();
  let dusk = number('day', 0) ? 0 : 1,
    goal = dusk;
  function mood() {
    skybox.material.uniforms.dusk.value = dusk;
    sun.position.set(126, 138, -182);
    sun.color.set(0xffebc7).lerp(tint.set(0xff9850), dusk);
    sun.intensity = 3.4 * (1 - dusk) + 0.36 * dusk;
    fill.intensity = 1.81 * (1 - dusk) + 0.53 * dusk;
    fill.color.set(0xcbdfff).lerp(tint.set(0x9db4ef), dusk);
    fog.color.set(0xb8c8d7).lerp(tint.set(0x665473), dusk);
    windows.value = dusk * dusk * 0.82;
    lamps.material.uniforms.power.value = dusk;
    lamps.light.color.set(0x9fa4a7).lerp(tint.set(0xffedb8), dusk);
    surfaces.forEach((s) => (s.material.emissiveIntensity = dusk * 1.08));
    trees.mats.forEach((m) =>
      m.color.setRGB(1.21, 1.18, 1.06).lerp(light.setRGB(0.191, 0.173, 0.205), dusk),
    );
    garden.mat.color.setRGB(0.97, 1, 0.91).lerp(light.setRGB(0.166, 0.179, 0.189), dusk);
    garden.leaves.color.setScalar(1 - 0.76 * dusk);
    ribbon.material.uniforms.night.value = dusk;
  }
  mood();
  const tour = new T.Group();
  const targets = spots.map((b) => {
    const gold = new T.MeshBasicMaterial({
      color: 0xffce69,
      side: T.DoubleSide,
      transparent: true,
      opacity: 0.95,
    });
    const halo = new T.Mesh(new T.RingGeometry(1.17, 1.205, 64), gold);
    halo.position.copy(b.v);
    halo.position.y = 0.092;
    halo.rotation.x = -PI / 2;
    tour.add(halo);
    return halo;
  });
  scene.add(tour);
  let distance = number('m', 5),
    height = number('h', 15.6),
    desired = height,
    offset = number('yaw', 0),
    pitch = number('tilt', 0);
  let run = !params.has('still') && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let time = 0,
    last = performance.now(),
    dirty = true;
  const resize = () => {
    camera.aspect = innerWidth / innerHeight;
    renderer.setPixelRatio(
      Math.min(1.65, devicePixelRatio, Math.sqrt(2650000 / (innerWidth * innerHeight))),
    );
    renderer.setSize(innerWidth, innerHeight, false);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    dirty = true;
  };
  resize();
  window.addEventListener('resize', resize);
  const forward = new V(),
    ahead = new V();
  const readingLight = new T.PointLight(0xffbc76, 0, 6);
  scene.add(readingLight);
  let selected: (typeof spots)[number] | null = null;
  const { air, install } = winter(scene, surfaces[1].material.emissiveMap!);
  let mist = clamp(number('fog', 1), 0, 1),
    fogGoal = mist;
  const street = explore(camera, install, () => {
    dirty = true;
  });
  const btn = (id: string) => document.getElementById(id)!;
  const play = btn('play');
  function labels() {
    play.hidden = street.active;
    const label = run ? 'Pause walk' : 'Resume walk';
    if (play.getAttribute('aria-label') !== label) {
      play.setAttribute('aria-label', label);
      play.title = label + ' (Space)';
      play.querySelector('path')!.setAttribute('d', run ? 'M8 5v14M16 5v14' : 'M8 5l10 7-10 7z');
    }
    btn('weather').setAttribute('aria-pressed', String(fogGoal > 0));
  }
  function toggleMist() {
    fogGoal = fogGoal ? 0 : 1;
    labels();
    dirty = true;
  }
  btn('weather').onclick = toggleMist;
  play.onclick = toggleWalk;
  btn('street').onclick = () => {
    const v = at(distance);
    street.place([v.x, -v.z], undefined, false, true);
    labels();
  };
  btn('return').onclick = () => {
    street.leave();
    labels();
  };
  btn('next').onclick = () => street.step(1);
  btn('prev').onclick = () => street.step(-1);
  function pose() {
    const base = at(distance);
    const a = clamp((height - 1.7) / 12, 0, 1);
    forward.copy(heading(distance, 1 + Math.min(height, 20) * 0.4));
    ahead
      .copy(at(distance + Math.min(39, 3 + height * 1.55)))
      .sub(base)
      .normalize();
    forward.lerp(ahead, 0.46 * a).normalize();
    const yaw = selected ? offset : Math.atan2(forward.x, -forward.z) + offset;
    const dir = new V(Math.sin(yaw), 0, -Math.cos(yaw));
    const behind = (Math.max(0, height - 1.75) * 1.15) / (1 + Math.max(0, height - 70) * 0.006);
    camera.position.copy(base).addScaledVector(dir, -behind);
    camera.position.y = height + (height < 2.3 ? 0.023 * Math.sin(distance * 7.7) : 0);
    readingLight.intensity = selected ? 8 * dusk : 0;
    if (selected) {
      const radius = 3.1 + height * 0.82;
      camera.position.copy(selected.v).addScaledVector(dir, -radius);
      camera.position.y = height;
      readingLight.position.copy(selected.v).addScaledVector(dir, -1.3);
      readingLight.position.y = 2.4;
    }
    const elevation = selected
      ? Math.atan2(height - 0.45, 3.1 + height * 0.82) + pitch
      : 0.025 + a * 0.259 + Math.atan(Math.max(0, height - 22) / 74) * 0.63 + pitch;
    camera.rotation.set(-clamp(elevation, -0.95, 1.49), -yaw, 0, 'YXZ');
    camera.fov = (height < 9 ? 62 - (13 * (height - 1.65)) / 7.35 : 49) + (camera.aspect < 1 ? 10 : 0);
    camera.updateProjectionMatrix();
    if (street.active) {
      street.orient();
      readingLight.intensity = 0;
    }
    air.elapsed.value = time;
    air.eveningMix.value = dusk;
    air.mist.value = mist;
    skybox.material.uniforms.mist.value = mist;
    lamps.material.uniforms.mist.value = mist;
    pond.mat.uniforms.mist.value = mist;
    labels();
    skybox.position.copy(camera.position);
    lamps.material.uniforms.pixels.value = renderer.domElement.height * 0.7;
    fog.density = (0.00232 + 0.00025 * dusk) / (1 + height * 0.00185);
    trees.clock.value = time;
    ribbon.material.uniforms.clock.value = time;
    pond.mat.uniforms.clock.value = time;
    targets.forEach((t, i) => t.scale.setScalar(1 + 0.048 * Math.sin(time * 2.5 + i)));
  }
  const setHeight = (n: number) => {
    desired = clamp(n, 1.65, 365);
    dirty = true;
  };

  function toggleWalk() {
    if (selected) {
      offset = pitch = 0;
      selected = null;
    }
    run = !run;
    dirty = true;
  }
  function nextBench() {
    const ordered = spots
      .map((s) => ({ ...s, step: T.MathUtils.euclideanModulo(s.distance - distance, length) }))
      .filter((s) => s.step > 1.5)
      .sort((a, b) => a.step - b.step);
    const next = ordered[0];
    selected = next;
    distance = next.distance;
    run = false;
    height = desired = 2.55;
    pitch = 0;
    const to = next.v.clone().sub(at(distance));
    offset =
      Math.atan2(to.x, -to.z) +
      (next.n === 55 ? 0.53 : next.n === 43 ? 0.32 : next.n === 50 ? 0.36 : 0.12);
    dirty = true;
  }
  const reset = () => {
    selected = null;
    distance = 5;
    height = desired = 15.6;
    pitch = offset = 0;
    dirty = true;
  };
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog')!.open) return;
    const key = e.key.toLowerCase();
    if (key === 'f') {
      toggleMist();
      return;
    }
    if (street.active) {
      if (['escape', 'r', 'v', 'b', ' '].includes(key)) {
        e.preventDefault();
        street.leave();
        labels();
        if (key === 'r') reset();
        if (key === 'b') nextBench();
        return;
      }
      if (key === 'arrowup' || key === 'w') street.step(1);
      if (key === 'arrowdown' || key === 's') street.step(-1);
      if (key === 'arrowleft' || key === 'arrowright') street.face(key === 'arrowleft' ? 35 : -35, 0);
      if (key !== 'd' && key !== 'h') return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      toggleWalk();
    }
    if (selected && ['v', 'w', 's', 'arrowup', 'arrowdown'].includes(e.key.toLowerCase())) {
      selected = null;
      offset = pitch = 0;
    }
    switch (e.key.toLowerCase()) {
      case 'd':
        goal = 1 - goal;
        break;
      case 'r':
        reset();
        break;
      case 'b':
        nextBench();
        break;
      case 'v':
        offset = pitch = 0;
        setHeight(desired < 3 ? 16 : desired < 30 ? 97 : 1.68);
        break;
      case 'h':
        tour.visible = ribbon.visible = !ribbon.visible;
        break;
      case 'w':
      case 'arrowup':
        distance += 1.5;
        break;
      case 's':
      case 'arrowdown':
        distance -= 1.5;
        break;
      case 'arrowleft':
        offset -= 0.1;
        break;
      case 'arrowright':
        offset += 0.1;
        break;
    }
    dirty = true;
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (street.active) {
        street.step(e.deltaY < 0 ? 1 : -1);
        return;
      }
      setHeight(desired * Math.exp(e.deltaY * 0.0018));
    },
    { passive: false },
  );
  const pointers = new Map<number, T.Vector2>();
  const gap = () => {
    const p = [...pointers.values()];
    return p[0].distanceTo(p[1]);
  };
  let moved = false,
    pressed = 0,
    timer = 0;
  let downX = 0,
    downY = 0;
  canvas.oncontextmenu = (e) => e.preventDefault();
  canvas.onpointerdown = (e) => {
    downX = e.clientX;
    downY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, new T.Vector2(e.clientX, e.clientY));
    moved = pointers.size > 1;
    pressed = performance.now();
  };
  canvas.onpointermove = (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const prev = pointers.size === 2 ? gap() : 0,
      dx = e.clientX - p.x,
      dy = e.clientY - p.y;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) moved = true;
    if (!moved) return;
    p.set(e.clientX, e.clientY);
    if (street.active) {
      if (!prev) street.face(dx, dy);
      return;
    }
    if (prev > 0) setHeight((desired * prev) / Math.max(1, gap()));
    else {
      offset -= dx * 0.004;
      pitch = clamp(pitch + dy * 0.003, -0.7, 0.77);
    }
    dirty = true;
  };
  canvas.onpointercancel = (e) => pointers.delete(e.pointerId);
  canvas.onpointerup = (e) => {
    pointers.delete(e.pointerId);
    if (!moved) {
      if (performance.now() - pressed > 480 && !street.active) nextBench();
      else if (timer) {
        clearTimeout(timer);
        timer = 0;
        goal = 1 - goal;
      } else
        timer = window.setTimeout(() => {
          street.pick(e.clientX, e.clientY);
          labels();
          timer = 0;
        }, 270);
    }
  };
  function render(now: number) {
    requestAnimationFrame(render);
    const dt = clamp((now - last) / 1000, 0, 0.16);
    last = now;
    if (document.hidden || document.querySelector('dialog')!.open) return;
    if (mist !== fogGoal) {
      mist = clamp(mist + Math.sign(fogGoal - mist) * dt * 1.45, 0, 1);
      dirty = true;
    }
    if (run && !pointers.size && !timer) {
      time += dt;
      if (!street.active) distance += dt * 1.34;
      dirty = true;
    }
    if (height !== desired) {
      height += (desired - height) * (1 - Math.exp(-dt * 5));
      if (Math.abs(height - desired) < 0.005) height = desired;
      dirty = true;
    }
    if (goal !== dusk) {
      dusk = clamp(dusk + Math.sign(goal - dusk) * dt * 0.8, 0, 1);
      mood();
      dirty = true;
    }
    if (!dirty) return;
    pose();
    renderer.render(scene, camera);
    dirty = false;
  }
  pose();
  renderer.render(scene, camera);
  document.getElementById('load')?.remove();
  if (params.has('capture')) {
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const ctx = out.getContext('2d')!;
    Object.assign(window, {
      renderWalk: (
        m: number,
        h: number,
        t: number,
        light: number,
        angle = 0,
        tilt = 0,
        bench = false,
        roadPoint?: [number, number],
      ) => {
        selected = null;
        run = false;
        distance = m;
        if (bench) nextBench();
        if (roadPoint) {
          street.place(roadPoint, undefined, false, true);
          street.face(angle, tilt);
        } else street.leave();
        time = t;
        height = desired = h;
        goal = dusk = light;
        offset = bench ? offset + angle : angle;
        pitch = tilt;
        mood();
        pose();
        renderer.render(scene, camera);
        ctx.drawImage(canvas, 0, 0);
        ctx.font = '12px system-ui';
        ctx.textAlign = 'right';
        ctx.shadowBlur = 4;
        ctx.shadowColor = 'black';
        ctx.fillStyle = '#ffffffcb';
        ctx.fillText(
          '© OpenStreetMap contributors  ·  Google Research Open Buildings  ·  ESA WorldCover',
          out.width - 14,
          out.height - 12,
        );
        return out.toDataURL('image/jpeg', 0.96);
      },
    });
  }
  canvas.dataset.ready = '1';
  requestAnimationFrame(render);
}
boot().catch((e) => {
  document.getElementById('load')!.textContent = 'This walk needs a browser with WebGL 2 enabled.';
  console.error(e);
});
