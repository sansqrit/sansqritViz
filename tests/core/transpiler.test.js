import { suite, test, ok, eq, close, throws, deepEq, done } from '../harness.js';
import { Circuit } from '../../src/core/circuit.js';
import { GATES, opMatrix } from '../../src/core/gates.js';
import * as L from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';
import * as D from '../../src/core/devices.js';
import * as T from '../../src/core/transpiler.js';

const PI = Math.PI;

// ── independent reference helpers (dense state vector only; none of the transpiler's own checkers) ──

function randomU2(r) {
  const u = GATES.u.u([Math.acos(1 - 2 * r()), r() * 2 * PI, r() * 2 * PI]);
  const p = r() * 2 * PI;
  return L.scale(u, Math.cos(p), Math.sin(p));
}
function randomU4(r) {
  let m = L.kronLow(randomU2(r), randomU2(r));
  for (let k = 0; k < 3; k++) {
    m = L.mul(opMatrix({ gate: 'cx', qubits: k % 2 ? [0, 1] : [1, 0] }), m);
    m = L.mul(L.kronLow(randomU2(r), randomU2(r)), m);
  }
  return m;
}
const unitaryOnly = (c) => { const x = Circuit.from(c); x.ops = x.ops.filter(op => GATES[op.gate].kind === 'unitary'); return x; };
/** Exact equality of two circuits' unitaries, global phase included. */
function sameUnitary(a, b, tol = 1e-7) { return L.frobeniusDistance(SV.unitary(unitaryOnly(a)), SV.unitary(unitaryOnly(b))) < tol; }

/** Final state of `circuit` (unitary part) from a given initial state on `n` qubits, with qubits renamed through `map`. */
function evolveMapped(circuit, map, n, initial) {
  const c = new Circuit(n, 0);
  const src = Circuit.from(circuit).bind({});
  c.phase = src.phase;
  for (const op of src.ops) {
    if (GATES[op.gate].kind !== 'unitary') continue;
    const o = { gate: op.gate, qubits: op.qubits.map(q => map(q)) };
    if (op.params) o.params = op.params;
    if (op.controls) o.controls = op.controls.map(q => map(q));
    if (op.matrix) o.matrix = op.matrix;
    c.ops.push(o);
  }
  return SV.evolve(c, { initial }).state;
}

/**
 * Compare a transpile() result with the original circuit using only the reported layout.
 * mode 'unitary': all inputs, up to one global phase.  mode 'zero': the |0…0⟩ input.  mode 'probs': |amplitudes| on |0…0⟩.
 */
function checkResult(original, result, mode = 'unitary') {
  const perm = result.layout.wirePermutation;
  const used = new Set(result.usedQubits);
  perm.forEach((p, s) => { if (p !== s) { used.add(p); used.add(s); } });
  const list = [...used].sort((a, b) => a - b);
  const index = new Map(list.map((q, i) => [q, i]));
  const m = list.length;
  if (m > 14) throw new Error(`test helper: ${m} used qubits is too many`);
  const dim = 1 << m;
  // position of each compact wire after the routing permutation
  const moved = list.map(s => index.get(perm[s]));
  const permuteIndex = (i) => { let j = 0; for (let b = 0; b < m; b++) if (i & (1 << b)) j |= 1 << moved[b]; return j; };
  const run = (initial) => {
    const actual = evolveMapped(result.circuit, q => index.get(q), m, initial);
    const before = evolveMapped(original, q => index.get(result.layout.initial[q]), m, initial);
    const expected = new Float64Array(2 * dim);
    for (let i = 0; i < dim; i++) { const j = permuteIndex(i); expected[2 * j] = before[2 * i]; expected[2 * j + 1] = before[2 * i + 1]; }
    return { actual, expected };
  };
  const zero = new Float64Array(2 * dim); zero[0] = 1;
  if (mode === 'zero') { const { actual, expected } = run(zero); return SV.stateFidelity(actual, expected) > 1 - 1e-7; }
  if (mode === 'probs') {
    const { actual, expected } = run(zero);
    for (let i = 0; i < dim; i++) if (Math.abs(Math.hypot(actual[2 * i], actual[2 * i + 1]) - Math.hypot(expected[2 * i], expected[2 * i + 1])) > 1e-6) return false;
    return true;
  }
  if (m <= 7) {
    const ua = L.zeros(dim), ue = L.zeros(dim);
    for (let j = 0; j < dim; j++) {
      const init = new Float64Array(2 * dim); init[2 * j] = 1;
      const { actual, expected } = run(init);
      for (let i = 0; i < dim; i++) { ua[2 * (i * dim + j)] = actual[2 * i]; ua[2 * (i * dim + j) + 1] = actual[2 * i + 1]; ue[2 * (i * dim + j)] = expected[2 * i]; ue[2 * (i * dim + j) + 1] = expected[2 * i + 1]; }
    }
    return L.equalUpToPhase(ua, ue, 1e-7).equal;
  }
  // wider: random product inputs must map to the same state with one common phase
  const r = L.rng(99);
  let commonPhase = null;
  for (let k = 0; k < 4; k++) {
    const prep = new Circuit(m, 0);
    for (let q = 0; q < m; q++) prep.add('u', q, [Math.acos(1 - 2 * r()), r() * 2 * PI, r() * 2 * PI]);
    const { actual, expected } = run(SV.evolve(prep).state);
    let re = 0, im = 0;
    for (let i = 0; i < actual.length; i += 2) { re += expected[i] * actual[i] + expected[i + 1] * actual[i + 1]; im += expected[i] * actual[i + 1] - expected[i + 1] * actual[i]; }
    if (re * re + im * im < 1 - 1e-7) return false;
    const ph = Math.atan2(im, re);
    if (commonPhase === null) commonPhase = ph;
    else if (Math.abs(Math.sin((ph - commonPhase) / 2)) > 1e-5) return false;
  }
  return true;
}

/** Independent conformance check: basis gates only, coupled pairs only, allowed direction. */
function conformanceProblems(result, target) {
  const allowed = new Set(target.basis.gates);
  const und = new Set(), dir = new Set();
  for (const [a, b] of target.edges) { und.add(`${a},${b}`); und.add(`${b},${a}`); dir.add(`${a},${b}`); if (!target.directed) dir.add(`${b},${a}`); }
  const problems = [];
  for (const op of result.circuit.ops) {
    const kind = GATES[op.gate].kind;
    if (kind !== 'unitary') continue;
    if (!allowed.has(op.gate) || op.controls) problems.push(`gate ${op.gate}`);
    if (op.qubits.length === 2) {
      const key = op.qubits.join(',');
      if (!und.has(key)) problems.push(`uncoupled ${op.gate} ${key}`);
      else if (!dir.has(key) && !GATES[op.gate].symmetric) problems.push(`direction ${op.gate} ${key}`);
    } else if (op.qubits.length === 3) {
      const [a, b, c] = op.qubits;
      const links = [und.has(`${a},${b}`), und.has(`${a},${c}`), und.has(`${b},${c}`)].filter(Boolean).length;
      if (links < 2) problems.push(`3q not on a path ${op.qubits}`);
    } else if (op.qubits.length > 3) problems.push('wide gate');
  }
  return problems;
}

function randomCircuit(n, gates, seed, { threeQubit = true, measure = false } = {}) {
  const r = L.rng(seed);
  const c = new Circuit(n, n, `random_${seed}`);
  const one = ['h', 'x', 'y', 's', 'sdg', 't', 'tdg', 'sx', 'z', 'rz', 'ry', 'rx', 'p', 'u'];
  const arity = { rz: 1, ry: 1, rx: 1, p: 1, u: 3, cp: 1, rzz: 1, crx: 1, rxx: 1, ryy: 1, crz: 1, rzx: 1, cu: 3 };
  const two = ['cx', 'cx', 'cx', 'cz', 'cp', 'swap', 'rzz', 'iswap', 'crx', 'ecr', 'rxx', 'ch', 'cy', 'ryy', 'dcx', 'crz', 'rzx', 'cu', 'csx'];
  const pick = (list) => list[Math.floor(r() * list.length)];
  const params = (g) => Array.from({ length: arity[g] || 0 }, () => r() * 6 - 3);
  for (let i = 0; i < gates; i++) {
    const x = r();
    if (x < 0.42) { const g = pick(one); c.add(g, Math.floor(r() * n), params(g)); }
    else if (x < 0.94 || n < 3 || !threeQubit) {
      const g = pick(two);
      const a = Math.floor(r() * n); let b = Math.floor(r() * (n - 1)); if (b >= a) b++;
      c.add(g, [a, b], params(g));
    } else {
      const qs = [...Array(n).keys()];
      for (let k = qs.length - 1; k > 0; k--) { const j = Math.floor(r() * (k + 1)); [qs[k], qs[j]] = [qs[j], qs[k]]; }
      c.add(pick(['ccx', 'ccz', 'cswap']), qs.slice(0, 3));
    }
  }
  if (measure) c.measureAll();
  return c;
}

