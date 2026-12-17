/**
 * Golden Hour data build (Person 2).
 *
 *   npm run build:data
 *
 * Reads  data/raw/hsr_sector3.osm   (OpenStreetMap XML, fetched once and cached)
 *        data/stepfree_overrides.csv (filled in by the team after walking routes)
 * Writes data/spots.geojson
 *        data/graph.json
 *        data/segments_to_check.csv
 *
 * The rules are in sections 7 and 3 of the team brief and in the README.
 * Before writing anything, the script re-checks the facts the brief lists for
 * the extract. If one is far off, or any bench cannot be reached from a home,
 * it prints why, writes nothing, and exits non-zero.
 *
 * No network access. Deterministic: same input files give byte-identical output.
 * Map data © OpenStreetMap contributors, available under the ODbL 1.0.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Graph, GraphEdge, GraphNode, Spot, StepFree } from "../contract/types.js";

// ---------------------------------------------------------------- settings

const DATA_DIR = dirname(fileURLToPath(import.meta.url));
const RAW_FILE = join(DATA_DIR, "raw", "hsr_sector3.osm");
const OVERRIDES_FILE = join(DATA_DIR, "stepfree_overrides.csv");
const OUT_SPOTS = join(DATA_DIR, "spots.geojson");
const OUT_GRAPH = join(DATA_DIR, "graph.json");
const OUT_SEGMENTS = join(DATA_DIR, "segments_to_check.csv");

/** Date the raw extract was fetched. Update this when data/raw is refreshed. */
const RAW_FETCHED = "2026-12-17";
const BBOX = { south: 12.906, west: 77.6375, north: 12.913, east: 77.6435 };
const SOURCE =
  `© OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright). ` +
  `Extract data/raw/hsr_sector3.osm, bbox S${BBOX.south} W${BBOX.west} N${BBOX.north} E${BBOX.east}, ` +
  `fetched ${RAW_FETCHED}, built by data/build.ts.`;

const PACE_M_PER_MIN = 55;
const ATTACH_WARN_M = 40;
/** A projection this close to an edge end reuses that node instead of splitting the edge. */
const SNAP_TO_END_M = 0.5;
/** A gate tag this close to a park outline counts as on the boundary. The outlines are coarse
 *  (Swabhiman Park has 11 corners), and its mapped gates sit up to 4.5 m off the outline. */
const GATE_BOUNDARY_M = 5;

const WALKABLE_HIGHWAYS = new Set([
  "residential", "living_street", "service", "unclassified", "tertiary", "secondary",
  "footway", "path", "pedestrian", "steps",
]);
/** Ways a home may snap to: streets, not park paths. */
const STREET_HIGHWAYS = new Set([
  "residential", "living_street", "service", "unclassified", "tertiary", "secondary",
]);
/** Ways a bench may attach to inside its park. Never steps. */
const PATH_HIGHWAYS = new Set(["footway", "path", "pedestrian", "living_street"]);

interface ParkDef { wayId: string; name: string; centre: { lat: number; lon: number }; expectBenches: number }
const PARKS: ParkDef[] = [
  { wayId: "741214123", name: "Swabhiman Park", centre: { lat: 12.911, lon: 77.6404 }, expectBenches: 67 },
  { wayId: "323642593", name: "Twin park 1", centre: { lat: 12.908, lon: 77.6405 }, expectBenches: 15 },
  { wayId: "323642594", name: "Twin park 2", centre: { lat: 12.9076, lon: 77.6405 }, expectBenches: 15 },
];
/** Twin Park hours are not in OSM: the brief says assume Swabhiman's and mark them unverified. */
const HOURS_FALLBACK_PARK = "Swabhiman Park";

interface HomeDef { id: string; lat: number; lon: number; street: string;
  expectStraightM: { swabhiman: number; twin: number } }
const HOMES: HomeDef[] = [
  { id: "A", lat: 12.91177, lon: 77.63981, street: "18th Cross Road", expectStraightM: { swabhiman: 115, twin: 450 } },
  { id: "B", lat: 12.90938, lon: 77.64081, street: "22nd A Cross Road", expectStraightM: { swabhiman: 180, twin: 180 } },
  { id: "C", lat: 12.90847, lon: 77.64117, street: "17th Main Road", expectStraightM: { swabhiman: 290, twin: 105 } },
];

// ---------------------------------------------------------------- OSM XML parsing

interface OsmNode { id: string; lat: number; lon: number; tags: Record<string, string> }
interface OsmWay { id: string; nds: string[]; tags: Record<string, string> }
interface OsmData { nodes: Map<string, OsmNode>; ways: OsmWay[]; wayById: Map<string, OsmWay>; relationCount: number }

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)="([^"]*)"/g)) out[m[1]] = decodeXml(m[2]);
  return out;
}

function tagsOf(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/<tag\s+k="([^"]*)"\s+v="([^"]*)"\s*\/>/g)) out[decodeXml(m[1])] = decodeXml(m[2]);
  return out;
}

