import { defineFunction } from '@aws-amplify/backend';

/** joinGroup and claimMember: checks the invite code and adds the caller to the group. */
export const joinGroup = defineFunction({
  name: 'join-group',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 10,
  resourceGroupName: 'data',
});
