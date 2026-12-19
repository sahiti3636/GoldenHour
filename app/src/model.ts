// Planning engine. No DOM here.
// Group plans come from the team planner (planner/plan.ts and planner/delay.ts) on the shared walking
// graph, with bench sun times from Person 1's engine (data/sunIntervals.json). For a date that file does
// not cover, bench sun times fall back to the simulation's own solar code. Solo rounds, the run loop and
// sun along a route still use the simulation's map and solar code.
import { benches, buildings, land, roads, segDist, width } from '../../simulation/district.ts';
import { route } from '../../simulation/promenade/path.ts';
import { daylight, intervalsForSpot, local, shadowTest, sunAt, type Point } from '../../simulation/solar.ts';
import type { Plan as PlannerPlan, PlanRequest } from '../../contract/types.ts';
import { compareOptions, evaluateOptions, friendReaches, setOffMin, type Option } from '../../planner/plan.ts';
import { delayRoom } from '../../planner/slack.ts';
import {
  applyDelay,
  engineSun,
  graphWithStarts,
  planDetailed,
  router,
  sharedSpot,
  startNodeId,
  type SharedSpot,
  type SunInterval,
} from './shared.ts';

export { daylight, sunAt };
/** Tells whether building shade leaves a point in direct sun. */
export const sunTest = (p: Point) => shadowTest(p, buildings);
export type { Point };
export type Interval = { startMin: number; endMin: number };
export type Pace = 'Leisure' | 'Normal' | 'Brisk';
export type Mode = 'break' | 'destination' | 'run';

export type Friend = {
  id: string;
  name: string;
  place: string;
  from: number;
  until: number;
  pace: Pace;
  stepFree: boolean;
  /** The longest walk this friend is comfortable with, each way, in minutes. None: no limit. */
  maxWalk?: number | null;
};
export type Delay = { id: string; min: number };
/**
 * Fair walking for every group plan: the planner passes over a bench where anyone would walk more than
 * this many minutes further, there and back, than at their own nearest bench that fits.
 */
export const FAIR_MARGIN_MIN = 10;
/** Choices for a friend's comfortable walk, each way. */
export const WALK_LIMITS = [5, 10, 15, 20];
export type Report = { spotId: string; date: string; minute: number };

export type Spot = {
  id: string;
  /** The shared bench id, "osm:<nodeId>", as in data/spots.geojson and data/sunIntervals.json. */
  spotId: string;
  name: string;
  /** How the name reads mid-sentence: "the courtyard". */
  the: string;
  note: string;
  image: string;
  p: Point;
  seats: number | null;
  bench: string;
  treesNearby: boolean;
  lowTraffic: boolean;
};

// Names describe the location. Positions and seat counts come from OpenStreetMap.
const featured: [bench: number, id: string, name: string, the: string, note: string][] = [
  [42, 'lakeside', 'Lakeside Bench', 'the lakeside bench', 'Open seating by the west pond'],
  [4, 'courtyard', 'Courtyard', 'the courtyard', 'Bench beside the south walk'],
  [57, 'garden', 'Garden', 'the garden', 'Bench in the north garden'],
  [37, 'central', 'Central Walk', 'the central walk', 'Bench in the middle of the park'],
  [27, 'east', 'East Walk', 'the east walk', 'Bench on the quieter east side'],
  [47, 'amphitheatre', 'Amphitheatre', 'the amphitheatre', 'Bench facing the open-air seating'],
  [46, 'playground', 'Playground Side', 'the playground side', 'Bench next to the play area'],
  [58, 'west', 'West Lawn', 'the west lawn', 'Bench on the north-west lawn'],
  [45, 'long', 'Long Bench', 'the long bench', 'The largest bench in the park'],
];

const treeCover = ([x, y]: Point) => {
  let n = 0;
  for (const dx of [-9, 0, 9]) for (const dy of [-9, 0, 9]) if (land([x + dx, y + dy]) === 10) n++;
  return n;
};
const roadDistance = (p: Point) => {
  let best = Infinity;
  for (const r of roads)
    if (width(r.type) >= 5)
      for (let i = 1; i < r.p.length; i++) best = Math.min(best, segDist(p, r.p[i - 1], r.p[i]));
  return best;
};

export const spots: Spot[] = featured.map(([n, id, name, the, note]) => {
  const b = benches[n - 1];
  return {
    id,
    spotId: sharedSpot(b.spotId).spotId,
    name,
    the,
    note,
    image: id,
    p: b.p,
    seats: b.seats,
    bench: b.name,
    treesNearby: treeCover(b.p) >= 4,
    lowTraffic: roadDistance(b.p) > 25,
  };
});
export const spotById = (id: string) => spots.find((s) => s.id === id) ?? spots[0];

// Sample starting points placed on mapped streets around the park.
export const places: { name: string; p: Point }[] = [
  { name: 'Maple Hostel', p: [-118, -318] },
  { name: 'Cedar Hostel', p: [92, -262] },
  { name: 'Pine Hostel', p: [-262, -168] },
  { name: 'Library Gate', p: [196, 92] },
  { name: 'North Block', p: [-58, 246] },
  { name: 'East Labs', p: [318, -74] },
  { name: 'Park Gate', p: [-10, -76] },
];
/** A sample place, or a start point from an address search (see ensurePlace). */
export const placeByName = (name: string) => {
  ensurePlace(name);
  return places.find((p) => p.name === name) ?? searched.find((p) => p.name === name) ?? places[0];
};

/*
 * Start points from an address search (Amazon Location, through the backend). They are stored like
 * any place name, as "Label|lon,lat", so they travel with the group to every phone and to the plan
 * Lambda. Each is joined to the walking graph the first time it is used, by graphWithStarts.
 */
const searched: { name: string; p: Point }[] = [];
/** How far from a mapped street an address may be: further than this, the walk would be a guess. */
export const MAX_OFF_STREET_M = 300;
export const isSearched = (place: string) => place.includes('|');
/** The words to show for a place. */
export const placeLabel = (place: string) => place.split('|')[0];
/** The stored form of a searched address. */
export const searchedPlace = (label: string, lon: number, lat: number) =>
  `${label.replace(/\|/g, ' ').trim()}|${lon.toFixed(6)},${lat.toFixed(6)}`;
/** Metres from a point to the nearest mapped street, as graphWithStarts would join it. */
export function offStreetM(lon: number, lat: number) {
  const g = graphWithStarts([{ name: 'probe', p: local([lon, lat]) }]);
  return g.edges[g.edges.length - 1].lengthM;
}
/** Joins a searched start point to the walking graph, once. Sample places are joined already. */
export function ensurePlace(place: string) {
  if (!isSearched(place) || searched.some((p) => p.name === place)) return;
  const [lon, lat] = place.split('|')[1].split(',').map(Number);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
  const pl = { name: place, p: local([lon, lat]) };
  const joined = graphWithStarts([pl]);
  graph.nodes.push(joined.nodes[joined.nodes.length - 1]);
  graph.edges.push(joined.edges[joined.edges.length - 1]);
  searched.push(pl);
  routes = router(graph);
}
/** A place's graph node, joining a searched place first. */
const nodeOf = (place: string) => (ensurePlace(place), startNodeId(place));

/* ------------------------------------------------------------------ routing */

export const speed: Record<Pace, number> = { Leisure: 1.05, Normal: 1.34, Brisk: 1.65 };
export const runPace: Record<Pace, number> = { Leisure: 7.5, Normal: 6.5, Brisk: 5.5 }; // min per km

