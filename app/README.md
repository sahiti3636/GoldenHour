# GoldenHour app

Plans an outdoor break around direct sunlight. It runs on the 3D model and solar engine in `../simulation`, which it imports without changing.

## Run

Use Node 22.18 or newer.

```sh
npm ci
npm start
```

Open http://127.0.0.1:5180. `npm run build` writes `dist/index.html`, a single file that also works offline. To include the immersive walk, run `npm ci && npm run walk` in `../simulation` before building.

```sh
npm test               # planning engine
npm run test:browser   # group and solo flows, after a build
npm run stills         # re-render assets/ from the 3D scene
```

The browser test and stills need Chromium: `npx playwright install chromium`.

## Installing it on a phone

GoldenHour is an installable web app (a Progressive Web App). Open the site on a phone, then:

- **Android (Chrome):** tap **Install app** at the top of the first screen, or use Chrome's own install prompt.
- **iPhone (Safari):** tap **Install app** to see the steps: **Share**, then **Add to Home Screen**, then **Add**. Apple allows no install button, so this is the only way on iPhone.

Once installed, it opens full screen from its own icon. It also opens with no signal: the planner runs on the phone, so plans, sun times and the 3D park still work. Sign-in, shared groups, sun checks and address search need a connection, and are never served from a saved copy.

How it works (all in this folder, nothing extra on AWS):

- `build.mjs` writes `dist/manifest.json` (name, colours, full screen, icons), copies the icons from `assets/icons/`, and writes `dist/sw.js` with this build's id.
- [src/sw.js](src/sw.js), the service worker, fetches the page fresh when there is a signal and uses the saved copy when there is none, or after 4 seconds on a weak signal. A new build gets a new id, so phones replace their saved copy by themselves. Browsers always check the service worker against the server, so no special hosting headers are needed.
- [src/install.ts](src/install.ts) starts the service worker and shows **Install app** only when installing is possible and the app is not already installed.
- `npm run icons` redraws the icons from the logo. `npm run test:install`, after a build, serves the app locally and checks it in Chromium. It checks that the app is installable, works offline, offers the install button, and shows the iPhone steps.

The app must be served over HTTPS to install, which Amplify Hosting does. A copy opened straight from `dist/index.html` still works, but it cannot be installed.

## AWS backend

The backend is defined in [../amplify/](../amplify/) with AWS Amplify Gen 2 and deployed by Amplify Hosting on every push. `amplify.yml` in the repository root runs `npx ampx pipeline-deploy`, then builds this app, which embeds the generated `amplify_outputs.json`.

With a backend the app adds, for signed-in people:

- **Sign in** with an emailed code, or with a password.
- **Share this group**: an invite link to copy or email. Friends sign in and tap their name. Each person changes only their own details, and every change reaches the others within about a second.
- **One plan for everyone**: Find our sunny spot, Running late and Bench taken ask the plan Lambda, and every phone shows the same answer.
- **Shared sun checks**: everyone in the group sees each other's checks (below).
- **Address search** for a starting point near the parks.
- **Emails**: "meeting moved", and "time to leave" at each person's own leave time. Each person can turn these off under Email me in their own details.

A build without a backend has no sign-in button and works as before. How the backend works, how to deploy it and what it costs: [../amplify/README.md](../amplify/README.md).

## How a plan is made

Group plans come from the team planner, `plan()` and `applyDelay()` in `../planner`, through [src/shared.ts](src/shared.ts). It uses the shared walking graph and benches in `../data` and Person 1's bench sun times in `../data/sunIntervals.json`.

1. Each friend walks the shortest route on the shared walking graph at their pace. A friend who needs step-free access may only use paths that someone has walked and checked as step-free (`../data/stepfree_overrides.csv`). None has been checked yet, so for now that friend gets no route, and the plan says so.
2. The group meets when the last friend arrives. Run Club adds the run before the break.
3. A spot fits when the full break is in direct sun, within the park's opening hours, and everyone can be home by their deadline.
4. The planner keeps the current spot while it still fits. Otherwise it picks the earliest start, then the most minutes to spare.
5. When a friend runs late, `applyDelay()` replans and explains why the spot changed or stayed.

Bench sun times come from Person 1's engine for the dates it covers, 17 to 20 December 2026. For any other date they fall back to the simulation's own calculation.

