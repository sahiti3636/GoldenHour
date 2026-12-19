# GoldenHour backend (AWS)

The backend behind group plans: sign-in, shared groups that update live, the team planner in Lambda, nightly sun times, address search and emails. It is defined in this folder with AWS Amplify Gen 2 and deployed by Amplify Hosting on every push. Region: **ap-south-1 (Mumbai)** only.

The app works without it. A build with no `amplify_outputs.json` has no sign-in button and plans on the phone, as before.

## What runs where

```
 phone (app/)                                     AWS, ap-south-1
 ───────────                                      ───────────────
 sign in ─────────────────────────────────────►  Cognito user pool (email code or password)
 group, friends, "this is me" ─── GraphQL ────►  AppSync ──► DynamoDB: Group, Member, PlanRecord, ShadeReport, SunCheck
 live updates ◄────────────── subscriptions ───  AppSync
 joinGroup / claimMember ─────────────────────►  Lambda join-group   (checks the invite code)
 replan / runningLate / benchTaken / checkSun ►  Lambda plan ──► planner/plan.ts, planner/delay.ts
                                                     │  reads graph, benches, sun times from S3
                                                     ▼
                                                 PlanRecord ──stream──► Lambda notify ──► SES "meeting moved"
                                                                               │
                                                                               └► EventBridge Scheduler (one-time)
                                                                                     └► Lambda leave-reminder ──► SES "time to leave"
 inviteByEmail ───────────────────────────────►  Lambda notify ──► SES invite
 searchPlaces ────────────────────────────────►  Lambda place-search ──► Amazon Location (Places)
                                                 EventBridge Scheduler, 00:30 IST daily
                                                     └► Lambda sun-nightly ──► S3 nightly/sunIntervals.json
 CloudWatch dashboard "GoldenHour-<branch>": errors, timings, emails, sign-ins, scheduled runs, sun checks
```

