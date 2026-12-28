/**
 * tests/bridge.test.js — end-to-end test of the Python kernel bridge against a real kernel.
 *
 *   node tests/bridge.test.js
 *
 * Interpreter resolution is the bridge's own (SANSQRIT_PYTHON → <root>/.venv → python on PATH).
 * With no usable Python at all the test prints a loud SKIP line and exits 0.
 * With a Python that lacks scipy the kernel runs DEGRADED: the checks that need sansqrit.quantum or the
 * function registry then assert the degraded contract instead (a typed error with an install hint) and the
 * run ends with a loud DEGRADED banner listing what was not verified.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite, test, ok, eq, deepEq, close, done } from './harness.js';
import { PyKernel, KernelError, resolveKernelConfig } from '../src/server/pybridge.js';
import { createPythonApi } from '../src/server/api_python.js';
import { Circuit } from '../src/core/circuit.js';
import { evolve, probabilities } from '../src/core/statevector.js';
import { rng } from '../src/core/linalg.js';
import { MatrixEngine } from '../src/core/matrix_engine.js';
import { runFactorised, runDecisionDiagram } from '../src/core/matrix_advanced.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resolved = resolveKernelConfig({ root: ROOT });
const kernel = new PyKernel({ root: ROOT, defaultTimeoutMs: 180000 });
const notVerified = [];
const envNotes = [];
let degraded = false;

/** Async test: run the body, then report through the synchronous harness. */
async function atest(name, fn) {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  test(name, () => { if (err) throw err; });
}

/** Call an op; if the SDK tree is momentarily inconsistent (other session mid-edit) retry once and say so. */
async function call(op, args, opts) {
  try { return await kernel.call(op, args, opts); } catch (e) {
    const transient = e instanceof KernelError && e.kernel && ['ImportError', 'SyntaxError', 'IndentationError', 'AttributeError', 'ModuleNotFoundError'].includes(e.type) && !e.missing_module;
    if (!transient) throw e;
    console.log(`      RETRY ${op}: ${e.type}: ${e.message} (SDK tree may be mid-edit)`);
    await new Promise(r => setTimeout(r, 1500));
    return kernel.call(op, args, opts);
  }
}

/** A check that needs the full SDK. In degraded mode it asserts the degraded contract instead. */
async function full(name, op, fn) {
  if (!degraded) return atest(name, fn);
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  if (!err) return atest(name, async () => {});            // works even without the missing module
  notVerified.push(name);
  return atest(`[DEGRADED] ${name} → "${op}" fails with a typed error and an install hint`, async () => {
    ok(err instanceof KernelError, `expected a KernelError in degraded mode, got: ${err.message}`);
    ok(err.type && err.message, 'error must carry type and message');
    ok(/pip install|scipy/i.test(`${err.hint || ''} ${err.message}`), `error should explain what is missing: ${err.message} / ${err.hint}`);
  });
}

/** In degraded mode an error caused by a missing module is the expected outcome: rethrow it for full(). */
function missing(e) { if (degraded && e && e.missing_module) throw e; }

const amp = (st, i) => [st[2 * i], st[2 * i + 1]];
function maxAmpDiff(js, py) {
  let m = 0;
  for (let i = 0; i < py.re.length; i++) m = Math.max(m, Math.hypot(js[2 * i] - py.re[i], js[2 * i + 1] - py.im[i]));
  return m;
}

// A unitary that is NOT symmetric under exchanging its two qubits (rows: |0>→|0>, |1>→i|3>, |2>→|2>·…): catches qubit-order mistakes.
// Interleaved (re, im), row-major: [[1,0,0,0],[0,0,0,1],[0,0,1,0],[0,i,0,0]]
const ASYM = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];

// ── circuits used below ────────────────────────────────────────────────────────
const DIRECT_OPS = [
  ['id', [0]], ['x', [0]], ['y', [1]], ['z', [2]], ['h', [0]], ['s', [1]], ['sdg', [2]], ['t', [3]], ['tdg', [0]], ['sx', [1]], ['sxdg', [2]],
  ['rx', [0], [0.31]], ['ry', [1], [-0.72]], ['rz', [2], [1.13]], ['p', [3], [0.41]], ['u', [0], [0.5, -0.3, 1.2]], ['u2', [1], [0.25, -0.6]],
  ['swap', [0, 2]], ['iswap', [1, 3]], ['dcx', [0, 1]], ['rxx', [0, 3], [0.37]], ['ryy', [1, 2], [0.91]], ['rzz', [2, 3], [-0.44]], ['rzx', [3, 0], [0.63]],
  ['cx', [0, 1]], ['cy', [2, 1]], ['cz', [3, 0]], ['ch', [1, 2]], ['csx', [3, 1]], ['cp', [0, 2], [0.77]], ['crx', [1, 3], [0.21]],
  ['cry', [2, 0], [-1.05]], ['crz', [3, 2], [0.59]], ['cu', [0, 3], [0.8, 0.2, -0.5]],
  ['ccx', [0, 1, 2]], ['ccz', [3, 1, 0]], ['cswap', [2, 0, 3]], ['mcx', [0, 1, 2, 3]], ['mcz', [3, 2, 1, 0]],
];
function directCircuit() {
  const c = new Circuit(4, 4, 'all_direct');
  for (const [g, q, p] of DIRECT_OPS) c.add(g, q, p || []);
  c.add('unitary', [1, 2], [], { matrix: ASYM, label: 'perm' });
  c.barrier([0, 1, 2, 3]);
  c.measure(0, 0); c.measure(1, 1);
  c.add('x', [2], [], { cond: { bits: [0], value: 1 } });
  c.reset(3);
  c.measure(2, 2);
  return c;
}
/** Random entangling prefix so that every matrix element of the gate under test matters. */
function scramble(c, rand) {
  for (let q = 0; q < c.qubits; q++) c.add('u', [q], [rand() * 3, rand() * 6 - 3, rand() * 6 - 3]);
  for (let q = 0; q + 1 < c.qubits; q++) c.add('cx', [q, q + 1]);
  for (let q = 0; q < c.qubits; q++) c.add('u', [q], [rand() * 3, rand() * 6 - 3, rand() * 6 - 3]);
  return c;
}
const REWRITTEN_OPS = [
  ['cs', [0, 1]], ['csdg', [2, 1]], ['r', [0], [0.7, 0.4]], ['dcxdg', [1, 3]], ['iswapdg', [0, 2]], ['csxdg', [3, 1]], ['ecr', [0, 1]], ['ecr', [3, 1]],
  ['mcp', [0, 1], [0.3]], ['mcp', [0, 1, 2], [0.6]], ['mcp', [3, 2, 1, 0], [-0.8]],
  ['x', [3], [], { controls: [0] }], ['x', [3], [], { controls: [0, 1] }], ['x', [3], [], { controls: [0, 1, 2] }],
  ['z', [0], [], { controls: [2, 3] }], ['cx', [0, 1], [], { controls: [3] }], ['ccz', [0, 1, 2], [], { controls: [3] }],
  ['y', [1], [], { controls: [2] }], ['h', [0], [], { controls: [3] }], ['sx', [2], [], { controls: [0] }], ['p', [1], [0.9], { controls: [3] }],
  ['rx', [0], [0.4], { controls: [1] }], ['ry', [2], [0.5], { controls: [3] }], ['rz', [3], [0.6], { controls: [0] }],
  ['u', [1], [0.3, 0.2, 0.1], { controls: [0] }], ['swap', [0, 1], [], { controls: [2] }], ['s', [0], [], { controls: [1] }], ['tdg', [2], [], { controls: [3] }],
  ['h', [0], [], { controls: [1, 2] }], ['ry', [3], [0.7], { controls: [0, 1] }], ['rzz', [0, 1], [0.45], { controls: [2] }], ['ecr', [2, 0], [], { controls: [3] }],
  ['iswap', [1, 3], [], { controls: [0] }], ['cu', [0, 1], [0.4, 0.5, 0.6], { controls: [2] }], ['r', [2], [0.3, 1.1], { controls: [0] }],
  ['unitary', [0, 2], [], { matrix: ASYM }],
  ['unitary', [3, 1], [], { matrix: ASYM, controls: [0] }],
];
function randomCircuit(seed, n, size) {
  const rand = rng(seed);
  const c = new Circuit(n, 0, `random_${seed}`);
  c.phase = rand() * 2 - 1;
  const pool = [...DIRECT_OPS, ...REWRITTEN_OPS].filter(o => o[0] !== 'id');
  while (c.ops.length < size) {
    const [g, q, p, extra] = pool[Math.floor(rand() * pool.length)];
    const need = q.length + ((extra && extra.controls) ? extra.controls.length : 0);
    if (need > n) continue;
    const perm = Array.from({ length: n }, (_, i) => i).sort(() => rand() - 0.5);
    const qubits = perm.slice(0, q.length);
    const ex = extra ? { ...extra } : {};
    if (ex.controls) ex.controls = perm.slice(q.length, need);
    c.add(g, qubits, (p || []).map(() => rand() * 4 - 2), ex);
  }
  return c;
}

