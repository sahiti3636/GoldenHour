/** Run with Node 22.18+ from simulation/. Source rectangles in README. */
import { readFileSync, writeFileSync } from 'node:fs';
type XY = [number, number];
const origin: XY = [77.6405108, 12.9110991];
const rows = new Map<string, any>();
for (const f of process.argv.slice(2))
  for (const e of JSON.parse(readFileSync(f, 'utf8')).elements) rows.set(e.type + e.id, e);
const elements = [...rows.values()];
const xy = ({ lon, lat }: any): XY => [lon, lat];
const nodes = new Map(elements.filter((i) => i.type === 'node').map((i) => [i.id, xy(i)]));
const park = rows.get('way741214123').nodes.map((id: number) => nodes.get(id));
function inside([x, y]: XY, p: XY[]) {
  let ok = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [a, b] = p[i],
      [c, d] = p[j];
    if (b > y != d > y && x < ((c - a) * (y - b)) / (d - b) + a) ok = !ok;
  }
  return ok;
}
const ds = ([x, y]: XY) => Math.hypot((x - origin[0]) * 108527, (y - origin[1]) * 110630);
const buildings: any[] = [],
  spots: any[] = [],
  roads: any[] = [],
  zones: any[] = [];
for (const e of elements) {
  const t = e.tags;
  if (!t) continue;
  if (e.type === 'node' && t.amenity === 'bench' && inside(xy(e), park)) {
    spots.push({
      spotId: 'osm-' + e.id,
      lon: e.lon,
      lat: e.lat,
      kind: 'bench',
      seats: +t.seats || null,
      nearTrees: null,
      confidence: 'low',
    });
  }
  if (e.type !== 'way') continue;
  const p = e.nodes.map((id: number) => nodes.get(id)).filter(Boolean) as XY[];
  if (p.length < 2) continue;
  const d = Math.min(...p.map(ds));
  if (t.building && t.building !== 'no' && p.length >= 4 && d < 1100) {
    const shelter = t.amenity === 'shelter',
      levels = parseFloat(t['building:levels']),
      height = parseFloat(t.height);
    const floors =
      levels ||
      (shelter || t.amenity === 'toilets' || ['roof', 'hut', 'shed', 'garage'].includes(t.building)
        ? 1
        : ['house', 'detached'].includes(t.building)
          ? 2
          : 3);
    buildings.push({
      buildingId: String(e.id),
      floors,
      heightM: height || +(floors * 3.3).toFixed(2),
      heightSource: height ? 'osm-height' : levels ? 'osm-levels' : 'assumed',
      kind: shelter ? 'shelter' : t.building,
      p,
    });
  }
  if (t.highway && t.highway !== 'proposed' && t.highway !== 'construction' && t.area !== 'yes')
    roads.push({ id: e.id, type: t.highway, name: t.name || '', p });
  const tag = t.leisure || (t.natural === 'water' ? 'water' : t.natural === 'wood' ? 'wood' : t.landuse);
  if (
    [
      'forest',
      'grass',
      'wood',
      'water',
      'park',
      'garden',
      'recreation_ground',
      'playground',
      'pitch',
      'bleachers',
      'fitness_station',
      'meadow',
      'village_green',
      'basin',
    ].includes(tag) &&
    p.length >= 4
  )
    zones.push({ id: e.id, type: tag, name: t.name || '', p });
}
spots.sort((a, b) => a.lat - b.lat || a.lon - b.lon);
spots.forEach((s, i) => (s.name = 'Bench ' + String(i + 1).padStart(2, '0')));
const insideRadius = buildings.filter((b) => b.p.some((v: XY) => ds(v) <= 1000));
console.log({
  buildings: buildings.length,
  within: insideRadius.length,
  tagged: insideRadius.filter((b) => b.heightSource !== 'assumed').length,
  roads: roads.length,
  zones: zones.length,
  spots: spots.length,
});
writeFileSync('data/hsr.json', JSON.stringify({ origin, park, buildings, roads, spots, zones }));
