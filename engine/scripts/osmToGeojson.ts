/**
 * Build data/raw/osm-buildings.geojson (overpass-turbo style: id "way/123",
 * properties "@id" + OSM tags) from Person 2's OSM extract, keeping only the
 * buildings that can shade a bench:
 *
 *   a building is kept if, assumed --probe-height metres tall, its shadow covers at least
 *   one spot at some minute between 07:00 and 17:40 (every 10 min) on --date (default
 *   2026-12-19) while that spot's park is open (the contract Spot's openIntervals).
 *
 *   npm run engine:osm                      (reads data/raw/hsr_sector3.osm + data/spots.geojson)
 *   npm run engine:osm -- --in other.osm --probe-height 30
 *
 * Accepts OSM XML (.osm, as fetched from api/0.6/map) or the same as JSON (map.json).
 * Each kept building gets two extra properties to plan the floor-count walk:
 *   goldenHourSpotsShaded  = how many benches it can shade (at the probe height)
 *   goldenHourShadeMinutes = sum over benches of minutes it shades them (10-min samples x 10)
 * Map data (c) OpenStreetMap contributors, ODbL 1.0.
 */
import { readFileSync } from "node:fs";
import { shadingBuildings } from "../shadow";
import type { Building, Position } from "../types";
import { argString, DATA_DIR, join, loadSpots, parseArgs, rel, writeJson, type SiteSpot } from "./lib";

interface OsmEl {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  members?: { type: string; ref: number; role: string }[];
  tags?: Record<string, string>;
}

const unescapeXml = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Minimal OSM XML reader: nodes, ways (nd refs), relations (members) and their tags. */
export function parseOsmXml(xml: string): OsmEl[] {
  const out: OsmEl[] = [];
  const attr = (s: string, k: string) => {
    const m = new RegExp(`\\s${k}="([^"]*)"`).exec(s);
    return m ? unescapeXml(m[1]) : undefined;
  };
  const re = /<(node|way|relation)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const [, type, attrs, , body = ""] = m;
    const el: OsmEl = { type: type as OsmEl["type"], id: Number(attr(attrs, "id")) };
    if (type === "node") {
      el.lat = Number(attr(attrs, "lat"));
      el.lon = Number(attr(attrs, "lon"));
    }
    const tags: Record<string, string> = {};
    for (const t of body.matchAll(/<tag\b([^>]*)\/>/g)) tags[attr(t[1], "k")!] = attr(t[1], "v") ?? "";
    if (Object.keys(tags).length) el.tags = tags;
    if (type === "way") el.nodes = [...body.matchAll(/<nd\b[^>]*\sref="(\d+)"/g)].map((x) => Number(x[1]));
    if (type === "relation") {
      el.members = [...body.matchAll(/<member\b([^>]*)\/>/g)].map((x) => ({
        type: attr(x[1], "type")!,
        ref: Number(attr(x[1], "ref")),
        role: attr(x[1], "role") ?? "",
      }));
    }
    out.push(el);
  }
  return out;
}

type Ring = Position[];
const closed = (r: Ring) => r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];

/** Join open way segments into closed rings. ok=false if a ring can't be closed. */
function joinRings(parts: Ring[]): { rings: Ring[]; ok: boolean } {
  const rings: Ring[] = [];
  const open = parts.filter((p) => (closed(p) ? (rings.push(p), false) : true)).map((p) => p.slice());
  let ok = true;
  const eq = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];
  while (open.length) {
    let cur = open.shift()!;
    let grown = true;
    while (!closed(cur) && grown) {
      grown = false;
      for (let i = 0; i < open.length; i++) {
        const p = open[i];
        const end = cur[cur.length - 1];
        if (eq(end, p[0])) cur = cur.concat(p.slice(1));
        else if (eq(end, p[p.length - 1])) cur = cur.concat(p.slice().reverse().slice(1));
        else continue;
        open.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (closed(cur)) rings.push(cur);
    else ok = false;
  }
  return { rings, ok };
}

function inRing(pt: Position, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < xj + ((pt[1] - yj) * (xi - xj)) / (yi - yj)) inside = !inside;
  }
  return inside;
}

interface RawBuilding {
  type: "Feature";
  id: string;
  properties: Record<string, unknown>;
  geometry: { type: "Polygon"; coordinates: Ring[] } | { type: "MultiPolygon"; coordinates: Ring[][] };
}

