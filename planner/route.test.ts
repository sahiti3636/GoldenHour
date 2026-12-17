import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Graph, GraphEdge, Spot, StepFree } from "../contract/types.js";
import { buildIndex, minutesFor, pathTo, travel, travelFrom } from "./route.js";

const node = (nodeId: string) => ({ nodeId, lon: 0, lat: 0, kind: "junction" as const });
const edge = (from: string, to: string, lengthM: number, stepFree: StepFree = "yes"): GraphEdge =>
  ({ from, to, lengthM, stairs: false, stepFree, wayId: `${from}-${to}` });
const graphOf = (ids: string[], edges: GraphEdge[]): Graph => ({ nodes: ids.map(node), edges, source: "test" });

describe("route.ts", () => {
  it("test 11: rounding: 56 m at 55 m/min is 2 minutes, not 1", () => {
    const ix = buildIndex(graphOf(["a", "b"], [edge("a", "b", 56)]));
    expect(travel(ix, "a", "b", 55, false)).toEqual({ minutes: 2, metres: 56, nodes: ["a", "b"] });
    expect(minutesFor(55, 55)).toBe(1);
    expect(minutesFor(55.1, 55)).toBe(2);
  });

  it("does not let floating-point drift add a minute", () => {
    // 0.1 + 0.2 + 54.7 is 55.00000000000001 in floating point; it is 55.0 m.
    const ix = buildIndex(graphOf(["a", "b", "c", "d"], [edge("a", "b", 0.1), edge("b", "c", 0.2), edge("c", "d", 54.7)]));
    expect(travel(ix, "a", "d", 55, false)).toMatchObject({ minutes: 1, metres: 55 });
  });

  it("takes the shortest route and returns it in walking order", () => {
    const ix = buildIndex(graphOf(["a", "b", "c", "d"], [
      edge("a", "b", 100), edge("b", "d", 100), edge("a", "c", 50), edge("c", "d", 60),
    ]));
    expect(travel(ix, "a", "d", 55, false)).toEqual({ minutes: 2, metres: 110, nodes: ["a", "c", "d"] });
    // Undirected: the walk back is the same route reversed.
    expect(travel(ix, "d", "a", 55, false)!.nodes).toEqual(["d", "c", "a"]);
  });

  it("with a step-free need, skips edges marked no or unchecked", () => {
    const ix = buildIndex(graphOf(["a", "b", "c", "d"], [
      edge("a", "b", 10, "unchecked"), edge("b", "d", 10, "yes"),
      edge("a", "c", 10, "no"), edge("c", "d", 10, "yes"),
    ]));
    expect(travel(ix, "a", "d", 55, false)).not.toBeNull();
    expect(travel(ix, "a", "d", 55, true)).toBeNull();
    const longWay = buildIndex(graphOf(["a", "b", "c"], [edge("a", "b", 10, "unchecked"), edge("a", "c", 300), edge("c", "b", 300)]));
    expect(travel(longWay, "a", "b", 55, true)).toEqual({ minutes: 11, metres: 600, nodes: ["a", "c", "b"] });
  });

  it("returns null when there is no route, and throws on unknown nodes or a bad pace", () => {
    const ix = buildIndex(graphOf(["a", "b", "c"], [edge("a", "b", 10)]));
    expect(travel(ix, "a", "c", 55, false)).toBeNull();
    expect(() => travel(ix, "zz", "a", 55, false)).toThrow(/not in the graph/);
    expect(() => travel(ix, "a", "zz", 55, false)).toThrow(/not in the graph/);
    expect(() => travel(ix, "a", "b", 0, false)).toThrow(/pace/);
    expect(() => buildIndex(graphOf(["a"], [edge("a", "q", 1)]))).toThrow(/not in the graph/);
  });

  it("travelFrom gives every reachable node, and its routes match travel()", () => {
    const ix = buildIndex(graphOf(["a", "b", "c", "d"], [edge("a", "b", 30), edge("b", "c", 30), edge("a", "c", 70)]));
    const r = travelFrom(ix, "a", 60, false);
    expect([...r.keys()].sort()).toEqual(["a", "b", "c"]);
    expect(r.get("a")).toEqual({ minutes: 0, metres: 0, prev: null });
    expect(r.get("c")).toEqual({ minutes: 1, metres: 60, prev: "b" });
    expect(pathTo(r, "c")).toEqual(["a", "b", "c"]);
    expect(pathTo(r, "d")).toBeNull();
  });

  it("breaks equal-length ties by node id, whatever the edge order", () => {
    const edges = [edge("s", "m2", 50), edge("m2", "t", 50), edge("s", "m1", 50), edge("m1", "t", 50)];
    const a = travel(buildIndex(graphOf(["s", "m1", "m2", "t"], edges)), "s", "t", 55, false);
    const b = travel(buildIndex(graphOf(["t", "m2", "m1", "s"], [...edges].reverse())), "s", "t", 55, false);
    expect(a!.nodes).toEqual(["s", "m1", "t"]);
    expect(b).toEqual(a);
  });
});

describe("route.ts on the real HSR Layout graph", () => {
  const graph: Graph = JSON.parse(readFileSync(new URL("../data/graph.json", import.meta.url), "utf8"));
  const spotsFile = JSON.parse(readFileSync(new URL("../data/spots.geojson", import.meta.url), "utf8"));
  const spots: Spot[] = spotsFile.features.map((f: { properties: Spot }) => f.properties);
  const ix = buildIndex(graph);
  const homes = graph.nodes.filter((n) => n.kind === "home");

  it("has three homes and 97 spots", () => {
    expect(homes.map((h) => h.nodeId)).toEqual(["home:A", "home:B", "home:C"]);
    expect(spots).toHaveLength(97);
  });

  it("test 13: from each home every spot is reachable without step-free, in 1 to 20 minutes", () => {
    for (const h of homes) {
      const reach = travelFrom(ix, h.nodeId, 55, false);
      for (const s of spots) {
        const r = reach.get(s.nodeId);
        expect(r, `${s.name} from ${h.nodeId}`).toBeDefined();
        expect(r!.minutes, `${s.name} from ${h.nodeId}`).toBeGreaterThanOrEqual(1);
        expect(r!.minutes, `${s.name} from ${h.nodeId}`).toBeLessThanOrEqual(20);
        // The route really starts at home and ends at the bench.
        const path = pathTo(reach, s.nodeId)!;
        expect(path[0]).toBe(h.nodeId);
        expect(path[path.length - 1]).toBe(s.nodeId);
      }
    }
  });
});
