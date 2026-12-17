import { describe, expect, it } from "vitest";
import { instantIST, MIN_SUN_ALT_DEG, norm360, shadowVector, sunAt } from "../sun";
import { refSun } from "./refSun";
import { CAMPUS_ORIGIN } from "../types";

const DATE = "2026-12-19";
const hm = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return h * 60 + m;
};
/** Smallest difference between two bearings, in degrees. */
const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe("instantIST", () => {
  it("builds the instant from a +05:30 string", () => {
    expect(instantIST(DATE, 500).getTime()).toBe(Date.UTC(2026, 11, 19, 2, 50)); // 08:20 IST = 02:50 UTC
    expect(instantIST(DATE, 0).getTime()).toBe(Date.UTC(2026, 11, 18, 18, 30));
    expect(instantIST(DATE, 1439).getTime()).toBe(Date.UTC(2026, 11, 19, 18, 29));
  });
  it("rejects bad input", () => {
    expect(() => instantIST("19-12-2026", 500)).toThrow();
    expect(() => instantIST(DATE, 1440)).toThrow();
    expect(() => instantIST(DATE, -1)).toThrow();
    expect(() => instantIST(DATE, 500.5)).toThrow();
  });
});

describe("sunAt conventions", () => {
  it("bearing is a compass bearing (azimuth trap): morning east, noon south, evening west", () => {
    expect(sunAt(DATE, hm("08:20")).bearingDeg).toBeGreaterThan(90);
    expect(sunAt(DATE, hm("08:20")).bearingDeg).toBeLessThan(135);
    expect(angDiff(sunAt(DATE, hm("12:15")).bearingDeg, 180)).toBeLessThan(1.5);
    expect(sunAt(DATE, hm("16:30")).bearingDeg).toBeGreaterThan(225);
    expect(sunAt(DATE, hm("16:30")).bearingDeg).toBeLessThan(270);
  });
  it("shadow bearing is opposite the sun, and all bearings are in [0, 360)", () => {
    for (let m = 400; m <= 1080; m += 7) {
      const s = sunAt(DATE, m);
      expect(angDiff(s.shadowBearingDeg, s.bearingDeg)).toBeCloseTo(180, 9);
      expect(s.bearingDeg).toBeGreaterThanOrEqual(0);
      expect(s.bearingDeg).toBeLessThan(360);
      expect(s.shadowBearingDeg).toBeGreaterThanOrEqual(0);
      expect(s.shadowBearingDeg).toBeLessThan(360);
    }
    expect(norm360(-0.0)).toBe(0);
    expect(norm360(360)).toBe(0);
    expect(norm360(-90)).toBe(270);
  });
  it("shadowRatio is Infinity below 5 degrees; shadowVector is null there", () => {
    expect(MIN_SUN_ALT_DEG).toBe(5);
    expect(sunAt(DATE, hm("06:30")).shadowRatio).toBe(Infinity);
    expect(sunAt(DATE, hm("06:50")).shadowRatio).toBe(Infinity);
    expect(shadowVector(DATE, hm("06:30"), 10)).toBeNull();
    expect(shadowVector(DATE, hm("06:50"), 10)).toBeNull();
    expect(shadowVector(DATE, hm("18:30"), 10)).toBeNull();
  });
  it("shadowVector points away from the sun with length h / tan(alt)", () => {
    const v = shadowVector(DATE, hm("08:20"), 10)!;
    const s = sunAt(DATE, hm("08:20"));
    expect(Math.hypot(v.dx, v.dy)).toBeCloseTo(10 * s.shadowRatio, 9);
    const bearing = norm360((Math.atan2(v.dx, v.dy) * 180) / Math.PI);
    expect(angDiff(bearing, s.shadowBearingDeg)).toBeLessThan(1e-9);
    expect(bearing).toBeGreaterThan(295); // north-west
    expect(bearing).toBeLessThan(310);
    const noon = shadowVector(DATE, hm("12:15"), 10)!;
    expect(noon.dy).toBeGreaterThan(7); // due north, ~7.3 m
    expect(Math.abs(noon.dx)).toBeLessThan(0.3);
  });
});