/** All building ways and multipolygon relations as GeoJSON features. */
export function osmBuildings(els: OsmEl[]): { features: RawBuilding[]; problems: string[] } {
  const nodes = new Map<number, Position>();
  const ways = new Map<number, OsmEl>();
  for (const e of els) {
    if (e.type === "node") nodes.set(e.id, [e.lon!, e.lat!]);
    if (e.type === "way") ways.set(e.id, e);
  }
  const coords = (w: OsmEl) => (w.nodes ?? []).map((n) => nodes.get(n)).filter((p): p is Position => !!p);
  const problems: string[] = [];
  const features: RawBuilding[] = [];
  for (const e of els) {
    const tags = e.tags ?? {};
    if (!("building" in tags) || e.type === "node") continue;
    const id = `${e.type}/${e.id}`;
    if (e.type === "way") {
      const r = coords(e);
      if (r.length !== (e.nodes ?? []).length || !closed(r)) {
        problems.push(`${id}: way not closed or nodes outside the extract`);
        continue;
      }
      features.push({ type: "Feature", id, properties: { "@id": id, ...tags }, geometry: { type: "Polygon", coordinates: [r] } });
      continue;
    }
    if (tags.type !== "multipolygon") {
      problems.push(`${id}: relation type=${tags.type}, skipped`);
      continue;
    }
    const outers: Ring[] = [];
    const inners: Ring[] = [];
    let missing = false;
    for (const m of e.members ?? []) {
      if (m.type !== "way") continue;
      const w = ways.get(m.ref);
      if (!w) {
        missing = true;
        continue;
      }
      (m.role === "inner" ? inners : outers).push(coords(w));
    }
    const o = joinRings(outers);
    const i = joinRings(inners);
    if (missing || !o.ok || !i.ok || !o.rings.length) {
      problems.push(`${id}: incomplete multipolygon (member ways outside the extract?)`);
      continue;
    }
    const polys: Ring[][] = o.rings.map((r) => [r]);
    for (const inner of i.rings) {
      const host = polys.find((p) => inRing(inner[0], p[0]));
      if (host) host.push(inner);
      else problems.push(`${id}: inner ring outside every outer ring`);
    }
    features.push({
      type: "Feature",
      id,
      properties: { "@id": id, ...tags },
      geometry: polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys },
    });
  }
  return { features, problems };
}

/** Spots from the contract carry openIntervals (park hours); none means always open. */
function isOpen(s: SiteSpot, minute: number): boolean {
  const oi = s.openIntervals;
  return !oi || oi.some((r) => minute >= r.startMin && minute < r.endMin);
}

function main() {
  const args = parseArgs();
  const inPath = argString(args, "in") ?? join(DATA_DIR, "raw", "hsr_sector3.osm");
  const outPath = argString(args, "out") ?? join(DATA_DIR, "raw", "osm-buildings.geojson");
  const probe = Number(argString(args, "probe-height") ?? 25);
  const date = argString(args, "date") ?? "2026-12-19";

  const text = readFileSync(inPath, "utf8");
  const els: OsmEl[] = text.trimStart().startsWith("<") ? parseOsmXml(text) : JSON.parse(text).elements;
  const { features, problems } = osmBuildings(els);
  const { spots, demo, source } = loadSpots();
  if (demo) throw new Error("needs the real data/spots.geojson to decide which buildings matter");

  // Probe every building at the same generous height, sample the day, count shaded spot-minutes.
  const probeBuildings: Building[] = features.map((f) => ({
    type: "Feature",
    geometry: f.geometry,
    properties: { buildingId: f.id, floors: null, heightM: probe, heightSource: "osm" },
  }));
  const spotsShaded = new Map<string, Set<string>>();
  const minutes = new Map<string, number>();
  for (let m = 420; m <= 1060; m += 10) {
    for (const s of spots) {
      if (!isOpen(s, m)) continue; // nobody sits there while the park is closed
      for (const id of shadingBuildings(s, probeBuildings, date, m)) {
        if (!spotsShaded.has(id)) spotsShaded.set(id, new Set());
        spotsShaded.get(id)!.add(s.spotId);
        minutes.set(id, (minutes.get(id) ?? 0) + 10);
      }
    }
  }
  const kept = features
    .filter((f) => spotsShaded.has(f.id))
    .map((f) => ({ ...f, properties: { ...f.properties, goldenHourSpotsShaded: spotsShaded.get(f.id)!.size, goldenHourShadeMinutes: minutes.get(f.id) } }))
    .sort((a, b) => a.id.localeCompare(b.id));

  writeJson(outPath, {
    type: "FeatureCollection",
    source:
      `© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright). Buildings from ${rel(inPath)} ` +
      `that can shade at least one of the ${spots.length} spots in ${source} while its park is open, if ${probe} m tall, on ${date} 07:00-17:40. Built by engine/scripts/osmToGeojson.ts.`,
    features: kept,
  });
  const withLevels = kept.filter((f) => {
    const t = f.properties as Record<string, unknown>;
    return t["building:levels"] || t.height;
  });
  console.log(`Input:  ${rel(inPath)}: ${features.length} building outlines`);
  console.log(`Spots:  ${source} (${spots.length})`);
  console.log(`Kept:   ${kept.length} buildings whose shadow can reach a spot at ${probe} m (${withLevels.length} have a height or level count in OSM)`);
  console.log(`Output: ${rel(outPath)}`);
  if (problems.length) console.log(`\nSkipped:\n  ${problems.join("\n  ")}`);
}

main();
