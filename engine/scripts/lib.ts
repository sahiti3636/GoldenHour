/**
 * Shared helpers for the /engine/scripts (Node only: run with `npx tsx`).
 * The pure functions here (heights, validation, CSV, spots) are unit-tested.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Building, BuildingCollection, HeightSource, Position, SpotLike } from "../types";

/** What the scripts keep from a spot: the fields the engine reads, plus labels for printing. */
export type SiteSpot = SpotLike & { name: string; park?: string; openIntervals?: { startMin: number; endMin: number }[] };

// ---------------------------------------------------------------- paths

export const ENGINE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = resolve(ENGINE_DIR, "..");
export const DATA_DIR = join(REPO_ROOT, "data");
export const FIXTURES_DIR = join(ENGINE_DIR, "test", "fixtures");
export const DEMO_OUT_DIR = join(ENGINE_DIR, "out", "demo");

export const PATHS = {
  osmBuildings: join(DATA_DIR, "raw", "osm-buildings.geojson"),
  heightsCsv: join(DATA_DIR, "heights.csv"),
  satelliteHeights: join(DATA_DIR, "raw", "satellite-heights.csv"),
  buildings: join(DATA_DIR, "buildings.geojson"),
  spots: join(DATA_DIR, "spots.geojson"),
  sunIntervals: join(DATA_DIR, "sunIntervals.json"),
  contractMockDir: join(REPO_ROOT, "contract", "mock"),
  demoOsm: join(FIXTURES_DIR, "demo-osm-buildings.geojson"),
  demoHeights: join(FIXTURES_DIR, "demo-heights.csv"),
  demoSpots: join(FIXTURES_DIR, "demo-spots.geojson"),
};

export const rel = (p: string) => relative(REPO_ROOT, p) || ".";

export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Deterministic 2-space JSON with a trailing newline. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

export function banner(lines: string[]): void {
  const w = Math.max(...lines.map((l) => l.length)) + 4;
  console.log("\n" + "!".repeat(w));
  for (const l of lines) console.log(`! ${l.padEnd(w - 4)} !`);
  console.log("!".repeat(w) + "\n");
}

export function demoBanner(what: string): void {
  banner([
    `DEMO DATA: ${what}`,
    "These are synthetic fixtures, NOT the real site.",
    `Outputs go to ${rel(DEMO_OUT_DIR)}/ (git-ignored), never to /data.`,
  ]);
}

// ---------------------------------------------------------------- args

/** Parses `--key value` and `--flag` pairs. */
export function parseArgs(argv: string[] = process.argv.slice(2)): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

export function argString(args: Record<string, string | true>, key: string): string | undefined {
  const v = args[key];
  return typeof v === "string" ? v : undefined;
}

// ---------------------------------------------------------------- time

export function hhmm(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function parseHHMM(s: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) throw new Error(`expected HH:MM, got "${s}"`);
  const v = Number(m[1]) * 60 + Number(m[2]);
  if (Number(m[2]) > 59 || v > 1439) throw new Error(`time out of range: "${s}"`);
  return v;
}

/** "08:00-09:00,16:30-17:00" -> [[480, 540], [990, 1020]] (end inclusive). */
export function parseWindows(s: string): [number, number][] {
  return s.split(",").map((w) => {
    const [a, b] = w.split("-");
    return [parseHHMM(a), parseHHMM(b)] as [number, number];
  });
}

// ---------------------------------------------------------------- table printing

export function printTable(rows: Record<string, unknown>[], columns?: string[]): void {
  if (!rows.length) {
    console.log("(none)");
    return;
  }
  const cols = columns ?? Object.keys(rows[0]);
  const cell = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => cell(r[c]).length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(w[i])).join("  ");
  console.log(line(cols));
  console.log(line(w.map((n) => "-".repeat(n))));
  for (const r of rows) console.log(line(cols.map((c) => cell(r[c]))));
}

// ---------------------------------------------------------------- CSV

export interface CsvTable {
  header: string[];
  rows: Record<string, string>[];
}

/** Minimal CSV (no quoted commas). Blank lines and lines starting with # are skipped. */
export function parseCsv(text: string): CsvTable {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  if (!lines.length) return { header: [], rows: [] };
  const header = lines[0].split(",").map((h) => h.trim());
  const rows = lines.slice(1).map((l) => {
    const cells = l.split(",").map((c) => c.trim());
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""]));
  });
  return { header, rows };
}

