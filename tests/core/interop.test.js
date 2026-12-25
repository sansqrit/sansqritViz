import { suite, test, ok, eq, deepEq, close, throws, done } from '../harness.js';
import { Circuit, range } from '../../src/core/circuit.js';
import { GATES, opMatrix } from '../../src/core/gates.js';
import * as L from '../../src/core/linalg.js';
import * as SV from '../../src/core/statevector.js';
import { evalParam } from '../../src/core/expr.js';
import {
  toQasm2, toQasm3, fromQasm, lintQasm, QasmError, ExportError, RULES, lowerOps, synthesizeUnitary, fmtNumber, bindParams,
} from '../../src/core/qasm.js';
import { EXPORT_FORMATS, exportCircuit, importCircuit, detectFormat, loweredFor, quirkUrl, ImportError } from '../../src/core/exporters.js';
import { asciiDiagram, layoutCircuit, svgCircuit } from '../../src/core/draw.js';

const PI = Math.PI;
const P = (g) => g.params.map((_, i) => 0.37 + 0.41 * i);
const circ = (n, ops, extra = {}) => { const c = new Circuit(n, extra.clbits || 0); c.ops = ops; if (extra.gates) c.gates = extra.gates; return c; };
/** exact comparison a == e^{i·phase}·b */
const sameWithPhase = (a, b, phase, tol = 1e-8) => L.frobeniusDistance(a, L.scale(b, Math.cos(phase), Math.sin(phase))) < tol * L.dim(a);
const sameUpToPhase = (a, b) => L.equalUpToPhase(a, b, 1e-7).equal;
function randomUnitary(k, seed) {
  const r = L.rng(seed), c = new Circuit(k);
  for (let layer = 0; layer < 4; layer++) {
    for (let q = 0; q < k; q++) c.add('u', q, [r() * 3, r() * 6 - 3, r() * 6 - 3]);
    for (let q = 0; q + 1 < k; q++) c.add('cx', [q, q + 1]);
    if (k > 1) c.add('rzx', [k - 1, 0], [r() * 3]);
  }
  c.phase = r() * 3;
  return Array.from(SV.unitary(c));
}
const UNITARY_IDS = Object.values(GATES).filter((g) => g.kind === 'unitary' && !g.variadic).map((g) => g.id);
/** one op per library gate (and variadic / matrix gates) on n ≥ 5 qubits, with scrambled qubit order */
function corpusOps(n) {
  const ops = [];
  UNITARY_IDS.forEach((id, k) => {
    const g = GATES[id];
    let qubits = range(g.nq).map((j) => (k + 2 * j) % n);
    if (new Set(qubits).size !== qubits.length) qubits = range(g.nq).map((j) => (k + j) % n);
    if (k % 2) qubits.reverse();
    const op = { gate: id, qubits };
    if (g.params.length) op.params = P(g);
    ops.push(op);
  });
  ops.push({ gate: 'mcx', qubits: [3, 0, 4, 1] }, { gate: 'mcz', qubits: [2, 4, 0, 3] }, { gate: 'mcp', qubits: [1, 2, 4, 0], params: [0.83] });
  ops.push({ gate: 'unitary', qubits: [3], matrix: randomUnitary(1, 5), label: 'u1q' }, { gate: 'unitary', qubits: [4, 1], matrix: randomUnitary(2, 6) });
  ops.push({ gate: 'h', qubits: [2], controls: [0] }, { gate: 'ry', qubits: [1], params: [0.61], controls: [4, 2] }, { gate: 'swap', qubits: [0, 3], controls: [1] });
  return ops;
}
const MINIMAL = { name: 'minimal', has: (o) => ['h', 's', 'sdg', 't', 'tdg', 'x', 'y', 'z', 'rx', 'ry', 'rz', 'cx'].includes(o.gate) };

suite('decomposition rules (every rule checked against opMatrix, including the phase)');
test('fixed-arity rules reproduce the gate exactly', () => {
  for (const id of Object.keys(RULES)) {
    const g = GATES[id];
    if (g.variadic) continue;
    const qubits = range(g.nq), params = P(g);
    const r = RULES[id](qubits, params);
    const u = SV.unitary(circ(g.nq, r.ops.map(({ free, ...o }) => o)));
    ok(sameWithPhase(opMatrix({ gate: id, qubits, params }), u, r.phase || 0), `rule ${id} is wrong`);
  }
});
test('variadic rules (mcx, mcz, mcp) for 1..5 controls', () => {
  for (const id of ['mcx', 'mcz', 'mcp']) for (let nq = 2; nq <= 6; nq++) {
    const params = id === 'mcp' ? [0.77] : [];
    const low = lowerOps([{ gate: id, qubits: range(nq), params }], MINIMAL);
    ok(sameWithPhase(opMatrix({ gate: id, qubits: range(nq), params }), SV.unitary(circ(nq, low.ops)), low.phase), `${id} with ${nq - 1} controls`);
  }
});
test('every gate lowers to {1q, cx} exactly, also with 1 and 2 extra controls', () => {
  for (const id of UNITARY_IDS) {
    const g = GATES[id];
    for (let extra = 0; extra <= 2; extra++) {
      const n = g.nq + extra;
      const op = { gate: id, qubits: range(g.nq), params: P(g) };
      if (extra) op.controls = range(extra).map((j) => g.nq + j);
      const low = lowerOps([op], MINIMAL);
      ok(low.ops.every((o) => MINIMAL.has(o) && !o.controls), `${id}: non-native op left`);
      ok(sameWithPhase(SV.unitary(circ(n, [op])), SV.unitary(circ(n, low.ops)), low.phase), `${id} with ${extra} extra control(s)`);
    }
  }
});
test('symbolic parameters survive lowering', () => {
  for (const id of UNITARY_IDS.filter((x) => GATES[x].params.length)) {
    const g = GATES[id];
    const names = g.params.map((_, i) => `a${i}`), vals = {};
    names.forEach((nm, i) => { vals[nm] = 0.29 + 0.5 * i; });
    const op = { gate: id, qubits: range(g.nq), params: names, controls: [g.nq] };
    const low = lowerOps([op], MINIMAL);
    const a = SV.unitary(circ(g.nq + 1, [op]), vals), b = SV.unitary(circ(g.nq + 1, low.ops), vals);
    ok(sameWithPhase(a, b, evalParam(low.phase, vals)), `${id} symbolic`);
  }
});
test('exact synthesis of explicit unitaries (1–3 qubits, plain and controlled)', () => {
  for (const k of [1, 2, 3]) {
    const m = randomUnitary(k, 40 + k);
    const ops = synthesizeUnitary(m, range(k)).map(({ free, ...o }) => o);
    ok(L.frobeniusDistance(SV.unitary(circ(k, ops)), Float64Array.from(m)) < 1e-8, `synthesis k=${k}`);
    for (const controls of [[], [k]]) {
      const op = { gate: 'unitary', qubits: range(k).reverse(), matrix: m, ...(controls.length ? { controls } : {}) };
      const low = lowerOps([op], MINIMAL);
      ok(sameWithPhase(SV.unitary(circ(k + 1, [op])), SV.unitary(circ(k + 1, low.ops)), low.phase), `lower unitary k=${k} ctrl=${controls.length}`);
    }
  }
  throws(() => synthesizeUnitary(randomUnitary(5, 1), range(5)), /up to 4 qubits/);
});

