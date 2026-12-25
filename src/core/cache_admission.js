/**
 * src/core/cache_admission.js — deciding what is worth keeping.
 *
 * The block cache in `workflow_jit.js` keeps every matrix it builds and evicts the
 * least recently used one when it runs out of room. That is the right default,
 * and it is also why a long run of one-off blocks — a scan over angles that never
 * repeat — can push out the handful of blocks that do repeat. Admission control
 * is the other half of a cache policy: not *what to throw out* but *what to let
 * in at all*.
 *
 * The decision here is learned online, from the cache's own history:
 *
 *   features(key) -> [1, log(cost), log(size), seen-before, family hit rate, recency]
 *   admit if sigmoid(w · features) > threshold
 *
 * and the weights are trained by logistic regression on what actually happened:
 * an entry that was read again before it was evicted is a positive example; one
 * that was evicted unread is a negative one. The learner sees only the features
 * a cache really has at admission time — no lookahead, no reuse distance from the
 * future.
 *
 * The result is **measured on a held-out trace**: the weights are frozen after
 * training and run against a workload the learner never saw, next to the two
 * policies worth beating — admit everything (plain LRU) and admit nothing. The
 * report says which won on hit rate and on time saved, including when the learner
 * does not win, because on a workload without structure it should not.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { rng } from './linalg.js';

export class AdmissionError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'AdmissionError'; Object.assign(this, data); }
}

export const FEATURES = ['bias', 'log cost', 'log size', 'seen before', 'family hit rate', 'recency'];

/** A workload trace: a list of {key, family, costMs, bytes}. */
export function makeTrace({ requests = 2000, hot = 8, families = 4, coldShare = 0.5, seed = 1 } = {}) {
  const random = rng(seed);
  const out = [];
  for (let i = 0; i < requests; i++) {
    const family = Math.floor(random() * families);
    // half the families are "hot": a small set of keys that come back
    const isHot = family % 2 === 0 && random() > coldShare;
    const key = isHot
      ? `f${family}:hot${Math.floor(random() * hot)}`
      : `f${family}:cold${i}`;
    out.push({
      key, family: `f${family}`,
      // This is the shape a JIT workload really has: the blocks that come back are
      // the expensive synthesised ones, and the one-offs are cheap but numerous and
      // bulky, so admitting them all evicts the blocks worth keeping.
      costMs: isHot ? 0.5 + random() * 1.0 : 0.02 + random() * 0.08,
      bytes: isHot ? 128 : 512 + Math.floor(random() * 4096),
    });
  }
  return out;
}

const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/** The features a cache can see at admission time, and nothing else. */
export function featuresFor(entry, history) {
  const family = history.families.get(entry.family) || { hits: 0, admits: 0 };
  const seen = history.seen.get(entry.key) || 0;
  const lastAt = history.lastAt.get(entry.key);
  const recency = lastAt === undefined ? 1 : Math.min(1, (history.clock - lastAt) / 500);
  return Float64Array.from([
    1,
    Math.log1p(entry.costMs),
    Math.log1p(entry.bytes) / 10,
    seen > 0 ? 1 : 0,
    family.admits ? family.hits / family.admits : 0,
    recency,
  ]);
}

function freshHistory() {
  return { seen: new Map(), lastAt: new Map(), families: new Map(), clock: 0 };
}

function noteRequest(history, entry) {
  history.clock++;
  history.seen.set(entry.key, (history.seen.get(entry.key) || 0) + 1);
  history.lastAt.set(entry.key, history.clock);
}

function noteOutcome(history, entry, reused) {
  const family = history.families.get(entry.family) || { hits: 0, admits: 0 };
  family.admits++;
  if (reused) family.hits++;
  history.families.set(entry.family, family);
}

/**
 * Run a trace through a cache with one admission policy.
 *
 * @param {object[]} trace
 * @param {{limit?: number, policy?: 'always'|'never'|'learned'|function, weights?: Float64Array, threshold?: number, learn?: boolean, rate?: number}} opts
 */
