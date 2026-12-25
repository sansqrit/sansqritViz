/**
 * src/core/semantics.js — what the gate model means here, checked against itself.
 *
 * Every simulator has conventions, and most of the hard-to-find bugs in quantum
 * software are two pieces of code disagreeing about one of them: which end of a
 * bit string is qubit 0, whether a controlled gate's first listed qubit is the
 * control, whether a global phase is kept, what a measurement writes where.
 *
 * So the conventions are written down here as data, each one with a small circuit
 * whose outcome is stated by hand, and `checkSemantics()` runs every one of them
 * against the engine. A convention with no example is not documented, it is just
 * claimed; a failing example means the engine and this document disagree and the
 * document is not quietly right.
 *
 * `limits()` does the other half of the row: what truncates, where, and which
 * limit a given circuit meets first.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { evolve, run, probabilities, expectation, MAX_QUBITS } from './statevector.js';
import { resolveOp, gateDef } from './gates.js';

export class SemanticsError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'SemanticsError'; Object.assign(this, data); }
}

/** The conventions, in the order they matter when reading someone else's output. */
export const SEMANTICS = [
  {
    id: 'basis-index',
    rule: 'A basis state\'s index is little-endian in the qubits: qubit 0 is the lowest bit, so |q2 q1 q0> = |101> is index 5.',
    matters: 'Reading amplitudes out of a statevector, or counts out of a histogram, from another tool that is big-endian.',
  },
  {
    id: 'pauli-labels',
    rule: 'A Pauli label is written the other way round, highest qubit first: "IIX" acts with X on qubit 0 of three. This matches the way observables are written in the literature and is deliberately not the index order.',
    matters: 'Building an observable by hand. The two orders are opposite, which is the single most common mistake here.',
  },
  {
    id: 'controlled-order',
    rule: 'In {gate: "cx", qubits: [a, b]} the first listed qubit is the control and the second is the target. For a raw {gate: "unitary", qubits: [a, b]} the first listed qubit is the matrix\'s low bit.',
    matters: 'Reading a circuit built by another tool, and writing a two-qubit matrix by hand.',
  },
  {
    id: 'measurement',
    rule: 'A measurement writes qubit q into classical bit c as given by {gate: "measure", qubits: [q], clbits: [c]}, and the simulator returns a measureMap listing those pairs. Nothing is reordered.',
    matters: 'Lining up a bit string with the qubits it came from.',
  },
  {
    id: 'global-phase',
    rule: 'A circuit may carry a global phase, and the simulator keeps it: evolve() applies e^{i·phase} to the whole state. Synthesis returns {ops, phase} for the same reason.',
    matters: 'Checking two circuits for equality, where a discarded phase makes a correct answer look wrong (and a kept one makes a controlled version wrong if it is ignored).',
  },
  {
    id: 'parameters',
    rule: 'A gate parameter may be a number or an expression in named symbols, bound at evolve time with {params: {name: value}}. An unbound symbol is an error, not a zero.',
    matters: 'Binding by the wrong name silently producing the wrong circuit — here it raises instead.',
  },
  {
    id: 'barrier-and-delay',
    rule: 'barrier and delay change no amplitude: they constrain scheduling and survive transpilation, and the simulator steps over them.',
    matters: 'Counting gates or depth, where a barrier that acts like a gate inflates both.',
  },
  {
    id: 'reset',
    rule: 'reset is not unitary: it collapses the qubit and sets it to |0>, so a circuit containing one has no single unitary and cannot be checked by matrix equality.',
    matters: 'Equivalence checking, which has to refuse rather than return a wrong answer.',
  },
];

/**
 * One small circuit for each convention, with what it should produce written out
 * by hand rather than read back from the engine.
 */
