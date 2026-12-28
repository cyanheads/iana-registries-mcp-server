/**
 * @fileoverview Walk Datatracker obsolescence edges against RFC Editor observations.
 * @module services/ietf/rfc-successors
 */

/** Target RFC → all RFCs that obsolete it, with canonical "RFC N" labels. */
export type SuccessorGraph = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * A path back to an active ancestor is a cycle. Reaching a finished branch again
 * is ordinary convergence. Walk iteratively so depth doesn't depend on stack size.
 */
function terminals(root: string, graph: SuccessorGraph, inconsistent: ReadonlySet<string>) {
  const active = new Set<string>();
  const finished = new Set<string>();
  const leaves = new Set<string>();
  const stack = [{ id: root, exit: false }];
  for (let step = stack.pop(); step; step = stack.pop()) {
    const { id, exit } = step;
    if (exit) {
      active.delete(id);
      finished.add(id);
      continue;
    }
    if (finished.has(id)) continue;
    if (active.has(id) || inconsistent.has(id)) return;
    const children = graph.get(id);
    if (!children) {
      leaves.add(id);
      continue;
    }
    active.add(id);
    stack.push({ id, exit: true });
    for (const child of children) stack.push({ id: child, exit: false });
  }
  return [...leaves].sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
}

/** Omit every root whose reachable edges contradict any RFC Editor result in this call. */
export function currentSuccessors(
  graph: SuccessorGraph,
  direct: ReadonlyMap<string, readonly string[]>,
) {
  const inconsistent = new Set<string>();
  for (const [id, edges] of direct) {
    const next = graph.get(id);
    if (
      (next?.size ?? 0) !== edges.length ||
      new Set(edges).size !== edges.length ||
      edges.some((edge) => !next?.has(edge))
    )
      inconsistent.add(id);
  }
  const result = new Map<string, string[]>();
  for (const [id, edges] of direct) {
    if (!edges.length) continue;
    const successors = terminals(id, graph, inconsistent);
    if (successors) result.set(id, successors);
  }
  return result;
}
