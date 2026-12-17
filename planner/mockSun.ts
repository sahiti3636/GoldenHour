/**
 * MOCK sun generator. NOT REAL SHADOW DATA.
 *
 * Stands in for Person 1's /data/sunIntervals.json until it exists for the
 * HSR Layout benches, so the scenario finder has something to run on. Every
 * record it makes has confidence "low", and the scenario script puts "MOCK"
 * in the name of every file built from it. Never merge its output with real
 * engine output.
 *
 * The model is a rough sketch of a December morning and afternoon at 13° N,
 * built only from where each bench sits inside its park:
 * - Morning sun comes from the east-south-east, low. Buildings on the east
 *   and south sides keep the east and south of each park in shade longest,
 *   so sun arrives between about 7:20 am (west, north) and 8:15 am (east, south).
 * - Each bench then gets a first sunny run of 20 to 49 minutes, a shaded gap
 *   of 10 to 24 minutes (a tree or a building edge), and sun again until 10:30 am.
 * - In the afternoon, buildings on the west side shade the west of each park
 *   first, so sun ends between about 4:35 pm (west, north) and 5:40 pm (east, south).
 * Run lengths and gaps vary per bench through a fixed hash of its node id,
 * so the output is the same every time.
 */
import type { Spot, SunInterval } from "../contract/types.js";

export const MOCK_LABEL = "MOCK";

/** FNV-1a: a fixed, well-spread number from a string. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function mockSunIntervals(spots: Spot[], date: string): SunInterval[] {
  // Each park's extent, from its own benches.
  const extent = new Map<string, { minLon: number; maxLon: number; minLat: number; maxLat: number }>();
  for (const s of spots) {
    const e = extent.get(s.park) ?? { minLon: s.lon, maxLon: s.lon, minLat: s.lat, maxLat: s.lat };
    extent.set(s.park, {
      minLon: Math.min(e.minLon, s.lon), maxLon: Math.max(e.maxLon, s.lon),
      minLat: Math.min(e.minLat, s.lat), maxLat: Math.max(e.maxLat, s.lat),
    });
  }
  const frac = (x: number, lo: number, hi: number) => (hi > lo ? (x - lo) / (hi - lo) : 0.5);

  return [...spots]
    .sort((a, b) => (a.spotId < b.spotId ? -1 : a.spotId > b.spotId ? 1 : 0))
    .map((s) => {
      const e = extent.get(s.park)!;
      const east = frac(s.lon, e.minLon, e.maxLon);   // 0 = west edge, 1 = east edge
      const north = frac(s.lat, e.minLat, e.maxLat);  // 0 = south edge, 1 = north edge
      const h = hash(s.nodeId);
      const morningStart = 440 + Math.round(40 * east + 15 * (1 - north));
      const firstRun = 20 + (h % 30);
      const gap = 10 + ((h >>> 8) % 15);
      const morningEnd = morningStart + firstRun;
      const lateStart = morningEnd + gap;
      const afternoonEnd = 995 + Math.round(45 * east + 20 * (1 - north));
      const intervals = [
        { startMin: morningStart, endMin: morningEnd },
        ...(lateStart < 630 ? [{ startMin: lateStart, endMin: 630 }] : []),
        { startMin: 900, endMin: afternoonEnd },
      ];
      return { spotId: s.spotId, date, intervals, confidence: "low" as const };
    });
}
