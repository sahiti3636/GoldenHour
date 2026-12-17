// The festive look: a lit tree on the lawn, string lights on the trees and paths, and falling snow.
// None of this is in the simulation or on the real site.
import * as T from 'three';
import { canPlant, roads, segDist } from '../../simulation/district.ts';
import type { Plant } from '../../simulation/promenade/grove.ts';
import type { Point } from '../../simulation/solar.ts';

const HEIGHT = 12.5;
/** The most open patch of lawn near the middle of the park. */
export function treeSite(plants: Plant[]): Point {
  let best = -Infinity,
    site: Point = [0, 0];
  const trees = plants.filter((t) => t.h > 2 && Math.hypot(t.x, t.y) < 120);
  const paths = roads.filter((r) => r.p.some((p) => Math.hypot(...p) < 160));
  for (let x = -60; x <= 60; x += 1.5)
    for (let y = -42; y <= 36; y += 1.5) {
      if (!Array.from({ length: 10 }, (_, i) => (i * Math.PI) / 5).every((a) => canPlant([x + Math.cos(a) * 3.6, y + Math.sin(a) * 3.6]))) continue;
      const near = Math.min(...trees.map((t) => Math.hypot(t.x - x, t.y - y) - t.w * 0.3));
      const path = Math.min(...paths.flatMap((r) => r.p.slice(1).map((q, i) => segDist([x, y], r.p[i], q))));
      // Open, close to a path, and not too far from the centre.
      const score = Math.min(near, 9) - Math.max(0, path - 9) * 0.4 - Math.hypot(x, y) * 0.05;
      if (score > best) [best, site] = [score, [x, y]];
    }
  return site;
}