// ---------------------------------------------------------------- heights

export const FLOOR_HEIGHT_M = 3.3;
/** Values allowed in heights.csv. "assumed" is never typed by hand: only --assume-floors sets it. */
export const HEIGHT_SOURCES: HeightSource[] = ["osm", "floors", "measured"];

export interface HeightCsvRow {
  buildingId: string;
  floors: string;
  heightM: string;
  heightSource: string;
}

export interface ResolvedHeight {
  heightM: number;
  floors: number | null;
  heightSource: HeightSource;
  /** Human-readable reason, for the printed table. */
  via: string;
}

/** Parses an OSM length such as "12", "12 m", "12.5m". Feet and other units -> null. */
export function parseOsmLength(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(m)?\s*$/.exec(String(v));
  return m ? Number(m[1]) : null;
}

const posNum = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Height priority (Person 1 prompt, section 6a):
 *   heights.csv measured > heights.csv heightM > OSM `height` tag >
 *   floors x 3.3 (floors from heights.csv, else OSM `building:levels`).
 * Returns null when there is NO height data: never silently default.
 */
export function resolveHeight(csv: HeightCsvRow | undefined, osmProps: Record<string, unknown>): ResolvedHeight | null {
  const csvFloors = posNum(csv?.floors);
  const osmLevels = parseOsmLength(osmProps["building:levels"]);
  const floors = csvFloors ?? osmLevels;
  const csvHeight = posNum(csv?.heightM);
  const csvSource = csv?.heightSource?.trim();
  if (csvSource && !HEIGHT_SOURCES.includes(csvSource as HeightSource)) {
    throw new Error(`heights.csv: unknown heightSource "${csvSource}" for ${csv?.buildingId} (use ${HEIGHT_SOURCES.join(" | ")})`);
  }
  if (csvHeight !== null && csvSource === "measured") {
    return { heightM: csvHeight, floors, heightSource: "measured", via: "heights.csv measured" };
  }
  if (csvHeight !== null) {
    if (!csvSource) {
      throw new Error(`heights.csv: ${csv?.buildingId} has heightM but no heightSource (use ${HEIGHT_SOURCES.join(" | ")})`);
    }
    return { heightM: csvHeight, floors, heightSource: csvSource as HeightSource, via: "heights.csv heightM" };
  }
  const osmHeight = parseOsmLength(osmProps["height"]);
  if (osmHeight !== null && osmHeight > 0) {
    return { heightM: osmHeight, floors, heightSource: "osm", via: "OSM height tag" };
  }
  if (csvFloors !== null) {
    return { heightM: round2(csvFloors * FLOOR_HEIGHT_M), floors: csvFloors, heightSource: "floors", via: "heights.csv floors x 3.3" };
  }
  if (osmLevels !== null && osmLevels > 0) {
    return { heightM: round2(osmLevels * FLOOR_HEIGHT_M), floors: osmLevels, heightSource: "osm", via: "OSM building:levels x 3.3" };
  }
  return null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Header of data/raw/satellite-heights.csv (written by engine:import-satellite). */
export const SATELLITE_CSV_HEADER = "buildingId,heightM,source";

/** buildingId -> height in metres, from satellite-heights.csv text. Rejects bad rows. */
export function parseSatelliteHeights(text: string): Map<string, number> {
  const { header, rows } = parseCsv(text);
  if (header.length && header.join(",") !== SATELLITE_CSV_HEADER) {
    throw new Error(`satellite-heights.csv: header must be "${SATELLITE_CSV_HEADER}", got "${header.join(",")}"`);
  }
  const out = new Map<string, number>();
  for (const r of rows) {
    const h = posNum(r.heightM);
    if (h === null) throw new Error(`satellite-heights.csv: bad heightM "${r.heightM}" for ${r.buildingId}`);
    if (out.has(r.buildingId)) throw new Error(`satellite-heights.csv: duplicate row for ${r.buildingId}`);
    out.set(r.buildingId, h);
  }
  return out;
}

/**
 * Satellite estimate for a building with no OSM or heights.csv data. Not for open
 * shelters: a satellite sees the roof top, and a solid block that tall would shade
 * benches under a gazebo, so shelters keep the raised-roof rule (assumeHeight).
 */
export function satelliteHeight(p: Record<string, unknown>, heightM: number | undefined): ResolvedHeight | null {
  if (heightM === undefined || isOpenShelter(p)) return null;
  return { heightM: round2(heightM), floors: null, heightSource: "satellite", via: "SATELLITE estimate (Open Buildings 2.5D 2023)" };
}

/** Open-sided roofs (gazebos, park shelters): the roof casts the shadow, the space below is open. */
export const OPEN_SHELTER_ROOF = { minHeightM: 2.4, heightM: 3.5 };
const ONE_STOREY = new Set(["toilets", "shed", "kiosk", "garage", "garages", "hut", "cabin", "service", "transformer_tower"]);

export function isOpenShelter(p: Record<string, unknown>): boolean {
  return p.amenity === "shelter" || p.building === "roof" || p.building === "gazebo" || p.building === "pavilion" || p.building === "carport";
}

/**
 * Height for a building with NO data, by what OSM says it is (only with --assume-floors):
 *   open shelter / gazebo / roof -> a roof from 2.4 to 3.5 m (raised structure),
 *   toilets, shed, kiosk, garage, hut... -> 1 floor,
 *   anything else -> defaultFloors.
 * Always heightSource "assumed".
 */
export function assumeHeight(p: Record<string, unknown>, defaultFloors: number): ResolvedHeight & { minHeightM?: number } {
  if (isOpenShelter(p)) {
    return { heightM: OPEN_SHELTER_ROOF.heightM, minHeightM: OPEN_SHELTER_ROOF.minHeightM, floors: null, heightSource: "assumed", via: "ASSUMED open shelter roof 2.4-3.5 m" };
  }
  const kind = String(p.amenity === "toilets" ? "toilets" : p.building ?? "");
  if (ONE_STOREY.has(kind)) {
    return { heightM: round2(FLOOR_HEIGHT_M), floors: 1, heightSource: "assumed", via: `ASSUMED 1 floor (${kind})` };
  }
  return { heightM: round2(defaultFloors * FLOOR_HEIGHT_M), floors: defaultFloors, heightSource: "assumed", via: `ASSUMED ${defaultFloors} floors` };
}

// ---------------------------------------------------------------- geometry validation

/** Signed area in lon/lat degrees^2 (sign gives the winding). */
export function ringSignedArea(ring: Position[]): number {
  let a = 0;
  for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return a / 2;
}

function segIntersect(p1: Position, p2: Position, p3: Position, p4: Position): boolean {
  const d = (a: Position, b: Position, c: Position) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True if any two non-adjacent edges of a closed ring cross. */
export function ringSelfIntersects(ring: Position[]): boolean {
  const n = ring.length - 1; // closed: last == first
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent through the closing vertex
      if (segIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) return true;
    }
  }
  return false;
}

