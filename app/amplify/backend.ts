import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';

/**
 * The Golden Hour backend (AWS Amplify Gen 2).
 *
 * Deployed by Amplify Hosting on every push: amplify.yml at the repository root
 * runs `npx ampx pipeline-deploy` in the app/ folder before the website builds.
 *
 * Now:   sign-in (Amazon Cognito)
 * Next:  groups and live plan updates (AWS AppSync, Amazon DynamoDB), the plan
 *        Lambda that runs planner/plan.ts and planner/delay.ts, data files in
 *        Amazon S3, scheduled jobs (Amazon EventBridge Scheduler), address search
 *        (Amazon Location Service), emails (Amazon SES), a CloudWatch dashboard.
 */
const backend = defineBackend({ auth });

// Passwords for older users: at least 8 characters, with no rules about capitals,
// numbers or symbols. Cognito's default asks for all four, which is hard to type
// on a phone and easy to forget.
const { cfnUserPool } = backend.auth.resources.cfnResources;
cfnUserPool.policies = {
  passwordPolicy: {
    minimumLength: 8,
    requireLowercase: false,
    requireUppercase: false,
    requireNumbers: false,
    requireSymbols: false,
    temporaryPasswordValidityDays: 7,
  },
};