type Edge = { to: number; len: number; steps: boolean };
const nodes: Point[] = [];
const edges: Edge[][] = [];
const index = new Map<string, number>();
const node = (p: Point) => {
  const key = p[0].toFixed(2) + ',' + p[1].toFixed(2);
  let i = index.get(key);
  if (i === undefined) {
    i = nodes.length;
    index.set(key, i);
    nodes.push(p);
    edges.push([]);
  }
  return i;
};
const REACH = 900;
const noWalking = new Set(['motorway', 'trunk', 'trunk_link']);
for (const r of roads) {
  if (noWalking.has(r.type)) continue;
  for (let i = 1; i < r.p.length; i++) {
    const [a, b] = [r.p[i - 1], r.p[i]];
    if (Math.hypot(...a) > REACH && Math.hypot(...b) > REACH) continue;
    const [u, v] = [node(a), node(b)];
    const len = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const steps = r.type === 'steps';
    edges[u].push({ to: v, len, steps });
    edges[v].push({ to: u, len, steps });
  }
}

// Keep the component that contains the park so nobody starts on an unconnected fragment.
const connected = (() => {
  const run = (stepFree: boolean) => {
    const seen = new Uint8Array(nodes.length);
    let best: number[] = [];
    for (let s = 0; s < nodes.length; s++) {
      if (seen[s]) continue;
      const list = [s];
      seen[s] = 1;
      for (let i = 0; i < list.length; i++)
        for (const e of edges[list[i]])
          if (!seen[e.to] && !(stepFree && e.steps)) {
            seen[e.to] = 1;
            list.push(e.to);
          }
      if (list.length > best.length) best = list;
    }
    const ok = new Uint8Array(nodes.length);
    for (const i of best) ok[i] = 1;
    return ok;
  };
  return [run(false), run(true)];
})();

type Link = { p: Point; off: number; a: number; b: number; da: number; db: number };
/** Nearest point on a walkable segment, linked to both of its ends. */
function snap([x, y]: Point, stepFree: boolean): Link {
  const ok = connected[+stepFree];
  let best: Link | undefined;
  for (let a = 0; a < nodes.length; a++) {
    if (!ok[a]) continue;
    const [ax, ay] = nodes[a];
    for (const { to: b, len, steps } of edges[a]) {
      if (b < a || !ok[b] || (stepFree && steps)) continue;
      const [bx, by] = nodes[b];
      const t = len ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / (len * len))) : 0;
      const p: Point = [ax + (bx - ax) * t, ay + (by - ay) * t];
      const off = Math.hypot(p[0] - x, p[1] - y);
      if (!best || off < best.off) best = { p, off, a, b, da: len * t, db: len * (1 - t) };
    }
  }
  return best!;
}

/** Anything with a stable id that can be walked to. */
type Goal = { id: string; p: Point };
type Tree = { link: Link; dist: Float64Array; prev: Int32Array };
const trees = new Map<string, Tree>();
/** Dijkstra from a spot. Walks are symmetric, so one tree serves every friend. */
function treeFor(to: Goal, stepFree: boolean): Tree {
  const key = to.id + stepFree;
  const cached = trees.get(key);
  if (cached) return cached;
  const link = snap(to.p, stepFree);
  const dist = new Float64Array(nodes.length).fill(Infinity);
  const prev = new Int32Array(nodes.length).fill(-1);
  const heap: [number, number][] = [];
  const push = (d: number, n: number) => {
    let i = heap.push([d, n]) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (heap[up][0] <= heap[i][0]) break;
      [heap[up], heap[i]] = [heap[i], heap[up]];
      i = up;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        let k = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c][0] < heap[k][0]) k = c;
        if (k === i) break;
        [heap[k], heap[i]] = [heap[i], heap[k]];
        i = k;
      }
    }
    return top;
  };
  for (const [n, d] of [
    [link.a, link.off + link.da],
    [link.b, link.off + link.db],
  ])
    if (d < dist[n]) {
      dist[n] = d;
      push(d, n);
    }
  while (heap.length) {
    const [d, n] = pop();
    if (d > dist[n]) continue;
    for (const e of edges[n]) {
      if (stepFree && e.steps) continue;
      const next = d + e.len;
      if (next < dist[e.to]) {
        dist[e.to] = next;
        prev[e.to] = n;
        push(next, e.to);
      }
    }
  }
  const tree = { link, dist, prev };
  trees.set(key, tree);
  return tree;
}

export type Walk = { metres: number; path: Point[] };
const walks = new Map<string, Walk>();
export const walkTo = (place: string, spot: Spot, stepFree: boolean) =>
  walkBetween({ id: place, p: placeByName(place).p }, spot, stepFree);
function walkBetween(origin: Goal, spot: Goal, stepFree: boolean): Walk {
  const key = [origin.id, spot.id, stepFree].join('|');
  const cached = walks.get(key);
  if (cached) return cached;
  const start = origin.p;
  const from = snap(start, stepFree);
  const { link, dist, prev } = treeFor(spot, stepFree);
  const viaA = dist[from.a] + from.da;
  const viaB = dist[from.b] + from.db;
  const path: Point[] = [start, from.p];
  for (let n = viaA <= viaB ? from.a : from.b; n >= 0; n = prev[n]) path.push(nodes[n]);
  path.push(link.p, spot.p);
  const walk = { metres: from.off + Math.min(viaA, viaB), path };
  walks.set(key, walk);
  return walk;
}
export const walkMinutes = (f: Friend, spot: Spot) =>
  Math.ceil(walkTo(f.place, spot, f.stepFree).metres / speed[f.pace] / 60);

/** Share of a walk spent in direct sun, given the minute the walker sets off. */
export function sunShare(walk: Walk, pace: Pace, date: string, leave: number) {
  let total = 0,
    lit = 0,
    travelled = 0;
  for (let i = 1; i < walk.path.length; i++) {
    const [a, b] = [walk.path[i - 1], walk.path[i]];
    const len = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const n = Math.ceil(len / 25);
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      const p: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const minute = leave + (travelled + len * t) / speed[pace] / 60;
      total += len / n;
      if (shadowTest(p, buildings)(sunAt(date, minute))) lit += len / n;
    }
    travelled += len;
  }
  return total ? lit / total : 0;
}

/* --------------------------------------------------------------------- sun */

const windows = new Map<string, Interval[]>();
/** Where a date's bench sun times come from: Person 1's engine file, or the simulation's estimate. */
export const sunSource = (date: string): 'engine' | 'simulation' =>
  engineSun(spots[0].spotId, date) ? 'engine' : 'simulation';
export function modelWindows(spot: Spot, date: string) {
  const key = spot.id + date;
  let found = windows.get(key);
  if (!found)
    windows.set(
      key,
      (found = engineSun(spot.spotId, date)?.intervals.map((w) => ({ ...w })) ?? intervalsForSpot(spot.p, buildings, date)),
    );
  return found;
}
/** A shade report hides the sun at that spot for this long. */
export const REPORT_MIN = 45;
export function sunWindows(spot: Spot, date: string, reports: Report[] = []) {
  let list = modelWindows(spot, date);
  for (const r of reports) {
    if (r.spotId !== spot.id || r.date !== date) continue;
    list = list.flatMap(({ startMin, endMin }) =>
      [
        { startMin, endMin: Math.min(endMin, r.minute) },
        { startMin: Math.max(startMin, r.minute + REPORT_MIN), endMin },
      ].filter((w) => w.endMin > w.startMin),
    );
  }
  return list;
}
export const windowAt = (list: Interval[], minute: number) =>
  list.find((w) => w.startMin <= minute && w.endMin > minute);