export interface RingIssues {
  fixed: string[];
  errors: string[];
}

/**
 * Validates and normalises one polygon's rings IN PLACE:
 * closes open rings (fixed), rewinds to RFC 7946 (outer CCW, holes CW; fixed),
 * and reports rings with < 4 points or self-intersections (errors: fix in geojson.io).
 */
export function normalisePolygon(rings: Position[][]): RingIssues {
  const issues: RingIssues = { fixed: [], errors: [] };
  rings.forEach((ring, ri) => {
    const label = ri === 0 ? "outer ring" : `hole ${ri}`;
    const f = ring[0];
    const l = ring[ring.length - 1];
    if (ring.length && (f[0] !== l[0] || f[1] !== l[1])) {
      ring.push([f[0], f[1]]);
      issues.fixed.push(`${label} was not closed`);
    }
    if (ring.length < 4) {
      issues.errors.push(`${label} has ${ring.length} points (need at least 4)`);
      return;
    }
    if (ringSelfIntersects(ring)) issues.errors.push(`${label} self-intersects`);
    const area = ringSignedArea(ring);
    if ((ri === 0 && area < 0) || (ri > 0 && area > 0)) {
      ring.reverse();
      issues.fixed.push(`${label} winding reversed`);
    }
  });
  return issues;
}

// ---------------------------------------------------------------- spots

interface GeoPointFeature {
  type: "Feature";
  id?: string | number;
  geometry: { type: string; coordinates: number[] } | null;
  properties: Record<string, unknown> | null;
}

const truthy = (v: unknown) => v === true || v === "true" || v === "yes" || v === 1 || v === "1";

