/**
 * Group emails. Two ways in:
 *
 * - inviteByEmail(groupId, email, origin), from AppSync: a member emails the group's invite link to a
 *   friend. Members only; at most 20 invites per group per day; the link is built here from the
 *   group's own code, and may only point to this app's sites.
 * - New plans, from the PlanRecord table's DynamoDB stream: emails "meeting moved" to the other
 *   members when the agreed bench changes, and sets each member's "time to leave" reminder as a
 *   one-time EventBridge Scheduler schedule that starts the leave-reminder Lambda.
 *
 * This Lambda never writes PlanRecord, so its own work cannot start it again.
 * Logs never include names, email addresses or what was typed.
 */
import { CreateScheduleCommand, DeleteScheduleCommand, SchedulerClient, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AppSyncIdentityCognito, AppSyncResolverEvent, DynamoDBStreamEvent } from 'aws-lambda';
import { db, emailOf, env, members, reserved, send } from './aws.ts';
import { atIST, decide, inviteEmail, isEmail, movedEmail, nowIST, originAllowed, scheduleName, type PlanImage } from './core.ts';

const scheduler = new SchedulerClient({});
const MAX_INVITES_PER_DAY = 20;

class Refused extends Error {}
type InviteArgs = { groupId: string; email: string; origin: string };
type Group = { id: string; name: string; date: string; inviteCode: string; memberIds?: string[] };

export const handler = async (event: AppSyncResolverEvent<InviteArgs> | DynamoDBStreamEvent) =>
  'Records' in event ? planChanged(event) : invite(event);

/* ------------------------------------------------------------------ invites */

async function invite(event: AppSyncResolverEvent<InviteArgs>) {
  const who = event.identity as AppSyncIdentityCognito | null;
  if (!who?.sub) throw new Refused('Please sign in first.');
  const me = `${who.sub}::${who.username}`;
  const { groupId, origin } = event.arguments;
  const to = String(event.arguments.email ?? '').trim();
  try {
    if (!env.sender) throw new Refused('Email is not set up yet. Copy the link and send it yourself.');
    if (!isEmail(to) || reserved(to)) throw new Refused('That email address does not look right. Please check it.');
    if (!originAllowed(origin, process.env.APP_ID)) throw new Refused('Please send the invite from the GoldenHour app.');
    const group = (await db.send(new GetCommand({ TableName: env.group, Key: { id: groupId } }))).Item as Group | undefined;
    if (!group || !(group.memberIds ?? []).includes(me)) throw new Refused('You are not in this group.');
    await countInvite(groupId);
    const sender = (await members(groupId)).find((m) => m.owner === me && m.claimed)?.name?.trim() || 'A friend';
    const link = `${origin}/?join=${encodeURIComponent(groupId)}.${group.inviteCode}#setup`;
    await send(to, inviteEmail(sender, group.name, link));
    console.log(JSON.stringify({ event: 'invite', sent: true }));
    return true;
  } catch (e) {
    if (e instanceof Refused) throw e;
    console.error(JSON.stringify({ event: 'error', op: 'invite', error: (e as Error).name }));
    throw new Error('The invite could not be sent just now. Copy the link and send it yourself.');
  }
}

/** Counts one invite against the group's daily limit, or refuses. */
async function countInvite(groupId: string) {
  const today = nowIST().date;
  const values = { ':today': today, ':one': 1 };
  try {
    await db.send(
      new UpdateCommand({
        TableName: env.group,
        Key: { id: groupId },
        UpdateExpression: 'SET invitesSent = invitesSent + :one',
        ConditionExpression: 'invitesDay = :today AND invitesSent < :max',
        ExpressionAttributeValues: { ...values, ':max': MAX_INVITES_PER_DAY },
      }),
    );
    return;
  } catch (e) {
    if ((e as Error).name !== 'ConditionalCheckFailedException') throw e;
  }
  try {
    // First invite of the day.
    await db.send(
      new UpdateCommand({
        TableName: env.group,
        Key: { id: groupId },
        UpdateExpression: 'SET invitesDay = :today, invitesSent = :one',
        ConditionExpression: 'attribute_not_exists(invitesDay) OR invitesDay <> :today',
        ExpressionAttributeValues: values,
      }),
    );
  } catch (e) {
    if ((e as Error).name === 'ConditionalCheckFailedException')
      throw new Refused(`This group has sent ${MAX_INVITES_PER_DAY} invites today. Copy the link and send it yourself.`);
    throw e;
  }
}

/* ------------------------------------------------------------------ new plans */

async function planChanged(event: DynamoDBStreamEvent) {
  for (const r of event.Records) {
    if (!r.dynamodb?.NewImage) continue;
    const now = unmarshall(r.dynamodb.NewImage as never) as PlanImage;
    const old = r.dynamodb.OldImage ? (unmarshall(r.dynamodb.OldImage as never) as PlanImage) : undefined;
    const group = (await db.send(new GetCommand({ TableName: env.group, Key: { id: now.groupId } }))).Item as Group | undefined;
    if (!group) continue;
    const people = await members(now.groupId);
    const { moved, reminders, cancel } = decide(old, now, people, group.date);

    let sent = 0;
    if (env.sender)
      for (const m of moved) {
        const to = await emailOf(m.owner!);
        if (!to) continue;
        await send(to, movedEmail(group.name, now.plan?.plan?.explanation ?? '', env.site)).then(
          () => sent++,
          (e) => console.error(JSON.stringify({ event: 'error', op: 'moved', error: (e as Error).name })),
        );
      }
    if (env.sender) for (const x of reminders) await remind(now.groupId, x.memberId, group.date, x.minute);
    for (const id of cancel) await unremind(now.groupId, id);
    console.log(JSON.stringify({ event: 'plan', moved: moved.length, sent, reminders: reminders.length }));
  }
}

const SCHEDULES = () => ({ GroupName: process.env.SCHEDULE_GROUP!, FlexibleTimeWindow: { Mode: 'OFF' as const } });

/** Sets (or moves) one member's "time to leave" reminder. */
async function remind(groupId: string, memberId: string, date: string, minute: number) {
  const input = {
    ...SCHEDULES(),
    Name: scheduleName(groupId, memberId),
    ScheduleExpression: atIST(date, minute),
    ScheduleExpressionTimezone: 'Asia/Kolkata',
    ActionAfterCompletion: 'DELETE' as const,
    Target: {
      Arn: process.env.REMINDER_ARN!,
      RoleArn: process.env.REMINDER_ROLE_ARN!,
      Input: JSON.stringify({ groupId, memberId, date, minute }),
      RetryPolicy: { MaximumRetryAttempts: 1, MaximumEventAgeInSeconds: 300 },
    },
  };
  try {
    await scheduler.send(new UpdateScheduleCommand(input));
  } catch (e) {
    if ((e as Error).name !== 'ResourceNotFoundException') throw e;
    await scheduler.send(new CreateScheduleCommand(input));
  }
}

async function unremind(groupId: string, memberId: string) {
  try {
    await scheduler.send(new DeleteScheduleCommand({ GroupName: process.env.SCHEDULE_GROUP!, Name: scheduleName(groupId, memberId) }));
  } catch (e) {
    if ((e as Error).name !== 'ResourceNotFoundException') throw e;
  }
}
