/**
 * Benchmark: logs timings only, never fails on speed.
 * Target: shadowPolygons for 100 buildings under 15 ms in Node.
 */
import { describe, expect, it } from "vitest";
import { intervalsForSpot, shadowPolygons } from "../shadow";
import { makeBuilding, makeSpot, rect } from "./fixtures/build";

function campus100() {
  const bs = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 100; i++) {
    const x = (i % 10) * 60 - 300;
    const y = Math.floor(i / 10) * 60 - 300;
    const w = 15 + rnd() * 25;
    const h = 12 + rnd() * 25;
    const height = 6 + Math.round(rnd() * 8) * 3.3;
    if (i % 3 === 0) {
      // L-shape
      bs.push(makeBuilding(`b${i}`, [[[x, y], [x + w, y], [x + w, y + h / 2], [x + w / 2, y + h / 2], [x + w / 2, y + h], [x, y + h]]], height));
    } else {
      bs.push(makeBuilding(`b${i}`, [rect(x, y, x + w, y + h)], height));
    }
  }
  return bs;
}

describe("benchmark (logs only)", () => {
  it("shadowPolygons, 100 buildings", () => {
    const bs = campus100();
    shadowPolygons(bs, "2026-12-19", 500); // warm-up, fills the local-metre cache
    const minutes = [440, 480, 500, 540, 600, 735, 900, 990, 1020, 1040];
    const times: Record<string, number[]> = { merged: [], perBuilding: [] };
    for (const m of minutes) {
      let t = performance.now();
      const fc = shadowPolygons(bs, "2026-12-19", m);
      times.merged.push(performance.now() - t);
      expect(fc.features).toHaveLength(1);
      t = performance.now();
      shadowPolygons(bs, "2026-12-19", m, { merge: false });
      times.perBuilding.push(performance.now() - t);
    }
    const stat = (a: number[]) => {
      const s = [...a].sort((p, q) => p - q);
      return `median ${s[Math.floor(s.length / 2)].toFixed(1)} ms, max ${s[s.length - 1].toFixed(1)} ms`;
    };
    console.log(`[bench] shadowPolygons merged (100 buildings): ${stat(times.merged)}  (target < 15 ms)`);
    console.log(`[bench] shadowPolygons per-building:           ${stat(times.perBuilding)}`);
  });

  it("intervalsForSpot, 100 buildings, one spot, one day", () => {
    const bs = campus100();
    const t = performance.now();
    const si = intervalsForSpot(makeSpot("s", 50, 50), bs, "2026-12-19"); // in a gap between buildings
    expect(si.intervals.length).toBeGreaterThan(0);
    console.log(`[bench] intervalsForSpot (1440 minutes x 100 buildings): ${(performance.now() - t).toFixed(1)} ms`);
  });
});
