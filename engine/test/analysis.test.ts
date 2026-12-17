import { describe, expect, it } from "vitest";
import * as engine from "../index";
import { transitionsForSpot } from "../shadow";
import { fitHeight, inWindows, nearestTransition, sensitivityForSpot, withHeight, withHeightDelta } from "../scripts/analysis";
import { makeBuilding, makeSpot, rect, square10 } from "./fixtures/build";

const DATE = "2026-12-19";
const spot = makeSpot("nw", -12, 10); // just NW of the 10 m square: shaded early, sunlit later
const firstBuildingTransition = (bs: ReturnType<typeof square10>[]) =>
  transitionsForSpot(spot, bs, DATE).find((t) => t.buildingIds.length > 0)!;

describe("fitHeight", () => {
  it("recovers a 13 m building from the transition time it would produce", () => {
    const truth = firstBuildingTransition(withHeight([square10()], "test/square10", 13));
    const r = fitHeight(spot, [square10()], DATE, truth.minute);
    expect(r.buildingId).toBe("test/square10");
    expect(r.kind).toBe("shade->sun");
    expect(r.oldHeightM).toBe(10);
    expect(r.newMissMin).toBe(0);
    expect(r.matchLow!).toBeLessThanOrEqual(13);
    expect(r.matchHigh!).toBeGreaterThanOrEqual(13);
    expect(Math.abs(r.fittedHeightM - 13)).toBeLessThan(1);
    expect(r.oldPredicted).toBeLessThan(truth.minute); // a taller building keeps the spot in shade longer
  });
  it("reports zero change when the observation matches the current height", () => {
    const t = firstBuildingTransition([square10()]);
    const r = fitHeight(spot, [square10()], DATE, t.minute);
    expect(r.oldMissMin).toBe(0);
    expect(r.matchLow!).toBeLessThanOrEqual(10);
    expect(r.matchHigh!).toBeGreaterThanOrEqual(10);
  });
  it("fails clearly when there is no building transition", () => {
    expect(() => fitHeight(makeSpot("open", 400, 0), [square10()], DATE, 500)).toThrow(/no building-caused transition/);
  });
});

describe("sensitivity", () => {
  it("+/- 1 floor brackets the prediction, and taller means later for a morning shade->sun", () => {
    const [row] = sensitivityForSpot(spot, [square10()], DATE, null).filter((r) => r.buildingIds.length);
    expect(row.shorter!).toBeLessThan(row.minute);
    expect(row.taller!).toBeGreaterThan(row.minute);
    expect(row.early).toBe(row.shorter);
    expect(row.late).toBe(row.taller);
    expect(row.range).toBe(row.late - row.early);
    expect(row.filmable).toBe(row.range <= 4);
  });
  it("transitions at the 5 degree cutoff are never filmable", () => {
    const rows = sensitivityForSpot(makeSpot("open", 400, 0), [square10()], DATE, null);
    expect(rows.length).toBe(2);
    expect(rows.every((r) => !r.filmable && r.buildingIds.length === 0)).toBe(true);
  });
  it("helpers", () => {
    const tall = makeBuilding("t", [rect(0, 0, 5, 5)], 10, 8);
    expect(withHeightDelta([tall], ["t"], -5)[0].properties.heightM).toBe(9); // never below minHeightM + 1
    expect(inWindows(500, [[480, 540]])).toBe(true);
    expect(inWindows(600, [[480, 540]])).toBe(false);
    expect(inWindows(600, null)).toBe(true);
    const list = [{ minute: 500, kind: "sun->shade" as const, buildingIds: ["a"] }, { minute: 530, kind: "sun->shade" as const, buildingIds: ["b"] }];
    expect(nearestTransition(list, "sun->shade", 520)?.buildingIds).toEqual(["b"]);
    expect(nearestTransition(list, "sun->shade", 520, 90, "a")?.minute).toBe(500);
    expect(nearestTransition(list, "shade->sun", 520)).toBeNull();
  });
});

describe("public API (index.ts)", () => {
  it("exports exactly the agreed functions and constant", () => {
    expect(Object.keys(engine).sort()).toEqual(
      ["MIN_SUN_ALT_DEG", "fromLocal", "intervalsForSpot", "isSunlit", "shadingBuildings", "shadowPolygons", "sunAt", "toLocal", "transitionsForSpot"].sort(),
    );
  });
});

describe("transitionsInRange", () => {
  it("matches transitionsForSpot inside the range", async () => {
    const { transitionsInRange } = await import("../scripts/analysis");
    const bs = [square10()];
    const full = transitionsForSpot(spot, bs, DATE).filter((t) => t.minute > 400 && t.minute <= 1100);
    expect(transitionsInRange(spot, bs, DATE, 400, 1100)).toEqual(full);
  });
});
