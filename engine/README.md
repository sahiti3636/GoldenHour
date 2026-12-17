# /engine: shadow engine (Person 1)

Works out where building shadows fall around the demo parks (HSR Layout Sector 3, Bengaluru) at any minute, and when each bench is in sun.
The same TypeScript runs in the browser (Vite), in AWS Lambda (Node 20, Amplify Gen 2 esbuild)
and in Vitest. The core files (`index.ts`, `geo.ts`, `sun.ts`, `shadow.ts`, `types.ts`) use no
Node APIs, no path aliases and no top-level await. Dependencies are `suncalc` and `polygon-clipping`.

## Public API (`import … from "../engine"` → `index.ts`)

| Export | What it does |
|---|---|
| `shadowPolygons(buildings, date, minute, {merge?})` | Shadows as a GeoJSON FeatureCollection in [lon, lat]. `merge: true` (default) gives ONE MultiPolygon feature (all shadows and footprints) for one fill layer; `merge: false` gives one feature per building (`buildingId`, `heightM`). Empty when the sun is under 5°. |
| `isSunlit(spot, buildings, date, minute)` | `true` only if the sun is at least 5° up, the spot isn't inside or on the edge of a footprint, and no shadow covers it. |
| `intervalsForSpot(spot, buildings, date)` | A `SunInterval`: sunny runs `{startMin, endMin}` for the day. Spots near trees get `confidence: "low"`. |
| `transitionsForSpot(spot, buildings, date)` | Every sun/shade change: `{minute, kind, buildingIds}`. Empty `buildingIds` means the sun crossed 5°. |
| `shadingBuildings(spot, buildings, date, minute)` | buildingIds whose shadow covers the spot. |
| `sunAt(date, minute)` | `{altitudeDeg, bearingDeg, shadowBearingDeg, shadowRatio}`; bearings are compass degrees. |
| `toLocal(lon, lat)` / `fromLocal(x, y)` | Metres east/north of the site origin, and back. |
| `MIN_SUN_ALT_DEG` | `5` |
| types | `Building`, `Spot`, `SunInterval`, `MinuteRange`, `Transition`, `ShadeReport`, … |

### Time slider (Person 3)

```ts
import { shadowPolygons } from "../engine";
import buildings from "../data/buildings.geojson?raw"; // or fetch it
const fc = shadowPolygons(JSON.parse(buildings).features, "2026-12-19", minute); // minute = 497 for 8:17
(map.getSource("shadows") as maplibregl.GeoJSONSource).setData(fc);
// once: map.addSource("shadows", {type: "geojson", data: fc}); map.addLayer({id: "shadows", type: "fill", source: "shadows", paint: {"fill-color": "#000", "fill-opacity": 0.35}});
```

Speed with 100 buildings: about 9–13 ms per call (median, Node), so calling it on every slider move is fine.
With the real site's 419 buildings it is slower: median ~45–50 ms, up to ~115 ms at low sun (measured in Node on a laptop; phones will be slower). Throttle the slider to one call per animation frame, or recompute on slider release. If it still feels slow on phones, tell Person 1: the engine can drop buildings that never shade a bench at the current minute.

## Conventions

- **Times** are whole minutes after IST midnight: 8:17 am = `497`. **Dates** are `"YYYY-MM-DD"`.
  Every real instant is built as `new Date("YYYY-MM-DDTHH:MM:00+05:30")`, so results are the same
  on a laptop and in UTC Lambda (tests run under `TZ=UTC` and `TZ=America/Los_Angeles`).
- **Intervals are half-open:** `startMin` is the first sunny minute and `endMin` the **first shaded
  minute**, so available minutes = `endMin - startMin`. Courtyard sunny 8:17–8:33 → `{497, 513}`.
- **Coordinates** in files are `[lon, lat]`. Geometry is computed in local metres around the
  site origin **12.9095 N, 77.6405 E** (centre of `data/raw/hsr_sector3.osm`), which is also where the sun is computed.
- **The 5° rule:** below 5° of sun height everything counts as shade (shadows are over 11× the
  building height there and small errors dominate). On 19 Dec that is before ~07:03 and after ~17:31.
- **Shadows are a sweep, not a convex hull:** footprint ∪ shifted footprint ∪ the strips between
  them. L-shapes, courtyards (holes) and raised structures (optional `minHeightM`, e.g. a water
  tank on a roof) come out right.
