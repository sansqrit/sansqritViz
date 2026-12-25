/** Tutorial lessons. Each check simulates the reader's circuit; nothing is matched as text. */
const HEADER = (n) => `OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[${n}];\n`;
const amp = (st, i) => [st[2 * i], st[2 * i + 1]];
const near = (a, b) => Math.abs(a - b) < 1e-6;
/** State equality up to a global phase. */
const same = (st, want) => {
  let re = 0, im = 0;
  want.forEach(([wr, wi], i) => { re += wr * st[2 * i] + wi * st[2 * i + 1]; im += wr * st[2 * i + 1] - wi * st[2 * i]; });
  return near(Math.hypot(re, im), 1);
};
const r = Math.SQRT1_2;

export const LESSONS = [
  { id: 'x', title: 'Flip a qubit', qubits: 1, text: 'A qubit starts in **|0⟩**. The `x` gate swaps |0⟩ and |1⟩.', task: 'leave the qubit in |1⟩.', starter: HEADER(1), solution: HEADER(1) + 'x q[0];\n', check: (st) => same(st, [[0, 0], [1, 0]]) },
  { id: 'h', title: 'Superposition', qubits: 1, text: 'The `h` gate turns |0⟩ into an equal mix of |0⟩ and |1⟩. Measuring it gives each with probability one half.', task: 'make both outcomes equally likely.', starter: HEADER(1), solution: HEADER(1) + 'h q[0];\n', check: (st, p) => near(p[0], 0.5) },
  { id: 'phase', title: 'Phase matters', qubits: 1, text: '|+⟩ and |−⟩ give the same measurement odds but are different states: they differ by a **phase**. `z` changes the sign of the |1⟩ part.', task: 'prepare |−⟩ = (|0⟩ − |1⟩)/√2.', starter: HEADER(1) + 'h q[0];\n', solution: HEADER(1) + 'h q[0];\nz q[0];\n', check: (st) => same(st, [[r, 0], [-r, 0]]) },
  { id: 'interfere', title: 'Interference', qubits: 1, text: 'Two Hadamards cancel. Put a phase flip between them and the amplitudes add up differently.', task: 'end in |1⟩ using only `h` and `z` gates.', starter: HEADER(1), solution: HEADER(1) + 'h q[0];\nz q[0];\nh q[0];\n', check: (st, p, c) => near(p[1], 1) && c.ops.every(o => o.gate === 'h' || o.gate === 'z') },
  { id: 'bell', title: 'Entanglement', qubits: 2, text: 'A `cx` flips its target when its control is 1. Applied to a superposed control it creates a **Bell pair**: neither qubit has a state of its own.', task: 'prepare (|00⟩ + |11⟩)/√2.', starter: HEADER(2), solution: HEADER(2) + 'h q[0];\ncx q[0],q[1];\n', check: (st) => same(st, [[r, 0], [0, 0], [0, 0], [r, 0]]) },
  { id: 'ghz', title: 'Three-way entanglement', qubits: 3, text: 'A **GHZ state** extends the Bell pair to more qubits.', task: 'prepare (|000⟩ + |111⟩)/√2.', starter: HEADER(3), solution: HEADER(3) + 'h q[0];\ncx q[0],q[1];\ncx q[1],q[2];\n', check: (st, p) => near(p[0], 0.5) && near(p[7], 0.5) && near(amp(st, 0)[0] * amp(st, 7)[0] + amp(st, 0)[1] * amp(st, 7)[1], 0.5) },
  { id: 'kickback', title: 'Phase kickback', qubits: 2, text: 'When the target of a controlled gate is one of its eigenstates, the phase appears on the **control**. Prepare the target in |−⟩ and apply `cx`.', task: 'with the target (q1) in |−⟩, make the control (q0) read 1 with certainty. Do not use `x` or `z` on q0.', starter: HEADER(2) + 'x q[1];\nh q[1];\n', solution: HEADER(2) + 'x q[1];\nh q[1];\nh q[0];\ncx q[0],q[1];\nh q[0];\n', check: (st, p, c) => near(p[1] + p[3], 1) && c.ops.every(o => !(o.qubits.length === 1 && o.qubits[0] === 0 && (o.gate === 'x' || o.gate === 'z'))) },
  { id: 'grover', title: 'Grover search on 2 qubits', qubits: 2, text: 'An **oracle** marks the answer with a minus sign; the **diffusion** step turns that sign into probability. For 4 items one round finds it exactly. `cz` marks |11⟩.', task: 'find |11⟩ with certainty using superposition, an oracle and diffusion.', starter: HEADER(2) + 'h q[0];\nh q[1];\ncz q[0],q[1];\n', solution: HEADER(2) + 'h q[0];\nh q[1];\ncz q[0],q[1];\nh q[0];\nh q[1];\nz q[0];\nz q[1];\ncz q[0],q[1];\nh q[0];\nh q[1];\n', check: (st, p) => near(p[3], 1) },
  { id: 'superdense', title: 'Superdense coding', qubits: 2, text: 'With a shared Bell pair, gates on **one** qubit can select any of four distinguishable states, so one qubit carries two bits.', task: 'encode the message 11: act on q0 with `z` and `x` between making and undoing the pair, so that both qubits read 1.', starter: HEADER(2) + 'h q[0];\ncx q[0],q[1];\n// encode on q[0] here\ncx q[0],q[1];\nh q[0];\n', solution: HEADER(2) + 'h q[0];\ncx q[0],q[1];\nz q[0];\nx q[0];\ncx q[0],q[1];\nh q[0];\n', check: (st, p) => near(p[3], 1) },
  { id: 'qft', title: 'Quantum Fourier transform', qubits: 2, text: 'The **QFT** turns a basis state into evenly weighted amplitudes whose phases rotate at a rate set by the input. For input |01⟩ on two qubits the phases are 1, i, −1, −i.', task: 'starting from x q[0], produce (|00⟩ + i|01⟩ − |10⟩ − i|11⟩)/2.', starter: HEADER(2) + 'x q[0];\n', solution: HEADER(2) + 'x q[0];\nh q[1];\ncu1(pi/2) q[0],q[1];\nh q[0];\nswap q[0],q[1];\n', check: (st) => same(st, [[0.5, 0], [0, 0.5], [-0.5, 0], [0, -0.5]]) },
];

export function checkLesson(lesson, circuit, { sv }) {
  if (circuit.qubits !== lesson.qubits) return { ok: false, probabilities: [], message: `This lesson uses ${lesson.qubits} qubit(s); your circuit has ${circuit.qubits}.` };
  const unitary = { ...circuit, ops: circuit.ops.filter(o => o.gate !== 'measure' && o.gate !== 'barrier') };
  const st = sv.evolve(unitary).state, p = Array.from(sv.probabilities(st));
  const ok = !!lesson.check(st, p, unitary);
  return { ok, probabilities: p, message: ok ? 'Correct.' : 'Not yet. Compare the probabilities below with the task.' };
}
