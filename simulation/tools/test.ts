import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  origin,
  geo,
  local,
  inside,
  daylight,
  sunAt,
  shadowTest,
  intervalsForSpot,
  type Point,
  type Solid,
} from '../solar.ts';
const day = '2026-12-17',
  data = JSON.parse(readFileSync('data/hsr.json', 'utf8'));
const blocks: Solid[] = data.buildings.map((b: { p: Point[]; heightM: number }) => ({
  p: b.p.map(local),
  heightM: b.heightM,
}));
test('bench coverage and projection', () => {
  assert.deepEqual(geo([0, 0]), origin);
  assert.equal(data.spots.length, 67);
  for (const b of data.spots) assert(inside([b.lon, b.lat], data.park));
  assert.equal(blocks.filter((b) => b.p.some((v) => Math.hypot(...v) <= 1000)).length, 6523);
});
test('Bengaluru winter day in IST and cardinal directions', () => {
  const [rise, set] = daylight(day);
  assert(rise > 390 && rise < 410 && set > 1070 && set < 1090);
  assert(sunAt(day, 480).e > 0 && sunAt(day, 960).e < 0);
  assert(sunAt(day, 740).n < 0 && sunAt('2026-06-21', 740).n > 0);
});
test('ten-metre wall blocks a low sun, not a high sun or reverse ray', () => {
  const see = shadowTest(
    [0, 0],
    [
      {
        heightM: 10,
        p: [
          [10, -5],
          [10, 5],
          [12, 5],
          [12, -5],
        ],
      },
    ],
  );
  const ray = (height: number, e = 1) => ({
    height,
    altitude: (height * Math.PI) / 180,
    bearing: e === 1 ? 90 : 270,
    e,
    n: 0,
  });
  assert(!see(ray(32)));
  assert(see(ray(55)));
  assert(see(ray(32, -1)));
  assert(!see(ray(3, -1)));
});
test('west pond and central walk estimates diverge at 17:15 IST', () => {
  const spot = (i: number) => {
    const { lon, lat } = data.spots[i];
    return intervalsForSpot(local([lon, lat]), blocks, day);
  };
  assert.equal(spot(41).at(-1)?.endMin, 1035);
  assert(spot(36).some((r) => r.startMin < 1035 && r.endMin > 1035));
});
test('height sources cover all mapped buildings in the circle', () => {
  const counts: Record<string, number> = {};
  for (const [i, block] of blocks.entries()) {
    if (!block.p.some((p) => Math.hypot(...p) <= 1000)) continue;
    const source = data.buildings[i].heightSource;
    assert(block.heightM > 0 && block.heightM < 100);
    counts[source] = (counts[source] || 0) + 1;
  }
  assert.deepEqual(counts, { 'ob-2023': 6259, 'osm-levels': 73, assumed: 191 });
});
