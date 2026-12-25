#!/usr/bin/env node
/**
 * Judging programs written in the Sansqrit language: does the code run, and is it right?
 *
 *   node scripts/codegen_eval.mjs --candidates <file.json> [--benchmark benchmarks/codegen-v1.json] [--k 1,3]
 *
 * The benchmark is a versioned file of held-out tasks: an instruction and the lines the program must
 * print. The candidates file holds one or more attempts per task, from wherever they came — this
 * script does not write them and does not call any model. It runs each attempt and puts the result
 * in one of these categories, because "it failed" on its own tells no one anything:
 *
 *   passed            ran, and printed what the task asked for
 *   wrong_answer      ran cleanly, printed something else
 *   parse_error       the language could not read it
 *   runtime_error     it ran and raised
 *   timeout           it did not finish: either the time ran out or the interpreter stopped it for
 *                     running past its statement limit, which is the same thing from here
 *   refused           the interpreter refused it (an operation this build does not carry)
 *   empty             there was no program
 *
 * pass@k is the unbiased estimator from the Codex paper: with n attempts at a task of which c pass,
 * the chance that a sample of k contains at least one that passes is 1 - C(n-c, k) / C(n, k). It is
 * only reported for k ≤ n, and the n behind every number is printed with it, because a pass@10 from
 * two attempts is not a measurement.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SanskritInterpreter } from '../src/dsl/interpreter.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const CATEGORIES = ['passed', 'wrong_answer', 'parse_error', 'runtime_error', 'timeout', 'refused', 'empty'];

/** C(n, k) as an exact-enough float; n here is small. */
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let out = 1;
  for (let i = 0; i < k; i += 1) out = (out * (n - i)) / (i + 1);
  return out;
}

/** 1 - C(n-c, k)/C(n, k): the chance that k attempts drawn from n contain a passing one. */
export function passAtK(n, c, k) {
  if (k > n) return null;
  if (c === 0) return 0;
  if (n - c < k) return 1;
  return 1 - choose(n - c, k) / choose(n, k);
}

/** Run one program and say what happened to it. */
export async function runCandidate(code, expect, { timeoutMs = 10000 } = {}) {
  if (typeof code !== 'string' || !code.trim()) return { category: 'empty', output: [], detail: 'there was no program' };
  const logs = [];
  const interpreter = new SanskritInterpreter({ output: (m) => logs.push(String(m)) });
  interpreter._env = [{}];
  interpreter.registers = {};
  const started = Date.now();
  try {
    await Promise.race([
      interpreter.run(code),
      new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error(`did not finish in ${timeoutMs} ms`), { name: 'Timeout' })), timeoutMs)),
    ]);
  } catch (e) {
    const name = e.name || 'Error';
    const message = String(e.message || e).slice(0, 200);
    const category = name === 'Timeout' || /program stopped|time limit|statement limit|more than \\d+ statements/i.test(message) ? 'timeout'
      : /parse|unexpected|syntax|unterminated|expected "[^"]*" got|expected token/i.test(message) || name === 'SyntaxError' ? 'parse_error'
        : /not implemented|unknown function|no operation|refus/i.test(message) ? 'refused'
          : 'runtime_error';
    return { category, output: logs, detail: `${name}: ${message}`, ms: Date.now() - started };
  }
  const want = [].concat(expect || []);
  const missing = want.filter((line) => !logs.includes(String(line)));
  if (missing.length) {
    return { category: 'wrong_answer', output: logs, detail: `printed ${JSON.stringify(logs).slice(0, 160)}, and did not print ${JSON.stringify(missing)}`, ms: Date.now() - started };
  }
  return { category: 'passed', output: logs, ms: Date.now() - started };
}

/** The whole benchmark against one candidate set. */
export async function evaluate({ benchmark, candidates, ks = [1], timeoutMs = 10000 } = {}) {
  const byTask = new Map();
  for (const c of candidates.candidates || []) {
    if (!byTask.has(c.task)) byTask.set(c.task, []);
    byTask.get(c.task).push(c.code);
  }
  const tally = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  const tasks = [];
  for (const task of benchmark.tasks) {
    const attempts = byTask.get(task.id) || [];
    const results = [];
    for (const code of attempts) {
      const r = await runCandidate(code, task.expect, { timeoutMs });
      tally[r.category] += 1;
      results.push(r);
    }
    const n = results.length;
    const c = results.filter((r) => r.category === 'passed').length;
    tasks.push({
      id: task.id,
      prompt: task.prompt,
      attempts: n,
      passed: c,
      pass_at: Object.fromEntries(ks.map((k) => [`pass@${k}`, passAtK(n, c, k)])),
      categories: results.map((r) => r.category),
      first_failure: results.find((r) => r.category !== 'passed')?.detail || null,
    });
  }
  const totalAttempts = tasks.reduce((a, t) => a + t.attempts, 0);
  const solvedAtAll = tasks.filter((t) => t.passed > 0).length;
  const summary = {
    benchmark: `${benchmark.name} v${benchmark.version}`,
    tasks: tasks.length,
    attempts: totalAttempts,
    tasks_with_no_attempt: tasks.filter((t) => t.attempts === 0).length,
    solved_by_at_least_one_attempt: solvedAtAll,
    categories: tally,
    pass_at: Object.fromEntries(ks.map((k) => {
      const usable = tasks.filter((t) => t.attempts >= k);
      const mean = usable.length ? usable.reduce((a, t) => a + (t.pass_at[`pass@${k}`] ?? 0), 0) / usable.length : null;
      return [`pass@${k}`, mean === null ? null : { value: mean, tasks_counted: usable.length, of: tasks.length }];
    })),
    candidates_written_by: candidates.written_by || 'not stated in the candidates file',
    honesty: 'No model was called by this script. The candidates were judged exactly as they were supplied, and a task with no attempt is counted as having none rather than as a failure.',
  };
  return { summary, tasks };
}

if (process.argv[1] && process.argv[1].endsWith('codegen_eval.mjs')) {
  const arg = (name, d) => {
    const i = process.argv.indexOf('--' + name);
    return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
  };
  const benchmark = JSON.parse(readFileSync(path.resolve(root, arg('benchmark', 'benchmarks/codegen-v1.json')), 'utf8'));
  const candidatesPath = arg('candidates', 'benchmarks/candidates-handwritten.json');
  const candidates = JSON.parse(readFileSync(path.resolve(root, candidatesPath), 'utf8'));
  const ks = arg('k', '1').split(',').map(Number).filter((n) => n > 0);
  const out = await evaluate({ benchmark, candidates, ks, timeoutMs: Number(arg('timeout', '10000')) });
  console.log(`${out.summary.benchmark}: ${out.summary.tasks} tasks, ${out.summary.attempts} attempts from ${candidatesPath}`);
  for (const t of out.tasks) {
    const at = Object.entries(t.pass_at).filter(([, v]) => v !== null).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ');
    console.log(`  ${t.passed}/${t.attempts}  ${t.id.padEnd(14)} ${at}${t.first_failure ? '  — ' + t.first_failure.slice(0, 90) : ''}`);
  }
  console.log('  categories: ' + Object.entries(out.summary.categories).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join(', '));
  for (const [k, v] of Object.entries(out.summary.pass_at)) {
    if (v) console.log(`  ${k} = ${v.value.toFixed(3)} over ${v.tasks_counted} of ${v.of} tasks`);
  }
  console.log('  ' + out.summary.honesty);
  const where = arg('out', '');
  if (where) { writeFileSync(path.resolve(root, where), JSON.stringify(out, null, 2)); console.log('  wrote ' + where); }
}
