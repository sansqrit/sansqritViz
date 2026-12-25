// Shots bought against a target, and batches that come back in the order they were asked for —
// including from a backend that deliberately answers out of order.
import assert from 'node:assert/strict';
import { adaptiveShots, runInBatches, agree, expectationFrom, addCounts, totalShots, errorOfExpectation } from '../src/execute/shots.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

// A seeded coin, so these checks say the same thing every time they run.
function sampler(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
/**
 * Shots from a two-qubit state that is `p` likely to give "00" and otherwise "01" — one outcome of
 * each parity, so the observable actually has something to be uncertain about.
 */
const bell = (random, p = 0.5) => (shots) => {
  const counts = {};
  for (let i = 0; i < shots; i++) { const key = random() < p ? '00' : '01'; counts[key] = (counts[key] || 0) + 1; }
  return counts;
};

await check('shots are bought until the target error is reached', async () => {
  const random = sampler(7);
  const draw = bell(random, 0.5);
  const out = await adaptiveShots({ run: async (shots) => draw(shots), target: 0.01, first: 256, max: 8192, budget: 200000 });
  assert.equal(out.met, true, out.reading);
  assert.ok(out.error <= 0.01, `${out.error} should be inside the target`);
  assert.ok(out.rounds.length >= 2, 'it took more than one round, which is the point of buying in rounds');
  assert.ok(out.shots >= 10000 && out.shots <= 20000, `about 1/0.01² = 10000 shots for a ±1 observable at zero: got ${out.shots}`);
  // the rounds grow towards the target rather than guessing one number
  assert.equal(out.rounds[0].asked, 256);
  assert.ok(out.rounds[1].asked > out.rounds[0].asked, 'the second round is sized from what the first one showed');
  for (let i = 1; i < out.rounds.length; i++) assert.ok(out.rounds[i].error <= out.rounds[i - 1].error * 1.2, 'the error falls as shots are added');
  assert.match(out.reading, /the target of ±0.01 was met/);
});

await check('when the budget runs out first, it says so and reports the error it reached', async () => {
  const random = sampler(11);
  const draw = bell(random, 0.5);
  const out = await adaptiveShots({ run: async (shots) => draw(shots), target: 0.0005, first: 256, max: 1024, budget: 3000 });
  assert.equal(out.met, false);
  assert.equal(out.shots, 3000, 'it spent the budget and no more');
  assert.ok(out.error > 0.0005);
  assert.match(out.reading, /was NOT met/);
  assert.match(out.reading, /The error above is the one reached, not the one asked for/);
  // the arithmetic behind the claim
  assert.ok(Math.abs(out.error - errorOfExpectation(out.value, out.shots)) < 1e-12);
  assert.rejects(() => adaptiveShots({ run: async () => ({}), target: 0 }), /greater than zero/);
});

await check('batches come back in the order they were asked for, from a backend that does not', async () => {
  const items = Array.from({ length: 23 }, (_, i) => ({ angle: i / 10 }));
  const seen = [];
  const out = await runInBatches(items, {
    maxPerBatch: 5,
    onBatch: (b) => seen.push(b.size),
    // the backend answers in reverse, as a real one answers in whatever order it finishes
    runBatch: async (batch) => [...batch].reverse().map(({ index, item }) => ({ index, result: { angle: item.angle, value: Math.cos(item.angle) } })),
  });
  assert.equal(out.results.length, 23);
  assert.deepEqual(seen, [5, 5, 5, 5, 3]);
  assert.equal(out.batches, 5);
  for (let i = 0; i < items.length; i++) {
    assert.equal(out.results[i].angle, items[i].angle, `item ${i} came back in its own place`);
    assert.ok(Math.abs(out.results[i].value - Math.cos(items[i].angle)) < 1e-12);
  }
  // and a backend that loses, repeats or invents an answer is caught rather than trusted
  await assert.rejects(() => runInBatches(items, { maxPerBatch: 5, runBatch: async (b) => b.slice(1).map(({ index }) => ({ index, result: 1 })) }), /did not answer for/);
  await assert.rejects(() => runInBatches(items, { maxPerBatch: 5, runBatch: async (b) => [...b, b[0]].map(({ index }) => ({ index, result: 1 })) }), /answered twice/);
  await assert.rejects(() => runInBatches(items, { maxPerBatch: 5, runBatch: async (b) => b.map(() => ({ result: 1 })) }), /carry the index it came in with/);
  await assert.rejects(() => runInBatches(items, { maxPerBatch: 5, runBatch: async () => [{ index: 99, result: 1 }] }), /which was not in it/);
});

await check('batched and sequential results agree within sampling, and a real difference does not', async () => {
  const sequentialRandom = sampler(3);
  const batchedRandom = sampler(4);           // a different seed: the same distribution, different draws
  const shots = 4000;
  const sequential = bell(sequentialRandom, 0.5)(shots);
  const batched = bell(batchedRandom, 0.5)(shots);
  const same = agree(sequential, batched);
  assert.equal(same.agree, true, same.reading);
  assert.ok(same.worst < 3, same.reading);
  assert.match(same.reading, /which sampling explains/);

  // a backend that is actually biased is not waved through
  const biased = bell(sampler(5), 0.56)(shots);
  const different = agree(sequential, biased);
  assert.equal(different.agree, false, different.reading);
  assert.ok(different.worst > 3);
  assert.match(different.reading, /more than sampling explains/);
  assert.equal(agree({}, biased).agree, false);
});

await check('counts add up, and the expectation is read off them with its error', () => {
  const a = { '00': 30, '11': 20 }, b = { '00': 10, '01': 5 };
  assert.deepEqual(addCounts(a, b), { '00': 40, '11': 20, '01': 5 });
  assert.equal(totalShots(addCounts(a, b)), 65);
  // parity: even number of ones → +1, odd → -1
  const even = expectationFrom({ '00': 100, '11': 100 });
  assert.equal(even.value, 1, 'both outcomes have even parity');
  assert.equal(even.error, 0, 'and an outcome that never varies has no sampling error');
  const mixed = expectationFrom({ '00': 50, '01': 50 });
  assert.equal(mixed.value, 0);
  assert.ok(Math.abs(mixed.error - Math.sqrt(1 / 100)) < 1e-12);
  assert.equal(expectationFrom({}).value, null);
  assert.equal(expectationFrom({}).error, Infinity, 'no shots means no claim about the error');
});

console.log(failures ? `${failures} shot scheduling checks failed` : 'all 5 shot and batch checks passed');
process.exitCode = failures ? 1 : 0;
