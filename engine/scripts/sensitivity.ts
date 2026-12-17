/**
 * d) How much each transition moves if the casting buildings are one floor off.
 *
 *   npm run engine:sensitivity -- --date 2026-12-18 [--floors 1] [--windows 08:00-09:00,16:30-17:00]
 *
 * Re-runs with every casting building at -floors and +floors (x 3.3 m). Transitions whose
 * [early, late] range is wider than 4 minutes, or that vanish, are flagged "not filmable".
 */
import { sensitivityForSpot } from "./analysis";
import { argString, hhmm, loadScene, parseArgs, parseWindows, printTable } from "./lib";

function main() {
  const args = parseArgs();
  const date = argString(args, "date");
  if (!date) throw new Error("usage: --date YYYY-MM-DD [--floors 1] [--windows 08:00-09:00,16:30-17:00]");
  const floors = Number(argString(args, "floors") ?? 1);
  const windows = parseWindows(argString(args, "windows") ?? "08:00-09:00,16:30-17:00");
  const { spots, buildings, spotSource, buildingSource } = loadScene();
  const byId = new Map(buildings.map((b) => [b.properties.buildingId, b.properties]));

  const rows: Record<string, unknown>[] = [];
  for (const spot of spots) {
    for (const r of sensitivityForSpot(spot, buildings, date, windows, floors)) {
      if (!r.buildingIds.length) continue; // 5-degree cutoff, not a real edge
      rows.push({
        predicted: hhmm(r.minute),
        spot: r.spotId,
        kind: r.kind,
        [`-${floors}fl`]: r.shorter === null ? "gone" : hhmm(r.shorter),
        [`+${floors}fl`]: r.taller === null ? "gone" : hhmm(r.taller),
        range: `${hhmm(r.early)}-${hhmm(r.late)}`,
        widthMin: r.range,
        filmable: r.filmable ? "yes" : "NO",
        castBy: r.buildingIds.map((id) => `${id} (${byId.get(id)?.heightSource})`).join("; "),
        confidence: spot.nearTrees === true ? "low (trees)" : spot.confidence,
        note: r.note,
      });
    }
  }
  rows.sort((a, b) => String(a.predicted).localeCompare(String(b.predicted)));
  console.log(`Spots: ${spotSource} | Buildings: ${buildingSource}`);
  console.log(`${date}, casting buildings +/- ${floors} floor (${(floors * 3.3).toFixed(1)} m)\n`);
  printTable(rows);
  const ok = rows.filter((r) => r.filmable === "yes" && r.confidence === "checked");
  console.log(`\n${ok.length} filmable transition(s) at "checked" spots (range <= 4 min).`);
}

main();
