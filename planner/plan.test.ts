import { describe, expect, it } from "vitest";
import { formatTime, plan } from "./plan.js";
import { COURTYARD, GARDEN, dropSun, example, setSun } from "./testkit.js";

const run = (s: ReturnType<typeof example>) => plan(s.request, s.intervals, s.graph, s.spots);

describe("plan.ts core", () => {
  it("test 1: worked example, no delay: courtyard, 8:20 to 8:33, 3 spare, limited by shade", () => {
    const p = run(example());
    expect(p).toMatchObject({
      status: "ok", spotId: COURTYARD, meetMin: 500, leaveByMin: 513, spareMin: 3,
      limit: { kind: "shade" }, lowConfidence: false, changed: false,
    });
    expect(p.friends).toEqual([
      { name: "Asha", arriveMin: 500, walkBackMin: 4, leaveByMin: 524, routeTo: ["home:asha", "spot:courtyard"], routeBack: ["spot:courtyard", "home:asha"] },
      { name: "Tara", arriveMin: 500, walkBackMin: 2, leaveByMin: 526, routeTo: ["home:tara", "spot:courtyard"], routeBack: ["spot:courtyard", "home:tara"] },
      { name: "Kabir", arriveMin: 500, walkBackMin: 5, leaveByMin: 523, routeTo: ["home:kabir", "spot:courtyard"], routeBack: ["spot:courtyard", "home:kabir"] },
    ]);
  });

  it("test 3: exact fit: available equal to the break is accepted with 0 spare", () => {
    const s = example();
    s.request.breakMin = 13; // courtyard has 500..513, exactly 13 minutes
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD, meetMin: 500, leaveByMin: 513, spareMin: 0 });
    s.request.breakMin = 14; // one minute too many for the courtyard; the garden has 15
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN, meetMin: 505, leaveByMin: 520, spareMin: 1 });
  });

  it("test 4: split sun: 6 + 6 sunny minutes do not make a 10-minute break", () => {
    const s = example();
    for (const f of s.request.friends) f.departMin = 480; // everyone there by 8:05
    setSun(s, COURTYARD, [[490, 496], [500, 506]]);       // 8:10-8:16 and 8:20-8:26
    dropSun(s, GARDEN);
    expect(run(s)).toMatchObject({ status: "shortfall", spotId: COURTYARD, bestBreakMin: 6, limit: { kind: "shade" } });
    // Each piece on its own is a valid 6-minute break.
    s.request.breakMin = 6;
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD, meetMin: 490, leaveByMin: 496, spareMin: 0, limit: { kind: "shade" } });
  });

  it("treats a spot with no sun record for the date as not sunny", () => {
    const s = example();
    dropSun(s, COURTYARD);
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN });
    s.request.date = "2026-12-20"; // no records at all for this date
    expect(run(s).status).toBe("shortfall");
  });

  it("names the friend whose walk home ends the break", () => {
    const s = example();
    dropSun(s, COURTYARD);
    // Garden: arrivals 504, 505, 501 -> start 505. Asha leaves by 528 - 8 = 520, before sun ends at 522.
    expect(run(s)).toMatchObject({ spotId: GARDEN, meetMin: 505, leaveByMin: 520, spareMin: 5, limit: { kind: "deadline", friend: "Asha" } });
  });

  it("rejects bad input with a clear error", () => {
    const bad = (change: (s: ReturnType<typeof example>) => void, msg: RegExp) => {
      const s = example();
      change(s);
      expect(() => run(s)).toThrow(msg);
    };
    bad((s) => { s.request.friends = []; }, /no friends/);
    bad((s) => { s.request.breakMin = 0; }, /more than 0/);
    bad((s) => { s.request.breakMin = -5; }, /more than 0/);
    bad((s) => { s.request.friends[0].startNodeId = "home:nobody"; }, /not in the graph/);
    bad((s) => { s.request.friends[1].deadlineMin = 400; }, /earlier than their departure/);
  });

  it("formats times for older readers", () => {
    expect(formatTime(497)).toBe("8:17 am");
    expect(formatTime(507)).toBe("8:27 am");
    expect(formatTime(0)).toBe("12:00 am");
    expect(formatTime(720)).toBe("12:00 pm");
    expect(formatTime(1005)).toBe("4:45 pm");
  });
});

