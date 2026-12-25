/**
 * The shape of a parameterised circuit, worked out from a few choices. Kept apart from the page so
 * the same function can be read by a test, by the command line, or by anything else that needs it.
 * No browser API is touched here.
 */
/** Build a parameterised circuit from the choices on the Designer bench. */
export function buildPqc({ qubits, layers, rotations, entangler, reupload, features }) {
  const ops = [];
  const names = [];
  let p = 0;
  const param = () => { const n = `θ${p++}`; names.push(n); return n; };
  for (let l = 0; l < layers; l++) {
    if (reupload) {
      for (let q = 0; q < qubits; q++) ops.push({ gate: 'ry', qubits: [q], params: [`x${q % features}`] });
    }
    for (let q = 0; q < qubits; q++) {
      for (const g of rotations) ops.push({ gate: g, qubits: [q], params: [param()] });
    }
    if (entangler === 'line') {
      for (let q = 0; q + 1 < qubits; q++) ops.push({ gate: 'cx', qubits: [q, q + 1] });
    } else if (entangler === 'ring') {
      for (let q = 0; q < qubits; q++) ops.push({ gate: 'cx', qubits: [q, (q + 1) % qubits] });
    } else if (entangler === 'all') {
      for (let a = 0; a < qubits; a++) for (let b = a + 1; b < qubits; b++) ops.push({ gate: 'cz', qubits: [a, b] });
    } else if (entangler === 'brick') {
      for (let q = l % 2; q + 1 < qubits; q += 2) ops.push({ gate: 'cx', qubits: [q, q + 1] });
    }
  }
  const inputs = reupload ? Array.from({ length: features }, (_, i) => `x${i}`) : [];
  return {
    circuit: { qubits, ops },
    parameters: names,
    inputs,
    gates: ops.length,
    two_qubit_gates: ops.filter((o) => o.qubits.length === 2).length,
    depth_estimate: layers * (rotations.length + (entangler === 'all' ? qubits - 1 : 1) + (reupload ? 1 : 0)),
  };
}

/** What the designer offers, in the order the page shows them. */
export const ENTANGLERS = ['line', 'ring', 'brick', 'all', 'none'];
export const ROTATION_SETS = [['ry'], ['rx', 'ry'], ['ry', 'rz'], ['rx', 'ry', 'rz']];