/* ---------------------------------------------------------------- planning */

export type Arrival = {
  friend: Friend;
  /** The walk to the spot: from home, or from the checkpoint when the friend replanned mid-walk. */
  walk: Walk;
  minutes: number;
  /** When they leave home. */
  leave: number;
  arrive: number;
  home: number;
  /** The walk home from the spot, and how long it takes. */
  back: Walk;
  backMinutes: number;
  /** After a mid-walk replan: the part already walked from home, and when they reached its end. */
  walked: { path: Point[]; at: number } | null;
  /** The whole way to the spot from home, for drawing. */
  route: Point[];
};
/**
 * Where a friend already on the way is when a plan changes (replanning mid-walk): a node of the
 * shared graph, the minute they reach it, the path they walked from home, and when they left home.
 */
export type Checkpoint = { nodeId: string; atMin: number; walked: Point[]; left: number };
/**
 * What ends the break, or stops it.
 * shade, deadline, closing: as the planner names them. sun: no direct sun once everyone is there.
 * route: someone has no allowed route (a step-free need with no checked step-free path).
 * seats: the bench has fewer mapped seats than the group.
 * far: the bench is further than someone's comfortable walk.
 */
export type Limit = 'shade' | 'deadline' | 'sun' | 'closing' | 'route' | 'seats' | 'far';
export type Plan = {
  spot: Spot;
  arrivals: Arrival[];
  last: Arrival;
  /** Everyone has arrived. */
  meet: number;
  /** The sunny break begins: after the run, and after any wait for the sun. */
  start: number;
  end: number;
  shade: number | null;
  latestStay: number;
  /** Full sunny minutes available to the whole group. */
  sunny: number;
  spare: number;
  feasible: boolean;
  limit: Limit;
  /** The friend whose deadline binds first. */
  first: Arrival;
  shortOn: 'seats' | null;
  /** The bench or its sun record is not checked on site. */
  lowConfidence: boolean;
  /** The planner's own sentence for this bench. */
  explanation: string;
};
export type Request = {
  date: string;
  friends: Friend[];
  breakMin: number;
  mode: Mode;
  runKm: number;
  delay?: Delay | null;
  /** More minutes before each friend can arrive, by friend id: a shared group's delays, or a move after a bench was taken. */
  delays?: Record<string, number>;
  reports?: Report[];
  /** Shared ids ("osm:…") of benches found taken that day. They are left out of every choice. */
  taken?: string[];
  /** Friends already on the way, by friend id (see checkpointsAt). */
  checkpoints?: Record<string, Checkpoint> | null;
};

export const activityMinutes = ({ mode, runKm, friends }: Request) =>
  mode === 'run' ? Math.ceil(runKm * Math.max(...friends.map((f) => runPace[f.pace]))) : 0;

// The shared graph, with the app's start points joined to it.
export const graph = graphWithStarts(places);
let routes = router(graph);
export const paceMPerMin = (pace: Pace) => speed[pace] * 60;
/** The shared bench record, named the way the app says it mid-sentence ("the courtyard"). */
const sharedOf = (s: Spot): SharedSpot => ({ ...sharedSpot(s.spotId), name: s.the });
const sunOf = (s: Spot, date: string, reports?: Report[]): SunInterval => ({
  spotId: s.spotId,
  date,
  intervals: sunWindows(s, date, reports),
  confidence: engineSun(s.spotId, date)?.confidence ?? 'low',
});
/** The spots still free: all but those found taken (all of them, if every one is). */
export function openSpots(request: Pick<Request, 'taken'>) {
  const list = spots.filter((s) => !request.taken?.includes(s.spotId));
  return list.length ? list : spots;
}

/**
 * The app's request in the planner's terms. Friend names are made unique because the planner keys on
 * them. A run happens at the bench before the sunny break, so it counts as time before the break can
 * start: it is added to every friend's delay.
 */
export function plannerRequest(request: Request, currentSpotId: string | null = null): PlanRequest {
  const run = activityMinutes(request);
  const used = new Set<string>();
  return {
    groupId: 'app',
    date: request.date,
    breakMin: Math.max(1, request.breakMin),
    currentSpotId,
    fairMarginMin: FAIR_MARGIN_MIN,
    friends: request.friends.map((f, i) => {
      const base = f.name.trim() || `Friend ${i + 1}`;
      let name = base;
      for (let k = 2; used.has(name); k++) name = `${base} (${k})`;
      used.add(name);
      const cp = request.checkpoints?.[f.id];
      return {
        name,
        startNodeId: nodeOf(f.place),
        departMin: f.from,
        delayMin: (request.delay?.id === f.id ? request.delay.min : 0) + (request.delays?.[f.id] ?? 0) + run,
        deadlineMin: Math.max(f.until, f.from),
        paceMPerMin: paceMPerMin(f.pace),
        stepFree: f.stepFree,
        ...(cp ? { checkpoint: { nodeId: cp.nodeId, atMin: cp.atMin } } : {}),
        ...(f.maxWalk ? { maxWalkMin: f.maxWalk } : {}),
      };
    }),
  };
}

/** The planner's best window at one bench: the first that fits the break, else the longest. */
function bestOption(options: Option[]): Option | undefined {
  return (
    options.filter((o) => o.feasible).sort(compareOptions)[0] ??
    [...options].sort((a, b) => b.available - a.available || compareOptions(a, b))[0]
  );
}

/** One bench, in the app's terms, from the planner's numbers. */
function toPlan(spot: Spot, request: Request, req: PlanRequest, o: Option | undefined, explanation: string): Plan {
  const run = activityMinutes(request);
  const target = sharedSpot(spot.spotId).nodeId;
  let noRoute = false;
  const arrivals = request.friends.map((friend, i): Arrival => {
    const f = req.friends[i];
    const cp = request.checkpoints?.[friend.id];
    const home = placeByName(friend.place).p;
    // To the spot from home, or from the checkpoint; back home always from the spot.
    const w = routes.walk(f.checkpoint?.nodeId ?? f.startNodeId, target, f.paceMPerMin, f.stepFree);
    const b = cp ? routes.walk(f.startNodeId, target, f.paceMPerMin, f.stepFree) : w;
    if (!w || !b) noRoute = true;
    const own = f.delayMin - run; // this friend's own delay
    const leave = cp ? cp.left : f.departMin + own;
    const setOff = cp ? cp.atMin + own : leave;
    const minutes = w?.minutes ?? 0;
    const walk = w ? { metres: w.metres, path: w.path } : { metres: 0, path: [cp ? cp.walked.at(-1)! : home] };
    const back = b ? { metres: b.metres, path: b.path } : { metres: 0, path: [home] };
    return {
      friend,
      walk,
      minutes,
      leave,
      arrive: setOff + minutes,
      home: 0,
      back,
      backMinutes: b?.minutes ?? 0,
      walked: cp ? { path: cp.walked, at: cp.atMin } : null,
      route: cp ? [...cp.walked, ...walk.path.slice(1)] : walk.path,
    };
  });
  const last = arrivals.reduce((a, b) => (b.arrive > a.arrive ? b : a));
  const byName = o?.limit.kind === 'deadline' ? req.friends.findIndex((f) => f.name === o.limit.friend) : -1;
  const first =
    byName >= 0
      ? arrivals[byName]
      : arrivals.reduce((a, b) => (b.friend.until - b.backMinutes < a.friend.until - a.backMinutes ? b : a));
  const meet = last.arrive;
  const ready = meet + run;
  const leaveBy = first.friend.until - first.backMinutes;
  const seatsShort = spot.seats !== null && spot.seats < request.friends.length;
  const tooFar = arrivals.some((a) => !!a.friend.maxWalk && (a.minutes > a.friend.maxWalk || a.backMinutes > a.friend.maxWalk));
  const lit = o !== undefined && o.available > 0;
  const start = lit ? o.startMin : ready;
  const end = start + request.breakMin;
  const latestStay = lit ? o.endMin : Math.max(ready, leaveBy);
  for (const a of arrivals) a.home = end + a.backMinutes;
  const limit: Limit = lit
    ? o.limit.kind
    : noRoute
      ? 'route'
      : seatsShort
        ? 'seats'
        : tooFar
          ? 'far'
          : !o
          ? 'sun'
          : o.limit.kind === 'shade'
            ? 'sun'
            : o.limit.kind;
  return {
    spot,
    arrivals,
    last,
    first,
    meet,
    start,
    end,
    shade: lit ? o.sunEndMin : null,
    latestStay,
    sunny: lit ? o.available : 0,
    spare: latestStay - end,
    feasible: o?.feasible ?? false,
    limit,
    shortOn: seatsShort ? 'seats' : null,
    lowConfidence: o ? !o.checked : true,
    explanation,
  };
}

