/**
 * src/core/cutting.js — two classical ways past the dense state vector:
 *  • cutSimulate: split the register in two, expand each crossing gate into its
 *    operator-Schmidt terms and sum over paths (Schrödinger–Feynman). Exact.
 *  • pauliPropagate: push an observable backwards through the circuit
 *    (Heisenberg picture); optional truncation with a rigorous error bound.
 * Neither is the measurement-based wire cutting used to run on several devices.
 */
import { Circuit } from './circuit.js';
import { resolveOp, gateDef } from './gates.js';
import { eigh } from './qinfo.js';

/** An op as one matrix on [targets…, controls…]. */
function localMatrix(op) {
  const { targets, controls, u } = resolveOp(op);
  const qubits = [...targets, ...controls], t = targets.length, k = qubits.length;
  if (k > 6) throw new Error(`"${op.gate}" acts on ${k} qubits; transpile it first (limit 6 here)`);
  if (!controls.length) return { qubits, m: u };
  const d = 1 << k, dt = 1 << t, on = (d - 1) ^ (dt - 1), m = new Float64Array(2 * d * d);
  for (let r = 0; r < d; r++) {
    if ((r & on) !== on) { m[2 * (r * d + r)] = 1; continue; }
    for (let c = 0; c < dt; c++) { const x = 2 * (r * d + (on | c)), y = 2 * ((r & (dt - 1)) * dt + c); m[x] = u[y]; m[x + 1] = u[y + 1]; }
  }
  return { qubits, m };
}
function unitaryOps(circuit) {
  const c = Circuit.from(circuit); c.validate();
  const ops = c.ops.filter(o => o.gate !== 'barrier');
  while (ops.length && ops[ops.length - 1].gate === 'measure') ops.pop();
  for (const o of ops) if (o.cond || gateDef(o.gate).kind !== 'unitary') throw new Error('Only unitary circuits (with measurements at the very end) are supported here');
  if (c.parameters().size || c.parameters().length) throw new Error('Bind the circuit parameters first');
  return { c, ops };
}
function apply(state, m, qs) {
  const k = qs.length, d = 1 << k, N = state.length / 2;
  const mask = qs.reduce((s, q) => s | (1 << q), 0), off = Array.from({ length: d }, (_, j) => qs.reduce((s, q, b) => s | (((j >> b) & 1) << q), 0));
  const re = new Float64Array(d), im = new Float64Array(d);
  for (let base = 0; base < N; base++) {
    if (base & mask) continue;
    for (let j = 0; j < d; j++) { re[j] = state[2 * (base | off[j])]; im[j] = state[2 * (base | off[j]) + 1]; }
    for (let r = 0; r < d; r++) {
      let x = 0, y = 0;
      for (let s = 0; s < d; s++) { const a = m[2 * (r * d + s)], b = m[2 * (r * d + s) + 1]; x += a * re[s] - b * im[s]; y += a * im[s] + b * re[s]; }
      state[2 * (base | off[r])] = x; state[2 * (base | off[r]) + 1] = y;
    }
  }
}
/** Operator-Schmidt terms of a two-qubit matrix; the first listed qubit is side A when firstIsA. */
function schmidtTerms(m, firstIsA) {
  const M = new Float64Array(32);
  for (let a = 0; a < 2; a++) for (let a2 = 0; a2 < 2; a2++) for (let b = 0; b < 2; b++) for (let b2 = 0; b2 < 2; b2++) {
    const r = firstIsA ? a | (b << 1) : b | (a << 1), c = firstIsA ? a2 | (b2 << 1) : b2 | (a2 << 1);
    const x = 2 * ((a * 2 + a2) * 4 + (b * 2 + b2)), y = 2 * (r * 4 + c);
    M[x] = m[y]; M[x + 1] = m[y + 1];
  }
  const G = new Float64Array(32);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) {
    const x = 2 * (k * 4 + i), y = 2 * (k * 4 + j), o = 2 * (i * 4 + j);
    G[o] += M[x] * M[y] + M[x + 1] * M[y + 1]; G[o + 1] += M[x] * M[y + 1] - M[x + 1] * M[y];
  }
  const { values, vectors } = eigh(G), terms = [];
  values.forEach((lam, k) => {
    if (lam < 1e-20) return;
    const v = vectors[k], A = new Float64Array(8), B = new Float64Array(8);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const x = 2 * (i * 4 + j);
      A[2 * i] += M[x] * v[2 * j] - M[x + 1] * v[2 * j + 1]; A[2 * i + 1] += M[x] * v[2 * j + 1] + M[x + 1] * v[2 * j];
    }
    for (let j = 0; j < 4; j++) { B[2 * j] = v[2 * j]; B[2 * j + 1] = -v[2 * j + 1]; }
    terms.push({ A, B });
  });
  return terms;
}

