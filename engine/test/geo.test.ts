import { describe, expect, it } from "vitest";
import { fromLocal, pointInPolygon, toLocal, type LocalPolygon } from "../geo";
import { CAMPUS_ORIGIN } from "../types";

// Test 13: geo round trip within 1 mm; pointInPolygon on an edge counts as inside.
describe("geo (test 13)", () => {
  it("origin maps to (0, 0)", () => {
    const p = toLocal(CAMPUS_ORIGIN.lon, CAMPUS_ORIGIN.lat);
    expect(Math.abs(p.x)).toBeLessThan(1e-9);
    expect(Math.abs(p.y)).toBeLessThan(1e-9);
  });

  it("round trip local -> lon/lat -> local is within 1 mm across a 2 km box", () => {
    for (let x = -1000; x <= 1000; x += 125) {
      for (let y = -1000; y <= 1000; y += 125) {
        const [lon, lat] = fromLocal(x, y);
        const back = toLocal(lon, lat);
        expect(Math.hypot(back.x - x, back.y - y)).toBeLessThan(0.001);
      }
    }
  });

  it("one degree of latitude is ~111.2 km north", () => {
    const p = toLocal(CAMPUS_ORIGIN.lon, CAMPUS_ORIGIN.lat + 0.001);
    expect(p.y).toBeCloseTo(111.195, 2);
    expect(Math.abs(p.x)).toBeLessThan(1e-9);
  });

  const square: LocalPolygon = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]];
  const withHole: LocalPolygon = [
    [[0, 0], [30, 0], [30, 30], [0, 30], [0, 0]],
    [[10, 10], [10, 20], [20, 20], [20, 10], [10, 10]],
  ];

  it("inside / outside", () => {
    expect(pointInPolygon({ x: 5, y: 5 }, square)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, square)).toBe(false);
    expect(pointInPolygon([-0.01, 5], square)).toBe(false);
  });

  it("a point on an edge or a vertex counts as inside", () => {
    expect(pointInPolygon({ x: 10, y: 5 }, square)).toBe(true);
    expect(pointInPolygon({ x: 5, y: 0 }, square)).toBe(true);
    expect(pointInPolygon({ x: 0, y: 0 }, square)).toBe(true);
    expect(pointInPolygon({ x: 10, y: 10 }, square)).toBe(true);
  });

  it("holes are respected, and the hole's edge counts as inside", () => {
    expect(pointInPolygon({ x: 15, y: 15 }, withHole)).toBe(false);
    expect(pointInPolygon({ x: 5, y: 15 }, withHole)).toBe(true);
    expect(pointInPolygon({ x: 10, y: 15 }, withHole)).toBe(true);
  });

  it("works with open (unclosed) rings", () => {
    expect(pointInPolygon({ x: 5, y: 5 }, [[[0, 0], [10, 0], [10, 10], [0, 10]]])).toBe(true);
  });
});
