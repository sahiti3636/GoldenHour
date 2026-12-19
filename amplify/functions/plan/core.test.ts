/**
 * Offline check of the plan Lambda with the app's default demo group on 17 December 2026:
 * the courtyard first; Kabir 6 minutes late moves the group to the central walk.
 * Run: npm run test:backend (bundles with the .geojson loader, then runs with Node).
 */
import assert from 'node:assert/strict';
import * as M from '../../../app/src/model.ts';
import { benchTaken, leaveTimes, replan, runningLate, takenOf, type GroupRow, type MemberRow } from './core.ts';

const group: GroupRow = { id: 'g1', name: 'Chai before class', date: '2026-12-17', breakMin: 10, mode: 'break', runKm: 2, currentSpotId: null };
const members: MemberRow[] = M.defaultFriends().map((f, i) => ({
  id: 'row-' + f.id,
  friendId: f.id,
  name: f.name,
  place: f.place,
  from: f.from,
  until: f.until,
  pace: f.pace,
  stepFree: f.stepFree,
  delayMin: 0,
  createdAt: `2026-12-17T00:00:0${i}Z`,
}));

const first = replan(group, members);
console.log('replan:', first.spot, '|', first.plan.explanation);
assert.equal(first.plan.status, 'ok');
assert.equal(first.spot, 'courtyard');

const agreed = { ...group, currentSpotId: first.plan.spotId };
const kabir = members.find((m) => m.name === 'Kabir')!;
const late = runningLate(agreed, members, kabir.id, 6);
console.log('Kabir 6 min late:', late.spot, '|', late.plan.explanation);
assert.equal(late.spot, 'central');
assert.equal(late.delays[kabir.friendId], 6);
assert.equal(late.late?.minutes, 6);

// The same answer the app gives on its own for this group.
const local = M.groupPlan({ date: group.date, breakMin: 10, mode: 'break', runKm: 2, friends: M.defaultFriends() });
assert.equal(local.spotId, first.plan.spotId);

assert.throws(() => runningLate(agreed, members, 'nobody', 5), /not in this group/);

// Leave times: everyone arrives by the meeting, nobody leaves before they are free, and Kabir's
// 6 late minutes push his time to leave later.
const leaves = leaveTimes(group, members, first);
assert.equal(Object.keys(leaves).length, members.length);
for (const [i, m] of [...members].entries()) {
  assert.ok(leaves[m.id] >= m.from, m.name + ' leaves before free');
  const walk = first.plan.friends[i].arriveMin - m.from;
  assert.ok(Math.abs(leaves[m.id] + walk - first.plan.meetMin!) < 1e-9, m.name + ' arrives as the break starts');
}
const lateLeaves = leaveTimes(agreed, members, late);
assert.ok(lateLeaves[kabir.id] >= kabir.from + 6);
console.log('leave times:', members.map((m) => `${m.name} ${M.clock(leaves[m.id])}`).join(', '));

// Bench taken: the courtyard is taken at the meeting time (a demo day, so no clock): everyone is
// there and walks over to the bench with the least extra walking, which keeps the full break.
const taken = benchTaken(agreed, members, 'kabir', null);
console.log('courtyard taken:', taken.shared.spot, '|', taken.shared.plan.explanation);
assert.equal(taken.shared.reason, 'taken');
assert.equal(taken.shared.plan.status, 'ok');
assert.notEqual(taken.shared.spot, 'courtyard');
assert.deepEqual(taken.shared.taken?.atBench.sort(), ['asha', 'kabir', 'riya']);
assert.deepEqual(taken.shared.takenSpots, [first.plan.spotId]);
// Nobody already at the bench gets a "time to leave" email.
assert.equal(Object.keys(leaveTimes(agreed, members, taken.shared)).length, 0);
// Once marked, later plans leave the taken bench out, but only on that day.
const marked = { ...agreed, currentSpotId: taken.shared.plan.spotId, takenSpotIds: taken.shared.takenSpots, takenDate: group.date };
const withAdded = members.map((m) => ({ ...m, delayMin: (m.delayMin ?? 0) + (taken.added[m.friendId] ?? 0) }));
assert.notEqual(replan(marked, withAdded).spot, 'courtyard');
assert.notEqual(runningLate(marked, withAdded, kabir.id, 6).spot, 'courtyard');
assert.deepEqual(takenOf({ ...marked, date: '2026-12-18' }), []);
assert.throws(() => benchTaken(group, members, null, null), /no agreed bench/);

console.log('Plan Lambda checks passed.');
