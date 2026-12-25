// Judging generated programs: the categories, the pass@k arithmetic, and the benchmark itself.
// No model is called here. The candidates are handwritten, and the checks are about the harness.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCandidate, passAtK, evaluate, CATEGORIES } from '../scripts/codegen_eval.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => JSON.parse(readFileSync(path.join(root, p), 'utf8'));

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
};

await check('every way a program can fail lands in its own category', async () => {
  const cases = [
    ['passed', 'print(10)', ['10']],
    ['wrong_answer', 'print(11)', ['10']],
    ['parse_error', 'x=5\nprint(x', ['5']],
    ['runtime_error', 'print(no_such_helper(1))', ['1']],
    ['timeout', 'n=1\nwhile n>0:\n    n=n+1\nprint(n)', ['1']],
    ['empty', '   ', ['1']],
  ];
  for (const [want, code, expect] of cases) {
    const r = await runCandidate(code, expect, { timeoutMs: 2500 });
    assert.equal(r.category, want, `${JSON.stringify(code).slice(0, 40)} should be ${want}, was ${r.category} (${r.detail || ''})`);
    if (want !== 'passed') assert.ok(r.detail, 'a failure has to say what happened');
  }
  // and a misspelled function name raises rather than quietly returning nothing
  const typo = await runCandidate('print(mesure_all(1))', ['x']);
  assert.equal(typo.category, 'runtime_error');
  assert.match(typo.detail, /is not a function this language has/);
});

await check('pass@k is the unbiased estimator, and is not reported beyond the attempts made', () => {
  assert.equal(passAtK(1, 1, 1), 1);
  assert.equal(passAtK(1, 0, 1), 0);
  assert.ok(Math.abs(passAtK(3, 1, 1) - 1 / 3) < 1e-12, String(passAtK(3, 1, 1)));
  assert.equal(passAtK(3, 1, 3), 1, 'one of three passes, so three samples must contain it');
  assert.ok(Math.abs(passAtK(5, 2, 2) - 0.7) < 1e-12, String(passAtK(5, 2, 2)));
  assert.ok(Math.abs(passAtK(10, 1, 5) - 0.5) < 1e-12, String(passAtK(10, 1, 5)));
  assert.equal(passAtK(2, 1, 10), null, 'pass@10 from two attempts is not a measurement, so it is not given');
});

await check('the benchmark is versioned, held out, and says who wrote the candidates', () => {
  const b = read('benchmarks/codegen-v1.json');
  assert.equal(b.version, 1);
  assert.ok(b.tasks.length >= 6);
  assert.ok(b.tasks.every((t) => t.id && t.prompt && Array.isArray(t.expect) && t.expect.length), 'every task needs an id, a prompt and what it must print');
  assert.equal(new Set(b.tasks.map((t) => t.id)).size, b.tasks.length, 'task ids must be unique');
  assert.match(b.held_out, /no candidate program in this benchmark was written by a model/);
  const c = read('benchmarks/candidates-handwritten.json');
  assert.match(c.written_by, /hand/);
  assert.ok(c.candidates.every((x) => x.task && typeof x.code === 'string'));
  assert.ok(c.candidates.every((x) => b.tasks.some((t) => t.id === x.task)), 'every candidate names a task in the benchmark');
});

await check('the whole benchmark runs and reports every category it found', async () => {
  const out = await evaluate({ benchmark: read('benchmarks/codegen-v1.json'), candidates: read('benchmarks/candidates-handwritten.json'), ks: [1, 3], timeoutMs: 2500 });
  assert.equal(out.tasks.length, 6);
  assert.equal(out.summary.attempts, 18);
  assert.equal(out.summary.tasks_with_no_attempt, 0);
  assert.ok(Object.keys(out.summary.categories).every((k) => CATEGORIES.includes(k)));
  const seen = Object.entries(out.summary.categories).filter(([, n]) => n > 0).map(([k]) => k);
  for (const expected of ['passed', 'wrong_answer', 'parse_error', 'timeout', 'empty', 'runtime_error']) {
    assert.ok(seen.includes(expected), `the handwritten set should exercise ${expected}; it covered ${seen.join(', ')}`);
  }
  assert.ok(out.summary.pass_at['pass@1'].value > 0 && out.summary.pass_at['pass@1'].value < 1);
  assert.equal(out.summary.pass_at['pass@1'].tasks_counted, 6);
  assert.equal(out.summary.pass_at['pass@3'].value, 1, 'each task has one working attempt among its three');
  assert.match(out.summary.honesty, /No model was called/);
  // a task nobody attempted is counted as unattempted, not as a failure
  const thin = await evaluate({ benchmark: read('benchmarks/codegen-v1.json'), candidates: { candidates: [{ task: 'arith-1', code: 'print(10)' }] }, ks: [1] });
  assert.equal(thin.summary.tasks_with_no_attempt, 5);
  assert.equal(thin.summary.pass_at['pass@1'].tasks_counted, 1, 'only the task that was attempted counts towards the mean');
  console.log(`     categories found: ${seen.join(', ')}; pass@1 ${out.summary.pass_at['pass@1'].value.toFixed(3)}, pass@3 ${out.summary.pass_at['pass@3'].value.toFixed(3)}`);
});

console.log(failures ? `${failures} code-generation checks failed` : 'all 4 code-generation checks passed');
process.exitCode = failures ? 1 : 0;
