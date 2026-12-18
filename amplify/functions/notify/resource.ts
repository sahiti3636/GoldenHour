import { defineFunction } from '@aws-amplify/backend';

/** Group emails: invites (AppSync), and "meeting moved" plus reminder scheduling (PlanRecord stream). */
export const notify = defineFunction({
  name: 'notify',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 30,
  resourceGroupName: 'data',
});