export function runTrace(trace, opts = {}) {
  const limit = opts.limit ?? 64;
  const threshold = opts.threshold ?? 0.5;
  const policy = opts.policy ?? 'always';
  const learn = opts.learn ?? false;
  const rate = opts.rate ?? 0.3;
  const weights = opts.weights ? Float64Array.from(opts.weights) : new Float64Array(FEATURES.length);
  const store = new Map();           // key -> {entry, reads}
  const history = freshHistory();
  let hits = 0, misses = 0, admitted = 0, rejected = 0, evicted = 0, evictedUnread = 0;
  let rebuildMs = 0, savedMs = 0, bytes = 0, examples = 0;

  for (const entry of trace) {
    noteRequest(history, entry);
    const found = store.get(entry.key);
    if (found) {
      hits++; found.reads++; savedMs += entry.costMs;
      store.delete(entry.key); store.set(entry.key, found);   // least recently used first out
      continue;
    }
    misses++; rebuildMs += entry.costMs;
    const f = featuresFor(entry, history);
    const score = sigmoid(weights.reduce((acc, w, i) => acc + w * f[i], 0));
    let admit;
    if (typeof policy === 'function') admit = policy(entry, f, score);
    else if (policy === 'always') admit = true;
    else if (policy === 'never') admit = false;
    else if (opts.explore) admit = true;      // while learning, let everything in so every candidate produces an outcome
    else admit = score > threshold;
    if (!admit) { rejected++; continue; }
    admitted++;
    store.set(entry.key, { entry, reads: 0, features: f, admittedAt: history.clock });
    bytes += entry.bytes;
    if (store.size > limit) {
      const oldestKey = store.keys().next().value;
      const oldest = store.get(oldestKey);
      store.delete(oldestKey);
      evicted++;
      bytes -= oldest.entry.bytes;
      const reused = oldest.reads > 0;
      if (!reused) evictedUnread++;
      noteOutcome(history, oldest.entry, reused);
      if (learn) {
        // logistic regression on what happened: was keeping it worth the room?
        const g = sigmoid(weights.reduce((acc, w, i) => acc + w * oldest.features[i], 0)) - (reused ? 1 : 0);
        for (let i = 0; i < weights.length; i++) weights[i] -= rate * g * oldest.features[i];
        examples++;
      }
    }
  }
  // what is still in the cache at the end also carries a verdict
  for (const held of store.values()) noteOutcome(history, held.entry, held.reads > 0);

  const requests = trace.length;
  return {
    policy: typeof policy === 'function' ? 'custom' : policy,
    hits, misses, requests, hitRate: requests ? hits / requests : 0,
    admitted, rejected, evicted, evictedUnread, bytes,
    rebuildMs, savedMs, netMs: savedMs - rebuildMs,
    weights, examples, entries: store.size,
  };
}

/**
 * Train on one trace, then freeze the weights.
 *
 * The first pass explores — it admits everything, so every candidate produces an
 * outcome to learn from. Without that a zero-weight learner admits nothing, sees
 * no evictions, and learns nothing from its own silence. Later passes follow the
 * weights they have, which is what the frozen policy will do.
 */
export function trainAdmission(trace, opts = {}) {
  let weights = new Float64Array(FEATURES.length);
  const passes = opts.passes ?? 3;
  const reports = [];
  for (let pass = 0; pass < passes; pass++) {
    const r = runTrace(trace, { ...opts, policy: 'learned', learn: true, explore: pass === 0, weights, threshold: opts.threshold ?? 0.5 });
    weights = r.weights;
    reports.push({ pass, hitRate: r.hitRate, examples: r.examples, explored: pass === 0 });
  }
  return {
    weights, reports,
    explain: FEATURES.map((name, i) => ({ feature: name, weight: weights[i] })),
    reading: `Trained on ${trace.length} request(s) over ${passes} pass(es), from ${reports.reduce((a, r) => a + r.examples, 0)} eviction outcome(s)`
      + `${reports.length > 1 && reports.slice(1).every((r) => !r.examples) ? ' — all of them in the exploring pass, because afterwards the learned policy admits few enough that the cache stops evicting' : ''}. `
      + `The weights say what the cache learned: ${FEATURES.map((n, i) => `${n} ${weights[i] >= 0 ? '+' : ''}${weights[i].toFixed(2)}`).join(', ')}.`,
  };
}