function qft(n) {
  const c = new Circuit(n, 0, 'qft');
  for (let j = n - 1; j >= 0; j--) { c.add('h', j); for (let k = j - 1; k >= 0; k--) c.add('cp', [k, j], [PI / (1 << (j - k))]); }
  for (let i = 0; i < n >> 1; i++) c.add('swap', [i, n - 1 - i]);
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────
suite('devices');
test('topology generators', () => {
  deepEq(D.TOPOLOGIES.line(4).edges, [[0, 1], [1, 2], [2, 3]]);
  eq(D.TOPOLOGIES.ring(5).edges.length, 5);
  const g = D.TOPOLOGIES.grid(3, 4);
  eq(g.qubits, 12); eq(g.edges.length, 3 * 3 + 2 * 4);
  eq(D.TOPOLOGIES.star(6).edges.length, 5);
  eq(D.TOPOLOGIES.tree(7).edges.length, 6);
  eq(D.TOPOLOGIES.allToAll(6).edges.length, 15);
  deepEq(D.TOPOLOGIES.custom([[2, 0], [0, 2], [1, 2]]).edges, [[0, 2], [1, 2]]);
  throws(() => D.TOPOLOGIES.custom([[0, 0]]), /self-loop/);
  throws(() => D.TOPOLOGIES.ring(2), /≥ 3/);
  throws(() => D.TOPOLOGIES.heavyHex(4), /odd/);
});
test('heavy-hex lattices: sizes, degree ≤ 3, connected, bipartite, hexagons of 12', () => {
  const sizes = { 3: [23, 24], 5: [65, 72], 7: [127, 144] };
  for (const d of [3, 5, 7]) {
    const t = D.TOPOLOGIES.heavyHex(d);
    eq(t.qubits, sizes[d][0], `heavyHex(${d}) qubits`); eq(t.edges.length, sizes[d][1], `heavyHex(${d}) edges`);
    eq(t.coords.length, t.qubits);
    const adj = Array.from({ length: t.qubits }, () => []);
    for (const [a, b] of t.edges) { adj[a].push(b); adj[b].push(a); }
    ok(adj.every(l => l.length >= 1 && l.length <= 3), 'degree between 1 and 3');
    // no two degree-3 qubits are neighbours (the "heavy" property)
    for (const [a, b] of t.edges) ok(!(adj[a].length === 3 && adj[b].length === 3), 'degree-3 qubits must be separated by a degree-2 qubit');
    // connected + bipartite by BFS 2-colouring
    const colour = new Array(t.qubits).fill(-1); colour[0] = 0;
    const queue = [0];
    for (let h = 0; h < queue.length; h++) for (const w of adj[queue[h]]) {
      if (colour[w] < 0) { colour[w] = 1 - colour[queue[h]]; queue.push(w); } else ok(colour[w] !== colour[queue[h]], 'bipartite');
    }
    eq(queue.length, t.qubits, 'connected');
    // cycle rank = number of hexagons, and the shortest cycle has 12 qubits
    const cells = (d - 1) * (d - 1) / 2;
    eq(t.edges.length - t.qubits + 1, cells, 'number of independent cycles = number of hexagons');
    let girth = Infinity;
    for (let s = 0; s < t.qubits; s++) {
      const dist = new Array(t.qubits).fill(-1), parent = new Array(t.qubits).fill(-1); dist[s] = 0;
      const q = [s];
      for (let h = 0; h < q.length; h++) for (const w of adj[q[h]]) {
        if (dist[w] < 0) { dist[w] = dist[q[h]] + 1; parent[w] = q[h]; q.push(w); } else if (parent[q[h]] !== w) girth = Math.min(girth, dist[w] + dist[q[h]] + 1);
      }
    }
    eq(girth, 12, 'hexagon with a qubit on every edge has 12 qubits');
  }
  deepEq(D.TOPOLOGIES.heavyHex({ rows: 6, cols: 3 }).edges, D.TOPOLOGIES.heavyHex(7).edges);
});
test('distanceMatrix agrees with closed forms and is symmetric', () => {
  const line = D.makeTarget({ topology: 'line', qubits: 6 });
  const dl = D.distanceMatrix(line);
  for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) eq(dl[a][b], Math.abs(a - b));
  const grid = D.makeTarget({ topology: { kind: 'grid', rows: 3, cols: 4 } });
  const dg = D.distanceMatrix(grid);
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) eq(dg[a][b], Math.abs((a % 4) - (b % 4)) + Math.abs(Math.floor(a / 4) - Math.floor(b / 4)));
  const ring = D.distanceMatrix(D.makeTarget({ topology: 'ring', qubits: 7 }));
  for (let a = 0; a < 7; a++) for (let b = 0; b < 7; b++) eq(ring[a][b], Math.min(Math.abs(a - b), 7 - Math.abs(a - b)));
  const split = D.makeTarget({ edges: [[0, 1], [2, 3]], qubits: 4 });
  eq(D.distanceMatrix(split)[0][3], -1);
  ok(D.validateTarget(split).warnings.some(w => /disconnected/.test(w)));
});
test('catalogue profiles are valid, generic and labelled illustrative', () => {
  ok(D.DEVICES.length >= 12);
  const ids = new Set();
  for (const dev of D.DEVICES) {
    ok(D.validateTarget(dev).valid, `${dev.id} valid`);
    ok(dev.illustrative === true && /illustrative/i.test(dev.description), `${dev.id} labelled`);
    ok(!ids.has(dev.id)); ids.add(dev.id);
    ok(dev.basis.gates.includes(dev.basis.entangler));
    eq(dev.coords.length, dev.qubits);
  }
  eq(D.getDevice('heavy-hex-127').qubits, 127);
  ok(D.getDevice('heavy-hex-127').directed);
  throws(() => D.getDevice('nope'), /Unknown device/);
});
test('makeTarget / resolveBasis / validateTarget', () => {
  const t = D.makeTarget({ qubits: 4, topology: 'ring', basis: ['rz', 'sx', 'x', 'cz'] });
  eq(t.basis.euler, 'zsx'); eq(t.basis.entangler, 'cz'); eq(t.edges.length, 4);
  eq(D.makeTarget({ topology: { kind: 'heavy-hex', distance: 3 }, basis: 'ibm-ecr', directed: true }).qubits, 23);
  eq(D.resolveBasis(['rx', 'ry', 'rxx']).euler, 'zyz');
  throws(() => D.resolveBasis(['h', 'cx']), /single-qubit/);
  throws(() => D.resolveBasis(['rz', 'sx']), /entangling/);
  throws(() => D.makeTarget({ qubits: 3, topology: 'nonsense' }), /Unknown topology/);
  throws(() => D.makeTarget({ qubits: 3, edges: [[0, 5]] }), /out of range/);
  const bad = D.validateTarget({ qubits: 2, edges: [[0, 2]], basis: { gates: ['u', 'cx'], euler: 'u', entangler: 'cx' } });
  ok(!bad.valid && bad.errors.length === 1);
  const g = D.targetGraph(D.getDevice('line-5-directed'));
  ok(g.hasDirected(0, 1) && !g.hasDirected(1, 0) && g.coupled(1, 0) && !g.coupled(0, 2));
});