describe("plan.ts rules", () => {
  it("test 5: step-free: a spot Tara can only reach over unchecked edges is dropped", () => {
    const s = example();
    // Every way into the courtyard is unchecked, so Tara (step-free) has no allowed route there.
    for (const e of s.graph.edges) if (e.to === "spot:courtyard") e.stepFree = "unchecked";
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN, meetMin: 505, leaveByMin: 520, spareMin: 5 });
    // The same graph without the step-free need: the courtyard is back.
    s.request.friends[1].stepFree = false;
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD });
  });

  it("test 7: keep current: a spot that still fits is kept even when another ranks higher", () => {
    const s = example();
    s.request.currentSpotId = GARDEN; // courtyard starts earlier (8:20) and would win a fresh plan
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN, meetMin: 505, leaveByMin: 520, spareMin: 5, changed: false });
    // Kept even when it is low confidence and a checked spot fits.
    s.spots.find((x) => x.spotId === GARDEN)!.confidence = "low";
    expect(run(s)).toMatchObject({ spotId: GARDEN, changed: false, lowConfidence: true });
  });

  it("switches away from a current spot that no longer fits, and says it changed", () => {
    const s = example();
    s.request.currentSpotId = COURTYARD;
    s.request.breakMin = 14; // the courtyard has only 13 minutes
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN, changed: true });
  });

  it("test 8: park closing: sunny until 10:20 but the park shuts at 10:00", () => {
    const s = example();
    for (const f of s.request.friends) { f.departMin = 570; f.deadlineMin = 660; }
    setSun(s, COURTYARD, [[580, 620]]);                     // 9:40 to 10:20
    s.spots.find((x) => x.spotId === COURTYARD)!.openIntervals = [{ startMin: 300, endMin: 600 }];
    dropSun(s, GARDEN);
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD, meetMin: 580, leaveByMin: 600, spareMin: 10, limit: { kind: "closing" } });
  });

  it("never joins sun across the hours the park is shut", () => {
    const s = example();
    for (const f of s.request.friends) { f.departMin = 570; f.deadlineMin = 1100; }
    setSun(s, COURTYARD, [[595, 965]]); // sunny 9:55 am to 4:05 pm, but shut 10:00 am to 4:00 pm
    s.spots.find((x) => x.spotId === COURTYARD)!.openIntervals = [{ startMin: 300, endMin: 600 }, { startMin: 960, endMin: 1200 }];
    dropSun(s, GARDEN);
    expect(run(s).status).toBe("shortfall"); // 5 + 5 minutes, never 10
    s.request.breakMin = 5;
    expect(run(s)).toMatchObject({ status: "ok", meetMin: 595, leaveByMin: 600, spareMin: 0, limit: { kind: "closing" } });
  });

  it("on a tie for what ends the break, names the deadline before shade, and shade before closing", () => {
    const s = example();
    setSun(s, COURTYARD, [[497, 523]]); // sun ends exactly when Kabir must leave (528 - 5)
    expect(run(s)).toMatchObject({ spotId: COURTYARD, leaveByMin: 523, limit: { kind: "deadline", friend: "Kabir" } });
    const t = example();
    for (const f of t.request.friends) { f.departMin = 570; f.deadlineMin = 660; }
    setSun(t, COURTYARD, [[580, 600]]);
    t.spots.find((x) => x.spotId === COURTYARD)!.openIntervals = [{ startMin: 300, endMin: 600 }];
    dropSun(t, GARDEN);
    expect(run(t)).toMatchObject({ leaveByMin: 600, limit: { kind: "shade" } });
  });

  it("test 9: seats: a 2-seat bench is dropped for three friends; unknown seats are kept", () => {
    const s = example();
    const courtyard = s.spots.find((x) => x.spotId === COURTYARD)!;
    courtyard.seats = 2;
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN });
    courtyard.seats = null;
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD });
    courtyard.seats = 3;
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD });
  });

  it("test 10: low confidence: only low-confidence spots fit, so the plan says lowConfidence", () => {
    const s = example();
    s.spots.find((x) => x.spotId === COURTYARD)!.confidence = "low";
    s.intervals.find((x) => x.spotId === GARDEN)!.confidence = "low"; // a low sun record counts too
    expect(run(s)).toMatchObject({ status: "ok", spotId: COURTYARD, meetMin: 500, lowConfidence: true });
  });

  it("prefers a checked spot over an earlier low-confidence one", () => {
    const s = example();
    s.spots.find((x) => x.spotId === COURTYARD)!.confidence = "low";
    expect(run(s)).toMatchObject({ status: "ok", spotId: GARDEN, lowConfidence: false });
  });

  it("test 12: determinism: same input gives byte-identical output, and ties go to the smaller spotId", () => {
    const s = example();
    // A second bench at the courtyard with identical timings. "mock:bench-twin" sorts before "mock:courtyard".
    const twin = { ...s.spots.find((x) => x.spotId === COURTYARD)!, spotId: "mock:bench-twin", name: "the twin bench" };
    s.spots.push(twin);
    s.intervals.push({ ...s.intervals.find((x) => x.spotId === COURTYARD)!, spotId: "mock:bench-twin" });
    const before = JSON.stringify(s);
    const a = JSON.stringify(run(s));
    const b = JSON.stringify(run(s));
    expect(a).toBe(b);
    expect(JSON.stringify(s)).toBe(before); // inputs are not changed
    expect(JSON.parse(a)).toMatchObject({ spotId: "mock:bench-twin", meetMin: 500, spareMin: 3 });
    // Input order does not matter either.
    const shuffled = { ...s, spots: [...s.spots].reverse(), intervals: [...s.intervals].reverse(),
      graph: { ...s.graph, nodes: [...s.graph.nodes].reverse(), edges: [...s.graph.edges].reverse() } };
    expect(JSON.stringify(run(shuffled))).toBe(a);
  });
});

