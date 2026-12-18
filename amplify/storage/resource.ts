import { defineStorage } from '@aws-amplify/backend';

/**
 * S3 bucket for the shared data files (data/graph.json, data/spots.geojson, data/sunIntervals.json).
 * backend.ts uploads them from the repo on every deploy; the plan Lambda reads them. Phones do not
 * read this bucket, so no access rules are given here.
 */
export const storage = defineStorage({ name: 'goldenhourData' });
