/**
 * src/core/tools.js — one registry of pure computations shared by the command
 * line, the REST endpoint and the MCP server. No tool touches files or the network.
 */
import { Circuit } from './circuit.js';
import { fromQasm } from './qasm.js';
import { routeRun } from './matrix_advanced.js';
import { exportCircuit } from './exporters.js';
import { transpile } from './transpiler.js';
import { listAlgorithms, buildAlgorithm } from './algorithms.js';
import { solve } from './optimize.js';
import { solveMolecule } from './chemistry.js';
import { cutSimulate, pauliPropagate } from './cutting.js';

/** Accept circuit JSON, a JSON string, or OpenQASM 2/3 text. */
export function toCircuit(value) {
  if (!value) throw new Error('A circuit is required (circuit JSON or OpenQASM text)');
  if (typeof value === 'string') value = value.trim().startsWith('{') ? JSON.parse(value) : fromQasm(value);
  const c = Circuit.from(value.circuit || value);
  c.validate();
  return c.toJSON();
}
const str = { type: 'string' }, int = { type: 'integer' }, obj = { type: 'object' };
const circuit = { description: 'Circuit JSON object or OpenQASM 2/3 text' };
const tool = (description, properties, required, run) => ({ description, inputSchema: { type: 'object', properties, required }, run });

export const TOOLS = {
  run_circuit: tool('Simulate a circuit; picks an exact backend and reports which one ran.', { circuit, shots: int, seed: int, allow_approximate: { type: 'boolean' } }, ['circuit'],
    (a) => { const r = routeRun(toCircuit(a.circuit), { shots: a.shots ?? 1024, seed: a.seed ?? 1, allowApproximate: !!a.allow_approximate }); const { state, ...rest } = r; return rest; }),
  export_circuit: tool('Convert a circuit to another format (qasm2, qasm3, qiskit, cirq, braket, pennylane, qsharp, quil, cudaq, ionq, stim, latex, json).', { circuit, format: str }, ['circuit', 'format'],
    (a) => exportCircuit(toCircuit(a.circuit), a.format)),
  transpile_circuit: tool('Transpile a circuit for a built-in device model.', { circuit, options: obj }, ['circuit'],
    (a) => transpile(Circuit.from(toCircuit(a.circuit)), a.options || {})),
  list_algorithms: tool('List the built-in algorithm templates and their parameters.', {}, [],
    () => listAlgorithms().map(({ id, name, category, params }) => ({ id, name, category, params }))),
  build_algorithm: tool('Build a circuit from an algorithm template.', { id: str, params: obj }, ['id'],
    (a) => buildAlgorithm(a.id, { ...Object.fromEntries((listAlgorithms().find(x => x.id === a.id)?.params || []).map(p => [p.name, p.default])), ...(a.params || {}) })),
  solve_optimization: tool('Solve knapsack, maxcut, portfolio, rostering, vehicle routing, job shop, power flow or a linear programme, classical baseline first.', { kind: str, input: obj, options: obj }, ['kind', 'input'],
    (a) => solve(a.kind, a.input, a.options || {})),
  solve_molecule: tool('Teaching-scale electronic structure (STO-3G, H to Ne).', { molecule: { description: 'Built-in name such as H2 or an XYZ block' }, options: obj }, ['molecule'],
    (a) => solveMolecule(a.molecule, a.options || {})),
  cut_simulate: tool('Exact amplitudes by splitting the register and summing paths.', { circuit, split: int, bitstrings: { type: 'array', items: str } }, ['circuit'],
    (a) => cutSimulate(toCircuit(a.circuit), { split: a.split, bitstrings: a.bitstrings })),
  pauli_expectation: tool('Expectation value of a Pauli observable by back-propagation.', { circuit, observable: { type: 'object', description: '{"Z0 Z5": 1}' }, threshold: { type: 'number' } }, ['circuit', 'observable'],
    (a) => pauliPropagate(toCircuit(a.circuit), a.observable, { threshold: a.threshold || 0 })),
};

/** JSON-safe copy: BigInt → string, typed arrays → arrays, functions dropped. */
export function plain(v) {
  return v === undefined ? null : JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : ArrayBuffer.isView(x) ? Array.from(x) : x instanceof Map ? Object.fromEntries(x) : x)));
}
export async function runTool(name, args = {}) {
  if (!Object.hasOwn(TOOLS, name)) throw new Error(`Unknown tool "${name}". Available: ${Object.keys(TOOLS).join(', ')}`);
  for (const key of TOOLS[name].inputSchema.required) if (args[key] === undefined) throw new Error(`Missing argument "${key}"`);
  return plain(await TOOLS[name].run(args));
}
