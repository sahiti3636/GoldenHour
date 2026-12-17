/**
 * Convert a raw OpenStreetMap API download into data/raw/osm-buildings.geojson
 * (overpass-turbo style: id "way/123", properties "@id" + OSM tags), keeping only:
 *   - buildings inside the IIIT Bangalore campus (way/231559501), and
 *   - outside buildings whose shadow, assuming 20 m, reaches campus on 2026-12-19 07:30-17:00.
 * Also writes data/raw/osm-campus-boundary.geojson.
 *
 *   curl -A dhoop "https://api.openstreetmap.org/api/0.6/map.json?bbox=77.6572,12.8387,77.6692,12.8507" -o /tmp/map.json
 *   npx tsx scripts/osmToGeojson.ts /tmp/map.json ../data/raw/osm-buildings.geojson
 *
 * (Overpass was down on 2026-12-17, so the OSM main API map call was used.)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pointInPolygon, toLocal } from "../geo";
import { shadowPolygons } from "../shadow";
import polygonClipping from "polygon-clipping";

const [, , inPath, outPath] = process.argv;
const d = JSON.parse(readFileSync(inPath, "utf8"));
const nodes = new Map<number, [number, number]>();
const ways = new Map<number, any>();
for (const e of d.elements) {
  if (e.type === "node") nodes.set(e.id, [e.lon, e.lat]);
  if (e.type === "way") ways.set(e.id, e);
}
const wayCoords = (w: any) => w.nodes.map((n: number) => nodes.get(n)).filter(Boolean) as [number, number][];
const closed = (r: [number, number][]) => r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];

function joinRings(parts: [number, number][][]): { rings: [number, number][][]; ok: boolean } {
  const rings: [number, number][][] = [];
  const open = parts.filter((p) => { if (closed(p)) { rings.push(p); return false; } return true; }).map((p) => p.slice());
  let ok = true;
  while (open.length) {
    let cur = open.shift()!;
    let grown = true;
    while (!closed(cur) && grown) {
      grown = false;
      for (let i = 0; i < open.length; i++) {
        const p = open[i];
        const end = cur[cur.length - 1];
        const eq = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1];
        if (eq(end, p[0])) cur = cur.concat(p.slice(1));
        else if (eq(end, p[p.length - 1])) cur = cur.concat(p.slice().reverse().slice(1));
        else continue;
        open.splice(i, 1); grown = true; break;
      }
    }
    if (closed(cur)) rings.push(cur); else ok = false;
  }
  return { rings, ok };
}

const ringsLocal = (rings: [number, number][][]) => rings.map((r) => r.map(([lo, la]) => { const p = toLocal(lo, la); return [p.x, p.y] as [number, number]; }));

// campus polygon
const campusWay = ways.get(231559501);
const campusRing = wayCoords(campusWay);
const campusLocal = ringsLocal([campusRing]);
const problems: string[] = [];
const feats: any[] = [];
for (const e of d.elements) {
  const tags = e.tags ?? {};
  if (!("building" in tags) || (e.type !== "way" && e.type !== "relation")) continue;
  const id = `${e.type}/${e.id}`;
  let geometry: any = null;
  if (e.type === "way") {
    const r = wayCoords(e);
    if (!closed(r)) { problems.push(`${id}: way not closed or nodes missing`); continue; }
    geometry = { type: "Polygon", coordinates: [r] };
  } else {
    if (tags.type !== "multipolygon") { problems.push(`${id}: relation type=${tags.type}, skipped`); continue; }
    const outers: [number, number][][] = [], inners: [number, number][][] = [];
    let missing = false;
    for (const m of e.members) {
      if (m.type !== "way") continue;
      const w = ways.get(m.ref);
      if (!w) { missing = true; continue; }
      (m.role === "inner" ? inners : outers).push(wayCoords(w));
    }
    const o = joinRings(outers), i = joinRings(inners);
    if (missing || !o.ok || !i.ok || !o.rings.length) { problems.push(`${id}: incomplete multipolygon (member ways outside the download box?)`); continue; }
    // assign each inner ring to the outer ring that contains its first vertex
    const polys = o.rings.map((r) => [r]);
    for (const inner of i.rings) {
      const pt = toLocal(inner[0][0], inner[0][1]);
      const host = polys.find((p) => pointInPolygon(pt, ringsLocal([p[0]])));
      if (host) host.push(inner); else problems.push(`${id}: inner ring outside every outer ring`);
    }
    geometry = polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
  }
  feats.push({ type: "Feature", id, properties: { "@id": id, ...tags }, geometry });
}

// classify: campus (centroid-ish inside) vs neighbour that can shade campus
const out: any[] = [];
const campusPC = [campusLocal[0].concat([campusLocal[0][0]])] as any;
const times = Array.from({ length: 39 }, (_, k) => 450 + 15 * k); // 07:30 .. 17:00
let nCampus = 0, nNeighbour = 0, nDropped = 0;
for (const f of feats) {
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  const outer = ringsLocal([polys[0][0]])[0];
  const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length, cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;
  const inside = pointInPolygon([cx, cy], campusLocal) || outer.some((p) => pointInPolygon(p, campusLocal));
  if (inside) { f.properties.dhoopScope = "campus"; out.push(f); nCampus++; continue; }
  const probe = { ...f, properties: { buildingId: f.id, floors: 6, heightM: 20, heightSource: "osm" } };
  let reaches = false;
  for (const m of times) {
    const sh = shadowPolygons([probe as any], "2026-12-19", m, { merge: false });
    if (!sh.features.length) continue;
    const loc = sh.features[0].geometry.coordinates.map((poly: any) => ringsLocal(poly));
    if (polygonClipping.intersection(loc as any, campusPC).length) { reaches = true; break; }
  }
  if (reaches) { f.properties.dhoopScope = "neighbour"; out.push(f); nNeighbour++; } else nDropped++;
}
out.sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(outPath, JSON.stringify({
  type: "FeatureCollection",
  generator: "OpenStreetMap API 0.6 map download (2026-12-17), bbox 77.6572,12.8387,77.6692,12.8507; filtered to buildings inside the IIIT Bangalore campus (way/231559501) plus outside buildings whose shadow, assuming 20 m, reaches campus on 2026-12-19 07:30-17:00",
  copyright: "© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)",
  features: out,
}, null, 1) + "\n");
writeFileSync(outPath.replace(/osm-buildings\.geojson$/, "osm-campus-boundary.geojson"), JSON.stringify({
  type: "FeatureCollection", copyright: "© OpenStreetMap contributors, ODbL 1.0",
  features: [{ type: "Feature", id: "way/231559501", properties: { "@id": "way/231559501", ...campusWay.tags }, geometry: { type: "Polygon", coordinates: [campusRing] } }],
}, null, 1) + "\n");
const area = (r: number[][]) => Math.abs(r.reduce((s, p, i) => s + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2);
console.log({ allBuildings: feats.length, campus: nCampus, neighbour: nNeighbour, dropped: nDropped, campusAreaM2: Math.round(area(campusLocal[0])) });
if (problems.length) console.log("problems:\n " + problems.join("\n "));
const lv = out.filter((f) => f.properties["building:levels"]);
console.log("kept with building:levels:", lv.map((f) => `${f.id}=${f.properties["building:levels"]}${f.properties.name ? " (" + f.properties.name + ")" : ""}`).join(", "));
console.log("named:", out.filter((f) => f.properties.name).map((f) => `${f.id} ${f.properties.name} [${f.properties.dhoopScope}]`).join("\n  "));
