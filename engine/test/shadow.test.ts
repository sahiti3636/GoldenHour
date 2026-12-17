import { describe, expect, it } from "vitest";
import polygonClipping from "polygon-clipping";
import { pointInPolygon } from "../geo";
import {
  intervalsForSpot,
  isSunlit,
  mergeRuns,
  shadingBuildings,
  shadowPolygons,
  transitionsForSpot,
} from "../shadow";
import { sunAt } from "../sun";
import type { MultiPolygonGeometry } from "../types";
import { courtyard, featureLocal, lShape, makeBuilding, makeSpot, rect, square10 } from "./fixtures/build";

const DATE = "2026-12-19";
const hm = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
};

function localPolys(fc: ReturnType<typeof shadowPolygons>) {
  return fc.features.flatMap((f) => featureLocal((f.geometry as MultiPolygonGeometry).coordinates));
}
function allVertices(fc: ReturnType<typeof shadowPolygons>) {
  return localPolys(fc).flat(2);
}
const inAny = (polys: [number, number][][][], p: [number, number]) => polys.some((poly) => pointInPolygon(p, poly));

describe("test 1: noon check (12:15)", () => {
  it("shadow extends ~7.3 m north of the north wall, width ~= footprint", () => {
    const fc = shadowPolygons([square10()], DATE, hm("12:15"));
    expect(fc.features).toHaveLength(1);
    const v = allVertices(fc);
    const maxY = Math.max(...v.map((p) => p[1]));
    expect(maxY - 5).toBeGreaterThanOrEqual(7);
    expect(maxY - 5).toBeLessThanOrEqual(7.6);
    const width = Math.max(...v.map((p) => p[0])) - Math.min(...v.map((p) => p[0]));
    expect(Math.abs(width - 10)).toBeLessThanOrEqual(0.5);
    expect(Math.min(...v.map((p) => p[1]))).toBeCloseTo(-5, 2); // footprint included
  });
});

describe("test 2: morning check (08:20)", () => {
  it("points NW (295-310 deg) and reaches 23-27 m beyond the footprint", () => {
    const fc = shadowPolygons([square10()], DATE, hm("08:20"));
    const v = allVertices(fc);
    let far = v[0];
    for (const p of v) if (Math.hypot(...p) > Math.hypot(...far)) far = p;
    const bearing = ((Math.atan2(far[0], far[1]) * 180) / Math.PI + 360) % 360;
    expect(bearing).toBeGreaterThanOrEqual(295);
    expect(bearing).toBeLessThanOrEqual(310);
    const b = (sunAt(DATE, hm("08:20")).shadowBearingDeg * Math.PI) / 180;
    const u: [number, number] = [Math.sin(b), Math.cos(b)];
    const proj = (p: [number, number]) => p[0] * u[0] + p[1] * u[1];
    const footprint: [number, number][] = [[-5, -5], [5, -5], [5, 5], [-5, 5]];
    const reach = Math.max(...v.map(proj)) - Math.max(...footprint.map(proj));
    expect(reach).toBeGreaterThanOrEqual(23);
    expect(reach).toBeLessThanOrEqual(27);
  });
});

describe("sweep strips are present (not just footprint + shifted copy)", () => {
  it("at 08:20 a point between the footprint and its 25 m shifted copy is shaded", () => {
    const b = (sunAt(DATE, hm("08:20")).shadowBearingDeg * Math.PI) / 180;
    const mid: [number, number] = [12.5 * Math.sin(b), 12.5 * Math.cos(b)]; // halfway along the shadow
    expect(Math.abs(mid[0]) > 5 || Math.abs(mid[1]) > 5).toBe(true); // outside the footprint
    expect(isSunlit(makeSpot("mid", mid[0], mid[1]), [square10()], DATE, hm("08:20"))).toBe(false);
    expect(inAny(localPolys(shadowPolygons([square10()], DATE, hm("08:20"))), mid)).toBe(true);
    // the merged shadow of one square is ONE connected polygon with no holes
    const polys = localPolys(shadowPolygons([square10()], DATE, hm("08:20")));
    expect(polys).toHaveLength(1);
    expect(polys[0]).toHaveLength(1);
  });
});

describe("test 3: before sunrise and the 5 degree rule", () => {
  const open = makeSpot("open", 100, 100);
  it("06:30: empty and not sunlit", () => {
    expect(shadowPolygons([square10()], DATE, hm("06:30")).features).toHaveLength(0);
    expect(isSunlit(open, [square10()], DATE, hm("06:30"))).toBe(false);
  });
  it("06:50: sun up but under 5 degrees, still empty and in shade", () => {
    expect(sunAt(DATE, hm("06:50")).altitudeDeg).toBeGreaterThan(0);
    expect(shadowPolygons([square10()], DATE, hm("06:50")).features).toHaveLength(0);
    expect(isSunlit(open, [square10()], DATE, hm("06:50"))).toBe(false);
  });
  it("07:30: not empty", () => {
    expect(shadowPolygons([square10()], DATE, hm("07:30")).features).toHaveLength(1);
    expect(isSunlit(open, [square10()], DATE, hm("07:30"))).toBe(true);
  });
  it("no buildings: empty collection, never throws", () => {
    expect(shadowPolygons([], DATE, hm("12:15")).features).toHaveLength(0);
  });
});