export function festive(plants: Plant[], lamps: number[][], site: Point) {
  let seed = 2412;
  const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const group = new T.Group(),
    spruce = new T.Group();
  group.add(spruce);
  spruce.position.set(site[0], 0, -site[1]);

  /* the tree */
  const put = new T.Object3D();
  const radius = (y: number) => 3.7 * Math.pow(Math.max(0, 1 - (y - 1) / (HEIGHT - 1)), 0.86);
  const core = new T.Mesh(new T.ConeGeometry(2.5, HEIGHT - 1.3, 24), new T.MeshStandardMaterial({ color: '#0b1c14', roughness: 1 }));
  core.position.y = 1.4 + (HEIGHT - 1.3) / 2;
  core.castShadow = true;
  spruce.add(core);
  // Branches: needle sprays on a card, reaching outwards and drooping, in staggered rings.
  const spray = document.createElement('canvas');
  spray.width = 256;
  spray.height = 512;
  const g = spray.getContext('2d')!;
  g.lineCap = 'round';
  const twig = (x: number, y: number, a: number, l: number, w: number) => {
    const dx = Math.sin(a),
      dy = -Math.cos(a);
    g.strokeStyle = '#4b3a26';
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + dx * l, y + dy * l);
    g.stroke();
    for (let d = 2; d < l; d += 2.2)
      for (const side of [-1, 1]) {
        const n = a + side * (0.75 + rnd() * 0.35),
          k = (15 + rnd() * 8) * (1 - (0.45 * d) / l);
        const px = x + dx * d,
          py = y + dy * d;
        g.strokeStyle = `hsl(${104 + rnd() * 24} ${24 + rnd() * 14}% ${20 + rnd() * 20 + (14 * d) / l}%)`;
        g.lineWidth = 2.6;
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(px + Math.sin(n) * k, py - Math.cos(n) * k);
        g.stroke();
      }
  };
  for (let y = 440; y > 110; y -= 34)
    for (const side of [-1, 1]) twig(128, y, side * (0.82 + rnd() * 0.16), 34 + 74 * Math.sin(((500 - y) / 440) * Math.PI), 4);
  twig(128, 508, 0, 470, 7);
  const tex = new T.CanvasTexture(spray);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  const card = new T.PlaneGeometry(1, 1, 2, 5);
  const cp = card.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    // Lay the card flat, pointing out along +z, with a droop towards the tip.
    const x = cp.getX(i),
      out = cp.getY(i) + 0.5;
    cp.setXYZ(i, x * 0.62, -0.3 * out * out - 0.28 * Math.abs(x), out);
  }
  card.computeVertexNormals();
  const places: T.Matrix4[] = [];
  const tones: T.Color[] = [];
  for (let y = 1.15, ring = 0; y < HEIGHT - 0.25; ring++) {
    const r = radius(y) + 0.25,
      n = Math.max(6, Math.round(r * 7.5));
    for (let i = 0; i < n; i++) {
      const l = Math.min(r, 1.75) * (0.9 + rnd() * 0.25);
      const a = ((i + (ring % 2) / 2 + rnd() * 0.3) / n) * Math.PI * 2;
      put.position.set(Math.sin(a) * (r - l), y + 0.3 + rnd() * 0.16, Math.cos(a) * (r - l));
      put.rotation.set(0.1 + rnd() * 0.3 - (y / HEIGHT) * 0.45, a, (rnd() - 0.5) * 0.5, 'YXZ');
      put.scale.set(l * 1.15, l, l);
      put.updateMatrix();
      places.push(put.matrix.clone());
      // A dusting of frost on some of the branches.
      tones.push(rnd() < 0.2 ? new T.Color(2.1, 2.2, 2.3) : new T.Color().setScalar(0.85 + rnd() * 0.5));
    }
    y += 0.2 + 0.13 * (r / 3.7);
  }
  const branches = new T.InstancedMesh(
    card,
    new T.MeshStandardMaterial({ map: tex, alphaTest: 0.35, side: T.DoubleSide, roughness: 0.9, emissive: '#9fb89a', emissiveMap: tex, emissiveIntensity: 0.12 }),
    places.length,
  );
  places.forEach((m, i) => {
    branches.setMatrixAt(i, m);
    branches.setColorAt(i, tones[i]);
  });
  branches.frustumCulled = false;
  spruce.add(branches);
  const trunk = new T.Mesh(new T.CylinderGeometry(0.24, 0.32, 1.6, 12), new T.MeshStandardMaterial({ color: '#4a3527', roughness: 1 }));
  trunk.position.y = 0.8;
  spruce.add(trunk);

  const balls = new T.InstancedMesh(
    new T.SphereGeometry(0.15, 18, 12),
    new T.MeshStandardMaterial({ roughness: 0.22, metalness: 0.25, emissive: '#3a1c10', emissiveIntensity: 0.6 }),
    130,
  );
  const shades = ['#d8a13c', '#a8242f', '#e9d9bd', '#7d1827'].map((c) => new T.Color(c));
  for (let i = 0; i < 130; i++) {
    const y = 1.4 + (HEIGHT - 3) * Math.pow(i / 130, 1.25),
      a = i * 2.399;
    const r = radius(y) * 0.97;
    put.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
    put.scale.setScalar(0.8 + rnd() * 0.6);
    put.updateMatrix();
    balls.setMatrixAt(i, put.matrix);
    balls.setColorAt(i, shades[i % 4]);
  }
  spruce.add(balls);

  const star = new T.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5,
      r = i % 2 ? 0.27 : 0.66;
    star[i ? 'lineTo' : 'moveTo'](Math.sin(a) * r, Math.cos(a) * r);
  }
  const topper = new T.Mesh(
    new T.ExtrudeGeometry(star, { depth: 0.1, bevelSize: 0.05, bevelThickness: 0.09, bevelSegments: 1 }),
    new T.MeshBasicMaterial({ color: '#ffd98a' }),
  );
  topper.position.set(0, HEIGHT + 0.35, -0.05);
  spruce.add(topper);

  for (let i = 0; i < 9; i++) {
    const a = i * 0.7 + 0.2,
      r = 2.5 + (i % 3) * 0.55,
      s = 0.5 + rnd() * 0.45,
      h = 0.35 + rnd() * 0.4;
    const gift = new T.Group();
    const paper = new T.MeshStandardMaterial({ color: ['#8f2030', '#e8dcc6', '#24503f'][i % 3], roughness: 0.6 });
    const band = new T.MeshStandardMaterial({ color: i % 3 === 1 ? '#8f2030' : '#dcae55', roughness: 0.4 });
    const block = (w: number, t: number, d: number, m: T.Material) => {
      const mesh = new T.Mesh(new T.BoxGeometry(w, t, d), m);
      mesh.position.y = t / 2;
      mesh.castShadow = true;
      gift.add(mesh);
    };
    block(s, h, s, paper);
    block(s * 0.16, h + 0.015, s + 0.02, band);
    block(s + 0.02, h + 0.015, s * 0.16, band);
    gift.position.set(Math.cos(a) * r, 0.04, Math.sin(a) * r);
    gift.rotation.y = a * 2;
    spruce.add(gift);
  }

  /* string lights */
  const pos: number[] = [],
    hue: number[] = [],
    size: number[] = [],
    wire: number[] = [];
  const warm = [1, 0.7, 0.34],
    tints = [warm, warm, warm, [1, 0.22, 0.2], [0.36, 0.95, 0.5], [1, 0.9, 0.72]];
  const bulb = (x: number, y: number, z: number, s = 1, c = warm) => {
    pos.push(x, y, z);
    hue.push(...c);
    size.push(s);
  };
  for (let i = 0; i < 620; i++) {
    const f = i / 620,
      y = 1.2 + (HEIGHT - 1.6) * f,
      a = f * Math.PI * 2 * 15,
      r = radius(y) * 1.04 + 0.06;
    bulb(site[0] + Math.cos(a) * r, y, -site[1] + Math.sin(a) * r, 1, tints[i % 6]);
  }
  bulb(site[0], HEIGHT + 0.35, -site[1], 9);
  for (const t of plants) {
    if (t.kind > 3 || t.h < 4.5 || Math.abs(t.x) > 135 || Math.abs(t.y) > 95) continue;
    const trunkTop = t.h * 0.42;
    // Palm trunks curve, so their lights go in the crown only.
    if (t.kind < 3) for (let y = 0.4, a = t.x; y < trunkTop; y += 0.11, a += 0.62)
      bulb(t.x + Math.cos(a) * 0.3, y, -t.y + Math.sin(a) * 0.3, 0.62);
    if (rnd() < 0.7)
      for (let i = 0; i < 46; i++) {
        const a = i * 2.399,
          v = -0.5 + (1.4 * i) / 46,
          r = t.w * 0.43 * Math.sqrt(Math.max(0, 1 - v * v));
        bulb(t.x + Math.cos(a) * r, t.h * (0.7 + 0.26 * v), -t.y + Math.sin(a) * r, 0.8, tints[(i + Math.floor(t.x)) & 3 ? 0 : i % 6]);
      }
  }
  // Festoon from lamp to lamp along the park paths.
  for (let i = 1; i < lamps.length; i++) {
    const [a, b, h] = lamps[i - 1],
      [c, d, k] = lamps[i],
      l = Math.hypot(c - a, d - b);
    if (l > 18.5 || h > 4 || k > 4 || Math.hypot(a, b) > 170) continue;
    const n = Math.round(l / 0.55);
    let was: number[] | undefined;
    for (let j = 0; j <= n; j++) {
      const f = j / n,
        now = [a + (c - a) * f, h + (k - h) * f + 0.16 - 2.6 * f * (1 - f), -(b + (d - b) * f)];
      if (was) wire.push(...was, ...now);
      was = now;
      bulb(now[0], now[1] - 0.07, now[2], 1, j % 5 === 2 ? tints[3] : j % 5 === 4 ? tints[5] : warm);
    }
  }
  const strings = new T.BufferGeometry();
  strings.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  strings.setAttribute('hue', new T.Float32BufferAttribute(hue, 3));
  strings.setAttribute('size', new T.Float32BufferAttribute(size, 1));
  const shared = { clock: { value: 0 }, pixels: { value: 800 }, power: { value: 0 }, box: { value: 40 }, focus: { value: new T.Vector3() } };
  const bulbs = new T.Points(
    strings,
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: shared,
      vertexShader: `attribute vec3 hue;attribute float size;varying vec3 h;uniform float clock,pixels;
      void main(){vec4 p=modelViewMatrix*vec4(position,1.);
        // Crown lights sit just in front of the leaves.
        if(abs(size-.8)<.01)p.z=min(-.3,p.z+1.3);gl_Position=projectionMatrix*p;
        float s=fract(sin(dot(position,vec3(12.98,78.23,37.7)))*437.5);
        float want=pixels*.5*size/max(.6,-p.z);
        h=hue*(.72+.28*sin(clock*(.7+s)+s*40.))*min(1.,.62+want/9.);
        gl_PointSize=clamp(want,3.6,90.);}`,
      fragmentShader: `varying vec3 h;uniform float power;void main(){float d=length(gl_PointCoord-.5);
        float g=1.5*exp(-260.*d*d)+.55*exp(-11.*d);
        gl_FragColor=vec4(h*g+vec3(.8,.7,.5)*exp(-700.*d*d),power*(1.-smoothstep(.34,.5,d)));}`,
    }),
  );
  bulbs.frustumCulled = false;
  bulbs.renderOrder = 6;
  const cable = new T.LineSegments(
    new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(wire, 3)),
    new T.LineBasicMaterial({ color: '#1c1a1a' }),
  );
  group.add(bulbs, cable);

  /* snow */
  const COUNT = 2600;
  const flakes = new T.BufferGeometry();
  flakes.setAttribute('position', new T.Float32BufferAttribute(Array.from({ length: COUNT * 3 }, rnd), 3));
  const snow = new T.Points(
    flakes,
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: shared,
      vertexShader: `uniform float clock,pixels,box;uniform vec3 focus;varying float a;
      void main(){float k=fract(position.x*91.7);
        vec3 p=position*box;p.y-=clock*(.9+k*.7)*box/40.;p.x+=sin(clock*.5+k*40.)*box*.014+clock*.25;p.z+=cos(clock*.4+k*31.)*box*.014;
        p=mod(p-focus+box*.5,box)-box*.5+focus;
        vec4 v=viewMatrix*vec4(p,1.);gl_Position=projectionMatrix*v;
        a=smoothstep(.02,.1,-v.z/box)*(1.-smoothstep(.36,.5,length(p-focus)/box))*step(.05,p.y);
        gl_PointSize=clamp(pixels*(.03+.035*k)*box/40./max(.5,-v.z),1.6,16.);}`,
      fragmentShader: `varying float a;uniform float power;void main(){gl_FragColor=vec4(.95,.97,1.,a*power*.85*(1.-smoothstep(.2,.5,length(gl_PointCoord-.5))));}`,
    }),
  );
  snow.frustumCulled = false;
  snow.renderOrder = 7;
  group.add(snow);
  group.visible = false;
  return { group, shared };
}
