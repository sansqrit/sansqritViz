/**
 * The compiler as a stack of named forms, with a pass manager that has to say what it assumed and
 * what it broke.
 *
 * The passes themselves already existed in `src/core/transpiler.js` and are not reimplemented here;
 * what was missing was the bookkeeping around them, which is where compilers quietly go wrong:
 *
 *   CircuitIR      a program: qubits, operations, parameters. No machine in sight.
 *   DAG            the same program as a dependency graph, so "what can run beside what" is a fact
 *                  and not an opinion.
 *   MappedIR       program qubits assigned to a particular machine's qubits, and every two-qubit
 *                  operation on a pair that machine actually has.
 *   ScheduledIR    operations placed in time, with the machine's own durations.
 *   TargetArtifact what gets sent: the scheduled program plus the target it was built for.
 *
 * Every pass declares what must be true before it runs (`requires`), what it promises afterwards
 * (`ensures`) and what it breaks (`invalidates`). The manager checks all three, in that order:
 *
 *   • a pass whose precondition is not met is refused, by name, before it runs. It is not run
 *     anyway in the hope that it will cope.
 *   • a pass whose promise does not hold afterwards is an error, not a warning. A pass that says it
 *     translated to the basis and left a gate outside the basis is broken, and the run stops.
 *   • what a pass invalidates is removed from the property set, so a later pass that needed it is
 *     refused rather than silently working on stale facts. Routing undoes scheduling; the manager
 *     knows that, so you cannot ship a schedule that describes a different circuit.
 *
 * Seeds are recorded per pass, not for the run: a pass that uses randomness records the seed it was
 * given, and a pass that does not says so. That is what makes a report reproducible.
 *
 * And every export answers with a capability and loss report. Sending a circuit with conditionals
 * to OpenQASM 2 loses them; the report says which operations could not be expressed, rather than
 * writing a file that is quietly a different program.
 */
import {
  unrollCustom, decomposeMultiControlled, translateToBasis, chooseLayout, route, fixDirection,
  schedule, countMetrics, conformanceIssues, verifyEquivalence,
} from './transpiler.js';
import { DEVICES, makeTarget } from './devices.js';

/** A target, however it was asked for: a device id, a spec, or one already made. */
export function targetFor(spec) {
  if (!spec) throw new Error('compiling needs a target: a device id from DEVICES, or a spec with qubits, a topology and a basis');
  if (typeof spec === 'string') {
    const found = DEVICES.find((d) => d.id === spec);
    if (!found) throw new Error(`there is no device called "${spec}". There are: ${DEVICES.map((d) => d.id).join(', ')}`);
    return found;
  }
  return spec.edges && spec.basis?.gates ? spec : makeTarget(spec);
}

export const STAGES = ['CircuitIR', 'DAG', 'MappedIR', 'ScheduledIR', 'TargetArtifact'];

/** Facts a pass can rely on. Each one is checked against the circuit, never just believed. */
export const PROPERTIES = {
  'custom-gates-inlined': (c) => !c.ops.some((o) => o.gate === 'custom' || o.definition || o.body),
  'multi-controlled-decomposed': (c) => !c.ops.some((o) => !['barrier', 'measure', 'reset', 'delay'].includes(o.gate) && ((o.qubits || []).length > 2 || (o.controls || []).length > 1)),
  'basis-translated': (c, { target }) => c.ops.every((o) => target.basis.gates.includes(o.gate) || ['measure', 'reset', 'barrier'].includes(o.gate)),
  'layout-chosen': (c, { layout }) => Array.isArray(layout) && layout.length > 0,
  'routed': (c, { target }) => c.ops.filter((o) => (o.qubits || []).length === 2 && o.gate !== 'barrier').every((o) => target.edges.some(([a, b]) => (a === o.qubits[0] && b === o.qubits[1]) || (b === o.qubits[0] && a === o.qubits[1]))),
  'directions-legal': (c, { target }) => !target.directed || conformanceIssues(c, target).filter((i) => /direction/i.test(String(i.kind || i))).length === 0,
  'scheduled': (c, { schedule: s }) => !!s?.meta?.schedule && Array.isArray(s.meta.schedule.start) && s.meta.schedule.start.length === s.ops.length,
};

