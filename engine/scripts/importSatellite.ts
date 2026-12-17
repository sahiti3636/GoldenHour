/**
 * Import satellite building heights from Person 3's 3D-view export (hsr.json) into
 * /data/raw/satellite-heights.csv, which engine:build-buildings then uses for buildings
 * with no OSM or heights.csv data.
 *
 *   npm run engine:import-satellite -- --from /path/to/hsr.json
 *
 * Only rows whose heightSource is "ob-2023" (Google Open Buildings 2.5D Temporal, 2023,
 * CC BY 4.0) are kept. Person 3's "osm-levels" and "assumed" rows are skipped: the engine
 * reads OSM itself and makes its own (type-aware) assumptions.
 * buildingId "230171547" (a bare OSM way id) becomes "way/230171547".
 */
import { PATHS, parseArgs, readJson, rel, SATELLITE_CSV_HEADER, writeFileSync } from "./lib";

interface P3Building {
  buildingId: string;
  heightM: number;
  heightSource: string;
}

function main() {
  const args = parseArgs();
  const from = args.from;
  if (typeof from !== "string") throw new Error("usage: npm run engine:import-satellite -- --from /path/to/hsr.json");
  const buildings = readJson<{ buildings?: P3Building[] }>(from).buildings;
  if (!Array.isArray(buildings)) throw new Error(`${from}: no "buildings" array`);

  const rows = new Map<string, number>();
  const skipped = new Map<string, number>();
  for (const b of buildings) {
    if (b.heightSource !== "ob-2023") {
      skipped.set(b.heightSource, (skipped.get(b.heightSource) ?? 0) + 1);
      continue;
    }
    const id = /^\d+$/.test(String(b.buildingId)) ? `way/${b.buildingId}` : String(b.buildingId);
    if (!(Number.isFinite(b.heightM) && b.heightM > 0)) throw new Error(`${id}: bad heightM ${b.heightM}`);
    if (rows.has(id)) throw new Error(`duplicate buildingId ${id}`);
    rows.set(id, b.heightM);
  }
  const ids = [...rows.keys()].sort();
  const text = SATELLITE_CSV_HEADER + "\n" + ids.map((id) => `${id},${rows.get(id)},ob-2023`).join("\n") + "\n";
  writeFileSync(PATHS.satelliteHeights, text);
  console.log(`Wrote ${rel(PATHS.satelliteHeights)}: ${ids.length} satellite heights (Open Buildings 2.5D, 2023).`);
  console.log(`Skipped: ${[...skipped].map(([k, n]) => `${k} ${n}`).join(", ") || "none"}`);
  console.log("Next: npm run engine:build-buildings -- --assume-floors 3 && npm run engine:intervals");
}

main();