/** Minimal parser for the regular XML the OSM API returns (node, way, relation; no nesting). */
function parseOsm(xml: string): OsmData {
  const nodes = new Map<string, OsmNode>();
  const ways: OsmWay[] = [];
  let relationCount = 0;
  const re = /<(node|way|relation)\s([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/g;
  for (const m of xml.matchAll(re)) {
    const a = attrs(m[2]);
    const body = m[4] ?? "";
    if (m[1] === "node") {
      nodes.set(a.id, { id: a.id, lat: Number(a.lat), lon: Number(a.lon), tags: tagsOf(body) });
    } else if (m[1] === "way") {
      const nds = [...body.matchAll(/<nd\s+ref="(\d+)"\s*\/>/g)].map((x) => x[1]);
      ways.push({ id: a.id, nds, tags: tagsOf(body) });
    } else {
      relationCount++;
    }
  }
  return { nodes, ways, wayById: new Map(ways.map((w) => [w.id, w])), relationCount };
}

// ---------------------------------------------------------------- geometry

const EARTH_R = 6371008.8; // mean Earth radius, metres

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round7 = (x: number) => Math.round(x * 1e7) / 1e7;

/** Flat metres around a reference latitude. Plenty accurate over a few hundred metres. */
function toXY(lat: number, lon: number, lat0: number): [number, number] {
  const k = (Math.PI / 180) * EARTH_R;
  return [lon * k * Math.cos(lat0 * Math.PI / 180), lat * k];
}

/** Even-odd point-in-polygon on a [lon, lat] ring. */
function pointInRing(lon: number, lat: number, ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Closest point on segment AB to P. Returns t in [0,1] and the distance in metres. */
function projectOnSegment(p: { lat: number; lon: number }, a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const lat0 = p.lat;
  const [px, py] = toXY(p.lat, p.lon, lat0);
  const [ax, ay] = toXY(a.lat, a.lon, lat0);
  const [bx, by] = toXY(b.lat, b.lon, lat0);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return {
    t,
    distM: Math.hypot(px - qx, py - qy),
    lat: a.lat + t * (b.lat - a.lat),
    lon: a.lon + t * (b.lon - a.lon),
  };
}

function distToRingM(p: { lat: number; lon: number }, ring: [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = { lon: ring[i][0], lat: ring[i][1] };
    const b = { lon: ring[i + 1][0], lat: ring[i + 1][1] };
    best = Math.min(best, projectOnSegment(p, a, b).distM);
  }
  return best;
}

function ringCentroid(ring: [number, number][]): { lat: number; lon: number } {
  const pts = ring.slice(0, -1);
  return {
    lon: pts.reduce((s, q) => s + q[0], 0) / pts.length,
    lat: pts.reduce((s, q) => s + q[1], 0) / pts.length,
  };
}

// ---------------------------------------------------------------- opening hours

/** Parses the simple forms seen here: "24/7" or "Mo-Su HH:MM-HH:MM[,HH:MM-HH:MM...]". */
function parseOpeningHours(s: string): { startMin: number; endMin: number }[] {
  const text = s.trim();
  if (text === "24/7") return [{ startMin: 0, endMin: 1440 }];
  const m = /^Mo-Su\s+(.+)$/.exec(text);
  if (!m) throw new Error(`opening_hours "${s}" is not in a form this script understands`);
  return m[1].split(",").map((part) => {
    const r = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(part.trim());
    if (!r) throw new Error(`opening_hours range "${part}" is not HH:MM-HH:MM`);
    const startMin = Number(r[1]) * 60 + Number(r[2]);
    const endMin = Number(r[3]) * 60 + Number(r[4]);
    if (!(endMin > startMin)) throw new Error(`opening_hours range "${part}" ends before it starts`);
    return { startMin, endMin };
  });
}

// ---------------------------------------------------------------- shortest paths (build-time only)

interface Adj { to: string; edge: number; lengthM: number }

function adjacency(nodes: GraphNode[], edges: GraphEdge[]): Map<string, Adj[]> {
  const adj = new Map<string, Adj[]>(nodes.map((n) => [n.nodeId, []]));
  edges.forEach((e, i) => {
    adj.get(e.from)!.push({ to: e.to, edge: i, lengthM: e.lengthM });
    adj.get(e.to)!.push({ to: e.from, edge: i, lengthM: e.lengthM });
  });
  return adj;
}

/** Plain Dijkstra over all edges (step-free ignored). The planner's own router is planner/route.ts. */
function shortestFrom(adj: Map<string, Adj[]>, source: string) {
  const dist = new Map<string, number>([[source, 0]]);
  const prevEdge = new Map<string, number>();
  const prevNode = new Map<string, string>();
  const heap: [number, string][] = [[0, source]];
  const less = (a: [number, string], b: [number, string]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const push = (x: [number, string]) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i], heap[p])) break;
      [heap[i], heap[p]] = [heap[p], heap[i]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < heap.length && less(heap[l], heap[s])) s = l;
        if (r < heap.length && less(heap[r], heap[s])) s = r;
        if (s === i) break;
        [heap[i], heap[s]] = [heap[s], heap[i]];
        i = s;
      }
    }
    return top;
  };
  const done = new Set<string>();
  while (heap.length) {
    const [d, u] = pop();
    if (done.has(u)) continue;
    done.add(u);
    for (const { to, edge, lengthM } of adj.get(u) ?? []) {
      const nd = d + lengthM;
      if (nd < (dist.get(to) ?? Infinity)) {
        dist.set(to, nd);
        prevEdge.set(to, edge);
        prevNode.set(to, u);
        push([nd, to]);
      }
    }
  }
  const pathEdges = (target: string): number[] => {
    const out: number[] = [];
    for (let v = target; v !== source; v = prevNode.get(v)!) out.push(prevEdge.get(v)!);
    return out.reverse();
  };
  return { dist, pathEdges };
}

