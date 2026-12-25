/** Quantum blocks: build circuits, change them, run them on this computer's simulators, and study them. */
import { Circuit } from '../../core/circuit.js';
import { GATES, gateArity, hasGate } from '../../core/gates.js';
import { listAlgorithms, buildAlgorithm } from '../../core/algorithms.js';
import { importCircuit, exportCircuit, EXPORT_FORMATS } from '../../core/exporters.js';
import { evalParam } from '../../core/expr.js';
import { routeRun } from '../../core/matrix_advanced.js';
import { evolve, expectation, expectationPauli, blochVector } from '../../core/statevector.js';
import { runTrajectories } from '../../core/sim_trajectory.js';
import { evolve as evolveNoisy, expectationPauli as noisyAverage } from '../../core/sim_density.js';
import { PRESETS } from '../../core/noise.js';
import { transpile } from '../../core/transpiler.js';
import { DEVICES } from '../../core/devices.js';
import { zne, calibrateReadout, mitigateReadout } from '../../core/mitigation.js';
import { vqe, qaoa, isingHamiltonian, heisenbergHamiltonian, exactGroundState } from '../../core/variational.js';
import { MOLECULES, solveMolecule, energyScan } from '../../core/chemistry.js';
import { estimateFromCircuit, QUBIT_MODELS } from '../../core/resource.js';
import { CODES, logicalErrorRate, thresholdScan } from '../../core/qec.js';
import { featureState } from '../../core/qml.js';
import { analyzeCircuit } from '../../core/qinfo.js';
import { T, FlowError, isNull, isTable, col, cols, names, numbers, freeName, withColumn } from '../table.js';
import { P, IN, OUT } from './data.js';

