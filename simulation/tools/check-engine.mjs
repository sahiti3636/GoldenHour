import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { origin, sunAt } from '../solar.ts';
import { createRequire } from 'node:module';
// Optional monorepo compatibility check. Use the simulator's local SunCalc copy.
const module = await build({
  entryPoints: ['../engine/sun.ts'],
  alias: { suncalc: createRequire(import.meta.url).resolve('suncalc') },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const engine = await import(
  'data:text/javascript;base64,' + Buffer.from(module.outputFiles[0].contents).toString('base64')
);
const [lon, lat] = origin;
for (const date of ['2026-12-17', '2026-06-21']) {
  for (let minute = 0; minute < 1440; minute++) {
    const sim = sunAt(date, minute);
    const team = engine.sunAt(date, minute, lat, lon);
    assert(Math.abs(team.altitudeDeg - sim.height) < 1e-8);
    assert(Math.abs(team.bearingDeg - sim.bearing) < 1e-8);
    const v = engine.shadowVector(date, minute, 10, lat, lon);
    if (sim.height < 5) assert.equal(v, null);
    else {
      assert(Math.abs(v.dx + (10 * sim.e) / Math.tan(sim.altitude)) < 1e-8);
      assert(Math.abs(v.dy + (10 * sim.n) / Math.tan(sim.altitude)) < 1e-8);
    }
  }
}
console.log('All 2,880 HSR solar positions and wall shadow vectors match the sibling engine.');
