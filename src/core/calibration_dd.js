/**
 * src/core/calibration_dd.js — Live IBM Quantum calibration parser,
 * reference hardware calibration snapshots, and exact Dynamical Decoupling
 * (XY4 / CPMG / XX) scheduling pass.
 *
 * Isomorphic: runs in both Node.js and browser with zero dependencies.
 */
import { Circuit } from './circuit.js';

/** Reference calibration snapshots from published literature (clearly labeled as illustrative snapshots, not live telemetry). */
export const CALIBRATION_SNAPSHOTS = {
  ibm_heron_r2: {
    id: 'ibm_heron_r2',
    name: 'IBM Heron r2 (156q Reference Snapshot)',
    source: 'reference-snapshot',
    qubits: 156,
    medianT1Us: 195,
    medianT2Us: 145,
    medianReadoutError: 0.012,
    median1qError: 0.00028,
    median2qError: 0.0032,
    gate1qNs: 32,
    gate2qNs: 68,
    measureNs: 1300,
    basis: ['cz', 'id', 'rx', 'rz', 'rzz', 'sx', 'x'],
  },
  ibm_eagle_r3: {
    id: 'ibm_eagle_r3',
    name: 'IBM Eagle r3 (127q Reference Snapshot)',
    source: 'reference-snapshot',
    qubits: 127,
    medianT1Us: 240,
    medianT2Us: 130,
    medianReadoutError: 0.018,
    median1qError: 0.00035,
    median2qError: 0.0085,
    gate1qNs: 60,
    gate2qNs: 660,
    measureNs: 1400,
    basis: ['ecr', 'id', 'rz', 'sx', 'x'],
  },
  quantinuum_h2: {
    id: 'quantinuum_h2',
    name: 'Quantinuum H2-1 (56q Trapped-Ion Reference)',
    source: 'reference-snapshot',
    qubits: 56,
    medianT1Us: 1000000,
    medianT2Us: 250000,
    medianReadoutError: 0.0015,
    median1qError: 0.00003,
    median2qError: 0.0015,
    gate1qNs: 10000,
    gate2qNs: 200000,
    measureNs: 350000,
    basis: ['rz', 'rx', 'ry', 'rzz'],
  },
  quera_aquila: {
    id: 'quera_aquila',
    name: 'QuEra Neutral-Atom (256q Reference)',
    source: 'reference-snapshot',
    qubits: 256,
    medianT1Us: 2000000,
    medianT2Us: 100000,
    medianReadoutError: 0.01,
    median1qError: 0.0004,
    median2qError: 0.005,
    gate1qNs: 1000,
    gate2qNs: 2000,
    measureNs: 50000,
    basis: ['rx', 'ry', 'rz', 'cz'],
  },
};

