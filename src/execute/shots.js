/**
 * Buying shots, and sending work in batches.
 *
 * Shots are the budget. Almost every quantum number is an average over measurements, its error
 * falls as 1/√shots, and the usual practice — pick a round number like 4096 and hope — either
 * wastes most of them or quietly misses the precision the answer was supposed to have. So shots
 * are bought here in rounds, against a stated target, and the run says what error it actually
 * reached. If the budget runs out first it says the target was not met. It never reports the
 * target as the error it achieved.
 *
 * Batching is the other half. Sending circuits together is faster everywhere it is offered, and it
 * is also where results get mixed up: a batch comes back in whatever order the backend finished,
 * and one transposition turns a parameter sweep into noise. Everything here is returned in the
 * order it was asked for, with the index it was asked at, and the tests check a backend that
 * deliberately answers out of order.
 */

/** The standard error of a probability estimated from `shots` samples. */
export const errorOfProbability = (p, shots) => (shots > 0 ? Math.sqrt(Math.max(0, p * (1 - p)) / shots) : Infinity);

/** The standard error of an expectation of ±1 outcomes estimated from `shots` samples. */
export const errorOfExpectation = (value, shots) => (shots > 0 ? Math.sqrt(Math.max(0, 1 - value * value) / shots) : Infinity);

/** Add counts together: two runs of the same circuit are one larger run. */
export function addCounts(a, b) {
  const out = { ...a };
  for (const [key, n] of Object.entries(b || {})) out[key] = (out[key] || 0) + n;
  return out;
}

export const totalShots = (counts) => Object.values(counts || {}).reduce((n, x) => n + x, 0);

/** The expectation of a ±1 observable read off the outcome keys, with its standard error. */
export function expectationFrom(counts, sign = (key) => (key.split('').filter((c) => c === '1').length % 2 ? -1 : 1)) {
  const shots = totalShots(counts);
  if (!shots) return { value: null, error: Infinity, shots: 0 };
  let total = 0;
  for (const [key, n] of Object.entries(counts)) total += sign(key) * n;
  const value = total / shots;
  return { value, error: errorOfExpectation(value, shots), shots };
}

/**
 * Buy shots in rounds until the estimate is precise enough, or the budget is spent.
 *
 * @param {object} options
 *   run(shots, round) → counts        one round of measurement
 *   target                            the standard error to reach
 *   first, max, budget                shots in the first round, in any one round, and in total
 *   estimate(counts) → {value, error} how to read the answer and its error; the default is a parity observable
 */
export async function adaptiveShots({ run, target = 0.01, first = 256, max = 8192, budget = 200000, estimate = expectationFrom, onRound } = {}) {
  if (typeof run !== 'function') throw new Error('adaptiveShots needs a run function');
  if (!(target > 0)) throw new Error('the target error has to be greater than zero');
  let counts = {}, spent = 0, round = 0;
  const rounds = [];
  let current = estimate(counts);
  while (spent < budget) {
    // how many more shots the error suggests, from what has been seen so far: error ∝ 1/√shots
    const wanted = round === 0
      ? first
      : Math.min(max, Math.max(first, Math.ceil(spent * ((current.error / target) ** 2 - 1))));
    const ask = Math.max(1, Math.min(wanted, budget - spent, max));
    const got = await run(ask, round);
    counts = addCounts(counts, got);
    spent += totalShots(got);
    round += 1;
    current = estimate(counts);
    rounds.push({ round, asked: ask, spentSoFar: spent, value: current.value, error: current.error });
    if (onRound) onRound(rounds[rounds.length - 1]);
    if (current.error <= target) break;
  }
  const met = current.error <= target;
  return {
    value: current.value,
    error: current.error,
    target,
    met,
    shots: spent,
    rounds,
    reading: met
      ? `${current.value === null ? 'no value' : current.value.toFixed(6)} ± ${current.error.toFixed(6)} after ${spent} shot(s) over ${round} round(s); the target of ±${target} was met.`
      : `${current.value === null ? 'no value' : current.value.toFixed(6)} ± ${current.error.toFixed(6)} after ${spent} shot(s) over ${round} round(s). `
        + `The target of ±${target} was NOT met: the budget of ${budget} shots ran out first. The error above is the one reached, not the one asked for.`,
  };
}

/**
 * Send circuits in batches and get them back in the order they were asked for.
 *
 * `runBatch(batch)` may answer in any order, as a real backend does, as long as each answer carries
 * the `index` it came in with. Anything that comes back without one, twice, or not at all is an
 * error here rather than a silently shuffled result set.
 */
export async function runInBatches(items, { runBatch, maxPerBatch = 8, onBatch } = {}) {
  if (typeof runBatch !== 'function') throw new Error('runInBatches needs a runBatch function');
  const answers = new Array(items.length).fill(undefined);
  const batches = [];
  for (let at = 0; at < items.length; at += maxPerBatch) {
    const batch = items.slice(at, at + maxPerBatch).map((item, i) => ({ index: at + i, item }));
    const started = Date.now();
    const got = await runBatch(batch);
    if (!Array.isArray(got)) throw new Error('a batch must answer with a list');
    for (const answer of got) {
      if (!answer || typeof answer.index !== 'number') throw new Error('every answer in a batch has to carry the index it came in with, or results cannot be put back in order');
      if (answer.index < at || answer.index >= at + batch.length) throw new Error(`a batch answered for index ${answer.index}, which was not in it`);
      if (answers[answer.index] !== undefined) throw new Error(`index ${answer.index} was answered twice`);
      answers[answer.index] = answer.result;
    }
    const missing = batch.filter((b) => answers[b.index] === undefined).map((b) => b.index);
    if (missing.length) throw new Error(`the batch did not answer for ${missing.join(', ')}`);
    batches.push({ from: at, size: batch.length, milliseconds: Date.now() - started });
    if (onBatch) onBatch(batches[batches.length - 1]);
  }
  return {
    results: answers,
    batches: batches.length,
    largest: Math.max(0, ...batches.map((b) => b.size)),
    milliseconds: batches.reduce((n, b) => n + b.milliseconds, 0),
    inOrder: true,
    reading: `${items.length} item(s) in ${batches.length} batch(es) of at most ${maxPerBatch}, returned in the order they were asked for.`,
  };
}

/**
 * Do two sets of counts agree, or is the difference more than sampling explains?
 *
 * Per outcome this is the two-proportion z test; the answer is the largest |z| over the outcomes
 * either set saw. It does not prove the two are the same — nothing with a finite number of shots
 * can — it says whether the difference is bigger than the noise.
 */
export function agree(a, b, { z = 3 } = {}) {
  const na = totalShots(a), nb = totalShots(b);
  if (!na || !nb) return { agree: false, worst: Infinity, outcome: null, reading: 'one of the two has no shots at all' };
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let worst = 0, outcome = null;
  for (const key of keys) {
    const pa = (a[key] || 0) / na, pb = (b[key] || 0) / nb;
    const pooled = ((a[key] || 0) + (b[key] || 0)) / (na + nb);
    const spread = Math.sqrt(Math.max(1e-12, pooled * (1 - pooled) * (1 / na + 1 / nb)));
    const score = Math.abs(pa - pb) / spread;
    if (score > worst) { worst = score; outcome = key; }
  }
  return {
    agree: worst <= z,
    worst,
    outcome,
    z,
    reading: worst <= z
      ? `The two sets differ by at most ${worst.toFixed(2)} standard errors (on "${outcome}"), which sampling explains.`
      : `The two sets differ by ${worst.toFixed(2)} standard errors on "${outcome}", which is more than sampling explains at ${z}σ.`,
  };
}
