# GoldenHour | Swabhiman Park

An interactive Three.js model centred on [Swabhiman Park, HSR Layout, Bengaluru](https://www.openstreetmap.org/way/741214123). The scene uses metres, with east along +X, up along +Y and north along −Z. The 1 km radius is measured from 12.9110991° N, 77.6405108° E.

## Immersive walk

Use Node 22.18 or newer. From the simulation directory, run the following commands.

```sh
npm ci
npm run walk
```

Open **dist/GoldenHour-Walk.html** directly in a WebGL 2 browser. It works offline. All assets, map data and credits travel with the HTML. There is no dashboard. The walk starts at dusk unless the browser requests reduced motion, in which case use Play to start.

| Action | Touch or mouse | Keyboard |
| --- | --- | --- |
| Pause or resume | Play or Pause | Space |
| Enter street level | Tap a path, road or building, or select Street for the nearest road | |
| Move at street level | Tap a destination or use the arrow buttons | W and S or up and down arrows |
| Return to the walk | Back | Escape |
| Toggle winter mist | Fog icon | F |
| Look around | Drag | Left and right arrows |
| Change camera height | Pinch or scroll | V cycles through aerial, eye-level and following views |
| Switch daylight and dusk | Double tap | D |
| Visit the next featured bench | Press and release after half a second | B |
| Step along the route | | W and S, or up and down arrows |
| Hide or show the line and bench rings | | H |
| Return to the opening camera | | R |

The camera follows a roughly 330 m loop at 1.34 m/s. It rounds turns on the mapped paths around the west pond and the central garden. The model includes all 67 mapped benches. Six near the loop have a close-up view. Pause at one and drag to orbit it. Select Play to resume walking. The route is for visual exploration and has not been checked for real-world access.

At street level you can drag to look around. The camera snaps to a mapped road or path and faces the selected building when you pick one. The Google Street View link opens an external panorama request with the current coordinates, heading and pitch. It requires a connection. Imagery may be missing, offset or older than the map. No Google imagery is embedded.

Fog starts on. Its density varies with distance, camera elevation and the height of the point being viewed. Low pockets drift while the walk plays. These are simulated conditions. Daylight and dusk are art-directed lighting presets. Trees, plantings, lamp positions, building finishes and the sky are illustrative. Building heights are estimates. Water reflects the sky and uses procedural ripples. The separate solar model below provides time-specific calculations.

To verify the walk after building, run `npx playwright install chromium` and `npm run test:walk`. This samples the route every 25 cm against the park polygon and nearby footways. It also checks offline rendering, bench views and camera controls. Run `npm run test:winter` to check the fog controls, picking, ground-level movement and the generated panorama link. Run `node tools/walk-preview.mjs` for stills or `node tools/walk-film.mjs` to render the 8-second vertical preview in four shots. To encode it, use the following command with FFmpeg installed.

```sh
ffmpeg -framerate 18 -i dist/frames/%04d.jpg -frames:v 144 -pix_fmt yuv420p -c:v libx264 -crf 16 -movflags +faststart dist/GoldenHour-Winter.mp4
```

## Original solar and street explorer

Use Node 22.18 or newer. Run these commands from the simulation directory.

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:5173 or open `dist/GoldenHour.html` directly in a browser with WebGL 2. The single file embeds the scene data, fonts, graphics, code and licences. The 3D model works offline. Google Street View photos open online. Copy it into your static hosting directory to embed it in an iframe. This module leaves the planner, AWS resources and sibling engine unchanged.

## Demo

1. Set 17 Dec 2026. Use **1 km radius** to see the sun bearing relative to the district. Select **Swabhiman Park** to fly back.
2. Use the sun icon to show a scaled solar path with hourly dots. Scrub the timeline or press Play. The orbit button rotates the camera. Drag to rotate, right-drag to pan, and scroll or pinch to zoom.
3. Switch the solar path off to restore the four featured labels. In Layers, turn off illustrative trees to inspect building shade. Select **West pond** (Bench 42). Compare 17:14 and 17:15 IST. The model predicts the end of direct sun there, while **Central walk** (Bench 37) still has potential sun.
4. Use Layers to reveal all benches. The information panel exports a JSON file for the selected day.

These are clear-sky estimates. The demo times come from the model and have no field validation.

## Street exploration

- Select **Street** and click a building, road or park location. You can also click the map directly. The model places the camera at 1.68 m on a nearby mapped road or path. Buildings are identified by ray intersection with their main walls and roof. Ornamental geometry does not participate in picking.
- Drag to turn, click a new destination, use W and S or the arrow buttons to move along the road. Select a building to see its estimated height and source. Escape or **Exit 3D walk** restores your previous camera.
- For photos, choose **Street → Open photos instead** and click the model. Alternatively open **Google Street View** from inside the 3D walk. These are [Google Maps panorama links](https://developers.google.com/maps/documentation/urls/get-started#street-view-action) that pass the requested road position and heading to Google when opened. The nearest available panorama can be offset, outdated or unavailable. Photography is separate from the time simulation. No photos are copied into the model.
- The road and path network is for exploration. It has gaps and includes areas where public access is unknown. This view cannot establish pedestrian access or safe navigation.

## What is mapped

- The park boundary, paths, ponds, surrounding streets, building footprints and 67 bench points come from OpenStreetMap. Labels such as West pond are descriptive. Bench numbers follow latitude order. Use the OSM-based spotId for joins.
- The extract includes 7,840 buildings with a 100 m buffer. 6,523 have at least one vertex within 1,000 m. The renderer retains whole boundary buildings when at least one vertex falls inside the circle. The ground is a flat disc. Map coverage and positional accuracy may vary.
- 73 buildings have mapped floor counts, converted at 3.3 m per floor. 6,259 use satellite-derived building height estimates from June 2023. The remaining 191 use one storey for small structures, two for detached homes and houses, and three by default. Each assumed floor adds 3.3 m. The median height for the 1 km selection is 8.5 m. Check heightSource and validate important obstructions on site.
- Architectural styling reflects local residential references. Projecting balconies, railings, window trim, shade ledges, metal gates, roof parapets, tanks, street lights and vehicles are procedurally placed. They may differ from the buildings on site. Neighbourhood details load in tiles near the camera.
- ESA WorldCover 2021 classes at 10 m resolution guide some tree placement. Seeded vegetation, facades, roof equipment, colours, road widths and playground details are illustrative. Tree and fixture shadows appear in the rendering. Individual trees were not surveyed. Visual shadow maps have finite resolution and can differ from the analytic estimates.

## Integration and validation

Solar time uses IST. The simulator evaluates clear-sky ground visibility at each whole minute by tracing a ray towards the sun against vertical building footprints. Estimates exclude the canopy, clouds, terrain and small details. Solar elevation below 5° is outside the estimate. A nearby building can block sunlight if its roof height reaches the ray at the footprint intersection.

The exported **sunIntervals** array uses the team's SunInterval shape with spotId, date, intervals and low confidence. Each interval includes startMin and excludes endMin. The **spots** array is survey metadata. Unknown seats and nearTrees are null. Confirm those values before converting to the team's stricter Spot type. The export does not write to a live database.

The optional sibling-engine comparison passes the HSR latitude and longitude explicitly. Person 1's engine (`../engine`) is also set up for this HSR Layout site. Its sun angles and wall shadow vectors are compared here, while this module computes its own bench intervals. Both use SunCalc, so agreement checks compatibility only. The app uses the engine's bench sun times (`../data/sunIntervals.json`) wherever they cover the date, and this module's only as a fallback. On 19 December the two agree to the minute for 40 of the 67 Swabhiman Park benches and within 5 minutes for 66.

```sh
npm test
npx playwright install chromium
npm run test:browser
npm run test:street
# Optional, when ../engine/sun.ts exists
npm run test:engine
# Optional captures
node tools/preview.mjs all
node tools/capture.mjs
```

The street test checks direct panorama URLs with a stubbed Google page, camera rotation, walking, picking and mobile layout. It cannot verify imagery coverage. The browser test exercises bench transitions, date changes, the layer controls, download, playback and camera switching. The capture script saves JPEG frames under dist/frames.

## Data, attribution and reproduction

**data/hsr.json** is a derived database © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Keep the attribution visible and make the derived database available with any public release. The bundled snapshot is sufficient to run and build. To regenerate, supply OSM 0.6 map JSON extracts covering the two bounding boxes below. The import retains selected nodes and ways, with simple polygon footprints. It does not reconstruct relation holes.

```text
77.6303,12.9012,77.6507,12.9111
77.6303,12.9111,77.6507,12.9210
```

```sh
node tools/import.ts south.json north.json
python3 tools/heights.py /path/to/height-tiles
node tools/cover.mjs
```

**Building height estimates** are adapted from [Open Buildings 2.5D Temporal v1](https://sites.research.google/gr/open-buildings/temporal/) by Google Research, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Contains modified Copernicus Sentinel-2 data (2023). The source raster has an effective resolution of about 4 m. It can mix adjacent roofs, miss small buildings and predate renovations. The import transforms the original OSM footprints into UTM 43N, trims the interior by 0.7 m when possible, and takes the median of at least 16 raster samples with presence ≥ 0.5 and height ≥ 2.5 m. These are resampled pixels and do not represent 16 independent observations. Heights drive the mesh and the analytic model. The decorative floor count for satellite estimates is rounded from height divided by 3.2 m.

To regenerate, install Python packages rasterio, pyproj, numpy and shapely 2 or newer. Save the two June 2023 GeoTIFFs from [tile west](https://storage.googleapis.com/open-buildings-temporal-data/v1/geotiffs/3bae4_2023_06_30/tile_ydbp6MFK7Vw.tif) and [tile east](https://storage.googleapis.com/open-buildings-temporal-data/v1/geotiffs/3bae4_2023_06_30/tile_uFgpTUI6ToU.tif) in the height directory under their original names. The app ships the derived heights so users need no raster downloads.

**data/cover.json** is a cropped 248 × 248 pixel extract from [ESA WorldCover 2021 v200](https://esa-worldcover.org/en/data-access), tile N12E075, © ESA WorldCover project 2021, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Contains modified Copernicus Sentinel data (2021) processed by the ESA WorldCover consortium. Refreshing either dataset may change the snapshot regression tests.

Third-party software and font licences are embedded under About in the offline file.
