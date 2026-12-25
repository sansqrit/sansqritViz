/**
 * src/core/quantum_preflight.js — decide whether a quantum job may be sent, before anything is sent.
 *
 * validate_preflight() reads the circuits, counts qubits and two-qubit depth, checks the shots and
 * the execution mode against the caps, and runs a local sanity check. It makes no network call.
 *
 * The two-qubit depth is an estimate taken before routing: fitting a circuit to a real machine's
 * wiring can only add to it. No price or queue time is quoted, because neither can be known here.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { resolveBasis } from './devices.js';
import { fromQasm } from './qasm.js';
import * as T from './transpiler.js';
import { run as runStatevector } from './statevector.js';
import { canSimulate, run as runStabilizer } from './sim_stabilizer.js';

export const PREFLIGHT_DEFAULTS = Object.freeze({ max_qubits: 156, max_2q_depth: 300, max_shots: 20000, mode: 'job', plan: 'open', local_check: 'auto' });
export const PROGRAMS = Object.freeze(['sampler', 'estimator']);
const LOCAL_LIMIT = 20;

/** The stricter of an administrator's cap and the caller's own: a caller may tighten, never loosen. */
export function effectiveCap(admin, asked, fallback) {
  const a = Number(admin) > 0 ? Number(admin) : null;
  const b = Number(asked) > 0 ? Number(asked) : null;
  if (a !== null && b !== null) return Math.min(a, b);
  return a ?? b ?? fallback;
}

/** Observables as a list of {PauliString: coefficient}, from strings, objects or lines of text. */
export function normalizeObservables(input) {
  if (input === undefined || input === null || input === '') return [];
  const list = typeof input === 'string' ? input.split(/[\n;]+/).map((s) => s.trim()).filter(Boolean) : Array.isArray(input) ? input : [input];
  return list.map((item) => {
    const out = {};
    if (typeof item === 'string') {
      for (const term of item.replace(/-/g, '+-').split('+').map((s) => s.trim()).filter(Boolean)) {
        const m = /^(-)?\s*(\d*\.?\d+(?:e-?\d+)?)?\s*\*?\s*([IXYZ]+)$/i.exec(term);
        if (!m) throw new Error(`"${term}" is not an observable term. Write for example ZZ or 0.5*XX.`);
        const coefficient = (m[1] ? -1 : 1) * (m[2] === undefined ? 1 : Number(m[2]));
        out[m[3].toUpperCase()] = (out[m[3].toUpperCase()] || 0) + coefficient;
      }
    } else {
      for (const [k, v] of Object.entries(item)) {
        if (!/^[IXYZ]+$/i.test(k) || !Number.isFinite(Number(v))) throw new Error(`"${k}: ${v}" is not an observable term.`);
        out[k.toUpperCase()] = Number(v);
      }
    }
    if (!Object.keys(out).length) throw new Error('An observable is empty.');
    return out;
  });
}

/** Whatever the payload carries, as one list of {circuit, params, shots}. */
export function circuitsOf(payload) {
  const read = (source, i) => {
    if (source === undefined || source === null || source === '') throw new Error(`pub ${i} has no circuit`);
    if (typeof source === 'string') return Circuit.from(fromQasm(source));
    return Circuit.from(source.circuit && source.gate_model ? source.circuit : source);
  };
  if (Array.isArray(payload.pubs) && payload.pubs.length) {
    return payload.pubs.map((pub, i) => {
      const parts = Array.isArray(pub) ? pub : [pub];
      const estimator = payload.program_id === 'estimator';
      return {
        source: parts[0], circuit: read(parts[0], i),
        observables: estimator ? normalizeObservables(parts[1]) : [],
        params: (estimator ? parts[2] : parts[1]) ?? null,
        shots: (!estimator && parts[2]) || payload.shots,
      };
    });
  }
  const source = payload.qasm || payload.circuit;
  return [{ source, circuit: read(source, 0), observables: payload.program_id === 'estimator' ? normalizeObservables(payload.observables) : [], params: payload.params ?? null, shots: payload.shots }];
}

