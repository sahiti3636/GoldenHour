import { describe, expect, it } from "vitest";
import SunCalc from "suncalc";
import polygonClipping from "polygon-clipping";
import { CAMPUS_ORIGIN } from "../types";

describe("phase 1 setup", () => {
  it("imports suncalc and polygon-clipping as ES modules", () => {
    const p = SunCalc.getPosition(new Date("2026-12-19T12:15:00+05:30"), CAMPUS_ORIGIN.lat, CAMPUS_ORIGIN.lon);
    expect(Number.isFinite(p.altitude)).toBe(true);
    const u = polygonClipping.union([[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[0, 0], [1, 1], [0, 1], [0, 0]]]);
    expect(u.length).toBe(1);
  });
});
