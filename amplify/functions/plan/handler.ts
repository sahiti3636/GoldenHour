/**
 * replan(groupId), runningLate(groupId, memberId, minutes) and benchTaken(groupId).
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
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { AppSyncIdentityCognito, AppSyncResolverEvent } from 'aws-lambda';
import type { GroupRow, MemberRow } from './core.ts';
import { loadData } from './data.ts';
import { inGroup, nowIST } from '../notify/core.ts';

// Once per container: read the data files from S3, then load the planner, which reads them as it starts.
// (esbuild keeps ./core.ts unevaluated until this import runs.)
const ready = loadData().then(async (source) => ({ source, ...(await import('./core.ts')) }));

// Plans have optional fields; leave them out rather than fail on undefined.
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
const T = { group: process.env.GROUP_TABLE!, member: process.env.MEMBER_TABLE!, plan: process.env.PLAN_TABLE! };

type Args = { groupId: string; memberId?: string; minutes?: number };
// Amplify's resolver sends the operation as `fieldName`; plain AppSync sends `info.fieldName`.
type Event = AppSyncResolverEvent<Args> & { fieldName?: string };

/** Plain sentences the app can show as they are. */
class Refused extends Error {}

async function members(groupId: string): Promise<MemberRow[]> {
  const items: MemberRow[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await db.send(
      new QueryCommand({
        TableName: T.member,
        IndexName: 'byGroup',
        KeyConditionExpression: 'groupId = :g',
        ExpressionAttributeValues: { ':g': groupId },
        ExclusiveStartKey: start,
      }),
    );
    items.push(...((r.Items ?? []) as MemberRow[]));
    start = r.LastEvaluatedKey;
  } while (start);
  return items;
}

export const handler = async (event: Event) => {
  const op = event.fieldName ?? event.info?.fieldName;
  const who = event.identity as AppSyncIdentityCognito | null;
  if (!who?.sub) throw new Refused('Please sign in first.');
  const me = `${who.sub}::${who.username}`;
  const { groupId } = event.arguments;
  const t0 = Date.now();

  try {
    const group = (await db.send(new GetCommand({ TableName: T.group, Key: { id: groupId } }))).Item as
      | (GroupRow & { memberIds?: string[] })
      | undefined;
    // The same answer for a missing group and one you are not in.
    if (!group || !(group.memberIds ?? []).includes(me)) throw new Refused('You are not in this group.');
    const rows = inGroup(await members(groupId), group.memberIds);

    const { replan, runningLate, benchTaken, takenOf, leaveTimes, source } = await ready;
    let shared;
    let added: Record<string, number> = {};
    if (op === 'replan') shared = replan(group, rows);
    else if (op === 'benchTaken') {
      if (!group.currentSpotId) throw new Refused('There is no agreed bench yet. Find a spot first.');
      // The person who tapped is at the bench. On the group's own day, "now" is the real time.
      const reporter = rows.find((m) => m.owner === me && m.claimed)?.friendId ?? null;
      const today = nowIST();
      ({ shared, added } = benchTaken(group, rows, reporter, group.date === today.date ? today.minute : null));
    }
    else if (op === 'runningLate') {
      const minutes = Math.round(Number(event.arguments.minutes));
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 120) throw new Refused('Choose between 1 and 120 minutes.');
      if (!rows.some((m) => m.id === event.arguments.memberId)) throw new Refused('That person is not in this group.');
      shared = runningLate(group, rows, event.arguments.memberId!, minutes);
    } else throw new Error('Unknown operation');

    const now = new Date().toISOString();
    // After "bench taken", those already there are timed from it from now on.
    for (const row of rows) {
      if (!added[row.friendId]) continue;
      await db.send(
        new UpdateCommand({
          TableName: T.member,
          Key: { id: row.id },
          UpdateExpression: 'SET delayMin = :d, updatedAt = :now',
          ExpressionAttributeValues: { ':d': shared.delays[row.friendId], ':now': now },
        }),
      );
    }
    if (shared.taken) {
      await db.send(
        new UpdateCommand({
          TableName: T.group,
          Key: { id: groupId },
          UpdateExpression: 'SET takenSpotIds = :t, takenDate = :d, updatedAt = :now',
          ExpressionAttributeValues: { ':t': shared.takenSpots ?? takenOf(group), ':d': group.date, ':now': now },
        }),
      );
    }
    if (shared.late) {
      const row = rows.find((m) => m.id === event.arguments.memberId)!;
      await db.send(
        new UpdateCommand({
          TableName: T.member,
          Key: { id: row.id },
          UpdateExpression: 'SET delayMin = :d, updatedAt = :now',
          ExpressionAttributeValues: { ':d': shared.delays[row.friendId], ':now': now },
        }),
      );
    }
    // A shortfall keeps the agreed bench, so the next report is still judged against it.
    if (shared.plan.status === 'ok' && shared.plan.spotId !== group.currentSpotId) {
      await db.send(
        new UpdateCommand({
          TableName: T.group,
          Key: { id: groupId },
          UpdateExpression: 'SET currentSpotId = :s, updatedAt = :now',
          ExpressionAttributeValues: { ':s': shared.plan.spotId, ':now': now },
        }),
      );
    }
    // One PlanRecord per group, with the group's id.
    const old = (await db.send(new GetCommand({ TableName: T.plan, Key: { id: groupId } }))).Item;
    const record = {
      id: groupId,
      groupId,
      // Stored as a map, like Amplify stores a.json() fields; AppSync returns it as JSON.
      plan: shared,
      memberIds: group.memberIds,
      // For the notify Lambda only (not in the GraphQL type): who asked, and when each member should leave.
      changedBy: me,
      leaves: leaveTimes(group, rows, shared),
      __typename: 'PlanRecord',
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    await db.send(new PutCommand({ TableName: T.plan, Item: record }));
    console.log(JSON.stringify({ event: op, status: shared.plan.status, moved: shared.plan.changed, people: rows.length, data: source, ms: Date.now() - t0 }));
    return record;
  } catch (e) {
    if (e instanceof Refused) throw e;
    console.error(JSON.stringify({ event: 'error', op, error: (e as Error).name }));
    throw new Error('Could not make a plan just now. Please try again.');
  }
};
