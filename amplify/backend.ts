import { defineBackend } from '@aws-amplify/backend';
import { PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { joinGroup } from './functions/join-group/resource';
import { planFunction } from './functions/plan/resource';

/**
 * Golden Hour backend (Amplify Gen 2): Cognito sign-in, AppSync + DynamoDB for groups, the joinGroup
 * Lambda and the plan Lambda. Lambda logs go to CloudWatch.
 */
const backend = defineBackend({ auth, data, joinGroup, planFunction });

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
