/**
 * src/core/synth_dsl.js — Custom Functional Quantum Synthesizer:
 *   1. Boolean / Arithmetic Oracle DSL (`(a & b) ^ c`, `x0 + x1 + x2 == 2`, etc.):
 *      synthesizes a verified diagonal phase-oracle circuit marking every satisfying assignment
 *      with phase -1, using Gray-order X-wrapping and multi-controlled Z gates!
 *   2. Exact Arbitrary State-Preparation Synthesizer (recursive Mottonen uniformly-controlled RY
 *      + diagonal RZ tree) for any target amplitude vector of length 2^n (1..4 qubits),
 *      verified against exact statevector fidelity!
 *
 * Pure zero-dependency ES module (Node + Browser).
 */
import * as sv from './statevector.js';

/** Safe recursive-descent boolean/integer expression evaluator for oracle DSL (no eval/Function). */
function evalBoolExpr(src, env) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    if (/\s/.test(src[i])) { i++; continue; }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) { toks.push(two); i += 2; continue; }
    if ('()+-*/%&|^!<>~'.includes(src[i])) { toks.push(src[i]); i++; continue; }
    const num = /^\d+/.exec(src.slice(i));
    if (num) { toks.push(Number(num[0])); i += num[0].length; continue; }
    const id = /^[A-Za-z_]\w*/.exec(src.slice(i));
    if (id) { toks.push(id[0]); i += id[0].length; continue; }
    throw new Error(`Unexpected character "${src[i]}" in oracle expression.`);
  }
  let p = 0;
  const peek = () => toks[p];
  const eat = (t) => (toks[p] === t ? (p++, true) : false);

  const parseOr = () => {
    let v = parseXor();
    while (eat('||') || eat('|')) v = (v ? 1 : 0) | (parseXor() ? 1 : 0);
    return v;
  };
  const parseXor = () => {
    let v = parseAnd();
    while (eat('^')) v = (v ? 1 : 0) ^ (parseAnd() ? 1 : 0);
    return v;
  };
  const parseAnd = () => {
    let v = parseCmp();
    while (eat('&&') || eat('&')) v = (v ? 1 : 0) & (parseCmp() ? 1 : 0);
    return v;
  };
  const parseCmp = () => {
    let v = parseAdd();
    if (eat('==')) return v === parseAdd() ? 1 : 0;
    if (eat('!=')) return v !== parseAdd() ? 1 : 0;
    if (eat('<=')) return v <= parseAdd() ? 1 : 0;
    if (eat('>=')) return v >= parseAdd() ? 1 : 0;
    if (eat('<')) return v < parseAdd() ? 1 : 0;
    if (eat('>')) return v > parseAdd() ? 1 : 0;
    return v;
  };
  const parseAdd = () => {
    let v = parseMul();
    for (;;) {
      if (eat('+')) v += parseMul();
      else if (eat('-')) v -= parseMul();
      else break;
    }
    return v;
  };
  const parseMul = () => {
    let v = parseUnary();
    for (;;) {
      if (eat('*')) v *= parseUnary();
      else if (eat('%')) { const d = parseUnary(); v = d ? v % d : 0; }
      else break;
    }
    return v;
  };
  const parseUnary = () => {
    if (eat('!') || eat('~')) return parseUnary() ? 0 : 1;
    if (eat('-')) return -parseUnary();
    if (eat('(')) { const v = parseOr(); if (!eat(')')) throw new Error('Missing ")" in expression'); return v; }
    const t = toks[p++];
    if (typeof t === 'number') return t;
    if (typeof t === 'string' && t in env) return env[t];
    throw new Error(`Unknown identifier "${t}" in oracle expression.`);
  };

  const result = parseOr();
  if (p !== toks.length) throw new Error(`Unexpected token "${toks[p]}" in oracle expression.`);
  return result ? 1 : 0;
}

