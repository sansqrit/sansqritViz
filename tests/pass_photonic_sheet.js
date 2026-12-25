/** tests/pass_photonic_sheet.js - the pass-order search, the photonic model, and async sheet jobs. */
import assert from 'node:assert/strict';
import { searchPassOrder, evaluateOrder, trainPredictor, evaluatePredictor, permutations, scoreCircuit, featuresOf, REORDERABLE, FEATURES, PassSearchError } from '../src/core/pass_search.js';
import { photonicCircuit, modeUnitary, checkUnitary, outputProbabilities, fockProbabilities, crossCheck, roundTrip, printPhotonic, parsePhotonic, conformance, permanent, outputPatterns, limits, PHOTONIC_PROFILES, LIMITS, PhotonicError } from '../src/core/photonic.js';
import { jobBook, recalculate, PENDING, ERROR, SheetJobError } from '../src/core/sheet_jobs.js';
import { run as runCircuit } from '../src/core/statevector.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

/** A deterministic circuit generator, so every number here is reproducible. */
const makeCircuit = (seed, qubits = 3, length = 22) => {
  let s = seed >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const ops = [];
  for (let i = 0; i < length; i++) {
    const roll = next();
    const q = Math.floor(next() * qubits);
    if (roll < 0.35) ops.push({ gate: ['h', 'x', 's', 't', 'sx'][Math.floor(next() * 5)], qubits: [q] });
    else if (roll < 0.65) ops.push({ gate: ['rx', 'ry', 'rz'][Math.floor(next() * 3)], qubits: [q], params: [Number((next() * 3).toFixed(4))] });
    else ops.push({ gate: 'cx', qubits: [q, (q + 1) % qubits] });
  }
  ops.push({ gate: 'rz', qubits: [0], params: [0.4] }, { gate: 'measure', qubits: [0], clbits: [0] });
  return { qubits, clbits: 1, ops };
};

/* ---------------------------------------------------------- pass search */

await check('a pass order is scored by transpiling it, and a non-equivalent one cannot win', () => {
  const circuit = makeCircuit(9);
  const one = evaluateOrder(circuit, REORDERABLE);
  assert.equal(one.failed, false, one.why);
  assert.equal(one.equivalent, true, `the default order is equivalence-checked: ${one.equivalenceWhy}`);
  assert.ok(one.score > 0 && Number.isFinite(one.score), `a real score (${one.score})`);
  assert.match(one.equivalenceWhy, /fidelity/);

  // the score is the measured circuit, not a guess
  const byHand = scoreCircuit(one.circuit);
  assert.equal(byHand.score, one.score);
  assert.equal(byHand.metrics.twoQubit, one.metrics.twoQubit);

  assert.throws(() => evaluateOrder(circuit, ['no-such-pass']), (e) => e instanceof PassSearchError && /not a pass of this transpiler/.test(e.message));
  assert.equal(permutations(['a', 'b', 'c']).length, 6);
  assert.equal(featuresOf(circuit).length, FEATURES.length);
});

await check('the search finds the best order it tried, and says it is no better when it is not', () => {
  // a circuit where the order changes the answer, and one where it does not
  const results = [5, 9, 13, 21].map((seed) => searchPassOrder(makeCircuit(seed)));
  for (const out of results) {
    assert.equal(out.best.equivalent, true, 'the winner is equivalence-checked');
    assert.ok(out.tried === out.total, 'with no budget the search is exhaustive');
    assert.ok(out.improvement >= 0, 'the best order is never worse than the default');
    assert.match(out.reading, /Every score here is a real transpilation/);
  }
  const improved = results.filter((r) => r.improvement > 0);
  assert.ok(improved.length >= 1, `on at least one circuit the order matters (${results.map((r) => r.improvement.toFixed(1)).join(', ')})`);
  assert.ok(results.some((r) => r.improvement === 0), 'and on at least one it does not, which is reported as no improvement rather than hidden');
  const best = improved[0];
  assert.ok(best.best.score < best.baseline.score);
  console.log(`     improvements over the default order, by circuit: ${results.map((r) => r.improvement.toFixed(1)).join(', ')} (best: ${best.best.order.join(' → ')})`);
});