/** The plan at one bench, worked out by the team planner. */
export function evaluate(spot: Spot, request: Request): Plan {
  const req = plannerRequest(request);
  const { plan, options } = planDetailed(req, [sunOf(spot, request.date, request.reports)], graph, [sharedOf(spot)]);
  return toPlan(spot, request, req, bestOption(options), plan.explanation);
}

/** The planner's own choice across every spot, as its Plan. */
export function groupPlan(request: Request, current: Spot | null = null) {
  const req = plannerRequest(request, current?.spotId ?? null);
  const list = openSpots(request);
  return planDetailed(req, list.map((s) => sunOf(s, request.date, request.reports)), graph, list.map(sharedOf)).plan;
}

/**
 * A shared group's plan, as the backend's plan Lambda makes it (amplify/functions/plan). Friends'
 * own delays (`delays`, minutes by friend id) come from the shared group; the request is built by
 * plannerRequest like every other plan. `currentSpotId` is the agreed shared bench id ("osm:…").
 */
export function sharedPlan(request: Request, currentSpotId: string | null, delays: Record<string, number> = {}) {
  const req = withDelays(plannerRequest({ ...request, delay: null }, currentSpotId), request, delays);
  const list = openSpots(request);
  const sun = list.map((s) => sunOf(s, request.date, request.reports));
  return { request: req, plan: planDetailed(req, sun, graph, list.map(sharedOf)).plan };
}

/** One friend reports `minutes` more delay: the planner keeps the agreed bench while the break still fits. */
export function sharedLate(
  request: Request,
  currentSpotId: string | null,
  delays: Record<string, number>,
  friendId: string,
  minutes: number,
) {
  const req = withDelays(plannerRequest({ ...request, delay: null }, currentSpotId), request, delays);
  const i = request.friends.findIndex((f) => f.id === friendId);
  if (i < 0) throw new Error('That friend is not in this group');
  const list = openSpots(request);
  const sun = list.map((s) => sunOf(s, request.date, request.reports));
  return applyDelay(req, req.friends[i].name, minutes, sun, graph, list.map(sharedOf));
}

function withDelays(req: PlanRequest, request: Request, delays: Record<string, number>): PlanRequest {
  return { ...req, friends: req.friends.map((f, i) => ({ ...f, delayMin: f.delayMin + (delays[request.friends[i].id] ?? 0) })) };
}

/** The app's spot for a shared bench id, or undefined. */
export const spotByShared = (spotId: string | null) => spots.find((s) => s.spotId === spotId);

/**
 * Every spot, best first. The planner's choice leads, then the other benches that fit in the planner's
 * order (checked before low confidence, earliest start, most spare minutes, spotId). Spots that cannot
 * hold the full break come last, longest sun first.
 */
export function rank(request: Request): Plan[] {
  const chosen = groupPlan(request);
  const lead = chosen.status === 'ok' ? chosen.spotId : null;
  const byId = (a: Plan, b: Plan) => (a.spot.spotId < b.spot.spotId ? -1 : a.spot.spotId > b.spot.spotId ? 1 : 0);
  return openSpots(request)
    .map((s) => evaluate(s, request))
    .sort((a, b) => {
      const la = a.spot.spotId === lead,
        lb = b.spot.spotId === lead;
      if (la !== lb) return +lb - +la;
      if (a.feasible !== b.feasible) return +b.feasible - +a.feasible;
      if (!a.feasible) return b.sunny - a.sunny || byId(a, b);
      return +a.lowConfidence - +b.lowConfidence || a.start - b.start || b.spare - a.spare || byId(a, b);
    });
}

/**
 * The planner's words for a friend running late, from applyDelay(). Null when its wording would not fit:
 * on your own ("You now arrives"), or with a run first, whose minutes the planner counts as a delay.
 */
export function lateExplanation(request: Request, delay: Delay, current: Spot): string | null {
  if (activityMinutes(request) || request.friends.some((f) => f.id === 'me')) return null;
  const base = plannerRequest({ ...request, delay: null }, current.spotId);
  const i = request.friends.findIndex((f) => f.id === delay.id);
  if (i < 0) return null;
  const list = openSpots(request);
  const sun = list.map((s) => sunOf(s, request.date, request.reports));
  return applyDelay(base, base.friends[i].name, delay.min, sun, graph, list.map(sharedOf)).plan.explanation;
}

/* ------------------------------------------------------------ bench taken */

