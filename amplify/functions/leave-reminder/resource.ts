import { defineFunction } from '@aws-amplify/backend';

/** "Time to leave" emails, one per member per plan, started by EventBridge Scheduler. */
export const leaveReminder = defineFunction({
  name: 'leave-reminder',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 15,
  resourceGroupName: 'data',
});
