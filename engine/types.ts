/**
 * Shared types for the Dhoop shadow engine.
 *
 * SOURCE: the "Data contract" table in the team build plan (Dec 17, 2026).
 * /contract/contract.md did not exist when this file was written. Once it is
 * pushed, re-check every field here against it. contract.md wins; this file
 * must then follow it (or re-export its types).
 *
 * Conventions:
 * - Times of day are whole minutes after LOCAL (IST, +05:30) midnight. 8:17 am = 497.
 * - Dates are "YYYY-MM-DD".
 * - Files store coordinates as [lon, lat] (GeoJSON order).
 */

/** Fixed campus origin for the local-metre projection (contract.md must confirm). */
export const CAMPUS_ORIGIN = { lat: 12.8447, lon: 77.6632 } as const;

export type Confidence = "checked" | "low";

/** Where a building's height came from. Priority: measured > floors (walked count) > osm. */
export type HeightSource = "osm" | "floors" | "measured";

/** A sitting spot (from Person 2's /data/spots.geojson). */
export interface Spot {
  spotId: string;
  name: string;
  lon: number;
  lat: number;
  kind: string;
  /** Whether three people can sit. The contract table doesn't give a type, so both forms are accepted. */
  seats: number | boolean;
  nearTrees: boolean;
  confidence: Confidence;
}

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

/** Half-open run of sunny minutes: startMin is the first sunny minute, endMin the first shaded one. */
export interface MinuteRange {
  startMin: number;
  endMin: number;
}

export interface SunInterval {
  spotId: string;
  date: string;
  intervals: MinuteRange[];
  confidence: Confidence;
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