suite('OpenQASM export / import round trips');
const corpus = circ(5, corpusOps(5));
test('QASM 2 round trip preserves the unitary of a circuit with every gate', () => {
  const text = toQasm2(corpus);
  ok(text.startsWith('OPENQASM 2.0;\ninclude "qelib1.inc";'));
  for (const name of ['gate ecr', 'gate iswap', 'gate dcx', 'gate rzx', 'gate ryy', 'gate r(', 'gate csdg', 'gate ccz', 'c3x ']) ok(text.includes(name), `missing ${name}`);
  const back = fromQasm(text);
  ok(sameUpToPhase(SV.unitary(back), SV.unitary(corpus)), 'unitary changed');
  const kinds = back.ops.map((o) => o.gate);
  for (const id of ['ecr', 'iswap', 'dcx', 'rzx', 'r', 'csdg', 'ccz', 'mcx', 'mcz', 'mcp', 'iswapdg', 'sxdg', 'cu', 'cswap']) ok(kinds.includes(id), `${id} not recognised on re-import`);
});
test('QASM 2 legacy mode uses only the original qelib1 and still round-trips', () => {
  const text = toQasm2(corpus, { legacy: true });
  ok(text.includes('gate swap') && text.includes('gate sx ') && text.includes('gate c3x'));
  ok(sameUpToPhase(SV.unitary(fromQasm(text)), SV.unitary(corpus)));
});
test('QASM 3 round trip preserves the unitary; ctrl @ is used for extra controls', () => {
  const text = toQasm3(corpus);
  ok(text.startsWith('OPENQASM 3.0;\ninclude "stdgates.inc";'));
  ok(text.includes('qubit[5] q;') && text.includes('ctrl(2) @ ry(0.61)') && text.includes('cu(') && /cu\([^)]*, 0\)/.test(text));
  ok(sameUpToPhase(SV.unitary(fromQasm(text)), SV.unitary(corpus)));
});
test('mcx with more than 4 controls becomes hierarchical gate definitions', () => {
  const c = circ(7, [{ gate: 'h', qubits: [0] }, { gate: 'mcx', qubits: [0, 1, 2, 3, 4, 5, 6] }, { gate: 'mcx', qubits: [6, 5, 4, 3, 2, 0] }]);
  const text = toQasm2(c);
  ok(text.includes('gate c6x') && text.includes('gate c5x') && text.includes('gate c5p('));
  const back = fromQasm(text);
  deepEq(back.ops.map((o) => o.gate), ['h', 'mcx', 'mcx']);
  ok(sameUpToPhase(SV.unitary(back), SV.unitary(c)));
  ok(sameUpToPhase(SV.unitary(fromQasm(text, { inline: true })), SV.unitary(c)));
});
test('custom gates keep their hierarchy and parameters', () => {
  const c = new Circuit(3);
  c.gates.ent = { qubits: 2, params: ['a'], ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: ['a/2'] }, { gate: 'ecr', qubits: [1, 0] }] };
  c.gates.twice = { qubits: 3, params: ['b'], ops: [{ gate: 'ent', qubits: [2, 0], params: ['b'] }, { gate: 'ent', qubits: [0, 1], params: ['2*b+pi'] }, { gate: 'u', qubits: [1], params: ['b', 0.2, '-b'] }] };
  c.add('twice', [2, 0, 1], [0.4]).add('ent', [1, 2], ['pi/3']);
  for (const [text, v] of [[toQasm2(c), 2], [toQasm3(c), 3]]) {
    ok(/gate ent\(a\) /.test(text) && /gate twice\(b\) /.test(text), `v${v}: definitions missing`);
    const back = fromQasm(text);
    deepEq(Object.keys(back.gates).sort(), ['ent', 'twice']);
    deepEq(back.ops.map((o) => o.gate), ['twice', 'ent']);
    eq(back.gates.twice.ops[0].gate, 'ent');
    ok(sameUpToPhase(SV.unitary(back), SV.unitary(c)), `v${v}: unitary changed`);
    eq(fromQasm(text, { inline: true }).ops.some((o) => o.gate === 'twice'), false);
  }
  // a controlled custom call: ctrl @ in QASM 3, exact inline decomposition in QASM 2
  const d = Circuit.from(c);
  d.qubits = 4;
  d.ops.push({ gate: 'ent', qubits: [0, 2], params: [0.9], controls: [3] });
  ok(toQasm3(d).includes('ctrl @ ent(0.9) q[3], q[0], q[2];'));
  for (const text of [toQasm2(d), toQasm3(d)]) ok(sameUpToPhase(SV.unitary(fromQasm(text)), SV.unitary(d)), 'controlled custom gate');
});
test('free parameters: input float in QASM 3, typed error in QASM 2, expressions keep pi', () => {
  const c = new Circuit(2).add('rx', 0, ['2*theta']).add('crz', [0, 1], ['phi + pi/2']).add('p', 1, [3 * PI / 4]).add('rzz', [0, 1], ['theta*phi']);
  const t3 = toQasm3(c);
  ok(t3.includes('input float theta;') && t3.includes('input float phi;') && t3.includes('rx(2*theta)') && t3.includes('p(3*pi/4)') && t3.includes('phi + pi/2'));
  const back = fromQasm(t3);
  deepEq(Circuit.from(back).parameters(), ['phi', 'theta']);
  const vals = { theta: 0.7, phi: -1.3 };
  ok(sameUpToPhase(SV.unitary(back, vals), SV.unitary(c, vals)));
  throws(() => toQasm2(c), /no free parameters.*theta/);
  ok(sameUpToPhase(SV.unitary(fromQasm(toQasm2(c, { params: vals }))), SV.unitary(c, vals)));
  ok(toQasm2(new Circuit(1).add('rz', 0, ['pi/2']).add('rx', 0, [1e-7])).includes('rz(pi/2)'));
  eq(fmtNumber(1e-7, { sciDecimal: true }), '1.0e-7');
});
test('measurements, reset, barrier and conditionals keep their structure', () => {
  const c = new Circuit(3, 3);
  c.add('h', 0).add('cx', [0, 1]).measure(0, 0).measure(1, 2).add('barrier', [0, 1, 2]).reset(0);
  c.add('x', 2, [], { cond: { bits: [0], value: 1 } }).add('ecr', [0, 2], [], { cond: { bits: [2], value: 0 } }).measure(2, 1);
  const t3 = toQasm3(c);
  ok(t3.includes('c[0] = measure q[0];') && t3.includes('if (c[0] == 1) {') && t3.includes('if (c[2] == 0) {') && t3.includes('reset q[0];'));
  const b3 = fromQasm(t3);
  deepEq(b3.ops.map((o) => [o.gate, o.qubits, o.clbits || null, o.cond || null]), c.toJSON().ops.map((o) => [o.gate, o.qubits, o.clbits || null, o.cond || null]));
  throws(() => toQasm2(c), /whole classical register/);
  const t2 = toQasm2(c, { bitRegisters: true });
  ok(t2.includes('creg c2[1];') && t2.includes('if(c0==1) x q[2];') && t2.includes('if(c2==0) ecr q[0], q[2];') && t2.includes('measure q[1] -> c2[0];'));
  const b2 = fromQasm(t2);
  deepEq(b2.ops.map((o) => [o.gate, o.qubits, o.clbits || null, o.cond || null]), c.toJSON().ops.map((o) => [o.gate, o.qubits, o.clbits || null, o.cond || null]));
  deepEq(SV.run(b2, { shots: 300, seed: 4 }).counts, SV.run(c, { shots: 300, seed: 4 }).counts);
  deepEq(SV.run(b3, { shots: 300, seed: 4 }).counts, SV.run(c, { shots: 300, seed: 4 }).counts);
  // whole-register condition is native QASM 2
  const w = new Circuit(2, 2).add('h', 0).measure(0, 0).measure(1, 1).add('z', 1, [], { cond: { bits: [0, 1], value: 1 } });
  ok(toQasm2(w).includes('if(c==1) z q[1];'));
  deepEq(fromQasm(toQasm2(w)).ops[3].cond, { bits: [0, 1], value: 1 });
  deepEq(fromQasm(toQasm3(w)).ops[3].cond, { bits: [0, 1], value: 1 });
  throws(() => toQasm2(new Circuit(1, 3).measure(0, 0).add('x', 0, [], { cond: { bits: [0, 2], value: 1 } }), { bitRegisters: true }), /single-bit/);
});
test('registers from meta survive a round trip', () => {
  const src = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg a[2];\nqreg b[1];\ncreg m[2];\ncreg f[1];\nh a;\ncx a[1],b[0];\nmeasure a -> m;\nif(f==1) x b[0];\n';
  const c = fromQasm(src);
  deepEq(c.meta.registers.qubits, [{ name: 'a', start: 0, size: 2 }, { name: 'b', start: 2, size: 1 }]);
  const out = toQasm2(c);
  ok(out.includes('qreg a[2];') && out.includes('creg f[1];') && out.includes('if(f==1) x b[0];') && out.includes('measure a[1] -> m[1];'));
  ok(toQasm3(c, { registers: false }).includes('qubit[3] q;'));
});

