/**
 * b) Sunny intervals for every spot and date -> /data/sunIntervals.json.
 *
 *   npm run engine:intervals
 *   npm run engine:intervals -- --dates 2026-12-17,2026-12-18
 *   npm run engine:intervals -- --from 2026-12-17 --to 2027-01-31
 * Default: every day from DEFAULT_FROM to DEFAULT_TO (the hackathon, judging, and a few weeks after).
 *
 * Reads /data/spots.geojson (falls back to /contract/mock, then demo fixtures, and says so)
 * and /data/buildings.geojson. Output is deterministic: sorted by date then spotId,
 * fixed key order, 2-space JSON. On demo data it writes to engine/out/demo/ instead.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { intervalsForSpot } from "../shadow";
import type { SunInterval } from "../types";
import { argString, DEMO_OUT_DIR, hhmm, join, loadScene, parseArgs, PATHS, printTable, rel, writeJson } from "./lib";

export const DEFAULT_FROM = "2026-12-17";
export const DEFAULT_TO = "2027-01-31";

/** Every calendar date from `from` to `to`, inclusive (YYYY-MM-DD, counted in UTC so no time zone can skip a day). */
export function dateRange(from: string, to: string): string[] {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(from) || !iso.test(to)) throw new Error(`dates must be YYYY-MM-DD, got "${from}" and "${to}"`);
  const t0 = Date.parse(`${from}T00:00:00Z`);
  const t1 = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || new Date(t0).toISOString().slice(0, 10) !== from || new Date(t1).toISOString().slice(0, 10) !== to) {
    throw new Error(`not a real date: "${from}" or "${to}"`);
  }
  if (t1 < t0) throw new Error(`--to ${to} is before --from ${from}`);
  const out: string[] = [];
  for (let t = t0; t <= t1; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

function main() {
  const args = parseArgs();
  const list = argString(args, "dates");
  if (list && (args.from !== undefined || args.to !== undefined)) throw new Error("use either --dates or --from/--to, not both");
  const dates = [...new Set(list ? list.split(",").map((d) => d.trim()) : dateRange(argString(args, "from") ?? DEFAULT_FROM, argString(args, "to") ?? DEFAULT_TO))].sort();
  for (const d of dates) dateRange(d, d); // validates each date
  const { spots, spotSource: spotSrc, buildings, buildingSource: bSrc, demo } = loadScene();
  const out = demo ? join(DEMO_OUT_DIR, "sunIntervals.json") : PATHS.sunIntervals;

  const t0 = performance.now();
  const results: SunInterval[] = [];
  for (const date of dates) {
    for (const spot of [...spots].sort((a, b) => a.spotId.localeCompare(b.spotId))) {
      const si = intervalsForSpot(spot, buildings, date);
      // fixed key order, exactly the contract's SunInterval
      results.push({
        spotId: si.spotId,
        date: si.date,
        intervals: si.intervals.map((r) => ({ startMin: r.startMin, endMin: r.endMin })),
        confidence: si.confidence,
      });
    }
  }
  writeJson(out, results);

  console.log(`Spots:     ${spotSrc} (${spots.length})`);
  console.log(`Buildings: ${bSrc} (${buildings.length})`);
  console.log(`Output:    ${rel(out)} (${results.length} rows, ${(performance.now() - t0).toFixed(0)} ms)\n`);
  console.log(`Dates:     ${dates[0]} to ${dates[dates.length - 1]} (${dates.length} days)\n`);
  const shown = dates.length > 4 ? results.filter((r) => dates.slice(0, 2).includes(r.date)) : results;
  if (shown !== results) console.log(`Table below: first 2 dates only (${shown.length} of ${results.length} rows); all are in the file.\n`);
  printTable(
    shown.map((r) => ({
      spot: r.spotId,
      date: r.date,
      sunny: r.intervals.length ? r.intervals.map((i) => `${hhmm(i.startMin)}-${hhmm(i.endMin)}`).join(", ") : "NONE (inside a footprint?)",
      minutes: r.intervals.reduce((s, i) => s + i.endMin - i.startMin, 0),
      confidence: r.confidence,
    })),
  );
  console.log("\nTimes are IST; the end time is the first shaded minute.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