await check('the cost model only chooses what to try first, and its effect is measured on held-out circuits', () => {
  const trained = trainPredictor([1, 2, 3, 4].map((s) => makeCircuit(s)), { passes: ['remove-identities', 'commutative-cancellation', 'fuse-1q', 'merge-rotations'] });
  assert.ok(trained.rows > 50, `${trained.rows} measured rows`);
  assert.ok(Number.isFinite(trained.trainRmse) && trained.trainRmse < 1.5, `the fit is a fit (${trained.trainRmse})`);
  assert.equal(trained.weights.length, trained.featureNames.length);
  assert.match(trained.reading, /never replaces a measurement/);

  const held = evaluatePredictor(trained.weights, [21, 22, 23].map((s) => makeCircuit(s)), { passes: ['remove-identities', 'commutative-cancellation', 'fuse-1q', 'merge-rotations'], budget: 6 });
  assert.equal(held.circuits, 3);
  assert.ok(['the model helped', 'the model made no difference on these circuits', 'the model did worse than trying orders as written'].includes(held.verdict));
  // whatever the verdict, the guided search's reported score is a real measurement
  for (const row of held.rows) assert.ok(row.guidedScore >= row.bestPossible - 1e-9, 'no search beats the exhaustive best');
  console.log(`     ${held.reading.slice(0, 220)}`);
});

/* ------------------------------------------------------------- photonic */

await check('the Hong-Ou-Mandel dip comes out of the permanent, not out of a table', () => {
  const hom = photonicCircuit({ modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: Math.PI / 4 }], input: [1, 1] });
  const out = outputProbabilities(hom);
  assert.equal(out.rows.length, 2, 'both photons leave together: [1,1] is suppressed');
  assert.deepEqual(out.rows.map((r) => r.pattern), [[2, 0], [0, 2]]);
  for (const row of out.rows) assert.ok(Math.abs(row.probability - 0.5) < 1e-12, `${row.pattern}: ${row.probability}`);
  assert.ok(Math.abs(out.total - 1) < 1e-12, 'and the probabilities sum to one');

  // an unbalanced splitter does NOT suppress it, which is how we know the dip is physics
  const unbalanced = photonicCircuit({ modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.3 }], input: [1, 1] });
  const other = outputProbabilities(unbalanced);
  const coincidence = other.rows.find((r) => r.pattern.join() === '1,1');
  assert.ok(coincidence && coincidence.probability > 0.1, `an unbalanced splitter gives coincidences (${coincidence?.probability})`);
  assert.ok(Math.abs(other.total - 1) < 1e-12);
});

await check('two independent routes give the same probabilities', () => {
  const cases = [
    photonicCircuit({ modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: Math.PI / 4 }], input: [1, 1] }),
    photonicCircuit({ modes: 4, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.6 }, { kind: 'phase', mode: 1, phi: 0.4 }, { kind: 'beamsplitter', modes: [1, 2], theta: Math.PI / 4 }, { kind: 'beamsplitter', modes: [2, 3], theta: 0.9 }, { kind: 'phase', mode: 3, phi: 1.1 }], input: [1, 1, 1, 0] }),
    photonicCircuit({ modes: 3, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.7 }, { kind: 'beamsplitter', modes: [1, 2], theta: 1.2 }, { kind: 'phase', mode: 2, phi: 0.3 }], input: [2, 0, 0] }),
    photonicCircuit({ modes: 4, elements: [{ kind: 'swap', modes: [0, 3] }, { kind: 'beamsplitter', modes: [1, 2], theta: 0.5, phi: 0.8 }], input: [1, 1, 0, 0] }),
  ];
  for (const circuit of cases) {
    const agreement = crossCheck(circuit);
    assert.equal(agreement.agree, true, agreement.reading);
    assert.ok(agreement.worst < 1e-12, `${circuit.modes} modes: worst difference ${agreement.worst}`);
    const sound = checkUnitary(modeUnitary(circuit), circuit.modes);
    assert.equal(sound.unitary, true, `the interferometer is unitary (worst ${sound.worst})`);
    assert.ok(Math.abs(outputProbabilities(circuit).total - 1) < 1e-10, 'the probabilities sum to one');
  }
  console.log(`     ${crossCheck(cases[1]).reading.slice(0, 190)}`);
});

