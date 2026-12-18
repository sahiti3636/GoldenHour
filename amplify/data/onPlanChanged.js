// onPlanChanged(groupId): only members of the group may listen, and they receive only that group's
// plans. The group is read when the phone subscribes; anyone not in its memberIds is refused.
import { util, extensions } from '@aws-appsync/utils';
import { get } from '@aws-appsync/utils/dynamodb';

export function request(ctx) {
  return get({ key: { id: ctx.args.groupId } });
}

export function response(ctx) {
  const me = `${ctx.identity.sub}::${ctx.identity.username}`;
  const members = ctx.result?.memberIds ?? [];
  if (!members.includes(me)) util.unauthorized();
  extensions.setSubscriptionFilter(util.transform.toSubscriptionFilter({ groupId: { eq: ctx.args.groupId } }));
  return null;
}
