// Bundles the planning engine (it imports JSON map data) and checks it in Node.
import { build } from 'esbuild';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shared } from '../build.mjs';

const { outputFiles } = await build({ ...shared, entryPoints: ['src/model.ts'], format: 'esm', platform: 'node' });
const M = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
const date = '2026-12-17';
const ask = (over = {}) => ({ date, friends: M.defaultFriends(), breakMin: 10, mode: 'break', runKm: 2, ...over });
const spot = (id) => M.spotById(id);

test('a feasible plan keeps the whole break in sun and every deadline', () => {
  for (const mode of ['break', 'run'])
    for (const breakMin of [5, 10, 15])
      for (const p of M.rank(ask({ mode, breakMin })).filter((p) => p.feasible)) {
        const windows = M.modelWindows(p.spot, date);
        for (let m = p.start; m < p.end; m++) assert.ok(M.windowAt(windows, m), p.spot.id + ' shaded at ' + m);
        for (const a of p.arrivals) assert.ok(a.home <= a.friend.until && a.arrive <= p.start);
        assert.equal(p.spare, p.latestStay - p.end);
        assert.ok(p.spare >= 0);
      }
});
test('the default morning story holds on 17 December 2026', () => {
  const best = M.rank(ask())[0];
  assert.equal(best.spot.id, 'courtyard');
  assert.equal(M.clock(best.shade), '8:30 am');
  const delay = { id: 'kabir', min: 6 };
  const late = M.evaluate(spot('courtyard'), ask({ delay }));
  assert.equal(late.sunny, 8);
  assert.equal(late.limit, 'shade');
  assert.ok(M.rank(ask({ delay }))[0].feasible);
});
test('infeasible spots rank after feasible ones', () => {
  const flags = M.rank(ask({ delay: { id: 'kabir', min: 6 } })).map((p) => p.feasible);
  assert.deepEqual(flags, [...flags].sort((a, b) => b - a));
});
test('a tight deadline is named as the limit', () => {
  const friends = M.defaultFriends().map((f) => ({ ...f, until: f.from + 22 }));
  const p = M.evaluate(spot('garden'), ask({ friends }));
  assert.equal(p.feasible, false);
  assert.equal(p.limit, 'deadline');
});
test('a shade report hides the sun for its duration only', () => {
  const r = { spotId: 'garden', date, minute: 600 };
  const list = M.sunWindows(spot('garden'), date, [r]);
  assert.ok(M.windowAt(list, 599) && !M.windowAt(list, 600));
  assert.ok(!M.windowAt(list, 600 + M.REPORT_MIN - 1) && M.windowAt(list, 600 + M.REPORT_MIN));
  assert.deepEqual(M.sunWindows(spot('central'), date, [r]), M.modelWindows(spot('central'), date));
});
test('every start reaches every spot, and step-free is never shorter', () => {
  for (const { name } of M.places)
    for (const s of M.spots) {
      const any = M.walkTo(name, s, false).metres,
        free = M.walkTo(name, s, true).metres;
      assert.ok(Number.isFinite(any) && Number.isFinite(free), name + ' to ' + s.id);
      assert.ok(free >= any - 12, `${name} to ${s.id}: ${free} < ${any}`);
    }
});
test('other times are feasible and respect the filter', () => {
  const list = M.otherTimes(spot('courtyard'), ask(), (shift) => shift > 0);
  assert.ok(list.length);
  assert.ok(list.every((o) => o.shift > 0 && o.plan.feasible));
});
test('clock and durations', () => {
  assert.deepEqual([0, 720, 785].map(M.clock), ['12:00 am', '12:00 pm', '1:05 pm']);
  assert.deepEqual([54, 60, 505].map(M.duration), ['54 min', '1 h', '8 h 25 min']);
});

const solo = (over = {}) => ({ date, place: 'Maple Hostel', from: 480, until: 570, pace: 'Normal', stepFree: false, minutes: 30, sit: 0, ...over });
test('rounds start and end at home, inside the free window', () => {
  for (const place of ['Maple Hostel', 'Pine Hostel', 'Park Gate'])
    for (const over of [{ minutes: 30 }, { minutes: 45, sit: 10 }, { minutes: 30, stepFree: true }, { metres: 3000 }]) {
      const { rounds, target } = M.planRounds(solo({ place, ...over }));
      assert.ok(rounds.length, place + JSON.stringify(over));
      for (const r of rounds) {
        const home = M.placeByName(place).p;
        assert.ok(M.gap(r.path[0], home) < 1 && M.gap(r.path.at(-1), home) < 1, r.name);
        assert.ok(r.leave >= 480 && r.back <= 571, r.name);
        assert.ok(Math.abs(r.metres - target) / target < 0.2, `${place} ${r.name}: ${r.metres} for ${target}`);
        assert.ok(Math.abs(M.pathLength(r.path) - r.metres) < 30, `${r.name}: ${M.pathLength(r.path)} vs ${r.metres}`);
        assert.ok(r.path.every((p, i) => !i || M.gap(r.path[i - 1], p) < 25), r.name + ' jumps');
        assert.ok(r.sunny >= 0 && r.sunny <= r.minutes + 1e-6);
        const strip = r.strip.reduce((n, s) => n + s.end - s.start, 0);
        assert.ok(Math.abs(strip - r.minutes) < 0.1);
      }
    }
});
test('the suggested departure is within a whisker of the sunniest', () => {
  const r = M.planRounds(solo()).rounds[0];
  assert.ok(r.share >= Math.max(...r.departures.map((d) => d.share)) - 0.2);
  assert.equal(r.departures.find((d) => d.leave === r.leave).share, r.share);
});
test('a window that is too short gives no round, and says what is needed', () => {
  const { rounds, shortest } = M.planRounds(solo({ until: 490 }));
  assert.equal(rounds.length, 0);
  assert.ok(shortest > 10 && Number.isFinite(shortest));
});
test('there is no sun on a round after dark', () => {
  const r = M.planRounds(solo({ from: 1140, until: 1230 })).rounds[0];
  assert.equal(r.sunny, 0);
});
test('people move along their track without jumping', () => {
  const r = M.planRounds(solo({ sit: 10, minutes: 45 })).rounds[0];
  let last = M.trackAt(r.track, r.leave).p;
  for (let m = r.leave; m <= r.back; m += 0.1) {
    const { p } = M.trackAt(r.track, m);
    assert.ok(M.gap(p, last) < 12, 'jump at ' + m);
    last = p;
  }
  assert.ok(Math.abs(M.sunSoFar(r, r.back) - r.sunny) < 0.1);
});
test('a walk to a spot goes there and back', () => {
  const r = M.roundAt('to-garden', solo({ sit: 10 }), 500);
  assert.equal(r.sit.spot.id, 'garden');
  assert.equal(r.legs.length, 3);
});