// ══════════════════════════════════════════════════════════════════════════════
let hello = null;
const t0 = Date.now();
try {
  hello = await kernel.start();
} catch (e) {
  if (e.code === 'KERNEL_START_FAILED' && /Could not start Python|ENOENT/i.test(e.message)) {
    console.log(`\n████ SKIP ████ tests/bridge.test.js: no usable Python interpreter ("${resolved.python}", source ${resolved.pythonSource}).`);
    console.log('               Install Python 3.10+ with numpy and scipy, or set SANSQRIT_PYTHON. Nothing was verified.');
    process.exit(0);
  }
  console.log(`\nKernel failed to start: ${e.message}\n${kernel.stderrTail(30)}`);
  process.exit(1);
}
const startupMs = Date.now() - t0;
if (!hello.versions?.sansqrit) {
  console.log(`\n████ SKIP ████ tests/bridge.test.js: Sansqrit Python SDK is not installed for "${hello.executable}" (python ${hello.versions?.python}).`);
  console.log('               Install the sansqrit Python SDK (or set SANSQRIT_SDK_SRC / SANSQRIT_PYTHON) to run Python bridge parity tests.');
  await kernel.stop().catch(() => {});
  process.exit(0);
}
degraded = !!(hello.degraded && hello.degraded.some(d => ['scipy', 'quantum', 'registry', 'numpy', 'sansqrit'].includes(d.feature)));
console.log(`Python: ${hello.executable} (${resolved.pythonSource})  python ${hello.versions.python}, numpy ${hello.versions.numpy}, scipy ${hello.versions.scipy}, sansqrit ${hello.versions.sansqrit}`);
console.log(`Kernel start-up (spawn → hello with warm imports): ${startupMs} ms`);
if (degraded) console.log(`\n████ DEGRADED ████ ${hello.degraded.map(d => `${d.feature}: ${d.error}`).join(' | ')}`);

suite('hello');
await atest('reports versions, pid and capabilities', async () => {
  ok(hello.versions.python && hello.versions.sansqrit, 'python and sansqrit versions');
  ok(Number.isInteger(hello.pid) && Number.isInteger(kernel.status().pid), 'pid (hello.pid is the Python process; status().pid is the spawned process, a venv launcher on Windows)');
  ok(Array.isArray(hello.capabilities) && hello.capabilities.includes('exec') && hello.capabilities.includes('ping'), 'capabilities');
  ok(Array.isArray(hello.degraded), 'degraded list');
  ok(typeof hello.elapsed_ms === 'number', 'elapsed_ms');
  eq(kernel.status().state, 'ready');
});
await atest('imports the SDK from the configured source tree, not a stale site-packages copy', async () => {
  if (!resolved.sdkSrc) { console.log('      (no SDK source folder configured: an installed sansqrit package is in use)'); ok(hello.sdk.path, 'sdk path reported'); return; }
  eq(path.resolve(hello.sdk.path).toLowerCase(), path.resolve(resolved.sdkSrc).toLowerCase(), 'sdk path');
  eq(hello.sdk.path_matches, true, 'path_matches');
  ok(/^2\./.test(hello.versions.sansqrit), `expected a 2.x SDK, got ${hello.versions.sansqrit}`);
});
await atest('degraded entries (if any) carry an impact and an error', async () => {
  for (const d of hello.degraded) ok(d.feature && d.impact && d.error, JSON.stringify(d));
  if (!degraded) eq(Object.keys(hello.unavailable).length, 0, 'no unavailable ops in full mode');
});

