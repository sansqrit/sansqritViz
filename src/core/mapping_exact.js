/**
 * src/core/mapping_exact.js — the optimal mapping for a small circuit, with a certificate.
 *
 * Routing a circuit onto a coupling graph by inserting SWAPs is NP-hard, and the
 * heuristic router in transpiler.js is a heuristic: it finds *a* routing, not the
 * shortest one. For a small instance the optimum is within reach, and knowing it
 * is worth having — it is the yardstick the heuristic is measured against.
 *
 * `mapExact` searches the space of (placement, how far through the circuit) states
 * by iterative deepening with an admissible lower bound, so the first solution it
 * finds at a depth is optimal for that depth, and finishing the search at depth d
 * without a solution proves no routing with d swaps exists. Every answer carries a
 * `certificate`:
 *
 *   • "optimal"  — the search finished and this is the fewest SWAPs possible;
 *   • "none"     — proved there is no routing at all (a disconnected device);
 *   • "timeout"  — the budget ran out; the best routing found so far is returned,
 *                  and it is NOT claimed to be optimal;
 *   • "too-big"  — the instance is outside the bounds this is honest about, and
 *                  nothing was searched at all.
 *
 * The bounds are deliberately small (by default 7 qubits and 40 two-qubit gates):
 * an exact router that silently degrades into a slow heuristic is worse than one
 * that says "this is too big for me, use the heuristic".
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { distanceMatrix, getDevice, validateTarget, DeviceError } from './devices.js';

export class ExactMappingError extends Error {
  constructor(message) { super(message); this.name = 'ExactMappingError'; }
}

export const BOUNDS = { qubits: 7, twoQubitGates: 40, states: 2_000_000 };

/** The two-qubit gates of a circuit, as pairs of logical qubits, in order. */
export function interactionList(circuit) {
  const c = Circuit.from(circuit);
  const pairs = [];
  c.ops.forEach((op, at) => {
    // A barrier or a delay touches many wires but makes no pair meet, so it routes nothing.
    if (op.gate === 'barrier' || op.gate === 'delay') return;
    const qubits = [...(op.qubits || []), ...(op.controls || [])];
    if (qubits.length === 2) pairs.push({ at, a: qubits[0], b: qubits[1], gate: op.gate });
    else if (qubits.length > 2) throw new ExactMappingError(`Operation ${at} ("${op.gate}") acts on ${qubits.length} qubits; decompose it to one- and two-qubit gates before mapping.`);
  });
  return pairs;
}

const key = (placement, index) => `${placement.join(',')}|${index}`;

/**
 * Find the fewest SWAPs that route `circuit` onto `target`.
 *
 * @param {object} circuit
 * @param {object|string} target
 * @param {{maxSwaps?: number, states?: number, initialLayout?: number[]}} [opts]
 */
