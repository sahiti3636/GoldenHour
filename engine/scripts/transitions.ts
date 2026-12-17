/**
 * c) Sun/shade transitions per spot inside time windows: the field list for timing
 * shadow edges, and the filming shortlist.
 *
 *   npm run engine:transitions -- --date 2026-12-18 [--windows 08:00-09:00,16:30-17:00] [--all]
 *
 * --all also lists transitions caused by the sun crossing 5 deg (not real edges).
 */
import { transitionsForSpot } from "../shadow";
import { inWindows } from "./analysis";
import { argString, hhmm, loadScene, parseArgs, parseWindows, printTable } from "./lib";

function main() {
  const args = parseArgs();
  const date = argString(args, "date");
  if (!date) throw new Error("usage: --date YYYY-MM-DD [--windows 08:00-09:00,16:30-17:00] [--all]");
  const windows = parseWindows(argString(args, "windows") ?? "08:00-09:00,16:30-17:00");
  const { spots, buildings, spotSource, buildingSource } = loadScene();
  const byId = new Map(buildings.map((b) => [b.properties.buildingId, b.properties]));

  const rows: Record<string, unknown>[] = [];
  for (const spot of [...spots].sort((a, b) => a.spotId.localeCompare(b.spotId))) {
    for (const t of transitionsForSpot(spot, buildings, date)) {
      if (!inWindows(t.minute, windows)) continue;
      if (!t.buildingIds.length && args.all !== true) continue;
      rows.push({
        time: hhmm(t.minute),
        spot: spot.spotId,
        name: spot.name,
        kind: t.kind,
        castBy: t.buildingIds.length
          ? t.buildingIds.map((id) => `${id} (${byId.get(id)?.heightM} m, ${byId.get(id)?.heightSource})`).join("; ")
          : "sun crosses 5 deg",
        confidence: spot.nearTrees === true ? "low (trees)" : spot.confidence,
      });
    }
  }
  rows.sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.spot).localeCompare(String(b.spot)));
  console.log(`Spots: ${spotSource} | Buildings: ${buildingSource}`);
  console.log(`${date}, windows ${windows.map(([a, b]) => `${hhmm(a)}-${hhmm(b)}`).join(", ")} (IST)\n`);
  printTable(rows);
  console.log("\nThe time is the first minute of the new state. Check how firm each one is with engine:sensitivity.");
}

main();
