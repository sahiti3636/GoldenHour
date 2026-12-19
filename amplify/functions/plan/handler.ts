/**
 * replan(groupId), runningLate(groupId, memberId, minutes), benchTaken(groupId) and
 * checkSun(groupId, spotId, saw).
 *
 * Reads the group and its members from DynamoDB, asks the planner (./core.ts), saves the plan as the
 * group's PlanRecord and returns it. AppSync then sends it to every member subscribed to
 * onPlanChanged(groupId). Only members of the group may call these.
 *
 * Only Member rows owned by one of the group's members count (see inGroup): anyone signed in can
 * create a row naming any group, and such a row must never reach the plan or the emails.
 *
 * Logs never include names or emails, so errors are logged by type only: some planner messages
 * contain a friend's name.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { randomUUID } from 'node:crypto';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import type { AppSyncIdentityCognito, AppSyncResolverEvent } from 'aws-lambda';
import type { CheckRow, GroupRow, MemberRow } from './core.ts';
import { loadData } from './data.ts';
import { Busy, saveSafely } from './commit.ts';
import { inGroup, nowIST } from '../notify/core.ts';

// Once per container: read the data files from S3, then load the planner, which reads them as it starts.
// (esbuild keeps ./core.ts unevaluated until this import runs.)
const ready = loadData().then(async (source) => ({ source, ...(await import('./core.ts')) }));

// Plans have optional fields; leave them out rather than fail on undefined.
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const T = { group: process.env.GROUP_TABLE!, member: process.env.MEMBER_TABLE!, plan: process.env.PLAN_TABLE!, check: process.env.CHECK_TABLE! };

type Args = {
  groupId: string;
  memberId?: string;
  minutes?: number;
  spotId?: string;
  saw?: string;
  /** The same id again is not applied twice. */
  requestId?: string | null;
  /** runningLate: how late this person was on the phone that sent it. */
  expectDelay?: number | null;
  /** benchTaken: the bench the phone showed as agreed (shared id). */
  expectSpot?: string | null;
};
// Amplify's resolver sends the operation as `fieldName`; plain AppSync sends `info.fieldName`.
type Event = AppSyncResolverEvent<Args> & { fieldName?: string };

/** Plain sentences the app can show as they are. */
class Refused extends Error {}

/** Every row of one group in a table, through its byGroup index. */
async function byGroup<R>(table: string, groupId: string): Promise<R[]> {
  const items: R[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await db.send(
      new QueryCommand({
        TableName: table,
        IndexName: 'byGroup',
        KeyConditionExpression: 'groupId = :g',
        ExpressionAttributeValues: { ':g': groupId },
        ExclusiveStartKey: start,
      }),
    );
    items.push(...((r.Items ?? []) as R[]));
    start = r.LastEvaluatedKey;
  } while (start);
  return items;
}

/** Every member row of a group, read again one by one so they are current (the byGroup index can lag a moment). */
async function members(groupId: string): Promise<MemberRow[]> {
  const listed = await byGroup<MemberRow>(T.member, groupId);
  const fresh = await Promise.all(
    listed.map(async (m) => (await db.send(new GetCommand({ TableName: T.member, Key: { id: m.id }, ConsistentRead: true }))).Item as MemberRow | undefined),
  );
  return fresh.filter((m): m is MemberRow => !!m);
}

type Versions = { memberIds?: string[]; planVersion?: number | null; spotVersion?: number | null; recentRequests?: string[] | null };

/** Too many attempts, a transaction clash, or a failed condition: someone saved first. */
const savedFirst = (e: unknown) => {
  const err = e as { name?: string; CancellationReasons?: { Code?: string }[] };
  if (err.name === 'TransactionConflictException') return true;
  return err.name === 'TransactionCanceledException' && (err.CancellationReasons ?? []).some((r) => r.Code === 'ConditionalCheckFailed' || r.Code === 'TransactionConflict');
};

