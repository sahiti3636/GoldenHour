// data/spots.geojson is bundled as JSON (see build.mjs).
declare module '*.geojson' {
  const value: unknown;
  export default value;
}
