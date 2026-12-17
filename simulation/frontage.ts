import * as T from 'three';
import { roads, width, dist, buildings, segDist, rand } from './district.ts';
import { inside, type Point } from './solar.ts';

// Building ornament is illustrative. Only the footprint and vertical envelope
// participate in the analytic shade calculation.
type Box = [number, number, number, number, number, number, string, number];
type Tile = { x: number; y: number; boxes: Box[]; drums: Box[]; mesh?: T.Group };
const tiles = new Map<string, Tile>();
function tile(x: number, y: number) {
  const a = Math.floor(x / 90),
    b = Math.floor(y / 90),
    key = a + ',' + b;
  if (!tiles.has(key)) tiles.set(key, { x: a * 90 + 45, y: b * 90 + 45, boxes: [], drums: [] });
  return tiles.get(key)!;
}
const box = new T.BoxGeometry(),
  round = new T.CylinderGeometry(0.5, 0.5, 1, 14);
const material = new T.MeshStandardMaterial({ roughness: 0.84 });
function mesh(parts: Box[], shape: T.BufferGeometry) {
  const inst = new T.InstancedMesh(shape, material, parts.length),
    t = new T.Object3D();
  parts.forEach(([x, y, h, w, v, d, c, angle], i) => {
    t.position.set(x, h, -y);
    t.scale.set(w, v, d);
    t.rotation.y = angle;
    t.updateMatrix();
    inst.setMatrixAt(i, t.matrix);
    inst.setColorAt(i, new T.Color(c));
  });
  inst.receiveShadow = true;
  inst.castShadow = true;
  return inst;
}
export const trim = new T.Group();
export function updateTrim(x: number, y: number, range: number) {
  let changed = false;
  for (const t of tiles.values()) {
    const visible = Math.hypot(t.x - x, t.y - y) < range + 64;
    if (!visible && !t.mesh) continue;
    if (!t.mesh) {
      const group = new T.Group();
      group.add(mesh(t.boxes, box));
      if (t.drums.length) group.add(mesh(t.drums, round));
      group.visible = false;
      trim.add(group);
      t.mesh = group;
    }
    if (t.mesh.visible !== visible) {
      t.mesh.visible = visible;
      changed = true;
    }
  }
  return changed;
}
const streets = roads
  .filter((r) => width(r.type) >= 4)
  .flatMap((r) => r.p.slice(1).map((p, i) => [p, r.p[i]] as [Point, Point]));
const grid = new Map<string, typeof streets>();
for (const pair of streets) {
  const [a, b] = pair;
  for (
    let i = Math.floor((Math.min(a[0], b[0]) - 42) / 75);
    i <= Math.floor((Math.max(a[0], b[0]) + 42) / 75);
    i++
  )
    for (
      let j = Math.floor((Math.min(a[1], b[1]) - 42) / 75);
      j <= Math.floor((Math.max(a[1], b[1]) + 42) / 75);
      j++
    ) {
      const k = i + ',' + j;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push(pair);
    }
}
const pick = (a: string[]) => a[Math.floor(rand() * a.length)];
const steel = '#37434a',
  ivory = '#f4f0e4';
