// The app's connection to the Golden Hour backend on AWS (Amplify Gen 2, see ../amplify).
//
// Sign-in uses Amazon Cognito through the Amplify library. The backend's settings come from
// amplify_outputs.json, embedded at build time (build.mjs). A build without them, such as a local
// one, has no backend: `online` is false, no sign-in is offered, and planning works as before.
import { Amplify } from 'aws-amplify';
import { autoSignIn, confirmSignUp, fetchUserAttributes, resendSignUpCode, signIn, signOut, signUp } from 'aws-amplify/auth';

declare const AMPLIFY_OUTPUTS: Record<string, unknown> | null;

export const online = AMPLIFY_OUTPUTS !== null && typeof AMPLIFY_OUTPUTS === 'object' && 'auth' in AMPLIFY_OUTPUTS;
if (online) Amplify.configure(AMPLIFY_OUTPUTS as Parameters<typeof Amplify.configure>[0]);

/** What the sign-in sheet shows next. */
export type Step = 'done' | 'confirm';

/** The signed-in person's email, or null. */
export async function account(): Promise<string | null> {
  if (!online) return null;
  try {
    return (await fetchUserAttributes()).email ?? null;
  } catch {
    return null;
  }
}

export async function logIn(email: string, password: string): Promise<Step> {
  const { nextStep } = await signIn({ username: email, password });
  if (nextStep.signInStep === 'DONE') return 'done';
  if (nextStep.signInStep === 'CONFIRM_SIGN_UP') {
    // The account exists but its email was never confirmed. Send a fresh code.
    await resendSignUpCode({ username: email });
    return 'confirm';
  }
  throw new Error('This account needs a step the app does not support yet.');
}

export async function register(email: string, password: string): Promise<Step> {
  const { nextStep } = await signUp({
    username: email,
    password,
    options: { userAttributes: { email }, autoSignIn: true },
  });
  return nextStep.signUpStep === 'CONFIRM_SIGN_UP' ? 'confirm' : 'done';
}

/** Confirms the emailed code, then signs in. */
export async function confirm(email: string, code: string, password: string): Promise<void> {
  const { nextStep } = await confirmSignUp({ username: email, confirmationCode: code });
  if (nextStep.signUpStep === 'COMPLETE_AUTO_SIGN_IN') await autoSignIn();
  else await signIn({ username: email, password });
}

export const logOut = () => signOut();

/** A plain sentence for what went wrong. */
export function problem(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  return (
    {
      NotAuthorizedException: 'The email or password is not right.',
      UserNotFoundException: 'There is no account with that email. Create one instead.',
      UsernameExistsException: 'That email already has an account. Sign in instead.',
      CodeMismatchException: 'That code is not right. Check the email and try again.',
      ExpiredCodeException: 'That code has expired. Sign in again to get a new one.',
      InvalidPasswordException: 'Use at least 8 characters for the password.',
      LimitExceededException: 'Too many tries. Wait a few minutes, then try again.',
      UserAlreadyAuthenticatedException: 'You are already signed in.',
    }[name] ??
    ((e as Error)?.message || 'Something went wrong. Check your connection and try again.')
  );
}
