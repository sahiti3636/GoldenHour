/**
 * The Dhoop group planner.
 *
 *   plan(request, intervals, graph, spots) -> Plan
 *
 * Pure: data in, data out. No file reads, no clock, no randomness, no AWS SDK,
 * no Date. Times are whole minutes after local midnight.
 *
 * For each spot, and for each sunny interval of that spot separately, and for
 * each of the spot's opening intervals separately:
 *
 *   arrive_i   = departMin_i + delayMin_i + minutesTo(spot)
 *   walkBack_i = minutesTo(spot)                 (same route reversed)
 *   leaveBy_i  = deadlineMin_i - walkBack_i
 *   start      = max(all arrive_i, sun.startMin, open.startMin)
 *   end        = min(all leaveBy_i, sun.endMin, open.endMin)
 *   available  = end - start
 *   feasible   = available >= breakMin
 *   spare      = available - breakMin
 *
 * Sunny intervals are never added together across a shaded gap.
 *
 * Choosing among feasible options:
 *  1. The current spot (request.currentSpotId), if it still fits.
 *  2. Otherwise the "checked" tier (Spot and SunInterval both checked), then
 *     the low-confidence tier, each ordered by earliest start, then most
 *     spare minutes, then spotId ascending.
 * Spots are dropped when any friend has no allowed route, when known seats
 * are fewer than the group, or when there is no sun record for the date.
 */
import type { FriendPlan, Graph, Plan, PlanRequest, Spot, SunInterval } from "../contract/types.js";
import { buildIndex, pathTo, travelFrom, type Reach } from "./route.js";

type Limit = NonNullable<Plan["limit"]>;

interface FriendTiming { arriveMin: number; walkBackMin: number; leaveByMin: number }

/** One (spot, sunny interval, opening interval) combination. */
export interface Option {
  spot: Spot;
  startMin: number;
  endMin: number;
  available: number;
  feasible: boolean;
  spare: number;
  limit: Limit;
  /** Both the Spot and its SunInterval are "checked". */
  checked: boolean;
  friends: FriendTiming[];
}

// ---------------------------------------------------------------- validation

function validate(request: PlanRequest, graph: Graph): void {
  if (!request || !Array.isArray(request.friends) || request.friends.length === 0) {
    throw new Error("Plan request has no friends: at least one person is needed");
  }
  if (!Number.isFinite(request.breakMin) || request.breakMin <= 0) {
    throw new Error(`Break length must be more than 0 minutes, got ${request.breakMin}`);
  }
  const nodeIds = new Set(graph.nodes.map((n) => n.nodeId));
  const names = new Set<string>();
  for (const f of request.friends) {
    if (names.has(f.name)) throw new Error(`Two friends are both called "${f.name}": names must be unique`);
    names.add(f.name);
    if (!nodeIds.has(f.startNodeId)) throw new Error(`${f.name}'s start point "${f.startNodeId}" is not in the graph`);
    if (f.deadlineMin < f.departMin) {
      throw new Error(`${f.name}'s deadline (${f.deadlineMin}) is earlier than their departure (${f.departMin})`);
    }
    if (!Number.isFinite(f.delayMin) || f.delayMin < 0) throw new Error(`${f.name}'s delay must be 0 or more minutes, got ${f.delayMin}`);
  }
}

// ---------------------------------------------------------------- options

/** Sun records for this date, by spotId. A spot with no record is not sunny. */
function sunBySpot(intervals: SunInterval[], date: string): Map<string, SunInterval> {
  const out = new Map<string, SunInterval>();
  for (const s of intervals) {
    if (s.date !== date) continue;
    if (out.has(s.spotId)) throw new Error(`Two sun records for ${s.spotId} on ${date}: expected one`);
    out.set(s.spotId, s);
  }
  return out;
}

/** What fixes `end`. On a tie: a friend's deadline, then shade, then closing. */
function limitOf(end: number, leaveBys: number[], names: string[], sunEnd: number): Limit {
  const i = leaveBys.findIndex((x) => x === end);
  if (i >= 0) return { kind: "deadline", friend: names[i] };
  if (sunEnd === end) return { kind: "shade" };
  return { kind: "closing" };
}