suite('exec — persistent namespace');
await atest('variables persist across calls and the last expression is returned as repr', async () => {
  const a = await call('exec', { code: 'x = 41\ny = [1, 2, 3]', cell_id: 'c1' });
  eq(a.result_repr, null); eq(a.error, undefined); eq(a.cell_id, 'c1');
  const b = await call('exec', { code: 'x += 1\nx' });
  eq(b.result_repr, '42');
  const c = await call('exec', { code: 'sum(y) * x' });
  eq(c.result_repr, '252');
  ok(c.execution_count > b.execution_count, 'execution counter');
  const d = await call('exec', { code: 'x;' });
  eq(d.result_repr, null, 'trailing semicolon suppresses the value');
});
await atest('np and sq are pre-seeded', async () => {
  const r = await call('exec', { code: '(np.arange(4).sum().item(), sq.__version__)' });
  eq(r.result_repr, `(6, '${hello.versions.sansqrit}')`);
});
await atest('stdout and stderr are captured and streamed while the cell runs', async () => {
  const events = [];
  let firstAt = 0;
  const started = Date.now();
  const r = await call('exec', { code: 'import sys, time\nfor i in range(4):\n    print("tick", i)\n    time.sleep(0.25)\nprint("oops", file=sys.stderr)\n"done"' },
    { onStream: (ev) => { if (!firstAt) firstAt = Date.now() - started; events.push(ev); } });
  const total = Date.now() - started;
  eq(r.stdout, 'tick 0\ntick 1\ntick 2\ntick 3\n'); eq(r.stderr, 'oops\n'); eq(r.result_repr, "'done'");
  const out = events.filter(e => e.name === 'stdout').map(e => e.text).join('');
  eq(out, r.stdout, 'streamed stdout equals captured stdout');
  eq(events.filter(e => e.name === 'stderr').map(e => e.text).join(''), 'oops\n');
  ok(events.filter(e => e.name === 'stdout').length >= 2, `expected several stream events, got ${events.length}`);
  ok(firstAt < total - 400, `first stream event at ${firstAt} ms of ${total} ms: output was not live`);
});
await atest('an exception is a structured error with a traceback; output before it is kept; the kernel stays alive', async () => {
  const r = await call('exec', { code: 'print("before")\ndef f(n):\n    return 1 / n\nf(0)', cell_id: 'boom' });
  eq(r.stdout, 'before\n');
  eq(r.error.type, 'ZeroDivisionError');
  ok(/division by zero/.test(r.error.message));
  ok(/<cell boom>/.test(r.error.traceback) && /line 3/.test(r.error.traceback) && /return 1 \/ n/.test(r.error.traceback), r.error.traceback);
  ok(!/sansqrit_kernel\.py/.test(r.error.traceback), 'kernel frames are hidden');
  const s = await call('exec', { code: 'def broken(:\n  pass' });
  eq(s.error.type, 'SyntaxError'); eq(s.error.line, 1);
  const alive = await call('exec', { code: 'x' });
  eq(alive.result_repr, '42', 'namespace survived the exception');
  const ex = await call('exec', { code: 'import sys\nsys.exit(3)' });
  eq(ex.error.type, 'SystemExit');
  eq((await call('ping', { echo: 7 })).echo, 7);
});
await atest('display() produces typed rich outputs and the last value is auto-displayed', async () => {
  const events = [];
  const r = await call('exec', {
    code: [
      'display({"a": 1, "b": [1, 2]})',
      'display([{"n": 1, "sq": 1}, {"n": 2, "sq": 4, "extra": "x"}])',
      'display({"00": 510, "11": 514})',
      'display_markdown("# Title")',
      'display("plain")',
      '[{"k": i} for i in range(700)]',
    ].join('\n'),
  }, { onStream: (ev) => events.push(ev) });
  eq(r.error, undefined);
  deepEq(r.displays.map(d => d.type), ['json', 'table', 'counts', 'markdown', 'text', 'table']);
  deepEq(r.displays[0].data, { a: 1, b: [1, 2] });
  deepEq(r.displays[1].columns, ['n', 'sq', 'extra']); eq(r.displays[1].rows.length, 2);
  deepEq(r.displays[2].counts, { '00': 510, '11': 514 });
  eq(r.displays[3].text, '# Title');
  eq(r.displays[5].rows.length, 500); eq(r.displays[5].total_rows, 700); eq(r.displays[5].truncated, true);
  eq(events.filter(e => e.name === 'display').length, 6, 'display events are streamed too');
});
await full('display() of a CircuitIR and of an sq Result', 'exec', async () => {
  const r = await call('exec', { code: 'from sansqrit.quantum import CircuitIR\nc = CircuitIR(2, 2).h(0).cx(0, 1).measure([0, 1], [0, 1])\ndisplay(c)\nsq.run("optimization.knapsack", values=[6, 5, 4], weights=[3, 2, 2], capacity=4)' });
  if (r.error) throw new KernelError(r.error.message, r.error);
  eq(r.displays[0].type, 'circuit');
  deepEq(r.displays[0].circuit.ops.map(o => o.gate), ['h', 'cx', 'measure', 'measure']);
  ok(/OPENQASM 3/.test(r.displays[0].qasm));
  eq(r.displays[1].type, 'result'); eq(r.displays[1].result.objective, 9); eq(r.displays[1].result.passport.verified, true);
});
await atest('values that cannot be encoded or repr-ed do not kill the kernel', async () => {
  const r = await call('exec', { code: 'class Bad:\n    def __repr__(self):\n        raise RuntimeError("no repr")\nb = Bad()\ndisplay({"obj": object(), (1, 2): b"ab", "nan": float("nan"), "z": 1 + 2j, "big": 2 ** 80, "arr": np.arange(6).reshape(2, 3), "bad": b, "self": None})\nb' });
  eq(r.error, undefined);
  ok(/repr failed/.test(r.result_repr), r.result_repr);
  const d = r.displays[0].data;
  ok(d.obj.__repr__.startsWith('<object object'), 'object → repr record');
  deepEq(d['1,2'], { type: 'bytes', length: 2, base64: 'YWI=' });
  eq(d.nan, null); deepEq(d.z, { re: 1, im: 2 }); eq(d.big, String(2n ** 80n)); deepEq(d.arr, [[0, 1, 2], [3, 4, 5]]);
  const big = await call('exec', { code: 'display(np.ones(100000))\nloop = []\nloop.append(loop)\ndisplay(loop)' });
  eq(big.error, undefined);
  eq(big.displays[0].data.truncated, true); eq(big.displays[0].data.total, 100000);
  eq((await call('ping')).pong, true);
});
await atest('reset clears the namespace; variables lists user names', async () => {
  const v = await call('variables');
  ok(v.variables.some(x => x.name === 'x' && x.type === 'int'), 'x listed');
  await call('reset');
  const r = await call('exec', { code: 'x' });
  eq(r.error.type, 'NameError');
});
await atest('unknown op and bad arguments are typed errors', async () => {
  let e1 = null; try { await call('no_such_op'); } catch (e) { e1 = e; }
  ok(e1 instanceof KernelError && e1.code === 'BRIDGE-OP', 'unknown op');
  let e2 = null; try { await call('catalog_row', {}); } catch (e) { e2 = e; }
  ok(e2 instanceof KernelError && e2.code === 'BRIDGE-ARG', 'missing argument');
});

suite('DSL (.sq)');
const BELL_SQ = '# Bell state\nsimulate(2) {\n    let q = quantum_register(2)\n    H(q[0])\n    CNOT(q[0], q[1])\n    let probs = probabilities(q)\n    print(probs)\n    print(measure_all(q, shots=400))\n}\n';
await atest('run_sq executes a Bell program and exposes the engine of the simulate block', async () => {
  const r = await call('run_sq', { code: BELL_SQ });
  eq(r.error, undefined);
  ok(/'00': 0\.5/.test(r.stdout) && /'11': 0\.5/.test(r.stdout), r.stdout);
  ok(r.engine, 'engine summary');
  eq(r.engine.n_qubits, 2);
  close(r.engine.probabilities['00'], 0.5, 1e-9); close(r.engine.probabilities['11'], 0.5, 1e-9);
  eq(Object.keys(r.engine.probabilities).length, 2);
  ok(/h q\[0\];\s*cx q\[0\], ?q\[1\];/.test(r.engine.qasm3), r.engine.qasm3);
  ok(/with simulate\(2\) as __engine__:/.test(r.translated_python));
  const counts = r.stdout.trim().split('\n')[1];
  const n00 = Number(/'00': (\d+)/.exec(counts)[1]), n11 = Number(/'11': (\d+)/.exec(counts)[1]);
  eq(n00 + n11, 400, 'shots add up and only 00/11 occur');
});
await atest('run_sq reports program errors with the .sq source line, and a program without simulate has no engine', async () => {
  const bad = await call('run_sq', { code: 'simulate(2) {\n    let q = quantum_register(2)\n\n    Foo(q[0])\n}\n' });
  eq(bad.error.type, 'NameError'); eq(bad.error.line, 4);
  const sec = await call('run_sq', { code: 'let a = 1\nlet f = open("x")\n' });
  eq(sec.error.code, 'SQ-703'); eq(sec.error.type, 'SecurityError'); eq(sec.error.line, 2);
  const plain = await call('run_sq', { code: 'let total = 2 + 3\nprint(total)\n' });
  eq(plain.stdout, '5\n'); eq(plain.engine, null); eq(plain.variables.total.value, 5);
});
await atest('translate_sq and lint_sq do not execute anything', async () => {
  const t = await call('translate_sq', { code: BELL_SQ });
  ok(/H\(q\[0\]\)/.test(t.python));
  const good = await call('lint_sq', { code: BELL_SQ });
  eq(good.valid, true); eq(good.diagnostics.length, 0);
  const bad = await call('lint_sq', { code: 'simulate(2) {\n    let q = quantum_register(2)\n    H(q[0]\n}\n' });
  eq(bad.valid, false); eq(bad.diagnostics[0].type, 'SyntaxError'); eq(bad.diagnostics[0].line, 3);
  const sec = await call('lint_sq', { code: 'let a = 1\nlet b = __import__("os")\n' });
  eq(sec.diagnostics[0].code, 'SQ-703'); eq(sec.diagnostics[0].line, 2);
});