/** Two-qubit gate count and depth with the circuit taken down to CX, before any routing. */
export function twoQubitCost(circuit) {
  let c = circuit.toJSON();
  c = T.unrollCustom(c);
  c = T.decomposeMultiControlled(c, {});
  c = T.decomposeUnitary(c, {});
  c = T.translateToBasis(c, resolveBasis('ibm-cx'), {});
  const level = new Map(), used = new Set();
  let depth = 0, gates = 0;
  for (const op of Circuit.from(c).expand().ops) {
    const wires = [...(op.qubits || []), ...(op.controls || [])];
    if (op.gate === 'barrier') continue;
    for (const q of wires) used.add(q);
    if (wires.length < 2) continue;
    const next = Math.max(...wires.map((q) => level.get(q) || 0)) + 1;
    for (const q of wires) level.set(q, next);
    depth = Math.max(depth, next);
    gates += 1;
  }
  return { depth, gates, active: used.size, used };
}

/** The default local check: run what can be run here, and say plainly when nothing was. */
function localCheck(item, programId, hook) {
  if (hook === false || hook === 'off') return { status: 'off', detail: 'The local check was switched off.' };
  const cost = twoQubitCost(item.circuit);
  if (typeof hook === 'function') {
    const out = hook({ circuit: item.circuit.toJSON(), program_id: programId, qubits: cost.active, two_qubit_depth: cost.depth }) || {};
    return { status: out.ok === false ? 'failed' : 'passed', detail: out.reason || 'The supplied check ran.' };
  }
  const bound = item.params && !Array.isArray(item.params) ? item.circuit.bind(item.params) : item.circuit;
  if (bound.parameters().length) return { status: 'skipped', detail: `Open parameters (${bound.parameters().join(', ')}): the circuit was not run here.` };
  const small = bound.toJSON();
  const map = new Map([...cost.used].sort((a, b) => a - b).map((q, i) => [q, i]));
  for (const op of small.ops) {
    op.qubits = (op.qubits || []).filter((q) => map.has(q)).map((q) => map.get(q));
    if (op.controls) op.controls = op.controls.map((q) => map.get(q));
  }
  small.ops = small.ops.filter((op) => op.gate !== 'barrier');
  small.qubits = Math.max(1, map.size);
  try {
    if (canSimulate(small).ok) { runStabilizer(small, { shots: 16, seed: 1 }); return { status: 'passed', detail: 'Clifford circuit: it ran on the local stabilizer simulator.' }; }
    if (small.qubits <= LOCAL_LIMIT) { runStatevector(small, { shots: 16, seed: 1 }); return { status: 'passed', detail: `${small.qubits} qubit(s): it ran on the local statevector simulator.` }; }
  } catch (e) { return { status: 'failed', detail: `The circuit did not run here: ${e.message}` }; }
  return { status: 'skipped', detail: `Not checked locally: ${small.qubits} active qubits and not Clifford is too large to simulate here.` };
}

/**
 * @param payload {program_id, circuit|qasm|pubs, observables, params, shots, mode, plan, session_id,
 *                 max_qubits, max_2q_depth, max_shots, local_check}
 * @param {{caps?: object}} [context] the administrator's saved caps, which the payload cannot loosen
 * @returns {object} {ok, errors, warnings, estimate, caps, mode, plan, program_id, local_checks}
 */
