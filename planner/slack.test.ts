import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Graph, PlanRequest, Spot, SunInterval } from "../contract/types.js";
import { applyDelay } from "./delay.js";
import { plan } from "./plan.js";
import { delayRoom } from "./slack.js";
import { COURTYARD, GARDEN, example } from "./testkit.js";

type S = ReturnType<typeof example>;
const room = (s: S) => delayRoom(s.request, s.intervals, s.graph, s.spots);
const byName = (r: ReturnType<typeof room>, name: string) => r.friends.find((f) => f.name === name)!;

/** Checks every delay from 0 to the deadline against plan() itself. */
function agreesWithPlanner(request: PlanRequest, intervals: SunInterval[], graph: Graph, spots: Spot[]) {
  const r = delayRoom(request, intervals, graph, spots);
  request.friends.forEach((f, i) => {
    const got = r.friends[i];
    if (got.keepMin === null) return;
    const hi = f.deadlineMin - (f.checkpoint ? f.checkpoint.atMin : f.departMin) - f.delayMin;
    for (let d = 0; d <= hi; d++) {
      const p = plan({ ...request, currentSpotId: r.spotId,
        friends: request.friends.map((g, j) => (j === i ? { ...g, delayMin: g.delayMin + d } : g)) }, intervals, graph, spots);
      const where = `${f.name} +${d} min`;
      if (d <= got.keepMin) expect(p.spotId, where).toBe(r.spotId);
      if (d <= got.anyMin!) expect(p.status, where).toBe("ok");
      else expect(p.status, where).toBe("shortfall");
      if (d === got.keepMin + 1 && got.nextSpotId) expect(p.spotId, where).toBe(got.nextSpotId);
    }
  });
}

describe("slack.ts: how late can each friend be?", () => {
  it("gives each friend's limits on the worked example, worked out by hand", () => {
    const r = room(example());
    expect(r.spotId).toBe(COURTYARD);
    // Courtyard: sunny until 513, break 10, so the last friend must arrive by 503. Everyone arrives at 500.
    // Garden: Asha's walk home sets 520, so the last arrival must be by 510.
    expect(byName(r, "Kabir")).toMatchObject({ keepMin: 3, anyMin: 9, nextSpotId: GARDEN }); // arrives 501 at the garden
    expect(byName(r, "Asha")).toMatchObject({ keepMin: 3, anyMin: 6, nextSpotId: GARDEN }); // arrives 504
    expect(byName(r, "Tara")).toMatchObject({ keepMin: 3, anyMin: 5, nextSpotId: GARDEN }); // arrives 505
    expect(byName(r, "Kabir").explanation).toBe(
      "Kabir can be up to 3 minutes late and the courtyard still works. Later than that, the group moves to the garden. " +
      "Up to 9 minutes late, a bench still works. Any later and no bench gives all three of you 10 sunny minutes.");
  });

  it("agrees with plan() for every delay up to the deadline", () => {
    const s = example();
    agreesWithPlanner(s.request, s.intervals, s.graph, s.spots);
  });

  it("counts from the delay a friend already has", () => {
    const s = example();
    s.request.friends.find((f) => f.name === "Kabir")!.delayMin = 2;
    expect(byName(room(s), "Kabir")).toMatchObject({ keepMin: 1, anyMin: 7 });
  });

  it("says when a friend must be on time, and when nothing works at all", () => {
    const s = example();
    s.request.breakMin = 13; // the courtyard's whole window from 500 to 513
    const r = room(s);
    expect(byName(r, "Asha").keepMin).toBe(0);
    expect(byName(r, "Asha").explanation).toMatch(/^Asha needs to be on time for the courtyard\./);
    s.request.breakMin = 30;
    expect(room(s).friends.every((f) => f.keepMin === null && f.explanation.startsWith("Even on time"))).toBe(true);
  });

  it("agrees with plan() on the real HSR Layout data", () => {
    const graph = JSON.parse(readFileSync(new URL("../data/graph.json", import.meta.url), "utf8")) as Graph;
    const spots = (JSON.parse(readFileSync(new URL("../data/spots.geojson", import.meta.url), "utf8")) as { features: { properties: Spot }[] })
      .features.map((f) => f.properties);
    const intervals = JSON.parse(readFileSync(new URL("../data/sunIntervals.json", import.meta.url), "utf8")) as SunInterval[];
    const request: PlanRequest = {
      groupId: "test", date: "2026-12-19", breakMin: 10, currentSpotId: null,
      friends: ["A", "B", "C"].map((h, i) => ({
        name: `Friend ${h}`, startNodeId: `home:${h}`, departMin: 1005 + i, delayMin: 0, deadlineMin: 1050, paceMPerMin: 55, stepFree: false,
      })),
    };
    agreesWithPlanner(request, intervals, graph, spots);
  });
});

describe("checkpoints: replanning mid-walk", () => {
  it("a checkpoint at home when leaving gives the same plan as no checkpoint", () => {
    const s = example();
    const plain = plan(s.request, s.intervals, s.graph, s.spots);
    s.request.friends = s.request.friends.map((f) => ({ ...f, checkpoint: { nodeId: f.startNodeId, atMin: f.departMin } }));
    expect(plan(s.request, s.intervals, s.graph, s.spots)).toEqual(plain);
  });

  it("walks on from the checkpoint, and still walks home to the friend's own home", () => {
    const s = example();
    // Kabir has been sitting at the courtyard since 8:20 am. Asha is 6 minutes late, so the courtyard no longer fits.
    const kabir = s.request.friends.find((f) => f.name === "Kabir")!;
    kabir.checkpoint = { nodeId: "spot:courtyard", atMin: 500 };
    s.request.currentSpotId = COURTYARD;
    const r = applyDelay(s.request, "Asha", 6, s.intervals, s.graph, s.spots);
    expect(r.plan).toMatchObject({ status: "ok", spotId: GARDEN, meetMin: 510, leaveByMin: 520, spareMin: 0 });
    // Courtyard to garden is shortest through Tara's street: 120 m + 420 m = 9 minutes. Home is still 6 minutes away.
    expect(r.plan.friends.find((f) => f.name === "Kabir")).toMatchObject({
      arriveMin: 509, walkBackMin: 6, leaveByMin: 522,
      routeTo: ["spot:courtyard", "home:tara", "spot:garden"],
      routeBack: ["spot:garden", "home:kabir"],
    });
  });

  it("a delay for someone already on the way says they walk on, not that they leave home", () => {
    const s = example();
    s.request.friends.find((f) => f.name === "Kabir")!.checkpoint = { nodeId: "home:tara", atMin: 497 };
    const r = applyDelay(s.request, "Kabir", 5, s.intervals, s.graph, s.spots);
    expect(r.plan.explanation).toMatch(/^Kabir now walks on at 8:22 am\. /);
  });

  it("how-late limits use the checkpoint too", () => {
    const s = example();
    s.request.friends.find((f) => f.name === "Kabir")!.checkpoint = { nodeId: "spot:courtyard", atMin: 500 };
    agreesWithPlanner(s.request, s.intervals, s.graph, s.spots);
    // From the courtyard, Kabir reaches the garden in 9 minutes, arriving 509: 1 minute to spare against 510.
    expect(byName(room(s), "Kabir")).toMatchObject({ keepMin: 3, anyMin: 3 });
  });

  it("refuses a checkpoint that is not in the graph", () => {
    const s = example();
    s.request.friends[0].checkpoint = { nodeId: "nowhere", atMin: 500 };
    expect(() => plan(s.request, s.intervals, s.graph, s.spots)).toThrow(/checkpoint "nowhere" is not in the graph/);
  });
});
