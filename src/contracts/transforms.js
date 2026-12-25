/**
 * What connects the two intermediate representations.
 *
 * The review's point about the IRs was not that there were two, but that nothing joined them: a
 * ProblemIR in one layer and a CircuitIR in another, with the step between them living in whoever
 * happened to be writing the notebook. That step is where the mistakes are. A sign dropped on a
 * coupling, a constraint folded into the objective at the wrong weight, and the circuit still runs,
 * still returns counts, and answers a different question than the one that was asked.
 *
 * So the transform is a function, it carries its provenance, and — the part that matters — the
 * cost it encodes can be read back out and compared with the problem it came from. For small
 * problems the check is exhaustive: every assignment is evaluated both ways and the two must agree
 * everywhere, not on average. A transform that cannot be checked is not trusted here.
 */
import crypto from 'node:crypto';
import { must } from './types.js';

const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${crypto.randomBytes(6).toString('hex')}`;

/**
 * Read a ProblemIR's objective as an Ising cost: a constant, a field per variable, and a coupling
 * per pair. This is the whole of what the circuit will encode, so it is also what gets checked.
 *
 * The objective is given as weighted terms over variables, which is what both QUBO and max-cut
 * reduce to: `terms: [{ variables: ['a'], weight: 2 }, { variables: ['a','b'], weight: -1 }]`.
 */
export function costOf(problem) {
  const names = (problem.variables || []).map((v) => v.name);
  if (!names.length) throw new Error('a problem with no variables cannot become a circuit');
  const terms = (problem.objective && problem.objective.terms) || [];
  if (!terms.length) throw new Error('the objective has no terms, so there is nothing to encode');
  const index = new Map(names.map((n, i) => [n, i]));
  const sense = problem.objective.sense === 'maximise' ? -1 : 1;    // the circuit always minimises
  let constant = 0;
  const field = new Array(names.length).fill(0);
  const coupling = new Map();
  for (const term of terms) {
    const vars = term.variables || [];
    const weight = Number(term.weight) * sense;
    for (const v of vars) if (!index.has(v)) throw new Error(`the objective uses "${v}", which is not one of the variables`);
    if (vars.length === 0) { constant += weight; continue; }
    // x = (1 - z) / 2, with z = ±1
    if (vars.length === 1) {
      constant += weight / 2;
      field[index.get(vars[0])] -= weight / 2;
    } else if (vars.length === 2) {
      const [a, b] = vars.map((v) => index.get(v));
      if (a === b) { constant += weight / 2; field[a] -= weight / 2; continue; }   // x² = x for a binary variable
      constant += weight / 4;
      field[a] -= weight / 4;
      field[b] -= weight / 4;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      coupling.set(key, (coupling.get(key) || 0) + weight / 4);
    } else {
      throw new Error(`a term over ${vars.length} variables cannot go straight onto a circuit of two-qubit gates; split it first`);
    }
  }
  return {
    variables: names,
    constant,
    field,
    couplings: [...coupling.entries()].map(([key, weight]) => { const [a, b] = key.split(',').map(Number); return { a, b, weight }; }),
    minimising: true,
    note: problem.objective.sense === 'maximise' ? 'The problem maximises; the cost below is its negative, because the circuit minimises.' : 'The problem minimises, as the cost does.',
  };
}

/** The objective, evaluated directly on an assignment of 0/1 — the thing the cost must agree with. */
export function objectiveAt(problem, assignment) {
  const sense = problem.objective.sense === 'maximise' ? -1 : 1;
  let total = 0;
  for (const term of problem.objective.terms || []) {
    const vars = term.variables || [];
    let product = 1;
    for (const v of vars) product *= assignment[v] ? 1 : 0;
    total += Number(term.weight) * sense * product;
  }
  return total;
}

/** The cost, evaluated on the same assignment, through the Ising form the circuit will encode. */
export function costAt(cost, assignment) {
  const z = cost.variables.map((n) => (assignment[n] ? -1 : 1));      // x = 1 → z = -1
  let total = cost.constant;
  for (let i = 0; i < z.length; i++) total += cost.field[i] * z[i];
  for (const { a, b, weight } of cost.couplings) total += weight * z[a] * z[b];
  return total;
}

/**
 * Check the mapping exhaustively, for problems small enough to afford it.
 * Returns every assignment where the two disagree — empty means the transform is faithful.
 */
export function checkMapping(problem, cost, { upTo = 16 } = {}) {
  const names = cost.variables;
  if (names.length > upTo) return { checked: 0, exhaustive: false, disagreements: [], why: `${names.length} variables is too many to check exhaustively; the limit here is ${upTo}` };
  const disagreements = [];
  const total = 2 ** names.length;
  for (let bits = 0; bits < total; bits++) {
    const assignment = Object.fromEntries(names.map((n, i) => [n, Boolean((bits >> i) & 1)]));
    const direct = objectiveAt(problem, assignment);
    const viaCost = costAt(cost, assignment);
    if (Math.abs(direct - viaCost) > 1e-9) disagreements.push({ assignment, objective: direct, cost: viaCost });
  }
  return {
    checked: total, exhaustive: true, disagreements,
    why: disagreements.length ? `${disagreements.length} of ${total} assignments disagree` : `all ${total} assignments agree, so the circuit encodes the problem that was asked`,
  };
}

/**
 * A ProblemIR becomes a CircuitIR: the QAOA ansatz for that cost, with its parameters named and
 * still unbound, and the problem it came from recorded on it.
 */
export function problemToCircuit(problem, { layers = 1, tenant = problem.tenant } = {}) {
  must('ProblemIR', problem);
  const cost = costOf(problem);
  const n = cost.variables.length;
  const ops = [];
  for (let q = 0; q < n; q++) ops.push({ gate: 'h', qubits: [q] });   // the even mixture to start from
  const parameters = [];
  for (let layer = 0; layer < layers; layer++) {
    const gamma = `gamma${layer}`;
    const beta = `beta${layer}`;
    parameters.push(gamma, beta);
    for (const { a, b, weight } of cost.couplings) {
      ops.push({ gate: 'cx', qubits: [a, b] });
      ops.push({ gate: 'rz', qubits: [b], params: [`${gamma} * ${2 * weight}`] });
      ops.push({ gate: 'cx', qubits: [a, b] });
    }
    for (let q = 0; q < n; q++) if (cost.field[q] !== 0) ops.push({ gate: 'rz', qubits: [q], params: [`${gamma} * ${2 * cost.field[q]}`] });
    for (let q = 0; q < n; q++) ops.push({ gate: 'rx', qubits: [q], params: [`${beta} * 2`] });
  }
  const circuit = must('CircuitIR', {
    tenant, at: now(), qubits: n, clbits: n, ops, parameters,
    from: `ProblemIR ${problem.id}`,
  });
  return {
    circuit,
    cost,
    mapping: checkMapping(problem, cost),
    reading: `${problem.id} became a ${n}-qubit circuit of ${ops.length} operations with ${parameters.length} parameter(s) still unbound. `
      + `The constant term (${cost.constant}) is not on the circuit: it shifts every energy equally and is added back when the answer is read.`,
  };
}

/**
 * The other direction, as far as it honestly goes: what a circuit says about itself. A circuit
 * cannot be turned back into a business problem — that information is not in it — so this returns
 * what is there and says what is not.
 */
export function describeCircuit(circuit) {
  must('CircuitIR', circuit);
  const gates = {};
  for (const op of circuit.ops) gates[op.gate] = (gates[op.gate] || 0) + 1;
  const twoQubit = circuit.ops.filter((o) => (o.qubits || []).length === 2).length;
  return {
    qubits: circuit.qubits,
    operations: circuit.ops.length,
    gates,
    twoQubit,
    parameters: circuit.parameters || [],
    from: circuit.from || null,
    whatIsNotHere: 'The objective, the constraints and the data are not in a circuit. Only the ProblemIR this one names can say what it was for.',
  };
}

/** A problem the tests and the UI can both use: max-cut on a small graph, as weighted terms. */
export function maxCut(edges, { tenant = 'local', id = newId('problem') } = {}) {
  const names = [...new Set(edges.flatMap(([a, b]) => [a, b]))];
  // cut = Σ (x_a + x_b - 2 x_a x_b), maximised
  const terms = [];
  for (const [a, b, w = 1] of edges) {
    terms.push({ variables: [a], weight: w });
    terms.push({ variables: [b], weight: w });
    terms.push({ variables: [a, b], weight: -2 * w });
  }
  return must('ProblemIR', {
    tenant, at: now(), id, kind: 'optimisation',
    objective: { sense: 'maximise', of: 'the weight of the edges cut', terms },
    variables: names.map((name) => ({ name, domain: 'binary' })),
    constraints: [],
    data: [{ name: 'edges', rows: edges.length }],
    baseline: 'enumeration, which is exact at this size and is what the result is compared against',
  });
}
