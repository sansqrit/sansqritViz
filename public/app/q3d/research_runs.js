/** Bounded research runs for the 3D Lab. Numerical operations execute in the existing Rust process. */
export const RUN_KIND = 'quantum3d-research';
export const BASIS = 'q0 is the least-significant bit. Basis labels read q[n−1] … q0.';
export const LIMITS = Object.freeze({ qubits: 6, gates: 64, shots: 8192 });
export const UNITARY_GATES = Object.freeze({
  id: [1, 0], x: [1, 0], y: [1, 0], z: [1, 0], h: [1, 0], s: [1, 0], sdg: [1, 0], t: [1, 0], tdg: [1, 0],
  rx: [1, 1], ry: [1, 1], rz: [1, 1], p: [1, 1], u: [1, 3],
  cry: [2, 1], cx: [2, 0], cy: [2, 0], cz: [2, 0], ch: [2, 0], swap: [2, 0], cp: [2, 1], ccx: [3, 0],
});

const gate = (name, ...qubits) => ({ gate: name, qubits });
export const CIRCUIT_TEMPLATES = {
  bell: { name: 'Bell pair', qubits: 2, ops: [gate('h', 0), gate('cx', 0, 1)] },
  ghz: { name: 'GHZ state', qubits: 3, ops: [gate('h', 0), gate('cx', 0, 1), gate('cx', 1, 2)] },
  phase: { name: 'Y-axis state', qubits: 1, ops: [gate('h', 0), gate('s', 0)] },
  w: { name: 'W state', qubits: 3, ops: [gate('x', 0),
    { ...gate('cry', 0, 1), params: [2 * Math.acos(1 / Math.sqrt(3))] }, gate('cx', 1, 0),
    { ...gate('cry', 1, 2), params: [Math.PI / 2] }, gate('cx', 2, 1)] },
  dense: { name: 'Superdense coding · message 11', qubits: 2, ops: [
    gate('h', 0), gate('cx', 0, 1), gate('x', 0), gate('z', 0), gate('cx', 0, 1), gate('h', 0)] },
  walk: { name: 'Coined walk · two steps', qubits: 3, ops: [
    gate('h', 2), gate('ccx', 2, 0, 1), gate('x', 0), gate('x', 2), gate('ccx', 2, 0, 1), gate('x', 2),
    gate('h', 2), gate('ccx', 2, 0, 1), gate('x', 0), gate('x', 2), gate('ccx', 2, 0, 1), gate('x', 2)] },
  grover2: { name: 'Grover 2-qubit search · |11⟩', qubits: 2, ops: [
    gate('h', 0), gate('h', 1), gate('cz', 0, 1),
    gate('h', 0), gate('h', 1), gate('x', 0), gate('x', 1), gate('cz', 0, 1),
    gate('x', 0), gate('x', 1), gate('h', 0), gate('h', 1)] },
  qft3: { name: 'Quantum Fourier Transform · 3 qubits', qubits: 3, ops: [
    gate('h', 2), { ...gate('cp', 1, 2), params: [Math.PI / 2] }, { ...gate('cp', 0, 2), params: [Math.PI / 4] },
    gate('h', 1), { ...gate('cp', 0, 1), params: [Math.PI / 2] }, gate('h', 0), gate('swap', 0, 2)] },
  bv3: { name: 'Bernstein–Vazirani · secret 101', qubits: 4, ops: [
    gate('x', 3), gate('h', 0), gate('h', 1), gate('h', 2), gate('h', 3),
    gate('cx', 0, 3), gate('cx', 2, 3), gate('h', 0), gate('h', 1), gate('h', 2)] },
  teleport: { name: 'Unitary teleportation · Ry(π/3)', qubits: 3, ops: [
    { ...gate('ry', 0), params: [Math.PI / 3] }, gate('h', 1), gate('cx', 1, 2),
    gate('cx', 0, 1), gate('h', 0), gate('cx', 1, 2), gate('cz', 0, 2)] },
};
export const NOISE_CHANNELS = Object.freeze({
  depolarizing: 'Depolarizing', bit_flip: 'Bit flip', phase_flip: 'Phase flip',
  bit_phase_flip: 'Bit-phase flip', amplitude_damping: 'Amplitude damping', phase_damping: 'Phase damping',
});
export const DYNAMICS_TEMPLATES = {
  rabi: { name: 'Rabi oscillation', omega: 1, detuning: 0, frequency: 0, time: 12.5663706144, steps: 200, t1: 0, t2: 0, initial: 0 },
  relaxation: { name: 'Excited-state relaxation', omega: 0, detuning: 0, frequency: 0, time: 10, steps: 200, t1: 4, t2: 6, initial: 1 },
  ramsey_detuned: { name: 'Detuned damped Rabi (Δ=1.5)', omega: 2, detuning: 1.5, frequency: 0, time: 12, steps: 300, t1: 12, t2: 8, initial: 0 },
  dephasing: { name: 'Pure T2 dephasing (no T1)', omega: 1.2, detuning: 0.4, frequency: 0, time: 10, steps: 240, t1: 0, t2: 3, initial: 0 },
};

