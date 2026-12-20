# Golden Hour

Golden Hour helps older residents take a winter morning walk and sit together in direct sun. A small group of friends each leaves from their own home. Golden Hour finds one bench and one time where:

- every friend can walk there on a route they are able to use,
- the bench is in direct sunlight for the whole break they asked for,
- every friend can still walk home before their own deadline.

If one friend runs late, Golden Hour recomputes. It keeps the current bench when the full break still fits. Otherwise it proposes the next bench that works, or says plainly what falls short.

Demo site: HSR Layout Sector 3, Bengaluru 560102, around Swabhiman Park and the two Twin Parks. Built for AWS Winter Hacks 2026.

## Try it

Open **https://main.d3eszmxcprmrkb.amplifyapp.com** on a phone or a laptop. On a phone, tap **Install app** to put GoldenHour on the home screen (on iPhone, Safari shows how). Once installed it opens full screen and plans even with no signal.

The demo story, with the sample group on 17 December 2026:

1. **Find our sunny spot.** Asha, Kabir and Riya meet at the courtyard at 8:16 am. Shade reaches it at 8:31 am.
2. **How late can each person be?** On the plan screen: each can be up to 5 minutes late at the courtyard.
3. **Running late, Kabir, 6 minutes.** The courtyard no longer gives 10 sunny minutes, so the planner moves everyone to the central walk and says why. Asha and Riya, already on the way, are routed on from where they are.
4. **Sign in and share the group** to do the same on several phones: every phone moves within about a second, and each person taps **Got it**.

## Repository layout

| Folder | Owner | What it is |
|---|---|---|
| `/engine` | Person 1 | Shadow engine: per-minute sunny intervals for each bench. See [engine/README.md](engine/README.md). |
| `/contract` | shared | Data contract types ([contract/types.ts](contract/types.ts)) and mock inputs. |
| `/data` | Person 2 | OpenStreetMap extract, data build script and generated spots and walking graph. |
| `/planner` | Person 2 | Walking routes, the group planner, delay handling and the scenario finder. |
| `/app` | Person 3, with Person 2 | The web app: group plans, going alone, 3D park, street view, installable on phones. Person 2 joined it to the planner and made it installable. See [app/README.md](app/README.md). |
| `/simulation` | Person 3 | The 3D district model and its solar code, used by the app. See [simulation/README.md](simulation/README.md). |
| `/amplify` | Person 3, with Person 2 | The AWS backend: sign-in, shared groups, the planner in Lambda, nightly sun times, address search, emails, dashboard. Person 2 added safe updates when several phones act at once, and "who has seen the bench". See [amplify/README.md](amplify/README.md). |

The app is hosted on AWS Amplify Hosting, with an Amplify Gen 2 backend in [amplify/](amplify/), in ap-south-1. Signed-in friends share one group and one plan, which reaches every phone within about a second. The plan Lambda runs `plan()` and `applyDelay()` unchanged. Ten AWS services do real work: Amplify, Cognito, AppSync, DynamoDB, Lambda, S3, EventBridge Scheduler, Amazon Location, SES and CloudWatch. Everything still works without the backend. See [amplify/README.md](amplify/README.md).

## How the parts fit together

```
data/raw/hsr_sector3.osm ──► data/build.ts ──► data/spots.geojson, data/graph.json
                                                     │
engine (Person 1) ─────────► data/sunIntervals.json  │
                                     │               │
                                     ▼               ▼
                          planner/plan.ts, planner/delay.ts
                                     │
                                     ▼
            app/src/shared.ts ──► app/src/model.ts ──► app screens
```

- **Benches.** One id everywhere: `osm:<nodeId>`. All 97 benches in `data/spots.geojson` have a record in `data/sunIntervals.json` for each date it covers: 17 December 2026 to 31 January 2027, 46 days. On AWS, a nightly job also works out the next 7 days. The simulation's 67 Swabhiman Park benches are the same OSM nodes, at the same positions, with the same seats. It writes the id as `osm-<nodeId>`, and the app converts it.
- **Sun times.** The app takes each bench's sunny minutes from Person 1's `data/sunIntervals.json`. For a date the file does not cover, it falls back to the simulation's own calculation. On 19 December the two agree to the minute for 40 of the 67 Swabhiman benches and within 5 minutes for 66. The largest difference is 14 minutes, at sunrise at the lakeside bench.
- **Group plans.** The app's group plans come from `planDetailed()` and `applyDelay()`, routed on `data/graph.json`. This covers the chosen bench, meeting time, latest stay, spare minutes, a late friend's replan and the explanation when a step-free route is missing. The app's sample start points are added to a copy of the graph in [app/src/shared.ts](app/src/shared.ts), each joined to its nearest street node, the same way as homes A, B and C. A run before the break counts as time before the break can start.
- **What stays in the app.** Going alone, sun along a route, the 3D views and street view still use the simulation's map and solar code.

