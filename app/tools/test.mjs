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
  assert.equal(M.clock(best.shade), '8:31 am');
  const delay = { id: 'kabir', min: 6 };
  const late = M.evaluate(spot('courtyard'), ask({ delay }));
  assert.equal(late.sunny, 9);
  assert.equal(late.limit, 'shade');
  assert.ok(M.rank(ask({ delay }))[0].feasible);
});

/* Integration with the team's shared data and planner. */
test("bench sun times come from Person 1's engine file where it covers the date", () => {
  assert.equal(M.sunSource(date), 'engine');
  assert.equal(M.sunSource('2027-03-01'), 'simulation');
  for (const s of M.spots) assert.match(s.spotId, /^osm:\d+$/);
  assert.ok(M.modelWindows(spot('courtyard'), '2027-03-01').length > 0);
});
test("the app's best bench and times are the planner's own plan", () => {
  for (const over of [{}, { breakMin: 20 }, { delay: { id: 'kabir', min: 6 } }, { delay: { id: 'riya', min: 10 } }]) {
    const p = M.rank(ask(over))[0];
    const g = M.groupPlan(ask(over));
    assert.equal(g.status, 'ok');
    assert.equal(p.spot.spotId, g.spotId);
    assert.equal(p.start, g.meetMin);
    assert.equal(p.latestStay, g.leaveByMin);
    assert.equal(p.spare, g.spareMin);
    // Each friend's arrival matches the planner's, minute for minute.
    p.arrivals.forEach((a, i) => assert.equal(a.arrive, g.friends[i].arriveMin));
  }
});
test('a late friend is replanned by applyDelay, keeping the bench while it fits', () => {
  const courtyard = spot('courtyard');
  const kept = M.lateExplanation(ask(), { id: 'kabir', min: 3 }, courtyard);
  assert.match(kept, /^The courtyard still works with Kabir arriving at 8:19 am/);
  const moved = M.lateExplanation(ask(), { id: 'kabir', min: 6 }, courtyard);
  assert.match(moved, /^Kabir now arrives at 8:22 am, leaving 9 sunny minutes at the courtyard\./);
  // The app's switch target is the planner's.
  const next = M.rank(ask({ delay: { id: 'kabir', min: 6 } })).find((p) => p.feasible && p.spot.id !== 'courtyard');
  assert.ok(moved.includes(next.spot.the.replace(/^the /, 'The ')));
});
test('a step-free need is not met until a route has been checked', () => {
  const friends = M.defaultFriends().map((f, i) => ({ ...f, stepFree: i === 0 }));
  const p = M.evaluate(spot('courtyard'), ask({ friends }));
  assert.equal(p.feasible, false);
  assert.equal(p.limit, 'route');
  assert.match(p.explanation, /^Asha needs a step-free route/);
  assert.ok(M.defaultFriends().every((f) => !f.stepFree));
});
test("the park's opening hours end a break", () => {
  // Swabhiman Park is mapped as open 5:00-10:00 and 16:00-20:00.
  const friends = M.defaultFriends().map((f) => ({ ...f, from: 570, until: 680 }));
  const p = M.evaluate(spot('garden'), ask({ friends }));
  assert.equal(p.limit, 'closing');
  assert.equal(M.clock(p.latestStay), '10:00 am');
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
/* How late can each person be? (planner/slack.ts) */
test('how late each friend can be matches the plan minute by minute', () => {
  const cy = spot('courtyard');
  const rows = M.howLate(ask(), cy);
  assert.deepEqual(rows.map((r) => [r.friend.id, r.keepMin]), [['asha', 5], ['kabir', 5], ['riya', 5]]);
  for (const r of rows) {
    for (let d = 1; d <= r.anyMin + 1; d++) {
      const delay = { id: r.friend.id, min: d };
      assert.equal(M.evaluate(cy, ask({ delay })).feasible, d <= r.keepMin, `${r.friend.id} ${d} min at the courtyard`);
      const best = M.groupPlan(ask({ delay }), cy);
      assert.equal(best.status, d <= r.anyMin ? 'ok' : 'shortfall', `${r.friend.id} ${d} min anywhere`);
      if (d === r.keepMin + 1) assert.equal(best.spotId, r.next.spotId, `${r.friend.id} moves to ${r.next.id}`);
    }
  }
  // The story: Kabir 6 minutes late is one past his limit, and the group moves to the central walk.
  assert.equal(rows.find((r) => r.friend.id === 'kabir').next.id, 'central');
});

/* Replanning mid-walk */
test('friends already on the way are placed on their planned route', () => {
  const cy = spot('courtyard');
  const { at, checkpoints } = M.checkpointsAt(ask(), cy, 'kabir');
  assert.equal(M.clock(at), '8:11 am'); // when Kabir was due to leave
  // Asha left at 8:05 and Riya at 8:10: both are walking. Kabir has not left.
  assert.deepEqual(Object.keys(checkpoints).sort(), ['asha', 'riya']);
  const plan = M.evaluate(cy, ask());
  for (const id of ['asha', 'riya']) {
    const c = checkpoints[id];
    const a = plan.arrivals.find((x) => x.friend.id === id);
    assert.ok(c.atMin >= at && c.atMin <= a.arrive, id + ' is reached between the report and arrival');
    assert.deepEqual(c.walked[0], a.walk.path[0], id + ' walked from home');
    assert.ok(a.walk.path.some((p) => M.gap(p, c.walked.at(-1)) < 0.01), id + ' checkpoint is on the planned route');
  }
});
test('carrying on to the same bench keeps every arrival to the minute', () => {
  const cy = spot('courtyard');
  const { checkpoints } = M.checkpointsAt(ask(), cy, 'kabir');
  const before = M.evaluate(cy, ask()).arrivals.map((a) => [a.friend.id, a.arrive, a.home]);
  const after = M.evaluate(cy, ask({ checkpoints })).arrivals.map((a) => [a.friend.id, a.arrive, a.home]);
  assert.deepEqual(after, before);
});
test('a mid-walk replan routes on from the checkpoint and back to each home', () => {
  const cy = spot('courtyard');
  const { checkpoints } = M.checkpointsAt(ask(), cy, 'kabir');
  const delay = { id: 'kabir', min: 6 };
  const p = M.rank(ask({ delay, checkpoints }))[0];
  assert.equal(p.spot.id, 'central');
  assert.equal(M.groupPlan(ask({ delay, checkpoints }), cy).spotId, p.spot.spotId);
  const asha = p.arrivals.find((a) => a.friend.id === 'asha');
  // From her checkpoint on the way to the courtyard she reaches the central walk at 8:18, not 8:15 as from home.
  assert.equal(M.clock(asha.arrive), '8:18 am');
  assert.equal(M.clock(M.rank(ask({ delay }))[0].arrivals.find((a) => a.friend.id === 'asha').arrive), '8:15 am');
  const home = M.placeByName(asha.friend.place).p;
  assert.ok(M.gap(asha.route[0], home) < 1 && M.gap(asha.back.path[0], home) < 1, 'starts and ends at home');
  assert.ok(M.gap(asha.route.at(-1), p.spot.p) < 1 && M.gap(asha.back.path.at(-1), p.spot.p) < 1, 'reaches the bench');
  assert.equal(asha.home, p.end + asha.backMinutes);
  // The planner's explanation for the move is the same one the app shows.
  assert.match(M.lateExplanation(ask({ checkpoints }), delay, cy), /^Kabir now arrives at 8:22 am, leaving 9 sunny minutes at the courtyard\./);
  // The walk is continuous: home, checkpoint, central walk, home.
  const track = M.trackFor(asha, p, ask({ delay, checkpoints }));
  let last = track.p[0];
  for (let m = asha.leave; m <= asha.home; m += 0.1) {
    const { p: q } = M.trackAt(track, m);
    assert.ok(M.gap(q, last) < 15, 'jump at ' + m);
    last = q;
  }
});

/* Comfortable walks and fair walking */
test("a friend's comfortable walk is never exceeded", () => {
  // The courtyard is 11 minutes from Asha. With a 10-minute limit the group meets at the central walk.
  const friends = M.defaultFriends().map((f) => (f.id === 'asha' ? { ...f, maxWalk: 10 } : f));
  const p = M.rank(ask({ friends }))[0];
  assert.equal(p.spot.id, 'central');
  assert.equal(M.groupPlan(ask({ friends })).spotId, p.spot.spotId);
  const asha = p.arrivals.find((a) => a.friend.id === 'asha');
  assert.ok(asha.minutes <= 10 && asha.backMinutes <= 10);
  const cy = M.evaluate(spot('courtyard'), ask({ friends }));
  assert.equal(cy.feasible, false);
  assert.equal(cy.limit, 'far');
  assert.equal(cy.explanation, 'Asha can walk up to 10 minutes each way, and no bench is that close.');
  // With room to spare the story is unchanged.
  const roomy = M.defaultFriends().map((f) => (f.id === 'asha' ? { ...f, maxWalk: 12 } : f));
  assert.equal(M.rank(ask({ friends: roomy }))[0].spot.id, 'courtyard');
});
test('every group plan asks the planner for fair walking', () => {
  assert.equal(M.plannerRequest(ask()).fairMarginMin, M.FAIR_MARGIN_MIN);
  // In the default story the courtyard is already fair to everyone, so nothing changes.
  assert.equal(M.groupPlan(ask()).fairNote, undefined);
  // A comfortable walk reaches the planner; no limit sends nothing.
  const friends = M.defaultFriends().map((f) => (f.id === 'riya' ? { ...f, maxWalk: 15 } : f));
  assert.deepEqual(M.plannerRequest(ask({ friends })).friends.map((f) => f.maxWalkMin), [undefined, undefined, 15]);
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

/* Start points from an address search (Step 5). */
test('a searched address keeps its words and its point', () => {
  const s = M.searchedPlace('12, 27th Main | HSR', 77.64, 12.91);
  assert.equal(s, '12, 27th Main   HSR|77.640000,12.910000');
  assert.ok(M.isSearched(s) && !M.isSearched('Maple Hostel'));
  assert.equal(M.placeLabel(s), '12, 27th Main   HSR');
  assert.equal(M.placeLabel('Maple Hostel'), 'Maple Hostel');
});
test('an address near the park joins the streets; one far away is too far', () => {
  assert.ok(M.offStreetM(77.6400, 12.9100) < M.MAX_OFF_STREET_M);
  assert.ok(M.offStreetM(77.6600, 12.9300) > M.MAX_OFF_STREET_M);
});
test('the planner plans from a searched address', () => {
  const home = M.searchedPlace('Test Road', 77.6400, 12.9100);
  const friends = M.defaultFriends();
  friends[0] = { ...friends[0], place: home };
  const { request, plan } = M.sharedPlan(ask({ friends }), null);
  assert.ok(plan && request.friends.length === friends.length);
  const near = M.rank(ask({ friends }))[0].arrivals.find((a) => a.friend.place === home);
  assert.ok(near && Number.isFinite(near.arrive));
  assert.equal(M.placeByName(home).name, home);
});

/* Bench taken. */
const total = (m) => Object.values(m.extraM).reduce((a, b) => a + b, 0);
test('a taken bench moves everyone to the free bench with the least extra walking', () => {
  const from = spot('courtyard');
  const move = M.benchTaken(ask(), from);
  assert.ok(move.to && move.to.id !== 'courtyard');
  assert.equal(move.plan.status, 'ok');
  assert.match(move.plan.explanation, /^The courtyard is taken\. Moving to /);
  // Brute force: allow one other bench at a time. None that fits needs less walking.
  for (const s of M.spots) {
    if (s.id === 'courtyard') continue;
    const only = M.benchTaken(ask({ taken: M.spots.filter((x) => x.id !== s.id && x.id !== 'courtyard').map((x) => x.spotId) }), from);
    if (only.to) assert.ok(Math.round(total(only) / 10) >= Math.round(total(move) / 10), `${s.id} walks less`);
  }
  // The new plan gives the full break, and the app shows the same times as the planner.
  const p = M.evaluate(move.to, ask({ delays: move.added, taken: [from.spotId] }));
  assert.ok(p.feasible);
  assert.equal(p.start, move.plan.meetMin);
});
test('friends already at the taken bench walk over from it; the rest come from home', () => {
  const from = spot('courtyard');
  // At the meeting time everyone is there.
  assert.deepEqual(M.benchTaken(ask(), from).atBench.sort(), ['asha', 'kabir', 'riya']);
  // Before anyone has left, only the person who tapped is there, and nobody else's start moves.
  const early = M.benchTaken(ask(), from, { reporter: 'riya', now: 470 });
  assert.deepEqual(early.atBench, ['riya']);
  assert.ok(Object.keys(early.added).every((id) => id === 'riya'));
});
test('a taken bench is left out of every later plan that day', () => {
  const taken = [spot('courtyard').spotId];
  assert.notEqual(M.rank(ask({ taken }))[0].spot.id, 'courtyard');
  assert.notEqual(M.groupPlan(ask({ taken })).spotId, taken[0]);
  assert.notEqual(M.sharedLate(ask({ taken }), null, {}, 'kabir', 6).plan.spotId, taken[0]);
  // Every bench taken: the app still has spots to show.
  assert.ok(M.rank(ask({ taken: M.spots.map((s) => s.spotId) })).length > 0);
});
test('when no other bench fits, it says so plainly', () => {
  const move = M.benchTaken(ask({ breakMin: 120 }), spot('courtyard'));
  assert.equal(move.to, null);
  assert.equal(move.plan.status, 'shortfall');
  assert.match(move.plan.explanation, /^The courtyard is taken, and no other bench gives everyone the full 120 sunny minutes/);
});

/* Sun checks: what people see, against the prediction for that minute. */
test('a sun check keeps the prediction for its minute and is judged fairly', () => {
  const court = spot('courtyard');
  const sunny = M.makeCheck(court, date, 500, 'sun');
  assert.deepEqual([sunny.predicted, sunny.source, M.verdict(sunny)], ['sun', 'engine', 'match']);
  assert.equal(M.verdict(M.makeCheck(court, date, 500, 'shade')), 'miss');
  // Shade is predicted at 8:31 am: within 5 minutes either side, too close to call, whatever was seen.
  assert.equal(M.makeCheck(court, date, 500, 'sun').edgeAt, 511);
  for (const m of [506, 511, 516]) for (const saw of ['sun', 'shade']) assert.equal(M.verdict(M.makeCheck(court, date, m, saw)), 'close');
  assert.equal(M.verdict(M.makeCheck(court, date, 517, 'shade')), 'match');
  // The prediction ignores shade reports: it is what was predicted, not what was reported.
  assert.equal(M.predictAt(court, date, 500).predicted, 'sun');
});
test('check counts are counts, by bench, and the CSV has one line per check', () => {
  const court = spot('courtyard');
  const list = [
    M.makeCheck(court, date, 500, 'sun'),
    M.makeCheck(court, date, 500, 'shade'),
    M.makeCheck(court, date, 510, 'sun'),
    M.makeCheck(spot('central'), date, 600, 'sun'),
  ];
  const t = M.checkSummary(list);
  assert.deepEqual([t.total, t.match, t.miss, t.close], [4, 2, 1, 1]);
  assert.deepEqual(t.bySpot.get('courtyard'), { match: 1, miss: 1, close: 1, total: 3 });
  const csv = M.checksCsv(list).trim().split('\n');
  assert.equal(csv.length, 5);
  assert.equal(csv[0], 'date,time,bench,bench_id,saw,predicted,result,nearest_predicted_change,minutes_after_change,source');
  assert.match(csv[1], /^2026-12-17,08:20,Courtyard,osm:\d+,(sun|shade),sun,(match|miss),08:31,-11,engine$/);
});
test('a bench taken after a mid-walk replan times everyone from where they are', () => {
  const from = spot('courtyard');
  const delay = { id: 'kabir', min: 3 };
  const { checkpoints } = M.checkpointsAt(ask({ delay }), from, 'kabir');
  const req = ask({ delay, checkpoints });
  const move = M.benchTaken(req, from);
  assert.ok(move.to && move.plan.status === 'ok');
  // The app shows the same times as the planner, with the moved friends' checkpoints set aside.
  const kept = Object.fromEntries(Object.entries(checkpoints).filter(([id]) => !move.atBench.includes(id)));
  const p = M.evaluate(move.to, { ...req, delays: move.added, checkpoints: kept, taken: [from.spotId] });
  assert.ok(p.feasible);
  assert.equal(p.start, move.plan.meetMin);
});
