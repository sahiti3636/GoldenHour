/**
 * Field-work analysis on top of the engine: transitions in time windows,
 * +/- floor sensitivity, and fitting a building height to an observed transition.
 * Pure (no file I/O), so it is unit-tested.
 */
import { isSunlit, shadingBuildings, transitionsForSpot } from "../shadow";
import type { Building, SpotLike, Transition } from "../types";
import { FLOOR_HEIGHT_M } from "./lib";

export const NOT_FILMABLE_RANGE_MIN = 4;

export function inWindows(minute: number, windows: [number, number][] | null): boolean {
  return !windows || windows.some(([a, b]) => minute >= a && minute <= b);
}

/** Copy of `buildings` with the given ids' heights changed by deltaM (never below 1 m). */
export function withHeightDelta(buildings: Building[], ids: string[], deltaM: number): Building[] {
  const set = new Set(ids);
  return buildings.map((b) =>
    set.has(b.properties.buildingId)
      ? {
          ...b,
          properties: {
            ...b.properties,
            heightM: Math.max((b.properties.minHeightM ?? 0) + 1, b.properties.heightM + deltaM),
          },
        }
      : b,
  );
}

/** Copy of `buildings` with one building's height set to heightM. */
export function withHeight(buildings: Building[], id: string, heightM: number): Building[] {
  return buildings.map((b) => (b.properties.buildingId === id ? { ...b, properties: { ...b.properties, heightM } } : b));
}

/** The same-kind transition nearest `minute` (within maxGap), optionally caused by `buildingId`. */
export function nearestTransition(
  list: Transition[],
  kind: Transition["kind"],
  minute: number,
  maxGap = 90,
  buildingId?: string,
): Transition | null {
  let best: Transition | null = null;
  for (const t of list) {
    if (t.kind !== kind) continue;
    if (buildingId && !t.buildingIds.includes(buildingId)) continue;
    const gap = Math.abs(t.minute - minute);
    if (gap > maxGap) continue;
    if (!best || gap < Math.abs(best.minute - minute)) best = t;
  }
  return best;
}

export interface SensitivityRow {
  spotId: string;
  minute: number;
  kind: Transition["kind"];
  buildingIds: string[];
  /** Transition minute with casting buildings one floor shorter / taller (null = transition vanishes). */
  shorter: number | null;
  taller: number | null;
  early: number;
  late: number;
  range: number;
  filmable: boolean;
  note: string;
}

/**
 * For each transition of the spot inside the windows, re-run with every casting building
 * at -floors and +floors (x 3.3 m) and report the predicted range.
 */
export function sensitivityForSpot(
  spot: SpotLike,
  buildings: Building[],
  date: string,
  windows: [number, number][] | null,
  floors = 1,
): SensitivityRow[] {
  const base = transitionsForSpot(spot, buildings, date).filter((t) => inWindows(t.minute, windows));
  return base.map((t) => {
    if (t.buildingIds.length === 0) {
      return {
        spotId: spot.spotId, minute: t.minute, kind: t.kind, buildingIds: [], shorter: t.minute, taller: t.minute,
        early: t.minute, late: t.minute, range: 0, filmable: false,
        note: "sun crossing 5 deg (model cutoff, not a real edge)",
      };
    }
    const dM = floors * FLOOR_HEIGHT_M;
    const at = (delta: number) => {
      const tr = transitionsForSpot(spot, withHeightDelta(buildings, t.buildingIds, delta), date);
      return nearestTransition(tr, t.kind, t.minute, 90)?.minute ?? null;
    };
    const shorter = at(-dM);
    const taller = at(+dM);
    const vals = [t.minute, ...(shorter !== null ? [shorter] : []), ...(taller !== null ? [taller] : [])];
    const early = Math.min(...vals);
    const late = Math.max(...vals);
    const vanishes = shorter === null || taller === null;
    const range = late - early;
    return {
      spotId: spot.spotId, minute: t.minute, kind: t.kind, buildingIds: t.buildingIds, shorter, taller, early, late, range,
      filmable: !vanishes && range <= NOT_FILMABLE_RANGE_MIN,
      note: vanishes ? `transition vanishes at ${shorter === null ? "-" : "+"}${floors} floor` : range > NOT_FILMABLE_RANGE_MIN ? "not filmable (range > 4 min)" : "",
    };
  });
}

/**
 * Transitions between minutes `from` and `to` only (same semantics as transitionsForSpot).
 * Used by fitHeight, which re-evaluates hundreds of heights.
 */