export function mapExact(circuit, target, opts = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  const dev = typeof target === 'string' ? getDevice(target) : target;
  const sound = validateTarget(dev);
  if (!sound.valid) throw new ExactMappingError(`This target is not usable: ${sound.errors.join('; ')}`);
  const physical = dev.qubits;
  const pairs = interactionList(c);
  const bounds = { ...BOUNDS, ...(opts.bounds || {}) };

  if (c.qubits > bounds.qubits || physical > bounds.qubits + 3) {
    return tooBig(`this searches up to ${bounds.qubits} logical qubits on up to ${bounds.qubits + 3} physical ones; this instance is ${c.qubits} on ${physical}`);
  }
  if (pairs.length > bounds.twoQubitGates) {
    return tooBig(`this searches up to ${bounds.twoQubitGates} two-qubit gates and this circuit has ${pairs.length}`);
  }
  if (c.qubits > physical) throw new ExactMappingError(`The circuit needs ${c.qubits} qubits and the target has ${physical}.`);

  const dist = distanceMatrix(dev);
  const edges = dev.edges.map(([a, b]) => [a, b]);
  const reachable = edges.length > 0;
  if (pairs.length && !reachable) {
    return { certificate: 'none', why: 'this target has no two-qubit couplers at all, so no routing exists', swaps: null, searched: 0 };
  }
  // if any pair of physical qubits is unreachable, a placement may be impossible: the search will say so

  /** Lower bound on the swaps still needed: every remaining gate at distance d needs at least d-1 swaps,
   *  and swaps help at most one gate at a time at the front, so the max over remaining gates is admissible. */
  const lowerBound = (placement, from) => {
    let worst = 0;
    for (let i = from; i < pairs.length; i++) {
      const d = dist[placement[pairs[i].a]][placement[pairs[i].b]];
      if (!Number.isFinite(d)) return Infinity;
      if (d - 1 > worst) worst = d - 1;
    }
    return worst;
  };

  const advance = (placement, from) => {
    let i = from;
    while (i < pairs.length && dist[placement[pairs[i].a]][placement[pairs[i].b]] === 1) i++;
    return i;
  };

  // The optimum is over the initial placement as well as the swaps: a mapper that fixes the
  // placement and then calls its swap count optimal is answering a different question. All
  // injective placements are searched when there are few enough of them; otherwise the caller's
  // layout is held fixed and the certificate says so.
  const totalPlacements = countInjections(c.qubits, physical);
  const budget = opts.placementBudget ?? 50_000;
  const fixedLayout = opts.initialLayout ? opts.initialLayout.slice() : null;
  const searchAllPlacements = !fixedLayout && totalPlacements <= budget;
  const placements = fixedLayout ? [fixedLayout]
    : searchAllPlacements ? [...injections(c.qubits, physical)]
      : [Array.from({ length: c.qubits }, (_, q) => q)];
  const scope = searchAllPlacements ? 'optimal' : 'optimal-for-layout';
  const scopeWhy = searchAllPlacements
    ? `every one of the ${totalPlacements} initial placements was searched`
    : fixedLayout
      ? 'the initial layout was fixed by the caller, so this is the fewest swaps for that layout, not over all layouts'
      : `there are ${totalPlacements} initial placements, more than the budget of ${budget}, so the identity layout was held fixed: this is the fewest swaps for that layout, not over all layouts`;
  let searched = 0, best = null;

  for (let limit = 0; limit <= (opts.maxSwaps ?? 3 * pairs.length + physical); limit++) {
    for (const placement0 of placements) {
      const first = advance(placement0, 0);
      if (first === pairs.length) {
        return finish(c, dev, placement0, [], scope, `no swaps are needed: ${scopeWhy}, and this placement has every interaction on a coupler`, searched);
      }
      const seen = new Set();
      const found = search(placement0, first, limit, []);
      if (found) return finish(c, dev, placement0, found, scope, `iterative deepening finished at ${found.length} swap(s): every routing with fewer was searched and none exists, and ${scopeWhy}`, searched);

      function search(placement, from, left, swaps) {
        searched++;
        if (searched > bounds.states) return null;
        const bound = lowerBound(placement, from);
        if (bound > left) return null;
        if (from === pairs.length) return swaps.slice();
        const k = key(placement, from);
        if (seen.has(`${k}|${left}`)) return null;
        seen.add(`${k}|${left}`);
        if (left === 0) return null;
        for (const [a, b] of edges) {
          const next = placement.slice();
          for (let q = 0; q < next.length; q++) {
            if (next[q] === a) next[q] = b;
            else if (next[q] === b) next[q] = a;
          }
          const moved = advance(next, from);
          const out = search(next, moved, left - 1, [...swaps, [a, b]]);
          if (out) return out;
        }
        return null;
      }
    }
    if (searched > bounds.states) {
      best = best || heuristicFallback(c, dev, placements[0], pairs, dist);
      return { ...best, certificate: 'timeout', why: `the search looked at ${searched} states and stopped at its budget of ${bounds.states}; the routing returned is the best found, and is NOT claimed to be the shortest`, searched };
    }
  }
  return { certificate: 'none', why: 'no routing was found within the swap limit', swaps: null, searched };

  function tooBig(why) {
    return { certificate: 'too-big', why, swaps: null, searched: 0, reading: `Not searched: ${why}. Use the heuristic router (transpile) instead.` };
  }
}