/** What happens when the agreed bench is found taken. */
export type BenchMove = {
  /** The bench that was taken. */
  from: Spot;
  /** The new bench, or null when no other bench gives everyone the full break. */
  to: Spot | null;
  /** Friends counted as already at the taken bench (they walk over from it), by friend id. */
  atBench: string[];
  /** Minutes added to each friend's start so the plan times them from where they are, by friend id. */
  added: Record<string, number>;
  /** Extra walking for each friend, in metres, by friend id (negative: less than before). */
  extraM: Record<string, number>;
  /** The planner's plan at the new bench (status "shortfall" with no bench when nothing fits). */
  plan: PlannerPlan;
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const roundM = (m: number) => Math.round(m / 10) * 10;

/**
 * The agreed bench `from` is taken: find the bench that still gives everyone the full sunny break
 * with the least extra walking. The team planner's evaluateOptions() scores every bench unchanged;
 * only the order is new.
 *
 * Who is where: the person who tapped (`reporter`) is at the taken bench, and so is anyone whose
 * planned arrival there has passed by `now`. They walk over from it; the others still come from
 * their start. `now` is the time of the tap (minutes after midnight); without one (another day, as
 * in a demo) it is the planned meeting time, when everyone is there.
 *
 * Friends at the bench are given the delay that makes the planner's arrival exactly "now plus the
 * walk from the taken bench", while their walk home stays the one from the new bench, so every
 * deadline check is the planner's own.
 *
 * Order: the full break fits; least extra walking for the whole group; least for any one person;
 * then the planner's own order (checked benches first, earliest start, most spare minutes).
 */
export function benchTaken(request: Request, from: Spot, opts: { reporter?: string | null; now?: number | null } = {}): BenchMove {
  const req = plannerRequest(request, from.spotId);
  const sun = (s: Spot) => sunOf(s, request.date, request.reports);
  const fromNode = sharedSpot(from.spotId).nodeId;
  // The planner's own searches: `to` from each friend's home or mid-walk checkpoint, `home` for the walk back.
  const { to, home } = friendReaches(req, graph);
  const bench = req.friends.map((f) => routes.reach(fromNode, f.paceMPerMin, f.stepFree));
  const arriveOld = req.friends.map((f, i) => setOffMin(f) + (to[i].get(fromNode)?.minutes ?? Infinity));
  let now = opts.now ?? null;
  if (now === null) {
    const there = evaluateOptions(req, to, [sun(from)], [sharedOf(from)], home).filter((o) => o.feasible).sort(compareOptions)[0];
    now = there?.startMin ?? Math.max(...arriveOld.filter(Number.isFinite));
  }
  const at = req.friends.map((_, i) => request.friends[i].id === opts.reporter || arriveOld[i] <= now!);

  type Pick = { spot: Spot; req: PlanRequest; option: Option; extra: number[]; total: number; worst: number };
  const picks: Pick[] = [];
  for (const spot of openSpots(request)) {
    if (spot.id === from.id) continue;
    const node = sharedSpot(spot.spotId).nodeId;
    const delays: number[] = [];
    const extra: number[] = [];
    let reachable = true;
    req.friends.forEach((f, i) => {
      const h = home[i].get(node);
      const t = to[i].get(node);
      const b = bench[i].get(node);
      if (!h || !t || (at[i] && !b)) return void (reachable = false);
      const backOld = home[i].get(fromNode)?.metres ?? h.metres;
      if (at[i]) {
        // At the taken bench: arrives at now + the walk over, walks home from the new bench. Timed from
        // home with the delay that gives exactly that arrival (any earlier checkpoint is behind them).
        delays.push(Math.max(f.delayMin, now! + b!.minutes - h.minutes - f.departMin));
        extra.push(b!.metres + h.metres - backOld);
      } else {
        // Still on the way (from home or a checkpoint): nobody arrives before now.
        delays.push(Math.max(f.delayMin, now! - (setOffMin(f) - f.delayMin) - t.minutes));
        extra.push(t.metres + h.metres - (to[i].get(fromNode)?.metres ?? t.metres) - backOld);
      }
    });
    if (!reachable) continue;
    const moved: PlanRequest = {
      ...req,
      friends: req.friends.map((f, i) => (at[i] ? { ...f, checkpoint: null, delayMin: delays[i] } : { ...f, delayMin: delays[i] })),
    };
    const ways = req.friends.map((_, i) => (at[i] ? home[i] : to[i]));
    const option = evaluateOptions(moved, ways, [sun(spot)], [sharedOf(spot)], home)
      .filter((o) => o.feasible)
      .sort(compareOptions)[0];
    if (!option) continue;
    picks.push({ spot, req: moved, option, extra, total: extra.reduce((a, b) => a + b, 0), worst: Math.max(...extra) });
  }
  picks.sort(
    (a, b) =>
      roundM(a.total) - roundM(b.total) ||
      roundM(a.worst) - roundM(b.worst) ||
      +b.option.checked - +a.option.checked ||
      compareOptions(a.option, b.option),
  );
  const best = picks[0];
  const atBench = request.friends.filter((_, i) => at[i]).map((f) => f.id);
  const ids = request.friends.map((f) => f.id);
  if (!best) {
    const plan: PlannerPlan = {
      status: 'shortfall',
      spotId: null,
      meetMin: null,
      leaveByMin: null,
      spareMin: null,
      bestBreakMin: 0,
      limit: null,
      lowConfidence: false,
      changed: true,
      explanation: `${capital(from.the)} is taken, and no other bench gives ${request.friends.length > 1 ? 'everyone' : 'you'} the full ${request.breakMin} sunny minutes from here. Try a shorter break or another time.`,
      friends: [],
    };
    return { from, to: null, atBench, added: {}, extraM: {}, plan };
  }
  const plan = planDetailed(best.req, [sun(best.spot)], graph, [sharedOf(best.spot)]).plan;
  const more = roundM(best.total);
  const walking =
    more > 0
      ? `Moving to ${best.spot.the} adds the least walking: about ${more} m more in all.`
      : `Moving to ${best.spot.the} adds no extra walking.`;
  plan.explanation = `${capital(from.the)} is taken. ${walking} ${plan.explanation}`;
  return {
    from,
    to: best.spot,
    atBench,
    added: Object.fromEntries(ids.map((id, i) => [id, best.req.friends[i].delayMin - req.friends[i].delayMin]).filter(([, m]) => (m as number) > 0)),
    extraM: Object.fromEntries(ids.map((id, i) => [id, Math.round(best.extra[i])])),
    plan,
  };
}

/* ------------------------------------------------------------- sun checks */

export type Seen = 'sun' | 'shade';
/**
 * Someone at a bench says whether it is in the sun, and the prediction for that minute is kept with
 * it, so the comparison stays fair even if the sun times are recomputed later. `edgeAt` is the
 * nearest predicted change between sun and shade that day (minutes after midnight), if any.
 */
export type SunCheck = {
  spotId: string;
  date: string;
  minute: number;
  saw: Seen;
  predicted: Seen;
  edgeAt: number | null;
  /** Where the prediction came from: Person 1's engine file, or the simulation's estimate. */
  source: 'engine' | 'simulation';
  /** Who checked (friend id), in a shared group. */
  by?: string | null;
};
export type Verdict = 'match' | 'miss' | 'close';
/** Within this many minutes of a predicted change, a check is too close to call either way. */
export const CLOSE_MIN = 5;

/** The prediction for one bench at one minute: building shade only, without anyone's reports. */
export function predictAt(spot: Spot, date: string, minute: number): Pick<SunCheck, 'predicted' | 'edgeAt' | 'source'> {
  const windows = modelWindows(spot, date);
  let edgeAt: number | null = null;
  for (const w of windows)
    for (const e of [w.startMin, w.endMin]) if (edgeAt === null || Math.abs(e - minute) < Math.abs(edgeAt - minute)) edgeAt = e;
  return { predicted: windowAt(windows, minute) ? 'sun' : 'shade', edgeAt, source: sunSource(date) };
}

export const makeCheck = (spot: Spot, date: string, minute: number, saw: Seen): SunCheck => ({
  spotId: spot.id,
  date,
  minute,
  saw,
  ...predictAt(spot, date, minute),
});

/** Matched, didn't match, or too close to a predicted change to judge (either way). */
export const verdict = (c: SunCheck): Verdict =>
  c.edgeAt !== null && Math.abs(c.edgeAt - c.minute) <= CLOSE_MIN ? 'close' : c.saw === c.predicted ? 'match' : 'miss';

/** Counts, overall and by bench. Counts, not percentages: a handful of checks proves little. */
export function checkSummary(checks: SunCheck[]) {
  const zero = () => ({ match: 0, miss: 0, close: 0, total: 0 });
  const all = zero();
  const bySpot = new Map<string, ReturnType<typeof zero>>();
  for (const c of checks) {
    const v = verdict(c);
    const one = bySpot.get(c.spotId) ?? zero();
    bySpot.set(c.spotId, one);
    for (const t of [all, one]) {
      t[v]++;
      t.total++;
    }
  }
  return { ...all, bySpot };
}

/** One line per check, for whoever recalibrates the engine. Times are in India. */
export function checksCsv(checks: SunCheck[]) {
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const rows = [...checks]
    .sort((a, b) => (a.date + hhmm(a.minute) < b.date + hhmm(b.minute) ? -1 : 1))
    .map((c) => {
      const s = spotById(c.spotId);
      return [
        c.date,
        hhmm(c.minute),
        s.name,
        s.spotId,
        c.saw,
        c.predicted,
        verdict(c),
        c.edgeAt === null ? '' : hhmm(c.edgeAt),
        c.edgeAt === null ? '' : String(c.minute - c.edgeAt),
        c.source,
      ].join(',');
    });
  return ['date,time,bench,bench_id,saw,predicted,result,nearest_predicted_change,minutes_after_change,source', ...rows].join('\n') + '\n';
}

/**
 * Replanning mid-walk. When `lateId` says they are late, at the minute they were due to set off, the
 * others may already be on their way to `spot`. This returns where each of them is then, as a
 * checkpoint: the next node of the shared graph they reach on their planned route (or the bench, if
 * they are already there), and the minute they reach it. The app does not track anyone's location:
 * positions come from the planned walks, at each friend's own pace.
 */
export function checkpointsAt(request: Request, spot: Spot, lateId: string): { at: number; checkpoints: Record<string, Checkpoint> } {
  const p = evaluate(spot, request);
  const target = sharedSpot(spot.spotId).nodeId;
  const late = p.arrivals.find((a) => a.friend.id === lateId);
  const at = late ? late.arrive - late.minutes : Math.min(...p.arrivals.map((a) => a.leave));
  const req = plannerRequest({ ...request, delay: null });
  const out: Record<string, Checkpoint> = {};
  p.arrivals.forEach((a, i) => {
    const id = a.friend.id;
    const had = request.checkpoints?.[id];
    const setOff = a.arrive - a.minutes;
    if (id === lateId || at <= setOff) {
      if (had) out[id] = had; // not moving yet: still at home, or still where they were
      return;
    }
    const f = req.friends[i];
    const w = routes.walk(f.checkpoint?.nodeId ?? f.startNodeId, target, f.paceMPerMin, f.stepFree);
    if (!w) return;
    // Each node's minute is the planned arrival less the planner's own walk from that node, so that a
    // friend who carries on to the same spot arrives at exactly the same minute as before.
    const minuteAt = (j: number) => a.arrive - routes.walk(w.nodes[j], target, f.paceMPerMin, f.stepFree)!.minutes;
    // The first node on the route they reach at or after `at`; the bench if they are already there.
    let k = w.nodes.length - 1;
    for (let j = 1; j < w.nodes.length; j++)
      if (minuteAt(j) >= at) {
        k = j;
        break;
      }
    const atMin = a.arrive <= at ? at : minuteAt(k);
    const walked = [...(had ? had.walked.slice(0, -1) : []), ...w.path.slice(0, k + 1)];
    out[id] = { nodeId: w.nodes[k], atMin, walked, left: a.leave };
  });
  return { at, checkpoints: out };
}

/** How late each friend can be: the bench of the current plan, the bench after it, and the last minute any bench works. */
export function howLate(request: Request, current: Spot) {
  const req = plannerRequest(request, current.spotId);
  const list = openSpots(request);
  const sun = list.map((s) => sunOf(s, request.date, request.reports));
  const r = delayRoom(req, sun, graph, list.map(sharedOf));
  return r.friends.map((x, i) => ({
    friend: request.friends[i],
    keepMin: x.keepMin,
    anyMin: x.anyMin,
    next: spotByShared(x.nextSpotId),
    explanation: x.explanation,
  }));
}

/** Other times today when the same group gets the full break at this spot. */
export function otherTimes(
  spot: Spot,
  request: Request,
  allow: (shift: number, leave: number) => boolean = () => true,
  count = 3,
) {
  const found: { shift: number; plan: Plan }[] = [];
  const [rise, set] = daylight(request.date);
  const tries = Array.from({ length: 144 }, (_, i) => (i + 1) * 5).flatMap((n) => [n, -n]);
  for (const shift of tries) {
    if (!allow(shift, Math.min(...request.friends.map((f) => f.from)) + shift)) continue;
    const friends = request.friends.map((f) => ({ ...f, from: f.from + shift, until: f.until + shift }));
    if (friends.some((f) => f.from < rise - 30 || f.until > set + 60)) continue;
    const plan = evaluate(spot, { ...request, friends });
    if (!plan.feasible || found.some((o) => Math.abs(o.shift - shift) < 45)) continue;
    found.push({ shift, plan });
    if (found.length === count) break;
  }
  return found.sort((a, b) => a.shift - b.shift);
}

/**
 * Some start point reaches this spot on a route checked as step-free in the shared graph.
 * The planner counts a path as step-free only once someone has walked it (data/stepfree_overrides.csv).
 */
export const stepFreeReach = (spot: Spot) =>
  places.some((pl) => routes.walk(startNodeId(pl.name), sharedSpot(spot.spotId).nodeId, paceMPerMin('Normal'), true) !== null);

/* ------------------------------------------------------------------ motion */

/** Where someone is, minute by minute. Metres let the walking figure keep its stride. */
export type Track = { t: number[]; p: Point[]; m: number[] };
const step = (track: Track, t: number, p: Point, m: number) => {
  track.t.push(t);
  track.p.push(p);
  track.m.push(m);
};
function lay(track: Track, path: Point[], start: number, end: number) {
  const total = pathLength(path) || 1;
  const from = track.m.at(-1) ?? 0;
  let d = 0;
  path.forEach((p, i) => {
    if (i) d += gap(path[i - 1], p);
    step(track, start + ((end - start) * d) / total, p, from + d);
  });
}
export const gap = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const pathLength = (path: Point[]) => path.reduce((s, p, i) => (i ? s + gap(path[i - 1], p) : 0), 0);

export function trackAt({ t, p, m }: Track, minute: number) {
  const last = t.length - 1;
  let i = t.findIndex((x) => x > minute);
  if (i === 0) i = 1;
  if (i < 0) i = last;
  const span = t[i] - t[i - 1];
  const f = span > 0 ? Math.min(1, Math.max(0, (minute - t[i - 1]) / span)) : 1;
  const [a, b] = [p[i - 1], p[i]];
  const len = gap(a, b);
  const inside = minute > t[0] && minute < t[last];
  return {
    p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f] as Point,
    dir: (len ? [(b[0] - a[0]) / len, (b[1] - a[1]) / len] : [0, 1]) as Point,
    metres: m[i - 1] + (m[i] - m[i - 1]) * f,
    moving: inside && len > 0.01,
    resting: inside && len <= 0.01,
  };
}

