/**
 * The Golden Hour group planner.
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
 *                (with a checkpoint: checkpoint.atMin + delayMin_i + minutes from the checkpoint)
 *   walkBack_i = minutes from the spot to the friend's home (startNodeId)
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
 *  3. Optional fair walking (request.fairMarginMin): within the tier, the first
 *     option in that order where nobody walks, there and back, more than the
 *     margin beyond their own shortest walk to any option that fits.
 * Spots are dropped when any friend has no allowed route, when a walk either
 * way is longer than that friend's maxWalkMin, when known seats are fewer than
 * the group, or when there is no sun record for the date.
 */
import type { FriendPlan, Graph, Plan, PlanRequest, Spot, SunInterval } from "../contract/types.js";
import { buildIndex, pathTo, travelFrom, type Reach } from "./route.js";

type Limit = NonNullable<Plan["limit"]>;

interface FriendTiming { arriveMin: number; walkToMin: number; walkBackMin: number; leaveByMin: number }

/** One (spot, sunny interval, opening interval) combination. */
export interface Option {
  spot: Spot;
  startMin: number;
  endMin: number;
  available: number;
  feasible: boolean;
  spare: number;
  limit: Limit;
  /** End of this sunny interval and of this opening interval, for explanations. */
  sunEndMin: number;
  openEndMin: number;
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
    if (f.maxWalkMin != null && !(f.maxWalkMin > 0)) throw new Error(`${f.name}'s walking limit must be more than 0 minutes, got ${f.maxWalkMin}`);
    if (f.checkpoint) {
      if (!nodeIds.has(f.checkpoint.nodeId)) throw new Error(`${f.name}'s checkpoint "${f.checkpoint.nodeId}" is not in the graph`);
      if (!Number.isFinite(f.checkpoint.atMin)) throw new Error(`${f.name}'s checkpoint time must be a number of minutes, got ${f.checkpoint.atMin}`);
    }
  }
}

/** A walk longer than the friend's own limit (each way). No limit: never too far. */
const tooFar = (f: PlanRequest["friends"][number], minutes: number) => f.maxWalkMin != null && minutes > f.maxWalkMin;

/** When the friend sets off towards the bench: from home, or from their checkpoint. */
export const setOffMin = (f: PlanRequest["friends"][number]) => (f.checkpoint ? f.checkpoint.atMin : f.departMin) + f.delayMin;

