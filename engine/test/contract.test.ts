/**
 * Integration with Person 2: the engine must accept the contract's Spot and produce
 * exactly the contract's SunInterval, and the committed data files must line up.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Spot, SunInterval } from "../../contract/types";
import { intervalsForSpot } from "../index";
import { square10 } from "./fixtures/build";

const root = new URL("../../", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));

describe("contract integration", () => {
  const mock = read("contract/mock/example.json") as { spots: Spot[]; intervals: SunInterval[] };

  it("accepts a full contract Spot (nearTrees null) and returns exactly the SunInterval fields", () => {
    for (const spot of mock.spots) {
      const si: SunInterval = intervalsForSpot(spot, [square10()], "2026-12-19");
      expect(Object.keys(si)).toEqual(["spotId", "date", "intervals", "confidence"]);
      expect(si.spotId).toBe(spot.spotId);
      expect(si.confidence).toBe(spot.confidence); // null nearTrees leaves confidence as it is
      for (const r of si.intervals) expect(Object.keys(r)).toEqual(["startMin", "endMin"]);
    }
  });

  it("the contract mock uses the same half-open convention (courtyard {497, 513})", () => {
    expect(mock.intervals.find((i) => i.spotId === "mock:courtyard")!.intervals).toEqual([{ startMin: 497, endMin: 513 }]);
  });

  const haveData = existsSync(new URL("data/sunIntervals.json", root)) && existsSync(new URL("data/spots.geojson", root));
  it.skipIf(!haveData)("data/sunIntervals.json covers every spot in data/spots.geojson, once per date", () => {
    const spots = read("data/spots.geojson").features.map((f: { properties: Spot }) => f.properties.spotId).sort();
    const rows = read("data/sunIntervals.json") as SunInterval[];
    const dates = [...new Set(rows.map((r) => r.date))];
    for (const d of dates) expect(rows.filter((r) => r.date === d).map((r) => r.spotId).sort()).toEqual(spots);
    for (const r of rows) {
      for (const i of r.intervals) {
        expect(Number.isInteger(i.startMin) && Number.isInteger(i.endMin)).toBe(true);
        expect(i.endMin).toBeGreaterThan(i.startMin);
      }
    }
  });
});
