/**
 * a) Build /data/buildings.geojson from the overpass-turbo export + /data/heights.csv.
 *
 *   npm run engine:build-buildings            (real data)
 *   npm run engine:build-buildings -- --demo  (synthetic fixtures -> engine/out/demo/)
 *
 * - buildingId = properties.buildingId (hand-drawn features, e.g. water tanks),
 *   else the OSM id "way/123" / "relation/456" (overpass-turbo's "@id" or feature id).
 * - Height priority: heights.csv measured > heights.csv heightM > OSM height >
 *   floors x 3.3 (floors from heights.csv, else building:levels) >
 *   satellite estimate (data/raw/satellite-heights.csv, from engine:import-satellite;
 *   not used for open shelters) > --assume-floors.
 * - Buildings with NO height data are left OUT and listed loudly, unless you pass
 *   --assume-floors N: then they get N floors x 3.3 m with heightSource "assumed",
 *   and the count is printed loudly. Any real value (csv or OSM) always wins.
 * - Appends blank rows to heights.csv for buildings it doesn't list yet; never
 *   changes rows you've entered.
 */
import type { Building, BuildingProperties, Position } from "../types";
import {
  banner,
  DEMO_OUT_DIR,
  demoBanner,
  assumeHeight,
  existsSync,
  FLOOR_HEIGHT_M,
  isOpenShelter,
  parseSatelliteHeights,
  satelliteHeight,
  join,
  OPEN_SHELTER_ROOF,
  normalisePolygon,
  parseArgs,
  parseCsv,
  parseOsmLength,
  PATHS,
  printTable,
  readFileSync,
  readJson,
  rel,
  resolveHeight,
  writeFileSync,
  writeJson,
  type HeightCsvRow,
} from "./lib";

interface RawFeature {
  type: "Feature";
  id?: string | number;
  geometry: { type: string; coordinates: unknown } | null;
  properties: Record<string, unknown> | null;
}

const CSV_HEADER = "buildingId,floors,heightM,heightSource";

