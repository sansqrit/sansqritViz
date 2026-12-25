/**
 * src/core/pauli_frame.js — Stim-style bulk sampler for Clifford circuits with Pauli noise.
 *
 * How it works (the same two-step scheme Stim uses):
 *   1. A noiseless *reference* run on a bit-packed stabilizer tableau (Aaronson–Gottesman CHP,
 *      private to this file) yields one valid measurement record. Random outcomes are fixed to 0.
 *   2. A *Pauli frame* per shot records how that shot differs from the reference. Frames are
 *      bit-packed across shots (one Uint32Array row per qubit for the X part and one for the Z
 *      part), so a Clifford gate costs a few XORs per 32 shots. Z frames are randomised wherever
 *      the state is a Z eigenstate (start, after reset, after measurement); that is what makes
 *      the sampled measurement statistics exactly right.
 *
 * "Noisy circuit" format (noise is kept separate from the gate library on purpose):
 *
 *   {
 *     qubits: 5,
 *     coords: { 0: [1, 1], ... }                       // optional, exported as QUBIT_COORDS
 *     instructions: [
 *       { op: 'H' | 'S' | 'S_DAG' | 'X' | 'Y' | 'Z' | 'SQRT_X' | 'SQRT_X_DAG' | 'I', targets: [q, ...] },
 *       { op: 'CX' | 'CY' | 'CZ' | 'SWAP', targets: [a0, b0, a1, b1, ...] },   // flattened pairs, control first
 *       { op: 'M', targets: [q, ...], p?: recordFlipProbability },             // Z-basis measurement
 *       { op: 'R', targets: [q, ...] },                                        // reset to |0>
 *       { op: 'X_ERROR' | 'Y_ERROR' | 'Z_ERROR' | 'DEPOLARIZE1', p, targets: [q, ...] },
 *       { op: 'DEPOLARIZE2', p, targets: [a0, b0, ...] },
 *       { op: 'DETECTOR', rec: [-1, -5, ...], coords?: [x, y, t], basis?: 'X' | 'Z' },
 *       { op: 'OBSERVABLE_INCLUDE', index: 0, rec: [-1, ...] },
 *       { op: 'TICK' },
 *     ]
 *   }
 *
 * `rec` entries are Stim look-backs: -1 is the most recent measurement before the instruction.
 * A detector reports whether the parity of its measurements differs from the noiseless value,
 * so it must be deterministic without noise (detectorErrorModel checks this).
 *
 * Limits (honest ones): Clifford gates listed above only; no classical feed-forward; Pauli
 * noise only. Anything else throws PauliFrameError naming the alternative.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { gateDef } from './gates.js';
import { rng } from './linalg.js';

export class PauliFrameError extends Error {}

const ONE_QUBIT = new Set(['I', 'H', 'S', 'S_DAG', 'X', 'Y', 'Z', 'SQRT_X', 'SQRT_X_DAG']);
const TWO_QUBIT = new Set(['CX', 'CY', 'CZ', 'SWAP']);
const NOISE_1 = new Set(['X_ERROR', 'Y_ERROR', 'Z_ERROR', 'DEPOLARIZE1']);
const ANNOTATIONS = new Set(['TICK', 'QUBIT_COORDS', 'SHIFT_COORDS']);
const NAME_ALIASES = {
  CNOT: 'CX', ZCX: 'CX', ZCY: 'CY', ZCZ: 'CZ', MZ: 'M', RZ: 'R', SQRT_Z: 'S', SQRT_Z_DAG: 'S_DAG', H_XZ: 'H',
};

/** Instruction names understood by this module (after alias resolution). */
export const SUPPORTED_INSTRUCTIONS = [
  ...ONE_QUBIT, ...TWO_QUBIT, 'M', 'R', ...NOISE_1, 'DEPOLARIZE2', 'DETECTOR', 'OBSERVABLE_INCLUDE', 'TICK',
];

/** Circuit-library gate id → noisy-circuit instruction name. */
export const GATE_TO_INSTRUCTION = {
  id: 'I', h: 'H', s: 'S', sdg: 'S_DAG', x: 'X', y: 'Y', z: 'Z', sx: 'SQRT_X', sxdg: 'SQRT_X_DAG',
  cx: 'CX', cy: 'CY', cz: 'CZ', swap: 'SWAP',
};

/** Hard cap on working memory (in 32-bit words) so a typo in `shots` cannot exhaust the heap. */
const MAX_WORDS = 1 << 27;
/** Faults handled per propagation pass of detectorErrorModel (bounds its memory). */
const FAULTS_PER_PASS = 32 * 1024;

function canonicalName(op) {
  const name = String(op || '').toUpperCase();
  return NAME_ALIASES[name] || name;
}

