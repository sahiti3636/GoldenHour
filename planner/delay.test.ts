import { describe, expect, it } from "vitest";
import { applyDelay } from "./delay.js";
import { plan } from "./plan.js";
import { COURTYARD, GARDEN, example } from "./testkit.js";

type S = ReturnType<typeof example>;
const delay = (s: S, who: string, min: number) => applyDelay(s.request, who, min, s.intervals, s.graph, s.spots);

describe("delay.ts", () => {
  it("test 2: Kabir delayed 6 minutes moves the group from the courtyard to the garden", () => {
    const s = example();
    s.request.currentSpotId = COURTYARD;
    const r = delay(s, "Kabir", 6);
    expect(r.plan).toMatchObject({
      status: "ok", spotId: GARDEN, meetMin: 507, leaveByMin: 520, spareMin: 3,
      limit: { kind: "deadline", friend: "Asha" }, changed: true, lowConfidence: false,
    });
    expect(r.plan.explanation).toBe(
      "Kabir now arrives at 8:26 am, leaving 7 sunny minutes at the courtyard. " +
      "The garden is sunny until 8:42 am, and Asha's 8-minute walk home sets 8:40 am. Meet there at 8:27 am.");
    expect(r.plan.friends.find((f) => f.name === "Kabir")).toMatchObject({ arriveMin: 507, walkBackMin: 6, leaveByMin: 522 });
  });

  it("returns the updated request and leaves the input alone", () => {
    const s = example();
    s.request.currentSpotId = COURTYARD;
    const before = JSON.stringify(s.request);
    const r = delay(s, "Kabir", 6);
    expect(JSON.stringify(s.request)).toBe(before);
    expect(r.request.currentSpotId).toBe(COURTYARD);
    expect(r.request.friends.map((f) => f.delayMin)).toEqual([0, 0, 6]);
    // The returned request replans to the same answer.
    expect(plan(r.request, s.intervals, s.graph, s.spots).spotId).toBe(GARDEN);
  });

  it("adds delays up: 3 minutes and then 3 more is the same as 6", () => {
    const s = example();
    s.request.currentSpotId = COURTYARD;
    const first = delay(s, "Kabir", 3);
    expect(first.plan).toMatchObject({ spotId: COURTYARD, changed: false });
    const second = applyDelay(first.request, "Kabir", 3, s.intervals, s.graph, s.spots);
    expect(second.request.friends[2].delayMin).toBe(6);
    expect(second.plan).toMatchObject({ spotId: GARDEN, meetMin: 507, changed: true });
  });

  it("keeps the bench when the full break still fits, and gives the new spare time", () => {
    const s = example();
    s.request.currentSpotId = COURTYARD;
    const r = delay(s, "Kabir", 1); // arrives 8:21; courtyard sunny until 8:33: 12 minutes, 2 spare
    expect(r.plan).toMatchObject({ status: "ok", spotId: COURTYARD, meetMin: 501, leaveByMin: 513, spareMin: 2, changed: false });
    expect(r.plan.explanation).toBe(
      "The courtyard still works with Kabir arriving at 8:21 am. Meet at 8:21 am and stay until 8:33 am, with 2 minutes to spare.");
  });

  it("says plainly what falls short when no bench fits after the delay", () => {
    const s = example();
    s.request.currentSpotId = COURTYARD;
    const r = delay(s, "Kabir", 12); // leaves 8:27: courtyard 8:32-8:33, garden 8:33-8:40
    expect(r.plan).toMatchObject({ status: "shortfall", spotId: GARDEN, bestBreakMin: 7, changed: true });
    expect(r.plan.explanation).toBe(
      "Kabir now arrives at 8:32 am, leaving 1 sunny minute at the courtyard. " +
      "No bench gives all three of you 10 sunny minutes. " +
      "The best is 7 minutes at the garden, limited by Asha's 8-minute walk home, which means leaving at 8:40 am.");
  });

  it("with no bench agreed yet, says who is late and gives the plan", () => {
    const s = example();
    const r = delay(s, "Kabir", 6);
    expect(r.plan).toMatchObject({ spotId: GARDEN, changed: false });
    expect(r.plan.explanation).toBe(
      "Kabir now leaves home at 8:21 am. Meet at the garden at 8:27 am. You can stay until 8:40 am. Asha's 8-minute walk home sets that time.");
  });

  it("rejects an unknown friend", () => {
    const s = example();
    expect(() => delay(s, "Nobody", 5)).toThrow(/No friend called "Nobody"/);
  });
});