export function cutSimulate(circuit, { split, bitstrings, maxPaths = 4096 } = {}) {
  const { c, ops } = unitaryOps(circuit), n = c.qubits;
  if (n < 2) throw new Error('Cutting needs at least two qubits');
  const crossingAt = (s) => ops.reduce((k, o) => { const q = [...o.qubits, ...(o.controls || [])]; return k + (q.some(x => x < s) && q.some(x => x >= s) ? 1 : 0); }, 0);
  let cut = split;
  if (!cut) { let best = Infinity; for (let s = Math.max(1, Math.floor(n / 4)); s <= Math.min(n - 1, Math.ceil(3 * n / 4)); s++) { const cost = crossingAt(s) + Math.abs(s - n / 2) / n; if (cost < best) { best = cost; cut = s; } } }
  if (!(cut >= 1 && cut < n)) throw new Error(`Split must be between 1 and ${n - 1}`);
  const na = cut, nb = n - cut;
  if (na > 20 || nb > 20) throw new Error('Each half is limited to 20 qubits');
  let paths = 1;
  const steps = ops.map((o) => {
    const { qubits, m } = localMatrix(o), inA = qubits.filter(q => q < cut).length;
    if (inA === qubits.length) return { side: 0, m, q: qubits };
    if (!inA) return { side: 1, m, q: qubits.map(q => q - cut) };
    if (qubits.length !== 2) throw new Error(`A ${qubits.length}-qubit gate crosses the cut; transpile to two-qubit gates first`);
    const firstIsA = qubits[0] < cut, terms = schmidtTerms(m, firstIsA);
    paths *= terms.length;
    return { side: 2, terms, qa: [firstIsA ? qubits[0] : qubits[1]], qb: [(firstIsA ? qubits[1] : qubits[0]) - cut] };
  });
  if (paths > maxPaths) throw new Error(`This cut needs ${paths} paths (limit ${maxPaths}). Choose another split or a circuit with fewer crossing gates.`);
  let want = bitstrings;
  if (!want || !want.length) want = n <= 16 ? Array.from({ length: 1 << n }, (_, i) => i.toString(2).padStart(n, '0')) : ['0'.repeat(n), '1'.repeat(n)];
  const idx = want.map((s) => { if (s.length !== n || /[^01]/.test(s)) throw new Error(`Bitstrings must be ${n} characters of 0/1`); return { s, a: parseInt(s.slice(n - na), 2), b: parseInt(s.slice(0, nb), 2) }; });
  const re = new Float64Array(want.length), im = new Float64Array(want.length);
  const walk = (i, sa, sb) => {
    for (; i < steps.length && steps[i].side !== 2; i++) apply(steps[i].side ? sb : sa, steps[i].m, steps[i].q);
    if (i === steps.length) {
      idx.forEach(({ a, b }, k) => { re[k] += sa[2 * a] * sb[2 * b] - sa[2 * a + 1] * sb[2 * b + 1]; im[k] += sa[2 * a] * sb[2 * b + 1] + sa[2 * a + 1] * sb[2 * b]; });
      return;
    }
    const s = steps[i];
    for (const { A, B } of s.terms) { const x = sa.slice(), y = sb.slice(); apply(x, A, s.qa); apply(y, B, s.qb); walk(i + 1, x, y); }
  };
  const zero = (q) => { const v = new Float64Array(2 << q); v[0] = 1; return v; };
  walk(0, zero(na), zero(nb));
  const ph = c.phase || 0, cs = Math.cos(ph), sn = Math.sin(ph);
  const amplitudes = idx.map(({ s }, k) => { const x = re[k] * cs - im[k] * sn, y = re[k] * sn + im[k] * cs; return { bitstring: s, re: x, im: y, p: x * x + y * y }; });
  return {
    method: 'Schrödinger–Feynman cut (exact, classical)', qubits: n, split: cut, fragments: [na, nb],
    crossingGates: steps.filter(s => s.side === 2).length, paths, complete: want.length === 2 ** n,
    cost: { pathAmplitudes: paths * (2 ** na + 2 ** nb), denseAmplitudes: 2 ** n },
    amplitudes: amplitudes.length > 4096 ? amplitudes.sort((a, b) => b.p - a.p).slice(0, 4096) : amplitudes,
    totalProbability: amplitudes.reduce((s, a) => s + a.p, 0),
  };
}

