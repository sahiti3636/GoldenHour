/**
 * The plan Lambda's logic, with no AWS calls, so it runs in tests. Plans come from the app's own
 * sharedPlan/sharedLate (app/src/model.ts), which build the request with plannerRequest and call the
 * team planner's planDetailed and applyDelay unchanged.
 */
import * as M from '../../../app/src/model.ts';
import type { Plan } from '../../../contract/types.ts';

/** The stored fields this Lambda reads. */
export type GroupRow = {
  id: string;
  name: string;
  date: string;
  breakMin: number;
  mode?: M.Mode | null;
  runKm?: number | null;
  currentSpotId?: string | null;
};
export type MemberRow = {
  id: string;
  friendId: string;
  name: string;
  place: string;
  from: number;
  until: number;
  pace?: M.Pace | null;
  stepFree: boolean;
  delayMin?: number | null;
  /** Who owns the row: "sub::username". */
  owner?: string | null;
  createdAt?: string;
};

/** What the app shows and every phone receives. Saved as PlanRecord.plan. */
export type SharedPlan = {
  reason: 'replan' | 'late';
  /** On a late report: who, and how many more minutes. */
  late: { friendId: string; minutes: number } | null;
  /** Each friend's total delay in minutes, by friend id. */
  delays: Record<string, number>;
  /** The app's spot id ("courtyard"), or null on a shortfall without a bench. */
  spot: string | null;
  plan: Plan;
};

const byCreated = (a: MemberRow, b: MemberRow) => ((a.createdAt ?? '') < (b.createdAt ?? '') ? -1 : (a.createdAt ?? '') > (b.createdAt ?? '') ? 1 : 0);

/** The group as the app's Request, in the same friend order every phone uses. */
export function requestOf(group: GroupRow, members: MemberRow[]) {
  const rows = [...members].sort(byCreated);
  const request: M.Request = {
    date: group.date,
    breakMin: group.breakMin,
    mode: group.mode ?? 'break',
    runKm: group.runKm ?? 2,
    friends: rows.map((m) => ({ id: m.friendId, name: m.name, place: m.place, from: m.from, until: m.until, pace: m.pace ?? 'Normal', stepFree: m.stepFree })),
    delay: null,
    reports: [],
  };
  const delays = Object.fromEntries(rows.filter((m) => m.delayMin).map((m) => [m.friendId, m.delayMin!]));
  return { request, delays, rows };
}

/** replan: the planner's choice, keeping the agreed bench while it still fits. */
export function replan(group: GroupRow, members: MemberRow[]): SharedPlan {
  const { request, delays } = requestOf(group, members);
  if (!request.friends.length) throw new Error('This group has nobody in it yet.');
  const { plan } = M.sharedPlan(request, group.currentSpotId ?? null, delays);
  return { reason: 'replan', late: null, delays, spot: M.spotByShared(plan.spotId)?.id ?? null, plan };
}

/** runningLate: one friend leaves `minutes` later. */
export function runningLate(group: GroupRow, members: MemberRow[], memberId: string, minutes: number): SharedPlan {
  const { request, delays, rows } = requestOf(group, members);
  const row = rows.find((m) => m.id === memberId);
  if (!row) throw new Error('That person is not in this group.');
  const { plan } = M.sharedLate(request, group.currentSpotId ?? null, delays, row.friendId, minutes);
  return {
    reason: 'late',
    late: { friendId: row.friendId, minutes },
    delays: { ...delays, [row.friendId]: (delays[row.friendId] ?? 0) + minutes },
    spot: M.spotByShared(plan.spotId)?.id ?? null,
    plan,
  };
}

/**
 * Each member's time to leave home, by Member id, for the "time to leave" email. Leaving then, they
 * arrive as the break starts: their own start (free-from time plus any delay) moved later by the
 * minutes they would otherwise wait at the bench. None on a shortfall.
 */
export function leaveTimes(group: GroupRow, members: MemberRow[], shared: SharedPlan): Record<string, number> {
  const { plan } = shared;
  if (plan.status !== 'ok' || plan.meetMin == null) return {};
  const { rows } = requestOf(group, members);
  const out: Record<string, number> = {};
  rows.forEach((m, i) => {
    const f = plan.friends[i];
    if (!f) return;
    const start = m.from + (shared.delays[m.friendId] ?? 0);
    out[m.id] = start + Math.max(0, plan.meetMin! - f.arriveMin);
  });
  return out;
}
