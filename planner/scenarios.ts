/**
 * Scenario finder: searches for demo cases where one friend running late
 * changes the answer. Used to pick what to film.
 *
 *   npm run scenarios -- --date 2026-12-19
 *   npm run scenarios -- --date 2026-12-19 --mock                 force the MOCK sun generator
 *   npm run scenarios -- --date 2026-12-19 --sun path/to/sun.json  a specific SunInterval file
 *   npm run scenarios -- --date 2026-12-19 --deadline-after 45 --break 10
 *
 * Inputs: data/graph.json, data/spots.geojson, and sun intervals from
 * data/sunIntervals.json (Person 1's engine). If that file is missing, or has
 * nothing for these benches on the date, the MOCK generator in mockSun.ts is
 * used instead, and every output file name starts with MOCK_. Real and mock
 * data are never mixed.
 *
 * For homes A, B and C, a 10-minute break, departures every 5 minutes from
 * 7:30 to 9:15 am and 4:15 to 5:15 pm, a shared deadline 35 minutes after
 * departure, and a delay of 3 to 10 minutes applied to each friend in turn,
 * it runs plan() then applyDelay(). Cases where the delay changes the spot
 * or causes a shortfall go to planner/out/, park-to-park switches first.
 *
 * This script reads and writes files. plan() and applyDelay() do not.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { Friend, Graph, Plan, PlanRequest, Spot, SunInterval } from "../contract/types.js";
import { applyDelay } from "./delay.js";
import { MOCK_LABEL, mockSunIntervals } from "./mockSun.js";
import { formatTime, plan } from "./plan.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "planner", "out");
const PACE = 55;

// ---------------------------------------------------------------- arguments

function parseArgs(argv: string[]) {
  const args = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`Unexpected argument "${a}"`);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) { args.set(a.slice(2), next); i++; }
    else args.set(a.slice(2), true);
  }
  const known = new Set(["date", "sun", "mock", "deadline-after", "break"]);
  for (const k of args.keys()) if (!known.has(k)) throw new Error(`Unknown option --${k}`);
  const date = String(args.get("date") ?? "2026-12-19");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date must be YYYY-MM-DD, got "${date}"`);
  const num = (k: string, d: number) => {
    const v = args.get(k);
    if (v === undefined) return d;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`--${k} must be a whole number above 0, got "${v}"`);
    return n;
  };
  const sun = args.get("sun");
  if (sun === true) throw new Error("--sun needs a file path");
  if (sun && args.has("mock")) throw new Error("Use either --sun or --mock, not both");
  return { date, sunFile: sun as string | undefined, forceMock: args.has("mock"),
    deadlineAfter: num("deadline-after", 35), breakMin: num("break", 10) };
}

// ---------------------------------------------------------------- inputs

function loadGraph(): Graph {
  return JSON.parse(readFileSync(join(ROOT, "data", "graph.json"), "utf8"));
}

function loadSpots(): Spot[] {
  const fc = JSON.parse(readFileSync(join(ROOT, "data", "spots.geojson"), "utf8"));
  return fc.features.map((f: { properties: Spot & Record<string, unknown> }) => {
    const p = f.properties;
    return { spotId: p.spotId, name: p.name, park: p.park, lon: p.lon, lat: p.lat, kind: p.kind, seats: p.seats,
      nearTrees: p.nearTrees, confidence: p.confidence, openIntervals: p.openIntervals, nodeId: p.nodeId };
  });
}

/** Real sun data if there is any for these benches on the date, otherwise MOCK. Never both. */
function loadSun(opts: ReturnType<typeof parseArgs>, spots: Spot[]): { intervals: SunInterval[]; mock: boolean; source: string } {
  if (!opts.forceMock) {
    const file = opts.sunFile ?? join(ROOT, "data", "sunIntervals.json");
    if (existsSync(file)) {
      const all: SunInterval[] = JSON.parse(readFileSync(file, "utf8"));
      const ids = new Set(spots.map((s) => s.spotId));
      const usable = all.filter((r) => r.date === opts.date && ids.has(r.spotId));
      if (usable.length > 0) {
        if (usable.length < spots.length) {
          console.warn(`WARNING ${relative(ROOT, file)} covers ${usable.length} of ${spots.length} benches on ${opts.date}; the rest count as not sunny.`);
        }
        return { intervals: usable, mock: false, source: relative(ROOT, file) };
      }
      const msg = `${relative(ROOT, file)} has no sun records for these ${spots.length} HSR Layout benches on ${opts.date}` +
        ` (${all.length} records for other spots or dates).`;
      if (opts.sunFile) throw new Error(`${msg} Check the file, or run with --mock.`);
      console.warn(`WARNING ${msg} Falling back to the MOCK generator.`);
    } else if (opts.sunFile) {
      throw new Error(`Sun file ${opts.sunFile} does not exist`);
    }
  }
  return { intervals: mockSunIntervals(spots, opts.date), mock: true, source: "planner/mockSun.ts (MOCK, not real shadows)" };
}

