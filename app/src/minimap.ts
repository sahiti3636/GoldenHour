// Flat route map drawn from the same OpenStreetMap extract as the 3D model.
import { buildings, park, roads, width, zones } from '../../simulation/district.ts';
import type { Point } from './model.ts';

/** lit colours the line by sun and shade, point by point. */
export type Track = { path: Point[]; color: string; lit?: boolean[] };
export function drawMap(canvas: HTMLCanvasElement, tracks: Track[], spot: Point | null, loop?: Point[]) {
  const { clientWidth: w, clientHeight: h } = canvas;
  const ratio = Math.min(3, devicePixelRatio || 1);
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const c = canvas.getContext('2d')!;
  const all = [...tracks.flatMap((t) => t.path), ...(spot ? [spot] : []), ...(loop ?? [])];
  const xs = all.map((p) => p[0]),
    ys = all.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // Extra room at the top for the spot's pin.
  const k = Math.min((w - 64) / Math.max(60, x1 - x0), (h - (spot ? 106 : 72)) / Math.max(60, y1 - y0));
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const at = ([x, y]: Point): Point => [w / 2 + (x - cx) * k, h / 2 + 8 - (y - cy) * k];
  c.scale(ratio, ratio);
  c.fillStyle = '#ece4d6';
  c.fillRect(0, 0, w, h);
  c.lineJoin = c.lineCap = 'round';
  const near = (p: Point[]) =>
    p.some((q) => {
      const [x, y] = at(q);
      return x > -120 && x < w + 120 && y > -120 && y < h + 120;
    });
  const trace = (p: Point[]) => {
    c.beginPath();
    for (const q of p) c.lineTo(...at(q));
  };
  for (const z of zones) {
    if (!['park', 'garden', 'water', 'playground', 'wood', 'forest'].includes(z.type) || !near(z.p)) continue;
    trace(z.p);
    c.fillStyle = z.type === 'water' ? '#b9d3d6' : z.type === 'playground' ? '#e6d2b4' : '#d3dcb9';
    c.fill();
  }
  for (const b of buildings) {
    if (!near(b.p.slice(0, 1))) continue;
    trace(b.p);
    c.fillStyle = '#dfd5c8';
    c.fill();
  }
  const shown = roads.filter((r) => near(r.p));
  for (const [extra, color] of [
    [1.4, '#d8ccbd'],
    [0, '#fffaf2'],
  ] as const)
    for (const r of shown) {
      const m = width(r.type);
      if (extra && m < 4) continue;
      trace(r.p);
      c.lineWidth = Math.max(m < 4 ? 1 : 2, m * k) + extra;
      c.strokeStyle = m < 4 ? '#f4ead8' : color;
      c.stroke();
    }
  trace([...park, park[0]]);
  c.strokeStyle = '#a9b47f';
  c.lineWidth = 1;
  c.stroke();
  if (loop) {
    trace([...loop, loop[0]]);
    c.strokeStyle = '#d9962c';
    c.lineWidth = 3;
    c.stroke();
  }
  // Shared stretches: draw later tracks slightly thinner so every colour stays visible.
  tracks.forEach(({ path, color, lit }, i) => {
    trace(path);
    c.strokeStyle = '#ffffffd0';
    c.lineWidth = 8 - i * 1.6;
    if (!i) c.stroke();
    c.lineWidth = 5.6 - i * 1.6;
    if (lit) {
      // Shade first, so a sunny pass over the same street stays visible.
      for (const on of [false, true]) {
        c.beginPath();
        path.forEach((p, j) => {
          if (!j || lit[j] !== on) return;
          c.moveTo(...at(path[j - 1]));
          c.lineTo(...at(p));
        });
        c.strokeStyle = on ? '#e59a1f' : '#7f8496';
        c.stroke();
      }
      return;
    }
    c.strokeStyle = color;
    c.stroke();
  });
  for (const { path, color } of tracks) {
    c.beginPath();
    c.arc(...at(path[0]), 6, 0, 7);
    c.fillStyle = color;
    c.fill();
    c.strokeStyle = '#fff';
    c.lineWidth = 2.5;
    c.stroke();
  }
  return spot ? at(spot) : null;
}