## Commands

Node 20 or later for the planner; the app and the backend need Node 22. Run from the repository root.

```
npm install
npm test                                   # all planner tests, offline
npm run typecheck
npm run build:data                         # rebuild data/*.json, *.geojson, *.csv from data/raw
npm run scenarios -- --date 2026-12-19     # search for demo cases (see below)
```

Nothing here calls the network. The OSM extract was fetched once and is stored in `data/raw/`.

Each other part has its own `package.json`. To check everything:

```
npm run typecheck:backend && npm run test:backend   # the AWS backend's logic, offline (from the root)
cd engine && npm ci && npm run engine:test && npm run engine:typecheck
cd ../simulation && npm ci && npm test
cd ../app && npm ci && npm test && npm run build    # npm start serves it on http://127.0.0.1:5180
npm run test:install                                # in app/, after a build: installable, works offline
```

The app bundles `data/` and `planner/` when it is built. Re-run `npm run build` in `app/` after changing either.

## Inputs and outputs

| File | Made by | What it holds |
|---|---|---|
| `data/raw/hsr_sector3.osm` | OSM API, fetched 2026-12-17 | OpenStreetMap XML for the box south 12.9060, west 77.6375, north 12.9130, east 77.6435. To refresh: `https://api.openstreetmap.org/api/0.6/map?bbox=77.6375,12.9060,77.6435,12.9130`, then update `RAW_FETCHED` in `data/build.ts`. |
| `data/stepfree_overrides.csv` | the team, by hand | `wayId,stepFree,note`. One row per way walked and checked. |
| `data/spots.geojson` | `npm run build:data` | 97 benches as GeoJSON points. `properties` carry the contract `Spot` fields, plus `openingHours` and `openingHoursSource`. |
| `data/graph.json` | `npm run build:data` | The walking graph: contract `Graph` (`nodes`, `edges`, `source`). |
| `data/segments_to_check.csv` | `npm run build:data` | The short list of ways to walk and verify: `wayId,name,highway,lengthM,currentStepFree`. |
| `data/sunIntervals.json` | Person 1's engine | Contract `SunInterval[]`. Read by `plan()` callers and by the scenario finder. |
| `planner/out/*.csv` | `npm run scenarios` | Demo cases. Not committed; re-run to recreate. |

Times everywhere are whole minutes after local midnight (8:17 am is `497`). Every `{ startMin, endMin }` range is half-open: `endMin` is the first minute outside it. Coordinates are `[lon, lat]` in GeoJSON and `lon`, `lat` fields elsewhere.

## The data build (`data/build.ts`)

**Walkable ways.** Ways whose `highway` is `residential`, `living_street`, `service`, `unclassified`, `tertiary`, `secondary`, `footway`, `path`, `pedestrian` or `steps`, except those tagged `access=private` or `foot=no`.

**Nodes and edges.** Every OSM node on a kept way is a graph node (`osm:<id>`). Each consecutive pair of nodes is one undirected edge, with `lengthM` the haversine distance rounded to 0.1 m and `wayId` the OSM way id. Nodes are not simplified, so routes draw accurately. Only the largest connected component is kept; the build logs what it drops.

**Step-free value per edge**, in this order:

1. `highway=steps`: `stairs: true`, `stepFree: "no"`.
2. `wheelchair=no` on the way: `"no"`.
3. The edge touches a node tagged `kerb=raised`: `"no"`. This wins over `wheelchair=yes` on the way, since a raised kerb is a step.
4. `wheelchair=yes` on the way: `"yes"`.
5. Everything else: `"unchecked"`.
6. Then `data/stepfree_overrides.csv` is applied, and overrides win. A row's `wayId` is an OSM way id, or `connector:osm:<benchNodeId>` for the short link from one bench to its path. A `wayId` that is not in the graph fails the build, to catch typos.

