// The app's connection to the Golden Hour backend on AWS (Amplify Gen 2, see ../amplify).
//
// Sign-in uses Amazon Cognito through the Amplify library. The backend's settings come from
// amplify_outputs.json, embedded at build time (build.mjs). A build without them, such as a local
// one, has no backend: `online` is false, no sign-in is offered, and planning works as before.
import { Amplify } from 'aws-amplify';
import { autoSignIn, confirmSignIn, confirmSignUp, fetchUserAttributes, getCurrentUser, resendSignUpCode, signIn, signOut, signUp } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/data';

declare const AMPLIFY_OUTPUTS: Record<string, unknown> | null;

export const online = AMPLIFY_OUTPUTS !== null && typeof AMPLIFY_OUTPUTS === 'object' && 'auth' in AMPLIFY_OUTPUTS;
if (online) Amplify.configure(AMPLIFY_OUTPUTS as Parameters<typeof Amplify.configure>[0]);

/**
 * True when the backend sends email (its sender address is set up): sign-in with an emailed code,
 * invites by email, and plan emails. Otherwise password sign-in only, and invites are copied by hand.
 */
export const emails =
  online && !!(AMPLIFY_OUTPUTS as { auth?: { passwordless?: { email_otp_enabled?: boolean } } }).auth?.passwordless?.email_otp_enabled;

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

/**
 * Emails a sign-in code. An address with no account gets one, with no password: the code confirms it.
 * Returns which kind of code was sent, for enterCode.
 */
export async function sendCode(email: string): Promise<'signin' | 'signup'> {
  try {
    await signUp({ username: email, options: { userAttributes: { email }, autoSignIn: { authFlowType: 'USER_AUTH' } } });
    return 'signup';
  } catch (e) {
    if ((e as Error).name !== 'UsernameExistsException') throw e;
  }
  const { nextStep } = await signIn({ username: email, options: { authFlowType: 'USER_AUTH', preferredChallenge: 'EMAIL_OTP' } });
  if (nextStep.signInStep === 'CONFIRM_SIGN_IN_WITH_EMAIL_CODE') return 'signin';
  if (nextStep.signInStep === 'CONFIRM_SIGN_UP') {
    // Signed up before but never confirmed.
    await resendSignUpCode({ username: email });
    return 'signup';
  }
  throw new Error('This account needs a step the app does not support yet.');
}

/** Enters the emailed code from sendCode. */
export async function enterCode(email: string, code: string, kind: 'signin' | 'signup'): Promise<void> {
  if (kind === 'signin') {
    const { nextStep } = await confirmSignIn({ challengeResponse: code });
    if (nextStep.signInStep !== 'DONE') throw new Error('That code did not work. Ask for a new one.');
    return;
  }
  const { nextStep } = await confirmSignUp({ username: email, confirmationCode: code });
  if (nextStep.signUpStep === 'COMPLETE_AUTO_SIGN_IN') await autoSignIn();
  else await sendCode(email); // Confirmed, but not signed in: a fresh code signs in.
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
      Unauthorized: 'Only the person themselves can change their details.',
    }[name] ??
    ((e as Error)?.message || 'Something went wrong. Check your connection and try again.')
  );
}

/* ------------------------------------------------------------- shared groups */
// Groups live in AppSync + DynamoDB (../amplify/data/resource.ts). Only the group's members can read
// them. The app keeps working from its own copy; these calls share that copy and keep it in step.

/** A friend as the backend stores it. `id` is the app's friend id. */
export type CloudFriend = {
  id: string;
  name: string;
  place: string;
  from: number;
  until: number;
  pace: 'Leisure' | 'Normal' | 'Brisk';
  stepFree: boolean;
  /** The longest walk they are comfortable with, each way, in minutes, or null for no limit. */
  maxWalk: number | null;
};
/** The shared part of a group plan. */
export type CloudGroup = {
  name: string;
  date: string;
  breakMin: number;
  mode: 'break' | 'destination' | 'run';
  runKm: number;
  friends: CloudFriend[];
};
/** What a phone gets when anything in the group changes. `mine` lists the friend ids this person may change. */
export type Snapshot = CloudGroup & {
  mine: string[];
  inviteCode: string;
  emailOff: string[];
  /** Friend ids someone has claimed ("this is me"): the people using the app. */
  claimed: string[];
  /** Friend id -> the spotVersion that person last said "Got it" to. */
  seen: Record<string, number>;
};
export type JoinMember = { id: string; friendId: string; name: string; claimed: boolean };