export const REFERENCE_EXAMPLES = [
  {
    id: 'basis-index',
    why: 'X on qubit 0 of three must land on index 1, not index 4.',
    circuit: { qubits: 3, clbits: 0, ops: [{ gate: 'x', qubits: [0] }] },
    expect: (out) => {
      const p = probabilities(out.state, 3);
      return { ok: Math.abs(p[1] - 1) < 1e-12, saw: `index with probability 1: ${p.findIndex((v) => v > 0.5)}`, wanted: 'index 1' };
    },
  },
  {
    id: 'pauli-labels',
    why: '"IIX" must have expectation 1 in the state X|000>, because it acts on qubit 0.',
    circuit: { qubits: 3, clbits: 0, ops: [{ gate: 'h', qubits: [0] }] },
    expect: (out) => {
      const value = expectation(out.state, 3, { IIX: 1 });
      return { ok: Math.abs(value - 1) < 1e-12, saw: `<IIX> = ${value.toFixed(12)}`, wanted: '1 (H|0> is the +1 eigenstate of X on qubit 0)' };
    },
  },
  {
    id: 'controlled-order',
    why: 'cx with qubits [0, 1] on the state |q0 = 1> must flip qubit 1, giving index 3.',
    circuit: { qubits: 2, clbits: 0, ops: [{ gate: 'x', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] },
    expect: (out) => {
      const p = probabilities(out.state, 2);
      return { ok: Math.abs(p[3] - 1) < 1e-12, saw: `index ${p.findIndex((v) => v > 0.5)}`, wanted: 'index 3 (both qubits set)' };
    },
  },
  {
    id: 'measurement',
    why: 'Measuring qubit 1 into classical bit 0 must be reported as exactly that pair.',
    circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'x', qubits: [1] }, { gate: 'measure', qubits: [1], clbits: [0] }] },
    expect: (out) => ({
      ok: out.measureMap.length === 1 && out.measureMap[0][0] === 1 && out.measureMap[0][1] === 0,
      saw: JSON.stringify(out.measureMap), wanted: '[[1, 0]] — qubit 1 into classical bit 0',
    }),
  },
  {
    id: 'global-phase',
    why: 'A circuit with phase pi must return the negated state, not the same one.',
    circuit: { qubits: 1, clbits: 0, phase: Math.PI, ops: [] },
    expect: (out) => ({
      ok: Math.abs(out.state[0] + 1) < 1e-12 && Math.abs(out.state[1]) < 1e-12,
      saw: `amplitude of |0>: ${out.state[0].toFixed(12)} ${out.state[1] >= 0 ? '+' : '-'} ${Math.abs(out.state[1]).toFixed(12)}i`,
      wanted: '-1 + 0i',
    }),
  },
  {
    id: 'parameters',
    why: 'A symbol bound by name must be used, and a symbol left unbound must raise rather than default to zero.',
    circuit: { qubits: 1, clbits: 0, ops: [{ gate: 'rx', qubits: [0], params: ['theta'] }] },
    bind: { theta: Math.PI },
    also: { circuit: { qubits: 1, clbits: 0, ops: [{ gate: 'rx', qubits: [0], params: ['theta'] }] }, bind: { other: Math.PI }, mustThrow: /Unbound parameter/ },
    expect: (out) => {
      const p = probabilities(out.state, 1);
      return { ok: Math.abs(p[1] - 1) < 1e-12, saw: `p(|1>) = ${p[1].toFixed(12)}`, wanted: '1 — rx(pi) with theta bound to pi' };
    },
  },
  {
    id: 'reset',
    why: 'A reset after an X must leave |0> every shot — and evolve(), which assumes one unitary, must refuse the circuit rather than ignore the reset.',
    circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'x', qubits: [0] }, { gate: 'reset', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] },
    useRun: { shots: 200, seed: 1 },
    mustRefuseEvolve: /static circuit/,
    expect: (out) => {
      const counts = out.counts || {};
      const zero = counts['0'] ?? 0;
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      return { ok: total > 0 && zero === total, saw: `counts ${JSON.stringify(counts)}`, wanted: 'every shot reads 0 — the reset undid the X' };
    },
  },
  {
    id: 'barrier-and-delay',
    why: 'A barrier across every wire must leave the state exactly as it was.',
    circuit: { qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'barrier', qubits: [0, 1] }] },
    expect: (out) => {
      const p = probabilities(out.state, 2);
      return { ok: Math.abs(p[0] - 0.5) < 1e-12 && Math.abs(p[1] - 0.5) < 1e-12, saw: `p(00) = ${p[0].toFixed(6)}, p(01) = ${p[1].toFixed(6)}`, wanted: 'both 0.5 — unchanged by the barrier' };
    },
  },
];

