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
  /** Benches found taken (shared ids), on the day `takenDate`. */
  takenSpotIds?: string[] | null;
  takenDate?: string | null;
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
  /** The longest walk this friend is comfortable with, each way, in minutes. */
  maxWalk?: number | null;
  /** Who owns the row: "sub::username". */
  owner?: string | null;
  /** True once a signed-in person has said "this is me". */
  claimed?: boolean | null;
  createdAt?: string;
};

/** What the app shows and every phone receives. Saved as PlanRecord.plan. */
export type SharedPlan = {
  reason: 'replan' | 'late' | 'taken';
  /** On a late report: who, and how many more minutes. */
  late: { friendId: string; minutes: number } | null;
  /**
   * On "bench taken": the app's id of the taken bench, who tapped (friend id, or null), the friends
   * already there (they walk over from it), and the extra walking for the whole group in metres.
   */
  taken?: { spot: string; by: string | null; atBench: string[]; extraM: number } | null;
  /** Benches found taken that day (shared ids). Every plan leaves them out. */
  takenSpots?: string[];
  /** Each friend's total delay in minutes, by friend id. */
  delays: Record<string, number>;
  /** The app's spot id ("courtyard"), or null on a shortfall without a bench. */
  spot: string | null;
  plan: Plan;
};

const byCreated = (a: MemberRow, b: MemberRow) => ((a.createdAt ?? '') < (b.createdAt ?? '') ? -1 : (a.createdAt ?? '') > (b.createdAt ?? '') ? 1 : 0);

/** The benches found taken on the group's day. Marks from another day no longer count. */
export const takenOf = (group: GroupRow) => (group.takenDate === group.date ? [...(group.takenSpotIds ?? [])] : []);

/**
 * The group as the app's Request, in the same friend order every phone uses. `reports`: the group's
 * shade answers from sun checks on its day; each hides that bench's sun for a while (M.REPORT_MIN).
 */
export function requestOf(group: GroupRow, members: MemberRow[], reports: M.Report[] = []) {
  const rows = [...members].sort(byCreated);
  const request: M.Request = {
    date: group.date,
    breakMin: group.breakMin,
    mode: group.mode ?? 'break',
    runKm: group.runKm ?? 2,
    friends: rows.map((m) => ({
      id: m.friendId, name: m.name, place: m.place, from: m.from, until: m.until, pace: m.pace ?? 'Normal', stepFree: m.stepFree, maxWalk: m.maxWalk ?? null,
    })),
    delay: null,
    reports,
    taken: takenOf(group),
  };
  const delays = Object.fromEntries(rows.filter((m) => m.delayMin).map((m) => [m.friendId, m.delayMin!]));
  return { request, delays, rows };
}

/** replan: the planner's choice, keeping the agreed bench while it still fits. */
export function replan(group: GroupRow, members: MemberRow[], reports: M.Report[] = []): SharedPlan {
  const { request, delays } = requestOf(group, members, reports);
  if (!request.friends.length) throw new Error('This group has nobody in it yet.');
  const { plan } = M.sharedPlan(request, group.currentSpotId ?? null, delays);
  return { reason: 'replan', late: null, delays, spot: M.spotByShared(plan.spotId)?.id ?? null, plan, takenSpots: takenOf(group) };
}

/** runningLate: one friend leaves `minutes` later. */
export function runningLate(group: GroupRow, members: MemberRow[], memberId: string, minutes: number, reports: M.Report[] = []): SharedPlan {
  const { request, delays, rows } = requestOf(group, members, reports);
  const row = rows.find((m) => m.id === memberId);
  if (!row) throw new Error('That person is not in this group.');
  const { plan } = M.sharedLate(request, group.currentSpotId ?? null, delays, row.friendId, minutes);
  return {
    reason: 'late',
    late: { friendId: row.friendId, minutes },
    delays: { ...delays, [row.friendId]: (delays[row.friendId] ?? 0) + minutes },
    spot: M.spotByShared(plan.spotId)?.id ?? null,
    plan,
    takenSpots: takenOf(group),
  };
}

/**
 * benchTaken: the agreed bench is taken. The app's benchTaken() picks the bench that still gives
 * everyone the full break with the least extra walking; those already at the bench walk over from it.
 * `reporter` is the friend id of the person who tapped; `now` is the time of the tap (minutes after
 * midnight in India) when the group meets today, else null (the planned meeting time is used).
 * `added`: minutes to add to each friend's delay, so later plans keep timing them from where they are.
 */
export function benchTaken(group: GroupRow, members: MemberRow[], reporter: string | null, now: number | null, reports: M.Report[] = []) {
  const { request, delays } = requestOf(group, members, reports);
  const from = M.spotByShared(group.currentSpotId ?? null);
  if (!from) throw new Error('There is no agreed bench yet.');
  const move = M.benchTaken({ ...request, delays }, from, { reporter, now });
  const total = { ...delays };
  for (const [id, m] of Object.entries(move.added)) total[id] = (total[id] ?? 0) + m;
  const shared: SharedPlan = {
    reason: 'taken',
    late: null,
    taken: {
      spot: from.id,
      by: reporter,
      atBench: move.atBench,
      extraM: Object.values(move.extraM).reduce((a, b) => a + b, 0),
    },
    delays: total,
    spot: move.to?.id ?? null,
    plan: move.plan,
    takenSpots: [...new Set([...takenOf(group), from.spotId])],
  };
  return { shared, added: move.added };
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
    // Nobody already at the taken bench needs a "time to leave" email.
    if (!f || shared.taken?.atBench.includes(m.friendId)) return;
    const start = m.from + (shared.delays[m.friendId] ?? 0);
    out[m.id] = start + Math.max(0, plan.meetMin! - f.arriveMin);
  });
  return out;
}

/** A stored sun check (the SunCheck table, without its keys). */
export type CheckRow = { spotId: string; date: string; minute: number; saw: M.Seen; predicted: M.Seen; edgeAt: number | null; source: string; by: string | null };

/**
 * checkSun: what someone saw at a bench, with the prediction for this minute. `spotId` is the shared
 * bench id; only the app's benches can be checked. Null when the bench is not one of them.
 */
export function sunCheck(spotId: string, saw: string, date: string, minute: number, by: string | null) {
  const spot = M.spots.find((s) => s.spotId === spotId);
  if (!spot || (saw !== 'sun' && saw !== 'shade')) return null;
  const c = M.makeCheck(spot, date, minute, saw);
  const row: CheckRow = { spotId, date, minute, saw, predicted: c.predicted, edgeAt: c.edgeAt, source: c.source, by };
  return { row, verdict: M.verdict(c), spot };
}

/** The shade answers among a group's sun checks on `date`, as the planner's reports. */
export const shadeReports = (checks: CheckRow[], date: string): M.Report[] =>
  checks
    .filter((c) => c.saw === 'shade' && c.date === date)
    .flatMap((c) => {
      const spot = M.spots.find((s) => s.spotId === c.spotId);
      return spot ? [{ spotId: spot.id, date: c.date, minute: c.minute }] : [];
    });