/**
 * Spots from a GeoJSON FeatureCollection of Points (properties carry the contract Spot
 * fields, as in Person 2's data/spots.geojson) or a plain array of Spot objects.
 * nearTrees may be true, false or null (not checked yet). Throws on anything missing.
 */
export function parseSpots(json: unknown): SiteSpot[] {
  const items: unknown[] = Array.isArray(json)
    ? json
    : (json as { features?: unknown[] })?.features ?? [];
  const spots: SiteSpot[] = [];
  for (const it of items) {
    const f = it as GeoPointFeature;
    let props: Record<string, unknown>;
    let lon: number;
    let lat: number;
    if (f && f.type === "Feature") {
      if (!f.geometry || f.geometry.type !== "Point") continue; // not a spot
      props = f.properties ?? {};
      [lon, lat] = f.geometry.coordinates as [number, number];
    } else {
      props = f as unknown as Record<string, unknown>;
      lon = Number(props.lon);
      lat = Number(props.lat);
    }
    const spotId = String(props.spotId ?? f.id ?? "");
    if (!spotId) throw new Error(`spot without spotId: ${JSON.stringify(props)}`);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new Error(`spot ${spotId}: bad coordinates`);
    const confidence = props.confidence === "low" ? "low" : props.confidence === "checked" ? "checked" : null;
    if (!confidence) throw new Error(`spot ${spotId}: confidence must be "checked" or "low", got ${JSON.stringify(props.confidence)}`);
    const nt = props.nearTrees;
    spots.push({
      spotId,
      name: String(props.name ?? spotId),
      ...(props.park !== undefined ? { park: String(props.park) } : {}),
      ...(Array.isArray(props.openIntervals) ? { openIntervals: props.openIntervals as { startMin: number; endMin: number }[] } : {}),
      lon,
      lat,
      nearTrees: nt === null || nt === undefined ? null : truthy(nt),
      confidence,
    });
  }
  return spots;
}

/** Real spots if present, else /contract/mock, else demo fixtures (with a loud banner). */
export function loadSpots(): { spots: SiteSpot[]; source: string; demo: boolean } {
  if (existsSync(PATHS.spots)) {
    return { spots: parseSpots(readJson(PATHS.spots)), source: rel(PATHS.spots), demo: false };
  }
  for (const name of ["spots.geojson", "spots.json"]) {
    const p = join(PATHS.contractMockDir, name);
    if (existsSync(p)) {
      banner([`${rel(PATHS.spots)} not found: using the CONTRACT MOCK ${rel(p)}.`]);
      return { spots: parseSpots(readJson(p)), source: rel(p), demo: true };
    }
  }
  demoBanner(`${rel(PATHS.spots)} and /contract/mock spots not found`);
  return { spots: parseSpots(readJson(PATHS.demoSpots)), source: rel(PATHS.demoSpots), demo: true };
}

/**
 * Real /data/buildings.geojson if present, else the demo build output.
 * Pass forceDemo when the spots are demo fixtures: demo spots only make sense
 * next to demo buildings, never mixed with the real site.
 */
export function loadBuildings(forceDemo = false): { buildings: Building[]; source: string; demo: boolean } {
  if (!forceDemo && existsSync(PATHS.buildings)) {
    return { buildings: readJson<BuildingCollection>(PATHS.buildings).features, source: rel(PATHS.buildings), demo: false };
  }
  const demo = join(DEMO_OUT_DIR, "buildings.geojson");
  if (existsSync(demo)) {
    if (!forceDemo) demoBanner(`${rel(PATHS.buildings)} not found`);
    else console.log(`Spots are demo fixtures, so the DEMO buildings are used too (${rel(demo)}).\n`);
    return { buildings: readJson<BuildingCollection>(demo).features, source: rel(demo), demo: true };
  }
  throw new Error(
    forceDemo
      ? `demo buildings not built yet. Run: npm run engine:build-buildings -- --demo`
      : `${rel(PATHS.buildings)} not found. Run: npm run engine:build-buildings`,
  );
}

/** Spots, plus buildings that belong with them (demo spots -> demo buildings). */
export function loadScene() {
  const s = loadSpots();
  const b = loadBuildings(s.demo);
  return { spots: s.spots, spotSource: s.source, buildings: b.buildings, buildingSource: b.source, demo: s.demo || b.demo };
}

export { existsSync, readFileSync, writeFileSync, mkdirSync, join };