/** Searches from each friend's home, and from each friend's checkpoint (the home search when there is none). */
export function friendReaches(request: PlanRequest, graph: Graph): { to: Map<string, Reach>[]; home: Map<string, Reach>[] } {
  const ix = buildIndex(graph);
  const home = request.friends.map((f) => travelFrom(ix, f.startNodeId, f.paceMPerMin, f.stepFree));
  const to = request.friends.map((f, i) =>
    f.checkpoint && f.checkpoint.nodeId !== f.startNodeId ? travelFrom(ix, f.checkpoint.nodeId, f.paceMPerMin, f.stepFree) : home[i]);
  return { to, home };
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

/**
 * Every option for every reachable spot, in spotId order. `reaches` are the searches each friend walks
 * to the spot on; `home` are the searches from their homes, for the walk back (the same when nobody
 * has a checkpoint).
 */
export function evaluateOptions(request: PlanRequest, reaches: Map<string, Reach>[], intervals: SunInterval[], spots: Spot[],
  home: Map<string, Reach>[] = reaches): Option[] {
  const sun = sunBySpot(intervals, request.date);
  const names = request.friends.map((f) => f.name);
  const out: Option[] = [];
  const ordered = [...spots].sort((a, b) => (a.spotId < b.spotId ? -1 : a.spotId > b.spotId ? 1 : 0));
  for (const spot of ordered) {
    // Drop the spot if any friend has no allowed route to it, or back home from it.
    const minutes = reaches.map((r) => r.get(spot.nodeId)?.minutes);
    const back = home.map((r) => r.get(spot.nodeId)?.minutes);
    if (minutes.some((m) => m === undefined) || back.some((m) => m === undefined)) continue;
    // Drop the spot if it is further than any friend's walking limit, either way.
    if (request.friends.some((f, i) => tooFar(f, minutes[i]!) || tooFar(f, back[i]!))) continue;
    // Too few seats for the group. Unknown seats (null) are kept.
    if (spot.seats !== null && spot.seats < request.friends.length) continue;
    const record = sun.get(spot.spotId);
    if (!record) continue;

    const friends: FriendTiming[] = request.friends.map((f, i) => {
      const walkBack = back[i]!;
      return { arriveMin: setOffMin(f) + minutes[i]!, walkToMin: minutes[i]!, walkBackMin: walkBack, leaveByMin: f.deadlineMin - walkBack };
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
          sunEndMin: s.endMin, openEndMin: open.endMin,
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

// ---------------------------------------------------------------- wording

export function formatTime(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m % 60).padStart(2, "0")} ${h24 < 12 ? "am" : "pm"}`;
}

export const minutesWord = (n: number) => `${n} minute${n === 1 ? "" : "s"}`;
export const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** "you", "both of you", "all three of you", "all 12 of you". */
export function groupWord(n: number): string {
  if (n === 1) return "you";
  if (n === 2) return "both of you";
  return `all ${NUMBER_WORDS[n] ?? n} of you`;
}

/** "Asha's 8-minute walk home" for the friend that sets a deadline limit. */
export function walkHomePhrase(o: Option, names: string[]): string {
  const i = names.indexOf(o.limit.friend!);
  return `${o.limit.friend}'s ${o.friends[i].walkBackMin}-minute walk home`;
}

/** Sentence naming what ends an ok break, e.g. "Asha's 8-minute walk home sets that time." */
function limitSentence(o: Option, names: string[]): string {
  if (o.limit.kind === "deadline") return `${walkHomePhrase(o, names)} sets that time.`;
  if (o.limit.kind === "shade") return "That is when shade reaches the bench.";
  return "That is when the park closes.";
}

/** "shade at 8:33 am", "Asha's 8-minute walk home, which means leaving at 8:40 am", "the park closing at 10:00 am". */
function limitPhrase(o: Option, names: string[]): string {
  if (o.limit.kind === "deadline") return `${walkHomePhrase(o, names)}, which means leaving at ${formatTime(o.endMin)}`;
  if (o.limit.kind === "shade") return `shade at ${formatTime(o.endMin)}`;
  return `the park closing at ${formatTime(o.endMin)}`;
}

// ---------------------------------------------------------------- output

function friendPlans(request: PlanRequest, r: Reaches, o: Option): FriendPlan[] {
  return request.friends.map((f, i) => ({
    name: f.name,
    arriveMin: o.friends[i].arriveMin,
    walkBackMin: o.friends[i].walkBackMin,
    leaveByMin: o.friends[i].leaveByMin,
    // From home, or from the checkpoint; and always back to the friend's own home.
    routeTo: pathTo(r.to[i], o.spot.nodeId)!,
    routeBack: [...pathTo(r.home[i], o.spot.nodeId)!].reverse(),
  }));
}

type Reaches = ReturnType<typeof friendReaches>;

const changedFrom = (request: PlanRequest, spotId: string | null) =>
  request.currentSpotId !== null && request.currentSpotId !== spotId;

/** A friend's walk to the spot and back home, in minutes at their own pace. */
const roundTrip = (o: Option, i: number) => o.friends[i].walkToMin + o.friends[i].walkBackMin;

/**
 * Fair walking (request.fairMarginMin). Each friend's need is their shortest walk there and back
 * among all the options that fit. An option is fair when nobody walks more than the margin beyond
 * their own need. Walks are in minutes at each friend's pace, so a slower walker's longer walks
 * weigh more. From `list`, already in ranking order, the first fair option wins; if none is fair,
 * the first option. The note says why, when the soonest option was passed over.
 */
function fairPick(request: PlanRequest, list: Option[], feasible: Option[]): { pick: Option; note: string | null } {
  const margin = request.fairMarginMin;
  if (margin == null || !(margin >= 0)) return { pick: list[0], note: null };
  const need = request.friends.map((_, i) => Math.min(...feasible.map((o) => roundTrip(o, i))));
  const excess = (o: Option) => request.friends.map((_, i) => roundTrip(o, i) - need[i]);
  const pick = list.find((o) => excess(o).every((x) => x <= margin)) ?? list[0];
  const first = list[0];
  if (pick === first) return { pick, note: null };
  // The friend who would carry the most extra walking at the passed-over spot.
  const ex = excess(first);
  const i = ex.indexOf(Math.max(...ex));
  const longer = roundTrip(first, i) - roundTrip(pick, i);
  const sooner = pick.startMin - first.startMin;
  const lead = sooner > 0
    ? `${capitalise(first.spot.name)} could start ${minutesWord(sooner)} sooner`
    : `${capitalise(first.spot.name)} would also work`;
  return { pick, note: `${lead}, but ${request.friends[i].name}'s walk there and back would be ${minutesWord(longer)} longer.` };
}

function okPlan(request: PlanRequest, reaches: Reaches, o: Option, fairNote: string | null = null): Plan {
  const names = request.friends.map((f) => f.name);
  return {
    status: "ok",
    spotId: o.spot.spotId,
    meetMin: o.startMin,
    leaveByMin: o.endMin,
    spareMin: o.spare,
    bestBreakMin: null,
    limit: o.limit,
    lowConfidence: !o.checked,
    changed: changedFrom(request, o.spot.spotId),
    explanation:
      `Meet at ${o.spot.name} at ${formatTime(o.startMin)}. You can stay until ${formatTime(o.endMin)}. ${limitSentence(o, names)}` +
      (fairNote ? ` ${fairNote}` : ""),
    friends: friendPlans(request, reaches, o),
    ...(fairNote ? { fairNote } : {}),
  };
}

/** Largest available time first, then earliest start, then spotId. */
function compareShortfall(a: Option, b: Option): number {
  if (a.available !== b.available) return b.available - a.available;
  return compareOptions(a, b);
}

/** Why no option has any time at all, in one plain sentence. */
function nothingFitsReason(request: PlanRequest, r: Reaches, intervals: SunInterval[], spots: Spot[]): string {
  const n = request.friends.length;
  const who = groupWord(n);
  // A spot is usable by a friend when they can walk to it and back home from it.
  const reaches = r.to.map((to, i) => ({ has: (id: string) => to.has(id) && r.home[i].has(id) }));
  const stuck = request.friends.filter((_, i) => !spots.some((s) => reaches[i].has(s.nodeId)));
  if (stuck.length > 0) {
    const f = stuck[0];
    return f.stepFree
      ? `${f.name} needs a step-free route, and no path to a bench has been checked as step-free yet.`
      : `${f.name} has no walking route to any bench.`;
  }
  // Within the friend's own walking limit, both ways.
  const near = (i: number, s: Spot) => {
    const f = request.friends[i];
    return !tooFar(f, r.to[i].get(s.nodeId)!.minutes) && !tooFar(f, r.home[i].get(s.nodeId)!.minutes);
  };
  const far = request.friends.findIndex((_, i) => !spots.some((s) => reaches[i].has(s.nodeId) && near(i, s)));
  if (far >= 0) {
    const f = request.friends[far];
    return `${f.name} can walk up to ${minutesWord(f.maxWalkMin!)} each way, and no bench is that close.`;
  }
  const together = spots.filter((s) => reaches.every((r, i) => r.has(s.nodeId) && near(i, s)));
  if (together.length === 0) {
    return request.friends.some((f) => f.maxWalkMin != null)
      ? `No bench is within the walks ${who} are comfortable with.`
      : `No bench can be reached by ${who} on routes you can use.`;
  }
  const seated = together.filter((s) => s.seats === null || s.seats >= n);
  if (seated.length === 0) return `No bench that ${who} can reach has seats for ${NUMBER_WORDS[n] ?? n}.`;
  const sunny = new Set(intervals.filter((x) => x.date === request.date).map((x) => x.spotId));
  if (!seated.some((s) => sunny.has(s.spotId))) return `There is no sunlight information for these benches on ${request.date} yet.`;
  return `No bench has any sunny time that ${who} can share before you need to head home.`;
}

function shortfallPlan(request: PlanRequest, reaches: Reaches, options: Option[], intervals: SunInterval[], spots: Spot[]): Plan {
  const names = request.friends.map((f) => f.name);
  const who = groupWord(names.length);
  const best = options.filter((o) => o.available > 0).sort(compareShortfall)[0];
  if (!best) {
    return {
      status: "shortfall",
      spotId: null, meetMin: null, leaveByMin: null, spareMin: null,
      bestBreakMin: 0, limit: null, lowConfidence: false,
      changed: changedFrom(request, null),
      explanation: nothingFitsReason(request, reaches, intervals, spots),
      friends: [],
    };
  }
  return {
    status: "shortfall",
    spotId: best.spot.spotId,
    // The best window is given so the app can offer it; the requested break is never shortened here.
    meetMin: best.startMin,
    leaveByMin: best.endMin,
    spareMin: null,
    bestBreakMin: best.available,
    limit: best.limit,
    lowConfidence: !best.checked,
    changed: changedFrom(request, best.spot.spotId),
    explanation:
      `No bench gives ${who} ${request.breakMin} sunny minutes. ` +
      `The best is ${minutesWord(best.available)} at ${best.spot.name}, limited by ${limitPhrase(best, names)}.`,
    friends: friendPlans(request, reaches, best),
  };
}

// ---------------------------------------------------------------- plan

/** The plan plus the evaluated options, for applyDelay's explanations. */
export function planDetailed(request: PlanRequest, intervals: SunInterval[], graph: Graph, spots: Spot[]):
  { plan: Plan; options: Option[] } {
  validate(request, graph);
  // One search per friend (two with a checkpoint), not one per bench.
  const reaches = friendReaches(request, graph);
  const options = evaluateOptions(request, reaches.to, intervals, spots, reaches.home);

  const feasible = options.filter((o) => o.feasible).sort(compareOptions);
  if (feasible.length > 0) {
    // Keep the current spot while it still fits, even if another now ranks higher.
    const current = feasible.find((o) => o.spot.spotId === request.currentSpotId);
    if (current) return { plan: okPlan(request, reaches, current), options };
    // Prefer spots whose Spot and SunInterval are both checked; fall back to low confidence.
    // Within that, fair walking (when asked for) passes over a spot where someone walks far more than they need to.
    const checked = feasible.filter((o) => o.checked);
    const { pick, note } = fairPick(request, checked.length > 0 ? checked : feasible, feasible);
    return { plan: okPlan(request, reaches, pick, note), options };
  }
  return { plan: shortfallPlan(request, reaches, options, intervals, spots), options };
}

export function plan(request: PlanRequest, intervals: SunInterval[], graph: Graph, spots: Spot[]): Plan {
  return planDetailed(request, intervals, graph, spots).plan;
}
