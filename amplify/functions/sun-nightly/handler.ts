/**
 * Nightly, from EventBridge Scheduler: reads data/spots.geojson and data/buildings.geojson from S3,
 * computes the next 7 days of sun times with the engine, merges them into nightly/sunIntervals.json
 * and writes it back. The plan Lambda reads that file on top of data/sunIntervals.json.
 */
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DAYS, merge, sunTimes, todayIST } from './core.ts';
import type { SunInterval } from '../../../contract/types.ts';

const s3 = new S3Client({});
const Bucket = process.env.DATA_BUCKET!;
export const NIGHTLY_KEY = 'nightly/sunIntervals.json';

async function read(Key: string): Promise<unknown | null> {
  try {
    const r = await s3.send(new GetObjectCommand({ Bucket, Key }));
    return JSON.parse(await r.Body!.transformToString());
  } catch (e) {
    if ((e as Error).name === 'NoSuchKey') return null;
    throw e;
  }
}

export const handler = async () => {
  const t0 = Date.now();
  const today = todayIST();
  const [spots, buildings, previous] = await Promise.all([read('data/spots.geojson'), read('data/buildings.geojson'), read(NIGHTLY_KEY)]);
  if (!spots || !buildings) throw new Error('data/spots.geojson or data/buildings.geojson is missing from the bucket');
  const fresh = sunTimes(spots, (buildings as { features: never[] }).features, today, DAYS);
  const computeMs = Date.now() - t0;
  const rows = merge((previous as SunInterval[] | null) ?? [], fresh, today);
  await s3.send(
    new PutObjectCommand({ Bucket, Key: NIGHTLY_KEY, Body: JSON.stringify(rows), ContentType: 'application/json' }),
  );
  const summary = { event: 'sun-nightly', from: today, days: DAYS, fresh: fresh.length, rows: rows.length, computeMs, ms: Date.now() - t0, memoryMB: Math.round(process.memoryUsage().rss / 1e6) };
  console.log(JSON.stringify(summary));
  return summary;
};