const PASSES = [
  { id: 'inline-custom-gates', stage: 'CircuitIR', requires: [], ensures: ['custom-gates-inlined'], invalidates: ['basis-translated', 'routed', 'scheduled'], random: false,
    run: ({ circuit }) => ({ circuit: unrollCustom(circuit) }) },
  { id: 'decompose-multi-controlled', stage: 'CircuitIR', requires: ['custom-gates-inlined'], ensures: ['multi-controlled-decomposed'], invalidates: ['basis-translated', 'routed', 'scheduled'], random: false,
    run: ({ circuit }) => ({ circuit: decomposeMultiControlled(circuit) }) },
  { id: 'build-dag', stage: 'DAG', requires: ['custom-gates-inlined'], ensures: [], invalidates: [], random: false,
    run: ({ circuit }) => ({ circuit, dag: buildDag(circuit) }) },
  { id: 'translate-to-basis', stage: 'DAG', requires: ['multi-controlled-decomposed'], ensures: ['basis-translated'], invalidates: ['scheduled'], random: false,
    run: ({ circuit, target }) => ({ circuit: translateToBasis(circuit, target.basis.id || target.basis) }) },
  { id: 'choose-layout', stage: 'MappedIR', requires: ['basis-translated'], ensures: ['layout-chosen'], invalidates: ['routed', 'scheduled'], random: true,
    run: ({ circuit, target, seed }) => ({ layout: chooseLayout(circuit, target, { seed }) }) },
  { id: 'route', stage: 'MappedIR', requires: ['layout-chosen', 'basis-translated'], ensures: ['routed'], invalidates: ['scheduled', 'basis-translated'], random: true,
    run: ({ circuit, target, layout, seed }) => {
      const out = route(circuit, target, { seed, layout });
      return { circuit: out.circuit, layout: out.initialLayout, finalLayout: out.finalLayout, swaps: out.swaps };
    } },
  { id: 'translate-again', stage: 'MappedIR', requires: ['routed'], ensures: ['basis-translated'], invalidates: ['scheduled'], random: false,
    run: ({ circuit, target }) => ({ circuit: translateToBasis(circuit, target.basis.id || target.basis) }) },
  { id: 'fix-directions', stage: 'MappedIR', requires: ['routed', 'basis-translated'], ensures: ['directions-legal'], invalidates: ['scheduled'], random: false,
    run: ({ circuit, target }) => ({ circuit: fixDirection(circuit, target) }) },
  { id: 'schedule', stage: 'ScheduledIR', requires: ['routed', 'basis-translated'], ensures: ['scheduled'], invalidates: [], random: false,
    run: ({ circuit, target }) => ({ schedule: schedule(circuit, target) }) },
];

export const passList = () => PASSES.map(({ id, stage, requires, ensures, invalidates, random }) => ({ id, stage, requires, ensures, invalidates, usesRandomness: random }));

/** The same program as a dependency graph: layers of operations that can run beside each other. */
export function buildDag(circuit) {
  const last = new Map();
  const nodes = circuit.ops.map((op, index) => {
    const on = op.qubits || [];
    const after = [...new Set(on.map((q) => last.get(q)).filter((i) => i !== undefined))];
    for (const q of on) last.set(q, index);
    return { index, gate: op.gate, qubits: on, after };
  });
  const depth = new Array(nodes.length).fill(0);
  for (const node of nodes) depth[node.index] = node.after.length ? Math.max(...node.after.map((i) => depth[i])) + 1 : 0;
  const layers = [];
  for (const node of nodes) (layers[depth[node.index]] ||= []).push(node.index);
  return { nodes, layers, depth: layers.length, edges: nodes.reduce((n, node) => n + node.after.length, 0) };
}

/**
 * Run passes in order, checking each one's preconditions, promises and damage.
 * Throws rather than carrying on when a promise does not hold: a compiler that lies is worse than
 * one that stops.
 */
