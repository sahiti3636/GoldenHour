/**
 * Offline check of the nightly sun-times job: the engine's output for two days must equal the rows in
 * the committed data/sunIntervals.json, and merging keeps the newest row per bench and date.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addDays, merge, sunTimes, todayIST } from './core.ts';
import type { SunInterval } from '../../../contract/types.ts';

// Run from the repo root (npm run test:backend).
const read = (f: string) => JSON.parse(readFileSync('data/' + f, 'utf8'));
const committed = read('sunIntervals.json') as SunInterval[];

const t0 = Date.now();
const fresh = sunTimes(read('spots.geojson'), read('buildings.geojson').features, '2026-12-19', 2);
console.log(`nightly: ${fresh.length} rows for 2 days in ${Date.now() - t0} ms`);
const want = committed.filter((r) => r.date === '2026-12-19' || r.date === '2026-12-20');
assert.equal(fresh.length, want.length);
assert.deepEqual(fresh, want, 'engine output must match the committed file');

const old: SunInterval[] = [
  { spotId: 'osm:1', date: '2026-12-10', intervals: [], confidence: 'low' },
  { spotId: 'osm:1', date: '2026-12-19', intervals: [{ startMin: 1, endMin: 2 }], confidence: 'low' },
];
const merged = merge(old, [{ spotId: 'osm:1', date: '2026-12-19', intervals: [{ startMin: 3, endMin: 4 }], confidence: 'low' }], '2026-12-19');
assert.equal(merged.length, 1, 'days before yesterday are dropped');
assert.equal(merged[0].intervals[0].startMin, 3, 'fresh rows win');

assert.equal(todayIST(Date.parse('2026-12-18T19:00:00Z')), '2026-12-19', '00:30 IST is the next day');
assert.equal(addDays('2026-12-31', 1), '2027-01-01');
console.log('Nightly sun-times checks passed.');
