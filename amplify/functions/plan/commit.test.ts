/**
 * Offline check of saving plans when several phones ask at once (./commit.ts), with the real planner:
 * the app's default demo group on 17 December 2026, against a small in-memory stand-in for the group's
 * row in DynamoDB (one version number, guarded the way the Lambda's transaction guards it).
 * Run: npm run test:backend.
 */
import assert from 'node:assert/strict';
import * as M from '../../../app/src/model.ts';
import { Busy, REMEMBER, saveSafely, type Steps } from './commit.ts';
import { runningLate, type GroupRow, type MemberRow, type SharedPlan } from './core.ts';

const group: GroupRow = { id: 'g1', name: 'Chai before class', date: '2026-12-17', breakMin: 10, mode: 'break', runKm: 2, currentSpotId: 'courtyard' };
const rows = (): MemberRow[] =>
  M.defaultFriends().map((f) => ({
    id: 'row-' + f.id, friendId: f.id, name: f.name, place: f.place, from: f.from, until: f.until, pace: f.pace, stepFree: f.stepFree, delayMin: 0,
  }));

/** The stored group: its plan version, request ids, members' delays and the saved plan. */
function store() {
  return { version: 0, recent: [] as string[], delays: {} as Record<string, number>, plan: null as SharedPlan | null, saves: 0 };
}
type Store = ReturnType<typeof store>;
type State = { rows: MemberRow[] };

/** "friendId is `minutes` more late", as the Lambda does it, against the stand-in store. */
function late(db: Store, friendId: string, minutes: number, expect: number | null, gate?: Promise<void>): Steps<State, SharedPlan> {
  return {
    async load() {
      const r = rows().map((m) => ({ ...m, delayMin: db.delays[m.friendId] ?? 0 }));
      const loaded = { version: db.version, recent: [...db.recent], state: { rows: r } };
      if (gate) await gate; // lets a test hold this request between reading and saving
      return loaded;
    },
    check({ rows: r }) {
      const row = r.find((m) => m.friendId === friendId)!;
      if (expect !== null && (row.delayMin ?? 0) !== expect) throw new Error(`stale: ${friendId} is already ${row.delayMin} min late`);
    },
    plan({ rows: r }) {
      return runningLate(group, r, 'row-' + friendId, minutes);
    },
    async save(result, version, recent) {
      if (db.version !== version) return false; // someone saved first: the condition fails
      db.version = version + 1;
      db.recent = recent;
      db.delays = { ...result.delays };
      db.plan = result;
      db.saves++;
      return true;
    },
  };
}
const quick = async () => {};

// 1. Two friends report late at the same moment. Both are counted in the final plan.
{
  const db = store();
  let release!: () => void;
  const held = new Promise<void>((ok) => (release = ok));
  // Kabir's request reads the group, then waits; Riya's reads, plans and saves first.
  const kabir = saveSafely(late(db, 'kabir', 6, 0, held), 'req-kabir', 5, quick);
  await new Promise((ok) => setTimeout(ok, 5));
  const riya = await saveSafely(late(db, 'riya', 4, 0), 'req-riya', 5, quick);
  assert.equal(riya.outcome, 'saved');
  release();
  const k = await kabir;
  assert.equal(k.outcome, 'saved');
  // Kabir's first save failed (Riya saved in between), so his plan was worked out again with Riya's delay in it.
  assert.equal(db.version, 2);
  assert.deepEqual(db.delays, { kabir: 6, riya: 4 });
  assert.equal(db.plan!.late!.friendId, 'kabir');
  assert.equal(db.saves, 2);
}

// 2. The same request twice (a double tap, or a retry after a dropped connection) is applied once.
{
  const db = store();
  const first = await saveSafely(late(db, 'kabir', 6, 0), 'req-1', 5, quick);
  const again = await saveSafely(late(db, 'kabir', 6, null), 'req-1', 5, quick);
  assert.equal(first.outcome, 'saved');
  assert.equal(again.outcome, 'duplicate');
  assert.deepEqual(db.delays, { kabir: 6 });
  assert.equal(db.saves, 1);
}

// 3. Two phones report the same friend late, each from the delay it had seen. The second is refused,
//    instead of adding the lateness twice.
{
  const db = store();
  await saveSafely(late(db, 'kabir', 6, 0), 'phone-a', 5, quick);
  await assert.rejects(saveSafely(late(db, 'kabir', 6, 0), 'phone-b', 5, quick), /stale: kabir is already 6 min late/);
  assert.deepEqual(db.delays, { kabir: 6 });
  // From the delay it now shows (6), the second phone can add more.
  await saveSafely(late(db, 'kabir', 2, 6), 'phone-b-again', 5, quick);
  assert.deepEqual(db.delays, { kabir: 8 });
}

// 4. Only the last REMEMBER request ids are kept.
{
  const db = store();
  for (let i = 0; i < REMEMBER + 5; i++) await saveSafely(late(db, 'riya', 1, null), 'r' + i, 5, quick);
  assert.equal(db.recent.length, REMEMBER);
  assert.equal(db.recent.at(-1), 'r' + (REMEMBER + 4));
}

// 5. When someone else keeps saving first, it gives up after the last attempt with a plain message.
{
  const db = store();
  const steps = late(db, 'kabir', 6, null);
  const always = { ...steps, save: async () => false };
  await assert.rejects(saveSafely(always, 'req-x', 3, quick), (e: unknown) => e instanceof Busy && /try again/.test((e as Error).message));
}

console.log('Concurrent update checks passed.');
