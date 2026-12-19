/**
 * How late can each friend be?
 *
 *   delayRoom(request, intervals, graph, spots) -> { spotId, friends: DelayRoom[] }
 *
 * For each friend, on top of any delay they already have:
 *   keepMin  the most minutes late with the plan's bench still giving the full break,
 *   anyMin   the most minutes late with some bench still giving the full break,
 *   nextSpotId  the bench the planner moves the group to one minute after keepMin.
 *
 * Why there is one clear cut-off: a friend's delay d only moves their own arrival,
 * arrive_i + d. An option fits when max(arrivals, sun start, opening) + break is no later
 * than min(leave-by times, sun end, closing), and only the arrival side grows with d.
 * So each option fits for every d up to its own limit and for none after it, and a bench
 * (or the whole park) fits for every d up to the largest limit among its options. The limits
 * are found by binary search with the planner's own evaluateOptions, so they always agree
 * with plan() and applyDelay().
 *
 * Pure, like plan(): no file reads, no clock, no randomness.
 */
import type { Graph, PlanRequest, Spot, SunInterval } from "../contract/types.js";
import { evaluateOptions, friendReaches, groupWord, minutesWord, planDetailed, setOffMin } from "./plan.js";

export interface DelayRoom {
  name: string;
  /** Extra minutes late with the plan's bench still giving the full break. Null when no bench works now. */
  keepMin: number | null;
  /** Extra minutes late with some bench still giving the full break. Null when no bench works now. */
  anyMin: number | null;
  /** The bench the group moves to one minute after keepMin, or null when none fits then. */
  nextSpotId: string | null;
  explanation: string;
}

/** The largest d in [0, hi] for which fits(d) holds, given fits(0). fits must hold up to some d and fail after it. */
function lastFit(hi: number, fits: (d: number) => boolean): number {
  let lo = 0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function delayRoom(request: PlanRequest, intervals: SunInterval[], graph: Graph, spots: Spot[]):
  { spotId: string | null; friends: DelayRoom[] } {
  const base = planDetailed(request, intervals, graph, spots).plan; // also checks the request
  const names = request.friends.map((f) => f.name);
  const who = groupWord(names.length);
  const nameOf = (spotId: string) => spots.find((s) => s.spotId === spotId)?.name ?? spotId;
  const noBench = `no bench gives ${who} ${request.breakMin} sunny minutes`;

  if (base.status !== "ok") {
    return {
      spotId: null,
      friends: names.map((name) => ({ name, keepMin: null, anyMin: null, nextSpotId: null, explanation: `Even on time, ${noBench}.` })),
    };
  }
  const spotId = base.spotId!;
  const reaches = friendReaches(request, graph); // delays do not change routes
  const later = (i: number, d: number): PlanRequest => ({
    ...request,
    friends: request.friends.map((f, j) => (j === i ? { ...f, delayMin: f.delayMin + d } : f)),
  });
  const fits = (i: number, d: number, only: string | null) =>
    evaluateOptions(later(i, d), reaches.to, intervals, spots, reaches.home).some((o) => o.feasible && (only === null || o.spot.spotId === only));

  const friends = request.friends.map((f, i): DelayRoom => {
    // Later than this and they could not be home by their deadline even with no break at all.
    const hi = Math.max(0, f.deadlineMin - setOffMin(f));
    const keepMin = lastFit(hi, (d) => fits(i, d, spotId));
    const anyMin = keepMin === hi ? keepMin : lastFit(hi, (d) => d <= keepMin || fits(i, d, null));
    const nextSpotId =
      anyMin > keepMin ? planDetailed({ ...later(i, keepMin + 1), currentSpotId: spotId }, intervals, graph, spots).plan.spotId : null;

    const name = f.name;
    const here = nameOf(spotId);
    const first =
      keepMin === 0
        ? `${name} needs to be on time for ${here}.`
        : `${name} can be up to ${minutesWord(keepMin)} late and ${here} still works.`;
    const explanation =
      nextSpotId === null
        ? `${first} Any later and ${noBench}.`
        : `${first} Later than that, the group moves to ${nameOf(nextSpotId)}. ` +
          `Up to ${minutesWord(anyMin)} late, a bench still works. Any later and ${noBench}.`;
    return { name, keepMin, anyMin, nextSpotId, explanation };
  });
  return { spotId, friends };
}
