import { defineBackend } from '@aws-amplify/backend';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { joinGroup } from './functions/join-group/resource';
import { planFunction } from './functions/plan/resource';
import { storage } from './storage/resource';
import { sunNightly } from './functions/sun-nightly/resource';
import { placeSearch } from './functions/place-search/resource';
import { notify } from './functions/notify/resource';
import { leaveReminder } from './functions/leave-reminder/resource';
import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { CfnSchedule, CfnScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { FilterCriteria, FilterRule, StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { fileURLToPath } from 'node:url';
import { addDashboard } from './monitoring';

/**
 * Golden Hour backend (Amplify Gen 2): Cognito sign-in, AppSync + DynamoDB for groups, the joinGroup
 * Lambda, the plan Lambda, S3 for the shared data files and a nightly sun-times run (EventBridge
 * Scheduler + Lambda), address search (Amazon Location) and emails (SES: sign-in codes, invites,
 * "meeting moved", "time to leave"). Lambda logs go to CloudWatch.
 */
const backend = defineBackend({ auth, data, joinGroup, planFunction, storage, sunNightly, placeSearch, notify, leaveReminder });

// Password rule: at least 8 characters, nothing else required. Easier for older users than
// Cognito's default (upper case, lower case, number and symbol).
const { cfnUserPool } = backend.auth.resources.cfnResources;
// Only the password rule is set here: the sign-in policy beside it (code sign-in) comes from ./auth/resource.ts.
cfnUserPool.addPropertyOverride('Policies.PasswordPolicy', {
  MinimumLength: 8,
  RequireUppercase: false,
  RequireLowercase: false,
  RequireNumbers: false,
  RequireSymbols: false,
  TemporaryPasswordValidityDays: 7,
});

// joinGroup: least privilege. Read and update groups; find and update a group's other records.
const tables = backend.data.resources.tables;
const join = backend.joinGroup;
join.addEnvironment('GROUP_TABLE', tables['Group'].tableName);
join.addEnvironment('MEMBER_TABLE', tables['Member'].tableName);
join.addEnvironment('PLAN_TABLE', tables['PlanRecord'].tableName);
join.addEnvironment('SHADE_TABLE', tables['ShadeReport'].tableName);
join.addEnvironment('CHECK_TABLE', tables['SunCheck'].tableName);
join.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
    resources: [tables['Group'].tableArn],
  }),
);
join.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['dynamodb:Query', 'dynamodb:UpdateItem'],
    resources: ['Member', 'PlanRecord', 'ShadeReport', 'SunCheck'].flatMap((m) => [tables[m].tableArn, `${tables[m].tableArn}/index/byGroup`]),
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
    // GetItem: member rows are read again one by one with a consistent read before each plan is saved.
    actions: ['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:UpdateItem'],
    resources: [tables['Member'].tableArn, `${tables['Member'].tableArn}/index/byGroup`],
  }),
);
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [tables['PlanRecord'].tableArn] }),
);
// Sun checks: write one; read the group's checks (shade answers count in its plans).
plan.addEnvironment('CHECK_TABLE', tables['SunCheck'].tableName);
plan.resources.lambda.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:PutItem'], resources: [tables['SunCheck'].tableArn] }));
plan.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['dynamodb:Query'], resources: [`${tables['SunCheck'].tableArn}/index/byGroup`] }),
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

/*
 * Emails (SES). The sender is an SES-verified address set as GOLDENHOUR_SENDER in the Amplify
 * branch's environment variables (or the shell, for a sandbox); see ./auth/resource.ts. Without it
 * nothing is emailed: the Lambdas are deployed but send nothing, and invites are copied by hand.
 */
const sender = process.env.GOLDENHOUR_SENDER?.trim() ?? '';
const appId = process.env.AWS_APP_ID;
const branch = process.env.AWS_BRANCH;
const site = appId && branch ? `https://${branch}.${appId}.amplifyapp.com` : '';
const userPool = backend.auth.resources.userPool;
const mail = (fn: typeof backend.notify | typeof backend.leaveReminder) => {
  fn.addEnvironment('SENDER', sender);
  fn.addEnvironment('SITE_URL', site);
  fn.addEnvironment('USER_POOL_ID', userPool.userPoolId);
  fn.addEnvironment('GROUP_TABLE', tables['Group'].tableName);
  fn.addEnvironment('MEMBER_TABLE', tables['Member'].tableName);
  fn.addEnvironment('PLAN_TABLE', tables['PlanRecord'].tableName);
  const role = fn.resources.lambda;
  // Read one member's email address when sending. Nothing else in the user pool.
  role.addToRolePolicy(new PolicyStatement({ actions: ['cognito-idp:AdminGetUser'], resources: [userPool.userPoolArn] }));
  if (sender)
    // Send only from GoldenHour's address. (In SES's sandbox the recipient's identity is checked too.)
    role.addToRolePolicy(
      new PolicyStatement({
        actions: ['ses:SendEmail'],
        resources: [`arn:aws:ses:${Stack.of(role).region}:${Stack.of(role).account}:identity/*`],
        conditions: { StringEquals: { 'ses:FromAddress': sender } },
      }),
    );
};