// ─────────────────────────────────────────────────────────────────────────────
suite('synthesis');
test('synthesize1q reproduces random unitaries exactly in every continuous basis', () => {
  const r = L.rng(11);
  for (const id of ['ibm-cx', 'google-like', 'ion-trap', 'universal']) {
    const basis = D.BASIS_SETS[id];
    const maxGates = basis.euler === 'zsx' ? 5 : basis.euler === 'u' ? 1 : 3;
    for (let k = 0; k < 60; k++) {
      const u = randomU2(r);
      const s = T.synthesize1q(u, basis);
      ok(s.ops.length <= maxGates, `${id}: ${s.ops.length} gates`);
      let m = L.identity(2);
      for (const g of s.ops) { ok(basis.gates.includes(g.gate), `${id}: ${g.gate}`); m = L.mul(GATES[g.gate].u(g.params || []), m); }
      ok(L.frobeniusDistance(L.scale(m, Math.cos(s.phase), Math.sin(s.phase)), u) < 1e-8, `${id} mismatch`);
    }
  }
  eq(T.synthesize1q(GATES.x.u([]), 'ibm-cx').ops.map(g => g.gate).join(), 'x');
  eq(T.synthesize1q(GATES.sx.u([]), 'ibm-cx').ops.map(g => g.gate).join(), 'sx');
  eq(T.synthesize1q(GATES.t.u([]), 'ibm-cx').ops.map(g => g.gate).join(), 'rz');
  eq(T.synthesize1q(GATES.rx.u([0.4]), 'ion-trap').ops.length, 1);
  eq(T.synthesize1q(L.identity(2), 'universal').ops.length, 0);
});
test('Clifford+T synthesis is exact or refuses', () => {
  for (const name of ['h', 'x', 'y', 'z', 's', 'sdg', 't', 'tdg', 'sx', 'sxdg', 'id']) {
    const u = GATES[name].u([]);
    const s = T.synthesize1q(u, 'clifford-t');
    let m = L.identity(2);
    for (const g of s.ops) { ok(D.BASIS_SETS['clifford-t'].gates.includes(g.gate)); m = L.mul(GATES[g.gate].u([]), m); }
    ok(L.frobeniusDistance(L.scale(m, Math.cos(s.phase), Math.sin(s.phase)), u) < 1e-9, name);
  }
  for (let k = -8; k <= 8; k++) for (const g of ['rx', 'ry', 'rz', 'p']) {
    const u = GATES[g].u([k * PI / 4]);
    const s = T.synthesize1q(u, 'clifford-t');
    let m = L.identity(2);
    for (const x of s.ops) m = L.mul(GATES[x.gate].u([]), m);
    ok(L.frobeniusDistance(L.scale(m, Math.cos(s.phase), Math.sin(s.phase)), u) < 1e-9, `${g}(${k}π/4)`);
  }
  let err = null;
  try { T.synthesize1q(GATES.rz.u([0.3]), 'clifford-t'); } catch (e) { err = e; }
  ok(err instanceof T.TranspilerError && err.code === 'NOT_EXACT_IN_BASIS', 'typed refusal');
  ok(/no approximate/i.test(err.message));
});
test('KAK decomposition reconstructs random SU(4) and U(4) samples', () => {
  const r = L.rng(21);
  for (let k = 0; k < 150; k++) {
    const u = randomU4(r);
    const d = T.kakDecompose(u);
    // rebuild from the definition using library gates only
    const c = new Circuit(2);
    c.add('unitary', [0], [], { matrix: Array.from(d.before[0]) }).add('unitary', [1], [], { matrix: Array.from(d.before[1]) });
    c.add('rxx', [0, 1], [-2 * d.a]).add('ryy', [0, 1], [-2 * d.b]).add('rzz', [0, 1], [-2 * d.c]);
    c.add('unitary', [0], [], { matrix: Array.from(d.after[0]) }).add('unitary', [1], [], { matrix: Array.from(d.after[1]) });
    c.phase = d.phase;
    ok(L.frobeniusDistance(SV.unitary(c), u) < 1e-7, 'KAK reconstruction');
    ok(L.isUnitary(d.before[0]) && L.isUnitary(d.after[1]));
  }
  throws(() => T.kakDecompose(L.scale(L.identity(4), 2)), /not unitary/);
});
test('two-qubit synthesis: exact on random SU(4), ≤ 3 entanglers, for every entangler', () => {
  const r = L.rng(31);
  for (const ent of ['cx', 'cz', 'ecr', 'rxx', 'iswap']) {
    for (let k = 0; k < 60; k++) {
      const u = randomU4(r);
      const s = T.synthesize2q(u, ent);
      const c = new Circuit(2); c.ops = s.ops; c.phase = s.phase;
      ok(L.frobeniusDistance(SV.unitary(c), u) < 1e-6, `${ent} synthesis mismatch`);
      ok(s.ops.every(o => o.gate === 'u' || o.gate === ent), `${ent}: only u + ${ent}`);
      eq(s.ops.filter(o => o.qubits.length === 2).length, s.entanglers);
      ok(s.entanglers <= (ent === 'iswap' ? 6 : 3), `${ent}: ${s.entanglers} entanglers`);
      eq(s.fidelity, 1);
    }
  }
});
test('two-qubit synthesis finds the minimal CX count of known gates', () => {
  const count = (gate, params) => {
    const u = opMatrix({ gate, qubits: [0, 1], params });
    const s = T.synthesize2q(u, 'cx');
    const c = new Circuit(2); c.ops = s.ops; c.phase = s.phase;
    ok(L.frobeniusDistance(SV.unitary(c), u) < 1e-7, gate);
    return s.entanglers;
  };
  eq(count('cx'), 1); eq(count('cz'), 1); eq(count('ch'), 1); eq(count('ecr'), 1); eq(count('cy'), 1);
  eq(count('swap'), 3); eq(count('iswap'), 2); eq(count('dcx'), 2);
  eq(count('cp', [0.7]), 2); eq(count('rzz', [1.1]), 2); eq(count('crx', [2.2]), 2);
  eq(count('rzz', [PI / 2]), 1); eq(count('cp', [PI]), 1); eq(count('rxx', [0]), 0);
  const r = L.rng(5);
  eq(T.synthesize2q(L.kronLow(randomU2(r), randomU2(r)), 'cx').entanglers, 0, 'tensor product needs no CX');
  // RXX basis: one interaction per non-zero coordinate
  eq(T.synthesize2q(opMatrix({ gate: 'cp', qubits: [0, 1], params: [0.7] }), 'rxx').entanglers, 1);
  eq(T.synthesize2q(opMatrix({ gate: 'swap', qubits: [0, 1] }), 'rxx').entanglers, 3);
});
test('approximationDegree trades entanglers for a reported fidelity', () => {
  const u = opMatrix({ gate: 'cp', qubits: [0, 1], params: [0.02] });
  eq(T.synthesize2q(u, 'cx').entanglers, 2);
  const s = T.synthesize2q(u, 'cx', { approximationDegree: 0.999 });
  eq(s.entanglers, 0);
  ok(s.fidelity < 1 && s.fidelity >= 0.999, `fidelity ${s.fidelity}`);
  // reported fidelity equals the true average gate fidelity of the returned circuit
  const c = new Circuit(2); c.ops = s.ops; c.phase = s.phase;
  const truth = (4 * L.processFidelity(SV.unitary(c), u) + 1) / 5;
  close(s.fidelity, truth, 1e-9);
  const r = T.transpile(new Circuit(2).add('unitary', [0, 1], [], { matrix: Array.from(u) }), { approximationDegree: 0.999, optimizationLevel: 1 });
  eq(r.metrics.after.twoQubit, 0);
  ok(r.metrics.approximation && r.metrics.approximation.blocks === 1 && r.warnings.some(w => /approximately/.test(w)));
  eq(r.verification.equal, false, 'the approximation is visible to the equivalence check');
  ok(r.verification.fidelity > 0.99);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('decompositions');
test('Toffoli → 6 CX + 7 T-type gates, exact', () => {
  const c = new Circuit(3).add('ccx', [2, 0, 1]);
  const d = T.decomposeMultiControlled(c);
  ok(sameUnitary(c, d));
  const counts = d.countOps();
  eq(counts.cx, 6); eq((counts.t || 0) + (counts.tdg || 0), 7); eq(counts.h, 2);
  const z = new Circuit(3).add('ccz', [0, 1, 2]);
  const dz = T.decomposeMultiControlled(z);
  ok(sameUnitary(z, dz)); eq(dz.countOps().cx, 6);
  const f = new Circuit(3).add('cswap', [1, 2, 0]);
  const df = T.decomposeMultiControlled(f);
  ok(sameUnitary(f, df)); eq(df.countOps().cx, 8);
});
test('MCX with 3..6 controls: exact, every construction, no clean ancilla', () => {
  const expectedGray = { 3: 20, 4: 44, 5: 92, 6: 188 };
  for (let k = 3; k <= 6; k++) {
    const qs = [...Array(k + 1).keys()];
    // no spare qubit: Gray code
    const tight = new Circuit(k + 1).add('mcx', qs);
    const dt = T.decomposeMultiControlled(tight);
    ok(dt.ops.every(op => op.qubits.length <= 2 && !op.controls), 'only 1q/2q gates');
    ok(sameUnitary(tight, dt), `mcx ${k} gray`);
    eq(dt.stats().twoQubit, expectedGray[k], `mcx ${k} CX count`);
    // one borrowed qubit (in an arbitrary state: checked on the full unitary), Toffoli-only
    const one = new Circuit(k + 2).add('mcx', qs.map(q => q + 1));
    const d1 = T.decomposeMultiControlled(one, { preferToffoli: true });
    ok(sameUnitary(one, d1), `mcx ${k} split`);
    ok(d1.ops.every(op => ['h', 't', 'tdg', 'cx'].includes(op.gate)), 'Clifford+T only');
    // plenty of borrowed qubits: V-chain, 4(k−2) Toffolis
    const roomy = new Circuit(2 * k - 1).add('mcx', qs);
    const dr = T.decomposeMultiControlled(roomy, { preferToffoli: true });
    ok(sameUnitary(roomy, dr), `mcx ${k} v-chain`);
    eq(dr.stats().twoQubit, 24 * (k - 2), `mcx ${k} v-chain CX count`);
    // the default picks the cheapest and never uses more CX than either
    const best = T.decomposeMultiControlled(roomy);
    ok(sameUnitary(roomy, best));
    ok(best.stats().twoQubit <= Math.min(expectedGray[k], 24 * (k - 2)));
    // dirty ancillas can be switched off
    eq(T.decomposeMultiControlled(roomy, { useDirtyAncillas: false }).stats().twoQubit, expectedGray[k]);
  }
});
test('MCZ, MCP, controlled-U and `controls` modifiers are exact (global phase included)', () => {
  const c = new Circuit(5);
  c.add('mcz', [0, 1, 2, 3]).add('mcp', [4, 2, 0, 1], [0.83]).add('ry', 3, [0.6], { controls: [0, 4] });
  c.add('h', 2, [], { controls: [1] }).add('u', 0, [0.3, 1.1, -0.4], { controls: [2, 3, 4] }).add('t', 1, [], { controls: [3] });
  c.add('cu', [1, 4], [0.5, 0.2, 0.9], { controls: [0] }).add('sx', 2, [], { controls: [0, 1] }).add('rz', 4, [2 * PI], { controls: [1] });
  const d = T.decomposeMultiControlled(c);
  ok(d.ops.every(op => op.qubits.length <= 2 && !op.controls));
  ok(sameUnitary(c, d));
  const m = new Circuit(4);
  m.add('iswap', [1, 2], [], { controls: [0, 3] }).add('ecr', [0, 3], [], { controls: [1] }).add('cswap', [0, 1, 2], [], { controls: [3] });
  m.add('rxx', [2, 0], [0.4], { controls: [1] }).add('ryy', [3, 1], [-1.2], { controls: [0] }).add('rzx', [0, 2], [0.9], { controls: [3] });
  m.add('unitary', [3, 1], [], { matrix: Array.from(randomU4(L.rng(8))), controls: [0] }).add('dcx', [1, 0], [], { controls: [2] });
  const dm = T.decomposeMultiControlled(m);
  ok(dm.ops.every(op => op.qubits.length <= 2 && !op.controls));
  ok(sameUnitary(m, dm));
});
test('explicit matrices: 1q and 2q by ZYZ and KAK, wider ones by the recursive construction', () => {
  const r = L.rng(3);
  const c = new Circuit(3).add('unitary', [2], [], { matrix: Array.from(randomU2(r)) }).add('unitary', [2, 0], [], { matrix: Array.from(randomU4(r)) });
  const d = T.decomposeUnitary(c);
  ok(d.ops.every(op => op.gate === 'u' || op.gate === 'cx'));
  ok(sameUnitary(c, d));
  // three qubits used to be refused; now the two-level / square-root recursion writes it out
  const big = new Circuit(3).add('unitary', [0, 1, 2], [], { matrix: Array.from(L.identity(8)) });
  const wide = T.decomposeUnitary(big);
  ok(sameUnitary(big, wide), 'the identity on three qubits still is the identity');
  const qft = new Circuit(3).add('unitary', [0, 1, 2], [], { matrix: qft3Matrix() });
  ok(sameUnitary(qft, T.decomposeUnitary(qft)), 'and so is a QFT-3 matrix');
  // with controls on top of a wide matrix it is still refused, and says what to do instead
  let err = null;
  try { T.decomposeMultiControlled(new Circuit(4).add('unitary', [0, 1, 2], [], { matrix: Array.from(L.identity(8)), controls: [3] })); } catch (e) { err = e; }
  ok(err instanceof T.TranspilerError && err.code === 'UNSUPPORTED_OP' && /then control the result/.test(err.message));
});

function qft3Matrix() {
  const d = 8, flat = [];
  for (let row = 0; row < d; row++) for (let col = 0; col < d; col++) { const a = 2 * Math.PI * row * col / d; flat.push(Math.cos(a) / Math.sqrt(d), Math.sin(a) / Math.sqrt(d)); }
  return flat;
}

// ─────────────────────────────────────────────────────────────────────────────
suite('basis translation');
test('every library gate translates to every basis set, exactly', () => {
  for (const [id, basis] of Object.entries(D.BASIS_SETS)) {
    for (const g of Object.values(GATES)) {
      if (g.kind !== 'unitary' || g.id === 'unitary') continue;
      const nq = g.nq || 4;
      const discrete = basis.euler === 'discrete';
      const params = g.params.map((_, i) => (discrete ? (g.id === 'mcp' ? PI : (i + 1) * PI / 2) : 0.37 + 0.41 * i));
      const qubits = [...Array(nq).keys()].map(q => (q + 2) % (nq + 1));     // scrambled order, one spare qubit
      const c = new Circuit(nq + 1).add(g.id, qubits, params);
      const t = T.translateToBasis(c, basis);
      for (const op of t.ops) ok(basis.gates.includes(op.gate) && !op.controls, `${id}/${g.id}: leftover ${op.gate}`);
      ok(sameUnitary(c, t), `${id}/${g.id}: not equivalent (phase included)`);
    }
  }
});
test('translation with fusion and with parameters far from special values', () => {
  const r = L.rng(17);
  for (const id of ['ibm-cx', 'ibm-ecr', 'ibm-cz', 'google-like', 'ion-trap', 'neutral-atom', 'universal']) {
    const c = randomCircuit(4, 30, 100 + id.length, { threeQubit: true });
    c.add('unitary', [3, 1], [], { matrix: Array.from(randomU4(r)) });
    const t = T.translateToBasis(c, id, { fuse: true });
    for (const op of t.ops) ok(D.BASIS_SETS[id].gates.includes(op.gate), `${id}: leftover ${op.gate}`);
    ok(sameUnitary(c, t), `${id}: fused translation`);
    ok(t.ops.length <= T.translateToBasis(c, id).ops.length, 'fusion never adds gates');
  }
});
test('Clifford+T refuses inexact rotations and inexact ancilla-free MCX', () => {
  const code = (fn) => { try { fn(); } catch (e) { return e.code; } return 'no error'; };
  eq(code(() => T.translateToBasis(new Circuit(1).add('rz', 0, [0.1]), 'clifford-t')), 'NOT_EXACT_IN_BASIS');
  eq(code(() => T.translateToBasis(new Circuit(2).add('cp', [0, 1], [PI / 4]), 'clifford-t')), 'NOT_EXACT_IN_BASIS');
  eq(code(() => T.translateToBasis(new Circuit(4).add('mcx', [0, 1, 2, 3]), 'clifford-t')), 'NOT_EXACT_IN_BASIS');
  // with one spare qubit the Toffoli construction is exact
  const c = new Circuit(5).add('mcx', [0, 1, 2, 3]);
  const t = T.translateToBasis(c, 'clifford-t');
  ok(sameUnitary(c, t));
  const full = T.transpile(new Circuit(3).add('h', 0).add('ccx', [0, 1, 2]).add('t', 2).add('cz', [1, 2]), { target: 'logical-grid-25', optimizationLevel: 2 });
  ok(full.verification.equal);
  ok(full.circuit.ops.every(op => D.BASIS_SETS['clifford-t'].gates.includes(op.gate)));
});
test('gate direction fixing on a one-way coupler', () => {
  const target = D.getDevice('line-5-directed');
  for (const gate of ['cx', 'ecr', 'cz']) {
    const c = new Circuit(5).add('h', 1).add(gate, [1, 0]).add('s', 0);
    const f = T.fixDirection(c, target);
    ok(sameUnitary(c, f), `${gate} reversed`);
    for (const op of f.ops) if (op.qubits.length === 2) deepEq(op.qubits, [0, 1]);
  }
  throws(() => T.fixDirection(new Circuit(2).add('crx', [1, 0], [0.2]), target), /no reversal rule/);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('optimisation passes');
test('known-redundant circuits are strictly reduced', () => {
  const hh = new Circuit(2).add('h', 0).add('h', 0).add('x', 1);
  eq(T.cancelInversePairs(hh).ops.length, 1);
  const cxcx = new Circuit(3).add('cx', [0, 1]).add('cx', [0, 1]).add('cz', [1, 2]).add('cz', [2, 1]).add('s', 0).add('sdg', 0).add('swap', [0, 2]).add('swap', [2, 0]);
  eq(T.cancelInversePairs(cxcx).ops.length, 0);
  const nested = new Circuit(2).add('h', 0).add('cx', [0, 1]).add('t', 1).add('tdg', 1).add('cx', [0, 1]).add('h', 0);
  eq(T.cancelInversePairs(nested).ops.length, 0, 'cascade');
  const blocked = new Circuit(2).add('cx', [0, 1]).add('h', 1).add('cx', [0, 1]);
  eq(T.cancelInversePairs(blocked).ops.length, 3, 'not adjacent → untouched');
  const rz = new Circuit(1).add('rz', 0, [0.3]).add('rz', 0, [0.5]).add('t', 0).add('s', 0);
  const mrz = T.mergeRotations(rz);
  eq(mrz.ops.length, 1); close(mrz.ops[0].params[0], 0.8 + 3 * PI / 4 - 2 * PI, 1e-12, 'angle is wrapped into (−π, π]');
  ok(sameUnitary(rz, mrz), 'phase tracked through t/s merging');
  const full = new Circuit(2).add('rx', 0, [PI]).add('rx', 0, [PI]).add('rzz', [0, 1], [0.4]).add('rzz', [1, 0], [-0.4]).add('cp', [0, 1], [1]).add('cp', [1, 0], [2 * PI - 1]);
  const mf = T.mergeRotations(full);
  eq(mf.ops.length, 0); ok(sameUnitary(full, mf), 'RX(2π) = −1 is kept as a phase');
  const ids = new Circuit(2).add('id', 0).add('rz', 1, [0]).add('u', 0, [0, 0, 0]).add('rx', 1, [4 * PI]).add('cp', [0, 1], [2 * PI]).add('h', 0);
  eq(T.removeIdentities(ids).ops.length, 1);
});
test('commutation-aware cancellation', () => {
  const cases = [
    [new Circuit(2).add('cx', [0, 1]).add('rz', 0, [0.3]).add('cx', [0, 1]), 1],                       // rz commutes with the control
    [new Circuit(2).add('cx', [0, 1]).add('x', 1).add('cx', [0, 1]), 1],                               // x commutes with the target
    [new Circuit(2).add('rz', 0, [0.3]).add('cx', [0, 1]).add('rz', 0, [-0.3]), 1],                    // rotations merge through the control
    [new Circuit(2).add('x', 1).add('cx', [0, 1]).add('x', 1), 1],
    [new Circuit(3).add('cx', [0, 1]).add('cx', [0, 2]).add('cx', [0, 1]), 1],                         // CX sharing a control commute
    [new Circuit(3).add('cx', [0, 2]).add('cx', [1, 2]).add('cx', [0, 2]), 1],                         // CX sharing a target commute
    [new Circuit(2).add('t', 0).add('cz', [0, 1]).add('rzz', [0, 1], [0.2]).add('tdg', 0), 2],
    [new Circuit(2).add('sx', 0).add('rxx', [0, 1], [0.7]).add('sxdg', 0), 1],
  ];
  for (const [c, expected] of cases) {
    const o = T.commutativeCancellation(c);
    eq(o.ops.length, expected, JSON.stringify(c.ops.map(x => x.gate)));
    ok(o.ops.length < c.ops.length, 'strictly smaller');
    ok(sameUnitary(c, o), 'still the same unitary');
  }
  // things that do NOT commute stay
  const no = new Circuit(2).add('cx', [0, 1]).add('rz', 1, [0.3]).add('cx', [0, 1]);
  eq(T.commutativeCancellation(no).ops.length, 3);
  const no2 = new Circuit(2).add('cx', [0, 1]).add('x', 0).add('cx', [0, 1]);
  eq(T.commutativeCancellation(no2).ops.length, 3);
  const barrier = new Circuit(2).add('h', 0).barrier([0]).add('h', 0);
  eq(T.commutativeCancellation(barrier).ops.length, 3, 'barriers block');
  const cond = new Circuit(1, 1).add('x', 0).measure(0, 0).add('x', 0, [], { cond: { bits: [0], value: 1 } }).add('x', 0, [], { cond: { bits: [0], value: 1 } });
  eq(T.cancelInversePairs(cond).ops.length, 4, 'conditional gates are left alone');
});
test('every optimisation pass preserves the unitary of random circuits (phase included)', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const c = randomCircuit(4, 40, 500 + seed);
    // seed some redundancy
    c.add('h', 0).add('h', 0).add('cx', [1, 2]).add('rz', 1, [0.2]).add('cx', [1, 2]).add('t', 3).add('tdg', 3);
    for (const [name, fn] of [
      ['cancelInversePairs', T.cancelInversePairs], ['mergeRotations', T.mergeRotations], ['removeIdentities', T.removeIdentities],
      ['commutativeCancellation', T.commutativeCancellation], ['fuse1q', (x) => T.fuse1q(x, 'ibm-cx')], ['fuse1q zyz', (x) => T.fuse1q(x, 'ion-trap')],
    ]) {
      const o = fn(c);
      ok(sameUnitary(c, o), `${name} seed ${seed}`);
      ok(o.ops.length <= c.ops.length || name.startsWith('fuse'), `${name} grew the circuit`);
    }
    const t = T.translateToBasis(c, 'universal');
    const k = T.consolidate2q(t, 'universal');
    ok(sameUnitary(c, k), `consolidate2q seed ${seed}`);
    ok(k.stats().twoQubit <= t.stats().twoQubit, 'consolidation never adds entanglers');
    const loop = T.optimizeToFixedPoint(t, { basis: 'universal', resynthesis: true });
    ok(sameUnitary(c, loop), `optimizeToFixedPoint seed ${seed}`);
    ok(loop.stats().twoQubit <= k.stats().twoQubit);
    ok(loop.ops.every(op => op.gate === 'u' || op.gate === 'cx'));
  }
});
test('two-qubit block resynthesis', () => {
  const c = new Circuit(2).add('cx', [0, 1]).add('h', 0).add('cx', [1, 0]).add('t', 1).add('cx', [0, 1]).add('cx', [1, 0]).add('rz', 0, [0.3]).add('cx', [0, 1]);
  const k = T.consolidate2q(c, 'universal');
  ok(sameUnitary(c, k));
  ok(k.stats().twoQubit <= 3 && k.stats().twoQubit < 5);
  const sw = new Circuit(3).add('swap', [0, 1]).add('cx', [0, 1]).add('h', 2);
  const ks = T.consolidate2q(T.translateToBasis(sw, 'universal'), 'universal');
  eq(ks.stats().twoQubit, 2, 'SWAP·CX is a double-CX');
  ok(sameUnitary(sw, ks));
});
test('state-aware passes change only what they say', () => {
  const m = new Circuit(2, 2).add('h', 0).add('cx', [0, 1]).add('t', 0).add('cz', [0, 1]).add('rz', 1, [0.4]).measureAll();
  const dm = T.removeDiagonalBeforeMeasure(m);
  eq(dm.ops.filter(op => op.gate !== 'measure').length, 2);
  const pa = SV.run(m, { shots: 0 }).probabilities, pb = SV.run(dm, { shots: 0 }).probabilities;
  for (let i = 0; i < 4; i++) close(pa[i], pb[i], 1e-12);
  const partial = new Circuit(2, 1).add('h', 0).add('h', 1).add('cz', [0, 1]).add('t', 1).measure(0, 0);
  eq(T.removeDiagonalBeforeMeasure(partial).ops.length, partial.ops.length, 'unmeasured qubit keeps its diagonal gates');
  const mid = new Circuit(1, 1).add('h', 0).add('t', 0).measure(0, 0).add('h', 0);
  eq(T.removeDiagonalBeforeMeasure(mid).ops.length, 4, 'measurement is not terminal');

  const z = new Circuit(3).add('rz', 0, [0.7]).add('t', 1).add('cx', [2, 0]).add('cz', [0, 1]).add('h', 0).add('swap', [0, 2]).add('cp', [1, 2], [0.3]).add('s', 0);
  const dz = T.removeDiagonalOnZero(z);
  deepEq(dz.ops.map(op => op.gate), ['h', 'cx', 'cx']);
  const sa = SV.evolve(z).state, sb = SV.evolve(dz).state;
  ok(L.frobeniusDistance(sa, sb) < 1e-12, 'same state from |0…0⟩, phase included');
  ok(!sameUnitary(z, dz), 'but not the same unitary');
});

// ─────────────────────────────────────────────────────────────────────────────
suite('layout and routing');
test('routing puts every gate on coupled qubits and reports the permutation', () => {
  const target = D.getDevice('line-5');
  for (const method of ['basic', 'sabre']) {
    const c = new Circuit(5).add('h', 0).add('cx', [0, 4]).add('cx', [1, 3]).add('cz', [0, 2]).add('cx', [4, 1]);
    const r = T.route(c, target, { method, seed: 3 });
    eq(r.circuit.qubits, 5);
    for (const op of r.circuit.ops) if (op.qubits.length === 2) eq(Math.abs(op.qubits[0] - op.qubits[1]), 1, `${method}: adjacent`);
    eq(r.circuit.ops.filter(op => op.gate === 'swap').length, r.swaps);
    ok(r.swaps >= 3, 'this circuit cannot be routed on a line with fewer than 3 swaps');
    ok(checkResult(c, { circuit: r.circuit, layout: { initial: r.initialLayout, final: r.finalLayout, wirePermutation: r.wirePermutation }, usedQubits: [0, 1, 2, 3, 4] }), `${method} equivalent`);
    r.finalLayout.forEach((p, l) => eq(r.wirePermutation[r.initialLayout[l]], p, 'final layout is the permutation of the initial one'));
  }
  // already routable: no swaps, identity permutation
  const easy = T.route(new Circuit(3).add('cx', [0, 1]).add('cx', [1, 2]), target);
  eq(easy.swaps, 0); deepEq(easy.finalLayout, [0, 1, 2]);
});
test('layouts: trivial, dense picks a connected region, SABRE finds a swap-free embedding', () => {
  const ring = new Circuit(4).add('cx', [0, 1]).add('cx', [1, 2]).add('cx', [2, 3]).add('cx', [3, 0]);
  const grid = D.makeTarget({ topology: { kind: 'grid', rows: 3, cols: 3 }, basis: 'ibm-cx' });
  deepEq(T.chooseLayout(ring, grid, { method: 'trivial' }), [0, 1, 2, 3]);
  const dense = T.chooseLayout(ring, grid, { method: 'dense' });
  eq(new Set(dense).size, 4);
  eq(T.route(ring, grid, { initialLayout: dense, method: 'sabre' }).swaps, 0, 'a 4-ring fits a plaquette of the grid');
  ok(T.route(ring, grid, { initialLayout: [0, 1, 2, 3], method: 'basic' }).swaps > 0, 'the trivial layout needs swaps');
  // star-shaped interaction on a heavy-hex device: hub must sit on a degree-3 qubit
  const star = new Circuit(4).add('cx', [0, 1]).add('cx', [0, 2]).add('cx', [0, 3]).add('cx', [0, 1]);
  const hh = D.getDevice('heavy-hex-23');
  const lay = T.chooseLayout(star, hh, { method: 'sabre', seed: 2, trials: 6 });
  eq(T.route(star, hh, { initialLayout: lay }).swaps, 0);
  eq(D.targetGraph(hh).degree[lay[0]], 3);
  deepEq(T.chooseLayout(star, hh, { method: 'sabre', seed: 2, trials: 6 }), lay, 'deterministic for a seed');
  throws(() => T.route(star, hh, { initialLayout: [0, 0, 1, 2] }), /twice/);
  throws(() => T.route(star, hh, { initialLayout: [0, 1, 2, 99] }), /outside the target/);
  throws(() => T.chooseLayout(star, hh, { method: 'magic' }), /Unknown layout method/);
});
test('disconnected and too-small targets are refused with typed errors', () => {
  const code = (fn) => { try { fn(); } catch (e) { return e.code; } return 'no error'; };
  eq(code(() => T.transpile(new Circuit(6).add('h', 0), { target: 'line-5' })), 'CIRCUIT_TOO_WIDE');
  eq(code(() => T.route(new Circuit(6).add('h', 0), D.getDevice('line-5'))), 'CIRCUIT_TOO_WIDE');
  const split = D.makeTarget({ edges: [[0, 1], [2, 3]], qubits: 4, basis: 'ibm-cx' });
  eq(code(() => T.transpile(new Circuit(4).add('cx', [0, 3]), { target: split })), 'DISCONNECTED_TARGET');
  eq(code(() => T.route(new Circuit(4).add('cx', [0, 3]), split, { method: 'basic' })), 'DISCONNECTED_TARGET');
  // a circuit that fits inside one component is fine
  ok(T.transpile(new Circuit(2).add('cx', [0, 1]), { target: split }).verification.equal);
  eq(code(() => T.transpile(new Circuit(2).add('h', 0), { optimizationLevel: 7 })), 'BAD_OPTION');
  eq(code(() => T.transpile(new Circuit(2).add('h', 0), { target: 'no-such-device' })), 'BAD_OPTION');
  eq(code(() => T.transpile(new Circuit(2).add('h', 0), { passes: ['no-such-pass'] })), 'BAD_OPTION');
  eq(code(() => T.transpile(new Circuit(2).add('h', 0), { target: 'line-5', initialLayout: [1, 1] })), 'BAD_LAYOUT');
  throws(() => T.transpile(new Circuit(2).add('rx', 0, ['theta'])), /Unbound/);
});

// ─────────────────────────────────────────────────────────────────────────────
suite('transpile: random circuits on line / ring / grid / heavy-hex');
const SWEEP_TARGETS = [
  D.getDevice('line-5'),
  D.getDevice('line-5-directed'),
  D.makeTarget({ id: 'ring-6-cz', topology: 'ring', qubits: 6, basis: 'ibm-cz' }),
  D.getDevice('grid-9'),
  D.makeTarget({ id: 'grid-6-google', topology: { kind: 'grid', rows: 2, cols: 3 }, basis: 'google-like' }),
  D.getDevice('heavy-hex-23'),
  D.getDevice('heavy-hex-127'),
  D.makeTarget({ id: 'ring-5-ion', topology: 'ring', qubits: 5, basis: 'ion-trap' }),
  D.makeTarget({ id: 'line-6-atom', topology: 'line', qubits: 6, basis: 'neutral-atom' }),
  D.makeTarget({ id: 'star-5-u', topology: 'star', qubits: 5, basis: 'universal' }),
  D.makeTarget({ id: 'line-4-iswap', topology: 'line', qubits: 4, basis: ['rz', 'rx', 'iswap'] }),
];
for (const target of SWEEP_TARGETS) {
  test(`${target.id}: basis gates only, coupled pairs only, equivalent under the layouts, 2q count never above level 0`, () => {
    const width = Math.min(target.qubits, 4);
    for (let seed = 1; seed <= 4; seed++) {
      const c = randomCircuit(seed % 2 ? width : Math.max(2, width - 1), 22, 1000 * target.qubits + seed, { measure: seed === 4 });
      let level0 = null;
      for (let level = 0; level <= 3; level++) {
        const tag = `${target.id} seed ${seed} level ${level}`;
        // exact-unitary mode
        const exact = T.transpile(c, { target, optimizationLevel: level, seed, assumeZeroInit: false, removeFinalDiagonals: false });
        deepEq(conformanceProblems(exact, target), [], `${tag}: conformance`);
        eq(exact.circuit.qubits, target.qubits, 'physical register');
        ok(checkResult(c, exact, 'unitary'), `${tag}: unitary equivalence`);
        ok(exact.verification.checked && exact.verification.equal, `${tag}: built-in verification`);
        eq(exact.circuit.ops.filter(op => op.gate === 'measure').length, c.ops.filter(op => op.gate === 'measure').length, 'measurements kept');
        if (level === 0) level0 = exact.metrics.after.twoQubit + exact.metrics.after.multiQubit;
        else ok(exact.metrics.after.twoQubit + exact.metrics.after.multiQubit <= level0, `${tag}: ${exact.metrics.after.twoQubit} two-qubit gates > level 0 (${level0})`);
        // default mode (state-aware passes at levels 2–3)
        const dflt = T.transpile(c, { target, optimizationLevel: level, seed });
        deepEq(conformanceProblems(dflt, target), [], `${tag}: conformance (default)`);
        const zero = dflt.warnings.some(w => /starts in \|0/.test(w)), diag = dflt.warnings.some(w => /Diagonal gates in front/.test(w));
        ok(checkResult(c, dflt, diag ? 'probs' : zero ? 'zero' : 'unitary'), `${tag}: equivalence (default)`);
        ok(dflt.verification.checked && dflt.verification.equal, `${tag}: built-in verification (default)`);
        ok(dflt.metrics.after.twoQubit + dflt.metrics.after.multiQubit <= level0, `${tag}: default not above level 0`);
        // measurements land on the qubit that holds the logical qubit at the end
        for (const op of dflt.circuit.ops) if (op.gate === 'measure') eq(op.qubits[0], dflt.layout.final[op.clbits[0]], `${tag}: measure follows its qubit`);
      }
    }
  });
}
test('transpile is deterministic for a seed', () => {
  const c = randomCircuit(5, 40, 77);
  const a = T.transpile(c, { target: 'heavy-hex-23', optimizationLevel: 3, seed: 5 });
  const b = T.transpile(c, { target: 'heavy-hex-23', optimizationLevel: 3, seed: 5 });
  deepEq(a.circuit.ops, b.circuit.ops); deepEq(a.layout, b.layout);
});
test('structured circuits: optimisation levels help, provenance is complete', () => {
  const c = qft(5);
  const results = [0, 1, 2, 3].map(level => T.transpile(c, { target: 'heavy-hex-127', optimizationLevel: level, assumeZeroInit: false }));
  for (const r of results) {
    ok(r.verification.checked && r.verification.equal && r.verification.method.startsWith('unitary'));
    ok(checkResult(c, r));
    deepEq(conformanceProblems(r, D.getDevice('heavy-hex-127')), []);
    ok(r.passes.length >= 6);
    for (const p of r.passes) {
      ok(T.PASSES.some(x => x.id === p.id && x.stage === p.stage && x.name === p.name), `pass ${p.id} is in the registry`);
      ok(p.ms >= 0 && Number.isInteger(p.before.size) && Number.isInteger(p.after.twoQubit) && typeof p.note === 'string');
    }
    for (const stage of ['init', 'layout', 'routing', 'translation', 'scheduling']) ok(r.passes.some(p => p.stage === stage), `stage ${stage} recorded`);
    eq(r.metrics.before.size, 17); eq(r.metrics.before.twoQubit, 12);
    ok(r.metrics.estimatedFidelity > 0 && r.metrics.estimatedFidelity < 1 && r.metrics.estimatedDurationNs > 0);
    eq(r.layout.initial.length, 5); eq(r.layout.wirePermutation.length, 127);
    ok(r.usedQubits.length >= 5 && r.usedQubits.length <= 12);
    eq(r.target.id, 'heavy-hex-127');
  }
  ok(results[1].metrics.after.twoQubit < results[0].metrics.after.twoQubit, 'level 1 beats level 0 on 2q gates');
  ok(results[3].metrics.after.twoQubit <= results[1].metrics.after.twoQubit);
  ok(results[3].metrics.after.size < results[0].metrics.after.size / 2, 'level 3 at least halves the gate count');
  ok(results[3].metrics.estimatedFidelity > results[0].metrics.estimatedFidelity);
  ok(results[0].passes.every(p => p.stage !== 'optimization'), 'level 0 runs no optimisation pass');
  // state-aware default at level 3: QFT|0…0⟩ is a product state
  const z = T.transpile(c, { target: 'heavy-hex-127', optimizationLevel: 3 });
  ok(z.verification.equal && /zero-state/.test(z.verification.method) && z.warnings.some(w => /starts in \|0/.test(w)));
  ok(checkResult(c, z, 'zero'));
  ok(z.metrics.after.twoQubit < results[3].metrics.after.twoQubit);
});
test('user layout and methods are honoured', () => {
  const c = new Circuit(3).add('h', 0).add('cx', [0, 1]).add('cx', [0, 2]).add('cx', [1, 2]);
  const r = T.transpile(c, { target: 'grid-9', initialLayout: [4, 1, 3], optimizationLevel: 1 });
  deepEq(r.layout.initial, [4, 1, 3]);
  ok(checkResult(c, r) && r.verification.equal);
  for (const layoutMethod of ['trivial', 'dense', 'sabre']) for (const routingMethod of ['basic', 'sabre']) {
    const x = T.transpile(c, { target: 'heavy-hex-23', layoutMethod, routingMethod, optimizationLevel: 2, assumeZeroInit: false });
    ok(x.passes.some(p => p.id === `layout-${layoutMethod}`) && x.passes.some(p => p.id === `route-${routingMethod}`), `${layoutMethod}/${routingMethod} recorded`);
    ok(checkResult(c, x) && x.verification.equal, `${layoutMethod}/${routingMethod}`);
  }
});
test('native CCZ stays a three-qubit gate on a connected path', () => {
  const c = new Circuit(4).add('h', 3).add('ccx', [0, 3, 1]).add('ccz', [2, 0, 3]).add('cx', [1, 2]);
  const target = D.makeTarget({ id: 'atoms-2x3', topology: { kind: 'grid', rows: 2, cols: 3 }, basis: 'neutral-atom' });
  for (let level = 0; level <= 3; level++) {
    const r = T.transpile(c, { target, optimizationLevel: level, assumeZeroInit: false });
    eq(r.circuit.ops.filter(op => op.gate === 'ccz').length, 2, 'both Toffoli-class gates use the native CCZ');
    deepEq(conformanceProblems(r, target), []);
    ok(checkResult(c, r) && r.verification.equal, `level ${level}`);
  }
});
test('dynamic circuits: routing keeps measurements and feed-forward on the right qubits', () => {
  // teleport ry(1.1)|0⟩ from q0 to q2 with q0 and q2 at opposite ends, undo it on q2 and measure: always 0
  const c = new Circuit(3, 3);
  c.add('ry', 0, [1.1]).add('rz', 0, [0.4]);
  c.add('h', 1).add('cx', [1, 2]).add('cx', [0, 2]).add('cx', [0, 2]);        // the double CX forces q0–q2 routing
  c.add('cx', [0, 1]).add('h', 0).measure(0, 0).measure(1, 1);
  c.add('x', 2, [], { cond: { bits: [1], value: 1 } }).add('z', 2, [], { cond: { bits: [0], value: 1 } });
  c.add('rz', 2, [-0.4]).add('ry', 2, [-1.1]).measure(2, 2);
  const reference = SV.run(c, { shots: 300, seed: 4 }).counts;
  ok(Object.keys(reference).every(k => k[0] === '0'), 'reference: clbit 2 is always 0');
  for (const target of ['line-5', 'heavy-hex-23', 'line-5-directed']) for (let level = 0; level <= 3; level++) {
    const r = T.transpile(c, { target, optimizationLevel: level, initialLayout: target === 'line-5' ? [0, 2, 4] : undefined });
    eq(r.verification.checked, false); ok(/feed-forward/.test(r.verification.reason));
    deepEq(conformanceProblems(r, D.getDevice(target)), []);
    const conds = r.circuit.ops.filter(op => op.cond);
    ok(conds.length >= 2 && conds.every(op => op.qubits.length === 1), 'conditions stay on single-qubit gates');
    const compact = T.compactCircuit(r.circuit);
    const counts = SV.run(compact.circuit, { shots: 300, seed: 9 }).counts;
    ok(Object.keys(counts).every(k => k[0] === '0'), `${target} level ${level}: teleportation still works (${JSON.stringify(counts)})`);
    ok(Object.keys(counts).length >= 3, 'the Bell measurement outcomes are still random');
  }
});

// ─────────────────────────────────────────────────────────────────────────────
suite('verification, scheduling, metrics');
test('verifyEquivalence catches wrong circuits and wrong layouts', () => {
  const c = randomCircuit(4, 25, 4242);
  const r = T.transpile(c, { target: 'line-5', optimizationLevel: 1 });
  ok(T.verifyEquivalence(c, r.circuit, r.layout).equal);
  const tampered = JSON.parse(JSON.stringify(r.circuit));
  const idx = tampered.ops.findIndex(op => op.gate === 'rz');
  tampered.ops[idx].params[0] += 0.01;
  const v = T.verifyEquivalence(c, tampered, r.layout);
  ok(v.checked && !v.equal && v.fidelity < 1, 'a 0.01 rad error is detected');
  const dropped = JSON.parse(JSON.stringify(r.circuit));
  dropped.ops.splice(dropped.ops.findIndex(op => op.gate === 'cx'), 1);
  ok(!T.verifyEquivalence(c, dropped, r.layout).equal);
  if (r.metrics.swapsInserted > 0) {
    const wrong = { initial: r.layout.initial, final: r.layout.initial, wirePermutation: r.layout.wirePermutation.map((_, i) => i) };
    ok(!T.verifyEquivalence(c, r.circuit, wrong).equal, 'ignoring the final permutation is detected');
  }
  // state-based branch (11–20 used qubits) and the honest "not checked" branch
  const wide = new Circuit(12);
  for (let q = 0; q < 12; q++) wide.add('ry', q, [0.1 * (q + 1)]);
  for (let q = 0; q < 11; q++) wide.add('cx', [q, (q * 5 + 3) % 12 === q ? (q + 1) % 12 : (q * 5 + 3) % 12]);
  const rw = T.transpile(wide, { target: 'line-20', optimizationLevel: 1 });
  ok(rw.verification.checked && rw.verification.equal && /random-product-states/.test(rw.verification.method), rw.verification.method);
  ok(checkResult(wide, rw));
  const bad = JSON.parse(JSON.stringify(rw.circuit));
  bad.ops.splice(bad.ops.findIndex(op => op.gate === 'cz'), 1);
  ok(!T.verifyEquivalence(wide, bad, rw.layout).equal);
  const ghz = new Circuit(22).add('h', 0);
  for (let q = 1; q < 22; q++) ghz.add('cx', [q - 1, q]);
  const rg = T.transpile(ghz, { target: 'ion-32', optimizationLevel: 1 });
  eq(rg.verification.checked, false); ok(/22 physical qubits/.test(rg.verification.reason));
  eq(T.transpile(c, { target: 'line-5', verify: false }).verification.checked, false);
});
test('ASAP schedule and fidelity estimate match hand calculations', () => {
  const target = D.makeTarget({ topology: 'line', qubits: 3, basis: 'ibm-cx', durations: { oneQubit: 50, twoQubit: 300, measure: 1000, virtualZ: 0 }, errors: { oneQubit: 0.001, twoQubit: 0.01, readout: 0.02 } });
  const c = new Circuit(3, 2).add('sx', 0).add('rz', 0, [0.3]).add('cx', [0, 1]).add('x', 2).add('cx', [1, 2]).measure(1, 0).measure(2, 1);
  const s = T.schedule(c, target).meta.schedule;
  deepEq(s.start, [0, 50, 50, 0, 350, 650, 650]);
  deepEq(s.duration, [50, 0, 300, 50, 300, 1000, 1000]);
  eq(s.total, 1650); eq(s.unit, 'ns');
  const f = T.estimateFidelity(c, target);
  close(f.fidelity, 0.999 ** 2 * 0.99 ** 2 * 0.98 ** 2, 1e-12);
  eq(f.twoQubitGates, 2); eq(f.measurements, 2); ok(f.estimate === true);
  const r = T.transpile(c, { target, optimizationLevel: 0 });
  eq(r.metrics.estimatedDurationNs, 1650);
  close(r.metrics.estimatedFidelity, f.fidelity, 1e-12);
});
test('dynamical decoupling fills idle windows with X–X and keeps the unitary', () => {
  const target = D.makeTarget({ topology: 'line', qubits: 3, basis: 'ibm-cx', durations: { oneQubit: 50, twoQubit: 300 } });
  const c = new Circuit(3).add('sx', 0).add('sx', 1).add('cx', [1, 2]).add('cx', [1, 2]).add('cx', [1, 2]).add('cx', [0, 1]);
  const dd = T.insertDynamicalDecoupling(c, target);
  eq(dd.meta.dynamicalDecoupling.windows, 1); eq(dd.ops.filter(op => op.gate === 'x').length, 2);
  const delays = dd.ops.filter(op => op.gate === 'delay').map(op => op.params[0]);
  deepEq(delays, [200, 400, 200], 'window of 900 ns minus two 50 ns pulses, split 1:2:1');
  eq(dd.meta.schedule.total, T.schedule(c, target).meta.schedule.total, 'no extra time');
  ok(sameUnitary(c, dd));
  ok(T.PASSES.find(p => p.id === 'dynamical-decoupling').noisyOnly === true);
  const r = T.transpile(c, { target, optimizationLevel: 1, dynamicalDecoupling: true });
  ok(r.verification.equal && r.passes.some(p => p.id === 'dynamical-decoupling'));
  eq(T.insertDynamicalDecoupling(new Circuit(3).add('cx', [0, 1]).add('cx', [1, 2]), target).ops.length, 2, 'no window → nothing inserted');
});
test('countMetrics, layoutToString, conformanceIssues, compactCircuit', () => {
  const c = new Circuit(3, 1).add('h', 0).add('t', 0).add('cx', [0, 1]).add('ccx', [0, 1, 2]).add('swap', [1, 2]).measure(2, 0);
  const m = T.countMetrics(c);
  eq(m.size, 5); eq(m.oneQubit, 2); eq(m.twoQubit, 2); eq(m.multiQubit, 1); eq(m.swaps, 1); eq(m.tCount, 1); eq(m.measurements, 1); eq(m.activeQubits, 3);
  eq(T.layoutToString({ initial: [3, 1], final: [1, 3] }), 'q0→3 q1→1 | final q0→1 q1→3');
  eq(T.layoutToString([2, 0]), 'q0→2 q1→0');
  const target = D.getDevice('line-5-directed');
  const issues = T.conformanceIssues(new Circuit(5).add('h', 0).add('ecr', [1, 0]).add('ecr', [0, 2]).add('ecr', [0, 1]).add('rz', 3, [1]), target);
  eq(issues.length, 3);
  ok(/not a basis gate/.test(issues[0]) && /against the coupler direction/.test(issues[1]) && /not on a coupled pair/.test(issues[2]));
  const k = T.compactCircuit(new Circuit(9).add('h', 7).add('cx', [7, 2]));
  deepEq(k.qubits, [2, 7]); eq(k.circuit.qubits, 2); deepEq(k.circuit.ops[1].qubits, [1, 0]);
});
test('explicit pass lists run exactly what is asked and warn about what is missing', () => {
  const c = new Circuit(3).add('h', 0).add('ccx', [0, 1, 2]).add('cx', [0, 2]);
  const full = T.transpile(c, { target: 'line-5', passes: ['unroll-custom', 'decompose-multi-controlled', 'layout-dense', 'route-sabre', 'translate-2q', 'fix-direction', { id: 'fuse-1q' }, 'optimize-loop', 'schedule-asap'] });
  deepEq(full.passes.map(p => p.id), ['unroll-custom', 'decompose-multi-controlled', 'layout-dense', 'route-sabre', 'translate-2q', 'fix-direction', 'fuse-1q', 'optimize-loop', 'schedule-asap']);
  eq(full.warnings.length, 0);
  ok(full.verification.equal && checkResult(c, full));
  deepEq(conformanceProblems(full, D.getDevice('line-5')), []);
  const partial = T.transpile(c, { target: 'line-5', passes: ['decompose-multi-controlled', 'cancel-inverses'] });
  ok(partial.warnings.some(w => /no routing pass/.test(w)) && partial.warnings.some(w => /cannot run as is/.test(w)));
  ok(partial.verification.equal, 'still the same circuit');
  eq(partial.circuit.qubits, 5);
  eq(new Set(T.PASSES.map(p => p.id)).size, T.PASSES.length);
  for (const p of T.PASSES) ok(p.id && p.name && p.description && ['init', 'layout', 'routing', 'translation', 'optimization', 'scheduling'].includes(p.stage) && typeof p.run === 'function');
});
test('custom gates, symbolic parameters and keepMeasurements', () => {
  const c = new Circuit(3, 3);
  c.gates.ent = { qubits: 2, params: ['a'], ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: ['a/2'] }] };
  c.add('ent', [2, 0], ['theta']).add('ent', [0, 1], [0.4]).measureAll();
  const bound = c.bind({ theta: 1.3 });
  const r = T.transpile(c, { target: 'line-5', params: { theta: 1.3 }, optimizationLevel: 2, removeFinalDiagonals: false });
  ok(r.verification.equal && checkResult(bound, r));
  eq(r.circuit.ops.filter(op => op.gate === 'measure').length, 3);
  const stripped = T.transpile(c, { target: 'line-5', params: { theta: 1.3 }, keepMeasurements: false });
  eq(stripped.circuit.ops.filter(op => op.gate === 'measure').length, 0);
  // the result is plain JSON that round-trips through Circuit
  const again = Circuit.from(JSON.parse(JSON.stringify(r.circuit)));
  again.validate();
  eq(again.qubits, 5);
});

done();
