/**
 * Nightly sun times without AWS calls, so it can be tested on a laptop. Uses Person 1's engine as it
 * is: parseSpots (engine/scripts/lib.ts) and intervalsForSpot (engine/index.ts). The output has the
 * same rows and order as `npm run engine:intervals`. (engine/scripts/computeIntervals.ts is not
 * imported: it runs its command when it is the entry file, which a bundle makes it.)
 */
import { intervalsForSpot } from '../../../engine/index.ts';
import { parseSpots } from '../../../engine/scripts/lib.ts';
import type { Building } from '../../../engine/types.ts';
import type { SunInterval } from '../../../contract/types.ts';

export const DAYS = 7;

/** Today's date in India ("YYYY-MM-DD"). */
export const todayIST = (now = Date.now()) => new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** `date` plus `n` days. */
export const addDays = (date: string, n: number) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

/** Sun times for every spot on `days` dates from `from`, in the same form and order as engine:intervals. */
export function sunTimes(spotsJson: unknown, buildings: Building[], from: string, days = DAYS): SunInterval[] {
  const spots = [...parseSpots(spotsJson)].sort((a, b) => a.spotId.localeCompare(b.spotId));
  const out: SunInterval[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    for (const spot of spots) {
      const si = intervalsForSpot(spot, buildings, date);
      out.push({
        spotId: si.spotId,
        date: si.date,
        intervals: si.intervals.map((r) => ({ startMin: r.startMin, endMin: r.endMin })),
        confidence: si.confidence,
      });
    }
  }
  return out;
}

/**
 * The new nightly file: fresh rows replace older ones for the same bench and date. Days before
 * yesterday are dropped, so the file stays small.
 */
export function merge(previous: SunInterval[], fresh: SunInterval[], today: string): SunInterval[] {
  const key = (r: SunInterval) => r.date + '|' + r.spotId;
  const byKey = new Map(previous.filter((r) => r.date >= addDays(today, -1)).map((r) => [key(r), r]));
  for (const r of fresh) byKey.set(key(r), r);
  return [...byKey.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.spotId.localeCompare(b.spotId)));
}
