/**
 * Types for the Golden Hour shadow engine.
 *
 * Spot, SunInterval and Confidence come from the team contract (/contract/types.ts)
 * and are re-exported unchanged. Building is defined here: the contract leaves
 * buildings to the engine.
 *
 * Conventions (same as the contract):
 * - Times of day are whole minutes after LOCAL (IST, +05:30) midnight. 8:17 am = 497.
 * - Dates are "YYYY-MM-DD".
 * - Files store coordinates as [lon, lat] (GeoJSON order).
 * - Every { startMin, endMin } range is half-open: endMin is the first minute outside it.
 */
import type { Confidence, Spot, SunInterval } from "../contract/types";

export type { Confidence, Spot, SunInterval };

/**
 * Fixed origin for the local-metre projection: the centre of the demo site's OSM
 * extract (HSR Layout Sector 3, Bengaluru; data/raw/hsr_sector3.osm, bbox
 * S12.906 W77.6375 N12.913 E77.6435). Also where the sun is computed.
 */
export const SITE_ORIGIN = { lat: 12.9095, lon: 77.6405 } as const;

/**
 * Where a building's height came from. Priority: measured > floors (counted) > osm > satellite > assumed.
 * "satellite" = a satellite height estimate (Google Open Buildings 2.5D Temporal, 2023), roughly
 *   +-2-3 m; never a verified measurement.
 * "assumed" = no data at all; a stated default floor count was used (--assume-floors).
 */
export type HeightSource = "osm" | "floors" | "measured" | "satellite" | "assumed";

/**
 * The only Spot fields the engine reads. A full contract Spot fits; so does a test fixture.
 * nearTrees: true forces confidence "low"; null (not checked yet) leaves confidence as it is.
 */
export type SpotLike = Pick<Spot, "spotId" | "lon" | "lat" | "nearTrees" | "confidence">;

export interface BuildingProperties {
  buildingId: string;
  floors: number | null;
  heightM: number;
  heightSource: HeightSource;
  /**
   * OPTIONAL engine extension (not in the contract table): base height of a raised
   * structure such as a water tank on a roof. Default 0 = rises from the ground.
   */
  minHeightM?: number;
  name?: string;
}

export type Position = [number, number]; // [lon, lat]
export type Ring = Position[];

export interface PolygonGeometry {
  type: "Polygon";
  coordinates: Ring[];
}
export interface MultiPolygonGeometry {
  type: "MultiPolygon";
  coordinates: Ring[][];
}

/** GeoJSON polygon Feature with buildingId, floors, heightM, heightSource. */
export interface Building {
  type: "Feature";
  id?: string | number;
  geometry: PolygonGeometry | MultiPolygonGeometry;
  properties: BuildingProperties;
}

export interface BuildingCollection {
  type: "FeatureCollection";
  features: Building[];
}

/** Half-open run of sunny minutes: startMin is the first sunny minute, endMin the first shaded one (same shape as the contract's ranges). */
export interface MinuteRange {
  startMin: number;
  endMin: number;
}


/** Person 3 writes these. Person 1 only reads them for evidence. */
export interface ShadeReport {
  spotId: string;
  date: string;
  timeMin: number;
  note: string;
  groupId: string;
}

export interface SunPosition {
  altitudeDeg: number;
  /** Compass bearing of the sun: degrees from north, clockwise, in [0, 360). */
  bearingDeg: number;
  /** Direction the shadow points: bearingDeg + 180, in [0, 360). */
  shadowBearingDeg: number;
  /** Shadow length / object height. Infinity when the sun is below MIN_SUN_ALT_DEG. */
  shadowRatio: number;
}

export interface Transition {
  minute: number;
  kind: "sun->shade" | "shade->sun";
  /** Buildings that shade the spot on the shaded side of the transition. */
  buildingIds: string[];
}

/** Minimal GeoJSON output shapes (no dependency on @types/geojson). */
export interface OutFeature<P = Record<string, unknown>> {
  type: "Feature";
  geometry: PolygonGeometry | MultiPolygonGeometry;
  properties: P;
}
export interface OutFeatureCollection<P = Record<string, unknown>> {
  type: "FeatureCollection";
  features: OutFeature<P>[];
}