suite('OpenQASM import');
test('Qiskit-style QASM 2 (u3, cu1, cu3, multi-register, broadcast, barrier q)', () => {
  const src = `OPENQASM 2.0;
include "qelib1.inc";
// a comment
qreg q[3];
qreg anc[1];
creg c[3];
creg flag[1];
u3(pi/2,0,pi) q[0];
u2(0,pi) q[1];
u1(pi/4) q[2];
cu1(pi/2) q[0],q[1];
cu3(0.1,0.2,0.3) q[1],q[2];
cu(0.1,0.2,0.3,0.4) q[0],anc[0];
barrier q;
h q;
cx q,anc[0]; /* broadcast */
ccx q[0],q[1],q[2];
c3x q[0],q[1],q[2],anc[0];
id q[0];
measure q -> c;
measure anc[0] -> flag[0];
if(flag==1) x q[0];
`;
  const c = fromQasm(src);
  eq(c.qubits, 4); eq(c.clbits, 4);
  const ref = new Circuit(4);
  ref.add('u', 0, [PI / 2, 0, PI]).add('u2', 1, [0, PI]).add('p', 2, [PI / 4]).add('cp', [0, 1], [PI / 2]).add('cu', [1, 2], [0.1, 0.2, 0.3]);
  ref.add('p', 0, [0.4]).add('cu', [0, 3], [0.1, 0.2, 0.3]).add('h', 0).add('h', 1).add('h', 2).add('cx', [0, 3]).add('cx', [1, 3]).add('cx', [2, 3]);
  ref.add('ccx', [0, 1, 2]).add('mcx', [0, 1, 2, 3]);
  const unitaryPart = Circuit.from(c);
  unitaryPart.ops = unitaryPart.ops.filter((o) => !o.cond && o.gate !== 'measure');
  ok(L.frobeniusDistance(SV.unitary(unitaryPart), SV.unitary(ref)) < 1e-9, 'unitary differs from the reference');
  deepEq(c.ops.filter((o) => o.gate === 'barrier')[0].qubits, [0, 1, 2]);
  deepEq(c.ops.filter((o) => o.gate === 'measure').map((o) => [o.qubits[0], o.clbits[0]]), [[0, 0], [1, 1], [2, 2], [3, 3]]);
  deepEq(c.ops[c.ops.length - 1], { gate: 'x', qubits: [0], cond: { bits: [3], value: 1 } });
  eq(typeof c.ops[0].params[0], 'number');
});
test('user gate definitions: custom, nested, redefinition of a library gate, rccx', () => {
  const src = `OPENQASM 2.0; include "qelib1.inc";
gate bell a,b { h a; cx a,b; }
gate layer(t) a,b,c { bell a,b; rz(t/2) c; bell b,c; U(t,0,pi) a; CX c,a; }
gate rzx(theta) a,b { h b; cx a,b; rz(theta) b; cx a,b; h b; }
gate ryy(theta) a,b { rx(pi/2) a; rx(pi/2) b; cx a,b; rz(theta) b; cx a,b; rx(-pi/2) a; rx(-pi/2) b; }
gate ecr a,b { x a; }
qreg q[3];
layer(0.8) q[2],q[0],q[1];
rzx(0.3) q[0],q[2];
ryy(0.5) q[1],q[2];
ecr q[0],q[1];
rccx q[0],q[1],q[2];
`;
  const c = fromQasm(src);
  deepEq(c.ops.map((o) => o.gate), ['layer', 'rzx', 'ryy', 'ecr_custom', 'rccx']);
  deepEq(Object.keys(c.gates).sort(), ['bell', 'ecr_custom', 'layer', 'rccx']);
  ok(c.meta.warnings[0].includes('ecr'));
  const ref = new Circuit(3);
  ref.add('h', 2).add('cx', [2, 0]).add('rz', 1, [0.4]).add('h', 0).add('cx', [0, 1]).add('u', 2, [0.8, 0, PI]).add('cx', [1, 2]);
  ref.add('rzx', [0, 2], [0.3]).add('ryy', [1, 2], [0.5]).add('x', 0);
  const noR = Circuit.from(c); noR.ops = noR.ops.slice(0, 4);
  ok(sameUpToPhase(SV.unitary(noR), SV.unitary(ref)));
  // rccx / rc3x are Toffolis up to relative phases: |U| is the permutation matrix
  for (const [name, n, ref2] of [['rccx', 3, 'ccx'], ['rc3x', 4, 'mcx']]) {
    const u = SV.unitary(fromQasm(`OPENQASM 2.0; include "qelib1.inc"; qreg q[${n}]; ${name} ${range(n).map((i) => `q[${i}]`).join(',')};`));
    const want = opMatrix({ gate: ref2, qubits: range(n) });
    for (let i = 0; i < u.length; i += 2) close(Math.hypot(u[i], u[i + 1]), want[i], 1e-9, `${name} magnitude`);
  }
});
test('QASM 3 features: modifiers, gphase, U phase, const, bit assignment, if/else, aliases', () => {
  const src = `OPENQASM 3.0;
include "stdgates.inc";
const float half = pi / 2;
input float t;
gate mine(a) x1, x2 { gphase(a); rx(a) x1; cx x1, x2; }
qubit[4] q;
bit[2] c;
gphase(0.25);
ctrl @ U(0.3, 0.2, 0.1) q[0], q[1];
negctrl @ ry(half) q[1], q[2];
inv @ s q[0];
pow(2) @ t q[3];
pow(0.5) @ x q[2];
inv @ pow(3) @ rz(t) q[1];
ctrl(2) @ mine(0.7) q[0], q[1], q[2], q[3];
inv @ mine(0.4) q[1], q[0];
ctrl @ gphase(0.6) q[2];
cphase(0.2) q[0], q[1];
cnot q[2], q[3];
c[0] = measure q[0];
if (c[0] == 1) { x q[1]; z q[2]; } else { h q[1]; }
if (c[0] == 0 && c[1] == 1) y q[3];
c = measure q[1:1];
`;
  throws(() => fromQasm(src), /slices are not supported/);
  const c = fromQasm(src.replace('c = measure q[1:1];', 'c[1] = measure q[1];'));
  close(c.phase, 0.25);
  deepEq(c.meta.inputs, ['t']);
  const u3 = GATES.u.u([0.3, 0.2, 0.1]);
  const ref = new Circuit(4);
  ref.ops.push({ gate: 'unitary', qubits: [1], matrix: Array.from(L.scale(u3, Math.cos(0.15), Math.sin(0.15))), controls: [0] }); // U = e^{iθ/2}·u3
  ref.add('x', 1).add('cry', [1, 2], [PI / 2]).add('x', 1).add('sdg', 0).add('s', 3).add('sx', 2).add('rz', 1, ['-3*t']);
  // ctrl(2) @ mine(0.7): gphase → cp(0.7) on the controls, rx and cx doubly controlled
  ref.add('cp', [0, 1], [0.7]).add('rx', 2, [0.7], { controls: [0, 1] }).add('mcx', [0, 1, 2, 3]);
  ref.add('cx', [1, 0]).add('rx', 1, [-0.4]).add('p', 2, [0.6]).add('cp', [0, 1], [0.2]).add('cx', [2, 3]);
  const head = Circuit.from(c);
  head.ops = head.ops.filter((o) => !o.cond && o.gate !== 'measure');
  head.phase = 0;
  ok(sameUpToPhase(SV.unitary(head, { t: 0.37 }), SV.unitary(ref, { t: 0.37 })), 'QASM 3 semantics differ from the reference');
  const tail = c.ops.filter((o) => o.cond).map((o) => [o.gate, o.qubits[0], o.cond]);
  deepEq(tail, [['x', 1, { bits: [0], value: 1 }], ['z', 2, { bits: [0], value: 1 }], ['h', 1, { bits: [0], value: 0 }], ['y', 3, { bits: [0, 1], value: 2 }]]);
});
test('errors carry line and column', () => {
  const at = (src, line, col, re) => {
    try { fromQasm(src); } catch (e) {
      ok(e instanceof QasmError, 'not a QasmError'); eq(e.line, line, `line of "${e.message}"`); eq(e.col, col, `col of "${e.message}"`);
      ok(re.test(e.message), `"${e.message}" does not match ${re}`); ok(e.endCol > e.col);
      return;
    }
    throw new Error('expected a QasmError');
  };
  at('OPENQASM 2.0;\nqreg q[2];\nfoo q[0];', 3, 1, /Unknown gate "foo"/);
  at('OPENQASM 2.0;\nqreg q[2];\nh q[2];', 3, 3, /out of range/);
  at('OPENQASM 2.0;\nqreg q[2];\nrx(thet) q[0];', 3, 4, /Unknown identifier "thet"/);
  at('OPENQASM 2.0;\nqreg q[2];\ncx q[0] q[1];', 3, 9, /Expected ";"/);
  at('OPENQASM 2.0;\nqreg q[2];\n  rx q[0];', 3, 3, /takes 1 parameter/);
  at('OPENQASM 2.0;\nqreg q[2];\ncx q[0],q[0];', 3, 1, /same qubit twice/);
  at('OPENQASM 2.0;\nqreg q[2];\ncreg c[1];\nmeasure q -> c;', 4, 1, /Cannot measure 2 qubit/);
  at('OPENQASM 3;\nqubit[2] q;\nfor int i in [0:1] { h q[i]; }', 3, 1, /not supported/);
  at('OPENQASM 2.0;\nqreg q[1];\nh q[0]; ?', 3, 9, /Unexpected character/);
  at('OPENQASM 2.0;\nh q[0];', 2, 3, /Unknown quantum register/);
  at('OPENQASM 4.0;\nqreg q[1];', 1, 10, /not supported/);
  at('', 1, 1, /No qubits/);
});
test('lintQasm reports every problem and never throws', () => {
  const marks = lintQasm('OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\nfoo q[0];\nh q[0];\nrx(1 q[1];\ncx q[0],q[5];\n');
  deepEq(marks.map((m) => [m.line, m.severity]), [[4, 'error'], [6, 'error'], [7, 'error']]);
  for (const m of marks) ok(m.col >= 1 && m.endCol > m.col && typeof m.message === 'string');
  deepEq(lintQasm('OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\nh q;\n'), []);
  eq(lintQasm('qreg q[1]; h q[0];')[0].severity, 'info');
  const r = L.rng(99), junk = ['gate', '{', '}', '(', ')', ';', 'qreg', 'q', '[', ']', '3', 'if', '==', 'measure', '->', 'pi', '@', 'ctrl', '"', '\n', '/*', '$', 'U', ',', 'π', '1e', '.', 'OPENQASM'];
  for (let k = 0; k < 300; k++) {
    let s = '';
    for (let j = 0; j < 1 + Math.floor(r() * 30); j++) s += junk[Math.floor(r() * junk.length)] + (r() < 0.5 ? ' ' : '');
    ok(Array.isArray(lintQasm(s)), 'lint threw');
  }
  for (const bad of [null, undefined, 42, '\u0000\uffff', '{{{{', 'gate g a { g a; }', 'gate x a { }']) ok(Array.isArray(lintQasm(bad)));
});

