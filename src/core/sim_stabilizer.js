/**
 * src/core/sim_stabilizer.js — Aaronson–Gottesman (CHP) stabilizer simulator.
 *
 * Simulates Clifford circuits exactly in polynomial time, so thousands of
 * qubits are fine. The state is a tableau of 2n Pauli rows (n destabilizers,
 * then n stabilizers) plus one scratch row; each row stores its X and Z bits
 * packed 32 per Uint32Array word and a sign. Row (x, z) = (1, 1) on a qubit
 * means the Hermitian Pauli Y.
 *
 * Gates: instead of hand-written update rules per gate, every 1- or 2-qubit
 * operation is turned into its conjugation table P → U P U† (16 entries at
 * most) computed from the gate's actual matrix. That covers every Clifford in
 * the gate library (h s sdg x y z sx sxdg cx cy cz swap iswap ecr dcx …),
 * rotations by multiples of π/2, and any other 1-/2-qubit op whose matrix
 * happens to be Clifford; anything else throws a NonCliffordError naming the
 * operation. Nothing is approximated.
 *
 * Sampling: signs are kept as affine functions over GF(2) of one fresh random
 * bit per non-deterministic measurement. A single pass over the circuit then
 * yields every classical bit as such a function and shots are drawn by
 * plugging in random bits, with no need to re-run the tableau per shot. This
 * also covers reset and Pauli corrections conditioned on a single classical
 * bit (teleportation, syndrome feed-forward). Circuits with other kinds of
 * classical control are re-simulated shot by shot.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef, opMatrix } from './gates.js';
import { rng, mul, dagger, kronLow, identity, cmat } from './linalg.js';
import { isDynamic } from './statevector.js';

export class StabilizerError extends Error {
  constructor(message) { super(message); this.name = 'StabilizerError'; }
}

/** Thrown when a circuit contains an operation that is not Clifford. `.opIndex`, `.op` identify it. */
export class NonCliffordError extends StabilizerError {
  constructor(message, opIndex, op) {
    super(message);
    this.name = 'NonCliffordError';
    this.opIndex = opIndex;
    this.op = op;
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function prepare(circuit, params) {
  const c = Circuit.from(circuit);
  c.validate();
  return c.bind(params || {});
}

function popcount(v) {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// ── Clifford conjugation tables ──────────────────────────────────────────────
// Pauli code per qubit: bit 0 = x, bit 1 = z  →  0:I 1:X 2:Z 3:Y
const PAULI_BY_CODE = [identity(2), cmat(2, [0, 1, 1, 0]), cmat(2, [1, 0, 0, -1]), cmat(2, [0, [0, -1], [0, 1], 0])];
const PAULI_MATRICES = {
  1: PAULI_BY_CODE,
  2: Array.from({ length: 16 }, (_, code) => kronLow(PAULI_BY_CODE[code & 3], PAULI_BY_CODE[code >> 2])),
};
const ACTION_CACHE = new Map();

/**
 * Conjugation table of a 1- or 2-qubit op: for input Pauli code a (2 bits per
 * qubit, qubit j of the op in bits 2j, 2j+1) `out[a]` is the output code and
 * `flip[a]` is 1 when U P U† = −P'. Returns null when the op is not Clifford.
 */
function cliffordAction(op) {
  const qubits = [...op.qubits, ...(op.controls || [])];
  const k = qubits.length;
  if (k > 2) return null;
  const cacheable = op.gate !== 'unitary';
  const key = cacheable ? `${op.gate}|${(op.params || []).join(',')}|${(op.controls || []).length}` : null;
  if (cacheable && ACTION_CACHE.has(key)) {
    const hit = ACTION_CACHE.get(key);
    return hit ? { ...hit, qubits } : null;
  }
  const u = opMatrix(op), ud = dagger(u);
  const d = 1 << k, count = 1 << (2 * k);
  const paulis = PAULI_MATRICES[k];
  const out = new Uint8Array(count), flip = new Uint8Array(count);
  let ok = true, pauliOnly = true;
  for (let a = 0; a < count && ok; a++) {
    const image = mul(mul(u, paulis[a]), ud);
    let found = false;
    for (let b = 0; b < count; b++) {
      // tr(P_b · image) / d is ±1 for the matching Pauli and 0 for the others
      const p = paulis[b];
      let re = 0, im = 0;
      for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
        const pr = p[2 * (i * d + j)], pi = p[2 * (i * d + j) + 1], cr = image[2 * (j * d + i)], ci = image[2 * (j * d + i) + 1];
        re += pr * cr - pi * ci; im += pr * ci + pi * cr;
      }
      re /= d; im /= d;
      if (Math.abs(Math.abs(re) - 1) < 1e-7 && Math.abs(im) < 1e-7) { out[a] = b; flip[a] = re < 0 ? 1 : 0; found = true; break; }
    }
    if (!found) ok = false;
    else if (out[a] !== a) pauliOnly = false;
  }
  const action = ok ? { k, out, flip, pauliOnly } : null;
  if (cacheable) ACTION_CACHE.set(key, action);
  return action ? { ...action, qubits } : null;
}

function describeOp(op) {
  const params = op.params && op.params.length ? `(${op.params.map(p => Number(p.toPrecision(6))).join(', ')})` : '';
  const controls = op.controls && op.controls.length ? ` controlled by [${op.controls.join(', ')}]` : '';
  return `${op.gate}${params} on qubit${op.qubits.length > 1 ? 's' : ''} [${op.qubits.join(', ')}]${controls}`;
}

/** Compile a bound circuit into tableau steps; throws NonCliffordError at the first unsupported op. */
function compile(c) {
  const steps = [];
  c.ops.forEach((op, index) => {
    const g = gateDef(op.gate);
    if (g.kind === 'barrier' || g.kind === 'delay') return;
    const cond = op.cond ? { bits: op.cond.bits.slice(), value: op.cond.value } : null;
    if (g.kind === 'measure') { steps.push({ type: 'measure', qubit: op.qubits[0], bit: op.clbits[0], cond }); return; }
    if (g.kind === 'reset') { steps.push({ type: 'reset', qubit: op.qubits[0], cond }); return; }
    const action = cliffordAction(op);
    if (!action) {
      const width = op.qubits.length + (op.controls ? op.controls.length : 0);
      const why = width > 2 ? `it acts on ${width} qubits (only 1- and 2-qubit Clifford gates are supported)` : 'its matrix does not map Pauli operators to Pauli operators';
      throw new NonCliffordError(`Operation ${index} (${describeOp(op)}) is not a Clifford gate: ${why}. The stabilizer backend simulates Clifford circuits only; use the statevector, MPS or sparse backend for this circuit.`, index, op);
    }
    steps.push({ type: 'gate', action, cond });
  });
  return steps;
}

/** Can the whole run be done in one pass with affine sign tracking? */
function affineCapable(steps) {
  for (const step of steps) {
    if (!step.cond) continue;
    if (step.type !== 'gate' || !step.action.pauliOnly || step.cond.bits.length !== 1) return false;
  }
  return true;
}

// ── tableau ──────────────────────────────────────────────────────────────────
/**
 * CHP tableau. Sign of row r is the bit vector sign[r·sw … r·sw+sw−1]: bit 0 is
 * the constant term, bit v+1 the coefficient of random variable v (affine mode).
 */
class Tableau {
  constructor(n, signWords) {
    this.n = n;
    this.W = Math.max(1, (n + 31) >>> 5);
    this.sw = signWords;
    const rows = 2 * n + 1;
    this.x = new Uint32Array(rows * this.W);
    this.z = new Uint32Array(rows * this.W);
    this.sign = new Uint32Array(rows * signWords);
    this.nvars = 0;
    for (let i = 0; i < n; i++) {
      this.x[i * this.W + (i >>> 5)] = 1 << (i & 31);            // destabilizer i = X_i
      this.z[(n + i) * this.W + (i >>> 5)] = 1 << (i & 31);      // stabilizer i   = Z_i
    }
  }

  /** Words of the sign vectors that can be non-zero so far. */
  usedSignWords() { return Math.min(this.sw, (this.nvars + 1 + 31) >>> 5); }

  /** Apply a conjugation table; when `indicator` is given the sign flips are multiplied by that affine bit. */
  applyAction(action, indicator = null) {
    const { n, W, sw, x, z, sign } = this;
    const { out, flip, qubits } = action;
    const used = indicator ? this.usedSignWords() : 0;
    const flipRow = (r) => {
      if (!indicator) { sign[r * sw] ^= 1; return; }
      for (let w = 0; w < used; w++) sign[r * sw + w] ^= indicator[w];
    };
    if (action.k === 1) {
      const w0 = qubits[0] >>> 5, m0 = 1 << (qubits[0] & 31);
      for (let r = 0; r < 2 * n; r++) {
        const o = r * W + w0;
        const code = ((x[o] & m0) ? 1 : 0) | ((z[o] & m0) ? 2 : 0);
        if (!code) continue;
        const next = out[code];
        if (next !== code) {
          if (next & 1) x[o] |= m0; else x[o] &= ~m0;
          if (next & 2) z[o] |= m0; else z[o] &= ~m0;
        }
        if (flip[code]) flipRow(r);
      }
      return;
    }
    const w0 = qubits[0] >>> 5, m0 = 1 << (qubits[0] & 31), w1 = qubits[1] >>> 5, m1 = 1 << (qubits[1] & 31);
    for (let r = 0; r < 2 * n; r++) {
      const o0 = r * W + w0, o1 = r * W + w1;
      const code = ((x[o0] & m0) ? 1 : 0) | ((z[o0] & m0) ? 2 : 0) | ((x[o1] & m1) ? 4 : 0) | ((z[o1] & m1) ? 8 : 0);
      if (!code) continue;
      const next = out[code];
      if (next !== code) {
        if (next & 1) x[o0] |= m0; else x[o0] &= ~m0;
        if (next & 2) z[o0] |= m0; else z[o0] &= ~m0;
        if (next & 4) x[o1] |= m1; else x[o1] &= ~m1;
        if (next & 8) z[o1] |= m1; else z[o1] &= ~m1;
      }
      if (flip[code]) flipRow(r);
    }
  }

  /** Row h ← row h · row i (Pauli product with the correct sign). */
  rowsum(h, i) {
    const { W, sw, x, z, sign } = this;
    const ho = h * W, io = i * W;
    // two bit-planes counting, per bit position, the power of i picked up (mod 4)
    let low = 0, high = 0;
    for (let w = 0; w < W; w++) {
      const x1 = x[ho + w], z1 = z[ho + w], x2 = x[io + w], z2 = z[io + w];
      const nx = x1 ^ x2, nz = z1 ^ z2;
      const x1z2 = x1 & z2;
      const anti = (x2 & z1) ^ x1z2;
      high ^= (low ^ nx ^ nz ^ x1z2) & anti;
      low ^= anti;
      x[ho + w] = nx; z[ho + w] = nz;
    }
    const power = (popcount(low) + 2 * popcount(high)) & 3;   // even for commuting rows
    const used = this.usedSignWords();
    for (let w = 0; w < used; w++) sign[h * sw + w] ^= sign[i * sw + w];
    if (power & 2) sign[h * sw] ^= 1;
  }

  /**
   * Measure qubit q in the Z basis. Returns the outcome as a sign vector
   * (Uint32Array(sw)): bit 0 constant, other bits random variables. With a
   * `rand` function the random outcome is drawn immediately (concrete mode);
   * without one a fresh random variable is allocated (affine mode).
   */
  measure(q, rand = null) {
    const { n, W, sw, x, z, sign } = this;
    const w0 = q >>> 5, m0 = 1 << (q & 31);
    let p = -1;
    for (let r = n; r < 2 * n; r++) if (x[r * W + w0] & m0) { p = r; break; }
    if (p >= 0) {
      for (let r = 0; r < 2 * n; r++) if (r !== p && (x[r * W + w0] & m0)) this.rowsum(r, p);
      const d = p - n;
      for (let w = 0; w < W; w++) { x[d * W + w] = x[p * W + w]; z[d * W + w] = z[p * W + w]; x[p * W + w] = 0; z[p * W + w] = 0; }
      for (let w = 0; w < sw; w++) { sign[d * sw + w] = sign[p * sw + w]; sign[p * sw + w] = 0; }
      z[p * W + w0] = m0;
      if (rand) { if (rand() < 0.5) sign[p * sw] = 1; } else {
        const bit = this.nvars + 1;
        this.nvars++;
        sign[p * sw + (bit >>> 5)] = 1 << (bit & 31);
      }
      return sign.slice(p * sw, p * sw + sw);
    }
    const s = 2 * n;
    for (let w = 0; w < W; w++) { x[s * W + w] = 0; z[s * W + w] = 0; }
    for (let w = 0; w < sw; w++) sign[s * sw + w] = 0;
    for (let i = 0; i < n; i++) if (x[i * W + w0] & m0) this.rowsum(s, i + n);
    return sign.slice(s * sw, s * sw + sw);
  }

  /** Measure q and flip it back to |0⟩ when the outcome was 1. */
  reset(q, rand = null) {
    const outcome = this.measure(q, rand);
    const { n, W, sw, z, sign } = this;
    const w0 = q >>> 5, m0 = 1 << (q & 31);
    const used = this.usedSignWords();
    // X_q conjugation flips the sign of every row with a Z (or Y) on q
    for (let r = 0; r < 2 * n; r++) if (z[r * W + w0] & m0) for (let w = 0; w < used; w++) sign[r * sw + w] ^= outcome[w];
  }

  /** Stabilizer generators as strings "+XZI…" (qubit 0 is the rightmost character). Signs must be constants. */
  stabilizerStrings() {
    const { n, W, sw, x, z, sign } = this;
    const out = [];
    const chars = new Array(n);
    for (let r = n; r < 2 * n; r++) {
      for (let q = 0; q < n; q++) {
        const xb = (x[r * W + (q >>> 5)] >>> (q & 31)) & 1, zb = (z[r * W + (q >>> 5)] >>> (q & 31)) & 1;
        chars[n - 1 - q] = xb ? (zb ? 'Y' : 'X') : (zb ? 'Z' : 'I');
      }
      out.push((sign[r * sw] & 1 ? '-' : '+') + chars.join(''));
    }
    return out;
  }
}

function condValue(cond, clreg) {
  let v = 0;
  cond.bits.forEach((b, j) => { if (clreg[b]) v += Math.pow(2, j); });
  return v;
}

/** One concrete run of the steps. Returns the tableau and the classical register. */
function runConcrete(n, clbits, steps, rand, skipMeasurements = false) {
  const tab = new Tableau(n, 1);
  const clreg = new Uint8Array(Math.max(1, clbits));
  for (const step of steps) {
    if (step.cond && condValue(step.cond, clreg) !== step.cond.value) continue;
    if (step.type === 'gate') tab.applyAction(step.action);
    else if (step.type === 'measure') { if (!skipMeasurements) clreg[step.bit] = tab.measure(step.qubit, rand)[0] & 1; }
    else tab.reset(step.qubit, rand);
  }
  return { tab, clreg };
}

// ── public API ───────────────────────────────────────────────────────────────
/**
 * Can this circuit be simulated by the stabilizer backend?
 * @param {Circuit|object} circuit
 * @param {object} [params] values for symbolic parameters
 * @returns {{ ok: boolean, reason: string, firstNonClifford: null | { index: number, gate: string, qubits: number[], params: number[] }, sampling: 'single-pass'|'per-shot'|null }}
 *   `index` refers to the expanded op list (custom gates inlined). `sampling`
 *   tells whether shots come from one tableau pass or need one pass per shot.
 */
export function canSimulate(circuit, params) {
  let c;
  try { c = prepare(circuit, params); } catch (e) { return { ok: false, reason: `Circuit is not runnable: ${e.message}`, firstNonClifford: null, sampling: null }; }
  try {
    const steps = compile(c);
    const single = affineCapable(steps);
    return { ok: true, reason: 'All operations are Clifford gates, measurements or resets.', firstNonClifford: null, sampling: single ? 'single-pass' : 'per-shot' };
  } catch (e) {
    if (!(e instanceof NonCliffordError)) throw e;
    return { ok: false, reason: e.message, firstNonClifford: { index: e.opIndex, gate: e.op.gate, qubits: [...e.op.qubits, ...(e.op.controls || [])], params: (e.op.params || []).slice() }, sampling: null };
  }
}

/**
 * Stabilizer generators of the circuit's final state, as n strings such as
 * "+XXX", "-ZZI" (same convention as statevector.expectationPauli: the last
 * character acts on qubit 0). The state is the simultaneous +1 eigenstate of
 * the signed operators.
 *
 * For a static circuit the terminal measurements are ignored (state just
 * before measurement). For a dynamic circuit one trajectory is run with `seed`.
 * @param {Circuit|object} circuit
 * @param {{ params?: object, seed?: number }} [opts]
 * @returns {string[]}
 */
export function stabilizers(circuit, opts = {}) {
  const c = prepare(circuit, opts.params);
  const steps = compile(c);
  const dynamic = isDynamic(c);
  return runConcrete(c.qubits, c.clbits, steps, rng(opts.seed ?? 1), !dynamic).tab.stabilizerStrings();
}

/**
 * Run a Clifford circuit on the stabilizer backend.
 *
 * @param {Circuit|object} circuit
 * @param {{ shots?: number, seed?: number, params?: object }} [opts]
 * @returns {{
 *   backend: 'stabilizer', qubits: number, clbits: number, shots: number, dynamic: boolean,
 *   counts: Record<string, number>, measured: boolean,
 *   probabilities: null,
 *   state: { stabilizers: string[] } | null,   // generators before terminal measurement (≤ 64 qubits, static circuits)
 *   sampling: 'single-pass'|'per-shot', randomBits: number, memoryBytes: number, notes: string[], elapsedMs: number
 * }}
 * @throws {NonCliffordError} when an operation is not Clifford
 */
export function run(circuit, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  const rand = rng(opts.seed ?? 1);
  const c = prepare(circuit, opts.params);
  const n = c.qubits, clbits = c.clbits;
  const steps = compile(c);
  const dynamic = isDynamic(c);
  const measured = steps.some(s => s.type === 'measure');
  const single = affineCapable(steps);
  const tally = new Map();
  const notes = [];
  let randomBits = 0, signWords = 1;

  if (measured && shots > 0) {
    if (single) {
      const maxVars = steps.filter(s => s.type !== 'gate').length;
      signWords = (maxVars + 1 + 31) >>> 5;
      const tab = new Tableau(n, signWords);
      const zero = new Uint32Array(signWords);
      const clexpr = Array.from({ length: Math.max(1, clbits) }, () => zero);
      for (const step of steps) {
        if (step.type === 'measure') clexpr[step.bit] = tab.measure(step.qubit);
        else if (step.type === 'reset') tab.reset(step.qubit);
        else if (!step.cond) tab.applyAction(step.action);
        else if (step.cond.value === 0 || step.cond.value === 1) {
          // applied ⇔ bit = value: an affine bit (bit ⊕ 1 ⊕ value) multiplying the Pauli's sign flips
          const indicator = Uint32Array.from(clexpr[step.cond.bits[0]]);
          if (step.cond.value === 0) indicator[0] ^= 1;
          tab.applyAction(step.action, indicator);
        }
      }
      randomBits = tab.nvars;
      const used = tab.usedSignWords();
      const draw = new Uint32Array(used);
      const chars = new Array(clbits);
      for (let shot = 0; shot < shots; shot++) {
        for (let w = 0; w < used; w++) draw[w] = (rand() * 4294967296) >>> 0;
        draw[0] |= 1;                                   // bit 0 multiplies the constant term
        for (let b = 0; b < clbits; b++) {
          const e = clexpr[b];
          let acc = 0;
          for (let w = 0; w < used; w++) acc ^= e[w] & draw[w];
          chars[clbits - 1 - b] = popcount(acc) & 1 ? '1' : '0';
        }
        const key = chars.join('');
        tally.set(key, (tally.get(key) || 0) + 1);
      }
    } else {
      notes.push('This circuit has classical control beyond single-bit Pauli corrections, so the tableau is re-run for every shot.');
      const chars = new Array(clbits);
      for (let shot = 0; shot < shots; shot++) {
        const { clreg } = runConcrete(n, clbits, steps, rand);
        for (let b = 0; b < clbits; b++) chars[clbits - 1 - b] = clreg[b] ? '1' : '0';
        const key = chars.join('');
        tally.set(key, (tally.get(key) || 0) + 1);
      }
    }
  }
  const counts = {};
  for (const [key, value] of tally) counts[key] = value;
  let state = null;
  if (n <= 64 && !dynamic) state = { stabilizers: runConcrete(n, clbits, steps, rand, true).tab.stabilizerStrings() };
  else notes.push(n > 64 ? 'Stabilizer generators are not attached for more than 64 qubits; call stabilizers(circuit) to get them.' : 'Dynamic circuit: call stabilizers(circuit, { seed }) for the generators of one trajectory.');
  const words = Math.max(1, (n + 31) >>> 5);
  return {
    backend: 'stabilizer', qubits: n, clbits, shots, dynamic, counts, measured, probabilities: null, state,
    sampling: single ? 'single-pass' : 'per-shot', randomBits,
    memoryBytes: (2 * n + 1) * (2 * words + signWords) * 4, notes, elapsedMs: now() - t0,
  };
}
