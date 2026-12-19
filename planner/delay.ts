/**
 * Replanning when a friend is late.
 *
 *   applyDelay(request, friendName, minutes, intervals, graph, spots) -> { request, plan }
 *
 * Adds `minutes` to that friend's delayMin, leaves currentSpotId as it was,
 * and calls plan(). The current bench is kept while the full break still fits;
 * otherwise the next bench that works is proposed, or the plan says what
 * falls short. The updated request is returned so the caller can store it.
 *
 * Pure, like plan(): the input request is not changed.
 */
import type { Graph, Plan, PlanRequest, Spot, SunInterval } from "../contract/types.js";
import { capitalise, formatTime, minutesWord, planDetailed, setOffMin, walkHomePhrase, type Option } from "./plan.js";

/** "The garden is sunny until 8:42 am, and Asha's 8-minute walk home sets 8:40 am." */
function newSpotSentence(o: Option, names: string[]): string {
  const name = capitalise(o.spot.name);
  if (o.limit.kind === "deadline") {
    return `${name} is sunny until ${formatTime(o.sunEndMin)}, and ${walkHomePhrase(o, names)} sets ${formatTime(o.endMin)}.`;
  }
  if (o.limit.kind === "shade") return `${name} is sunny until ${formatTime(o.endMin)}.`;
  return `${name} is sunny until ${formatTime(o.sunEndMin)}, and the park closes at ${formatTime(o.endMin)}.`;
}

/** The old spot's best remaining window: most available time, then earliest start. */
function bestAt(options: Option[], spotId: string): Option | undefined {
  return options
    .filter((o) => o.spot.spotId === spotId)
    .sort((a, b) => b.available - a.available || a.startMin - b.startMin)[0];
}

export function applyDelay(request: PlanRequest, friendName: string, minutes: number,
  intervals: SunInterval[], graph: Graph, spots: Spot[]): { request: PlanRequest; plan: Plan } {
  if (!Number.isFinite(minutes)) throw new Error(`Delay must be a number of minutes, got ${minutes}`);
  const idx = request.friends.findIndex((f) => f.name === friendName);
  if (idx < 0) throw new Error(`No friend called "${friendName}" in this group`);

  const updated: PlanRequest = {
    ...request,
    friends: request.friends.map((f, i) => (i === idx ? { ...f, delayMin: f.delayMin + minutes } : { ...f })),
  };
  const { plan, options } = planDetailed(updated, intervals, graph, spots);
  const friend = updated.friends[idx];
  const names = updated.friends.map((f) => f.name);
  // "leaves home at 8:20 am", or for someone already on the way, "walks on at 8:20 am".
  const leaves = `${friend.checkpoint ? "walks on" : "leaves home"} at ${formatTime(setOffMin(friend))}`;

  let explanation: string;
  if (request.currentSpotId === null) {
    // Nothing was agreed yet: say who is late, then the plan itself.
    explanation = `${friend.name} now ${leaves}. ${plan.explanation}`;
  } else if (plan.status === "ok" && !plan.changed) {
    // Same bench, new times.
    const me = plan.friends[idx];
    explanation =
      `${capitalise(spotName(spots, plan.spotId!))} still works with ${friend.name} arriving at ${formatTime(me.arriveMin)}. ` +
      `Meet at ${formatTime(plan.meetMin!)} and stay until ${formatTime(plan.leaveByMin!)}, ` +
      `with ${minutesWord(plan.spareMin!)} to spare.`;
  } else {
    // The current bench no longer fits: say why in numbers, then what replaces it.
    const old = bestAt(options, request.currentSpotId);
    const oldName = spotName(spots, request.currentSpotId);
    let why: string;
    if (!old) {
      why = `${friend.name} now ${leaves}, and ${oldName} can no longer be used.`;
    } else {
      const left = old.available > 0 ? `${old.available} sunny minute${old.available === 1 ? "" : "s"}` : "no sunny time";
      why = `${friend.name} now arrives at ${formatTime(old.friends[idx].arriveMin)}, leaving ${left} at ${oldName}.`;
    }
    if (plan.status === "ok") {
      const chosen = options.find((o) => o.spot.spotId === plan.spotId && o.startMin === plan.meetMin && o.endMin === plan.leaveByMin)!;
      explanation = `${why} ${newSpotSentence(chosen, names)} Meet there at ${formatTime(plan.meetMin!)}.` + (plan.fairNote ? ` ${plan.fairNote}` : "");
    } else {
      explanation = `${why} ${plan.explanation}`;
    }
  }
  return { request: updated, plan: { ...plan, explanation } };
}

function spotName(spots: Spot[], spotId: string): string {
  return spots.find((s) => s.spotId === spotId)?.name ?? "the current bench";
}