function main() {
  const args = parseArgs();
  const demo = args.demo === true || !existsSync(PATHS.osmBuildings);
  const assumeArg = args["assume-floors"];
  const assumeFloors = typeof assumeArg === "string" ? Number(assumeArg) : null;
  if (assumeArg !== undefined && !(assumeFloors !== null && Number.isInteger(assumeFloors) && assumeFloors > 0)) {
    throw new Error("--assume-floors needs a whole number of floors, e.g. --assume-floors 3");
  }
  const osmPath = demo ? PATHS.demoOsm : PATHS.osmBuildings;
  const heightsIn = demo ? (existsSync(join(DEMO_OUT_DIR, "heights.csv")) ? join(DEMO_OUT_DIR, "heights.csv") : PATHS.demoHeights) : PATHS.heightsCsv;
  const heightsOut = demo ? join(DEMO_OUT_DIR, "heights.csv") : PATHS.heightsCsv;
  const out = demo ? join(DEMO_OUT_DIR, "buildings.geojson") : PATHS.buildings;
  if (demo) {
    demoBanner(args.demo === true ? "--demo flag" : `${rel(PATHS.osmBuildings)} not found (save the overpass-turbo export there)`);
  }

  const raw = readJson<{ features?: RawFeature[] }>(osmPath).features ?? [];
  const csvText = existsSync(heightsIn) ? readFileSync(heightsIn, "utf8") : "";
  const csv = parseCsv(csvText);
  if (csv.header.length && csv.header.join(",") !== CSV_HEADER) {
    throw new Error(`${rel(heightsIn)}: header must be "${CSV_HEADER}", got "${csv.header.join(",")}"`);
  }
  const satText = !demo && existsSync(PATHS.satelliteHeights) ? readFileSync(PATHS.satelliteHeights, "utf8") : "";
  const satById = parseSatelliteHeights(satText);
  const csvById = new Map<string, HeightCsvRow>();
  for (const r of csv.rows as unknown as HeightCsvRow[]) {
    if (csvById.has(r.buildingId)) throw new Error(`${rel(heightsIn)}: duplicate row for ${r.buildingId}`);
    csvById.set(r.buildingId, r);
  }

  const built: Building[] = [];
  const table: Record<string, unknown>[] = [];
  const noHeight: { id: string; name: string }[] = [];
  const skipped: string[] = [];
  const geomErrors: string[] = [];
  const geomFixed: string[] = [];
  const seen = new Set<string>();

  for (const f of raw) {
    const props = f.properties ?? {};
    const id = String(props.buildingId ?? props["@id"] ?? f.id ?? props.id ?? "");
    const gtype = f.geometry?.type;
    if (gtype !== "Polygon" && gtype !== "MultiPolygon") {
      skipped.push(`${id || "(no id)"} (${gtype ?? "no geometry"})`);
      continue;
    }
    if (!id) throw new Error(`a ${gtype} feature has no id: ${JSON.stringify(props).slice(0, 200)}`);
    if (seen.has(id)) throw new Error(`duplicate buildingId ${id} in ${rel(osmPath)}`);
    seen.add(id);

    const polys: Position[][][] =
      gtype === "Polygon" ? [f.geometry!.coordinates as Position[][]] : (f.geometry!.coordinates as Position[][][]);
    for (const poly of polys) {
      const issues = normalisePolygon(poly);
      for (const e of issues.errors) geomErrors.push(`${id}: ${e}`);
      for (const x of issues.fixed) geomFixed.push(`${id}: ${x}`);
    }

    const name = String(props.name ?? "");
    let h: (ReturnType<typeof resolveHeight> & { minHeightM?: number }) | null = resolveHeight(csvById.get(id), props);
    if (!h) h = satelliteHeight(props, satById.get(id));
    if (!h && assumeFloors !== null) h = assumeHeight(props, assumeFloors);
    if (!h) {
      noHeight.push({ id, name });
      continue;
    }
    // Raised structures: explicit minHeightM / OSM min_height, else an open shelter's roof starts at 2.4 m.
    const minHeightM =
      Number(props.minHeightM ?? parseOsmLength(props.min_height) ?? (isOpenShelter(props) ? OPEN_SHELTER_ROOF.minHeightM : 0)) || 0;
    if (minHeightM >= h.heightM) throw new Error(`${id}: minHeightM ${minHeightM} >= heightM ${h.heightM}`);
    const properties: BuildingProperties = {
      buildingId: id,
      floors: h.floors,
      heightM: h.heightM,
      heightSource: h.heightSource,
      ...(name ? { name } : {}),
      ...(minHeightM > 0 ? { minHeightM } : {}),
    };
    built.push({
      type: "Feature",
      id,
      geometry: gtype === "Polygon" ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys },
      properties,
    });
    table.push({ buildingId: id, name, floors: h.floors ?? "", heightM: h.heightM, heightSource: h.heightSource, via: h.via, raised: minHeightM ? `from ${minHeightM} m` : "" });
  }

  built.sort((a, b) => a.properties.buildingId.localeCompare(b.properties.buildingId));
  table.sort((a, b) => String(a.buildingId).localeCompare(String(b.buildingId)));
  writeJson(out, { type: "FeatureCollection", features: built });

  // Append blank heights.csv rows for buildings the CSV does not list yet.
  const missingRows = [...seen].filter((id) => !csvById.has(id)).sort();
  let text = csvText.trim() === "" ? CSV_HEADER + "\n" : csvText.endsWith("\n") ? csvText : csvText + "\n";
  for (const id of missingRows) text += `${id},,,\n`;
  if (text !== csvText) writeFileSync(heightsOut, text);

  console.log(`Input:  ${rel(osmPath)} (${raw.length} features), ${rel(heightsIn)} (${csv.rows.length} rows)` +
    (satById.size ? `, ${rel(PATHS.satelliteHeights)} (${satById.size} rows)` : ""));
  console.log(`Output: ${rel(out)} (${built.length} buildings)\n`);
  const bySource = new Map<string, number>();
  for (const b of built) bySource.set(b.properties.heightSource, (bySource.get(b.properties.heightSource) ?? 0) + 1);
  console.log(`Heights by source: ${[...bySource].sort().map(([k, n]) => `${k} ${n}`).join(", ")}\n`);
  const realRows = table.filter((r) => r.heightSource !== "assumed" && r.heightSource !== "satellite");
  printTable(realRows, ["buildingId", "name", "floors", "heightM", "heightSource", "via", "raised"]);

  if (skipped.length) console.log(`\nSkipped ${skipped.length} non-polygon feature(s): ${skipped.join(", ")}`);
  if (geomFixed.length) console.log(`\nAuto-fixed (no action needed):\n  ${geomFixed.join("\n  ")}`);
  if (missingRows.length) console.log(`\nAdded ${missingRows.length} blank row(s) to ${rel(heightsOut)}: fill in floors on your walk.`);
  if (geomErrors.length) {
    banner(["GEOMETRY ERRORS: fix these footprints in geojson.io, then re-run", ...geomErrors]);
  }
  const satN = bySource.get("satellite") ?? 0;
  if (satN) {
    banner([
      `${satN} of ${built.length} BUILDINGS USE A SATELLITE HEIGHT ESTIMATE (Open Buildings 2.5D, 2023; roughly +-2-3 m).`,
      "Better than a flat guess, but NOT verified. They are not in the table above.",
      `A floor count in ${rel(heightsOut)} always overrides them; see engine:walk-list for which matter most.`,
    ]);
  }
  const assumedN = bySource.get("assumed") ?? 0;
  if (assumedN) {
    banner([
      `${assumedN} of ${built.length} BUILDINGS USE AN ASSUMED HEIGHT: ${assumeFloors} floors (${(assumeFloors! * FLOOR_HEIGHT_M).toFixed(1)} m),`,
      "except open shelters/gazebos (roof 2.4-3.5 m) and toilets/sheds/kiosks (1 floor).",
      "Their shadows are a guess. They are not in the table above.",
      `Replace them with real floor counts in ${rel(heightsOut)}; see engine:walk-list for which matter most.`,
    ]);
  }
  if (noHeight.length) {
    banner([
      `${noHeight.length} BUILDING(S) HAVE NO HEIGHT DATA AND WERE LEFT OUT.`,
      "Their shadows are MISSING, so nearby spots look too sunny.",
      `Fill floors (or heightM + heightSource) in ${rel(heightsOut)}:`,
      ...noHeight.map((b) => `  ${b.id}${b.name ? `  (${b.name})` : ""}`),
    ]);
  }
}

main();
