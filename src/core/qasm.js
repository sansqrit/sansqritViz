/**
 * src/core/qasm.js — OpenQASM 2.0 / 3.0 import and export, plus the shared
 * gate-lowering machinery used by every exporter.
 *
 * Conventions
 *   • Gate semantics follow gates.js (= Qiskit). `cu3` / `cu(…,0)` are the
 *     controlled Qiskit-U3 (our `cu`), `u1` = `p`, `u3` = `u`.
 *   • Registers are flattened to one index space in declaration order; the
 *     original registers are kept in `circuit.meta.registers`.
 *   • OpenQASM 2 conditions (`if(c==v)`) can only test a whole classical
 *     register. `toQasm2` therefore emits a condition only when its bit list is
 *     exactly one declared register (the single register `c`, or a register
 *     from `meta.registers`); with `opts.bitRegisters` it declares one 1-bit
 *     register per classical bit (c0, c1, …) so single-bit conditions work.
 *     Anything else throws an `ExportError` that says to use OpenQASM 3.
 *   • OpenQASM 3: the built-in `U(θ,φ,λ)` is read as the specification defines
 *     it (e^{iθ/2}·u3). The phase only matters under `ctrl @`, where it is
 *     applied exactly. On export `U`/`u2` are used only for uncontrolled
 *     top-level gates; inside gate bodies an explicit rz·ry·rz + gphase form is
 *     written so that `ctrl @` of any emitted definition is exact.
 *   • Global phases of uncontrolled gates are dropped on import (they are
 *     unobservable); an explicit top-level `gphase(x);` is kept in circuit.phase.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { GATES, GATE_ALIASES } from './gates.js';
import { Circuit, range } from './circuit.js';
import { parseExpr, evalAst } from './expr.js';
import { zyz, equalUpToPhase } from './linalg.js';
import { unitary as circuitUnitary } from './statevector.js';

const PI = Math.PI;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Error raised by `fromQasm`; carries `line`, `col`, `endCol` (1-based) and `reason`. */
export class QasmError extends Error {
  constructor(message, tok) {
    const line = tok ? tok.line : 1, col = tok ? tok.col : 1;
    super(`line ${line}:${col}: ${message}`);
    this.name = 'QasmError';
    this.line = line; this.col = col; this.endCol = tok && tok.end ? tok.end : col + 1;
    this.reason = message; this.severity = 'error';
  }
}

/** Error raised by any exporter for constructs the target cannot express. `format` and `gate` say where. */
export class ExportError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'ExportError';
    this.format = info.format || null;
    this.gate = info.gate || null;
  }
}

// ── parameter arithmetic (numbers stay numbers, symbols become expression strings) ──
const isNum = (p) => typeof p === 'number';
const lit = (x) => (isNum(x) ? (x < 0 ? `(${x})` : String(x)) : `(${x})`);
/** p·k for a numeric k. */
export function pScale(p, k) {
  if (isNum(p)) return p * k;
  if (k === 0) return 0;
  if (k === 1) return p;
  if (k === -1) return `-(${p})`;
  if (k === 0.5) return `(${p})/2`;
  if (k === -0.5) return `-(${p})/2`;
  return `(${p})*${lit(k)}`;
}
/** a + b. */
export function pAdd(a, b) {
  if (isNum(a) && isNum(b)) return a + b;
  if (isNum(a) && a === 0) return b;
  if (isNum(b) && b === 0) return a;
  return `${lit(a)}+${lit(b)}`;
}
export const pNeg = (p) => pScale(p, -1);
const isZero = (p) => isNum(p) && Math.abs(p) < 1e-14;

// ── expression printing ──────────────────────────────────────────────────────
const EXPR_CONSTS = new Set(['pi', 'π', 'tau', 'τ', 'e', 'euler']);
const isConstName = (n) => EXPR_CONSTS.has(n) || EXPR_CONSTS.has(n.toLowerCase());

/**
 * Format a number: exact small multiples of π become "3*pi/4", everything else
 * the shortest decimal that round-trips. opts: { pi='pi', forceDecimal, sciDecimal }.
 */
export function fmtNumber(x, o = {}) {
  const pi = o.pi || 'pi';
  if (Object.is(x, -0)) x = 0;
  const D = (n) => (o.forceDecimal ? `${n}.0` : `${n}`);
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return D(x);
  for (const den of [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 32, 64, 128, 256]) {
    const num = (x * den) / PI, r = Math.round(num);
    if (r !== 0 && Math.abs(r) <= 512 && Math.abs(num - r) < 1e-12 * Math.max(1, Math.abs(r))) {
      const a = Math.abs(r), sign = r < 0 ? '-' : '';
      const top = a === 1 ? pi : `${D(a)}*${pi}`;
      return den === 1 ? `${sign}${top}` : `${sign}${top}/${D(den)}`;
    }
  }
  let s = String(x);
  if ((o.forceDecimal || o.sciDecimal) && !s.split('e')[0].includes('.')) s = s.replace(/^(-?\d+)/, '$1.0');
  return s;
}

const PREC = { '+': 1, '-': 1, '*': 2, '/': 2 };
/**
 * Print an expr.js AST in a target dialect:
 * { num(x)→string, pi:string, pow(a,b)→string, fn(name,args[])→string, sym(name)→string }.
 */
export function printAst(ast, d, prec = 0, right = false) {
  switch (ast.k) {
    case 'num': { const s = d.num(ast.v); return prec > 0 && !/^[\w.]+$/.test(s) ? `(${s})` : s; }
    case 'sym': {
      if (isConstName(ast.n)) {
        const l = ast.n.toLowerCase();
        if (l === 'pi' || l === 'π') return d.pi;
        if (l === 'tau' || l === 'τ') return printAst({ k: 'bin', op: '*', a: { k: 'num', v: 2 }, b: { k: 'sym', n: 'pi' } }, d, prec, right);
        return printAst({ k: 'num', v: Math.E }, d, prec, right);
      }
      return d.sym ? d.sym(ast.n) : ast.n;
    }
    case 'un': { const s = `-${printAst(ast.a, d, 3)}`; return prec > 0 ? `(${s})` : s; }
    case 'bin': {
      if (ast.op === '^') { const s = d.pow(printAst(ast.a, d, 5), printAst(ast.b, d, 5)); return prec >= 3 ? `(${s})` : s; }
      const p = PREC[ast.op];
      const sep = p === 1 ? ' ' : '';
      const s = `${printAst(ast.a, d, p, false)}${sep}${ast.op}${sep}${printAst(ast.b, d, p, true)}`;
      return p < prec || (p === prec && right) ? `(${s})` : s;
    }
    case 'call': return d.fn(ast.f, ast.args.map((a) => printAst(a, d, 0)));
    default: throw new ExportError('Bad expression');
  }
}