type Result<T> = { data: T | null; errors?: { message: string; errorType?: string }[] };
type Row = Record<string, any>;
type ModelApi = {
  create(input: Row): Promise<Result<Row>>;
  update(input: Row): Promise<Result<Row>>;
  delete(input: Row): Promise<Result<Row>>;
  observeQuery(opts: Row): { subscribe(o: { next(v: { items: Row[] }): void; error(e: unknown): void }): { unsubscribe(): void } };
};
type Client = {
  models: Record<'Group' | 'Member' | 'SunCheck', ModelApi> & { PlanRecord: { get(k: Row): Promise<Result<Row>> } };
  queries: Record<'searchPlaces', (args: Row) => Promise<Result<{ label: string; lon: number; lat: number }[]>>>;
  mutations: Record<'joinGroup' | 'claimMember', (args: Row) => Promise<Result<{ groupId: string; name: string; members: JoinMember[] }>>> &
    Record<'replan' | 'runningLate' | 'benchTaken', (args: Row) => Promise<Result<Row>>> &
    Record<'inviteByEmail', (args: Row) => Promise<Result<boolean>>> &
    Record<'checkSun', (args: Row) => Promise<Result<Row>>>;
  subscriptions: Record<'onPlanChanged', (args: Row) => { subscribe(o: { next(v: Row): void; error(e: unknown): void }): { unsubscribe(): void } }>;
};
let client: Client | null = null;
const api = () => (client ??= generateClient() as unknown as Client);

/** Throws the first error, in a form problem() can word. */
function ok<T>(r: Result<T>): T {
  if (r.errors?.length) {
    const e = new Error(r.errors[0].message);
    e.name = r.errors[0].errorType ?? 'Error';
    throw e;
  }
  return r.data as T;
}

/** The signed-in person's id, as the backend's owner fields store it. */
async function myId() {
  const u = await getCurrentUser();
  return `${u.userId}::${u.username}`;
}

/** A code nobody can guess: 20 letters and digits. */
function newCode() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => abc[b % abc.length]).join('');
}

/** The link that opens the app and joins this group. */
export const inviteLink = (groupId: string, code: string) =>
  `${location.origin}${location.pathname}?join=${encodeURIComponent(groupId)}.${code}#setup`;

/** Reads ?join=<groupId>.<code> from the address, and removes it so a reload does not join again. */
export function takeInvite(): { groupId: string; code: string } | null {
  const raw = new URLSearchParams(location.search).get('join');
  if (!raw) return null;
  const url = new URL(location.href);
  url.searchParams.delete('join');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
  const [groupId, code] = raw.split('.');
  return groupId && code ? { groupId, code } : null;
}

const memberInput = (f: CloudFriend) => ({
  friendId: f.id,
  name: f.name,
  place: f.place,
  from: f.from,
  until: f.until,
  pace: f.pace,
  stepFree: f.stepFree,
  maxWalk: f.maxWalk ?? null,
});

/** Shares a group for the first time. `you` is the friend id of the person sharing it. */
export async function shareGroup(g: CloudGroup, you: string): Promise<{ groupId: string; link: string }> {
  const me = await myId();
  const inviteCode = newCode();
  const group = ok(
    await api().models.Group.create({
      name: g.name, date: g.date, breakMin: g.breakMin, mode: g.mode, runKm: g.runKm, inviteCode, memberIds: [me],
    }),
  )!;
  for (const f of g.friends) {
    ok(await api().models.Member.create({ ...memberInput(f), groupId: group.id, claimed: f.id === you, memberIds: [me] }));
  }
  return { groupId: group.id, link: inviteLink(group.id, inviteCode) };
}

/** Joins with the code from an invite link. Returns the names to choose from. */
export async function joinGroup(groupId: string, code: string) {
  return ok(await api().mutations.joinGroup({ groupId, inviteCode: code }))!;
}

/** "This is me". */
export async function claimMember(groupId: string, memberId: string) {
  return ok(await api().mutations.claimMember({ groupId, memberId }))!;
}

/**
 * Calls `on` with the whole group now and after every change anyone makes, usually within a second.
 * Returns a function that stops listening.
 */