export function transitionsInRange(spot: SpotLike, buildings: Building[], date: string, from: number, to: number): Transition[] {
  const lo = Math.max(0, from);
  const hi = Math.min(1439, to);
  const out: Transition[] = [];
  let prev = isSunlit(spot, buildings, date, lo);
  for (let m = lo + 1; m <= hi; m++) {
    const cur = isSunlit(spot, buildings, date, m);
    if (cur !== prev) {
      const ids = shadingBuildings(spot, buildings, date, cur ? m - 1 : m);
      out.push({ minute: m, kind: cur ? "shade->sun" : "sun->shade", buildingIds: ids });
    }
    prev = cur;
  }
  return out;
}

export interface FitResult {
  buildingId: string;
  kind: Transition["kind"];
  oldHeightM: number;
  oldPredicted: number;
  observed: number;
  /** Heights (0.1 m steps) whose predicted transition equals the observed minute. */
  matchLow: number | null;
  matchHigh: number | null;
  fittedHeightM: number;
  fittedPredicted: number;
  impliedFloors: number;
  /** oldPredicted - observed (positive: the model was late). */
  oldMissMin: number;
  newMissMin: number;
  /** True when every height gives the same minute: the edge is set by a corner and the sun's direction, not by height. */
  heightIndependent: boolean;
}

/**
 * Find the casting building's height whose predicted transition matches the observed minute.
 * Scans heightM from lo to hi in 0.1 m steps (no monotonicity assumption), keeps the
 * heights that hit the observed minute exactly, and returns the middle of that range;
 * if none hit it, the height with the smallest miss (closest to the old height on ties).
 */
export function fitHeight(
  spot: SpotLike,
  buildings: Building[],
  date: string,
  observed: number,
  opts: { buildingId?: string; kind?: Transition["kind"]; lo?: number; hi?: number } = {},
): FitResult {
  const base = transitionsForSpot(spot, buildings, date).filter((t) => t.buildingIds.length > 0);
  const candidates = base.filter(
    (t) => (!opts.kind || t.kind === opts.kind) && (!opts.buildingId || t.buildingIds.includes(opts.buildingId)),
  );
  if (!candidates.length) {
    throw new Error(`no building-caused transition at ${spot.spotId} on ${date}${opts.buildingId ? ` by ${opts.buildingId}` : ""}${opts.kind ? ` (${opts.kind})` : ""}`);
  }
  const t = candidates.reduce((a, b) => (Math.abs(b.minute - observed) < Math.abs(a.minute - observed) ? b : a));
  if (!opts.buildingId && t.buildingIds.length > 1) {
    throw new Error(`transition at ${t.minute} is cast by several buildings (${t.buildingIds.join(", ")}): pass --building`);
  }
  const buildingId = opts.buildingId ?? t.buildingIds[0];
  const b = buildings.find((x) => x.properties.buildingId === buildingId);
  if (!b) throw new Error(`building ${buildingId} not found`);
  const oldH = b.properties.heightM;
  const lo = Math.max(opts.lo ?? 2, (b.properties.minHeightM ?? 0) + 0.1);
  const hi = opts.hi ?? 60;

  const predictAt = (h: number): number | null => {
    const tr = transitionsInRange(spot, withHeight(buildings, buildingId, h), date, observed - 125, observed + 125);
    return nearestTransition(tr, t.kind, observed, 120, buildingId)?.minute ?? null;
  };
  const hits: number[] = [];
  const seenMinutes = new Set<number>();
  let best: { h: number; miss: number } | null = null;
  for (let k = Math.round(lo * 10); k <= Math.round(hi * 10); k++) {
    const h = k / 10;
    const p = predictAt(h);
    if (p === null) continue;
    seenMinutes.add(p);
    const miss = Math.abs(p - observed);
    if (miss === 0) hits.push(h);
    if (!best || miss < best.miss || (miss === best.miss && Math.abs(h - oldH) < Math.abs(best.h - oldH))) best = { h, miss };
  }
  if (!best) throw new Error(`no height in ${lo}-${hi} m reproduces a ${t.kind} transition near the observed time`);
  // middle of the matching heights, snapped to an actual hit in case they are not contiguous
  const mid = hits.length ? (hits[0] + hits[hits.length - 1]) / 2 : best.h;
  const fitted = hits.length ? hits.reduce((a, h) => (Math.abs(h - mid) < Math.abs(a - mid) ? h : a)) : best.h;
  const fittedPredicted = predictAt(fitted)!;
  return {
    buildingId, kind: t.kind, oldHeightM: oldH, oldPredicted: t.minute, observed,
    matchLow: hits.length ? hits[0] : null, matchHigh: hits.length ? hits[hits.length - 1] : null,
    fittedHeightM: fitted, fittedPredicted, impliedFloors: Math.round((fitted / FLOOR_HEIGHT_M) * 10) / 10,
    oldMissMin: t.minute - observed, newMissMin: fittedPredicted - observed,
    heightIndependent: seenMinutes.size === 1,
  };
}