const LETTERS = 'IXZY'; // index = x | z<<1
const PAULI = [[1, 0, 0, 0, 0, 0, 1, 0], [0, 0, 1, 0, 1, 0, 0, 0], [1, 0, 0, 0, 0, 0, -1, 0], [0, 0, 0, -1, 0, 1, 0, 0]];
function tensorPauli(digits) {
  let d = 1, m = Float64Array.of(1, 0);
  for (const g of digits) {          // digits[0] = lowest local qubit
    const p = PAULI[g], D = d * 2, o = new Float64Array(2 * D * D);
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
      const x = 2 * (i * d + j), y = 2 * (a * 2 + b), z = 2 * ((a * d + i) * D + (b * d + j));
      o[z] = p[y] * m[x] - p[y + 1] * m[x + 1]; o[z + 1] = p[y] * m[x + 1] + p[y + 1] * m[x];
    }
    m = o; d = D;
  }
  return m;
}
/** U†PU written in the Pauli basis: [[digits, coefficient]]. */
function conjugate(U, digits) {
  const k = digits.length, d = 1 << k, P = tensorPauli(digits), PU = new Float64Array(2 * d * d), R = new Float64Array(2 * d * d);
  const mulInto = (A, B, out, daggerA) => { for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) for (let l = 0; l < d; l++) {
    const x = 2 * (daggerA ? l * d + i : i * d + l), y = 2 * (l * d + j), o = 2 * (i * d + j), ai = daggerA ? -A[x + 1] : A[x + 1];
    out[o] += A[x] * B[y] - ai * B[y + 1]; out[o + 1] += A[x] * B[y + 1] + ai * B[y];
  } };
  mulInto(P, U, PU, false); mulInto(U, PU, R, true);
  const res = [];
  for (let code = 0; code < 4 ** k; code++) {
    const ds = Array.from({ length: k }, (_, q) => (code >> (2 * q)) & 3), Q = tensorPauli(ds);
    let tr = 0;
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) { const x = 2 * (i * d + j), y = 2 * (j * d + i); tr += Q[x] * R[y] - Q[x + 1] * R[y + 1]; }
    if (Math.abs(tr / d) > 1e-12) res.push([ds, tr / d]);
  }
  return res;
}
/** "ZZI" (leftmost = highest qubit) or sparse "Z0 X5" → array string indexed by qubit. */
function pauliKey(label, n) {
  const s = String(label).toUpperCase().trim(), chars = Array(n).fill('I');
  if (/^[IXYZ]+$/.test(s) && s.length === n) return [...s].reverse().join('');
  for (const part of s.split(/\s+/)) {
    const m = /^([IXYZ])(\d+)$/.exec(part);
    if (!m || +m[2] >= n) throw new Error(`Cannot read observable "${label}": use ${n} letters, or terms like "Z0 Z${n - 1}"`);
    chars[+m[2]] = m[1];
  }
  return chars.join('');
}
export function pauliPropagate(circuit, observable, { threshold = 0, maxWeight = Infinity, maxTerms = 200000 } = {}) {
  const { c, ops } = unitaryOps(circuit), n = c.qubits;
  let terms = new Map();
  for (const [label, coeff] of Object.entries(observable)) { const key = pauliKey(label, n); terms.set(key, (terms.get(key) || 0) + Number(coeff)); }
  let discarded = 0, peak = terms.size, dropped = 0;
  const cache = new Map();
  for (let i = ops.length - 1; i >= 0; i--) {
    const { qubits, m } = localMatrix(ops[i]);
    if (qubits.length > 4) throw new Error('Propagation handles gates on at most 4 qubits; transpile first');
    const sig = `${ops[i].gate}|${(ops[i].params || []).join(',')}|${(ops[i].controls || []).length}|${ops[i].matrix ? i : ''}`;
    const next = new Map();
    for (const [key, coeff] of terms) {
      let local = '';
      for (const q of qubits) local += key[q];
      if (/^I*$/.test(local)) { next.set(key, (next.get(key) || 0) + coeff); continue; }
      let image = cache.get(sig + local);
      if (!image) { image = conjugate(m, [...local].map(ch => LETTERS.indexOf(ch))); cache.set(sig + local, image); }
      for (const [ds, w] of image) {
        const chars = key.split('');
        qubits.forEach((q, b) => { chars[q] = LETTERS[ds[b]]; });
        const k2 = chars.join('');
        next.set(k2, (next.get(k2) || 0) + coeff * w);
      }
    }
    for (const [key, v] of next) {
      const small = Math.abs(v) < 1e-14;
      if (small || Math.abs(v) < threshold || (maxWeight < n && n - (key.split('I').length - 1) > maxWeight)) { next.delete(key); if (!small) { discarded += Math.abs(v); dropped++; } }
    }
    if (next.size > maxTerms) throw new Error(`The observable grew past ${maxTerms} Pauli terms. Raise the threshold or lower the maximum weight (both report an error bound).`);
    terms = next; peak = Math.max(peak, terms.size);
  }
  let value = 0;
  for (const [key, v] of terms) if (!/[XY]/.test(key)) value += v;
  return { method: 'Pauli propagation (Heisenberg picture)', qubits: n, value, exact: dropped === 0, errorBound: discarded, droppedTerms: dropped, finalTerms: terms.size, peakTerms: peak };
}

