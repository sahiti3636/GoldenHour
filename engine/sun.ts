/**
 * Sun position for the campus, built ONLY from IST wall-clock strings.
 * Pure functions: no Node APIs, safe for the browser, Lambda and Vitest.
 */
import SunCalc from "suncalc";
import { CAMPUS_ORIGIN, type SunPosition } from "./types";

/** Below this sun altitude everything counts as shade (shadows over 11x height). */
export const MIN_SUN_ALT_DEG = 5;

const RAD = 180 / Math.PI;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The real instant for `minute` after IST midnight on `date`.
 * Built from a "+05:30" string so the machine's time zone NEVER matters
 * (Lambda runs in UTC, laptops don't). Never use setHours/getHours here.
 */
export function instantIST(date: string, minute: number): Date {
  if (!DATE_RE.test(date)) throw new Error(`date must be YYYY-MM-DD, got "${date}"`);
  if (!Number.isInteger(minute) || minute < 0 || minute > 1439) {
    throw new Error(`minute must be an integer in 0..1439, got ${minute}`);
  }
  const hh = String(Math.floor(minute / 60)).padStart(2, "0");
  const mm = String(minute % 60).padStart(2, "0");
  const d = new Date(`${date}T${hh}:${mm}:00+05:30`);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid date "${date}"`);
  return d;
}

/** Normalise an angle in degrees to [0, 360). */
export function norm360(deg: number): number {
  let r = deg % 360;
  if (r < 0) r += 360; // a tiny negative can round up to exactly 360
  return r >= 360 ? 0 : r + 0; // "+ 0" turns -0 into 0
}

export function sunAt(
  date: string,
  minute: number,
  lat0: number = CAMPUS_ORIGIN.lat,
  lon0: number = CAMPUS_ORIGIN.lon,
): SunPosition {
  const pos = SunCalc.getPosition(instantIST(date, minute), lat0, lon0);
  const altitudeDeg = pos.altitude * RAD;
  // !!! AZIMUTH TRAP !!!
  // SunCalc's `azimuth` is in RADIANS, measured FROM SOUTH, positive toward WEST
  // (south = 0, west = +PI/2, east = -PI/2). It is NOT a compass bearing.
  // Compass bearing (from north, clockwise) = azimuth in degrees + 180.
  // Reading it as a bearing directly flips every shadow by 180 degrees.
  const bearingDeg = norm360(pos.azimuth * RAD + 180);
  const shadowBearingDeg = norm360(bearingDeg + 180);
  const shadowRatio =
    altitudeDeg >= MIN_SUN_ALT_DEG ? 1 / Math.tan(pos.altitude) : Number.POSITIVE_INFINITY;
  return { altitudeDeg, bearingDeg, shadowBearingDeg, shadowRatio };
}

/**
 * Ground offset (metres east dx, north dy) of the top edge of a wall `heightM` tall,
 * pointing AWAY from the sun. null when the sun is under MIN_SUN_ALT_DEG
 * (including before sunrise and after sunset).
 */
export function shadowVector(
  date: string,
  minute: number,
  heightM: number,
  lat0: number = CAMPUS_ORIGIN.lat,
  lon0: number = CAMPUS_ORIGIN.lon,
): { dx: number; dy: number } | null {
  const s = sunAt(date, minute, lat0, lon0);
  if (s.altitudeDeg < MIN_SUN_ALT_DEG) return null;
  const L = heightM * s.shadowRatio;
  const b = s.bearingDeg / RAD;
  return { dx: -L * Math.sin(b), dy: -L * Math.cos(b) };
}
