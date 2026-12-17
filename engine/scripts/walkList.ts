/**
 * Which buildings' heights matter most? -> engine/out/walk-list.md (and a printed top list).
 *
 *   npm run engine:walk-list -- [--date 2026-12-19] [--top 40]
 *
 * For every building: the bench-minutes it shades during park hours (every minute, at its
 * current height), how many benches, and the minute range. A building with assumed height
 * and lots of bench-minutes is the first one to count floors on. Writes nothing in /data.
 */
import { shadingBuildings } from "../shadow";
import { toLocal } from "../geo";
import { argString, ENGINE_DIR, hhmm, join, loadScene, parseArgs, printTable, rel, writeFileSync, mkdirSync, type SiteSpot } from "./lib";

const isOpen = (s: SiteSpot, m: number) => !s.openIntervals || s.openIntervals.some((r) => m >= r.startMin && m < r.endMin);
const DIRS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

function main() {
  const args = parseArgs();
  const date = argString(args, "date") ?? "2026-12-19";
  const top = Number(argString(args, "top") ?? 40);
  const { spots, buildings, demo } = loadScene();

  const stat = new Map<string, { minutes: number; spots: Set<string>; parks: Set<string>; first: number; last: number }>();
  for (let m = 400; m <= 1080; m++) {
    for (const s of spots) {
      if (!isOpen(s, m)) continue;
      for (const id of shadingBuildings(s, buildings, date, m)) {
        let st = stat.get(id);
        if (!st) stat.set(id, (st = { minutes: 0, spots: new Set(), parks: new Set(), first: m, last: m }));
        st.minutes++;
        st.spots.add(s.spotId);
        if (s.park) st.parks.add(s.park);
        st.last = m;
      }
    }
  }
  const total = [...stat.values()].reduce((a, s) => a + s.minutes, 0);
  const rows = buildings
    .filter((b) => stat.has(b.properties.buildingId))
    .map((b) => {
      const st = stat.get(b.properties.buildingId)!;
      const ring = (b.geometry.type === "Polygon" ? b.geometry.coordinates : b.geometry.coordinates[0])[0];
      const lon = ring.reduce((a, p) => a + p[0], 0) / ring.length;
      const lat = ring.reduce((a, p) => a + p[1], 0) / ring.length;
      const p = toLocal(lon, lat);
      const bearing = ((Math.atan2(p.x, p.y) * 180) / Math.PI + 360) % 360;
      return {
        buildingId: b.properties.buildingId,
        heightSource: b.properties.heightSource,
        floors: b.properties.floors ?? "",
        heightM: b.properties.heightM,
        benchMinutes: st.minutes,
        benches: st.spots.size,
        parks: [...st.parks].join(" + "),
        when: `${hhmm(st.first)}-${hhmm(st.last + 1)}`,
        where: `${Math.hypot(p.x, p.y).toFixed(0)} m ${DIRS[Math.round(bearing / 22.5) % 16]} of site centre`,
        latlon: `${lat.toFixed(6)},${lon.toFixed(6)}`,
      };
    })
    .sort((a, b) => b.benchMinutes - a.benchMinutes || a.buildingId.localeCompare(b.buildingId));

  let acc = 0;
  const cum = rows.map((r) => Math.round(((acc += r.benchMinutes) / total) * 100));
  const n80 = cum.findIndex((c) => c >= 80) + 1;
  mkdirSync(join(ENGINE_DIR, "out"), { recursive: true });
  const out = join(ENGINE_DIR, "out", demo ? "demo-walk-list.md" : "walk-list.md");
  let md = `# Floor-count walk list, ${date}${demo ? " (DEMO DATA)" : ""}\n\n`;
  md += `Ranked by bench-minutes shaded during park hours at the current heights. The top ${n80} of ${rows.length} buildings cause 80% of all bench shade.\n`;
  md += `Count floors (note water tanks, stair heads, parapets), then put them in data/heights.csv as \`buildingId,floors,,floors\`, or \`buildingId,floors,heightM,measured\` if you timed an edge.\n\n`;
  md += `| # | buildingId | height now | bench-minutes | cum % | benches | parks | shades during | where | lat,lon | floors counted |\n|---|---|---|---|---|---|---|---|---|---|---|\n`;
  rows.forEach((r, i) => {
    md += `| ${i + 1} | [${r.buildingId}](https://www.openstreetmap.org/${r.buildingId}) | ${r.heightM} m${r.floors !== "" ? ` (${r.floors} fl)` : ""}, ${r.heightSource} | ${r.benchMinutes} | ${cum[i]} | ${r.benches} | ${r.parks} | ${r.when} | ${r.where} | [${r.latlon}](https://www.google.com/maps?q=${r.latlon}) | |\n`;
  });
  writeFileSync(out, md);

  console.log(`${date}: ${rows.length} buildings shade a bench during park hours; the top ${n80} cause 80% of the shade.\n`);
  printTable(rows.slice(0, top).map((r, i) => ({ "#": i + 1, ...r, "cum%": cum[i] })), ["#", "buildingId", "heightSource", "heightM", "floors", "benchMinutes", "cum%", "benches", "parks", "when", "where"]);
  console.log(`\nFull list with map links: ${rel(out)}`);
}

main();
