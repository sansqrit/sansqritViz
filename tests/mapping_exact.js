/** tests/mapping_exact.js - the optimal small-circuit mapper, and routing by moving qubits. */
import assert from 'node:assert/strict';
import { mapExact, interactionList, compareWithHeuristic, countInjections, injections, BOUNDS, ExactMappingError } from '../src/core/mapping_exact.js';
import { planMoves, moveProfileFor, validateMoves, compareWithSwaps, MOVE_PROFILES, MoveRoutingError } from '../src/core/move_routing.js';
import { transpile } from '../src/core/transpiler.js';
import { getDevice, distanceMatrix } from '../src/core/devices.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

/** How many swaps a transpiled circuit really used: each swap becomes three entangling gates. */
const swapsUsed = (result) => Math.round((result.metrics.after.twoQubit - result.metrics.before.twoQubit) / 3);

await check('an instance that needs no swaps is proved to need none', () => {
  const line = getDevice('line-5');
  const out = mapExact({ qubits: 5, ops: [{ gate: 'cx', qubits: [0, 4] }, { gate: 'cx', qubits: [1, 3] }, { gate: 'cx', qubits: [0, 2] }] }, line);
  assert.equal(out.certificate, 'optimal');
  assert.equal(out.swapCount, 0, out.reading);
  assert.match(out.why, /every one of the 120 initial placements was searched/);
  // the routed circuit really is on couplers
  const dist = distanceMatrix(line);
  for (const op of out.circuit.ops) if (op.qubits.length === 2) assert.equal(dist[op.qubits[0]][op.qubits[1]], 1, `${op.gate} on ${op.qubits} is on a coupler`);
});

await check('a star on a line needs swaps, and the optimum is proved', () => {
  const line = getDevice('line-5');
  const star = { qubits: 5, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [0, 2] }, { gate: 'cx', qubits: [0, 3] }, { gate: 'cx', qubits: [0, 4] }] };
  const out = mapExact(star, line);
  assert.equal(out.certificate, 'optimal');
  assert.equal(out.swapCount, 2, out.reading);
  const dist = distanceMatrix(line);
  for (const op of out.circuit.ops) if (op.qubits.length === 2) assert.equal(dist[op.qubits[0]][op.qubits[1]], 1);

  // and the heuristic router is measured against it rather than trusted
  const heuristic = transpile(star, { target: line, seed: 1, level: 2 });
  const comparison = compareWithHeuristic(out, swapsUsed(heuristic));
  assert.equal(comparison.comparable, true);
  assert.ok(comparison.excess >= 0, 'the heuristic cannot beat a proved optimum');
  console.log(`     ${out.reading} ${comparison.reading}`);
});

await check('a fixed layout is answered for that layout, and says so', () => {
  const line = getDevice('line-5');
  const star = { qubits: 5, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [0, 2] }, { gate: 'cx', qubits: [0, 3] }, { gate: 'cx', qubits: [0, 4] }] };
  const out = mapExact(star, line, { initialLayout: [0, 1, 2, 3, 4] });
  assert.equal(out.certificate, 'optimal-for-layout');
  assert.match(out.why, /not over all layouts/);
  assert.ok(out.swapCount >= 2, `with the identity layout it needs at least the global optimum (${out.swapCount})`);
});

await check('an instance outside the bounds is refused, not quietly turned into a heuristic', () => {
  const grid = getDevice('grid-9');
  const wide = { qubits: 9, ops: [{ gate: 'cx', qubits: [0, 8] }] };
  const out = mapExact(wide, grid);
  assert.equal(out.certificate, 'too-big');
  assert.match(out.reading, /Use the heuristic router/);
  assert.equal(out.swaps, null);

  const many = { qubits: 4, ops: Array.from({ length: BOUNDS.twoQubitGates + 1 }, (_, i) => ({ gate: 'cx', qubits: [i % 3, (i % 3) + 1] })) };
  assert.equal(mapExact(many, getDevice('line-5')).certificate, 'too-big');
  assert.throws(() => interactionList({ qubits: 3, ops: [{ gate: 'ccx', qubits: [0, 1, 2] }] }), ExactMappingError);
});