await check('the permanent is the permanent, and its cost is capped rather than discovered', () => {
  // perm([[a,b],[c,d]]) = ad + bc, unlike the determinant
  const two = Float64Array.from([1, 0, 2, 0, 3, 0, 4, 0]);          // [[1,2],[3,4]]
  const [re, im] = permanent(two, 2);
  assert.ok(Math.abs(re - 10) < 1e-12 && Math.abs(im) < 1e-12, `1·4 + 2·3 = 10 (got ${re})`);
  // a 3×3 all-ones matrix has permanent 3! = 6
  const ones = new Float64Array(18);
  for (let i = 0; i < 9; i++) ones[2 * i] = 1;
  assert.ok(Math.abs(permanent(ones, 3)[0] - 6) < 1e-12, `3! = 6 (got ${permanent(ones, 3)[0]})`);
  // and a 4×4 all-ones has 4! = 24
  const ones4 = new Float64Array(32);
  for (let i = 0; i < 16; i++) ones4[2 * i] = 1;
  assert.ok(Math.abs(permanent(ones4, 4)[0] - 24) < 1e-10);
  // complex: perm([[i,1],[1,i]]) = i·i + 1·1 = 0
  const complex = Float64Array.from([0, 1, 1, 0, 1, 0, 0, 1]);
  const [cre, cim] = permanent(complex, 2);
  assert.ok(Math.abs(cre) < 1e-12 && Math.abs(cim) < 1e-12, `(${cre}, ${cim})`);

  assert.throws(() => permanent(new Float64Array(2 * 81), 9), (e) => e instanceof PhotonicError && /past this build's limit/.test(e.message));
  assert.throws(() => photonicCircuit({ modes: 20 }), /past this build's limit/);
  assert.throws(() => photonicCircuit({ modes: 3, input: [9, 0, 0] }), /past this build's limit/);
  assert.equal(outputPatterns(3, 2).length, 6, 'the patterns of 2 photons in 3 modes');
  assert.equal(outputPatterns(4, 3).length, 20);
});

await check('a photonic circuit round-trips, and a profile refuses what it cannot run', () => {
  const circuit = photonicCircuit({
    modes: 4,
    elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.6 }, { kind: 'phase', mode: 1, phi: 0.4 }, { kind: 'beamsplitter', modes: [1, 2], theta: Math.PI / 4, phi: 0.25 }, { kind: 'swap', modes: [0, 3] }],
    input: [1, 1, 0, 0],
  });
  const trip = roundTrip(circuit);
  assert.equal(trip.same, true, trip.differences.join('; '));
  assert.ok(trip.worstUnitaryDifference < 1e-12, 'and the unitary comes back identical');
  assert.match(trip.text, /^photonic 4 modes/);
  assert.throws(() => parsePhotonic('nonsense'), /does not start with/);
  assert.throws(() => parsePhotonic('photonic 3 modes\nteleport 1 2'), /not a line this reader knows/);

  // the mesh profile has no swap and only adjacent elements
  const mesh = conformance(circuit, 'nearest-neighbour-mesh');
  assert.equal(mesh.valid, false);
  assert.ok(mesh.problems.some((p) => /"swap" is not in this profile/.test(p)), mesh.problems.join('; '));
  assert.ok(mesh.problems.some((p) => /are not adjacent/.test(p)), mesh.problems.join('; '));
  assert.equal(conformance(circuit, 'linear-optical').valid, true);
  // too many modes for the mesh
  const wide = photonicCircuit({ modes: 10, elements: [{ kind: 'phase', mode: 9, phi: 0.1 }], input: [1, ...new Array(9).fill(0)] });
  assert.ok(conformance(wide, 'nearest-neighbour-mesh').problems.some((p) => /past this profile's 8/.test(p)));
  // and running against a profile the circuit fails is refused
  assert.throws(() => outputProbabilities(circuit, { profile: 'nearest-neighbour-mesh' }), /does not conform/);
  assert.throws(() => conformance(circuit, 'telepathy'), /Unknown photonic profile/);
  for (const profile of Object.values(PHOTONIC_PROFILES)) assert.ok(/Illustrative|not a vendor|not any machine/.test(profile.note), `${profile.id} says what it is`);
  assert.ok(limits().length >= 5 && limits().every((l) => l.why), 'the limits are listed with reasons');
  assert.ok(limits().some((l) => /has run on photonic hardware/.test(l.limit)));

  // bad elements are refused by name
  assert.throws(() => photonicCircuit({ modes: 3, elements: [{ kind: 'kerr', modes: [0, 1] }] }), /not an element of this model/);
  assert.throws(() => photonicCircuit({ modes: 3, elements: [{ kind: 'beamsplitter', modes: [0, 0], theta: 1 }] }), /two different modes/);
  assert.throws(() => photonicCircuit({ modes: 3, elements: [{ kind: 'beamsplitter', modes: [0, 1] }] }), /numeric theta/);
  assert.throws(() => photonicCircuit({ modes: 3, elements: [{ kind: 'phase', mode: 7, phi: 1 }] }), /a mode in 0…2/);
});

/* ---------------------------------------------------------- sheet jobs */

await check('a sheet formula returns a handle at once and never blocks', async () => {
  const book = jobBook({ run: async ({ args }) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [name, qubits, shots] = args;
    if (name !== 'ghz') throw new Error(`unknown circuit "${name}"`);
    const ops = [{ gate: 'h', qubits: [0] }];
    for (let q = 1; q < qubits; q++) ops.push({ gate: 'cx', qubits: [q - 1, q] });
    for (let q = 0; q < qubits; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] });
    return runCircuit({ qubits, clbits: qubits, ops }, { shots, seed: 7 });
  } });

  const started = Date.now();
  const handle = book.functions['SQV.SUBMIT']('ghz', 4, 512);
  assert.match(handle, /^job-\d+$/, 'a handle came back');
  assert.ok(Date.now() - started < 50, 'and it came back immediately');
  assert.equal(book.functions['SQV.RESULT'](handle, '0000'), PENDING, 'the result is pending, not zero');
  assert.ok(['queued', 'running'].includes(book.functions['SQV.STATUS'](handle)));

  // the same arguments give the same handle: a recalculating sheet does not requeue
  assert.equal(book.functions['SQV.SUBMIT']('ghz', 4, 512), handle);
  assert.equal(book.functions['SQV.SUBMIT']('ghz', 5, 512) === handle, false, 'different arguments are a different job');
  assert.equal(book.size(), 2);

  await book.settle();
  assert.equal(book.functions['SQV.STATUS'](handle), 'done');
  const zeros = book.functions['SQV.RESULT'](handle, '0000');
  const ones = book.functions['SQV.RESULT'](handle, '1111');
  assert.equal(zeros + ones, 512, `a GHZ gives only the two outcomes (${zeros} + ${ones})`);
  assert.equal(book.functions['SQV.RESULT'](handle, '0101'), 0, 'an outcome that never came up is zero, not an error');
  assert.ok(book.functions['SQV.ELAPSED'](handle) >= 0);
  console.log(`     a 4-qubit GHZ of 512 shots: ${zeros} zeros and ${ones} ones, ${book.functions['SQV.ELAPSED'](handle)} ms, with the sheet never blocked`);
});

