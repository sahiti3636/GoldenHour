/**
 * Golden Hour shared data contract.
 *
 * Persons 1 (engine), 2 (data + planner) and 3 (app + AWS) all read this file.
 * Do not rename fields without telling the other two.
 *
 * Conventions:
 * - Times of day are whole minutes after local midnight. 8:17 am is 497.
 * - Dates are "YYYY-MM-DD" strings.
 * - Coordinates are [lon, lat] in GeoJSON and `lon`, `lat` fields elsewhere.
 * - Every { startMin, endMin } range is half-open: startMin is the first
 *   minute inside the range and endMin is the first minute outside it, so its
 *   length is endMin - startMin.
 */

export type StepFree = "yes" | "no" | "unchecked";
export type Confidence = "checked" | "low";

export interface Spot {
  spotId: string;          // "osm:<nodeId>"
  name: string;            // "Swabhiman Park bench 12"
  park: string;            // "Swabhiman Park" | "Twin park 1" | "Twin park 2"
  lon: number; lat: number;
  kind: "bench";
  seats: number | null;    // from the OSM seats tag, null if untagged
  nearTrees: boolean | null;       // null until checked on site
  confidence: Confidence;          // "low" until checked on site
  openIntervals: { startMin: number; endMin: number }[]; // park opening hours
  nodeId: string;          // graph node this spot is attached to
}

export interface GraphNode { nodeId: string; lon: number; lat: number;
  kind: "junction" | "spot" | "home" | "gate"; label?: string }
export interface GraphEdge { from: string; to: string; lengthM: number;
  stairs: boolean; stepFree: StepFree; wayId: string; name?: string }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; source: string }

export interface SunInterval {       // written by Person 1
  spotId: string; date: string;
  intervals: { startMin: number; endMin: number }[];
  confidence: Confidence;
}

export interface Friend {
  name: string; startNodeId: string;
  departMin: number;       // when they leave home
  delayMin: number;        // extra minutes before leaving, default 0
  deadlineMin: number;     // must be home by this time
  paceMPerMin: number;     // default 55
  stepFree: boolean;       // needs a step-free route
  /**
   * Optional: where the friend is on the way, for replanning mid-walk. With a checkpoint
   * the walk to the bench starts at `nodeId` at `atMin` (plus delayMin); departMin is not
   * used for the arrival. The walk home is still from the bench to startNodeId.
   * Record a checkpoint with delayMin 0: later delays add on top of it.
   */
  checkpoint?: { nodeId: string; atMin: number } | null;
  /** Optional: the longest walk this friend is comfortable with, each way, in minutes. Never exceeded. */
  maxWalkMin?: number | null;
}

export interface PlanRequest {
  groupId: string; date: string; breakMin: number;
  currentSpotId: string | null;
  friends: Friend[];
  /**
   * Optional fair walking. When set, prefer benches where nobody walks more than this many
   * minutes further in total (there and back) than at their own nearest bench that fits.
   * Off when absent, so the ranking is exactly as described in planner/plan.ts.
   */
  fairMarginMin?: number | null;
}

export interface FriendPlan {
  name: string; arriveMin: number; walkBackMin: number; leaveByMin: number;
  routeTo: string[]; routeBack: string[];   // node ids, in walking order
}

export interface Plan {
  status: "ok" | "shortfall";
  spotId: string | null;
  meetMin: number | null;        // when the break can start
  leaveByMin: number | null;     // latest moment the group can stay
  spareMin: number | null;
  bestBreakMin: number | null;   // on shortfall: longest break achievable
  limit: { kind: "deadline" | "shade" | "closing"; friend?: string } | null;
  lowConfidence: boolean;        // true if the chosen spot is not "checked"
  changed: boolean;              // spot differs from request.currentSpotId
  explanation: string;
  friends: FriendPlan[];
  /** Set when fair walking chose this bench over one that starts sooner: why, in one sentence. */
  fairNote?: string | null;
}
