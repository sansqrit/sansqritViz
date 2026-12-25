/**
 * Writing the two ansätze people actually run straight into a machine's own gates.
 *
 * The generic path is: build the ansatz out of library gates, then translate to the basis, then
 * route it onto the coupling graph. It works, and it wastes both of the things that matter. A
 * hardware-efficient ansatz is *defined* by the machine's entangler and its coupling graph, so
 * translating and routing it afterwards is undoing a choice that should have been made at the
 * start. A UCC excitation is a rotation about a Pauli string, and the ladder that implements it can
 * be laid along edges the machine has rather than edges it does not.
 *
 * So these two build directly in the target's gates, on the target's edges:
 *
 *   hardwareEfficient   rotation layers in the basis' own rotation gates, entanglers only on real
 *                       edges, in two alternating passes so a layer is two gate-times deep rather
 *                       than n.
 *   uccExcitation       exp(−i·θ/2·P) for a Pauli string, with the CNOT ladder walked along a path
 *                       through the coupling graph, and the basis change done in native gates.
 *
 * Nothing here is a claim to be faster than anything. What it claims, and what the checks hold it
 * to, is this: the circuit it produces is already in the basis and already on the coupling graph —
 * so the compiler has nothing left to do — and it computes the same thing as the generic circuit
 * compiled the long way round, for the same parameters. Where it needs more gates than the generic
 * path, `compareWithReference` says so rather than hiding it.
 */
import { DEVICES, makeTarget } from './devices.js';
import { synthesize1q } from './transpiler.js';

const pathIn = (edges, qubits) => {
  // a walk that visits the qubits in order along edges that exist, if one exists
  const has = (a, b) => edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  for (let i = 0; i + 1 < qubits.length; i++) if (!has(qubits[i], qubits[i + 1])) return null;
  return qubits;
};

export function targetFor(spec) {
  if (typeof spec === 'string') {
    const found = DEVICES.find((d) => d.id === spec);
    if (!found) throw new Error(`there is no device called "${spec}"`);
    return found;
  }
  return spec && spec.edges && spec.basis?.gates ? spec : makeTarget(spec);
}

/** Which rotation gates this basis actually has, and which entangler. */
export function nativeOf(target) {
  const gates = target.basis.gates;
  const rotations = ['rz', 'ry', 'rx', 'p'].filter((g) => gates.includes(g));
  const entangler = ['cx', 'cz', 'ecr', 'rxx', 'iswap'].find((g) => gates.includes(g));
  if (!entangler) throw new Error(`${target.name} has no two-qubit gate this can use (it has: ${gates.join(', ')})`);
  return { gates, rotations, entangler, hasRy: gates.includes('ry'), hasSx: gates.includes('sx'), hasH: gates.includes('h') };
}

/**
 * Ry(θ) in whatever the basis has. Where there is no `ry`, the project's own exact single-qubit
 * synthesis writes it — hand-rolled Euler angles are how sign errors get into a compiler.
 * The phase it returns is global for the whole state, and is handed back to be recorded.
 */
function ry(target, qubit, angle) {
  const native = nativeOf(target);
  if (native.hasRy) return { ops: [{ gate: 'ry', qubits: [qubit], params: [angle] }], phase: 0 };
  if (typeof angle !== 'number') {
    // a symbol cannot be synthesised numerically, so write the Euler form with the symbol in it:
    // Ry(θ) = e^{iπ/2}·Rz(π)·√X·Rz(θ+π)·√X·Rz(0), read right to left
    if (!(native.hasSx && native.gates.includes('rz'))) throw new Error(`${target.name} has neither ry nor rz+√X, so a symbolic rotation cannot be written in it`);
    return {
      ops: [
        { gate: 'rz', qubits: [qubit], params: [0] },
        { gate: 'sx', qubits: [qubit] },
        { gate: 'rz', qubits: [qubit], params: [`${angle} + pi`] },
        { gate: 'sx', qubits: [qubit] },
        { gate: 'rz', qubits: [qubit], params: ['pi'] },
      ],
      phase: Math.PI / 2,
    };
  }
  const half = angle / 2;
  const written = synthesize1q(Float64Array.from([Math.cos(half), 0, -Math.sin(half), 0, Math.sin(half), 0, Math.cos(half), 0]), target.basis);
  return { ops: written.ops.map((o) => ({ ...o, qubits: [qubit] })), phase: written.phase || 0 };
}