/**
 * The honest comparison: frozen weights against admit-everything and
 * admit-nothing, on a trace the learner never saw.
 */
export function evaluateHeldOut(weights, heldOutTrace, opts = {}) {
  const shared = { limit: opts.limit ?? 64, threshold: opts.threshold ?? 0.5 };
  const learned = runTrace(heldOutTrace, { ...shared, policy: 'learned', weights, learn: false });
  const always = runTrace(heldOutTrace, { ...shared, policy: 'always' });
  const never = runTrace(heldOutTrace, { ...shared, policy: 'never' });
  // The measure is the work actually done: time spent rebuilding blocks that a
  // better policy would still have had. Lower is better; a tie goes to the policy
  // that held fewer bytes.
  const best = [learned, always, never].reduce((a, b) => (b.rebuildMs < a.rebuildMs - 1e-9 || (Math.abs(b.rebuildMs - a.rebuildMs) < 1e-9 && b.bytes < a.bytes) ? b : a));
  const winner = best.policy;
  return {
    learned, always, never, winner,
    savedMs: always.rebuildMs - learned.rebuildMs,
    improvementRate: learned.hitRate - always.hitRate,
    reading: `On a held-out trace of ${heldOutTrace.length} request(s) with room for ${shared.limit} block(s): `
      + `learned admission hit ${(learned.hitRate * 100).toFixed(1)}% and spent ${learned.rebuildMs.toFixed(1)} ms rebuilding, `
      + `admit-everything hit ${(always.hitRate * 100).toFixed(1)}% and spent ${always.rebuildMs.toFixed(1)} ms, `
      + `admit-nothing spent ${never.rebuildMs.toFixed(1)} ms. `
      + (winner !== 'learned'
        ? `The learner did not win here — ${winner} did. On a workload whose keys do not repeat in a learnable way, admission control cannot help, and this says so rather than claiming otherwise.`
        : always.rebuildMs - learned.rebuildMs > 1e-9
          ? `The learner won: ${(always.rebuildMs - learned.rebuildMs).toFixed(1)} ms less rebuilding than admitting everything and ${((learned.hitRate - always.hitRate) * 100).toFixed(1)} points more hit rate, holding ${learned.entries} block(s) where admitting everything held ${always.entries}.`
          : `Every policy did the same amount of rebuilding — nothing in this trace comes back, so there is nothing a cache can save. The learner matched that and kept ${learned.admitted} block(s) rather than ${always.admitted}, which is the right answer to a workload with no reuse, not a win over one.`),
  };
}

/**
 * Wrap a `blockCache`-shaped cache so that admission goes through a policy.
 * The wrapped cache keeps the same `get(gate, params, build)` shape, so it drops
 * into `compileWorkflow({ cache })` unchanged.
 */
export function admissionCache(inner, { weights, threshold = 0.5, costOf = () => 1, bytesOf = () => 128 } = {}) {
  if (!inner || typeof inner.get !== 'function') throw new AdmissionError('admissionCache needs a cache with a get(gate, params, build) method.');
  const history = freshHistory();
  let letIn = 0, keptOut = 0, builtOutside = 0;
  return {
    get(gate, params, build) {
      const key = `${gate}(${params.join(',')})`;
      const entry = { key, family: gate, costMs: costOf(gate, params), bytes: bytesOf(gate, params) };
      noteRequest(history, entry);
      const f = featuresFor(entry, history);
      const score = weights ? sigmoid(weights.reduce((acc, w, i) => acc + w * f[i], 0)) : 1;
      if (score > threshold) { letIn++; return inner.get(gate, params, build); }
      keptOut++; builtOutside++;
      return build();
    },
    get stats() { return { ...inner.stats, letIn, keptOut, builtOutside }; },
    clear() { inner.clear(); letIn = 0; keptOut = 0; builtOutside = 0; },
  };
}