// Test 4: the hand-checked table from the team plan.
describe("19 Dec table (test 4)", () => {
  const table: [string, number, number][] = [
    ["07:30", 11, 5.0],
    ["08:00", 18, 3.1],
    ["08:20", 22, 2.5],
    ["09:00", 30, 1.7],
    ["12:15", 54, 0.73],
    ["16:30", 18, 3.0],
    ["17:00", 12, 4.8],
  ];
  for (const [t, alt, ratio] of table) {
    it(`${t}: altitude ~${alt} deg, shadow ratio ~${ratio}`, () => {
      const s = sunAt(DATE, hm(t));
      expect(Math.abs(s.altitudeDeg - alt)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(s.shadowRatio - ratio) / ratio).toBeLessThanOrEqual(0.1);
    });
  }
  it("17:30: within tolerance of the 5 degree cutoff, so in shade OR ratio > 9", () => {
    const s = sunAt(DATE, hm("17:30"));
    expect(s.shadowRatio === Infinity || s.shadowRatio > 9).toBe(true);
  });
  it("directions: 07:30 ESE, 08:20 ~120-125, 12:15 ~S, afternoon WSW", () => {
    expect(angDiff(sunAt(DATE, hm("07:30")).bearingDeg, 112.5)).toBeLessThan(11.25);
    const b820 = sunAt(DATE, hm("08:20")).bearingDeg;
    expect(b820).toBeGreaterThanOrEqual(120);
    expect(b820).toBeLessThanOrEqual(125);
    expect(angDiff(sunAt(DATE, hm("12:15")).bearingDeg, 180)).toBeLessThanOrEqual(1);
    for (const t of ["16:30", "17:00", "17:30"]) {
      expect(angDiff(sunAt(DATE, hm(t)).bearingDeg, 247.5)).toBeLessThan(11.25);
    }
  });
  it("sunrise ~06:39 and sunset ~17:54 (altitude crosses 0 within 3 min)", () => {
    expect(sunAt(DATE, hm("06:36")).altitudeDeg).toBeLessThan(0);
    expect(sunAt(DATE, hm("06:42")).altitudeDeg).toBeGreaterThan(0);
    expect(sunAt(DATE, hm("17:51")).altitudeDeg).toBeGreaterThan(0);
    expect(sunAt(DATE, hm("17:57")).altitudeDeg).toBeLessThan(0);
  });
});

// Test 5: SunCalc vs an independent NOAA implementation.
describe("SunCalc vs refSun (test 5)", () => {
  it("agree within 1 deg altitude and 2 deg bearing every 15 min, 07:00-17:45", () => {
    for (let m = hm("07:00"); m <= hm("17:45"); m += 15) {
      const s = sunAt(DATE, m);
      const r = refSun(instantIST(DATE, m), CAMPUS_ORIGIN.lat, CAMPUS_ORIGIN.lon);
      expect(Math.abs(s.altitudeDeg - r.altitudeDeg), `alt at ${m}`).toBeLessThanOrEqual(1);
      expect(angDiff(s.bearingDeg, r.bearingDeg), `bearing at ${m}`).toBeLessThanOrEqual(2);
    }
  });
});

// Test 12 (sun part): results must not depend on the machine time zone.
// The shadow/interval part is added in phase 3. `npm run engine:test:tz` also runs
// the whole suite under TZ=UTC and TZ=America/Los_Angeles.
describe("time-zone independence (test 12, sun part)", () => {
  it("identical sun positions under UTC, Los Angeles and Kolkata", () => {
    const prev = process.env.TZ;
    const run = () => {
      const out: number[] = [];
      for (let m = 0; m < 1440; m += 13) {
        const s = sunAt(DATE, m);
        out.push(s.altitudeDeg, s.bearingDeg, instantIST(DATE, m).getTime());
      }
      return out;
    };
    try {
      process.env.TZ = "UTC";
      const a = run();
      process.env.TZ = "America/Los_Angeles";
      const b = run();
      process.env.TZ = "Asia/Kolkata";
      const c = run();
      expect(b).toEqual(a);
      expect(c).toEqual(a);
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
});
