import * as T from 'three';
import { park, roads, canPlant, dist, land, width } from '../district.ts';
import { inside, type Point } from '../solar.ts';
import { at, length } from './path.ts';
let seed = 82731;
export function rnd() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 4294967296;
}
export const mix = (a: number, b: number) => a + rnd() * (b - a);
export type Plant = { x: number; y: number; h: number; w: number; kind: number };
const near = Array.from({ length: Math.ceil(length) }, (_, i) => at(i));
const wayDistance = ([x, y]: Point) =>
  Math.min(...near.map((v) => (x - v.x) ** 2 + (y + v.z) ** 2)) ** 0.5;
export function layout() {
  const result: Plant[] = [];
  const tree = (x: number, y: number, h: number, kind: number, w: number) =>
    result.push({ x, y, h, w, kind });
  for (let i = 0; i < 1900; i++) {
    const p: Point = [mix(-129, 121), mix(-83, 60)];
    if (!canPlant(p)) continue;
    const [x, y] = p,
      d = wayDistance(p),
      hero = x > -49 && x < 1 && y > -46 && y < 31;
    const size = mix(4.3, 13.2);
    if (d < 3.1 || result.some((t) => Math.hypot(t.x - x, t.y - y) < (hero ? 8.3 : 5.6))) continue;
    if (hero && d < 6 && size > 7) continue;
    const kind = rnd() < 0.085 ? 3 : Math.floor(rnd() * 3);
    tree(x, y, kind === 3 ? mix(10, 16) : size, kind, kind === 3 ? mix(5.4, 9) : size * mix(0.83, 1.4));
  }
  // Keep small plants together in irregular beds below mature trees.
  const mature = result.slice();
  for (const t of mature) {
    if (rnd() > 0.56) continue;
    const a = mix(0, 6.28),
      w = mix(0.8, 1.55);
    for (let j = 0; j < 9; j++) {
      const x = t.x + Math.sin(a) * mix(0, 2.9) + mix(-0.83, 0.83),
        y = t.y + Math.cos(a) * mix(0, 2.9) + mix(-0.83, 0.83);
      if (canPlant([x, y])) tree(x, y, w * mix(0.45, 1.03), j < 3 ? 5 : 4, w * mix(0.84, 1.48));
    }
  }
  for (let i = 0; i < 23500; i++) {
    const p: Point = [mix(-999, 999), mix(-999, 999)];
    if (dist(p) > 999 || inside(p, park) || land(p) !== 10) continue;
    tree(...p, mix(7, 13), Math.floor(rnd() * 3), mix(6, 13));
  }
  for (const road of roads.filter((r) => width(r.type) >= 5)) {
    const w = width(road.type);
    for (let i = 1; i < road.p.length; i++) {
      const [x, y] = road.p[i - 1],
        [u, v] = road.p[i],
        l = Math.hypot(u - x, v - y);
      for (let m = 4; m < l; m += mix(7, 19)) {
        const o = (rnd() > 0.5 ? 1 : -1) * (w / 2 + 1.1);
        const p: Point = [
          x + ((u - x) * m) / l + ((v - y) * o) / l,
          y + ((v - y) * m) / l - ((u - x) * o) / l,
        ];
        if (dist(p) < 990 && !inside(p, park)) tree(...p, mix(5, 11), Math.floor(rnd() * 3), mix(5, 11));
      }
    }
  }
  return result;
}
// Draw individual branches, fronds and leaf sprays into reusable cutout textures.
// Intersecting leaf sections and a curved crown give volume when viewed from above.
function specimen(kind: number, top = false) {
  const el = document.createElement('canvas'),
    res = kind < 4 ? 768 : 384;
  el.width = el.height = res;
  const g = el.getContext('2d')!;
  g.scale(res / 1000, res / 1000);
  g.lineCap = 'round';
  const hue = [93, 74, 115, 88, 83, 85][kind];
  function branch(x: number, y: number, u: number, v: number, size: number) {
    g.strokeStyle = '#44352a';
    g.lineWidth = size;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(u, v);
    g.stroke();
    g.strokeStyle = '#9c7952';
    g.lineWidth = size * 0.26;
    g.beginPath();
    g.moveTo(x - size * 0.23, y);
    g.lineTo(u - size * 0.2, v);
    g.stroke();
  }
  function spray(x: number, y: number, r: number, bright: number) {
    for (let i = 0; i < 10; i++) {
      const a = rnd() * 6.283,
        l = Math.sqrt(rnd()) * r,
        px = x + Math.cos(a) * l,
        py = y + Math.sin(a) * l * 0.74;
      const h = hue + mix(-13, 10),
        b = bright + mix(-7, 6) - Math.sin(a) * 6;
      for (let j = 0; j < 30; j++) {
        const d = r * mix(0.04, 0.46),
          q = rnd() * 6.283;
        const light = Math.min(68, Math.max(7, b + mix(-9, 10) - Math.sin(q) * 6));
        g.fillStyle = 'hsl(' + Math.floor(h) + ' 42% ' + Math.floor(light) + '%)';
        if (kind === 5 && rnd() < 0.15) g.fillStyle = rnd() < 0.6 ? '#de7764' : '#fbd088';
        g.beginPath();
        g.ellipse(
          px + Math.cos(q) * d,
          py + Math.sin(q) * d,
          r * mix(0.065, 0.17),
          r * mix(0.035, 0.092),
          q,
          0,
          Math.PI * 2,
        );
        g.fill();
      }
    }
  }
  if (kind === 3 && !top) {
    let x = 500;
    for (let j = 0; j < 70; j++) {
      let u = 500 - Math.sin(j * 0.033) * 38;
      branch(x, 1000 - j * 11, u, 989 - j * 11, 27 - j * 0.15);
      x = u;
    }
    for (let k = 0; k < 32; k++) {
      const side = k % 2 ? 1 : -1,
        dx = side * mix(180, 435),
        dy = mix(-73, 160);
      let ox = x,
        oy = 230;
      for (let j = 1; j <= 65; j++) {
        const t = j / 65,
          u = x + dx * t,
          v = 230 + dy * t - 102 * Math.sin(t * 3.1);
        const span = Math.sin(t * Math.PI) ** 0.55 * mix(29, 75);
        g.strokeStyle = 'hsl(87 48% ' + mix(13, 46) + '%)';
        g.lineWidth = 3.2;
        g.beginPath();
        g.moveTo(ox, oy);
        g.lineTo(u, v);
        g.lineTo(u + side * span * 0.42, v + span);
        g.stroke();
        ox = u;
        oy = v;
      }
    }
  } else {
    const shrub = kind >= 4,
      yp = top ? 490 : shrub ? 620 : 374;
    const tips: number[][] = [];
    if (!top && !shrub) branch(500, 1020, 490, 577, 45);
    for (let i = 0; i < 19; i++) {
      const a = i * 2.4,
        r = i < 14 ? mix(213, 347) : mix(0, 184);
      const x = 500 + Math.cos(a) * r,
        y = yp + Math.sin(a) * r * (top ? 1 : 0.72);
      if (!top && !shrub) {
        const mid = 490 + (x - 490) * 0.36;
        branch(490, 670, mid, y * 0.4 + 335, 19);
        branch(mid, y * 0.4 + 335, x, y, 9);
      }
      for (let j = 0; j < 11; j++) {
        const q = j * 2.41,
          u = x + Math.cos(q) * mix(0, 95),
          v = y + Math.sin(q) * mix(0, 69);
        if (!top && !shrub) branch(x, y, u, v, 3);
        tips.push([u, v, mix(29, 69), mix(15, 31) + (yp - v) * 0.043]);
      }
    }
    tips.sort((a, b) => b[1] - a[1]);
    for (const [x, y, r, l] of tips) spray(x, y, r, l);
  }
  const tex = new T.CanvasTexture(el);
  tex.colorSpace = T.SRGBColorSpace;
  return tex;
}
export function grove(plants: Plant[]) {
  const root = new T.Group();
  const temp = new T.Object3D(),
    geo = new T.PlaneGeometry(),
    mats: T.MeshBasicMaterial[] = [];
  const overhead = specimen(0, true),
    clock = { value: 0 },
    crown = new T.PlaneGeometry(1, 1, 6, 6);
  for (let kind = 0; kind <= 5; kind++) {
    const arr = plants.filter((t) => t.kind === kind);
    for (const flat of [false, true]) {
      if (flat && kind === 3) continue;
      const mat = new T.MeshBasicMaterial({
        map: flat ? overhead : specimen(kind),
        alphaTest: 0.42,
        side: T.DoubleSide,
      });
      mat.onBeforeCompile = (s) => {
        s.uniforms.breeze = clock;
        s.vertexShader =
          'uniform float breeze;\n' +
          s.vertexShader
            .replace(
              '#include <begin_vertex>',
              `#include <begin_vertex>
       vec3 midpoint=instanceMatrix[3].xyz;
       float pitch=normalize(cameraPosition-midpoint).y;
       float turn=atan(cameraPosition.x-midpoint.x,cameraPosition.z-midpoint.z);
       float tilt=clamp(pitch,0.,1.);
       float w=length(instanceMatrix[0].xyz);
       float height=length(instanceMatrix[1].xyz);
       float nearCam=smoothstep(1.,5.,distance(cameraPosition,midpoint));
       float seed=fract(abs(dot(midpoint.xz,vec2(.858,.39))));
       vec3 dir=normalize(instanceMatrix[0].xyz);
       float side=atan(-dir.z,dir.x);
       float heading=turn+.72*sin(side*2.+seed*6.);
       vec3 axis=vec3(cos(heading),0.,-sin(heading));
       vec3 towards=vec3(sin(heading),0.,cos(heading));
       float a=clamp(tilt*1.1,0.,1.24);
       vec3 section=axis*position.x*w;
       section+=vec3(0.,height*position.y,0.);
       section-=towards*height*max(0.,position.y+.04)*.44*sin(a);
       if(height<2.)section-=towards*w*.59*position.y*tilt;
       section+=towards*w*.072*cos(side*2.1)*smoothstep(-.32,.08,position.y);
       ${
         flat
           ? `section=vec3(position.x*w,0.,position.y*w)*smoothstep(.28,.84,tilt);
       section.xz=mat2(cos(seed*6.),sin(seed*6.),-sin(seed*6.),cos(seed*6.))*section.xz;
       section.y+=.31*w*(.22-3.1*dot(position.xy,position.xy));`
           : ''
       }
       vec3 worldCard=midpoint+section*nearCam;
       worldCard.x+=.009*max(0.,worldCard.y)*sin(breeze*1.4+midpoint.z*.35+seed);
     `,
            )
            .replace(
              '#include <project_vertex>',
              `vec4 mvPosition=viewMatrix*vec4(worldCard,1.);gl_Position=projectionMatrix*mvPosition;`,
            );
      };
      mat.customProgramCacheKey = () => (flat ? 'top-view' : 'side-view');
      mats.push(mat);
      const n = flat ? 1 : kind < 4 ? 2 : 1;
      const inst = new T.InstancedMesh(flat && kind < 4 ? crown : geo, mat, arr.length * n);
      let index = 0;
      for (const { x, y, w, h } of arr) {
        const shade = new T.Color().setHSL(mix(0.14, 0.25), mix(0.01, 0.19), mix(0.47, 0.9));
        if (kind === 1 && Math.sin(x * 2.36 + y) > 0.72) shade.setRGB(1.39, 0.72, 0.47);
        for (let j = 0; j < n; j++) {
          temp.position.set(x, flat ? h * (kind < 4 ? 0.89 : 0.42) : h * (kind >= 4 ? 0.43 : 0.5), -y);
          temp.scale.set(w, flat ? w : h, 1);
          temp.rotation.set(flat ? -Math.PI / 2 : 0, flat ? 0 : x + (j * Math.PI) / n, flat ? x : 0);
          temp.updateMatrix();
          inst.setMatrixAt(index, temp.matrix);
          inst.setColorAt(index++, shade);
        }
      }
      root.add(inst);
    }
  }
  return { root, mats, clock };
}
