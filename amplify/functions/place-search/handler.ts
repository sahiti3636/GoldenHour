/**
 * searchPlaces(text): up to 5 addresses in India within 1.5 km of the demo parks (HSR Layout,
 * Bengaluru), from Amazon Location's Places API. The app joins the one chosen to the walking graph.
 *
 * IntendedUse "Storage": the chosen point is saved on the group (Member.place), and Amazon Location's
 * terms allow storing results only when they are requested for storage.
 * Logs never include what was searched for.
 */
import { GeoPlacesClient, SearchTextCommand } from '@aws-sdk/client-geo-places';
import type { AppSyncResolverEvent } from 'aws-lambda';

const geo = new GeoPlacesClient({});
/** Centre of the demo site (engine/README.md) and the search radius in metres. */
const CENTRE: [number, number] = [77.6405, 12.9095];
const RADIUS_M = 1500;

export const handler = async (event: AppSyncResolverEvent<{ text: string }>) => {
  const text = String(event.arguments.text ?? '').trim().slice(0, 120);
  if (text.length < 3) return [];
  try {
    const r = await geo.send(
      new SearchTextCommand({
        QueryText: text,
        Filter: { Circle: { Center: CENTRE, Radius: RADIUS_M }, IncludeCountries: ['IND'] },
        IntendedUse: 'Storage',
        MaxResults: 5,
        Language: 'en',
      }),
    );
    const out = (r.ResultItems ?? [])
      .filter((p) => p.Position?.length === 2)
      .map((p) => ({ label: p.Title ?? p.Address?.Label ?? 'Unnamed place', lon: p.Position![0], lat: p.Position![1] }));
    console.log(JSON.stringify({ event: 'search', results: out.length }));
    return out;
  } catch (e) {
    console.error(JSON.stringify({ event: 'error', error: (e as Error).name }));
    throw new Error('Address search is not working just now. Choose a place from the list instead.');
  }
};