const fnTable = (table, where) => (f, args) => {
  const n = table[f] || table[f.toLowerCase()];
  if (!n) throw new ExportError(`Function "${f}" has no equivalent in ${where}; bind the parameter to a number first.`);
  return `${n}(${args.join(', ')})`;
};
/** Expression dialects shared with exporters.js. */
export const DIALECTS = {
  generic: { num: (x) => fmtNumber(x), pi: 'pi', pow: (a, b) => `${a}^${b}`, fn: (f, args) => `${f}(${args.join(', ')})` },
  qasm2: { num: (x) => fmtNumber(x, { sciDecimal: true }), pi: 'pi', pow: (a, b) => `${a}^${b}`,
    fn: fnTable({ sin: 'sin', cos: 'cos', tan: 'tan', exp: 'exp', ln: 'ln', log: 'ln', sqrt: 'sqrt' }, 'OpenQASM 2') },
  qasm3: { num: (x) => fmtNumber(x), pi: 'pi', pow: (a, b) => `${a}**${b}`,
    fn: fnTable({ sin: 'sin', cos: 'cos', tan: 'tan', exp: 'exp', ln: 'log', log: 'log', sqrt: 'sqrt', asin: 'arcsin', acos: 'arccos', atan: 'arctan',
      arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan', floor: 'floor', ceil: 'ceiling', ceiling: 'ceiling', pow: 'pow', mod: 'mod' }, 'OpenQASM 3') },
};

/** Format a parameter (number or expression string) in a dialect. */
export function formatParam(p, d) {
  if (isNum(p)) return d.num(p);
  let ast;
  try { ast = parseExpr(p); } catch (e) { throw new ExportError(`Invalid parameter expression "${p}": ${e.message}`); }
  return printAst(ast, d);
}

function astFree(ast, acc = new Set()) {
  if (ast.k === 'sym') { if (!isConstName(ast.n)) acc.add(ast.n); }
  else if (ast.k === 'un') astFree(ast.a, acc);
  else if (ast.k === 'bin') { astFree(ast.a, acc); astFree(ast.b, acc); }
  else if (ast.k === 'call') ast.args.forEach((a) => astFree(a, acc));
  return acc;
}
function astSubst(ast, env) {
  switch (ast.k) {
    case 'sym': return own(env, ast.n) ? env[ast.n] : ast;
    case 'un': return { k: 'un', op: '-', a: astSubst(ast.a, env) };
    case 'bin': return { k: 'bin', op: ast.op, a: astSubst(ast.a, env), b: astSubst(ast.b, env) };
    case 'call': return { k: 'call', f: ast.f, args: ast.args.map((a) => astSubst(a, env)) };
    default: return ast;
  }
}
/** AST → number when closed, otherwise a canonical expression string. */
function finalizeAst(ast) {
  if (astFree(ast).size === 0) return evalAst(ast);
  return printAst(ast, DIALECTS.generic);
}
const toAst = (p) => (isNum(p) ? { k: 'num', v: p } : parseExpr(p));
const NUM = (v) => ({ k: 'num', v });

/** Substitute some (or all) free symbols with numbers; returns a new Circuit, other symbols stay symbolic. */
export function bindParams(circuit, values = {}) {
  const c = Circuit.from(circuit);
  const env = {};
  for (const [k, v] of Object.entries(values)) env[k] = NUM(Number(v));
  const sub = (p, shadow) => {
    if (isNum(p)) return p;
    const e = { ...env };
    for (const s of shadow) delete e[s];
    return finalizeAst(astSubst(parseExpr(p), e));
  };
  const walk = (ops, shadow) => ops.forEach((op) => { if (op.params) op.params = op.params.map((p) => sub(p, shadow)); });
  walk(c.ops, []);
  for (const d of Object.values(c.gates)) walk(d.ops || [], d.params || []);
  c.phase = sub(c.phase || 0, []);
  return c;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Decomposition rules. Each rule maps (qubits, params) → { ops, phase } with
//  gate = e^{i·phase} · (ops applied left to right). Parameters may be symbolic.
//  Every rule is verified numerically against opMatrix in tests/core/interop.test.js.
// ═════════════════════════════════════════════════════════════════════════════
const mk = (gate, qubits, params) => (params && params.length ? { gate, qubits, params } : { gate, qubits });
const free = (o) => ({ ...o, free: true }); // conjugation partner: needs no control when the gate is controlled

export const RULES = {
  id: () => ({ ops: [] }),
  sx: ([a]) => ({ ops: [mk('sdg', [a]), mk('h', [a]), mk('sdg', [a])], phase: PI / 4 }),
  sxdg: ([a]) => ({ ops: [mk('s', [a]), mk('h', [a]), mk('s', [a])], phase: -PI / 4 }),
  u2: ([a], [phi, lam]) => ({ ops: [mk('u', [a], [PI / 2, phi, lam])] }),
  r: ([a], [th, phi]) => ({ ops: [mk('u', [a], [th, pAdd(phi, -PI / 2), pAdd(pNeg(phi), PI / 2)])] }),
  p: ([a], [lam]) => ({ ops: [mk('rz', [a], [lam])], phase: pScale(lam, 0.5) }),
  u: ([a], [th, phi, lam]) => ({ ops: [mk('rz', [a], [lam]), mk('ry', [a], [th]), mk('rz', [a], [phi])], phase: pScale(pAdd(phi, lam), 0.5) }),
  swap: ([a, b]) => ({ ops: [mk('cx', [a, b]), mk('cx', [b, a]), mk('cx', [a, b])] }),
  iswap: ([a, b]) => ({ ops: [mk('s', [a]), mk('s', [b]), mk('h', [a]), mk('cx', [a, b]), mk('cx', [b, a]), mk('h', [b])] }),
  iswapdg: ([a, b]) => ({ ops: [mk('h', [b]), mk('cx', [b, a]), mk('cx', [a, b]), mk('h', [a]), mk('sdg', [b]), mk('sdg', [a])] }),
  dcx: ([a, b]) => ({ ops: [mk('cx', [a, b]), mk('cx', [b, a])] }),
  dcxdg: ([a, b]) => ({ ops: [mk('cx', [b, a]), mk('cx', [a, b])] }),
  ecr: ([a, b]) => ({ ops: [mk('s', [a]), mk('sx', [b]), mk('cx', [a, b]), mk('x', [a])], phase: -PI / 4 }),
  rzz: ([a, b], [th]) => ({ ops: [free(mk('cx', [a, b])), mk('rz', [b], [th]), free(mk('cx', [a, b]))] }),
  rxx: ([a, b], [th]) => ({ ops: [free(mk('h', [a])), free(mk('h', [b])), free(mk('cx', [a, b])), mk('rz', [b], [th]), free(mk('cx', [a, b])), free(mk('h', [a])), free(mk('h', [b]))] }),
  ryy: ([a, b], [th]) => ({ ops: [free(mk('rx', [a], [PI / 2])), free(mk('rx', [b], [PI / 2])), free(mk('cx', [a, b])), mk('rz', [b], [th]),
    free(mk('cx', [a, b])), free(mk('rx', [a], [-PI / 2])), free(mk('rx', [b], [-PI / 2]))] }),
  rzx: ([a, b], [th]) => ({ ops: [free(mk('h', [b])), free(mk('cx', [a, b])), mk('rz', [b], [th]), free(mk('cx', [a, b])), free(mk('h', [b]))] }),
  cy: ([c, t]) => ({ ops: [mk('sdg', [t]), mk('cx', [c, t]), mk('s', [t])] }),
  cz: ([c, t]) => ({ ops: [mk('h', [t]), mk('cx', [c, t]), mk('h', [t])] }),
  ch: ([c, t]) => ({ ops: [mk('ry', [t], [-PI / 4]), mk('cz', [c, t]), mk('ry', [t], [PI / 4])] }),
  cs: ([c, t]) => ({ ops: [mk('cp', [c, t], [PI / 2])] }),
  csdg: ([c, t]) => ({ ops: [mk('cp', [c, t], [-PI / 2])] }),
  csx: ([c, t]) => ({ ops: [mk('h', [t]), mk('cp', [c, t], [PI / 2]), mk('h', [t])] }),
  csxdg: ([c, t]) => ({ ops: [mk('h', [t]), mk('cp', [c, t], [-PI / 2]), mk('h', [t])] }),
  cp: ([c, t], [lam]) => ({ ops: [mk('p', [c], [pScale(lam, 0.5)]), mk('cx', [c, t]), mk('p', [t], [pScale(lam, -0.5)]), mk('cx', [c, t]), mk('p', [t], [pScale(lam, 0.5)])] }),
  crz: ([c, t], [th]) => ({ ops: [mk('rz', [t], [pScale(th, 0.5)]), mk('cx', [c, t]), mk('rz', [t], [pScale(th, -0.5)]), mk('cx', [c, t])] }),
  cry: ([c, t], [th]) => ({ ops: [mk('ry', [t], [pScale(th, 0.5)]), mk('cx', [c, t]), mk('ry', [t], [pScale(th, -0.5)]), mk('cx', [c, t])] }),
  crx: ([c, t], [th]) => ({ ops: [mk('h', [t]), mk('rz', [t], [pScale(th, 0.5)]), mk('cx', [c, t]), mk('rz', [t], [pScale(th, -0.5)]), mk('cx', [c, t]), mk('h', [t])] }),
  cu: ([c, t], [th, phi, lam]) => ({ ops: [mk('p', [c], [pScale(pAdd(lam, phi), 0.5)]), mk('p', [t], [pScale(pAdd(lam, pNeg(phi)), 0.5)]), mk('cx', [c, t]),
    mk('u', [t], [pScale(th, -0.5), 0, pScale(pAdd(phi, lam), -0.5)]), mk('cx', [c, t]), mk('u', [t], [pScale(th, 0.5), phi, 0])] }),
  ccx: ([a, b, c]) => ({ ops: [mk('h', [c]), mk('cx', [b, c]), mk('tdg', [c]), mk('cx', [a, c]), mk('t', [c]), mk('cx', [b, c]), mk('tdg', [c]), mk('cx', [a, c]),
    mk('t', [b]), mk('t', [c]), mk('h', [c]), mk('cx', [a, b]), mk('t', [a]), mk('tdg', [b]), mk('cx', [a, b])] }),
  ccz: ([a, b, c]) => ({ ops: [mk('h', [c]), mk('ccx', [a, b, c]), mk('h', [c])] }),
  cswap: ([c, a, b]) => ({ ops: [mk('cx', [b, a]), mk('ccx', [c, a, b]), mk('cx', [b, a])] }),
  mcx: (q) => {
    const n = q.length - 1, t = q[n];
    if (n === 1) return { ops: [mk('cx', q)] };
    if (n === 2) return { ops: [mk('ccx', q)] };
    return { ops: [mk('h', [t]), mk('mcp', q, [PI]), mk('h', [t])] };
  },
  mcz: (q) => {
    const n = q.length - 1;
    if (n === 1) return { ops: [mk('cz', q)] };
    if (n === 2) return { ops: [mk('ccz', q)] };
    return { ops: [mk('mcp', q, [PI])] };
  },
  mcp: (q, [lam]) => {
    const n = q.length - 1;
    if (n === 1) return { ops: [mk('cp', q, [lam])] };
    const t = q[n], cn = q[n - 1], rest = q.slice(0, n - 1), half = pScale(lam, 0.5);
    return { ops: [mk('cp', [cn, t], [half]), mk('mcx', [...rest, cn]), mk('cp', [cn, t], [pNeg(half)]), mk('mcx', [...rest, cn]), mk('mcp', [...rest, t], [half])] };
  },
};

const FOLD = { x: ['cx', 'ccx'], y: ['cy'], z: ['cz', 'ccz'], h: ['ch'], s: ['cs'], sdg: ['csdg'], sx: ['csx'], sxdg: ['csxdg'], p: ['cp'],
  rx: ['crx'], ry: ['cry'], rz: ['crz'], u: ['cu'], swap: ['cswap'] };
const VARIADIC = { x: 'mcx', z: 'mcz', p: 'mcp' };
/** Name of the library gate that is `base` with `nc` controls, or null. */
export function foldName(base, nc) {
  if (!nc) return base;
  const f = FOLD[base];
  if (f && f[nc - 1]) return f[nc - 1];
  return VARIADIC[base] || null;
}
const libGate = (id) => (own(GATES, id) ? GATES[id] : own(GATE_ALIASES, id) ? GATES[GATE_ALIASES[id]] : null);

/** Split an op into its uncontrolled base gate, all controls (own, then extra) and targets. */
export function unfoldOp(op) {
  const g = libGate(op.gate);
  if (!g) throw new ExportError(`Unknown gate "${op.gate}"`, { gate: op.gate });
  const extra = op.controls || [];
  if (g.variadic === 'controls') return { base: g.base, ctrls: [...op.qubits.slice(0, -1), ...extra], targets: [op.qubits[op.qubits.length - 1]] };
  if (g.ctrl > 0) return { base: g.base, ctrls: [...op.qubits.slice(0, g.ctrl), ...extra], targets: op.qubits.slice(g.ctrl) };
  return { base: g.id, ctrls: extra, targets: op.qubits };
}

/** Rewrite `controls` into a named library gate where one exists (x+1 control → cx, …). */
export function foldOp(op) {
  if (!(op.controls && op.controls.length)) return op;
  const g = libGate(op.gate);
  if (!g || g.kind !== 'unitary') return op;
  const { base, ctrls, targets } = unfoldOp(op);
  const named = foldName(base, ctrls.length);
  if (!named || named === 'unitary') return op;
  const o = { ...op, gate: named, qubits: [...ctrls, ...targets] };
  delete o.controls;
  return o;
}

function ctrlPhaseOps(beta, ctrls) {
  if (isZero(beta)) return [];
  const last = ctrls[ctrls.length - 1], rest = ctrls.slice(0, -1);
  const o = mk('p', [last], [beta]);
  if (rest.length) o.controls = rest;
  return [o];
}

/**
 * Exact synthesis of a k-qubit unitary (k ≤ 4) into X gates and multi-controlled
 * single-qubit unitaries (two-level / Givens decomposition in Gray-code order).
 * Returns ops whose product equals the matrix exactly (no residual phase).
 */
export function synthesizeUnitary(matrix, qubits) {
  const k = qubits.length, d = 1 << k;
  if (k === 1) return [{ gate: 'unitary', qubits: qubits.slice(), matrix: Array.from(matrix) }];
  if (k > 4) throw new ExportError(`Exact synthesis of an explicit unitary is implemented up to 4 qubits (this one has ${k}).`, { gate: 'unitary' });
  const M = Float64Array.from(matrix);
  const gray = (i) => i ^ (i >> 1);
  const at = (r, c) => 2 * (r * d + c);
  const steps = [];
  for (let col = 0; col < d - 1; col++) {
    const cI = gray(col);
    for (let row = d - 1; row > col; row--) {
      const r1 = gray(row), r0 = gray(row - 1);
      let g; // G = [g0 g1; g2 g3], each [re, im]
      if (col === d - 2) {
        const v00 = [M[at(r0, r0)], M[at(r0, r0) + 1]], v01 = [M[at(r0, r1)], M[at(r0, r1) + 1]];
        const v10 = [M[at(r1, r0)], M[at(r1, r0) + 1]], v11 = [M[at(r1, r1)], M[at(r1, r1) + 1]];
        g = [[v00[0], -v00[1]], [v10[0], -v10[1]], [v01[0], -v01[1]], [v11[0], -v11[1]]];
      } else {
        const ar = M[at(r0, cI)], ai = M[at(r0, cI) + 1], br = M[at(r1, cI)], bi = M[at(r1, cI) + 1];
        const nb = Math.hypot(br, bi);
        if (nb < 1e-13 && row > col + 1) continue;
        const n = Math.hypot(ar, ai, br, bi);
        g = [[ar / n, -ai / n], [br / n, -bi / n], [-br / n, -bi / n], [ar / n, ai / n]];
      }
      for (let c = 0; c < d; c++) {
        const xr = M[at(r0, c)], xi = M[at(r0, c) + 1], yr = M[at(r1, c)], yi = M[at(r1, c) + 1];
        M[at(r0, c)] = g[0][0] * xr - g[0][1] * xi + g[1][0] * yr - g[1][1] * yi;
        M[at(r0, c) + 1] = g[0][0] * xi + g[0][1] * xr + g[1][0] * yi + g[1][1] * yr;
        M[at(r1, c)] = g[2][0] * xr - g[2][1] * xi + g[3][0] * yr - g[3][1] * yi;
        M[at(r1, c) + 1] = g[2][0] * xi + g[2][1] * xr + g[3][0] * yi + g[3][1] * yr;
      }
      // W = G† in basis (r0, r1)
      const w = [[g[0][0], -g[0][1]], [g[2][0], -g[2][1]], [g[1][0], -g[1][1]], [g[3][0], -g[3][1]]];
      const dist = Math.hypot(w[0][0] - 1, w[0][1], w[1][0], w[1][1], w[2][0], w[2][1], w[3][0] - 1, w[3][1]);
      if (dist > 1e-13) steps.push({ r0, r1, w });
    }
  }
  const ops = [];
  let flipped = 0;
  const flipTo = (want) => {
    const diff = flipped ^ want;
    for (let j = 0; j < k; j++) if (diff & (1 << j)) ops.push({ gate: 'x', qubits: [qubits[j]], free: true });
    flipped = want;
  };
  for (let s = steps.length - 1; s >= 0; s--) {
    const { r0, r1, w } = steps[s];
    const bit = r0 ^ r1, b = Math.round(Math.log2(bit));
    const m = r0 & bit ? [w[3], w[2], w[1], w[0]] : w;
    let want = 0;
    const controls = [];
    for (let j = 0; j < k; j++) if (j !== b) { controls.push(qubits[j]); if (!((r0 >> j) & 1)) want |= 1 << j; }
    flipTo(want);
    ops.push({ gate: 'unitary', qubits: [qubits[b]], matrix: [m[0][0], m[0][1], m[1][0], m[1][1], m[2][0], m[2][1], m[3][0], m[3][1]], controls });
  }
  flipTo(0);
  return ops;
}

/** Ops implementing `base` on `targets` controlled by `ctrls` (exact, including the relative phase). */
function controlledOps(base, ctrls, targets, params, matrix) {
  const t = targets[0];
  const C = (o) => ({ ...o, controls: [...(o.controls || []), ...ctrls] });
  // U = e^{iβ} Rz(φ) Ry(θ) Rz(λ)  →  C · X · B · X · A with a controlled phase β
  const abc = (theta, phi, lam, beta) => {
    const ops = [];
    const rot = (gate, angle) => { if (!isZero(angle)) ops.push(mk(gate, [t], [angle])); };
    rot('rz', pScale(pAdd(lam, pNeg(phi)), 0.5));
    ops.push(C(mk('x', [t])));
    rot('rz', pScale(pAdd(phi, lam), -0.5));
    rot('ry', pScale(theta, -0.5));
    ops.push(C(mk('x', [t])));
    rot('ry', pScale(theta, 0.5));
    rot('rz', phi);
    return [...ops, ...ctrlPhaseOps(beta, ctrls)];
  };
  switch (base) {
    case 'id': return [];
    case 'y': return [mk('sdg', [t]), C(mk('x', [t])), mk('s', [t])];
    case 'h': return [mk('ry', [t], [-PI / 4]), C(mk('z', [t])), mk('ry', [t], [PI / 4])];
    case 's': return [C(mk('p', [t], [PI / 2]))];
    case 'sdg': return [C(mk('p', [t], [-PI / 2]))];
    case 't': return [C(mk('p', [t], [PI / 4]))];
    case 'tdg': return [C(mk('p', [t], [-PI / 4]))];
    case 'sx': return [mk('h', [t]), C(mk('p', [t], [PI / 2])), mk('h', [t])];
    case 'sxdg': return [mk('h', [t]), C(mk('p', [t], [-PI / 2])), mk('h', [t])];
    case 'swap': { const [a, b] = targets; return [mk('cx', [b, a]), { gate: 'x', qubits: [b], controls: [...ctrls, a] }, mk('cx', [b, a])]; }
    case 'rz': return abc(0, 0, params[0], 0);
    case 'ry': return abc(params[0], 0, 0, 0);
    case 'rx': return abc(params[0], -PI / 2, PI / 2, 0);
    case 'u': return abc(params[0], params[1], params[2], pScale(pAdd(params[1], params[2]), 0.5));
    case 'u2': return abc(PI / 2, params[0], params[1], pScale(pAdd(params[0], params[1]), 0.5));
    case 'r': return abc(params[0], pAdd(params[1], -PI / 2), pAdd(pNeg(params[1]), PI / 2), 0);
    case 'unitary': {
      if (targets.length === 1) { const z = zyz(Float64Array.from(matrix)); return abc(z.theta, z.phi, z.lam, z.phase); }
      return synthesizeUnitary(matrix, targets).map((o) => (o.free ? o : C(o)));
    }
    default: {
      const rule = RULES[base];
      if (!rule) throw new ExportError(`No controlled decomposition for gate "${base}"`, { gate: base });
      const r = rule(targets, params);
      return [...r.ops.map((o) => (o.free ? o : C(o))), ...ctrlPhaseOps(r.phase || 0, ctrls)];
    }
  }
}

function lowerOp(op, basis, out, depth) {
  if (depth > 64) throw new ExportError(`Decomposition of "${op.gate}" does not terminate for ${basis.name || 'this target'}`, { gate: op.gate });
  const g = libGate(op.gate);
  if (!g) throw new ExportError(`Unknown gate "${op.gate}" (expand custom gates before lowering)`, { gate: op.gate });
  const carry = (o) => {
    const c = { gate: o.gate, qubits: o.qubits };
    if (o.params && o.params.length) c.params = o.params;
    if (o.controls && o.controls.length) c.controls = o.controls;
    if (o.matrix) c.matrix = o.matrix;
    if (o.clbits) c.clbits = o.clbits;
    if (op.cond) c.cond = op.cond;
    if (o.label) c.label = o.label;
    return c;
  };
  if (g.kind !== 'unitary') { out.ops.push(carry(op)); return; }
  const sub = (o) => lowerOp(carry(o), basis, out, depth + 1);
  const { base, ctrls, targets } = unfoldOp(op);
  const params = op.params || [];
  const nc = ctrls.length;
  const named = foldName(base, nc);
  if (named) {
    const folded = { gate: named, qubits: [...ctrls, ...targets] };
    if (params.length) folded.params = params;
    if (op.matrix) folded.matrix = op.matrix;
    if (basis.has(folded)) { out.ops.push(carry(folded)); return; }
  }
  if (nc === 0) {
    if (base === 'unitary') {
      if (targets.length === 1) {
        const z = zyz(Float64Array.from(op.matrix));
        out.phase = pAdd(out.phase, z.phase);
        for (const [gate, a] of [['rz', z.lam], ['ry', z.theta], ['rz', z.phi]]) if (!isZero(a)) sub(mk(gate, targets, [a]));
      } else synthesizeUnitary(op.matrix, targets).forEach(sub);
      return;
    }
    const rule = RULES[base];
    if (!rule) throw new ExportError(`Gate "${base}"${params.length ? `(${params.join(', ')})` : ''} cannot be expressed in ${basis.name || 'this target'}.`, { gate: base, format: basis.name });
    const r = rule(targets, params);
    out.phase = pAdd(out.phase, r.phase || 0);
    r.ops.forEach(sub);
    return;
  }
  if (basis.ctrl) {
    const b = { gate: base, qubits: targets };
    if (params.length) b.params = params;
    if (op.matrix) b.matrix = op.matrix;
    if (basis.has(b) && basis.ctrl(b)) { out.ops.push(carry({ ...b, controls: ctrls })); return; }
  }
  if (named && RULES[named]) {
    const r = RULES[named]([...ctrls, ...targets], params);
    out.phase = pAdd(out.phase, r.phase || 0);
    r.ops.forEach(sub);
    return;
  }
  controlledOps(base, ctrls, targets, params, op.matrix).forEach(sub);
}

/**
 * Rewrite library ops into a target's native gate set.
 * basis: { name, has(op) → bool (op has no `controls`), ctrl?(baseOp) → bool (target can add controls to it) }.
 * Returns { ops, phase } with  original = e^{i·phase} · ops  exactly. Custom gates must be expanded first.
 */
export function lowerOps(ops, basis) {
  const out = { ops: [], phase: 0 };
  for (const op of ops) lowerOp(op, basis, out, 0);
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
//  Export
// ═════════════════════════════════════════════════════════════════════════════
const GREEK = { θ: 'theta', φ: 'phi', λ: 'lambda', γ: 'gamma', α: 'alpha', β: 'beta', π: 'pi_', τ: 'tau_' };
const RESERVED = new Set(['gate', 'qreg', 'creg', 'measure', 'reset', 'barrier', 'if', 'else', 'include', 'opaque', 'pi', 'U', 'CX', 'qubit', 'bit', 'input',
  'output', 'const', 'float', 'int', 'uint', 'angle', 'bool', 'let', 'for', 'while', 'def', 'defcal', 'cal', 'ctrl', 'negctrl', 'inv', 'pow', 'gphase', 'delay',
  'in', 'return', 'true', 'false', 'euler', 'tau', 'OPENQASM', 'q', 'c']);
/** Turn any name into a valid OpenQASM identifier (lower-case initial, as OpenQASM 2 requires). */
export function qasmIdent(name) {
  let s = String(name).replace(/[θφλγαβπτ]/g, (m) => GREEK[m]).replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[a-z]/.test(s)) s = `g_${s}`;
  if (RESERVED.has(s)) s += '_';
  return s;
}

const NATIVE2 = new Set(['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'sx', 'sxdg', 'rx', 'ry', 'rz', 'p', 'u', 'u2', 'swap', 'rxx', 'rzz', 'cx', 'cy', 'cz', 'ch',
  'csx', 'cp', 'crx', 'cry', 'crz', 'cu', 'ccx', 'cswap']);
const NATIVE2_LEGACY = new Set(['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'rx', 'ry', 'rz', 'p', 'u', 'u2', 'cx', 'cy', 'cz', 'ch', 'ccx', 'crz', 'cp']);
const NATIVE3 = new Set(['id', 'x', 'y', 'z', 'h', 's', 'sdg', 't', 'tdg', 'sx', 'rx', 'ry', 'rz', 'p', 'u', 'u2', 'cx', 'cy', 'cz', 'cp', 'crx', 'cry', 'crz', 'ch',
  'swap', 'ccx', 'cswap', 'cu']);
const NAME2 = { p: 'u1', u: 'u3', cp: 'cu1', cu: 'cu3' };

class QasmWriter {
  constructor(circuit, version, opts) {
    this.v = version; this.opts = opts;
    let c = Circuit.from(circuit);
    c.validate();
    if (opts.params) c = bindParams(c, opts.params);
    this.c = c;
    this.fmtName = version === 2 ? 'OpenQASM 2' : 'OpenQASM 3';
    this.d = { ...(version === 2 ? DIALECTS.qasm2 : DIALECTS.qasm3), sym: qasmIdent };
    this.native = version === 3 ? NATIVE3 : opts.legacy ? NATIVE2_LEGACY : NATIVE2;
    this.defs = []; this.defNames = new Map(); this.usedNames = new Set(); this.busy = new Set();
    this.top = { qn: null, exact: false, inDef: false };
    this.lowBasis = { name: this.fmtName, has: (o) => this.isNative(o.gate, o.qubits.length, { exact: true }) || !!RULES[o.gate] || o.gate === 'unitary' };
  }

  err(msg, gate) { return new ExportError(msg, { format: this.v === 2 ? 'qasm2' : 'qasm3', gate }); }
  fmt(p) { return formatParam(p, this.d); }

  isNative(id, nq, ctx) {
    if (id === 'mcx') return this.v === 2 && !this.opts.legacy && (nq === 4 || nq === 5);
    if (!this.native.has(id)) return false;
    if (this.v === 3 && ctx.exact && (id === 'u' || id === 'u2')) return false;
    return true;
  }
  nativeName(id, nq) {
    if (id === 'mcx') return nq === 4 ? 'c3x' : 'c4x';
    if (this.v === 2) return NAME2[id] || id;
    return id === 'u' ? 'U' : id;
  }
  call(name, params, qubits, ctx) {
    return `${name}${params.length ? `(${params.map((p) => this.fmt(p)).join(', ')})` : ''} ${qubits.map(ctx.qn).join(', ')};`;
  }
  uniqueName(want) {
    let n = want, i = 1;
    while (this.usedNames.has(n) || RESERVED.has(n)) n = `${want}_${i++}`;
    this.usedNames.add(n);
    return n;
  }
  formals(nq, avoid) {
    const names = [];
    for (let i = 0; i < nq; i++) {
      let n = nq <= 26 ? String.fromCharCode(97 + i) : `q${i}`;
      if (avoid.includes(n) || RESERVED.has(n)) n = `q_${i}`;
      names.push(n);
    }
    return names;
  }
  addDef(name, params, qnames, lines) {
    const head = `gate ${name}${params.length ? `(${params.join(', ')})` : ''} ${qnames.join(', ')}`;
    this.defs.push(lines.length ? `${head} {\n${lines.map((l) => `  ${l}`).join('\n')}\n}` : `${head} { }`);
  }
  phaseLine(phase, ctx) {
    return this.v === 3 && ctx.exact && !isZero(phase) ? [`gphase(${this.fmt(phase)});`] : [];
  }

  /** Definition of a library gate that is not native, built from its RULE. Returns the gate name. */
  ruleDef(id, nq) {
    const g = GATES[id];
    const key = `rule:${id}:${g.variadic ? nq : ''}`;
    if (this.defNames.has(key)) return this.defNames.get(key);
    if (this.busy.has(key)) throw this.err(`Cyclic decomposition for "${id}"`, id);
    this.busy.add(key);
    const want = g.variadic ? `c${nq - 1}${g.base}` : id;
    const pnames = g.params.map((p) => qasmIdent(p));
    const qnames = this.formals(nq, pnames);
    const ctx = { qn: (i) => qnames[i], exact: this.v === 3, inDef: true };
    const r = RULES[id](range(nq), pnames.slice());
    const lines = [...this.phaseLine(r.phase || 0, ctx), ...r.ops.flatMap((o) => this.gateStmts(o, ctx))];
    const name = this.uniqueName(want);
    this.defNames.set(key, name);
    this.busy.delete(key);
    this.addDef(name, pnames, qnames, lines);
    return name;
  }

  unitaryDef(matrix, k, label) {
    const key = `unitary:${k}:${Array.from(matrix).map((x) => x.toFixed(12)).join(',')}`;
    if (this.defNames.has(key)) return this.defNames.get(key);
    const qnames = this.formals(k, []);
    const ctx = { qn: (i) => qnames[i], exact: this.v === 3, inDef: true };
    const lines = synthesizeUnitary(matrix, range(k)).flatMap((o) => this.gateStmts(o, ctx));
    const name = this.uniqueName(label ? qasmIdent(label) : 'unitary');
    this.defNames.set(key, name);
    this.addDef(name, [], qnames, lines);
    return name;
  }

  isPure(name, seen = new Set()) {
    if (seen.has(name)) return false;
    seen.add(name);
    const d = this.c.gates[name];
    for (const op of d.ops || []) {
      if (op.cond) return false;
      if (this.c.gates[op.gate] && !own(GATES, op.gate)) { if (!this.isPure(op.gate, new Set(seen))) return false; continue; }
      const g = libGate(op.gate);
      if (!g || (g.kind !== 'unitary' && g.kind !== 'barrier')) return false;
    }
    return true;
  }
  customDef(gname) {
    const key = `custom:${gname}`;
    if (this.defNames.has(key)) return this.defNames.get(key);
    const d = this.c.gates[gname];
    const pnames = (d.params || []).map((p) => qasmIdent(p));
    const qnames = this.formals(d.qubits, pnames);
    const ctx = { qn: (i) => qnames[i], exact: this.v === 3, inDef: true };
    const lines = (d.ops || []).flatMap((o) => this.opStmts(o, ctx));
    let want = qasmIdent(gname);
    if (libGate(want) || RULES[want]) want += '_g';
    const name = this.uniqueName(want);
    this.defNames.set(key, name);
    this.addDef(name, pnames, qnames, lines);
    return name;
  }
  expandCall(op) {
    const tmp = new Circuit(this.c.qubits, this.c.clbits);
    tmp.gates = this.c.gates;
    // local (in-definition) calls use formal indices; a scratch register large enough for them is fine
    tmp.qubits = Math.max(this.c.qubits, ...op.qubits.map((q) => q + 1), ...(op.controls || []).map((q) => q + 1));
    tmp.ops = [op];
    return tmp.expand().ops;
  }

  /** Statements for one unitary library op (no condition handling). */
  gateStmts(op, ctx) {
    const { base, ctrls, targets } = unfoldOp(op);
    const nc = ctrls.length, params = op.params || [];
    if (base === 'unitary' && targets.length === 1 && nc === 0) {
      const z = zyz(Float64Array.from(op.matrix));
      if (!(this.v === 3 && ctx.exact)) return [this.call(this.nativeName('u', 1), [z.theta, z.phi, z.lam], targets, ctx)];
      const lines = this.phaseLine(z.phase, ctx);
      for (const [gate, a] of [['rz', z.lam], ['ry', z.theta], ['rz', z.phi]]) if (!isZero(a)) lines.push(this.call(gate, [a], targets, ctx));
      return lines;
    }
    const named = foldName(base, nc);
    const qs = [...ctrls, ...targets];
    if (named && named !== 'unitary') {
      if (this.isNative(named, qs.length, ctx)) {
        return [this.call(this.nativeName(named, qs.length), this.v === 3 && named === 'cu' ? [...params, 0] : params, qs, ctx)];
      }
      if (this.v === 3 && ctx.exact && (named === 'u' || named === 'u2')) {
        const r = RULES[named](qs, params);
        return [...this.phaseLine(r.phase || 0, ctx), ...r.ops.flatMap((o) => this.gateStmts(o, ctx))];
      }
      if (RULES[named]) return [this.call(this.ruleDef(named, qs.length), params, qs, ctx)];
      throw this.err(`Gate "${named}" has no ${this.fmtName} decomposition`, named);
    }
    if (named === 'unitary') return [this.call(this.unitaryDef(op.matrix, targets.length, op.label), [], targets, ctx)];
    // residual controls with no named gate
    if (this.v === 3 && !(base === 'u' || base === 'u2' || (base === 'unitary' && targets.length === 1))) {
      const inner = this.gateStmts({ gate: base, qubits: targets, params, matrix: op.matrix, label: op.label }, { ...ctx, qn: (i) => `\u0001${i}` });
      if (inner.length === 1) {
        const callee = inner[0].slice(0, inner[0].indexOf(' \u0001'));
        return [`ctrl${nc > 1 ? `(${nc})` : ''} @ ${callee} ${qs.map(ctx.qn).join(', ')};`];
      }
    }
    const low = { ops: [], phase: 0 };
    lowerOp({ gate: op.gate, qubits: op.qubits, params: op.params, controls: op.controls, matrix: op.matrix }, this.lowBasis, low, 0);
    return [...this.phaseLine(low.phase, ctx), ...low.ops.flatMap((o) => this.gateStmts(o, ctx))];
  }

  /** Statements for any op (custom calls, directives, gates), without its condition. */
  opStmts(op, ctx) {
    if (this.c.gates[op.gate] && !own(GATES, op.gate)) {
      if (this.isPure(op.gate)) {
        const name = this.customDef(op.gate);
        const nc = (op.controls || []).length;
        if (!nc) return [this.call(name, op.params || [], op.qubits, ctx)];
        if (this.v === 3) return [`ctrl${nc > 1 ? `(${nc})` : ''} @ ${this.call(name, op.params || [], [...op.controls, ...op.qubits], ctx)}`];
      }
      if (ctx.inDef && !this.isPure(op.gate)) throw this.err(`Custom gate "${op.gate}" contains non-unitary operations and cannot be a gate definition`, op.gate);
      return this.expandCall({ ...op, cond: undefined }).flatMap((o) => this.opStmts(o, ctx));
    }
    const g = libGate(op.gate);
    switch (g.kind) {
      case 'measure': return [this.v === 2 ? `measure ${ctx.qn(op.qubits[0])} -> ${this.cn(op.clbits[0])};` : `${this.cn(op.clbits[0])} = measure ${ctx.qn(op.qubits[0])};`];
      case 'reset': return [`reset ${ctx.qn(op.qubits[0])};`];
      case 'barrier': return [`barrier ${op.qubits.map(ctx.qn).join(', ')};`];
      case 'delay': {
        const dur = (op.params || [])[0];
        if (this.v === 3 && isNum(dur)) return [`delay[${dur}dt] ${ctx.qn(op.qubits[0])};`];
        return [`// delay(${dur}) on ${ctx.qn(op.qubits[0])}: no ${this.fmtName} equivalent, omitted (it is an identity)`];
      }
      default: return this.gateStmts(op, ctx);
    }
  }

  setupRegisters() {
    const c = this.c, reg = (c.meta && c.meta.registers) || null;
    const covers = (list, n) => Array.isArray(list) && list.length && list.reduce((s, r) => (r.start === s ? s + r.size : -1), 0) === n;
    const useMeta = this.opts.registers !== false && reg && covers(reg.qubits, c.qubits) && (c.clbits === 0 || covers(reg.clbits, c.clbits));
    this.qregs = useMeta ? reg.qubits.map((r) => ({ ...r, name: qasmIdent(r.name) })) : [{ name: 'q', start: 0, size: c.qubits }];
    if (this.opts.bitRegisters) this.cregs = range(c.clbits).map((i) => ({ name: `c${i}`, start: i, size: 1 }));
    else if (useMeta && c.clbits) this.cregs = reg.clbits.map((r) => ({ ...r, name: qasmIdent(r.name) }));
    else this.cregs = c.clbits ? [{ name: 'c', start: 0, size: c.clbits }] : [];
    const find = (regs, i) => { const r = regs.find((x) => i >= x.start && i < x.start + x.size); return `${r.name}[${i - r.start}]`; };
    this.top.qn = (i) => find(this.qregs, i);
    this.cn = (i) => find(this.cregs, i);
    for (const r of [...this.qregs, ...this.cregs]) this.usedNames.add(r.name);
  }

  condText(cond) {
    const whole = this.cregs.find((r) => r.size === cond.bits.length && cond.bits.every((b, j) => b === r.start + j));
    if (this.v === 2) {
      if (!whole) {
        throw this.err(`OpenQASM 2 can only condition on a whole classical register, not on bits [${cond.bits.join(', ')}]. ` +
          (this.opts.bitRegisters ? 'With bitRegisters only single-bit conditions are possible; ' : 'Pass { bitRegisters: true } for single-bit conditions, or ') + 'export OpenQASM 3.');
      }
      return `if(${whole.name}==${cond.value}) `;
    }
    if (whole && whole.size > 1) return `${whole.name} == ${cond.value}`;
    return cond.bits.map((b, j) => `${this.cn(b)} == ${(cond.value >> j) & 1}`).join(' && ');
  }

  write() {
    const c = this.c, v = this.v;
    const free = c.parameters();
    if (v === 2 && free.length) {
      throw this.err(`OpenQASM 2 has no free parameters: bind ${free.map((s) => `"${s}"`).join(', ')} with opts.params, or export OpenQASM 3.`);
    }
    this.setupRegisters();
    for (const s of free) this.usedNames.add(qasmIdent(s));
    const body = [];
    const emit = (op) => {
      if (this.c.gates[op.gate] && !own(GATES, op.gate) && !this.isPure(op.gate)) { this.expandCall(op).forEach(emit); return; }
      const lines = this.opStmts(op, this.top);
      const g = libGate(op.gate);
      if (!op.cond || (g && g.kind === 'barrier')) { body.push(...lines); return; }
      const ct = this.condText(op.cond);
      if (v === 2) body.push(...lines.map((l) => (l.startsWith('//') ? l : ct + l)));
      else body.push(`if (${ct}) {`, ...lines.map((l) => `  ${l}`), '}');
    };
    c.ops.forEach(emit);
    const out = [v === 2 ? 'OPENQASM 2.0;' : 'OPENQASM 3.0;', `include "${v === 2 ? 'qelib1.inc' : 'stdgates.inc'}";`];
    if (this.opts.comments !== false) out.push(`// ${c.name}: ${c.qubits} qubit(s), ${c.clbits} classical bit(s) (exported by Sansqrit Visual)`);
    if (v === 3) for (const s of free) out.push(`input float ${qasmIdent(s)};`);
    out.push(...this.defs);
    for (const r of this.qregs) out.push(v === 2 ? `qreg ${r.name}[${r.size}];` : `qubit[${r.size}] ${r.name};`);
    for (const r of this.cregs) out.push(v === 2 ? `creg ${r.name}[${r.size}];` : `bit[${r.size}] ${r.name};`);
    if (!isZero(c.phase || 0)) out.push(v === 3 ? `gphase(${this.fmt(c.phase)});` : `// global phase ${this.fmt(c.phase)} (not expressible in OpenQASM 2; unobservable)`);
    out.push(...body);
    return `${out.join('\n')}\n`;
  }
}

/**
 * Export OpenQASM 2.0 (Qiskit's qelib1.inc gate set; u1/u3/cu1/cu3 spellings).
 * opts: { params: {name: number} bind free symbols (required for all of them in QASM 2),
 *         bitRegisters: one 1-bit creg per classical bit, legacy: restrict to the original qelib1.inc,
 *         registers: false to ignore meta.registers, comments: false }.
 * Gates outside qelib1 are emitted as `gate` definitions built from verified decompositions.
 * @returns {string}
 */
export function toQasm2(circuit, opts = {}) { return new QasmWriter(circuit, 2, opts).write(); }

/**
 * Export OpenQASM 3.0 (stdgates.inc). Free symbols become `input float`, extra controls `ctrl @`,
 * conditions `if (c[i] == 1) { … }`. opts: { params, registers, comments }.
 * @returns {string}
 */
export function toQasm3(circuit, opts = {}) { return new QasmWriter(circuit, 3, opts).write(); }

// ═════════════════════════════════════════════════════════════════════════════
//  Import
// ═════════════════════════════════════════════════════════════════════════════
const SYMS = ['->', '==', '!=', '&&', '||', '**', '<=', '>=', '<<', '>>', '++', '+=', '-='];
const UNITS = /^(ns|us|µs|ms|dt|s)\b/;

function tokenize(text, errors) {
  const toks = [];
  let i = 0, line = 1, col = 1;
  const adv = (n) => { for (let k = 0; k < n; k++) { if (text[i] === '\n') { line++; col = 1; } else col++; i++; } };
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { adv(1); continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') adv(1); continue; }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      adv((end < 0 ? text.length : end + 2) - i);
      continue;
    }
    const rest = text.slice(i, i + 256);
    const tok = { line, col };
    let m;
    if ((m = /^(\d[\d_]*\.?[\d_]*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(rest))) {
      tok.t = 'num'; tok.v = parseFloat(m[1].replace(/_/g, '')); tok.raw = m[1]; tok.int = /^\d[\d_]*$/.test(m[1]);
      adv(m[1].length);
      const u = UNITS.exec(text.slice(i, i + 4));
      if (u) { tok.unit = u[1]; adv(u[1].length); }
    } else if ((m = /^[A-Za-z_$\u0370-\u03FF\u2107][\w$\u0370-\u03FF]*/.exec(rest))) {
      tok.t = 'id'; tok.v = m[0]; adv(m[0].length);
    } else if (ch === '"' || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      if (end < 0 || text.slice(i, end).includes('\n')) { tok.end = col + 1; const e = new QasmError('Unterminated string', tok); if (errors) { errors.push(e); adv(1); continue; } throw e; }
      tok.t = 'str'; tok.v = text.slice(i + 1, end); adv(end + 1 - i);
    } else {
      const two = SYMS.find((s) => text.startsWith(s, i));
      if (two) { tok.t = 'sym'; tok.v = two; adv(two.length); }
      else if ('()[]{},;:+-*/^@=<>!%&|~#'.includes(ch)) { tok.t = 'sym'; tok.v = ch; adv(1); }
      else {
        tok.end = col + 1;
        const e = new QasmError(`Unexpected character "${ch}"`, tok);
        if (errors) { errors.push(e); adv(1); continue; }
        throw e;
      }
    }
    tok.end = tok.line === line ? col : tok.col + 1;
    toks.push(tok);
  }
  toks.push({ t: 'eof', v: '<end of file>', line, col, end: col + 1 });
  return toks;
}

const QASM_ALIAS = { U: 'u', CX: 'cx', u3: 'u', u1: 'p', cu1: 'cp', cu3: 'cu', phase: 'p', cphase: 'cp' };
const UNSUPPORTED = new Set(['let', 'while', 'def', 'defcal', 'cal', 'defcalgrammar', 'extern', 'box', 'switch', 'return', 'break', 'continue', 'end',
  'duration', 'stretch', 'array', 'complex', 'opaque']);
const CLASSICAL_TYPES = new Set(['float', 'int', 'uint', 'angle', 'bool']);
const POW_SCALE = new Set(['rx', 'ry', 'rz', 'p', 'rxx', 'ryy', 'rzz', 'rzx', 'cp', 'crx', 'cry', 'crz', 'mcp']);
const POW_ROOT = { x: { 0.5: 'sx', '-0.5': 'sxdg' }, z: { 0.5: 's', '-0.5': 'sdg', 0.25: 't', '-0.25': 'tdg' }, s: { 0.5: 't', '-0.5': 'tdg' }, sdg: { 0.5: 'tdg', '-0.5': 't' },
  cz: { 0.5: 'cs', '-0.5': 'csdg' }, cx: { 0.5: 'csx', '-0.5': 'csxdg' } };
const FUNC_MAP = { sin: 'sin', cos: 'cos', tan: 'tan', exp: 'exp', ln: 'ln', log: 'ln', sqrt: 'sqrt', asin: 'asin', acos: 'acos', atan: 'atan', arcsin: 'asin',
  arccos: 'acos', arctan: 'atan', floor: 'floor', ceiling: 'ceil', ceil: 'ceil', pow: 'pow', mod: 'mod', abs: 'abs' };
const PRELUDE = `
gate rccx a,b,c { u2(0,pi) c; u1(pi/4) c; cx b,c; u1(-pi/4) c; cx a,c; u1(pi/4) c; cx b,c; u1(-pi/4) c; u2(0,pi) c; }
gate rc3x a,b,c,d { u2(0,pi) d; u1(pi/4) d; cx c,d; u1(-pi/4) d; u2(0,pi) d; cx a,d; u1(pi/4) d; cx b,d; u1(-pi/4) d; cx a,d; u1(pi/4) d; cx b,d; u1(-pi/4) d; u2(0,pi) d; u1(pi/4) d; cx c,d; u1(-pi/4) d; u2(0,pi) d; }
`;
const safeSym = (n) => (isConstName(n) ? `${n}_` : n);

class Parser {
  constructor(text, opts = {}, recover = false) {
    this.opts = opts; this.recover = recover; this.errors = []; this.warnings = [];
    this.toks = tokenize(text, recover ? this.errors : null);
    this.i = 0;
    const head = /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*OPENQASM\s+(\d)/.exec(text);
    this.version = head ? (head[1] === '3' ? 3 : 2) : (/\bqreg\b/.test(text) ? 2 : /\b(qubit|bit)\b/.test(text) ? 3 : 2);
    this.hasHeader = !!head;
    this.qregs = new Map(); this.cregs = new Map(); this.qorder = []; this.corder = [];
    this.nq = 0; this.ncl = 0; this.ops = []; this.defs = new Map(); this.gates = {};
    this.consts = new Map(); this.inputs = new Set(); this.phase = NUM(0); this.includes = []; this.conds = [];
  }

  // ── token helpers
  peek(k = 0) { return this.toks[Math.min(this.i + k, this.toks.length - 1)]; }
  next() { const t = this.toks[this.i]; if (this.i < this.toks.length - 1) this.i++; return t; }
  is(v, k = 0) { const t = this.peek(k); return (t.t === 'sym' || t.t === 'id') && t.v === v; }
  accept(v) { if (this.is(v)) return this.next(); return null; }
  expect(v, what) {
    if (this.is(v)) return this.next();
    const t = this.peek();
    throw new QasmError(`Expected ${what || `"${v}"`} but found "${t.t === 'eof' ? 'end of file' : t.raw || t.v}"`, t);
  }
  ident(what = 'a name') {
    const t = this.peek();
    if (t.t !== 'id') throw new QasmError(`Expected ${what} but found "${t.t === 'eof' ? 'end of file' : t.raw || t.v}"`, t);
    return this.next();
  }
  int(what = 'an integer') {
    const t = this.peek();
    if (t.t !== 'num' || !t.int) throw new QasmError(`Expected ${what} but found "${t.t === 'eof' ? 'end of file' : t.raw || t.v}"`, t);
    return this.next();
  }

  // ── expressions → expr.js AST
  expr(scope) {
    let a = this.term(scope);
    for (;;) {
      if (this.accept('+')) a = { k: 'bin', op: '+', a, b: this.term(scope) };
      else if (this.accept('-')) a = { k: 'bin', op: '-', a, b: this.term(scope) };
      else return a;
    }
  }
  term(scope) {
    let a = this.unary(scope);
    for (;;) {
      if (this.accept('*')) a = { k: 'bin', op: '*', a, b: this.unary(scope) };
      else if (this.accept('/')) a = { k: 'bin', op: '/', a, b: this.unary(scope) };
      else return a;
    }
  }
  unary(scope) {
    if (this.accept('-')) return { k: 'un', op: '-', a: this.unary(scope) };
    if (this.accept('+')) return this.unary(scope);
    const a = this.atom(scope);
    if (this.accept('^') || this.accept('**')) return { k: 'bin', op: '^', a, b: this.unary(scope) };
    return a;
  }
  atom(scope) {
    const t = this.peek();
    if (t.t === 'num') { this.next(); return NUM(t.v); }
    if (this.accept('(')) { const a = this.expr(scope); this.expect(')'); return a; }
    if (t.t === 'id') {
      this.next();
      if (this.is('(')) {
        const f = FUNC_MAP[t.v];
        if (!f) throw new QasmError(`Unknown function "${t.v}"`, t);
        this.next();
        const args = [];
        if (!this.is(')')) do { args.push(this.expr(scope)); } while (this.accept(','));
        this.expect(')');
        return { k: 'call', f, args };
      }
      if (scope && scope.params.has(t.v)) return { k: 'sym', n: safeSym(t.v) };
      if (this.consts.has(t.v)) return this.consts.get(t.v);
      if (this.inputs.has(t.v)) return { k: 'sym', n: safeSym(t.v) };
      if (t.v === 'pi' || t.v === 'π') return { k: 'sym', n: 'pi' };
      if (this.version === 3 && (t.v === 'tau' || t.v === 'τ')) return { k: 'sym', n: 'tau' };
      if (this.version === 3 && (t.v === 'euler' || t.v === 'ℇ')) return NUM(Math.E);
      throw new QasmError(`Unknown identifier "${t.v}" in expression`, t);
    }
    throw new QasmError(`Expected an expression but found "${t.t === 'eof' ? 'end of file' : t.v}"`, t);
  }

  // ── registers and operands
  declare(map, order, nameTok, size, quantum) {
    if (this.qregs.has(nameTok.v) || this.cregs.has(nameTok.v) || this.defs.has(nameTok.v)) throw new QasmError(`"${nameTok.v}" is already declared`, nameTok);
    if (size < 1) throw new QasmError('Register size must be at least 1', nameTok);
    const start = quantum ? this.nq : this.ncl;
    map.set(nameTok.v, { name: nameTok.v, start, size });
    order.push({ name: nameTok.v, start, size });
    if (quantum) this.nq += size; else this.ncl += size;
  }
  operand() {
    const name = this.ident('a register or qubit name');
    let index = null;
    if (this.accept('[')) {
      const idxTok = this.peek();
      const idxAst = this.expr(null);
      if (this.is(':')) throw new QasmError('Register slices are not supported; list the qubits individually', this.peek());
      if (astFree(idxAst).size) throw new QasmError('Register index must evaluate to a constant integer', idxTok);
      const val = evalAst(idxAst);
      if (!Number.isInteger(val) || val < 0) throw new QasmError(`Register index must be a non-negative integer (got ${val})`, idxTok);
      index = val;
      this.expect(']');
    }
    return { name: name.v, index, tok: name };
  }
  resolve(arg, quantum) {
    const map = quantum ? this.qregs : this.cregs, other = quantum ? this.cregs : this.qregs;
    const r = map.get(arg.name);
    if (!r) {
      if (other.has(arg.name)) throw new QasmError(`"${arg.name}" is a ${quantum ? 'classical' : 'quantum'} register; a ${quantum ? 'quantum' : 'classical'} one is needed here`, arg.tok);
      throw new QasmError(`Unknown ${quantum ? 'quantum' : 'classical'} register "${arg.name}"`, arg.tok);
    }
    if (arg.index === null) return range(r.size).map((k) => r.start + k);
    if (arg.index >= r.size) throw new QasmError(`Index ${arg.index} is out of range for ${arg.name}[${r.size}]`, arg.tok);
    return [r.start + arg.index];
  }
  broadcast(lists, tok) {
    const n = Math.max(...lists.map((l) => l.length));
    for (const l of lists) if (l.length !== 1 && l.length !== n) throw new QasmError('Registers used together must have the same size', tok);
    return range(n).map((k) => lists.map((l) => (l.length === 1 ? l[0] : l[k])));
  }

  // ── emission
  currentCond(tok) {
    if (!this.conds.length) return null;
    const m = new Map();
    for (const c of this.conds) for (const [b, v] of c.map) {
      if (m.has(b) && m.get(b) !== v) throw new QasmError('Nested conditions contradict each other', tok);
      m.set(b, v);
    }
    const bits = [...m.keys()].sort((a, b) => a - b);
    let value = 0;
    bits.forEach((b, j) => { if (m.get(b)) value += 2 ** j; });
    return { bits, value };
  }
  emit(op, tok) {
    const cond = this.currentCond(tok);
    if (cond) {
      const top = this.conds[this.conds.length - 1];
      if (this.conds.some((c) => c.dirty)) throw new QasmError('A measurement inside this if-block overwrites the condition; later statements in the block cannot be represented', tok);
      if (op.gate === 'measure' && cond.bits.includes(op.clbits[0])) top.dirty = true;
      op.cond = cond;
    }
    if (op.params) { op.params = op.params.map((p) => (isNum(p) || typeof p === 'string' ? p : finalizeAst(p))); if (!op.params.length) delete op.params; }
    this.ops.push(op);
  }

  // ── gate resolution
  builtin(name, np, nqArgs, tok) {
    const v3 = this.version === 3;
    const single = (id, params) => ({ ops: [{ gate: id, qubits: null, params }], phase: NUM(0) });
    if (name === 'U') {
      return { np: 3, nq: 1, build: (p, q) => ({ ops: [{ gate: 'u', qubits: q, params: p }], phase: v3 ? { k: 'bin', op: '/', a: p[0], b: NUM(2) } : NUM(0) }) };
    }
    if (name === 'cu' && np === 4) {
      return { np: 4, nq: 2, build: (p, q) => {
        const ops = [];
        if (!(p[3].k === 'num' && p[3].v === 0)) ops.push({ gate: 'p', qubits: [q[0]], params: [p[3]] });
        ops.push({ gate: 'cu', qubits: q, params: p.slice(0, 3) });
        return { ops, phase: NUM(0) };
      } };
    }
    if (name === 'u0') return { np: 1, nq: 1, build: (p, q) => ({ ops: [{ gate: 'id', qubits: q, params: [] }], phase: NUM(0) }) };
    if (name === 'c3sqrtx') return { np: 0, nq: 4, build: (p, q) => ({ ops: [{ gate: 'sx', qubits: [q[3]], params: [], controls: q.slice(0, 3) }], phase: NUM(0) }) };
    if (name === 'c3x' || name === 'c4x') return { np: 0, nq: name === 'c3x' ? 4 : 5, build: (p, q) => ({ ops: [{ gate: 'mcx', qubits: q, params: [] }], phase: NUM(0) }) };
    let id = own(QASM_ALIAS, name) ? QASM_ALIAS[name] : own(GATES, name) ? name : own(GATE_ALIASES, name) ? GATE_ALIASES[name] : null;
    if (!id) { const l = name.toLowerCase(); id = own(GATES, l) ? l : own(GATE_ALIASES, l) ? GATE_ALIASES[l] : null; }
    if (!id || GATES[id].kind !== 'unitary' || id === 'unitary') return null;
    const g = GATES[id];
    void single; void tok; void nqArgs;
    return { np: g.params.length, nq: g.nq || 0, minq: 2, build: (p, q) => ({ ops: [{ gate: id, qubits: q, params: p }], phase: NUM(0) }) };
  }
  loadPrelude(name) {
    const p = new Parser(PRELUDE, {}, false);
    p.version = 2;
    while (p.peek().t !== 'eof') p.statement();
    for (const dep of ['rccx', 'rc3x']) if (dep === name) { const d = p.defs.get(dep); this.defs.set(dep, d); this.gates[d.stored] = p.gates[d.stored]; }
  }

  invertOp(o) {
    const g = GATES[o.gate];
    const [id, ps] = g.inv(o.params.map(finalizeAst));
    return { ...o, gate: id, params: (ps || []).map(toAst) };
  }
  power(seq, e, tok) {
    if (e === 1) return seq;
    if (Number.isInteger(e)) {
      if (Math.abs(e) > 4096) throw new QasmError('pow() exponent is too large', tok);
      const unit = e < 0 ? { ops: seq.ops.slice().reverse().map((o) => this.invertOp(o)), phase: { k: 'un', op: '-', a: seq.phase } } : seq;
      const ops = [];
      for (let k = 0; k < Math.abs(e); k++) ops.push(...unit.ops.map((o) => ({ ...o })));
      return { ops, phase: { k: 'bin', op: '*', a: unit.phase, b: NUM(Math.abs(e)) } };
    }
    if (seq.ops.length === 1 && !(seq.ops[0].controls && seq.ops[0].controls.length)) {
      const o = seq.ops[0];
      const ph = { k: 'bin', op: '*', a: seq.phase, b: NUM(e) };
      if (POW_SCALE.has(o.gate)) return { ops: [{ ...o, params: [{ k: 'bin', op: '*', a: o.params[0], b: NUM(e) }] }], phase: ph };
      const root = POW_ROOT[o.gate] && POW_ROOT[o.gate][String(e)];
      if (root) return { ops: [{ ...o, gate: root }], phase: ph };
    }
    throw new QasmError(`pow(${e}) @ is only supported for integer powers, rotation gates and square roots of x, z, s, cx, cz`, tok);
  }
  inlineDef(def, paramAsts, qubits) {
    const env = {};
    def.params.forEach((n, k) => { env[n] = paramAsts[k]; });
    const ops = [];
    let phase = astSubst(def.phase, env);
    for (const b of def.body) {
      const q = b.qubits.map((x) => qubits[x]), ps = b.params.map((p) => astSubst(p, env));
      if (b.custom) {
        const inner = this.inlineDef(this.defs.get(b.custom), ps, q);
        ops.push(...inner.ops);
        phase = { k: 'bin', op: '+', a: phase, b: inner.phase };
      } else {
        const o = { gate: b.gate, qubits: q, params: ps };
        if (b.controls) o.controls = b.controls.map((x) => qubits[x]);
        ops.push(o);
      }
    }
    return { ops: ops.filter((o) => o.gate !== 'barrier'), phase };
  }

  /** Build the ops for one gate application. Returns { ops (params are ASTs), phase (AST) }. */
  instantiate(nameTok, mods, paramAsts, qubits) {
    let nctrl = 0, exponent = 1;
    const neg = [];
    for (const m of mods) {
      if (m.kind === 'ctrl' || m.kind === 'negctrl') { for (let k = 0; k < m.n; k++) neg.push(m.kind === 'negctrl'); nctrl += m.n; }
      else if (m.kind === 'inv') exponent *= -1;
      else exponent *= m.e;
    }
    const name = nameTok.v;
    if (qubits.length < nctrl + (name === 'gphase' ? 0 : 1)) throw new QasmError(`"${name}" with ${nctrl} control(s) needs more qubit arguments (got ${qubits.length})`, nameTok);
    const ctrls = qubits.slice(0, nctrl), rest = qubits.slice(nctrl);
    const modified = mods.length > 0;
    let seq;
    const def = this.defs.get(name);
    const count = (np, nq, minq) => {
      if (paramAsts.length !== np) throw new QasmError(`Gate "${name}" takes ${np} parameter(s), got ${paramAsts.length}`, nameTok);
      if (nq ? rest.length !== nq : rest.length < (minq || 1)) {
        throw new QasmError(`Gate "${name}" acts on ${nq || `at least ${minq}`} qubit(s), got ${rest.length}`, nameTok);
      }
    };
    if (name === 'gphase') {
      if (paramAsts.length !== 1 || rest.length) throw new QasmError('gphase takes one parameter and no qubits', nameTok);
      seq = { ops: [], phase: paramAsts[0] };
    } else if (def && !(def.native && !(nctrl && !def.exact))) {
      count(def.params.length, def.nq);
      if (!modified) return { ops: [{ gate: def.stored, qubits: rest, params: paramAsts, custom: def.name }], phase: NUM(0) };
      seq = this.inlineDef(def, paramAsts, rest);
    } else if (def && def.native) {
      count(def.params.length, def.nq);
      seq = { ops: [{ gate: def.native, qubits: rest, params: paramAsts }], phase: NUM(0) };
    } else {
      if (name === 'rccx' || name === 'rc3x') { this.loadPrelude(name); return this.instantiate(nameTok, mods, paramAsts, qubits); }
      const spec = this.builtin(name, paramAsts.length, rest.length, nameTok);
      if (!spec) throw new QasmError(`Unknown gate "${name}"${this.includes.length ? '' : ' (no gate definition or include found)'}`, nameTok);
      count(spec.np, spec.nq, spec.minq);
      seq = spec.build(paramAsts, rest);
    }
    seq = this.power(seq, exponent, nameTok);
    if (!nctrl) return seq;
    let ops = seq.ops.map((o) => foldOp({ ...o, controls: [...(o.controls || []), ...ctrls] }));
    const ph = finalizeAst(seq.phase);
    if (!isZero(ph)) ops.push(...ctrlPhaseOps(ph, ctrls).map((o) => foldOp({ ...o, params: o.params.map(toAst) })));
    const xs = ctrls.filter((_, k) => neg[k]).map((q) => ({ gate: 'x', qubits: [q], params: [] }));
    ops = [...xs, ...ops, ...xs.map((o) => ({ ...o }))];
    return { ops, phase: NUM(0) };
  }

  modifiers(scope) {
    const mods = [];
    for (;;) {
      const t = this.peek();
      if (t.t !== 'id' || !['ctrl', 'negctrl', 'inv', 'pow'].includes(t.v) || !(this.is('@', 1) || this.is('(', 1))) break;
      if (this.version !== 3) throw new QasmError(`Gate modifier "${t.v} @" needs OpenQASM 3`, t);
      this.next();
      if (t.v === 'inv') mods.push({ kind: 'inv' });
      else if (t.v === 'pow') {
        this.expect('(');
        const a = this.expr(scope);
        this.expect(')');
        if (astFree(a).size) throw new QasmError('pow() exponent must be a constant', t);
        mods.push({ kind: 'pow', e: evalAst(a) });
      } else {
        let n = 1;
        if (this.accept('(')) { n = this.int('a control count').v; this.expect(')'); }
        if (n < 1) throw new QasmError('Control count must be positive', t);
        mods.push({ kind: t.v, n });
      }
      this.expect('@');
    }
    return mods;
  }
  callHead(scope) {
    const mods = this.modifiers(scope);
    const nameTok = this.ident('a gate name');
    const params = [];
    if (this.accept('(')) {
      if (!this.is(')')) do { params.push(this.expr(scope)); } while (this.accept(','));
      this.expect(')');
    }
    return { mods, nameTok, params };
  }
  gateCall() {
    const { mods, nameTok, params } = this.callHead(null);
    const args = [];
    if (!this.is(';')) do { args.push(this.operand()); } while (this.accept(','));
    this.expect(';');
    if (nameTok.v === 'gphase' && !mods.length) {
      if (params.length !== 1) throw new QasmError('gphase takes one parameter', nameTok);
      this.phase = { k: 'bin', op: '+', a: this.phase, b: params[0] };
      return;
    }
    const lists = args.map((a) => this.resolve(a, true));
    for (const qubits of lists.length ? this.broadcast(lists, nameTok) : [[]]) {
      if (new Set(qubits).size !== qubits.length) throw new QasmError(`Gate "${nameTok.v}" is applied to the same qubit twice`, nameTok);
      const seq = this.instantiate(nameTok, mods, params, qubits);
      for (const o of seq.ops) {
        const op = { gate: o.gate, qubits: o.qubits, params: o.params };
        if (o.controls && o.controls.length) op.controls = o.controls;
        this.emit(op, nameTok);
      }
    }
  }

  gateDef() {
    this.next();
    const nameTok = this.ident('a gate name');
    if (this.defs.has(nameTok.v) || this.qregs.has(nameTok.v) || this.cregs.has(nameTok.v)) throw new QasmError(`"${nameTok.v}" is already defined`, nameTok);
    const pnames = [];
    if (this.accept('(')) {
      if (!this.is(')')) do { pnames.push(this.ident('a parameter name').v); } while (this.accept(','));
      this.expect(')');
    }
    const qnames = new Map();
    do { const q = this.ident('a qubit name'); if (qnames.has(q.v)) throw new QasmError(`Duplicate qubit "${q.v}"`, q); qnames.set(q.v, qnames.size); } while (this.accept(','));
    this.expect('{');
    const scope = { params: new Set(pnames) };
    const def = { name: nameTok.v, params: pnames.map(safeSym), nq: qnames.size, body: [], phase: NUM(0) };
    const qarg = () => {
      const t = this.ident('a qubit name');
      if (!qnames.has(t.v)) throw new QasmError(`"${t.v}" is not a qubit of gate "${nameTok.v}"`, t);
      return qnames.get(t.v);
    };
    while (!this.is('}')) {
      if (this.peek().t === 'eof') throw new QasmError(`Missing "}" at the end of gate "${nameTok.v}"`, this.peek());
      if (this.is('barrier')) {
        this.next();
        const qs = [];
        if (!this.is(';')) do { qs.push(qarg()); } while (this.accept(','));
        this.expect(';');
        def.body.push({ gate: 'barrier', qubits: qs.length ? qs : range(qnames.size), params: [] });
        continue;
      }
      const head = this.callHead(scope);
      const qs = [];
      if (!this.is(';')) do { qs.push(qarg()); } while (this.accept(','));
      this.expect(';');
      if (new Set(qs).size !== qs.length) throw new QasmError(`Gate "${head.nameTok.v}" is applied to the same qubit twice`, head.nameTok);
      const seq = this.instantiate(head.nameTok, head.mods, head.params, qs);
      def.phase = { k: 'bin', op: '+', a: def.phase, b: seq.phase };
      for (const o of seq.ops) {
        const b = { gate: o.gate, qubits: o.qubits, params: o.params };
        if (o.controls && o.controls.length) b.controls = o.controls;
        if (o.custom) b.custom = o.custom;
        def.body.push(b);
      }
    }
    this.expect('}');
    this.registerDef(def, nameTok);
  }

  registerDef(def, nameTok) {
    const stored = { qubits: def.nq, params: def.params.slice(),
      ops: def.body.map((b) => { const o = { gate: b.gate, qubits: b.qubits.slice() }; const ps = b.params.map(finalizeAst); if (ps.length) o.params = ps; if (b.controls) o.controls = b.controls.slice(); return o; }) };
    // is this a (re)definition of a library gate? verify numerically before trusting the name
    const name = def.name;
    let candidate = null;
    const m = /^c(\d+)(x|z|p)$/.exec(name);
    if (m && Number(m[1]) + 1 === def.nq) candidate = `mc${m[2]}`;
    else if (own(QASM_ALIAS, name)) candidate = QASM_ALIAS[name];
    else if (own(GATES, name)) candidate = name;
    else if (own(GATE_ALIASES, name)) candidate = GATE_ALIASES[name];
    const g = candidate && GATES[candidate];
    const fits = g && g.kind === 'unitary' && candidate !== 'unitary' && g.params.length === def.params.length && (g.nq ? g.nq === def.nq : def.nq >= 2);
    if (fits && def.nq <= 9) {
      let match = true, exact = true;
      for (const seed of [0.37, 1.21]) {
        const vals = {}, nums = def.params.map((_, k) => seed + 0.53 * k);
        def.params.forEach((n, k) => { vals[n] = nums[k]; });
        const a = new Circuit(def.nq); a.gates = { ...this.gates, __def: stored }; a.ops = [{ gate: '__def', qubits: range(def.nq), ...(nums.length ? { params: nums } : {}) }];
        const b = new Circuit(def.nq); b.ops = [{ gate: candidate, qubits: range(def.nq), ...(nums.length ? { params: nums } : {}) }];
        let r;
        try { r = equalUpToPhase(circuitUnitary(a), circuitUnitary(b)); } catch { r = { equal: false }; }
        if (!r.equal) { match = false; break; }
        if (Math.abs(r.phase) > 1e-8) exact = false;
        void vals;
      }
      if (match) { this.defs.set(name, { ...def, native: candidate, exact }); return; }
    }
    let storedName = name;
    if (libGate(name) || this.gates[name]) {
      storedName = `${name}_custom`;
      this.warnings.push({ line: nameTok.line, col: nameTok.col, endCol: nameTok.end, severity: 'warning',
        message: `Gate "${name}" is defined differently from the built-in gate of that name; imported as custom gate "${storedName}".` });
    }
    this.gates[storedName] = stored;
    this.defs.set(name, { ...def, stored: storedName });
  }

  // ── conditions
  condition() {
    const map = new Map();
    const put = (b, v, tok) => { if (map.has(b) && map.get(b) !== v) throw new QasmError('Condition can never be true', tok); map.set(b, v); };
    const one = () => {
      if (this.accept('(')) { both(); this.expect(')'); return; }
      const not = this.accept('!');
      const arg = this.operand();
      const bits = this.resolve(arg, false);
      let op = null, val = null;
      if (this.is('==') || this.is('!=')) {
        op = this.next().v;
        if (this.is('true') || this.is('false')) val = this.next().v === 'true' ? 1 : 0;
        else val = this.int('an integer value').v;
      }
      if (bits.length === 1) {
        let v = op === null ? 1 : val;
        if (v !== 0 && v !== 1) throw new QasmError('A single bit can only be compared with 0 or 1', arg.tok);
        if (op === '!=') v ^= 1;
        if (not) v ^= 1;
        put(bits[0], v, arg.tok);
      } else {
        if (op !== '==' || not) throw new QasmError('A register condition must have the form  name == integer', arg.tok);
        if (val >= 2 ** bits.length) throw new QasmError(`Value ${val} does not fit in ${bits.length} bits`, arg.tok);
        bits.forEach((b, j) => put(b, Math.floor(val / 2 ** j) % 2, arg.tok));
      }
    };
    const both = () => { one(); while (this.accept('&&')) one(); };
    both();
    return { map, dirty: false };
  }
  ifStatement() {
    const ifTok = this.next();
    this.expect('(');
    const cond = this.condition();
    this.expect(')');
    const block = () => {
      if (this.accept('{')) {
        while (!this.is('}')) { if (this.peek().t === 'eof') throw new QasmError('Missing "}"', this.peek()); this.statement(true); }
        this.expect('}');
      } else this.statement(true);
    };
    this.conds.push(cond);
    try { block(); } finally { this.conds.pop(); }
    if (this.accept('else')) {
      if (cond.map.size !== 1) throw new QasmError('"else" is only supported for single-bit conditions', ifTok);
      const [[b, v]] = [...cond.map];
      this.conds.push({ map: new Map([[b, v ^ 1]]), dirty: false });
      try { block(); } finally { this.conds.pop(); }
    }
  }

  forStatement() {
    const forTok = this.next();
    if (this.version !== 3) throw new QasmError('"for" loops require OpenQASM 3', forTok);
    const ty = this.ident('a loop variable type');
    if (ty.v !== 'int' && ty.v !== 'uint') throw new QasmError(`Unsupported loop variable type "${ty.v}" (use int or uint)`, ty);
    if (this.accept('[')) { this.int('bit width'); this.expect(']'); }
    const varTok = this.ident('a loop variable name');
    this.expect('in');

    const evalInt = (what) => {
      const tk = this.peek();
      const ast = this.expr(null);
      if (astFree(ast).size) throw new QasmError(`${what} must be a constant integer`, tk);
      const v = evalAst(ast);
      if (!Number.isInteger(v)) throw new QasmError(`${what} must be an integer (got ${v})`, tk);
      return v;
    };

    const values = [];
    if (this.accept('[')) {
      const start = evalInt('Range start');
      this.expect(':');
      const second = evalInt('Range bound');
      let step = 1, end = second;
      if (this.accept(':')) { step = second; end = evalInt('Range end'); }
      this.expect(']');
      if (step === 0) throw new QasmError('For-loop step cannot be 0', forTok);
      for (let v = start; step > 0 ? v <= end : v >= end; v += step) {
        values.push(v);
        if (values.length > 1024) throw new QasmError('For-loop exceeds maximum of 1,024 iterations', forTok);
      }
    } else if (this.accept('{')) {
      if (!this.is('}')) do { values.push(evalInt('Set element')); if (values.length > 1024) throw new QasmError('For-loop exceeds maximum of 1,024 iterations', forTok); } while (this.accept(','));
      this.expect('}');
    } else {
      throw new QasmError('Expected a range [start:end] or set {a, b, ...} after "in"', this.peek());
    }

    const bodyStart = this.i;
    const isBlock = this.is('{');
    const runBody = () => {
      if (this.accept('{')) {
        while (!this.is('}')) { if (this.peek().t === 'eof') throw new QasmError('Missing "}" at end of for-loop', this.peek()); this.statement(true); }
        this.expect('}');
      } else {
        this.statement(true);
      }
    };
    const skipBody = () => {
      if (isBlock) {
        let depth = 0;
        do {
          if (this.is('{')) depth++;
          else if (this.is('}')) depth--;
          else if (this.peek().t === 'eof') throw new QasmError('Missing "}" at end of for-loop', this.peek());
          this.next();
        } while (depth > 0);
      } else {
        while (!this.is(';') && this.peek().t !== 'eof') this.next();
        this.accept(';');
      }
    };

    if (!values.length) { skipBody(); return; }
    const hadPrev = this.consts.has(varTok.v), prevVal = this.consts.get(varTok.v);
    let bodyEnd = bodyStart;
    try {
      for (const v of values) {
        this.i = bodyStart;
        this.consts.set(varTok.v, NUM(v));
        runBody();
        bodyEnd = this.i;
      }
    } finally {
      if (hadPrev) this.consts.set(varTok.v, prevVal); else this.consts.delete(varTok.v);
      this.i = bodyEnd;
    }
  }

  measure(carg) {
    const mt = this.expect('measure');
    const q = this.operand();
    let c = carg;
    if (!c) {
      if (!this.accept('->')) throw new QasmError('The measurement result must be stored: use  measure q -> c;  or  c = measure q;', mt);
      c = this.operand();
    }
    this.expect(';');
    const qs = this.resolve(q, true), cs = this.resolve(c, false);
    if (qs.length !== cs.length) throw new QasmError(`Cannot measure ${qs.length} qubit(s) into ${cs.length} bit(s)`, mt);
    qs.forEach((qq, k) => this.emit({ gate: 'measure', qubits: [qq], clbits: [cs[k]] }, mt));
  }

  statement(inBlock = false) {
    const t = this.peek();
    if (t.t === 'sym' && t.v === ';') { this.next(); return; }
    if (t.t === 'sym' && (t.v === '#' || t.v === '@')) { while (this.peek().line === t.line && this.peek().t !== 'eof') this.next(); return; }
    if (t.t !== 'id') throw new QasmError(`Unexpected "${t.t === 'eof' ? 'end of file' : t.raw || t.v}"`, t);
    const decl = !inBlock;
    switch (t.v) {
      case 'OPENQASM': {
        this.next();
        const v = this.peek();
        if (v.t !== 'num') throw new QasmError('Expected a version number after OPENQASM', v);
        this.next();
        if (Math.floor(v.v) !== 2 && Math.floor(v.v) !== 3) throw new QasmError(`OpenQASM version ${v.raw} is not supported (use 2.0 or 3.x)`, v);
        this.version = Math.floor(v.v);
        this.expect(';');
        return;
      }
      case 'include': { this.next(); const s = this.peek(); if (s.t !== 'str') throw new QasmError('Expected a file name in quotes', s); this.next(); this.includes.push(s.v); this.expect(';'); return; }
      case 'pragma': { while (this.peek().line === t.line && this.peek().t !== 'eof') this.next(); return; }
      case 'qreg': case 'creg': {
        if (!decl) break;
        this.next();
        const name = this.ident('a register name');
        this.expect('[');
        const n = this.int('a register size').v;
        this.expect(']'); this.expect(';');
        if (t.v === 'qreg') this.declare(this.qregs, this.qorder, name, n, true); else this.declare(this.cregs, this.corder, name, n, false);
        return;
      }
      case 'output': this.next(); return this.statement(inBlock);
      case 'qubit': case 'bit': {
        if (!decl) break;
        this.next();
        let n = 1;
        if (this.accept('[')) { n = this.int('a register size').v; this.expect(']'); }
        const name = this.ident('a register name');
        if (t.v === 'qubit') { this.declare(this.qregs, this.qorder, name, n, true); this.expect(';'); return; }
        this.declare(this.cregs, this.corder, name, n, false);
        if (this.accept('=')) {
          if (this.is('measure')) { this.measure({ name: name.v, index: null, tok: name }); return; }
          const v = this.next();
          if (v.t !== 'str' && v.t !== 'num') throw new QasmError('Expected a bit literal or a measurement', v);
        }
        this.expect(';');
        return;
      }
      case 'gate': if (!decl) break; return this.gateDef();
      case 'measure': return this.measure(null);
      case 'reset': {
        this.next();
        const a = this.operand();
        this.expect(';');
        for (const q of this.resolve(a, true)) this.emit({ gate: 'reset', qubits: [q] }, t);
        return;
      }
      case 'barrier': {
        this.next();
        const qs = [];
        if (!this.is(';')) do { qs.push(...this.resolve(this.operand(), true)); } while (this.accept(','));
        this.expect(';');
        const list = qs.length ? [...new Set(qs)] : range(this.nq);
        if (list.length) this.ops.push({ gate: 'barrier', qubits: list });
        return;
      }
      case 'if': return this.ifStatement();
      case 'for': return this.forStatement();
      case 'input': {
        this.next();
        const ty = this.ident('a type');
        if (!CLASSICAL_TYPES.has(ty.v)) throw new QasmError(`Input type "${ty.v}" is not supported (use float, angle or int)`, ty);
        if (this.accept('[')) { this.int(); this.expect(']'); }
        const name = this.ident('a parameter name');
        this.expect(';');
        this.inputs.add(name.v);
        return;
      }
      case 'delay': {
        this.next();
        this.expect('[');
        const d = this.peek();
        if (d.t !== 'num') throw new QasmError('Expected a duration', d);
        this.next(); this.expect(']');
        const qs = [];
        do { qs.push(...this.resolve(this.operand(), true)); } while (this.accept(','));
        this.expect(';');
        for (const q of qs) this.emit({ gate: 'delay', qubits: [q], params: [d.v] }, t);
        return;
      }
      default:
    }
    if (t.v === 'const' || CLASSICAL_TYPES.has(t.v)) {
      this.accept('const');
      const ty = this.ident('a type');
      if (!CLASSICAL_TYPES.has(ty.v)) throw new QasmError(`Type "${ty.v}" is not supported`, ty);
      if (this.accept('[')) { this.int(); this.expect(']'); }
      const name = this.ident('a name');
      if (!this.accept('=')) throw new QasmError('Classical variables are only supported as constants with an initial value', name);
      this.consts.set(name.v, this.expr(null));
      this.expect(';');
      return;
    }
    if (UNSUPPORTED.has(t.v)) throw new QasmError(`"${t.v}" statements are not supported by the importer`, t);
    if (this.cregs.has(t.v) && (this.is('=', 1) || this.is('[', 1))) {
      const c = this.operand();
      this.expect('=');
      return this.measure(c);
    }
    if (!decl && (t.v === 'qreg' || t.v === 'creg' || t.v === 'qubit' || t.v === 'bit' || t.v === 'gate')) throw new QasmError(`"${t.v}" is not allowed inside an if-block`, t);
    return this.gateCall();
  }

  sync(start) {
    let depth = 0;
    if (this.i === start) this.next();
    while (this.peek().t !== 'eof') {
      const t = this.next();
      if (t.v === '{' && t.t === 'sym') depth++;
      else if (t.v === '}' && t.t === 'sym') { if (depth <= 1) return; depth--; }
      else if (t.v === ';' && t.t === 'sym' && depth === 0) return;
    }
  }
  program() {
    this.conds = [];
    while (this.peek().t !== 'eof') {
      const start = this.i;
      try { this.statement(); } catch (e) {
        if (!(e instanceof QasmError) || !this.recover) throw e;
        this.errors.push(e);
        this.conds = [];
        this.sync(start);
      }
    }
    if (this.nq === 0) {
      const e = new QasmError('No qubits are declared (expected qreg / qubit)', this.peek());
      if (!this.recover) throw e;
      this.errors.push(e);
    }
  }
  circuit() {
    const c = new Circuit(this.nq, this.ncl, this.opts.name || 'circuit');
    c.ops = this.ops;
    c.gates = this.gates;
    c.phase = finalizeAst(this.phase);
    c.meta = { source: 'qasm', qasmVersion: this.version, registers: { qubits: this.qorder, clbits: this.corder } };
    if (this.inputs.size) c.meta.inputs = [...this.inputs];
    if (this.warnings.length) c.meta.warnings = this.warnings.map((w) => w.message);
    c.validate();
    if (this.opts.inline) { const flat = c.expand(); flat.gates = {}; return flat; }
    return c;
  }
}

/**
 * Parse OpenQASM 2 or 3 (auto-detected) into the plain circuit JSON shape of circuit.js
 * ({ name, qubits, clbits, phase, ops, gates, meta }). `meta.registers = { qubits:[{name,start,size}], clbits:[…] }`.
 * `gate` definitions are kept as custom gates in `circuit.gates` (definitions that reproduce a library gate of the
 * same name are mapped to the library gate after a numeric check). opts: { inline: flatten custom gates, name }.
 * @throws {QasmError} with line / col / endCol
 */
export function fromQasm(text, opts = {}) {
  const p = new Parser(String(text), opts, false);
  p.program();
  return p.circuit().toJSON();
}

/**
 * Lint OpenQASM for an editor. Never throws.
 * @returns {{line:number, col:number, endCol:number, severity:'error'|'warning'|'info', message:string}[]} (1-based positions)
 */
export function lintQasm(text) {
  try {
    const p = new Parser(String(text ?? ''), {}, true);
    try { p.program(); } catch (e) { p.errors.push(e instanceof QasmError ? e : new QasmError(String((e && e.message) || e), null)); }
    const out = p.errors.map((e) => ({ line: e.line, col: e.col, endCol: Math.max(e.endCol || 0, e.col + 1), severity: 'error', message: e.reason || e.message }));
    out.push(...p.warnings);
    if (!p.hasHeader && String(text ?? '').trim()) out.push({ line: 1, col: 1, endCol: 2, severity: 'info', message: `No OPENQASM version line; assuming OpenQASM ${p.version}.` });
    return out.sort((a, b) => a.line - b.line || a.col - b.col);
  } catch (e) {
    return [{ line: 1, col: 1, endCol: 2, severity: 'error', message: `Could not analyse the program: ${(e && e.message) || e}` }];
  }
}
