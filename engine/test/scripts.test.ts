import { describe, expect, it } from "vitest";
import {
  assumeHeight,
  hhmm,
  normalisePolygon,
  parseCsv,
  parseHHMM,
  parseOsmLength,
  parseSpots,
  parseWindows,
  resolveHeight,
  ringSelfIntersects,
  type HeightCsvRow,
  parseSatelliteHeights,
  satelliteHeight,
} from "../scripts/lib";
import type { Position } from "../types";
import { dateRange } from "../scripts/computeIntervals";

const row = (p: Partial<HeightCsvRow>): HeightCsvRow => ({ buildingId: "way/1", floors: "", heightM: "", heightSource: "", ...p });

describe("resolveHeight priority", () => {
  const osm = { height: "20 m", "building:levels": "5" };
  it("heights.csv measured beats everything", () => {
    expect(resolveHeight(row({ floors: "3", heightM: "11.2", heightSource: "measured" }), osm)).toMatchObject({ heightM: 11.2, heightSource: "measured", floors: 3 });
  });
  it("heights.csv heightM with its own source beats OSM", () => {
    expect(resolveHeight(row({ heightM: "14", heightSource: "osm" }), osm)).toMatchObject({ heightM: 14, heightSource: "osm" });
  });
  it("heights.csv heightM without heightSource is an error (never assume 'measured')", () => {
    expect(() => resolveHeight(row({ heightM: "14" }), {})).toThrow(/heightSource/);
  });
  it("OSM height tag beats floors", () => {
    expect(resolveHeight(row({ floors: "3" }), osm)).toMatchObject({ heightM: 20, heightSource: "osm", floors: 3 });
  });
  it("floors from heights.csv x 3.3 beat OSM levels", () => {
    expect(resolveHeight(row({ floors: "3" }), { "building:levels": "5" })).toMatchObject({ heightM: 9.9, heightSource: "floors", floors: 3 });
  });
  it("OSM building:levels x 3.3 as the last resort, marked osm", () => {
    expect(resolveHeight(undefined, { "building:levels": "5" })).toMatchObject({ heightM: 16.5, heightSource: "osm", floors: 5 });
  });
  it("no data at all -> null, never a silent default", () => {
    expect(resolveHeight(undefined, { building: "yes" })).toBeNull();
    expect(resolveHeight(row({}), {})).toBeNull();
  });
  it("rejects unknown heightSource values", () => {
    expect(() => resolveHeight(row({ heightM: "9", heightSource: "guess" }), {})).toThrow(/heightSource/);
  });
  it("parses OSM lengths, ignores feet", () => {
    expect(parseOsmLength("12")).toBe(12);
    expect(parseOsmLength("12.5 m")).toBe(12.5);
    expect(parseOsmLength("40'")).toBeNull();
    expect(parseOsmLength(undefined)).toBeNull();
  });
});

describe("geometry validation", () => {
  it("closes open rings and rewinds to RFC 7946 (outer CCW, holes CW)", () => {
    const outerCW: Position[] = [[0, 0], [0, 1], [1, 1], [1, 0]];
    const holeCCW: Position[] = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8], [0.2, 0.2]];
    const rings = [outerCW, holeCCW];
    const issues = normalisePolygon(rings);
    expect(issues.errors).toEqual([]);
    expect(issues.fixed).toEqual(["outer ring was not closed", "outer ring winding reversed", "hole 1 winding reversed"]);
    expect(rings[0]).toHaveLength(5);
  });
  it("flags self-intersections and too-short rings", () => {
    const bowtie: Position[] = [[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]];
    expect(ringSelfIntersects(bowtie)).toBe(true);
    expect(ringSelfIntersects([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]])).toBe(false);
    expect(normalisePolygon([bowtie]).errors).toEqual(["outer ring self-intersects"]);
    expect(normalisePolygon([[[0, 0], [1, 0], [0, 0]]]).errors[0]).toMatch(/at least 4/);
  });
});