/** The park's garden loop, as a closed line. */
export const parkLoop: Point[] = route.getSpacedPoints(160).map((v): Point => [v.x, -v.z]);
export const loopMetres = pathLength(parkLoop);
/** Laps of the loop from its nearest point to p, ending where they began. */
function laps(p: Point, metres: number): Point[] {
  const ring = parkLoop.slice(0, -1);
  const first = ring.reduce((b, q, i) => (gap(q, p) < gap(ring[b], p) ? i : b), 0);
  const path = [ring[first]];
  for (let i = 1, d = 0; d < metres && i < 9000; i++) {
    const q = ring[(first + i) % ring.length];
    d += gap(path[path.length - 1], q);
    path.push(q);
  }
  return path;
}

/** Home, to the spot, the run if there is one, the break, then home again. */
export function trackFor(a: Arrival, plan: Plan, request: Request): Track {
  const track: Track = { t: [], p: [], m: [] };
  if (a.walked) {
    // Replanned mid-walk: home to the checkpoint, any wait there, then on to the new spot.
    lay(track, a.walked.path, a.leave, a.walked.at);
    lay(track, a.walk.path, a.arrive - a.minutes, a.arrive);
  } else lay(track, a.walk.path, a.leave, a.arrive);
  const run = activityMinutes(request);
  if (run) {
    const path = laps(plan.spot.p, request.runKm * 1000);
    lay(track, [plan.spot.p, ...path, plan.spot.p], plan.meet, plan.meet + run);
  }
  step(track, plan.end, plan.spot.p, track.m.at(-1)!);
  lay(track, [...a.back.path].reverse(), plan.end, a.home);
  return track;
}