function numberIn(value, min, max, label, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${label} must be ${integer ? 'an integer ' : ''}between ${min} and ${max}.`);
  }
  return value;
}

export function validateCircuit(circuit) {
  if (!circuit || !Array.isArray(circuit.ops)) throw new Error('A circuit with an operations array is required.');
  const qubits = numberIn(circuit.qubits, 1, LIMITS.qubits, 'Qubits', true);
  if (circuit.ops.length > LIMITS.gates) throw new Error(`The snapshot runner accepts at most ${LIMITS.gates} gates.`);
  if (circuit.phase !== undefined && circuit.phase !== 0) {
    throw new Error('The snapshot model currently requires zero circuit-level global phase.');
  }
  const ops = circuit.ops.map((op, i) => {
    const name = String(op?.gate || '').toLowerCase();
    const arity = Object.hasOwn(UNITARY_GATES, name) ? UNITARY_GATES[name] : null;
    const label = `Gate ${i + 1} (${name || 'unnamed'})`;
    if (!arity || op.cond || op.condition || op.clbits?.length) {
      throw new Error(`${label} is outside the unitary snapshot model. Use the Circuit Composer for measurements, reset or classical control.`);
    }
    if (!Array.isArray(op.qubits) || op.qubits.length !== arity[0] || new Set(op.qubits).size !== arity[0]) {
      throw new Error(`${label} needs ${arity[0]} distinct wire(s).`);
    }
    const wires = op.qubits.map(q => numberIn(q, 0, qubits - 1, label + ' wire', true));
    const params = op.params ?? [];
    if (!Array.isArray(params) || params.length !== arity[1] || !params.every(Number.isFinite)) {
      throw new Error(`${label} needs ${arity[1]} finite parameter(s) in radians.`);
    }
    return { gate: name, qubits: wires, ...(params.length ? { params: [...params] } : {}) };
  });
  return { name: String(circuit.name || 'Untitled circuit').slice(0, 100), qubits, clbits: qubits, ops };
}

export function dynamicsArgs(input) {
  const t1 = numberIn(input.t1, 0, 10000, 'T1');
  const t2 = numberIn(input.t2, 0, 10000, 'T2');
  if (t1 && t2 > 2 * t1) throw new Error('T2 cannot exceed twice T1 for this Lindblad model.');
  const omega = numberIn(input.omega, -100, 100, 'Drive Ω');
  const detuning = numberIn(input.detuning, -100, 100, 'Detuning Δ');
  const frequency = numberIn(input.frequency, 0, 100, 'Drive modulation');
  const time = numberIn(input.time, 0.001, 1000, 'Duration');
  const steps = numberIn(input.steps, 100, 2000, 'RK4 steps', true);
  const rate = Math.max(Math.abs(omega) + Math.abs(detuning), frequency, t1 ? 1 / t1 : 0, t2 ? 1 / t2 : 0);
  if ((time / steps) * rate > 0.2) throw new Error('The time step is too large for the fastest model rate. Increase RK4 steps or shorten the duration.');
  return {
    qubits: 1, method: 'lindblad', hamiltonian: { Z: detuning / 2 }, drive: { X: omega / 2 },
    drive_frequency: frequency, initial_state: numberIn(input.initial, 0, 1, 'Initial basis state', true),
    time, steps, t1, t2,
  };
}

export function amplitudeRows(amplitudes, qubits) {
  if (!Array.isArray(amplitudes) || amplitudes.length !== 2 * 2 ** qubits || !amplitudes.every(Number.isFinite)) {
    throw new Error('The native statevector has the wrong dimensions or contains non-finite values.');
  }
  return Array.from({ length: 2 ** qubits }, (_, i) => {
    const [re, im] = amplitudes.slice(2 * i, 2 * i + 2);
    const probability = re * re + im * im;
    return { basis: i.toString(2).padStart(qubits, '0'), re, im, probability, phase: probability > 0 ? Math.atan2(im, re) : null };
  });
}

export function reducedQubit(amplitudes, qubits, selection) {
  numberIn(selection, 0, qubits - 1, 'Selected wire', true);
  const rows = amplitudeRows(amplitudes, qubits);
  const mask = 1 << selection;
  let p0 = 0, p1 = 0, re = 0, im = 0;
  for (let i = 0; i < rows.length; i++) {
    if (i & mask) continue;
    const a = rows[i], b = rows[i | mask];
    p0 += a.probability;
    p1 += b.probability;
    re += a.re * b.re + a.im * b.im;
    im += a.im * b.re - a.re * b.im;
  }
  const bloch = [2 * re, -2 * im, p0 - p1];
  const radius = Math.hypot(...bloch);
  const eigenvalues = [(p0 + p1 + radius) / 2, Math.max(0, (p0 + p1 - radius) / 2)];
  return {
    bloch, radius, eigenvalues, trace: p0 + p1,
    rho: [[[p0, 0], [re, im]], [[re, -im], [p1, 0]]],
    purity: p0 * p0 + p1 * p1 + 2 * (re * re + im * im),
    entropy: -eigenvalues.reduce((sum, p) => p > 0 ? sum + p * Math.log2(p) : sum, 0),
  };
}

/** Exact 2-qubit partial trace ρ_ab for any distinct pair (qa, qb) in a 2–6 qubit statevector. */
export function reducedTwoQubit(amplitudes, qubits, qa, qb) {
  if (qubits < 2) throw new Error('Two-qubit subsystem reduction requires at least two qubits.');
  numberIn(qa, 0, qubits - 1, 'First subsystem wire', true);
  numberIn(qb, 0, qubits - 1, 'Second subsystem wire', true);
  if (qa === qb) throw new Error('Select two distinct subsystem wires.');
  amplitudeRows(amplitudes, qubits);
  const re = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const im = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const nStates = 1 << qubits;
  const maskA = 1 << qa, maskB = 1 << qb;
  for (let i = 0; i < nStates; i++) {
    const ba = (i & maskA) ? 1 : 0, bb = (i & maskB) ? 1 : 0;
    const rowIdx = (ba << 1) | bb;
    const env = i & ~(maskA | maskB);
    const ar = amplitudes[2 * i], ai = amplitudes[2 * i + 1];
    for (let colIdx = 0; colIdx < 4; colIdx++) {
      const j = env | ((colIdx & 2) ? maskA : 0) | ((colIdx & 1) ? maskB : 0);
      const br = amplitudes[2 * j], bi = amplitudes[2 * j + 1];
      re[rowIdx][colIdx] += ar * br + ai * bi;
      im[rowIdx][colIdx] += ai * br - ar * bi;
    }
  }
  const trace = re[0][0] + re[1][1] + re[2][2] + re[3][3];
  let purity = 0;
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) purity += re[r][c] * re[r][c] + im[r][c] * im[r][c];
  return { qa, qb, re, im, trace, purity };
}

/** Generate a standalone, formula-safe, offline HTML publication report for a verified Research Studio run. */
export function buildResearchHtmlReport(run, checkpointIdx = null) {
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const { manifest, snapshots, artifacts } = run.result;
  const idx = checkpointIdx === null ? snapshots.length - 1 : Math.max(0, Math.min(snapshots.length - 1, checkpointIdx));
  const isCircuit = manifest.input.kind === 'circuit';
  let bodyTable = '';
  if (isCircuit) {
    const rows = amplitudeRows(snapshots[idx].amplitudes, manifest.input.circuit.qubits);
    bodyTable = `<h2>Statevector Checkpoint ${idx} / ${snapshots.length - 1}</h2>
      <table><thead><tr><th>Basis</th><th>Real</th><th>Imaginary</th><th>Probability</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>|${esc(r.basis)}⟩</td><td>${r.re.toPrecision(6)}</td><td>${r.im.toPrecision(6)}</td><td>${r.probability.toPrecision(6)}</td></tr>`).join('')}
      </tbody></table>
      <h2>OpenQASM 3.0</h2><pre>${esc(artifacts.qasm)}</pre>`;
  } else {
    bodyTable = `<h2>Lindblad Dynamics Time Series (${snapshots.length} checkpoints)</h2>
      <p>Final trace: ${artifacts.refined.trace.toPrecision(6)} · Final step-refinement Δ⟨Z⟩: ${artifacts.finalZDifference.toExponential(3)}</p>
      <table><thead><tr><th>Checkpoint</th><th>Time (µs)</th><th>⟨Z⟩</th><th>P(|1⟩)</th><th>Purity</th></tr></thead><tbody>
      ${snapshots.filter((_, i) => i % Math.max(1, Math.floor(snapshots.length / 40)) === 0 || i === snapshots.length - 1)
        .map(r => `<tr><td>${r.sequence}</td><td>${r.time.value.toPrecision(5)}</td><td>${r.z.toPrecision(6)}</td><td>${((1 - r.z) / 2).toPrecision(6)}</td><td>${r.purity.toPrecision(6)}</td></tr>`).join('')}
      </tbody></table>`;
  }
  const noteBlock = manifest.note ? `<h2>Researcher Note</h2><p>${esc(manifest.note)}</p>` : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(run.name)} — Sansqrit Visual Report</title>