- Ignored by design: trees, slope, cloud, refraction near the horizon.

## Heights: what is real, estimated and assumed

OpenStreetMap gives a level count for only 5 of the 419 buildings. For 399 others the height is a
**satellite estimate** from Google Open Buildings 2.5D Temporal (2023), taken from Person 3's 3D-view
export (`engine:import-satellite`), marked `heightSource: "satellite"`; such estimates are roughly
±2-3 m and are not verified. The last 15 have no data and are **assumed**
(`heightSource: "assumed"`): 3 floors (9.9 m), except the 4 park shelters (a roof from 2.4 to 3.5 m)
and a toilet block (1 floor). The sunny intervals are therefore a model estimate.
Priority for any building: measured > heights.csv floors > OSM > satellite > assumed.
`npm run engine:walk-list` ranks the buildings: on 19 Dec, 154 of them shade a bench during park
hours and the top 51 cause 80% of that shade, so count those first.

## Data files

| File | Written by | Notes |
|---|---|---|
| `data/raw/osm-buildings.geojson` | `engine:osm` from Person 2's `data/raw/hsr_sector3.osm` | The 419 buildings whose shadow could reach a bench during park hours if 25 m tall. © OpenStreetMap contributors, ODbL 1.0 |
| `data/raw/satellite-heights.csv` | `engine:import-satellite` from Person 3's `hsr.json` | `buildingId,heightM,source`: 7,520 satellite heights within ~1 km. Open Buildings 2.5D Temporal, CC BY 4.0 |
| `data/heights.csv` | Person 1 (by hand) | `buildingId,floors,heightM,heightSource`; `heightSource` is `osm`, `floors` or `measured`. Blank rows are buildings not counted yet. |
| `data/buildings.geojson` | `engine:build-buildings` | Contract `Building` features |
| `data/sunIntervals.json` | `engine:intervals` | Contract `SunInterval[]`, sorted by date then spotId; every day 17 Dec 2026 – 31 Jan 2027 |
| `engine/evidence/observations.csv` | Person 1 (field work) | `spotId,date,kind,predicted,observed,tuned,photo,notes` |

## Scripts (run in `engine/`; `npm install` first)

| Command | Purpose |
|---|---|
| `npm run engine:test` / `engine:test:tz` | All tests / the same under UTC and Los Angeles |
| `npm run engine:import-satellite -- --from /path/to/hsr.json` | Person 3's export → `data/raw/satellite-heights.csv` (only its `ob-2023` rows) |
| `npm run engine:build-buildings -- --assume-floors 3` | OSM export + heights.csv + satellite heights → buildings.geojson. Without the flag, buildings with no height are left out and listed loudly; with it they get 3 floors, `heightSource: "assumed"`. |
| `npm run engine:intervals` | sunIntervals.json for every day 17 Dec 2026 – 31 Jan 2027 (97 benches × 46 days, ~40 s). Other dates: `--from 2027-02-01 --to 2027-02-28` or `--dates 2026-12-17,2026-12-18` |
| `npm run engine:export -- --date 2026-12-17 --time 16:40` | One GeoJSON for geojson.io: shadows, buildings, spots |
| `npm run engine:transitions -- --date D [--windows 08:00-09:00,16:30-17:00]` | Field list: sun/shade changes with the casting building |
| `npm run engine:sensitivity -- --date D [--floors 1]` | How far each change moves at ±1 floor; over 4 min = not filmable |
| `npm run engine:fit -- --spot S --date D --observed HH:MM [--building ID]` | Height that matches an observed edge (writes nothing) |
| `npm run engine:evidence` | observations.csv → evidence/EVIDENCE.md |
| `npm run engine:osm` | Rebuild `osm-buildings.geojson` from Person 2's extract and spots |
| `npm run engine:walk-list` | Rank buildings by bench-minutes they shade: which floor counts matter most |

Until `data/spots.geojson` exists, the scripts use the demo fixtures in `engine/test/fixtures/` with
demo buildings, print a DEMO banner, and write only to `engine/out/` (git-ignored).

Credits: [SunCalc](https://github.com/mourner/suncalc) (BSD-2-Clause),
[polygon-clipping](https://github.com/mfogel/polygon-clipping) (MIT), building data
© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL 1.0), building heights
from [Google Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/) (CC BY 4.0).