function components(nodeIds: string[], edges: { from: string; to: string }[]): string[][] {
  const adj = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  for (const e of edges) {
    adj.get(e.from)!.push(e.to);
    adj.get(e.to)!.push(e.from);
  }
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const start of nodeIds) {
    if (seen.has(start)) continue;
    const comp: string[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const u = stack.pop()!;
      comp.push(u);
      for (const v of adj.get(u)!) if (!seen.has(v)) { seen.add(v); stack.push(v); }
    }
    out.push(comp);
  }
  // Largest first; ties by smallest node id so the choice is stable.
  return out.sort((a, b) => b.length - a.length || (a.slice().sort()[0] < b.slice().sort()[0] ? -1 : 1));
}

// ---------------------------------------------------------------- checks and logging

const failures: string[] = [];
const warnings: string[] = [];

function heading(s: string) { console.log(`\n== ${s}`); }

/** Compares a recomputed fact with the brief. Fails the build if it is outside the tolerance. */
function expectNear(label: string, actual: number, expected: number, tolerance: number) {
  const ok = Math.abs(actual - expected) <= tolerance;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${label}: ${actual} (brief: ${expected}, allowed ±${tolerance})`);
  if (!ok) failures.push(`${label}: got ${actual}, brief says ${expected} (±${tolerance})`);
}

function warn(s: string) { warnings.push(s); console.log(`  WARNING ${s}`); }

// ---------------------------------------------------------------- CSV helpers

function csvField(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

interface Override { wayId: string; stepFree: StepFree; note: string; line: number }

/** wayId,stepFree,note. Lines starting with # and blank lines are ignored. */
function readOverrides(): Override[] {
  if (!existsSync(OVERRIDES_FILE)) return [];
  const out: Override[] = [];
  readFileSync(OVERRIDES_FILE, "utf8").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const [wayId, stepFree, ...rest] = line.split(",");
    if (wayId.trim() === "wayId") return; // header
    const sf = (stepFree ?? "").trim();
    if (sf !== "yes" && sf !== "no" && sf !== "unchecked") {
      throw new Error(`${OVERRIDES_FILE}:${i + 1}: stepFree must be yes, no or unchecked, got "${sf}"`);
    }
    out.push({ wayId: wayId.trim().replace(/^osm:/, ""), stepFree: sf, note: rest.join(",").trim(), line: i + 1 });
  });
  return out;
}

// ---------------------------------------------------------------- build

function main() {
  if (!existsSync(RAW_FILE)) {
    console.error(`Missing ${RAW_FILE}. Fetch it once (see README) and re-run.`);
    process.exit(1);
  }
  const osm = parseOsm(readFileSync(RAW_FILE, "utf8"));
  console.log(`Read ${osm.nodes.size} nodes, ${osm.ways.length} ways, ${osm.relationCount} relations from data/raw/hsr_sector3.osm`);

  const inBox = (n: OsmNode) => n.lat >= BBOX.south && n.lat <= BBOX.north && n.lon >= BBOX.west && n.lon <= BBOX.east;

  // ---- parks
  heading("Parks");
  const parkRings = new Map<string, [number, number][]>();
  for (const p of PARKS) {
    const way = osm.wayById.get(p.wayId);
    if (!way) throw new Error(`Park way ${p.wayId} (${p.name}) is missing from the extract`);
    if (way.tags.name !== p.name) throw new Error(`Way ${p.wayId} is named "${way.tags.name}", expected "${p.name}"`);
    if (way.nds[0] !== way.nds[way.nds.length - 1]) throw new Error(`Park way ${p.wayId} is not closed`);
    const ring = way.nds.map((id) => { const n = osm.nodes.get(id)!; return [n.lon, n.lat] as [number, number]; });
    parkRings.set(p.name, ring);
    const c = ringCentroid(ring);
    const off = haversineM(c.lat, c.lon, p.centre.lat, p.centre.lon);
    console.log(`  ${p.name}: way ${p.wayId}, ${ring.length - 1} corners, centre ${c.lat.toFixed(5)}, ${c.lon.toFixed(5)} (${off.toFixed(0)} m from the brief's)`);
    expectNear(`${p.name} centre offset from brief, metres`, Math.round(off), 0, 40);
  }
  const swabhimanWay = osm.wayById.get(PARKS[0].wayId)!;
  const hoursRaw = swabhimanWay.tags.opening_hours;
  if (!hoursRaw) throw new Error("Swabhiman Park has no opening_hours tag");
  const openHours = new Map<string, { raw: string; intervals: { startMin: number; endMin: number }[]; source: string }>();
  for (const p of PARKS) {
    const own = osm.wayById.get(p.wayId)!.tags.opening_hours;
    if (own) openHours.set(p.name, { raw: own, intervals: parseOpeningHours(own), source: "osm" });
    else openHours.set(p.name, {
      raw: hoursRaw, intervals: parseOpeningHours(hoursRaw),
      source: `assumed, unverified: ${p.name} has no opening_hours in OSM, so ${HOURS_FALLBACK_PARK}'s hours are used`,
    });
    console.log(`  ${p.name} hours: ${openHours.get(p.name)!.raw} (${openHours.get(p.name)!.source})`);
  }
  const parkOf = (lon: number, lat: number): string | null => {
    for (const p of PARKS) if (pointInRing(lon, lat, parkRings.get(p.name)!)) return p.name;
    return null;
  };

  // ---- facts about the extract
  heading("Extract facts (recomputed, compared with the brief)");
  const benches = [...osm.nodes.values()].filter((n) => n.tags.amenity === "bench");
  const benchesInBox = benches.filter(inBox);
  const benchesInParks = benchesInBox.filter((b) => parkOf(b.lon, b.lat) !== null);
  expectNear("benches in the box", benchesInBox.length, 102, 5);
  expectNear("benches inside the three parks", benchesInParks.length, 97, 5);
  expectNear("benches elsewhere", benchesInBox.length - benchesInParks.length, 5, 3);
  const seatCounts = new Map<string, number>();
  for (const b of benchesInBox) seatCounts.set(b.tags.seats ?? "untagged", (seatCounts.get(b.tags.seats ?? "untagged") ?? 0) + 1);
  console.log(`  seats tags: ${[...seatCounts.entries()].sort().map(([k, v]) => `${k}=${v}`).join(", ")}`);
  expectNear("benches tagged seats=3", seatCounts.get("3") ?? 0, 60, 6);
  expectNear("benches with no seats tag", seatCounts.get("untagged") ?? 0, 35, 5);

  const walkable = osm.ways.filter((w) => {
    const h = w.tags.highway;
    return h !== undefined && WALKABLE_HIGHWAYS.has(h) && w.tags.access !== "private" && w.tags.foot !== "no";
  });
  const skipped = osm.ways.filter((w) => w.tags.highway && WALKABLE_HIGHWAYS.has(w.tags.highway) && !walkable.includes(w));
  console.log(`  walkable ways kept: ${walkable.length}; skipped for access=private or foot=no: ${skipped.length}` +
    (skipped.length ? ` (${skipped.map((w) => w.id).join(", ")})` : ""));
  const footOk = new Set(["yes", "designated", "permissive"]);
  const otherAccess = walkable.filter((w) => w.tags.access && w.tags.access !== "yes" && !footOk.has(w.tags.foot ?? ""));
  for (const w of otherAccess) {
    warn(`way ${w.id} (${w.tags.highway}${w.tags.name ? `, ${w.tags.name}` : ""}) has access=${w.tags.access}` +
      `${w.tags.foot ? `, foot=${w.tags.foot}` : ""}; kept, because the brief only excludes access=private and foot=no`);
  }

  const stepsWays = walkable.filter((w) => w.tags.highway === "steps");
  expectNear("highway=steps ways", stepsWays.length, 7, 2);
  for (const w of stepsWays) {
    const at = parkOf(osm.nodes.get(w.nds[0])!.lon, osm.nodes.get(w.nds[0])!.lat) ?? "outside the parks";
    console.log(`    steps way ${w.id}: ${at}${w.tags.step_count ? `, ${w.tags.step_count} steps` : ""}`);
  }

  const walkNodeIds = new Set<string>();
  for (const w of walkable) for (const id of w.nds) walkNodeIds.add(id);
  const kerbRaisedAll = [...osm.nodes.values()].filter((n) => n.tags.kerb === "raised");
  const kerbRaised = new Set(kerbRaisedAll.filter((n) => walkNodeIds.has(n.id)).map((n) => n.id));
  console.log(`  kerb=raised nodes: ${kerbRaisedAll.length} in the extract, ${kerbRaised.size} on walkable ways`);
  expectNear("kerb=raised nodes on walkable ways", kerbRaised.size, 15, 5);

  const buildings = osm.ways.filter((w) => w.tags.building);
  const withHeight = buildings.filter((w) => w.tags.height || w.tags["building:levels"]);
  expectNear("building outlines", buildings.length, 1317, 130);
  expectNear("buildings with a height or level count", withHeight.length, 13, 5);

  // ---- raw walkable network
  heading("Walkable network");
  const rawNodes: GraphNode[] = [];
  const nodeById = new Map<string, GraphNode>();
  const addNode = (n: GraphNode) => { nodeById.set(n.nodeId, n); rawNodes.push(n); };
  /** Internal per-edge info that is not part of the contract. */
  interface EdgeMeta { highway: string; osmWayId: string | null; connectorKey: string | null }
  let edges: GraphEdge[] = [];
  let edgeMeta: EdgeMeta[] = [];
  const wayHighway = new Map<string, string>();
  let selfLoops = 0;
  for (const w of walkable) {
    wayHighway.set(w.id, w.tags.highway);
    for (const id of w.nds) {
      if (nodeById.has(`osm:${id}`)) continue;
      const n = osm.nodes.get(id);
      if (!n) throw new Error(`way ${w.id} references node ${id}, which is missing from the extract`);
      addNode({ nodeId: `osm:${id}`, lon: n.lon, lat: n.lat, kind: "junction" });
    }
    for (let i = 0; i + 1 < w.nds.length; i++) {
      const a = osm.nodes.get(w.nds[i])!;
      const b = osm.nodes.get(w.nds[i + 1])!;
      if (a.id === b.id) { selfLoops++; continue; }
      const e: GraphEdge = {
        from: `osm:${a.id}`, to: `osm:${b.id}`,
        lengthM: round1(haversineM(a.lat, a.lon, b.lat, b.lon)),
        stairs: false, stepFree: "unchecked", wayId: w.id,
      };
      if (w.tags.name) e.name = w.tags.name;
      edges.push(e);
      edgeMeta.push({ highway: w.tags.highway, osmWayId: w.id, connectorKey: null });
    }
  }
  if (selfLoops) console.log(`  skipped ${selfLoops} zero-length self-loop pairs`);
  const totalKm = edges.reduce((s, e) => s + e.lengthM, 0) / 1000;
  const comps = components(rawNodes.map((n) => n.nodeId), edges);
  console.log(`  ${rawNodes.length} nodes, ${edges.length} edges, ${totalKm.toFixed(1)} km, ${comps.length} connected components: sizes ${comps.map((c) => c.length).join(", ")}`);
  expectNear("walkable network nodes", rawNodes.length, 548, 55);
  expectNear("walkable network length, km", Math.round(totalKm * 10) / 10, 26, 4);
  expectNear("connected components", comps.length, 3, 2);
  expectNear("largest component nodes", comps[0].length, 536, 55);

  // Keep only the largest component.
  const keep = new Set(comps[0]);
  for (const c of comps.slice(1)) {
    const ways = [...new Set(edges.filter((e) => keep.has(e.from) === false && c.includes(e.from)).map((e) => e.wayId))];
    const desc = ways.map((id) => { const w = osm.wayById.get(id)!; return `${id} (${w.tags.highway}${w.tags.name ? `, ${w.tags.name}` : ""})`; });
    console.log(`  dropped component of ${c.length} nodes: ways ${desc.join("; ")}`);
  }
  const keptEdgeIdx = edges.map((e, i) => (keep.has(e.from) ? i : -1)).filter((i) => i >= 0);
  edges = keptEdgeIdx.map((i) => edges[i]);
  edgeMeta = keptEdgeIdx.map((i) => edgeMeta[i]);
  let nodes: GraphNode[] = rawNodes.filter((n) => keep.has(n.nodeId));

  // ---- step-free per edge (rules 1 to 4; overrides come later)
  let kerbVsWheelchairYes = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const w = osm.wayById.get(e.wayId)!;
    const touchesKerb = kerbRaised.has(e.from.slice(4)) || kerbRaised.has(e.to.slice(4));
    if (w.tags.highway === "steps") { e.stairs = true; e.stepFree = "no"; continue; }
    if (w.tags.wheelchair === "no") { e.stepFree = "no"; continue; }
    if (touchesKerb) {
      // A raised kerb is a step. It wins over wheelchair=yes on the way: the safer reading.
      if (w.tags.wheelchair === "yes") kerbVsWheelchairYes++;
      e.stepFree = "no";
      continue;
    }
    if (w.tags.wheelchair === "yes") { e.stepFree = "yes"; continue; }
    e.stepFree = "unchecked";
  }
  if (kerbVsWheelchairYes) console.log(`  ${kerbVsWheelchairYes} edges on wheelchair=yes ways touch a raised kerb: set to "no"`);

  // ---- spots
  heading("Spots");
  const parkBenches = new Map<string, OsmNode[]>(PARKS.map((p) => [p.name, []]));
  for (const b of benchesInBox) {
    const park = parkOf(b.lon, b.lat);
    if (park) parkBenches.get(park)!.push(b);
  }
  const spots: Spot[] = [];
  const spotHoursSource = new Map<string, { raw: string; source: string }>();
  for (const p of PARKS) {
    const list = parkBenches.get(p.name)!.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    const hours = openHours.get(p.name)!;
    list.forEach((b, i) => {
      const seatsTag = b.tags.seats;
      const seats = seatsTag !== undefined && /^\d+$/.test(seatsTag) ? Number(seatsTag) : null;
      if (seatsTag !== undefined && seats === null) warn(`bench ${b.id} has an unreadable seats tag "${seatsTag}"; treated as unknown`);
      const spot: Spot = {
        spotId: `osm:${b.id}`, name: `${p.name} bench ${i + 1}`, park: p.name,
        lon: b.lon, lat: b.lat, kind: "bench", seats,
        nearTrees: null, confidence: "low",
        openIntervals: hours.intervals.map((x) => ({ ...x })),
        nodeId: `osm:${b.id}`,
      };
      spots.push(spot);
      spotHoursSource.set(spot.spotId, { raw: hours.raw, source: hours.source });
    });
    expectNear(`spots in ${p.name}`, list.length, p.expectBenches, Math.max(2, Math.round(p.expectBenches * 0.1)));
  }

  // ---- attach spots to the graph
  heading("Attaching spots to paths");
  let splitCount = 0;
  let reuseCount = 0;
  const attachDists: number[] = [];
  for (const s of spots) {
    if (nodeById.has(s.nodeId) && keep.has(s.nodeId)) {
      throw new Error(`bench ${s.spotId} is itself a node on a walkable way; this script expects free-standing benches`);
    }
    const ring = parkRings.get(s.park)!;
    const insidePark = (e: GraphEdge) => {
      const a = nodeById.get(e.from)!;
      const b = nodeById.get(e.to)!;
      return pointInRing((a.lon + b.lon) / 2, (a.lat + b.lat) / 2, ring);
    };
    let candidates = edges.map((_, i) => i).filter((i) => PATH_HIGHWAYS.has(edgeMeta[i].highway) && edgeMeta[i].osmWayId !== null && insidePark(edges[i]));
    if (candidates.length === 0) {
      warn(`${s.park} has no path inside it; ${s.name} attaches to the nearest non-steps walkable edge instead`);
      candidates = edges.map((_, i) => i).filter((i) => edgeMeta[i].highway !== "steps" && edgeMeta[i].osmWayId !== null);
    }
    let best: { i: number; proj: ReturnType<typeof projectOnSegment> } | null = null;
    for (const i of candidates) {
      const proj = projectOnSegment(s, nodeById.get(edges[i].from)!, nodeById.get(edges[i].to)!);
      // Ties broken by edge order, which is fixed by the input file.
      if (!best || proj.distM < best.proj.distM - 1e-9) best = { i, proj };
    }
    if (!best) throw new Error(`no edge to attach ${s.name} to`);
    const e = edges[best.i];
    const a = nodeById.get(e.from)!;
    const b = nodeById.get(e.to)!;
    let attachId: string;
    if (haversineM(best.proj.lat, best.proj.lon, a.lat, a.lon) <= SNAP_TO_END_M) { attachId = a.nodeId; reuseCount++; }
    else if (haversineM(best.proj.lat, best.proj.lon, b.lat, b.lon) <= SNAP_TO_END_M) { attachId = b.nodeId; reuseCount++; }
    else {
      attachId = `attach:${s.spotId}`;
      const p: GraphNode = { nodeId: attachId, lon: round7(best.proj.lon), lat: round7(best.proj.lat), kind: "junction" };
      nodeById.set(attachId, p);
      nodes.push(p);
      const half = (from: GraphNode, to: GraphNode): GraphEdge => {
        const h: GraphEdge = { ...e, from: from.nodeId, to: to.nodeId, lengthM: round1(haversineM(from.lat, from.lon, to.lat, to.lon)) };
        return h;
      };
      const meta = edgeMeta[best.i];
      edges.splice(best.i, 1, half(a, p), half(p, b));
      edgeMeta.splice(best.i, 1, { ...meta }, { ...meta });
      splitCount++;
    }
    const attach = nodeById.get(attachId)!;
    const spotNode: GraphNode = { nodeId: s.nodeId, lon: s.lon, lat: s.lat, kind: "spot", label: s.name };
    nodeById.set(spotNode.nodeId, spotNode);
    nodes.push(spotNode);
    const dist = haversineM(s.lat, s.lon, attach.lat, attach.lon);
    attachDists.push(dist);
    if (dist > ATTACH_WARN_M) warn(`${s.name} (${s.spotId}) is ${dist.toFixed(1)} m from the nearest path; attached anyway`);
    edges.push({ from: s.nodeId, to: attachId, lengthM: round1(dist), stairs: false, stepFree: "unchecked", wayId: "connector" });
    edgeMeta.push({ highway: "connector", osmWayId: null, connectorKey: `connector:${s.spotId}` });
  }
  attachDists.sort((x, y) => x - y);
  console.log(`  ${spots.length} spots attached: ${splitCount} edges split, ${reuseCount} reused an existing node. ` +
    `Connector length median ${attachDists[Math.floor(attachDists.length / 2)].toFixed(1)} m, max ${attachDists[attachDists.length - 1].toFixed(1)} m`);

  // ---- gates
  heading("Gates");
  const gateCount = new Map<string, { gate: number; entrance: number; inGraph: number }>(PARKS.map((p) => [p.name, { gate: 0, entrance: 0, inGraph: 0 }]));
  for (const n of osm.nodes.values()) {
    const isGate = n.tags.barrier === "gate";
    const isEntrance = n.tags.entrance !== undefined;
    if (!isGate && !isEntrance) continue;
    const park = PARKS.find((p) => distToRingM(n, parkRings.get(p.name)!) <= GATE_BOUNDARY_M);
    if (!park) continue;
    const c = gateCount.get(park.name)!;
    if (isGate) c.gate++;
    if (isEntrance) c.entrance++;
    const g = nodeById.get(`osm:${n.id}`);
    if (g && keep.has(g.nodeId)) {
      g.kind = "gate";
      g.label = `${park.name} ${isEntrance && n.tags.entrance === "main" ? "main entrance" : "gate"}`;
      c.inGraph++;
    }
  }
  for (const n of osm.nodes.values()) {
    const acc = n.tags.access;
    if ((acc === "no" || acc === "private") && n.tags.barrier && keep.has(`osm:${n.id}`)) {
      warn(`barrier node osm:${n.id} (${n.tags.barrier}) on the walkable graph is tagged access=${acc}; ` +
        `routes may pass through it. The brief has no rule for this, so it is left open: check on site`);
    }
  }
  for (const p of PARKS) {
    const c = gateCount.get(p.name)!;
    console.log(`  ${p.name}: ${c.gate} barrier=gate, ${c.entrance} entrance=*, ${c.inGraph} of them on the walkable graph`);
  }
  expectNear("Swabhiman Park barrier=gate", gateCount.get("Swabhiman Park")!.gate, 4, 1);
  expectNear("Swabhiman Park entrance=*", gateCount.get("Swabhiman Park")!.entrance, 1, 1);
  expectNear("Twin park 2 barrier=gate", gateCount.get("Twin park 2")!.gate, 2, 1);
  expectNear("Twin park 1 gates and entrances", gateCount.get("Twin park 1")!.gate + gateCount.get("Twin park 1")!.entrance, 0, 1);

  // ---- homes
  heading("Homes");
  const streetNodes = new Map<string, string[]>(); // node id -> names of street ways through it
  for (const w of walkable) {
    if (!STREET_HIGHWAYS.has(w.tags.highway)) continue;
    for (const id of w.nds) {
      if (!keep.has(`osm:${id}`)) continue;
      const list = streetNodes.get(id) ?? [];
      if (w.tags.name && !list.includes(w.tags.name)) list.push(w.tags.name);
      streetNodes.set(id, list);
    }
  }
  const homeIds: string[] = [];
  for (const h of HOMES) {
    let bestId = "";
    let bestD = Infinity;
    for (const id of [...streetNodes.keys()].sort()) {
      const n = osm.nodes.get(id)!;
      const d = haversineM(h.lat, h.lon, n.lat, n.lon);
      if (d < bestD - 1e-9) { bestD = d; bestId = id; }
    }
    const names = streetNodes.get(bestId)!.slice().sort();
    const homeId = `home:${h.id}`;
    homeIds.push(homeId);
    const label = `Home ${h.id}, ${h.street}`;
    const node: GraphNode = { nodeId: homeId, lon: h.lon, lat: h.lat, kind: "home", label };
    nodeById.set(homeId, node);
    nodes.push(node);
    edges.push({ from: homeId, to: `osm:${bestId}`, lengthM: round1(bestD), stairs: false, stepFree: "yes", wayId: "connector" });
    edgeMeta.push({ highway: "connector", osmWayId: null, connectorKey: `connector:${homeId}` });
    console.log(`  ${label}: snapped to street node osm:${bestId}, ${bestD.toFixed(1)} m away, on ${names.join(" / ") || "an unnamed street"}`);
    if (!names.some((nm) => nm.toLowerCase().includes(h.street.toLowerCase().split(" ")[0]))) {
      warn(`home ${h.id} snapped to ${names.join(" / ") || "an unnamed street"}, not ${h.street}`);
    }
    const toSwab = haversineM(h.lat, h.lon, PARKS[0].centre.lat, PARKS[0].centre.lon);
    const twinCentre = { lat: (PARKS[1].centre.lat + PARKS[2].centre.lat) / 2, lon: PARKS[1].centre.lon };
    const toTwin = haversineM(h.lat, h.lon, twinCentre.lat, twinCentre.lon);
    expectNear(`home ${h.id} straight line to Swabhiman centre, m`, Math.round(toSwab), h.expectStraightM.swabhiman, 60);
    expectNear(`home ${h.id} straight line to Twin Park centre, m`, Math.round(toTwin), h.expectStraightM.twin, 60);
  }

  // ---- overrides
  heading("Step-free overrides");
  const overrides = readOverrides();
  const byWay = new Map<string, number[]>();
  edges.forEach((e, i) => {
    const key = edgeMeta[i].connectorKey ?? e.wayId;
    byWay.set(key, [...(byWay.get(key) ?? []), i]);
  });
  for (const o of overrides) {
    const idx = byWay.get(o.wayId);
    if (!idx) {
      failures.push(`stepfree_overrides.csv line ${o.line}: way "${o.wayId}" is not in the graph (typo?)`);
      continue;
    }
    for (const i of idx) {
      if (edges[i].stairs && o.stepFree === "yes") warn(`override marks steps way ${o.wayId} as step-free yes (line ${o.line})`);
      edges[i].stepFree = o.stepFree;
    }
    console.log(`  ${o.wayId} -> ${o.stepFree} on ${idx.length} edges${o.note ? ` (${o.note})` : ""}`);
  }
  if (!overrides.length) console.log("  none yet");

  // ---- final graph checks
  heading("Final graph");
  const finalComps = components(nodes.map((n) => n.nodeId), edges);
  const counts = { yes: 0, no: 0, unchecked: 0 } as Record<StepFree, number>;
  for (const e of edges) counts[e.stepFree]++;
  console.log(`  ${nodes.length} nodes, ${edges.length} edges, ${finalComps.length} connected component(s)`);
  console.log(`  edges by stepFree: yes ${counts.yes}, no ${counts.no}, unchecked ${counts.unchecked}; stairs ${edges.filter((e) => e.stairs).length}`);
  const kinds = new Map<string, number>();
  for (const n of nodes) kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1);
  console.log(`  nodes by kind: ${[...kinds.entries()].sort().map(([k, v]) => `${k} ${v}`).join(", ")}`);
  if (finalComps.length !== 1) failures.push(`final graph has ${finalComps.length} components, expected 1`);
  const main = new Set(finalComps[0]);
  for (const s of spots) if (!main.has(s.nodeId)) failures.push(`${s.name} is not in the main component`);
  for (const h of homeIds) if (!main.has(h)) failures.push(`${h} is not in the main component`);
  console.log(`  every spot and home in the single component: ${spots.every((s) => main.has(s.nodeId)) && homeIds.every((h) => main.has(h)) ? "yes" : "NO"}`);

  // ---- reachability and walking minutes from each home
  heading(`Walking from each home (step-free not required, ${PACE_M_PER_MIN} m/min)`);
  const adj = adjacency(nodes, edges);
  const routeEdgeSet = new Set<number>();
  for (const h of homeIds) {
    const sp = shortestFrom(adj, h);
    const unreachable = spots.filter((s) => !sp.dist.has(s.nodeId));
    if (unreachable.length) failures.push(`${h}: ${unreachable.length} spots unreachable (${unreachable.slice(0, 5).map((s) => s.name).join(", ")}...)`);
    const parts: string[] = [];
    for (const p of PARKS) {
      const inPark = spots.filter((s) => s.park === p.name && sp.dist.has(s.nodeId));
      inPark.sort((x, y) => sp.dist.get(x.nodeId)! - sp.dist.get(y.nodeId)! || (x.spotId < y.spotId ? -1 : 1));
      const near = inPark[0];
      if (!near) { parts.push(`${p.name}: unreachable`); continue; }
      const m = sp.dist.get(near.nodeId)!;
      parts.push(`${p.name} ${m.toFixed(0)} m = ${Math.ceil(m / PACE_M_PER_MIN)} min (${near.name})`);
      for (const ei of sp.pathEdges(near.nodeId)) routeEdgeSet.add(ei);
    }
    const all = spots.map((s) => sp.dist.get(s.nodeId) ?? Infinity);
    console.log(`  ${nodeById.get(h)!.label}`);
    for (const line of parts) console.log(`    ${line}`);
    console.log(`    all ${spots.length} spots: ${Math.ceil(Math.min(...all) / PACE_M_PER_MIN)} to ${Math.ceil(Math.max(...all) / PACE_M_PER_MIN)} min`);
  }

  // Informational: how far a step-free walker gets with today's data.
  const sfAdj = adjacency(nodes, edges.filter((e) => e.stepFree === "yes"));
  for (const h of homeIds) {
    const sp = shortestFrom(sfAdj, h);
    const n = spots.filter((s) => sp.dist.has(s.nodeId)).length;
    console.log(`  ${h} with a step-free need: ${n} of ${spots.length} spots reachable on "yes" edges only`);
  }

  // ---- segments to check
  const segRows = new Map<string, { name: string; highway: string; lengthM: number; values: Set<StepFree> }>();
  for (const i of [...routeEdgeSet].sort((x, y) => x - y)) {
    const e = edges[i];
    const meta = edgeMeta[i];
    if (meta.connectorKey?.startsWith("connector:home:")) continue; // fixed "yes" by rule; nothing to walk
    const key = meta.connectorKey ?? e.wayId;
    const name = meta.connectorKey ? `connector to ${nodeById.get(e.from)!.label ?? e.from}` : e.name ?? "";
    const row = segRows.get(key) ?? { name, highway: meta.highway, lengthM: 0, values: new Set<StepFree>() };
    row.lengthM += e.lengthM;
    row.values.add(e.stepFree);
    segRows.set(key, row);
  }
  const segLines = ["wayId,name,highway,lengthM,currentStepFree"];
  // OSM ways in numeric id order, then bench connectors in text order.
  const segOrder = ([a]: [string, unknown], [b]: [string, unknown]) => {
    const an = /^\d+$/.test(a);
    const bn = /^\d+$/.test(b);
    if (an && bn) return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0;
    if (an !== bn) return an ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  };
  for (const [key, r] of [...segRows.entries()].sort(segOrder)) {
    const order: StepFree[] = ["no", "unchecked", "yes"];
    const sf = order.filter((v) => r.values.has(v)).join("+");
    segLines.push([key, r.name, r.highway, round1(r.lengthM).toFixed(1), sf].map(csvField).join(","));
  }
  console.log(`\n  segments_to_check.csv: ${segRows.size} distinct ways on the ${homeIds.length * PARKS.length} home-to-park routes`);

  // ---- verdict
  heading("Result");
  if (warnings.length) console.log(`  ${warnings.length} warning(s), listed above`);
  if (failures.length) {
    console.error(`  BUILD FAILED, nothing written:`);
    for (const f of failures) console.error(`   - ${f}`);
    process.exit(1);
  }

  // ---- write outputs
  const graph: Graph = { source: SOURCE, nodes, edges };
  const graphText =
    `{\n  "source": ${JSON.stringify(graph.source)},\n` +
    `  "nodes": [\n${graph.nodes.map((n) => `    ${JSON.stringify(n)}`).join(",\n")}\n  ],\n` +
    `  "edges": [\n${graph.edges.map((e) => `    ${JSON.stringify(e)}`).join(",\n")}\n  ]\n}\n`;
  writeFileSync(OUT_GRAPH, graphText);

  const features = spots.map((s) => ({
    type: "Feature",
    id: s.spotId,
    geometry: { type: "Point", coordinates: [s.lon, s.lat] },
    properties: { ...s, openingHours: spotHoursSource.get(s.spotId)!.raw, openingHoursSource: spotHoursSource.get(s.spotId)!.source },
  }));
  const spotsText =
    `{\n  "type": "FeatureCollection",\n  "source": ${JSON.stringify(SOURCE)},\n  "features": [\n` +
    features.map((f) => `    ${JSON.stringify(f)}`).join(",\n") + `\n  ]\n}\n`;
  writeFileSync(OUT_SPOTS, spotsText);
  writeFileSync(OUT_SEGMENTS, segLines.join("\n") + "\n");
  console.log(`  wrote data/graph.json, data/spots.geojson, data/segments_to_check.csv`);
}

main();