**Spots.** Each `amenity=bench` node inside one of the three park outlines (a point-in-polygon test) becomes a `Spot`. Benches outside the parks are ignored. Names are the park plus an index in node-id order, such as `Swabhiman Park bench 12`. `nearTrees` is `null` and `confidence` is `"low"` until someone checks on site. `seats` comes from the OSM `seats` tag, or `null`. `openIntervals` comes from the park's `opening_hours`. Twin Park has none in OSM, so it uses Swabhiman Park's hours, and `openingHoursSource` says that they are assumed.

**Attaching benches.** Each bench joins the nearest point on a path inside its own park (footway, path, pedestrian or living street; never steps). That path edge is split at the nearest point, and a connector edge (`wayId: "connector"`, `stepFree: "unchecked"`) links the bench to it. Benches more than 40 m from a path are attached anyway, with a warning.

**Gates.** Nodes tagged `barrier=gate` or `entrance=*` within 5 m of a park outline have kind `gate`.

**Homes.** The three demo start points are nodes `home:A`, `home:B` and `home:C`, labelled by street name only. Each joins the nearest street node by a connector marked `stepFree: "yes"`.

**`segments_to_check.csv`.** For each home and each park, the build takes the shortest route to the nearest bench, ignoring step-free rules. It lists every distinct way on those 9 routes, with the metres used on the routes and the current step-free value. If one way mixes values, the CSV shows `no+unchecked`.

**Checks.** The build recomputes every fact the team brief lists about the extract (bench counts, seats, network size, components, steps, kerbs, gates, buildings, park centres, home distances). It also checks that every spot and home is in the single component and that every spot can be reached from every home. If any check fails, it prints why, writes nothing, and exits non-zero. Output is byte-identical between runs.

Results on the 2026-12-17 extract:

- Spots: Swabhiman Park 67, Twin park 1 15, Twin park 2 15. The longest bench connector is 13.3 m.
- Graph: 721 nodes and 825 edges, in one connected component. The raw network had 546 nodes and 26.0 km of ways in 3 components (534, 9, 3).
- Edges by step-free value: 3 `yes` (the home connectors), 37 `no` (7 steps and 30 kerb edges) and 785 `unchecked`.

Walking at 55 m/min to the nearest bench in each park:

| Home | Swabhiman Park | Twin park 1 | Twin park 2 |
|---|---|---|---|
| A, 18th Cross Road | 331 m, 7 min | 751 m, 14 min | 815 m, 15 min |
| B, 22nd A Cross Road | 391 m, 8 min | 166 m, 4 min | 230 m, 5 min |
| C, 17th Main Road | 362 m, 7 min | 169 m, 4 min | 183 m, 4 min |

## Routing (`planner/route.ts`)

```ts
buildIndex(graph): GraphIndex
travel(ix, from, to, paceMPerMin, stepFree): { minutes, metres, nodes } | null
travelFrom(ix, from, paceMPerMin, stepFree): Map<nodeId, { minutes, metres, prev }>
pathTo(reach, to): string[] | null
```

- Dijkstra on edge length, with a binary heap. Ties go to the smaller node id, so the same input gives the same route.
- `minutes = Math.ceil(metres / paceMPerMin)`: always rounded up. Metres are rounded to 0.1 m first, so floating-point drift cannot add a minute.
- With `stepFree: true`, only edges marked `"yes"` are used. Edges marked `"no"` or `"unchecked"` are skipped: an unverified path is never offered to someone who needs a step-free route.
- No allowed route gives `null`. The graph is undirected, so the walk back is the route reversed.

## The planner (`planner/plan.ts`)

```ts
plan(request: PlanRequest, intervals: SunInterval[], graph: Graph, spots: Spot[]): Plan
```

Each friend costs one `travelFrom` search. Then, for each spot, each of its sunny intervals on `request.date`, and each of its opening intervals, separately:

