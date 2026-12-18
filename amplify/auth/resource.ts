import { defineAuth } from '@aws-amplify/backend';

/**
 * Sign-in with email. The password rule is set in ../backend.ts.
 *
 * With GOLDENHOUR_SENDER set (an SES-verified address, kept in the Amplify branch's environment
 * variables, not in the repo): people can also sign in with a code emailed to them, and Cognito's
 * emails come from that address through SES. Without it, password sign-in only, with Cognito's own email.
 */
const sender = process.env.GOLDENHOUR_SENDER?.trim();

export const auth = defineAuth({
  loginWith: {
    email: sender
      ? {
          otpLogin: true,
          verificationEmailSubject: 'Your GoldenHour code',
          verificationEmailBody: (code: () => string) => `Your GoldenHour code is ${code()}. It works for 24 hours.`,
        }
      : true,
  },
  ...(sender ? { senders: { email: { fromEmail: sender, fromName: 'GoldenHour' } } } : {}),
});
