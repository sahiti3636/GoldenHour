// The team's shared data and planner, as the app uses them.
//
//   data/graph.json, data/spots.geojson  Person 2's walking graph and benches (OpenStreetMap)
//   data/sunIntervals.json               Person 1's sunny minutes per bench and date
//   planner/                             Person 2's plan() and applyDelay()
//
// Nothing here changes those files. The app's sample start points are added to a copy
// of the graph, each joined to its nearest street node, the same way data/build.ts joins
// homes A, B and C.
import graphJson from '../../data/graph.json';
import spotsJson from '../../data/spots.geojson';
import sunJson from '../../data/sunIntervals.json';
import type { Graph, GraphEdge, GraphNode, Spot as SharedSpot, SunInterval } from '../../contract/types.ts';
import { buildIndex, pathTo, travelFrom, type GraphIndex, type Reach } from '../../planner/route.ts';
import { geo, local, type Point } from '../../simulation/solar.ts';

export type { SharedSpot, SunInterval };
export { planDetailed } from '../../planner/plan.ts';
export { applyDelay } from '../../planner/delay.ts';

/**
 * The backend's plan Lambda loads the same three files from S3 and puts them here before this module
 * runs, so a new sunIntervals.json needs no redeploy. In the browser this is unset and the copies
 * bundled at build time are used.
 */
const loaded = (globalThis as { GOLDENHOUR_DATA?: { graph?: unknown; spots?: unknown; sun?: unknown } }).GOLDENHOUR_DATA;
const baseGraph = (loaded?.graph ?? graphJson) as unknown as Graph;
export const sharedSpots = ((loaded?.spots ?? spotsJson) as unknown as { features: { properties: SharedSpot }[] }).features.map(
  (f) => f.properties,
);
const sunRecords = (loaded?.sun ?? sunJson) as unknown as SunInterval[];

const spotIndex = new Map(sharedSpots.map((s) => [s.spotId, s]));
/** The shared bench record for an OSM id, in either spelling ("osm:1" or "osm-1"). */
export function sharedSpot(osmId: string): SharedSpot {
  const s = spotIndex.get(osmId.replace(/^osm-/, 'osm:'));
  if (!s) throw new Error(`Bench ${osmId} is not in data/spots.geojson`);
  return s;
}

const sunIndex = new Map(sunRecords.map((r) => [r.spotId + '|' + r.date, r]));
/** Person 1's record for this bench and date, or undefined when the engine has not covered that date. */
export const engineSun = (spotId: string, date: string) => sunIndex.get(spotId + '|' + date);
/** Dates Person 1's file covers. */
export const engineDates = [...new Set(sunRecords.map((r) => r.date))].sort();

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;
function haversineM(lat1: number, lon1: number, lat2: number, lon2: number) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Graph node id for one of the app's start points. */
export const startNodeId = (place: string) => 'start:' + place;

/** A copy of the shared graph with the app's start points joined to their nearest street node. */
export function graphWithStarts(places: { name: string; p: Point }[]): Graph {
  const kinds = new Map(baseGraph.nodes.map((n) => [n.nodeId, n.kind]));
  // Street nodes: ends of mapped ways, not benches and not connectors.
  const street = new Set<string>();
  for (const e of baseGraph.edges) {
    if (e.wayId === 'connector') continue;
    for (const id of [e.from, e.to]) if (kinds.get(id) === 'junction' || kinds.get(id) === 'gate') street.add(id);
  }
  const candidates = baseGraph.nodes.filter((n) => street.has(n.nodeId)).sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1));
  const nodes: GraphNode[] = [...baseGraph.nodes];
  const edges: GraphEdge[] = [...baseGraph.edges];
  for (const { name, p } of places) {
    const [lon, lat] = geo(p);
    let best = candidates[0],
      bestD = Infinity;
    for (const n of candidates) {
      const d = haversineM(lat, lon, n.lat, n.lon);
      if (d < bestD - 1e-9) [best, bestD] = [n, d];
    }
    nodes.push({ nodeId: startNodeId(name), lon, lat, kind: 'home', label: name });
    edges.push({
      from: startNodeId(name),
      to: best.nodeId,
      lengthM: Math.round(bestD * 10) / 10,
      stairs: false,
      stepFree: 'yes',
      wayId: 'connector',
    });
  }
  return { ...baseGraph, nodes, edges };
}

/** Routing on a graph, with one search per start, pace and step-free need. */
export function router(graph: Graph) {
  const ix: GraphIndex = buildIndex(graph);
  const at = new Map(graph.nodes.map((n) => [n.nodeId, local([n.lon, n.lat])]));
  const cache = new Map<string, Map<string, Reach>>();
  const reach = (from: string, paceMPerMin: number, stepFree: boolean) => {
    const key = [from, paceMPerMin, stepFree].join('|');
    let r = cache.get(key);
    if (!r) cache.set(key, (r = travelFrom(ix, from, paceMPerMin, stepFree)));
    return r;
  };
  return {
    reach,
    /** The walk from a start to a node, or null when no allowed route exists. */
    walk(from: string, to: string, paceMPerMin: number, stepFree: boolean) {
      const r = reach(from, paceMPerMin, stepFree);
      const hit = r.get(to);
      if (!hit) return null;
      const nodes = pathTo(r, to)!;
      const path = nodes.map((id) => at.get(id)!);
      // Metres from the start to each node on the way, for working out where a walker is at a given minute.
      const along = nodes.map((id) => r.get(id)!.metres);
      return { metres: hit.metres, minutes: hit.minutes, path, nodes, along };
    },
  };
}