/* ------------------------------------------------------------- solo rounds */

export type RoundRequest = {
  date: string;
  place: string;
  from: number;
  until: number;
  pace: Pace;
  stepFree: boolean;
  /** Aim for this many minutes on foot, or this many metres when running. */
  minutes?: number;
  metres?: number;
  /** Minutes to sit at the sunniest stop on the way. */
  sit: number;
  reports?: Report[];
};
export type Leg = { name: string; metres: number; minutes: number; sunny: number };
export type Round = {
  id: string;
  name: string;
  path: Point[];
  metres: number;
  /** Whole outing including any sit. */
  minutes: number;
  leave: number;
  back: number;
  /** Minutes in direct sun, sitting included. */
  sunny: number;
  share: number;
  track: Track;
  lit: boolean[];
  strip: { start: number; end: number; lit: boolean }[];
  legs: Leg[];
  sit: { spot: Spot; start: number; end: number; sunny: number } | null;
  departures: { leave: number; share: number }[];
};

// Shade tests near the same place share their building search.
const shades = new Map<string, ReturnType<typeof shadowTest>>();
const suns = new Map<string, ReturnType<typeof sunAt>>();
function sunny(p: Point, date: string, minute: number) {
  const q: Point = [Math.round(p[0] / 3) * 3, Math.round(p[1] / 3) * 3];
  let test = shades.get(q.join());
  if (!test) shades.set(q.join(), (test = shadowTest(q, buildings)));
  const at = Math.round(minute),
    key = date + at;
  let sun = suns.get(key);
  if (!sun) suns.set(key, (sun = sunAt(date, at)));
  return test(sun);
}

type Shape = { id: string; name: string; parts: { name: string; path: Point[]; stop?: Spot }[]; metres: number; again: number };
/** Even samples keep the sun strip and the coloured route honest on long straight roads. */
function resample(path: Point[], every = 12): Point[] {
  const out = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const n = Math.ceil(gap(path[i - 1], path[i]) / every);
    const [a, b] = [path[i - 1], path[i]];
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}
/** Share of a route that covers ground already walked. */
function repeated(path: Point[]) {
  const seen = new Map<string, number>();
  let again = 0;
  const pts = resample(path, 10);
  pts.forEach((p, i) => {
    const key = Math.round(p[0] / 9) + ',' + Math.round(p[1] / 9);
    const first = seen.get(key);
    if (first === undefined) seen.set(key, i);
    else if (i - first > 6) again++;
  });
  return again / pts.length;
}
const shapeCache = new Map<string, Shape[]>();
function shapes(place: string, stepFree: boolean, target: number): Shape[] {
  const key = [place, stepFree, target].join('|');
  const cached = shapeCache.get(key);
  if (cached) return cached;
  const home: Goal = { id: place, p: placeByName(place).p };
  const go = (a: Goal, b: Goal) => walkBetween(a, b, stepFree);
  const found: { id: string; name: string; metres: number; make: () => Shape['parts'] }[] = [];
  const tour = (stops: Spot[]) => {
    let metres = go(home, stops[0]).metres + go(home, stops[stops.length - 1]).metres;
    for (let i = 1; i < stops.length; i++) metres += go(stops[i - 1], stops[i]).metres;
    found.push({
      id: stops.map((s) => s.id).join('-'),
      name: stops.map((s) => s.name).join(', ').replace(/, ([^,]+)$/, ' and $1'),
      metres,
      make: () => [
        ...stops.map((s, i) => ({ name: 'To ' + s.the, path: go(i ? stops[i - 1] : home, s).path, stop: s })),
        { name: 'Back to ' + place, path: [...go(home, stops[stops.length - 1]).path].reverse() },
      ],
    });
  };
  spots.forEach((a, i) =>
    spots.forEach((b, j) => {
      if (i === j) return;
      if (i < j) tour([a, b]);
      spots.forEach((c, k) => {
        if (k > i && k !== j) tour([a, b, c]);
      });
    }),
  );
  // Two stops with laps of the garden loop between them, for longer outings.
  for (const a of spots)
    for (const b of spots) {
      if (a === b) continue;
      const plain = go(home, a).metres + go(a, b).metres + go(home, b).metres;
      const n = Math.round((target - plain) / loopMetres);
      if (n < 1 || n > 4 || (a.id > b.id && n === 1)) continue;
      const ring = laps(a.p, n * loopMetres - 1);
      const extra = 2 * gap(a.p, ring[0]) + n * loopMetres;
      if (gap(a.p, ring[0]) > 22) continue;
      found.push({
        id: `${a.id}-${b.id}-x${n}`,
        name: `${a.name}, ${n === 1 ? 'a lap' : n + ' laps'} and ${b.name}`,
        metres: plain + extra,
        make: () => [
          { name: 'To ' + a.the, path: go(home, a).path, stop: a },
          { name: n === 1 ? 'One lap of the garden loop' : n + ' laps of the garden loop', path: [a.p, ...ring, a.p] },
          { name: 'To ' + b.the, path: go(a, b).path, stop: b },
          { name: 'Back to ' + place, path: [...go(home, b).path].reverse() },
        ],
      });
    }
  // Laps of the garden loop, joined at whichever side is nearest on foot.
  const doors = Array.from({ length: 8 }, (_, i): Goal => ({ id: 'loop' + i, p: parkLoop[i * 20] }));
  const door = doors.reduce((a, b) => (go(home, b).metres < go(home, a).metres ? b : a));
  const approach = go(home, door);
  for (let n = 1; n <= 24; n++) {
    const metres = 2 * approach.metres + n * loopMetres;
    if (n > 1 && metres > target * 1.25) break;
    found.push({
      id: 'loop-' + n,
      name: n === 1 ? 'Garden loop' : `Garden loop, ${n} laps`,
      metres,
      make: () => [
        { name: 'To the garden loop', path: approach.path },
        { name: n === 1 ? 'One lap' : n + ' laps', path: laps(door.p, n * loopMetres - 1) },
        { name: 'Back to ' + place, path: [...approach.path].reverse() },
      ],
    });
  }
  const off = (m: number) => Math.abs(m - target) / target;
  const list = found
    .sort((a, b) => off(a.metres) - off(b.metres))
    .slice(0, 60)
    .map((f): Shape => {
      const parts = f.make();
      return { id: f.id, name: f.name, metres: f.metres, parts, again: repeated(parts.flatMap((p) => p.path)) };
    })
    .sort((a, b) => off(a.metres) + 0.35 * a.again - off(b.metres) - 0.35 * b.again)
    .filter((s, _, all) => off(s.metres) < 0.15 || off(all[0].metres) >= 0.15)
    .slice(0, 12);
  shapeCache.set(key, list);
  return list;
}