/** How many ways `logical` qubits can be placed on `physical` ones. */
export function countInjections(logical, physical) {
  let n = 1;
  for (let i = 0; i < logical; i++) n *= physical - i;
  return n;
}

/** Every injective placement of `logical` qubits onto `physical` ones. */
export function* injections(logical, physical) {
  const placement = new Array(logical);
  const used = new Array(physical).fill(false);
  function* walk(at) {
    if (at === logical) { yield placement.slice(); return; }
    for (let p = 0; p < physical; p++) {
      if (used[p]) continue;
      used[p] = true; placement[at] = p;
      yield* walk(at + 1);
      used[p] = false;
    }
  }
  yield* walk(0);
}

/** When the budget runs out: a plain nearest-swap routing, clearly labelled as not optimal. */
function heuristicFallback(c, dev, placement0, pairs, dist) {
  const placement = placement0.slice();
  const swaps = [];
  for (const pair of pairs) {
    while (dist[placement[pair.a]][placement[pair.b]] > 1) {
      let bestEdge = null, bestDistance = Infinity;
      for (const [a, b] of dev.edges) {
        const next = placement.slice();
        for (let q = 0; q < next.length; q++) { if (next[q] === a) next[q] = b; else if (next[q] === b) next[q] = a; }
        const d = dist[next[pair.a]][next[pair.b]];
        if (d < bestDistance) { bestDistance = d; bestEdge = [a, b]; }
      }
      if (!bestEdge) break;
      for (let q = 0; q < placement.length; q++) { if (placement[q] === bestEdge[0]) placement[q] = bestEdge[1]; else if (placement[q] === bestEdge[1]) placement[q] = bestEdge[0]; }
      swaps.push(bestEdge);
    }
  }
  return { swaps, swapCount: swaps.length, initialLayout: placement0, finalLayout: placement };
}

/** Turn a swap list into the routed circuit, so the answer is a circuit and not just a number. */
function finish(c, dev, placement0, swaps, certificate, why, searched) {
  const placement = placement0.slice();
  const ops = [];
  const dist = distanceMatrix(dev);
  // replay: walk the circuit, inserting the swaps in the order the search chose
  let swapAt = 0;
  for (let i = 0; i < c.ops.length; i++) {
    const op = c.ops[i];
    const qubits = [...(op.qubits || []), ...(op.controls || [])];
    if (qubits.length === 2) {
      while (dist[placement[qubits[0]]][placement[qubits[1]]] > 1 && swapAt < swaps.length) {
        const [a, b] = swaps[swapAt++];
        ops.push({ gate: 'swap', qubits: [a, b] });
        for (let q = 0; q < placement.length; q++) { if (placement[q] === a) placement[q] = b; else if (placement[q] === b) placement[q] = a; }
      }
    }
    ops.push({ ...op, qubits: (op.qubits || []).map((q) => placement[q]), ...(op.controls ? { controls: op.controls.map((q) => placement[q]) } : {}) });
  }
  return {
    certificate, why, searched,
    swaps, swapCount: swaps.length,
    initialLayout: placement0, finalLayout: placement,
    circuit: { ...c.toJSON(), qubits: dev.qubits, ops },
    reading: `${swaps.length} swap(s) on ${dev.name}: ${why}. Searched ${searched} state(s).`,
  };
}

/** Compare the exact answer with whatever a heuristic produced. */
export function compareWithHeuristic(exact, heuristicSwaps) {
  if (exact.certificate !== 'optimal') {
    return { comparable: false, reading: `No comparison: the exact search returned "${exact.certificate}" (${exact.why}).` };
  }
  const excess = heuristicSwaps - exact.swapCount;
  return {
    comparable: true, optimal: exact.swapCount, heuristic: heuristicSwaps, excess,
    reading: excess === 0
      ? `The heuristic router found an optimal routing here: ${exact.swapCount} swap(s).`
      : `The heuristic router used ${heuristicSwaps} swap(s) where ${exact.swapCount} is provably enough: ${excess} more than necessary.`,
  };
}