suite('exporters');
const sdkFormats = ['qiskit', 'cirq', 'braket', 'pennylane', 'qsharp', 'quil', 'cudaq', 'ionq', 'quirk', 'sansqrit_py', 'sansqrit_dsl'];
test('EXPORT_FORMATS is complete and every format produces text for a Bell circuit', () => {
  const ids = EXPORT_FORMATS.map((f) => f.id);
  deepEq(ids, ['qasm2', 'qasm3', 'qiskit', 'cirq', 'braket', 'pennylane', 'qsharp', 'quil', 'cudaq', 'ionq', 'quirk', 'stim', 'latex', 'json', 'sansqrit_py', 'sansqrit_dsl']);
  const bell = new Circuit(2, 2, 'bell').add('h', 0).add('cx', [0, 1]).measureAll();
  for (const f of EXPORT_FORMATS) {
    ok(f.name && f.language && f.extension && f.description, `${f.id} metadata`);
    const text = exportCircuit(bell, f.id);
    ok(typeof text === 'string' && text.length > 20, `${f.id} is empty`);
  }
  throws(() => exportCircuit(bell, 'nope'), /Unknown export format/);
});
test('the native op list of every SDK format reproduces the corpus unitary', () => {
  for (const f of sdkFormats) {
    const low = loweredFor(corpus, f);
    ok(sameWithPhase(SV.unitary(corpus), SV.unitary(circ(5, low.ops)), low.phase), `${f}: lowered circuit differs`);
    ok(typeof exportCircuit(corpus, f, { run: false }) === 'string');
  }
});
test('Clifford corpus → Stim, and back', () => {
  const c = new Circuit(4, 3);
  c.add('h', 0).add('s', 1).add('sdg', 2).add('sx', 3).add('sxdg', 0).add('x', 1).add('y', 2).add('z', 3).add('cx', [0, 1]).add('cy', [1, 2]).add('cz', [2, 3]);
  c.add('swap', [0, 3]).add('iswap', [1, 2]).add('iswapdg', [0, 1]).add('ecr', [2, 3]).add('dcx', [3, 0]).add('dcxdg', [1, 3]).add('rz', 0, [PI / 2]).add('rx', 1, [-PI / 2]);
  c.add('ry', 2, [PI]).add('p', 3, [3 * PI / 2]).add('u', 0, [PI / 2, PI, -PI / 2]).add('u2', 1, [0, PI]).add('r', 2, [PI / 2, PI / 2]).add('rzz', [0, 1], [PI / 2]).add('rxx', [1, 2], [-PI / 2]);
  c.add('ryy', [2, 3], [PI]).add('rzx', [3, 0], [PI / 2]).add('cp', [0, 2], [PI]).add('crz', [1, 3], [2 * PI]).add('id', 0);
  const low = loweredFor(c, 'stim');
  ok(sameWithPhase(SV.unitary(c), SV.unitary(circ(4, low.ops)), low.phase));
  const text = exportCircuit(c, 'stim');
  const back = importCircuit(text, 'stim');
  ok(sameUpToPhase(SV.unitary(back), SV.unitary(c)), 'Stim round trip changed the unitary');
  // feed-forward and measurement records
  const d = new Circuit(3, 2).add('h', 0).add('cx', [0, 1]).measure(0, 1).measure(1, 0).add('x', 2, [], { cond: { bits: [1], value: 1 } }).add('barrier', [0, 1, 2]).reset(0);
  const st = exportCircuit(d, 'stim');
  ok(st.includes('CX rec[-2] 2') && st.includes('TICK') && st.includes('R 0'));
  const db = importCircuit(st, 'stim');
  deepEq(db.ops.map((o) => [o.gate, o.qubits[0], o.cond ? o.cond.bits[0] : -1]).filter((x) => x[0] === 'x'), [['x', 2, 0]]);
  throws(() => exportCircuit(new Circuit(1).add('t', 0), 'stim'), /Clifford/);
  throws(() => exportCircuit(new Circuit(3).add('ccx', [0, 1, 2]), 'stim'), /Clifford/);
  throws(() => exportCircuit(new Circuit(1).add('rz', 0, ['a']), 'stim'), /numeric parameters/);
  throws(() => importCircuit('X_ERROR(0.1) 0', 'stim'), /not supported/);
  deepEq(importCircuit('H 0 1\nCNOT 0 1 1 2\nREPEAT 2 {\n  S 2\n}\nMR 2\n', 'stim').ops.map((o) => o.gate), ['h', 'h', 'cx', 'cx', 's', 's', 'measure', 'reset']);
});
test('Quirk export / import round trip, including classical control', () => {
  const c = circ(4, corpusOps(5).filter((o) => [...o.qubits, ...(o.controls || [])].every((q) => q < 4)));
  const json = exportCircuit(c, 'quirk');
  const back = importCircuit(json, 'quirk');
  const pad = Circuit.from(back); pad.qubits = 4;
  ok(sameUpToPhase(SV.unitary(pad), SV.unitary(c)), 'Quirk round trip changed the unitary');
  const url = quirkUrl(new Circuit(2).add('h', 0).add('cx', [0, 1]));
  ok(url.startsWith('https://algassert.com/quirk#circuit='));
  eq(exportCircuit(new Circuit(2).add('h', 0).add('cx', [0, 1]), 'quirk', { url: true }), url);
  deepEq(JSON.parse(exportCircuit(new Circuit(2).add('h', 0).add('cx', [0, 1]).add('t', 1), 'quirk')), { cols: [['H'], ['•', 'X'], [1, 'Z^¼']] });
  deepEq(importCircuit(url, 'quirk').ops, [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }]);
  const tele = new Circuit(2, 1).add('h', 0).measure(0, 0).add('x', 1, [], { cond: { bits: [0], value: 0 } });
  deepEq(JSON.parse(exportCircuit(tele, 'quirk')).cols, [['H'], ['Measure'], ['◦', 'X']]);
  throws(() => exportCircuit(new Circuit(2, 1).measure(0, 0).add('h', 0).add('x', 1, [], { cond: { bits: [0], value: 1 } }), 'quirk'), /just measured/);
  throws(() => exportCircuit(new Circuit(1).reset(0), 'quirk'), /no reset/);
  throws(() => importCircuit('{"cols":[[{"id":"Rzft","arg":"t"}]]}', 'quirk'), /not supported/);
});
test('IonQ JSON export / import round trip and its limits', () => {
  const c = circ(5, corpusOps(5));
  const obj = JSON.parse(exportCircuit(c, 'ionq'));
  eq(obj.format, 'ionq.circuit.v0'); eq(obj.qubits, 5);
  ok(obj.circuit.every((g) => typeof g.gate === 'string' && (g.target !== undefined || g.targets)));
  ok(sameUpToPhase(SV.unitary(importCircuit(JSON.stringify(obj), 'ionq')), SV.unitary(c)));
  deepEq(JSON.parse(exportCircuit(new Circuit(3, 3).add('h', 0).add('ccx', [0, 1, 2]).add('rxx', [0, 2], [0.5]).measureAll(), 'ionq')).circuit,
    [{ gate: 'h', target: 0 }, { gate: 'cnot', controls: [0, 1], target: 2 }, { gate: 'xx', targets: [0, 2], rotation: 0.5 }]);
  throws(() => exportCircuit(new Circuit(1, 1).measure(0, 0).add('x', 0), 'ionq'), /after a measurement/);
  throws(() => exportCircuit(new Circuit(1, 1).measure(0, 0).add('x', 0, [], { cond: { bits: [0], value: 1 } }), 'braket'), /feed-forward/);
  throws(() => exportCircuit(new Circuit(1).add('rx', 0, ['a']), 'ionq'), /numeric parameters/);
});
test('Qiskit code re-parsed with Qiskit argument order gives the same unitary', () => {
  const c = circ(5, corpusOps(5).filter((o) => o.gate !== 'unitary'));
  const code = exportCircuit(c, 'qiskit', { run: false });
  ok(code.includes('qc = QuantumCircuit(5)'));
  const back = new Circuit(5);
  for (const line of code.split('\n')) {
    const m = /^qc\.(\w+)\((.*)\)$/.exec(line);
    if (!m) continue;
    const [, name, argText] = m;
    const lists = [];
    const flat = argText.replace(/\[([^\]]*)\]/g, (_, inner) => { lists.push(inner.split(',').map((x) => Number(x))); return `@${lists.length - 1}`; });
    const args = flat.split(',').map((x) => x.trim());
    const np = name === 'cu' ? 4 : GATES[name].params.length;
    const params = args.slice(0, np).map((x) => evalParam(x.replace(/np\.pi/g, 'pi')));
    const qubits = args.slice(np).flatMap((x) => (x[0] === '@' ? lists[Number(x.slice(1))] : [Number(x)]));
    if (name === 'cu') { close(params[3], 0); params.pop(); }
    back.add(name, qubits, params);
  }
  ok(back.ops.length >= UNITARY_IDS.length - 6, 'too few parsed lines');
  ok(sameUpToPhase(SV.unitary(back), SV.unitary(c)), 'Qiskit argument order is inconsistent');
});
test('generated code contains the expected calls', () => {
  const c = new Circuit(3, 2, 'demo');
  c.add('h', 0).add('rx', 1, ['theta/2']).add('cx', [0, 1]).add('ccx', [0, 1, 2]).add('rzz', [0, 2], [0.5]).add('sdg', 2).add('cp', [1, 2], [PI / 4]);
  c.ops.push({ gate: 'unitary', qubits: [0, 2], matrix: randomUnitary(2, 9) });
  c.measure(0, 0).add('x', 2, [], { cond: { bits: [0], value: 1 } }).measure(2, 1);
  const has = (fmt, list, opts, src = c) => { const t = exportCircuit(src, fmt, opts); for (const s of list) ok(t.includes(s), `${fmt}: missing «${s}» in\n${t}`); return t; };
  has('qiskit', ['theta = Parameter("theta")', 'qc = QuantumCircuit(3, 2)', 'qc.h(0)', 'qc.rx(theta/2, 1)', 'qc.cx(0, 1)', 'qc.ccx(0, 1, 2)', 'qc.rzz(0.5, 0, 2)', 'qc.cp(np.pi/4, 1, 2)',
    'qc.unitary(np.array([[', ']]), [0, 2])', 'qc.measure(0, 0)', 'with qc.if_test((qc.clbits[0], 1)):\n    qc.x(2)', 'AerSimulator']);
  has('cirq', ['theta = sympy.Symbol("theta")', 'cirq.H(q[0])', 'cirq.rx(theta/2).on(q[1])', 'cirq.CNOT(q[0], q[1])', 'cirq.CCX(q[0], q[1], q[2])', 'cirq.ZZPowGate(exponent=', 'global_shift=-0.5',
    '.on(q[2], q[0])', 'cirq.measure(q[0], key="c0")', 'cirq.X(q[2]).with_classical_controls("c0")', 'cirq.ZPowGate(exponent=0.25).on(q[2]).controlled_by(q[1])']);
  has('pennylane', ['def circuit(theta):', 'qml.Hadamard(wires=0)', 'qml.RX(theta/2, wires=1)', 'qml.CNOT(wires=[0, 1])', 'qml.Toffoli(wires=[0, 1, 2])', 'qml.IsingZZ(0.5, wires=[0, 2])',
    'qml.adjoint(qml.S(wires=2))', 'qml.QubitUnitary(', 'wires=[2, 0])', 'm0 = qml.measure(0)', 'qml.cond((m0 == 1), lambda: qml.PauliX(wires=2))()', 'return qml.counts(op=[m1, m0])']);
  has('qsharp', ['operation Demo(theta : Double) : Result[]', 'use q = Qubit[3];', 'H(q[0]);', 'Rx(theta/2.0, q[1]);', 'CNOT(q[0], q[1]);', 'CCNOT(q[0], q[1], q[2]);', 'Rzz(0.5, q[0], q[2]);',
    'Adjoint S(q[2]);', 'Controlled R1([q[1]], (PI()/4.0, q[2]));', 'set c w/= 0 <- M(q[0]);', 'if c[0] == One {', 'ResetAll(q);']);
  has('quil', ['DECLARE ro BIT[2]', 'DECLARE theta REAL[1]', 'H 0', 'RX(theta/2) 1', 'CNOT 0 1', 'CCNOT 0 1 2', 'DAGGER S 2', 'CPHASE(pi/4) 1 2', 'DEFGATE U0:', 'U0 2 0', 'MEASURE 0 ro[0]',
    'JUMP-UNLESS @SKIP0 ro[0]\nX 2\nLABEL @SKIP0']);
  has('cudaq', ['@cudaq.kernel', 'def circuit(theta: float):', 'q = cudaq.qvector(3)', 'h(q[0])', 'rx(theta/2, q[1])', 'x.ctrl(q[0], q[1])', 'x.ctrl(q[0], q[1], q[2])', 's.adj(q[2])',
    'r1.ctrl(np.pi/4, q[1], q[2])', 'c0 = mz(q[0])', 'if c0:\n        x(q[2])', 'cudaq.sample(circuit, 0.0, shots_count=1024)']);
  has('sansqrit_py', ['from sansqrit.quantum import CircuitIR, Parameter', 'c = CircuitIR(3, 2, name="demo")', 'c.h(0)', 'c.rx(theta/2, 1)', 'c.cx(0, 1)', 'c.ccx(0, 1, 2)', 'c.rzz(0.5, 0, 2)',
    'c.sdg(2)', 'c.cp(math.pi/4, 1, 2)', 'c.unitary(np.array([[', ']]), [2, 0])', 'c.measure(0, 0)', 'c.append("X", [2], condition=(0, 1))', 'Emulator().run(c.bind({"theta": 0.0}), shots=1024, seed=7)']);
  const dsl = has('sansqrit_dsl', ['let theta = 0.0', 'simulate(3) {', 'let q = quantum_register(3)', 'H(q[0])', 'Rx(q[1], theta / 2)', 'CNOT(q[0], q[1])', 'Toffoli(q[0], q[1], q[2])',
    'RZZ(q[0], q[2], 0.5)', 'Sdg(q[2])', 'CP(q[1], q[2], PI / 4)', 'c0 = measure(q[0])', 'if c0 == 1 {\n        X(q[2])\n    }', 'print(c1, c0)']);
  ok(!/unitary|ECR|DCX/.test(dsl));
  const noFf = Circuit.from(c); noFf.ops = noFf.ops.filter((o) => !o.cond && o.gate !== 'measure'); noFf.measure(1, 0);
  has('braket', ['theta = FreeParameter("theta")', 'circ.h(0)', 'circ.rx(1, theta/2)', 'circ.cnot(0, 1)', 'circ.ccnot(0, 1, 2)', 'circ.zz(0, 2, 0.5)', 'circ.si(2)', 'circ.cphaseshift(1, 2, np.pi/4)',
    'circ.unitary(matrix=np.array([[', 'targets=[2, 0])', 'circ.measure([1])'], {}, noFf);
  has('latex', ['\\begin{quantikz}', '\\gate{\\mathrm{H}}', '\\ctrl{1}', '\\targ{}', '\\meter{$c_{0}$}', '\\end{quantikz}']);
  deepEq(JSON.parse(exportCircuit(c, 'json')), JSON.parse(JSON.stringify(c.toJSON())));
  deepEq(importCircuit(exportCircuit(c, 'json'), 'json'), JSON.parse(JSON.stringify(c.toJSON())));
  ok(exportCircuit(new Circuit(2, 2).add('h', 0).add('cx', [0, 1]).measureAll(), 'sansqrit_dsl').includes('print(measure_all(q, shots=1024))'));
  throws(() => exportCircuit(new Circuit(1, 2).measure(0, 0).measure(0, 1).add('x', 0, [], { cond: { bits: [0, 1], value: 3 } }), 'sansqrit_py'), /single classical bit/);
  throws(() => exportCircuit(new Circuit(1).add('rx', 0, ['sin(a)']), 'braket'), /no equivalent/);
  ok(exportCircuit(new Circuit(1).add('rx', 0, ['sin(a)']), 'braket', { params: { a: 0.3 } }).includes('circ.rx(0, 0.29552020666133955)'));
});
test('Sansqrit native gates used by the exporters match the SDK matrices (transcribed from quantum/matrices.py)', () => {
  // Sansqrit matrices are big-endian in the listed qubits (first qubit = most significant bit)
  const toLittle = (big, k) => {
    const d = 1 << k, rev = (i) => { let r = 0; for (let b = 0; b < k; b++) if (i & (1 << b)) r |= 1 << (k - 1 - b); return r; };
    const out = L.zeros(d);
    for (let r = 0; r < d; r++) for (let c2 = 0; c2 < d; c2++) { out[2 * (rev(r) * d + rev(c2))] = big[2 * (r * d + c2)]; out[2 * (rev(r) * d + rev(c2)) + 1] = big[2 * (r * d + c2) + 1]; }
    return out;
  };
  const kronBig = (a, b) => L.kronLow(b, a); // np.kron(a, b): a on the most-significant factor
  const ctl = (u) => { const d = L.dim(u), out = L.identity(2 * d); for (let r = 0; r < d; r++) for (let c2 = 0; c2 < d; c2++) { out[2 * ((d + r) * 2 * d + d + c2)] = u[2 * (r * d + c2)]; out[2 * ((d + r) * 2 * d + d + c2) + 1] = u[2 * (r * d + c2) + 1]; } return out; };
  const X = GATES.x.u([]), Y = GATES.y.u([]), Z = GATES.z.u([]);
  const expPP = (p, t) => L.add(L.scale(L.identity(4), Math.cos(t / 2)), L.scale(p, 0, -Math.sin(t / 2)));
  const s2 = Math.SQRT1_2, t = 0.37;
  const c01 = ctl(X), c10 = L.cmat(4, [1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]);
  const SWAP = L.cmat(4, [1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  const sdk = {
    iswap: [L.cmat(4, [1, 0, 0, 0, 0, 0, [0, 1], 0, 0, [0, 1], 0, 0, 0, 0, 0, 1]), []],
    dcx: [L.mul(c10, c01), []],
    rxx: [expPP(kronBig(X, X), t), [t]], ryy: [expPP(kronBig(Y, Y), t), [t]], rzz: [expPP(kronBig(Z, Z), t), [t]], rzx: [expPP(kronBig(Z, X), t), [t]],
    cx: [c01, []], cy: [ctl(Y), []], ch: [ctl(GATES.h.u([])), []], csx: [ctl(GATES.sx.u([])), []], crx: [ctl(GATES.rx.u([t])), [t]], cp: [ctl(GATES.p.u([t])), [t]],
    cu: [ctl(GATES.u.u([0.37, 0.78, 1.19])), [0.37, 0.78, 1.19]], cswap: [ctl(SWAP), []], ccz: [ctl(ctl(Z)), []], ccx: [ctl(c01), []], swap: [SWAP, []],
  };
  for (const [id, [big, params]] of Object.entries(sdk)) {
    const k = GATES[id].nq;
    ok(L.frobeniusDistance(toLittle(big, k), opMatrix({ gate: id, qubits: range(k), params })) < 1e-12, `Sansqrit ${id} differs from ours`);
  }
  // Sansqrit's ECR is a different matrix, which is why both Sansqrit exporters decompose it
  const ecr = L.scale(L.cmat(4, [0, [0, 1], 0, 1, [0, 1], 0, 1, 0, 0, 1, 0, [0, 1], 1, 0, [0, 1], 0]), s2);
  ok(!L.equalUpToPhase(toLittle(ecr, 2), GATES.ecr.u([])).equal);
  const e = new Circuit(2).add('ecr', [0, 1]).add('dcx', [1, 0]);
  ok(!exportCircuit(e, 'sansqrit_py').includes('ECR') && exportCircuit(e, 'sansqrit_py').includes('c.append("DCX", [1, 0])'));
  ok(!/ECR|DCX/.test(exportCircuit(e, 'sansqrit_dsl')));
  // unitary(matrix, qubits) is big-endian: the exporter lists the qubits reversed
  const low = loweredFor(circ(2, [{ gate: 'unitary', qubits: [1, 0], matrix: randomUnitary(2, 3) }]), 'sansqrit_py');
  eq(low.ops[0].gate, 'unitary');
});
test('detectFormat and importCircuit(auto)', () => {
  eq(detectFormat('OPENQASM 2.0;\nqreg q[1];'), 'qasm');
  eq(detectFormat('{"cols":[["H"]]}'), 'quirk');
  eq(detectFormat('https://algassert.com/quirk#circuit={"cols":[["H"]]}'), 'quirk');
  eq(detectFormat('{"qubits":1,"circuit":[{"gate":"h","target":0}]}'), 'ionq');
  eq(detectFormat('{"qubits":1,"ops":[]}'), 'json');
  eq(detectFormat('H 0\nCX 0 1\nM 0 1'), 'stim');
  eq(detectFormat('hello world'), null);
  eq(importCircuit('qubit[2] q; h q[0]; cx q[0], q[1];').ops.length, 2);
  eq(importCircuit('H 0\nCX 0 1\nM 0 1').clbits, 2);
  throws(() => importCircuit('hello world'), /Could not recognise/);
  throws(() => importCircuit('{"qubits":1}', 'json'), /needs "qubits" and "ops"/);
  try { importCircuit('zzz', 'ionq'); ok(false); } catch (e) { ok(e instanceof ImportError); }
  ok(bindParams(new Circuit(1).add('rx', 0, ['a+b']), { a: 1 }).ops[0].params[0].includes('b'));
});

suite('drawing');
test('layout model', () => {
  const c = new Circuit(4, 2);
  c.gates.blk = { qubits: 2, params: [], ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
  c.add('h', 0).add('cx', [0, 1]).add('ccx', [0, 1, 2]).add('ry', 3, [0.5], { controls: [0, 2] }).add('swap', [1, 3]).add('rxx', [0, 2], [PI / 2]).add('blk', [2, 3]);
  c.add('barrier', [0, 1, 2, 3]).measure(0, 1).add('x', 1, [], { cond: { bits: [1], value: 1 } }).reset(2);
  const lay = layoutCircuit(c);
  eq(lay.wires.length, 4); eq(lay.classical.size, 2); eq(lay.columns.length, c.layers().length);
  ok(lay.width > 0 && lay.height > lay.classical.y);
  const by = (i) => lay.items.filter((it) => it.opIndex === i);
  eq(by(1).filter((it) => it.kind === 'control').length, 1); eq(by(1).filter((it) => it.kind === 'target').length, 1);
  eq(by(2).filter((it) => it.kind === 'control').length, 2);
  eq(by(3).filter((it) => it.kind === 'control').length, 2); eq(by(3).find((it) => it.kind === 'box').paramText, '0.5');
  eq(by(4).filter((it) => it.kind === 'swap').length, 2);
  const box = by(5)[0];
  eq(box.kind, 'box'); eq(box.label, 'RXX'); eq(box.paramText, 'pi/2'); close(box.h, lay.wires[2].y - lay.wires[0].y + 32);
  eq(by(6)[0].kind, 'block'); eq(by(6)[0].label, 'blk');
  eq(by(7)[0].kind, 'barrier');
  const m = by(8)[0];
  eq(m.kind, 'measure'); eq(m.clbit, 1); deepEq(m.lines.map((l) => [l.double, l.y2]), [[true, lay.classical.y]]);
  eq(by(9)[0].condText, 'c1=1'); ok(by(9)[0].lines.some((l) => l.double));
  eq(by(10)[0].kind, 'reset');
  for (const it of lay.items) ok(it.x >= 0 && it.x + it.w <= lay.width && it.y + it.h <= lay.height + 1e-9 && it.col < lay.columns.length, `item ${it.kind} out of bounds`);
  // one control dot per control, for every controlled library gate
  for (const g of Object.values(GATES)) {
    if (g.kind !== 'unitary' || !g.ctrl || g.base === 'z') continue;
    const l1 = layoutCircuit(circ(g.nq, [{ gate: g.id, qubits: range(g.nq), params: P(g) }]));
    eq(l1.items.filter((it) => it.kind === 'control').length, g.ctrl, `${g.id} control dots`);
  }
});
test('ASCII and SVG', () => {
  const bell = new Circuit(2, 2).add('h', 0).add('cx', [0, 1]).measureAll();
  const txt = asciiDiagram(bell);
  eq(txt, [
    '     ┌───┐       ┌───┐',
    'q_0: ┤ H ├───■───┤ M ├───────',
    '     └───┘   │   └─╥─┘',
    '           ┌─┴─┐   ║   ┌───┐',
    'q_1: ──────┤ X ├───╫───┤ M ├─',
    '           └───┘   ║   └─╥─┘',
    'c: 2/══════════════╩═════╩═══',
    '                   0     1',
  ].join('\n'));
  const big = asciiDiagram(corpus);
  eq(big.split('\n').filter((l) => /^q_\d: /.test(l)).length, 5);
  ok(big.includes('ECR') && big.includes('░') === false && big.includes('■'));
  ok(asciiDiagram(new Circuit(2).add('barrier', [0, 1]).add('swap', [0, 1])).includes('░'));
  for (const theme of ['light', 'dark', { gateFill: '#123456' }]) {
    const svg = svgCircuit(bell, { theme });
    ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"') && svg.endsWith('</svg>'));
    eq((svg.match(/class="wire"/g) || []).length, 2); eq((svg.match(/class="control"/g) || []).length, 1); eq((svg.match(/class="measure"/g) || []).length, 2);
  }
  ok(svgCircuit(bell, { theme: 'dark' }).includes('#1b1f23') && svgCircuit(bell, { theme: { gateFill: '#123456' } }).includes('#123456'));
  ok(svgCircuit(corpus).length > 2000);
  throws(() => layoutCircuit(new Circuit(1).add('cx', [0, 0])), /repeated qubit/);
});

void ExportError;
done();
