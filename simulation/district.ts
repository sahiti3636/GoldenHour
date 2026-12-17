import district from './data/hsr.json';
import cover from './data/cover.json';
import { inside, local, geo, type Point } from './solar.ts';
export const park = district.park.map(local);
export const zones = district.zones.map((d) => ({ ...d, p: d.p.map(local) }));
export const roads = district.roads.map((d) => ({ ...d, p: d.p.map(local) }));
export const benches = district.spots.map((d) => ({ ...d, p: local([d.lon, d.lat]) }));
export const buildings = district.buildings
  .map((d) => ({ ...d, p: d.p.slice(0, -1).map(local) }))
  .filter((d) => d.p.length >= 3);
export const core = buildings.filter((b) => b.p.some((p) => Math.hypot(...p) <= 1000));
let seed = 1234;
export function rand() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const codes = atob(cover.data);
export function land(p: Point) {
  const [x, y] = geo(p);
  return codes.charCodeAt(
    (Math.floor((15 - y) * 12000) - cover.y) * 248 + Math.floor((x - 75) * 12000) - cover.x,
  );
}
export const dist = ([x, y]: Point) => Math.hypot(x, y);
export function segDist([x, y]: Point, [a, b]: Point, [c, d]: Point) {
  const u = c - a,
    v = d - b,
    t = Math.min(1, Math.max(0, ((x - a) * u + (y - b) * v) / (u * u + v * v || 1)));
  return Math.hypot(x - a - u * t, y - b - v * t);
}
export const width = (type: string) =>
  (
    ({
      motorway: 13,
      trunk: 13,
      primary: 11,
      secondary: 10,
      tertiary: 8,
      residential: 6,
      living_street: 5,
      service: 4.3,
      steps: 1.9,
      path: 1.6,
      footway: 2.3,
      cycleway: 2.1,
      pedestrian: 3,
      track: 3.5,
    }) as Record<string, number>
  )[type] || 5;
const nearRoads = roads.filter((b) => b.p.some((p) => dist(p) < 200) && width(b.type) < 3.1);
const nearZones = zones.filter((b) => b.id !== 741214123 && b.p.some((p) => dist(p) < 190));
const blockers = buildings.filter((b) => b.p.some((p) => dist(p) < 180));
export function canPlant(p: Point) {
  return (
    inside(p, park) &&
    !nearZones.some((b) => inside(p, b.p)) &&
    !blockers.some((b) => inside(p, b.p)) &&
    !nearRoads.some((b) => b.p.some((a, i) => i && segDist(p, b.p[i - 1], a) < 2.25)) &&
    !benches.some((b) => Math.hypot(p[0] - b.p[0], p[1] - b.p[1]) < 1.5)
  );
}
export const path = (c: CanvasRenderingContext2D, p: Point[]) => {
  c.beginPath();
  for (const [x, y] of p) c.lineTo(x, -y);
};
export function ground(size: number, res: number, trees: number[][]) {
  const el = document.createElement('canvas');
  el.width = el.height = res;
  const c = el.getContext('2d')!;
  c.fillStyle = '#727c78';
  c.fillRect(0, 0, res, res);
  c.translate(res / 2, res / 2);
  c.scale(res / size, res / size);
  const fine = size < 500;
  const fill = (color: string) => {
    c.fillStyle = color;
    c.fill();
  };
  const stroke = (color: string, w: number) => {
    c.lineWidth = w;
    c.strokeStyle = color;
    c.stroke();
  };
  c.lineJoin = c.lineCap = 'round';
  if (!fine) {
    for (let i = 0; i < codes.length; i++) {
      const code = codes.charCodeAt(i);
      if (code === 10 || code === 80) {
        const [x, y] = local([
          75 + ((i % 248) + cover.x) / 12000,
          15 - (Math.floor(i / 248) + cover.y) / 12000,
        ]);
        c.fillStyle = code === 10 ? '#52685c' : '#366676';
        c.fillRect(x, -y, 9.3, 9.35);
      }
    }
  }
  for (const z of zones) {
    path(c, z.p);
    fill(
      z.type === 'water'
        ? '#38818a'
        : z.type === 'playground'
          ? '#c58958'
          : z.type === 'bleachers'
            ? '#d8c4aa'
            : z.type === 'fitness_station'
              ? '#aa9778'
              : z.id === 741214123
                ? '#91aa59'
                : '#658359',
    );
    if (z.id === 741214123 || z.type === 'water') stroke('#d6bd87', 1.1);
  }
  if (fine) {
    c.save();
    path(c, park);
    c.clip();
    for (let i = -185; i < 185; i += 8) {
      c.fillStyle = '#ffffb20a';
      c.fillRect(i, -190, 4, 380);
    }
    for (let i = 0; i < 4300; i++) {
      c.fillStyle = rand() < 0.5 ? '#38572410' : '#fcff9d0e';
      c.beginPath();
      c.arc(rand() * 280 - 140, rand() * 180 - 90, rand() * 3.9, 0, 7);
      c.fill();
    }
    c.restore();
  }
  const sorted = roads
    .filter((r) => !fine || r.p.some((p) => dist(p) < 480))
    .sort((a, b) => width(b.type) - width(a.type));
  for (const r of sorted) {
    const w = width(r.type);
    path(c, r.p);
    if (w >= 4) stroke('#aaaba1', w + 2.1);
    else if (fine) stroke('#826d50', w + 0.44);
  }
  for (const r of sorted) {
    const w = width(r.type);
    path(c, r.p);
    stroke(w >= 4 ? '#525e66' : w < 3.1 ? '#ebce9b' : '#b6b2a4', w);
    if (w >= 5) {
      c.setLineDash([3, 4]);
      stroke('#fff0ceab', 0.16);
      c.setLineDash([]);
    } else if (fine && w < 3.1) {
      c.setLineDash([0.08, 1.2]);
      stroke('#93643848', w * 0.94);
      c.setLineDash([]);
    }
  }
  for (const b of buildings) {
    if (fine && dist(b.p[0]) > 330) continue;
    path(c, b.p);
    for (const [w, a] of [
      [6, 0.07],
      [3, 0.13],
      [1.5, 0.19],
    ])
      stroke('rgba(18,28,38,' + a + ')', w);
    fill('#737572');
  }
  for (const [x, y, r] of trees) {
    if (fine && Math.hypot(x, y) > 300) continue;
    let rr = r * 1.65;
    const g = c.createRadialGradient(x, -y, 0, x, -y, rr);
    g.addColorStop(0, '#0b2524bf');
    g.addColorStop(1, '#13252400');
    c.fillStyle = g;
    c.fillRect(x - rr, -y - rr, rr * 2, rr * 2);
  }
  if (fine) {
    for (const z of nearZones.filter((z) => z.type === 'water')) {
      path(c, z.p);
      fill('#349599');
      stroke('#d5c39c', 0.65);
      c.save();
      c.clip();
      for (let i = 0; i < 400; i++) {
        c.fillStyle = '#cfffff65';
        c.fillRect(z.p[0][0] + rand() * 36 - 10, -z.p[0][1] + rand() * 32 - 4, rand() * 2, 0.075);
      }
      c.restore();
    }
    for (let i = 0; i < 39000; i++) {
      c.fillStyle = rand() < 0.5 ? '#fef0a441' : '#1427063a';
      c.fillRect(rand() * 300 - 150, rand() * 190 - 95, 0.13, 0.13);
    }
  }
  return el;
}