// ---------------------------------------------------------------- search

interface Row {
  category: "park switch" | "bench switch" | "shortfall";
  depart: number; deadline: number; lateFriend: string; delay: number;
  before: Plan; after: Plan;
}

const DEPARTURES = [
  ...Array.from({ length: (555 - 450) / 5 + 1 }, (_, i) => 450 + 5 * i),   // 7:30 to 9:15 am
  ...Array.from({ length: (1035 - 975) / 5 + 1 }, (_, i) => 975 + 5 * i), // 4:15 to 5:15 pm
];
const DELAYS = [3, 4, 5, 6, 7, 8, 9, 10];
const CATEGORY_ORDER = { "park switch": 0, "bench switch": 1, shortfall: 2 } as const;

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const graph = loadGraph();
  const spots = loadSpots();
  const sun = loadSun(opts, spots);
  const parkOf = new Map(spots.map((s) => [s.spotId, s.park]));
  const nameOf = new Map(spots.map((s) => [s.spotId, s.name]));
  const homes = graph.nodes.filter((n) => n.kind === "home").sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1));
  if (homes.length !== 3) throw new Error(`Expected 3 homes in data/graph.json, found ${homes.length}`);

  if (sun.mock) {
    console.log("=".repeat(72));
    console.log(" MOCK SUN DATA: these scenarios come from planner/mockSun.ts, not from");
    console.log(" real shadows. Use them to test the flow, not to choose what to film.");
    console.log("=".repeat(72));
  }
  console.log(`Date ${opts.date}, break ${opts.breakMin} min, deadline ${opts.deadlineAfter} min after leaving, pace ${PACE} m/min`);
  console.log(`Sun: ${sun.source}`);
  console.log(`Homes: ${homes.map((h) => h.label).join("; ")}`);

  const rows: Row[] = [];
  let baseOk = 0;
  let baseShort = 0;
  for (const depart of DEPARTURES) {
    const friends: Friend[] = homes.map((h) => ({
      name: `Friend ${h.nodeId.slice(5)}`, startNodeId: h.nodeId, departMin: depart, delayMin: 0,
      deadlineMin: depart + opts.deadlineAfter, paceMPerMin: PACE, stepFree: false,
    }));
    const request: PlanRequest = { groupId: "scenario", date: opts.date, breakMin: opts.breakMin, currentSpotId: null, friends };
    const before = plan(request, sun.intervals, graph, spots);
    if (before.status !== "ok") { baseShort++; continue; }
    baseOk++;
    const agreed: PlanRequest = { ...request, currentSpotId: before.spotId };
    for (const f of friends) {
      for (const delay of DELAYS) {
        const { plan: after } = applyDelay(agreed, f.name, delay, sun.intervals, graph, spots);
        if (after.status === "ok" && after.spotId === before.spotId) continue;
        const category = after.status === "shortfall" ? "shortfall"
          : parkOf.get(after.spotId!) !== parkOf.get(before.spotId!) ? "park switch" : "bench switch";
        rows.push({ category, depart, deadline: depart + opts.deadlineAfter, lateFriend: f.name, delay, before, after });
      }
    }
  }
  rows.sort((a, b) => CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
    || a.delay - b.delay || a.depart - b.depart || (a.lateFriend < b.lateFriend ? -1 : a.lateFriend > b.lateFriend ? 1 : 0));

  // ---- write
  const t = (m: number | null) => (m === null ? "" : formatTime(m));
  const lim = (p: Plan) => (p.limit ? (p.limit.kind === "deadline" ? `deadline (${p.limit.friend})` : p.limit.kind) : "");
  const n = (v: number | null) => (v === null ? "" : String(v));
  const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const header = ["category", "date", "depart", "deadline", "lateFriend", "delayMin",
    "beforeSpotId", "beforeSpot", "beforePark", "beforeMeet", "beforeLeaveBy", "beforeSpareMin", "beforeLimit",
    "afterStatus", "afterSpotId", "afterSpot", "afterPark", "afterMeet", "afterLeaveBy", "afterSpareMin", "afterBestBreakMin", "afterLimit",
    "explanation", "sunSource"];
  const lines = [header.join(",")];
  for (const r of rows) {
    const b = r.before;
    const a = r.after;
    lines.push([
      r.category, opts.date, t(r.depart), t(r.deadline), r.lateFriend, String(r.delay),
      b.spotId!, nameOf.get(b.spotId!)!, parkOf.get(b.spotId!)!, t(b.meetMin), t(b.leaveByMin), n(b.spareMin), lim(b),
      a.status, a.spotId ?? "", a.spotId ? nameOf.get(a.spotId)! : "", a.spotId ? parkOf.get(a.spotId)! : "",
      t(a.meetMin), t(a.leaveByMin), n(a.spareMin), n(a.bestBreakMin), lim(a),
      a.explanation, sun.mock ? MOCK_LABEL : sun.source,
    ].map(cell).join(","));
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const prefix = sun.mock ? `${MOCK_LABEL}_` : "";
  const csvPath = join(OUT_DIR, `${prefix}scenarios_${opts.date}_deadline${opts.deadlineAfter}.csv`);
  writeFileSync(csvPath, lines.join("\n") + "\n");
  if (sun.mock) {
    writeFileSync(join(OUT_DIR, `${MOCK_LABEL}_sunIntervals_${opts.date}.json`), JSON.stringify(sun.intervals, null, 2) + "\n");
  }

  // ---- summary
  const count = (c: Row["category"]) => rows.filter((r) => r.category === c).length;
  console.log(`\nDepartures tried: ${DEPARTURES.length} (${baseOk} with a plan before any delay, ${baseShort} with no 10-minute fit at all)`);
  console.log(`Delay cases that change the answer: ${rows.length} ` +
    `(park switch ${count("park switch")}, bench switch in the same park ${count("bench switch")}, shortfall ${count("shortfall")})`);
  for (const r of rows.slice(0, 8)) {
    console.log(`  ${r.category.padEnd(12)} leave ${t(r.depart)}, ${r.lateFriend} +${r.delay} min: ` +
      `${nameOf.get(r.before.spotId!)} -> ${r.after.spotId ? nameOf.get(r.after.spotId) : "nothing"}` +
      `${r.after.status === "shortfall" ? ` (best ${r.after.bestBreakMin} min)` : ""}`);
  }
  if (count("park switch") === 0) {
    console.log(`\nNo park-to-park switches with a ${opts.deadlineAfter}-minute deadline. Home A is about 14 minutes' walk from` +
      ` Twin Park, so Twin Park only fits longer outings` +
      (opts.deadlineAfter < 45 ? `. Try --deadline-after 45 to look for one.` : `, and only when its benches have sun that Swabhiman Park's lack.`));
  }
  console.log(`\nWrote ${relative(ROOT, csvPath)}${sun.mock ? ` and ${relative(ROOT, join(OUT_DIR, `${MOCK_LABEL}_sunIntervals_${opts.date}.json`))}` : ""}`);
}

try {
  main();
} catch (e) {
  console.error(`scenarios: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
