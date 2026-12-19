/**
 * "Time to leave": started by a one-time EventBridge Scheduler schedule that the notify Lambda set.
 * Before sending, it checks that the group's latest plan still says to leave at this minute, so an
 * old reminder never goes out after the plan changed. It sends one email and writes nothing.
 * Logs never include names or email addresses.
 */
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { db, emailOf, env, send } from '../notify/aws.ts';
import { inGroup, leaveEmail, wantsEmail, type MemberImage, type PlanImage } from '../notify/core.ts';

type Input = { groupId: string; memberId: string; date: string; minute: number };

export const handler = async (input: Input) => {
  const get = async <T>(table: string, id: string) => (await db.send(new GetCommand({ TableName: table, Key: { id } }))).Item as T | undefined;
  const [plan, group, member] = await Promise.all([
    get<PlanImage>(env.plan, input.groupId),
    get<{ name: string; date: string; memberIds?: string[] }>(env.group, input.groupId),
    get<MemberImage & { groupId: string }>(env.member, input.memberId),
  ]);
  const p = plan?.plan?.plan;
  const current =
    !!group && !!member && member.groupId === input.groupId && inGroup([member], group.memberIds).length === 1 &&
    group.date === input.date &&
    p?.status === 'ok' && p.meetMin != null && plan?.leaves?.[input.memberId] === input.minute;
  if (!current || !wantsEmail(member!) || !env.sender) {
    console.log(JSON.stringify({ event: 'reminder', sent: false, reason: current ? 'off' : 'stale' }));
    return;
  }
  const to = await emailOf(member!.owner!);
  if (!to) return void console.log(JSON.stringify({ event: 'reminder', sent: false, reason: 'no-address' }));
  await send(to, leaveEmail(group!.name, p!.meetMin!, p!.explanation ?? '', env.site));
  console.log(JSON.stringify({ event: 'reminder', sent: true }));
};