<style>body{font-family:system-ui,sans-serif;max-width:920px;margin:28px auto;padding:0 18px;color:#0f172a;line-height:1.5}
h1,h2{margin-top:22px}table{border-collapse:collapse;width:100%;font-size:13px;font-family:ui-monospace,monospace}
th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#f1f5f9}
pre{background:#f8fafc;border:1px solid #cbd5e1;padding:10px;border-radius:6px;overflow:auto;font-size:12px}
.meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 16px;background:#f8fafc;border:1px solid #cbd5e1;padding:12px;border-radius:8px;font-size:13px}</style></head>
<body><h1>${esc(run.name)}</h1>
<div class="meta">
  <div><strong>Run ID:</strong> ${esc(run.id)}</div><div><strong>Backend:</strong> ${esc(manifest.backend)}</div>
  <div><strong>Engine:</strong> ${esc(manifest.engineVersion || 'Rust')}</div><div><strong>Completed:</strong> ${esc(manifest.completedAt)}</div>
  <div><strong>Experiment Hash:</strong> ${esc(manifest.experimentVersion)}</div><div><strong>Payload Checksum:</strong> ${esc(manifest.payloadChecksum)}</div>
</div>${noteBlock}
<h2>Model Assumptions &amp; Warnings</h2><ul>${(manifest.warnings || []).map(w => `<li>${esc(w)}</li>`).join('')}</ul>
${bodyTable}</body></html>`;
}

export function zzCorrelations(amplitudes, qubits) {
  const rows = amplitudeRows(amplitudes, qubits);
  const values = rows.map((row, i) => ({
    p: row.probability, z: Array.from({ length: qubits }, (_, q) => i & (1 << q) ? -1 : 1),
  }));
  const means = Array.from({ length: qubits }, (_, q) => values.reduce((sum, row) => sum + row.p * row.z[q], 0));
  const correlations = [];
  for (let a = 0; a < qubits; a++) {
    for (let b = a + 1; b < qubits; b++) {
      const zz = values.reduce((sum, row) => sum + row.p * row.z[a] * row.z[b], 0);
      correlations.push({ a, b, zz, connected: zz - means[a] * means[b] });
    }
  }
  return correlations;
}

export async function callNative(api, operation, args) {
  const response = await api.post('/api/v4/engine/' + operation, args);
  if (!response?.result) throw new Error('The native engine did not return a result.');
  return response.result;
}

export async function sha256(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return 'sha256:' + Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

export async function verifyResearchRun(run) {
  const { manifest, snapshots, artifacts } = run?.result || {};
  if (run?.kind !== RUN_KIND || manifest?.schemaVersion !== 1 || manifest.runId !== run.id ||
      !Array.isArray(snapshots) || !snapshots.length || snapshots.some((s, i) => s.sequence !== i)) {
    throw new Error('The saved run is incomplete or its checkpoint sequence is invalid.');
  }
  if (manifest.experimentVersion !== await sha256(manifest.input) ||
      manifest.payloadChecksum !== await sha256({ manifest: { ...manifest, payloadChecksum: undefined }, snapshots, artifacts })) {
    throw new Error('The saved run checksum does not match. Its scientific data cannot be loaded.');
  }
  return run;
}

export async function executeResearchRun(api, draft, appVersion, progress, signal, onCheckpoint) {
  const checkActive = () => { signal?.throwIfAborted(); };
  const runId = 'q3d_' + globalThis.crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const started = performance.now();
  let input, snapshots, artifacts, backend, engineVersion, seed, shots, exact, warnings, experimentVersion;
  if (draft.kind === 'circuit') {
    const circuit = validateCircuit(draft.circuit);
    shots = numberIn(draft.shots, 1, LIMITS.shots, 'Shots', true);
    seed = numberIn(draft.seed, 0, 4294967295, 'Seed', true);
    const noise = numberIn(draft.noise, 0, 0.2, 'Noise probability');
    const noiseChannel = draft.noiseChannel ?? 'depolarizing';
    if (!Object.hasOwn(NOISE_CHANNELS, noiseChannel)) throw new Error('Select a supported noise channel.');
    input = { kind: 'circuit', circuit, shots, seed, noise, noiseChannel };
    experimentVersion = await sha256(input);
    checkActive();
    progress('Validating and exporting OpenQASM 3');
    const qasm = await callNative(api, 'export_circuit', { format: 'qasm3', circuit });
    engineVersion = qasm.manifest?.engine;
    snapshots = [];
    for (let step = 0; step <= circuit.ops.length; step++) {
      checkActive();
      progress(`Computing state checkpoint ${step + 1} of ${circuit.ops.length + 1}`);
      const state = await callNative(api, 'statevector', { circuit: { ...circuit, ops: circuit.ops.slice(0, step) } });
      const norm = amplitudeRows(state.amplitudes, circuit.qubits).reduce((sum, row) => sum + row.probability, 0);
      if (Math.abs(norm - 1) > 1e-9) throw new Error(`Checkpoint ${step} failed normalization (sum ${norm}).`);
      snapshots.push({ sequence: step, time: { value: step, unit: 'gate index' }, recordedAt: new Date().toISOString(),
        operation: circuit.ops[step - 1]?.gate ?? null, amplitudes: state.amplitudes, norm, engineMs: state.ms });
      checkActive();
      onCheckpoint?.({ schemaVersion: 1, runId, experimentVersion, sequence: step, total: circuit.ops.length + 1,
        recordedAt: snapshots[step].recordedAt, time: snapshots[step].time, operation: snapshots[step].operation, norm });
      backend = state.backend;
    }
    checkActive();
    progress('Sampling the final state');
    const sampled = await callNative(api, 'sample', { circuit, seed, shots });
    let noisy = null;
    if (noise) {
      checkActive();
      progress('Computing the noisy final density summary');
      noisy = await callNative(api, 'density', { circuit, noise: { [noiseChannel]: noise } });
      if (!Number.isFinite(noisy.trace) || Math.abs(noisy.trace - 1) > 1e-9) throw new Error('The noisy density run failed its trace check.');
    }
    artifacts = { qasm: qasm.text, sampling: sampled, noisy };
    exact = true;
    warnings = ['Circuit checkpoints are ideal floating-point states. Counts are sampled at the final checkpoint.', 'A reduced one-qubit state omits global correlations.', ...(noise ? [NOISE_CHANNELS[noiseChannel] + ' is applied after each gate to its participating qubits. The engine returns up to 32 noisy outcomes.'] : [])];
  } else if (draft.kind === 'dynamics') {
    const args = dynamicsArgs(draft.dynamics);
    input = { kind: 'dynamics', name: draft.dynamics.name, args };
    experimentVersion = await sha256(input);
    checkActive();
    progress('Integrating the Lindblad model with fixed-step RK4');
    const native = await callNative(api, 'function_catalog', { get: 'open_system' });
    engineVersion = native.version;
    checkActive();
    const coarse = await callNative(api, 'open_system', args);
    checkActive();
    progress('Repeating the solve at half the integration step');
    const refinedArgs = { ...args, steps: args.steps * 2 };
    const refined = await callNative(api, 'open_system', refinedArgs);
    if (!Array.isArray(coarse.series) || !Number.isFinite(coarse.series.at(-1)?.z?.[0]) ||
      !Number.isFinite(refined.trace) || Math.abs(refined.trace - 1) > 1e-8 ||
      !Array.isArray(refined.series) || !refined.series.length ||
      !refined.series.every(row => Number.isFinite(row.t) && Number.isFinite(row.z?.[0]) &&
        Math.abs(row.z[0]) <= 1 + 1e-8 && Number.isFinite(row.purity) && row.purity >= 0.5 - 1e-8 && row.purity <= 1 + 1e-8)) {
      throw new Error('The refined solver output failed trace or one-qubit observable bounds.');
    }
    snapshots = refined.series.map((row, sequence) => ({ sequence, time: { value: row.t, unit: 'µs' },
      recordedAt: new Date().toISOString(), z: row.z[0], purity: row.purity }));
    const finalZDifference = Math.abs(coarse.series.at(-1).z[0] - snapshots.at(-1).z);
    artifacts = { coarse, refined, refinedArgs, finalZDifference };
    backend = 'Rust open_system · Lindblad RK4';
    exact = false;
    warnings = ['Numerical integration with ℏ = 1. Frequencies are angular rates in rad/µs.', 'The refinement difference is for final ⟨Z⟩. It is not a global error bound.', 'This engine returns ⟨Z⟩ and purity at each checkpoint, with no transverse components or full density matrix.'];
  } else {
    throw new Error('Select a supported research workflow.');
  }
  checkActive();
  const note = String(draft.note || '').trim().slice(0, 600);
  const manifest = {
    schemaVersion: 1, runId, experimentVersion, input, backend, engineVersion: engineVersion ?? null, appVersion,
    precision: 'float64', runtime: { platform: globalThis.navigator?.platform || null }, representation: input.kind === 'circuit' ? 'complex128 statevector' : 'Lindblad observables',
    basisOrder: BASIS, startedAt, completedAt: new Date().toISOString(), durationMs: performance.now() - started,
    seed: seed ?? null, shots: shots ?? null, exact, warnings, ...(note ? { note } : {}),
  };
  manifest.payloadChecksum = await sha256({ manifest, snapshots, artifacts });
  checkActive();
  const name = input.kind === 'circuit' ? input.circuit.name : input.name;
  return { id: runId, kind: RUN_KIND, name, status: 'completed', backend, engine: 'rust', exact,
    startedAt, durationMs: manifest.durationMs, seed, shots, summary: `${snapshots.length} checkpoints`,
    source: { path: '#/quantum3d' }, result: { manifest, snapshots, artifacts } };
}