export const circ = (c) => ({ gate_model: true, circuit: Circuit.from(c).toJSON() });
const CI = [{ id: 'circuit', type: 'circuit', label: 'Circuit' }], CO = [{ id: 'circuit', type: 'circuit', label: 'Circuit' }], V = { id: 'value', type: 'value', label: 'Details' };
const get = (v) => { if (!v?.gate_model) throw new FlowError('This input is not a circuit'); return Circuit.from(v.circuit); };
const free = (c) => { const p = c.parameters(); if (p.length) throw new FlowError(`The circuit still has open parameters: ${p.join(', ')}. Use "Set parameters" first`); return c; };
const make = (id, name, group, icon, about, params, run, x = {}) => ({ id, name, group, icon, about, shape: 'task', in: CI, out: CO, params, run, ...x });
const SEED = P.num('seed', 'Seed', 1, { min: 0, advanced: true }), SHOTS = P.num('shots', 'Shots', 1024, { min: 1, max: 1000000 });
const pairs = (o) => T(['measure', 'value'], Object.entries(o).filter(([, v]) => v !== undefined && (v === null || typeof v !== 'object')).map(([k, v]) => [k, v]));
export const countsTable = (counts) => { const total = Object.values(counts).reduce((a, b) => a + b, 0); return T(['bits', 'count', 'share'], Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, n]) => [k, n, n / total])); };
/** Bit strings are text: 011 must never turn into the number 11. */
export function qubitList(text, n) {
  const out = []; for (const s of names(text)) { if (s === 'all') { for (let i = 0; i < n; i++) out.push(i); continue; } const m = /^(\d+)(?:-(\d+))?$/.exec(s); if (!m) throw new FlowError(`"${s}" is not a qubit number. Write 0, 2 or 0-3 or all`); for (let i = +m[1]; i <= +(m[2] ?? m[1]); i++) out.push(i); }
  for (const q of out) if (q >= n) throw new FlowError(`Qubit ${q} does not exist; the circuit has qubits 0 to ${n - 1}`); if (!out.length) throw new FlowError('Name at least one qubit'); return out;
}
/** A gate angle: a number, an expression such as pi/2, or a parameter name. */
export function angle(s) { const t = String(s).trim(); if (t === '') throw new FlowError('An angle is empty'); const n = Number(t); if (!Number.isNaN(n)) return n; try { const v = evalParam(t, {}); if (Number.isFinite(v)) return v; } catch { /* names stay as parameters */ } if (/^[\w\s.+*/()[\]αβγθφλπ-]+$/u.test(t)) return t; throw new FlowError(`"${t}" is not an angle`); }
const GATE_LIST = Object.keys(GATES).filter((g) => !['unitary', 'delay'].includes(g) && !['measure', 'barrier', 'reset', 'custom'].includes(GATES[g].kind));
function addGate(c, gate, qubits, angles) {
  if (!hasGate(gate)) throw new FlowError(`There is no gate "${gate}"`); const k = gateArity(gate) || qubits.length, np = GATES[gate]?.params?.length ?? 0;
  if (angles.length !== np) throw new FlowError(`${gate} needs ${np} angle${np === 1 ? '' : 's'}, but ${angles.length} ${angles.length === 1 ? 'is' : 'are'} given`);
  if (qubits.length % k) throw new FlowError(`${gate} acts on ${k} qubits; ${qubits.length} are listed`);
  for (let i = 0; i < qubits.length; i += k) { const q = qubits.slice(i, i + k); if (new Set(q).size < q.length) throw new FlowError(`${gate} needs different qubits`); c.add(gate, q, angles); }
}
function observable(text, n) {
  const out = {}; for (const line of String(text).split(/[\n;]+/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^([+-]?\s*\d*\.?\d+(?:e[+-]?\d+)?)?\s*\*?\s*([IXYZ][IXYZ0-9 ]*)$/i.exec(line); if (!m) throw new FlowError(`"${line}" is not an observable. Write for example ZZ, 0.5*XI or Z0 Z3`);
    const w = m[1] ? Number(m[1].replace(/\s/g, '')) : 1; let s = m[2].toUpperCase().replace(/\s+/g, ' ').trim();
    if (/\d/.test(s)) { const a = new Array(n).fill('I'); for (const f of s.match(/[IXYZ]\d+/g) || []) { const q = +f.slice(1); if (q >= n) throw new FlowError(`Qubit ${q} in "${line}" does not exist`); a[n - 1 - q] = f[0]; } s = a.join(''); }
    if (s.length !== n) throw new FlowError(`"${s}" has ${s.length} letters, but the circuit has ${n} qubits`); out[s] = (out[s] || 0) + w;
  }
  if (!Object.keys(out).length) throw new FlowError('Write an observable, for example ZZ'); return out;
}
/** Pauli terms from a table with the columns pauli and coefficient, or from the text. */
const obs = (t, text, n) => (isTable(t) ? observable(t.rows.map((r) => `${r[col(t, t.columns.includes('coefficient') ? 'coefficient' : 'weight', 'Weight')]}*${r[col(t, 'pauli', 'Term')]}`).join('\n'), n) : observable(text, n));
const small = (c, n, what) => { if (c.qubits > n) throw new FlowError(`${what} works up to ${n} qubits; this circuit has ${c.qubits}`); return c; };
const unmeasured = (c) => Circuit.from({ ...c.toJSON(), ops: c.toJSON().ops.filter((o) => o.gate !== 'measure') });
const measured = (c, note) => { if (c.ops.some((o) => o.gate === 'measure')) return c; const m = Circuit.from(c.toJSON()); m.clbits = Math.max(m.clbits, m.qubits); m.measureAll(); note?.('The circuit had no measurement, so every qubit was measured at the end'); return m; };

const OPEN = P.pick('angles', 'Angles', [['example', 'fill in example angles'], ['open', 'leave open, for training or a sweep']]);
const hasAngles = (a) => { const c = buildAlgorithm(a.id, Object.fromEntries(a.params.map((p) => [p.name, p.default]))); return !!(c.circuit || c).meta.bindings; };
const algorithm = (a) => make(`algo_${a.id}`, a.name, 'Algorithms', 'algo', a.summary, [...(hasAngles(a) ? [OPEN] : []), ...a.params.map((p) => ({ id: p.name, label: p.label, default: p.default, ...(p.type === 'select' ? { type: 'select', options: p.options } : p.type === 'bool' ? { type: 'bool' } : p.type === 'int' || p.type === 'float' ? { type: 'number', min: p.min, max: p.max } : { type: 'text' }) }))], async ({ p }) => {
  const v = {}; for (const q of a.params) v[q.name] = q.type === 'int' ? Math.round(p[q.name]) : q.type === 'select' && typeof q.options[0] === 'number' ? Number(p[q.name]) : p[q.name]; const c = buildAlgorithm(a.id, v), j = Circuit.from(c.circuit || c);
  return { circuit: circ(p.angles === 'example' ? j.bind(j.meta.bindings).toJSON() : j.toJSON()) };
}, { in: [], shape: 'store', source: true });

// ── the IBM quantum step and its emulator ────────────────────────────────────────────────────────
// Both blocks take the same settings, are checked by the same pre-flight and go through the same
// cleaner, so a flow can be built on the emulator and switched to hardware without rewiring.
const STEP_PARAMS = [
  P.pick('program', 'Program', [['sampler', 'sampler \u2014 counts'], ['estimator', 'estimator \u2014 expectation values']]),
  SHOTS,
  P.area('observables', 'Observables', 'ZZ', { when: { program: 'estimator' }, hint: 'One per line, qubit 0 on the right: ZZ, or 0.5*XX + 0.5*ZZ' }),
  P.area('qasm', 'OpenQASM 3 instead of a circuit', '', { advanced: true, hint: 'Used when no circuit is connected' }),
  P.text('backend', 'Machine', '', { hint: 'Leave empty for the least busy one (the emulator does not use this)' }),
  P.pick('mode', 'Execution mode', ['job', 'batch', 'session']),
  P.text('session', 'Session or batch id', '', { when: { mode: ['session', 'batch'] } }),
  P.pick('plan', 'Plan', [['open', 'Open Plan'], ['paid', 'Paid plan']], 'open', { hint: 'A plan saved in Settings overrides this' }),
  P.bool('dryRun', 'Dry run: check and estimate only', false),
  P.pick('onProblem', 'If the result cannot be trusted', [['branch', 'take the fallback branch'], ['stop', 'stop with an error']]),
  P.text('workflowId', 'Workflow id', '', { hint: 'Tags the job, and keeps the same work from being paid for twice' }),
  P.num('maxQubits', 'Most qubits', '', { min: 1, advanced: true }),
  P.num('max2qDepth', 'Most two-qubit depth', '', { min: 1, advanced: true }),
  P.num('maxShots', 'Most shots', '', { min: 1, advanced: true }),
  P.pick('localCheck', 'Local check first', [['auto', 'run it here when it is small enough'], ['off', 'skip']], 'auto', { advanced: true }),
  P.num('resilience', 'Error mitigation level', 0, { min: 0, max: 2, advanced: true }),
  P.bool('decoupling', 'Dynamical decoupling', false, { advanced: true }),
  P.num('minCount', 'Drop outcomes seen fewer than', 0, { min: 0, advanced: true }),
  P.num('minProb', 'Drop outcomes rarer than (share)', 0, { min: 0, max: 1, advanced: true }),
  P.num('topK', 'Keep only the top', 0, { min: 0, advanced: true, hint: '0 keeps everything' }),
  P.bool('renormalize', 'Shares over the kept shots only', false, { advanced: true }),
  P.pick('bitOrder', 'Bit order', [['msb', 'bit 0 on the right (IBM)'], ['lsb', 'bit 0 on the left']], 'msb', { advanced: true }),
  P.text('stripBits', 'Remove classical bits', '', { advanced: true, hint: 'Idle or ancilla bits, e.g. 2,3' }),
  P.text('register', 'Register to report', '', { advanced: true }),
  P.bool('clamp', 'Clamp expectation values into range', false, { advanced: true }),
  P.num('minShots', 'Gate: fewest shots', 1, { min: 0, advanced: true }),
  P.num('minTopProb', 'Gate: top outcome at least (share)', 0, { min: 0, max: 1, advanced: true }),
  P.num('maxDropped', 'Gate: most shots dropped (share)', 0.5, { min: 0, max: 1, advanced: true }),
  P.num('maxStdErr', 'Gate: largest standard error', '', { min: 0, advanced: true }),
  P.num('waitMinutes', 'Give up waiting after (minutes)', 20, { min: 1, max: 600, advanced: true }),
  P.bool('freshRun', 'A new job every run', false, { advanced: true, hint: 'Off: running the same flow again reuses the job already sent' }),
  P.bool('includeRaw', 'Also pass the raw response on', false, { advanced: true }),
];
const EMULATOR_PARAMS = [
  P.pick('device', 'Emulated wiring and gates', [['none', 'none \u2014 all qubits connected'], 'line-5', 'ring-12', 'grid-9', 'heavy-hex-23', 'heavy-hex-65', 'heavy-hex-127']),
  P.pick('noise', 'Noise', ['ideal', ...Object.keys(PRESETS).filter((k) => k !== 'ideal'), 'custom'], 'ideal', { hint: 'Illustrative models, not any machine\u2019s calibration' }),
  P.num('p1', 'One-qubit gate error', 0.001, { min: 0, max: 1, when: { noise: 'custom' } }),
  P.num('p2', 'Two-qubit gate error', 0.01, { min: 0, max: 1, when: { noise: 'custom' } }),
  P.num('readoutError', 'Readout error', 0.01, { min: 0, max: 1, when: { noise: 'custom' } }),
  SEED,
];
const blank = (v) => (v === '' || v === null || v === undefined ? undefined : v);

function stepPayload(target, input, p, note) {
  const payload = {
    target, program_id: p.program, shots: p.shots, backend: blank(p.backend), mode: p.mode, plan: p.plan, session_id: blank(p.session),
    dry_run: p.dryRun, workflow_id: blank(p.workflowId), max_qubits: blank(p.maxQubits), max_2q_depth: blank(p.max2qDepth), max_shots: blank(p.maxShots),
    local_check: p.localCheck, timeout_ms: (p.waitMinutes || 20) * 60000, include_raw: p.includeRaw,
    min_count: p.minCount, min_prob: p.minProb, top_k: p.topK, renormalize: p.renormalize, bit_order: p.bitOrder, register: blank(p.register), clamp: p.clamp,
    strip_bits: names(p.stripBits || '').map(Number), min_shots: p.minShots, min_top_prob: p.minTopProb, max_dropped_fraction: p.maxDropped, max_std_error: blank(p.maxStdErr),
    options: p.resilience > 0 || p.decoupling ? { ...(p.resilience > 0 ? { resilience_level: p.resilience } : {}), ...(p.decoupling ? { dynamical_decoupling: { enable: true } } : {}) } : undefined,
    ...(p.freshRun ? { run_tag: `${Date.now()}-${Math.random()}` } : {}),
    ...(target === 'emulator' ? { device: p.device, noise: p.noise, p1: p.p1, p2: p.p2, readout_error: p.readoutError, seed: p.seed } : {}),
  };
  if (input.circuit) {
    let c = free(get(input.circuit));
    if (p.program === 'sampler') c = measured(c, note);
    payload.circuit = c.toJSON();
  } else if (blank(p.qasm)) payload.qasm = p.qasm;
  else throw new FlowError('Connect a circuit, or write OpenQASM 3 in the settings');
  if (p.program === 'estimator') payload.observables = p.observables;
  return payload;
}

async function quantumStep(target, { in: input, p, note, services, signal }) {
  const payload = stepPayload(target, input, p, note);
  const [run, ibm] = await Promise.all([services.quantum(), services.ibm()]);
  const result = await run(payload, { service: ibm, signal, onStatus: (s) => note(`job ${s.job_id}: ${s.status}${s.resumed ? ' (already sent earlier; not sent again)' : ''}`) });
  const source = result.emulated ? 'emulator' : 'ibm hardware';
  if (result.emulated && result.status !== 'rejected' && result.status !== 'dry_run') note('EMULATED: simulated on this computer, not measured on IBM hardware');
  // a missing key or a refused one is a setup mistake, not a result to branch on
  if (result.error?.kind === 'credentials') throw new FlowError(result.error.message);
  if (result.status === 'dry_run') {
    const e = result.preflight.estimate;
    note('Dry run: nothing was submitted');
    for (const w of result.preflight.warnings) note(w);
    return { out: T(['property', 'value', 'source'], [['qubits', e.qubits], ['two-qubit depth (before routing)', e.two_qubit_depth], ['two-qubit gates', e.two_qubit_gates], ['shots', e.shots], ['circuit executions', e.circuit_executions]].map((r) => [...r, 'estimate'])), value: result };
  }
  if (result.should_fallback) {
    if (p.onProblem === 'stop') throw new FlowError(result.fallback_reason || 'The quantum result did not pass the quality gate');
    note(`Taking the fallback branch: ${result.fallback_reason}`);
    return { fallback: T(['status', 'reason', 'job_id', 'source'], [[result.status, result.fallback_reason, result.job_id, source]]), value: result };
  }
  for (const w of result.quality.warnings) if (!w.startsWith('EMULATED')) note(w);
  if (!result.emulated) note('Measured on real hardware: these counts carry that machine\u2019s noise and no seed reproduces them');
  const out = result.program_id === 'sampler'
    ? T(['bits', 'count', 'probability', 'source'], Object.entries(result.counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, n]) => [k, n, result.probabilities[k], source]))
    : T(['observable', 'value', 'std_error', 'source'], result.values.map((v, i) => [result.observables?.[i] ? Object.entries(result.observables[i]).map(([k, c]) => (c === 1 ? k : `${c}*${k}`)).join(' + ') : `value ${i}`, v, result.std_errs[i] ?? null, source]));
  return { out, value: result };
}

