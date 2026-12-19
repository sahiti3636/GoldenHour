/** Offline checks of the email wording and decisions. Run: npm run test:backend. */
import assert from 'node:assert/strict';
import { atIST, clock, decide, inGroup, inviteEmail, isEmail, leaveEmail, movedEmail, nowIST, originAllowed, scheduleName, type MemberImage, type PlanImage } from './core.ts';

assert.equal(clock(497), '8:17 am');
assert.equal(clock(720), '12:00 pm');
assert.equal(clock(0), '12:00 am');
assert.equal(clock(1110), '6:30 pm');
assert.deepEqual(nowIST(new Date('2026-12-17T02:30:00Z')), { date: '2026-12-17', minute: 480 });
assert.deepEqual(nowIST(new Date('2026-12-16T19:00:00Z')), { date: '2026-12-17', minute: 30 });
assert.equal(atIST('2026-12-17', 485), 'at(2026-12-17T08:05:00)');
// Past midnight, or before it: the next or the previous day, never "24:10".
assert.equal(atIST('2026-12-17', 1450), 'at(2026-12-18T00:10:00)');
assert.equal(atIST('2026-12-17', -30), 'at(2026-12-16T23:30:00)');

// Only rows owned by a member of the group count; a stranger's row naming the group does not.
const rows = [{ id: '1', owner: 'sa::ua' }, { id: '2', owner: 'sx::stranger' }, { id: '3', owner: null }, { id: '4' }];
assert.deepEqual(inGroup(rows, ['sa::ua', 'sk::uk']).map((r) => r.id), ['1']);
assert.deepEqual(inGroup(rows, undefined), []);
assert.ok(scheduleName('g', 'm').length <= 64 && scheduleName('g', 'm') !== scheduleName('g', 'n'));

assert.ok(isEmail('asha@example.com') && !isEmail('asha') && !isEmail('a b@x.com') && !isEmail('<a@x.com>'));
assert.ok(originAllowed('https://main.d3x.amplifyapp.com', 'd3x'));
assert.ok(originAllowed('http://127.0.0.1:5180', undefined));
assert.ok(!originAllowed('https://evil.example.com', 'd3x'));
assert.ok(!originAllowed('https://main.d3x.amplifyapp.com.evil.com', 'd3x'));
assert.ok(!originAllowed('https://main.other.amplifyapp.com', 'd3x'));

const people: MemberImage[] = [
  { id: 'a', name: 'Asha', claimed: true, owner: 'sa::ua' },
  { id: 'k', name: 'Kabir', claimed: true, owner: 'sk::uk' },
  { id: 'r', name: 'Riya', claimed: false, owner: 'sa::ua' }, // not claimed: no account of her own
  { id: 'n', name: 'Neel', claimed: true, owner: 'sn::un', emailMe: false }, // turned emails off
];
const rec = (spotId: string | null, meetMin: number, by = 'sk::uk', status = 'ok'): PlanImage => ({
  groupId: 'g',
  plan: { reason: 'late', plan: { status, spotId, meetMin, explanation: 'Meet at the central walk at 8:22 am.' } },
  changedBy: by,
  leaves: { a: 485, k: 490, r: 487, n: 488 },
});
const morning = { date: '2026-12-17', minute: 470 };

// The bench changed: everyone with emails on hears, except the person who changed it.
let d = decide(rec('osm:1', 496), rec('osm:2', 502), people, '2026-12-17', morning);
assert.deepEqual(d.moved.map((m) => m.id), ['a']);
assert.deepEqual(d.reminders, [{ memberId: 'a', minute: 485 }, { memberId: 'k', minute: 490 }]);
assert.deepEqual(d.cancel, ['r', 'n']);
// Same bench, or a first plan: no "moved" email, reminders still set.
assert.equal(decide(rec('osm:1', 496), rec('osm:1', 502), people, '2026-12-17', morning).moved.length, 0);
assert.equal(decide(undefined, rec('osm:1', 496), people, '2026-12-17', morning).moved.length, 0);
// After the meeting, or for a past day: nothing is sent and every reminder is cancelled.
d = decide(rec('osm:1', 496), rec('osm:2', 502), people, '2026-12-17', { date: '2026-12-17', minute: 600 });
assert.equal(d.moved.length + d.reminders.length, 0);
assert.equal(decide(rec('osm:1', 496), rec('osm:2', 502), people, '2026-12-16', morning).reminders.length, 0);
// A leave time already passed (or within a minute): no reminder for that person.
d = decide(undefined, rec('osm:1', 496), people, '2026-12-17', { date: '2026-12-17', minute: 486 });
assert.deepEqual(d.reminders.map((x) => x.memberId), ['k']);
// A shortfall: no reminders.
assert.equal(decide(undefined, rec(null, 496, 'x', 'shortfall'), people, '2026-12-17', morning).reminders.length, 0);
// A leave time past midnight: a reminder on the next day, not an invalid time.
assert.deepEqual(
  decide(undefined, { ...rec('osm:1', 1460), leaves: { a: 1445 } }, people, '2026-12-17', { date: '2026-12-17', minute: 1400 }).reminders,
  [{ memberId: 'a', minute: 1445 }],
);
// A leave time before midnight of the meeting day, already passed: no reminder.
assert.equal(decide(undefined, { ...rec('osm:1', 10), leaves: { a: -20 } }, people, '2026-12-18', { date: '2026-12-17', minute: 1430 }).reminders.length, 0);
// A later day: reminders even though today's clock is past the time.
assert.equal(decide(undefined, rec('osm:1', 496), people, '2026-12-18', { date: '2026-12-17', minute: 900 }).reminders.length, 2);

// Wording: plain, escaped, with the link and the reason for the email.
const inv = inviteEmail('Asha <b>', 'Chai & sun', 'https://main.d3x.amplifyapp.com/?join=g.code#setup');
assert.equal(inv.subject, 'Asha <b> invited you to GoldenHour');
assert.ok(inv.html.includes('Asha &lt;b&gt;') && !inv.html.includes('<b>') && inv.html.includes('Chai &amp; sun'));
assert.ok(inv.text.includes('Join the group: https://main.d3x.amplifyapp.com/?join=g.code#setup'));
const mv = movedEmail('Chai', 'Meet at the central walk at 8:22 am.', 'https://main.d3x.amplifyapp.com');
assert.ok(mv.subject === 'Meeting moved: Chai' && mv.text.includes('untick "Email me"'));
const lv = leaveEmail('Chai', 502, 'Meet at the central walk at 8:22 am.');
assert.ok(lv.subject === 'Time to leave: Chai' && lv.text.startsWith('It is time to leave now, to meet your friends at 8:22 am.'));
console.log('Email checks passed.');