describe("test 6: L-shaped building (convex hull trap)", () => {
  const b = lShape();
  it("(15, 20) is sunlit; (15, 16) and (5, 25) are shaded", () => {
    expect(isSunlit(makeSpot("a", 15, 20), [b], DATE, hm("12:15"))).toBe(true);
    expect(isSunlit(makeSpot("b", 15, 16), [b], DATE, hm("12:15"))).toBe(false);
    expect(isSunlit(makeSpot("c", 5, 25), [b], DATE, hm("12:15"))).toBe(false);
  });
  it("the drawn polygon agrees", () => {
    const polys = localPolys(shadowPolygons([b], DATE, hm("12:15")));
    expect(inAny(polys, [15, 20])).toBe(false);
    expect(inAny(polys, [15, 16])).toBe(true);
    expect(inAny(polys, [5, 25])).toBe(true);
  });
  it("shadingBuildings names the building", () => {
    expect(shadingBuildings(makeSpot("b", 15, 16), [b], DATE, hm("12:15"))).toEqual(["test/L"]);
    expect(shadingBuildings(makeSpot("a", 15, 20), [b], DATE, hm("12:15"))).toEqual([]);
  });
});

describe("test 7: courtyard (polygon with a hole)", () => {
  const b = courtyard();
  it("middle of the courtyard is sunlit at noon", () => {
    expect(isSunlit(makeSpot("mid", 0, 0), [b], DATE, hm("12:15"))).toBe(true);
  });
  it("right against the south inner wall is shaded", () => {
    expect(isSunlit(makeSpot("s", 0, -19), [b], DATE, hm("12:15"))).toBe(false);
  });
  it("the drawn polygon keeps the sunny part of the courtyard as a hole", () => {
    const polys = localPolys(shadowPolygons([b], DATE, hm("12:15")));
    expect(inAny(polys, [0, 0])).toBe(false);
    expect(inAny(polys, [0, -19])).toBe(true);
  });
});

describe("test 8: raised structure (water tank)", () => {
  it("a 3 m tank from 15 to 18 m casts a shadow that does not touch its footprint at 12:15", () => {
    const fp = rect(-1.5, -1.5, 1.5, 1.5);
    const tank = makeBuilding("test/tank", [fp], 18, 15);
    const fc = shadowPolygons([tank], DATE, hm("12:15"), { merge: false });
    expect(fc.features).toHaveLength(1);
    const shadow = localPolys(fc);
    const footprint: [number, number][][] = [[...fp, fp[0]]];
    expect(polygonClipping.intersection(shadow as never, footprint as never)).toEqual([]);
    expect(isSunlit(makeSpot("under-shadow", 0, 12), [tank], DATE, hm("12:15"))).toBe(false);
    expect(isSunlit(makeSpot("gap", 0, 5), [tank], DATE, hm("12:15"))).toBe(true);
  });
});

describe("test 9: spot inside a footprint", () => {
  it("returns intervals [] and is never sunlit", () => {
    const s = makeSpot("inside", 0, 0);
    expect(intervalsForSpot(s, [square10()], DATE).intervals).toEqual([]);
    expect(isSunlit(s, [square10()], DATE, hm("12:15"))).toBe(false);
    expect(isSunlit(makeSpot("wall", 5, 0), [square10()], DATE, hm("12:15"))).toBe(false); // on the edge
    expect(transitionsForSpot(s, [square10()], DATE)).toEqual([]);
  });
});

describe("test 10: open spot, 500 m from every building", () => {
  it("exactly one interval, ~07:03 to ~17:30", () => {
    const si = intervalsForSpot(makeSpot("open", 500, 0), [square10()], DATE);
    expect(si.intervals).toHaveLength(1);
    const [{ startMin, endMin }] = si.intervals;
    expect(startMin).toBeGreaterThanOrEqual(415);
    expect(startMin).toBeLessThanOrEqual(431);
    expect(endMin).toBeGreaterThanOrEqual(1042);
    expect(endMin).toBeLessThanOrEqual(1058);
    expect(si).toMatchObject({ spotId: "open", date: DATE, confidence: "checked" });
  });
  it("first sunlit minute has sun >= 5 deg, the minute before does not", () => {
    const [{ startMin, endMin }] = intervalsForSpot(makeSpot("open", 500, 0), [], DATE).intervals;
    expect(sunAt(DATE, startMin).altitudeDeg).toBeGreaterThanOrEqual(5);
    expect(sunAt(DATE, startMin - 1).altitudeDeg).toBeLessThan(5);
    expect(sunAt(DATE, endMin).altitudeDeg).toBeLessThan(5); // endMin is the first shaded minute
    expect(sunAt(DATE, endMin - 1).altitudeDeg).toBeGreaterThanOrEqual(5);
  });
  it("nearTrees forces confidence 'low'", () => {
    expect(intervalsForSpot(makeSpot("t", 500, 0, { nearTrees: true }), [], DATE).confidence).toBe("low");
    expect(intervalsForSpot(makeSpot("l", 500, 0, { confidence: "low" }), [], DATE).confidence).toBe("low");
  });
});