suite('function registry and evidence');
await full('functions lists the registry; describe returns a manifest', 'functions', async () => {
  const f = await call('functions', {});
  if (degraded) console.log(`      (degraded: the registry lists ${f.total} of the functions; the rest need scipy)`);
  ok(f.total >= (degraded ? 1 : 100), `expected the full registry, got ${f.total}`);
  ok(f.functions.every(x => x.name && x.domain && x.maturity), 'rows');
  const q = await call('functions', { query: 'knapsack', limit: 5 });
  ok(q.functions.length <= 5 && q.functions[0].name === 'optimization.knapsack', JSON.stringify(q.functions.map(x => x.name)));
  const d = await call('describe', { name: 'optimization.knapsack' });
  ok(d.inputs.some(i => i.name === 'capacity'), 'manifest inputs');
});
await full('run_function returns a verified result with an evidence passport', 'run_function', async () => {
  const r = await call('run_function', { name: 'optimization.knapsack', inputs: { values: [6, 5, 4], weights: [3, 2, 2], capacity: 4 } });
  eq(r.status, 'optimal'); eq(r.objective, 9); deepEq(r.solution.selected, ['item1', 'item2']);
  eq(r.passport.verified, true); eq(r.passport.function, 'optimization.knapsack'); eq(r.passport.solver, 'highs');
  ok(r.passport.checks.length >= 1 && r.passport.checks.every(c => c.passed), 'passport checks');
  ok(r.passport.input_hash && r.passport.versions.sansqrit === hello.versions.sansqrit, 'provenance');
  ok(typeof r.elapsed_ms === 'number' && r.result_id, 'elapsed_ms and result_id');
  const md = await call('evidence_pack', { result_id: r.result_id, format: 'markdown' });
  ok(md.text.includes('optimization.knapsack') && md.text.length > 200, 'markdown pack');
  const html = await call('evidence_pack', { name: 'optimization.knapsack', inputs: { values: [6, 5, 4], weights: [3, 2, 2], capacity: 4 }, format: 'html' });
  ok(/<html|<table|<h1/i.test(html.text), 'html pack');
  const p = await call('plan', { name: 'optimization.knapsack', inputs: { values: [6, 5, 4], weights: [3, 2, 2], capacity: 4 } });
  eq(p.solver, 'highs'); eq(p.resources.variables, 3);
  const g = await call('generate_code', { name: 'optimization.knapsack', inputs: { values: [6, 5, 4], weights: [3, 2, 2], capacity: 4 } });
  ok(/sq\.run\('optimization\.knapsack'/.test(g.code));
});
await full('SDK errors pass through unchanged (type, SQ code, message, remediation)', 'run_function', async () => {
  let e1 = null; try { await call('run_function', { name: 'nope.nope', inputs: {} }); } catch (e) { e1 = e; }
  missing(e1);
  eq(e1.type, 'UnknownFunctionError'); eq(e1.code, 'SQ-800'); eq(e1.message, "no function named 'nope.nope'"); ok(/sq\.search/.test(e1.hint));
  let e2 = null; try { await call('run_function', { name: 'optimization.knapsack', inputs: { foo: 1 } }); } catch (e) { e2 = e; }
  missing(e2);
  eq(e2.code, 'SQ-202'); eq(e2.type, 'ValidationError');
});

suite('catalog');
await atest('summary and paging', async () => {
  const s = await call('catalog_summary');
  ok(s.total_rows > 1000 && s.summary.rows > 1000, 'row counts');
  const p1 = await call('catalog_rows', { offset: 0, limit: 25 });
  const p2 = await call('catalog_rows', { offset: 25, limit: 25 });
  eq(p1.rows.length, 25); eq(p2.rows.length, 25); eq(p1.total, s.total_rows);
  ok(p1.rows[0].id !== p2.rows[0].id && !p1.rows.some(r => p2.rows.some(q => q.id === r.id)), 'pages do not overlap');
  const last = await call('catalog_rows', { offset: p1.total - 3, limit: 25 });
  eq(last.rows.length, 3);
  const f = await call('catalog_rows', { status: 'available', priority: 'P0', limit: 2000 });
  ok(f.total > 0 && f.rows.every(r => r.status === 'available' && r.priority === 'P0'), 'filters');
  eq(f.total, s.summary.by_priority.P0.available + (f.rows.filter(r => r.kind !== 'register').length), 'filtered total agrees with the SDK summary');
  const q = await call('catalog_rows', { query: 'matrix engine', limit: 5 });
  ok(q.total > 0 && q.total < p1.total, 'query narrows');
  const row = await call('catalog_row', { id: p1.rows[3].id });
  eq(row.feature, p1.rows[3].feature);
  let err = null; try { await call('catalog_row', { id: 'NOPE-1' }); } catch (e) { err = e; }
  eq(err.code, 'SQ-200');
});

suite('circuits: visual JSON ↔ CircuitIR');
await full('round trip preserves the gate list for every directly mappable gate', 'circuit_to_ir', async () => {
  const c = directCircuit();
  c.validate();
  const a = await call('circuit_to_ir', { circuit: c.toJSON() });
  eq(a.conversion.rewrites.length, 0, `no rewrites expected: ${JSON.stringify(a.conversion.rewrites)}`);
  const b = await call('circuit_from_ir', { sqir: a.sqir });
  const want = c.toJSON().ops, got = b.circuit.ops;
  eq(got.length, want.length, 'op count');
  for (let i = 0; i < want.length; i++) {
    eq(got[i].gate, want[i].gate, `gate ${i}`);
    deepEq(got[i].qubits, want[i].qubits, `qubits of op ${i} (${want[i].gate})`);
    deepEq(got[i].clbits, want[i].clbits, `clbits of op ${i}`); deepEq(got[i].cond, want[i].cond, `cond of op ${i}`);
    const wp = want[i].params || [], gp = got[i].params || [];
    eq(gp.length, wp.length); wp.forEach((v, k) => close(gp[k], v, 1e-12, `param ${k} of op ${i}`));
    if (want[i].matrix) deepEq(got[i].matrix, want[i].matrix, 'unitary matrix');
  }
  eq(b.circuit.qubits, 4); eq(b.circuit.clbits, 4);
  Circuit.from(b.circuit).validate();
});
await full('symbolic parameters survive, bind through `params`, and unsupported constructs are named', 'circuit_to_ir', async () => {
  const c = { qubits: 2, clbits: 0, ops: [{ gate: 'rx', qubits: [0], params: ['theta/2'] }, { gate: 'crz', qubits: [0, 1], params: ['theta + π/4'] }, { gate: 'ry', qubits: [1], params: ['2^3 * phi'] }] };
  const a = await call('circuit_to_ir', { circuit: c });
  deepEq(a.parameters, ['phi', 'theta']);
  const back = await call('circuit_from_ir', { sqir: a.sqir });
  const bound = Circuit.from(back.circuit).bind({ theta: 0.8, phi: 0.1 });
  close(bound.ops[0].params[0], 0.4, 1e-12); close(bound.ops[1].params[0], 0.8 + Math.PI / 4, 1e-12); close(bound.ops[2].params[0], 0.8, 1e-12);
  const sv = await call('circuit_statevector', { circuit: c, params: { theta: 0.8, phi: 0.1 } });
  const js = evolve(c, { params: { theta: 0.8, phi: 0.1 } }).state;
  ok(maxAmpDiff(js, sv) < 1e-12, 'bound amplitudes agree with JS');
  let e1 = null; try { await call('circuit_run', { circuit: c, shots: 10 }); } catch (e) { e1 = e; }
  eq(e1.code, 'SQ-201', 'unbound run surfaces the SDK error');
  const expectErr = async (circuit, code, word) => {
    let err = null; try { await call('circuit_to_ir', { circuit }); } catch (e) { err = e; }
    ok(err && err.code === code && err.message.includes(word), `${word}: ${err && err.message}`);
  };
  await expectErr({ qubits: 1, ops: [{ gate: 'delay', qubits: [0], params: [100] }] }, 'BRIDGE-GATE', 'delay');
  await expectErr({ qubits: 2, clbits: 2, ops: [{ gate: 'x', qubits: [0], cond: { bits: [0, 1], value: 3 } }] }, 'BRIDGE-CONDITION', '2 classical bits');
  await expectErr({ qubits: 2, ops: [{ gate: 'blk', qubits: [0, 1] }], gates: { blk: { qubits: 2, ops: [] } } }, 'BRIDGE-CUSTOM-GATE', 'blk');
  await expectErr({ qubits: 1, ops: [{ gate: 'frobnicate', qubits: [0] }] }, 'BRIDGE-GATE', 'frobnicate');
});

suite('circuits: JS ↔ Python parity (src/core/statevector.js vs the SDK)');
let worst = 0, worstWhere = '';
const note = (d, where) => { if (d > worst) { worst = d; worstWhere = where; } };
await full('every gate mapping (direct, rewritten, unitary fallback) gives the same amplitudes as the JS core', 'circuit_statevector', async () => {
  const rand = rng(20261222);
  const bad = [];
  for (const [g, q, p, extra] of [...DIRECT_OPS, ...REWRITTEN_OPS]) {
    const c = scramble(new Circuit(4, 0, g), rand);
    c.add(g, q, p || [], extra || {});
    const js = evolve(c).state;
    const py = await call('circuit_statevector', { circuit: c.toJSON() });
    const d = maxAmpDiff(js, py);
    note(d, `${g}${extra && extra.controls ? '+controls' : ''}`);
    if (!(d < 1e-10)) bad.push(`${g} on [${q}]${extra && extra.controls ? ` controls [${extra.controls}]` : ''}: ${d.toExponential(2)}`);
  }
  eq(bad.length, 0, `amplitude mismatch for: ${bad.join('; ')}`);
});
await full('circuit_run (backend auto) agrees with statevector.js on random circuits', 'circuit_run', async () => {
  for (const [seed, n, size] of [[11, 3, 24], [12, 4, 30], [13, 5, 36], [14, 5, 40], [15, 6, 30]]) {
    const c = randomCircuit(seed, n, size);
    c.validate();
    const st = evolve(c).state, pj = probabilities(st);
    const sv = await call('circuit_statevector', { circuit: c.toJSON() });
    const dAmp = maxAmpDiff(st, sv);
    note(dAmp, `random seed ${seed} (statevector)`);
    ok(dAmp < 1e-9, `seed ${seed}: amplitudes differ by ${dAmp}`);
    const r = await call('circuit_run', { circuit: c.toJSON(), shots: 200, seed, backend: 'auto', return_amplitudes: true, max_amplitudes: 65536 });
    ok(typeof r.backend === 'string' && r.backend.length > 0 && r.requested_backend === 'auto', 'backend used is reported');
    eq(r.amplitudes_truncated, false);
    const pp = new Float64Array(1 << n);
    for (const a of r.amplitudes) {
      const i = parseInt(a.state, 2);
      pp[i] = a.p;
      const [re, im] = amp(st, i);
      note(Math.hypot(re - a.re, im - a.im), `random seed ${seed} (${r.backend})`);
    }
    let dP = 0; for (let i = 0; i < pp.length; i++) dP = Math.max(dP, Math.abs(pp[i] - pj[i]));
    note(dP, `random seed ${seed} probabilities`);
    ok(dP < 1e-9, `seed ${seed}: probabilities differ by ${dP} on ${r.backend}`);
    eq(Object.values(r.counts).reduce((a, b) => a + b, 0), 200, 'shots');
    for (const k of Object.keys(r.counts)) ok(pj[parseInt(k, 2)] > 1e-12, `sampled an impossible outcome ${k}`);
  }
});

await full('50 random circuits: SDK amplitudes agree with the JS dense, sparse-matrix, factorised and decision-diagram engines', 'circuit_statevector', async () => {
  const sizes = [3, 4, 5, 6];
  for (let k = 0; k < 50; k++) {
    const n = sizes[k % sizes.length], c = randomCircuit(1000 + k, n, 20 + (k % 25));
    const py = await call('circuit_statevector', { circuit: c.toJSON() });
    const dense = evolve(c).state;
    const sparse = new MatrixEngine().runCircuit(c.toJSON(), { shots: 0 }).state.toDense();
    const fact = runFactorised(c.toJSON(), { shots: 0 }).state, dd = runDecisionDiagram(c.toJSON());
    const unpack = (get) => { const out = new Float64Array(2 << n); for (let i = 0; i < 1 << n; i++) { const [re, im] = get(BigInt(i)); out[2 * i] = re; out[2 * i + 1] = im; } return out; };
    for (const [engine, st, tol] of [['dense', dense, 1e-9], ['matrix-engine', sparse, 1e-9], ['factorised', unpack(i => fact.amplitude(i)), 1e-9], ['decision-diagram', unpack(i => dd.amplitude(i)), 1e-7]]) {
      const d = maxAmpDiff(st, py);
      note(d, `parity circuit ${k} (${engine})`);
      ok(d < tol, `circuit ${k}, ${engine}: amplitudes differ from the SDK by ${d}`);
    }
  }
});

suite('circuits: running');
const bellGates = new Circuit(2, 0, 'bell').add('h', [0]).add('cx', [0, 1]).toJSON();
const bell = new Circuit(2, 2, 'bell').add('h', [0]).add('cx', [0, 1]).measure(0, 0).measure(1, 1).toJSON();
await full('Bell on backend auto: only 00 and 11, backend reported, deterministic for a seed', 'circuit_run', async () => {
  const r = await call('circuit_run', { circuit: bell, shots: 1000, seed: 5, backend: 'auto', return_amplitudes: true });
  deepEq(Object.keys(r.counts).sort(), ['00', '11']);
  eq(r.counts['00'] + r.counts['11'], 1000);
  ok(Math.abs(r.counts['00'] - 500) < 100, `suspicious split ${JSON.stringify(r.counts)}`);
  ok(/^matrix-|^dense-/.test(r.backend), r.backend); eq(r.exact, true); eq(r.measured, true);
  close(r.probabilities['00'], 0.5, 1e-9); close(r.probabilities['11'], 0.5, 1e-9); eq(r.amplitudes.length, 2);
  ok(r.preflight && r.preflight.qubits === 2, 'preflight attached');
  const again = await call('circuit_run', { circuit: bell, shots: 1000, seed: 5, backend: 'auto' });
  deepEq(again.counts, r.counts, 'same seed, same counts');
  for (const backend of ['sparse', 'dense', 'stabilizer', 'statevector', 'legacy:stabilizer']) {
    const x = await call('circuit_run', { circuit: backend.startsWith('legacy') ? { ...bell, clbits: 0, ops: bell.ops.slice(0, 2) } : bell, shots: 200, seed: 1, backend });
    deepEq(Object.keys(x.counts).sort(), ['00', '11'], backend);
    eq(x.requested_backend, backend); ok(x.backend, `${backend} reports the backend used`);
  }
  const st = await call('circuit_run', { circuit: bell, shots: 10, backend: 'stabilizer' });
  eq(st.backend, 'matrix-stabilizer');
});
await full('a requested backend that cannot run is an SDK error, never a silent fallback', 'circuit_run', async () => {
  let e1 = null; try { await call('circuit_run', { circuit: bell, shots: 10, backend: 'gpu' }); } catch (e) { e1 = e; }
  missing(e1);
  eq(e1.code, 'SQ-300'); eq(e1.type, 'FeatureNotAvailableError');
  let e2 = null; try { await call('circuit_run', { circuit: bell, shots: 10, backend: 'warp-drive' }); } catch (e) { e2 = e; }
  eq(e2.code, 'BRIDGE-ARG');
  const t = new Circuit(2, 2).add('h', [0]).add('t', [0]).add('cx', [0, 1]).measure(0, 0).measure(1, 1).toJSON();
  let e3 = null; try { await call('circuit_run', { circuit: t, shots: 10, backend: 'stabilizer' }); } catch (e) { e3 = e; }
  ok(e3 instanceof KernelError && e3.source === 'sansqrit', `non-Clifford circuit on the stabilizer backend must be refused by the SDK: ${e3 && e3.message}`);
});
await full('200-qubit GHZ on backend auto: only 0…0 and 1…1', 'circuit_run', async () => {
  const n = 200;
  const g = new Circuit(n, n, 'ghz200').add('h', [0]);
  for (let i = 0; i + 1 < n; i++) g.add('cx', [i, i + 1]);
  g.measureAll();
  const r = await call('circuit_run', { circuit: g.toJSON(), shots: 500, seed: 9, backend: 'auto' });
  const keys = Object.keys(r.counts).sort();
  deepEq(keys, ['0'.repeat(n), '1'.repeat(n)]);
  eq(r.counts[keys[0]] + r.counts[keys[1]], 500);
  ok(r.counts[keys[0]] > 150 && r.counts[keys[1]] > 150, JSON.stringify(Object.values(r.counts)));
  ok(typeof r.backend === 'string' && r.backend !== 'auto', 'actual backend reported');
  console.log(`      GHZ-200 ran on "${r.backend}" (exact=${r.exact}) in ${r.elapsed_ms} ms`);
});
await full('dynamic circuit (measure → conditional X) and estimate / sample primitives', 'circuit_run', async () => {
  const d = { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'x', qubits: [1], cond: { bits: [0], value: 1 } }, { gate: 'measure', qubits: [1], clbits: [1] }] };
  const r = await call('circuit_run', { circuit: d, shots: 300, seed: 3 });
  deepEq(Object.keys(r.counts).sort(), ['00', '11']); eq(r.dynamic, true);
  const e = await call('estimate', { circuit: bell, observable: { ZZ: 1.0, XX: 0.5, ZI: 2.0 } });
  close(e.value, 1.5, 1e-9); eq(e.exact, true);
  const s = await call('sample', { circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'rx', qubits: [0], params: ['t'] }, { gate: 'measure', qubits: [0], clbits: [0] }] }, parameter_sets: [{ t: 0 }, { t: Math.PI }], shots: 50, seed: 1 });
  deepEq(s.results[0].counts, { 0: 50 }); deepEq(s.results[1].counts, { 1: 50 });
});
await full('support matrix, plan, lint, metrics', 'circuit_support', async () => {
  const s = await call('circuit_support', { circuit: bell });
  ok(s.rows.length >= 9 && s.rows.every(r => 'backend' in r && 'accepted' in r && 'reason' in r), 'rows');
  ok(s.rows.find(r => r.backend === 'gpu' && r.accepted === false), 'gpu is not accepted here');
  const p = await call('circuit_plan', { circuit: bell });
  ok(p.selected && Array.isArray(p.candidates) && p.resources.qubits === 2, JSON.stringify(Object.keys(p)));
  ok(p.legacy_planner && p.legacy_planner.backend, 'legacy planner decision');
  const m = await call('circuit_metrics', { circuit: bell });
  eq(m.depth, 3); eq(m.count_ops.CNOT, 1); eq(m.resource_metrics.two_wire_gates, 1);
  const l = await call('circuit_lint', { circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'x', qubits: [0], cond: { bits: [0], value: 1 } }] } });
  ok(l.diagnostics.some(d => d.code === 'SQ-L003'), JSON.stringify(l.diagnostics));
});

