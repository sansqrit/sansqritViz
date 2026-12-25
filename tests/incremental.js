// Only what changed re-runs — and after every edit the whole thing is run again from scratch and
// compared, because "this is what a full run would have produced" is the claim that has to be checked.
import assert from 'node:assert/strict';
import { createPipeline } from '../src/execute/incremental.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

/** A small pipeline: read → clean → two measures → a report that needs both. */
function pipelineOf(counters) {
  const count = (id) => { counters[id] = (counters[id] || 0) + 1; };
  return createPipeline([
    { id: 'read', define: { rows: 6 }, run: () => { count('read'); return [3, 1, 4, 1, 5, 9]; } },
    { id: 'clean', needs: ['read'], define: { drop: 1 }, run: ({ read }) => { count('clean'); return read.filter((n) => n !== 1); } },
    { id: 'total', needs: ['clean'], define: {}, run: ({ clean }) => { count('total'); return clean.reduce((a, b) => a + b, 0); } },
    { id: 'biggest', needs: ['clean'], define: {}, run: ({ clean }) => { count('biggest'); return Math.max(...clean); } },
    { id: 'report', needs: ['total', 'biggest'], define: { title: 'first' }, run: ({ total, biggest }) => { count('report'); return `${total}/${biggest}`; } },
  ]);
}

await check('the first run runs everything; an unchanged second run runs nothing', async () => {
  const counters = {};
  const pipeline = pipelineOf(counters);
  const first = await pipeline.run();
  assert.deepEqual(first.ran, ['read', 'clean', 'total', 'biggest', 'report']);
  assert.equal(first.values.report, '21/9');
  assert.deepEqual(counters, { read: 1, clean: 1, total: 1, biggest: 1, report: 1 });

  const second = await pipeline.run();
  assert.deepEqual(second.ran, [], 'nothing changed, so nothing ran');
  assert.equal(second.reused.length, 5);
  assert.deepEqual(counters, { read: 1, clean: 1, total: 1, biggest: 1, report: 1 }, 'and no step was called again');
  assert.equal(second.values.report, '21/9');
  assert.equal((await pipeline.verify(second)).agrees, true);
});

await check('changing one step re-runs it and everything downstream, and nothing else', async () => {
  const counters = {};
  const pipeline = pipelineOf(counters);
  await pipeline.run();
  assert.deepEqual(pipeline.downstreamOf('total'), ['report']);
  assert.deepEqual(pipeline.downstreamOf('clean').sort(), ['biggest', 'report', 'total']);
  assert.deepEqual(pipeline.downstreamOf('report'), []);

  const affected = pipeline.redefine('report', { title: 'second' });
  assert.deepEqual(affected, []);
  const out = await pipeline.run();
  assert.deepEqual(out.ran, ['report'], 'the last step changed, so only it ran');
  assert.deepEqual(counters, { read: 1, clean: 1, total: 1, biggest: 1, report: 2 });

  // and a change in the middle carries through
  pipeline.redefine('clean', { drop: 9 });
  const after = await pipeline.run();
  assert.deepEqual(after.ran, ['clean', 'total', 'biggest', 'report'], 'read did not change');
  assert.equal(counters.read, 1, 'the source was not read again');
  const checked = await pipeline.verify(after);
  assert.equal(checked.agrees, true, checked.reading);
  assert.match(checked.reading, /match a full run from scratch/);
});

await check('the incremental answer equals a full recomputation after every edit', async () => {
  const counters = {};
  const pipeline = pipelineOf(counters);
  await pipeline.run();
  const edits = [
    ['read', { rows: 6, note: 'again' }],
    ['clean', { drop: 5 }],
    ['total', { weighted: true }],
    ['report', { title: 'third' }],
    ['biggest', { safe: true }],
  ];
  for (const [id, define] of edits) {
    pipeline.redefine(id, define);
    const incremental = await pipeline.run();
    const verdict = await pipeline.verify(incremental);
    assert.equal(verdict.agrees, true, `${id}: ${verdict.reading}`);
    assert.equal(verdict.checked, 5);
    // the steps that ran are exactly the changed one and what depends on it
    const expected = new Set([id, ...pipeline.downstreamOf(id)]);
    assert.deepEqual([...incremental.ran].sort(), [...expected].sort(), `${id} re-ran the right steps`);
  }
  // forcing a run does everything again and must give the same answer
  const forced = await pipeline.run({ force: true });
  assert.equal(forced.ran.length, 5);
  assert.equal((await pipeline.verify(forced)).agrees, true);
});

await check('a stale answer would be caught: the check compares, it does not assume', async () => {
  const counters = {};
  const pipeline = createPipeline([
    { id: 'source', define: { v: 1 }, run: () => { counters.source = (counters.source || 0) + 1; return counters.source; } },
    { id: 'double', needs: ['source'], define: {}, run: ({ source }) => source * 2 },
  ]);
  const first = await pipeline.run();
  assert.equal(first.values.double, 2);
  // this step is not a function of its inputs — it counts its own calls — so a full run gives a
  // different answer, and verify says so instead of waving it through
  const again = await pipeline.run();
  assert.deepEqual(again.ran, [], 'the fingerprints are unchanged, so nothing re-ran');
  const verdict = await pipeline.verify(again);
  assert.equal(verdict.agrees, false, 'a step that is not a function of its inputs is caught');
  assert.equal(verdict.disagreements.length, 2);
  assert.match(verdict.reading, /The incremental answer is wrong/);
  assert.deepEqual(verdict.disagreements.map((d) => d.step), ['source', 'double']);
});

await check('a pipeline that cannot be run is refused when it is built, not when it hangs', async () => {
  assert.throws(() => createPipeline([{ id: 'a', define: 1, run: () => 1 }, { id: 'a', define: 2, run: () => 2 }]), /two steps are called "a"/);
  assert.throws(() => createPipeline([{ id: 'a', needs: ['nowhere'], define: 1, run: () => 1 }]), /which is not a step here/);
  assert.throws(() => createPipeline([
    { id: 'a', needs: ['b'], define: 1, run: () => 1 },
    { id: 'b', needs: ['a'], define: 1, run: () => 1 },
  ]), /depend on each other in a circle/);
  const pipeline = createPipeline([{ id: 'a', define: 1, run: () => 1 }]);
  assert.throws(() => pipeline.redefine('nope', 1), /there is no step called "nope"/);
  // a diamond is fine: it is a circle that is not one
  const diamond = createPipeline([
    { id: 'top', define: 1, run: () => 10 },
    { id: 'left', needs: ['top'], define: 1, run: ({ top }) => top + 1 },
    { id: 'right', needs: ['top'], define: 1, run: ({ top }) => top + 2 },
    { id: 'bottom', needs: ['left', 'right'], define: 1, run: ({ left, right }) => left * right },
  ]);
  const out = await diamond.run();
  assert.equal(out.values.bottom, 132);
  assert.ok(out.order.indexOf('top') < out.order.indexOf('left'));
  assert.ok(out.order.indexOf('left') < out.order.indexOf('bottom'));
  assert.equal((await diamond.verify(out)).agrees, true);
});

console.log(failures ? `${failures} incremental checks failed` : 'all 5 incremental checks passed');
process.exitCode = failures ? 1 : 0;