/** Every option for every reachable spot, in spotId order. */
export function evaluateOptions(request: PlanRequest, reaches: Map<string, Reach>[], intervals: SunInterval[], spots: Spot[]): Option[] {
  const sun = sunBySpot(intervals, request.date);
  const names = request.friends.map((f) => f.name);
  const out: Option[] = [];
  const ordered = [...spots].sort((a, b) => (a.spotId < b.spotId ? -1 : a.spotId > b.spotId ? 1 : 0));
  for (const spot of ordered) {
    // Drop the spot if any friend has no allowed route to it.
    const minutes = reaches.map((r) => r.get(spot.nodeId)?.minutes);
    if (minutes.some((m) => m === undefined)) continue;
    // Too few seats for the group. Unknown seats (null) are kept.
    if (spot.seats !== null && spot.seats < request.friends.length) continue;
    const record = sun.get(spot.spotId);
    if (!record) continue;

    const friends: FriendTiming[] = request.friends.map((f, i) => {
      const walk = minutes[i]!;
      return { arriveMin: f.departMin + f.delayMin + walk, walkBackMin: walk, leaveByMin: f.deadlineMin - walk };
    });
    const latestArrive = Math.max(...friends.map((t) => t.arriveMin));
    const earliestLeave = Math.min(...friends.map((t) => t.leaveByMin));
    const checked = spot.confidence === "checked" && record.confidence === "checked";

    for (const s of record.intervals) {
      for (const open of spot.openIntervals) {
        const startMin = Math.max(latestArrive, s.startMin, open.startMin);
        const endMin = Math.min(earliestLeave, s.endMin, open.endMin);
        const available = endMin - startMin;
        out.push({
          spot, startMin, endMin, available,
          feasible: available >= request.breakMin,
          spare: available - request.breakMin,
          limit: limitOf(endMin, friends.map((t) => t.leaveByMin), names, s.endMin),
          checked, friends,
        });
      }
    }
  }
  return out;
}

/** Earliest start, then the most spare minutes, then spotId ascending. */
export function compareOptions(a: Option, b: Option): number {
  if (a.startMin !== b.startMin) return a.startMin - b.startMin;
  if (a.spare !== b.spare) return b.spare - a.spare;
  return a.spot.spotId < b.spot.spotId ? -1 : a.spot.spotId > b.spot.spotId ? 1 : 0;
}

// ---------------------------------------------------------------- output

export function formatTime(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m % 60).padStart(2, "0")} ${h24 < 12 ? "am" : "pm"}`;
}

function friendPlans(request: PlanRequest, reaches: Map<string, Reach>[], o: Option): FriendPlan[] {
  return request.friends.map((f, i) => {
    const routeTo = pathTo(reaches[i], o.spot.nodeId)!;
    return {
      name: f.name,
      arriveMin: o.friends[i].arriveMin,
      walkBackMin: o.friends[i].walkBackMin,
      leaveByMin: o.friends[i].leaveByMin,
      routeTo,
      routeBack: [...routeTo].reverse(),
    };
  });
}

function okPlan(request: PlanRequest, reaches: Map<string, Reach>[], o: Option): Plan {
  return {
    status: "ok",
    spotId: o.spot.spotId,
    meetMin: o.startMin,
    leaveByMin: o.endMin,
    spareMin: o.spare,
    bestBreakMin: null,
    limit: o.limit,
    lowConfidence: !o.checked,
    changed: request.currentSpotId !== null && request.currentSpotId !== o.spot.spotId,
    explanation: `Meet at ${o.spot.name} at ${formatTime(o.startMin)}. You can stay until ${formatTime(o.endMin)}.`,
    friends: friendPlans(request, reaches, o),
  };
}

// ---------------------------------------------------------------- plan

export function plan(request: PlanRequest, intervals: SunInterval[], graph: Graph, spots: Spot[]): Plan {
  validate(request, graph);
  const ix = buildIndex(graph);
  // One search per friend, not one per bench.
  const reaches = request.friends.map((f) => travelFrom(ix, f.startNodeId, f.paceMPerMin, f.stepFree));
  const options = evaluateOptions(request, reaches, intervals, spots);

  const feasible = options.filter((o) => o.feasible).sort(compareOptions);
  if (feasible.length > 0) {
    // Keep the current spot while it still fits, even if another now ranks higher.
    const current = feasible.find((o) => o.spot.spotId === request.currentSpotId);
    if (current) return okPlan(request, reaches, current);
    // Prefer spots whose Spot and SunInterval are both checked; fall back to low confidence.
    const checked = feasible.filter((o) => o.checked);
    return okPlan(request, reaches, checked.length > 0 ? checked[0] : feasible[0]);
  }

  return {
    status: "shortfall",
    spotId: null, meetMin: null, leaveByMin: null, spareMin: null,
    bestBreakMin: 0, limit: null, lowConfidence: false,
    changed: request.currentSpotId !== null,
    explanation: `No bench gives everyone ${request.breakMin} sunny minutes.`,
    friends: [],
  };
}