```
arrive_i   = departMin_i + delayMin_i + minutesTo(spot)
             (with a checkpoint: checkpoint.atMin + delayMin_i + minutes from the checkpoint)
walkBack_i = minutes from the spot to the friend's home
leaveBy_i  = deadlineMin_i - walkBack_i
start      = max(all arrive_i, sun.startMin, open.startMin)
end        = min(all leaveBy_i, sun.endMin, open.endMin)
available  = end - start
feasible   = available >= breakMin
spare      = available - breakMin               (0 means it fits exactly)
```

Rules:

- **No joining across a gap.** Sunny intervals are never added together across shade, and never across the hours a park is closed.
- **Dropped spots.** A spot is dropped if any friend has no allowed route to it, if a walk either way is longer than that friend's comfortable walk (`maxWalkMin`), or if its seat count is known and smaller than the group (unknown seats are kept). A spot with no `SunInterval` for the date counts as not sunny.
- **Ranking.** The planner prefers options where both the `Spot` and its `SunInterval` are `"checked"`. Within that tier it takes the earliest `start`, then the most `spare`, then `spotId` ascending. If no checked option fits, it uses the low-confidence options in the same order and sets `lowConfidence: true`. With fair walking on (`fairMarginMin`), it passes over options where someone walks far more than they need to; see "Comfortable walks and fair walking" below.
- **Keeping the current spot.** If `request.currentSpotId` still fits, it is returned with `changed: false`, even if another spot ranks higher.
- **`limit`.** This names what sets `end`: a friend's deadline (`"deadline"`, with the friend), the end of sun (`"shade"`) or park closing (`"closing"`). On a tie, deadline comes first, then shade, then closing.
- **Shortfall.** If nothing fits, `status` is `"shortfall"`. The plan returns the option with the largest `available` above zero: its `spotId`, its length as `bestBreakMin`, its `limit`, and its window as `meetMin`/`leaveByMin`. If nothing has any time at all, `spotId` is `null`, `bestBreakMin` is `0`, and the explanation says why: a step-free need, no shared route, seats, missing sun data, or no shared sun. The planner never shortens the break, relaxes a deadline or relaxes a step-free need; the app asks the group.
- **Explanation.** One to three short sentences built from the numbers, with times like `8:27 am`. Examples:
  - `Meet at the courtyard at 8:20 am. You can stay until 8:33 am. That is when shade reaches the bench.`
  - `No bench gives all three of you 16 sunny minutes. The best is 15 minutes at the garden, limited by Asha's 8-minute walk home, which means leaving at 8:40 am.`
- **Errors.** `plan()` throws a clear error for: no friends, `breakMin <= 0`, a `startNodeId` or checkpoint not in the graph, a deadline earlier than departure, a negative delay, a comfortable walk of 0 minutes or less, two friends with the same name, or two sun records for one spot on one date.

## Delays (`planner/delay.ts`)

```ts
applyDelay(request, friendName, minutes, intervals, graph, spots): { request: PlanRequest; plan: Plan }
```

Adds `minutes` to that friend's `delayMin`, leaves `currentSpotId` as it was, calls `plan()`, and returns the updated request for storage. The explanation then covers one of three cases:

- **Bench changes:** `Kabir now arrives at 8:26 am, leaving 7 sunny minutes at the courtyard. The garden is sunny until 8:42 am, and Asha's 8-minute walk home sets 8:40 am. Meet there at 8:27 am.`
- **Bench stays:** `The courtyard still works with Kabir arriving at 8:21 am. Meet at 8:21 am and stay until 8:33 am, with 2 minutes to spare.`
- **Nothing fits:** the late friend's arrival, then the shortfall explanation.

## How late can each friend be? (`planner/slack.ts`)

`delayRoom(request, intervals, graph, spots)` returns, for each friend, on top of any delay they already have:

- `keepMin`: the most minutes late with the plan's bench still giving the full break,
- `nextSpotId`: the bench the planner moves the group to one minute after that,
- `anyMin`: the most minutes late with some bench still giving the full break,
- an `explanation`, such as "Kabir can be up to 3 minutes late and the courtyard still works. Later than that, the group moves to the garden. Up to 9 minutes late, a bench still works."

A friend's delay only moves their own arrival, and an option fits when the latest arrival plus the break is no later than its end. So each option fits up to one delay and never after it, and so do a bench and the whole park. The limits are found by binary search with the planner's own `evaluateOptions`, so they always agree with `plan()`. The tests check every delay up to the deadline against `plan()`, on the worked example and on the real HSR Layout data. The app shows these limits on the plan screen.