export function watchGroup(groupId: string, on: (s: Snapshot) => void, fail: (e: unknown) => void): () => void {
  let group: Row | null = null,
    members: Row[] | null = null,
    me = '';
  // Row ids, so changes can be sent back to the right row.
  rows.clear();
  const emit = () => {
    if (!group || !members || !me) return;
    const sorted = [...members].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    for (const m of sorted) rows.set(m.friendId, m.id);
    // AppSync returns an owner field as the user id alone, though it stores "id::username".
    const isMine = (m: Row) => String(m.owner ?? '').split('::')[0] === me.split('::')[0];
    on({
      name: group.name,
      date: group.date,
      breakMin: group.breakMin,
      mode: group.mode ?? 'break',
      runKm: group.runKm ?? 2,
      inviteCode: group.inviteCode,
      friends: sorted.map((m) => ({
        id: m.friendId, name: m.name, place: m.place, from: m.from, until: m.until, pace: m.pace ?? 'Normal', stepFree: !!m.stepFree,
        maxWalk: m.maxWalk ?? null,
      })),
      mine: sorted.filter(isMine).map((m) => m.friendId),
      emailOff: sorted.filter((m) => isMine(m) && m.emailMe === false).map((m) => m.friendId),
      claimed: sorted.filter((m) => m.claimed).map((m) => m.friendId),
      seen: Object.fromEntries(sorted.filter((m) => m.seenVersion != null).map((m) => [m.friendId, Number(m.seenVersion)])),
    });
  };
  myId().then((id) => ((me = id), emit()), fail);
  const a = api()
    .models.Group.observeQuery({ filter: { id: { eq: groupId } } })
    .subscribe({ next: ({ items }) => ((group = items[0] ?? group), emit()), error: fail });
  const b = api()
    .models.Member.observeQuery({ filter: { groupId: { eq: groupId } } })
    .subscribe({ next: ({ items }) => ((members = items), emit()), error: fail });
  return () => {
    a.unsubscribe();
    b.unsubscribe();
  };
}
/** friend id -> Member row id, for the group being watched. */
const rows = new Map<string, string>();

/** Sends what changed between `before` (the last snapshot) and `now` (this phone's copy). */
export async function pushGroup(groupId: string, before: CloudGroup, now: CloudGroup) {
  const top = ['name', 'date', 'breakMin', 'mode', 'runKm'] as const;
  if (top.some((k) => before[k] !== now[k])) {
    ok(await api().models.Group.update({ id: groupId, ...Object.fromEntries(top.map((k) => [k, now[k]])) }));
  }
  const old = new Map(before.friends.map((f) => [f.id, f]));
  const me = await myId();
  for (const f of now.friends) {
    const was = old.get(f.id);
    if (!was) {
      // Who can read a new row: everyone already in the group, copied from the group itself.
      const g = ok(await (api().models.Group as unknown as { get(k: Row): Promise<Result<Row>> }).get({ id: groupId }));
      ok(await api().models.Member.create({ ...memberInput(f), groupId, claimed: false, memberIds: g?.memberIds ?? [me] }));
    } else if (JSON.stringify(memberInput(was)) !== JSON.stringify(memberInput(f)) && rows.has(f.id)) {
      ok(await api().models.Member.update({ id: rows.get(f.id), ...memberInput(f) }));
    }
  }
  for (const f of before.friends) {
    if (!now.friends.some((x) => x.id === f.id) && rows.has(f.id)) ok(await api().models.Member.delete({ id: rows.get(f.id) }));
  }
}

/** Plan emails ("meeting moved", "time to leave") on or off, for one of your own rows. */
export async function setEmailMe(friendId: string, on: boolean) {
  const id = rows.get(friendId);
  if (id) ok(await api().models.Member.update({ id, emailMe: on }));
}

/** Emails the group's invite link to a friend. The backend builds the link from the group's own code. */
export async function inviteByEmail(groupId: string, email: string) {
  ok(await api().mutations.inviteByEmail({ groupId, email, origin: location.origin }));
}

/* -------------------------------------------------------------- shared plans */
// Plans come from the backend's plan Lambda (../amplify/functions/plan), which runs the same planner
// code as this app. Every member receives each new plan through onPlanChanged.

/** A plan as the plan Lambda saves it (PlanRecord.plan). */
export type SharedPlan = {
  reason: 'replan' | 'late' | 'taken';
  late: { friendId: string; minutes: number } | null;
  /** On "bench taken": the taken bench (app id), who tapped, who was already there, extra metres in all. */
  taken?: { spot: string; by: string | null; atBench: string[]; extraM: number } | null;
  /** Benches found taken that day (shared ids). */
  takenSpots?: string[];
  delays: Record<string, number>;
  /** The app's spot id, or null when no bench fits. */
  spot: string | null;
  plan: { status: 'ok' | 'shortfall'; explanation: string; changed: boolean; meetMin: number | null };
  /** The group's plan version when this was saved, and the version at which the bench last changed. */
  version?: number;
  spotVersion?: number;
};
/** A plan from the backend. `version` orders plans: a phone applies only a newer one than it has. */
export type PlanUpdate = { at: string; version: number; plan: SharedPlan };

