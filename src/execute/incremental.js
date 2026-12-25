/**
 * Running only what changed, and proving it was the same as running everything.
 *
 * A pipeline that re-runs from the top after every edit is slow enough that people stop re-running
 * it. One that re-runs only what changed is fast and quietly wrong the first time a dependency is
 * missed: a step keeps a stale answer, and nothing anywhere says so.
 *
 * The way out is not to be clever about it. A step is identified by what it is and what it was
 * given — its own definition and the fingerprints of its inputs — so a change anywhere upstream
 * changes the fingerprint of everything downstream, and only those re-run. And because the claim
 * "this is what a full run would have produced" is exactly the kind of claim that rots, `verify`
 * runs the whole thing from scratch and compares. The tests do that after every edit.
 */
import crypto from 'node:crypto';

const fingerprint = (value) => crypto.createHash('sha256')
  .update(JSON.stringify(value, (key, v) => (typeof v === 'function' ? v.toString() : v)) ?? 'undefined')
  .digest('hex').slice(0, 16);

/**
 * @param {Array<{id: string, needs?: string[], define: any, run: (inputs: object) => any}>} steps
 *   `define` is whatever makes this step what it is — its parameters, its code, its constants. Two
 *   steps with the same define and the same inputs have the same answer, which is the whole bet.
 */
export function createPipeline(steps) {
  const byId = new Map();
  for (const step of steps) {
    if (byId.has(step.id)) throw new Error(`two steps are called "${step.id}"`);
    byId.set(step.id, { ...step, needs: step.needs || [] });
  }
  for (const step of byId.values()) {
    for (const need of step.needs) if (!byId.has(need)) throw new Error(`"${step.id}" needs "${need}", which is not a step here`);
  }

  // topological order, and a refusal if the graph has a cycle rather than a hang
  const order = [];
  const state = new Map();
  const visit = (id, trail = []) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') throw new Error(`these steps depend on each other in a circle: ${[...trail, id].join(' → ')}`);
    state.set(id, 'open');
    for (const need of byId.get(id).needs) visit(need, [...trail, id]);
    state.set(id, 'done');
    order.push(id);
  };
  for (const id of byId.keys()) visit(id);

  const cache = new Map();        // step id → { key, value }
  let ran = 0, reused = 0;

  const keyOf = (id, keys) => fingerprint({ define: byId.get(id).define, inputs: byId.get(id).needs.map((n) => keys.get(n)) });

  /** Run the pipeline, re-running only the steps whose fingerprint has changed. */
  async function run({ force = false } = {}) {
    const keys = new Map();
    const values = new Map();
    const didRun = [];
    const didReuse = [];
    for (const id of order) {
      const step = byId.get(id);
      const key = keyOf(id, keys);
      keys.set(id, key);
      const held = cache.get(id);
      if (!force && held && held.key === key) {
        values.set(id, held.value);
        reused += 1;
        didReuse.push(id);
        continue;
      }
      const inputs = Object.fromEntries(step.needs.map((n) => [n, values.get(n)]));
      const value = await step.run(inputs);
      cache.set(id, { key, value });
      values.set(id, value);
      ran += 1;
      didRun.push(id);
    }
    return {
      values: Object.fromEntries(values),
      ran: didRun,
      reused: didReuse,
      order: order.slice(),
      reading: didReuse.length
        ? `${didRun.length} step(s) re-run, ${didReuse.length} reused: ${didRun.join(', ') || 'none'}`
        : `${didRun.length} step(s) run; nothing was cached yet`,
    };
  }

  /** Change a step's definition. Everything downstream of it will re-run; nothing else will. */
  function redefine(id, define) {
    if (!byId.has(id)) throw new Error(`there is no step called "${id}"`);
    byId.get(id).define = define;
    return downstreamOf(id);
  }

  /** Which steps depend on this one, directly or not. */
  function downstreamOf(id) {
    const out = new Set();
    let changed = true;
    while (changed) {
      changed = false;
      for (const step of byId.values()) {
        if (out.has(step.id)) continue;
        if (step.needs.some((n) => n === id || out.has(n))) { out.add(step.id); changed = true; }
      }
    }
    return [...out];
  }

  /**
   * The check that keeps the whole idea honest: run everything from scratch in a second pipeline
   * and compare, value by value. Returns the steps that disagree — empty means the incremental
   * answer is the answer a full run would have given.
   */
  async function verify(incremental) {
    const fresh = createPipeline([...byId.values()].map((s) => ({ id: s.id, needs: s.needs, define: s.define, run: s.run })));
    const full = await fresh.run();
    const disagreements = [];
    for (const id of order) {
      const a = JSON.stringify(incremental.values[id] ?? null);
      const b = JSON.stringify(full.values[id] ?? null);
      if (a !== b) disagreements.push({ step: id, incremental: incremental.values[id], full: full.values[id] });
    }
    return {
      agrees: disagreements.length === 0,
      disagreements,
      checked: order.length,
      reading: disagreements.length === 0
        ? `All ${order.length} step(s) match a full run from scratch.`
        : `${disagreements.length} step(s) differ from a full run: ${disagreements.map((d) => d.step).join(', ')}. The incremental answer is wrong.`,
    };
  }

  return { run, verify, redefine, downstreamOf, order: () => order.slice(), stats: () => ({ ran, reused }), forget: (id) => cache.delete(id), clear: () => cache.clear() };
}
