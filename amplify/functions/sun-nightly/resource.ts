import { defineFunction } from '@aws-amplify/backend';

/**
 * Nightly sun times: runs Person 1's shadow engine for the next 7 days and writes
 * nightly/sunIntervals.json to the data bucket. Started by EventBridge Scheduler (see ../../backend.ts).
 * A 7-day run takes about 3 s on a laptop; the 2-minute limit leaves wide room.
 */
export const sunNightly = defineFunction({
  name: 'sun-nightly',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 1024,
  timeoutSeconds: 120,
});
