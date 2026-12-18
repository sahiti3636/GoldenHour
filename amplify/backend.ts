import { defineBackend } from '@aws-amplify/backend';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { joinGroup } from './functions/join-group/resource';
import { planFunction } from './functions/plan/resource';
import { storage } from './storage/resource';
import { sunNightly } from './functions/sun-nightly/resource';
import { placeSearch } from './functions/place-search/resource';
import { Stack } from 'aws-cdk-lib';
import { CfnSchedule } from 'aws-cdk-lib/aws-scheduler';
import { Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { fileURLToPath } from 'node:url';

/**
 * Golden Hour backend (Amplify Gen 2): Cognito sign-in, AppSync + DynamoDB for groups, the joinGroup
 * Lambda, the plan Lambda, S3 for the shared data files and a nightly sun-times run (EventBridge
 * Scheduler + Lambda) and address search (Amazon Location). Lambda logs go to CloudWatch.
 */
const backend = defineBackend({ auth, data, joinGroup, planFunction, storage, sunNightly, placeSearch });

// Password rule: at least 8 characters, nothing else required. Easier for older users than
// Cognito's default (upper case, lower case, number and symbol).
const { cfnUserPool } = backend.auth.resources.cfnResources;
cfnUserPool.policies = {
  passwordPolicy: {
    minimumLength: 8,
    requireUppercase: false,
    requireLowercase: false,
    requireNumbers: false,
    requireSymbols: false,
    temporaryPasswordValidityDays: 7,
  },
};

// joinGroup: least privilege. Read and update groups; find and update a group's other records.
const tables = backend.data.resources.tables;
const join = backend.joinGroup;
join.addEnvironment('GROUP_TABLE', tables['Group'].tableName);
join.addEnvironment('MEMBER_TABLE', tables['Member'].tableName);
join.addEnvironment('PLAN_TABLE', tables['PlanRecord'].tableName);
join.addEnvironment('SHADE_TABLE', tables['ShadeReport'].tableName);
join.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
    resources: [tables['Group'].tableArn],
  }),
);
join.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
    resources: ['Member', 'PlanRecord', 'ShadeReport'].flatMap((m) => [tables[m].tableArn, `${tables[m].tableArn}/index/byGroup`]),
  }),
);

// Plan Lambda: least privilege. Read the group and set its agreed bench; read members and set a
// delay; write the group's PlanRecord.
const plan = backend.planFunction;
plan.addEnvironment('GROUP_TABLE', tables['Group'].tableName);
plan.addEnvironment('MEMBER_TABLE', tables['Member'].tableName);
plan.addEnvironment('PLAN_TABLE', tables['PlanRecord'].tableName);
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'], resources: [tables['Group'].tableArn] }),
);
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
    resources: [tables['Member'].tableArn, `${tables['Member'].tableArn}/index/byGroup`],
  }),
);
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [tables['PlanRecord'].tableArn] }),
);

// Shared data files in S3. Uploaded from the repo on every deploy (other objects are left alone);
// the plan Lambda reads them once per container.
const bucket = backend.storage.resources.bucket;
new BucketDeployment(backend.storage.stack, 'SharedData', {
  sources: [
    Source.asset(fileURLToPath(new URL('../data', import.meta.url)), {
      exclude: ['*', '!graph.json', '!spots.geojson', '!sunIntervals.json', '!buildings.geojson'],
    }),
  ],
  destinationBucket: bucket,
  destinationKeyPrefix: 'data/',
  prune: false,
});
plan.addEnvironment('DATA_BUCKET', bucket.bucketName);
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['s3:GetObject'], resources: [bucket.arnForObjects('data/*'), bucket.arnForObjects('nightly/*')] }),
);
// Without ListBucket, S3 answers "access denied" instead of "no such key" before the first nightly run.
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['s3:ListBucket'], resources: [bucket.bucketArn], conditions: { StringLike: { 's3:prefix': ['nightly/*'] } } }),
);

// Nightly sun times: read the inputs, write nightly/sunIntervals.json. Nothing else.
const nightly = backend.sunNightly;
nightly.addEnvironment('DATA_BUCKET', bucket.bucketName);
nightly.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['s3:GetObject'],
    resources: [bucket.arnForObjects('data/spots.geojson'), bucket.arnForObjects('data/buildings.geojson'), bucket.arnForObjects('nightly/sunIntervals.json')],
  }),
);
nightly.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['s3:PutObject'], resources: [bucket.arnForObjects('nightly/sunIntervals.json')] }),
);
nightly.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['s3:ListBucket'], resources: [bucket.bucketArn], conditions: { StringLike: { 's3:prefix': ['nightly/*'] } } }),
);
// EventBridge Scheduler: every night at 00:30 in India. One invoke a day; two retries if it fails.
const nightlyStack = nightly.stack;
const schedulerRole = new Role(nightlyStack, 'SunNightlySchedulerRole', { assumedBy: new ServicePrincipal('scheduler.amazonaws.com') });
nightly.resources.lambda.grantInvoke(schedulerRole);
new CfnSchedule(nightlyStack, 'SunNightlySchedule', {
  description: 'GoldenHour: next 7 days of sun times, nightly',
  scheduleExpression: 'cron(30 0 * * ? *)',
  scheduleExpressionTimezone: 'Asia/Kolkata',
  flexibleTimeWindow: { mode: 'OFF' },
  target: {
    arn: nightly.resources.lambda.functionArn,
    roleArn: schedulerRole.roleArn,
    retryPolicy: { maximumRetryAttempts: 2, maximumEventAgeInSeconds: 3600 },
  },
});

// Address search: Amazon Location Places, text search only.
const search = backend.placeSearch.resources.lambda;
search.addToRolePolicy(
  new PolicyStatement({
    actions: ['geo-places:SearchText'],
    resources: [`arn:aws:geo-places:${Stack.of(search).region}::provider/default`],
  }),
);