describe("plan.ts shortfall and explanations", () => {
  it("test 6: no feasible spot: shortfall with the longest break, its limit, and deadlines untouched", () => {
    const s = example();
    s.request.breakMin = 16; // courtyard has 13 minutes, garden 15
    const p = run(s);
    expect(p).toMatchObject({
      status: "shortfall", spotId: GARDEN, bestBreakMin: 15, spareMin: null,
      meetMin: 505, leaveByMin: 520, limit: { kind: "deadline", friend: "Asha" }, changed: false,
    });
    expect(p.explanation).toBe(
      "No bench gives all three of you 16 sunny minutes. " +
      "The best is 15 minutes at the garden, limited by Asha's 8-minute walk home, which means leaving at 8:40 am.");
    // Deadlines are never relaxed: each friend's leave-by is still deadline minus walk home.
    expect(s.request.friends.map((f) => f.deadlineMin)).toEqual([528, 528, 528]);
    expect(p.friends.map((f) => [f.name, f.leaveByMin, f.walkBackMin])).toEqual([["Asha", 520, 8], ["Tara", 521, 7], ["Kabir", 522, 6]]);
  });

  it("words a shade shortfall like the brief", () => {
    const s = example();
    s.request.breakMin = 16;
    dropSun(s, GARDEN);
    expect(run(s).explanation).toBe(
      "No bench gives all three of you 16 sunny minutes. The best is 13 minutes at the courtyard, limited by shade at 8:33 am.");
  });

  it("returns spotId null and bestBreakMin 0 when nothing has any time, and says why", () => {
    const s = example();
    setSun(s, COURTYARD, [[400, 450]]);
    setSun(s, GARDEN, [[400, 450]]);
    expect(run(s)).toMatchObject({
      status: "shortfall", spotId: null, bestBreakMin: 0, limit: null, meetMin: null, leaveByMin: null, friends: [],
      explanation: "No bench has any sunny time that all three of you can share before you need to head home.",
    });
  });

  it("explains a step-free dead end and missing sun data plainly", () => {
    const s = example();
    for (const e of s.graph.edges) e.stepFree = "unchecked";
    expect(run(s)).toMatchObject({
      spotId: null,
      explanation: "Tara needs a step-free route, and no path to a bench has been checked as step-free yet.",
    });
    const t = example();
    t.request.date = "2026-12-20";
    expect(run(t).explanation).toBe("There is no sunlight information for these benches on 2026-12-20 yet.");
  });

  it("explains an ok plan with the meeting time, the end, and what sets the end", () => {
    expect(run(example()).explanation).toBe(
      "Meet at the courtyard at 8:20 am. You can stay until 8:33 am. That is when shade reaches the bench.");
    const s = example();
    dropSun(s, COURTYARD);
    expect(run(s).explanation).toBe(
      "Meet at the garden at 8:25 am. You can stay until 8:40 am. Asha's 8-minute walk home sets that time.");
  });
});
