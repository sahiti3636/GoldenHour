/**
 * Building shadows on level ground, and sunny intervals for spots.
 * Pure functions: no Node APIs, safe for the browser, Lambda and Vitest.
 *
 * A building is a vertical prism over its footprint P, from minHeightM to heightM.
 * Its shadow is the SWEEP of P along the shadow vector, NOT a convex hull
 * (a convex hull is wrong for L-shaped and courtyard buildings):
 *
 *   shadow = (P + d0) ∪ (P + d1) ∪ quads [a+d0, b+d0, b+d1, a+d1] for edges (a, b)
 *   with d0 = v * minHeightM, d1 = v * heightM, v = shadow offset per metre of height.
 *
 * Only edges whose outward normal points along the shadow (n · v > 0) are needed:
 * a point of the sweep that lies in neither copy of P is reached by leaving P through
 * such an edge. The quads of the other edges are covered anyway, so they are skipped.
 * Holes are edges too, so courtyards cast shadows into themselves.
 */
import polygonClipping, { type MultiPolygon as PCMultiPolygon, type Polygon as PCPolygon } from "polygon-clipping";
import { fromLocal, pointInPolygon, toLocal, type LocalPolygon, type LocalRing } from "./geo";
import { shadowVector, sunAt } from "./sun";
import type {
  Building,
  MinuteRange,
  OutFeature,
  OutFeatureCollection,
  Position,
  SpotLike,
  SunInterval,
  Transition,
} from "./types";

// ---------------------------------------------------------------- local cache

interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface LocalBuilding {
  id: string;
  heightM: number;
  minHeightM: number;
  /** Cleaned polygons in local metres. Outer rings CCW, holes CW, open (no closing vertex). */
  polys: LocalPolygon[];
  bbox: BBox;
}

const cache = new WeakMap<Building, LocalBuilding>();

const round4 = (n: number) => Math.round(n * 1e4) / 1e4 + 0;

