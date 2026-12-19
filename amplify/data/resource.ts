import { a, defineData, type ClientSchema } from '@aws-amplify/backend';
import { joinGroup } from '../functions/join-group/resource';
import { planFunction } from '../functions/plan/resource';
import { placeSearch } from '../functions/place-search/resource';
import { notify } from '../functions/notify/resource';

/**
 * Golden Hour's shared data. Every record carries `memberIds`: the sign-in ids of the group's members,
 * and only they can read it. Nobody can add themselves to `memberIds`: joining goes through the
 * joinGroup Lambda, which checks the group's invite code. The same Lambda copies a new member's id
 * onto the group's other records.
 */

// Only the Lambda changes who is in a group. Members can read the list; the creator sets it once.
const membersField = () =>
  a
    .string()
    .array()
    .authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['create', 'read'])]);

// Who owns a row. Nobody can hand it over except the Lambda (claimMember). Members can read it,
// so the app knows whose details each person may change. It holds a sign-in id, not a name or email.
const ownerField = () =>
  a.string().authorization((allow) => [allow.owner().to(['read']), allow.ownersDefinedIn('memberIds').to(['read'])]);

const schema = a.schema({
  Group: a
    .model({
      name: a.string().required(),
      date: a.date().required(), // "YYYY-MM-DD"
      breakMin: a.integer().required(),
      mode: a.enum(['break', 'destination', 'run']),
      runKm: a.float(),
      /** The agreed bench, "osm:<nodeId>", or null before a plan is agreed. */
      currentSpotId: a.string(),
      /** Benches found taken (shared ids), on the day `takenDate`. Plans leave them out that day. */
      takenSpotIds: a.string().array(),
      takenDate: a.date(),
      /** Secret part of the invite link. Only members can read it. */
      inviteCode: a.string().required(),
      /**
       * Plan versions, written only by the plan Lambda (members can read them). planVersion goes up by one
       * with every saved plan, so a plan is saved only if nobody saved one in between; spotVersion is the
       * version at which the agreed bench last changed, for "who has seen it". recentRequests holds the last
       * request ids, so a repeated request is not applied twice.
       */
      // Members can only read these; the plan Lambda writes DynamoDB directly.
      planVersion: a.integer().authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['read'])]),
      spotVersion: a.integer().authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['read'])]),
      recentRequests: a.string().array().authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['read'])]),
      memberIds: membersField(),
    })
    .authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['create', 'read', 'update'])]),

  Member: a
    .model({
      groupId: a.id().required(),
      /** The app's id for this friend, such as "asha". */
      friendId: a.string().required(),
      name: a.string().required(),
      /** Start point: one of the app's places, or "lon,lat" from an address search. */
      place: a.string().required(),
      from: a.integer().required(), // minutes after midnight
      until: a.integer().required(),
      pace: a.enum(['Leisure', 'Normal', 'Brisk']),
      stepFree: a.boolean().required(),
      delayMin: a.integer().default(0),
      /** True once a signed-in person has said "this is me". */
      claimed: a.boolean().default(false),
      /** Plan emails ("meeting moved", "time to leave") for the person who claimed this row. On unless turned off. */
      emailMe: a.boolean(),
      /** The longest walk this friend is comfortable with, each way, in minutes. None: no limit. */
      maxWalk: a.integer(),
      /** The group's spotVersion this person last said "Got it" to (who has seen the new bench). */
      seenVersion: a.integer(),
      owner: ownerField(),
      memberIds: membersField(),
    })
    .secondaryIndexes((index) => [index('groupId').name('byGroup')])
    .authorization((allow) => [allow.owner(), allow.ownersDefinedIn('memberIds').to(['read'])]),

  /** The group's latest plan from the planner (one per group, id = group id). Written only by the plan Lambda. */
  PlanRecord: a
    .model({
      groupId: a.id().required(),
      plan: a.json().required(),
      /** The group's planVersion when this plan was saved. Phones apply only plans newer than the one they have. */
      version: a.integer(),
      memberIds: membersField(),
    })
    .secondaryIndexes((index) => [index('groupId').name('byGroup')])
    .authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['read'])]),

  ShadeReport: a
    .model({
      groupId: a.id().required(),
      spotId: a.string().required(),
      date: a.date().required(),
      minute: a.integer().required(),
      owner: ownerField(),
      memberIds: membersField(),
    })
    .secondaryIndexes((index) => [index('groupId').name('byGroup')])
    .authorization((allow) => [allow.owner().to(['create', 'read', 'delete']), allow.ownersDefinedIn('memberIds').to(['read'])]),

  /**
   * A sun check: someone at a bench said whether it was in the sun, next to what was predicted for
   * that minute. Written only by the plan Lambda (checkSun), which sets the time and the prediction;
   * members can read their group's checks.
   */
  SunCheck: a
    .model({
      groupId: a.id().required(),
      /** The shared bench id, "osm:<nodeId>". */
      spotId: a.string().required(),
      date: a.date().required(),
      minute: a.integer().required(),
      saw: a.enum(['sun', 'shade']),
      predicted: a.enum(['sun', 'shade']),
      /** The nearest predicted change between sun and shade that day, minutes after midnight. */
      edgeAt: a.integer(),
      /** "engine" (Person 1's sun times) or "simulation" (the app's estimate). */
      source: a.string(),
      /** The friend id of whoever checked. */
      by: a.string(),
      memberIds: membersField(),
    })
    .secondaryIndexes((index) => [index('groupId').name('byGroup')])
    .authorization((allow) => [allow.ownersDefinedIn('memberIds').to(['read'])]),

  /** One row of the "Which one are you?" list shown after joining. */
  JoinMember: a.customType({
    id: a.id().required(),
    friendId: a.string().required(),
    name: a.string().required(),
    claimed: a.boolean().required(),
  }),
  JoinResult: a.customType({
    groupId: a.id().required(),
    name: a.string().required(),
    members: a.ref('JoinMember').array().required(),
  }),

  /** Join with the code from the invite link. */
  joinGroup: a
    .mutation()
    .arguments({ groupId: a.id().required(), inviteCode: a.string().required() })
    .returns(a.ref('JoinResult'))
    .handler(a.handler.function(joinGroup))
    .authorization((allow) => [allow.authenticated()]),

  /** "This is me": a member takes over one friend's row in the group. */
  claimMember: a
    .mutation()
    .arguments({ groupId: a.id().required(), memberId: a.id().required() })
    .returns(a.ref('JoinResult'))
    .handler(a.handler.function(joinGroup))
    .authorization((allow) => [allow.authenticated()]),

  /** Ask the planner for the group's plan. It keeps the agreed bench while the break still fits. */
  replan: a
    .mutation()
    .arguments({ groupId: a.id().required(), requestId: a.string() })
    .returns(a.ref('PlanRecord'))
    .handler(a.handler.function(planFunction))
    .authorization((allow) => [allow.authenticated()]),

  /** "Running late": one member leaves `minutes` later; the planner decides whether the bench still works. */
  runningLate: a
    .mutation()
    // requestId: the same id again is not applied twice. expectDelay: how late this person was on the phone
    // that sent it; if someone else changed it since, the request is refused rather than added twice.
    .arguments({ groupId: a.id().required(), memberId: a.id().required(), minutes: a.integer().required(), requestId: a.string(), expectDelay: a.integer() })
    .returns(a.ref('PlanRecord'))
    .handler(a.handler.function(planFunction))
    .authorization((allow) => [allow.authenticated()]),

  /** "Bench taken": the agreed bench is occupied. The planner moves everyone to the free bench with the least extra walking. */
  benchTaken: a
    .mutation()
    // expectSpot: the bench the phone showed as agreed (shared id). If the group has moved since, it is refused.
    .arguments({ groupId: a.id().required(), requestId: a.string(), expectSpot: a.string() })
    .returns(a.ref('PlanRecord'))
    .handler(a.handler.function(planFunction))
    .authorization((allow) => [allow.authenticated()]),

  /**
   * "Is this bench in the sun right now?" Saved with the prediction for this minute. A shade answer
   * hides that bench's sun for a while in the group's plans that day (the app then asks for a replan).
   */
  checkSun: a
    .mutation()
    .arguments({ groupId: a.id().required(), spotId: a.string().required(), saw: a.string().required() })
    .returns(a.ref('SunCheck'))
    .handler(a.handler.function(planFunction))
    .authorization((allow) => [allow.authenticated()]),

  /** An address from searchPlaces. */
  PlaceResult: a.customType({ label: a.string().required(), lon: a.float().required(), lat: a.float().required() }),

  /** Address search near the parks (Amazon Location). Signed-in users only. */
  searchPlaces: a
    .query()
    .arguments({ text: a.string().required() })
    .returns(a.ref('PlaceResult').array())
    .handler(a.handler.function(placeSearch))
    .authorization((allow) => [allow.authenticated()]),

  /** Email the group's invite link to a friend. `origin` is the app's address, such as https://main.….amplifyapp.com. */
  inviteByEmail: a
    .mutation()
    .arguments({ groupId: a.id().required(), email: a.string().required(), origin: a.string().required() })
    .returns(a.boolean())
    .handler(a.handler.function(notify))
    .authorization((allow) => [allow.authenticated()]),

  /** Every new plan for one group. Only its members can subscribe (checked against the Group). */
  onPlanChanged: a
    .subscription()
    .for([a.ref('replan'), a.ref('runningLate'), a.ref('benchTaken')])
    .arguments({ groupId: a.id().required() })
    .handler(a.handler.custom({ dataSource: a.ref('Group'), entry: './onPlanChanged.js' }))
    .authorization((allow) => [allow.authenticated()]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: { defaultAuthorizationMode: 'userPool' },
});