suite('circuits: compiler and exports');
await full('compile to a line coupling map routes the circuit and stays equivalent', 'circuit_compile', async () => {
  const c = new Circuit(4, 0, 'route').add('h', [0]).add('cx', [0, 3]).add('t', [3]).add('cx', [1, 3]).add('rz', [2], [0.3]).add('cx', [0, 2]).toJSON();
  const coupling = [[0, 1], [1, 2], [2, 3]];
  const r = await call('circuit_compile', { circuit: c, coupling, verify: true });
  ok(r.passes.some(p => p.pass === 'routing'), 'routing pass ran');
  ok(/^exact/.test(r.verification), `verification: ${r.verification}`);
  eq(r.manifest.schema, 'sansqrit.compiled/1');
  ok(r.metrics.after.size > r.metrics.before.size, 'routing added operations');
  const out = Circuit.from(r.circuit); out.validate();
  const edges = new Set(coupling.flatMap(([a, b]) => [`${a},${b}`, `${b},${a}`]));
  for (const op of out.ops) if (op.qubits.length === 2) ok(edges.has(op.qubits.join(',')), `two-qubit op ${op.gate} on [${op.qubits}] is off the line`);
  for (const op of out.ops) ok(op.qubits.length <= 2, `op ${op.gate} on ${op.qubits.length} qubits left after routing`);
  const a = evolve(c).state, b = evolve(out).state;
  let re = 0, im = 0; for (let i = 0; i < a.length; i += 2) { re += a[i] * b[i] + a[i + 1] * b[i + 1]; im += a[i] * b[i + 1] - a[i + 1] * b[i]; }
  close(re * re + im * im, 1, 1e-9, 'compiled circuit prepares the same state (checked independently in JS)');
});
await full('exports (SDK-free formats) and QASM import', 'circuit_export', async () => {
  const fmt = await call('circuit_formats');
  for (const f of ['sqir', 'qasm2', 'qasm3', 'sq', 'svg', 'dot', 'text', 'quil', 'qsharp', 'qiskit_source', 'cirq_source']) {
    ok(fmt.export.find(x => x.format === f && x.available), `${f} listed`);
    // the SDK's Quil and Q# emitters are gate-only (they refuse measurements): export the gate part for those two
    const r = await call('circuit_export', { circuit: ['quil', 'qsharp'].includes(f) ? bellGates : bell, format: f });
    ok(typeof r.text === 'string' && r.text.length >= 10 && /cnot|cx|CNOT|CX/.test(r.text), `${f} produced text naming the CNOT: ${r.text.slice(0, 80)}`);
  }
  const q2 = (await call('circuit_export', { circuit: bell, format: 'qasm2' })).text;
  ok(/OPENQASM 2\.0;/.test(q2) && /cx q\[0\], ?q\[1\];/.test(q2));
  ok((await call('circuit_export', { circuit: bell, format: 'svg' })).text.startsWith('<svg'));
  const imp = await call('circuit_import', { text: q2, format: 'qasm' });
  deepEq(imp.circuit.ops.map(o => [o.gate, o.qubits, o.clbits || null]), [['h', [0], null], ['cx', [0, 1], null], ['measure', [0], [0]], ['measure', [1], [1]]]);
  const qk = fmt.export.find(x => x.format === 'qiskit');
  if (!qk.available) {
    let err = null; try { await call('circuit_export', { circuit: bell, format: 'qiskit' }); } catch (e) { err = e; }
    eq(err.code, 'SQ-300', 'qiskit export without qiskit is the SDK\'s own error');
  }
  let bad = null; try { await call('circuit_export', { circuit: bell, format: 'latex' }); } catch (e) { bad = e; }
  eq(bad.code, 'BRIDGE-ARG');
});

