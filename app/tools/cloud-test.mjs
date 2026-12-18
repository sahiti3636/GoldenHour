// End-to-end check of shared groups against a deployed backend (a sandbox or a branch).
//
//   GH_A_EMAIL=… GH_A_PASS=… GH_B_EMAIL=… GH_B_PASS=… GH_C_EMAIL=… GH_C_PASS=… \
//   node tools/cloud-test.mjs ../amplify_outputs.json
//
// Three confirmed test users: A shares a group, B joins it with the invite code, C is a stranger.
// Checks that B joins and sees A's change live, and that C (and B, for A's row) are refused.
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

  // B joins and listens; A changes its own row; B must see it.
  const watcher = run('join-and-watch', share.groupId, share.code);
  const ready = await new Promise((ok) => run.last.once('msg', ok));
  check('B joins with the invite link and picks a name', ready.joined && ready.claimed, `${ready.names} names offered`);
  check('B can read the group after joining', ready.canRead);
  const { sentAt } = JSON.parse(await run('change', share.groupId, share.aRow));
  const seen = JSON.parse(await watcher);
  check('B sees A\'s change live', seen.ok, seen.ok ? `${seen.at - sentAt} ms after A sent it` : 'no update within 15 s');
  check('B cannot change A\'s details', seen.editOther === 'refused');
  check('B cannot change who is in the group', seen.editMembers === 'refused');

  const strangerAfter = JSON.parse(await run('stranger', share.groupId, 'x'));
  check('Stranger still cannot read the group', strangerAfter.group === null);

  console.log(results.every(Boolean) ? '\nAll checks passed.' : '\nSome checks failed.');
  process.exit(results.every(Boolean) ? 0 : 1);
}

// ------------------------------------------------------------------- one user
const { Amplify } = await import('aws-amplify');
const { signIn, signOut, getCurrentUser } = await import('aws-amplify/auth');
const { generateClient } = await import('aws-amplify/data');
Amplify.configure(outputs);
const user = { share: 'A', change: 'A', 'join-and-watch': 'B', stranger: 'C' }[role];
await signOut().catch(() => {});
await signIn({ username: process.env[`GH_${user}_EMAIL`], password: process.env[`GH_${user}_PASS`] });
const me = await getCurrentUser();
const client = generateClient();
const refused = (r) => (r.errors?.length || r.data == null ? 'refused' : 'allowed');
const say = (o) => process.stdout.write(JSON.stringify(o));

if (role === 'share') {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
  const ids = [`${me.userId}::${me.username}`];
  const g = await client.models.Group.create({ name: 'Test group', date: '2026-12-19', breakMin: 10, mode: 'break', runKm: 2, inviteCode: code, memberIds: ids });
  if (g.errors) throw new Error(JSON.stringify(g.errors));
  const row = (friendId, name, claimed) =>
    client.models.Member.create({ groupId: g.data.id, friendId, name, place: 'Maple Hostel', from: 480, until: 570, pace: 'Normal', stepFree: false, claimed, memberIds: ids });
  const a = await row('asha', 'Asha', true);
  const b = await row('kabir', 'Kabir', false);
  if (a.errors || b.errors) throw new Error(JSON.stringify(a.errors ?? b.errors));
  say({ groupId: g.data.id, code, aRow: a.data.id });
}

if (role === 'stranger') {
  const [groupId] = rest;
  const g = await client.models.Group.get({ id: groupId });
  const m = await client.models.Member.list({ filter: { groupId: { eq: groupId } } });
  const wrong = await client.mutations.joinGroup({ groupId, inviteCode: 'wrong-code-000000000' });
  const self = await client.models.Group.update({ id: groupId, memberIds: [`${me.userId}::${me.username}`] });
  say({ group: g.data ?? null, groupError: g.errors?.[0]?.errorType, members: m.data?.length ?? 0, wrongCode: refused(wrong), selfAdd: refused(self) });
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
      if (items.some((x) => x.friendId === 'asha' && x.from === 495)) done(Date.now());
    },
    error: (e) => {
      console.error('subscription error:', require('node:util').inspect(e, { depth: 6 }).slice(0, 1500));
      done(0);
    },
  });
  const at = await Promise.race([changed, new Promise((ok) => setTimeout(() => ok(0), 15000))]);
  sub.unsubscribe();
  const asha = (await client.models.Member.list({ filter: { groupId: { eq: groupId } } })).data.find((x) => x.friendId === 'asha');
  const editOther = await client.models.Member.update({ id: asha.id, from: 500 });
  const editMembers = await client.models.Group.update({ id: groupId, memberIds: [`${me.userId}::${me.username}`] });
  say({ ok: at > 0, at, editOther: refused(editOther), editMembers: refused(editMembers) });
}

if (role === 'change') {
  const [, aRow] = rest;
  // Give B's subscription a moment, then change A's own row.
  await new Promise((ok) => setTimeout(ok, 1500));
  const sentAt = Date.now();
  const r = await client.models.Member.update({ id: aRow, from: 495 });
  if (r.errors) throw new Error(JSON.stringify(r.errors));
  say({ sentAt });
}
process.exit(0);
