/**
 * The shared data files, read from S3 once per Lambda container (Amplify Storage, see ../../storage).
 *
 *   data/graph.json         walking graph (Person 2)
 *   data/spots.geojson      benches (Person 2)
 *   data/sunIntervals.json  sun times per bench and date (Person 1), from the repo
 *   nightly/sunIntervals.json  the next 7 days, from the nightly engine run (../sun-nightly);
 *                              its rows replace the repo's for the same bench and date
 *
 * They are put on globalThis.GOLDENHOUR_DATA, where app/src/shared.ts looks before falling back to
 * the copies bundled into the function. A new file in S3 is picked up by new containers.
 */
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';

const s3 = new S3Client({});
const FILES = { graph: 'data/graph.json', spots: 'data/spots.geojson', sun: 'data/sunIntervals.json' } as const;

export type Source = 's3' | 'bundled';

async function read(key: string): Promise<unknown> {
  const r = await s3.send(new GetObjectCommand({ Bucket: process.env.DATA_BUCKET!, Key: key }));
  return JSON.parse(await r.Body!.transformToString());
}
/** The nightly file, or [] before the first nightly run. */
const nightly = () =>
  read('nightly/sunIntervals.json').catch((e) => {
    if ((e as Error).name === 'NoSuchKey') return [];
    throw e;
  }) as Promise<SunRow[]>;

type SunRow = { spotId: string; date: string };
/** Repo rows, with nightly rows replacing any for the same bench and date. */
export function mergeSun(base: SunRow[], fresh: SunRow[]): SunRow[] {
  const key = (r: SunRow) => r.date + '|' + r.spotId;
  const byKey = new Map(base.map((r) => [key(r), r]));
  for (const r of fresh) byKey.set(key(r), r);
  return [...byKey.values()];
}

/** Loads the three files into globalThis.GOLDENHOUR_DATA. Falls back to the bundled copies if S3 fails. */
export async function loadData(): Promise<Source> {
  if (!process.env.DATA_BUCKET) return 'bundled';
  try {
    const [graph, spots, sun, fresh] = await Promise.all([read(FILES.graph), read(FILES.spots), read(FILES.sun), nightly()]);
    (globalThis as { GOLDENHOUR_DATA?: unknown }).GOLDENHOUR_DATA = { graph, spots, sun: mergeSun(sun as SunRow[], fresh) };
    return 's3';
  } catch (e) {
    console.error(JSON.stringify({ event: 'data-fallback', error: (e as Error).name }));
    return 'bundled';
  }
}