export function validate_preflight(payload, context = {}) {
  const errors = [], warnings = [];
  const programId = payload?.program_id || 'sampler';
  const admin = context.caps || {};
  const caps = {
    max_qubits: effectiveCap(admin.maxQubits, payload?.max_qubits, PREFLIGHT_DEFAULTS.max_qubits),
    max_2q_depth: effectiveCap(admin.max2qDepth, payload?.max_2q_depth, PREFLIGHT_DEFAULTS.max_2q_depth),
    max_shots: effectiveCap(admin.maxShots, payload?.max_shots, PREFLIGHT_DEFAULTS.max_shots),
  };
  const mode = payload?.mode || PREFLIGHT_DEFAULTS.mode;
  const plan = String(admin.plan || payload?.plan || PREFLIGHT_DEFAULTS.plan).toLowerCase();
  const shots = payload?.shots === undefined || payload?.shots === null || payload?.shots === '' ? 1024 : Number(payload.shots);
  const out = { ok: false, program_id: programId, mode, plan, caps, errors, warnings, estimate: null, local_checks: [] };

  if (!PROGRAMS.includes(programId)) errors.push(`Unknown program "${programId}": use sampler or estimator.`);
  if (!['job', 'session', 'batch'].includes(mode)) errors.push(`Unknown execution mode "${mode}": use job, batch or session.`);
  if (mode === 'session' && plan === 'open') errors.push('Session mode is not available on the Open Plan. Use job mode, or set the plan to a paid one in Settings → IBM Quantum.');
  else if (mode === 'session' && !payload?.session_id) errors.push('Session mode needs the id of a session you have already opened.');
  if (mode === 'batch' && !payload?.session_id) errors.push('Batch mode needs the id of a batch you have already opened.');
  if (!Number.isInteger(shots) || shots < 1) errors.push('Shots must be a whole number of at least 1.');
  else if (shots > caps.max_shots) errors.push(`${shots} shots is over the cap of ${caps.max_shots}.`);
  if (errors.length) return out;

  let items;
  try { items = circuitsOf({ ...payload, program_id: programId, shots }); }
  catch (e) { errors.push(`The circuit could not be read, so it cannot be checked or sent: ${e.message}`); return out; }

  const estimate = { qubits: 0, two_qubit_depth: 0, two_qubit_gates: 0, shots, pubs: items.length, circuit_executions: 0, depth_is: 'before routing to a machine; routing can only add to it' };
  items.forEach((item, i) => {
    const label = items.length > 1 ? `pub ${i}: ` : '';
    let cost;
    try { item.circuit.validate(); cost = twoQubitCost(item.circuit); }
    catch (e) { errors.push(`${label}${e.message}`); return; }
    estimate.qubits = Math.max(estimate.qubits, cost.active);
    estimate.two_qubit_depth = Math.max(estimate.two_qubit_depth, cost.depth);
    estimate.two_qubit_gates += cost.gates;
    if (cost.active > caps.max_qubits) errors.push(`${label}${cost.active} qubits is over the cap of ${caps.max_qubits}.`);
    if (cost.depth > caps.max_2q_depth) errors.push(`${label}two-qubit depth ${cost.depth} is over the cap of ${caps.max_2q_depth}.`);
    const itemShots = Number(item.shots) || shots;
    if (itemShots > caps.max_shots) errors.push(`${label}${itemShots} shots is over the cap of ${caps.max_shots}.`);
    const measured = item.circuit.expand().ops.some((op) => op.gate === 'measure');
    if (programId === 'sampler') {
      if (!measured) errors.push(`${label}the circuit measures nothing, so the sampler would return nothing.`);
      estimate.circuit_executions += itemShots;
    } else {
      if (!item.observables.length) errors.push(`${label}the estimator needs at least one observable.`);
      for (const obs of item.observables) for (const k of Object.keys(obs)) if (k.length !== item.circuit.qubits) errors.push(`${label}observable ${k} has ${k.length} letters; the circuit has ${item.circuit.qubits} qubits.`);
      estimate.circuit_executions += itemShots * item.observables.reduce((a, o) => a + Object.keys(o).length, 0);
    }
    if (!errors.length) {
      const check = localCheck(item, programId, payload.local_check ?? PREFLIGHT_DEFAULTS.local_check);
      out.local_checks.push(check);
      if (check.status === 'failed') errors.push(`${label}the local check failed: ${check.detail}`);
      if (check.status === 'skipped') warnings.push(`${label}${check.detail}`);
    }
  });
  out.estimate = estimate;
  out.ok = errors.length === 0;
  return out;
}