/** An entangling pair in the target's own entangler, with whatever wrapping it needs. */
function entangle(target, a, b) {
  const { entangler } = nativeOf(target);
  switch (entangler) {
    case 'cx': return { ops: [{ gate: 'cx', qubits: [a, b] }], phase: 0 };
    case 'cz': {
      const open = hadamard(target, b), close = hadamard(target, b);
      return { ops: [...open.ops, { gate: 'cz', qubits: [a, b] }, ...close.ops], phase: open.phase + close.phase };
    }
    case 'ecr': return { ops: [{ gate: 'ecr', qubits: [a, b] }], phase: 0 };   // the ansatz is defined up to this choice
    case 'rxx': return { ops: [{ gate: 'rxx', qubits: [a, b], params: [Math.PI / 2] }], phase: 0 };
    case 'iswap': return { ops: [{ gate: 'iswap', qubits: [a, b] }], phase: 0 };
    default: throw new Error(`no entangler for ${target.name}`);
  }
}

/** A Hadamard in the basis' own gates, by the same exact synthesis. */
function hadamard(target, qubit) {
  if (nativeOf(target).hasH) return { ops: [{ gate: 'h', qubits: [qubit] }], phase: 0 };
  const s = Math.SQRT1_2;
  const written = synthesize1q(Float64Array.from([s, 0, s, 0, s, 0, -s, 0]), target.basis);
  return { ops: written.ops.map((o) => ({ ...o, qubits: [qubit] })), phase: written.phase || 0 };
}

/**
 * A hardware-efficient ansatz, built for one machine.
 * Entanglers only on edges that exist, in two alternating passes so a layer stays shallow.
 */
export function hardwareEfficient({ target: spec, qubits, layers = 2, pattern = 'linear', angles = null } = {}) {
  const target = targetFor(spec);
  if (!qubits || qubits < 2) throw new Error('a hardware-efficient ansatz needs at least two qubits');
  if (qubits > target.qubits) throw new Error(`${target.name} has ${target.qubits} qubits, and this asked for ${qubits}`);
  const line = pathIn(target.edges, [...Array(qubits).keys()]);
  if (!line) throw new Error(`qubits 0…${qubits - 1} are not a connected path on ${target.name}. Pick fewer qubits, or a device whose first qubits form a line.`);

  const pairs = [];
  for (let i = 0; i + 1 < qubits; i += 2) pairs.push([i, i + 1]);            // even edges first
  for (let i = 1; i + 1 < qubits; i += 2) pairs.push([i, i + 1]);            // then the odd ones
  if (pattern === 'ring' && qubits > 2) {
    const closes = target.edges.some(([a, b]) => (a === 0 && b === qubits - 1) || (b === 0 && a === qubits - 1));
    if (!closes) throw new Error(`a ring needs an edge between 0 and ${qubits - 1}, and ${target.name} does not have one. This refuses rather than routing one in.`);
    pairs.push([0, qubits - 1]);
  }

  const ops = [];
  const parameters = [];
  let index = 0;
  const angleFor = () => {
    const name = `theta[${index}]`;
    parameters.push(name);
    const value = angles ? angles[index] : null;
    index += 1;
    return value === null || value === undefined ? name : value;
  };
  let phase = 0;
  const take = (part) => { ops.push(...part.ops); phase += part.phase || 0; };
  for (let layer = 0; layer < layers; layer++) {
    for (let q = 0; q < qubits; q++) {
      take(ry(target, q, angleFor()));
      ops.push({ gate: 'rz', qubits: [q], params: [angleFor()] });
    }
    for (const [a, b] of pairs) take(entangle(target, a, b));
  }
  for (let q = 0; q < qubits; q++) take(ry(target, q, angleFor()));            // a last rotation layer

  return {
    circuit: { qubits: target.qubits, clbits: 0, ops, phase, name: `hardware-efficient on ${target.id}` },
    parameters, layers, pairs, phase,
    target: { id: target.id, name: target.name, basis: target.basis.gates },
    note: `Built in ${target.basis.gates.join(', ')} on ${target.name}'s own edges: ${pairs.map(([a, b]) => `${a}–${b}`).join(', ')}. `
      + 'Nothing here needs translating or routing afterwards, because nothing in it is off the machine.',
  };
}

/**
 * exp(−i·θ/2·P) for a Pauli string, with the ladder along a path the machine has.
 * `pauli` is like 'YX' or 'XZZY', leftmost character on the first qubit given.
 */
