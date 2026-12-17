/**
 * Public API of the Golden Hour shadow engine (Person 1).
 * Runs unchanged in the browser (Vite), AWS Lambda (Node 20) and Vitest.
 * See README.md for usage and conventions.
 */
export { toLocal, fromLocal } from "./geo";
export { sunAt, MIN_SUN_ALT_DEG } from "./sun";
export { shadowPolygons, isSunlit, intervalsForSpot, transitionsForSpot, shadingBuildings } from "./shadow";
export type {
  Building,
  BuildingCollection,
  BuildingProperties,
  Confidence,
  HeightSource,
  MinuteRange,
  OutFeature,
  OutFeatureCollection,
  ShadeReport,
  Spot,
  SpotLike,
  SunInterval,
  SunPosition,
  Transition,
} from "./types";
