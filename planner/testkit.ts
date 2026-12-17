/**
 * Test helpers: fresh copies of the worked example in /contract/mock/example.json.
 * Used by the tests only; plan() and applyDelay() never read files.
 */
import { readFileSync } from "node:fs";
import type { Graph, PlanRequest, Spot, SunInterval } from "../contract/types.js";

export interface Scenario { request: PlanRequest; graph: Graph; spots: Spot[]; intervals: SunInterval[] }

const EXAMPLE_TEXT = readFileSync(new URL("../contract/mock/example.json", import.meta.url), "utf8");

/** A deep copy each call, so a test can change it freely. */
export function example(): Scenario {
  const j = JSON.parse(EXAMPLE_TEXT);
  return { request: j.request, graph: j.graph, spots: j.spots, intervals: j.intervals };
}

export const COURTYARD = "mock:courtyard";
export const GARDEN = "mock:garden";

/** Replaces the sunny intervals of one spot on the scenario's date. */
export function setSun(s: Scenario, spotId: string, intervals: [number, number][]): void {
  const rec = s.intervals.find((x) => x.spotId === spotId && x.date === s.request.date);
  if (!rec) throw new Error(`no sun record for ${spotId}`);
  rec.intervals = intervals.map(([startMin, endMin]) => ({ startMin, endMin }));
}

/** Removes a spot's sun record: the planner must then treat it as never sunny. */
export function dropSun(s: Scenario, spotId: string): void {
  s.intervals = s.intervals.filter((x) => x.spotId !== spotId);
}
