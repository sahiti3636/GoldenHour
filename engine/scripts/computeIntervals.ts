/**
 * b) Sunny intervals for every spot and date -> /data/sunIntervals.json.
 *
 *   npm run engine:intervals
 *   npm run engine:intervals -- --dates 2026-12-17,2026-12-18,2026-12-19,2026-12-20
 *
 * Reads /data/spots.geojson (falls back to /contract/mock, then demo fixtures, and says so)
 * and /data/buildings.geojson. Output is deterministic: sorted by date then spotId,
 * fixed key order, 2-space JSON. On demo data it writes to engine/out/demo/ instead.
 */
import { intervalsForSpot } from "../shadow";
import type { SunInterval } from "../types";
import { argString, DEMO_OUT_DIR, hhmm, join, loadBuildings, loadSpots, parseArgs, PATHS, printTable, rel, writeJson } from "./lib";

const DEFAULT_DATES = ["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];

function main() {
  const args = parseArgs();
  const dates = (argString(args, "dates")?.split(",").map((d) => d.trim()) ?? DEFAULT_DATES).sort();
  const { spots, source: spotSrc, demo: demoSpots } = loadSpots();
  const { buildings, source: bSrc, demo: demoBuildings } = loadBuildings();
  const demo = demoSpots || demoBuildings;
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
  printTable(
    results.map((r) => ({
      spot: r.spotId,
      date: r.date,
      sunny: r.intervals.length ? r.intervals.map((i) => `${hhmm(i.startMin)}-${hhmm(i.endMin)}`).join(", ") : "NONE (inside a footprint?)",
      minutes: r.intervals.reduce((s, i) => s + i.endMin - i.startMin, 0),
      confidence: r.confidence,
    })),
  );
  console.log("\nTimes are IST; the end time is the first shaded minute.");
}

main();