export function compile(circuit, { target: spec, seed = 1, passes = PASSES.map((p) => p.id), verify = true } = {}) {
  const target = targetFor(spec);
  const original = structuredClone(circuit);
  let state = { circuit: structuredClone(circuit), target, layout: null, finalLayout: null, swaps: 0, dag: null, schedule: null };
  const held = new Set();
  const record = [];

  const holds = (property) => {
    const test = PROPERTIES[property];
    if (!test) throw new Error(`"${property}" is not a property this manager knows how to check`);
    return !!test(state.circuit, state);
  };

  for (const id of passes) {
    const pass = PASSES.find((p) => p.id === id);
    if (!pass) throw new Error(`there is no pass called "${id}". There are: ${PASSES.map((p) => p.id).join(', ')}`);
    const missing = pass.requires.filter((r) => !held.has(r));
    if (missing.length) throw new Error(`${pass.id} needs ${missing.join(' and ')} to hold first, and ${missing.length > 1 ? 'they do' : 'it does'} not. It was not run.`);

    const before = countMetrics(state.circuit);
    const startedAt = Date.now();
    const out = pass.run({ ...state, seed: pass.random ? seed : undefined });
    state = { ...state, ...out };
    const after = countMetrics(state.circuit);

    // the promise is checked, not taken
    const broken = pass.ensures.filter((e) => !holds(e));
    if (broken.length) throw new Error(`${pass.id} promised ${broken.join(' and ')} and ${broken.length > 1 ? 'those are' : 'that is'} not true of what it produced. The run stops here rather than passing it on.`);
    for (const property of pass.ensures) held.add(property);
    const dropped = pass.invalidates.filter((p) => held.has(p) && !pass.ensures.includes(p));
    for (const property of dropped) held.delete(property);

    record.push({
      pass: pass.id, stage: pass.stage,
      required: pass.requires, ensured: pass.ensures,
      invalidated: dropped,
      seed: pass.random ? seed : null,
      seedNote: pass.random ? `this pass uses randomness; it was given seed ${seed}` : 'this pass does not use randomness',
      size: { before: before.size, after: after.size },
      depth: { before: before.depth, after: after.depth },
      twoQubit: { before: before.twoQubit, after: after.twoQubit },
      milliseconds: Date.now() - startedAt,
      sourceMap: out.circuit ? null : undefined,
      sourceMapNote: 'this pass does not report a per-operation source map; the counts above are what it does report',
    });
  }

  const artifact = {
    stage: 'TargetArtifact',
    circuit: state.schedule || state.circuit,
    layout: state.layout,
    finalLayout: state.finalLayout,
    swaps: state.swaps,
    schedule: state.schedule?.meta?.schedule || null,
    dag: state.dag,
    target: { id: target.id, name: target.name, basis: target.basis.gates, qubits: target.qubits, edges: target.edges.length, directed: !!target.directed },
    properties: [...held],
    passes: record,
    seed,
    from: { size: countMetrics(original).size, depth: countMetrics(original).depth },
    to: { size: countMetrics(state.circuit).size, depth: countMetrics(state.circuit).depth },
  };
  if (verify) {
    // the same question the owner's rules insist on: is this still the same program?
    const sameAnswers = verifyEquivalence(original, state.circuit, state.layout ? { initial: state.layout, final: state.finalLayout || state.layout } : null, {});
    artifact.verification = sameAnswers;
    artifact.verified = sameAnswers.equal === true;
    if (sameAnswers.checked && sameAnswers.equal === false) {
      throw new Error(`the compiled circuit does not compute the same thing as the one it came from (fidelity ${sameAnswers.fidelity}). The artifact is not returned.`);
    }
    artifact.verificationNote = sameAnswers.checked
      ? `checked by ${sameAnswers.method}: ${sameAnswers.equal ? 'the same program' : 'NOT the same program'}`
      : `not checked: ${sameAnswers.reason || 'too large to compare exactly here'}. An unchecked artifact is not a verified one.`;
  }
  return artifact;
}

/** What each export format can and cannot carry. */
export const FORMATS = {
  json: { carries: ['every operation', 'parameters as written', 'conditionals', 'barriers', 'the layout', 'the schedule'], loses: [] },
  qasm3: { carries: ['operations', 'parameters', 'conditionals', 'barriers', 'measurements'], loses: ['the layout and the schedule, which live beside the program and not in it'] },
  qasm2: { carries: ['operations in the standard gate set', 'measurements', 'barriers'], loses: ['conditionals beyond a single classical register comparison', 'parameter expressions that are not numbers', 'the layout and the schedule'] },
  qiskit: { carries: ['operations', 'parameters', 'feed-forward conditionals'], loses: ['the schedule as this stack measured it'] },
  cirq: { carries: ['operations on line qubits', 'symbols', 'classical controls'], loses: ['barriers', 'the layout and the schedule'] },
};

/**
 * Export, and say what did not survive. Nothing here is written to disk: the caller decides that
 * after reading the report.
 */
export async function exportArtifact(artifact, format) {
  const known = FORMATS[format];
  if (!known) throw new Error(`"${format}" is not a format this stack reports on. It reports on: ${Object.keys(FORMATS).join(', ')}`);
  const circuit = artifact.circuit || artifact;
  let text;
  if (format === 'json') text = JSON.stringify({ circuit, layout: artifact.layout, schedule: artifact.schedule, target: artifact.target, passes: artifact.passes, seed: artifact.seed }, null, 1);
  else {
    const { exportCircuit } = await import('./exporters.js');
    text = exportCircuit(circuit, format);
  }

  const lost = [];
  const conditionals = circuit.ops.filter((o) => o.condition || o.cond || o.ifTrue).length;
  const barriers = circuit.ops.filter((o) => o.gate === 'barrier').length;
  if (conditionals && !['json', 'qasm3', 'qiskit', 'cirq'].includes(format)) lost.push(`${conditionals} conditional operation(s): ${format} cannot express them`);
  if (barriers && !['json', 'qasm2', 'qasm3'].includes(format)) lost.push(`${barriers} barrier(s): ${format} has no barrier`);
  if (artifact.layout && format !== 'json') lost.push('the layout: it is not part of the program in this format, so it has to travel beside it');
  if (artifact.schedule && format !== 'json') lost.push('the schedule: the same');
  const symbolic = circuit.ops.filter((o) => (o.params || []).some((p) => typeof p !== 'number')).length;
  if (symbolic && format === 'qasm2') lost.push(`${symbolic} operation(s) with parameter expressions that OpenQASM 2 cannot carry`);

  return {
    format, text,
    bytes: new TextEncoder().encode(text).length,          // the same count in the browser and in Node
    capability: { carries: known.carries, cannotCarry: known.loses },
    lost,
    complete: lost.length === 0,
    reading: lost.length
      ? `This export is not the whole artifact. What did not survive: ${lost.join('; ')}.`
      : `Everything in this artifact is in the ${format} output; nothing was dropped.`,
  };
}

