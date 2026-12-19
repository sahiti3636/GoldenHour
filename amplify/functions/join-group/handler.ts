/**
 * joinGroup(groupId, inviteCode) and claimMember(groupId, memberId).
 *
 * joinGroup checks the invite code, then adds the caller's sign-in id to `memberIds` on the group and
 * on every Member, PlanRecord, ShadeReport and SunCheck of that group, so the caller can read them.
 * claimMember lets a member take over one friend's row ("This is me"), so only they can change it.
 *
 * Member and ShadeReport rows count only when one of the group's members owns them: anyone signed in
 * can create a row naming any group, and such a row is never shown, claimed or opened to new members.
 *
 * Logs never include names, emails or invite codes.
 */
import { timingSafeEqual } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { AppSyncIdentityCognito, AppSyncResolverEvent } from 'aws-lambda';
import { inGroup } from '../notify/core.ts';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const T = {
  group: process.env.GROUP_TABLE!,
  member: process.env.MEMBER_TABLE!,
  plan: process.env.PLAN_TABLE!,
  shade: process.env.SHADE_TABLE!,
  check: process.env.CHECK_TABLE!,
};
/** Most people in one group: the app allows 8 friends, plus room for helpers. */
const MAX_MEMBERS = 12;

type Args = { groupId: string; inviteCode?: string; memberId?: string };
type Item = Record<string, any>;

/** Plain sentences the app can show as they are. */
class Refused extends Error {}

const sameCode = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function byGroup(table: string, groupId: string): Promise<Item[]> {
  const items: Item[] = [];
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
    items.push(...(r.Items ?? []));
    start = r.LastEvaluatedKey;
  } while (start);
  return items;
}

/** Adds `me` to an item's memberIds unless it is already there. */
async function addMember(table: string, id: string, me: string) {
  await db
    .send(
      new UpdateCommand({
        TableName: table,
        Key: { id },
        UpdateExpression: 'SET memberIds = list_append(if_not_exists(memberIds, :empty), :me), updatedAt = :now',
        ConditionExpression: 'attribute_exists(id) AND NOT contains(memberIds, :id)',
        ExpressionAttributeValues: { ':me': [me], ':id': me, ':empty': [], ':now': new Date().toISOString() },
      }),
    )
    .catch((e) => {
      if (e.name !== 'ConditionalCheckFailedException') throw e;
    });
}

async function result(group: Item) {
  const members = inGroup(await byGroup(T.member, group.id), group.memberIds);
  return {
    groupId: group.id,
    name: group.name,
    members: members.map((m) => ({ id: m.id, friendId: m.friendId, name: m.name, claimed: !!m.claimed })),
  };
}

// Amplify's resolver sends the operation as `fieldName`; plain AppSync sends `info.fieldName`.
type Event = AppSyncResolverEvent<Args> & { fieldName?: string };

export const handler = async (event: Event) => {
  const op = event.fieldName ?? event.info?.fieldName;
  const who = event.identity as AppSyncIdentityCognito | null;
  if (!who?.sub) throw new Refused('Please sign in first.');
  // The same form Amplify uses for owner fields.
  const me = `${who.sub}::${who.username}`;
  const { groupId } = event.arguments;

  try {
    const group = (await db.send(new GetCommand({ TableName: T.group, Key: { id: groupId } }))).Item;
    const members: string[] = group?.memberIds ?? [];

    if (op === 'joinGroup') {
      // The same answer for a missing group and a wrong code, so ids cannot be guessed.
      if (!group || !sameCode(String(event.arguments.inviteCode ?? ''), String(group.inviteCode))) {
        throw new Refused('This invite link does not work. Ask for a new one.');
      }
      if (!members.includes(me)) {
        if (members.length >= MAX_MEMBERS) throw new Refused('This group is full.');
        await addMember(T.group, groupId, me);
        // Plans and sun checks are written only by the plan Lambda; member rows and shade reports must be a member's own.
        for (const table of [T.plan, T.check]) for (const item of await byGroup(table, groupId)) await addMember(table, item.id, me);
        for (const table of [T.member, T.shade]) {
          for (const item of inGroup(await byGroup(table, groupId), members)) await addMember(table, item.id, me);
        }
        console.log(JSON.stringify({ event: 'joined', groupSize: members.length + 1 }));
      }
      return result(group);
    }

    if (op === 'claimMember') {
      if (!group || !members.includes(me)) throw new Refused('Join the group first.');
      const all = inGroup(await byGroup(T.member, groupId), members);
      const row = all.find((m) => m.id === event.arguments.memberId);
      if (!row) throw new Refused('That person is not in this group.');
      if (all.some((m) => m.claimed && m.owner === me && m.id !== row.id)) {
        throw new Refused('You have already chosen your name in this group.');
      }
      if (row.claimed && row.owner !== me) throw new Refused('Someone else has already chosen this name.');
      await db.send(
        new UpdateCommand({
          TableName: T.member,
          Key: { id: row.id },
          UpdateExpression: 'SET #owner = :me, claimed = :yes, updatedAt = :now',
          // Guards against two people choosing the same name at once.
          ConditionExpression: 'groupId = :g AND (claimed = :no OR attribute_not_exists(claimed) OR #owner = :me)',
          ExpressionAttributeNames: { '#owner': 'owner' },
          ExpressionAttributeValues: { ':me': me, ':yes': true, ':no': false, ':g': groupId, ':now': new Date().toISOString() },
        }),
      );
      console.log(JSON.stringify({ event: 'claimed' }));
      return result(group);
    }
    throw new Error('Unknown operation');
  } catch (e) {
    if (e instanceof Refused) throw e;
    if ((e as Error).name === 'ConditionalCheckFailedException') throw new Refused('Someone else has already chosen this name.');
    console.error(JSON.stringify({ event: 'error', op, error: (e as Error).name }));
    throw new Error('Something went wrong. Please try again.');
  }
};