## Replanning mid-walk (checkpoints)

A `Friend` may carry `checkpoint: { nodeId, atMin }`: where they are on the way and when. The walk to the bench then starts at the checkpoint at `atMin` (plus `delayMin`). The walk home is still from the bench to the friend's own home (`startNodeId`), so `routeTo` starts at the checkpoint and `routeBack` ends at home. A checkpoint at home at the departure time gives exactly the same plan as none.

In the app, when someone reports running late, everyone already on the way at the minute that person was due to leave gets a checkpoint. It is the next graph node they reach on their planned route, or the bench if they are already there. The app does not track anyone: positions come from the planned walks. Each checkpoint's minute is timed with the planner's own walk from that node, so anyone who carries on to the same bench arrives at exactly the same minute as before. On 17 December, with Kabir 6 minutes late, Asha is already walking towards the courtyard. Routed from where she is, she reaches the central walk at 8:18 am, not 8:15 am as from home.

Shared groups do not use checkpoints yet. The plan Lambda plans from home, and phones drop their checkpoints when a shared plan arrives. Storing the checkpoints with the group's plan is the remaining step.

## Comfortable walks and fair walking

Some friends cannot walk as far as others. Two optional inputs protect them:

- **`Friend.maxWalkMin`**: the longest walk this friend is comfortable with, each way, in minutes. The planner never sends them further. A bench beyond it is dropped like an unreachable one, and if every bench is, the plan says so: "Asha can walk up to 10 minutes each way, and no bench is that close." With a checkpoint, both the walk on from the checkpoint and the walk home must fit.
- **`PlanRequest.fairMarginMin`**: fair walking. Each friend's need is their shortest walk there and back among the benches that fit. The planner passes over a bench where anyone would walk more than the margin beyond their own need, and says why in `fairNote`: "The garden could start 7 minutes sooner, but Tara's walk there and back would be 22 minutes longer." Walks are in minutes at each friend's own pace, so a slower walker's longer walks count for more.

Both are off unless set, so the ranking rules above, and the brief's tests, are unchanged. The app sets fair walking to 10 minutes for every group plan, and each friend's comfortable walk can be set to 5, 10, 15 or 20 minutes or no limit. On 17 December the courtyard is 11 minutes from Asha. With a 10-minute limit the group meets at the central walk instead.

The featured benches in Swabhiman Park are only a few minutes apart, so fair walking rarely changes the choice there. It is a safeguard for groups spread further apart, such as across the three parks. The comfortable walk is the setting that matters most for older friends.

In shared groups each friend's comfortable walk is stored on their Member record (`maxWalk`), and the plan Lambda passes it to the planner, so every phone gets the same plan. See [amplify/README.md](amplify/README.md) for how shared plans stay correct when several phones act at once, and for "who has seen the bench".

## Using `plan()` and `applyDelay()` from a Lambda

Both are pure: data in, data out, with no file reads, clock, randomness or `Date`, and no dependencies. Import `planner/plan.ts` and `planner/delay.ts`; they only import `planner/route.ts` and the types in `contract/types.ts`. Load `data/graph.json`, the `properties` of each feature in `data/spots.geojson`, and the engine's `data/sunIntervals.json` once per cold start, and pass them in. Neither function changes its inputs. Imports use `.js` extensions (NodeNext), which work with esbuild, tsx, Vitest and plain Node.

`plan.changed` is `true` only when `request.currentSpotId` was set and the plan's spot differs from it. For a first plan (`currentSpotId: null`) it is `false`.

## Scenario finder (`planner/scenarios.ts`)

```
npm run scenarios -- --date 2026-12-19 [--deadline-after 35] [--break 10] [--sun file.json | --mock]
```

The finder uses homes A, B and C with a 10-minute break. Departures run every 5 minutes from 7:30 to 9:15 am and from 4:15 to 5:15 pm, with a shared deadline 35 minutes after departure. For each departure it runs `plan()`, then `applyDelay()` with 3 to 10 minutes for each friend in turn. It writes a CSV of the cases where the delay changes the spot or causes a shortfall, with park-to-park switches first.

