import { defineBackend } from '@aws-amplify/backend';
import { auth } from './auth/resource';

/**
 * Golden Hour backend (Amplify Gen 2). Sign-in only for now; groups, the planner Lambda and data follow.
 */
const backend = defineBackend({ auth });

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