| Part | Where | What it does |
|---|---|---|
| Sign-in | [auth/resource.ts](auth/resource.ts), [backend.ts](backend.ts) | Email and an emailed code, or email and password (at least 8 characters). Codes come from SES. |
| Data | [data/resource.ts](data/resource.ts) | The five tables and the GraphQL operations. Every record carries `memberIds`; only members can read it. A sixth, small table (`InviteQuota`, in [backend.ts](backend.ts)) counts each person's invites per day; only notify uses it, and rows delete themselves after two days. |
| join-group | [functions/join-group/](functions/join-group/) | Joins with the invite code (constant-time check, at most 12 members) and "this is me". |
| plan | [functions/plan/](functions/plan/) | `replan`, `runningLate` and `benchTaken`. Calls the team planner unchanged through `app/src/model.ts`, with each friend's comfortable walk and fair walking, saves the PlanRecord safely when several phones act at once ([commit.ts](functions/plan/commit.ts), below), and every member receives it. `benchTaken` moves the group to the free bench with the least extra walking and leaves the taken bench out for the rest of that day (`Group.takenSpotIds`). `checkSun` stores a sun check with the server's time and the prediction for that minute (`SunCheck`, readable by the group's members); shade answers count in the group's plans that day. |
| Data files | [storage/resource.ts](storage/resource.ts) | S3 bucket. `data/` is uploaded from the repo on each deploy; `nightly/` is written by sun-nightly. |
| sun-nightly | [functions/sun-nightly/](functions/sun-nightly/) | Runs Person 1's shadow engine for the next 7 days, every night at 00:30 IST. |
| place-search | [functions/place-search/](functions/place-search/) | Address search within 1.5 km of the parks. The app joins the chosen point to the walking graph if it is within 300 m of a mapped street. |
| notify | [functions/notify/](functions/notify/) | Invites by email (20 per group and 20 per person each day), "meeting moved" emails, and setting each member's "time to leave" reminder. |
| leave-reminder | [functions/leave-reminder/](functions/leave-reminder/) | Sends one reminder, only if the latest plan still says to leave at that minute. |
| Dashboard | [monitoring.ts](monitoring.ts) | One CloudWatch dashboard per deployment. |

## Deploying

Amplify Hosting app `d3eszmxcprmrkb`. Branches:

- `dev` → https://dev.d3eszmxcprmrkb.amplifyapp.com: every change goes here first.
- `main` → https://main.d3eszmxcprmrkb.amplifyapp.com: merge `dev` into `main` only after the `dev` deployment passes and the checks below are done.

[`../amplify.yml`](../amplify.yml) uses Node 22, runs `npx ampx pipeline-deploy`, then builds the website with the generated `amplify_outputs.json`. A deployment takes about 15 minutes.

**Branch setting.** `GOLDENHOUR_SENDER` (Amplify console → Hosting → Environment variables, per branch) is the SES-verified address emails come from. Without it nothing is emailed: sign-in is by password only and invites are copied by hand. It is set on `dev` and `main`. It is not in the repo.

**Personal sandbox**, for testing a change before `dev`:

```
export AWS_REGION=ap-south-1 GOLDENHOUR_SENDER=<verified address>
npx ampx sandbox --once           # from the repo root, Node 22; writes ../amplify_outputs.json
cd app && npm start               # the local app now uses the sandbox
```

Delete a sandbox you no longer need with `npx ampx sandbox delete`.

## Checks before every push

From the repository root:

```
npm test && npm run typecheck                      # planner: 59 tests
npm run typecheck:backend && npm run test:backend  # this folder: plan, several phones at once, nightly and email logic, offline
cd app && npm test && npm run build                # app: 35 tests; build without a backend has no sign-in
npm run test:install                               # in app/, after the build: installable, works offline
cd engine && npm run engine:test                   # only if the engine changed
```

End to end, against a sandbox (three test users, passwords from the environment, never printed):

```
GH_A_EMAIL=… GH_A_PASS=… GH_B_EMAIL=… GH_B_PASS=… GH_C_EMAIL=… GH_C_PASS=… \
  node app/tools/cloud-test.mjs amplify_outputs.json
```

It checks 43 things: a stranger cannot read, join or plan for a group (or mark its bench taken, or read or add its sun checks), and a row a stranger saves naming the group is ignored; a member sees another's change within a second; the planner's answers; "bench taken" moves every phone and keeps the bench out of later plans; a sun check is saved with its prediction and seen by the group; a repeated request is applied once, two people late at the same moment both count, and outdated requests are refused; "Got it" works only on your own row and others see it; invite refusals; and address search. Add `GH_INVITE_TO=<a verified inbox you own>` to send one real invite.

Lock files are made with npm 10. The app's lock passes `npm@10 ci --dry-run`. The root uses `npm install` in `amplify.yml`, because `@aws-amplify/backend` pins clashing OpenTelemetry versions that `npm ci` refuses.

## Several phones at once

Friends act on their own phones, sometimes at the same moment, sometimes on a plan that has just changed, sometimes with a weak signal. The plan Lambda handles this in [functions/plan/commit.ts](functions/plan/commit.ts):

- **One step per plan.** The group, the members' delays and the new PlanRecord are saved in one DynamoDB transaction, and only if the group's `planVersion` is still the one that was read. If another phone saved in between, the Lambda reads the group again and works the plan out again. When two people report late at the same moment, both delays end up in the plan instead of one overwriting the other.
- **Each request at most once.** The app sends a `requestId` with `replan`, `runningLate` and `benchTaken`, and sends it once more if the connection drops before the answer. The last 20 ids are kept on the group (`recentRequests`). A repeated id returns the saved plan and applies nothing twice.
- **No acting on an outdated plan.** `runningLate` carries `expectDelay`, how late that person was on the sending phone, and `benchTaken` carries `expectSpot`, the bench it showed. If the group has moved on, the request is refused with a plain sentence, and the app shows the latest plan. This stops two phones reporting the same person late from adding the lateness twice.
- **Plans in order.** Every plan carries its `version` and `spotVersion` (the version at which the bench last changed). Phones ignore a plan older than the one they have, because subscriptions do not promise order.
- **Current reads.** Member rows are listed through the `byGroup` index, which can lag a moment, then read again one by one with a strongly consistent read before each plan.

`planVersion`, `spotVersion` and `recentRequests` are written only by the plan Lambda: members can read them but not change them.

## Who has seen the bench

When the agreed bench changes, each person using the app can tap **Got it**. This saves the bench's `spotVersion` as their `seenVersion` on their own Member row. Everyone's plan screen then shows Seen, Not yet, or Not on the app (friends nobody has claimed). Only the owner of a row can change it, so nobody can tick for someone else.

Each friend's comfortable walk (`maxWalk`, minutes each way) is also stored on their Member row and reaches the planner, so shared plans respect it like plans on one phone.

## Security

- No guest access and no public models. Every operation needs a signed-in user.
- A group's records are readable only by its members (`memberIds`). Nobody can add themselves to `memberIds`: joining goes through join-group, which checks the invite code.
- Each person can change only their own row. AppSync returns a row's `owner` as the user id; it is stored as `id::username`.
- Anyone signed in can save a Member row that names any group, but it is ignored: the Lambdas count only rows whose `owner` is one of the group's members. Such a row never reaches a plan, an email, a reminder or the "Which one are you?" list, and new members are not given access to it.
- The subscription `onPlanChanged` checks membership against the Group when someone subscribes.
- Each Lambda has its own least-privilege role: only the tables, actions, S3 keys, SES sender and schedule group it uses.
- Logs hold no names or email addresses. Errors are logged by type only, because some planner messages contain a friend's name. Refusal messages hold no names either: AWS writes every error a function ends with, message included, to CloudWatch. Addresses are read from Cognito only when an email is sent.
- Invites go only to real-looking addresses (never `example.com` and the like), and the link always points to this app's own site, built from the group's own code. Each group can send 20 a day, and each person 20 a day across all their groups, so making many groups does not raise the limit.
- While SES is in its sandbox (the default for a new account), it sends only to verified addresses.

## Cost

All serverless and pay per use: no servers, databases, NAT gateway or provisioned capacity. At demo scale it stays within the free tiers or a few rupees a month:

- Cognito Essentials: free up to 10,000 monthly users.
- AppSync, DynamoDB (on demand), Lambda, S3, EventBridge Scheduler: free-tier or fractions of a cent at this volume.
- SES: about $0.10 per 1,000 emails.
- Amazon Location: a small charge per address search; see the Amazon Location pricing page.
- CloudWatch: 3 dashboards free per account (sandbox, `dev`, `main`); each one more is $3 a month.

No Lambda starts itself: notify reads the PlanRecord stream but never writes PlanRecord. If one plan's work fails, only that plan (and those after it) is tried again, at most twice, and its reminders are set before its emails go out, so nobody gets the same "meeting moved" email twice.

## Watching it

Open CloudWatch → Dashboards → **GoldenHour-main** (or `-dev`) in ap-south-1. It shows:

- **Lambda errors**: should be 0. "Latest Lambda errors" below lists the newest. Refusals such as "You are not in this group" are expected.
- **Emails**: sends, deliveries, bounces and complaints for the whole account. AWS may pause sending if bounces pass about 5% or complaints about 0.1%.
- **Sign-ins, app requests, scheduled runs**: the nightly run should appear once a day.
- **Sun checks**: how many checks matched the prediction, didn't, or were too close to call, overall and by where the prediction came from. These are counts read from the plan Lambda's logs (Logs Insights, a fraction of a cent per view), with no names or benches.

## Things only a person can do

- Sign in to AWS (`aws sso login`), approve MFA, and authorise GitHub for Amplify.
- Verify a new sender address: AWS emails it a link (SES → Identities).
- Delete any AWS resource, app or user data.
- Change IAM Identity Center or billing.

## Done so far

| Step | What | Commit |
|---|---|---|
| 0 | One backend at the repo root; sign-in only; simple password rule | 653c98d |
| 1 | Shared groups, invite links, live updates | f182a09 |
| 2 | Plan Lambda: `replan`, `runningLate`, live to every member | 36fa7a6 |
| 3 | Data files in S3, read by the plan Lambda | 92f6881 |
| 4 | Nightly sun times (EventBridge Scheduler + Lambda) | cde30c7 |
| 5 | Address search (Amazon Location), joined to the walking graph | 80e7eaa |
| 6 | SES: emailed sign-in codes, invites, "meeting moved", "time to leave" | 734384c |
| 7 | CloudWatch dashboard | e158926 |
| 8 | Backend docs: how it works, deploying, checks, security, cost, dashboard | 54a3971 |
| | Review fixes: rows from outside a group ignored, no names in logs, safer emails | b1a2fac |
| | Bench taken: one tap moves everyone to the free bench with the least extra walking | 5ed9a93 |
| | Sun checks: predictions compared with what people see at the bench | 57cd8da |
| | Comfortable walks and fair walking; who has seen the bench; safe updates when several phones act at once | 4b43d24 |
| | Installable app (home-screen icon, works offline) | f3cb76a |
| | No names in refusal messages | e52117a |