describe("test 11: merging minutes", () => {
  it("[sun 10, shade 4, sun 6] gives two half-open runs", () => {
    const flags = [...Array(10).fill(true), ...Array(4).fill(false), ...Array(6).fill(true)];
    expect(mergeRuns(flags)).toEqual([
      { startMin: 0, endMin: 10 },
      { startMin: 14, endMin: 20 },
    ]);
  });
  it("never joins across a single shaded minute; handles edges", () => {
    expect(mergeRuns([true, false, true])).toEqual([{ startMin: 0, endMin: 1 }, { startMin: 2, endMin: 3 }]);
    expect(mergeRuns([])).toEqual([]);
    expect(mergeRuns([false, false])).toEqual([]);
  });
  it("the mock courtyard example: sunny 8:17-8:33 is {497, 513}, 13 usable minutes from 8:20", () => {
    const flags = Array.from({ length: 1440 }, (_, m) => m >= 497 && m < 513);
    const [run] = mergeRuns(flags);
    expect(run).toEqual({ startMin: 497, endMin: 513 });
    expect(run.endMin - 500 - 10).toBe(3); // spare in the planner's worked example
  });
});

describe("transitions", () => {
  it("a spot just NW of the square goes shade->sun in the morning, caused by the building", () => {
    const b = square10();
    const spot = makeSpot("nw", -12, 10);
    const tr = transitionsForSpot(spot, [b], DATE);
    const building = tr.filter((t) => t.buildingIds.length > 0);
    expect(building.length).toBeGreaterThan(0);
    expect(building[0]).toMatchObject({ kind: "shade->sun", buildingIds: ["test/square10"] });
    // consistent with intervalsForSpot: every transition is an interval boundary
    const si = intervalsForSpot(spot, [b], DATE);
    const bounds = new Set(si.intervals.flatMap((r) => [r.startMin, r.endMin]));
    for (const t of tr) expect(bounds.has(t.minute)).toBe(true);
  });
});

describe("polygon and point test agree (slider vs stored intervals)", () => {
  it("on a grid around the L-shape and courtyard at several times", () => {
    const bs = [lShape(), courtyard(), makeBuilding("far", [rect(60, -10, 75, 5)], 16)];
    for (const t of ["07:30", "08:20", "12:15", "16:30", "17:00"]) {
      const polys = localPolys(shadowPolygons(bs, DATE, hm(t)));
      let n = 0;
      for (let x = -70.37; x < 110; x += 4.1) {
        for (let y = -70.29; y < 110; y += 4.3) {
          const lit = isSunlit(makeSpot("g", x, y), bs, DATE, hm(t));
          expect(lit, `${t} at (${x.toFixed(2)}, ${y.toFixed(2)})`).toBe(!inAny(polys, [x, y]));
          n++;
        }
      }
      expect(n).toBeGreaterThan(1500);
    }
  });
});

describe("merge option", () => {
  it("merge=false gives one feature per building with buildingId and heightM", () => {
    const fc = shadowPolygons([square10(), lShape()], DATE, hm("12:15"), { merge: false });
    expect(fc.features.map((f) => f.properties)).toEqual([
      { buildingId: "test/square10", heightM: 10 },
      { buildingId: "test/L", heightM: 10 },
    ]);
  });
  it("merge=true gives one feature with sun properties", () => {
    const fc = shadowPolygons([square10(), lShape()], DATE, hm("12:15"));
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties).toMatchObject({ date: DATE, minute: hm("12:15") });
  });
});

describe("test 12: time-zone independence (intervals)", () => {
  it("identical intervals under UTC and America/Los_Angeles", () => {
    const prev = process.env.TZ;
    const spots = [makeSpot("nw", -12, 10), makeSpot("c", 0, -19), makeSpot("o", 300, 0)];
    const run = () => spots.map((s) => intervalsForSpot(s, [square10(), courtyard()], DATE));
    try {
      process.env.TZ = "UTC";
      const a = run();
      process.env.TZ = "America/Los_Angeles";
      const b = run();
      expect(b).toEqual(a);
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
});