function median(arr) {
  const nums = arr.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function toMicroseconds(val, unit = 'us') {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const u = String(unit || 'us').toLowerCase();
  if (u === 's') return n * 1e6;
  if (u === 'ms') return n * 1e3;
  if (u === 'ns') return n * 1e-3;
  return n; // us / µs
}

function toNanoseconds(val, unit = 'ns') {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const u = String(unit || 'ns').toLowerCase();
  if (u === 's') return n * 1e9;
  if (u === 'ms') return n * 1e6;
  if (u === 'us' || u === 'µs') return n * 1e3;
  return n;
}

/**
 * Parse live IBM Quantum `/backends/{name}/properties` JSON into a normalized
 * calibration summary and ready-to-use simulator noise model parameters.
 */
export function summarizeIbmProperties(props) {
  if (!props || typeof props !== 'object') throw new Error('Backend properties payload is empty.');
  const qubitsRaw = Array.isArray(props.qubits) ? props.qubits : [];
  const gatesRaw = Array.isArray(props.gates) ? props.gates : [];

  const t1s = [], t2s = [], roErrs = [], p01s = [], p10s = [], measNs = [];
  const perQubit = qubitsRaw.map((entries, q) => {
    const map = {};
    for (const item of Array.isArray(entries) ? entries : []) {
      if (item && item.name) map[item.name] = item;
    }
    const t1Us = map.T1 ? toMicroseconds(map.T1.value, map.T1.unit) : null;
    const t2Us = map.T2 ? toMicroseconds(map.T2.value, map.T2.unit) : null;
    const ro = map.readout_error ? Number(map.readout_error.value) : null;
    const p01 = map.prob_meas1_prep0 ? Number(map.prob_meas1_prep0.value) : ro;
    const p10 = map.prob_meas0_prep1 ? Number(map.prob_meas0_prep1.value) : ro;
    const mNs = map.readout_length ? toNanoseconds(map.readout_length.value, map.readout_length.unit) : null;
    if (t1Us != null) t1s.push(t1Us);
    if (t2Us != null) t2s.push(t2Us);
    if (ro != null) roErrs.push(ro);
    if (p01 != null) p01s.push(p01);
    if (p10 != null) p10s.push(p10);
    if (mNs != null) measNs.push(mNs);
    return { qubit: q, t1Us, t2Us, readoutError: ro, p01, p10 };
  });

  const err1q = [], err2q = [], dur1q = [], dur2q = [];
  const edgeErrors = [];
  for (const g of gatesRaw) {
    if (!g || !Array.isArray(g.qubits)) continue;
    const params = Array.isArray(g.parameters) ? g.parameters : [];
    const ge = params.find((p) => p.name === 'gate_error');
    const gl = params.find((p) => p.name === 'gate_length');
    const eVal = ge ? Number(ge.value) : null;
    const lNs = gl ? toNanoseconds(gl.value, gl.unit) : null;
    if (g.qubits.length === 1 && g.gate !== 'id' && g.gate !== 'rz' && g.gate !== 'reset') {
      if (eVal != null && eVal < 0.5) err1q.push(eVal);
      if (lNs != null && lNs > 0) dur1q.push(lNs);
    } else if (g.qubits.length === 2) {
      if (eVal != null && eVal < 0.5) {
        err2q.push(eVal);
        edgeErrors.push({ qubits: g.qubits.slice(0, 2), gate: g.gate, error: eVal, durationNs: lNs });
      }
      if (lNs != null && lNs > 0) dur2q.push(lNs);
    }
  }

  const medianT1Us = median(t1s) ?? 150;
  const medianT2Us = Math.min(2 * medianT1Us, median(t2s) ?? 100);
  const medianReadoutError = median(roErrs) ?? 0.015;
  const medianP01 = median(p01s) ?? medianReadoutError;
  const medianP10 = median(p10s) ?? medianReadoutError;
  const median1qError = median(err1q) ?? 0.0005;
  const median2qError = median(err2q) ?? 0.008;
  const gate1qNs = median(dur1q) ?? 40;
  const gate2qNs = median(dur2q) ?? 300;
  const measureNs = median(measNs) ?? 1200;

  return {
    backend: props.backend_name || 'ibm_backend',
    backendVersion: props.backend_version || null,
    lastUpdate: props.last_update_date || null,
    source: 'live-ibm-calibration',
    qubits: perQubit.length,
    medianT1Us,
    medianT2Us,
    medianReadoutError,
    medianP01,
    medianP10,
    median1qError,
    median2qError,
    gate1qNs,
    gate2qNs,
    measureNs,
    perQubit,
    worstEdges: edgeErrors.sort((a, b) => b.error - a.error).slice(0, 12),
    noiseModel: calibrationToNoiseModel({
      name: `${props.backend_name || 'IBM'} live calibration`,
      median1qError, median2qError, medianP01, medianP10,
      medianT1Us, medianT2Us, gate1qNs, gate2qNs, measureNs,
    }),
  };
}

/** Convert a calibration summary or snapshot into a Sansqrit Simulators & Noise custom model object. */
export function calibrationToNoiseModel(cal) {
  const t1 = (cal.medianT1Us ?? 150) * 1000; // ns
  const t2 = Math.min(2 * t1, (cal.medianT2Us ?? 100) * 1000); // ns
  return {
    name: cal.name || cal.backend || 'Calibration Noise Model',
    p1: Math.max(0, Math.min(0.5, Number(cal.median1qError ?? 0.0004))),
    p2: Math.max(0, Math.min(0.5, Number(cal.median2qError ?? 0.006))),
    p01: Math.max(0, Math.min(0.5, Number(cal.medianP01 ?? cal.medianReadoutError ?? 0.015))),
    p10: Math.max(0, Math.min(0.5, Number(cal.medianP10 ?? cal.medianReadoutError ?? 0.015))),
    t1,
    t2,
    g1: Number(cal.gate1qNs ?? 40),
    g2: Number(cal.gate2qNs ?? 300),
    gm: Number(cal.measureNs ?? 1200),
  };
}

const DD_SEQUENCES = {
  XY4: ['x', 'y', 'x', 'y'],  // X Y X Y = -I (exact identity up to global phase, suppresses X/Y/Z drift)
  CPMG: ['x', 'x'],           // X X = I (Carr-Purcell-Meiboom-Gill Hahn echo)
  XX: ['x', 'x'],
  YY: ['y', 'y'],
};

/**
 * Dynamical Decoupling (DD) Scheduling Pass:
 * Groups unitary gates into parallel time layers. Whenever a layer contains a
 * slow multi-qubit entangling gate, any active qubit that is idle during that
 * layer receives an exact-identity echo pulse sequence (XY4 or CPMG) to suppress
 * low-frequency Z dephasing and ZZ spectator crosstalk.
 */
export function applyDynamicalDecoupling(circuitJson, opts = {}) {
  const seqKey = String(opts.sequence || 'XY4').toUpperCase();
  const pulses = DD_SEQUENCES[seqKey] || DD_SEQUENCES.XY4;
  const c = Circuit.from(circuitJson);
  const n = c.qubits;

  // Determine which qubits participate in the circuit at all
  const active = new Set();
  for (const op of c.ops) for (const q of [...(op.qubits || []), ...(op.controls || [])]) active.add(q);

  // Pack ops into parallel layers greedily
  const layers = [];
  let cur = [], busy = new Set();
  const flush = () => { if (cur.length) { layers.push(cur); cur = []; busy = new Set(); } };
  for (const op of c.ops) {
    const qs = [...(op.qubits || []), ...(op.controls || [])];
    if (op.gate === 'barrier' || op.gate === 'measure' || op.gate === 'reset' || op.cond) {
      flush();
      layers.push([op]);
      continue;
    }
    if (qs.some((q) => busy.has(q))) flush();
    cur.push(op);
    for (const q of qs) busy.add(q);
  }
  flush();

  const outOps = [];
  let insertedPulses = 0;
  let idleWindowsProtected = 0;

  for (const layer of layers) {
    const hasEntangling = layer.some((op) => {
      const qs = [...(op.qubits || []), ...(op.controls || [])];
      return qs.length >= 2 && op.gate !== 'barrier';
    });
    for (const op of layer) outOps.push({ ...op });
    if (hasEntangling) {
      const usedInLayer = new Set();
      for (const op of layer) for (const q of [...(op.qubits || []), ...(op.controls || [])]) usedInLayer.add(q);
      for (const q of [...active].sort((a, b) => a - b)) {
        if (usedInLayer.has(q)) continue;
        idleWindowsProtected++;
        for (const gate of pulses) {
          outOps.push({ gate, qubits: [q] });
          insertedPulses++;
        }
      }
    }
  }

  return {
    circuit: { ...c.toJSON(), ops: outOps, meta: { ...(c.meta || {}), dynamicalDecoupling: seqKey } },
    sequence: seqKey,
    pulsesPerWindow: pulses.length,
    idleWindowsProtected,
    insertedPulses,
    exactIdentity: true,
    note: `Inserted ${insertedPulses} ${seqKey} decoupling pulses across ${idleWindowsProtected} idle spectator window(s); each pulse train equals ±I (unitary equivalence preserved).`,
  };
}