await check('a failed job is an error with a reason, never a plausible number', async () => {
  const book = jobBook({ run: async ({ args }) => { if (args[0] === 'bad') throw new Error('that circuit has no definition'); return { counts: { '0': 10 } }; } });
  const bad = book.functions['SQV.SUBMIT']('bad');
  const good = book.functions['SQV.SUBMIT']('good');
  await book.settle();
  assert.equal(book.functions['SQV.STATUS'](bad), 'failed');
  assert.equal(book.functions['SQV.RESULT'](bad, '0'), ERROR, 'a failed job is #ERROR!, not 0');
  assert.equal(book.functions['SQV.WHY'](bad), 'that circuit has no definition');
  assert.equal(book.functions['SQV.RESULT'](good, '0'), 10);
  assert.equal(book.functions['SQV.STATUS']('job-does-not-exist'), ERROR);
  assert.equal(book.functions['SQV.RESULT']('job-does-not-exist'), ERROR);

  // the sheet is told when to recalculate rather than polling
  const seen = [];
  const stop = book.onChange((event) => seen.push(event.state));
  book.functions['SQV.SUBMIT']('another');
  await book.settle();
  assert.ok(seen.includes('running') && seen.includes('done'), `the change log: ${seen.join(', ')}`);
  stop();
  assert.equal(book.clearFinished(), 3);
  assert.equal(book.size(), 0);
  assert.throws(() => jobBook({}), (e) => e instanceof SheetJobError && /needs a run\(spec\) function/.test(e.message));
});

await check('a sheet of formulas recalculates in one pass, pending cells included', async () => {
  const book = jobBook({ run: async ({ args }) => { await new Promise((r) => setTimeout(r, 5)); return { counts: { '00': args[1] ?? 1 } }; } });
  const cells = [
    { id: 'A1', formula: '=SQV.SUBMIT("bell", 100)' },
    { id: 'B1', formula: '=SQV.STATUS(A1)' },
    { id: 'C1', formula: '=SQV.RESULT(A1, "00")' },
    { id: 'D1', formula: 'a label, not a formula' },
    { id: 'E1', formula: '=NOT.A.FUNCTION(A1)' },
  ];
  const first = recalculate(cells, book);
  assert.match(first.values.A1, /^job-/);
  assert.ok(['queued', 'running'].includes(first.values.B1));
  assert.equal(first.values.C1, PENDING);
  assert.equal(first.values.D1, 'a label, not a formula');
  assert.equal(first.values.E1, ERROR, 'an unknown function is an error, not a crash');
  assert.equal(first.pending, 1);
  assert.match(first.reading, /never held up waiting for a job/);

  await book.settle();
  const second = recalculate(cells, book);
  assert.equal(second.values.A1, first.values.A1, 'the handle is stable across recalculations');
  assert.equal(second.values.B1, 'done');
  assert.equal(second.values.C1, 100, 'and the value appears in the cell that asked for it');
  assert.equal(second.pending, 0);
  assert.equal(book.size(), 1, 'two recalculations, one job');
  console.log(`     ${second.reading}`);
});

console.log(failed ? `${failed} pass/photonic/sheet checks failed` : `all ${passed} pass/photonic/sheet checks passed`);
process.exit(failed ? 1 : 0);