/** Run every reference example against the engine. */
export function checkSemantics() {
  const rows = [];
  for (const example of REFERENCE_EXAMPLES) {
    const rule = SEMANTICS.find((s) => s.id === example.id);
    try {
      const out = example.useRun
        ? run(example.circuit, example.useRun)
        : evolve(example.circuit, example.bind ? { params: example.bind } : {});
      const verdict = example.expect(out);
      // a circuit that is not one unitary must be refused by evolve(), not silently run
      if (example.mustRefuseEvolve) {
        let refused = null;
        try { evolve(example.circuit); } catch (e) { refused = e.message; }
        if (!refused || !example.mustRefuseEvolve.test(refused)) {
          verdict.ok = false;
          verdict.saw = `${verdict.saw}; but evolve() ${refused ? `said "${refused}"` : 'accepted the circuit'}`;
          verdict.wanted = `${verdict.wanted}, and evolve() to refuse it`;
        } else verdict.saw = `${verdict.saw}; evolve() refused it: "${refused}"`;
      }
      // some conventions are only kept if the wrong thing also fails
      if (example.also) {
        let threw = null;
        try { evolve(example.also.circuit, { params: example.also.bind }); } catch (e) { threw = e.message; }
        if (!threw || !example.also.mustThrow.test(threw)) {
          verdict.ok = false;
          verdict.saw = `${verdict.saw}; but the wrong binding ${threw ? `threw "${threw}"` : 'did not raise at all'}`;
          verdict.wanted = `${verdict.wanted}, and an unbound symbol to raise ${example.also.mustThrow}`;
        } else verdict.saw = `${verdict.saw}; an unbound symbol raised "${threw}"`;
      }
      rows.push({ id: example.id, rule: rule ? rule.rule : '(no rule written down)', why: example.why, ...verdict });
    } catch (e) { rows.push({ id: example.id, rule: rule ? rule.rule : '', why: example.why, ok: false, saw: `threw: ${e.message}`, wanted: 'no error' }); }
  }
  // a convention with no example is called out rather than left looking checked
  const unchecked = SEMANTICS.filter((s) => !REFERENCE_EXAMPLES.some((e) => e.id === s.id)).map((s) => s.id);
  const failed = rows.filter((r) => !r.ok);
  return {
    rows, unchecked, passed: rows.length - failed.length, failed: failed.length,
    reading: `${rows.length - failed.length} of ${rows.length} reference example(s) agree with the conventions as written${failed.length ? `; ${failed.map((f) => f.id).join(', ')} do not` : ''}.`
      + (unchecked.length ? ` ${unchecked.length} convention(s) are stated without an executable example: ${unchecked.join(', ')} — checked by their own modules' tests, not here.` : ''),
  };
}

