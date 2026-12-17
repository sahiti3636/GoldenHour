/**
 * Walking routes on the Golden Hour graph.
 *
 * Pure functions: no file reads, no clock, no randomness, no dependencies.
 *
 * - Shortest routes by edge length (Dijkstra with a binary heap).
 * - minutes = Math.ceil(metres / paceMPerMin): always rounded up.
 * - With stepFree = true, only edges marked "yes" are used. "no" and
 *   "unchecked" are both skipped: an unverified path is never offered to
 *   someone who needs a step-free route.
 * - The graph is undirected, so the walk back is the same route reversed.
 * - Ties are broken by node id, so the same input always gives the same route.
 */
import type { Graph, GraphNode, StepFree } from "../contract/types.js";

interface Arc { to: string; lengthM: number; stepFree: StepFree }

export interface GraphIndex {
  nodes: Map<string, GraphNode>;
  /** Arcs out of each node, both directions of every edge, in edge order. */
  adj: Map<string, Arc[]>;
}

export interface Reach { minutes: number; metres: number; prev: string | null }

/** Builds the adjacency once. Throws if an edge names a node that is not in the graph. */
export function buildIndex(graph: Graph): GraphIndex {
  const nodes = new Map<string, GraphNode>();
  const adj = new Map<string, Arc[]>();
  for (const n of graph.nodes) {
    if (nodes.has(n.nodeId)) throw new Error(`Graph has two nodes with id "${n.nodeId}"`);
    nodes.set(n.nodeId, n);
    adj.set(n.nodeId, []);
  }
  for (const e of graph.edges) {
    const a = adj.get(e.from);
    const b = adj.get(e.to);
    if (!a || !b) throw new Error(`Graph edge ${e.from} -> ${e.to} (way ${e.wayId}) names a node that is not in the graph`);
    if (!(e.lengthM >= 0)) throw new Error(`Graph edge ${e.from} -> ${e.to} has a bad length ${e.lengthM}`);
    a.push({ to: e.to, lengthM: e.lengthM, stepFree: e.stepFree });
    b.push({ to: e.from, lengthM: e.lengthM, stepFree: e.stepFree });
  }
  return { nodes, adj };
}

/** Edge lengths are stored to 0.1 m. Summing them in floating point drifts
 *  (0.1 + 0.2), and the drift must not push Math.ceil up a whole minute. */
const roundMetres = (m: number) => Math.round(m * 10) / 10;

export function minutesFor(metres: number, paceMPerMin: number): number {
  return Math.ceil(roundMetres(metres) / paceMPerMin);
}

function checkPace(paceMPerMin: number) {
  if (!(paceMPerMin > 0) || !Number.isFinite(paceMPerMin)) {
    throw new Error(`Walking pace must be a positive number of metres per minute, got ${paceMPerMin}`);
  }
}

/** Min-heap of [distance, nodeId], ordered by distance then node id. */
class Heap {
  private items: [number, string][] = [];
  get size() { return this.items.length; }
  private static less(a: [number, string], b: [number, string]) {
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  }
  push(x: [number, string]) {
    const h = this.items;
    h.push(x);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!Heap.less(h[i], h[p])) break;
      [h[i], h[p]] = [h[p], h[i]];
      i = p;
    }
  }
  pop(): [number, string] {
    const h = this.items;
    const top = h[0];
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < h.length && Heap.less(h[l], h[s])) s = l;
        if (r < h.length && Heap.less(h[r], h[s])) s = r;
        if (s === i) break;
        [h[i], h[s]] = [h[s], h[i]];
        i = s;
      }
    }
    return top;
  }
}

/**
 * Single source to every reachable node. Nodes that cannot be reached
 * (with the step-free rule applied) are absent from the map.
 */
export function travelFrom(ix: GraphIndex, from: string, paceMPerMin: number, stepFree: boolean): Map<string, Reach> {
  if (!ix.nodes.has(from)) throw new Error(`Start node "${from}" is not in the graph`);
  checkPace(paceMPerMin);
  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, string | null>([[from, null]]);
  const done = new Set<string>();
  const heap = new Heap();
  heap.push([0, from]);
  while (heap.size > 0) {
    const [d, u] = heap.pop();
    if (done.has(u)) continue;
    done.add(u);
    for (const arc of ix.adj.get(u)!) {
      if (stepFree && arc.stepFree !== "yes") continue;
      if (done.has(arc.to)) continue;
      const nd = d + arc.lengthM;
      const old = dist.get(arc.to);
      // Equal length: keep the route through the smaller predecessor id, so ties do not depend on edge order.
      if (old === undefined || nd < old || (nd === old && u < prev.get(arc.to)!)) {
        dist.set(arc.to, nd);
        prev.set(arc.to, u);
        heap.push([nd, arc.to]);
      }
    }
  }
  const out = new Map<string, Reach>();
  for (const id of done) {
    const metres = roundMetres(dist.get(id)!);
    out.set(id, { metres, minutes: minutesFor(metres, paceMPerMin), prev: prev.get(id)! });
  }
  return out;
}

/** Node ids from the source of `reach` to `to`, in walking order. Null if `to` was not reached. */
export function pathTo(reach: Map<string, Reach>, to: string): string[] | null {
  if (!reach.has(to)) return null;
  const nodes: string[] = [];
  for (let v: string | null = to; v !== null; v = reach.get(v)!.prev) nodes.push(v);
  return nodes.reverse();
}

/** One route from `from` to `to`, or null when no allowed route exists. */
export function travel(ix: GraphIndex, from: string, to: string, paceMPerMin: number, stepFree: boolean):
  { minutes: number; metres: number; nodes: string[] } | null {
  if (!ix.nodes.has(to)) throw new Error(`Destination node "${to}" is not in the graph`);
  const reach = travelFrom(ix, from, paceMPerMin, stepFree);
  const r = reach.get(to);
  if (!r) return null;
  return { minutes: r.minutes, metres: r.metres, nodes: pathTo(reach, to)! };
}
