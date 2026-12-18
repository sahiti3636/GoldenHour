import { defineFunction } from '@aws-amplify/backend';
import { Duration } from 'aws-cdk-lib';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { fileURLToPath } from 'node:url';

/**
 * replan and runningLate. Defined with CDK directly because the app code it bundles reads
 * data/spots.geojson, which needs esbuild's JSON loader for the .geojson extension.
 * The data files are bundled into the function for now (Step 3 moves them to S3).
 */
export const planFunction = defineFunction(
  (scope) =>
    new NodejsFunction(scope, 'plan', {
      entry: fileURLToPath(new URL('./handler.ts', import.meta.url)),
      depsLockFilePath: fileURLToPath(new URL('../../../package-lock.json', import.meta.url)),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 1024,
      timeout: Duration.seconds(20),
      bundling: {
        format: OutputFormat.ESM,
        target: 'node22',
        minify: true,
        sourceMap: false,
        mainFields: ['module', 'main'],
        loader: { '.geojson': 'json' },
        // suncalc is CommonJS; give it require() inside the ES module.
        banner: "import{createRequire}from'module';const require=createRequire(import.meta.url);",
      },
    }),
  { resourceGroupName: 'data' },
);