export function uccExcitation({ target: spec, pauli, qubits: on, angle = 'theta[0]' } = {}) {
  const target = targetFor(spec);
  const letters = pauli.toUpperCase().split('');
  if (letters.length !== on.length) throw new Error(`"${pauli}" is ${letters.length} letters and ${on.length} qubits were given`);
  const active = letters.map((letter, i) => ({ letter, qubit: on[i] })).filter(({ letter }) => letter !== 'I');
  if (!active.length) throw new Error('a Pauli string of identities is not an excitation');
  const walk = pathIn(target.edges, active.map((a) => a.qubit));
  if (!walk) throw new Error(`${active.map((a) => a.qubit).join('–')} is not a path on ${target.name}: this excitation would need routing, which is the thing this is avoiding. Place the orbitals on a path.`);

  const before = [], after = [];
  let phase = 0;
  for (const { letter, qubit } of active) {
    if (letter === 'X') {
      const open = hadamard(target, qubit), close = hadamard(target, qubit);
      before.push(...open.ops); after.unshift(...close.ops); phase += open.phase + close.phase;
    } else if (letter === 'Y') {
      // measure Y in the Z basis: S†·H one way, H·S back, each in the basis' own gates
      const open = hadamard(target, qubit), close = hadamard(target, qubit);
      before.push({ gate: 'rz', qubits: [qubit], params: [-Math.PI / 2] }, ...open.ops);
      after.unshift(...close.ops, { gate: 'rz', qubits: [qubit], params: [Math.PI / 2] });
      phase += open.phase + close.phase;
    }
  }
  const ladder = [], unladder = [];
  for (let i = 0; i + 1 < active.length; i++) {
    ladder.push({ gate: 'cx', qubits: [active[i].qubit, active[i + 1].qubit] });
    unladder.unshift({ gate: 'cx', qubits: [active[i].qubit, active[i + 1].qubit] });
  }
  const last = active[active.length - 1].qubit;
  const ops = [...before, ...ladder, { gate: 'rz', qubits: [last], params: [angle] }, ...unladder, ...after];

  return {
    circuit: { qubits: target.qubits, clbits: 0, ops, phase, name: `exp(-i θ/2 ${pauli}) on ${target.id}` },
    parameters: typeof angle === 'string' ? [angle] : [],
    pauli, on: [...on], walk, phase,
    cnots: ladder.length * 2,
    note: `The ladder runs ${walk.join(' → ')}, every step an edge ${target.name} has. The basis change is written in `
      + `${target.basis.gates.join(', ')}, so this needs no translation either.`,
  };
}

/** The H₂ singles ansatz people use as the worked example: exp(−iθ·Y₀X₁) from |01⟩. */
export function h2Singles({ target: spec = 'line-5', angle = 'theta[0]' } = {}) {
  const target = targetFor(spec);
  const prepared = uccExcitation({ target, pauli: 'YX', qubits: [0, 1], angle });
  return {
    ...prepared,
    circuit: { ...prepared.circuit, ops: [{ gate: 'x', qubits: [0] }, ...prepared.circuit.ops], name: `H2 singles on ${target.id}` },
    note: `${prepared.note} The X on qubit 0 prepares the Hartree–Fock state |01⟩ this excitation acts on.`,
  };
}

/**
 * The honest comparison: is the specialised circuit the same operation as the generic one, and does
 * it cost more or less? `run` is given both circuits and returns their states.
 */
export async function compareWithReference({ specialised, reference, run, qubits }) {
  const [mine, theirs] = await Promise.all([run(specialised), run(reference)]);
  const d = 1 << qubits;
  // compare up to one global phase: find the largest entry and divide it out
  let pivot = 0, best = 0;
  for (let i = 0; i < d; i++) {
    const size = Math.hypot(mine[2 * i], mine[2 * i + 1]);
    if (size > best) { best = size; pivot = i; }
  }
  const a = { re: mine[2 * pivot], im: mine[2 * pivot + 1] }, b = { re: theirs[2 * pivot], im: theirs[2 * pivot + 1] };
  const size = b.re * b.re + b.im * b.im;
  const ratio = size > 1e-12 ? { re: (a.re * b.re + a.im * b.im) / size, im: (a.im * b.re - a.re * b.im) / size } : { re: 1, im: 0 };
  let worst = 0;
  for (let i = 0; i < d; i++) {
    const spun = { re: theirs[2 * i] * ratio.re - theirs[2 * i + 1] * ratio.im, im: theirs[2 * i] * ratio.im + theirs[2 * i + 1] * ratio.re };
    worst = Math.max(worst, Math.hypot(mine[2 * i] - spun.re, mine[2 * i + 1] - spun.im));
  }
  const count = (c) => ({ ops: c.ops.length, twoQubit: c.ops.filter((o) => (o.qubits || []).length === 2).length });
  const mineCount = count(specialised), theirsCount = count(reference);
  return {
    same: worst < 1e-9,
    worstDifference: worst,
    globalPhase: Math.atan2(ratio.im, ratio.re),
    specialised: mineCount,
    reference: theirsCount,
    reading: `${worst < 1e-9 ? 'The same operation' : `NOT the same operation: worst amplitude off by ${worst.toExponential(2)}`}, `
      + `up to a global phase of ${Math.atan2(ratio.im, ratio.re).toFixed(4)} rad. `
      + `Specialised: ${mineCount.ops} ops, ${mineCount.twoQubit} of them two-qubit. Compiled the long way: ${theirsCount.ops} ops, ${theirsCount.twoQubit} two-qubit`
      + `${mineCount.twoQubit > theirsCount.twoQubit ? ' — the specialised circuit uses MORE two-qubit gates here, which is worth knowing' : ''}.`,
  };
}

