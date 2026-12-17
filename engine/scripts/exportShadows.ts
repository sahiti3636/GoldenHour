/**
 * f) One GeoJSON file to drop into geojson.io and check by eye against the satellite view.
 *
 *   npm run engine:export -- --date 2026-12-17 --time 16:40 [--out file.geojson]
 *
 * Contains: the merged shadow (dark), each building's own shadow (outline only, with
 * buildingId), the building footprints (blue, with height), and the spots (yellow =
 * sunlit, grey = shade, with the buildings shading them). Uses geojson.io's simplestyle
 * properties. Default output: engine/out/shadows-<date>-<HHMM>.geojson (git-ignored).
 */
import { isSunlit, shadingBuildings, shadowPolygons } from "../shadow";
import { sunAt } from "../sun";
import { argString, ENGINE_DIR, join, loadBuildings, loadSpots, parseArgs, parseHHMM, rel, writeJson } from "./lib";

function main() {
  const args = parseArgs();
  const date = argString(args, "date");
  const time = argString(args, "time");
  if (!date || !time) throw new Error("usage: --date YYYY-MM-DD --time HH:MM [--out file]");
  const minute = parseHHMM(time);
  const { buildings, demo: demoB } = loadBuildings();
  const { spots, demo: demoS } = loadSpots();
  const out =
    argString(args, "out") ??
    join(ENGINE_DIR, "out", `${demoB || demoS ? "demo-" : ""}shadows-${date}-${time.replace(":", "")}.geojson`);

  const sun = sunAt(date, minute);
  const merged = shadowPolygons(buildings, date, minute);
  const each = shadowPolygons(buildings, date, minute, { merge: false });
  const features: unknown[] = [];

  for (const f of merged.features) {
    features.push({ ...f, properties: { layer: "shadow (merged)", ...f.properties, fill: "#222222", "fill-opacity": 0.45, stroke: "#000000", "stroke-width": 1 } });
  }
  for (const f of each.features) {
    features.push({ ...f, properties: { layer: "shadow (per building)", ...f.properties, fill: "#000000", "fill-opacity": 0, stroke: "#ff6600", "stroke-width": 1 } });
  }
  for (const b of buildings) {
    features.push({
      type: "Feature",
      geometry: b.geometry,
      properties: { layer: "building", ...b.properties, fill: "#3366ff", "fill-opacity": 0.35, stroke: "#3366ff", "stroke-width": 1 },
    });
  }
  for (const s of spots) {
    const lit = isSunlit(s, buildings, date, minute);
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: {
        layer: "spot",
        spotId: s.spotId,
        name: s.name,
        sunlit: lit,
        shadedBy: shadingBuildings(s, buildings, date, minute).join(" ") || null,
        confidence: s.nearTrees ? "low" : s.confidence,
        "marker-color": lit ? "#ffcc00" : "#777777",
        "marker-symbol": lit ? "star" : "circle",
      },
    });
  }

  writeJson(out, { type: "FeatureCollection", features });
  console.log(
    `${date} ${time} IST: sun ${sun.altitudeDeg.toFixed(1)} deg high, bearing ${sun.bearingDeg.toFixed(0)} deg; ` +
      (merged.features.length ? `shadows point ${sun.shadowBearingDeg.toFixed(0)} deg, ${sun.shadowRatio.toFixed(2)} x height.` : "sun under 5 deg: no shadows drawn, everything counts as shade."),
  );
  console.log(`Wrote ${rel(out)}: ${features.length} features. Drag it onto https://geojson.io (satellite view).`);
}

main();
