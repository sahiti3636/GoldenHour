import { textureMaterial, detailedTrees } from './environment.ts';
import * as T from 'three';
import {
  park,
  buildings,
  roads,
  zones,
  benches,
  dist,
  canPlant,
  ground,
  land,
  rand,
  width,
} from './district.ts';
import { inside, type Point } from './solar.ts';
import { decorate, streetFurniture, trim } from './frontage.ts';
export let cityMesh: T.Mesh;
export const triangleBuilding: number[] = [];
const V = T.Vector3,
  C = T.Color;
export const world = new T.Group(),
  forest = new T.Group(),
  accents = new T.Group(),
  ring = new T.Group();
const add = (obj: T.Object3D) => {
  world.add(obj);
  return obj;
};
const pick = (a: string[]) => a[Math.floor(rand() * a.length)];
const mix = (a: number, b: number) => a + rand() * (b - a);
type Instance = [number, number, number, number, number, number, string, number?];
const details: Instance[] = [],
  trunks: Instance[] = [],
  crowns: Instance[] = [],
  leaves: Instance[] = [],
  rooftops: Instance[] = [],
  roofs: Instance[] = [],
  shrubs: Instance[] = [];
function batch(parent: T.Group, geo: T.BufferGeometry, arr: Instance[], cast = false) {
  const mesh = new T.InstancedMesh(
    geo,
    new T.MeshStandardMaterial({ roughness: 1, flatShading: true }),
    arr.length,
  );
  if (parent === forest) textureMaterial(mesh.material, true);
  const temp = new T.Object3D();
  arr.forEach(([x, y, z, w, h, d, col, angle], i) => {
    temp.position.set(x, z, -y);
    temp.scale.set(w, h, d);
    temp.rotation.y = angle || 0;
    temp.updateMatrix();
    mesh.setMatrixAt(i, temp.matrix);
    mesh.setColorAt(i, new C(col));
  });
  mesh.castShadow = cast;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  parent.add(mesh);
}
export function city() {
  const pts: number[] = [],
    rgb: number[] = [],
    uv: number[] = [];
  const push = (v: Point, h: number, c: T.Color, u = 0, w = 0) => {
    pts.push(v[0], h, -v[1]);
    rgb.push(c.r, c.g, c.b);
    uv.push(u, w);
  };
  for (const [index, b] of buildings.entries()) {
    if (!b.p.some((p) => dist(p) <= 1000)) continue;
    let p = b.p.slice(),
      h = b.heightM;
    if (b.kind === 'shelter' && dist(p[0]) < 155) continue;
    const vectors = p.map(([x, y]) => new T.Vector2(x, y));
    if (T.ShapeUtils.isClockWise(vectors)) {
      vectors.reverse();
      p.reverse();
    }
    const face = new C(
      pick([
        '#ccc5b7',
        '#b6c4c7',
        '#c3c3bc',
        '#b4c1c4',
        '#dbc5ae',
        '#bec6c5',
        '#cccac5',
        '#a8bdca',
        '#ebc9ac',
        '#fff7dc',
        '#eed1aa',
        '#eed0ce',
        '#b2cbc0',
        '#e6e9ef',
        '#f9ebd5',
        '#fffbf3',
        '#d4d7cd',
      ]),
    ).multiplyScalar(mix(0.82, 1));
    const roof = new C(
      pick(['#bfcbd0', '#c3c5ba', '#adbbbc', '#bbc2c4', '#acc1c3', '#d2cfc5', '#94a6b4', '#c4b5ab']),
    ).multiplyScalar(mix(0.66, 1));
    const base = face.clone().multiplyScalar(0.55);
    const tris = T.ShapeUtils.triangulateShape(vectors, []);
    for (const tri of tris) for (const i of tri) push(p[i], h, roof);
    let area = 0;
    p.forEach((a, i) => {
      const v = p[(i + 1) % p.length],
        w = Math.max(1, Math.round(Math.hypot(a[0] - v[0], a[1] - v[1]) / 3.1));
      area += a[0] * v[1] - a[1] * v[0];
      push(a, 0, base);
      push(v, 0, base, w);
      push(a, h, face, 0, b.floors);
      push(v, 0, base, w);
      push(v, h, face, w, b.floors);
      push(a, h, face, 0, b.floors);
    });
    while (triangleBuilding.length < pts.length / 9) triangleBuilding.push(index);
    if (area < 58) continue;
    const center = p.reduce(([x, y], [a, b]) => [x + a / p.length, y + b / p.length] as Point, [
      0, 0,
    ] as Point);
    const [x, y] = center,
      ang = Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
    decorate(p, h, b.floors, center, '#' + face.getHexString());
    if (dist(center) > 430 && inside(center, p))
      rooftops.push([x, y, h + 1.02, 3.1, 2.04, 2.7, '#cfc6ae', ang]);
    if (dist(center) < 1000) {
      p.forEach(([a, b], i) => {
        const [c, d] = p[(i + 1) % p.length];
        rooftops.push([
          (a + c) / 2,
          (b + d) / 2,
          h + 0.36,
          Math.hypot(c - a, d - b),
          0.72,
          0.16,
          '#dedbd0',
          Math.atan2(d - b, c - a),
        ]);
      });
    }
  }
  const g = new T.BufferGeometry();
  for (const [name, data, count] of [
    ['position', pts, 3],
    ['color', rgb, 3],
    ['uv', uv, 2],
  ] as const)
    g.setAttribute(name, new T.Float32BufferAttribute(data, count));
  g.computeVertexNormals();
  const mat = new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'varying vec2 vWall;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vWall=uv;');
    shader.fragmentShader =
      'varying vec2 vWall;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
     if(vWall.y>0.0){
       vec2 f=fract(vWall);
       float lod=1.0-smoothstep(.24,.85,max(fwidth(vWall.x),fwidth(vWall.y)));
       float seed=fract(sin(dot(floor(vWall),vec2(12.99,78.233)))*437.51);
       vec2 rect=abs(f-vec2(.5,.52));
       float profile=fract((vColor.r/max(vColor.g,.001))*4.07+.21);
       float cut=max(rect.x/(.19+.165*profile),rect.y/(.22+.098*profile));
       vec3 wall=diffuseColor.rgb*(.95+.05*f.y);
       if(profile<.35&&f.y>.79&&f.y<.84&&rect.x<.315)wall*=.67;
       if(cut<1.12)wall*=1.18;
       if(cut<1.01)wall*=.26;
       if(cut<.94){
        vec3 glass=mix(vec3(.015,.03,.036),vec3(.13,.24,.31),f.y*seed);
        if(seed<.31)glass+=vec3(.17,.134,.093)*(.75+.2*sin(f.x*60.));
        if(rect.x<.012||abs(f.y-.69)<.012||abs(rect.x-.18)<.008)glass=vec3(.19,.21,.22);
        if(profile>.75&&fract(f.x*16.)<.078)glass*=.38;
        glass+=vec3(.047,.073,.099)*smoothstep(.37,.72,f.y);
        wall=glass;
       }
       if(f.y<.07)wall*=.7;
       if(f.y>.903)wall*=.65;
       if(f.y>.946)wall*=1.6;
       diffuseColor.rgb=mix(diffuseColor.rgb,wall,lod);
     }`,
      );
  };
  const block = new T.Mesh(g, mat);
  block.castShadow = block.receiveShadow = true;
  cityMesh = block;
  add(block);
  batch(world, new T.BoxGeometry(), rooftops);
}
function plant() {
  const trees: number[][] = [];
  const greens = [
    '#526b38',
    '#65813c',
    '#728a42',
    '#90a648',
    '#7f973f',
    '#3e693f',
    '#487442',
    '#95aa49',
    '#adac4a',
    '#628942',
  ];
  function tree(x: number, y: number, r: number, detail: boolean) {
    const h = Math.max(2.5 + r * 1.25, r * mix(1.6, 2.85)),
      col = pick(greens);
    trees.push([x, y, r]);
    trunks.push([x, y, h * 0.46, 0.107 * r, h * 0.92, 0.107 * r, '#695440']);
    crowns.push([x, y, h, r, r * mix(0.78, 1.14), r, col, rand() * 6]);
    if (detail)
      for (let j = 0; j < 6; j++) {
        const a = j * 2.4 + x,
          s = r * mix(0.4, 0.78);
        leaves.push([
          x + Math.cos(a) * r * 0.66,
          y + Math.sin(a) * r * 0.66,
          h + mix(-0.45, 0.46) * r,
          s,
          s * mix(0.8, 1.36),
          s,
          j % 2 ? col : pick(greens),
          rand() * 6,
        ]);
      }
  }
  // Coarse land cover guides the artwork. No individual tree is a surveyed obstruction.
  for (let i = 0; i < 22000; i++) {
    const p: Point = [mix(-1000, 1000), mix(-1000, 1000)];
    if (dist(p) > 997 || inside(p, park) || land(p) !== 10) continue;
    if (
      roads.some((r) =>
        r.p.some(([x, y], i) => {
          if (!i) return false;
          const [a, b] = r.p[i - 1],
            w = width(r.type) * 0.5 + 0.38;
          if (
            p[0] < Math.min(x, a) - w ||
            p[0] > Math.max(x, a) + w ||
            p[1] < Math.min(y, b) - w ||
            p[1] > Math.max(y, b) + w
          )
            return false;
          const t = Math.max(
            0,
            Math.min(
              1,
              ((p[0] - x) * (a - x) + (p[1] - y) * (b - y)) / ((x - a) ** 2 + (y - b) ** 2 || 1),
            ),
          );
          return Math.hypot(x + (a - x) * t - p[0], y + (b - y) * t - p[1]) < w;
        }),
      )
    )
      continue;
    tree(...p, mix(2.9, 6), dist(p) < 260);
  }
  for (const z of zones.filter(
    (z) => ['park', 'garden', 'forest', 'wood'].includes(z.type) && z.id !== 741214123,
  )) {
    const xs = z.p.map((p) => p[0]),
      ys = z.p.map((p) => p[1]);
    for (let i = 0; i < 140; i++) {
      const p: Point = [mix(Math.min(...xs), Math.max(...xs)), mix(Math.min(...ys), Math.max(...ys))];
      if (dist(p) < 995 && inside(p, z.p) && rand() < 0.24) tree(...p, mix(2.6, 4.9), false);
    }
  }
  for (const road of roads.filter((r) => width(r.type) >= 5)) {
    const w = width(road.type);
    road.p.forEach(([x, y], i) => {
      if (!i) return;
      const [a, b] = road.p[i - 1],
        len = Math.hypot(a - x, b - y),
        angle = Math.atan2(b - y, a - x);
      for (let j = 5; j < len; j += mix(11, 25)) {
        if (rand() > 0.61) continue;
        const off = (rand() < 0.5 ? 1 : -1) * (w * 0.5 + 1.1);
        const p: Point = [
          x + Math.cos(angle) * j - Math.sin(angle) * off,
          y + Math.sin(angle) * j + Math.cos(angle) * off,
        ];
        if (dist(p) < 997 && !inside(p, park)) tree(...p, mix(1.6, 3.2), dist(p) < 230);
      }
    });
  }
  const parkTrees: Point[] = [];
  for (let i = 0; i < 2300 && parkTrees.length < 226; i++) {
    const p: Point = [mix(-129, 121), mix(-84, 62)];
    if (!canPlant(p) || parkTrees.some(([x, y]) => Math.hypot(x - p[0], y - p[1]) < 5.6)) continue;
    if (land(p) !== 10 && rand() < 0.67) continue;
    parkTrees.push(p);
    tree(...p, mix(1.9, 4.6), true);
  }
  for (let i = 0; i < 1150; i++) {
    const p: Point = [mix(-128, 119), mix(-81, 58)];
    if (canPlant(p))
      shrubs.push([
        ...p,
        0.38,
        mix(0.4, 1.15),
        mix(0.4, 1.05),
        0.9,
        pick(['#728b3c', '#9fa73f', '#b5904d', '#6c8e4e', '#4f7431']),
        rand() * 6,
      ]);
  }
  const crown = new T.IcosahedronGeometry(1, 1);
  const ps = crown.attributes.position;
  for (let i = 0; i < ps.count; i++) {
    const v = new V().fromBufferAttribute(ps, i);
    v.multiplyScalar(0.86 + Math.sin(v.x * 7 + v.y * 13 + v.z * 20) * 0.11);
    ps.setXYZ(i, v.x, v.y, v.z);
  }
  crown.computeVertexNormals();
  batch(forest, new T.CylinderGeometry(0.6, 1, 1, 9), trunks);
  forest.add(detailedTrees(crowns, shrubs));
  batch(forest, crown, crowns, true);
  batch(forest, new T.IcosahedronGeometry(1, 1), leaves, true);
  batch(forest, new T.IcosahedronGeometry(1, 1), shrubs);
  return trees;
}
export function fixtures(detailed = false) {
  for (const b of buildings.filter((b) => b.kind === 'shelter' && dist(b.p[0]) < 150)) {
    const xs = b.p.map((p) => p[0]),
      ys = b.p.map((p) => p[1]),
      x = (Math.max(...xs) + Math.min(...xs)) / 2,
      y = (Math.max(...ys) + Math.min(...ys)) / 2;
    const r = (Math.max(...xs) - Math.min(...xs)) / 2 + 0.3;
    roofs.push(
      [x, y, 3.6, r * 1.17, 1.8, r * 1.17, '#a95636', 0.38],
      [x, y, 4.6, 0.28, 0.65, 0.28, '#f4c579'],
    );
    for (let j = 0; j < 8; j++)
      details.push([
        x + Math.sin(j * 0.785) * r * 0.87,
        y + Math.cos(j * 0.785) * r * 0.87,
        1.42,
        0.26,
        2.84,
        0.26,
        '#eacf98',
      ]);
  }
  for (const {
    p: [x, y],
  } of benches) {
    const a =
      Math.min(Math.abs(x - 44), Math.abs(x + 41), Math.abs(x - 113), Math.abs(x + 124)) < 6
        ? Math.PI / 2
        : 0;
    if (detailed) {
      const part = (
        offset: number,
        z: number,
        depth: number,
        w: number,
        h: number,
        d: number,
        col: string,
      ) =>
        details.push([
          x + offset * Math.cos(a) + depth * Math.sin(a),
          y + offset * Math.sin(a) - depth * Math.cos(a),
          z,
          w,
          h,
          d,
          col,
          a,
        ]);
      for (let i = 0; i < 5; i++)
        part(0, 0.485, i * 0.114 - 0.23, 1.98, 0.054, 0.098, i % 2 ? '#a0562b' : '#cd7b43');
      for (let i = 0; i < 4; i++)
        part(0, 0.632 + i * 0.117, 0.24 + i * 0.018, 1.98, 0.098, 0.056, i % 2 ? '#c86b30' : '#ac4e24');
      for (const sign of [-1, 1]) {
        part(sign * 0.786, 0.45, 0, 0.072, 0.069, 0.592, '#353639');
        part(sign * 0.79, 0.708, 0.28, 0.047, 0.61, 0.046, '#22282c');
        for (const depth of [-0.19, 0.22])
          part(sign * 0.786, 0.33, depth, 0.067, 0.66, 0.066, '#343739');
        part(sign * 0.786, 0.682, 0, 0.067, 0.059, 0.532, '#414348');
      }
      continue;
    }
    details.push(
      [x, y, 0.48, 1.88, 0.23, 0.52, '#995538', a],
      [x + 0.2 * Math.sin(a), y - 0.2 * Math.cos(a), 0.83, 1.88, 0.57, 0.115, '#ae6947', a],
    );
    for (const sign of [-1, 1])
      details.push([
        x + sign * 0.65 * Math.cos(a),
        y + sign * 0.65 * Math.sin(a),
        0.22,
        0.18,
        0.44,
        0.45,
        '#483b2e',
        a,
      ]);
  }
  for (let k = 0; k < 5; k++)
    for (let i = 0; i < 34; i++) {
      const a = -0.73 + i * 0.089,
        r = 11.5 + k * 0.79;
      details.push([
        67 + r * Math.cos(a),
        -10 + r * Math.sin(a),
        0.14 * k + 0.12,
        r * 0.093,
        0.25 + 0.28 * k,
        0.87,
        '#c8b797',
        a + Math.PI / 2,
      ]);
    }
  for (const x of [95, 101])
    for (const y of [-7, -23]) {
      const col = pick(['#b95736', '#558b94', '#da9938']);
      roofs.push([x, y, 2.75, 1.8, 1.35, 1.8, col]);
      for (const a of [-0.76, 0.76])
        for (const b of [-0.76, 0.76]) details.push([x + a, y + b, 1, 0.13, 2, 0.13, '#f3cc66']);
      details.push([x, y, 1.1, 1.8, 0.25, 1.8, col], [x + 1.8, y, 0.58, 2, 0.4, 0.88, col]);
    }
  for (const [x, y] of [
    [6, -49],
    [-82, -56],
  ])
    for (let k = -2; k <= 2; k++) details.push([x + k * 1.3, y, 0.67, 0.37, 1.34, 2, '#3e838c']);
  batch(world, new T.BoxGeometry(), details, true);
  batch(world, new T.ConeGeometry(1, 1, 8), roofs, true);
}
function outline(list: Point[], group: T.Group, hex: number, w: number, h: number, opacity: number) {
  const v: number[] = [];
  for (let i = 1; i < list.length; i++) {
    const [a, b] = list[i - 1],
      [x, y] = list[i],
      l = Math.hypot(x - a, y - b) || 1,
      dx = ((y - b) / l) * w * 0.5,
      dy = ((x - a) / l) * w * 0.5;
    const quad = [
      [x + dx, h, -y + dy],
      [x - dx, h, -y - dy],
      [a + dx, h, -b + dy],
      [a - dx, h, -b - dy],
    ];
    for (const j of [0, 1, 2, 1, 3, 2]) v.push(...quad[j]);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(v, 3));
  group.add(
    new T.Mesh(
      geo,
      new T.MeshBasicMaterial({
        color: hex,
        transparent: true,
        opacity,
        side: T.DoubleSide,
        depthWrite: false,
        blending: T.AdditiveBlending,
      }),
    ),
  );
}
// Keep a second unshaded texture for the analysis layer, created on first use.
const surfaces: {
  m: T.MeshStandardMaterial;
  original: T.Texture;
  blank?: T.Texture;
  size: number;
  res: number;
}[] = [];
export function setTrees(show: boolean) {
  forest.visible = show;
  for (const s of surfaces) {
    if (!show && !s.blank) {
      s.blank = new T.CanvasTexture(ground(s.size, s.res, []));
      s.blank.colorSpace = T.SRGBColorSpace;
      s.blank.anisotropy = 8;
    }
    s.m.map = show ? s.original : s.blank!;
  }
}
export function makeScene() {
  const trees = plant();
  city();
  streetFurniture();
  world.add(trim);
  fixtures();
  for (const [size, res] of [
    [2000, 4096],
    [352, 2048],
  ]) {
    const map = new T.CanvasTexture(ground(size, res, trees));
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 8;
    const plane = new T.Mesh(
      size === 352 ? new T.PlaneGeometry(size, size) : new T.CircleGeometry(1000, 360),
      new T.MeshStandardMaterial({ map, roughness: 1 }),
    );
    textureMaterial(plane.material);
    surfaces.push({ m: plane.material, original: map, size, res });
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = size === 352 ? 0.018 : 0;
    plane.receiveShadow = true;
    world.add(plane);
  }
  for (const [w, k] of [
    [6, 0.095],
    [3, 0.17],
    [1.4, 0.52],
    [0.64, 1],
  ])
    outline(park, accents, 0xffab29, w, 0.24, k);
  const circle = Array.from({ length: 361 }, (_, i): Point => [
    Math.sin((i * Math.PI) / 180) * 1000,
    Math.cos((i * Math.PI) / 180) * 1000,
  ]);
  outline(circle, ring, 0xffb640, 4, 0.65, 1);
  for (let i = 0; i < 360; i += 3) {
    const [x, y] = circle[i],
      s = i % 15 === 0 ? 0.974 : 0.99;
    outline(
      [
        [x * s, y * s],
        [x, y],
      ],
      ring,
      0xffd381,
      1.5,
      0.65,
      0.92,
    );
  }
  const base = new T.Mesh(
    new T.CylinderGeometry(1001, 1001, 39, 240),
    new T.MeshBasicMaterial({ color: '#142b39', fog: false }),
  );
  base.position.y = -20;
  world.add(base);
  outline(circle, ring, 0xec9e3a, 10, 2, 0.75);
  const rim = new T.Mesh(
    new T.CylinderGeometry(1002, 1002, 3, 240, 1, true),
    new T.MeshBasicMaterial({ color: '#dfaa5c', fog: false }),
  );
  rim.position.y = -25;
  ring.add(rim);
  world.add(forest, accents, ring);
  return world;
}