function signedArea(ring: LocalRing): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/** Round, drop the closing vertex, duplicates and collinear vertices. Returns an open ring. */
function cleanRing(ring: LocalRing): LocalRing {
  const pts: LocalRing = [];
  for (const [x, y] of ring) {
    const p: [number, number] = [round4(x), round4(y)];
    const last = pts[pts.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p); // drop repeated vertices
  }
  while (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) {
    pts.pop(); // drop the closing vertex
  }
  let changed = true;
  while (changed && pts.length >= 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (Math.abs(cross) < 1e-8) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

function localBuilding(b: Building): LocalBuilding {
  const hit = cache.get(b);
  if (hit) return hit;
  const raw: Position[][][] =
    b.geometry.type === "Polygon" ? [b.geometry.coordinates] : b.geometry.coordinates;
  const polys: LocalPolygon[] = [];
  const bbox: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const poly of raw) {
    const out: LocalPolygon = [];
    poly.forEach((ring, ri) => {
      let r = cleanRing(ring.map(([lon, lat]) => {
        const p = toLocal(lon, lat);
        return [p.x, p.y] as [number, number];
      }));
      if (r.length < 3) return;
      const area = signedArea(r);
      if (Math.abs(area) < 1e-6) return;
      // outer CCW (area > 0), holes CW (area < 0): material is always on the LEFT of a->b.
      if ((ri === 0 && area < 0) || (ri > 0 && area > 0)) r = r.slice().reverse();
      if (ri === 0) {
        for (const [x, y] of r) {
          bbox.minX = Math.min(bbox.minX, x);
          bbox.minY = Math.min(bbox.minY, y);
          bbox.maxX = Math.max(bbox.maxX, x);
          bbox.maxY = Math.max(bbox.maxY, y);
        }
      } else if (out.length === 0) {
        return; // a hole without its outer ring
      }
      out.push(r);
    });
    if (out.length) polys.push(out);
  }
  const lb: LocalBuilding = {
    id: String(b.properties.buildingId),
    heightM: b.properties.heightM,
    minHeightM: b.properties.minHeightM ?? 0,
    polys,
    bbox,
  };
  cache.set(b, lb);
  return lb;
}

// ---------------------------------------------------------------- sweep pieces

type Vec = { dx: number; dy: number };

function translate(poly: LocalPolygon, d: Vec): PCPolygon {
  return poly.map((ring) => closeRing(ring.map(([x, y]) => [round4(x + d.dx), round4(y + d.dy)] as [number, number])));
}

function closeRing(r: LocalRing): LocalRing {
  return r.length ? [...r, [r[0][0], r[0][1]]] : r;
}

/** All quads of a building's sweep, as open CCW rings in local metres. */
function sweepQuads(lb: LocalBuilding, d0: Vec, d1: Vec): LocalRing[] {
  const sx = d1.dx - d0.dx;
  const sy = d1.dy - d0.dy;
  const quads: LocalRing[] = [];
  for (const poly of lb.polys) {
    for (const ring of poly) {
      for (let i = 0, n = ring.length; i < n; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[(i + 1) % n];
        // outward normal (material on the left) = right-hand normal of a->b
        const nx = by - ay;
        const ny = -(bx - ax);
        if (nx * sx + ny * sy <= 0) continue; // edge faces the sun (or parallel): quad is covered
        const q: LocalRing = [
          [round4(ax + d0.dx), round4(ay + d0.dy)],
          [round4(bx + d0.dx), round4(by + d0.dy)],
          [round4(bx + d1.dx), round4(by + d1.dy)],
          [round4(ax + d1.dx), round4(ay + d1.dy)],
        ];
        const area = signedArea(q);
        if (Math.abs(area) < 1e-6) continue;
        quads.push(area < 0 ? q.reverse() : q);
      }
    }
  }
  return quads;
}

function scale(v: Vec, k: number): Vec {
  return { dx: v.dx * k, dy: v.dy * k };
}

/** Polygon-clipping pieces of one building's shadow (footprint included when minHeightM is 0). */
function buildingPieces(lb: LocalBuilding, v: Vec): PCPolygon[] {
  const d0 = scale(v, lb.minHeightM);
  const d1 = scale(v, lb.heightM);
  const pieces: PCPolygon[] = [];
  for (const poly of lb.polys) {
    pieces.push(translate(poly, d0));
    pieces.push(translate(poly, d1));
  }
  for (const q of sweepQuads(lb, d0, d1)) pieces.push([closeRing(q)]);
  return pieces;
}

function unionAll(pieces: PCPolygon[]): PCMultiPolygon {
  if (pieces.length === 0) return [];
  const [first, ...rest] = pieces;
  return polygonClipping.union(first, ...rest);
}

function toLonLat(mp: PCMultiPolygon): Position[][][] {
  return mp.map((poly) => poly.map((ring) => ring.map(([x, y]) => fromLocal(x, y))));
}

// ---------------------------------------------------------------- public: polygons

export interface ShadowPolygonsOptions {
  /** true (default): ONE MultiPolygon feature = union of all shadows and footprints. */
  merge?: boolean;
}

/**
 * Shadows of all buildings at `minute` (IST) on `date`, as GeoJSON in [lon, lat].
 * merge=true  -> one feature, properties { date, minute, altitudeDeg, shadowBearingDeg }.
 * merge=false -> one feature per building, properties { buildingId, heightM }.
 * Sun under 5 degrees -> empty FeatureCollection (never throws for that).
 */
export function shadowPolygons(
  buildings: Building[],
  date: string,
  minute: number,
  opts: ShadowPolygonsOptions = {},
): OutFeatureCollection {
  const merge = opts.merge ?? true;
  const v = shadowVector(date, minute, 1);
  if (!v || buildings.length === 0) return { type: "FeatureCollection", features: [] };
  const locals = buildings.map(localBuilding);

  if (!merge) {
    const features: OutFeature[] = [];
    locals.forEach((lb) => {
      if (!lb.polys.length) return;
      features.push({
        type: "Feature",
        geometry: { type: "MultiPolygon", coordinates: toLonLat(unionAll(buildingPieces(lb, v))) },
        properties: { buildingId: lb.id, heightM: lb.heightM },
      });
    });
    return { type: "FeatureCollection", features };
  }

  // Union each building's few pieces first, then the per-building results:
  // much cheaper than one union over every piece at once.
  const perBuilding: PCPolygon[] = [];
  for (const lb of locals) {
    if (!lb.polys.length) continue;
    const pieces = buildingPieces(lb, v);
    // footprints too (matters only for raised structures; ground buildings already include it)
    if (lb.minHeightM > 0) for (const poly of lb.polys) pieces.push(translate(poly, { dx: 0, dy: 0 }));
    perBuilding.push(...unionAll(pieces));
  }
  const s = sunAt(date, minute);
  const pieces = perBuilding;
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "MultiPolygon", coordinates: toLonLat(unionAll(pieces)) },
        properties: { date, minute, altitudeDeg: s.altitudeDeg, shadowBearingDeg: s.shadowBearingDeg },
      },
    ],
  };
}

// ---------------------------------------------------------------- public: point tests

type P2 = [number, number];

function spotLocal(spot: Pick<SpotLike, "lon" | "lat">): P2 {
  const p = toLocal(spot.lon, spot.lat);
  return [p.x, p.y];
}

function inFootprint(lb: LocalBuilding, p: P2): boolean {
  const { bbox } = lb;
  if (p[0] < bbox.minX - 1e-6 || p[0] > bbox.maxX + 1e-6 || p[1] < bbox.minY - 1e-6 || p[1] > bbox.maxY + 1e-6) {
    return false;
  }
  return lb.polys.some((poly) => pointInPolygon(p, poly));
}

