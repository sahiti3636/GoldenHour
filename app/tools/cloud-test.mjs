// End-to-end check of shared groups against a deployed backend (a sandbox or a branch).
//
//   GH_A_EMAIL=… GH_A_PASS=… GH_B_EMAIL=… GH_B_PASS=… GH_C_EMAIL=… GH_C_PASS=… \
//   node tools/cloud-test.mjs ../amplify_outputs.json
//
// Three confirmed test users: A shares a group, B joins it with the invite code, C is a stranger.
// Checks that B joins and sees A's change live, and that C (and B, for A's row) are refused, and that a
// row C saves naming the group is ignored (not offered when joining, not in the plan).
// Then several phones at once (a repeated request, two late at the same moment, outdated requests) and
// "who has seen the bench".
// Then the plan Lambda, with the app's default demo group on 17 December 2026: B asks for a plan
// (the courtyard), then reports Kabir 6 minutes late; A's phone must move to the central walk within
// about a second, and the stranger must receive nothing.
// Each user runs in its own process, because the Amplify library holds one signed-in user.
// Prints no emails, passwords or invite codes.
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [, , outputsPath, role, ...rest] = process.argv;
const outputs = JSON.parse(readFileSync(resolve(outputsPath), 'utf8'));

if (!role) {
  // Orchestrator.
  const run = (r, ...args) =>
    new Promise((ok, fail) => {
      const child = fork(import.meta.filename, [outputsPath, r, ...args], { stdio: ['inherit', 'pipe', 'inherit', 'ipc'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.on('message', (m) => child.emit('msg', m));
      child.on('exit', (code) => (code === 0 ? ok(out.trim()) : fail(new Error(`${r} failed:\n${out}`))));
      run.last = child;
    });
  const results = [];
  const check = (name, pass, detail = '') => {
    results.push(pass);
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  };

  const share = JSON.parse(await run('share'));
  check('A shares a group', !!share.groupId);

  const strangerBefore = JSON.parse(await run('stranger', share.groupId, share.code));
  check('Stranger cannot read the group', strangerBefore.group === null, strangerBefore.groupError);
  check('Stranger cannot list its members', strangerBefore.members === 0);
  check('Stranger cannot join with a wrong code', strangerBefore.wrongCode === 'refused');
  check('Stranger cannot add themselves to the group', strangerBefore.selfAdd === 'refused');
  // Anyone signed in can save a row that names the group; it must be ignored everywhere.
  check('Stranger saves a row naming the group (allowed, but ignored below)', strangerBefore.planted === 'allowed');

  // B joins and listens; A changes its own row; B must see it.
  const watcher = run('join-and-watch', share.groupId, share.code);
  const ready = await new Promise((ok) => run.last.once('msg', ok));
  check('B joins with the invite link and picks a name', ready.joined && ready.claimed, `${ready.names} names offered`);
  check('B can read the group after joining', ready.canRead);
  check('Stranger\'s row is not offered when joining', ready.names === 3, `${ready.names} names`);
  const { sentAt } = JSON.parse(await run('change', share.groupId, share.aRow));
  const seen = JSON.parse(await watcher);
  check('B sees A\'s change live', seen.ok, seen.ok ? `${seen.at - sentAt} ms after A sent it` : 'no update within 15 s');
  check('B cannot change A\'s details', seen.editOther === 'refused');
  check('B cannot change who is in the group', seen.editMembers === 'refused');

  const strangerAfter = JSON.parse(await run('stranger', share.groupId, 'x'));
  check('Stranger still cannot read the group', strangerAfter.group === null);

  // Plans. A and the stranger listen; B asks for a plan, then reports Kabir late.
  const aWatch = run('plan-watch', share.groupId);
  await new Promise((ok) => run.last.once('msg', ok));
  const cWatch = run('stranger-watch', share.groupId);
  await new Promise((ok) => run.last.once('msg', ok));
  const b = JSON.parse(await run('plan-b', share.groupId));
  check('Plan: the courtyard first', b.first === 'courtyard', b.firstWhy);
  check('Plan: Kabir 6 min late moves to the central walk', b.late === 'central', b.lateWhy);
  check('Plan: the stranger\'s row is not in the plan', b.friends.length === 3 && !b.friends.includes('Intruder'), `${b.friends.length} friends`);
  const a = JSON.parse(await aWatch);
  check('A\'s phone receives the late plan', a.spot === 'central', a.at ? `${a.at - b.sentAt} ms after B tapped` : 'nothing within 15 s');
  check('A\'s phone receives it within about a second', a.at > 0 && a.at - b.sentAt < 2000);
  const c = JSON.parse(await cWatch);
  check('Stranger cannot ask for a plan', c.replan === 'refused');
  check('Stranger cannot mark the bench taken', c.taken === 'refused');
  check('Stranger receives no plans', c.received === 0, `${c.received} received`);

  // Bench taken (B taps it at the central walk): everyone moves to a free bench, A's phone too.
  const aTaken = run('plan-watch', share.groupId, 'taken');
  await new Promise((ok) => run.last.once('msg', ok));
  const t = JSON.parse(await run('taken-b', share.groupId));
  check('Bench taken: moves from the central walk to another bench', t.spot && t.spot !== 'central', t.why);
  const at = JSON.parse(await aTaken);
  check('A\'s phone receives the move', at.spot === t.spot, at.at ? `${at.at - t.sentAt} ms after B tapped` : 'nothing within 15 s');
  check('Later plans leave the taken bench out', t.replanned && t.replanned !== 'central', t.replanned);

  // Sun checks: A says the courtyard is sunny; the backend adds the time and the prediction.
  const sc = JSON.parse(await run('check-a', share.groupId));
  check('A sun check is saved with the prediction for that minute', sc.saved && /^(sun|shade)$/.test(sc.predicted), `${sc.predicted} predicted at ${sc.time}`);
  const sb = JSON.parse(await run('checks-b', share.groupId));
  check('B, in the group, sees the check', sb.count >= 1, `${sb.count} seen`);
  const scx = JSON.parse(await run('checks-c', share.groupId));
  check('Stranger cannot read or add sun checks', scx.count === 0 && scx.add === 'refused');

  // Several phones at once: a repeated request, two people late at the same moment, outdated requests.
  const cc = JSON.parse(await run('concurrent-b', share.groupId));
  check('A repeated request (same id) is applied once', cc.duplicateOnce, `Riya +${cc.riyaAdded} min after sending +3 twice`);
  check('Two people late at the same moment both count', cc.bothCount, `Kabir +${cc.kabirAdded}, Riya +${cc.riyaAdded2}`);
  check('Lateness sent from an outdated plan is refused, not added twice', /changed on another phone/.test(cc.stale), cc.stale);
  check('"Bench taken" for a bench the group has already left is refused', /already moved/.test(cc.wrongBench), cc.wrongBench);
  check('Every saved plan has a higher version', cc.versionsUp, cc.versions);

  // Who has seen the bench: A says "Got it", B sees it, and nobody can tick for someone else.
  const ack = JSON.parse(await run('ack-a', share.groupId, share.aRow));
  check('A can say "Got it" on their own row', ack.own === 'allowed' && ack.spotVersion > 0, `bench version ${ack.spotVersion}`);
  check('A cannot say "Got it" for Kabir (B\'s row)', ack.other === 'refused');
  const seenB = JSON.parse(await run('seen-b', share.groupId));
  check('B sees that A has seen the bench', seenB.aSeen === ack.spotVersion, `${seenB.aSeen}`);

  // Emails (Step 6). GH_INVITE_TO, if set, gets one real invite: use an SES-verified inbox you own.
  const inv = JSON.parse(await run('invite', share.groupId));
  check('Invite to a test address is refused', /does not look right/.test(inv.reserved), inv.reserved);
  check('Invite to a malformed address is refused', /does not look right/.test(inv.bad));
  check('Invite pointing to another website is refused', /from the GoldenHour app/.test(inv.origin));
  if (process.env.GH_INVITE_TO) check('A real invite is sent', inv.real === 'sent', inv.real);
  const sInv = JSON.parse(await run('stranger-invite', share.groupId));
  check('Stranger cannot send the group\'s invite', /not in this group/.test(sInv.res), sInv.res);

  // Address search (Step 5): real addresses near the park, nothing for gibberish.
  const places = JSON.parse(await run('places'));
  check('Address search finds HSR Layout streets', places.found > 0, places.first);
  check('Results are near the park (within 1.6 km)', places.found > 0 && places.farthestM < 1600, `${Math.round(places.farthestM)} m`);
  check('Too-short searches return nothing', places.short === 0);

  console.log(results.every(Boolean) ? '\nAll checks passed.' : '\nSome checks failed.');
  process.exit(results.every(Boolean) ? 0 : 1);
}

// ------------------------------------------------------------------- one user
const { Amplify } = await import('aws-amplify');
const { signIn, signOut, getCurrentUser } = await import('aws-amplify/auth');
const { generateClient } = await import('aws-amplify/data');
Amplify.configure(outputs);
const user = { share: 'A', change: 'A', 'plan-watch': 'A', 'join-and-watch': 'B', 'plan-b': 'B', 'taken-b': 'B', 'check-a': 'A', 'checks-b': 'B', 'concurrent-b': 'B', 'ack-a': 'A', 'seen-b': 'B', 'checks-c': 'C', stranger: 'C', 'stranger-watch': 'C', places: 'C', invite: 'A', 'stranger-invite': 'C' }[role];
await signOut().catch(() => {});
await signIn({ username: process.env[`GH_${user}_EMAIL`], password: process.env[`GH_${user}_PASS`] });
const me = await getCurrentUser();
const client = generateClient();
const refused = (r) => (r.errors?.length || r.data == null ? 'refused' : 'allowed');
const say = (o) => process.stdout.write(JSON.stringify(o));

if (role === 'share') {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
  const ids = [`${me.userId}::${me.username}`];
  // The app's default demo group (app/src/model.ts defaultFriends), on 17 December 2026.
  const g = await client.models.Group.create({ name: 'Chai before class', date: '2026-12-17', breakMin: 10, mode: 'break', runKm: 2, inviteCode: code, memberIds: ids });
  if (g.errors) throw new Error(JSON.stringify(g.errors));
  const row = (friendId, name, place, from, until, pace, claimed) =>
    client.models.Member.create({ groupId: g.data.id, friendId, name, place, from, until, pace, stepFree: false, claimed, memberIds: ids });
  const a = await row('asha', 'Asha', 'Maple Hostel', 485, 540, 'Leisure', true);
  const b = await row('kabir', 'Kabir', 'Cedar Hostel', 491, 540, 'Normal', false);
  const r = await row('riya', 'Riya', 'Pine Hostel', 490, 535, 'Brisk', false);
  if (a.errors || b.errors || r.errors) throw new Error(JSON.stringify(a.errors ?? b.errors ?? r.errors));
  say({ groupId: g.data.id, code, aRow: a.data.id });
}

if (role === 'stranger') {
  const [groupId] = rest;
  const g = await client.models.Group.get({ id: groupId });
  const m = await client.models.Member.list({ filter: { groupId: { eq: groupId } } });
  const wrong = await client.mutations.joinGroup({ groupId, inviteCode: 'wrong-code-000000000' });
  const self = await client.models.Group.update({ id: groupId, memberIds: [`${me.userId}::${me.username}`] });
  // First visit only: a row of the stranger's own that names the group.
  const planted =
    rest[1] === 'x'
      ? null
      : await client.models.Member.create({ groupId, friendId: 'intruder', name: 'Intruder', place: 'Maple Hostel', from: 480, until: 540, pace: 'Normal', stepFree: false, claimed: true, memberIds: [`${me.userId}::${me.username}`] });
  say({ planted: planted && refused(planted), group: g.data ?? null, groupError: g.errors?.[0]?.errorType, members: m.data?.length ?? 0, wrongCode: refused(wrong), selfAdd: refused(self) });
}

if (role === 'join-and-watch') {
  const [groupId, code] = rest;
  const j = await client.mutations.joinGroup({ groupId, inviteCode: code });
  const kabir = j.data?.members.find((x) => x.friendId === 'kabir');
  const c = kabir ? await client.mutations.claimMember({ groupId, memberId: kabir.id }) : { errors: ['no row'] };
  const g = await client.models.Group.get({ id: groupId });
  let done;
  const changed = new Promise((ok) => (done = ok));
  let first = true;
  const sub = client.models.Member.observeQuery({ filter: { groupId: { eq: groupId } } }).subscribe({
    next: ({ items, isSynced }) => {
      if (first && isSynced) {
        first = false;
        process.send({ joined: !j.errors, claimed: !c.errors, names: j.data?.members.length ?? 0, canRead: !!g.data });
      }
      if (items.some((x) => x.friendId === 'asha' && x.name === 'Asha R')) done(Date.now());
    },
    error: (e) => {
      console.error('subscription error:', require('node:util').inspect(e, { depth: 6 }).slice(0, 1500));
      done(0);
    },
  });
  const at = await Promise.race([changed, new Promise((ok) => setTimeout(() => ok(0), 15000))]);
  sub.unsubscribe();
  const asha = (await client.models.Member.list({ filter: { groupId: { eq: groupId } } })).data.find((x) => x.friendId === 'asha');
  const editOther = await client.models.Member.update({ id: asha.id, name: 'Not Asha' });
  const editMembers = await client.models.Group.update({ id: groupId, memberIds: [`${me.userId}::${me.username}`] });
  say({ ok: at > 0, at, editOther: refused(editOther), editMembers: refused(editMembers) });
}

if (role === 'change') {
  const [, aRow] = rest;
  // Give B's subscription a moment, then change A's own row.
  await new Promise((ok) => setTimeout(ok, 1500));
  const sentAt = Date.now();
  const r = await client.models.Member.update({ id: aRow, name: 'Asha R' });
  if (r.errors) throw new Error(JSON.stringify(r.errors));
  say({ sentAt });
}
const json = (v) => {
  while (typeof v === 'string') v = JSON.parse(v);
  return v;
};
const spotOf = (r) => (r?.data?.plan ? json(r.data.plan) : null);
const planOf = (raw) => (raw?.plan ? json(raw.plan) : null);

if (role === 'plan-b') {
  const [groupId] = rest;
  const first = spotOf(await client.mutations.replan({ groupId }));
  const rows = (await client.models.Member.list({ filter: { groupId: { eq: groupId } } })).data;
  const kabir = rows.find((x) => x.friendId === 'kabir');
  await new Promise((ok) => setTimeout(ok, 1000));
  const sentAt = Date.now();
  const late = spotOf(await client.mutations.runningLate({ groupId, memberId: kabir.id, minutes: 6 }));
  say({ first: first?.spot, firstWhy: first?.plan.explanation, late: late?.spot, lateWhy: late?.plan.explanation, friends: (late?.plan.friends ?? []).map((f) => f.name), sentAt });
}

if (role === 'check-a') {
  const [groupId] = rest;
  // The group's agreed bench (shared id), from its plan.
  const plan = await client.models.PlanRecord.get({ id: groupId });
  const spotId = (plan.data?.plan ? json(plan.data.plan) : null)?.plan?.spotId;
  const r = await client.mutations.checkSun({ groupId, spotId, saw: 'sun' });
  const c = r.data;
  say({ saved: !r.errors && !!c, predicted: c?.predicted, time: c ? `${Math.floor(c.minute / 60)}:${String(c.minute % 60).padStart(2, '0')}` : r.errors?.[0]?.message });
}
if (role === 'checks-b' || role === 'checks-c') {
  const [groupId] = rest;
  const list = await client.models.SunCheck.list({ filter: { groupId: { eq: groupId } } });
  const add = role === 'checks-c' ? refused(await client.mutations.checkSun({ groupId, spotId: 'osm:0', saw: 'sun' })) : null;
  say({ count: list.data?.length ?? 0, add });
}

if (role === 'concurrent-b') {
  const [groupId] = rest;
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const byFriend = async () => {
    await pause(800); // reads through AppSync can lag a moment behind a write
    return Object.fromEntries((await client.models.Member.list({ filter: { groupId: { eq: groupId } } })).data.map((m) => [m.friendId, m]));
  };
  const version = async () => (await client.models.PlanRecord.get({ id: groupId })).data?.version ?? 0;
  const v0 = await version();
  const before = await byFriend();
  const { kabir, riya } = before;
  // The same request twice at once (a double tap, or a retry after a dropped connection).
  const same = crypto.randomUUID();
  await Promise.all([1, 2].map(() => client.mutations.runningLate({ groupId, memberId: riya.id, minutes: 3, requestId: same })));
  const once = await byFriend();
  // Kabir and Riya late at the same moment, each from the lateness this phone shows.
  const [ka, ra] = await Promise.all([
    client.mutations.runningLate({ groupId, memberId: kabir.id, minutes: 2, requestId: crypto.randomUUID(), expectDelay: once.kabir.delayMin ?? 0 }),
    client.mutations.runningLate({ groupId, memberId: riya.id, minutes: 2, requestId: crypto.randomUUID(), expectDelay: once.riya.delayMin ?? 0 }),
  ]);
  const both = await byFriend();
  // From the lateness this phone showed before both changes: refused.
  const stale = await client.mutations.runningLate({ groupId, memberId: kabir.id, minutes: 1, requestId: crypto.randomUUID(), expectDelay: once.kabir.delayMin ?? 0 });
  const wrong = await client.mutations.benchTaken({ groupId, requestId: crypto.randomUUID(), expectSpot: 'osm:0' });
  const v1 = await version();
  const d = (row) => row?.delayMin ?? 0;
  say({
    duplicateOnce: d(once.riya) - d(before.riya) === 3, riyaAdded: d(once.riya) - d(before.riya),
    bothCount: !ka.errors && !ra.errors && d(both.kabir) - d(once.kabir) === 2 && d(both.riya) - d(once.riya) === 2,
    kabirAdded: d(both.kabir) - d(once.kabir), riyaAdded2: d(both.riya) - d(once.riya),
    stale: stale.errors?.[0]?.message ?? 'allowed', wrongBench: wrong.errors?.[0]?.message ?? 'allowed',
    versionsUp: v1 >= v0 + 3, versions: `${v0} -> ${v1}`,
  });
}

if (role === 'ack-a') {
  const [groupId, aRow] = rest;
  const p = await client.models.PlanRecord.get({ id: groupId });
  const spotVersion = (p.data?.plan ? json(p.data.plan) : null)?.spotVersion ?? 0;
  const own = refused(await client.models.Member.update({ id: aRow, seenVersion: spotVersion }));
  const kabir = (await client.models.Member.list({ filter: { groupId: { eq: groupId } } })).data.find((m) => m.friendId === 'kabir');
  const other = refused(await client.models.Member.update({ id: kabir.id, seenVersion: spotVersion }));
  say({ spotVersion, own, other });
}

if (role === 'seen-b') {
  const [groupId] = rest;
  await new Promise((ok) => setTimeout(ok, 1000));
  const a = (await client.models.Member.list({ filter: { groupId: { eq: groupId } } })).data.find((m) => m.friendId === 'asha');
  say({ aSeen: a?.seenVersion ?? null });
}

if (role === 'taken-b') {
  const [groupId] = rest;
  await new Promise((ok) => setTimeout(ok, 1000));
  const sentAt = Date.now();
  const r = spotOf(await client.mutations.benchTaken({ groupId }));
  const again = spotOf(await client.mutations.replan({ groupId }));
  say({ spot: r?.spot, why: r?.plan.explanation, replanned: again?.spot, sentAt });
}

if (role === 'plan-watch' || role === 'stranger-watch') {
  const [groupId, want = 'late'] = rest;
  let received = 0,
    result = { spot: null, at: 0 };
  let done;
  const finished = new Promise((ok) => (done = ok));
  const sub = client.subscriptions.onPlanChanged({ groupId }).subscribe({
    next: (raw) => {
      received++;
      const p = planOf(raw);
      if (p?.reason === want) {
        result = { spot: p.spot, at: Date.now() };
        done();
      }
    },
    error: (e) => console.error(role, 'subscription error:', require('node:util').inspect(e?.errors ?? e, { depth: 5 }).slice(0, 800)),
  });
  // Let the subscription connect before the plan is made.
  await new Promise((ok) => setTimeout(ok, 2500));
  process.send({ ready: true });
  await Promise.race([finished, new Promise((ok) => setTimeout(ok, 15000))]);
  sub.unsubscribe();
  if (role === 'plan-watch') say(result);
  else say({ received, replan: refused(await client.mutations.replan({ groupId })), taken: refused(await client.mutations.benchTaken({ groupId })) });
}
if (role === 'invite' || role === 'stranger-invite') {
  const groupId = rest[0];
  const msg = async (email, origin = 'http://127.0.0.1:5181') => {
    const r = await client.mutations.inviteByEmail({ groupId, email, origin });
    return r.errors?.length ? r.errors[0].message : r.data ? 'sent' : 'nothing';
  };
  if (role === 'stranger-invite') say({ res: await msg('friend@example.com') });
  else
    say({
      reserved: await msg('someone@example.com'),
      bad: await msg('not an email'),
      origin: await msg('friend@example.com', 'https://evil.example.net'),
      real: process.env.GH_INVITE_TO ? await msg(process.env.GH_INVITE_TO) : 'skipped',
    });
}
if (role === 'places') {
  const r = await client.queries.searchPlaces({ text: '27th Main Road HSR Layout' });
  if (r.errors) throw new Error(JSON.stringify(r.errors));
  const list = r.data ?? [];
  const metres = (p) => Math.hypot((p.lon - 77.6405) * 111320 * Math.cos((12.9095 * Math.PI) / 180), (p.lat - 12.9095) * 110574);
  const short = (await client.queries.searchPlaces({ text: 'ab' })).data ?? [];
  say({ found: list.length, first: list[0]?.label ?? '', farthestM: Math.max(0, ...list.map(metres)), short: short.length });
}
process.exit(0);