describe("CSV, times and spots", () => {
  it("parses CSV and skips blank/comment lines", () => {
    expect(parseCsv("a,b\n\n# note\n1, 2\n3,\n").rows).toEqual([{ a: "1", b: "2" }, { a: "3", b: "" }]);
  });
  it("HH:MM round trip and windows", () => {
    expect(parseHHMM("08:17")).toBe(497);
    expect(hhmm(497)).toBe("08:17");
    expect(() => parseHHMM("8:60")).toThrow();
    expect(parseWindows("08:00-09:00,16:30-17:00")).toEqual([[480, 540], [990, 1020]]);
  });
  it("reads spots from GeoJSON points or a flat array, and validates confidence", () => {
    const fc = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: { type: "Point", coordinates: [77.66, 12.84] }, properties: { spotId: "s1", name: "A", kind: "bench", seats: true, nearTrees: "yes", confidence: "checked" } },
        { type: "Feature", geometry: { type: "LineString", coordinates: [] }, properties: {} },
      ],
    };
    expect(parseSpots(fc)).toEqual([{ spotId: "s1", name: "A", lon: 77.66, lat: 12.84, nearTrees: true, confidence: "checked" }]);
    expect(parseSpots([{ spotId: "s2", name: "B", lon: 1, lat: 2, kind: "bench", seats: 3, nearTrees: false, confidence: "low" }])[0]).toMatchObject({ spotId: "s2", nearTrees: false, confidence: "low" });
    expect(parseSpots([{ spotId: "s4", lon: 1, lat: 2, nearTrees: null, confidence: "low", park: "P" }])[0]).toEqual({ spotId: "s4", name: "s4", park: "P", lon: 1, lat: 2, nearTrees: null, confidence: "low" });
    expect(() => parseSpots([{ spotId: "s3", lon: 1, lat: 2, confidence: "maybe" }])).toThrow(/confidence/);
  });
});

describe("assumeHeight (only used with --assume-floors)", () => {
  it("open shelters and gazebos are a raised roof, not a solid block", () => {
    expect(assumeHeight({ building: "yes", amenity: "shelter", shelter_type: "gazebo" }, 3)).toMatchObject({ heightM: 3.5, minHeightM: 2.4, heightSource: "assumed", floors: null });
    expect(assumeHeight({ building: "roof" }, 3)).toMatchObject({ minHeightM: 2.4 });
  });
  it("toilets and sheds are one floor", () => {
    expect(assumeHeight({ building: "yes", amenity: "toilets" }, 3)).toMatchObject({ heightM: 3.3, floors: 1, heightSource: "assumed" });
    expect(assumeHeight({ building: "shed" }, 3)).toMatchObject({ floors: 1 });
  });
  it("everything else gets the stated default", () => {
    expect(assumeHeight({ building: "yes", "addr:housenumber": "1137" }, 3)).toMatchObject({ heightM: 9.9, floors: 3, heightSource: "assumed" });
    expect(assumeHeight({ building: "house" }, 4)).toMatchObject({ heightM: 13.2, floors: 4 });
  });
});

describe("satellite heights (between OSM/heights.csv and --assume-floors)", () => {
  it("parses satellite-heights.csv and rejects bad rows", () => {
    const m = parseSatelliteHeights("buildingId,heightM,source\nway/1,9.5,ob-2023\nway/2,14,ob-2023\n");
    expect([...m]).toEqual([["way/1", 9.5], ["way/2", 14]]);
    expect(parseSatelliteHeights("").size).toBe(0);
    expect(() => parseSatelliteHeights("buildingId,heightM,source\nway/1,,ob-2023\n")).toThrow(/heightM/);
    expect(() => parseSatelliteHeights("buildingId,heightM,source\nway/1,3,x\nway/1,4,x\n")).toThrow(/duplicate/);
    expect(() => parseSatelliteHeights("id,h\nway/1,3\n")).toThrow(/header/);
  });
  it("gives a satellite height, never for open shelters", () => {
    expect(satelliteHeight({ building: "yes" }, 8.5)).toMatchObject({ heightM: 8.5, floors: null, heightSource: "satellite" });
    expect(satelliteHeight({ building: "yes" }, undefined)).toBeNull();
    expect(satelliteHeight({ amenity: "shelter", building: "yes" }, 6)).toBeNull();
  });
  it("a real OSM or heights.csv value beats the satellite (resolveHeight runs first)", () => {
    expect(resolveHeight(undefined, { "building:levels": "2" })).toMatchObject({ heightSource: "osm" });
    expect(resolveHeight(row({ floors: "4" }), {})).toMatchObject({ heightSource: "floors" });
  });
});

describe("dateRange (engine:intervals --from/--to)", () => {
  it("lists every day inclusive, across the year end", () => {
    expect(dateRange("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(dateRange("2026-12-17", "2027-01-31")).toHaveLength(46);
    expect(dateRange("2026-12-20", "2026-12-20")).toEqual(["2026-12-20"]);
  });
  it("rejects bad or reversed dates", () => {
    expect(() => dateRange("2026-12-20", "2026-12-17")).toThrow(/before/);
    expect(() => dateRange("2026-02-30", "2026-03-01")).toThrow(/real date/);
    expect(() => dateRange("20-12-2026", "2026-12-21")).toThrow(/YYYY-MM-DD/);
  });
});