// Notify: invites (AppSync) and new plans (the PlanRecord stream). It never writes PlanRecord.
const note = backend.notify;
mail(note);
note.addEnvironment('APP_ID', appId ?? '');
note.resources.lambda.addToRolePolicy(
  // Read a group; count its invites for the daily limit.
  new PolicyStatement({ actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'], resources: [tables['Group'].tableArn] }),
);
note.resources.lambda.addToRolePolicy(
  new PolicyStatement({ actions: ['dynamodb:Query'], resources: [`${tables['Member'].tableArn}/index/byGroup`] }),
);
// Each person's invites today, across all their groups: one small row per person per day, which
// DynamoDB deletes by itself two days later. Pay per request, so it costs nothing when unused.
const inviteQuota = new Table(backend.data.stack, 'InviteQuota', {
  partitionKey: { name: 'id', type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  timeToLiveAttribute: 'expires',
  removalPolicy: RemovalPolicy.DESTROY,
});
note.addEnvironment('QUOTA_TABLE', inviteQuota.tableName);
note.resources.lambda.addToRolePolicy(new PolicyStatement({ actions: ['dynamodb:UpdateItem'], resources: [inviteQuota.tableArn] }));
note.resources.lambda.addEventSource(
  new DynamoEventSource(tables['PlanRecord'], {
    startingPosition: StartingPosition.LATEST,
    batchSize: 10,
    retryAttempts: 2,
    // The Lambda says which plan failed, so only that one and those after it are tried again.
    reportBatchItemFailures: true,
    filters: [FilterCriteria.filter({ eventName: FilterRule.or('INSERT', 'MODIFY') })],
  }),
);

// Leave reminders: one-time schedules in their own group, deleted after they run.
const remind = backend.leaveReminder;
mail(remind);
remind.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['dynamodb:GetItem'],
    resources: [tables['Group'].tableArn, tables['Member'].tableArn, tables['PlanRecord'].tableArn],
  }),
);
const dataStack = backend.data.stack;
// No name given: CloudFormation makes a unique one (a schedule group name has at most 64 characters).
const reminders = new CfnScheduleGroup(dataStack, 'LeaveReminders', {});
const reminderRole = new Role(dataStack, 'LeaveReminderSchedulerRole', { assumedBy: new ServicePrincipal('scheduler.amazonaws.com') });
remind.resources.lambda.grantInvoke(reminderRole);
note.addEnvironment('SCHEDULE_GROUP', reminders.ref);
note.addEnvironment('REMINDER_ARN', remind.resources.lambda.functionArn);
note.addEnvironment('REMINDER_ROLE_ARN', reminderRole.roleArn);
note.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ['scheduler:CreateSchedule', 'scheduler:UpdateSchedule', 'scheduler:DeleteSchedule'],
    resources: [`arn:aws:scheduler:${dataStack.region}:${dataStack.account}:schedule/${reminders.ref}/*`],
  }),
);
note.resources.lambda.addToRolePolicy(new PolicyStatement({ actions: ['iam:PassRole'], resources: [reminderRole.roleArn] }));

// Step 7: a CloudWatch dashboard for this deployment (see ./monitoring.ts).
addDashboard({
  stack: backend.createStack('monitoring'),
  name: `GoldenHour-${branch ?? 'sandbox'}`,
  lambdas: {
    plan: backend.planFunction.resources.lambda,
    join: backend.joinGroup.resources.lambda,
    notify: note.resources.lambda,
    reminder: remind.resources.lambda,
    search: backend.placeSearch.resources.lambda,
    nightly: backend.sunNightly.resources.lambda,
  },
  apiId: backend.data.resources.graphqlApi.apiId,
  userPoolId: userPool.userPoolId,
  userPoolClientId: backend.auth.resources.userPoolClient.userPoolClientId,
  reminderGroup: reminders.ref,
});