/** a.json() fields arrive as JSON text (sometimes twice over) or as an object. */
function json(v: unknown): any {
  while (typeof v === 'string') v = JSON.parse(v);
  return v;
}
const toUpdate = (r: Row | null): PlanUpdate | null => {
  if (!r?.plan) return null;
  const plan = json(r.plan) as SharedPlan;
  return { at: r.updatedAt, version: Number(r.version ?? plan.version ?? 0), plan };
};

/**
 * Sends a request with a new id, and once more with the same id if the connection drops before an
 * answer comes back. The backend applies an id only once, so a retry never counts anything twice.
 */
async function sendOnce(send: (requestId: string) => Promise<Result<Row>>) {
  const requestId = crypto.randomUUID();
  let r: Result<Row>;
  try {
    r = await send(requestId);
  } catch {
    r = await send(requestId);
  }
  return toUpdate(ok(r));
}

/** Ask the planner for the group's plan; everyone receives it. */
export async function replan(groupId: string) {
  return sendOnce((requestId) => api().mutations.replan({ groupId, requestId }));
}

/**
 * One friend is late by `minutes` more. The planner decides whether the bench still works.
 * `expectDelay` is how late this phone shows them now: if another phone changed it first, the
 * backend refuses rather than adding the lateness twice.
 */
export async function runningLate(groupId: string, friendId: string, minutes: number, expectDelay: number) {
  const memberId = rows.get(friendId);
  if (!memberId) throw new Error('That person is not in the shared group yet.');
  return sendOnce((requestId) => api().mutations.runningLate({ groupId, memberId, minutes, requestId, expectDelay }));
}

/**
 * The agreed bench is taken: everyone moves to the free bench with the least extra walking.
 * `expectSpot` is the bench this phone shows (shared id): if the group has moved since, it is refused.
 */
export async function benchTaken(groupId: string, expectSpot: string) {
  return sendOnce((requestId) => api().mutations.benchTaken({ groupId, requestId, expectSpot }));
}

/** The group's latest saved plan, for when a request was refused because the plan had moved on. */
export async function latestPlan(groupId: string) {
  return toUpdate((await api().models.PlanRecord.get({ id: groupId })).data);
}

/** "Got it": this person has seen the bench as of `spotVersion`. Everyone sees the tick. */
export async function acknowledge(friendId: string, spotVersion: number) {
  const id = rows.get(friendId);
  if (id) ok(await api().models.Member.update({ id, seenVersion: spotVersion }));
}

/** Calls `on` with the group's current plan, then with every new one. Returns a function that stops listening. */
export function watchPlan(groupId: string, on: (u: PlanUpdate) => void, fail: (e: unknown) => void): () => void {
  const sub = api()
    .subscriptions.onPlanChanged({ groupId })
    .subscribe({ next: (r) => { const u = toUpdate(r); if (u) on(u); }, error: fail });
  api()
    .models.PlanRecord.get({ id: groupId })
    .then((r) => { const u = toUpdate(r.data); if (u) on(u); }, fail);
  return () => sub.unsubscribe();
}

/* --------------------------------------------------------------- sun checks */

/** A sun check as stored (see amplify/data/resource.ts). `spotId` is the shared bench id. */
export type CloudCheck = {
  id: string;
  spotId: string;
  date: string;
  minute: number;
  saw: 'sun' | 'shade';
  predicted: 'sun' | 'shade';
  edgeAt: number | null;
  source: 'engine' | 'simulation';
  by: string | null;
};
const toCheck = (r: Row): CloudCheck => ({
  id: r.id,
  spotId: r.spotId,
  date: r.date,
  minute: r.minute,
  saw: r.saw,
  predicted: r.predicted,
  edgeAt: r.edgeAt ?? null,
  source: r.source,
  by: r.by ?? null,
});

/** "Is this bench in the sun right now?" The backend sets the time and the prediction. */
export async function checkSun(groupId: string, spotId: string, saw: 'sun' | 'shade') {
  return toCheck(ok(await api().mutations.checkSun({ groupId, spotId, saw }))!);
}

/** Calls `on` with the group's sun checks, now and after every new one. */
export function watchChecks(groupId: string, on: (checks: CloudCheck[]) => void, fail: (e: unknown) => void): () => void {
  const sub = api()
    .models.SunCheck.observeQuery({ filter: { groupId: { eq: groupId } } })
    .subscribe({ next: ({ items }) => on(items.map(toCheck)), error: fail });
  return () => sub.unsubscribe();
}

/* ----------------------------------------------------------- address search */

/** Up to 5 addresses near the parks (Amazon Location, through the backend). */
export async function searchPlaces(text: string) {
  return (ok(await api().queries.searchPlaces({ text })) ?? []).filter(Boolean);
}