/** Is local point p inside the sweep of building lb for shadow vector v (per metre)? */
function inBuildingShadow(lb: LocalBuilding, p: P2, v: Vec): boolean {
  const d0 = scale(v, lb.minHeightM);
  const d1 = scale(v, lb.heightM);
  const { bbox } = lb;
  const minX = bbox.minX + Math.min(d0.dx, d1.dx);
  const maxX = bbox.maxX + Math.max(d0.dx, d1.dx);
  const minY = bbox.minY + Math.min(d0.dy, d1.dy);
  const maxY = bbox.maxY + Math.max(d0.dy, d1.dy);
  const e = 1e-6;
  if (p[0] < minX - e || p[0] > maxX + e || p[1] < minY - e || p[1] > maxY + e) return false;
  for (const poly of lb.polys) {
    if (pointInPolygon([p[0] - d0.dx, p[1] - d0.dy], poly)) return true;
    if (pointInPolygon([p[0] - d1.dx, p[1] - d1.dy], poly)) return true;
  }
  for (const q of sweepQuads(lb, d0, d1)) if (pointInPolygon(p, [q])) return true;
  return false;
}

/** Per-minute state of a local point: sunlit, plus the buildings shading it. */
function stateAt(locals: LocalBuilding[], p: P2, date: string, minute: number, wantIds: boolean) {
  const v = shadowVector(date, minute, 1);
  if (!v) return { sunlit: false, ids: [] as string[], lowSun: true };
  const ids: string[] = [];
  for (const lb of locals) {
    if (inBuildingShadow(lb, p, v)) {
      ids.push(lb.id);
      if (!wantIds) break;
    }
  }
  return { sunlit: ids.length === 0, ids, lowSun: false };
}

/**
 * true only if the sun is at least 5 degrees up, the spot is not inside or on the edge
 * of any footprint (under a roof is never sunlit), and no building's shadow covers it.
 */
export function isSunlit(spot: Pick<SpotLike, "lon" | "lat">, buildings: Building[], date: string, minute: number): boolean {
  const p = spotLocal(spot);
  const locals = buildings.map(localBuilding);
  if (locals.some((lb) => inFootprint(lb, p))) return false;
  return stateAt(locals, p, date, minute, false).sunlit;
}

/** buildingIds whose shadow covers the spot at that minute (debugging and field work). */
export function shadingBuildings(
  spot: Pick<SpotLike, "lon" | "lat">,
  buildings: Building[],
  date: string,
  minute: number,
): string[] {
  const p = spotLocal(spot);
  return stateAt(buildings.map(localBuilding), p, date, minute, true).ids;
}

// ---------------------------------------------------------------- public: intervals

/**
 * Merge per-minute sunlit flags into HALF-OPEN runs: startMin = first sunlit minute,
 * endMin = first shaded minute after the run (or flags.length). Never joins across shade.
 */
export function mergeRuns(flags: boolean[]): MinuteRange[] {
  const runs: MinuteRange[] = [];
  let start = -1;
  for (let m = 0; m <= flags.length; m++) {
    const on = m < flags.length && flags[m];
    if (on && start < 0) start = m;
    if (!on && start >= 0) {
      runs.push({ startMin: start, endMin: m });
      start = -1;
    }
  }
  return runs;
}

function spotConfidence(spot: SpotLike): SunInterval["confidence"] {
  return spot.nearTrees === true ? "low" : spot.confidence;
}

/**
 * Sunny intervals for one spot on one date. Every minute 0..1439 is sampled at HH:MM:00 IST.
 * endMin is exclusive (first shaded minute), so available minutes = endMin - startMin.
 */
export function intervalsForSpot(spot: SpotLike, buildings: Building[], date: string): SunInterval {
  const p = spotLocal(spot);
  const locals = buildings.map(localBuilding);
  const confidence = spotConfidence(spot);
  if (locals.some((lb) => inFootprint(lb, p))) return { spotId: spot.spotId, date, intervals: [], confidence };
  const flags: boolean[] = new Array(1440);
  for (let m = 0; m < 1440; m++) flags[m] = stateAt(locals, p, date, m, false).sunlit;
  return { spotId: spot.spotId, date, intervals: mergeRuns(flags), confidence };
}

/**
 * Every sun/shade change at the spot during the day (field-work list).
 * buildingIds are the buildings shading the spot on the shaded side; an empty list
 * means the change is the sun crossing the 5 degree cutoff, not a building.
 */
export function transitionsForSpot(spot: SpotLike, buildings: Building[], date: string): Transition[] {
  const p = spotLocal(spot);
  const locals = buildings.map(localBuilding);
  if (locals.some((lb) => inFootprint(lb, p))) return [];
  const out: Transition[] = [];
  let prev = stateAt(locals, p, date, 0, true);
  for (let m = 1; m < 1440; m++) {
    const cur = stateAt(locals, p, date, m, true);
    if (cur.sunlit !== prev.sunlit) {
      out.push(
        cur.sunlit
          ? { minute: m, kind: "shade->sun", buildingIds: prev.ids }
          : { minute: m, kind: "sun->shade", buildingIds: cur.ids },
      );
    }
    prev = cur;
  }
  return out;
}