export const handler = async (event: Event) => {
  const op = event.fieldName ?? event.info?.fieldName;
  const who = event.identity as AppSyncIdentityCognito | null;
  if (!who?.sub) throw new Refused('Please sign in first.');
  const me = `${who.sub}::${who.username}`;
  const { groupId } = event.arguments;
  const requestId = typeof event.arguments.requestId === 'string' && event.arguments.requestId ? event.arguments.requestId.slice(0, 64) : null;
  const t0 = Date.now();

  /** The group as it is now, refused to anyone outside it (the same answer for a missing group). */
  const load = async () => {
    const group = (await db.send(new GetCommand({ TableName: T.group, Key: { id: groupId }, ConsistentRead: true }))).Item as (GroupRow & Versions) | undefined;
    if (!group || !(group.memberIds ?? []).includes(me)) throw new Refused('You are not in this group.');
    const rows = inGroup(await members(groupId), group.memberIds);
    // Shade answers from the group's sun checks on its day count in every plan.
    const checks = await byGroup<CheckRow>(T.check, groupId);
    return { group, rows, checks };
  };

  try {
    const { replan, runningLate, benchTaken, takenOf, leaveTimes, sunCheck, shadeReports, source } = await ready;

    if (op === 'checkSun') {
      const { group, rows } = await load();
      // The time is the server's, so a check is always about now.
      const today = nowIST();
      const by = rows.find((m) => m.owner === me && m.claimed)?.friendId ?? null;
      const c = sunCheck(String(event.arguments.spotId ?? ''), String(event.arguments.saw ?? ''), today.date, today.minute, by);
      if (!c) throw new Refused('Choose one of the benches in the app, and sun or shade.');
      const stamp = new Date().toISOString();
      const checked = { id: randomUUID(), groupId, ...c.row, memberIds: group.memberIds, __typename: 'SunCheck', createdAt: stamp, updatedAt: stamp };
      await db.send(new PutCommand({ TableName: T.check, Item: checked }));
      console.log(JSON.stringify({ event: 'sun-check', result: c.verdict, saw: c.row.saw, predicted: c.row.predicted, source: c.row.source }));
      // A shade answer counts in the group's next plan; the app asks for one (replan), so every phone gets it.
      return checked;
    }
    if (op !== 'replan' && op !== 'benchTaken' && op !== 'runningLate') throw new Error('Unknown operation');

    // Saved safely when several phones ask at once (./commit.ts): one transaction per plan, only if
    // nobody saved in between; otherwise read again and plan again. A repeated request id is applied once.
    type State = Awaited<ReturnType<typeof load>>;
    type Result = { shared: ReturnType<typeof replan>; added: Record<string, number>; group: State['group']; rows: MemberRow[] };
    const saved = await saveSafely<State, Result>(
      {
        load: async () => {
          const state = await load();
          return { version: state.group.planVersion ?? 0, recent: state.group.recentRequests ?? [], state };
        },
        check: ({ group, rows }) => {
          if (op === 'runningLate') {
            const row = rows.find((m) => m.id === event.arguments.memberId);
            if (!row) throw new Refused('That person is not in this group.');
            const expect = event.arguments.expectDelay;
            // Someone else changed this person's lateness since this phone last saw it: do not add it twice.
            if (expect != null && (row.delayMin ?? 0) !== expect)
              // No name in the message: AWS writes a function's errors to CloudWatch, and logs never hold names.
              throw new Refused('That lateness was just changed on another phone. Check the new plan, then try again if you still need to.');
          }
          if (op === 'benchTaken') {
            if (!group.currentSpotId) throw new Refused('There is no agreed bench yet. Find a spot first.');
            const expect = event.arguments.expectSpot;
            if (expect && expect !== group.currentSpotId) throw new Refused('The group has already moved to another bench. Check the new plan.');
          }
        },
        plan: ({ group, rows, checks }) => {
          const reports = shadeReports(checks, group.date);
          if (op === 'replan') return { shared: replan(group, rows, reports), added: {}, group, rows };
          if (op === 'benchTaken') {
            // The person who tapped is at the bench. On the group's own day, "now" is the real time.
            const reporter = rows.find((m) => m.owner === me && m.claimed)?.friendId ?? null;
            const today = nowIST();
            const r = benchTaken(group, rows, reporter, group.date === today.date ? today.minute : null, reports);
            return { shared: r.shared, added: r.added, group, rows };
          }
          const minutes = Math.round(Number(event.arguments.minutes));
          if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) throw new Refused('Choose between 1 and 120 minutes.');
          return { shared: runningLate(group, rows, event.arguments.memberId!, minutes, reports), added: {}, group, rows };
        },
        save: async ({ shared, added, group, rows }, version, recent) => {
          const next = version + 1;
          const now = new Date().toISOString();
          // A shortfall keeps the agreed bench, so the next report is still judged against it.
          const moved = shared.plan.status === 'ok' && shared.plan.spotId !== group.currentSpotId;
          const sets = ['planVersion = :next', 'recentRequests = :recent', 'updatedAt = :now'];
          const values: Record<string, unknown> = { ':next': next, ':recent': recent, ':now': now, ':v': version };
          if (moved) {
            sets.push('currentSpotId = :s', 'spotVersion = :next');
            values[':s'] = shared.plan.spotId;
          }
          if (shared.taken) {
            sets.push('takenSpotIds = :t', 'takenDate = :d');
            values[':t'] = shared.takenSpots ?? takenOf(group);
            values[':d'] = group.date;
          }
          // Delays: after "bench taken", those already there are timed from it; after "running late", that person.
          const delayRows = rows.filter((r) => added[r.friendId] || (shared.late && r.id === event.arguments.memberId));
          const old = (await db.send(new GetCommand({ TableName: T.plan, Key: { id: groupId }, ConsistentRead: true }))).Item;
          const record = {
            id: groupId,
            groupId,
            // Stored as a map, like Amplify stores a.json() fields; AppSync returns it as JSON. The versions travel
            // with the plan, so every phone applies plans in order and knows when the bench last changed.
            plan: { ...shared, version: next, spotVersion: moved ? next : (group.spotVersion ?? 0) },
            version: next,
            memberIds: group.memberIds,
            // For the notify Lambda only (not in the GraphQL type): who asked, and when each member should leave.
            changedBy: me,
            leaves: leaveTimes(group, rows, shared),
            __typename: 'PlanRecord',
            createdAt: old?.createdAt ?? now,
            updatedAt: now,
          };
          try {
            await db.send(
              new TransactWriteCommand({
                TransactItems: [
                  {
                    Update: {
                      TableName: T.group,
                      Key: { id: groupId },
                      UpdateExpression: 'SET ' + sets.join(', '),
                      ConditionExpression: 'attribute_not_exists(planVersion) OR planVersion = :v',
                      ExpressionAttributeValues: values,
                    },
                  },
                  ...delayRows.map((r) => ({
                    Update: {
                      TableName: T.member,
                      Key: { id: r.id },
                      UpdateExpression: 'SET delayMin = :d, updatedAt = :now',
                      ExpressionAttributeValues: { ':d': shared.delays[r.friendId], ':now': now },
                    },
                  })),
                  { Put: { TableName: T.plan, Item: record } },
                ],
              }),
            );
          } catch (e) {
            if (savedFirst(e)) return false;
            throw e;
          }
          return true;
        },
      },
      requestId,
    );

    if (saved.outcome === 'duplicate') {
      console.log(JSON.stringify({ event: op, duplicate: true, ms: Date.now() - t0 }));
      return (await db.send(new GetCommand({ TableName: T.plan, Key: { id: groupId }, ConsistentRead: true }))).Item ?? null;
    }
    const { shared, rows } = saved.result;
    console.log(JSON.stringify({ event: op, status: shared.plan.status, moved: shared.plan.changed, people: rows.length, version: saved.version, data: source, ms: Date.now() - t0 }));
    return (await db.send(new GetCommand({ TableName: T.plan, Key: { id: groupId }, ConsistentRead: true }))).Item;
  } catch (e) {
    if (e instanceof Refused) throw e;
    console.error(JSON.stringify({ event: 'error', op, error: (e as Error).name }));
    throw new Error(e instanceof Busy ? e.message : 'Could not make a plan just now. Please try again.');
  }
};