const STEP_OUT = [{ id: 'out', type: 'table', label: 'Results' }, { id: 'fallback', type: 'table', label: 'Fallback' }, V];
const STEP_IN = [{ id: 'circuit', type: 'circuit', label: 'Circuit', optional: true }];

export const QUANTUM = [
  make('ibm_quantum_step', 'IBM Quantum hardware', 'Run', 'cloud', 'Check the job, send it to IBM Quantum over the Runtime REST API with the key saved in Settings, wait for it, clean the result and pass it on. If it cannot be trusted, the fallback branch runs instead. IBM charges your account for the time.',
    STEP_PARAMS, (ctx) => quantumStep('hardware', ctx), { in: STEP_IN, out: STEP_OUT, effect: true, slow: true }),
  make('ibm_emulator_step', 'IBM Quantum emulator', 'Run', 'cpu', 'The hardware block\u2019s twin: the same settings, checks, cleaning and fallback, run by a simulator on this computer. Every result says it is emulated. Nothing leaves this computer.',
    [...STEP_PARAMS, ...EMULATOR_PARAMS], (ctx) => quantumStep('emulator', ctx), { in: STEP_IN, out: STEP_OUT, slow: true }),
  ...listAlgorithms().map(algorithm),
  make('new_circuit', 'New circuit', 'Circuits', 'circuit', 'An empty circuit with the number of qubits you choose.', [P.num('qubits', 'Qubits', 2, { min: 1, max: 1000 }), P.num('bits', 'Classical bits', 2, { min: 0, max: 1000 }), P.text('name', 'Name', 'circuit')], async ({ p }) => ({ circuit: circ(new Circuit(Math.round(p.qubits), Math.round(p.bits), p.name || 'circuit').toJSON()) }), { in: [], shape: 'store', source: true }),
  make('circuit_text', 'Circuit from text', 'Circuits', 'code', 'Write or paste OpenQASM 2 or 3, Quirk, Stim, IonQ or circuit JSON.', [P.area('text', 'Program', 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;', { required: true })], async ({ p }) => ({ circuit: circ(importCircuit(p.text)) }), { in: [], shape: 'store', source: true }),
  make('circuit_file', 'Circuit from file', 'Circuits', 'file', 'Open a circuit from your workspace (.sqc, .qasm, .stim or .json).', [P.text('path', 'File', '', { type: 'file', required: true })], async ({ p, services }) => ({ circuit: circ(importCircuit(services.readText(p.path))) }), { in: [], shape: 'store', source: true, stamp: (p, s) => s.stampFile?.(p.path) }),
  make('gate', 'Add gate', 'Circuits', 'plus', 'Put one gate on one or more qubits.', [P.pick('gate', 'Gate', GATE_LIST, 'h'), P.text('qubits', 'Qubits', '0', { required: true, hint: 'For example 0, or 0, 1 for a two-qubit gate, or all' }), P.text('angles', 'Angles', '', { hint: 'For example pi/2, or a name such as theta' })], async ({ in: i, p }) => { const c = get(i.circuit); addGate(c, p.gate, qubitList(p.qubits, c.qubits), names(p.angles).map(angle)); return { circuit: circ(c) }; }),
  make('gates', 'Add several gates', 'Circuits', 'code', 'One gate per line: name, qubits, then angles after a colon.', [P.area('lines', 'Gates', 'h 0\ncx 0 1\nry 1 : theta', { required: true })], async ({ in: i, p }) => { const c = get(i.circuit); p.lines.split('\n').forEach((l, k) => { const s = l.replace(/#.*/, '').trim(); if (!s) return; const [a, b] = s.split(':'), [g, ...q] = a.trim().split(/[\s,]+/); try { if (g === 'measure') for (const x of qubitList(q, c.qubits)) c.measure(x); else if (g === 'barrier') c.barrier(q.length ? qubitList(q, c.qubits) : undefined); else if (g === 'reset') for (const x of qubitList(q, c.qubits)) c.reset(x); else addGate(c, g.toLowerCase(), qubitList(q, c.qubits), names(b).map(angle)); } catch (e) { throw new FlowError(`Line ${k + 1}: ${e.message}`); } }); return { circuit: circ(c) }; }),
  make('measure', 'Measure', 'Circuits', 'gauge', 'Measure all qubits, or the ones you name.', [P.text('qubits', 'Qubits', 'all', { required: true })], async ({ in: i, p }) => { const c = get(i.circuit), q = qubitList(p.qubits, c.qubits); c.clbits = Math.max(c.clbits, ...q.map((x) => x + 1)); for (const x of q) c.measure(x, x); return { circuit: circ(c) }; }),
  { ...make('join_circuits', 'Join circuits', 'Circuits', 'link', 'Run one circuit after the other on the same qubits.', [P.num('repeat', 'Repeat the second', 1, { min: 1, max: 1000 })], async ({ in: { a, b }, p }) => { const x = get(a), y = get(b).toJSON(), out = x.toJSON(); out.qubits = Math.max(out.qubits, y.qubits); out.clbits = Math.max(out.clbits, y.clbits); out.gates = { ...y.gates, ...out.gates }; for (let k = 0; k < p.repeat; k++) out.ops.push(...structuredClone(y.ops)); if (out.ops.length > 200000) throw new FlowError('The joined circuit has more than 200,000 gates'); return { circuit: circ(out) }; }), in: [{ id: 'a', type: 'circuit', label: 'First' }, { id: 'b', type: 'circuit', label: 'Second' }] },
  make('inverse', 'Reverse circuit', 'Circuits', 'undo', 'The circuit that undoes this one. Measurements are left out.', [], async ({ in: i }) => ({ circuit: circ(unmeasured(get(i.circuit)).inverse()) })),
  make('set_parameters', 'Set parameters', 'Circuits', 'sliders', 'Give numbers to the open parameters of a circuit.', [P.area('values', 'Values', 'theta = pi/3', { required: true, hint: 'One per line: name = number' })], async ({ in: i, p }) => { const c = get(i.circuit), v = {}; for (const l of p.values.split(/[\n;]+/).map((s) => s.trim()).filter(Boolean)) { const m = /^(.+?)\s*[=:]\s*(.+)$/.exec(l); if (!m) throw new FlowError(`"${l}": write name = number`); v[m[1]] = angle(m[2]); if (typeof v[m[1]] !== 'number') throw new FlowError(`"${m[2]}" is not a number`); } const have = c.parameters(); for (const k of Object.keys(v)) if (!have.includes(k)) throw new FlowError(`The circuit has no parameter "${k}". Parameters: ${have.join(', ') || 'none'}`); return { circuit: circ(c.bind(v)) }; }),
  make('transpile', 'Fit to device', 'Circuits', 'transpile', 'Rewrite a circuit for the gates and links of a device model.', [P.pick('target', 'Device model', Object.values(DEVICES).map((d) => [d.id, `${d.name || d.id} (${d.qubits} qubits)`]), 'line-5'), P.pick('level', 'Optimisation', [[0, 'none'], [1, 'light'], [2, 'medium'], [3, 'strong']], 1), SEED], async ({ in: i, p }) => { const c = free(get(i.circuit)), r = transpile(c, { target: p.target, optimizationLevel: +p.level, seed: p.seed }); const a = c.stats(), b = r.circuit.stats ? r.circuit.stats() : Circuit.from(r.circuit).stats(); return { circuit: circ(r.circuit), out: T(['measure', 'before', 'after'], ['size', 'depth', 'twoQubit', 'tCount'].map((k) => [k, a[k], b[k]])) }; }, { out: [...CO, { id: 'out', type: 'table', label: 'Before and after' }] }),
  make('circuit_facts', 'Circuit facts', 'Circuits', 'info', 'Depth, gate counts and whether the circuit is Clifford.', [], async ({ in: i }) => { const s = get(i.circuit).stats(); return { out: T(['measure', 'value'], [...pairs(s).rows, ...Object.entries(s.counts).map(([k, v]) => [`gate ${k}`, v])]) }; }, { out: OUT }),
  { ...make('same_circuit', 'Same circuit?', 'Circuits', 'check', 'Test whether two circuits do the same thing, up to a global phase.', [], async ({ in: { a, b }, services }) => { const x = small(free(unmeasured(get(a))), 10, 'The exact test'), y = small(free(unmeasured(get(b))), 10, 'The exact test'); if (x.qubits !== y.qubits) return { out: T(['equivalent', 'reason'], [[false, 'different numbers of qubits']]) }; const r = await services.runEngine('equivalence', { a: x.toJSON(), b: y.toJSON() }); return { out: T(['equivalent', 'reason'], [[r.equivalent, r.method]]) }; }), in: [{ id: 'a', type: 'circuit', label: 'First' }, { id: 'b', type: 'circuit', label: 'Second' }], out: OUT },
  make('export_circuit', 'Circuit to code', 'Circuits', 'code', 'The circuit as OpenQASM, Qiskit, Cirq and other formats.', [P.pick('format', 'Format', EXPORT_FORMATS.map((f) => [f.id, f.name]), 'qasm3')], async ({ in: i, p }) => { const r = exportCircuit(get(i.circuit).toJSON(), p.format), text = typeof r === 'string' ? r : r.text ?? r.code ?? JSON.stringify(r, null, 2); return { out: T(['line', 'code'], text.split('\n').map((l, k) => [k + 1, l])), value: text }; }, { out: [...OUT, { id: 'value', type: 'value', label: 'Text' }] }),

  make('simulate', 'Run circuit', 'Run', 'play', 'Run on an exact simulator on this computer and count the results. The fitting method is chosen for you.', [SHOTS, SEED, P.bool('approximate', 'Allow an approximate method', false, { advanced: true })], async ({ in: i, p, note }) => { const c = measured(free(get(i.circuit)), note), r = routeRun(c.toJSON(), { shots: p.shots, seed: p.seed, allowApproximate: p.approximate }); note(`Method: ${r.backend}${r.approximate ? ' (approximate)' : ' (exact)'}`); return { out: countsTable(r.result.counts), value: { method: r.backend, why: r.reason, approximate: r.approximate, shots: p.shots, notes: r.result.notes || [] } }; }, { out: [{ id: 'out', type: 'table', label: 'Counts' }, V] }),
  make('noisy_run', 'Run with noise', 'Run', 'noise', 'Simulate a noise model. The models are examples, not a copy of a real machine.', [P.pick('noise', 'Noise model', Object.entries(PRESETS).map(([k, v]) => [k, v.name]), 'light-depolarizing'), SHOTS, SEED], async ({ in: i, p, note }) => { const c = measured(free(get(i.circuit)), note), r = runTrajectories(c, { shots: p.shots, seed: p.seed, noise: p.noise }), ideal = c.qubits <= 16 ? routeRun(c.toJSON(), { shots: p.shots, seed: p.seed }).result.counts : null, t = countsTable(r.counts); note('Simulated noise, not a hardware run'); return { out: ideal ? withColumn(t, 'share without noise', t.rows.map((x) => (ideal[x[0]] || 0) / p.shots)) : t }; }, { out: [{ id: 'out', type: 'table', label: 'Counts' }] }),
  make('state', 'State', 'Run', 'sphere', 'Every amplitude of the state before measurement.', [P.num('limit', 'Leave out shares below', 1e-9, { min: 0 })], async ({ in: i, p }) => { const c = small(free(unmeasured(get(i.circuit))), 16, 'The state table'), { state } = evolve(c), rows = []; for (let k = 0; k < state.length / 2; k++) { const a = state[2 * k], b = state[2 * k + 1], q = a * a + b * b; if (q > p.limit) rows.push([k.toString(2).padStart(c.qubits, '0'), +a.toFixed(12), +b.toFixed(12), q, Math.atan2(b, a)]); } return { out: T(['bits', 'real', 'imaginary', 'share', 'phase'], rows) }; }, { out: OUT }),
  make('bloch', 'Single qubits', 'Run', 'sphere', 'Direction and purity of each qubit on its own.', [], async ({ in: i }) => { const c = small(free(unmeasured(get(i.circuit))), 20, 'This'), { state } = evolve(c); return { out: T(['qubit', 'x', 'y', 'z', 'purity'], Array.from({ length: c.qubits }, (_, q) => { const b = blochVector(state, c.qubits, q); return [q, b.x, b.y, b.z, (1 + b.x ** 2 + b.y ** 2 + b.z ** 2) / 2]; })) }; }, { out: OUT }),
  { ...make('expectation', 'Expected value', 'Run', 'gauge', 'The average of an observable, exact and term by term.', [P.area('observable', 'Observable', 'ZZ', { hint: 'ZZ, 0.5*XI or Z0 Z3; one per line. The last letter is qubit 0. A connected table is used instead.' })], async ({ in: i, p }) => { const c = small(free(unmeasured(get(i.circuit))), 20, 'The exact average'), o = obs(i.terms, p.observable, c.qubits), { state } = evolve(c), rows = Object.entries(o).map(([k, w]) => { const e = expectationPauli(state, c.qubits, k); return [k, w, e, w * e]; }); return { out: T(['pauli', 'coefficient', 'average', 'contribution'], rows), value: { expectation: rows.reduce((a, r) => a + r[3], 0) } }; }), in: [...CI, { id: 'terms', type: 'table', label: 'Terms', optional: true }], out: [{ id: 'out', type: 'table', label: 'Terms' }, V] },
  { ...make('run_per_row', 'Run for each row', 'Run', 'play-all', 'Set the circuit parameters from the columns of a table, one run per row.', [P.area('observable', 'Observable', 'Z0', { required: true }), P.text('name', 'New column', 'average', { required: true })], async ({ in: i, p }) => { const c = small(unmeasured(get(i.circuit)), 16, 'This'), t = i.in, open = c.parameters(); if (!open.length) throw new FlowError('The circuit has no open parameters, so every row would give the same answer'); if (t.rows.length * 2 ** c.qubits > 2e8) throw new FlowError('That is too many runs for this circuit size'); const idx = open.map((n) => col(t, n, 'Parameter')), o = observable(p.observable, c.qubits), x = idx.map((k) => numbers(t, k)); return { out: withColumn(t, p.name, t.rows.map((_, r) => { const v = {}; open.forEach((n, k) => { if (x[k][r] === null) throw new FlowError(`Row ${r + 1} has no value for ${n}`); v[n] = x[k][r]; }); return expectation(evolve(c.bind(v)).state, c.qubits, o); })) }; }), in: [...CI, { id: 'in', type: 'table', label: 'Values' }], out: OUT },
  make('sweep', 'Sweep a parameter', 'Run', 'chart', 'Change one parameter step by step and follow an observable.', [P.text('name', 'Parameter', 'theta', { required: true }), P.text('from', 'From', '0'), P.text('to', 'To', '2*pi'), P.num('steps', 'Steps', 25, { min: 2, max: 2000 }), P.area('observable', 'Observable', 'Z0', { required: true })], async ({ in: i, p }) => { const c = small(unmeasured(get(i.circuit)), 16, 'This'); if (!c.parameters().includes(p.name)) throw new FlowError(`The circuit has no parameter "${p.name}". Parameters: ${c.parameters().join(', ') || 'none'}`); const a = angle(p.from), b = angle(p.to), o = observable(p.observable, c.qubits), other = c.parameters().filter((n) => n !== p.name); if (other.length) throw new FlowError(`Set the other parameters first: ${other.join(', ')}`); if ([a, b].some((x) => typeof x !== 'number')) throw new FlowError('The limits must be numbers'); return { out: T([p.name, 'average'], Array.from({ length: p.steps }, (_, k) => { const x = a + ((b - a) * k) / (p.steps - 1); return [x, expectation(evolve(c.bind({ [p.name]: x })).state, c.qubits, o)]; })) }; }, { out: OUT }),
  make('entanglement', 'Entanglement', 'Run', 'link', 'Entropy, and how much pairs of qubits share.', [], async ({ in: i }) => { const c = small(free(unmeasured(get(i.circuit))), 8, 'This'), r = analyzeCircuit(c); return { out: T(['part', 'measure', 'value'], [...r.single.flatMap((s) => [[`q${s.qubit}`, 'entropy', s.entropy], [`q${s.qubit}`, 'purity', s.purity]]), ...r.pairs.flatMap((s) => ['concurrence', 'mutualInformation', 'negativity'].map((k) => [s.pair, k === 'mutualInformation' ? 'mutual information' : k, s[k]]))]) }; }, { out: OUT }),
  make('zne', 'Reduce noise by scaling', 'Run', 'wand', 'Run at several noise strengths and extend the line back to zero noise.', [P.area('observable', 'Observable', 'ZZ', { required: true }), P.pick('noise', 'Noise model', Object.entries(PRESETS).filter(([k]) => k !== 'ideal').map(([k, v]) => [k, v.name])), P.text('scales', 'Noise strengths', '1, 3, 5')], async ({ in: i, p, note }) => { const c = small(free(unmeasured(get(i.circuit))), 8, 'Noise scaling'), o = observable(p.observable, c.qubits), sc = names(p.scales).map(Number); if (sc.length < 2 || sc.some((x) => !(x >= 1))) throw new FlowError('Give at least two strengths of 1 or more'); const f = (x) => { const r = evolveNoisy(x, { noise: p.noise }); return Object.entries(o).reduce((a, [k, w]) => a + w * noisyAverage(r.rho ?? r.state, c.qubits, k), 0); }, r = zne(c, f, { scales: sc }), exact = expectation(evolve(c).state, c.qubits, o), best = r.value; note('Simulated noise. The method can also make an answer worse, so compare it with the exact value where you can'); return { out: T(['run', 'average', 'error'], [...(r.scales || sc).map((s, k) => [`strength ${s}`, r.values[k], Math.abs(r.values[k] - exact)]), ['extended to zero', best, Math.abs(best - exact)], ['exact', exact, 0]]) }; }, { out: OUT }),
  make('readout_fix', 'Correct readout errors', 'Run', 'wand', 'Measure the readout error with calibration circuits, then remove it from the counts.', [P.pick('noise', 'Noise model', Object.entries(PRESETS).filter(([k]) => k !== 'ideal').map(([k, v]) => [k, v.name]), 'superconducting-like'), SHOTS, SEED], async ({ in: i, p }) => { const c = small(measured(free(get(i.circuit))), 10, 'This'), f = (x) => runTrajectories(x, { shots: p.shots, seed: p.seed, noise: p.noise }); if (c.clbits !== c.qubits) throw new FlowError('Every qubit must be measured into its own bit'); const cal = calibrateReadout(c.qubits, f), raw = f(c).counts, m = mitigateReadout(raw, cal, { method: 'least-squares' }), keys = [...new Set([...Object.keys(raw), ...Object.keys(m.probabilities)])].sort(); return { out: T(['bits', 'measured', 'corrected'], keys.map((k) => [k, (raw[k] || 0) / p.shots, m.probabilities[k] || 0])) }; }, { out: OUT }),
  // ── IBM Quantum hardware ───────────────────────────────────────────────────────────────────────
  // These two are the only blocks in the project that leave this computer. They need credentials
  // saved in Settings → IBM Quantum, they say which machine they used, and they never pretend a
  // simulator is hardware.
  make('ibm_compile', 'Compile for an IBM machine', 'Run', 'chip', 'Take the circuit down to one IBM machine\u2019s own gates and wiring, and show the OpenQASM 3 that would be sent. Nothing is sent.',
    [P.text('backend', 'Machine', '', { hint: 'Leave empty for the least busy one' })],
    async ({ in: i, p, note, services }) => {
      const c = free(get(i.circuit)), ibm = await services.ibm();
      const out = await ibm.compile({ circuit: c.toJSON(), backend: p.backend || undefined });
      for (const n of out.notes) note(n);
      note(`Compiled for ${out.backend}: ${out.gates} gates, ${out.twoQubitGates} two-qubit, depth ${out.depth}`);
      return { out: T(['property', 'value'], [['machine', out.backend], ['qubits', out.qubits], ['gates', out.gates], ['two-qubit gates', out.twoQubitGates], ['depth', out.depth], ['native gates', out.basis.join(' ')]]), value: { qasm: out.qasm, backend: out.backend, depth: out.depth, twoQubitGates: out.twoQubitGates } };
    }, { out: [{ id: 'out', type: 'table', label: 'Report' }, V], effect: true, slow: true }),
  make('ibm_run', 'Run on IBM hardware', 'Run', 'cloud', 'Compile the circuit for one of your own IBM machines, send it, and wait for the measured counts. IBM charges your account for the time.',
    [SHOTS, P.text('backend', 'Machine', '', { hint: 'Leave empty for the least busy one' }), P.num('waitMinutes', 'Give up after (minutes)', 20, { min: 1, max: 600, advanced: true })],
    async ({ in: i, p, note, services, signal }) => {
      const c = measured(free(get(i.circuit)), note), ibm = await services.ibm();
      const job = await ibm.submit({ circuit: c.toJSON(), backend: p.backend || undefined, shots: p.shots, idempotencyKey: `flow-${c.name || 'circuit'}-${p.shots}-${Date.now()}` });
      note(`IBM job ${job.id} on ${job.backend}${job.reused ? ' (already sent earlier with the same key)' : ''}`);
      for (const n of job.notes || []) note(n);
      const r = await ibm.poll(job.id, { timeoutMs: p.waitMinutes * 60000, onUpdate: (s) => note(`job ${s.id}: ${s.state}`), sleep: (ms) => new Promise((res, rej) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); rej(new FlowError('Stopped. The job is still running at IBM.')); }, { once: true }); }) });
      // this block has no fallback port, so a result that fails the quality gate stops here
      if (r.should_fallback) throw new FlowError(`The result of job ${job.id} cannot be trusted: ${r.fallback_reason}`);
      for (const w of r.quality.warnings) note(w);
      note('Measured on real hardware: these counts carry that machine\u2019s noise and no seed reproduces them');
      return { out: countsTable(r.counts), value: { jobId: job.id, backend: job.backend, shots: r.shots, hardware: true, exact: false, quality: r.quality } };
    }, { out: [{ id: 'out', type: 'table', label: 'Counts' }, V], effect: true, slow: true }),
  make('random_bits', 'Random bits', 'Run', 'bolt', 'Coin flips from a simulated circuit. This is a seeded simulation, not a source of true randomness.', [P.num('bits', 'Bits per row', 8, { min: 1, max: 16 }), P.num('rows', 'Rows', 20, { min: 1, max: 10000 }), SEED], async ({ p, note }) => { const c = new Circuit(p.bits, p.bits, 'coins'); for (let q = 0; q < p.bits; q++) c.add('h', [q]); c.measureAll(); const rows = []; for (const [k, n] of Object.entries(routeRun(c.toJSON(), { shots: p.rows, seed: p.seed }).result.counts)) for (let j = 0; j < n; j++) rows.push(k); note('Do not use this for keys or passwords'); let s = p.seed || 1; const next = () => { s = (s * 48271) % 2147483647; return s / 2147483647; }; for (let k = rows.length - 1; k > 0; k--) { const j = Math.floor(next() * (k + 1)); [rows[k], rows[j]] = [rows[j], rows[k]]; } return { out: T(['row', 'bits', 'number'], rows.map((b, k) => [k + 1, b, parseInt(b, 2)])) }; }, { in: [], out: OUT, shape: 'store', source: true }),

  { id: 'spin_model', name: 'Spin model', group: 'Quantum studies', icon: 'layers', shape: 'store', about: 'Pauli terms of an Ising or Heisenberg chain.', in: [], out: [{ id: 'out', type: 'table', label: 'Terms' }], params: [P.pick('model', 'Model', [['ising', 'Ising in a field'], ['heisenberg', 'Heisenberg']]), P.num('sites', 'Sites', 4, { min: 2, max: 12 }), P.num('j', 'Coupling', 1), P.num('h', 'Field', 1), P.bool('ring', 'Closed ring', false)], run: async ({ p }) => { const h = p.model === 'ising' ? isingHamiltonian(p.sites, p.j, p.h, p.ring) : heisenbergHamiltonian(p.sites, p.j, 1, p.ring, p.h); return { out: T(['pauli', 'coefficient'], Object.entries(h)) }; } },
  { id: 'lowest_energy', name: 'Lowest energy', group: 'Quantum studies', icon: 'collapse', shape: 'task', about: 'The exact lowest energy of a table of Pauli terms (up to 10 qubits).', in: [{ id: 'in', type: 'table', label: 'Terms' }], out: OUT, params: [], run: async ({ in: i }) => { const n = String(i.in.rows[0]?.[col(i.in, 'pauli')] ?? '').length; if (!n || n > 10) throw new FlowError('This needs terms on 1 to 10 qubits'); const r = exactGroundState(obs(i.in, '', n)); return { out: T(['qubits', 'terms', 'energy'], [[n, i.in.rows.length, typeof r === 'number' ? r : r.energy]]) }; } },
  { id: 'vqe', name: 'Find lowest energy (VQE)', group: 'Quantum studies', icon: 'algo', shape: 'task', about: 'Train a circuit with parameters until its energy is as low as possible, next to the exact value.', in: [{ id: 'in', type: 'table', label: 'Terms' }, { id: 'circuit', type: 'circuit', label: 'Trial circuit', optional: true }], out: [{ id: 'out', type: 'table', label: 'Result' }, { id: 'history', type: 'table', label: 'History' }, { id: 'circuit', type: 'circuit', label: 'Trained circuit' }], slow: true, params: [P.num('layers', 'Layers', 2, { min: 1, max: 6, hint: 'Used when no trial circuit is connected' }), P.pick('optimizer', 'Optimiser', ['l-bfgs', 'nelder-mead', 'spsa', 'adam']), P.num('restarts', 'Starts', 2, { min: 1, max: 20 }), SEED], run: async ({ in: i, p }) => {
    const n = String(i.in.rows[0]?.[col(i.in, 'pauli')] ?? '').length; if (!n || n > 10) throw new FlowError('This needs terms on 1 to 10 qubits'); let a; if (i.circuit) { a = unmeasured(get(i.circuit)); if (!a.parameters().length) throw new FlowError('The trial circuit has no open parameters'); if (a.qubits !== n) throw new FlowError(`The trial circuit has ${a.qubits} qubits, but the terms act on ${n}`); } else { a = new Circuit(n, 0, 'trial'); let k = 0; for (let l = 0; l <= p.layers; l++) { for (let q = 0; q < n; q++) a.add('ry', [q], [`t${k++}`]); if (l < p.layers) for (let q = 0; q + 1 < n; q++) a.add('cx', [q, q + 1]); } }
    const r = vqe({ ansatz: a, observable: obs(i.in, '', n), optimizer: p.optimizer, restarts: p.restarts, seed: p.seed }); return { out: T(['energy', 'exact energy', 'error', 'evaluations', 'converged'], [[r.energy, r.exactEnergy, r.error, r.nfev, r.converged]]), history: T(['step', 'energy'], r.history.map((x) => [x.iter, x.energy])), circuit: circ(a.bind(r.parameters)) };
  } },
  { id: 'qaoa_graph', name: 'Split a network (QAOA)', group: 'Quantum studies', icon: 'branch', shape: 'task', about: 'Divide the points of a network into two groups that cut the most links, next to the best possible answer.', in: [{ id: 'in', type: 'table', label: 'Links' }], out: [{ id: 'out', type: 'table', label: 'Groups' }, { id: 'score', type: 'table', label: 'Score' }], slow: true, params: [P.col('from', 'From', 'from'), P.col('to', 'To', 'to'), P.col('weight', 'Weight', '', { required: false }), P.num('layers', 'Layers', 2, { min: 1, max: 6 }), SEED], run: async ({ in: i, p }) => {
    const t = i.in, a = col(t, p.from), b = col(t, p.to), w = isNull(p.weight) ? t.rows.map(() => 1) : numbers(t, col(t, p.weight)), pts = [...new Set(t.rows.flatMap((r) => [String(r[a]), String(r[b])]))]; if (pts.length < 2 || pts.length > 14) throw new FlowError(`This works for 2 to 14 points; the table has ${pts.length}`); const e = t.rows.map((r) => [pts.indexOf(String(r[a])), pts.indexOf(String(r[b]))]); if (e.some(([x, y]) => x === y)) throw new FlowError('A point is linked to itself');
    const r = qaoa({ edges: e, weights: w.map((x) => x ?? 0), n: pts.length, layers: p.layers, seed: p.seed }), s = r.bestBitstring; return { out: T(['point', 'group'], pts.map((x, k) => [x, s[pts.length - 1 - k] === '1' ? 'B' : 'A'])), score: T(['measure', 'value'], [['best cut found', r.bestCut], ['best possible cut', r.optimalCut], ['average cut of the circuit', r.expectedCut], ['chance of a best answer', r.probabilityOfOptimal], ['evaluations', r.nfev]]) };
  } },
  { id: 'molecule', name: 'Molecule energy', group: 'Quantum studies', icon: 'flask', shape: 'store', about: 'Hartree–Fock, UCCSD and exact energies in a small teaching basis (STO-3G).', in: [], out: OUT, slow: true, params: [P.pick('molecule', 'Molecule', [...Object.keys(MOLECULES), ['custom', 'My own atoms']], 'H2'), P.area('xyz', 'Atoms', 'H 0 0 0\nH 0 0 0.74', { when: { molecule: 'custom' }, hint: 'One per line: element x y z, in ångström' })], run: async ({ p, note }) => { const r = solveMolecule(p.molecule === 'custom' ? p.xyz : p.molecule); note('Teaching-scale numbers; the basis is too small for chemical predictions'); return { out: pairs(r) }; } },
  { id: 'bond_scan', name: 'Stretch a bond', group: 'Quantum studies', icon: 'chart', shape: 'store', about: 'Energy of a molecule as its size changes.', in: [], out: OUT, slow: true, params: [P.pick('molecule', 'Molecule', ['H2', 'HeH+', 'LiH'], 'H2'), P.text('factors', 'Size factors', '0.7, 0.85, 1, 1.15, 1.35, 1.6, 2, 2.5')], run: async ({ p }) => { const f = names(p.factors).map(Number); if (!f.length || f.some((x) => !(x > 0.2 && x < 10))) throw new FlowError('Factors must lie between 0.2 and 10'); const r = energyScan(p.molecule, f); return { out: T(['distance', 'hartree_fock', 'uccsd', 'exact'], r.map((x) => [x.distance ?? x.factor, x.hartreeFock, x.uccsd, x.fci])) }; } },
  { id: 'resources', name: 'Cost on an error-corrected machine', group: 'Quantum studies', icon: 'estimate', shape: 'task', about: 'Estimated qubits and time under a stated model. It is an estimate, not a quote.', in: CI, out: OUT, params: [P.pick('qubit', 'Qubit model', Object.values(QUBIT_MODELS).filter((q) => q.instructionSet === 'gate').map((q) => [q.id, q.name]))], run: async ({ in: i, p, note }) => { const r = estimateFromCircuit(free(get(i.circuit)), { qubitModel: p.qubit }); note(r.label); return { out: T(['measure', 'value'], [['physical qubits', r.physicalQubits], ['code distance', r.codeDistance], ['run time', r.runtimeText], ['logical qubits with layout', r.logicalQubitsLayout], ['logical depth', r.logicalDepth], ['T states', r.tStates]]) }; } },
  { id: 'code_error', name: 'Error-correcting code', group: 'Quantum studies', icon: 'shield', shape: 'store', about: 'Simulate a code and count how often the corrected answer is wrong.', in: [], out: OUT, slow: true, params: [P.pick('code', 'Code', Object.values(CODES).map((c) => [c.id, c.name]), 'surface'), P.text('distances', 'Distances', '3, 5'), P.text('rates', 'Error rates', '0.02, 0.05, 0.1, 0.15'), P.num('shots', 'Shots per point', 1000, { min: 10, max: 100000 }), SEED], run: async ({ p }) => { const d = names(p.distances).map(Number), ps = names(p.rates).map(Number); if (ps.some((x) => !(x > 0 && x <= 0.5))) throw new FlowError('Error rates must lie between 0 and 0.5'); const rows = [], para = CODES[p.code].parametric; if (para) for (const s of thresholdScan({ code: p.code, distances: d, ps, shots: p.shots, seed: p.seed }).series) for (const x of s.points) rows.push([s.distance, x.p, x.rate, x.stderr]); else for (const x of ps) { const r = logicalErrorRate({ code: p.code, p: x, shots: p.shots, seed: p.seed }); rows.push([r.distance ?? CODES[p.code].distance ?? null, x, r.rate, r.stderr]); } return { out: T(['distance', 'physical_rate', 'logical_rate', 'standard_error'], rows) }; } },
  { id: 'quantum_features', name: 'Quantum features', group: 'Quantum studies', icon: 'wand', shape: 'task', about: 'Load number columns into a simulated circuit and add its averages as new columns.', in: IN, out: OUT, params: [P.cols('columns', 'Columns', [], { required: true, hint: '2 to 6 number columns; scale them first' }), P.pick('map', 'Circuit', [['zz', 'with links between qubits'], ['z', 'single qubits only']]), P.num('reps', 'Repeats', 2, { min: 1, max: 4 })], run: async ({ in: i, p }) => { const t = i.in, idx = cols(t, p.columns), n = idx.length; if (n < 2 || n > 6) throw new FlowError('Choose 2 to 6 columns'); if (t.rows.length > 5000) throw new FlowError('This works for up to 5,000 rows'); const x = idx.map((k) => numbers(t, k)); let out = t; const f = t.rows.map((_, r) => { const v = x.map((c) => c[r]); if (v.includes(null)) throw new FlowError(`Row ${r + 1} has an empty cell`); const s = featureState(v, p.map, p.reps); return idx.map((_, q) => { let e = 0; for (let k = 0; k < s.length / 2; k++) e += (s[2 * k] ** 2 + s[2 * k + 1] ** 2) * ((k >> q) & 1 ? -1 : 1); return e; }); }); idx.forEach((_, q) => { out = withColumn(out, freeName(out.columns, `quantum_${q + 1}`), f.map((r) => r[q])); }); return { out }; } },
  { id: 'sansqrit_code', name: 'Sansqrit program', group: 'Quantum studies', icon: 'terminal', shape: 'task', about: 'Run a Sansqrit program in the native engine and collect what it prints.', in: [], out: OUT, slow: true, params: [P.area('source', 'Program', 'simulate(3, seed=7) {\n  let q = quantum_register(3)\n  H(q[0])\n  for i in range(2) { CNOT(q[i], q[i + 1]) }\n  print(measure_all(q, shots=100))\n}', { required: true })], run: async ({ p, services }) => { const r = await services.runEngine('run_sq', { source: p.source }); if (r.status !== 'pass') throw new FlowError(r.error?.message || r.error || `The program ended with "${r.status}"`); return { out: T(['line', 'text'], r.output.map((l, k) => [k + 1, l])) }; } },
];