## Going alone

Choose Just me on the first screen, then Take a Round, Walk to a Spot or Run. A round starts and ends at your door.

1. Candidate rounds link sunny spots, add garden laps, or both. They must be close to the length you asked for and fit your free time.
2. Each is checked against building shade along the way, for a range of departure times.
3. They are ranked by share of time in the sun, how close the length is, and how little ground is repeated.

Start walk opens a live view with pause, finish and a cue for the next change between sun and shade. It moves at your chosen pace and does not use GPS.

## Bench taken

If the agreed bench is occupied, one tap on **Bench taken** finds another. The team planner's `evaluateOptions()` scores every free bench unchanged, for sun, opening hours, seats and everyone's deadlines. Among those that still give everyone the full break, the app picks the one with the least extra walking for the whole group, then the least for any one person, then the planner's own order. The person who tapped, and anyone whose planned arrival has passed, walk over from the taken bench; the others still come from their start. On the meeting day "now" is the real time; on any other day (a demo) it is the planned meeting time, when everyone is there. Who is already there is worked out from the plan's times, not from anyone's location. The taken bench is left out of every plan for the rest of that day. In a shared group the plan Lambda does this, and every phone gets the move. Code: `benchTaken()` in [src/model.ts](src/model.ts).

## Sun checks

Sun times are predictions, so the app lets people check them. At a bench, **Check the sun** asks one question: is it in direct sun right now? The answer is kept with the prediction for that minute, from the building-shade sun times without anyone's reports, so the comparison stays fair even if the sun times are recomputed later. Each check is one of:

- **Matched**: what was seen is what was predicted.
- **Didn't match**: shown with the nearest predicted change, which tells whether shade came earlier or later than predicted.
- **Too close to call**: within 5 minutes of a predicted change between sun and shade, whatever was seen.

**Prediction checks** (under Map layers, and on each bench) shows the counts, overall and by bench, each bench's predicted sun with the checks on it, and a CSV download for whoever recalibrates the shadow engine. It shows counts, not percentages: a few checks prove little either way. An "In shade" answer on the day also hides that bench's sun for 45 minutes, as a shade report does, and the plan is checked again. To try a plan ahead of time, the same sheet can still mark a bench shaded at the plan's time; that stays on the phone.

In a shared group the plan Lambda records each check (`checkSun`), with the server's own time and its own sun times; the group's members can read them, nobody else can. Without a backend, checks stay on the phone. There are no real checks yet: the screen starts empty until someone checks the benches on site. Code: `makeCheck()`, `verdict()` and `checkSummary()` in [src/model.ts](src/model.ts).

## Street view and looks

Street view on the map lets you stand on any mapped road, path or building front. Drag to look around, tap ahead or use the arrows to move, and use W, S, A, D or the arrow keys on a keyboard. Escape returns to the map. Google Street View opens the same position and heading online. Coverage varies and no Google imagery is in the app.

The palette button switches between Light, Dark and Festive, with Fog as a separate switch. These change the scene only. Sun times, pins and plans stay the same. The fog follows the simulation's winter walk. The festive tree, lights and snow are new and are not part of the real site.

## Code

- `src/shared.ts`: the team's shared graph, benches, sun times and planner
- `src/model.ts`: plans, rounds and timing
- `src/main.ts`: screens
- `src/park.ts`: the 3D park, its light, sky and shadows
- `src/festive.ts`: the festive tree, lights and snow
- `src/map3d.ts`: camera, routes, pins and people
- `src/street.ts`: first-person street view
- `src/minimap.ts`: the flat route map

## Limits

- Sun times are clear-sky estimates from buildings only. Sun checks compare them with what people see, but none have been made on site yet. Low confidence marks spots where ESA land cover shows trees around the bench.
- The hostels and other starting points are sample locations in `src/model.ts`. Bench positions and seats come from OpenStreetMap. Spot names are descriptive.
- Without a backend, plans, delays and sun checks stay in one browser. Shade reports made to try a plan ahead of time always do.
- Tree shadows in the 3D view are for looks. They do not change sun times.
- Step-free is not an accessibility survey. Rounds you take alone still use the simulation's map and only avoid ways mapped as steps.

Data credits and licences are in the app under Map layers.
