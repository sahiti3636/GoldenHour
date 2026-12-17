/**
 * Local-metre projection around the fixed campus origin, plus point-in-polygon.
 * Pure functions: no Node APIs, safe for the browser, Lambda and Vitest.
 */
import { CAMPUS_ORIGIN } from "./types";

/** Mean Earth radius in metres (IUGG). */
export const EARTH_RADIUS_M = 6371008.8;

const DEG = Math.PI / 180;

export interface XY {
  x: number; // metres east of the origin
  y: number; // metres north of the origin
}

/** A ring in local metres: [x, y] pairs. */
export type LocalRing = [number, number][];
/** A polygon in local metres: outer ring first, then holes. */
export type LocalPolygon = LocalRing[];

/**
 * Equirectangular projection around the campus origin. Over a ~1 km campus
 * the error against a true geodesic is well under 1 cm.
 */
export function toLocal(
  lon: number,
  lat: number,
  lat0: number = CAMPUS_ORIGIN.lat,
  lon0: number = CAMPUS_ORIGIN.lon,
): XY {
  return {
    x: EARTH_RADIUS_M * (lon - lon0) * DEG * Math.cos(lat0 * DEG),
    y: EARTH_RADIUS_M * (lat - lat0) * DEG,
  };
}

/** Inverse of toLocal. Returns [lon, lat] (GeoJSON order). */
export function fromLocal(
  x: number,
  y: number,
  lat0: number = CAMPUS_ORIGIN.lat,
  lon0: number = CAMPUS_ORIGIN.lon,
): [number, number] {
  const lon = lon0 + x / (EARTH_RADIUS_M * Math.cos(lat0 * DEG) * DEG);
  const lat = lat0 + y / (EARTH_RADIUS_M * DEG);
  return [lon, lat];
}

/** Distance tolerance (metres) for "on the edge". */
const EDGE_EPS = 1e-6;

function onSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay) <= EDGE_EPS;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= EDGE_EPS;
}

/**
 * Even-odd point-in-polygon over ALL rings (outer + holes), so holes are respected.
 * A point ON any edge (within 1 micrometre) counts as inside, so a spot on a
 * wall or against a courtyard's inner wall is never reported as open sky.
 * Works for closed or open rings.
 */
export function pointInPolygon(pt: XY | [number, number], polygon: LocalPolygon): boolean {
  const px = Array.isArray(pt) ? pt[0] : pt.x;
  const py = Array.isArray(pt) ? pt[1] : pt.y;
  let inside = false;
  for (const ring of polygon) {
    const n = ring.length;
    if (n < 2) continue;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (onSegment(px, py, xj, yj, xi, yi)) return true;
      if (yi > py !== yj > py) {
        const xCross = xj + ((py - yj) * (xi - xj)) / (yi - yj);
        if (px < xCross) inside = !inside;
      }
    }
  }
  return inside;
}