/** Where this project stops, and what does the stopping. */
export function limits() {
  return [
    { limit: 'Dense statevector qubits', value: MAX_QUBITS, enforcedBy: 'src/core/statevector.js', note: `A dense state of ${MAX_QUBITS} qubits is ${(2 ** MAX_QUBITS * 16 / 2 ** 20).toFixed(0)} MiB of amplitudes. Past this the answer is an approximation or nothing — never a silent dense run.` },
    { limit: 'Sparse amplitudes kept', value: 'maxAmplitudes (caller\'s choice)', enforcedBy: 'src/core/sim_sparse.js', note: 'Pruned weight is reported, so a run that dropped amplitude says how much.' },
    { limit: 'MPS bond dimension', value: 'maxBond (caller\'s choice)', enforcedBy: 'src/core/sim_mps.js', note: 'Truncations and truncation error are counted; the default cutoff 1e-10 truncates even a "roomy" run.' },
    { limit: 'Exact mapper instance', value: '7 logical qubits, 40 two-qubit gates', enforcedBy: 'src/core/mapping_exact.js', note: 'Past it the answer is the certificate "too-big", not a heuristic in disguise.' },
    { limit: 'Field truncation', value: '12 levels a site, 3 sites', enforcedBy: 'src/core/domains.js', note: 'The truncation error is reported against a finer cutoff.' },
    { limit: 'Unitary equivalence check', value: 'maxUnitaryQubits (caller\'s choice)', enforcedBy: 'src/core/transpiler.js', note: 'A circuit with a reset or a measurement has no single unitary, so the check refuses rather than returning a verdict.' },
  ];
}

/**
 * Which limit a particular circuit meets first, and whether it fits at all.
 */
export function fits(circuit) {
  const qubits = circuit.qubits ?? 0;
  const ops = circuit.ops || [];
  const nonUnitary = ops.filter((o) => ['measure', 'reset'].includes(gateDef(o.gate)?.kind ?? o.gate));
  const twoQubit = ops.filter((o) => ((o.qubits || []).length + (o.controls || []).length) === 2).length;
  const reasons = [];
  if (qubits > MAX_QUBITS) reasons.push(`${qubits} qubits is past the dense limit of ${MAX_QUBITS}: use the sparse or MPS simulator, and read its truncation report.`);
  if (nonUnitary.length) reasons.push(`${nonUnitary.length} non-unitary operation(s) (${[...new Set(nonUnitary.map((o) => o.gate))].join(', ')}): matrix equivalence cannot be used on this circuit.`);
  if (qubits > 7 || twoQubit > 40) reasons.push(`${qubits} qubits and ${twoQubit} two-qubit gate(s) is past the exact mapper's bound (7 and 40): routing it returns the "too-big" certificate.`);
  return {
    qubits, twoQubit, nonUnitary: nonUnitary.length,
    dense: qubits <= MAX_QUBITS,
    bytesIfDense: qubits <= 30 ? 2 ** qubits * 16 : null,
    reasons,
    reading: reasons.length
      ? `This circuit meets ${reasons.length} limit${reasons.length > 1 ? 's' : ''}: ${reasons.join(' ')}`
      : `${qubits} qubit(s) and ${ops.length} operation(s): within every limit here — a dense state is ${(2 ** qubits * 16 / 1024).toFixed(1)} KiB.`,
  };
}

/** The gate model as this project implements it, next to the two models it is not. */
export const MODELS = [
  {
    id: 'gate-based', implemented: true,
    description: 'A circuit of unitaries and measurements on qubits, executed in order. This is what every simulator and transpiler here speaks.',
    semantics: 'Defined by the conventions above and checked by the reference examples.',
  },
  {
    id: 'measurement-based', implemented: false,
    description: 'A cluster state and an adaptive measurement pattern. Not implemented: a pattern can be translated into a circuit, but nothing here does that translation, so there is no measurement-based execution path to speak of.',
    semantics: 'Not defined here. A claim about a pattern would be a claim about code that does not exist.',
  },
  {
    id: 'annealing', implemented: 'partial',
    description: 'An Ising or QUBO problem relaxed towards its ground state. The optimisation modules build and solve QUBOs classically (exactly, or by simulated annealing), which is a classical solver for the same problem, not an annealer.',
    semantics: 'Defined by the QUBO itself. No adiabatic schedule, no annealing hardware model, and the modules say so where they report their results.',
  },
];