suite('MatrixEngine');
await atest('matrix_multiply agrees with a dense JS product (complex values) and reports plan and cache stats', async () => {
  const rand = rng(77), n = 5, m = 4, k = 6;
  const gen = (r, c) => Array.from({ length: r }, () => Array.from({ length: c }, () => (rand() < 0.3 ? 0 : [Math.round(rand() * 20 - 10) / 4, Math.round(rand() * 20 - 10) / 4])));
  const A = gen(n, m), B = gen(m, k);
  const c = (v) => (Array.isArray(v) ? v : [v, 0]);
  const want = Array.from({ length: n }, (_, i) => Array.from({ length: k }, (_, j) => {
    let re = 0, im = 0;
    for (let t = 0; t < m; t++) { const [ar, ai] = c(A[i][t]), [br, bi] = c(B[t][j]); re += ar * br - ai * bi; im += ar * bi + ai * br; }
    return [re, im];
  }));
  await call('matrix_reset');
  const r = await call('matrix_multiply', { a: A, b: B });
  deepEq(r.result.shape, [n, k]);
  let d = 0; for (let i = 0; i < n; i++) for (let j = 0; j < k; j++) d = Math.max(d, Math.hypot(r.result.dense[i][j][0] - want[i][j][0], r.result.dense[i][j][1] - want[i][j][1]));
  ok(d < 1e-12, `max deviation ${d}`);
  for (const [i, j, re, im] of r.result.entries) ok(Math.hypot(re - want[i][j][0], im - want[i][j][1]) < 1e-12, 'sparse entries agree');
  eq(r.stats.plan_misses, 1, 'first product misses the plan cache');
  ok(r.plan && r.plan.selected && r.plan.candidates.formula, 'execution plan');
  const again = await call('matrix_multiply', { a: A, b: B });
  ok(again.stats_delta.plan_hits >= 1 && again.stats_delta.plan_misses === 0, `second product must hit the plan cache: ${JSON.stringify(again.stats_delta)}`);
  const sparse = await call('matrix_multiply', { a: { shape: [2, 2], entries: [[0, 1, 1], [1, 0, [0, 1]]] }, b: [[1, 2], [3, 4]], method: 'adaptive' });
  deepEq(sparse.result.dense, [[[3, 0], [4, 0]], [[0, 1], [0, 2]]]);
  ok(/^adaptive -> /.test(sparse.method));
  let err = null; try { await call('matrix_multiply', { a: [[1, 2]], b: [[1, 2]] }); } catch (e) { err = e; }
  eq(err.code, 'SQ-200', 'shape mismatch is the SDK\'s ValidationError');
});
await full('matrix_plan, matrix_inspect, matrix_stats, matrix_benchmark, matrix_reset', 'matrix_benchmark', async () => {
  const a = [[1, 2], [3, 4]], b = [[5, 6], [7, 8]];
  const p = await call('matrix_plan', { a, b });
  eq(p.formulas['0,0'], 'A[0,0]*B[0,0] + A[0,1]*B[1,0]'); eq(p.terms, 8); eq(p.output_entries, 4);
  ok(/^[0-9a-f]{64}$/.test(p.fingerprint));
  const i = await call('matrix_inspect', { a, b });
  eq(i.fingerprint, p.fingerprint); eq(i.terms.length, 8);
  deepEq(i.result.map(x => x.value[0]), [19, 22, 43, 50]);
  const bench = await call('matrix_benchmark', { size: 12, density: 0.3, repeats: 2, seed: 1 });
  eq(bench.schema, 'sansqrit.matrix-benchmark/1'); ok(bench.samples.formula_cold && bench.samples.numpy_blas, 'samples returned verbatim');
  const s = await call('matrix_stats');
  ok(s.stats.plan_hits + s.stats.plan_misses > 0);
  const z = await call('matrix_reset');
  eq(z.stats.plan_hits + z.stats.plan_misses, 0);
});