/** Follow a Pauli error injected after `after` layers forwards through the rest of the circuit. */
export function trackError(circuit, { qubit = 0, pauli = 'X', after = 0 } = {}) {
  const { c, ops } = unitaryOps(circuit), n = c.qubits;
  if (!(qubit >= 0 && qubit < n) || !'XYZ'.includes(pauli)) throw new Error('Choose a qubit in range and X, Y or Z');
  const start = Math.max(0, Math.min(ops.length, after));
  let terms = new Map([['I'.repeat(qubit) + pauli + 'I'.repeat(n - 1 - qubit), 1]]);
  const show = (m) => [...m].map(([key, v]) => ({ pauli: [...key].reverse().join(''), weight: n - (key.split('I').length - 1), coeff: v }));
  const steps = [{ after: start, gate: 'error injected', terms: show(terms) }];
  for (let i = start; i < ops.length; i++) {
    const { qubits, m } = localMatrix(ops[i]);
    if (qubits.length > 4) throw new Error('Transpile gates larger than 4 qubits first');
    const d = 1 << qubits.length, dag = new Float64Array(m.length);
    for (let r = 0; r < d; r++) for (let k = 0; k < d; k++) { dag[2 * (r * d + k)] = m[2 * (k * d + r)]; dag[2 * (r * d + k) + 1] = -m[2 * (k * d + r) + 1]; }
    const next = new Map();
    for (const [key, v] of terms) {
      const local = qubits.map(q => key[q]).join('');
      const image = /^I*$/.test(local) ? [[[...local].map(() => 0), 1]] : conjugate(dag, [...local].map(ch => LETTERS.indexOf(ch)));
      for (const [ds, w] of image) {
        const chars = key.split('');
        qubits.forEach((q, b) => { chars[q] = LETTERS[ds[b]]; });
        next.set(chars.join(''), (next.get(chars.join('')) || 0) + v * w);
      }
    }
    for (const [key, v] of next) if (Math.abs(v) < 1e-12) next.delete(key);
    if (next.size > 256) throw new Error('The error spreads over more than 256 Pauli terms here; tracking is meant for mostly-Clifford circuits');
    terms = next;
    steps.push({ after: i + 1, gate: `${ops[i].gate} q${[...(ops[i].controls || []), ...ops[i].qubits].join(',q')}`, terms: show(terms) });
  }
  return { qubits: n, steps };
}