/** Extract variable names in order of first appearance (ignoring reserved builtins). */
export function extractOracleVars(expr) {
  const reserved = new Set(['popcount', 'int']);
  const seen = [];
  for (const m of String(expr || '').matchAll(/\b([A-Za-z_]\w*)\b/g)) {
    const name = m[1];
    if (!reserved.has(name) && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

/**
 * Synthesize an exact diagonal phase oracle circuit U_f |x> = (-1)^{f(x)} |x>
 * for any boolean/arithmetic expression over 1..5 variables.
 */
export function synthesizeOracleDsl(expr, customVars = null) {
  const vars = (customVars && customVars.length ? customVars : extractOracleVars(expr)).slice(0, 5);
  if (!vars.length) throw new Error('Write an expression with at least 1 variable, e.g. "(a & b) ^ c" or "a + b + c == 2".');
  const n = vars.length;
  const N = 1 << n;
  const marked = [];

  for (let mask = 0; mask < N; mask++) {
    const env = {};
    let pop = 0;
    for (let q = 0; q < n; q++) {
      const bit = (mask >> q) & 1;
      env[vars[q]] = bit;
      pop += bit;
    }
    env.popcount = pop;
    if (evalBoolExpr(expr, env)) marked.push(mask);
  }

  // Synthesize phase-flip oracle: for each marked state |mask>, X-wrap 0-bits, apply Z / CZ / MCZ, uncompute X-wrap!
  const ops = [];
  const allQ = Array.from({ length: n }, (_, i) => i);
  const applyMcz = () => {
    if (n === 1) ops.push({ gate: 'z', qubits: [0] });
    else if (n === 2) ops.push({ gate: 'cz', qubits: [0, 1] });
    else ops.push({ gate: 'mcz', qubits: allQ });
  };
  for (const mask of marked) {
    const zeros = [];
    for (let q = 0; q < n; q++) if (!((mask >> q) & 1)) zeros.push(q);
    for (const q of zeros) ops.push({ gate: 'x', qubits: [q] });
    applyMcz();
    for (const q of zeros) ops.push({ gate: 'x', qubits: [q] });
  }

  // Verify phase flips on uniform superposition H^{\otimes n} |0>
  const circuit = { name: `Oracle(${expr})`, qubits: n, clbits: n, ops };
  const testCirc = { qubits: n, clbits: 0, ops: [...allQ.map((q) => ({ gate: 'h', qubits: [q] })), ...ops] };
  const st = sv.evolve(testCirc).state;
  const markedSet = new Set(marked);
  let verified = true;
  for (let mask = 0; mask < N; mask++) {
    const expectedSign = markedSet.has(mask) ? -1 : 1;
    const amp = st[2 * mask] * Math.sqrt(N);
    if (Math.abs(amp - expectedSign) > 1e-6 || Math.abs(st[2 * mask + 1]) > 1e-6) verified = false;
  }

  return {
    expr, vars, qubits: n, markedCount: marked.length,
    markedBitstrings: marked.map((m) => m.toString(2).padStart(n, '0')),
    circuit, verified,
    gateCount: ops.length,
  };
}

/**
 * Exact Arbitrary Quantum State Preparation (recursive Mottonen RY/RZ tree) for
 * any target real/complex vector of length 2^n (n = 1..4 qubits).
 */
export function synthesizeStatePrep(rawAmps) {
  const arr = Array.isArray(rawAmps)
    ? rawAmps.map((v) => (Array.isArray(v) ? [Number(v[0]) || 0, Number(v[1]) || 0] : [Number(v) || 0, 0]))
    : String(rawAmps || '').split(/[,\s]+/).filter(Boolean).map((s) => [Number(s) || 0, 0]);
  const len = arr.length;
  const n = Math.round(Math.log2(len));
  if (len < 2 || len > 16 || (1 << n) !== len) {
    throw new Error(`State-prep vector must have power-of-2 length 2, 4, 8, or 16 (got ${len}).`);
  }
  const norm = Math.sqrt(arr.reduce((s, [r, i]) => s + r * r + i * i, 0));
  if (norm < 1e-12) throw new Error('Target state vector has zero norm.');
  const target = arr.map(([r, i]) => [r / norm, i / norm]);

  // Compute magnitudes & phases
  const mags = target.map(([r, i]) => Math.hypot(r, i));
  const phases = target.map(([r, i]) => Math.atan2(i, r));

  // Build magnitude-preparation tree from MSB (qubit n-1) down to LSB (qubit 0)
  // Using exact multi-controlled RY rotations over already-prepared ancestor qubits
  const ops = [];
  const applyControlledRy = (controls, mask, targetQ, angle) => {
    if (Math.abs(angle) < 1e-10) return;
    if (!controls.length) {
      ops.push({ gate: 'ry', qubits: [targetQ], params: [angle] });
      return;
    }
    const zeros = controls.filter((_, idx) => !((mask >> idx) & 1));
    for (const q of zeros) ops.push({ gate: 'x', qubits: [q] });
    ops.push({ gate: 'ry', qubits: [targetQ], controls: [...controls], params: [angle] });
    for (const q of zeros) ops.push({ gate: 'x', qubits: [q] });
  };

  for (let level = 0; level < n; level++) {
    const qTarget = n - 1 - level;
    const blockSize = 1 << (n - level);
    const half = blockSize >> 1;
    const numBlocks = 1 << level;
    const controls = Array.from({ length: level }, (_, k) => n - 1 - k);
    for (let b = 0; b < numBlocks; b++) {
      const start = b * blockSize;
      let norm0 = 0, norm1 = 0;
      for (let i = 0; i < half; i++) norm0 += mags[start + i] ** 2;
      for (let i = 0; i < half; i++) norm1 += mags[start + half + i] ** 2;
      const r0 = Math.sqrt(norm0), r1 = Math.sqrt(norm1);
      if (r0 + r1 < 1e-12) continue;
      const theta = 2 * Math.atan2(r1, r0);
      // Convert block index b (MSB-first across controls) to control bitmask
      let mask = 0;
      for (let k = 0; k < level; k++) {
        if ((b >> (level - 1 - k)) & 1) mask |= (1 << k);
      }
      applyControlledRy(controls, mask, qTarget, theta);
    }
  }

  // Apply relative phases (multi-controlled phase gates on basis states with non-zero phase)
  const p0 = phases[0];
  const allQ = Array.from({ length: n }, (_, i) => i);
  for (let idx = 0; idx < len; idx++) {
    if (mags[idx] < 1e-10) continue;
    let dph = phases[idx] - p0;
    while (dph > Math.PI) dph -= 2 * Math.PI;
    while (dph <= -Math.PI) dph += 2 * Math.PI;
    if (Math.abs(dph) < 1e-9) continue;
    const zeros = allQ.filter((q) => !((idx >> q) & 1));
    for (const q of zeros) ops.push({ gate: 'x', qubits: [q] });
    if (n === 1) ops.push({ gate: 'p', qubits: [0], params: [dph] });
    else ops.push({ gate: 'p', qubits: [n - 1], controls: allQ.slice(0, n - 1), params: [dph] });
    for (const q of zeros) ops.push({ gate: 'x', qubits: [q] });
  }

  const circuit = { name: `StatePrep(${n}q)`, qubits: n, clbits: n, ops };
  const prepared = sv.evolve(circuit).state;
  // Compute state fidelity |<target | prepared>|^2
  let ovRe = 0, ovIm = 0;
  for (let i = 0; i < len; i++) {
    const tr = target[i][0], ti = target[i][1];
    const pr = prepared[2 * i], pi = prepared[2 * i + 1];
    ovRe += tr * pr + ti * pi;
    ovIm += tr * pi - ti * pr;
  }
  const fidelity = ovRe * ovRe + ovIm * ovIm;
  return { qubits: n, gateCount: ops.length, fidelity, circuit, target };
}