suite('misc ops');
await atest('doctor, tariffs, quote, jobs', async () => {
  const d = await call('doctor');
  eq(d.sansqrit_version, hello.versions.sansqrit);
  ok(path.resolve(d.cwd).toLowerCase() === path.resolve(ROOT, 'workspace').toLowerCase(), `kernel cwd is the workspace: ${d.cwd}`);
  const t = await call('tariffs');
  ok(t.tariffs.length > 5 && t.tariffs.every(x => x.provider && x.source), 'tariffs');
  const q = await call('quote', { provider: 'ibm', device: 'pay_as_you_go', minutes: 2 });
  eq(q.amount, 2 * t.tariffs.find(x => x.provider === 'ibm' && x.device === 'pay_as_you_go').per_minute);
  let err = null; try { await call('quote', { provider: 'ibm', device: 'pay_as_you_go' }); } catch (e) { err = e; }
  eq(err.code, 'SQ-200');
  const j = await call('jobs_list');
  ok(Array.isArray(j.jobs)); ok(path.resolve(j.home).toLowerCase().startsWith(ROOT.toLowerCase()), 'job store is inside the project');
});
await full('stored job (run_function store:true → job_get)', 'run_function', async () => {
  let r;
  try {
    r = await call('run_function', { name: 'optimization.knapsack', inputs: { values: [6, 5, 4], weights: [3, 2, 2], capacity: 4 }, store: true });
  } catch (e) {
    // The SDK's artifact store writes <SANSQRIT_HOME>/artifacts/<2 hex>/<62 hex>.tmp. Under a very deep project folder that
    // exceeds Windows MAX_PATH (260) when long paths are disabled. That is a property of this folder, not of the bridge:
    // check that the SDK's own error came through unchanged and say loudly that the job path was not verified.
    const home = path.join(ROOT, 'data', 'sansqrit_home', 'artifacts', 'aa', 'b'.repeat(62) + '.tmp');
    if (process.platform === 'win32' && home.length >= 260 && e.type === 'FileNotFoundError') {
      ok(/artifacts/.test(e.message) && e.traceback, 'the OS error is passed through with its traceback');
      envNotes.push(`stored jobs NOT VERIFIED: artifact path is ${home.length} characters (> 259, Windows MAX_PATH; LongPathsEnabled is off). Move the project to a shorter folder.`);
      console.log(`      ████ NOT VERIFIED ████ ${envNotes[envNotes.length - 1]}`);
      return;
    }
    throw e;
  }
  ok(/^job_/.test(r.job_id), 'job id');
  const job = await call('job_get', { id: r.job_id });
  eq(job.state, 'succeeded'); eq(job.result.objective, 9);
  ok((await call('jobs_list')).jobs.some(j => j.id === r.job_id), 'job listed');
});
await full('domain calls (allow-list)', 'domain', async () => {
  const g = await call('domain', { call: 'grover_search', args: { n: 3, marked: [5], shots: 128, seed: 1 } });
  eq(g.result.answer, 5); ok(g.result.success_probability > 0.9); ok(g.circuit && g.circuit.qubits === 3, 'visual circuit attached');
  ok((await evolve(g.circuit)).state.length === 16, 'attached circuit runs in the JS core');
  close(probabilities(evolve(g.circuit).state)[5], g.result.success_probability, 1e-9, 'JS core reproduces the SDK success probability');
  const v = await call('domain', { call: 'vqe_h2', args: {} });
  close(v.result.energy, -1.857275, 1e-4);
  const h = await call('domain', { call: 'h2_model', args: { distance: 0.74 } });
  close(h.result.fci_energy, -1.13728, 1e-4);
  const nd = await call('domain', { call: 'noisy_density', args: { circuit: { qubits: 2, clbits: 0, ops: bell.ops.slice(0, 2) }, depolarizing: 0.05 } });
  close(nd.result.probabilities.reduce((a, b) => a + b, 0), 1, 1e-9); ok(nd.result.probabilities[1] > 0.001, 'noise leaks into 01');
  let err = null; try { await call('domain', { call: 'os_system', args: {} }); } catch (e) { err = e; }
  eq(err.code, 'BRIDGE-ARG', 'calls outside the allow-list are refused');
});

