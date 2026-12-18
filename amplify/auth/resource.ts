import { defineAuth } from '@aws-amplify/backend';

/** Sign-in with email. The password rule is set in ../backend.ts. */
export const auth = defineAuth({
  loginWith: {
    email: true,
  },
});
