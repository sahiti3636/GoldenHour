import SunCalc from 'suncalc';
export type Point = [number, number]; // east, north (metres)
export const origin: Point = [77.6405108, 12.9110991];
export const local = ([x, y]: number[]): Point => [(x - origin[0]) * 108526, (y - origin[1]) * 110630];
export const geo = ([x, y]: Point) => [origin[0] + x / 108526, origin[1] + y / 110630];
export const instant = (date: string, min: number) =>
  new Date(Date.parse(date + 'T00:00:00+05:30') + min * 60000);
export function sunAt(date: string, min: number) {
  const { azimuth, altitude } = SunCalc.getPosition(instant(date, min), origin[1], origin[0]);
  const bearing = ((azimuth * 180) / Math.PI + 540) % 360;
  return {
    bearing,
    height: (altitude * 180) / Math.PI,
    e: -Math.sin(azimuth),
    n: -Math.cos(azimuth),
    altitude,
  };
}
export function daylight(date: string) {
  const t = SunCalc.getTimes(instant(date, 720), origin[1], origin[0]);
  return [t.sunrise, t.sunset].map((x) =>
    Math.round((x.getTime() - instant(date, 0).getTime()) / 60000),
  );
}
export function inside([x, y]: Point, p: Point[]) {
  let yes = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [a, b] = p[i],
      [c, d] = p[j];
    if (b > y != d > y && x < ((c - a) * (y - b)) / (d - b) + a) yes = !yes;
  }
  return yes;
}
export type Solid = { p: Point[]; heightM: number };
export function shadowTest(spot: Point, buildings: Solid[]) {
  const [x, y] = spot;
  const near = buildings.filter((b) => {
    const limit = b.heightM / Math.tan((5 * Math.PI) / 180);
    const xs = b.p.map((v) => v[0]),
      ys = b.p.map((v) => v[1]);
    return (
      Math.max(...xs) >= x - limit &&
      Math.min(...xs) <= x + limit &&
      Math.max(...ys) >= y - limit &&
      Math.min(...ys) <= y + limit
    );
  });
  const covered = near.some((b) => inside(spot, b.p));
  const edges = near.flatMap(({ p, heightM }) =>
    p.map(([a, b], i) => {
      const [c, d] = p[(i + 1) % p.length];
      return [a - x, b - y, c - a, d - b, heightM];
    }),
  );
  return ({ e, n, altitude, height }: ReturnType<typeof sunAt>) => {
    if (covered || height < 5) return false;
    const slope = Math.tan(altitude);
    for (const [x, y, dx, dy, h] of edges) {
      const det = e * dy - n * dx;
      if (Math.abs(det) < 1e-9) continue;
      const u = (x * n - y * e) / det;
      if (u < 0 || u > 1) continue;
      const t = (x * dy - y * dx) / det;
      if (t >= 0 && t * slope <= h) return false;
    }
    return true;
  };
}
export function intervalsForSpot(spot: Point, buildings: Solid[], date: string) {
  const visible = shadowTest(spot, buildings);
  const intervals: { startMin: number; endMin: number }[] = [];
  for (let m = 0; m < 1440; m++) {
    if (!visible(sunAt(date, m))) continue;
    const last = intervals.at(-1);
    if (last?.endMin === m) last.endMin++;
    else intervals.push({ startMin: m, endMin: m + 1 });
  }
  return intervals;
}
