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

## How a plan is made

1. Each friend walks the shortest mapped route at their pace. Step-free routes avoid ways tagged as steps.
2. The group meets when the last friend arrives. Run Club adds the run before the break.
3. A spot fits when the full break is in direct sun and everyone can be home by their deadline.
4. Spots that fit are ranked by start time, walking time and minutes to spare.

## Going alone

Choose Just me on the first screen, then Take a Round, Walk to a Spot or Run. A round starts and ends at your door.

1. Candidate rounds link sunny spots, add garden laps, or both. They must be close to the length you asked for and fit your free time.
2. Each is checked against building shade along the way, for a range of departure times.
3. They are ranked by share of time in the sun, how close the length is, and how little ground is repeated.

Start walk opens a live view with pause, finish and a cue for the next change between sun and shade. It moves at your chosen pace and does not use GPS.

## Street view and looks

Street view on the map lets you stand on any mapped road, path or building front. Drag to look around, tap ahead or use the arrows to move, and use W, S, A, D or the arrow keys on a keyboard. Escape returns to the map. Google Street View opens the same position and heading online. Coverage varies and no Google imagery is in the app.

The palette button switches between Light, Dark and Festive, with Fog as a separate switch. These change the scene only. Sun times, pins and plans stay the same. The fog follows the simulation's winter walk. The festive tree, lights and snow are new and are not part of the real site.

## Code

- `src/model.ts`: plans, rounds and timing
- `src/main.ts`: screens
- `src/park.ts`: the 3D park, its light, sky and shadows
- `src/festive.ts`: the festive tree, lights and snow
- `src/map3d.ts`: camera, routes, pins and people
- `src/street.ts`: first-person street view
- `src/minimap.ts`: the flat route map

## Limits

- Sun times are clear-sky estimates from buildings only and have not been checked on site. Low confidence marks spots where ESA land cover shows trees around the bench.
- The hostels and other starting points are sample locations in `src/model.ts`. Bench positions and seats come from OpenStreetMap. Spot names are descriptive.
- Plans, delays and shade reports stay in one browser. Friends do not receive updates.
- Tree shadows in the 3D view are for looks. They do not change sun times.
- Step-free is not an accessibility survey.

Data credits and licences are in the app under Map layers.