await check('the placement count is the real count, and every placement is distinct', () => {
  assert.equal(countInjections(5, 5), 120);
  assert.equal(countInjections(3, 5), 60);
  const all = [...injections(3, 4)];
  assert.equal(all.length, 24);
  assert.equal(new Set(all.map((p) => p.join(','))).size, 24);
  for (const p of all) assert.equal(new Set(p).size, p.length, 'no two logical qubits share a physical one');
});

await check('ions shuttle, atoms move, and each plan obeys its own model', () => {
  const ion = planMoves({ qubits: 4, ops: [{ gate: 'rxx', qubits: [0, 3], params: [0.5] }, { gate: 'rxx', qubits: [1, 2], params: [0.5] }] }, { device: 'ion-11' });
  assert.equal(ion.profile.kind, 'shuttle');
  assert.ok(ion.moves.every((m) => m.kind === 'shuttle'));
  assert.deepEqual(validateMoves(ion), [], 'the plan is legal under the model it names');
  assert.ok(ion.moves.length >= 4, 'both ions of both gates had to be shuttled in');
  assert.match(ion.profile.note, /not a model of a vendor machine/);

  const atoms = planMoves({ qubits: 4, ops: [{ gate: 'cz', qubits: [0, 3] }, { gate: 'cz', qubits: [1, 2] }] }, { device: 'atom-grid-100' });
  assert.equal(atoms.profile.kind, 'atom-move');
  assert.ok(atoms.moves.every((m) => m.kind === 'atom-move'));
  assert.deepEqual(validateMoves(atoms), []);
  for (const m of atoms.moves) {
    assert.ok(m.to.row >= 0 && m.to.row < MOVE_PROFILES['tweezer-grid'].rows, 'the atom lands on the grid');
    assert.ok(m.sites >= 1 && m.ns === m.sites * MOVE_PROFILES['tweezer-grid'].moveNs, 'and its time is its distance');
  }
  console.log(`     ${ion.reading.slice(0, 120)} / ${atoms.reading.slice(0, 90)}`);
});

await check('an architecture with no move model is refused by name', () => {
  for (const [device, pattern] of [['line-5', /fixed couplers/], ['ideal-32', /fully connected/]]) {
    assert.throws(() => planMoves({ qubits: 2, ops: [{ gate: 'cx', qubits: [0, 1] }] }, { device }), (e) => e instanceof MoveRoutingError && e.refused && pattern.test(e.message));
  }
  assert.throws(() => moveProfileFor('line-5'), /route it with SWAPs/);

  // a model that is not marked validated gets no moves either
  const sketch = { id: 'sketch', family: 'trapped-ion', kind: 'shuttle', validated: false, zones: [], adjacency: [], shuttleNs: 1, gateNs: 1, note: 'a sketch' };
  assert.throws(() => planMoves({ qubits: 2, ops: [{ gate: 'cx', qubits: [0, 1] }] }, { profile: sketch, device: 'line-5' }), MoveRoutingError);

  // and a plan whose moves break the model is caught by the validator
  const bad = { profile: { id: 'tweezer-grid' }, moves: [{ kind: 'atom-move', from: { row: 0, col: 0 }, to: { row: 99, col: 0 }, sites: 99, ns: 1 }] };
  assert.ok(validateMoves(bad).some((p) => /off the 4×4 grid/.test(p)));
  const wrongKind = { profile: { id: 'linear-trap-2zone' }, moves: [{ kind: 'atom-move', from: 'store', to: 'gate', ns: 20000 }] };
  assert.ok(validateMoves(wrongKind).some((p) => /no meaning in a trap/.test(p)));
});

await check('a trap that is too small, and a grid that is too full, both say so', () => {
  assert.throws(() => planMoves({ qubits: 9, ops: [] }, { device: 'ion-11' }), /storage zone holds 8 ions/);
  assert.throws(() => planMoves({ qubits: 17, ops: [] }, { device: 'atom-grid-100' }), /grid has 16 sites/);
  const plan = planMoves({ qubits: 3, ops: [{ gate: 'cz', qubits: [0, 2] }] }, { device: 'atom-24' });
  assert.equal(compareWithSwaps(plan, 2).swapCount, 2);
  assert.match(compareWithSwaps(plan, 2).reading, /not interchangeable/);
});

console.log(failed ? `${failed} mapping checks failed` : `all ${passed} mapping checks passed`);
process.exit(failed ? 1 : 0);