function outing(shape: Shape, r: RoundRequest, leave: number, perMin: number): Omit<Round, 'departures'> {
  const track: Track = { t: [], p: [], m: [] };
  const lit: boolean[] = [];
  const legs: Leg[] = [];
  let t = leave,
    sit: Round['sit'] = null;
  // Sit at the stop with the most sun on arrival.
  let sitAt: Spot | undefined;
  if (r.sit) {
    let clockAt = leave,
      best = -1;
    for (const part of shape.parts) {
      clockAt += pathLength(part.path) / perMin;
      if (!part.stop) continue;
      const w = windowAt(sunWindows(part.stop, r.date, r.reports), Math.ceil(clockAt));
      const good = w ? Math.min(r.sit, w.endMin - clockAt) : 0;
      if (good > best) [best, sitAt] = [good, part.stop];
    }
  }
  const path: Point[] = [];
  const strip: Round['strip'] = [];
  const mark = (start: number, end: number, on: boolean) => {
    const last = strip[strip.length - 1];
    if (last && last.lit === on) last.end = end;
    else strip.push({ start, end, lit: on });
  };
  for (const part of shape.parts) {
    const pts = resample(part.path);
    const begin = t;
    let legSun = 0,
      d = 0;
    const base = track.m.at(-1) ?? 0;
    pts.forEach((p, i) => {
      const len = i ? gap(pts[i - 1], p) : 0;
      const prev = begin + d / perMin;
      d += len;
      const at = begin + d / perMin;
      const on = sunny(p, r.date, at);
      if (i) {
        mark(prev, at, on);
        if (on) legSun += at - prev;
      }
      step(track, at, p, base + d);
      path.push(p);
      lit.push(on);
    });
    t = begin + d / perMin;
    legs.push({ name: part.name, metres: d, minutes: d / perMin, sunny: legSun });
    if (part.stop && part.stop === sitAt && !sit) {
      const w = windowAt(sunWindows(part.stop, r.date, r.reports), Math.ceil(t));
      const good = w ? Math.max(0, Math.min(r.sit, w.endMin - t)) : 0;
      sit = { spot: part.stop, start: t, end: t + r.sit, sunny: good };
      if (good) mark(t, t + good, true);
      if (good < r.sit) mark(t + good, t + r.sit, false);
      legs.push({ name: 'Sit at ' + part.stop.the, metres: 0, minutes: r.sit, sunny: good });
      t += r.sit;
      step(track, t, pts[pts.length - 1], track.m.at(-1)!);
    }
  }
  const sunMin = legs.reduce((s, l) => s + l.sunny, 0);
  return {
    id: shape.id,
    name: shape.name,
    path,
    metres: shape.metres,
    minutes: t - leave,
    leave,
    back: t,
    sunny: sunMin,
    share: sunMin / (t - leave),
    track,
    lit,
    strip,
    legs,
    sit,
  };
}

export type Rounds = { rounds: Round[]; target: number; fits: boolean; shortest: number };
/** The sunniest rounds for one person, each at its sunniest departure. */
export function planRounds(r: RoundRequest): Rounds {
  const running = r.metres !== undefined;
  const perMin = running ? 1000 / runPace[r.pace] : speed[r.pace] * 60;
  const target = r.metres ?? Math.max(1, r.minutes! * perMin);
  const list = shapes(r.place, r.stepFree, Math.round(target));
  const length = (s: Shape) => s.metres / perMin + (r.sit && s.parts.some((p) => p.stop) ? r.sit : 0);
  const shortest = Math.min(...list.map(length));
  const usable = list.filter((s) => r.from + length(s) <= r.until + 0.5);
  const off = (s: Shape) => Math.abs(s.metres - target) / target;
  const scored = usable.map((shape) => {
    const departures: Round['departures'] = [];
    let best: ReturnType<typeof outing> | undefined;
    const last = r.until - length(shape) + 0.5;
    // At most 24 departures, so a whole free day still plans quickly.
    const every = Math.max(5, Math.ceil((last - r.from) / 24 / 5) * 5);
    for (let at = r.from; at <= last; at += every) {
      const o = outing(shape, r, at, perMin);
      departures.push({ leave: at, share: o.share });
      // Leave later only when it really buys more sun.
      if (!best || o.share > best.share + 0.02) best = o;
    }
    const noStop = r.sit && !shape.parts.some((p) => p.stop) ? 0.3 : 0;
    return { round: { ...best!, departures }, score: best!.share - 0.9 * off(shape) - 0.3 * shape.again - noStop };
  });
  scored.sort((a, b) => b.score - a.score);
  // Offer choices that differ, not three orderings of the same stops.
  const rounds: Round[] = [];
  const sets = new Set<string>();
  for (const { round } of scored) {
    const set = round.id.startsWith('loop') ? 'loop' : round.id.replace(/-x\d+$/, '').split('-').sort().join();
    if (sets.has(set)) continue;
    sets.add(set);
    rounds.push(round);
    if (rounds.length === 3) break;
  }
  return { rounds, target, fits: rounds.length > 0, shortest };
}
/** Any round by id at a given departure. "to-<spot>" is a plain walk there and back. */
export function roundAt(id: string, r: RoundRequest, leave: number): Round | undefined {
  const perMin = r.metres !== undefined ? 1000 / runPace[r.pace] : speed[r.pace] * 60;
  let shape: Shape | undefined;
  if (id.startsWith('to-')) {
    const spot = spotById(id.slice(3));
    // The same route the plan shows, from the shared graph. The simulation's map stands in only when
    // the shared graph has no allowed route.
    const shared = routes.walk(nodeOf(r.place), sharedSpot(spot.spotId).nodeId, paceMPerMin(r.pace), r.stepFree);
    const walk = shared ? { metres: shared.metres, path: shared.path } : walkTo(r.place, spot, r.stepFree);
    shape = {
      id,
      name: spot.name,
      metres: 2 * walk.metres,
      again: 1,
      parts: [
        { name: 'To ' + spot.the, path: walk.path, stop: spot },
        { name: 'Back to ' + r.place, path: [...walk.path].reverse() },
      ],
    };
  } else {
    const target = r.metres ?? Math.max(1, r.minutes! * perMin);
    shape = shapes(r.place, r.stepFree, Math.round(target)).find((s) => s.id === id);
  }
  return shape && { ...outing(shape, r, leave, perMin), departures: [] };
}
/** Sunny minutes between leaving and a given minute. */
export const sunSoFar = (r: Round, minute: number) =>
  r.strip.reduce((n, s) => n + (s.lit ? Math.max(0, Math.min(minute, s.end) - s.start) : 0), 0);

/* ------------------------------------------------------------------- dates */

/** Wall-clock time in Bengaluru, whatever the device's own zone. */
export const bengaluruNow = () => {
  const d = new Date(Date.now() + 19800000);
  return { date: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
};
export const addDays = (date: string, n: number) =>
  new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const clock = (m: number) => {
  m = ((Math.round(m) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return ((h + 11) % 12) + 1 + ':' + String(m % 60).padStart(2, '0') + (h < 12 ? ' am' : ' pm');
};
export const duration = (m: number) => {
  const h = Math.floor(m / 60);
  return [h ? h + ' h' : '', m % 60 || !h ? (m % 60) + ' min' : ''].filter(Boolean).join(' ');
};

// Nobody in the sample group needs a step-free route: the planner counts a path as step-free only once
// it has been walked and checked, and no route to a bench has been checked yet.
export const defaultFriends = (): Friend[] => [
  { id: 'asha', name: 'Asha', place: 'Maple Hostel', from: 485, until: 540, pace: 'Leisure', stepFree: false },
  { id: 'kabir', name: 'Kabir', place: 'Cedar Hostel', from: 491, until: 540, pace: 'Normal', stepFree: false },
  { id: 'riya', name: 'Riya', place: 'Pine Hostel', from: 490, until: 535, pace: 'Brisk', stepFree: false },
];