function popcount32(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// ── private stabilizer tableau (CHP) used for the reference sample ────────────
class Tableau {
  constructor(n) {
    this.n = n;
    this.words = Math.max(1, (n + 31) >>> 5);
    const rows = 2 * n + 1;                      // n destabilizers, n stabilizers, 1 scratch row
    this.x = new Uint32Array(rows * this.words);
    this.z = new Uint32Array(rows * this.words);
    this.r = new Uint8Array(rows);
    for (let i = 0; i < n; i++) {
      this.x[i * this.words + (i >>> 5)] |= 1 << (i & 31);            // destabilizer i = X_i
      this.z[(n + i) * this.words + (i >>> 5)] |= 1 << (i & 31);      // stabilizer i   = Z_i
    }
  }

  h(q) {
    const w = q >>> 5, m = 1 << (q & 31), W = this.words;
    for (let row = 0, idx = w; row < 2 * this.n; row++, idx += W) {
      const xb = this.x[idx] & m, zb = this.z[idx] & m;
      if (xb && zb) this.r[row] ^= 1;
      if (!xb !== !zb) { this.x[idx] ^= m; this.z[idx] ^= m; }
    }
  }

  s(q) {
    const w = q >>> 5, m = 1 << (q & 31), W = this.words;
    for (let row = 0, idx = w; row < 2 * this.n; row++, idx += W) {
      const xb = this.x[idx] & m;
      if (xb && (this.z[idx] & m)) this.r[row] ^= 1;
      if (xb) this.z[idx] ^= m;
    }
  }

  cx(c, t) {
    const wc = c >>> 5, mc = 1 << (c & 31), wt = t >>> 5, mt = 1 << (t & 31), W = this.words;
    for (let row = 0, base = 0; row < 2 * this.n; row++, base += W) {
      const xc = this.x[base + wc] & mc, zc = this.z[base + wc] & mc;
      const xt = this.x[base + wt] & mt, zt = this.z[base + wt] & mt;
      if (xc && zt && (!xt === !zc)) this.r[row] ^= 1;
      if (xc) this.x[base + wt] ^= mt;
      if (zt) this.z[base + wc] ^= mc;
    }
  }

  pauli(q, flipOnX, flipOnZ) {
    const w = q >>> 5, m = 1 << (q & 31), W = this.words;
    for (let row = 0, idx = w; row < 2 * this.n; row++, idx += W) {
      if (flipOnX && (this.x[idx] & m)) this.r[row] ^= 1;
      if (flipOnZ && (this.z[idx] & m)) this.r[row] ^= 1;
    }
  }
  xGate(q) { this.pauli(q, false, true); }       // X anticommutes with Z
  zGate(q) { this.pauli(q, true, false); }
  yGate(q) { this.pauli(q, true, true); }
  sdg(q) { this.zGate(q); this.s(q); }

  /** row h ← row i · row h, with the sign tracked exactly. */
  rowsum(h, i) {
    const W = this.words, hb = h * W, ib = i * W;
    let e = 2 * this.r[h] + 2 * this.r[i];
    for (let w = 0; w < W; w++) {
      const x1 = this.x[ib + w], z1 = this.z[ib + w], x2 = this.x[hb + w], z2 = this.z[hb + w];
      const pos = (x1 & z1 & ~x2 & z2) | (x1 & ~z1 & x2 & z2) | (~x1 & z1 & x2 & ~z2);
      const neg = (x1 & z1 & x2 & ~z2) | (x1 & ~z1 & ~x2 & z2) | (~x1 & z1 & x2 & z2);
      e += popcount32(pos) - popcount32(neg);
      this.x[hb + w] = x2 ^ x1;
      this.z[hb + w] = z2 ^ z1;
    }
    this.r[h] = (((e % 4) + 4) % 4) === 2 ? 1 : 0;
  }

  /** Z measurement. A random outcome is fixed to 0 (any valid reference will do). */
  measure(q) {
    const n = this.n, W = this.words, w = q >>> 5, m = 1 << (q & 31);
    let p = -1;
    for (let row = n; row < 2 * n; row++) if (this.x[row * W + w] & m) { p = row; break; }
    if (p >= 0) {
      for (let row = 0; row < 2 * n; row++) if (row !== p && (this.x[row * W + w] & m)) this.rowsum(row, p);
      const d = (p - n) * W, s = p * W;
      for (let k = 0; k < W; k++) { this.x[d + k] = this.x[s + k]; this.z[d + k] = this.z[s + k]; this.x[s + k] = 0; this.z[s + k] = 0; }
      this.r[p - n] = this.r[p];
      this.z[s + w] = m;
      this.r[p] = 0;
      return 0;
    }
    const scratch = 2 * n, sb = scratch * W;
    for (let k = 0; k < W; k++) { this.x[sb + k] = 0; this.z[sb + k] = 0; }
    this.r[scratch] = 0;
    for (let i = 0; i < n; i++) if (this.x[i * W + w] & m) this.rowsum(scratch, i + n);
    return this.r[scratch];
  }

  reset(q) { if (this.measure(q)) this.xGate(q); }
}

function applyGateToTableau(t, name, targets) {
  if (TWO_QUBIT.has(name)) {
    for (let i = 0; i < targets.length; i += 2) {
      const a = targets[i], b = targets[i + 1];
      if (name === 'CX') t.cx(a, b);
      else if (name === 'CZ') { t.h(b); t.cx(a, b); t.h(b); }
      else if (name === 'CY') { t.sdg(b); t.cx(a, b); t.s(b); }
      else { t.cx(a, b); t.cx(b, a); t.cx(a, b); }
    }
    return;
  }
  for (const q of targets) {
    switch (name) {
      case 'H': t.h(q); break;
      case 'S': t.s(q); break;
      case 'S_DAG': t.sdg(q); break;
      case 'X': t.xGate(q); break;
      case 'Y': t.yGate(q); break;
      case 'Z': t.zGate(q); break;
      case 'SQRT_X': t.h(q); t.s(q); t.h(q); break;
      case 'SQRT_X_DAG': t.h(q); t.sdg(q); t.h(q); break;
      default: break;                              // I
    }
  }
}

// ── validation / compilation ─────────────────────────────────────────────────
function checkProbability(p, where, max = 1) {
  if (typeof p !== 'number' || !(p >= 0) || !(p <= max)) throw new PauliFrameError(`${where}: probability must be a number in [0, ${max}], got ${p}`);
  return p;
}

/**
 * Validate a noisy circuit and resolve measurement look-backs.
 * @returns compiled form used by every entry point of this module
 */
function compile(noisy) {
  if (!noisy || !Array.isArray(noisy.instructions)) throw new PauliFrameError('Expected a noisy circuit of the form { qubits, instructions: [...] }.');
  const n = noisy.qubits | 0;
  if (n < 1) throw new PauliFrameError(`A noisy circuit needs at least one qubit (got qubits = ${noisy.qubits}).`);
  const ops = [];
  const detectors = [], detectorCoords = [], detectorBasis = [], observables = [];
  let nMeas = 0, faults = 0;

  noisy.instructions.forEach((ins, idx) => {
    const name = canonicalName(ins && ins.op);
    const where = `instruction ${idx} (${ins && ins.op})`;
    const targets = (ins && ins.targets) || [];
    const checkTargets = (pairs) => {
      if (!Array.isArray(targets)) throw new PauliFrameError(`${where}: targets must be an array`);
      for (const q of targets) if (!Number.isInteger(q) || q < 0 || q >= n) throw new PauliFrameError(`${where}: qubit ${q} out of range (0..${n - 1})`);
      if (pairs) {
        if (targets.length % 2) throw new PauliFrameError(`${where}: two-qubit instruction needs an even number of targets`);
        for (let i = 0; i < targets.length; i += 2) if (targets[i] === targets[i + 1]) throw new PauliFrameError(`${where}: pair acts twice on qubit ${targets[i]}`);
      }
    };
    const resolveRecords = () => {
      const rec = ins.rec || [];
      return rec.map((r) => {
        if (!Number.isInteger(r) || r >= 0) throw new PauliFrameError(`${where}: rec entries are negative look-backs such as -1, got ${r}`);
        const abs = nMeas + r;
        if (abs < 0) throw new PauliFrameError(`${where}: rec[${r}] refers to a measurement before the start of the circuit (only ${nMeas} so far)`);
        return abs;
      });
    };

    if (ONE_QUBIT.has(name)) {
      checkTargets(false);
      if (name !== 'I' && targets.length) ops.push({ op: name, targets });
    } else if (TWO_QUBIT.has(name)) {
      checkTargets(true);
      if (targets.length) ops.push({ op: name, targets });
    } else if (name === 'M') {
      checkTargets(false);
      const p = checkProbability(ins.p ?? 0, where);
      ops.push({ op: 'M', targets, p, first: nMeas });
      nMeas += targets.length;
      if (p > 0) faults += targets.length;
    } else if (name === 'R') {
      checkTargets(false);
      if (targets.length) ops.push({ op: 'R', targets });
    } else if (NOISE_1.has(name)) {
      checkTargets(false);
      const p = checkProbability(ins.p, where);
      if (p > 0 && targets.length) {
        ops.push({ op: name, targets, p });
        faults += targets.length * (name === 'DEPOLARIZE1' ? 3 : 1);
      }
    } else if (name === 'DEPOLARIZE2') {
      checkTargets(true);
      const p = checkProbability(ins.p, where);
      if (p > 0 && targets.length) {
        ops.push({ op: name, targets, p });
        faults += 15 * (targets.length / 2);
      }
    } else if (name === 'DETECTOR') {
      detectors.push(resolveRecords());
      detectorCoords.push(ins.coords ? ins.coords.slice() : null);
      detectorBasis.push(ins.basis || null);
    } else if (name === 'OBSERVABLE_INCLUDE') {
      const k = ins.index ?? 0;
      if (!Number.isInteger(k) || k < 0 || k > 30) throw new PauliFrameError(`${where}: observable index must be an integer in 0..30`);
      while (observables.length <= k) observables.push([]);
      observables[k].push(...resolveRecords());
    } else if (!ANNOTATIONS.has(name)) {
      throw new PauliFrameError(`${where}: unsupported instruction. The Pauli-frame sampler supports ${SUPPORTED_INSTRUCTIONS.join(', ')}.`);
    }
  });
  return { n, ops, numMeasurements: nMeas, faults, detectors, detectorCoords, detectorBasis, observables };
}

function referenceRecords(c) {
  const t = new Tableau(c.n);
  const rec = new Uint8Array(c.numMeasurements);
  for (const op of c.ops) {
    if (op.op === 'M') op.targets.forEach((q, j) => { rec[op.first + j] = t.measure(q); });
    else if (op.op === 'R') for (const q of op.targets) t.reset(q);
    else if (ONE_QUBIT.has(op.op) || TWO_QUBIT.has(op.op)) applyGateToTableau(t, op.op, op.targets);
  }
  return rec;
}

// ── bulk frame propagation ───────────────────────────────────────────────────
/** Visit each success of `total` independent Bernoulli(p) trials using geometric skips. */
function forEachHit(rand, p, total, visit) {
  if (p <= 0) return;
  if (p >= 1) { for (let i = 0; i < total; i++) visit(i); return; }
  const logq = Math.log1p(-p);
  let i = -1;
  for (;;) {
    i += 1 + Math.floor(Math.log(1 - rand()) / logq);
    if (i >= total) return;
    visit(i);
  }
}

/** Exact independent-component probability of a depolarising channel (as in Stim's error analysis). */
function depolarize1Component(p, where) {
  if (p > 0.75) throw new PauliFrameError(`${where}: DEPOLARIZE1(${p}) has p > 3/4 and cannot be written as independent X, Y, Z errors.`);
  return 0.5 - 0.5 * Math.sqrt(1 - (4 * p) / 3);
}
function depolarize2Component(p, where) {
  if (p > 15 / 16) throw new PauliFrameError(`${where}: DEPOLARIZE2(${p}) has p > 15/16 and cannot be written as independent Pauli errors.`);
  return 0.5 - 0.5 * Math.pow(1 - (16 * p) / 15, 1 / 8);
}

/**
 * Propagate Pauli frames through the compiled circuit, `W` words (32·W frames) wide.
 *
 * mode.kind === 'sample' : random Z frames + sampled noise (mode.rand, mode.noise, mode.shots)
 * mode.kind === 'faults' : frame f carries exactly elementary fault number mode.lo + f; no randomness.
 *                          mode.probs (Float64Array, global fault index) receives each fault's probability.
 *
 * Returns the bit-packed measurement flips, one row of W words per measurement.
 */
function propagateFrames(c, W, mode) {
  const n = c.n;
  const xf = new Uint32Array(n * W), zf = new Uint32Array(n * W);
  const mf = new Uint32Array(Math.max(1, c.numMeasurements) * W);
  const sampling = mode.kind === 'sample';
  const rand = mode.rand;
  const shots = mode.shots;
  const randomRow = (arr, row) => { for (let w = 0, b = row * W; w < W; w++) arr[b + w] = (rand() * 4294967296) >>> 0; };
  const clearRow = (arr, row) => arr.fill(0, row * W, row * W + W);
  const flip = (arr, row, frame) => { arr[row * W + (frame >>> 5)] ^= 1 << (frame & 31); };
  const xorRows = (dst, d, src, s) => { for (let w = 0, a = d * W, b = s * W; w < W; w++) dst[a + w] ^= src[b + w]; };
  const swapRows = (arrA, a, arrB, b) => {
    for (let w = 0, i = a * W, j = b * W; w < W; w++) { const t = arrA[i + w]; arrA[i + w] = arrB[j + w]; arrB[j + w] = t; }
  };
  if (sampling) for (let q = 0; q < n; q++) randomRow(zf, q);

  let fault = 0;                                   // running index of elementary faults ('faults' mode)
  /** In 'faults' mode: register the next elementary fault; returns its frame column or -1 if outside this pass. */
  const nextFault = (prob) => {
    const f = fault++;
    if (f < mode.lo || f >= mode.hi) return -1;
    mode.probs[f] = prob;
    return f - mode.lo;
  };
  const applyPauli = (q, code, frame) => {           // code: bit 0 = X part, bit 1 = Z part
    if (code & 1) flip(xf, q, frame);
    if (code & 2) flip(zf, q, frame);
  };

  for (const op of c.ops) {
    const t = op.targets;
    switch (op.op) {
      case 'H': for (const q of t) swapRows(xf, q, zf, q); break;
      case 'S': case 'S_DAG': for (const q of t) xorRows(zf, q, xf, q); break;
      case 'SQRT_X': case 'SQRT_X_DAG': for (const q of t) xorRows(xf, q, zf, q); break;
      case 'X': case 'Y': case 'Z': break;         // Paulis commute with frames up to sign
      case 'CX': for (let i = 0; i < t.length; i += 2) { xorRows(xf, t[i + 1], xf, t[i]); xorRows(zf, t[i], zf, t[i + 1]); } break;
      case 'CZ': for (let i = 0; i < t.length; i += 2) { xorRows(zf, t[i], xf, t[i + 1]); xorRows(zf, t[i + 1], xf, t[i]); } break;
      case 'CY':
        for (let i = 0; i < t.length; i += 2) {
          const a = t[i], b = t[i + 1];
          xorRows(zf, a, zf, b); xorRows(zf, a, xf, b);     // z_a ^= z_b ^ x_b
          xorRows(zf, b, xf, a);                             // z_b ^= x_a
          xorRows(xf, b, xf, a);                             // x_b ^= x_a
        }
        break;
      case 'SWAP': for (let i = 0; i < t.length; i += 2) { swapRows(xf, t[i], xf, t[i + 1]); swapRows(zf, t[i], zf, t[i + 1]); } break;
      case 'M':
        t.forEach((q, j) => {
          const row = op.first + j;
          mf.set(xf.subarray(q * W, q * W + W), row * W);
          if (op.p > 0) {
            if (sampling) { if (mode.noise) forEachHit(rand, op.p, shots, (s) => flip(mf, row, s)); }
            else { const f = nextFault(op.p); if (f >= 0) flip(mf, row, f); }
          }
          if (sampling) randomRow(zf, q); else clearRow(zf, q);   // a Z frame on a Z eigenstate is unobservable
        });
        break;
      case 'R':
        for (const q of t) { clearRow(xf, q); if (sampling) randomRow(zf, q); else clearRow(zf, q); }
        break;
      case 'X_ERROR': case 'Y_ERROR': case 'Z_ERROR': {
        const code = op.op === 'X_ERROR' ? 1 : op.op === 'Z_ERROR' ? 2 : 3;
        if (sampling) {
          if (mode.noise) forEachHit(rand, op.p, t.length * shots, (i) => applyPauli(t[Math.floor(i / shots)], code, i % shots));
        } else for (const q of t) { const f = nextFault(op.p); if (f >= 0) applyPauli(q, code, f); }
        break;
      }
      case 'DEPOLARIZE1':
        if (sampling) {
          if (mode.noise) forEachHit(rand, op.p, t.length * shots, (i) => applyPauli(t[Math.floor(i / shots)], 1 + Math.floor(rand() * 3), i % shots));
        } else {
          const prob = depolarize1Component(op.p, 'DEPOLARIZE1');
          for (const q of t) for (let code = 1; code <= 3; code++) { const f = nextFault(prob); if (f >= 0) applyPauli(q, code, f); }
        }
        break;
      case 'DEPOLARIZE2':
        if (sampling) {
          if (mode.noise) {
            forEachHit(rand, op.p, (t.length / 2) * shots, (i) => {
              const pair = Math.floor(i / shots), s = i % shots, code = 1 + Math.floor(rand() * 15);
              applyPauli(t[2 * pair], code & 3, s);
              applyPauli(t[2 * pair + 1], code >> 2, s);
            });
          }
        } else {
          const prob = depolarize2Component(op.p, 'DEPOLARIZE2');
          for (let i = 0; i < t.length; i += 2) for (let code = 1; code <= 15; code++) {
            const f = nextFault(prob);
            if (f >= 0) { applyPauli(t[i], code & 3, f); applyPauli(t[i + 1], code >> 2, f); }
          }
        }
        break;
      default: break;
    }
  }
  return mf;
}

/** XOR the measurement rows of each record list into one bit-packed row per list. */
function parityRows(mf, lists, W) {
  const out = new Uint32Array(Math.max(1, lists.length) * W);
  lists.forEach((rec, d) => {
    for (const m of rec) for (let w = 0, a = d * W, b = m * W; w < W; w++) out[a + w] ^= mf[b + w];
  });
  return out;
}

/** Unpack bit-packed rows (one row per item) into a row-major [frame × item] Uint8Array. */
function unpack(rows, items, W, frames) {
  const out = new Uint8Array(frames * items);
  for (let d = 0; d < items; d++) {
    for (let w = 0; w < W; w++) {
      let word = rows[d * W + w];
      while (word) {
        const low = word & -word;
        const s = (w << 5) + 31 - Math.clz32(low);
        if (s < frames) out[s * items + d] = 1;
        word ^= low;
      }
    }
  }
  return out;
}

function assertBudget(c, W, what) {
  const words = W * (2 * c.n + c.numMeasurements + c.detectors.length + c.observables.length + 2);
  if (words > MAX_WORDS) {
    throw new PauliFrameError(`${what} would need ${(words * 4 / 1048576).toFixed(0)} MiB of frame storage (limit ${MAX_WORDS * 4 / 1048576} MiB). Sample in smaller batches.`);
  }
}

// ── public API ───────────────────────────────────────────────────────────────
/**
 * Counts for a noisy circuit.
 * @returns {{qubits:number, instructions:number, measurements:number, detectors:number, observables:number, elementaryFaults:number, ticks:number}}
 */
export function describe(noisy) {
  const c = compile(noisy);
  return {
    qubits: c.n, instructions: noisy.instructions.length, measurements: c.numMeasurements,
    detectors: c.detectors.length, observables: c.observables.length, elementaryFaults: c.faults,
    ticks: noisy.instructions.filter(i => canonicalName(i.op) === 'TICK').length,
  };
}

/**
 * Measurement record of one noiseless run (random outcomes fixed to 0).
 * @returns {Uint8Array} one entry per measurement, in circuit order
 */
export function referenceSample(noisy) {
  return referenceRecords(compile(noisy));
}

/**
 * Sample detection events and logical-observable flips for many shots at once.
 *
 * @param noisy  noisy circuit (see the file header)
 * @param {{shots?:number, seed?:number, measurements?:boolean}} opts
 * @returns {{
 *   shots:number, numDetectors:number, numObservables:number, numMeasurements:number,
 *   detectors: Uint8Array,      // row-major: detectors[shot * numDetectors + d] ∈ {0,1}
 *   observables: Uint8Array,    // row-major: observables[shot * numObservables + k]
 *   measurements?: Uint8Array,  // row-major raw outcomes, only when opts.measurements
 *   reference: Uint8Array,      // the noiseless reference record
 *   elapsedMs:number
 * }}
 */
export function sampleDetectors(noisy, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1024;
  if (!Number.isInteger(shots) || shots < 1) throw new PauliFrameError(`shots must be a positive integer, got ${shots}`);
  const c = compile(noisy);
  const W = (shots + 31) >>> 5;
  assertBudget(c, W, `Sampling ${shots} shots`);
  const reference = referenceRecords(c);
  const mf = propagateFrames(c, W, { kind: 'sample', rand: rng(opts.seed ?? 1), noise: true, shots });
  const nDet = c.detectors.length, nObs = c.observables.length;
  const out = {
    shots, numDetectors: nDet, numObservables: nObs, numMeasurements: c.numMeasurements,
    detectors: unpack(parityRows(mf, c.detectors, W), nDet, W, shots),
    observables: unpack(parityRows(mf, c.observables, W), nObs, W, shots),
    reference,
  };
  if (opts.measurements) {
    const m = unpack(mf, c.numMeasurements, W, shots);
    for (let s = 0, i = 0; s < shots; s++) for (let k = 0; k < c.numMeasurements; k++, i++) m[i] ^= reference[k];
    out.measurements = m;
  }
  out.elapsedMs = now() - t0;
  return out;
}

/**
 * Detectors / observables whose noiseless value is random (they would make error correction meaningless).
 * Found by propagating 64 noiseless random frames; a non-deterministic parity escapes with probability 2^-64.
 * @returns {{detectors:number[], observables:number[]}}
 */
export function nonDeterministic(noisy, seed = 12345) {
  return findNonDeterministic(compile(noisy), seed);
}
function findNonDeterministic(c, seed) {
  const W = 2;
  const mf = propagateFrames(c, W, { kind: 'sample', rand: rng(seed), noise: false, shots: 64 });
  const scan = (lists) => {
    const rows = parityRows(mf, lists, W), bad = [];
    for (let d = 0; d < lists.length; d++) if (rows[d * W] | rows[d * W + 1]) bad.push(d);
    return bad;
  };
  return { detectors: scan(c.detectors), observables: scan(c.observables) };
}

/**
 * Detector error model by single-fault analysis: every elementary error of every noise instruction
 * is propagated on its own (bit-packed, one frame per fault) and the set of detectors and
 * observables it flips is recorded. Faults with the same signature are merged with
 * p ← p₁(1−p₂) + p₂(1−p₁). Depolarising channels are split into independent Pauli components with
 * the exact probabilities q₁ = ½ − ½·√(1 − 4p/3) and q₂ = ½ − ½·(1 − 16p/15)^(1/8).
 *
 * @param noisy noisy circuit
 * @param {{allowNonDeterministic?:boolean}} opts
 * @returns {{
 *   numDetectors:number, numObservables:number, elementaryFaults:number,
 *   errors: Array<{p:number, detectors:number[], observables:number[]}>,   // sorted, signatures unique
 *   detectorCoords: Array<number[]|null>, detectorBasis: Array<string|null>
 * }}
 */
export function detectorErrorModel(noisy, opts = {}) {
  const c = compile(noisy);
  if (!opts.allowNonDeterministic) {
    const bad = findNonDeterministic(c, 12345);
    if (bad.detectors.length || bad.observables.length) {
      const names = [...bad.detectors.slice(0, 8).map(d => `D${d}`), ...bad.observables.slice(0, 8).map(k => `L${k}`)].join(', ');
      throw new PauliFrameError(`Non-deterministic under noiseless execution: ${names}${bad.detectors.length + bad.observables.length > 8 ? ', …' : ''}. A detector must compare measurements whose parity is fixed when there is no noise.`);
    }
  }
  const nDet = c.detectors.length, nObs = c.observables.length;
  const probs = new Float64Array(c.faults);
  const merged = new Map();
  for (let lo = 0; lo < c.faults; lo += FAULTS_PER_PASS) {
    const hi = Math.min(c.faults, lo + FAULTS_PER_PASS);
    const W = (hi - lo + 31) >>> 5;
    const mf = propagateFrames(c, W, { kind: 'faults', lo, hi, probs });
    const dets = Array.from({ length: hi - lo }, () => []);
    const obs = Array.from({ length: hi - lo }, () => []);
    const collect = (rows, count, into) => {
      for (let d = 0; d < count; d++) for (let w = 0; w < W; w++) {
        let word = rows[d * W + w];
        while (word) { const low = word & -word; const f = (w << 5) + 31 - Math.clz32(low); if (f < hi - lo) into[f].push(d); word ^= low; }
      }
    };
    collect(parityRows(mf, c.detectors, W), nDet, dets);
    collect(parityRows(mf, c.observables, W), nObs, obs);
    for (let f = 0; f < hi - lo; f++) {
      if (!dets[f].length && !obs[f].length) continue;
      const key = dets[f].join(',') + '|' + obs[f].join(',');
      const p = probs[lo + f];
      const e = merged.get(key);
      if (e) e.p = e.p * (1 - p) + p * (1 - e.p);
      else merged.set(key, { p, detectors: dets[f], observables: obs[f] });
    }
  }
  const errors = [...merged.values()].sort((a, b) => compareLists(a.detectors, b.detectors) || compareLists(a.observables, b.observables));
  return { numDetectors: nDet, numObservables: nObs, elementaryFaults: c.faults, errors, detectorCoords: c.detectorCoords, detectorBasis: c.detectorBasis };
}

function compareLists(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** Stim `.dem` text of a detector error model ("error(p) D0 D3 L0" lines). */
export function toDemText(dem) {
  return dem.errors.map(e => `error(${formatNumber(e.p)}) ${[...e.detectors.map(d => `D${d}`), ...e.observables.map(k => `L${k}`)].join(' ')}`).join('\n') + '\n';
}

/**
 * Turn a Clifford Circuit (instance or JSON) into a noisy circuit.
 *
 * noise: { p, measure, reset, idle } — all default to 0:
 *   p        depolarisation after every Clifford gate (DEPOLARIZE1 / DEPOLARIZE2)
 *   measure  X flip right before each measurement
 *   reset    X flip right after each reset
 *   idle     DEPOLARIZE1 on every qubit that does nothing during a layer that contains gates
 * Ops are emitted layer by layer (Circuit.layers()), one TICK per layer, so the measurement record
 * order can differ from the op order; `measurementQubits` / `measurementClbits` give the mapping.
 *
 * @returns {{qubits:number, instructions:object[], measurementQubits:number[], measurementClbits:number[]}}
 */
export function fromCircuit(circuit, noise = {}, params = {}) {
  const c0 = Circuit.from(circuit);
  c0.validate();
  const c = c0.bind(params);
  const rate = (v, name) => checkProbability(v ?? 0, `noise.${name}`);
  const p = rate(noise.p, 'p'), pm = rate(noise.measure, 'measure'), pr = rate(noise.reset, 'reset'), pi = rate(noise.idle, 'idle');
  const instructions = [], measurementQubits = [], measurementClbits = [];
  for (const layer of c.layers()) {
    const gates = new Map();                       // instruction name → flattened targets
    const measured = [], resets = [], clbits = [];
    const busy = new Set();
    for (const i of layer) {
      const op = c.ops[i];
      const g = gateDef(op.gate);
      if (g.kind === 'barrier' || g.kind === 'delay') continue;
      if (op.cond) throw new PauliFrameError(`Op ${i} (${op.gate}) is classically conditioned; the Pauli-frame sampler has no feed-forward. Use the state-vector backend for dynamic circuits.`);
      if (op.controls && op.controls.length) throw new PauliFrameError(`Op ${i} (${op.gate}) has extra controls and is not a supported Clifford gate. Supported gates: ${Object.keys(GATE_TO_INSTRUCTION).join(', ')}, measure, reset.`);
      for (const q of op.qubits) busy.add(q);
      if (g.kind === 'measure') { measured.push(op.qubits[0]); clbits.push(op.clbits[0]); continue; }
      if (g.kind === 'reset') { resets.push(op.qubits[0]); continue; }
      const name = GATE_TO_INSTRUCTION[g.id];
      if (!name) throw new PauliFrameError(`Gate "${op.gate}" (op ${i}) is not supported by the Pauli-frame sampler. Supported gates: ${Object.keys(GATE_TO_INSTRUCTION).join(', ')}, measure, reset. Transpile Clifford circuits to {h, s, cx} first; non-Clifford circuits need the state-vector or density-matrix backends.`);
      if (!gates.has(name)) gates.set(name, []);
      gates.get(name).push(...op.qubits);
    }
    let any = false;
    for (const [name, targets] of gates) {
      if (name === 'I') continue;
      any = true;
      instructions.push({ op: name, targets });
      if (p > 0) instructions.push({ op: TWO_QUBIT.has(name) ? 'DEPOLARIZE2' : 'DEPOLARIZE1', p, targets: targets.slice() });
    }
    if (measured.length) {
      any = true;
      if (pm > 0) instructions.push({ op: 'X_ERROR', p: pm, targets: measured.slice() });
      instructions.push({ op: 'M', targets: measured });
      measurementQubits.push(...measured); measurementClbits.push(...clbits);
    }
    if (resets.length) {
      any = true;
      instructions.push({ op: 'R', targets: resets });
      if (pr > 0) instructions.push({ op: 'X_ERROR', p: pr, targets: resets.slice() });
    }
    if (!any) continue;
    if (pi > 0) {
      const idle = [];
      for (let q = 0; q < c.qubits; q++) if (!busy.has(q)) idle.push(q);
      if (idle.length) instructions.push({ op: 'DEPOLARIZE1', p: pi, targets: idle });
    }
    instructions.push({ op: 'TICK' });
  }
  return { qubits: c.qubits, instructions, measurementQubits, measurementClbits };
}

function formatNumber(v) { return String(Number(v.toPrecision(12))); }

/**
 * Stim circuit text for a noisy circuit (loadable by Stim and by Crumble).
 * The in-memory `basis` annotation of DETECTORs has no Stim counterpart and is not written.
 */
export function toStimText(noisy) {
  compile(noisy);                                  // validate first
  const lines = [];
  if (noisy.coords) {
    for (const q of Object.keys(noisy.coords).map(Number).sort((a, b) => a - b)) {
      lines.push(`QUBIT_COORDS(${noisy.coords[q].map(formatNumber).join(', ')}) ${q}`);
    }
  }
  for (const ins of noisy.instructions) {
    const name = canonicalName(ins.op);
    const rec = (ins.rec || []).map(r => `rec[${r}]`).join(' ');
    if (name === 'TICK') lines.push('TICK');
    else if (name === 'DETECTOR') lines.push(`DETECTOR${ins.coords && ins.coords.length ? `(${ins.coords.map(formatNumber).join(', ')})` : ''}${rec ? ' ' + rec : ''}`);
    else if (name === 'OBSERVABLE_INCLUDE') lines.push(`OBSERVABLE_INCLUDE(${ins.index ?? 0})${rec ? ' ' + rec : ''}`);
    else if (ANNOTATIONS.has(name)) continue;
    else {
      const targets = ins.targets || [];
      if (!targets.length) continue;
      const hasArg = NOISE_1.has(name) || name === 'DEPOLARIZE2' || (name === 'M' && ins.p > 0);
      lines.push(`${name}${hasArg ? `(${formatNumber(ins.p)})` : ''} ${targets.join(' ')}`);
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * Parse the supported subset of the Stim circuit language.
 * Handles REPEAT blocks (unrolled), QUBIT_COORDS, SHIFT_COORDS (applied to later DETECTOR coordinates),
 * the aliases CNOT/ZCX/ZCY/ZCZ/MZ/RZ/SQRT_Z/SQRT_Z_DAG/H_XZ, and rewrites MR → M,R · RX → R,H ·
 * MX → H,M,H · MRX → H,M,R,H. Everything else throws PauliFrameError.
 * @returns {{qubits:number, instructions:object[], coords?:object}}
 */
export function fromStimText(text) {
  const rawLines = String(text).split(/\r?\n/).map(l => l.replace(/#.*$/, '').trim()).filter(Boolean);
  const instructions = [], coords = {};
  let maxQubit = -1;
  const shift = [];
  const number = (tok, line) => { const v = Number(tok); if (tok.trim() === '' || !Number.isFinite(v)) throw new PauliFrameError(`Stim text: bad number "${tok}" in "${line}"`); return v; };
  const emit = (op, targets, extra = {}) => { for (const q of targets) maxQubit = Math.max(maxQubit, q); instructions.push({ op, targets, ...extra }); };

  const runBlock = (lines) => {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const rep = /^REPEAT\s+(\d+)\s*\{$/i.exec(line);
      if (rep) {
        let depth = 1, j = i + 1;
        for (; j < lines.length; j++) {
          if (/\{$/.test(lines[j])) depth++;
          else if (lines[j] === '}') { depth--; if (!depth) break; }
        }
        if (depth) throw new PauliFrameError('Stim text: REPEAT block is not closed');
        const body = lines.slice(i + 1, j);
        for (let k = 0; k < Number(rep[1]); k++) runBlock(body);
        i = j;
        continue;
      }
      if (line === '}') throw new PauliFrameError('Stim text: unexpected "}"');
      const m = /^([A-Za-z_][A-Za-z_0-9]*)\s*(?:\(([^)]*)\))?\s*(.*)$/.exec(line);
      if (!m) throw new PauliFrameError(`Stim text: cannot parse "${line}"`);
      const name = canonicalName(m[1]);
      const args = m[2] !== undefined && m[2].trim() !== '' ? m[2].split(',').map(a => number(a, line)) : [];
      const tokens = m[3] ? m[3].split(/\s+/).filter(Boolean) : [];
      const records = () => tokens.map((tok) => {
        const r = /^rec\[(-\d+)\]$/.exec(tok);
        if (!r) throw new PauliFrameError(`Stim text: "${m[1]}" takes rec[-k] targets, got "${tok}"`);
        return Number(r[1]);
      });
      const qubits = () => tokens.map((tok) => {
        if (!/^\d+$/.test(tok)) throw new PauliFrameError(`Stim text: "${m[1]}" target "${tok}" is not supported (plain qubit indices only)`);
        return Number(tok);
      });
      const flipArg = args.length ? { p: args[0] } : {};
      if (name === 'TICK') instructions.push({ op: 'TICK' });
      else if (name === 'QUBIT_COORDS') { for (const q of qubits()) { coords[q] = args.slice(); maxQubit = Math.max(maxQubit, q); } }
      else if (name === 'SHIFT_COORDS') args.forEach((a, k) => { shift[k] = (shift[k] || 0) + a; });
      else if (name === 'DETECTOR') {
        const ins = { op: 'DETECTOR', rec: records() };
        if (args.length) ins.coords = args.map((a, k) => a + (shift[k] || 0));
        instructions.push(ins);
      } else if (name === 'OBSERVABLE_INCLUDE') instructions.push({ op: 'OBSERVABLE_INCLUDE', index: args.length ? args[0] : 0, rec: records() });
      else if (name === 'M') emit('M', qubits(), flipArg);
      else if (name === 'MR') { const q = qubits(); emit('M', q, flipArg); emit('R', q.slice()); }
      else if (name === 'RX') { const q = qubits(); emit('R', q); emit('H', q.slice()); }
      else if (name === 'MX') { const q = qubits(); emit('H', q); emit('M', q.slice(), flipArg); emit('H', q.slice()); }
      else if (name === 'MRX') { const q = qubits(); emit('H', q); emit('M', q.slice(), flipArg); emit('R', q.slice()); emit('H', q.slice()); }
      else if (NOISE_1.has(name) || name === 'DEPOLARIZE2') {
        if (args.length !== 1) throw new PauliFrameError(`Stim text: "${m[1]}" needs one probability argument`);
        emit(name, qubits(), { p: args[0] });
      } else if (ONE_QUBIT.has(name) || TWO_QUBIT.has(name) || name === 'R') emit(name, qubits());
      else throw new PauliFrameError(`Stim text: instruction "${m[1]}" is outside the supported subset (${SUPPORTED_INSTRUCTIONS.join(', ')}, MR, MX, MRX, RX, REPEAT, QUBIT_COORDS, SHIFT_COORDS).`);
    }
  };
  runBlock(rawLines);
  const out = { qubits: Math.max(1, maxQubit + 1), instructions };
  if (Object.keys(coords).length) out.coords = coords;
  compile(out);
  return out;
}

function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); }
