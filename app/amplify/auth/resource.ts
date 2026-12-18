import { defineAuth } from '@aws-amplify/backend';

/**
 * Sign-in for Golden Hour (Amazon Cognito).
 *
 * Friends sign in with their email address and a password. Cognito emails a
 * code to confirm the address when an account is created.
 *
 * Later: sign-in with an emailed one-time code instead of a password
 * (`loginWith: { email: { otpLogin: true } }`). Amplify requires Amazon SES
 * for that, so it waits until a sender email is verified in SES.
 */
export const auth = defineAuth({
  loginWith: {
    email: true,
  },
});
