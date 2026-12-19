// npm run test:backend: offline tests of the backend's Lambda logic. They import app code that reads
// data/spots.geojson, so each test is bundled with esbuild (as the Lambda is) and then run with Node.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const tests = ['amplify/functions/plan/core.test.ts', 'amplify/functions/plan/commit.test.ts', 'amplify/functions/sun-nightly/core.test.ts', 'amplify/functions/notify/core.test.ts'];
mkdirSync('node_modules/.cache', { recursive: true });
for (const entry of tests) {
  const outfile = 'node_modules/.cache/' + entry.replace(/[/.]/g, '_') + '.mjs';
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    loader: { '.geojson': 'json' },
    logLevel: 'warning',
    banner: { js: "import{createRequire}from'module';const require=createRequire(import.meta.url);" },
  });
  execFileSync(process.execPath, [outfile], { stdio: 'inherit' });
}