suite('robustness');
await atest('calls are serialised in order', async () => {
  await call('exec', { code: 'log = []' });
  const rs = await Promise.all([1, 2, 3, 4, 5].map(i => call('exec', { code: `import time\ntime.sleep(${i === 1 ? 0.3 : 0})\nlog.append(${i})\nlist(log)` })));
  eq(rs[4].result_repr, '[1, 2, 3, 4, 5]');
});
await atest('a huge reply line and a huge request line pass intact', async () => {
  const text = 'é☃'.repeat(400000);
  const r = await call('exec', { code: `s = ${JSON.stringify(text)}\nprint(len(s))\ndisplay({"s": s})` });
  eq(r.stdout, '800000\n'); eq(r.displays[0].data.s.length, 800000); eq(r.displays[0].data.s.slice(0, 4), 'é☃é☃');
});
await atest('writes to the real stdout file descriptor cannot corrupt the protocol', async () => {
  const r = await call('exec', { code: 'import os\nos.write(1, b\'{"id": 1, "ok": true}\\nnot json\\n\')\nprint("still fine")' });
  eq(r.stdout, 'still fine\n'); eq(r.error, undefined);
  eq((await call('ping', { echo: 'x' })).echo, 'x');
});
await atest('timeout kills the kernel, the call rejects clearly, the kernel restarts and the next call works', async () => {
  await call('exec', { code: 'survivor = 123' });
  const pidBefore = kernel.status().pid;
  let err = null;
  const queued = [];
  const slow = call('exec', { code: 'import time\ntime.sleep(60)' }, { timeoutMs: 1500 }).catch(e => { err = e; });
  queued.push(call('ping', { echo: 'queued-behind-timeout' }));
  await slow;
  ok(err instanceof KernelError && err.code === 'KERNEL_TIMEOUT' && /1500 ms/.test(err.message), err && err.message);
  const q = await queued[0];
  eq(q.echo, 'queued-behind-timeout', 'a call queued behind the timed-out one runs on the new kernel');
  const st = kernel.status();
  eq(st.state, 'ready'); ok(st.pid && st.pid !== pidBefore, 'new process'); ok(st.restarts >= 1);
  const r = await call('exec', { code: 'survivor' });
  eq(r.error.type, 'NameError', 'the namespace is lost on restart (documented)');
});
await atest('interrupt() rejects the running call and restarts; a crash of the child is survived', async () => {
  let err = null;
  const p = call('exec', { code: 'import time\ntime.sleep(60)' }).catch(e => { err = e; });
  await new Promise(r => setTimeout(r, 400));
  await kernel.interrupt();
  await p;
  eq(err.code, 'KERNEL_INTERRUPTED');
  eq((await call('ping', { echo: 1 })).echo, 1);
  let crash = null;
  try { await call('exec', { code: 'import os\nos._exit(7)' }); } catch (e) { crash = e; }
  ok(crash && crash.code === 'KERNEL_EXITED' && /code 7/.test(crash.message), crash && crash.message);
  eq((await call('ping', { echo: 2 })).echo, 2, 'auto-restart on the next call');
});

suite('HTTP API (api_python.js)');
await kernel.stop();
await atest('routes: status, config, ops, call, exec, exec-stream, lifecycle', async () => {
  let saved = null;
  const api = createPythonApi({ root: ROOT, getConfig: () => ({}), saveConfig: (c) => { saved = c; } });
  const req = async (method, p, body, q = '') => {
    const out = { events: [] };
    const handled = await api.handle({
      method, path: p, query: new URLSearchParams(q), readJson: async () => body,
      send: (status, obj) => { out.status = status; out.body = obj; },
      sse: () => ({ write: (event, data) => out.events.push({ event, data }), close: () => { out.closed = true; } }),
    });
    out.handled = handled;
    return out;
  };
  try {
    eq((await req('GET', '/api/v4/other')).handled, false, 'foreign paths are not handled');
    const s0 = await req('GET', '/api/v4/py/status');
    eq(s0.status, 200); eq(s0.body.status.state, 'stopped');
    const st = await req('POST', '/api/v4/py/start');
    eq(st.status, 200); eq(st.body.status.state, 'ready'); ok(st.body.status.hello.versions.sansqrit);
    const ops = await req('GET', '/api/v4/py/ops');
    ok(ops.body.capabilities.includes('exec'));
    const cfg = await req('GET', '/api/v4/py/config');
    ok(cfg.body.config.resolved.python, 'resolved python');
    const badCfg = await req('POST', '/api/v4/py/config', { python: path.join(ROOT, 'no', 'such', 'python.exe') });
    eq(badCfg.status, 400);
    const notPy = await req('POST', '/api/v4/py/config', { python: process.execPath });
    eq(notPy.status, 400, 'a non-Python executable is refused');
    const badSdk = await req('POST', '/api/v4/py/config', { sdkSrc: ROOT });
    eq(badSdk.status, 400); eq(saved, null, 'nothing saved on invalid config');
    const ping = await req('POST', '/api/v4/py/call', { op: 'ping', args: { echo: 'hi' } });
    eq(ping.status, 200); eq(ping.body.ok, true); eq(ping.body.result.echo, 'hi');
    const unknown = await req('POST', '/api/v4/py/call', { op: '__import__' });
    eq(unknown.status, 400); eq(unknown.body.error.code, 'UNKNOWN_OP');
    const opErr = await req('POST', '/api/v4/py/call', { op: 'catalog_row', args: { id: 'NOPE-1' } });
    eq(opErr.status, 200); eq(opErr.body.ok, false); eq(opErr.body.error.code, 'SQ-200');
    const ex = await req('POST', '/api/v4/py/exec', { code: 'a = 6\na * 7', cell_id: 'n1' });
    eq(ex.body.result.result_repr, '42');
    const sse = await req('POST', '/api/v4/py/exec-stream', { code: 'print("one")\ndisplay({"k": a})\nprint("two")\na', cell_id: 'n2' });
    eq(sse.closed, true);
    deepEq(sse.events.map(e => e.event).filter(e => e !== 'stream'), ['start', 'display', 'done']);
    eq(sse.events.filter(e => e.event === 'stream').map(e => e.data.text).join(''), 'one\ntwo\n');
    const doneEv = sse.events[sse.events.length - 1].data;
    eq(doneEv.ok, true); eq(doneEv.result.result_repr, '6'); eq(doneEv.result.cell_id, 'n2');
    const to = await req('POST', '/api/v4/py/exec', { code: 'import time\ntime.sleep(30)', timeoutMs: 1200 });
    eq(to.status, 504); eq(to.body.error.code, 'KERNEL_TIMEOUT');
    if (!degraded) {
      // custom gates and app-syntax expressions are expanded / evaluated in Node before the kernel sees them
      const custom = { qubits: 2, clbits: 0, ops: [{ gate: 'blk', qubits: [0, 1], params: ['asin(1)'] }], gates: { blk: { qubits: 2, params: ['a'], ops: [{ gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'cx', qubits: [0, 1] }] } } };
      const sv = await req('POST', '/api/v4/py/call', { op: 'circuit_statevector', args: { circuit: custom } });
      eq(sv.body.ok, true, JSON.stringify(sv.body.error));
      ok(maxAmpDiff(evolve(custom).state, sv.body.result) < 1e-12, 'custom-gate circuit agrees with JS');
      const invalid = await req('POST', '/api/v4/py/call', { op: 'circuit_run', args: { circuit: { qubits: 1, ops: [{ gate: 'h', qubits: [4] }] } } });
      eq(invalid.body.ok, false); eq(invalid.body.error.code, 'CIRCUIT_INVALID');
    }
    const stop = await req('POST', '/api/v4/py/stop');
    eq(stop.body.status.state, 'stopped');
    eq((await req('GET', '/api/v4/py/nope')).status, 404);
  } finally {
    await api.kernel.stop();
  }
});

await kernel.stop();
console.log(`\nJS ↔ Python parity: max deviation ${worst.toExponential(3)}${worstWhere ? ` (${worstWhere})` : ''}${degraded ? ' — NOT MEASURED (degraded)' : ''}`);
console.log(`Kernel start-up: ${startupMs} ms`);
for (const n of envNotes) console.log(`████ NOT VERIFIED ████ ${n}`);
if (degraded) {
  console.log(`\n████ DEGRADED ████ the kernel's Python lacks: ${hello.degraded.map(d => d.feature).join(', ')}.`);
  console.log(`  ${notVerified.length} checks were NOT verified against the SDK (only the degraded contract was asserted):`);
  for (const n of notVerified) console.log(`   - ${n}`);
  console.log('  Fix: point SANSQRIT_PYTHON (or the Python setting) at an interpreter with numpy and scipy, then run this test again.');
}
const res = done();
process.exit(res.failed ? 1 : 0);
