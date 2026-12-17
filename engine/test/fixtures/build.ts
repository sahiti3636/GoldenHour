/**
 * TEST FIXTURES ONLY: synthetic buildings and spots in local metres around the
 * site origin. Not real site data.
 */
import { fromLocal, toLocal } from "../../geo";
import type { Building } from "../../types";
import type { SiteSpot } from "../../scripts/lib";

type XYRing = [number, number][];

const close = (r: XYRing): XYRing => [...r, r[0]];

export function rect(x0: number, y0: number, x1: number, y1: number): XYRing {
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

export function makeBuilding(
  buildingId: string,
  rings: XYRing[],
  heightM: number,
  minHeightM?: number,
): Building {
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: rings.map((r) => close(r).map(([x, y]) => fromLocal(x, y))) },
    properties: {
      buildingId,
      floors: Math.round(heightM / 3.3),
      heightM,
      heightSource: "floors",
      ...(minHeightM !== undefined ? { minHeightM } : {}),
    },
  };
}

export function makeSpot(spotId: string, x: number, y: number, extra: Partial<SiteSpot> = {}): SiteSpot {
  const [lon, lat] = fromLocal(x, y);
  return { spotId, name: spotId, lon, lat, nearTrees: false, confidence: "checked", ...extra };
}

/** Feature coordinates back to local metres: [poly][ring][pt] -> [x, y]. */
export function featureLocal(coords: [number, number][][][]): [number, number][][][] {
  return coords.map((poly) => poly.map((ring) => ring.map(([lon, lat]) => {
    const p = toLocal(lon, lat);
    return [p.x, p.y] as [number, number];
  })));
}

/** 10 m x 10 m square centred on the origin, 10 m tall (the plan's reference building). */
export const square10 = () => makeBuilding("test/square10", [rect(-5, -5, 5, 5)], 10);

/** L-shape: [0,20]x[0,10] ∪ [0,10]x[10,20], 10 m tall. */
export const lShape = () =>
  makeBuilding("test/L", [[[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]]], 10);

/** 60 x 60 block with a 40 x 40 courtyard hole, centred on the origin, 10 m tall. */
export const courtyard = () => makeBuilding("test/courtyard", [rect(-30, -30, 30, 30), rect(-20, -20, 20, 20)], 10);
