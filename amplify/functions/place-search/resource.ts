import { defineFunction } from '@aws-amplify/backend';

/** searchPlaces: address search with Amazon Location (Places), limited to the area around the parks. */
export const placeSearch = defineFunction({
  name: 'place-search',
  entry: './handler.ts',
  runtime: 22,
  timeoutSeconds: 10,
  resourceGroupName: 'data',
});
