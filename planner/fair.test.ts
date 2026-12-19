import { describe, expect, it } from "vitest";
import { applyDelay } from "./delay.js";
import { plan } from "./plan.js";
import { delayRoom } from "./slack.js";
import { COURTYARD, GARDEN, example, setSun } from "./testkit.js";

type S = ReturnType<typeof example>;
const run = (s: S) => plan(s.request, s.intervals, s.graph, s.spots);
const friend = (s: S, name: string) => s.request.friends.find((f) => f.name === name)!;

/**
 * The worked example, changed so the bench that starts soonest is unfair to Tara:
 * her direct way to the garden is 1,020 m instead of 420 m, the courtyard's sun starts at 518,
 * the garden is sunny until 560, and everyone has until 560.
 *   courtyard: starts 518. There and back: Asha 8, Tara 4, Kabir 10 (everyone's shortest).
 *   garden:    Tara's shortest way is now past the courtyard and Kabir's street: 120 + 300 + 360 m = 13 min.
 *              Starts 511 (Tara arrives 498 + 13). There and back: Asha 16, Tara 26, Kabir 12.
 * At the garden Tara walks 22 minutes more than she needs to.
 */
function unfairGarden(): S {
  const s = example();
  s.graph.edges.find((e) => [e.from, e.to].includes("home:tara") && [e.from, e.to].includes("spot:garden"))!.lengthM = 1020;
  setSun(s, COURTYARD, [[518, 560]]);
  setSun(s, GARDEN, [[505, 560]]);
  for (const f of s.request.friends) f.deadlineMin = 560;
  return s;
}

describe("fair walking", () => {
  it("is off unless asked for: the soonest start wins, as before", () => {
    expect(run(unfairGarden())).toMatchObject({ status: "ok", spotId: GARDEN, meetMin: 511 });
    expect(run(unfairGarden()).fairNote).toBeUndefined();
  });

  it("passes over a bench where someone walks far more than they need to, and says why", () => {
    const s = unfairGarden();
    s.request.fairMarginMin = 10;
    const p = run(s);
    expect(p).toMatchObject({ status: "ok", spotId: COURTYARD, meetMin: 518 });
    expect(p.fairNote).toBe("The garden could start 7 minutes sooner, but Tara's walk there and back would be 22 minutes longer.");
    expect(p.explanation).toBe(
      "Meet at the courtyard at 8:38 am. You can stay until 9:15 am. Kabir's 5-minute walk home sets that time. " + p.fairNote);
  });

  it("allows extra walking up to the margin", () => {
    const s = unfairGarden();
    s.request.fairMarginMin = 22; // Tara's extra 22 minutes is within it
    expect(run(s).spotId).toBe(GARDEN);
  });

  it("keeps the agreed bench while it fits, fair walking or not", () => {
    const s = unfairGarden();
    s.request.fairMarginMin = 10;
    s.request.currentSpotId = GARDEN;
    expect(run(s)).toMatchObject({ spotId: GARDEN, changed: false });
  });

  it("does not change the worked example, where every option is already fair", () => {
    const s = example();
    const before = run(s);
    s.request.fairMarginMin = 10;
    expect(run(s)).toEqual(before);
  });
});

describe("walking limits", () => {
  it("never sends a friend further than their limit", () => {
    const s = example();
    friend(s, "Kabir").maxWalkMin = 5; // the garden is 6 minutes from Kabir
    s.request.currentSpotId = COURTYARD;
    // Kabir 6 minutes late: without his limit the group would move to the garden (test 2).
    const r = applyDelay(s.request, "Kabir", 6, s.intervals, s.graph, s.spots);
    expect(r.plan).toMatchObject({ status: "shortfall", spotId: COURTYARD, bestBreakMin: 7 });
  });

  it("says when no bench is within a friend's limit", () => {
    const s = example();
    friend(s, "Kabir").maxWalkMin = 4; // courtyard 5, garden 6
    expect(run(s)).toMatchObject({ status: "shortfall", spotId: null,
      explanation: "Kabir can walk up to 4 minutes each way, and no bench is that close." });
  });

  it("counts the walk home too, after a mid-walk replan", () => {
    const s = example();
    const kabir = friend(s, "Kabir");
    // From Tara's street the courtyard is 2 minutes away, but home from it is still 5.
    kabir.checkpoint = { nodeId: "home:tara", atMin: 498 };
    kabir.maxWalkMin = 4;
    expect(run(s).explanation).toBe("Kabir can walk up to 4 minutes each way, and no bench is that close.");
  });

  it("how-late limits respect walking limits and fair walking", () => {
    const s = unfairGarden();
    s.request.fairMarginMin = 10;
    friend(s, "Asha").maxWalkMin = 8;
    const r = delayRoom(s.request, s.intervals, s.graph, s.spots);
    expect(r.spotId).toBe(COURTYARD);
    for (const [i, f] of s.request.friends.entries()) {
      const got = r.friends[i];
      for (let d = 0; d <= got.anyMin! + 1; d++) {
        const p = plan({ ...s.request, currentSpotId: r.spotId,
          friends: s.request.friends.map((g, j) => (j === i ? { ...g, delayMin: g.delayMin + d } : g)) }, s.intervals, s.graph, s.spots);
        expect(p.status, `${f.name} +${d}`).toBe(d <= got.anyMin! ? "ok" : "shortfall");
        if (d <= got.keepMin!) expect(p.spotId, `${f.name} +${d}`).toBe(COURTYARD);
      }
    }
  });

  it("refuses a limit that is not a positive number of minutes", () => {
    const s = example();
    friend(s, "Asha").maxWalkMin = 0;
    expect(() => run(s)).toThrow(/walking limit must be more than 0 minutes/);
  });
});