export function decorate(p: Point[], h: number, n: number, center: Point, frontColor: string) {
  const [cx, cy] = center,
    t = tile(cx, cy),
    s = grid.get(Math.floor(cx / 75) + ',' + Math.floor(cy / 75)) || [];
  let best = Infinity,
    side = 0;
  const accent = pick([
    '#a05d3c',
    '#88563d',
    '#617578',
    '#84766d',
    '#4c5760',
    '#a59679',
    '#7f9098',
    '#c58e59',
  ]);
  const style = Math.floor(rand() * 5);
  for (let i = 0; i < p.length; i++) {
    const [x, y] = p[i],
      [u, v] = p[(i + 1) % p.length],
      len = Math.hypot(u - x, v - y);
    if (len < 3) continue;
    const out: Point = [(x + u) * 0.5 + (2 * (v - y)) / len, (y + v) * 0.5 - (2 * (u - x)) / len];
    const cost = Math.min(50, ...s.map(([a, b]) => segDist(out, a, b))) - 0.11 * Math.min(13, len);
    if (cost < best) {
      side = i;
      best = cost;
    }
  }
  const [x, y] = p[side],
    [u, v] = p[(side + 1) % p.length],
    len = Math.hypot(u - x, v - y);
  if (len < 3.5) return;
  const a = Math.atan2(v - y, u - x),
    c = Math.cos(a),
    sn = Math.sin(a);
  function part(
    offset: number,
    z: number,
    depth: number,
    w: number,
    height: number,
    d: number,
    col: string,
  ) {
    t.boxes.push([x + c * offset + sn * depth, y + sn * offset - c * depth, z, w, height, d, col, a]);
  }
  const stride = h / n,
    l = Math.min(len, 22),
    gate = Math.min(l * 0.43, 4.2);
  const dark = style === 1 ? '#584438' : steel;
  part(l * 0.29, stride * 0.36, 0.045, gate, stride * 0.72, 0.11, dark);
  for (let k = 0; k < 12; k++)
    part(l * 0.29 + gate * (k / 12 - 0.45), stride * 0.35, 0.11, 0.033, stride * 0.69, 0.04, '#91948d');
  part(l * 0.29, stride * 0.78, 0.23, gate + 0.55, 0.21, 0.56, accent);
  if (n > 1) {
    const at = l * (style % 2 ? 0.27 : 0.73),
      w = Math.min(l * 0.4, 4.8);
    const base = stride * 0.94;
    part(l - at, (base + h) / 2, 0.15, w * 0.67, h - base, 0.32, accent);
    if (style === 0 || style === 4) {
      for (let j = 0; j < 5; j++)
        part(
          l - at + w * (0.33 + 0.035 * j),
          (base + h) / 2,
          0.22,
          0.074,
          h - base + 0.38,
          0.44,
          style === 4 ? dark : ivory,
        );
    }
    if (style === 1 || style === 3) {
      for (const q of [-1, 1]) part(at + q * w * 0.49, h + 0.63, 0.33, 0.16, 1.34, 0.74, accent);
      part(at, h + 1.29, 0.43, w + 0.27, 0.16, 1.06, accent);
    }
    if (l > 11) {
      const mid = l * 0.5;
      for (let k = 0; k < 4; k++)
        part(mid + (k - 1.5) * 0.19, h * 0.5, 0.11, 0.11, h + 0.72, 0.31, style % 2 ? accent : ivory);
      for (let j = 1; j < n; j++) part(l * 0.5, j * stride + 0.04, 0.16, l + 0.2, 0.17, 0.55, ivory);
    }
    part(l - at, h + 0.2, 0.15, w * 0.75, 0.35, 0.5, ivory);
    for (let j = 1; j < n; j++) {
      const z = j * stride;
      part(l - at, z + stride * 0.51, 0.34, w * 0.43, stride * 0.57, 0.07, steel);
      for (let k = -1; k < 2; k++)
        part(l - at + w * 0.13 * k, z + stride * 0.51, 0.39, 0.06, stride * 0.58, 0.05, ivory);
      part(l - at, z + stride * 0.18, 0.42, w * 0.52, 0.12, 0.28, ivory);
      part(at, z + stride * 0.46, 0.01, w * 0.65, stride * 0.87, 0.14, '#293e4a');
      part(at, z + stride * 0.45, 0.1, 0.09, stride * 0.89, 0.12, ivory);
      part(at, z, 0.5, w + 0.32, 0.26, 1.28, style === 0 ? accent : ivory);
      part(at, z + 0.34, 1.03, w + 0.24, style === 2 ? 0.62 : 0.25, 0.12, frontColor);
      for (let k = 0; k < 3; k++) part(at, z + 0.54 + k * 0.21, 1.06, w + 0.22, 0.047, 0.07, steel);
      for (const q of [-0.49, 0, 0.49]) part(at + q * w, z + 0.51, 1.06, 0.06, 1, 0.06, steel);
      if (style !== 3)
        for (const q of [-1, 1])
          part(
            at + q * w * 0.51,
            z + stride * 0.5,
            0.54,
            0.18,
            stride,
            1.15,
            q === 1 && style === 1 ? accent : ivory,
          );
      if (rand() < 0.5) part(at - 0.29 * w, z + 0.42, 0.82, 0.86, 0.51, 0.34, '#48733a');
    }
    part(at, h + 0.08, 0.5, w + 0.52, 0.31, 1.48, ivory);
  }
  if (best > 2.7 && l > 6) {
    part(l * 0.74, 0.54, 1.55, l * 0.45, 1.08, 0.18, frontColor);
    part(l * 0.74, 1.14, 1.55, l * 0.45, 0.12, 0.32, accent);
    for (let j = 0; j < 3; j++) part(l * 0.74, 1.24 + j * 0.12, 1.55, l * 0.45, 0.04, 0.06, steel);
    part(l * 0.29, 0.28, 1.57, l * 0.43, 0.45, 0.11, dark);
    for (let j = 0; j < 7; j++) part(l * 0.29, 0.55 + j * 0.13, 1.57, l * 0.43, 0.091, 0.12, dark);
    for (const q of [0.055, 0.53, 0.96]) part(q * l, 0.79, 1.55, 0.3, 1.58, 0.29, ivory);
  }
  if (h < 4 || !inside(center, p)) return;
  const dx = (rand() - 0.5) * Math.min(4, len * 0.43);
  const bx = cx + dx * c,
    by = cy + dx * sn;
  if (inside([bx, by], p)) {
    const w = Math.min(3.8, l * 0.46),
      ht = 1.9 + rand() * 0.65;
    t.boxes.push(
      [bx, by, h + ht / 2, w, ht, 2.55, frontColor, a],
      [bx, by, h + ht + 0.075, w + 0.36, 0.15, 2.91, ivory, a],
    );
    if (rand() < 0.84) {
      const col = pick(['#253239', '#323734', '#e6dfce', '#425254']);
      t.drums.push(
        [bx, by, h + ht + 0.91, 1.39, 1.54, 1.39, col, 0],
        [bx, by, h + ht + 1.72, 0.81, 0.14, 0.81, col, 0],
      );
      for (const dh of [0.42, 1.32]) t.drums.push([bx, by, h + ht + dh, 1.46, 0.063, 1.46, col, 0]);
    }
    if (rand() < 0.53 && l > 7) {
      for (let i = 0; i < 3; i++)
        t.boxes.push([
          cx + c * (i - 1) - sn * 2.7,
          cy + sn * (i - 1) + c * 2.7,
          h + 0.44,
          0.94,
          0.15,
          1.7,
          '#29445c',
          a,
        ]);
    }
  }
}
export function streetFurniture(lights?: Point[]) {
  for (const r of roads) {
    const w = width(r.type);
    if (w < 5) continue;
    for (let i = 1; i < r.p.length; i++) {
      const [x, y] = r.p[i - 1],
        [u, v] = r.p[i],
        a = Math.atan2(v - y, u - x),
        len = Math.hypot(u - x, v - y),
        c = Math.cos(a),
        s = Math.sin(a);
      const mid: Point = [(x + u) / 2, (y + v) / 2];
      if (dist(mid) > 1040 + len / 2) continue;
      for (let step = 0; step < len; step += 40) {
        const section = Math.min(len - step, 40),
          X = x + c * (step + section / 2),
          Y = y + s * (step + section / 2);
        if (Math.hypot(X, Y) > 984) continue;
        const t = tile(X, Y);
        for (const sign of [-1, 1]) {
          const dx = sign * s,
            dy = -sign * c,
            b = w / 2 + 0.42;
          t.boxes.push([X + dx * b, Y + dy * b, 0.043, section, 0.12, 0.8, '#bdb4a4', a]);
          if (section < 13 || rand() > 0.57) continue;
          lights?.push([X + dx * (b - 1.17), Y + dy * (b - 1.17)]);
          t.drums.push([X + dx * b, Y + dy * b, 3, 0.115, 6, 0.115, '#686f73', 0]);
          t.boxes.push(
            [X + dx * (b - 0.56), Y + dy * (b - 0.56), 6, 0.16, 0.13, 1.3, steel, a],
            [X + dx * (b - 1.17), Y + dy * (b - 1.17), 5.93, 0.38, 0.13, 0.72, '#ede1c3', a],
          );
        }
        if (section < 15 || rand() > 0.67) continue;
        const side = (rand() > 0.5 ? 1 : -1) * (w * 0.5 - 0.99),
          px = X + side * s,
          py = Y - side * c;
        const col = pick(['#e3e2db', '#bcbdc3', '#71413c', '#faf8ea', '#334052', '#8f979c']);
        const car = (o: number, z: number, r: number, l: number, h: number, d: number, k: string) =>
          t.boxes.push([px + c * o + s * r, py + s * o - c * r, z, l, h, d, k, a]);
        if (lights) {
          car(0, 0.056, 0, 4.34, 0.02, 1.93, '#1d2327');
          for (const dir of [-1, 1]) {
            car(dir * 2.06, 0.55, 0, 0.062, 0.22, 0.51, '#ece6d8');
            car(dir * 2.046, 0.31, 0, 0.09, 0.08, 1.48, '#333636');
            car(dir * 1.29, 1.18, 0, 0.085, 0.42, 1.42, '#384449');
            car(dir * 0.58, 1.19, 0, 0.084, 0.58, 1.49, '#19242b');
            car(0.91, 1.15, dir * 0.88, 0.22, 0.14, 0.22, col);
          }
        }
        car(0, 0.57, 0, 3.76, 0.7, 1.64, col);
        car(-0.16, 1.14, 0, 2.45, 0.56, 1.52, '#2a4149');
        car(-0.16, 1.45, 0, 2.38, 0.1, 1.53, col);
        for (const sign of [-1, 1]) {
          car(sign * 1.9, 0.59, 0, 0.06, 0.1, 1.6, steel);
          for (const dir of [-1, 1]) {
            car(sign * 1.19, 0.31, dir * 0.79, 0.58, 0.55, 0.18, '#24272c');
            car(sign * 1.89, 0.78, dir * 0.55, 0.07, 0.16, 0.39, sign > 0 ? '#eee5cc' : '#ad3028');
            car(sign * 0.49, 1.13, dir * 0.76, 0.066, 0.59, 0.05, col);
          }
        }
      }
    }
  }
}