Sun data comes from `data/sunIntervals.json` when that file has records for these benches on the date. Otherwise the finder uses the mock generator in `planner/mockSun.ts`, prints a banner, and starts every output file name with `MOCK_`. Real and mock data are never mixed. Mock records have confidence `"low"`, and their sunny times are a rough sketch based on each bench's position in its park, not computed shadows.

With a 35-minute deadline, Twin Park rarely fits, because home A is 14 to 15 minutes' walk from it. With `--deadline-after 45`, the mock data gives park-to-park switches.

On Person 1's real data for 19 December, homes A, B and C never switch bench or park. Most benches are sunny from about 7:00 am until about 5:00 pm, so a delay either keeps the bench or, near sunset or a deadline, causes a shortfall. That gives 83 shortfall cases with a 35-minute deadline and 19 with 45 or 60. The switch the demo needs happens in the app's own sample story instead: the courtyard is shaded from 8:31 am on 17 December, so when Kabir is 6 minutes late, `applyDelay()` moves the group to the central walk. That story is covered by `app/tools/test.mjs`.

## Tests

`npm test` runs 59 planner tests, offline. The 13 tests required by the team brief are named `test 1` to `test 13`. They are in [planner/plan.test.ts](planner/plan.test.ts) (1, 3 to 10 and 12), [planner/delay.test.ts](planner/delay.test.ts) (2) and [planner/route.test.ts](planner/route.test.ts) (11 and 13). Tests 1 to 12 use the worked example in [contract/mock/example.json](contract/mock/example.json), a star graph where pace is 60 m/min. Test 13 runs on the real HSR Layout graph. [planner/slack.test.ts](planner/slack.test.ts) checks "how late can each friend be" and mid-walk checkpoints against `plan()` for every delay, minute by minute. [planner/fair.test.ts](planner/fair.test.ts) covers comfortable walks and fair walking. The rest cover edge cases.

Elsewhere: 35 app tests (`app/tools/test.mjs`), the backend's logic offline (`npm run test:backend`, including two phones acting at once), 13 installable-app checks (`npm run test:install` in `app/`), and 43 end-to-end checks against a deployed backend (`app/tools/cloud-test.mjs`, see [amplify/README.md](amplify/README.md)).

---

## Credits and licences

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Every generated data file keeps a `source` field saying so.
- Development tools only; `/planner` has no runtime dependencies:
  - [TypeScript](https://www.typescriptlang.org/) (Apache-2.0)
  - [Vitest](https://vitest.dev/) (MIT)
  - [tsx](https://github.com/privatenumber/tsx) (MIT)
  - [@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped) (MIT)
- The engine's libraries are credited in [engine/README.md](engine/README.md).
- The web app (`/app`) uses:
  - [three.js](https://threejs.org/) (MIT)
  - [SunCalc](https://github.com/mourner/suncalc) (BSD-2-Clause)
  - [Lucide](https://lucide.dev/) icons (ISC)
  - the [Newsreader](https://fonts.google.com/specimen/Newsreader) and [Hanken Grotesk](https://fonts.google.com/specimen/Hanken+Grotesk) fonts, through Fontsource (SIL Open Font License 1.1)
  - [Amplify JavaScript](https://github.com/aws-amplify/amplify-js) (`aws-amplify`, Apache-2.0)
  - for tests and builds only: [esbuild](https://esbuild.github.io/) (MIT) and [Playwright](https://playwright.dev/) (Apache-2.0)
- The AWS backend (`/amplify`) uses:
  - [AWS Amplify Gen 2](https://github.com/aws-amplify/amplify-backend) (`@aws-amplify/backend`, `@aws-amplify/backend-cli`, Apache-2.0)
  - the [AWS SDK for JavaScript v3](https://github.com/aws/aws-sdk-js-v3) (Apache-2.0)
  - the [AWS CDK](https://github.com/aws/aws-cdk) (`aws-cdk-lib`, `constructs`, Apache-2.0)
- The 3D model's own data credits are in [simulation/README.md](simulation/README.md).

## AI coding tool disclosure

We used Claude Code (Anthropic's AI coding assistant) to help write and review code, tests and documentation. The idea, design and data choices are our own, and we reviewed, tested and committed every change ourselves.
