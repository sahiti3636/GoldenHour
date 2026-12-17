/**
 * g) Predicted-versus-observed evidence -> engine/evidence/EVIDENCE.md
 *
 *   npm run engine:evidence
 *
 * Reads engine/evidence/observations.csv:
 *   spotId,date,kind,predicted,observed,tuned,photo,notes
 *   (times HH:MM IST; kind sun->shade | shade->sun; tuned yes | no)
 * `predicted` is the prediction written down BEFORE the observation, and it's never recomputed,
 * so the evidence stays honest. Casting building and heightSource come from the current model.
 * Error is reported with and without the spots used for height tuning.
 */
import { transitionsForSpot } from "../shadow";
import { nearestTransition } from "./analysis";
import { ENGINE_DIR, existsSync, join, loadScene, parseCsv, parseHHMM, readFileSync, rel, writeFileSync } from "./lib";

const OBS = join(ENGINE_DIR, "evidence", "observations.csv");
const OUT = join(ENGINE_DIR, "evidence", "EVIDENCE.md");
const OBS_HEADER = "spotId,date,kind,predicted,observed,tuned,photo,notes";

function main() {
  if (!existsSync(OBS)) {
    writeFileSync(OBS, OBS_HEADER + "\n");
    console.log(`Created ${rel(OBS)} with only its header.`);
  }
  const csv = parseCsv(readFileSync(OBS, "utf8"));
  if (csv.header.join(",") !== OBS_HEADER) throw new Error(`${rel(OBS)}: header must be "${OBS_HEADER}"`);
  const { spots, buildings, demo } = loadScene();
  const spotById = new Map(spots.map((s) => [s.spotId, s]));
  const bById = new Map(buildings.map((b) => [b.properties.buildingId, b.properties]));

  type Row = { spotId: string; date: string; kind: string; predicted: number; observed: number | null; tuned: boolean; cast: string; src: string; photo: string; notes: string };
  const rows: Row[] = csv.rows.map((r) => {
    if (r.kind !== "sun->shade" && r.kind !== "shade->sun") throw new Error(`${r.spotId} ${r.date}: kind must be sun->shade or shade->sun`);
    const tuned = r.tuned.toLowerCase();
    if (tuned !== "yes" && tuned !== "no") throw new Error(`${r.spotId} ${r.date}: tuned must be yes or no`);
    const predicted = parseHHMM(r.predicted);
    let cast = "?";
    let src = "?";
    const spot = spotById.get(r.spotId);
    if (spot) {
      const t = nearestTransition(transitionsForSpot(spot, buildings, r.date), r.kind, predicted, 30);
      if (t) {
        cast = t.buildingIds.join(" ") || "sun at 5 deg";
        src = t.buildingIds.map((id) => bById.get(id)?.heightSource ?? "?").join(" ") || "-";
      }
    }
    return { spotId: r.spotId, date: r.date, kind: r.kind, predicted, observed: r.observed ? parseHHMM(r.observed) : null, tuned: tuned === "yes", cast, src, photo: r.photo, notes: r.notes };
  });

  const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const diff = (r: Row) => (r.observed === null ? null : r.observed - r.predicted);
  const mae = (rs: Row[]) => {
    const d = rs.map(diff).filter((x): x is number => x !== null);
    return d.length ? `${(d.reduce((s, x) => s + Math.abs(x), 0) / d.length).toFixed(1)} min (n = ${d.length})` : "n/a (no observations yet)";
  };
  const table = (rs: Row[]) =>
    rs.length
      ? "| spot | date | kind | predicted | observed | difference (min) | casting building | heightSource | photo | notes |\n|---|---|---|---|---|---|---|---|---|---|\n" +
        rs.map((r) => {
          const d = diff(r);
          return `| ${r.spotId} | ${r.date} | ${r.kind} | ${hh(r.predicted)} | ${r.observed === null ? "pending" : hh(r.observed)} | ${d === null ? "pending" : d > 0 ? `+${d}` : d} | ${r.cast} | ${r.src} | ${r.photo} | ${r.notes} |`;
        }).join("\n")
      : "_none yet_";

  const untuned = rows.filter((r) => !r.tuned);
  const tunedRows = rows.filter((r) => r.tuned);
  const md = `# Shadow model: predicted versus observed

${demo ? "> **DEMO DATA: these spots and buildings are synthetic fixtures, not the real site.**\n\n" : ""}Times are IST. Difference = observed - predicted (positive: the edge arrived later than predicted).
The predicted time is the one written down **before** going out; it's never recomputed.

## Independent checks (not used for tuning)

${table(untuned)}

Mean absolute error: **${mae(untuned)}**

## Checks used to tune building heights

These spots were used to fit heights, so they are not independent evidence.

${table(tunedRows)}

Mean absolute error: ${mae(tunedRows)}

All rows: ${mae(rows)}

## What the model ignores

- **Trees.** Only buildings cast shadows. Spots near trees are marked \`low\` confidence and kept out of the main demo.
- **Slope.** The ground is assumed level.
- **Cloud.** The model predicts where the sun *would* fall on a clear day.
- **Refraction near the horizon.** Below 5 degrees of sun height everything counts as shade; shadows there are over 11 times the building height, so small errors dominate.
- **Roof details under one floor.** Parapets and small rooftop structures are only included when measured or drawn as their own raised feature. One floor of height error moves the shadow edge about 8 m at 8:20 am and about 16 m at 5:00 pm.
`;
  writeFileSync(OUT, md);
  console.log(md);
  console.log(`Wrote ${rel(OUT)}`);
}

main();
