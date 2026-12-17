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
    expect(run(s).status).toBe("shortfall");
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
