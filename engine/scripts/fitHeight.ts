/**
 * e) Fit a casting building's height to an observed sun/shade transition.
 *
 *   npm run engine:fit -- --spot S --date 2026-12-17 --observed 16:41 [--building way/123] [--kind sun->shade]
 *
 * Scans heightM from 2 to 60 m in 0.1 m steps for the height whose predicted transition
 * matches the observed minute. Prints old height, fitted height, implied floors and the
 * change in minutes. Writes NOTHING: update heights.csv by hand and mark it "measured".
 */
import type { Transition } from "../types";
import { fitHeight } from "./analysis";
import { argString, FLOOR_HEIGHT_M, hhmm, loadScene, parseArgs, parseHHMM } from "./lib";

function main() {
  const args = parseArgs();
  const spotId = argString(args, "spot");
  const date = argString(args, "date");
  const obs = argString(args, "observed");
  if (!spotId || !date || !obs) {
    throw new Error("usage: --spot S --date YYYY-MM-DD --observed HH:MM [--building ID] [--kind sun->shade|shade->sun]");
  }
  const kind = argString(args, "kind") as Transition["kind"] | undefined;
  if (kind && kind !== "sun->shade" && kind !== "shade->sun") throw new Error(`--kind must be sun->shade or shade->sun`);
  const { spots, buildings, demo } = loadScene();
  const spot = spots.find((s) => s.spotId === spotId);
  if (!spot) throw new Error(`spot ${spotId} not found (have: ${spots.map((s) => s.spotId).join(", ")})`);

  const t0 = performance.now();
  const r = fitHeight(spot, buildings, date, parseHHMM(obs), { buildingId: argString(args, "building"), kind });
  const b = buildings.find((x) => x.properties.buildingId === r.buildingId)!.properties;
  const sign = (n: number) => (n > 0 ? `+${n}` : String(n));

  console.log(`${spotId} on ${date}: ${r.kind}, cast by ${r.buildingId}${b.name ? ` (${b.name})` : ""}${demo ? "  [DEMO DATA]" : ""}\n`);
  console.log(`  observed          ${hhmm(r.observed)}`);
  console.log(`  old prediction    ${hhmm(r.oldPredicted)}  (miss ${sign(r.oldMissMin)} min)  at ${r.oldHeightM} m, ${b.floors ?? "?"} floors, ${b.heightSource}`);
  console.log(`  fitted height     ${r.fittedHeightM} m  = ${r.impliedFloors} floors x ${FLOOR_HEIGHT_M} m  (prediction ${hhmm(r.fittedPredicted)}, miss ${sign(r.newMissMin)} min)`);
  console.log(
    r.matchLow !== null
      ? `  heights that hit ${hhmm(r.observed)} exactly: ${r.matchLow}-${r.matchHigh} m`
      : `  no height hits ${hhmm(r.observed)} exactly; the closest is shown`,
  );
  if (r.heightIndependent) {
    console.log(`\n  NO HEIGHT FIT POSSIBLE: every height from 2 to 60 m predicts ${hhmm(r.oldPredicted)}. This edge is set by a`);
    console.log(`  building corner and the sun's direction, not by height. A miss here means the footprint, the`);
    console.log(`  spot's pin position or the clock is off: check those, and do NOT change heights.csv.`);
    return;
  }
  const diff = r.fittedHeightM - r.oldHeightM;
  console.log(`  change            ${sign(Math.round(diff * 10) / 10)} m (${sign(Math.round((diff / FLOOR_HEIGHT_M) * 10) / 10)} floors)  [${(performance.now() - t0).toFixed(0)} ms]`);
  if (Math.abs(diff) > FLOOR_HEIGHT_M * 1.5) {
    console.log(`\n  More than 1.5 floors off: re-check the footprint and rooftop structures (tanks, stair heads) before trusting this.`);
  }
  console.log(`\nNothing written. If you accept it, set ${r.buildingId} in data/heights.csv to heightM ${r.fittedHeightM}, heightSource measured.`);
}

main();
