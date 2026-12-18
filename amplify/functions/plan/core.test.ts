/**
 * Offline check of the plan Lambda with the app's default demo group on 17 December 2026:
 * the courtyard first; Kabir 6 minutes late moves the group to the central walk.
 * Run: npm run test:backend (bundles with the .geojson loader, then runs with Node).
 */
import assert from 'node:assert/strict';
import * as M from '../../../app/src/model.ts';
import { leaveTimes, replan, runningLate, type GroupRow, type MemberRow } from './core.ts';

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
console.log('Plan Lambda checks passed.');
