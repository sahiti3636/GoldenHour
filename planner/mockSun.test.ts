import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Spot } from "../contract/types.js";
import { mockSunIntervals } from "./mockSun.js";

const spots: Spot[] = JSON.parse(readFileSync(new URL("../data/spots.geojson", import.meta.url), "utf8"))
  .features.map((f: { properties: Spot }) => f.properties);

describe("mockSun.ts (MOCK data generator)", () => {
  it("gives every bench sorted, non-overlapping, low-confidence intervals, the same every time", () => {
    const a = mockSunIntervals(spots, "2026-12-19");
    expect(JSON.stringify(mockSunIntervals([...spots].reverse(), "2026-12-19"))).toBe(JSON.stringify(a));
    expect(a).toHaveLength(spots.length);
    for (const r of a) {
      expect(r.confidence).toBe("low");
      expect(r.date).toBe("2026-12-19");
      for (let i = 0; i < r.intervals.length; i++) {
        expect(r.intervals[i].endMin).toBeGreaterThan(r.intervals[i].startMin);
        if (i > 0) expect(r.intervals[i].startMin).toBeGreaterThan(r.intervals[i - 1].endMin);
      }
    }
  });
});
