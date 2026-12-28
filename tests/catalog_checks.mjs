// Evidence for catalog rows that are about the repository, server, CLI, Python client and documents.
// The last line, "CHECKS [...]", is read by scripts/coverage.mjs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runEngine, engineCatalog, stopEngine } from '../src/server/engine.js';
import { SanskritInterpreter, CANNED } from '../src/dsl/interpreter.js';
import { compileFormula } from '../src/core/formula.js';
import { generate } from '../scripts/project_files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const PYTHON = process.env.SQV_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const results = [];
async function check(name, ids, partial, fn) {
  // SQV_ONLY runs a few checks while working on them; the coverage run never sets it
  if (process.env.SQV_ONLY && !new RegExp(process.env.SQV_ONLY).test(name)) return;
  let ok = true, detail = '';
  try { await fn(); } catch (e) { ok = false; detail = String(e && e.message || e).slice(0, 600); }
  results.push({ name, ids: ids.split(/\s+/).filter(Boolean), partial: partial.split(/\s+/).filter(Boolean), ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? '  ' + detail : ''}`);
  if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error title=Catalog check failed: ${name}::${detail.replace(/[\r\n]+/g, ' ')}`);
}
async function dsl(code, options = {}) {
  const logs = [];
  await new SanskritInterpreter({ output: () => {}, onLog: (e) => logs.push(e.text || String(e)), ...options }).run(code);
  return logs.join('\n');
}
const refused = (code, pattern, options) => assert.rejects(() => dsl(code, options), pattern);
const cli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/sqv.js'), ...args], { cwd: ROOT, encoding: 'utf8' });
const python = (code) => {
  const r = spawnSync(PYTHON, ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'python'))})\n${code}`], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || String(r.error));
  return r.stdout.trim();
};
const BELL = { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };

await check('dsl_sandbox_escapes', 'NEW-010 V2-171', '', async () => {
  const no = /not allowed/;
  for (const code of [
    'a = []\nF = a.constructor\nG = F.constructor\nprint(G("return 1")())',
    'print(constructor)',
    'a = {}\nprint(a["constructor"])',
    'a = {}\nprint(a["__proto__"])',
    'a = []\nprint(a["constructor"])',
    'a = {}\na["__proto__"] = 1',
    'a = {}\nprint(a.get("constructor"))',
    'a = {"__proto__": 1}',
    'k = ["constructor"]\na = []\nprint(a[k])',
  ]) await refused(code, no);
  await refused('x = 0\nwhile True:\n    x = x + 1', /statements|time limit/, { maxSteps: 2000 });
  await refused('a = arange(0, 1000000000)', /limited/);
  // nothing in the language reaches the host
  for (const code of ['print(process)', 'print(require)', 'print(globalThis)']) assert.equal((await dsl(code)).trim(), 'None', code);
  assert.match(await dsl('x = 2\nprint(x * 3)'), /6/);
});

await check('formula_column_is_not_javascript', '', '', async () => {
  assert.equal(compileFormula('row["revenue"] - row["cost"]')({ revenue: 10, cost: 4 }), 6);
  assert.equal(compileFormula('unit_price * 2 > 5 ? "hi" : "lo"')({ 'unit price': 3 }), 'hi');
  for (const hostile of ['process.exit(1)', 'row["a"].constructor', 'a.constructor("return 1")()', 'Function("return 1")', 'globalThis', 'constructor', 'row.__proto__', '(()=>1)()']) {
    assert.throws(() => compileFormula(hostile)({ a: 1 }), undefined, hostile);
  }
  assert.ok(!/Function\(\s*'row'/.test(read('src/server/server.js')));
});

await check('illustrative_labels', 'NEW-017', 'V2-162', async () => {
  const logs = await dsl('a = hartree_fock("H2")\nb = hhl_solve()\nc = run_gwas()\nprint(a["illustrative"])\nprint(b)');
  assert.equal((logs.match(/\[illustrative\]/g) || []).length >= 3, true);
  assert.ok(!/speedup/.test(logs));
  assert.ok(CANNED.size > 20);
});

const PORT = 4100 + (process.pid % 400);
await check('git_endpoints_and_origin', 'NEW-001 G-08', 'G-11 NEW-002', async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'src/server/server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  const base = `http://localhost:${PORT}`;
  try {
    for (let i = 0; ; i++) {
      try { await fetch(base + '/api/v4/session'); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
    }
    const session = await fetch(base + '/api/v4/session');
    const { token } = await session.json();
    assert.equal(session.headers.get('access-control-allow-origin'), null);
    const push = (headers, body = { remote: 'origin', branch: 'main; calc.exe' }) => fetch(base + '/api/github/push', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    assert.equal((await push({})).status, 401);
    assert.equal((await push({ 'x-sansqrit-token': token, origin: 'http://evil.example' })).status, 403);
    assert.equal((await fetch(base + '/api/v4/session', { headers: { origin: 'http://evil.example' } })).status, 403);
    const hostile = await (await push({ 'x-sansqrit-token': token })).json();
    assert.notEqual(hostile.ok, true);
    assert.match(String(hostile.error), /Invalid remote or branch name/, 'a branch name carrying a shell separator is refused by name, not passed on');
    // The server answers on loopback only: a Host header for somewhere else is refused outright.
    // fetch() will not send a Host of its own choosing, so this one goes out over plain http.
    const withHost = (hostHeader) => new Promise((resolve, reject) => {
      const request = http.request({ host: '127.0.0.1', port: PORT, path: '/api/v4/session', headers: { host: hostHeader } }, (r) => { r.resume(); resolve(r.statusCode); });
      request.on('error', reject);
      request.end();
    });
    assert.equal(await withHost('evil.example'), 403);
    assert.equal(await withHost(`localhost:${PORT}`), 200);
    // and a request that looks like a form post from another site is refused even with the token
    assert.equal((await push({ 'x-sansqrit-token': token, 'sec-fetch-site': 'cross-site' })).status, 403);
    const src = read('src/server/server.js');
    const git = src.slice(src.indexOf("u.startsWith('/api/github/')"), src.indexOf("u.startsWith('/api/github/')") + 4000);
    assert.ok(git.includes('execFileSync') && !/execSync\(\s*[`'"]git/.test(src));
    assert.ok(!/shell\s*:\s*true/.test(git), 'no shell is opened for a request');
    for (const bad of ['-upload-pack=calc.exe', '../../etc', 'a b', 'main;calc']) {
      const out = await (await push({ 'x-sansqrit-token': token }, { remote: 'origin', branch: bad })).json();
      assert.notEqual(out.ok, true, `"${bad}" must not reach git`);
    }
  } finally { server.kill(); }
});

await check('cli_exit_codes_and_atomic_output', 'CMP-146', '', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-'));
  try {
    const request = path.join(tmp, 'request.json'), out = path.join(tmp, 'out.json');
    fs.writeFileSync(request, JSON.stringify({ circuit: BELL, basis: 'ibm' }));
    assert.equal(cli('engine', 'translate', '--args', request, '--out', out).status, 0);
    assert.ok(JSON.parse(fs.readFileSync(out, 'utf8')));
    assert.deepEqual(fs.readdirSync(tmp).sort(), ['out.json', 'request.json']);
    const bad = cli('engine', 'translate', '--args', JSON.stringify({ circuit: BELL, basis: 'nope' }));
    assert.equal(bad.status, 1);
    assert.ok(JSON.parse(bad.stderr).error);
    assert.equal(cli('engine', 'translate', '--wrong').status, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

await check('python_compiler_api', 'CMP-145', '', async () => {
  const out = python(`import json, sqv_engine as sqv
old = sqv.compile(sqv.bell(), target='ibm')
sym = sqv.compile({'qubits':1,'ops':[{'gate':'rx','qubits':[0],'params':['theta']}]}, target='u', values={'theta':0.25})
try:
    sqv.compile(sqv.bell(), target='not-a-target'); message = ''
except sqv.EngineError as e:
    message = str(e)
print(json.dumps([bool(old), bool(sym), message, sqv.__version__]))`);
  const [old, sym, message, version] = JSON.parse(out);
  assert.ok(old && sym && message.length > 5);
  assert.equal(version, '4.0.0');
});

await check('python_cli_parity', 'V2-158', '', async () => {
  const args = { circuit: BELL, shots: 500, seed: 11 };
  const viaCli = JSON.parse(cli('engine', 'run_circuit', '--args', JSON.stringify(args)).stdout);
  const viaPython = JSON.parse(python(`import json, sqv_engine as sqv
print(json.dumps(sqv.run('run_circuit', **json.loads(${JSON.stringify(JSON.stringify(args))}))))`));
  const stable = (r) => JSON.stringify(r, (k, v) => (/^ms$|_ms|_us|seconds|time|elapsed/i.test(k) ? undefined : v));
  assert.equal(stable(viaCli), stable(viaPython));
});

await check('algorithm_notebook_runs', 'V2-182', '', async () => {
  const notebook = JSON.parse(read('notebooks/engine_tour.ipynb'));
  const code = notebook.cells.filter((c) => c.cell_type === 'code').map((c) => c.source.join('')).join('\n');
  const out = python(`import os\nos.chdir(${JSON.stringify(ROOT)})\n${code}`);
  assert.match(out, /type:/);
  assert.match(out, /baseline:/);
});

await check('seeded_compilation_is_reproducible', 'CMP-029', '', async () => {
  const circuit = { qubits: 5, ops: [] };
  for (let i = 0; i < 40; i++) circuit.ops.push(i % 3 ? { gate: 'cx', qubits: [i % 5, (i * 3 + 1) % 5 === i % 5 ? (i + 1) % 5 : (i * 3 + 1) % 5] } : { gate: 'rz', qubits: [i % 5], params: [i / 7] });
  for (const [op, args] of [['route', { circuit, topology: 'line' }], ['translate', { circuit, basis: 'ibm' }], ['compile_optimize', { circuit, level: 3 }]]) {
    const run = async () => JSON.stringify(await runEngine(op, args), (k, v) => (/^ms$|_ms|_us|seconds|time|elapsed/i.test(k) ? undefined : v));
    const first = await run();
    stopEngine();                       // a fresh process must give the same result
    assert.equal(await run(), first, op);
  }
});

await check('bell_statistics_with_fixed_seed', 'V2-166', '', async () => {
  const shots = 4000;
  for (const seed of [1, 2, 3]) {
    const { counts } = await runEngine('run_circuit', { circuit: BELL, shots, seed });
    assert.ok(Object.keys(counts).every((k) => k === '00' || k === '11'));
    const sigma = Math.sqrt(shots * 0.25);
    assert.ok(Math.abs((counts['00'] || 0) - shots / 2) < 5 * sigma, JSON.stringify(counts));
    assert.deepEqual((await runEngine('run_circuit', { circuit: BELL, shots, seed })).counts, counts);
  }
});

await check('custom_gates_reuse_the_runtime', 'API-020', '', async () => {
  const s = Math.SQRT1_2;
  const circuit = { qubits: 1, ops: [{ gate: 'unitary', qubits: [0], matrix: [s, 0, s, 0, s, 0, -s, 0] }] };
  const { counts } = await runEngine('run_circuit', { circuit, shots: 200, seed: 4 });
  assert.deepEqual(Object.keys(counts).sort(), ['0', '1']);
  await assert.rejects(() => runEngine('run_circuit', { circuit: { qubits: 1, ops: [{ gate: 'unitary', qubits: [0], matrix: [1, 0, 0, 0, 0, 0, 2, 0] }] } }), /not unitary/);
});

await check('invalid_inputs_are_rejected', '', 'API-010', async () => {
  await assert.rejects(() => runEngine('statevector', {}), /circuit/);
  await assert.rejects(() => runEngine('statevector', { circuit: { qubits: 1, ops: [{ gate: 'cx', qubits: [0, 1] }] } }));
  await assert.rejects(() => runEngine('estimator', { x: [[1]], y: [1, 2] }));
});

await check('lazy_loading', 'API-003', '', async () => {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/^\s*(?:import|export)[^'"\n]*?from\s+['"](\.[^'"]+)['"]/gm)) walk(path.resolve(path.dirname(file), m[1]));
  };
  walk(path.join(ROOT, 'src/core/statevector.js'));
  walk(path.join(ROOT, 'src/core/circuit.js'));
  const domain = [...seen].filter((f) => /(chemistry|qml|qec|variational|matrix_engine|matrix_advanced|parquet)\.js$/.test(f));
  assert.deepEqual(domain, []);
});

await check('version_alignment', 'V2-161', '', async () => {
  const version = JSON.parse(read('package.json')).version;
  assert.equal(JSON.parse(read('package-lock.json')).version, version);
  assert.equal(read('rust/Cargo.toml').match(/^version = "(.+)"/m)[1], version);
  assert.equal(read('src/server/api_v4.js').match(/VERSION = '(.+)'/)[1], version);
  assert.equal(read('python/sqv_engine.py').match(/__version__ = "(.+)"/)[1], version);
  assert.equal(read('bin/sqv.js').match(/serverInfo: \{[^}]*version: '([^']+)'/)[1], version);
});

await check('repository_hygiene', 'NEW-016', 'NEW-004', async () => {
  const ignore = read('.gitignore').split('\n');
  for (const line of ['jobs/', 'data/', '*.zip', 'rust/target/', '.env']) assert.ok(ignore.includes(line), line);
  const found = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (['node_modules', 'target', 'data', 'jobs'].includes(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(zip|autosave|tar\.gz)$/.test(e.name)) found.push(e.name); } };
  walk(ROOT);
  assert.deepEqual(found, []);
});

await check('generated_files_are_current', 'NEW-006', 'V2-170 V2-176', async () => {
  for (const [p, text] of Object.entries(await generate())) assert.equal(read(p), text.replace(/\r\n/g, '\n'), `${p} is stale: run node scripts/project_files.mjs`);
  const sbom = JSON.parse(read('docs/SBOM.cdx.json'));
  assert.ok(sbom.components.every((c) => c.licenses.length === 1), 'a component has no license');
});

await check('documents_run_and_links_resolve', 'V2-183 CMP-150', '', async () => {
  const docs = [...fs.readdirSync(ROOT).filter((f) => f.endsWith('.md')), ...fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];
  const broken = [];
  for (const doc of docs) {
    for (const m of read(doc).replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(m[1])) continue;                    // external links are not fetched
      if (!fs.existsSync(path.resolve(ROOT, path.dirname(doc), decodeURIComponent(m[1])))) broken.push(`${doc} -> ${m[1]}`);
    }
  }
  assert.deepEqual(broken, []);
  let ran = 0;
  for (const m of read('docs/COMPILER_SDK.md').matchAll(/```json engine:(\w+)\n([\s\S]*?)\n```/g)) { await runEngine(m[1], JSON.parse(m[2])); ran++; }
  assert.ok(ran >= 6);
  const snippet = read('docs/COMPILER_SDK.md').match(/```python\n([\s\S]*?)\n```/)[1];
  python(snippet);
  const ops = await engineCatalog();
  const api = read('docs/ENGINE_API.md');
  assert.ok(ops.every((o) => api.includes(`### ${o.name}\n`)));
});

// Files written by Apache Arrow must read back identically, and Arrow must read ours.
await check('python_circuit_builder', 'CMP-014 V2-185', '', async () => {
  python(`
import json, math, sqv_engine
from sqv_circuit import Circuit, Parameter, Explorer, InputError
def refused(f, word):
    try: f()
    except (InputError, sqv_engine.EngineError) as e: assert word in str(e), str(e); return
    raise AssertionError('accepted: ' + word)
# a numeric circuit
bell = Circuit(2).h(0).cx(0, 1)
assert bell.to_dict()['ops'] == sqv_engine.bell()['ops'] and abs(bell.expectation(ZZ=1) - 1) < 1e-12
# a symbolic rotation: exact text, no Python evaluation, one name shared by two gates
t = Parameter('t')
c = Circuit(2).rx(0, 2 * t + math.pi / 4).ry(1, t / 2 - 1).rx(1, -t)
assert c.parameters == ['t']
b = c.bind(t=0.3)
want = Circuit(2).rx(0, 0.6 + math.pi / 4).ry(1, 0.15 - 1).rx(1, -0.3)
assert b.equivalent(want)['equivalent'] and not b.equivalent(Circuit(2).rx(0, 0.6))['equivalent']
# controlled gates against their definition
for name, angle in (('x', ()), ('z', ()), ('h', ()), ('rx', (0.7,)), ('p', (0.4,)), ('rz', (1.1,))):
    a = getattr(Circuit(2).control(1), name)(0, *angle)
    zero, one = Circuit(2).h(0).t(0), Circuit(2).h(0).t(0).x(1)
    for start, on in ((zero, False), (one, True)):
        left = Circuit.from_dict(start.to_dict()); left.control(1); getattr(left, name)(0, *angle)
        right = Circuit.from_dict(start.to_dict())
        if on: getattr(right, name)(0, *angle)
        for word in ('IX', 'IY', 'IZ'): assert abs(left.expectation(**{word: 1}) - right.expectation(**{word: 1})) < 1e-10, name
assert Circuit(3).control(0, 1).x(2).to_dict()['ops'][0]['gate'] == 'ccx'
s = 1 / math.sqrt(2)
assert Circuit(1).matrix([[s, s], [s, -s]], 0).equivalent(Circuit(1).h(0))['equivalent']
refused(lambda: Circuit(1).matrix([[1, 1], [0, 1]], 0).statevector(), 'unitary')
refused(lambda: Circuit(2).cx(0, 0), 'twice'); refused(lambda: Circuit(2).h(2), 'outside'); refused(lambda: Circuit(1).rx(0, float('nan')), 'finite'); refused(lambda: Parameter('a b'), 'identifier')
# notebook explorer: a change rebinds and reruns, within the limits
e = Explorer(Circuit(1).rx(0, t), max_shots=2000, max_runs=3, t=0.0)
assert e.counts == {'0': 1000} and '<svg' in e._repr_html_() and '<svg' in e.circuit._repr_svg_()
assert e.set(t=math.pi).counts == {'1': 1000}
refused(lambda: e.set(shots=5000), 'between 1 and 2000'); refused(lambda: e.set(q=1), 'no parameter'); e.set(t=1.0); refused(lambda: e.set(t=2.0), 'used its 3 runs')
refused(lambda: Explorer(Circuit(20).h(0)), 'limit of 16')
`);
});

await check('python_typed_functions', 'API-009', '', async () => {
  python(`
import inspect, typing, sqv_functions as f, sqv_engine
ops = {o['name']: o for o in sqv_engine.operations()}
assert set(f.__all__) == set(ops)
for name, o in ops.items():
    g = getattr(f, name); s = inspect.signature(g); hints = typing.get_type_hints(g)
    assert hints['return'] is dict and g.__doc__.rstrip('.') == o['summary'].rstrip('.'), name
    for k in o['example']: assert k in s.parameters or k in ('from', 'lambda', 'in'), (name, k)
    assert all(p.kind is not p.POSITIONAL_OR_KEYWORD for p in s.parameters.values())
assert f.expectation(circuit=sqv_engine.bell(), observable=[['ZZ', 1]])['value'] > 0.999
try: f.expectation(sqv_engine.bell()); raise SystemExit('positional accepted')
except TypeError: pass
`);
});

await check('python_input_adapters', 'API-010', '', async () => {
  python(`
import math
from sqv_circuit import adapt, quantity, InputError
def refused(f, word):
    try: f()
    except InputError as e: assert word in str(e), str(e); return
    raise AssertionError('accepted: ' + word)
schema = {'returns': (None,), 'covariance': (2, 2), 'budget': float}
good = {'returns': [0.1, 0.2], 'covariance': [[1, 0], [0, 1]], 'budget': 3}
assert adapt(good, schema)['budget'] == 3.0 and adapt('{"returns":[1],"covariance":[[1,2],[2,1]],"budget":1}', schema)['returns'] == [1.0]
class Table:
    def to_dict(self): return good
class Array:
    def tolist(self): return [[1.0, 0.0], [0.0, 1.0]]
assert adapt(Table(), schema)['returns'] == [0.1, 0.2] and adapt({**good, 'covariance': Array()}, schema)['covariance'][1] == [0.0, 1.0]
refused(lambda: adapt({k: v for k, v in good.items() if k != 'budget'}, schema), "missing field 'budget'")
refused(lambda: adapt({**good, 'covariance': [[1, 0]]}, schema), 'length 1, expected 2')
refused(lambda: adapt({**good, 'covariance': [[1, 0], [1]]}, schema), 'covariance[1]')
refused(lambda: adapt({'m': [[1], [1, 2]]}, {'m': (None, None)}), 'different lengths')
refused(lambda: adapt({**good, 'budget': '3'}, schema), 'must be a number'); refused(lambda: adapt({**good, 'budget': True}, schema), 'must be a number')
refused(lambda: adapt({**good, 'returns': [math.inf]}, schema), 'finite'); refused(lambda: adapt('{"budget": NaN}', schema), 'finite'); refused(lambda: adapt([1], schema), 'expected fields')
assert abs(quantity(180, 'deg', 'angle') - math.pi) < 1e-15 and math.isclose(quantity(5, 'us', 'time'), 5e-6)
refused(lambda: quantity(5, 'GHz', 'time'), 'not a unit of time'); refused(lambda: quantity(1, 'rad', 'mass'), 'unknown kind')
`);
});

if (process.env.SANSQRIT_PYTHON) await check('lines_of_code_benchmark', 'API-039', '', async () => {
  const r = spawnSync(process.env.SANSQRIT_PYTHON, ['-B', path.join(ROOT, 'examples/python/loc_benchmark.py')], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const v = JSON.parse(r.stdout);
  assert.equal(v.tasks.length, 5);
  // the figure is recorded, not chosen: the document must repeat what the run measured
  assert.ok(read('docs/PYTHON.md').includes(`${Math.round(v.median_reduction * 100)}%`), String(v.median_reduction));
});

// This one needs an interpreter that actually has pyarrow; without it there is nothing to compare
// against, so it is left out rather than failed. COM-014 stands on data_adapters_round_trip instead.
const HAS_PYARROW = Boolean(process.env.SANSQRIT_PYTHON) && spawnSync(process.env.SANSQRIT_PYTHON || 'python', ['-I', '-c', 'import pyarrow'], { encoding: 'utf8' }).status === 0;
if (HAS_PYARROW) await check('columnar_files_match_apache_arrow', '', 'COM-014', async () => {
  const py = (code, input = '') => { const r = spawnSync(process.env.SANSQRIT_PYTHON, ['-I', '-c', code], { input, encoding: 'utf8', cwd: os.tmpdir(), maxBuffer: 1 << 26 }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const files = JSON.parse(py(`
import base64, io, json, pyarrow as pa, pyarrow.parquet as pq
t = pa.table({'id': ['r%d' % (i % 7) for i in range(3000)], 'x': [None if i % 11 == 0 else i * 0.25 for i in range(3000)], 'n': list(range(3000)), 'ok': [i % 3 == 0 for i in range(3000)]})
out = []
for comp in ['none', 'snappy', 'gzip']:
    for version in ['1.0', '2.0']:
        for d in [True, False]:
            b = io.BytesIO(); pq.write_table(t, b, compression=comp, data_page_version=version, use_dictionary=d, row_group_size=1000); out.append(base64.b64encode(b.getvalue()).decode())
b = io.BytesIO()
with pa.ipc.new_file(b, t.schema) as w: w.write_table(t)
out.append(base64.b64encode(b.getvalue()).decode())
print(json.dumps(out))`));
  assert.equal(files.length, 13);
  for (const [k, base64] of files.entries()) {
    const r = await runEngine('read_columns', { base64, columns: ['x', 'id', 'ok'], limit: 3000 });
    assert.equal(r.rows.length, 3000, 'file ' + k);
    for (const i of [0, 1, 11, 999, 1000, 2999]) assert.deepEqual({ ...r.rows[i] }, { x: i % 11 ? i * 0.25 : null, id: 'r' + i % 7, ok: i % 3 === 0 }, `file ${k} row ${i}`);
  }
  const rows = [{ id: 'a', e: -1.5, n: 3, ok: true }, { id: 'bé', e: null, n: 4, ok: false }];
  const ours = await runEngine('write_columns', { rows });
  assert.deepEqual(JSON.parse(py('import sys, io, base64, json, pyarrow.parquet as pq\nprint(json.dumps(pq.read_table(io.BytesIO(base64.b64decode(sys.stdin.read()))).to_pylist()))', ours.base64)), rows);
});

// Every .sq program in examples/sq is run and classified; none may fail.
await check('sq_programs_run', '', 'V2-163 V2-006', async () => {
  const dir = path.join(ROOT, 'examples/sq');
  const programs = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sq')).sort()) {
    try { const r = await runEngine('run_sq', { source: fs.readFileSync(path.join(dir, f), 'utf8') }, 30000); programs.push({ program: f, status: r.status, ...(r.sdk_calls_not_run.length ? { needs_sdk: r.sdk_calls_not_run } : {}), ...(r.sdk_reports_not_available.length ? { sdk_reports: r.sdk_reports_not_available } : {}) }); }
    catch (e) { programs.push({ program: f, status: 'fail', reason: e.message }); }
  }
  const counts = {};
  for (const p of programs) counts[p.status] = (counts[p.status] || 0) + 1;
  fs.writeFileSync(path.join(ROOT, 'docs/SQ_PROGRAMS_REPORT.json'), JSON.stringify({ version: JSON.parse(read('package.json')).version, counts, programs }, null, 1) + '\n');
  console.log('     .sq programs ' + JSON.stringify(counts));
  assert.equal(programs.length, 820);
  assert.equal(counts.fail || 0, 0, JSON.stringify(programs.filter((p) => p.status === 'fail')).slice(0, 500));
});

await check('example_report', '', 'V2-163', async () => {
  const report = { version: JSON.parse(read('package.json')).version, results: [] };
  for (const o of await engineCatalog()) {
    try { await runEngine(o.name, typeof o.example === 'string' ? JSON.parse(o.example) : o.example); report.results.push({ example: o.name, status: 'pass' }); }
    catch (e) { report.results.push({ example: o.name, status: 'fail', reason: e.message }); }
  }
  report.passed = report.results.filter((r) => r.status === 'pass').length;
  report.failed = report.results.length - report.passed;
  fs.writeFileSync(path.join(ROOT, 'docs/EXAMPLES_REPORT.json'), JSON.stringify(report, null, 1) + '\n');
  assert.equal(report.failed, 0, JSON.stringify(report.results.filter((r) => r.status === 'fail')).slice(0, 400));
});

// ── data adapters: one table, every file shape, and a record of where it came from ──────────────
await check('data_adapters_round_trip', 'COM-014', '', async () => {
  const { readTable, writeTable, sameTable, sha256, formatOf } = await import('../src/core/adapters.js');
  const table = {
    columns: ['id', 'name', 'amount', 'ok', 'note'],
    rows: [['a-1', 'Ada', 12.5, true, 'first'], ['a-2', 'Bö', -0.25, false, ''], ['a-3', 'Çan', 1000000, true, 'has, comma'], ['a-4', 'Dee', 0, false, 'line\u0000break'.replace('\u0000', ' ')]],
  };
  const engine = (op, args) => runEngine(op, args);
  for (const format of ['csv', 'tsv', 'json', 'ndjson', 'parquet', 'sqlite']) {
    const w = await writeTable(format, table, { engine, name: `round.${format}` });
    assert.ok(w.bytes.length > 10, `${format} wrote nothing`);
    assert.equal(w.provenance.format, format);
    assert.equal(w.provenance.rows, 4, `${format} rows`);
    assert.equal(w.provenance.sha256, await sha256(w.bytes), `${format} hash does not match its bytes`);
    const back = await readTable(`round.${format}`, w.bytes, { engine });
    assert.deepEqual(back.columns, table.columns, `${format} columns`);
    assert.ok(sameTable(table, back), `${format} values changed: ${JSON.stringify(back.rows)}`);
    assert.equal(back.provenance.source, `round.${format}`);
    assert.equal(back.provenance.sha256, w.provenance.sha256, `${format} is not the file we wrote`);
  }
  // Arrow comes in from outside, so it is read, not written: the engine writes Parquet.
  assert.equal(formatOf('x.feather'), 'arrow');
  await assert.rejects(() => writeTable('arrow', table), /cannot write arrow/);
  await assert.rejects(() => readTable('old.xls', new Uint8Array([1, 2, 3])), /\.xls format/);
  await assert.rejects(() => readTable('mystery.zzz', new Uint8Array([1])), /cannot tell what kind/);
  // Provenance survives a chain: csv → parquet → sqlite, and the rows are still the same rows.
  const csv = await writeTable('csv', table, { engine });
  const viaCsv = await readTable('a.csv', csv.bytes, { engine });
  const pq = await writeTable('parquet', viaCsv, { engine });
  const db = await writeTable('sqlite', await readTable('b.parquet', pq.bytes, { engine }), { engine, table: 'sales' });
  const end = await readTable('c.sqlite', db.bytes, { engine, table: 'sales' });
  assert.ok(sameTable(table, end), 'the table changed along the chain');
  assert.deepEqual(end.provenance.tables, ['sales']);
  fs.writeFileSync(path.join(ROOT, 'docs/DATA_ADAPTERS.json'), JSON.stringify({ version: JSON.parse(read('package.json')).version, chain: [csv.provenance, viaCsv.provenance, pq.provenance, db.provenance, end.provenance] }, null, 1) + '\n');
});

// ── a workbook with several sheets, formulas and a macro: read the values, run nothing ───────────
await check('spreadsheet_multi_sheet', 'DATA-002', '', async () => {
  const { readTable } = await import('../src/core/adapters.js');
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
  const zip = (entries) => {                                       // stored entries only: enough for a fixture
    const enc = new TextEncoder(), parts = [], dir = [];
    let at = 0;
    for (const [name, body] of entries) {
      const n = enc.encode(name), b = typeof body === 'string' ? enc.encode(body) : body, c = crc(b);
      const head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(8, 0, true);
      head.setUint32(14, c, true); head.setUint32(18, b.length, true); head.setUint32(22, b.length, true);
      head.setUint16(26, n.length, true);
      parts.push(new Uint8Array(head.buffer), n, b);
      const d = new DataView(new ArrayBuffer(46));
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true);
      d.setUint32(16, c, true); d.setUint32(20, b.length, true); d.setUint32(24, b.length, true);
      d.setUint16(28, n.length, true); d.setUint32(42, at, true);
      dir.push(new Uint8Array(d.buffer), n);
      at += 30 + n.length + b.length;
    }
    const size = dir.reduce((s, p) => s + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, size, true); end.setUint32(16, at, true);
    const all = [...parts, ...dir, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
    let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
    return out;
  };
  const sheet = (rows) => `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((cells, r) => `<row r="${r + 1}">${cells.map((c, i) => `<c r="${String.fromCharCode(65 + i)}${r + 1}"${c.t ? ` t="${c.t}"` : ''}>${c.f ? `<f>${c.f}</f>` : ''}<v>${c.v}</v></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const str = (s) => ({ t: 'str', v: s });
  const book = zip([
    ['[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Orders" sheetId="1" r:id="rId1"/><sheet name="Returns" sheetId="2" r:id="rId2"/><sheet name="Totals" sheetId="3" r:id="rId3"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', sheet([[str('order'), str('amount')], [str('o-1'), { v: 10 }], [str('o-2'), { v: 32.5 }]])],
    ['xl/worksheets/sheet2.xml', sheet([[str('order'), str('why')], [str('o-2'), str('damaged')]])],
    // a cell with a formula: the file carries the last value Excel worked out, and that is what we read
    ['xl/worksheets/sheet3.xml', sheet([[str('what'), str('value')], [str('total'), { f: 'SUM(Orders!B2:B3)', v: 42.5 }]])],
    // a macro project: it is carried in the file and never run
    ['xl/vbaProject.bin', new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 1, 2, 3, 4])],
  ]);
  const first = await readTable('book.xlsm', book);
  assert.deepEqual(first.provenance.sheets, ['Orders', 'Returns', 'Totals']);
  assert.equal(first.provenance.sheet, 'Orders');
  assert.deepEqual(first.columns, ['order', 'amount']);
  assert.deepEqual(first.rows, [['o-1', 10], ['o-2', 32.5]]);
  assert.equal(first.provenance.macros_not_run, true);
  const second = await readTable('book.xlsm', book, { sheet: 'Returns' });
  assert.deepEqual(second.rows, [['o-2', 'damaged']]);
  const third = await readTable('book.xlsm', book, { sheet: 2 });
  assert.deepEqual(third.rows, [['total', 42.5]], 'the cached value of the formula');
  assert.equal(third.provenance.formulas_not_run, 1, 'the formula is read, not worked out again');
  await assert.rejects(() => readTable('book.xlsm', book, { sheet: 'Nope' }), /no sheet "Nope"/);
  // the engine reads the same workbook, every sheet at once, and says the same thing
  const r = await runEngine('read_spreadsheet', { base64: Buffer.from(book).toString('base64') });
  assert.equal(r.sheets.length, 3, JSON.stringify(r).slice(0, 200));
  assert.deepEqual(r.sheets.map((s) => s.name), ['Orders', 'Returns', 'Totals']);
});

// ── the old canvas: every example converts, and the report says what became of each block ────────
await check('legacy_migration', 'V2-006', '', async () => {
  const { catalog } = await import('../src/flow/catalog.js');
  const { convert, isOldFlow } = await import('../src/flow/legacy.js');
  const { check: checkFlow } = await import('../src/flow/engine.js');
  const blocks = await catalog();
  const dir = path.join(ROOT, 'public/generated-examples');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sanskrit')).sort();
  const report = { version: JSON.parse(read('package.json')).version, files: [], totals: { files: 0, blocks: 0, carried: 0, marked: 0, links_kept: 0, links_dropped: 0 } };
  const reasons = new Map();
  for (const f of files) {
    let old;
    try { old = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { report.files.push({ file: f, status: 'skipped', reason: `not JSON: ${e.message}` }); continue; }
    if (!isOldFlow(old)) { report.files.push({ file: f, status: 'skipped', reason: 'not a flow from the old canvas' }); continue; }
    const { flow, notes } = convert(old, blocks, f);
    const marked = flow.nodes.filter((n) => n.type === 'old_block');
    // A block the new canvas has nothing for is marked, and the canvas marks it in turn: that is the
    // point of the conversion. Anything else it complains about would be a fault in the conversion.
    const errors = checkFlow(flow, blocks).filter((p) => p.level === 'error' && !marked.some((n) => n.id === p.node));
    // An input left empty is the honest outcome when the old wire carried something this block cannot
    // take, or came from a block that has no equivalent: the file converts, and says what to wire up.
    // "… is empty" means a setting the old file never held, such as which column a chart draws.
    const wiring = errors.filter((p) => /^Connect a |is empty$/.test(p.text));
    const broken = errors.filter((p) => !/^Connect a |is empty$/.test(p.text));
    const status = broken.length ? 'fail' : wiring.length || marked.length ? 'needs attention' : 'pass';
    for (const n of marked) reasons.set(n.params.why, (reasons.get(n.params.why) || 0) + 1);
    report.files.push({ file: f, status, blocks: flow.nodes.length, carried: flow.nodes.length - marked.length, marked: marked.length, links: flow.links.length, dropped: (old.wires || []).length - flow.links.length, to_wire_up: wiring.length, ...(broken.length ? { reason: broken[0].text } : {}), notes: notes.length });
    if (status === 'needs attention') assert.ok(notes.length, `${f}: a file that needs attention must say why`);
    report.totals.files++; report.totals.blocks += flow.nodes.length; report.totals.carried += flow.nodes.length - marked.length;
    report.totals.marked += marked.length; report.totals.links_kept += flow.links.length; report.totals.links_dropped += (old.wires || []).length - flow.links.length;
    for (const n of marked) assert.ok(n.params.why && n.params.was, `${f}: a marked block must say what it was and why it is marked`);
  }
  report.reasons = [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count }));
  fs.writeFileSync(path.join(ROOT, 'docs/MIGRATION_REPORT.json'), JSON.stringify(report, null, 1) + '\n');
  console.log(`     old flows ${report.totals.files} files, ${report.totals.carried}/${report.totals.blocks} blocks do real work, ${report.reasons.length} reasons`);
  report.totals.by_status = report.files.reduce((s, r) => ({ ...s, [r.status]: (s[r.status] || 0) + 1 }), {});
  const failed = report.files.filter((r) => r.status === 'fail');
  assert.deepEqual(failed.map((r) => `${r.file}: ${r.reason}`), [], 'a converted flow would be refused by the canvas');
  assert.ok(report.totals.files >= 140, `only ${report.totals.files} old flows converted`);
  assert.ok(report.totals.carried / report.totals.blocks > 0.7, `only ${report.totals.carried} of ${report.totals.blocks} blocks do real work`);
  // the other half of this row: the documented programs still compile, which sq_programs_run wrote down
  const sq = JSON.parse(read('docs/SQ_PROGRAMS_REPORT.json'));
  assert.equal(sq.programs.length, 820, 'the .sq report is not the one this version wrote');
  assert.equal(sq.counts.fail || 0, 0);
});

// ── one report for every example this project ships, whatever kind it is ─────────────────────────
await check('all_examples_report', 'V2-163', '', async () => {
  const out = { version: JSON.parse(read('package.json')).version, at: new Date().toISOString(), families: {}, items: [] };
  const add = (family, name, status, reason) => { out.items.push({ family, name, status, ...(reason ? { reason } : {}) }); };
  for (const p of JSON.parse(read('docs/SQ_PROGRAMS_REPORT.json')).programs) {
    const why = p.reason || (p.needs_sdk ? `needs a provider SDK for: ${p.needs_sdk.join(', ')}` : p.sdk_reports ? `the provider SDK reports these are not available: ${p.sdk_reports.join(', ')}` : '');
    add('sq program', p.program, p.status === 'ok' || p.status === 'pass' ? 'pass' : p.status, why);
  }
  for (const r of JSON.parse(read('docs/EXAMPLES_REPORT.json')).results) add('engine operation', r.example, r.status, r.reason);
  // the flow canvas examples, run end to end here
  const { catalog, withFlows } = await import('../src/flow/catalog.js');
  const { createServices } = await import('../src/flow/services.js');
  const { run: runFlow } = await import('../src/flow/engine.js');
  const blocks = await catalog();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-ex-'));
  const services = withFlows(createServices({ workspace: ws, samples: path.join(ROOT, 'public', 'sample-data'), python: process.env.SANSQRIT_PYTHON || process.env.SQV_PYTHON }), blocks);
  for (const f of fs.readdirSync(path.join(ROOT, 'examples/flows')).filter((x) => x.endsWith('.flow')).sort()) {
    const flow = JSON.parse(read(`examples/flows/${f}`));
    try {
      const r = await runFlow(flow, { catalog: blocks, services, rows: 10 });
      const bad = Object.entries(r.nodes).filter(([, v]) => v.status === 'failed');
      if (bad.length && flow.needs === 'Python' && /Python|sansqrit|numpy|scipy|ModuleNotFoundError/i.test(bad[0][1].error)) add('flow example', f, 'skip', 'Python/SDK is not set up on this machine');
      else add('flow example', f, bad.length ? 'fail' : 'pass', bad.length ? `${bad[0][0]}: ${bad[0][1].error}` : undefined);
    } catch (e) { add('flow example', f, 'fail', e.message); }
  }
  fs.rmSync(ws, { recursive: true, force: true });
  // the Python examples, when Python is set up
  const py = process.env.SQV_PYTHON || process.env.SANSQRIT_PYTHON;
  for (const f of fs.readdirSync(path.join(ROOT, 'examples/python')).filter((x) => x.endsWith('.py')).sort()) {
    if (!py) { add('python example', f, 'skip', 'Python is not set up on this machine'); continue; }
    const r = spawnSync(py, ['-B', path.join(ROOT, 'examples/python', f)], { cwd: os.tmpdir(), encoding: 'utf8', timeout: 120000, env: { ...process.env, PYTHONPATH: path.join(ROOT, 'python') } });
    const errLine = r.status === 0 ? undefined : String(r.stderr || r.error).trim().split('\n').slice(-1)[0];
    if (r.status !== 0 && /ModuleNotFoundError/i.test(errLine || '')) add('python example', f, 'skip', errLine);
    else add('python example', f, r.status === 0 ? 'pass' : 'fail', errLine);
  }
  for (const i of out.items) { const f = (out.families[i.family] ??= { pass: 0, fail: 0, skip: 0 }); f[i.status] = (f[i.status] || 0) + 1; }
  out.total = out.items.length;
  out.failed = out.items.filter((i) => i.status === 'fail').length;
  fs.writeFileSync(path.join(ROOT, 'docs/EXAMPLES_ALL.json'), JSON.stringify(out, null, 1) + '\n');
  console.log(`     examples ${JSON.stringify(out.families)}`);
  assert.equal(Object.keys(out.families).length, 4, 'every family of example must be in the report');
  for (const [family, least] of [['sq program', 820], ['engine operation', 260], ['flow example', 13], ['python example', 1]]) {
    const n = out.items.filter((i) => i.family === family).length;
    assert.ok(n >= least, `only ${n} of the ${family} examples are in the report`);
  }
  assert.ok(out.items.every((i) => ['pass', 'fail', 'skip', 'pass_with_notes'].includes(i.status) && (i.status !== 'skip' || i.reason)), 'every example needs a status, and a skipped one needs a reason');
  assert.deepEqual(out.items.filter((i) => i.status === 'fail').map((i) => `${i.family} ${i.name}: ${i.reason}`), [], 'an example failed');
});

// ── the builder and the Python package are the same engine: 50 circuits, same answers ───────────
if (process.env.SQV_PYTHON || process.env.SANSQRIT_PYTHON) await check('builder_python_parity', 'NEW-011 G-22', 'G-40 CMP-147', async () => {
  const { Circuit } = await import('../src/core/circuit.js');
  const { evolve, probabilities } = await import('../src/core/statevector.js');
  // 50 circuits, made the same way every time, from one gate list the two sides both understand.
  const ONE = ['h', 'x', 'y', 'z', 's', 't', 'sdg', 'tdg', 'sx'], TURN = ['rx', 'ry', 'rz', 'p'], TWO = ['cx', 'cz', 'swap', 'ch'], THREE = ['ccx', 'cswap'];
  let seed = 20261223;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const recipes = [];
  for (let i = 0; i < 50; i++) {
    const qubits = 2 + (i % 5), ops = [];
    for (let k = 0; k < 4 + (i % 7); k++) {
      const pick = rnd();
      const q = () => Math.floor(rnd() * qubits);
      if (pick < 0.35) ops.push({ gate: ONE[Math.floor(rnd() * ONE.length)], qubits: [q()] });
      else if (pick < 0.65) ops.push({ gate: TURN[Math.floor(rnd() * TURN.length)], qubits: [q()], params: [Math.round(rnd() * 628) / 100] });
      else if (pick < 0.92 || qubits < 3) { const a = q(); let b = q(); if (a === b) b = (a + 1) % qubits; ops.push({ gate: TWO[Math.floor(rnd() * TWO.length)], qubits: [a, b] }); }
      else { const picked = []; while (picked.length < 3) { const x = q(); if (!picked.includes(x)) picked.push(x); } ops.push({ gate: THREE[Math.floor(rnd() * THREE.length)], qubits: picked }); }
    }
    recipes.push({ name: `parity_${String(i + 1).padStart(2, '0')}`, qubits, ops });
  }
  // the builder's own side: its Circuit class, then its own exact simulator
  const ours = recipes.map((r) => {
    const c = new Circuit(r.qubits, 0, r.name);
    for (const op of r.ops) c.add(op.gate, op.qubits, op.params || []);
    const json = c.toJSON();
    const probs = probabilities(evolve(json).state ?? evolve(json));
    return { name: r.name, circuit: { qubits: json.qubits, ops: json.ops.map((o) => ({ gate: o.gate, qubits: o.qubits, ...(o.params && o.params.length ? { params: o.params } : {}) })) }, probs: [...probs] };
  });
  // the Python package's side: its Circuit class, then the engine it calls
  const out = JSON.parse(python(`
import json, sys
from sqv_circuit import Circuit
import sqv_engine
answers = []
for r in json.loads(${JSON.stringify(JSON.stringify(recipes))}):
    c = Circuit(r["qubits"])
    for op in r["ops"]:
        c.gate(op["gate"], op["qubits"], op.get("params", []))
    d = c.to_dict()
    s = sqv_engine.run("statevector", circuit=d, top=1 << r["qubits"])
    answers.append({"name": r["name"], "circuit": {"qubits": d["qubits"], "ops": d["ops"]}, "top": s["top"], "norm": s["norm"], "qubits": s["qubits"]})
print(json.dumps(answers))`));
  assert.equal(out.length, 50);
  const report = [];
  for (const [i, theirs] of out.entries()) {
    const mine = ours[i];
    assert.equal(theirs.name, mine.name);
    assert.deepEqual(theirs.circuit, mine.circuit, `${mine.name}: the two builders describe the circuit differently`);
    assert.ok(Math.abs(theirs.norm - 1) < 1e-9, `${mine.name}: the engine's state is not normalised`);
    let worst = 0;
    for (const t of theirs.top) {
      const bits = t.bits ?? t.state ?? t[0];
      const p = t.probability ?? t.p ?? t[1];
      const index = parseInt(bits, 2);
      worst = Math.max(worst, Math.abs(mine.probs[index] - p));
    }
    assert.ok(worst < 1e-9, `${mine.name}: the builder and the engine disagree by ${worst}`);
    report.push({ circuit: mine.name, qubits: mine.circuit.qubits, gates: mine.circuit.ops.length, worst_difference: worst });
  }
  fs.writeFileSync(path.join(ROOT, 'docs/PARITY_REPORT.json'), JSON.stringify({ version: JSON.parse(read('package.json')).version, what: 'the builder\'s own simulator against the engine the Python package calls', circuits: report }, null, 1) + '\n');
  console.log(`     parity 50 circuits, worst difference ${Math.max(...report.map((r) => r.worst_difference)).toExponential(1)}`);
});

// ── the learners: one contract, gradients that agree, and no test data in the fit ───────────────
await check('estimator_contract', 'GL-043', '', async () => {
  const ML = await import('../src/core/qml.js');
  const V = await import('../src/core/variational.js');
  const A = await import('../src/core/algorithms.js');
  const data = ML.makeDataset('moons', 60, 1, 0.1);
  // 1. every learner answers with the same fields, and names what it is
  const learners = [['quantum kernel', () => ML.trainKernel(data, { map: 'zz', reps: 2 })], ['variational classifier', () => ML.trainClassifier(data, { epochs: 6, seed: 1 })]];
  const rows = [];
  for (const [what, fit] of learners) {
    const out = fit();
    for (const f of ['method', 'trainAccuracy', 'testAccuracy']) assert.ok(out[f] !== undefined, `${what} does not report ${f}`);
    assert.ok(/simulated/.test(out.method), `${what} must say it is simulated`);
    assert.ok(Array.isArray(out.baselines) && out.baselines.length, `${what} must give a classical baseline beside it`);
    for (const b of out.baselines) assert.ok(b.model && b.testAccuracy !== undefined, `${what}: a baseline without its score`);
    assert.ok(out.trainAccuracy >= 0 && out.trainAccuracy <= 1 && out.testAccuracy >= 0 && out.testAccuracy <= 1, `${what}: accuracies outside 0 to 1`);
    rows.push({ learner: what, method: out.method, train: out.trainAccuracy, test: out.testAccuracy, baselines: out.baselines.map((b) => ({ model: b.model, test: b.testAccuracy })) });
  }
  // 2. the gradient the estimator reports is the gradient: parameter shift against finite differences
  const circuit = A.buildAlgorithm('hardware_efficient_ansatz', { n: 3, layers: 2 });
  const names = V.parameterNames(circuit);
  const values = Object.fromEntries(names.map((n, i) => [n, 0.21 + 0.13 * i]));
  const observable = V.isingHamiltonian(3, 1, 0.6);
  const shift = V.parameterShiftGradient(circuit, observable, values).gradient;
  const finite = V.finiteDifferenceGradient(circuit, observable, values, { step: 1e-5 }).gradient;
  const keys = Object.keys(shift);
  assert.ok(keys.length >= 6, `only ${keys.length} parameters in the gradient`);
  let worst = 0;
  for (const k of keys) worst = Math.max(worst, Math.abs(shift[k] - finite[k]));
  assert.ok(worst < 1e-6, `the parameter-shift gradient and finite differences differ by ${worst}`);
  console.log(`     estimators ${rows.length} learners, gradients agree to ${worst.toExponential(1)}`);
  fs.writeFileSync(path.join(ROOT, 'docs/ESTIMATOR_CONTRACT.json'), JSON.stringify({ learners: rows, gradient: { parameters: keys.length, worst_difference: worst, method: 'parameter shift against central finite differences, step 1e-5' } }, null, 1) + '\n');
});

await check('quantum_resource_reporting', 'GL-066', '', async () => {
  const R = await import('../src/core/resource.js');
  const T = await import('../src/core/transpiler.js');
  const { listAlgorithms, buildAlgorithm } = await import('../src/core/algorithms.js');
  const { Circuit } = await import('../src/core/circuit.js');
  const rows = [];
  for (const a of listAlgorithms()) {
    const built = buildAlgorithm(a.id, {});
    let json = built.meta && built.meta.bindings ? Circuit.from(built).bind(built.meta.bindings).toJSON() : built;
    // a template that carries raw matrices has to be taken down to one- and two-qubit gates first
    let transpiled = false;
    let counts;
    try { counts = R.logicalCountsFromCircuit(json); }
    catch (e) {
      if (!/Transpile/.test(e.message)) throw e;
      json = T.decomposeUnitary(json);
      counts = R.logicalCountsFromCircuit(json);
      transpiled = true;
    }
    const c = Circuit.from(json);
    const expanded = c.expand().ops;
    assert.equal(counts.circuitQubits, json.qubits, `${a.id}: the report says ${counts.circuitQubits} qubits, the circuit has ${json.qubits}`);
    for (const f of ['logicalQubits', 'tCount', 'rotationCount', 'measurementCount', 'cliffordCount']) {
      assert.ok(Number.isFinite(counts[f]), `${a.id}: the report has no ${f}`);
    }
    assert.ok(Array.isArray(counts.assumptions) && counts.assumptions.length, `${a.id}: the report does not say what it assumed`);
    // the measurement count in the report must match an independent count from the circuit itself
    const measured = expanded.filter((op) => op.gate === 'measure').length;
    const dynamic = expanded.some((op) => op.gate === 'reset' || op.condition || op.c_if || op.conditions);
    if (dynamic) assert.ok(counts.measurementCount >= measured, `${a.id}: the report says ${counts.measurementCount} measurements, fewer than the ${measured} in the circuit`);
    else assert.equal(counts.measurementCount, measured, `${a.id}: the report says ${counts.measurementCount} measurements, the circuit has ${measured}`);
    // and so must the T count: T, T† and rotations by odd multiples of π/4
    const tLike = expanded.filter((op) => op.gate === 't' || op.gate === 'tdg').length;
    assert.ok(counts.tCount >= tLike, `${a.id}: the report says ${counts.tCount} T states but the circuit already has ${tLike} T gates`);
    const twoQubit = expanded.filter((op) => (op.qubits || []).length === 2 && op.gate !== 'barrier' && op.gate !== 'measure').length;
    const estimate = R.estimateFromCircuit(json, {});
    assert.ok(estimate.physicalQubits > 0 && estimate.codeDistance > 0 && estimate.runtimeText, `${a.id}: the estimate does not say what it would cost`);
    assert.ok(Array.isArray(estimate.assumptions) && estimate.assumptions.length, `${a.id}: the estimate does not say what it assumed`);
    rows.push({ id: a.id, qubits: counts.circuitQubits, logical_qubits: counts.logicalQubits, two_qubit: twoQubit, measurements: measured, t_count: counts.tCount, rotations: counts.rotationCount, transpiled_first: transpiled,
      estimate: { code_distance: estimate.codeDistance, physical_qubits: estimate.physicalQubits, runtime: estimate.runtimeText } });
  }
  assert.equal(rows.length, listAlgorithms().length);
  fs.writeFileSync(path.join(ROOT, 'docs/RESOURCE_REPORT.json'), JSON.stringify({ what: 'gate counts, depth and an estimate for every template; counts are checked against the circuit itself', templates: rows }, null, 1) + '\n');
  console.log(`     resources reported for ${rows.length} templates, counts match the circuits`);
});

await check('data_leakage_prevention', 'GL-067', '', async () => {
  const ML = await import('../src/core/qml.js');
  const data = ML.makeDataset('moons', 80, 2, 0.12);
  // the split names the rows it keeps out, and those two sets are disjoint and cover everything
  const s = ML.trainTestSplit(data, 0.3, 1);
  const all = [...s.trainIndices, ...s.testIndices].sort((a, b) => a - b);
  assert.deepEqual(all, data.X.map((_, i) => i), 'the split must use every row exactly once');
  assert.equal(new Set(s.trainIndices).size + new Set(s.testIndices).size, data.X.length, 'no row may be in both halves');
  assert.deepEqual(ML.trainTestSplit(data, 0.3, 1).testIndices, s.testIndices, 'the same seed must hold out the same rows');
  assert.notDeepEqual(ML.trainTestSplit(data, 0.3, 2).testIndices, s.testIndices, 'another seed must hold out other rows');
  const kernel = (d) => ML.trainKernel(d, { map: 'zz', reps: 2, seed: 1 });
  const first = kernel(data), again = kernel(data);
  assert.equal(first.trainAccuracy, again.trainAccuracy, 'the same data and seed must give the same fit');
  assert.equal(first.testAccuracy, again.testAccuracy, 'the same data and seed must give the same test score');
  assert.deepEqual(first.heldOut.testIndices, s.testIndices, 'the learner must report the rows it held out');
  // move exactly the held-out rows far away: the training fit must not notice, which it would if it had seen them
  const moved = { X: data.X.map((r) => [...r]), y: [...data.y] };
  for (const i of s.testIndices) moved.X[i] = moved.X[i].map((v) => v * 50 + 500);
  const after = kernel(moved);
  const trainMoved = Math.abs(after.trainAccuracy - first.trainAccuracy);
  assert.equal(trainMoved, 0, `moving the held-out rows changed the training score by ${trainMoved}: the fit is seeing data it should not`);
  // and a learner must never score better on the held-out rows than a perfect classifier could
  for (const out of [first, after]) assert.ok(out.testAccuracy <= 1, 'a test score above 1 means the split is wrong');
  console.log(`     leakage: the fit is unchanged when the held-out rows move (train ${first.trainAccuracy.toFixed(3)} then ${after.trainAccuracy.toFixed(3)})`);
});

// ── model cards: a reader can run every scientific claim again and get the same answer ──────────
await check('model_cards', 'V2-175', '', async () => {
  const { cards, words, CARDS } = await import('../scripts/model_cards.mjs');
  const first = await cards();
  assert.ok(first.cards.length >= 8, `only ${first.cards.length} model cards`);
  for (const c of first.cards) {
    assert.ok(c.what && c.what.length > 30, `${c.id} does not say what the model is`);
    assert.ok(c.not && c.not.length > 30, `${c.id} does not say what it is not`);
    assert.ok(c.how && /node /.test(c.how), `${c.id} does not give a command to run it again`);
    assert.ok(c.checked_against && c.checked_against.length > 20, `${c.id} does not say what its answer is checked against`);
    assert.ok(['exact', 'statistical'].includes(c.kind), `${c.id} has no kind`);
    assert.equal(c.error, null, `${c.id} failed: ${c.error}`);
    assert.equal(c.ok, true, `${c.id} did not reproduce: ${c.measured} against ${c.reference}`);
  }
  // the environment is written down, and running the cards again gives the same answers
  assert.ok(first.environment.node && first.environment.platform && first.environment.version, 'the cards must record the environment they ran in');
  const again = await cards();
  for (const [i, c] of again.cards.entries()) {
    const before = first.cards[i];
    if (c.kind === 'exact') assert.equal(c.measured, before.measured, `${c.id} is marked exact but gave a different answer on the second run`);
    else assert.ok(Math.abs(c.measured - before.measured) <= 1e-12, `${c.id} has a seed but moved between runs: ${before.measured} then ${c.measured}`);
  }
  const text = words(first);
  assert.ok(text.includes('Node ') && text.includes('Release digest'), 'the written cards must name the environment');
  for (const c of CARDS) assert.ok(text.includes(c.title), `${c.id} is missing from the written cards`);
  fs.writeFileSync(path.join(ROOT, 'docs/MODEL_CARDS.json'), JSON.stringify(first, null, 1) + '\n');
  fs.writeFileSync(path.join(ROOT, 'docs/MODEL_CARDS.md'), text);
  console.log(`     model cards ${first.cards.length} of ${first.cards.length} reproduced, twice`);
});

// ── what a release is made of: integrity, no secrets, no caches, every exception written down ───
await check('supply_chain_report', 'V2-170', '', async () => {
  const { report, words, NOT_RELEASED, EXCEPTIONS } = await import('../scripts/supply_chain.mjs');
  const r = report();
  assert.ok(r.totals.files > 500, `only ${r.totals.files} files in the release`);
  assert.deepEqual(r.secrets, [], 'a released file holds a key, token or password');
  assert.deepEqual(r.slipped, [], 'a cache or runtime file is inside the release');
  // every file has its own hash, and the release has one digest over all of them
  assert.ok(r.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)), 'every released file must carry its hash');
  assert.ok(/^[0-9a-f]{64}$/.test(r.digest), 'the release needs one digest');
  assert.equal(report().digest, r.digest, 'the digest must come out the same on a second run');
  // the caches that stay out are named with a reason, and so is every exception
  for (const e of NOT_RELEASED) assert.ok(e.why && e.why.length > 20, `${e.path} is left out with no reason given`);
  for (const e of EXCEPTIONS) assert.ok(e.why && e.kind, `${e.path} is an exception with no reason given`);
  const present = r.exceptions.filter((e) => e.present);
  assert.ok(present.length >= 4, 'the exception report must actually cover what is in the tree');
  // anything unusually large is either a documented exception or a mistake
  for (const b of r.big) assert.ok(EXCEPTIONS.some((e) => b.path === e.path || b.path.startsWith(`${e.path}/`)), `${b.path} is ${(b.bytes / 1048576).toFixed(1)} MiB and nobody said why`);
  fs.writeFileSync(path.join(ROOT, 'docs/SUPPLY_CHAIN.json'), JSON.stringify(r, null, 1) + '\n');
  fs.writeFileSync(path.join(ROOT, 'docs/SUPPLY_CHAIN.md'), words(r));
  console.log(`     supply chain ${r.totals.files} files, ${(r.totals.bytes / 1048576).toFixed(1)} MiB, no secrets, ${present.length} exceptions written down`);
});

// ── dependencies and licences: what is in the release, and what may be done with it ──────────────
await check('dependency_and_licence_report', 'V2-176', '', async () => {
  const { report, ALLOWED_LICENCES } = await import('../scripts/supply_chain.mjs');
  const r = report();
  const sbom = JSON.parse(read('docs/SBOM.cdx.json'));
  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.ok(sbom.metadata.component.name, 'the bill of materials must name the product');
  // every component in the bill of materials carries a licence this project may ship
  const components = sbom.components || [];
  const own = new Set([sbom.metadata.component.name, 'sqv-engine']);
  const bad = [];
  for (const c of components) {
    const ids = (c.licenses || []).map((l) => (l.license && (l.license.id || l.license.name)) || '').filter(Boolean);
    if (!ids.length && !own.has(c.name)) bad.push(`${c.name}@${c.version} has no licence`);
    for (const id of ids) if (!ALLOWED_LICENCES.includes(id)) bad.push(`${c.name}@${c.version} is ${id}`);
  }
  assert.deepEqual(bad, [], 'an artifact in the bill of materials has a licence this project may not ship');
  // and the lock files really do declare nothing third-party
  const lock = JSON.parse(read('package-lock.json'));
  const third = Object.keys(lock.packages || {}).filter((k) => k.includes('node_modules/'));
  assert.deepEqual(third, [], 'the npm lock file now declares a dependency; review its licence before it ships');
  const cargo = [...read('rust/Cargo.lock').matchAll(/name = "([^"]+)"/g)].map((m) => m[1]).filter((n) => n !== 'sqv-engine');
  assert.deepEqual(cargo, [], 'the Cargo lock file now declares a crate; review its licence before it ships');
  // every dataset that ships says where it came from and what may be done with it
  for (const d of r.datasets) {
    assert.ok(d.present, `${d.path} is listed as shipped data but is not in the release`);
    assert.ok(d.source && d.source.length > 20, `${d.path} does not say where it came from`);
    assert.ok(ALLOWED_LICENCES.includes(d.licence), `${d.path} is ${d.licence}, which this project may not ship`);
    assert.equal(d.personal_data, false, `${d.path} is marked as holding personal data; it may not ship`);
  }
  assert.ok(read('docs/SUPPLY_CHAIN.md').includes('## Data that ships'), 'the written report must list the data');
  console.log(`     licences ${components.length} components, ${r.datasets.length} datasets, 0 third-party packages`);
});

// ── one calculation contract: every gate, template and backend goes through the shared planner ──
await check('core_calculation_contract', 'ME-001', '', async () => {
  const { GATES } = await import('../src/core/gates.js');
  const { BACKENDS, plan, analyze } = await import('../src/core/planner.js');
  const { Circuit } = await import('../src/core/circuit.js');
  const SV = await import('../src/core/statevector.js');
  const { routeRun } = await import('../src/core/matrix_advanced.js');
  const report = { version: JSON.parse(read('package.json')).version, at: new Date().toISOString(), gates: [], templates: [], backends: [] };

  // 1. every backend the planner can choose declares whether it is exact and how far it reaches
  for (const b of BACKENDS) {
    assert.ok(typeof b.exact === 'boolean', `${b.id} does not say whether it is exact`);
    assert.ok(b.maxQubits > 0 && b.memory && b.description, `${b.id} does not say what it costs`);
    report.backends.push({ id: b.id, exact: b.exact, maxQubits: b.maxQubits });
  }

  // 2. every gate in the gate table plans, runs through the planner, and matches the dense simulator
  // the few gates that need a shape of their own: controls to spare, a classical bit, a matrix
  const SHAPES = {
    mcx: { qubits: 3, on: [0, 1, 2] }, mcz: { qubits: 3, on: [0, 1, 2] }, mcp: { qubits: 3, on: [0, 1, 2], params: [0.4] },
    measure: { qubits: 2, clbits: 2, on: [0], extra: { clbits: [0] } },
    unitary: { qubits: 2, on: [0], extra: { matrix: [1 / Math.SQRT2, 0, 1 / Math.SQRT2, 0, 1 / Math.SQRT2, 0, -1 / Math.SQRT2, 0] } },
  };
  const skipped = [];
  for (const [name, g] of Object.entries(GATES)) {
    const shape = SHAPES[name];
    const width = Math.max(1, g.nq || 1);
    const params = shape && shape.params ? shape.params : (g.params || []).map((_, i) => 0.3 + i * 0.2);
    let c;
    try {
      c = new Circuit(Math.max(2, shape ? shape.qubits : width), shape ? shape.clbits || 0 : 0, `gate_${name}`);
      // put something non-trivial in front so the gate acts on a real superposition
      for (let q = 0; q < c.qubits; q++) c.add('h', [q]);
      c.add(name, shape ? shape.on : Array.from({ length: width }, (_, i) => i), params, shape ? shape.extra || {} : {});
      c.validate();
    } catch (e) { skipped.push(`${name}: ${e.message.split('\n')[0]}`); continue; }
    const json = c.toJSON();
    const planned = plan(json);
    assert.ok(planned.backend || planned.chosen || planned.id, `${name}: the planner chose nothing`);
    if (SV.isDynamic(json)) { // measurement, reset or feed-forward: there is no single final state to compare
      const routed = routeRun(json, { shots: 64, seed: 3 });
      assert.ok(routed.backend, `${name}: no backend took a dynamic circuit`);
      report.gates.push({ gate: name, backend: routed.backend, dynamic: true, worst_difference: null });
      continue;
    }
    const dense = SV.probabilities(SV.evolve(json).state ?? SV.evolve(json));
    const routed = routeRun(json, { shots: 0 });
    const probs = routed.result.probabilities;
    if (probs) {
      let worst = 0;
      for (let i = 0; i < dense.length; i++) worst = Math.max(worst, Math.abs((probs[i] ?? 0) - dense[i]));
      assert.ok(worst < 1e-9, `${name}: the planner's answer differs from the dense one by ${worst}`);
      report.gates.push({ gate: name, backend: routed.backend, worst_difference: worst });
    } else report.gates.push({ gate: name, backend: routed.backend, worst_difference: null });
  }
  assert.deepEqual(skipped, [], 'every gate in the table must go through the planner');
  assert.equal(report.gates.length, Object.keys(GATES).length, 'one planner run per gate in the table');

  // 3. every algorithm template plans, and the planner says which backend would run it
  const { listAlgorithms, buildAlgorithm } = await import('../src/core/algorithms.js');
  for (const a of listAlgorithms()) {
    const built = buildAlgorithm(a.id, {});
    // a template with symbolic angles carries its own example values; bind them before planning
    const json = built.meta && built.meta.bindings ? Circuit.from(built).bind(built.meta.bindings).toJSON() : built;
    const analysis = analyze(json);
    const planned = plan(json);
    assert.ok(planned && (planned.backend || planned.chosen || planned.id), `${a.id}: the planner chose no backend`);
    report.templates.push({ id: a.id, kind: a.kind, qubits: json.qubits, backend: planned.backend || planned.chosen || planned.id, clifford: analysis.clifford ?? null, dynamic: analysis.dynamic ?? null });
  }
  assert.equal(report.templates.length, listAlgorithms().length);

  report.skipped = skipped;
  fs.writeFileSync(path.join(ROOT, 'docs/CALCULATION_CONTRACT.json'), JSON.stringify(report, null, 1) + '\n');
  console.log(`     contract ${report.gates.length} gates, ${report.templates.length} templates, ${report.backends.length} backends${skipped.length ? `, ${skipped.length} gates need their own shape` : ''}`);
});

// ── every template says what kind of thing it really is ─────────────────────────────────────────
await check('algorithm_truth_labels', 'V2-162', '', async () => {
  const { listAlgorithms, KINDS } = await import('../src/core/algorithms.js');
  const list = listAlgorithms();
  const counts = {};
  for (const a of list) {
    assert.ok(a.kind && KINDS[a.kind], `${a.id} has no truth label`);
    assert.equal(a.kindMeans, KINDS[a.kind], `${a.id} must carry what its label means`);
    counts[a.kind] = (counts[a.kind] || 0) + 1;
  }
  assert.ok(Object.keys(counts).length >= 4, 'the labels must actually distinguish templates, not all say the same thing');
  // a template that is not the plain algorithm has to say so in its own words too
  const limits = /only|not |no guarantee|heuristic|trial|fixed|one worked instance|this instance|demonstration|teaching|approximat|thrown away|nothing else|error falls|error bound|splitting error/i;
  for (const a of list.filter((x) => x.kind !== 'exact')) {
    assert.ok(limits.test(`${a.summary} ${a.description}`), `${a.id} is "${a.kind}" but its own words never say what it cannot do`);
  }
  // and the screen shows the label beside the name
  const page = read('public/app/pages/algorithms.js');
  assert.ok(/KIND_WORDS\[a\.kind\]/.test(page) && /KINDS\[a\.kind\]/.test(page), 'the gallery must show the label and what it means');
  for (const kind of Object.keys(KINDS)) assert.ok(page.includes(`${kind}:`), `the gallery has no wording for "${kind}"`);
  // nothing anywhere advertises a worked instance or a heuristic as the finished thing
  const docs = fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md'));
  const claims = /(genuine|full|production|general|industrial|real)[- ](vqe|shor|hhl|qaoa|factoring|chemistry)/i;
  const bad = [];
  for (const f of ['README.md', ...docs.map((d) => `docs/${d}`)]) {
    const text = read(f);
    const hit = text.match(claims);
    if (hit && !/not |never |no /i.test(text.slice(Math.max(0, hit.index - 40), hit.index))) bad.push(`${f}: ${hit[0]}`);
  }
  assert.deepEqual(bad, [], 'a document advertises a worked instance as the finished algorithm');
  fs.writeFileSync(path.join(ROOT, 'docs/TRUTH_LABELS.json'), JSON.stringify({ meanings: KINDS, counts, templates: list.map((a) => ({ id: a.id, name: a.name, kind: a.kind })) }, null, 1) + '\n');
  console.log(`     truth labels ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}`);
});

// ── the integration guide, and the standalone suite that proves every promise in it ─────────────
await check('matrix_engine_guide', 'ME-070', '', async () => {
  const guide = read('docs/MATRIX_ENGINE.md');
  const suite = read('tests/matrix_engine_standalone.js');
  assert.ok(guide.includes('node tests/matrix_engine_standalone.js'), 'the guide must say how to run the standalone suite');
  // the sixteen numbered promises in the guide are the sixteen tests, in the same order
  const promises = [...guide.matchAll(/^(\d+)\. (.+)$/gm)].filter(([, n]) => Number(n) <= 16).map(([, , text]) => text.replace(/[`.]/g, '').trim().toLowerCase());
  assert.equal(promises.length, 16, 'the guide must list sixteen checks');
  const names = [...suite.matchAll(/^test\('([^']+)'/gm)].map((m) => m[1].toLowerCase());
  assert.equal(names.length, 16, 'the suite must hold sixteen checks');
  for (const [i, name] of names.entries()) {
    const words = name.split(/\s+/).filter((w) => w.length > 4).slice(0, 3);
    assert.ok(words.every((w) => promises[i].includes(w.replace(/[`.,]/g, ''))), `check ${i + 1} "${name}" is not the promise the guide lists at ${i + 1}: "${promises[i]}"`);
  }
  // every name the guide tells an integrator to call is really exported
  const engine = await import('../src/core/matrix_engine.js'), advanced = await import('../src/core/matrix_advanced.js');
  const named = [...new Set([...guide.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)\(/g)].map((m) => m[1]))];
  const missing = named.filter((n) => !(n in engine) && !(n in advanced) && !['evaluate', 'formulas', 'terms', 'fingerprint', 'toDense', 'entries', 'numericSession', 'multiply', 'runCircuit'].includes(n));
  assert.deepEqual(missing, [], 'the guide names something the engine does not export');
  // and the suite really passes, run the way the guide says to run it
  const out = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'tests/matrix_engine_standalone.js')], { encoding: 'utf8', timeout: 300000 });
  const text = `${out.stdout || ''}${out.stderr || ''}`;
  assert.equal(out.status, 0, `the standalone suite failed:\n${text.split('\n').filter((l) => l.startsWith('FAIL')).join('\n')}`);
  assert.ok(/all 16 matrix engine checks passed/.test(text), text.slice(-200));
  console.log('     matrix engine guide 16 of 16 standalone checks pass');
});

// What the IBM Quantum adapter can be held to without an account: what leaves this computer, what
// never leaves it, what the adapter knows about a machine, and the two guards before a job is sent.
// The provider smoke test is the user's to run with their own credentials; it is not claimed here.
await check('ibm_quantum_adapter', 'G-20', 'V2-151 COM-021 G-10 G-23 GL-023 GL-026 GL-027', async () => {
  const { createIbm, memoryStore, maskKey, describeCredentials, readCredentials } = await import('../src/server/ibm.js');
  const KEY = 'secret-key-0123456789abcdefghijklmnopqrstuv', CRN = 'crn:v1:bluemix:public:quantum-computing:us-east:a/acct:inst::';
  const CONFIG = { backend_name: 'ibm_fake', basis_gates: ['cz', 'id', 'rz', 'sx', 'x'], n_qubits: 4, coupling_map: [[0, 1], [1, 2], [2, 3]] };
  const sent = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const transport = async (url, init = {}) => {
    sent.push({ url, headers: init.headers || {}, body: init.body || '' });
    if (url.includes('iam.cloud.ibm.com')) return reply(200, { access_token: 'bearer-token', expires_in: 3600 });
    if (/\/configuration$/.test(url)) return reply(200, CONFIG);
    if (url.includes('/backends')) return reply(200, { devices: [{ name: 'ibm_fake', status: { name: 'online' }, is_simulator: false, qubits: 4, queue_length: 2, wait_time_seconds: 30 }] });
    if (/\/results$/.test(url)) return reply(200, { results: [{ data: { c: { samples: ['0x0', '0x3'], num_bits: 2 } } }] });
    if (/\/jobs\/[^/]+$/.test(url)) return reply(200, { state: { status: 'Completed' } });
    if (url.endsWith('/jobs')) return reply(200, { id: 'job-1', state: 'Queued' });
    return reply(404, {});
  };
  const store = memoryStore();
  const ibm = createIbm({ settings: { ibm: { apiKey: KEY, instanceCrn: CRN, maxJobs: 2, maxShots: 1000 } }, env: {}, fetch: transport, store });
  const secret = { table: [['customer', 'spend'], ['Ada', 42]] };
  const job = await ibm.submit({ circuit: { qubits: 2, clbits: 2, name: 'bell', ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }], meta: { data: secret } }, shots: 100 });
  await ibm.results(job.id);

  // G-20: only the circuit leaves. Not the data a flow may have carried alongside it.
  const payloads = sent.filter((s) => s.body && !s.url.includes('iam.cloud'));
  assert.equal(payloads.length, 1, 'exactly one request may carry a body: the job');
  const body = JSON.parse(payloads[0].body);
  assert.equal(body.program_id, 'sampler');
  assert.deepEqual(Object.keys(body.params.pubs[0][0] ? body : {}).sort(), ['backend', 'params', 'program_id']);
  assert.equal(body.params.pubs[0][2], 100, 'the shot count goes with it');
  assert.ok(!payloads[0].body.includes('Ada') && !payloads[0].body.includes('customer'), 'no data from the circuit\u2019s metadata may leave');
  assert.match(body.params.pubs[0][0], /^OPENQASM 3/m, 'what leaves is the compiled circuit, as text');

  // COM-021 / G-10: the key is in no record, no result and no report, only in the IAM exchange.
  const everythingKept = JSON.stringify({ store: store.read(), health: describeCredentials(readCredentials({ settings: { ibm: { apiKey: KEY, instanceCrn: CRN } } })), job });
  assert.ok(!everythingKept.includes(KEY), 'the API key must never be kept in a job record or a report');
  assert.ok(!everythingKept.includes('bearer-token'), 'the bearer token must never be kept either');
  assert.ok(maskKey(KEY).startsWith('secr') && !maskKey(KEY).includes('0123456789'), 'a shown key must be masked');
  const toProvider = sent.filter((s) => !s.url.includes('iam.cloud'));
  assert.ok(toProvider.every((s) => !JSON.stringify(s.body || '').includes(KEY)), 'the API key must never be sent to the API host: only the token it bought');
  assert.ok(toProvider.every((s) => s.headers.Authorization === 'Bearer bearer-token' && s.headers['Service-CRN'] === CRN));
  assert.ok(sent.filter((s) => s.url.includes('iam.cloud')).every((s) => s.body.includes(encodeURIComponent(KEY))), 'the key goes to IBM Cloud IAM and nowhere else');

  // G-23 / GL-023: what the adapter can say about a machine before anything is sent.
  const { chosen, note } = await ibm.leastBusy({ minQubits: 2 });
  for (const field of ['name', 'qubits', 'status', 'queue', 'waitSeconds']) assert.ok(field in chosen, `a backend must declare ${field}`);
  assert.match(note, /queue/);
  const compiled = await ibm.compile({ circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] }, backend: 'ibm_fake' });
  assert.deepEqual(compiled.basis.slice().sort(), ['cz', 'rz', 'sx', 'x']);
  assert.ok(compiled.qubits <= CONFIG.n_qubits && compiled.depth > 0 && compiled.twoQubitGates >= 1);
  // no price: the adapter does not quote money it cannot know, and says nothing about cost
  assert.ok(!('price' in chosen) && !/cost|price|\$/i.test(JSON.stringify(compiled)), 'the adapter must not invent a price');

  // GL-026 / GL-027: the two guards, both before anything is sent.
  const before = sent.length;
  await assert.rejects(() => ibm.submit({ circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'measure', qubits: [0], clbits: [0] }] }, backend: 'ibm_fake', shots: 5000 }), (e) => e.kind === 'budget');
  const twice = await ibm.submit({ circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'x', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] }, backend: 'ibm_fake', shots: 10, idempotencyKey: 'k1' });
  const again = await ibm.submit({ circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'x', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] }, backend: 'ibm_fake', shots: 10, idempotencyKey: 'k1' });
  assert.equal(again.id, twice.id);
  assert.equal(again.reused, true);
  assert.equal(sent.filter((s, i) => i >= before && s.url.endsWith('/jobs') && s.body).length, 1, 'over-budget and repeated submissions must never reach IBM');

  // V2-151: the offline part of the adapter row — the whole recorded-transport suite passes.
  const out = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'tests/ibm_cloud.js')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(out.status, 0, `${out.stdout || ''}${out.stderr || ''}`.split('\n').filter((l) => l.startsWith('FAIL')).join('\n'));
  assert.match(out.stdout, /all 27 IBM Quantum checks passed/);
  console.log('     ibm adapter: 27 recorded-transport checks pass; the smoke test against real hardware is the account holder\u2019s to run');
});

// REV-005 — a no-code builder whose definition exports, re-imports and runs the same way; the
// conditions on the connections are read by this project's own parser, never by eval.
await check('bpmn_process_builder', 'REV-005', 'GL-008 REV-007 V2-186 G-34', async () => {
  const model = await import('../src/bpmn/model.js');
  const { runProcess } = await import('../src/bpmn/engine.js');
  const { toBpmnXml, fromBpmnXml } = await import('../src/bpmn/xml.js');
  const { parseCondition, evalCondition, ConditionError } = await import('../src/bpmn/condition.js');

  // 1. the palette covers BPMN 2.0, not a handful of boxes
  const types = Object.keys(model.ELEMENTS);
  assert.ok(types.length >= 55, `only ${types.length} elements in the palette`);
  for (const must of ['startEvent', 'messageStartEvent', 'timerStartEvent', 'intermediateThrowEvent', 'linkThrowEvent', 'linkCatchEvent',
    'boundaryErrorEvent', 'boundaryTimerEvent', 'terminateEndEvent', 'errorEndEvent', 'task', 'userTask', 'serviceTask', 'scriptTask',
    'businessRuleTask', 'sendTask', 'receiveTask', 'manualTask', 'callActivity', 'subProcess', 'transaction', 'eventSubProcess',
    'exclusiveGateway', 'parallelGateway', 'inclusiveGateway', 'eventBasedGateway', 'complexGateway',
    'dataObjectReference', 'dataStoreReference', 'participant', 'lane', 'group', 'textAnnotation']) assert.ok(model.ELEMENTS[must], `${must} is missing from the palette`);
  // every element says plainly whether a run carries a token through it
  for (const [type, def] of Object.entries(model.ELEMENTS)) assert.ok(def.runs === true || def.runs === 'draw', `${type} does not say whether it runs`);

  // 2. conditions on connections: a parser, not eval
  const src = fs.readFileSync(path.join(ROOT, 'src/bpmn/condition.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');   // the prose may say the words; the code may not
  assert.ok(!/\beval\s*\(|new Function|\bFunction\s*\(/.test(src), 'the condition reader must not use eval or Function');
  assert.equal(evalCondition(parseCondition('amount > 1000 and country == "DE"'), { amount: 2500, country: 'DE' }), true);
  assert.equal(evalCondition(parseCondition('amount > 1000 and country == "DE"'), { amount: 2500, country: 'FR' }), false);
  assert.equal(evalCondition(parseCondition('len(items) >= 2 or not approved'), { items: [1, 2], approved: false }), true);
  assert.throws(() => parseCondition('amount >'), ConditionError);
  // REV-007: a condition on a name the process does not carry is reported, not guessed at
  const vague = model.validate({
    ...model.emptyProcess(), name: 'vague',
    nodes: [{ id: 's', type: 'startEvent', name: 'Start' }, { id: 'g', type: 'exclusiveGateway', name: 'Which?' }, { id: 'e', type: 'endEvent', name: 'End' }],
    flows: [{ id: 'a', from: 's', to: 'g' }, { id: 'b', from: 'g', to: 'e', condition: 'nowhere > 1' }],
  });
  assert.ok(vague.some((p) => /nowhere/.test(p.message)), 'an unknown name in a condition should be reported');

  // 3. the definition exports to BPMN 2.0, comes back, and runs the same way
  const process = {
    version: 1, kind: 'bpmn', id: 'Process_rev005', name: 'Order approval', variables: { amount: 2500, country: 'DE' },
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Order', x: 60, y: 160, w: 36, h: 36, config: {} },
      { id: 'rule', type: 'businessRuleTask', name: 'Tier', x: 150, y: 140, w: 120, h: 80, config: { rules: [{ when: 'amount >= 1000', then: { tier: 'gold' } }], otherwise: { tier: 'standard' } } },
      { id: 'gate', type: 'exclusiveGateway', name: 'Large?', x: 330, y: 155, w: 50, h: 50, config: {} },
      { id: 'big', type: 'task', name: 'Review', x: 430, y: 60, w: 120, h: 80, config: {} },
      { id: 'small', type: 'task', name: 'Book', x: 430, y: 240, w: 120, h: 80, config: {} },
      { id: 'end', type: 'endEvent', name: 'Done', x: 620, y: 160, w: 36, h: 36, config: {} },
    ],
    flows: [
      { id: 'f1', kind: 'sequenceFlow', from: 'start', to: 'rule' },
      { id: 'f2', kind: 'sequenceFlow', from: 'rule', to: 'gate' },
      { id: 'f3', kind: 'sequenceFlow', from: 'gate', to: 'big', filter: { match: 'all', conditions: [{ variable: 'tier', is: '=', value: 'gold' }] } },
      { id: 'f4', kind: 'sequenceFlow', from: 'gate', to: 'small', default: true },
      { id: 'f5', kind: 'sequenceFlow', from: 'big', to: 'end' },
      { id: 'f6', kind: 'sequenceFlow', from: 'small', to: 'end' },
    ],
  };
  assert.deepEqual(model.validate(process).filter((p) => p.severity === 'error'), []);
  const handlers = { businessRuleTask: async ({ node, variables }) => { const hit = (node.config.rules || []).find((r) => evalCondition(parseCondition(r.when), variables)); return { variables: hit ? hit.then : node.config.otherwise }; } };
  const first = await runProcess(process, { variables: process.variables, handlers });
  assert.equal(first.status, 'completed');
  assert.deepEqual(first.visited.big, 1, 'the gold order should go to review');
  assert.ok(!first.visited.small);

  const xml = toBpmnXml(process);
  assert.match(xml, /<bpmn:definitions/);
  assert.match(xml, /<bpmndi:BPMNDiagram/);           // the drawing travels too
  assert.match(xml, /<bpmn:exclusiveGateway[^>]*default="f4"/);
  assert.match(xml, /\$\{/);                           // the condition travels as a BPMN expression
  const back = fromBpmnXml(xml);
  assert.equal(back.nodes.length, process.nodes.length);
  assert.equal(back.flows.length, process.flows.length);
  const again = await runProcess(back, { variables: process.variables, handlers });
  assert.equal(again.status, 'completed');
  assert.deepEqual(again.trace.map((t) => `${t.kind}:${t.id}`), first.trace.map((t) => `${t.kind}:${t.id}`), 'the re-imported definition must run the same way');
  // same definition, different starting variables: the other way out is taken
  const small = await runProcess(back, { variables: { amount: 10, country: 'DE' }, handlers });
  assert.equal(small.visited.small, 1);
  assert.ok(!small.visited.big);

  // 4. a runaway loop is stopped and said so, rather than hanging
  const loop = {
    version: 1, kind: 'bpmn', id: 'Process_loop', name: 'loop', variables: {},
    nodes: [{ id: 's', type: 'startEvent', name: 'Start' }, { id: 't', type: 'task', name: 'Round' }],
    flows: [{ id: 'a', from: 's', to: 't' }, { id: 'b', from: 't', to: 't' }],
  };
  const spun = await runProcess(loop, { maxSteps: 50 });
  assert.equal(spun.status, 'too many steps');
  assert.ok(spun.steps <= 51, `a runaway loop ran ${spun.steps} steps`);

  // 5. GL-008 (partial): the editor can be driven and read without a mouse or a picture
  const page = fs.readFileSync(path.join(ROOT, 'public/app/pages/process.js'), 'utf8');
  assert.match(page, /keydown/, 'the canvas should take keyboard input');
  assert.match(page, /aria-label/, 'the canvas controls should carry names');
  assert.match(page, /showProblems|pc-trace/, 'a run and its problems should also be readable as text');
  // G-34 (partial): a process can call out, but only where the user put an address in by hand
  const handlerSrc = fs.readFileSync(path.join(ROOT, 'src/bpmn/handlers.js'), 'utf8');
  assert.match(handlerSrc, /serviceTask/);
  assert.ok(!/fetch\((['"`])https?:\/\//.test(handlerSrc), 'no address may be baked into the handlers');
  console.log(`     BPMN: ${types.length} elements, export → import → same trace, conditions parsed not evaluated`);
});

// A versioned API other programs can use, described by a document that is checked against the
// answers the server actually gives, with a key, limits and jobs that can be cancelled.
await check('public_rest_api', 'API-035 V2-157 COM-019', 'CMP-147 REV-028 DATA-061 GL-093', async () => {
  const { createPublicApi, openapi, validate, LIMITS, API_VERSION } = await import('../src/server/api_public.js');
  assert.match(API_VERSION, /^\d+\.\d+\.\d+$/);
  const doc = openapi({ operations: [], engineVersion: 'test', appVersion: 'test' });
  assert.equal(doc.openapi, '3.1.0');
  assert.ok(doc.components.securitySchemes.apiKey, 'the document must say a key is needed');
  for (const route of ['/run', '/jobs', '/jobs/{id}', '/jobs/{id}/cancel', '/jobs/{id}/artifact', '/operations', '/health']) {
    assert.ok(doc.paths[route], `${route} is not in the document`);
  }
  // every refusal the document promises is a refusal the code can actually give
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-cat-api-'));
  const api = createPublicApi({ dataDir: dir, catalog: async () => [{ name: 'add', group: 'T', summary: 'add', ids: [], example: {} }], run: async (_n, a) => ({ sum: (a.a || 0) + (a.b || 0) }), engineVersion: '4.0.0', appVersion: '4.0.0' });
  const call = (method, url, body, key) => api.handle({ method, url, body, bodyBytes: body ? Buffer.byteLength(JSON.stringify(body)) : 0, headers: key ? { authorization: `Bearer ${key}` } : {} });
  assert.equal((await call('GET', '/api/public/v1/operations')).status, 401);
  const key = api.keys.create('catalog check').key;
  assert.ok(!fs.readFileSync(path.join(dir, 'api_keys.json'), 'utf8').includes(key), 'the key itself must not be stored');
  const ran = await call('POST', '/api/public/v1/run', { operation: 'add', arguments: { a: 1, b: 2 } }, key);
  assert.deepEqual(validate(doc.components.schemas.RunResult, ran.body), []);
  assert.equal(ran.body.result.sum, 3);
  assert.equal((await call('POST', '/api/public/v1/run', { operation: 'add', arguments: { shots: LIMITS.shots + 1 } }, key)).status, 422);
  assert.equal((await call('POST', '/api/public/v1/run', { operation: 'nope' }, key)).status, 404);
  assert.equal((await call('GET', '/api/public/v2/operations', null, key)).status, 404);
  // a job can be started, watched, cancelled, and its artifact carries the version that made it
  const job = await call('POST', '/api/public/v1/jobs', { operation: 'add', arguments: { a: 2, b: 2 } }, key);
  assert.equal(job.status, 202);
  for (let i = 0; i < 50 && (await call('GET', `/api/public/v1/jobs/${job.body.id}`, null, key)).body.state !== 'succeeded'; i++) await new Promise((r) => setTimeout(r, 20));
  const artifact = await call('GET', `/api/public/v1/jobs/${job.body.id}/artifact`, null, key);
  assert.equal(artifact.body.engine, '4.0.0');
  assert.equal((await call('GET', `/api/public/v1/jobs/${job.body.id}/artifact?version=0.0.1`, null, key)).status, 409);
  assert.equal((await call('POST', `/api/public/v1/jobs/${job.body.id}/cancel`, {}, key)).status, 409);
  // the MCP adapter and the whole HTTP suite are checked in their own files
  const out = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'tests/public_api.js')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(out.status, 0, `${out.stdout || ''}${out.stderr || ''}`.split('\n').filter((l) => l.startsWith('FAIL')).join('\n'));
  assert.match(out.stdout, /all 9 public API checks passed/);
  console.log(`     public API ${API_VERSION}: documented, keyed, limited (${LIMITS.qubits} qubits, ${LIMITS.shots} shots), with jobs that can be cancelled`);
});

// Timing kept honest over time, and a release anyone can check for themselves.
await check('performance_gate_and_signed_release', 'CMP-143 CMP-152', 'LUT-20 CMP-134 COM-025', async () => {
  const perf = await import('../scripts/perf.mjs');
  const release = await import('../scripts/release.mjs');
  assert.ok(perf.CASES.length >= 7, 'the timing suite needs a fixed set of cases');
  const baseline = perf.readBaseline();
  assert.ok(baseline && baseline.cases.length, 'docs/PERF.json should hold a recorded baseline');
  assert.ok(baseline.fingerprint.machine && baseline.fingerprint.engine, 'a baseline must say which machine and engine build it belongs to');
  const ran = baseline.cases.filter((c) => !c.error);
  assert.ok(ran.length >= 7, `only ${ran.length} cases have timings`);
  for (const c of ran) { assert.ok(c.median_ms > 0 && c.repeats >= 3, `${c.name} has no usable timing`); }
  // the gate's own arithmetic, on numbers that cannot drift
  const rows = perf.compare({ fingerprint: baseline.fingerprint, cases: [{ name: 'x', median_ms: 100, spread: 0.05 }, { name: 'y', median_ms: 100, spread: 0.6 }] },
    [{ name: 'x', median_ms: 200, spread: 0.05 }, { name: 'y', median_ms: 140, spread: 0.6 }], 1.3);
  assert.equal(rows[0].verdict, 'slower');
  assert.equal(rows[1].verdict, 'noisy');
  // the manifest and signature
  const m = release.buildManifest();
  assert.ok(m.files.length > 200 && m.tree_sha256.length === 64);
  assert.deepEqual(release.verify(m).problems, []);
  assert.ok(/not claimed/.test((m.engine_binary || {}).reproducible || 'not claimed'), 'the engine binary must not be claimed reproducible without measuring it');
  const out = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'tests/release.js')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(out.status, 0, `${out.stdout || ''}${out.stderr || ''}`.split('\n').filter((l) => l.includes('FAIL')).join('\n'));
  console.log(`     ${ran.length} timed cases against a per-machine baseline; ${m.files.length} files hashed, signature checked both ways`);
});

// Somebody new, offline: a sandbox that sets itself up, and a folder you can hand to a colleague.
await check('sandbox_bundle_and_offline_mode', 'REV-006 CMP-134 COM-025 REV-028', 'COM-019 REV-031', async () => {
  const started = Date.now();
  // The whole sandbox tour, with the network taken away from the process.
  const guard = pathToFileURL(path.join(ROOT, 'tests', 'offline_guard.mjs')).href;   // --import wants a URL on Windows
  const tour = spawnSync(process.execPath, ['--import', guard, path.join(ROOT, 'scripts', 'sandbox.mjs'), '--check'], { encoding: 'utf8', cwd: ROOT, timeout: 300000 });
  const text = `${tour.stdout || ''}${tour.stderr || ''}`;
  assert.equal(tour.status, 0, text.split('\n').filter((l) => l.includes('FAIL')).join('\n') || text.slice(-400));
  assert.match(text, /OFFLINE GUARD: no network was used\./, 'the sandbox must not touch the network');
  const steps = text.match(/(\d+) of (\d+) steps in ([\d.]+) s/);
  assert.ok(steps && steps[1] === steps[2], `not every step passed: ${steps && steps[0]}`);
  assert.ok(Number(steps[3]) < 300, `the tour took ${steps[3]} s, which is not "a few minutes"`);
  const seconds = (Date.now() - started) / 1000;
  assert.ok(seconds < 300, `setting up and running the sandbox took ${seconds.toFixed(1)} s`);

  // The bundle: made here, then run from its own folder with nothing else around it.
  const { makeBundle, checkBundle, kindOf } = await import('../src/bundle.js');
  assert.equal(kindOf({ qubits: 2, ops: [] }), 'circuit');
  assert.equal(kindOf({ nodes: [], links: [] }), 'flow');
  assert.equal(kindOf({ process: { nodes: [] } }), 'process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-cat-bundle-'));
  const out = path.join(dir, 'bell-bundle');
  const manifest = await makeBundle({
    file: 'bell.json', doc: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] },
    outDir: out, run: (op, a) => runEngine(op, a), engineVersion: 'test', appVersion: '4.0.0', shots: 256, seed: 4,
  });
  assert.ok(manifest.files.length >= 5 && manifest.tree_sha256.length === 64, `${manifest.files.length} files in the bundle`);
  assert.deepEqual(checkBundle(out).problems, []);
  const expected = JSON.parse(fs.readFileSync(path.join(out, 'expected.json'), 'utf8'));
  assert.ok(expected.result && Object.keys(expected.result).length, 'the bundle recorded no result');
  const ran = spawnSync(process.execPath, ['--import', guard, path.join(out, 'run.mjs')], { encoding: 'utf8', cwd: out, timeout: 120000, env: { ...process.env, SQV_ENGINE: process.env.SQV_ENGINE || path.join(ROOT, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine') } });
  assert.equal(ran.status, 0, `${ran.stdout}${ran.stderr}`.slice(0, 400));
  assert.match(ran.stdout, /Same result as recorded/);
  assert.match(ran.stdout, /OFFLINE GUARD: no network was used\./);
  fs.rmSync(dir, { recursive: true, force: true });

  // and the command line that makes both of those
  const cli = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'tests/cli.js')], { encoding: 'utf8', cwd: ROOT, timeout: 300000 });
  assert.equal(cli.status, 0, `${cli.stdout || ''}${cli.stderr || ''}`.split('\n').filter((l) => l.includes('FAIL')).join('\n'));
  console.log(`     sandbox: ${steps[1]} steps in ${steps[3]} s with the network removed; bundle: ${manifest.files.length} files, run again from its own folder`);
});

// Where data comes from: which connectors this copy can use, and what the sample datasets are.
await check('connector_and_dataset_registry', 'DATA-009 COM-018 COM-036', 'DATA-006 DATA-061 REV-031', async () => {
  // The connector registry must answer without importing any driver. Proven by watching the loader:
  // the registry is read in a child process that records every module it resolves.
  const probe = `
    const loaded = [];
    const { Module } = await import('node:module');
    const original = Module._load;
    Module._load = function (request, ...rest) { loaded.push(request); return original.call(this, request, ...rest); };
    const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/data/connectors.js')).href)});
    const list = m.listConnectors();
    console.log(JSON.stringify({ list, loaded: loaded.filter((r) => ['pg', 'mysql2', 'odbc', 'node:sqlite'].includes(r)) }));
  `;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', cwd: ROOT, timeout: 60000 });
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`.slice(-400));
  const { list, loaded } = JSON.parse(out.stdout.trim().split('\n').pop());
  assert.deepEqual(loaded, [], `listing the connectors imported ${loaded.join(', ')}; it must only resolve them`);
  assert.ok(list.connectors.length >= 9, `only ${list.connectors.length} connectors`);
  for (const id of ['csv', 'json', 'parquet', 'sqlite', 'http', 'ibm-quantum', 'postgres', 'mysql', 'odbc', 'workspace']) {
    const c = list.connectors.find((x) => x.id === id);
    assert.ok(c, `${id} is not in the registry`);
    assert.ok(c.why && c.about, `${id} says nothing about itself`);
    if (!c.available) assert.ok(c.missing.length && /not installed/.test(c.why), `${id} is unavailable but does not say why`);
  }
  assert.ok(list.connectors.find((c) => c.id === 'ibm-quantum').outbound, 'a connector that calls out must say so');
  assert.ok(!list.connectors.find((c) => c.id === 'csv').outbound, 'reading a local file is not an outbound call');
  const { open } = await import('../src/data/connectors.js');
  await assert.rejects(open('postgres'), /cannot be used here/);
  await assert.rejects(open('nonesuch'), /no connector called/);

  // The datasets: declared facts checked against the bytes on disk.
  const { listDatasets, describe: describeData, rows: dataRows } = await import('../src/data/datasets.js');
  const sets = listDatasets();
  assert.ok(sets.datasets.length >= 2);
  for (const d of sets.datasets) {
    assert.ok(d.present, `${d.id}: ${d.why}`);
    assert.match(d.version, /^\d+\.\d+\.\d+$/);
    assert.ok(['MIT', 'Apache-2.0', 'CC0-1.0'].includes(d.licence), `${d.id} has licence ${d.licence}`);
    assert.match(d.sha256, /^[0-9a-f]{64}$/);
    assert.equal(d.personal_data, false);
    assert.ok(d.splits_cover_every_row, `${d.id}: the splits leave rows out`);
    assert.ok(d.source && /written for this project/i.test(d.source), `${d.id} does not say where it came from`);
    if (d.key_is_a_column === false) throw new Error(`${d.id} names a key column "${d.key}" that the file does not have`);
  }
  // a split is a rule, so it gives the same rows twice, and the parts add up to the whole
  const all = dataRows('sales');
  const train = dataRows('sales', 'train');
  const test = dataRows('sales', 'test');
  assert.equal(train.length + test.length, all.length);
  assert.deepEqual(dataRows('sales', 'train'), train, 'the same split must give the same rows every time');
  assert.deepEqual([...train, ...test], all, 'the splits must be the file in order, not a shuffle');
  assert.throws(() => dataRows('sales', 'validation'), /no split called/);
  // the hash is of the file as it is now
  const sales = describeData('sales');
  const { createHash } = await import('node:crypto');
  assert.equal(sales.sha256, createHash('sha256').update(fs.readFileSync(path.join(ROOT, sales.path))).digest('hex'));

  // The bill of materials, and the licence rules it is checked against.
  const supply = await import('../scripts/supply_chain.mjs');
  assert.ok(supply.ALLOWED_LICENCES.includes('MIT') && supply.ALLOWED_LICENCES.length >= 5);
  const sbomFile = path.join(ROOT, 'docs', 'SBOM.cdx.json');
  assert.ok(fs.existsSync(sbomFile), 'docs/SBOM.cdx.json is missing');
  const sbom = JSON.parse(fs.readFileSync(sbomFile, 'utf8'));
  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.ok(Array.isArray(sbom.components), 'the bill of materials has no components list');
  for (const c of sbom.components) {
    const licences = (c.licenses || []).map((l) => (l.license || {}).id || (l.license || {}).name).filter(Boolean);
    for (const l of licences) assert.ok(supply.ALLOWED_LICENCES.includes(l), `${c.name} carries ${l}, which is not on the allowed list`);
  }
  console.log(`     ${list.available} of ${list.connectors.length} connectors usable here (no driver imported); ${sets.datasets.length} datasets with licence, version, splits and hash; ${sbom.components.length} components in the bill of materials`);
});

// The Quantum Lab page: design a parameterised circuit, train it four ways, run it under a device,
// and ask whether the runs repeat. Each bench is checked through the operation behind it.
await check('quantum_lab_benches', 'V2-178 V2-179 V2-180', 'V2-053 GL-052 COM-028', async () => {
  const pageFile = path.join(ROOT, 'public', 'app', 'pages', 'lab.js');
  const source = fs.readFileSync(pageFile, 'utf8');
  for (const bench of ['1 · Design a parameterised circuit', '2 · Train it', '3 · Device lab', '4 · Repeatability']) {
    assert.ok(source.includes(bench), `the page is missing the bench "${bench}"`);
  }
  assert.ok(/not a claim about time or money on any hardware/.test(source), 'the training bench must not imply hardware cost');
  assert.ok(fs.readFileSync(path.join(ROOT, 'public', 'app', 'main.js'), 'utf8').includes("{ id: 'lab',"), 'the page is not in the navigation');

  // 1. the designer's own arithmetic, taken from the page so the page cannot drift from it
  const { buildPqc, ENTANGLERS } = await import('../public/app/pqc.js');
  assert.ok(source.includes("from '../pqc.js'"), 'the page should use the shared builder, not its own copy');
  assert.ok(ENTANGLERS.length >= 5);
  const built = buildPqc({ qubits: 4, layers: 3, rotations: ['ry', 'rz'], entangler: 'ring', reupload: true, features: 2 });
  // every entangler the page offers produces a circuit the engine will accept
  for (const e of ENTANGLERS) {
    const shape = buildPqc({ qubits: 3, layers: 2, rotations: ['ry'], entangler: e, reupload: false, features: 1 });
    const bound = { qubits: 3, ops: shape.circuit.ops.map((o) => ({ ...o, params: o.params ? o.params.map(() => 0.3) : undefined })) };
    const ran = await runEngine('run_circuit', { circuit: bound, method: 'statevector', shots: 64, seed: 1 });
    assert.ok(ran, `the "${e}" entangler produced a circuit the engine refused`);
  }
  assert.equal(built.parameters.length, 4 * 2 * 3, 'four qubits, two rotations, three layers');
  assert.equal(built.two_qubit_gates, 4 * 3, 'a ring of four qubits over three layers');
  assert.deepEqual(built.inputs, ['x0', 'x1']);
  assert.ok(built.circuit.ops.some((o) => o.params && o.params[0] === 'x0'), 'the data must actually go into a gate');
  assert.ok(built.circuit.ops.every((o) => o.qubits.every((q) => q < 4)), 'a gate reaches past the last qubit');

  // 2. the training bench: the routes it offers, the history it draws, the cost it counts
  const trained = await runEngine('gradient_methods', { study: 'training', steps: 20, learning_rate: 0.2, seed: 3 });
  assert.ok(trained.by_method.length === 3, `expected three routes, got ${trained.by_method.length}`);
  for (const m of trained.by_method) {
    assert.ok(m.history.length >= 2, `${m.method} drew no loss curve`);
    assert.ok(m.history[m.history.length - 1].loss <= m.history[0].loss, `${m.method} did not come down at all`);
    assert.ok(m.counted > 0 && /circuit runs|gate applications/.test(m.counted_what), `${m.method} counted no cost`);
    assert.equal(m.steps, 20);
  }
  assert.ok(typeof trained.classical_ridge_held_out_mse === 'number', 'there must be a classical baseline to compare with');
  const one = await runEngine('gradient_methods', { study: 'training', method: 'adjoint', steps: 10, seed: 3 });
  assert.equal(one.by_method.length, 1, 'asking for one route should run one route');
  assert.equal(one.by_method[0].method, 'adjoint');

  // 3. the device bench: a run under a profile, and a plain statement about where the numbers came from
  const circuit = { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] };
  const under = await runEngine('calibration', { action: 'run', shape: 'line', qubits: 4, circuit, shots: 2048, seed: 7 });
  assert.equal(under.synthetic, true);
  assert.match(under.honesty, /invented/);
  assert.ok(under.repeats_itself, 'the same seed must give the same counts');
  assert.ok(Object.keys(under.counts_under_the_machine).length >= 2 && Object.keys(under.counts_with_no_noise).length >= 1);
  assert.ok(under.distance_between_them >= 0 && under.sampling_uncertainty > 0);

  // 4. the repeatability bench
  const rep = await runEngine('repeatability', { circuit, shots: 1024, repeats: 5, confidence: 0.99 });
  assert.equal(rep.confidence, 0.99);
  assert.ok(rep.same_seed_gives_the_same_counts);
  assert.ok(rep.one_distribution_test.p_value >= 0 && rep.one_distribution_test.p_value <= 1);
  assert.ok(rep.per_outcome.every((o) => o.interval_low <= o.mean_share && o.mean_share <= o.interval_high), 'an interval must contain its own mean');
  assert.match(rep.honesty, /simulator/);
  console.log(`     designer: ${built.parameters.length} parameters and ${built.two_qubit_gates} two-qubit gates; training: 3 routes with curves and counted cost; device: synthetic profile marked as such; repeatability: p ${rep.one_distribution_test.p_value.toFixed(3)}`);
});

// ── Where to run, what the cache is worth, splitting a problem, and a report you can re-check ──
await check('routing_cache_decomposition_and_reports', 'COM-008 COM-010 COM-005 CMP-148', 'CMP-149 V2-158 V2-159 ME-030 CMP-015', async () => {
  const circuit = { qubits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }] };

  // 1. choosing a machine: capability, calibration age, the tariffs you gave and your caps
  const choice = await runEngine('backend_choice', {
    circuit, shots: 2000, today: '2026-01-20', now_epoch_seconds: 1800000000, prefer: 'cheapest',
    devices: [
      { name: 'too-small', qubits: 2, basis: ['rz', 'sx', 'cx'], calibrated_at: 1799990000 },
      { name: 'cheap', qubits: 20, basis: ['rz', 'sx', 'cx'], calibrated_at: 1799990000 },
      { name: 'dear', qubits: 20, basis: ['rz', 'sx', 'cx'], calibrated_at: 1799990000 },
      { name: 'unpriced', qubits: 20, basis: ['rz', 'sx', 'cx'], calibrated_at: 1799990000 },
    ],
    tariffs: [
      { provider: 'p', device: 'cheap', per_shot: 0.001, per_task: 0.2, read: '2026-01-02', source: 'contract', queue_minutes: 4 },
      { provider: 'p', device: 'dear', per_shot: 0.05, read: '2026-01-02', source: 'contract', queue_minutes: 1 },
    ],
    budget: { max_spend: 10 },
  });
  assert.equal(choice.chosen.name, 'cheap');
  const refused = Object.fromEntries(choice.refused.map((r) => [r.name, r.why_not.join(' ')]));
  assert.match(refused['too-small'] || '', /qubit/, 'a machine too small must be refused by size');
  assert.match(refused.dear || '', /cap/, 'a machine over the cap must be refused by price');
  const unpriced = choice.considered.find((c) => c.name === 'unpriced');
  assert.equal(unpriced.estimate, null, 'a machine with no tariff of yours must carry no price');
  assert.equal(unpriced.price_known, false);
  assert.match(choice.honesty, /never guessed/);

  // 2. what the caches are worth on a workload with repeats, and on one without
  const withReuse = await runEngine('cache_benefit', { circuit: { qubits: 2, ops: [{ gate: 'ry', qubits: [0], params: ['theta'] }, { gate: 'cx', qubits: [0, 1] }] }, observable: { ZZ: 1 }, distinct_bindings: 5, repeats: 4 });
  assert.equal(withReuse.with_caches.value_hits, 15);
  assert.equal(withReuse.without_caches.value_hits, 0);
  assert.equal(withReuse.state_vectors_avoided, 15);
  assert.ok(withReuse.same_answers_both_ways, 'a cache that changes an answer is a fault, not a saving');
  const noReuse = await runEngine('cache_benefit', { circuit: { qubits: 2, ops: [{ gate: 'ry', qubits: [0], params: ['theta'] }] }, observable: { ZZ: 1 }, distinct_bindings: 8, repeats: 1 });
  assert.equal(noReuse.state_vectors_avoided, 0);
  assert.match(noReuse.reading, /saved nothing/);

  // 3. splitting a decision problem and paying for it honestly
  const model = { sense: 'max', variables: ['a', 'b', 'c', 'd', 'e', 'f'], objective: { linear: [10, 7, 6, 4, 9, 3] }, constraints: [{ name: 'budget', terms: [[0, 5], [1, 4], [2, 3], [3, 2], [4, 6], [5, 1]], op: '<=', rhs: 12 }] };
  const split = await runEngine('decompose_problem', { model, blocks_wanted: 2 });
  assert.ok(split.stitched.feasible, 'the stitched answer must respect the whole problem');
  assert.ok(split.whole_problem.solved);
  assert.ok(split.decomposition_loss >= -1e-9, 'splitting can never beat solving the whole thing');
  assert.ok(split.whole_problem.objective >= split.stitched.objective - 1e-9);
  assert.equal(split.constraints_that_span_blocks.length, 1);

  // 4. a compilation report, and the same report after someone edits the circuit in it
  const report = await runEngine('compile_report', { action: 'make', level: 3, basis: 'ibm', circuit: { qubits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 't', qubits: [2] }] } });
  assert.ok(report.equivalence.same && report.equivalence.exact);
  assert.ok(report.changed.operations.change < 0, 'the two h gates cancel');
  assert.equal(report.report_sha256.length, 64);
  const stands = await runEngine('compile_report', { action: 'verify', report });
  assert.ok(stands.stands && stands.hash_matches);
  const bent = JSON.parse(JSON.stringify(report));
  bent.compiled.ops.push({ gate: 'x', qubits: [0] });
  const caught = await runEngine('compile_report', { action: 'verify', report: bent });
  assert.equal(caught.hash_matches, false);
  assert.equal(caught.stands, false);
  assert.match(caught.reading, /edited/);

  // 5. the device profile editor behind the Quantum Lab card
  const edited = await runEngine('calibration', {
    action: 'edit', shape: 'line', qubits: 5, seed: 2, name: 'bench copy',
    changes: [{ qubit: 0, set: 't1_us', to: 180 }, { qubit: 1, set: 'readout_error', to: 0.004 }, { qubit: 0, set: 'readout_error', to: 1.4 }, { qubit: 9, set: 't1_us', to: 10 }],
  });
  assert.equal(edited.applied, 2);
  assert.equal(edited.refused, 2);
  assert.equal(edited.profile.qubits[0].t1_us, 180);
  assert.ok(edited.usable && edited.synthetic);
  assert.match(edited.changes_refused.map((x) => x.why).join(' '), /between 0 and 1/);
  const impossible = await runEngine('calibration', { action: 'edit', shape: 'line', qubits: 3, seed: 1, changes: [{ qubit: 0, set: 't2_us', to: 5000 }] });
  assert.equal(impossible.usable, false, 'T2 far above twice T1 cannot describe a machine');
  assert.match(impossible.physically_impossible.join(' '), /twice T1/);

  console.log(`     routing: chose ${choice.chosen.name} of ${choice.machines_considered}; cache: ${withReuse.state_vectors_avoided} state vectors avoided; split cost ${split.decomposition_loss}; report hash ${report.report_sha256.slice(0, 12)}…; editor applied ${edited.applied} and refused ${edited.refused}`);
});

// ── What the server refuses to open ──────────────────────────────────────────────────────────
await check('refuses_unsafe_addresses_and_files', 'DATA-063', 'REV-031 GL-093 COM-019', async () => {
  const { checkUrl, checkPath, checkCell, checkJson, checkUpload, checkArchive } = await import(pathToFileURL(path.join(ROOT, 'src', 'safety.js')).href);

  // an address that points back inside the network this runs in
  for (const [url, why] of [['http://169.254.169.254/latest/meta-data/', /metadata/], ['http://127.0.0.1:5432/', /this host/], ['http://10.1.2.3/', /private network/], ['file:///etc/passwd', /never followed/], ['https://u:p@example.com/', /password/]]) {
    const r = checkUrl(url);
    assert.equal(r.ok, false, `${url} must be refused`);
    assert.match(r.reasons.join(' '), why, `${url}: ${r.reasons.join('; ')}`);
  }
  assert.equal(checkUrl('https://example.com/data.csv').ok, true);

  // a path that would be written outside the folder it belongs in
  for (const p of ['../../etc/passwd', '/etc/shadow', '..\\..\\Windows\\System32', 'data/%2e%2e/x', 'bad\u0000.csv']) {
    assert.equal(checkPath(p).ok, false, `${JSON.stringify(p)} must be refused`);
  }
  assert.equal(checkPath('reports/2026/sales.csv').ok, true);

  // a cell a spreadsheet would run, a document deep enough to exhaust a parser, and an archive
  // that unpacks outside itself
  assert.equal(checkCell('=cmd|\' /c calc\'!A1').ok, false);
  assert.equal(checkCell('-12.5').ok, true, 'a negative number is not a formula');
  assert.equal(checkJson('['.repeat(200) + ']'.repeat(200)).ok, false);
  assert.equal(checkJson('{"__proto__":{"admin":true}}').ok, false);
  const slip = checkArchive([{ name: 'ok.txt', size: 10, compressed: 10 }, { name: '../../../etc/cron.d/evil', size: 20, compressed: 20 }]);
  assert.equal(slip.ok, false);
  assert.match(slip.reasons.join(' '), /outside the folder/);
  const lying = checkUpload({ name: 'sales.csv', bytes: 'a,b\n1,2\n', declaredBytes: 9999 });
  assert.equal(lying.ok, false);
  assert.match(lying.reasons.join(' '), /says it is 9999 bytes/);

  // and the HTTP connector applies the check before it opens anything
  const { open } = await import(pathToFileURL(path.join(ROOT, 'src', 'data', 'connectors.js')).href);
  const driver = await open('http');
  await assert.rejects(() => driver.fetch('http://169.254.169.254/'), /refused/);

  console.log('     refused: private and link-local addresses, non-fetch schemes, credentials in an address, escaping paths, formula cells, deep JSON, prototype keys, zip slip, a lying size');
});

// ── Opening older files, going back a version, and one version number everywhere ──────────────
await check('migration_rollback_and_one_version', 'ME-006 REV-034 ME-071 DATA-061', 'COM-025 GL-098 CMP-147', async () => {
  const { migrate, rollback, compatibility } = await import(pathToFileURL(path.join(ROOT, 'src', 'migrate.js')).href);

  // a circuit from the original package opens, and the renames are listed
  const old = { n_qubits: 3, gates: [{ name: 'hadamard', targets: 0 }, { name: 'cnot', controls: [0], targets: 1 }, { name: 'measure', targets: 0, clbit: 0, colour: 'blue' }] };
  const up = migrate(old);
  assert.equal(up.ok, true, up.reading);
  assert.equal(up.doc.qubits, 3);
  assert.deepEqual(up.doc.ops[1], { gate: 'cx', qubits: [0, 1] });
  assert.ok(up.changes.some((c) => /"cnot" is called "cx"/.test(c)), up.changes.join('; '));
  assert.ok(up.dropped.some((d) => /colour/.test(d)), 'a field that cannot be carried must be named');

  // the migrated circuit runs on this engine
  const ran = await runEngine('sample', { circuit: up.doc, shots: 256, seed: 3 });
  assert.equal(Object.values(ran.counts).reduce((a, b) => a + b, 0), 256);

  // an unknown shape is refused rather than guessed at
  assert.equal(migrate({ hello: 'world' }).ok, false);

  // and the rollback path says what the older shape cannot hold
  const back = rollback({ qubits: 2, clbits: 0, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'ry', qubits: [1], params: ['theta'] }] }, 'circuit', 1);
  assert.equal(back.ok, true);
  assert.equal(back.doc.gates[0].name, 'cnot');
  assert.ok(back.lost.some((l) => /named parameter/.test(l)), back.lost.join('; '));
  const c = compatibility();
  assert.ok(c.can_open.length >= 4 && c.can_write_back.length >= 2);

  // one version number, in every place that states one
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const cargo = fs.readFileSync(path.join(ROOT, 'rust', 'Cargo.toml'), 'utf8');
  assert.equal((/^version\s*=\s*"([^"]+)"/m.exec(cargo) || [])[1], pkg.version, 'Cargo.toml and package.json must agree');
  const py = fs.readFileSync(path.join(ROOT, 'python', 'sqv_engine.py'), 'utf8');
  assert.equal((/__version__\s*=\s*['"]([^'"]+)['"]/.exec(py) || [])[1], pkg.version, 'the Python client must agree too');
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'COMPATIBILITY.md')), 'the compatibility statement must be generated');
  const compat = fs.readFileSync(path.join(ROOT, 'docs', 'COMPATIBILITY.md'), 'utf8');
  assert.ok(compat.includes(pkg.version), 'the compatibility document must state this version');

  // the same fixture through the engine twice, same seed, same numbers — the reproducibility this
  // promises across deployments, checked here across calls
  const fixture = { circuit: { qubits: 3, clbits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }, { gate: 'measure', qubits: [2], clbits: [2] }] }, shots: 2048, seed: 20261224 };
  const a = await runEngine('sample', fixture);
  const b = await runEngine('sample', fixture);
  assert.deepEqual(a.counts, b.counts, 'the same fixture and seed must give the same counts');

  console.log(`     version ${pkg.version} agreed by the package, the engine crate and the Python client; a version-1 circuit opened, ran (256 shots) and went back; the same fixture repeated exactly`);
});

// ── Judging generated programs: does the code run, and is it right? ──────────────────────────
await check('codegen_benchmark_with_pass_at_k', 'V2-174', 'NEW-010 V2-171 API-039', async () => {
  const { evaluate, passAtK, runCandidate, CATEGORIES } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'codegen_eval.mjs')).href);
  const benchmark = JSON.parse(fs.readFileSync(path.join(ROOT, 'benchmarks', 'codegen-v1.json'), 'utf8'));
  const candidates = JSON.parse(fs.readFileSync(path.join(ROOT, 'benchmarks', 'candidates-handwritten.json'), 'utf8'));

  // the benchmark is versioned, held out, and honest about where the candidates came from
  assert.equal(benchmark.version, 1);
  assert.ok(benchmark.tasks.length >= 6);
  assert.match(benchmark.held_out, /was written by a model/);
  assert.match(candidates.written_by, /hand/);

  // every way a program can fail is a category of its own, not one lump
  const seenCategories = [];
  for (const [want, code] of [['passed', 'print(10)'], ['wrong_answer', 'print(11)'], ['parse_error', 'x=5\nprint(x'], ['runtime_error', 'print(no_such_helper(1))'], ['empty', '  ']]) {
    const r = await runCandidate(code, ['10'], { timeoutMs: 2500 });
    assert.equal(r.category, want, `${JSON.stringify(code)} should be ${want}, was ${r.category}`);
    seenCategories.push(r.category);
  }
  assert.ok(CATEGORIES.includes('timeout'));

  // pass@k is the unbiased estimator, and is not reported past the attempts actually made
  assert.ok(Math.abs(passAtK(3, 1, 1) - 1 / 3) < 1e-12);
  assert.equal(passAtK(3, 1, 3), 1);
  assert.ok(Math.abs(passAtK(5, 2, 2) - 0.7) < 1e-12);
  assert.equal(passAtK(2, 1, 10), null, 'a pass@10 from two attempts is not a measurement');

  const out = await evaluate({ benchmark, candidates, ks: [1, 3], timeoutMs: 2500 });
  assert.equal(out.summary.attempts, 18);
  assert.equal(out.summary.tasks_with_no_attempt, 0);
  assert.ok(out.summary.pass_at['pass@1'].value > 0 && out.summary.pass_at['pass@1'].value < 1);
  assert.equal(out.summary.pass_at['pass@1'].tasks_counted, benchmark.tasks.length);
  assert.match(out.summary.honesty, /No model was called/);

  // a misspelled function name raises instead of quietly returning nothing, so generated code
  // cannot look like it worked when it did not
  const typo = await runCandidate('print(mesure_all(1))', ['x']);
  assert.equal(typo.category, 'runtime_error');
  assert.match(typo.detail, /is not a function this language has/);

  console.log(`     ${benchmark.tasks.length} held-out tasks, ${out.summary.attempts} handwritten attempts: pass@1 ${out.summary.pass_at['pass@1'].value.toFixed(3)}, pass@3 ${out.summary.pass_at['pass@3'].value.toFixed(3)}; categories ${Object.entries(out.summary.categories).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join(', ')}`);
});

// ── The promise the interface makes, and a provider having a bad day ─────────────────────────
await check('interface_contracts_and_retries', 'REV-031 DATA-063', 'API-035 COM-019 V2-157 GL-023', async () => {
  const contractMod = await import(pathToFileURL(path.join(ROOT, 'src', 'contract.js')).href);
  const retryMod = await import(pathToFileURL(path.join(ROOT, 'src', 'retry.js')).href);
  const { createIbm, memoryStore } = await import(pathToFileURL(path.join(ROOT, 'src', 'server', 'ibm.js')).href);

  // 1. the pinned shapes still hold against the live server
  const pinFile = path.join(ROOT, 'docs', 'CONTRACTS.json');
  assert.ok(fs.existsSync(pinFile), 'the interface shapes must be pinned: node scripts/contracts.mjs --pin');
  const { sampleEndpoints } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'contracts.mjs')).href);
  const port = 3620 + (process.pid % 60);
  const { samples, statuses } = await sampleEndpoints({ port, enginePath: process.env.SQV_ENGINE });
  for (const [name, status] of Object.entries(statuses)) assert.ok(status < 400, `${name} answered ${status}`);
  const held = contractMod.compareAll(JSON.parse(fs.readFileSync(pinFile, 'utf8')), samples);
  assert.equal(held.ok, true, held.reading);

  // 2. a breakage is told apart from an addition
  const sample = { ok: true, result: { counts: { '00': 60, '11': 68 }, shots: 128 } };
  const contract = contractMod.pin('demo', sample);
  assert.equal(contractMod.compare(contract, { ...sample, extra: 1 }).ok, true, 'a new field is additive');
  assert.equal(contractMod.compare(contract, { ok: true, result: { counts: { '00': 1, '11': 2 } } }).ok, false, 'a field that disappears is breaking');
  assert.equal(contract.shape['result.counts{}'], 'integer', 'which outcomes came up is data, not interface');

  // 3. only what is safe to repeat is repeated, and only when repeating might help
  assert.equal(retryMod.mayRepeat({ method: 'POST' }), false);
  assert.equal(retryMod.mayRepeat({ method: 'POST', idempotencyKey: 'k' }), true);
  const policy = retryMod.retryPolicy({ attempts: 4, baseMs: 100, jitter: 'none' });
  const waited = [];
  let n = 0;
  const busy = await retryMod.withRetry(async () => { n += 1; return n < 4 ? { ok: false, status: 503 } : { ok: true, value: 'through' }; },
    { policy, sleep: async (ms) => { waited.push(ms); }, method: 'GET' });
  assert.equal(busy.ok, true);
  assert.deepEqual(waited, [100, 200, 400], 'the wait doubles');
  const refused = await retryMod.withRetry(async () => ({ ok: false, status: 403 }), { policy, sleep: async () => {}, method: 'GET' });
  assert.equal(refused.attempts, 1, 'a 403 will be a 403 next time');
  const budget = retryMod.retryBudget({ retries: 2, perMs: 60000, now: () => 1000 });
  const capped = await retryMod.withRetry(async () => ({ ok: false, status: 503 }), { policy: retryMod.retryPolicy({ attempts: 6, baseMs: 10, jitter: 'none' }), budget, sleep: async () => {}, method: 'GET' });
  assert.equal(capped.budget_spent, true, 'a shared budget stops a storm');

  // 4. and the provider adapter uses all of it, obeying Retry-After
  let calls = 0;
  const slept = [];
  const ibm = createIbm({
    settings: { ibm: { apiKey: 'k'.repeat(20), instanceCrn: 'crn:v1:bluemix:public:quantum-computing:us-east:a/x:y::' } },
    store: memoryStore(), sleep: async (ms) => { slept.push(ms); }, retry: { attempts: 4, baseMs: 50, jitter: 'none' },
    fetch: async (url) => {
      if (String(url).includes('iam.cloud.ibm.com')) return { ok: true, status: 200, json: async () => ({ access_token: 't', expires_in: 3600 }), headers: { get: () => null } };
      calls += 1;
      if (calls < 3) return { ok: false, status: 503, json: async () => ({ errors: [{ message: 'busy' }] }), headers: { get: (h) => (h === 'retry-after' ? '2' : null) } };
      return { ok: true, status: 200, json: async () => ({ devices: ['ibm_test'] }), headers: { get: () => null } };
    },
  });
  assert.deepEqual(await ibm.api('/backends'), { devices: ['ibm_test'] });
  assert.deepEqual(slept, [2000, 2000], "the provider's own Retry-After decides the wait");
  assert.equal(ibm.retries().last.retried, 2);

  console.log(`     ${held.contracts} interface contracts hold (${held.results.reduce((a, r) => a + r.checked, 0)} fields); retries: backoff doubles, Retry-After obeyed, a refusal raised at once, a POST without a key never repeated, budget enforced`);
});

// ── Reading a database: one picture, and only the columns that were granted ───────────────────
await check('database_snapshot_with_least_privilege', 'DATA-006', 'DATA-063 REV-031 DATA-028', async () => {
  const { openSnapshot, withSnapshot, AccessRefused, explain } = await import(pathToFileURL(path.join(ROOT, 'src', 'data', 'sqlite.js')).href);
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-cat-db-'));
  const file = path.join(dir, 'people.db');
  try {
    const seed = new DatabaseSync(file);
    seed.exec('PRAGMA journal_mode = WAL');
    seed.exec("CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT, salary INTEGER, national_id TEXT);"
      + " INSERT INTO staff VALUES (1,'ada',100,'AA-1'),(2,'bo',200,'BB-2');"
      + " CREATE VIEW senior AS SELECT name FROM staff WHERE salary > 150;");
    seed.close();

    // the granted column reads
    const rows = withSnapshot(file, { grant: ['staff.name'] }, (s) => s.all('SELECT name FROM staff ORDER BY id').map((r) => ({ ...r })));
    assert.deepEqual(rows, [{ name: 'ada' }, { name: 'bo' }]);

    // and a column outside the grant cannot be reached, however the statement is phrased
    withSnapshot(file, { grant: ['staff.name'] }, (s) => {
      assert.throws(() => s.all('SELECT national_id FROM staff'), AccessRefused);
      assert.equal(s.check('SELECT name FROM staff WHERE salary > 150').allowed, false, 'a filter is a read');
      assert.equal(s.check('SELECT name FROM staff ORDER BY salary').allowed, false, 'so is a sort');
      assert.equal(s.check('SELECT name FROM senior').allowed, false, 'and so is a view that filters on it');
      assert.equal(s.check('SELECT s.national_id AS x FROM staff s').allowed, false, 'an alias changes nothing');
      assert.equal(s.check('DELETE FROM staff').allowed, false, 'and nothing but a read may run at all');
    });

    // one snapshot is one picture, even while somebody else commits
    const snap = openSnapshot(file, { allowAllColumnsOf: ['staff'] });
    try {
      const before = snap.all('SELECT COUNT(*) AS n FROM staff')[0].n;
      const writer = new DatabaseSync(file);
      writer.exec("INSERT INTO staff VALUES (3,'cy',150,'CC-3')");
      writer.close();
      assert.equal(snap.all('SELECT COUNT(*) AS n FROM staff')[0].n, before, 'the snapshot must not grow under the reader');
    } finally { snap.close(); }
    const after = withSnapshot(file, { allowAllColumnsOf: ['staff'] }, (s) => s.all('SELECT COUNT(*) AS n FROM staff')[0].n);
    assert.equal(after, 3, 'a snapshot opened afterwards sees the write: it was a snapshot, not a cache');

    assert.match(explain().not_this, /not an authentication/);
    console.log('     one consistent snapshot across a concurrent write, and the grant enforced from the compiled statement: output, filter, sort, view and alias all checked');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── Jobs: leases, timeouts, cancel, dead letters, and a cache that belongs to one tenant ──────
await check('job_lifecycle_failure_handling_and_cache_tenancy', 'G-01 G-12 G-11', 'G-13 REV-031 COM-025 V2-157', async () => {
  const { openJobs, ERRORS, JobError, inputHash } = await import(pathToFileURL(path.join(ROOT, 'src', 'jobs', 'store.js')).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-cat-jobs-'));
  let clock = 1_700_000_000_000;
  const jobs = openJobs(path.join(dir, 'jobs.db'), { now: () => clock, maxAttempts: 2, backoffMs: 1000 });
  try {
    // the state machine, start to finish, recorded
    const job = jobs.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 64 }, idempotencyKey: 'k1', timeoutMs: 5000 });
    assert.equal(jobs.submit({ tenant: 'acme', kind: 'sample', payload: { shots: 64 }, idempotencyKey: 'k1' }).reused, true, 'the same key must not queue twice');
    const taken = jobs.claim({ worker: 'w1', leaseMs: 1000 });
    assert.equal(taken.id, job.id);
    assert.equal(jobs.claim({ worker: 'w2' }), null, 'a claimed job is not handed out again');
    jobs.succeed(job.id, 'w1', { counts: { '000000': 64 } }, { versions: { engine: '4.0.0' } });
    assert.deepEqual(jobs.history(job.id).map((e) => e.to_state), ['queued', 'running', 'succeeded']);

    // a worker that vanishes loses the job rather than taking it with it
    const lost = jobs.submit({ tenant: 'acme', kind: 'vanish', payload: { shots: 1 } });
    assert.equal(jobs.claim({ worker: 'w3', leaseMs: 1000, kinds: ['vanish'] }).id, lost.id);
    clock += 3000;
    assert.deepEqual(jobs.sweep().requeued, [lost.id]);
    assert.equal(jobs.get(lost.id).error_code, ERRORS.LEASE_LOST);
    await assert.rejects(async () => jobs.succeed(lost.id, 'w3', {}), (e) => e instanceof JobError && e.code === ERRORS.LEASE_LOST);

    // a job that runs past its timeout is stopped and put where a person can see it
    const slow = jobs.submit({ tenant: 'acme', kind: 'slow', payload: {}, timeoutMs: 1000 });
    assert.equal(jobs.claim({ worker: 'w4', leaseMs: 600000, kinds: ['slow'] }).id, slow.id);
    clock += 2000;
    assert.deepEqual(jobs.sweep().timed_out, [slow.id]);
    assert.equal(jobs.get(slow.id).error_code, ERRORS.TIMED_OUT);

    // a cancel reaches a job that is already running
    const running = jobs.submit({ tenant: 'acme', kind: 'cancelme', payload: {} });
    assert.equal(jobs.claim({ worker: 'w5', leaseMs: 600000, kinds: ['cancelme'] }).id, running.id);
    jobs.cancel(running.id, { tenant: 'acme' });
    assert.equal(jobs.shouldStop(running.id), true);
    assert.equal(jobs.stopped(running.id, 'w5').state, 'cancelled');

    // a failure that cannot succeed is not retried; one that can is, after a wait
    const doomed = jobs.submit({ tenant: 'acme', kind: 'doomed', payload: {} });
    assert.equal(jobs.claim({ worker: 'w6', leaseMs: 600000, kinds: ['doomed'] }).id, doomed.id);
    assert.equal(jobs.fail(doomed.id, 'w6', { code: 'E_BAD_CIRCUIT', retryable: false }).state, 'dead_letter');
    assert.equal(jobs.replay(doomed.id).state, 'queued', 'a dead letter can be put back by hand');

    // and one tenant's cached result is never another's
    const versions = { engine: '4.0.0' };
    const mine = jobs.cache.get({ tenant: 'acme', kind: 'sample', payload: { shots: 64 }, versions });
    assert.equal(mine.hit, true, JSON.stringify(mine));
    assert.equal(jobs.cache.get({ tenant: 'globex', kind: 'sample', payload: { shots: 64 }, versions }).hit, false);
    assert.equal(jobs.cache.get({ tenant: 'acme', kind: 'sample', payload: { shots: 64 }, versions: { engine: '9.9.9' } }).hit, false, 'a version change is a different question');
    assert.equal(inputHash({ a: 1, b: 2 }), inputHash({ b: 2, a: 1 }), 'the key does not depend on how the request was written');
    await assert.rejects(async () => jobs.get(job.id, { tenant: 'globex' }), (e) => e.code === ERRORS.TENANT_MISMATCH);

    const stats = jobs.stats();
    console.log(`     states ${Object.entries(stats).filter(([, n]) => n).map(([s, n]) => `${s} ${n}`).join(', ')}; leases, timeouts, cancel, dead letters, replay and per-tenant cache keys all checked on one SQLite store`);
  } finally { jobs.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// The engine as a tool an assistant can call: the same routes, the same key, the same schemas.
await check('rest_and_mcp_adapters_agree', 'API-035', 'COM-019 CMP-147 DATA-063 REV-031', async () => {
  const { createPublicApi } = await import(pathToFileURL(path.join(ROOT, 'src/server/api_public.js')));
  const { createMcpServer, PROTOCOL_VERSION } = await import(pathToFileURL(path.join(ROOT, 'src/server/mcp.js')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-mcp-row-'));
  try {
    const api = createPublicApi({ dataDir: dir, catalog: engineCatalog, run: (op, args, s) => runEngine(op, args, Math.max(1, s) * 1000), engineVersion: '4.0.0', appVersion: '4.0.0' });
    const key = api.keys.create('catalog check').key;
    const agent = createMcpServer({ api, apiKey: key, version: '4.0.0' });
    const anonymous = createMcpServer({ api, version: '4.0.0' });
    const rpc = (server, method, params) => server.handleMessage({ jsonrpc: '2.0', id: 1, method, params });
    for (const s of [agent, anonymous]) assert.equal((await rpc(s, 'initialize', {})).result.protocolVersion, PROTOCOL_VERSION);

    // schema parity: every tool is a documented route and takes that route's own schema object
    const doc = await api.openapi();
    const tools = (await rpc(agent, 'tools/list', {})).result.tools;
    assert.equal(tools.length, 7);
    for (const route of agent.routes()) assert.ok(doc.paths[route.split(' ')[1].replace('/api/public/v1', '')], `${route} is not in the OpenAPI document`);
    assert.equal(tools.find((t) => t.name === 'run_operation').inputSchema, api.SCHEMAS.RunRequest);

    // answer parity, on the real engine
    const viaTool = await rpc(agent, 'tools/call', { name: 'run_operation', arguments: { operation: 'sample', arguments: { circuit: BELL, shots: 256, seed: 7 } } });
    const viaRest = await api.handle({ method: 'POST', url: '/api/public/v1/run', headers: { authorization: `Bearer ${key}` }, body: { operation: 'sample', arguments: { circuit: BELL, shots: 256, seed: 7 } }, bodyBytes: 200 });
    assert.equal(viaTool.result.isError, false, JSON.stringify(viaTool.result).slice(0, 300));
    assert.deepEqual(viaTool.result.structuredContent.result.counts, viaRest.body.result.counts);
    assert.equal(Object.values(viaRest.body.result.counts).reduce((a, b) => a + b, 0), 256);

    // authentication parity: the same refusal, in the same words, by the same check
    const refusedTool = await rpc(anonymous, 'tools/call', { name: 'run_operation', arguments: { operation: 'sample', arguments: { circuit: BELL } } });
    const refusedRest = await api.handle({ method: 'POST', url: '/api/public/v1/run', headers: {}, body: { operation: 'sample' }, bodyBytes: 20 });
    assert.equal(refusedRest.status, 401);
    assert.equal(refusedTool.result.structuredContent.code, 'no_key');
    assert.equal(refusedTool.result.structuredContent.error, refusedRest.body.error);
    assert.equal((await rpc(anonymous, 'tools/call', { name: 'health', arguments: {} })).result.isError, false);

    // the limits are the API's, not a second set, and the protocol refuses nonsense without dying
    const tooMany = await rpc(agent, 'tools/call', { name: 'run_operation', arguments: { operation: 'sample', arguments: { circuit: BELL, shots: api.LIMITS.shots + 1 } } });
    assert.equal(tooMany.result.structuredContent.code, 'too_many_shots');
    assert.equal((await agent.handleLine('{oops')).error.code, -32700);
    assert.equal((await rpc(agent, 'nope', {})).error.code, -32601);

    // and the shipped server really starts and answers over a pipe
    const proc = spawnSync(process.execPath, [path.join(ROOT, 'scripts/mcp_server.mjs')], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, SQV_DATA: dir, SQV_API_KEY: key },
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_operations', arguments: { q: 'statevector' } } })}\n`,
    });
    assert.equal(proc.status, 0, proc.stderr);
    const answers = proc.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(answers.length, 2, proc.stdout.slice(0, 300));
    assert.ok(answers[1].result.structuredContent.count >= 1, 'the shipped server reaches the real catalogue');
    console.log(`     7 tools over 7 documented routes; same schemas, same key check, same answers; the stdio server lists ${answers[1].result.structuredContent.count} matching operation(s)`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Data that keeps arriving: a throttling API, a stream with a hole, a half-written file, a deletion.
await check('streaming_connectors_survive_their_own_failures', 'DATA-007 DATA-039 DATA-042 DATA-041', 'DATA-009 DATA-028 REV-031 G-12', async () => {
  const { readPagedApi, sequencedStream, parseSse, wsAccept, wsFrame, wsParse, createInbox, writeWhenWhole, createCdc } =
    await import(pathToFileURL(path.join(ROOT, 'src/data/streams.js')));

  // a throttled page that re-sends the record on its boundary is read once, by key
  const all = Array.from({ length: 9 }, (_, i) => ({ id: i + 1 }));
  const thrown = new Set();
  const paged = await readPagedApi({
    key: (r) => r.id, sleep: async () => {},
    fetchPage: async (cursor) => {
      const at = cursor ? Number(cursor) : 0;
      if ((at === 3 || at === 6) && !thrown.has(at)) { thrown.add(at); return { ok: false, status: 429, retryAfter: '0', records: [] }; }
      const overlap = thrown.has(at) ? 1 : 0;
      return { ok: true, status: 200, records: all.slice(Math.max(0, at - overlap), at + 3), next: at + 3 < all.length ? String(at + 3) : null };
    },
  });
  assert.deepEqual(paged.records.map((r) => r.id), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(paged.throttled, 2);
  assert.equal(paged.duplicatesDropped, 2);

  // a hole in a sequence is seen, and a replay of what we had is not taken twice
  const stream = sequencedStream();
  for (const id of [1, 2, 3]) stream.accept({ id });
  assert.deepEqual(stream.accept({ id: 7 }).gap, { from: 4, to: 6, missing: 3 });
  assert.equal(stream.accept({ id: 7 }).duplicate, true);
  assert.equal(stream.state().missing, 3);
  assert.equal(stream.resumeFrom(), 7);
  assert.equal(parseSse('id: 1\ndata: a\ndata: b\n\nid: 2\ndata: half').events[0].data, 'a\nb');
  assert.equal(parseSse('id: 1\ndata: a\n\nid: 2\ndata: half').rest, 'id: 2\ndata: half');
  assert.equal(wsAccept('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  assert.equal(wsParse(wsFrame('x'.repeat(70000), { mask: true })).frames[0].text.length, 70000);

  // a file still being written is not handed over; a renamed one is
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-row-inbox-'));
  try {
    const inbox = createInbox(dir, { settleMs: 80 });
    const handle = fs.openSync(path.join(dir, 'slow.csv'), 'w');
    fs.writeSync(handle, 'a,b\n1,2\n');
    assert.deepEqual(inbox.ready(), [], 'a file that just changed is not ready');
    fs.closeSync(handle);
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(inbox.ready().length, 1);
    assert.equal(String(inbox.claim('slow.csv')), 'a,b\n1,2\n');
    assert.equal(inbox.claim('slow.csv'), null, 'handed over once only');
    writeWhenWhole(dir, 'atomic.json', '{"rows":3}');
    assert.equal(fs.existsSync(path.join(dir, 'atomic.json.partial')), false);
    inbox.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  // database changes arrive in order with tombstones, and apply twice to the same result
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-row-cdc-'));
  const cdc = createCdc(path.join(dbDir, 'shop.db'));
  try {
    cdc.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, who TEXT, total REAL)');
    cdc.install('orders');
    cdc.run('INSERT INTO orders (id, who, total) VALUES (1, ?, ?)', 'ada', 10.5);
    cdc.run('INSERT INTO orders (id, who, total) VALUES (2, ?, ?)', 'grace', 22);
    cdc.run('UPDATE orders SET total = ? WHERE id = 1', 12.75);
    cdc.run('DELETE FROM orders WHERE id = 2');
    const feed = cdc.consume({ from: 0 });
    assert.deepEqual(feed.changes.map((c) => `${c.op}:${c.key}`), ['insert:1', 'insert:2', 'update:1', 'delete:2']);
    assert.equal(feed.changes[3].tombstone, true);
    assert.equal(feed.changes[3].row, null);
    const view = cdc.apply(feed.changes);
    assert.deepEqual([...view.keys()], ['orders:1']);
    assert.equal(view.get('orders:1').total, 12.75);
    assert.deepEqual([...cdc.apply(feed.changes, view).keys()], ['orders:1'], 'applying again changes nothing');
    assert.deepEqual(cdc.lag(2), { cursor: 2, head: 4, behind: 2 });
    console.log('     9 rows read once through 2 throttles, a 3-event hole found and resumed from, a half-written file withheld, 4 ordered changes with 1 tombstone');
  } finally { cdc.close(); fs.rmSync(dbDir, { recursive: true, force: true }); }
});

// Timestamps that survive, and deadlines measured rather than averaged.
await check('timestamps_and_deadlines_are_reported_not_assumed', 'DATA-015 DATA-049 DATA-062', 'DATA-028 COM-024 G-26', async () => {
  const { readSeries, resample, percentiles, serviceLevel, routeByLatency, FILL } =
    await import(pathToFileURL(path.join(ROOT, 'src/data/timeseries.js')));
  const base = Date.parse('2026-12-24T09:00:00Z');
  const s = 1000;
  const series = readSeries([
    { t: new Date(base), v: 20.1 }, { t: new Date(base + 10 * s).toISOString(), v: 20.3 }, { t: base + 20 * s, v: null },
    { t: base + 30 * s, v: 20.6 }, { t: base + 70 * s, v: 21.4 }, { t: base + 90 * s, v: 21.9 }, { t: base + 80 * s, v: 21.6 },
  ], { interval: 10 * s });
  assert.equal(series.intervalMeasured, 10 * s, 'the interval is measured from the timestamps');
  assert.equal(series.intervalAgrees, true);
  assert.equal(series.outOfOrder, true);
  assert.equal(series.last, base + 90 * s, 'the latest timestamp, not the last arrival');
  assert.deepEqual(series.gaps, [{ from: base + 30 * s, to: base + 70 * s, missing: 3 }]);
  assert.equal(series.missingValues, 1);
  assert.equal(readSeries(series.points, { interval: 60 * s }).intervalAgrees, false);

  const kept = resample(series, { every: 20 * s, how: 'mean' });
  assert.equal(kept.empty, 1);
  assert.equal(kept.filled, 0);
  assert.equal(kept.points[2].v, null, 'the gap is still a gap');
  assert.deepEqual(kept.points.map((p) => p.from), ['mean of 2 readings', 'reading', 'empty', 'reading', 'mean of 2 readings']);
  const filled = resample(series, { every: 20 * s, fill: FILL.line });
  assert.equal(filled.filled, 1);
  assert.match(filled.points[2].from, /filled: a straight line/);

  // a tail that an average would hide
  const samples = [...Array.from({ length: 90 }, () => 40), ...Array.from({ length: 10 }, (_, i) => 300 + i)];
  const level = serviceLevel(samples, { deadlineMs: 200, promise: 95 });
  assert.equal(level.misses, 10);
  assert.equal(level.worstMiss, 309);
  assert.equal(level.met, false);
  assert.ok(level.mean < 200);
  for (const v of Object.values(percentiles(samples).p)) assert.ok(samples.includes(v), 'every percentile is a measurement that happened');

  const routed = routeByLatency([
    { name: 'far', samples: Array.from({ length: 50 }, (_, i) => (i < 40 ? 80 : 400)) },
    { name: 'near', samples: Array.from({ length: 50 }, () => 30) },
    { name: 'brand new', samples: [5, 6] },
  ], { deadlineMs: 150, promise: 95, minSamples: 20 });
  assert.equal(routed.chosen, 'near');
  assert.equal(routed.onEvidence, true);
  assert.equal(routed.routes.find((r) => r.name === 'brand new').enough, false);
  console.log(`     interval measured at ${series.intervalMeasured} ms with ${series.gaps.length} gap left unfilled; ${level.misses} of ${level.n} requests over the ${level.deadlineMs} ms deadline (p95 ${level.p.p95} ms, mean ${Math.round(level.mean)} ms); route chosen on ${routed.routes.find((r) => r.name === routed.chosen).level.n} measurements`);
});

// The nine contracts, one runtime in two modes, and the transform that joins the two IRs.
await check('typed_contracts_one_runtime_two_modes', 'G-14 G-13 G-28 G-26 G-27 G-15', 'G-16 G-23 REV-031 COM-020 COM-024 COM-023', async () => {
  const { CONTRACT_NAMES, check: holds, versions, houseRules } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/types.js')));
  const { createRuntime, createLog, ERRORS } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/runtime.js')));
  const { problemToCircuit, maxCut, costAt, objectiveAt } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/transforms.js')));

  assert.deepEqual(CONTRACT_NAMES, ['FunctionManifest', 'ExecutionRequest', 'ProblemIR', 'CircuitIR', 'Plan', 'Job', 'Result', 'EvidencePassport', 'Error']);
  const rules = houseRules();
  assert.equal(rules.everyObjectHasATenant, true, rules.reading);
  assert.equal(rules.everyResultHasAPassport, true, rules.reading);
  assert.equal(Object.keys(versions()).length, 9);

  const at = '2026-12-24T09:00:00.000Z';
  const functions = { sample: { tenant: 'acme', at, name: 'sample', version: '4.0.0', kind: 'engine', answers: 'counts', exactness: 'sampled', inputs: {}, outputs: {}, cost: { unit: 'milliseconds', typical: 12, measured: true } } };
  const engine = async (name, args) => ({ counts: { '00': args.shots / 2, '11': args.shots / 2 } });
  const ask = (extra = {}) => ({ tenant: 'acme', at, id: 'req_1', function: 'sample', arguments: { shots: 100, seed: 7 }, ...extra });

  // local mode: in this process, with nothing around it, and it says so
  const local = createRuntime({ mode: 'local', functions, run: engine, tenant: 'acme' });
  assert.deepEqual(local.shape().accessBoundary, false);
  assert.deepEqual(local.shape().queue, false);
  assert.throws(() => local.submit(ask()), /no queue in local mode/);
  const here = await local.execute(ask());
  assert.equal(here.ok, true);
  assert.deepEqual(holds('Result', here.result), []);
  assert.deepEqual(here.result.passport.seeds, [7]);

  // service mode: the same core behind a boundary, a queue and workers
  const log = createLog();
  const service = createRuntime({ mode: 'service', functions, run: engine, keys: { k: { tenant: 'acme' }, k2: { tenant: 'globex' } }, quotas: { acme: { calls: 3 } }, log });
  assert.equal((await service.execute(ask())).error.code, ERRORS.NO_KEY);
  const there = await service.execute(ask(), { key: 'k' });
  assert.equal(there.ok, true);
  const shape = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().join(',') : typeof v);
  assert.equal(shape(here.result), shape(there.result), 'a Result is a Result in either mode');
  assert.deepEqual(here.result.value, there.result.value);
  assert.equal(here.plan.mode, 'local');
  assert.equal(there.plan.mode, 'service');

  // a queue, a worker and a lease
  const job = service.submit(ask({ id: 'req_2' }), { key: 'k' });
  assert.deepEqual(holds('Job', job.job), []);
  const worked = await service.work({ worker: 'worker-a' });
  assert.equal(worked.job.state, 'succeeded');
  assert.ok(worked.job.leaseUntil);

  // tenancy: the key decides the owner, and a quota is enforced per tenant
  const pretending = await service.execute(ask({ id: 'req_3', tenant: 'globex' }), { key: 'k' });
  assert.equal(pretending.result.tenant, 'acme');
  const over = await service.execute(ask({ id: 'req_4' }), { key: 'k' });
  assert.equal(over.error.code, ERRORS.OVER_QUOTA);
  assert.equal((await service.execute(ask({ id: 'req_5' }), { key: 'k2' })).ok, true, 'another tenant is untouched by that');

  // every log line carries tenant, request, cost and artifacts
  assert.equal(log.complete(), true);
  assert.deepEqual(log.all().find((r) => r.event === 'succeeded').artifacts, there.result.passport.artifacts);
  assert.deepEqual(log.artifactsOf('nobody'), []);

  // the two IRs, joined by a transform checked on every assignment
  const problem = maxCut([['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a'], ['a', 'c']], { tenant: 'acme', id: 'prob_1' });
  const made = problemToCircuit(problem, { layers: 2, tenant: 'acme' });
  assert.deepEqual(holds('CircuitIR', made.circuit), []);
  assert.equal(made.circuit.from, 'ProblemIR prob_1');
  assert.equal(made.mapping.exhaustive, true);
  assert.equal(made.mapping.disagreements.length, 0);
  let best = Infinity, bestCut = 0;
  for (let bits = 0; bits < 16; bits++) {
    const assignment = Object.fromEntries(made.cost.variables.map((n, i) => [n, Boolean((bits >> i) & 1)]));
    const value = costAt(made.cost, assignment);
    if (value < best) { best = value; bestCut = -objectiveAt(problem, assignment); }
  }
  assert.equal(bestCut, 4);
  console.log(`     9 contracts versioned and enforced; the same Result shape in both modes; quota, tenancy and key-decides-owner checked; ${log.all().length} log lines all carrying cost and artifacts; the problem\u2192circuit mapping agrees on all ${made.mapping.checked} assignments`);
});

// A machine's numbers: labelled when invented, dated when measured, and checked as a channel.
await check('device_profiles_are_labelled_dated_and_checked', 'G-31', 'V2-052 CG-005 GL-040 REV-031', async () => {
  const { checkProfile, fromTarget, relaxationChannel, profileReport, STALENESS } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/device_profile.js')));
  const { DEVICES, getDevice } = await import(pathToFileURL(path.join(ROOT, 'src/core/devices.js')));
  const now = Date.parse('2026-12-24T12:00:00Z');
  const hoursAgo = (h) => new Date(now - h * 3600000).toISOString();
  const measured = (extra = {}) => ({
    provider: 'a provider', name: 'machine-7', version: '1.0.0', qubits: 3,
    connectivity: [[0, 1], [1, 2]], nativeGates: ['rz', 'sx', 'x', 'cx'],
    durations: { oneQubit: 35, twoQubit: 300, measure: 1200 },
    readout: { error: [0.012, 0.009, 0.02] },
    coherence: { t1Us: [120, 95, 140], t2Us: [90, 110, 200] },
    calibratedAt: hoursAgo(2), synthetic: false, source: 'a calibration endpoint', ...extra,
  });

  assert.equal(checkProfile(measured(), { now }).ok, true);
  assert.match(checkProfile(measured({ calibratedAt: hoursAgo(50) }), { now }).warnings[0], /50 hours old/);
  const ancient = checkProfile(measured({ calibratedAt: hoursAgo(24 * 30) }), { now });
  assert.equal(ancient.ok, false, 'a month-old calibration is refused');
  assert.match(ancient.problems[0], new RegExp(`Past ${STALENESS.refuseAfterHours / 24} days`));
  const undated = measured(); delete undated.calibratedAt;
  assert.match(checkProfile(undated, { now }).problems[0], /has to say when it was calibrated/);
  assert.match(checkProfile(measured({ coherence: { t1Us: [100, 95, 140], t2Us: [250, 110, 200] } }), { now }).problems[0], /T2 cannot be more than twice T1/);
  assert.match(checkProfile(measured({ readout: { error: [0.01, 1.4, 0.02] } }), { now }).problems[0], /not a probability/);

  // every illustrative target in the project becomes a profile that is labelled synthetic
  for (const device of DEVICES) {
    const profile = fromTarget(getDevice(device.id));
    const verdict = checkProfile(profile, { now });
    assert.equal(verdict.ok, true, `${device.id}: ${verdict.problems.join('; ')}`);
    assert.equal(profile.synthetic, true, `${device.id} must be labelled synthetic`);
    assert.match(verdict.reading, /^Synthetic/);
  }
  const silent = fromTarget(getDevice(DEVICES[0].id)); delete silent.synthetic;
  assert.match(checkProfile(silent, { now }).problems[0], /synthetic is required/, 'there is no default for where the numbers came from');

  // and the channel it implies is complete and completely positive, measured rather than asserted
  const channel = relaxationChannel(measured(), 0, 300);
  assert.equal(channel.kraus.length, 4);
  assert.equal(channel.complete, true, `off by ${channel.completenessError}`);
  assert.ok(channel.completenessError < 1e-12);
  assert.equal(channel.completelyPositive, true);
  assert.ok(relaxationChannel(measured(), 0, 3000).gamma > channel.gamma);
  const report = profileReport(measured(), { now });
  assert.equal(report.everyChannelHolds, true);
  assert.deepEqual(profileReport(measured({ calibratedAt: hoursAgo(24 * 40) }), { now }).channels, [], 'a refused profile produces no channels to simulate with');
  console.log(`     ${DEVICES.length} illustrative targets all labelled synthetic; stale calibration warns at ${STALENESS.warnAfterHours}h and is refused past ${STALENESS.refuseAfterHours / 24} days; Kraus completeness ${channel.completenessError.toExponential(1)} and Choi eigenvalues all non-negative`);
});

// Shots bought against a target on the real engine, and a sweep sent in batches.
await check('adaptive_shots_and_batches_on_the_engine', 'V2-088', 'GL-040 COM-028 ME-064 DATA-049', async () => {
  const { adaptiveShots, runInBatches, agree, expectationFrom, totalShots } = await import(pathToFileURL(path.join(ROOT, 'src/execute/shots.js')));
  // |+0>: the first qubit is a coin, so the parity observable sits at zero with real uncertainty
  const coin = { qubits: 2, ops: [{ gate: 'h', qubits: [0] }] };
  let round = 0;
  const bought = await adaptiveShots({
    target: 0.02, first: 256, max: 4096, budget: 60000,
    run: async (shots) => (await runEngine('sample', { circuit: coin, shots, seed: 1000 + (round++) })).counts,
  });
  assert.equal(bought.met, true, bought.reading);
  assert.ok(bought.error <= 0.02);
  assert.ok(bought.shots >= 2500 && bought.shots <= 8000, `about 1/0.02² = 2500 shots: got ${bought.shots}`);
  assert.ok(bought.rounds.length >= 2, 'bought in rounds, not guessed in one');
  assert.ok(Math.abs(bought.value) < 0.08, `the parity of |+0> is zero: got ${bought.value}`);

  // the same thing asked for too precisely for its budget says so, and reports what it reached
  let short = 0;
  const ranOut = await adaptiveShots({ target: 0.0005, first: 256, max: 1024, budget: 3000, run: async (shots) => (await runEngine('sample', { circuit: coin, shots, seed: 2000 + (short++) })).counts });
  assert.equal(ranOut.met, false);
  assert.equal(ranOut.shots, 3000);
  assert.match(ranOut.reading, /NOT met/);

  // a parameter sweep through the engine, in batches, from a backend that answers out of order
  const angles = Array.from({ length: 11 }, (_, i) => (i * Math.PI) / 10);
  const swept = await runInBatches(angles, {
    maxPerBatch: 4,
    runBatch: async (batch) => {
      const out = [];
      for (const { index, item } of batch) {
        const counts = (await runEngine('sample', { circuit: { qubits: 1, ops: [{ gate: 'ry', qubits: [0], params: [item] }] }, shots: 2048, seed: 11 })).counts;
        out.push({ index, result: { angle: item, one: (counts['1'] || 0) / totalShots(counts) } });
      }
      return out.reverse();                       // as a real backend does: finished order, not asked order
    },
  });
  assert.equal(swept.results.length, 11);
  assert.equal(swept.batches, 3);
  for (let i = 0; i < angles.length; i++) assert.equal(swept.results[i].angle, angles[i], `item ${i} came back in its own place`);
  // sin²(θ/2) is what ry(θ) gives, and the sweep should follow it
  for (const { angle, one } of swept.results) {
    const expected = Math.sin(angle / 2) ** 2;
    assert.ok(Math.abs(one - expected) < 0.05, `at ${angle.toFixed(2)}: ${one} against ${expected.toFixed(3)}`);
  }
  // batched and sequential agree within sampling
  const sequential = (await runEngine('sample', { circuit: coin, shots: 4000, seed: 31 })).counts;
  const batched = (await runEngine('sample', { circuit: coin, shots: 4000, seed: 32 })).counts;
  const same = agree(sequential, batched);
  assert.equal(same.agree, true, same.reading);
  assert.equal(expectationFrom(sequential).shots, 4000);
  console.log(`     ${bought.shots} shots over ${bought.rounds.length} rounds to reach ±${bought.error.toFixed(4)} (target ±0.02); 11 circuits in 3 batches returned in order from a backend that answered in reverse; ${same.reading}`);
});

// Only what changed re-runs, and the claim is checked against a full recomputation every time.
await check('incremental_runs_match_full_recomputation', 'DATA-047', 'DATA-055 ADD-008 COM-028 G-26', async () => {
  const { createPipeline } = await import(pathToFileURL(path.join(ROOT, 'src/execute/incremental.js')));
  const calls = {};
  const bump = (id) => { calls[id] = (calls[id] || 0) + 1; };
  // a pipeline whose last step costs a real engine call, which is the cost worth not paying twice
  const pipeline = createPipeline([
    { id: 'angles', define: { from: 0, to: Math.PI, steps: 4 }, run: () => { bump('angles'); return [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4]; } },
    { id: 'circuits', needs: ['angles'], define: { gate: 'ry' }, run: ({ angles }) => { bump('circuits'); return angles.map((a) => ({ qubits: 1, ops: [{ gate: 'ry', qubits: [0], params: [a] }] })); } },
    { id: 'run', needs: ['circuits'], define: { shots: 512, seed: 5 }, run: async ({ circuits }) => { bump('run'); const out = []; for (const c of circuits) out.push((await runEngine('sample', { circuit: c, shots: 512, seed: 5 })).counts['1'] || 0); return out; } },
    { id: 'report', needs: ['run'], define: { title: 'sweep' }, run: ({ run }) => { bump('report'); return run.map((n) => Number((n / 512).toFixed(3))); } },
  ]);
  const first = await pipeline.run();
  assert.deepEqual(first.ran, ['angles', 'circuits', 'run', 'report']);
  assert.equal(calls.run, 1);
  assert.equal((await pipeline.run()).ran.length, 0, 'nothing changed, so nothing ran');
  assert.equal(calls.run, 1, 'and the engine was not asked again');

  // the cheap edit: only the last step re-runs, and the engine is left alone
  pipeline.redefine('report', { title: 'sweep, again' });
  const retitled = await pipeline.run();
  assert.deepEqual(retitled.ran, ['report']);
  assert.equal(calls.run, 1);
  let verdict = await pipeline.verify(retitled);
  assert.equal(verdict.agrees, true, verdict.reading);

  // the expensive edit: the shots change, so the engine runs again and everything after it follows.
  // (verify() runs a whole fresh pipeline, so the counters are compared across this run only.)
  pipeline.redefine('run', { shots: 2048, seed: 5 });
  const before = { ...calls };
  const resampled = await pipeline.run();
  assert.deepEqual(resampled.ran, ['run', 'report']);
  assert.equal(calls.angles, before.angles, 'the steps above it were not re-run');
  assert.equal(calls.run, (before.run || 0) + 1, 'and the engine was asked exactly once more');
  verdict = await pipeline.verify(resampled);
  assert.equal(verdict.agrees, true, verdict.reading);
  assert.equal(verdict.checked, 4);

  // a step that is not a function of its inputs is caught by the comparison rather than trusted
  let drift = 0;
  const shaky = createPipeline([{ id: 'counter', define: {}, run: () => ++drift }]);
  const shakyOut = await shaky.run();
  assert.equal((await shaky.verify(shakyOut)).agrees, false, 'the check compares; it does not assume');
  console.log(`     4-step pipeline: a title change re-ran 1 step and no engine call; a shot change re-ran 2; every incremental answer matched a full recomputation (${verdict.checked} steps checked), and a step that ignores its inputs was caught`);
});

// Text nobody wrote for a machine: uncertainty is flagged, and a schema has to be confirmed first.
await check('unstructured_input_flags_uncertainty_and_needs_confirmation', 'DATA-017', 'DATA-020 DATA-034 G-16 REV-031', async () => {
  const { readUnstructured, proposeSchema, confirmSchema, toRows, numberReadings } = await import(pathToFileURL(path.join(ROOT, 'src/data/extract.js')));
  const notes = [
    'Order no. A-4471 shipped 2026-03-04 to pat@example.com, total $1,234.56, 3 units, 12% off',
    'Order no. A-4472 shipped 2026-03-05 to sam@example.com, total $980.10, 2 units, 5% off',
    'Order no. A-4473 shipped 03/04/2026 to lee@example.com, total $1,004.00, 1 unit, 7% off',
  ];
  const read = readUnstructured(notes[0]);
  assert.equal(read.fields.find((f) => f.field === 'email').value, 'pat@example.com');
  assert.equal(read.fields.find((f) => f.field === 'identifier').value, 'A-4471');
  for (const f of read.fields) assert.equal(read.text.slice(f.at, f.at + f.matched.length), f.matched, `${f.field} points at its own text`);

  // the two real ambiguities keep every reading instead of picking one
  const slashed = readUnstructured(notes[2]).fields.find((f) => f.field === 'slashDate');
  assert.equal(slashed.readings.length, 2);
  assert.deepEqual(slashed.readings.map((r) => r.value).sort(), ['2026-03-04', '2026-04-03']);
  assert.ok(slashed.confidence <= 0.45);
  assert.equal(numberReadings('1,234').length, 2, 'a thousands group or three decimals, and the text does not say');
  assert.equal(numberReadings('1.234,56')[0].value, 1234.56);

  // the schema is a proposal with questions, and extraction is refused until they are answered
  const proposal = proposeSchema(notes);
  assert.equal(proposal.confirmed, false);
  assert.ok(proposal.questions.some((q) => q.includes('"slashDate"') && q.includes('more than one reading')));
  assert.ok(proposal.questions.some((q) => q.includes('appears in 2 of 3')));
  assert.throws(() => toRows(notes, proposal), /no rows without a confirmed schema/);
  assert.throws(() => confirmSchema(proposal, { keep: ['slashDate'] }), /did not say which to take/);

  const schema = confirmSchema(proposal, { keep: ['email', 'money', 'quantity', 'slashDate'], answers: { slashDate: 'day first' }, by: 'the catalog check', at: '2026-12-24T00:00:00Z' });
  assert.equal(schema.confirmed, true);
  const rows = toRows(notes, schema);
  assert.equal(rows.rows.length, 3);
  assert.equal(rows.rows[2].slashDate, '2026-04-03', 'read the way the confirmation said');
  assert.ok(rows.rows[2]._notes.some((n) => n.includes('read as day first')));
  // and without a confirmed reading the value is withheld, not guessed
  const unanswered = { ...schema, fields: schema.fields.map((f) => (f.field === 'slashDate' ? { ...f, reading: null } : f)) };
  const withheld = toRows(notes, unanswered);
  assert.equal(withheld.rows[2].slashDate, null);
  assert.ok(withheld.rows[2]._notes.some((n) => n.includes('none was confirmed')));
  console.log(`     ${read.fields.length} fields found in one note, each pointing at its own text; ${proposal.questions.length} question(s) had to be answered before any row was produced; the slashed date kept both readings and was withheld until one was confirmed`);
});

// Work handed to another process over TCP: loopback by default, the token proved first, a size limit.
await check('distributed_worker_is_bound_authenticated_and_bounded', 'G-29', 'CG-016 V2-084 G-11 COM-024', async () => {
  const { serveWorkers, connectWorker, proofOf, newToken } = await import(pathToFileURL(path.join(ROOT, 'src/execute/worker_net.js')));
  const net = await import('node:net');
  await assert.rejects(() => serveWorkers({ run: async () => 1 }), /needs a shared token/);
  await assert.rejects(() => serveWorkers({ run: async () => 1, token: newToken(), exposeOn: '0.0.0.0' }), /refusing to listen on every interface/);

  const token = newToken();
  let ran = 0;
  // the work is a real engine call, so this is the distributed path end to end
  const worker = await serveWorkers({ token, maxLine: 8192, run: async (op, args) => { ran += 1; return runEngine(op, args); } });
  try {
    assert.equal(worker.host, '127.0.0.1', 'loopback unless told otherwise');
    assert.equal(worker.exposed, false);

    // the token is never sent: the client answers an HMAC over the server's nonce
    const raw = net.createConnection({ host: worker.host, port: worker.port });
    raw.on('error', () => {});
    const hello = await new Promise((resolve) => raw.once('data', (d) => resolve(JSON.parse(d.toString()))));
    assert.equal(hello.hello, 'sansqrit-worker');
    assert.notEqual(proofOf(token, hello.nonce), token);
    raw.destroy();

    await assert.rejects(() => connectWorker({ port: worker.port, token: newToken() }), /did not match the token/);
    assert.equal(ran, 0, 'nothing ran for a connection that could not prove the token');

    const client = await connectWorker({ port: worker.port, token });
    const bell = await client.work('sample', { circuit: BELL, shots: 256, seed: 3 });
    assert.equal(bell.ok, true);
    assert.equal(Object.values(bell.result.counts).reduce((a, b) => a + b, 0), 256, 'the engine answered through the worker');
    await assert.rejects(() => client.work('no_such_operation'), /unknown|no such|not found|Unknown/i);
    await assert.rejects(() => client.work('sample', { circuit: BELL, padding: 'x'.repeat(16000) }), /closed the connection|over 8192 bytes/);
    client.close();
    await new Promise((r) => setTimeout(r, 50));
    const stats = worker.stats();
    assert.equal(stats.accepted, 1);
    assert.ok(stats.refused >= 1 && stats.tooLarge >= 1);
    console.log(`     bound to ${worker.host}, ${stats.accepted} connection accepted and ${stats.refused} refused, ${stats.tooLarge} cut off at the size limit; the token never crossed the wire and no work ran for an unproved connection`);
  } finally { await worker.close(); }
});

// The traceability matrix: every claim names what verifies it, and says what it cannot show.
await check('traceability_matrix_links_every_claim_to_its_evidence', 'G-37', 'NEW-004 G-25 REV-031 COM-019', async () => {
  const { buildRtm, renderRtm, commandFor, readCsv, provenance } = await import(pathToFileURL(path.join(ROOT, 'scripts/rtm.mjs')));
  const rtm = buildRtm({ root: ROOT });
  assert.equal(rtm.rows.length, 1393, 'one row per catalog row, none dropped');
  assert.deepEqual(rtm.problems, [], rtm.problems.join('; '));

  // the rule the matrix enforces: a claim without evidence is a problem, in both directions
  for (const row of rtm.rows) {
    if (row.state === 'implemented' || row.state === 'partial') {
      assert.ok(row.verifiedBy.length > 0, `${row.id} is ${row.state} with nothing behind it`);
      assert.ok(row.reRunWith.every((c) => typeof c === 'string' && c.length > 10), `${row.id} has no command to re-run`);
    }
    if (row.state === 'not implemented') assert.equal(row.verifiedBy.length, 0, `${row.id} is open but names ${row.verifiedBy.join(', ')}`);
  }

  // every P0 either links to a passing verification or is named as open — nothing is left blank
  const p0 = rtm.rows.filter((r) => r.priority === 'P0');
  assert.ok(p0.length >= 80, `${p0.length} P0 rows`);
  const unaccounted = p0.filter((r) => !r.verifiedBy.length && !['not implemented', 'not code', 'needs external'].includes(r.state));
  assert.deepEqual(unaccounted, [], 'a P0 row with no evidence and no explanation');

  // the fields that cannot be filled here say so in those words, rather than being left empty
  const where = provenance(ROOT);
  for (const row of p0.slice(0, 5)) {
    assert.ok(row.commit.length > 0 && row.ciRun.length > 0 && row.reviewer.length > 0);
    assert.match(row.reviewer, /not recorded here/);
  }
  assert.equal(row0Commit(rtm), where.commit);

  // the commands it prints are the ones that really re-run the evidence
  assert.equal(commandFor('check:repository_hygiene'), 'SQV_ONLY=repository_hygiene node tests/catalog_checks.mjs');
  assert.match(commandFor('run_circuit', 'operation'), /^cargo test --release --offline run_circuit__/);
  const sample = rtm.rows.find((r) => r.verifiedBy.some((c) => c.startsWith('check:')));
  const name = sample.verifiedBy.find((c) => c.startsWith('check:')).slice(6);
  assert.ok(fs.readFileSync(path.join(ROOT, 'tests/catalog_checks.mjs'), 'utf8').includes(`'${name}'`), `the check named for ${sample.id} exists in the suite`);

  // and the document it writes says the same thing as the data behind it
  const text = renderRtm(rtm);
  assert.ok(text.includes('# Traceability matrix'));
  assert.ok(text.includes(p0[0].id) && text.includes(p0[0].requirement.slice(0, 20)));
  assert.match(text, /no row below has been reviewed by a second person/);
  assert.match(text, /only ever be `partial` here/);
  const onDisk = fs.readFileSync(path.join(ROOT, 'docs/RTM.md'), 'utf8');
  assert.ok(onDisk.includes('# Traceability matrix'), 'docs/RTM.md has been written');
  // the sheet it reads is the one the tests wrote, not a copy that drifted
  const sheet = readCsv(fs.readFileSync(path.join(ROOT, 'docs/COVERAGE.csv'), 'utf8'));
  assert.equal(sheet.length, rtm.rows.length);
  const counts = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/counts.json'), 'utf8'));
  assert.equal(counts.engineOperations, (await engineCatalog()).length, 'the counts in the documents match the engine that is actually built');
  const implemented = rtm.rows.filter((r) => r.state === 'implemented').length;
  console.log(`     ${rtm.rows.length} rows, ${p0.length} of them P0; ${implemented} implemented rows each name what verifies them and the command that re-runs it; commit, CI run and reviewer are each either filled or say "not recorded here"`);
});

function row0Commit(rtm) { return rtm.rows[0].commit; }

// The application libraries: each example carries its assumptions, a baseline computed
// in the same run, and what it cost.
await check('domain_libraries_carry_a_baseline_assumptions_and_a_cost', 'AR-290 AR-293 AR-294', 'AR-289 AR-291 IND-004', async () => {
  const D = await import(pathToFileURL(path.join(ROOT, 'src/core/domains.js')));
  const wellFormed = (r, where) => {
    assert.ok(r.example && r.reading && r.reading.length > 60, `${where}: says what it did`);
    assert.ok(Array.isArray(r.assumptions) && r.assumptions.length >= 3, `${where}: states its assumptions`);
    assert.ok(r.classical && r.classical.method, `${where}: names a baseline`);
    assert.ok(r.cost && Number.isFinite(r.cost.ms), `${where}: reports a cost`);
  };
  for (const [group, items] of Object.entries(D.DOMAINS)) for (const item of items) wellFormed(item.run({}), `${group}/${item.id}`);

  // materials: a 2-D lattice costs more than the chain, and the band structure matches the closed form
  const square = D.hubbardLattice({ rows: 2, cols: 2 });
  assert.equal(square.cost.qubits, 8);
  assert.ok(square.cost.terms > square.cost.chainComparison.terms, square.reading);
  for (const periodic of [true, false]) assert.ok(D.bandStructure({ sites: 8, periodic }).classical.agreement < 1e-12, 'the band structure matches its closed form');
  const bcs = D.bcsPairing({ levels: 6, g: 0.4, pairs: 3 });
  assert.ok(bcs.quantum.meanField.energy > bcs.classical.groundEnergy, 'mean field sits above exact');

  // physics: the free field converges to the closed form, and Gauss's law cuts the space
  const errors = [4, 6, 8].map((cutoff) => D.scalarField({ sites: 2, cutoff, lambda: 0 }).classical.agreement);
  for (let i = 1; i < errors.length; i++) assert.ok(errors[i] < errors[i - 1] / 10, `cutoff convergence: ${errors.join(', ')}`);
  const plaquette = D.z2Plaquette({});
  assert.ok(plaquette.classical.physicalStates < 16 && plaquette.classical.physicalStates > 0, plaquette.reading);

  // biology: the enumeration is exact and the relaxation is a genuine upper bound
  for (const sequence of ['HPHPPHHPHH', 'HHPHPPHH', 'HPHPHPH']) {
    const fold = D.hpFold({ sequence });
    assert.ok(fold.quantum.relaxationBound >= -fold.classical.optimum, `${sequence}: ${fold.reading}`);
  }
  const dock = D.dockingScore({});
  assert.equal(dock.quantum.exactQubo, dock.classical.optimum, dock.reading);
  console.log(`     ${square.reading.slice(0, 150)} / ${D.hpFold({ sequence: 'HPHPPHHPHH' }).reading.slice(0, 120)}`);
});

await check('control_sensing_and_experimental_examples_are_measured_against_their_baselines', 'AR-298 AR-301 AR-302', 'AR-299 AR-300 CG-012', async () => {
  const I = await import(pathToFileURL(path.join(ROOT, 'src/core/instruments.js')));

  // control: the optimised pulse is not worse than the analytic one, and the cap really binds
  const pulse = I.shapedPulse({ target: 'X', slices: 20, drift: 0.15, iterations: 200 });
  assert.ok(pulse.classical.withoutDrift > 0.999, 'the analytic pulse is right with no drift');
  assert.ok(pulse.quantum.fidelity >= pulse.classical.fidelity - 1e-9, pulse.reading);
  assert.ok(pulse.quantum.amplitudes.every((a) => Math.abs(a) <= 2 + 1e-9), 'the amplitude cap holds');
  assert.ok(I.shapedPulse({ target: 'X', slices: 10, drift: 0.3, maxAmplitude: 0.2, iterations: 100 }).quantum.slicesAtCap > 0, 'a tight cap binds');
  const dd = I.decouplingSweep({ pulses: [0, 1, 2, 4, 8], realisations: 300, seed: 3 });
  assert.ok(dd.quantum.best.coherence > dd.classical.coherence, dd.reading);

  // sensing: N^2 at zero dephasing, and behind at realistic dephasing
  const clean = I.ramseySensitivity({ qubits: [1, 2, 4, 6], dephasing: 0 });
  const top = clean.quantum.rows[clean.quantum.rows.length - 1];
  assert.ok(Math.abs(top.heisenberg - top.qubits ** 2) < 1e-9 && Math.abs(top.sql - top.qubits) < 1e-9, clean.reading);
  const noisy = I.ramseySensitivity({ qubits: [1, 2, 4, 6], dephasing: 0.3 });
  assert.ok(noisy.quantum.rows[noisy.quantum.rows.length - 1].advantage < 1, noisy.reading);
  let within = 0;
  for (let seed = 1; seed <= 20; seed++) { const run = I.phaseEstimationRun({ phase: 0.7, shots: 2000, seed }); if (run.quantum.error <= 3 * run.classical.bound) within++; }
  assert.ok(within >= 18, `${within} of 20 fringe readouts landed inside three times the Cramér–Rao bound`);

  // experimental: both fits recover what was injected, inside their own bars
  const rb = I.benchmarkDecay({ errorPerGate: 0.01, sequences: 40, shots: 500, seed: 2 });
  assert.ok(rb.quantum.fittedError > 0 && rb.quantum.sigmas < 4, rb.reading);
  const learned = I.hamiltonianLearning({ coupling: 1.37, detuning: 0.2, seed: 1 });
  assert.ok(learned.quantum.errorBar > 0 && learned.quantum.sigmas <= 3, learned.reading);
  console.log(`     ${noisy.reading.slice(0, 150)} / ${rb.reading.slice(0, 120)}`);
});

await check('gate_model_semantics_are_written_down_and_every_one_is_checked', 'AR-154', 'AR-152 AR-153 V2-022', async () => {
  const S = await import(pathToFileURL(path.join(ROOT, 'src/core/semantics.js')));
  const out = S.checkSemantics();
  assert.equal(out.failed, 0, out.rows.filter((r) => !r.ok).map((r) => `${r.id}: saw ${r.saw}`).join('; '));
  assert.equal(out.unchecked.length, 0, `conventions without an example: ${out.unchecked.join(', ')}`);
  assert.equal(out.passed, S.SEMANTICS.length, 'one passing example per convention');
  for (const row of out.rows) assert.ok(row.rule && row.why, `${row.id} carries its rule and why it matters`);

  // the two opposite orders both hold at once, which is the thing that bites people
  assert.match(out.rows.find((r) => r.id === 'basis-index').rule, /little-endian/);
  assert.match(out.rows.find((r) => r.id === 'pauli-labels').rule, /other way round|highest qubit first/);

  // truncation and resource limits are named, with what enforces each
  const rows = S.limits();
  assert.ok(rows.length >= 5);
  for (const row of rows) assert.match(row.enforcedBy, /^src\/core\//, `${row.limit} names the module that enforces it`);
  assert.equal(S.fits({ qubits: 3, ops: [{ gate: 'h', qubits: [0] }] }).reasons.length, 0);
  assert.ok(S.fits({ qubits: 30, ops: [] }).reasons.length >= 1);
  assert.ok(S.fits({ qubits: 2, ops: [{ gate: 'measure', qubits: [0], clbits: [0] }] }).reasons.some((r) => /non-unitary/.test(r)));

  // and the models this is not are listed as such
  assert.equal(S.MODELS.find((m) => m.id === 'measurement-based').implemented, false);
  assert.equal(S.MODELS.find((m) => m.id === 'annealing').implemented, 'partial');
  console.log(`     ${out.reading}`);
});

// The three advanced quantum-ML rows. Each is claimed as partial only: the catalog's
// acceptance asks for a held-out classical comparison, and while the comparisons below
// really are held out, nothing here has been checked against an outside implementation.
await check('quantum_natural_gradient_beats_plain_descent_at_a_stated_cost', '', 'GL-057 V2-101 QML-012 CMP-035', async () => {
  const Q = await import(pathToFileURL(path.join(ROOT, 'src/core/qng.js')));
  const { parameterNames, isingHamiltonian } = await import('../src/core/variational.js');
  const ansatz = {
    qubits: 2, clbits: 0,
    ops: [{ gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'ry', qubits: [1], params: ['b'] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'ry', qubits: [0], params: ['c'] }, { gate: 'ry', qubits: [1], params: ['d'] }],
  };
  const observable = isingHamiltonian(2, 1.0);
  const names = parameterNames(ansatz);

  // the metric is a metric: symmetric, no negative eigenvalue, and the step solves g x = grad
  const g = Q.metricExact(ansatz, names, [0.1, 0.2, 0.3, 0.4]);
  const health = Q.metricHealth(g);
  assert.ok(health.asymmetry < 1e-12 && health.smallestEigenvalue > -1e-9, JSON.stringify(health));

  // the derivative is the shift rule, not a finite difference, and the two agree
  const d = Q.stateDerivative(ansatz, names, [0.3, 0.4, 0.5, 0.6], 0);
  const eps = 1e-6;
  const up = [0.3 + eps, 0.4, 0.5, 0.6], down = [0.3 - eps, 0.4, 0.5, 0.6];
  const a = Q.stateAt(ansatz, names, up), b = Q.stateAt(ansatz, names, down);
  let worst = 0;
  for (let k = 0; k < d.length; k++) worst = Math.max(worst, Math.abs(d[k] - (a[k] - b[k]) / (2 * eps)));
  assert.ok(worst < 1e-6, `shift rule against a finite difference: ${worst}`);

  // against the classical baseline, and against plain descent from the same start
  const baseline = Q.classicalBaseline(observable, 2);
  assert.ok(Math.abs(baseline.eigenvalue + Math.sqrt(5)) < 1e-9, `the baseline is -sqrt(5), got ${baseline.eigenvalue}`);
  const out = Q.naturalDescent({ ansatz, observable, start: [0.1, 0.2, 0.3, 0.4], steps: 40, rate: 0.3 });
  assert.ok(Math.abs(out.natural.final - baseline.eigenvalue) < 1e-6, out.reading);
  assert.ok(out.iterationsToTarget.natural < out.iterationsToTarget.plain, out.reading);
  assert.ok(out.natural.evaluations > out.plain.evaluations, 'the metric costs evaluations, and the report says so');
  assert.ok(out.natural.worstResidual < 1e-9, 'every solve was checked');

  // the device-measurable metric costs less and still gets there
  const block = Q.naturalDescent({ ansatz, observable, start: [0.1, 0.2, 0.3, 0.4], steps: 40, rate: 0.3, metric: 'block' });
  assert.ok(block.natural.evaluations < out.natural.evaluations);
  assert.ok(Math.abs(block.natural.final - baseline.eigenvalue) < 1e-6);
  console.log(`     ${out.reading}`);
});

await check('neural_quantum_state_is_measured_against_exact_diagonalisation_on_held_out_samples', '', 'GL-059 V2-074 QML-012 ME-030', async () => {
  const N = await import(pathToFileURL(path.join(ROOT, 'src/core/nqs.js')));
  const { isingHamiltonian, heisenbergHamiltonian } = await import('../src/core/variational.js');
  const { expectation } = await import('../src/core/statevector.js');
  const H = isingHamiltonian(4, 1.0);

  // the local energy is the right quantity: averaged over |psi|^2 it is <psi|H|psi>
  const net = N.rbm({ visible: 4, hidden: 4, seed: 3, scale: 0.4 });
  const compiled = N.compileHamiltonian(H, 4);
  const amps = N.toStatevector(net);
  let viaLocal = 0;
  for (let basis = 0; basis < 16; basis++) viaLocal += amps[2 * basis] ** 2 * N.localEnergy(net, N.configOf(basis, 4), compiled);
  assert.ok(Math.abs(viaLocal - expectation(amps, 4, H)) < 1e-9, `${viaLocal} against ${expectation(amps, 4, H)}`);

  // trained, then judged on a sample it was not trained on
  const out = N.train({ hamiltonian: H, spins: 4, hidden: 8, steps: 80, rate: 0.08, sweeps: 150, seed: 5 });
  const verdict = N.compareWithExact(out, H);
  assert.ok(Math.abs(verdict.sigmas) < 4, verdict.reading);
  assert.ok(verdict.overlap > 0.99, verdict.reading);
  assert.ok(out.heldOut.stderr > 0, 'the estimate carries its error');
  assert.ok(out.parameters < 2 ** 12, 'and the parameter count is the point');

  // a state a real network cannot represent is refused rather than approximated
  assert.throws(() => N.localEnergy(net, Int8Array.from([1, -1, 1, 1]), N.compileHamiltonian({ IIIY: 1 }, 4)), /imaginary/);
  assert.ok(Number.isFinite(N.localEnergy(N.rbm({ visible: 3, hidden: 3, seed: 1 }), Int8Array.from([1, -1, 1]), N.compileHamiltonian(heisenbergHamiltonian(3), 3))));
  console.log(`     ${verdict.reading.slice(0, 180)}`);
});

await check('learned_cache_admission_is_judged_on_a_trace_it_never_saw', '', 'GL-062 ADD-008 API-025 CG-004', async () => {
  const A = await import(pathToFileURL(path.join(ROOT, 'src/core/cache_admission.js')));
  const { blockCache, compileWorkflow } = await import('../src/core/workflow_jit.js');
  const { isingHamiltonian } = await import('../src/core/variational.js');

  const trainTrace = A.makeTrace({ requests: 3000, hot: 6, families: 4, coldShare: 0.45, seed: 1 });
  const heldTrace = A.makeTrace({ requests: 3000, hot: 6, families: 4, coldShare: 0.45, seed: 77 });
  const learned = A.trainAdmission(trainTrace, { limit: 32, passes: 4 });
  assert.ok(learned.explain.some((f) => Math.abs(f.weight) > 0.5), 'something was learned');

  const verdict = A.evaluateHeldOut(learned.weights, heldTrace, { limit: 32 });
  assert.equal(verdict.winner, 'learned', verdict.reading);
  assert.ok(verdict.learned.hitRate > verdict.always.hitRate, verdict.reading);
  assert.ok(verdict.learned.rebuildMs < verdict.always.rebuildMs && verdict.learned.rebuildMs < verdict.never.rebuildMs, verdict.reading);

  // and on a workload with no reuse it says so instead of claiming a win
  const flat = A.evaluateHeldOut(learned.weights, A.makeTrace({ requests: 1500, hot: 1, families: 2, coldShare: 1, seed: 9 }), { limit: 32 });
  assert.equal(flat.learned.hits, 0);
  assert.match(flat.reading, /no reuse|cannot help/);

  // the policy drops into the real cache without changing any answer
  const ansatz = { qubits: 2, clbits: 0, ops: [{ gate: 'ry', qubits: [0], params: ['a'] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'ry', qubits: [1], params: ['b'] }] };
  const wrapped = A.admissionCache(blockCache({ limit: 64 }), { weights: learned.weights });
  const withPolicy = compileWorkflow({ ansatz, observable: isingHamiltonian(2, 1), cache: wrapped }).energy([0.3, 0.4]);
  const without = compileWorkflow({ ansatz, observable: isingHamiltonian(2, 1), cache: blockCache({ limit: 64 }) }).energy([0.3, 0.4]);
  assert.ok(Math.abs(withPolicy - without) < 1e-12, `${withPolicy} against ${without}`);
  assert.ok(wrapped.stats.letIn + wrapped.stats.keptOut > 0, 'the policy was consulted');
  console.log(`     ${verdict.reading}`);
});

// ZX-style simplification of the phase-gadget fragment, checked against the original.
await check('zx_phase_gadget_simplification_is_checked_and_keeps_the_rest', 'CMP-074', 'CMP-035 CMP-036 V2-101', async () => {
  const Z = await import(pathToFileURL(path.join(ROOT, 'src/core/zx.js')));
  const { rng } = await import('../src/core/linalg.js');

  // gadgets on one parity fuse; a pair that cancels disappears
  const c = {
    qubits: 3,
    ops: [
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.3] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.4] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 't', qubits: [2] }, { gate: 'tdg', qubits: [2] },
    ],
  };
  const out = Z.simplify(c);
  assert.equal(out.verification.checked, true, 'the result is checked, not asserted');
  assert.equal(out.verification.equal, true, out.reading);
  assert.equal(out.after, 3, out.reading);
  assert.equal(out.fused, 2);
  assert.equal(out.cancelled, 1);

  // a Hadamard is retained where it stands, and named as the reason the block ended
  const walled = Z.simplify({ qubits: 2, ops: [{ gate: 't', qubits: [0] }, { gate: 't', qubits: [0] }, { gate: 'h', qubits: [0] }, { gate: 's', qubits: [0] }, { gate: 's', qubits: [0] }, { gate: 'z', qubits: [0] }] });
  assert.equal(walled.verification.equal, true);
  assert.equal(walled.retained.length, 1);
  assert.equal(walled.retained[0].gate, 'h');
  assert.match(walled.retained[0].why, /general ZX extraction, which this module does not do/);

  // random fragments: the check runs every time and passes every time
  const random = rng(11);
  for (let trial = 0; trial < 6; trial++) {
    const ops = [];
    for (let i = 0; i < 20; i++) {
      const a = Math.floor(random() * 4); let b = Math.floor(random() * 4);
      if (b === a) b = (a + 1) % 4;
      const pick = random();
      if (pick < 0.4) ops.push({ gate: 'cx', qubits: [a, b] });
      else if (pick < 0.5) ops.push({ gate: 'cz', qubits: [a, b] });
      else if (pick < 0.6) ops.push({ gate: 'x', qubits: [a] });
      else if (pick < 0.8) ops.push({ gate: 't', qubits: [a] });
      else ops.push({ gate: 'rz', qubits: [a], params: [random() * 2 - 1] });
    }
    const r = Z.simplify({ qubits: 4, ops });
    assert.equal(r.verification.equal, true, `trial ${trial}: ${r.reading}`);
  }

  // a block with nothing to gain comes back byte for byte
  const flat = Z.simplify({ qubits: 4, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 't', qubits: [3] }] });
  assert.deepEqual(flat.circuit.ops.map((o) => o.gate), ['cx', 'cx', 'cx', 't']);
  assert.match(flat.report[0].why, /no smaller/);
  console.log(`     ${out.reading}`);
});

// The optimal routing for a small instance, with a certificate, and routing by moving qubits.
await check('exact_small_mapper_certifies_optimum_and_moves_are_architecture_specific', 'CMP-055 CMP-056', 'CMP-049 CMP-051 AR-118', async () => {
  const M = await import(pathToFileURL(path.join(ROOT, 'src/core/mapping_exact.js')));
  const R = await import(pathToFileURL(path.join(ROOT, 'src/core/move_routing.js')));
  const { transpile } = await import('../src/core/transpiler.js');
  const { getDevice, distanceMatrix } = await import('../src/core/devices.js');
  const line = getDevice('line-5');

  // the optimum, over placements as well as swaps, with the search that proves it
  const star = { qubits: 5, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [0, 2] }, { gate: 'cx', qubits: [0, 3] }, { gate: 'cx', qubits: [0, 4] }] };
  const exact = M.mapExact(star, line);
  assert.equal(exact.certificate, 'optimal');
  assert.equal(exact.swapCount, 2, exact.reading);
  const dist = distanceMatrix(line);
  for (const op of exact.circuit.ops) if (op.qubits.length === 2) assert.equal(dist[op.qubits[0]][op.qubits[1]], 1, 'every gate ends on a coupler');

  // the heuristic router is measured against it
  const heuristic = transpile(star, { target: line, seed: 1, level: 2 });
  const used = Math.round((heuristic.metrics.after.twoQubit - heuristic.metrics.before.twoQubit) / 3);
  const comparison = M.compareWithHeuristic(exact, used);
  assert.equal(comparison.comparable, true);
  assert.ok(comparison.excess >= 0, 'nothing can beat a proved optimum');

  // bounds are refusals, not slow heuristics; a fixed layout is answered for that layout
  assert.equal(M.mapExact({ qubits: 9, ops: [{ gate: 'cx', qubits: [0, 8] }] }, getDevice('grid-9')).certificate, 'too-big');
  assert.equal(M.mapExact(star, line, { initialLayout: [0, 1, 2, 3, 4] }).certificate, 'optimal-for-layout');

  // moves: ions shuttle, atoms move, and each plan is checked against its own model
  const ion = R.planMoves({ qubits: 4, ops: [{ gate: 'rxx', qubits: [0, 3], params: [0.5] }, { gate: 'rxx', qubits: [1, 2], params: [0.5] }] }, { device: 'ion-11' });
  assert.ok(ion.moves.every((m) => m.kind === 'shuttle'));
  assert.deepEqual(R.validateMoves(ion), []);
  const atoms = R.planMoves({ qubits: 4, ops: [{ gate: 'cz', qubits: [0, 3] }, { gate: 'cz', qubits: [1, 2] }] }, { device: 'atom-grid-100' });
  assert.ok(atoms.moves.every((m) => m.kind === 'atom-move'));
  assert.deepEqual(R.validateMoves(atoms), []);

  // and an architecture with no move model is refused by name
  assert.throws(() => R.planMoves({ qubits: 2, ops: [{ gate: 'cx', qubits: [0, 1] }] }, { device: 'line-5' }), /fixed couplers/);
  assert.throws(() => R.planMoves({ qubits: 2, ops: [{ gate: 'cx', qubits: [0, 1] }] }, { device: 'ideal-32' }), /fully connected/);
  assert.ok(R.validateMoves({ profile: { id: 'tweezer-grid' }, moves: [{ kind: 'atom-move', from: { row: 0, col: 0 }, to: { row: 99, col: 0 }, sites: 99, ns: 1 }] }).length > 0, 'an illegal move is caught');
  console.log(`     ${exact.reading} ${comparison.reading} ${ion.reading.slice(0, 80)}`);
});

// QPY: read as far as it can be read without Qiskit, and refused where it cannot.
// CMP-114 is claimed as partial on purpose — nothing here has met a file Qiskit wrote.
await check('qpy_headers_are_read_and_version_errors_surfaced', '', 'CMP-114 CMP-108 V2-022', async () => {
  const Q = await import(pathToFileURL(path.join(ROOT, 'src/core/qpy.js')));
  const bytes = Q.qpyHeaderBytes({ version: 13, writtenBy: [1, 2, 4], programs: [{ name: 'ansatz', qubits: 27, clbits: 27, instructions: 412, registers: 2, phase: 0.25, metadata: { note: 'test' } }] });
  const read = Q.readQpy(bytes);
  assert.equal(read.version, 13);
  assert.equal(read.writtenBy, '1.2.4');
  assert.equal(read.programs[0].qubits, 27);
  assert.equal(read.programs[0].instructions, 412);
  assert.equal(read.bodyRead, false, 'and it does not pretend to have decoded the instructions');
  assert.match(read.provenance, /never been checked against a file Qiskit itself wrote/);

  // version errors by number, a non-QPY file named as such, a truncated file as truncated
  assert.throws(() => Q.readQpy(Q.qpyHeaderBytes({ version: Q.KNOWN.max + 1 })), (e) => e.tooNew && /QASM 3/.test(e.message));
  assert.throws(() => Q.readQpy(new TextEncoder().encode('OPENQASM 3.0;')), /not a QPY file/);
  assert.throws(() => Q.readQpy(bytes.subarray(0, 12)), (e) => e.truncated === true);

  // writing is refused rather than guessed
  assert.throws(() => Q.dumpQpy(), (e) => e.refused && e.instead === 'qasm3');

  // and the composer says so when someone opens one
  const composer = fs.readFileSync(path.join(ROOT, 'public/app/pages/composer.js'), 'utf8');
  assert.match(composer, /describeQpy/, 'the composer reads a dropped .qpy rather than failing on it');
  console.log(`     ${read.reading} Writing is refused on purpose, and this row stays partial because no file from Qiskit has been read here.`);
});

// The GPU path: the decision logic is tested here, the GPU run itself is a recorded measurement.
await check('gpu_evaluation_has_parity_measured_transfer_and_a_stated_fallback', 'ME-034', 'V2-074 CMP-097 ADD-008', async () => {
  const P = await import(pathToFileURL(path.join(ROOT, 'src/core/gpu_plan.js')));
  const { resolveOp } = await import('../src/core/gates.js');
  const BIG = { maxStorageBufferBindingSize: 2 ** 31 - 4, maxBufferSize: 2 ** 31 - 4, maxComputeWorkgroupsPerDimension: 65535 };
  const SMALL = { maxStorageBufferBindingSize: 128 * 1024 * 1024, maxBufferSize: 128 * 1024 * 1024, maxComputeWorkgroupsPerDimension: 65535 };

  // the plan states the transfer bill before anything runs
  const plan = P.planGpuRun({ qubits: 20, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }], limits: BIG, resolve: resolveOp });
  assert.equal(plan.backend, 'gpu');
  assert.equal(plan.readbackBytes, 2 ** 20 * 8);
  assert.equal(plan.uploadBytes, P.SHADER_LIMITS.bytesPerAmplitude + 2 * P.SHADER_LIMITS.uniformBytes);
  assert.match(plan.precision, /single/);

  // the resource-limit fallback: the CPU, with the limit that decided it, never a smaller state
  const over = P.planGpuRun({ qubits: 26, ops: [{ gate: 'h', qubits: [0] }], limits: SMALL, resolve: resolveOp });
  assert.equal(over.backend, 'cpu');
  assert.match(over.why, /at most 24 qubits/);
  assert.match(over.why, /rather than truncating the state/);
  const wide = P.planGpuRun({ qubits: 10, ops: [{ gate: 'unitary', qubits: [0, 1, 2], matrix: Array.from({ length: 128 }, (_, i) => (i % 9 === 0 ? 1 : 0)) }], limits: BIG, resolve: resolveOp });
  assert.equal(wide.backend, 'cpu');
  assert.match(wide.why, /more than 2 target qubits/);
  assert.equal(P.planGpuRun({ qubits: 8, ops: [], limits: {}, available: false }).backend, 'cpu');
  assert.equal(P.planGpuRun({ qubits: 10, ops: [{ gate: 'ccx', qubits: [0, 1, 2] }], limits: BIG, resolve: resolveOp }).backend, 'gpu', 'controls are not targets');

  // the GPU cannot be driven from Node, so the row rests on a recorded in-browser run
  const rec = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/GPU_MEASUREMENTS.json'), 'utf8'));
  assert.ok(rec.adapter && rec.measuredAt && rec.measuredIn, 'the record says which machine and when');
  assert.ok(rec.runs.length >= 3 && rec.fallbacks.length >= 3);
  for (const run of rec.runs) {
    assert.ok(P.parityVerdict(run.maxError, { tolerance: rec.parityTolerance }).agree, `${run.qubits} qubits matched the CPU to ${run.maxError}`);
    assert.ok(run.transfer.uploadBytes > 0 && run.transfer.readbackBytes > 0 && run.cpuMs > 0);
  }
  assert.ok(rec.runs.some((r) => r.gpuMs > r.cpuMs), 'and it records the sizes where the GPU lost');

  // the page that runs it, and the shader it runs
  const page = fs.readFileSync(path.join(ROOT, 'public/app/pages/matrixlab.js'), 'utf8');
  assert.match(page, /Compare GPU and CPU/);
  assert.match(page, /Part of the GPU path/, 'the page shows the transfer breakdown, not just a total');
  const shader = fs.readFileSync(path.join(ROOT, 'public/app/webgpu.js'), 'utf8');
  assert.match(shader, /planGpuRun/, 'the browser path uses the same decision logic this check tests');
  assert.match(shader, /onSubmittedWorkDone/, 'and waits for the GPU before calling the compute time measured');
  console.log(`     Recorded on ${rec.adapter} (${rec.measuredAt}): ${rec.runs.map((r) => `${r.qubits}q ${r.gpuMs} ms GPU vs ${r.cpuMs} ms CPU`).join('; ')}; worst parity ${Math.max(...rec.runs.map((r) => r.maxError)).toExponential(1)}.`);
});

// A whole variational workflow compiled once and then run warm, with a matrix-block cache.
await check('whole_workflow_jit_matches_eager_and_reports_cold_and_warm', 'ADD-008 API-025', 'ME-030 V2-101 CMP-035', async () => {
  const J = await import(pathToFileURL(path.join(ROOT, 'src/core/workflow_jit.js')));
  const { h2Hamiltonian, exactGroundState, estimator } = await import('../src/core/variational.js');
  const ansatz = {
    qubits: 2,
    ops: [
      { gate: 'x', qubits: [0] }, { gate: 'h', qubits: [0] }, { gate: 'rx', qubits: [1], params: ['pi/2'] },
      { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: ['theta[0]'] }, { gate: 'cx', qubits: [0, 1] },
      { gate: 'h', qubits: [0] }, { gate: 'rx', qubits: [1], params: ['-pi/2'] },
    ],
  };
  const ham = h2Hamiltonian(0.735);

  // 1. the compiled plan is the same arithmetic, to the last bit
  const out = J.compareEager({ ansatz, observable: ham, evaluations: 200 });
  assert.equal(out.agree, true, out.reading);
  assert.equal(out.worstDifference, 0, 'identical energies, not merely close ones');
  assert.ok(out.coldMs > 0 && out.warmPerCallMs > 0 && out.eagerPerCallMs > 0, 'cold and warm are both measured');

  // 2. the matrix-block lookup: a repeated angle is a hit, and a hit is not an approximation
  const cache = J.blockCache({ limit: 8 });
  const plan = J.compileWorkflow({ ansatz, observable: ham, cache });
  for (let i = 0; i < 40; i++) plan.energy([0.25]);
  assert.equal(cache.stats.misses, 1);
  assert.equal(cache.stats.hits, 39);
  assert.equal(plan.energy([0.25]), estimator(ansatz, ham, { 'theta[0]': 0.25 }).value, 'a cached block gives the eager answer');

  // 3. and the compiled loop still finds the right answer
  const opt = J.optimizeCompiled({ ansatz, observable: ham, initial: [0.1], maxIterations: 500 });
  const exact = exactGroundState(ham);
  assert.ok(Math.abs(opt.energy - exact.energy) < 1e-6, `the compiled optimiser reached ${opt.energy} against the exact ${exact.energy}`);
  assert.throws(() => J.compileWorkflow({ ansatz: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }] }, observable: ham }), /no parameters/);
  console.log(`     ${out.reading}`);
});

// Sparse-structure-aware rewriting, and running a circuit without ever forming the dense vector.
await check('sparse_structure_rewrite_and_compressed_domain_execution', 'CMP-073 API-029', 'CG-004 CG-005 CMP-035 V2-074', async () => {
  const S = await import(pathToFileURL(path.join(ROOT, 'src/core/sparse_rewrite.js')));

  // structure is read off the matrix: a controlled permutation is a permutation
  assert.equal(S.classifyOp({ gate: 'cx', qubits: [0, 1] }).structure, 'permutation');
  assert.equal(S.classifyOp({ gate: 'cz', qubits: [0, 1] }).structure, 'diagonal');
  assert.equal(S.classifyOp({ gate: 'h', qubits: [0] }).structure, 'spreading');
  assert.equal(S.classifyOp({ gate: 'ry', qubits: [0], params: [0] }).structure, 'diagonal', 'a rotation by zero spreads nothing');

  // a structured workload: the rewrite keeps the state and keeps the support at one amplitude
  const structured = { qubits: 10, ops: [] };
  for (let q = 0; q < 10; q++) {
    structured.ops.push({ gate: 'h', qubits: [q] }, { gate: 'h', qubits: [q] }, { gate: 'rz', qubits: [q], params: [0.2 * q] });
  }
  for (let q = 0; q + 1 < 10; q++) structured.ops.push({ gate: 'cz', qubits: [q, q + 1] });
  const cmp = S.compareRewrite(structured);
  assert.equal(cmp.equivalent, true, `the rewrite changed the state by ${cmp.worstDifference.toExponential(2)}`);
  assert.ok(cmp.after.ops < cmp.before.ops, 'and it did remove operations');
  assert.equal(cmp.after.peakActive, 1, 'nothing ever spread');
  assert.ok(cmp.before.peakActive > cmp.after.peakActive, `peak active amplitudes ${cmp.before.peakActive} → ${cmp.after.peakActive}`);

  // and it says so plainly when there is nothing to gain
  const ghz = { qubits: 10, ops: [{ gate: 'h', qubits: [0] }, ...Array.from({ length: 9 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] }))] };
  assert.match(S.rewriteForSparsity(ghz).reading, /Nothing to fuse/);

  // compressed-domain execution: sparse is exact, and the MPS reports what a bond limit cost
  const sparse = S.runCompressed(ghz, { representation: 'sparse' });
  assert.equal(sparse.comparison.exact, true, sparse.comparison.reason);
  assert.equal(sparse.peakActive, 2);
  assert.ok(sparse.saving > 0.9, 'and it used a fraction of the dense memory');
  const hard = { qubits: 8, ops: [] };
  for (let layer = 0; layer < 3; layer++) {
    for (let q = 0; q < 8; q++) hard.ops.push({ gate: 'ry', qubits: [q], params: [0.7 + 0.11 * q + 0.3 * layer] });
    for (let q = 0; q + 1 < 8; q++) hard.ops.push({ gate: 'cx', qubits: [q, q + 1] });
  }
  const squeezed = S.runCompressed(hard, { representation: 'mps', maxBond: 2 });
  assert.ok(squeezed.truncations > 0 && squeezed.truncationError > 0, 'the discarded weight is reported');
  assert.equal(squeezed.comparison.exact, false, 'and the drift from the dense state is measured, not assumed away');
  const roomy = S.runCompressed(hard, { representation: 'mps', maxBond: 64, cutoff: 0 });
  assert.equal(roomy.truncations, 0);
  assert.equal(roomy.comparison.exact, true, roomy.comparison.reason);
  console.log(`     ${cmp.reading} ${squeezed.reading}`);
});

// Ansätze built straight into a machine's gates, against the generic circuit compiled the long way.
await check('ansatz_specific_synthesis_against_an_unoptimised_reference', 'CMP-083', 'GL-040 CMP-035 V2-133 QML-012', async () => {
  const A = await import(pathToFileURL(path.join(ROOT, 'src/core/ansatz_synthesis.js')));
  const { PROPERTIES } = await import(pathToFileURL(path.join(ROOT, 'src/core/compile_stack.js')));
  const { transpile } = await import('../src/core/transpiler.js');
  const { h2Hamiltonian, estimator, exactGroundState } = await import('../src/core/variational.js');
  const target = A.targetFor('line-5');

  // 1. the hardware-efficient ansatz: already in the basis, already on the edges
  const qubits = 3, layers = 2;
  const angles = Array.from({ length: qubits * 2 * layers + qubits }, (_, i) => 0.3 + 0.17 * i);
  const built = A.hardwareEfficient({ target, qubits, layers, angles });
  assert.equal(PROPERTIES['basis-translated'](built.circuit, { target }), true, 'every gate is one this machine has');
  assert.equal(PROPERTIES['routed'](built.circuit, { target }), true, 'every entangler is on an edge it has');
  assert.deepEqual(built.pairs, [[0, 1], [1, 2]], 'and the layers alternate, so a layer is two gate-times deep');

  // the generic one, compiled the long way round
  const generic = { qubits: target.qubits, ops: [] };
  let index = 0;
  for (let layer = 0; layer < layers; layer++) {
    for (let q = 0; q < qubits; q++) { generic.ops.push({ gate: 'ry', qubits: [q], params: [angles[index++]] }); generic.ops.push({ gate: 'rz', qubits: [q], params: [angles[index++]] }); }
    for (const [a, b] of [[0, 1], [1, 2]]) generic.ops.push({ gate: 'cx', qubits: [a, b] });
  }
  for (let q = 0; q < qubits; q++) generic.ops.push({ gate: 'ry', qubits: [q], params: [angles[index++]] });
  const compiled = transpile(generic, { target, seed: 1, level: 1 });

  // the engine runs both and the states are compared up to one global phase
  const stateOn = async (circuit) => (await runEngine('statevector', { circuit, top: 1 })).amplitudes;
  const same = await A.compareWithReference({ specialised: built.circuit, reference: compiled.circuit, qubits: target.qubits, run: stateOn });
  assert.equal(same.same, true, same.reading);

  // 2. the chemistry one: exp(-i θ/2 YX) from the Hartree–Fock state reaches the published energy
  const hamiltonian = h2Hamiltonian(0.735);
  const exact = exactGroundState(hamiltonian);
  const energyAt = (theta) => estimator({ qubits: 2, ops: A.h2Singles({ target, angle: theta }).circuit.ops }, hamiltonian, {}).value;
  let low = 0, high = Math.PI / 2;
  for (let round = 0; round < 120; round++) { const a = low + (high - low) / 3, b = high - (high - low) / 3; if (energyAt(a) < energyAt(b)) high = b; else low = a; }
  const reached = energyAt((low + high) / 2);
  assert.ok(Math.abs(reached - exact.energy) < 1e-9, `the exact ground energy is ${exact.energy} and this ansatz reached ${reached}`);

  // 3. it refuses rather than quietly routing something the machine cannot do
  assert.throws(() => A.uccExcitation({ target, pauli: 'XY', qubits: [0, 3] }), /is not a path on/);
  assert.throws(() => A.hardwareEfficient({ target, qubits: 4, pattern: 'ring' }), /a ring needs an edge between 0 and 3/);
  console.log(`     ${same.reading} H₂ at 0.735 Å reached ${reached.toFixed(9)} Ha against the exact ${exact.energy.toFixed(9)} Ha, from a ${A.h2Singles({ target, angle: 0.2 }).cnots / 2}-CNOT ladder laid along edges the device has`);
});

// Any unitary written out by recursion, and checked against the engine rather than against itself.
await check('recursive_unitary_construction_is_exact', 'CG-009', 'CMP-035 CMP-083 CG-033 ADD-019', async () => {
  const { synthesizeUnitary, estimateCost, sqrtUnitary2, unitarity, toRows } = await import(pathToFileURL(path.join(ROOT, 'src/core/synthesis_recursive.js')));
  const { transpile, decomposeUnitary } = await import('../src/core/transpiler.js');

  const d = 8;
  const qft = [];
  for (let row = 0; row < d; row++) for (let col = 0; col < d; col++) { const a = 2 * Math.PI * row * col / d; qft.push(Math.cos(a) / Math.sqrt(d), Math.sin(a) / Math.sqrt(d)); }
  assert.ok(unitarity(toRows(qft, d)) < 1e-12);

  const built = synthesizeUnitary(qft, [0, 1, 2]);
  assert.ok(built.recursionDepth >= 2, 'the recursion really went down two levels of control');
  assert.ok(built.twoLevel <= (d * (d - 1)) / 2);

  // the engine is the judge: run the synthesised circuit on each basis state and compare columns
  let worst = 0;
  for (let col = 0; col < d; col++) {
    const prep = [];
    for (let bit = 0; bit < 3; bit++) if ((col >> bit) & 1) prep.push({ gate: 'x', qubits: [bit] });
    const state = await runEngine('statevector', { circuit: { qubits: 3, ops: [...prep, ...built.ops] }, top: d });
    const spin = { re: Math.cos(built.phase), im: Math.sin(built.phase) };
    for (let row = 0; row < d; row++) {
      const got = { re: state.amplitudes[2 * row], im: state.amplitudes[2 * row + 1] };
      const spun = { re: got.re * spin.re - got.im * spin.im, im: got.re * spin.im + got.im * spin.re };
      worst = Math.max(worst, Math.hypot(spun.re - qft[2 * (row * d + col)], spun.im - qft[2 * (row * d + col) + 1]));
    }
  }
  assert.ok(worst < 1e-9, `the engine agrees with the matrix column by column (worst ${worst.toExponential(2)})`);

  // and the transpiler no longer refuses a three-qubit matrix: it compiles one onto a real device
  const compiled = transpile({ qubits: 3, ops: [{ gate: 'unitary', qubits: [0, 1, 2], matrix: qft }] }, { target: 'line-20', seed: 5 });
  assert.equal(compiled.verification.equal, true, 'the compiled circuit is the same unitary');
  assert.ok(compiled.circuit.ops.every((o) => (o.qubits || []).length <= 2), 'and nothing wider than two qubits is left');
  // a matrix that is not unitary, and a cost that is stated honestly
  const bent = qft.slice(); bent[0] += 0.3;
  assert.throws(() => synthesizeUnitary(bent, [0, 1, 2]), /is not unitary/);
  assert.match(estimateCost(7).reading, /write the operator as structure instead/);
  const root = sqrtUnitary2([[{ re: 0, im: 0 }, { re: 1, im: 0 }], [{ re: 1, im: 0 }, { re: 0, im: 0 }]]);
  assert.ok(Math.abs(root[0][0].re - 0.5) < 1e-12 && Math.abs(root[0][0].im - 0.5) < 1e-12, 'the square root of X is the usual one');
  console.log(`     an 8×8 QFT matrix as ${built.ops.length} ops from ${built.twoLevel} two-level factors, agreeing with the engine to ${worst.toExponential(1)}; the transpiler compiled it onto line-20 in ${compiled.circuit.ops.length} ops with equivalence checked`);
});

// Schrödinger–Feynman: split the register, sum over the paths through the gates that cross.
await check('schrodinger_feynman_split_matches_the_full_state', 'CG-010', 'CG-011 CMP-073 ME-034 V2-074 V2-083', async () => {
  const { cutSimulate } = await import('../src/core/cutting.js');
  const circuit = { qubits: 6, ops: [
    ...[0, 1, 2, 3, 4, 5].map((q) => ({ gate: 'h', qubits: [q] })),
    { gate: 'cx', qubits: [0, 1] }, { gate: 'cz', qubits: [2, 3] },
    { gate: 'cz', qubits: [2, 4] },                                   // crosses the cut
    { gate: 'rz', qubits: [4], params: [0.7] },
    { gate: 'cx', qubits: [4, 5] },
    { gate: 'cz', qubits: [1, 5] },                                   // crosses the cut
    { gate: 't', qubits: [3] },
  ] };
  const bitstrings = ['000000', '101010', '111111', '010101', '001100'];
  const cut = cutSimulate(circuit, { split: 3, bitstrings });
  const whole = await runEngine('statevector', { circuit, top: 64 });

  // the cut names a state the way the rest of the project does: leftmost character is the highest
  // qubit, so the string reads straight as a binary index
  const indexOf = (bits) => parseInt(bits, 2);
  const probabilityOf = (bits) => {
    const index = indexOf(bits);
    const re = whole.amplitudes[2 * index], im = whole.amplitudes[2 * index + 1];
    return re * re + im * im;
  };
  let worst = 0, worstAmplitude = 0;
  assert.equal(cut.amplitudes.length, bitstrings.length);
  for (const row of cut.amplitudes) {
    const index = indexOf(row.bitstring);
    worst = Math.max(worst, Math.abs(row.p - probabilityOf(row.bitstring)));
    worstAmplitude = Math.max(worstAmplitude, Math.hypot(row.re - whole.amplitudes[2 * index], row.im - whole.amplitudes[2 * index + 1]));
  }
  assert.ok(worst < 1e-9, `the split probabilities match the whole state vector (worst ${worst.toExponential(2)})`);
  assert.ok(worstAmplitude < 1e-9, `and so do the amplitudes, phase included (worst ${worstAmplitude.toExponential(2)})`);
  assert.equal(cut.fragments.length, 2);
  assert.deepEqual(cut.fragments, [3, 3]);
  assert.equal(cut.crossingGates, 3);
  assert.ok(cut.paths > 1, 'and it really did sum over more than one path');
  assert.equal(cut.complete, false, 'five bitstrings out of sixty-four is not the whole state, and it says so');
  assert.match(cut.method, /exact/);
  console.log(`     a 6-qubit circuit cut into halves of ${cut.fragments.join(' and ')}, ${cut.paths} paths through ${cut.crossingGates} crossing gates, amplitudes matching the engine's full state to ${worstAmplitude.toExponential(1)} — ${cut.cost.pathAmplitudes} path amplitudes against ${cut.cost.denseAmplitudes} dense ones, which is the trade this method makes`);
});

// Named IR stages, a pass manager that checks its own assumptions, and exports that own up.
await check('compiler_stack_records_conditions_seeds_and_losses', 'G-32', 'CMP-001 CMP-002 CMP-010 CMP-147 G-16', async () => {
  const { compile, buildDag, exportArtifact, STAGES, passList } = await import(pathToFileURL(path.join(ROOT, 'src/core/compile_stack.js')));
  const circuit = { qubits: 4, clbits: 1, ops: [
    { gate: 'h', qubits: [0] }, { gate: 'ccx', qubits: [0, 1, 3] }, { gate: 'cx', qubits: [0, 3] },
    { gate: 't', qubits: [2] }, { gate: 'barrier', qubits: [0, 1, 2, 3] }, { gate: 'measure', qubits: [0], clbits: [0] },
  ] };
  assert.deepEqual(STAGES, ['CircuitIR', 'DAG', 'MappedIR', 'ScheduledIR', 'TargetArtifact']);

  const artifact = compile(circuit, { target: 'line-5', seed: 7 });
  assert.equal(artifact.stage, 'TargetArtifact');
  assert.equal(artifact.verified, true, artifact.verificationNote);
  assert.deepEqual([...new Set(artifact.passes.map((p) => p.stage))], ['CircuitIR', 'DAG', 'MappedIR', 'ScheduledIR']);
  assert.equal(artifact.schedule.start.length, artifact.circuit.ops.length, 'every operation has a start time from the machine\u2019s own durations');

  // preconditions refuse, and what a pass breaks is taken away again
  assert.throws(() => compile(circuit, { target: 'line-5', passes: ['route'] }), /route needs layout-chosen and basis-translated to hold first/);
  const routing = artifact.passes.find((p) => p.pass === 'route');
  assert.deepEqual(routing.invalidated, ['basis-translated']);
  assert.equal(routing.seed, 7);
  assert.equal(artifact.passes.find((p) => p.pass === 'translate-to-basis').seed, null, 'and a pass without randomness records no seed');
  assert.throws(
    () => compile(circuit, { target: 'line-5', passes: ['inline-custom-gates', 'decompose-multi-controlled', 'translate-to-basis', 'choose-layout', 'route', 'schedule'] }),
    /schedule needs basis-translated to hold first/,
    'scheduling a circuit routing took out of the basis is refused, not shipped',
  );

  // the same program as a graph, and the engine agrees the compiled circuit still answers the same
  const dag = buildDag(artifact.circuit);
  assert.equal(dag.nodes.length, artifact.circuit.ops.length);
  const bell = { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };
  const compiled = compile(bell, { target: 'line-5', seed: 3 });
  const before = await runEngine('statevector', { circuit: bell, top: 4 });
  const after = await runEngine('statevector', { circuit: { qubits: compiled.circuit.qubits, ops: compiled.circuit.ops.filter((o) => !['barrier', 'measure', 'delay'].includes(o.gate)) }, top: 4 });
  const biggest = (s) => s.top.slice().sort((a, b) => (b.probability ?? b.p) - (a.probability ?? a.p))[0];
  assert.ok(Math.abs((biggest(before).probability ?? biggest(before).p) - 0.5) < 1e-9);
  assert.ok(Math.abs(((biggest(after).probability ?? biggest(after).p)) - 0.5) < 1e-6, 'the compiled Bell pair is still a Bell pair on the engine');

  // exports own up to what they drop
  const json = await exportArtifact(artifact, 'json');
  assert.equal(json.complete, true);
  const qasm2 = await exportArtifact(artifact, 'qasm2');
  assert.equal(qasm2.complete, false);
  assert.ok(qasm2.lost.some((l) => /the layout/.test(l)) && qasm2.lost.some((l) => /the schedule/.test(l)));
  const cirq = await exportArtifact(artifact, 'cirq');
  assert.ok(cirq.lost.some((l) => /barrier/.test(l)));
  await assert.rejects(() => exportArtifact(artifact, 'telepathy'), /is not a format this stack reports on/);
  console.log(`     ${STAGES.join(' → ')}; ${passList().length} passes each declaring requires/ensures/invalidates, checked against the circuit; routing dropped basis-translated and a later schedule was refused; ${artifact.schedule.total} ns total from the target's own durations; json kept everything, qasm2 lost ${qasm2.lost.length} thing(s)`);
});

// The architecture page says what is here, and the code is asked rather than the prose believed.
await check('architecture_document_matches_the_code', 'G-40 G-21 G-17 G-18', 'G-16 G-28 NEW-002 REV-031', async () => {
  const text = read('docs/ARCHITECTURE.md');

  // G-40: no WebAssembly anywhere, and the Rust that exists is the engine binary
  const wasmFiles = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'target') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.wasm')) wasmFiles.push(path.relative(ROOT, full));
    }
  };
  walk(ROOT);
  assert.deepEqual(wasmFiles, [], 'the page says there is no WebAssembly here');
  assert.deepEqual(JSON.parse(read('package.json')).dependencies || {}, {}, 'and that the server has no third-party packages');
  assert.ok(fs.existsSync(path.join(ROOT, 'rust/Cargo.toml')) && fs.existsSync(path.join(ROOT, 'rust/bin')), 'the Rust that exists is the engine');
  assert.match(text, /The builder is Node\.js and plain JavaScript\. The engine is Rust, and it is a native binary\./);

  // G-28 and the no-gateway claim: the runtime really does differ by mode
  const { createRuntime } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/runtime.js')));
  const local = createRuntime({ mode: 'local', functions: {}, run: async () => ({}) });
  const service = createRuntime({ mode: 'service', functions: {}, run: async () => ({}), keys: { check: () => ({ ok: true, tenant: 'a' }) } });
  assert.deepEqual([local.shape().accessBoundary, local.shape().queue, local.shape().quotas], [false, false, false], 'local mode has no gateway, queue or quota');
  assert.deepEqual([service.shape().accessBoundary, service.shape().queue, service.shape().quotas], [true, true, true]);
  assert.match(local.shape().about, /There is no gateway, no queue and no quota/);
  assert.throws(() => local.submit({}), /./, 'and no queue to submit to');
  assert.match(text, /in local mode there is no boundary, no\nqueue, no quota, and `submit\(\)` throws/);

  // G-18: the matrix work is an engine operation, not a layer, and its plan is measured
  const operations = (await engineCatalog()).map((o) => o.name);
  assert.ok(operations.includes('matrix_plan'), 'the matrix cache is an engine operation');
  const plan = await runEngine('matrix_plan', {
    a: { rows: 2, cols: 2, entries: [[0, 0, 1], [0, 1, 2], [1, 1, 3]] },
    b: { rows: 2, cols: 2, entries: [[0, 0, 4], [1, 0, 5], [1, 1, 6]] },
    bindings: [{ a: [1, 2, 3], b: [4, 5, 6] }, { a: [1, 0, 1], b: [1, 1, 1] }],
  });
  assert.equal(typeof plan.break_even_bindings, 'number', 'and it reports a measured break-even rather than an assertion');
  assert.ok(plan.cold_compile_ms > 0 && plan.warm_bind_ms > 0 && plan.direct_product_ms > 0, 'from three times it measured on this machine');
  assert.ok(plan.break_even_bindings > plan.bindings, 'on these two bindings the plan does not pay for itself, and it says so');
  assert.match(text, /It is a cache and a storage format, it lives inside the\nexecution layer/);

  // G-17: one column, and the things it lists are really there
  assert.match(text, /Operations and platform management are one column, not two/);
  for (const file of ['src/ops/recovery.js', 'src/store/smx.js', 'src/plugins/host.js', 'src/data/connectors.js', 'scripts/supply_chain.mjs']) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is named in the foundations row and exists`);
  }

  // G-21: every surface on the page exists, and what the page says about the terminal is what it does
  for (const file of ['public/app/pages/flow.js', 'src/dsl/interpreter.js', 'public/app/pages/notebook.js', 'src/bpmn/engine.js', 'public/app/pages/terminal.js', 'bin/sqv.js', 'src/server/mcp.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is on the surfaces table and exists`);
    assert.ok(text.includes(file.split('/').pop()) || text.includes(file), `${file} is named on the page`);
  }
  assert.match(text, /Real code with your own rights/, 'the page says the terminal runs real code');
  assert.match(read('public/app/pages/terminal.js'), /ctx\.py\.terminal\.execStream/, 'and the terminal really sends its lines to Python');
  assert.match(text, /Cells are \*\*not\*\* sandboxed/, 'and so is the notebook\u2019s');

  // and the page says plainly where it does not yet meet the specification
  assert.match(text, /Honestly: in two places, not one/);
  console.log('     no .wasm anywhere and no third-party packages; local mode really has no boundary and no queue; matrix_plan is an engine operation that reports a measurement; every surface and foundation named on the page exists, and the two places method choice still happens are admitted on it');
});

// Somebody else's code: signed, checked file by file, and fenced in while it runs.
await check('plugins_are_signed_and_fenced_in', 'G-06', 'G-11 COM-024 REV-031 NEW-001', async () => {
  const { newKeyPair, signPlugin, verifyPlugin, runPlugin, fingerprintOf, SANDBOX } = await import(pathToFileURL(path.join(ROOT, 'src/plugins/host.js')));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-plug-'));
  try {
    const author = newKeyPair(), stranger = newKeyPair();
    const read = 'const chunks = [];\nfor await (const chunk of process.stdin) chunks.push(chunk);\nconst input = JSON.parse(Buffer.concat(chunks).toString() || \'{}\');\n';
    const make = (name, body) => { const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'index.mjs'), read + body); return dir; };

    const good = make('adds-up', 'process.stdout.write(JSON.stringify({ total: input.numbers.reduce((a, b) => a + b, 0) }));');
    signPlugin(good, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'adds-up' });
    const verdict = verifyPlugin(good, { trust: [author.publicKey] });
    assert.equal(verdict.ok, true, verdict.reading);
    assert.equal(verdict.signedBy, fingerprintOf(author.publicKey));
    assert.deepEqual((await runPlugin(good, { input: { numbers: [1, 2, 3, 4] }, trust: [author.publicKey] })).result, { total: 10 });

    // unsigned, signed by someone this host does not trust, and changed after signing
    const bare = make('unsigned', 'process.stdout.write("{}");');
    assert.match(verifyPlugin(bare).reading, /unsigned/);
    await assert.rejects(() => runPlugin(bare, { trust: [author.publicKey] }), /will not be run/);
    const theirs = make('stranger', 'process.stdout.write("{}");');
    signPlugin(theirs, { privateKey: stranger.privateKey, publicKey: stranger.publicKey, name: 'stranger' });
    assert.match(verifyPlugin(theirs, { trust: [author.publicKey] }).problems[0], /not a key this host trusts/);
    fs.appendFileSync(path.join(good, 'index.mjs'), '\n// added later\n');
    assert.match(verifyPlugin(good, { trust: [author.publicKey] }).problems[0], /has changed since it was signed/);

    // the fence itself
    const nosy = make('nosy', `
import fs from 'node:fs';
const tried = {};
try { fs.readFileSync(${JSON.stringify(path.join(root, 'secret.txt'))}, 'utf8'); tried.read = 'allowed'; } catch (e) { tried.read = e.code; }
try { const { execSync } = await import('node:child_process'); execSync('cmd /c echo hi'); tried.child = 'allowed'; } catch (e) { tried.child = e.code; }
try { fs.writeFileSync(${JSON.stringify(path.join(root, 'written.txt'))}, 'x'); tried.write = 'allowed'; } catch (e) { tried.write = e.code; }
process.stdout.write(JSON.stringify(tried));`);
    fs.writeFileSync(path.join(root, 'secret.txt'), 'the rest of the machine');
    signPlugin(nosy, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'nosy' });
    const fenced = (await runPlugin(nosy, { trust: [author.publicKey] })).result;
    assert.deepEqual(fenced, { read: 'ERR_ACCESS_DENIED', child: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED' });
    assert.equal(fs.existsSync(path.join(root, 'written.txt')), false);

    const forever = make('forever', 'while (true) { Math.sqrt(Math.random()); }');
    signPlugin(forever, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'forever' });
    await assert.rejects(() => runPlugin(forever, { trust: [author.publicKey], timeoutMs: 400 }), /did not finish in 400 ms/);
    assert.ok(SANDBOX.doesNotStop.some((s) => /network/.test(s)), 'and the host says what it does not stop');
    console.log(`     Ed25519 over a manifest of every file's digest; unsigned, stranger-signed and edited plugins all refused; inside the fence a plugin got ERR_ACCESS_DENIED for reading the machine, starting a process and writing outside its folder, and a loop was killed at its deadline. Not stopped: ${SANDBOX.doesNotStop[0]}`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// A backup restored and compared, and the other emergency: withdrawing what was wrong.
await check('backups_restore_and_wrong_answers_are_withdrawn', 'G-39', 'REV-031 COM-024 G-37 ME-023', async () => {
  const { backup, restore, compare, createRevocations, RUNBOOK } = await import(pathToFileURL(path.join(ROOT, 'src/ops/recovery.js')));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-dr-'));
  try {
    // back up something real: a result from the engine, the way the app would keep it
    const live = path.join(root, 'live');
    fs.mkdirSync(path.join(live, 'runs'), { recursive: true });
    const state = await runEngine('statevector', { circuit: BELL });
    fs.writeFileSync(path.join(live, 'runs', 'bell.json'), JSON.stringify(state));
    fs.writeFileSync(path.join(live, 'runs', 'bell.bin'), Buffer.from(Float64Array.from(state.amplitudes).buffer));
    fs.writeFileSync(path.join(live, 'settings.json'), JSON.stringify({ theme: 'ocean' }));

    const made = backup(live, path.join(root, 'backup.smx'));
    assert.equal(made.files, 3);
    const into = path.join(root, 'restored');
    const out = restore(path.join(root, 'backup.smx'), into);
    assert.equal(out.ok, true, out.reading);
    assert.equal(out.restored, 3);
    for (const relative of ['settings.json', 'runs/bell.json', 'runs/bell.bin']) {
      assert.deepEqual(fs.readFileSync(path.join(into, relative)), fs.readFileSync(path.join(live, relative)), `${relative} came back unchanged`);
    }
    assert.equal(compare(into, path.join(root, 'backup.smx')).same, true);
    // the restored result is still the engine's answer, not just the same bytes
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(into, 'runs/bell.json'), 'utf8')).amplitudes, state.amplitudes);

    // a backup that has rotted restores nothing at all
    const rotted = path.join(root, 'rotted.smx');
    backup(live, rotted);
    const bytes = fs.readFileSync(rotted);
    bytes[bytes.length - 100] ^= 0xff;
    fs.writeFileSync(rotted, bytes);
    const half = restore(rotted, path.join(root, 'half'));
    assert.equal(half.ok, false);
    assert.equal(half.restored, 0);
    assert.equal(fs.existsSync(path.join(root, 'half')), false, 'and no half-restored folder is left behind');

    // the other emergency
    const revocations = createRevocations(path.join(root, 'revoked.json'));
    const digest = made.digest;
    assert.equal(revocations.isRevoked(digest).revoked, false);
    revocations.revoke({ digests: [digest], why: 'the energies were reported in electronvolts and labelled hartrees', by: 'the reviewer who found it' });
    assert.equal(revocations.isRevoked(digest).revoked, true);
    assert.match(revocations.isRevoked(digest).reading, /withdrawn by the reviewer who found it/);
    assert.throws(() => revocations.revoke({ digests: [digest], why: 'oops', by: 'x' }), /someone outside this room can read/);

    const downtime = RUNBOOK.slice(RUNBOOK.indexOf('## A.'), RUNBOOK.indexOf('## B.'));
    const wrong = RUNBOOK.slice(RUNBOOK.indexOf('## B.'));
    assert.ok(!/revoke\(/.test(downtime), 'an outage withdraws nothing: nobody was misled');
    assert.match(wrong, /Restarting fixes nothing here/);
    assert.match(wrong, /revoke\(\{ digests, why, by \}\)/);
    console.log(`     ${made.files} files backed up and restored byte for byte and compared; a rotted backup restored nothing; the runbook keeps downtime and wrong answers apart, and the wrong-answers path withdraws artifacts by digest`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// A register of models that refuses leakage, needs a card and an approval, and watches for drift.
await check('model_registry_splits_cards_drift_and_approval', 'G-36', 'QML-002 QML-052 REV-031 G-26', async () => {
  const { createRegistry, splitHash, psi, binsOf, DRIFT } = await import(pathToFileURL(path.join(ROOT, 'src/ml/registry.js')));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-reg-'));
  try {
    const registry = createRegistry(path.join(tmp, 'models.json'));
    const seeded = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
    const rows = (n, from, random) => Array.from({ length: n }, (_, i) => ({ id: `${from}-${i}`, depth: Math.round(10 + random() * 20), error: Number((0.01 + random() * 0.02).toFixed(5)) }));
    const random = seeded(5);
    const train = rows(400, 'train', random), test = rows(100, 'test', random);
    const card = { what: 'A guess at how long a circuit takes, from its depth and its error rate.', not: 'Not a cost model for any real backend: the rows here were made up by this check.', how: 'Held-out rows, hashed, with the seed recorded.' };

    const model = registry.register({ name: 'runtime-guess', train, test, features: ['depth', 'error'], seed: 5, metrics: { mae: 0.12 }, card, trainedBy: 'this check' });
    assert.equal(model.splits.test.hash, splitHash(test));
    assert.equal(splitHash([...test].reverse()), model.splits.test.hash, 'the hash is of the rows, not the order');
    assert.equal(model.approval.state, 'not approved');
    assert.throws(() => registry.register({ name: 'leaky', train, test: [...test, train[0]], features: [], seed: 5, card }), /are in both splits/);
    assert.throws(() => registry.register({ name: 'cardless', train, test, seed: 5, card: { what: 'a model of something' } }), /needs "not"/);
    assert.throws(() => registry.register({ name: 'seedless', train, test, card }), /needs the seed/);

    assert.equal(registry.canServe(model.id).ok, false, 'not approved, so not served');
    registry.approve(model.id, { by: 'a named reviewer', note: 'checked the held-out score' });
    assert.equal(registry.canServe(model.id).ok, true);

    const familiar = rows(300, 'new', seeded(23));
    assert.equal(registry.drift(model.id, familiar).drifted, false);
    const shifted = familiar.map((r) => ({ ...r, depth: r.depth + 25 }));
    const moved = registry.drift(model.id, shifted);
    assert.equal(moved.drifted, true);
    assert.equal(moved.worst, 'depth');
    assert.match(moved.reading, /not proof the model is wrong/);
    assert.equal(registry.canServe(model.id, shifted).ok, false, 'a drifted input stops it being served');

    // a record edited by hand stops being usable
    const state = JSON.parse(fs.readFileSync(path.join(tmp, 'models.json'), 'utf8'));
    state.models[0].metrics.mae = 0.001;
    fs.writeFileSync(path.join(tmp, 'models.json'), JSON.stringify(state, null, 2));
    assert.match(registry.canServe(model.id).why, /does not match its own digest/);
    const bins = binsOf(Array.from({ length: 100 }, (_, i) => i));
    assert.ok(psi(bins.share, bins.edges, Array.from({ length: 100 }, (_, i) => i)).psi < 0.01);
    console.log(`     splits hashed and overlapping ones refused; a card with "what/not/how" required; approval by a named person before anything is served; PSI ${moved.worstPsi} on "depth" stops it (threshold ${DRIFT.some}); an edited record fails its own digest`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// Writing back into a business system: off, exported, scoped, approved, and safe to retry.
await check('write_back_is_off_scoped_approved_and_idempotent', 'G-34', 'DATA-055 COM-024 REV-031 IND-020', async () => {
  const { grant, plan, approvePlan, apply, asReport, asSpreadsheet } = await import(pathToFileURL(path.join(ROOT, 'src/data/writeback.js')));
  const given = grant({ target: 'orders', fields: ['priority', 'slot'], maxRows: 10, actions: ['update'], by: 'the operations lead' });
  const rows = [
    { key: 'A-1', action: 'update', before: { priority: 3, slot: 'morning' }, after: { priority: 1, slot: 'morning' } },
    { key: 'A-2', action: 'update', before: { priority: 2, slot: 'morning' }, after: { priority: 2, slot: 'afternoon' } },
    { key: 'A-3', action: 'update', before: { priority: 5, slot: 'evening' }, after: { priority: 5, slot: 'evening' } },
  ];
  const made = plan({ target: 'orders', rows, grant: given, reason: 'the schedule the optimiser found' });
  assert.equal(made.ok, true);
  assert.equal(made.willChange, 2);
  assert.match(asReport(made), /Nothing above has been written/);
  assert.equal(asSpreadsheet(made).trim().split('\n').length, 4, 'the spreadsheet comes before the write');

  // the grant is a limit in every direction
  const narrow = plan({ target: 'orders', rows, grant: grant({ target: 'orders', fields: ['priority'], maxRows: 2, by: 'the operations lead' }) });
  assert.equal(narrow.ok, false);
  assert.ok(narrow.problems.some((p) => /rather than cut down/.test(p)));
  assert.ok(narrow.problems.some((p) => /would write slot/.test(p)));

  const wrote = [];
  const write = async (change) => { wrote.push(change.idempotencyKey); return 'ok'; };
  const approval = approvePlan(made, { by: 'the operations lead' });
  await assert.rejects(() => apply(made, { approval, write }), /write-back is off for this workspace/);
  await assert.rejects(() => apply(made, { write, enabled: true }), /nothing is written without an approval/);
  const other = plan({ target: 'orders', rows: rows.slice(0, 2), grant: given });
  await assert.rejects(() => apply(other, { approval, write, enabled: true }), /approval is for a different plan/);
  assert.deepEqual(wrote, [], 'through all of that, nothing was written');

  const already = new Set();
  const first = await apply(made, { approval, write, enabled: true, already });
  assert.equal(first.written.length, 2);
  const again = await apply(made, { approval, write, enabled: true, already });
  assert.equal(again.written.length, 0, 'a retry writes nothing twice');
  assert.equal(wrote.length, 2);
  console.log(`     off by default and refused three ways before any write; a report and a ${asSpreadsheet(made).trim().split('\n').length - 1}-line spreadsheet first; ${first.written.length} rows written under a grant for ${given.fields.join(', ')}, and a retry of the same plan wrote nothing`);
});

// A versioned container of content-addressed chunks, and a token that carries only a recipe.
await check('matrix_store_and_recipe_tokens', 'G-35', 'ME-022 ME-023 COM-025 REV-031', async () => {
  const { writeStore, readStore, recipeToken, readRecipeToken, secretsIn, VERSION } = await import(pathToFileURL(path.join(ROOT, 'src/store/smx.js')));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-smx-'));
  try {
    // a real result from the engine, put away and taken out again
    const state = await runEngine('statevector', { circuit: BELL });
    const bytes = Buffer.from(Float64Array.from(state.amplitudes).buffer);
    const written = writeStore(path.join(tmp, 'bell.smx'), {
      name: 'a Bell state and how it was made',
      chunks: [{ role: 'amplitudes', bytes }, { role: 'circuit', json: BELL }, { role: 'again', bytes }],
    });
    assert.equal(written.manifest.version, VERSION);
    assert.equal(written.manifest.totalChunks, 3);
    assert.equal(written.manifest.uniqueChunks, 2, 'the same bytes handed in twice are stored once');

    const store = readStore(path.join(tmp, 'bell.smx'));
    assert.deepEqual(store.jsonOf('circuit'), BELL);
    const back = new Float64Array(Uint8Array.from(store.bytesOf('amplitudes')).buffer);
    assert.deepEqual([...back], state.amplitudes, 'the amplitudes came back exactly as they went in');
    assert.equal(store.verify().ok, true);

    // one changed bit and it will not open: refused, not repaired
    const raw = fs.readFileSync(path.join(tmp, 'bell.smx'));
    raw[raw.length - 20] ^= 0xff;
    fs.writeFileSync(path.join(tmp, 'damaged.smx'), raw);
    assert.equal(readStore(path.join(tmp, 'damaged.smx')).verify().ok, false);
    const future = Buffer.from(fs.readFileSync(path.join(tmp, 'bell.smx')));
    future.writeUInt32BE(VERSION + 1, 4);
    fs.writeFileSync(path.join(tmp, 'future.smx'), future);
    assert.throws(() => readStore(path.join(tmp, 'future.smx')), new RegExp(`is version ${VERSION + 1} and this reader knows version ${VERSION}`));

    // the token: a recipe and a digest, never the data and never a secret
    const token = recipeToken({ op: 'sample', args: { shots: 1024, seed: 7 }, note: 'the same Bell state' }, { of: written.digest });
    assert.ok(token.length < 256, `${token.length} characters`);
    const read = readRecipeToken(token.token);
    assert.equal(read.op, 'sample');
    assert.equal(read.of, written.digest);
    assert.throws(() => recipeToken({ op: 'load', args: { rows: Array.from({ length: 400 }, (_, i) => i) } }), /never the data/);
    assert.throws(() => recipeToken({ op: 'run', args: { api_key: 'abc' } }), /named like a secret/);
    assert.throws(() => recipeToken({ op: 'run', args: { crn: 'crn:v1:bluemix:public:quantum' } }), /named like a secret/);
    assert.deepEqual(secretsIn({ op: 'x', of: written.digest }), [], 'a digest is a public name, not a secret');
    assert.throws(() => readRecipeToken(token.token.slice(0, -1) + 'z'), /changed since it was made|damaged/);
    console.log(`     ${written.bytes} bytes holding ${written.manifest.totalChunks} chunks as ${written.manifest.uniqueChunks} unique ones; a changed byte makes the store refuse to open; the ${token.length}-character token carries the recipe and the store's digest, and refuses data, keys and CRNs`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// The old gate list brought forward to CircuitIR, behind a flag, with golden fixtures either side.
await check('legacy_gate_ops_convert_to_circuit_ir_behind_a_flag', 'G-38', 'V2-006 ME-006 G-32 COM-025', async () => {
  const { fromGateOps, migrationReport, looksLegacy, RENAMES, FLAG, LegacyOff } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/legacy_ir.js')));
  const { check: checkContract } = await import(pathToFileURL(path.join(ROOT, 'src/contracts/types.js')));
  const before = process.env[FLAG];
  delete process.env[FLAG];
  const bellOld = { name: 'bell', n_qubits: 2, gates: [{ gate: 'hadamard', qubits: [0] }, { gate: 'cnot', qubits: [0, 1] }] };
  assert.throws(() => fromGateOps(bellOld), LegacyOff, 'the compatibility path is off unless it is asked for');
  assert.equal(looksLegacy(bellOld), true);
  assert.equal(looksLegacy({ qubits: 2, ops: [] }), false);

  const out = fromGateOps(bellOld, { enabled: true, tenant: 'a team', at: '2026-12-24T00:00:00Z' });
  assert.deepEqual(checkContract('CircuitIR', out.ir), [], 'the IR holds its own contract');
  assert.deepEqual(out.deprecations.map((d) => `${d.was}→${d.now}`), ['hadamard→h', 'cnot→cx']);
  assert.ok(out.dropped.some((d) => d.field === 'name'), 'what the IR cannot hold is named');

  // golden fixtures: the same circuit, read the old way and through the IR, must agree exactly
  const qft3 = {
    name: 'qft3', n_qubits: 3,
    gates: [{ gate: 'hadamard', qubits: [0] }, { gate: 'cp', qubits: [1, 0], params: [Math.PI / 2] }, { gate: 'cp', qubits: [2, 0], params: [Math.PI / 4] },
      { gate: 'hadamard', qubits: [1] }, { gate: 'cp', qubits: [2, 1], params: [Math.PI / 2] }, { gate: 'hadamard', qubits: [2] }, { gate: 'swap', qubits: [0, 2] }],
  };
  let s = 7;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const seeded = { name: 'seeded-7', n_qubits: 3, gates: Array.from({ length: 14 }, () => (next() < 0.6
    ? { gate: ['hadamard', 'x', 'sqrt_x', 'tdag'][Math.floor(next() * 4)], qubits: [Math.floor(next() * 3)] }
    : { gate: 'rz_gate', qubits: [Math.floor(next() * 3)], params: [Number((next() * Math.PI).toFixed(6))] })) };

  for (const old of [bellOld, qft3, seeded]) {
    const { ir } = fromGateOps(old, { enabled: true });
    const asItWas = { qubits: old.n_qubits, ops: old.gates.map((g) => ({ ...g, gate: RENAMES[g.gate] || g.gate })) };
    const left = await runEngine('statevector', { circuit: asItWas });
    const right = await runEngine('statevector', { circuit: { qubits: ir.qubits, ops: ir.ops } });
    assert.equal(right.amplitudes.length, left.amplitudes.length, `${old.name}: same width`);
    for (let i = 0; i < left.amplitudes.length; i++) assert.ok(Math.abs(left.amplitudes[i] - right.amplitudes[i]) < 1e-12, `${old.name}: amplitude part ${i}`);
    const sampledLeft = await runEngine('sample', { circuit: asItWas, shots: 512, seed: 11 });
    const sampledRight = await runEngine('sample', { circuit: { qubits: ir.qubits, ops: ir.ops }, shots: 512, seed: 11 });
    assert.deepEqual(sampledRight.counts, sampledLeft.counts, `${old.name}: the same shots`);
  }

  // and a report of what a whole migration would do, before anyone commits to it
  const report = migrationReport([{ name: 'bell', doc: bellOld }, { name: 'qft3', doc: qft3 }, { name: 'already new', doc: { qubits: 2, ops: [] } }], { enabled: true });
  assert.equal(report.totals.refused, 1, 'a file already in the current shape is refused by name, not converted twice');
  assert.match(report.reading, /2 of 3 document\(s\) carried forward/);
  if (before === undefined) delete process.env[FLAG]; else process.env[FLAG] = before;
  console.log(`     off unless ${FLAG}=1; three golden fixtures (Bell, QFT-3, a seeded circuit) give identical amplitudes and identical shots through the old path and the new IR; ${report.totals.renamed} gate names updated and every dropped field named`);
});

await check('an experimental dialect verifies and lowers to QIR, and says what no tool has checked', 'CMP-127', 'CMP-126 CMP-128 V2-022 V2-010', async () => {
  const { exportCircuit, toDialect, verifyDialect, toQir, checkQir, compatibility, UNSUPPORTED } = await import('../src/core/qir.js');
  const circuit = {
    qubits: 3, clbits: 2,
    ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.7] },
      { gate: 'barrier', qubits: [0, 1, 2] }, { gate: 't', qubits: [2] }, { gate: 'cz', qubits: [1, 2] },
      { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }],
  };
  const out = exportCircuit(circuit);
  assert.equal(out.roundTrip.same, true, 'the printed module parses back to the same operations');
  assert.equal(out.qirVerdict.valid, true, out.qirVerdict.problems.join('; '));
  assert.match(out.qir.text, /"required_num_qubits"="3"/);
  assert.match(out.qir.text, /__quantum__qis__rz__body\(double 0\.7, %Qubit\* inttoptr \(i64 1 to %Qubit\*\)\)/);
  assert.equal(out.module.dropped.length, 1, 'the barrier is dropped and named, not silently kept');

  // the verifier is a verifier: a cloned qubit value is caught, and a module that fails is not lowered
  const clone = toDialect({ qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'x', qubits: [0] }] });
  clone.ops[3].operands = ['%0'];
  assert.ok(verifyDialect(clone).problems.some((p) => /a second time|clone/.test(p)), 'a linear-use violation is caught');
  assert.throws(() => toQir(clone), /does not verify/);
  assert.ok(checkQir('define void @m() { call void @nope(%Qubit* null) }').problems.some((p) => /never declared/.test(p)));

  // and what the dialect cannot carry is refused with advice rather than approximated
  assert.throws(() => toDialect({ qubits: 3, clbits: 0, ops: [{ gate: 'ccx', qubits: [0, 1, 2] }] }), new RegExp(UNSUPPORTED.ccx.slice(0, 20)));

  const honesty = compatibility();
  assert.ok(honesty.notChecked.some((n) => /mlir-opt/.test(n)) && honesty.notChecked.some((n) => /LLVM/.test(n)), 'it says which tools have never seen the output');
  console.log(`     ${out.reading.slice(0, 150)}; compatibility() lists ${honesty.checkedHere.length} checked claim(s) and ${honesty.notChecked.length} unchecked one(s)`);
});

await check('a defcal subset is parsed by its own parser and checked against a device profile', 'CMP-133 CMP-093', 'CMP-092 CMP-094 AR-298', async () => {
  const { parseDefcal, checkCalibration, samplesOf, lowerToPulses, validateAgainstGate, printDefcal, REFUSED } = await import('../src/core/openpulse.js');
  const text = [
    'defcal x $0 {', '  play(drive($0), gaussian(amp=0.2, sigma=40, duration=160));', '}',
    'defcal cx $0 $1 {', '  play(control($0), gaussian_square(amp=0.3, sigma=16, width=240, duration=320));', '}',
  ].join('\n');
  const parsed = parseDefcal(text);
  assert.equal(parsed.problems.length, 0, parsed.problems.join('; '));
  assert.equal(parsed.calibrations.length, 2);
  assert.equal(parsed.calibrations[0].instructions[0].args.duration, 160, 'the parser reads arguments, not just gate names');
  for (const calibration of parsed.calibrations) assert.equal(checkCalibration(calibration).valid, true);

  // parsing is not approval: each profile rule refuses for its own stated reason
  const refusals = [
    ['defcal x $0 { play(drive($0), gaussian(amp=0.2, sigma=40, duration=170)); }', /off the 16-sample grid/],
    ['defcal x $0 { play(drive($0), gaussian(amp=2.5, sigma=40, duration=160)); }', /above the profile's limit/],
    ['defcal x $0 { play(flux($0), gaussian(amp=0.2, sigma=40, duration=160)); }', /not a channel of this profile/],
    ['defcal x $0 { play(drive($0), sech(amp=0.2, sigma=40, duration=160)); }', /not supported by this profile/],
  ];
  for (const [bad, pattern] of refusals) {
    const verdict = checkCalibration(parseDefcal(bad).calibrations[0]);
    assert.equal(verdict.valid, false, bad);
    assert.ok(verdict.problems.some((p) => pattern.test(p)), `${bad}: ${verdict.problems.join('; ')}`);
  }
  for (const key of Object.keys(REFUSED)) {
    const statement = key === 'frame' ? 'shift_frequency(frame($0), 1e6)' : key === 'extern' ? 'extern k(complex[float[64]])' : key === 'capture' ? 'capture(acquire($0), k)' : 'barrier $0';
    assert.ok(parseDefcal(`defcal x $0 { ${statement}; }`).calibrations[0].refused, `${key} is refused by name`);
  }

  // the waveform is built and checked against the gate it claims to be
  const built = samplesOf(parsed.calibrations[0])[0];
  assert.equal(built.samples.length, 160);
  assert.ok(built.peak <= 1);
  const against = validateAgainstGate(parsed.calibrations[0], { gate: 'x', angle: Math.PI });
  assert.equal(against.valid, true);
  const half = validateAgainstGate(parsed.calibrations[0], { gate: 'x', angle: Math.PI, driveStrength: against.impliedDriveStrength / 2 });
  assert.ok(Math.abs(half.produced - Math.PI / 2) < 1e-6, 'half the drive is half the rotation, so the integral is real');

  // lowering a circuit: a gate with no calibration stops the export instead of being skipped
  const lowered = lowerToPulses({ qubits: 2, clbits: 0, ops: [{ gate: 'x', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] }, { calibrations: parsed.calibrations });
  assert.equal(lowered.schedule.length, 2);
  assert.ok(lowered.ns > 0);
  await assert.rejects(async () => lowerToPulses({ qubits: 1, clbits: 0, ops: [{ gate: 'h', qubits: [0] }] }, { calibrations: parsed.calibrations }), /No calibration for "h"/);
  // and a calibration survives being printed back out
  assert.equal(parseDefcal(printDefcal(parsed.calibrations[1])).calibrations[0].instructions[0].args.width, 240);
  console.log(`     ${lowered.reading.slice(0, 160)}`);
});

await check('a distributed plan reproduces the single-node state and prices what crosses ranks', 'CMP-100 CG-017', 'CG-018 V2-075 CMP-097 V2-074', async () => {
  const { planDistribution, simulateDistributed, targetPlan, submitAsync, TARGETS } = await import('../src/core/distributed.js');
  const ghz = { qubits: 5, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cx', qubits: [3, 4] }] };
  const out = simulateDistributed(ghz, { ranks: 4 });
  assert.equal(out.matchesSingleNode, true, out.reading);
  assert.ok(out.worstDifference < 1e-15, `worst amplitude difference ${out.worstDifference}`);
  // the plan reports what the acceptance text asks for: inter-rank bytes and peak memory
  assert.equal(out.plan.localQubits, 3);
  assert.equal(out.plan.exchangedBytes, 2 * 8 * 16 * 4, 'two crossing gates, each moving every rank\'s slice');
  assert.equal(out.plan.peakBytesPerRank, 2 * out.plan.bytesPerRank);
  assert.ok(Math.abs(out.probabilities[0] - 0.5) < 1e-12 && Math.abs(out.probabilities[31] - 0.5) < 1e-12, 'and the state really is GHZ');
  // more ranks, less memory a rank, more crossing
  const sixteen = planDistribution(ghz, { ranks: 16 });
  assert.ok(sixteen.bytesPerRank < out.plan.bytesPerRank && sixteen.exchanges > out.plan.exchanges);
  assert.throws(() => planDistribution(ghz, { ranks: 3 }), /power of two/);

  // asynchronous targeting: what is built runs, what is not is refused by name
  const ran = await submitAsync(ghz, { target: 'cpu', shots: 512, seed: 5 });
  assert.equal(Object.values(ran.counts).reduce((a, b) => a + b, 0), 512);
  assert.deepEqual(Object.keys(ran.counts).sort(), ['00000', '11111']);
  for (const [id, spec] of Object.entries(TARGETS)) {
    assert.equal(targetPlan(ghz, { target: id }).available, spec.available);
    if (!spec.available) {
      assert.match(spec.note, /NOT available/, `${id} says it is not built`);
      await assert.rejects(() => submitAsync(ghz, { target: id }), /not built here, so this is refused/);
    }
  }
  console.log(`     ${out.reading.slice(0, 200)}`);
});

await check('a lost worker resumes from its last checkpoint instead of hanging', 'V2-085', 'CG-023 GL-088 ADD-008', async () => {
  const { durableRun } = await import('../src/core/distributed.js');
  const calls = [];
  const steps = [0, 1, 2, 3].map((i) => ({ name: `step ${i}`, run: (state) => { calls.push(i); return { ...(state || {}), [`s${i}`]: i * 2 }; } }));
  const clean = durableRun({ steps, initial: {} });
  calls.length = 0;
  const lost = durableRun({ steps, initial: {}, loseWorkerAt: 2 });
  assert.equal(lost.finished, true, 'the run finished despite losing a worker');
  assert.deepEqual(lost.state, clean.state, 'and reached the same state as a clean run');
  assert.equal(lost.restarts, 1);
  assert.equal(calls.filter((c) => c === 2).length, 1, 'the interrupted step ran once after the resume');
  assert.equal(calls.filter((c) => c === 0).length, 1, 'and the committed steps were not re-run');
  assert.ok(lost.log.some((l) => l.event === 'worker lost' && l.resumingFrom === 1));
  // two losses in a row still terminate
  const twice = durableRun({ steps, initial: {}, loseWorkerAt: 1, losses: 2 });
  assert.equal(twice.finished, true);
  assert.equal(twice.restarts, 2);
  // and a genuine failure ends with a reason rather than a hang
  const broken = durableRun({ steps: [{ name: 'fine', run: () => 1 }, { name: 'broken', run: () => { throw new Error('disk is gone'); } }] });
  assert.equal(broken.finished, false);
  assert.match(broken.reading, /a failure, not a hang/);
  console.log(`     ${lost.reading.slice(0, 180)}`);
});

await check('residency decisions replay from the audit log, and recovery drills are measured', 'GL-082 GL-088 REV-029', 'GL-081 GL-083 GL-087 CG-023', async () => {
  const { residencyPolicy, placeJob, replayAudit, runDrill, DRILLS } = await import('../src/core/governance.js');
  const policy = residencyPolicy({ home: 'eu-west', classification: 'regulated' });
  assert.deepEqual(policy.allowed, ['eu-central', 'eu-west']);
  const log = [
    placeJob(policy, { id: 'a' }, { at: 1 }),
    placeJob(policy, { id: 'b', wants: 'us-east' }, { at: 2 }),
    placeJob(policy, { id: 'c', wants: 'eu-central' }, { at: 3 }),
    placeJob(policy, { id: 'd', capacity: { 'eu-west': 0, 'eu-central': 0 } }, { at: 4 }),
  ];
  assert.equal(log[1].region, 'eu-west', 'a forbidden region is not honoured');
  assert.equal(log[3].placed, false, 'and a job that cannot be placed compliantly is refused');
  const replay = replayAudit(log, policy);
  assert.equal(replay.valid, true, replay.reading);
  // the replay is what makes the log evidence: a tampered entry fails it
  const tampered = log.map((e, i) => (i === 1 ? { ...e, region: 'us-east' } : e));
  assert.equal(replayAudit(tampered, policy).valid, false);
  assert.ok(replayAudit(tampered, policy).problems.some((p) => /does not allow/.test(p)));
  assert.throws(() => residencyPolicy({ home: 'ap-south', classification: 'regulated' }), /not approved for "regulated"/);

  let clock = 0;
  const now = () => clock;
  const fast = runDrill('engine-restart', () => { clock += 150; return 'back'; }, { now });
  assert.equal(fast.passed, true);
  assert.equal(fast.rtoMs, DRILLS['engine-restart'].rtoMs);
  clock = 0;
  assert.equal(runDrill('store-loss', () => { clock += 9000; }, { now }).passed, false, 'over the objective is a failure, reported as one');
  assert.equal(runDrill('region-loss').run, false, 'and a drill never run reports unrun rather than passing');
  assert.match(runDrill('region-loss').reading, /not passing; it is unrun/);
  const narrow = runDrill('region-loss', () => 'moved', { now, policy: residencyPolicy({ home: 'ap-south', classification: 'internal' }) });
  assert.equal(narrow.passed, false, 'a single-region policy has nowhere compliant to fail over to');
  console.log(`     ${replay.reading} Drills: engine-restart ${fast.ms} ms against ${fast.rtoMs} ms.`);
});

await check('usage is metered into a ledger that reconciles, and job metrics stream without stalling the job', 'CG-024', 'GL-094 GL-095 CG-025 API-025 REV-027', async () => {
  const { meter, metricStream, RATE_CARD } = await import('../src/core/governance.js');
  const m = meter({ quotas: { shots: 10 } });
  m.record('acme', 'shots', 4);
  m.record('acme', 'shots', 5);
  const over = m.record('acme', 'shots', 3);
  assert.equal(over.allowed, false, 'a call that would cross the quota is blocked');
  assert.equal(m.usage('acme').counters.shots, 9, 'and a blocked call does not advance the counter');
  m.record('acme', 'shots', 1);
  assert.equal(m.record('acme', 'shots', 1).allowed, false, 'the quota is exact');
  m.record('beta', 'engine-call', 7);
  const reconciled = m.reconcile();
  assert.equal(reconciled.valid, true, reconciled.reading);
  assert.equal(reconciled.blocked, 2);
  const invoice = m.invoice('beta');
  assert.equal(invoice.total, 0);
  assert.match(invoice.reading, /not a quote/, 'the prices are not presented as a quote');
  assert.ok(Object.values(RATE_CARD).every((r) => /free in this build/.test(r.note)));
  assert.throws(() => m.record('acme', 'moonbeams', 1), /not on the rate card/);

  const stream = metricStream({ backlog: 32, perSubscriber: 4 });
  const live = stream.subscribe('dashboard');
  for (let i = 0; i < 3; i++) stream.emit('shots', (i + 1) * 100, { at: i });
  assert.deepEqual(live.drain().map((e) => e.value), [100, 200, 300], 'delivered in order');
  const late = stream.subscribe('audit');
  assert.equal(late.drain().length, 3, 'a late subscriber is given the backlog');
  const slow = stream.subscribe('slow');
  for (let i = 0; i < 10; i++) stream.emit('depth', i);
  assert.equal(slow.stats().pending, 4, 'a slow subscriber\'s buffer is bounded');
  assert.ok(slow.stats().dropped >= 6, 'and the overflow is dropped');
  assert.ok(live.drain().length > 0, 'while a fast subscriber keeps receiving');
  assert.match(stream.stats().reading, /counted rather than hidden/);
  console.log(`     ${reconciled.reading} ${stream.stats().reading}`);
});

/** A deterministic circuit generator shared by the pass-search checks. */
function seededCircuit(seed, qubits = 3, length = 22) {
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
}

await check('a pass order is searched for by measuring every candidate, and the model only picks the order to try', 'CG-002', 'CMP-035 CMP-036 CG-001 V2-101', async () => {
  const { searchPassOrder, evaluateOrder, trainPredictor, evaluatePredictor, scoreCircuit, REORDERABLE } = await import('../src/core/pass_search.js');
  // every candidate is a real transpilation, checked for equivalence
  const one = evaluateOrder(seededCircuit(9), REORDERABLE);
  assert.equal(one.failed, false, one.why);
  assert.equal(one.equivalent, true, `the order is equivalence-checked: ${one.equivalenceWhy}`);
  assert.equal(scoreCircuit(one.circuit).score, one.score, 'the score is the measured circuit, not a prediction');
  await assert.rejects(async () => evaluateOrder(seededCircuit(9), ['invented-pass']), /not a pass of this transpiler/);

  const searched = [5, 9, 13, 21].map((seed) => searchPassOrder(seededCircuit(seed)));
  for (const out of searched) {
    assert.equal(out.best.equivalent, true, 'the winning order is equivalence-checked');
    assert.ok(out.improvement >= 0, 'and is never worse than the default order');
    assert.match(out.reading, /Every score here is a real transpilation/);
  }
  assert.ok(searched.some((r) => r.improvement > 0), `the order matters on at least one circuit (${searched.map((r) => r.improvement.toFixed(1)).join(', ')})`);
  assert.ok(searched.some((r) => r.improvement === 0), 'and where it does not, that is reported as no improvement');

  // the model is measured on circuits it never saw, and "no difference" is a verdict it may return
  const smaller = ['remove-identities', 'commutative-cancellation', 'fuse-1q', 'merge-rotations'];
  const trained = trainPredictor([1, 2, 3].map((s) => seededCircuit(s)), { passes: smaller });
  assert.ok(trained.rows > 50 && Number.isFinite(trained.trainRmse));
  assert.match(trained.reading, /never replaces a measurement/);
  const held = evaluatePredictor(trained.weights, [21, 22, 23].map((s) => seededCircuit(s)), { passes: smaller, budget: 6 });
  assert.ok(['the model helped', 'the model made no difference on these circuits', 'the model did worse than trying orders as written'].includes(held.verdict));
  for (const row of held.rows) assert.ok(row.guidedScore >= row.bestPossible - 1e-9, 'no search beats the exhaustive best');
  console.log(`     improvements over the default order: ${searched.map((r) => r.improvement.toFixed(1)).join(', ')}; ${held.reading.slice(0, 140)}`);
});

await check('photonic circuits round-trip, conform to a profile, and agree with an independent route', 'GL-106', 'GL-105 AR-118 CMP-049', async () => {
  const { photonicCircuit, outputProbabilities, crossCheck, roundTrip, parsePhotonic, conformance, permanent, limits, PHOTONIC_PROFILES } = await import('../src/core/photonic.js');
  // the Hong-Ou-Mandel dip: a balanced splitter suppresses the coincidence
  const hom = photonicCircuit({ modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: Math.PI / 4 }], input: [1, 1] });
  const dip = outputProbabilities(hom);
  assert.deepEqual(dip.rows.map((r) => r.pattern), [[2, 0], [0, 2]], 'the [1,1] outcome is suppressed');
  for (const row of dip.rows) assert.ok(Math.abs(row.probability - 0.5) < 1e-12);
  // an unbalanced one does not, so the dip is physics rather than a special case
  const unbalanced = outputProbabilities(photonicCircuit({ modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.3 }], input: [1, 1] }));
  assert.ok(unbalanced.rows.find((r) => r.pattern.join() === '1,1').probability > 0.1);

  // the permanent route and an exact Fock walk agree, on several circuits
  const circuits = [
    hom,
    photonicCircuit({ modes: 4, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.6 }, { kind: 'phase', mode: 1, phi: 0.4 }, { kind: 'beamsplitter', modes: [1, 2], theta: Math.PI / 4 }, { kind: 'beamsplitter', modes: [2, 3], theta: 0.9 }], input: [1, 1, 1, 0] }),
    photonicCircuit({ modes: 3, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.7 }, { kind: 'beamsplitter', modes: [1, 2], theta: 1.2 }, { kind: 'phase', mode: 2, phi: 0.3 }], input: [2, 0, 0] }),
  ];
  for (const circuit of circuits) {
    const agreement = crossCheck(circuit);
    assert.equal(agreement.agree, true, agreement.reading);
    assert.ok(Math.abs(outputProbabilities(circuit).total - 1) < 1e-10, 'probabilities sum to one');
    const trip = roundTrip(circuit);
    assert.equal(trip.same, true, trip.differences.join('; '));
    assert.ok(trip.worstUnitaryDifference < 1e-12, 'and the unitary survives the round trip');
  }
  // the permanent is the permanent: a 3×3 of ones is 3!
  const ones = new Float64Array(18);
  for (let i = 0; i < 9; i++) ones[2 * i] = 1;
  assert.ok(Math.abs(permanent(ones, 3)[0] - 6) < 1e-12);

  // conformance: a profile refuses what it cannot run, and running against it is refused too
  const withSwap = photonicCircuit({ modes: 4, elements: [{ kind: 'swap', modes: [0, 3] }, { kind: 'beamsplitter', modes: [1, 2], theta: 0.5 }], input: [1, 1, 0, 0] });
  const mesh = conformance(withSwap, 'nearest-neighbour-mesh');
  assert.equal(mesh.valid, false);
  assert.ok(mesh.problems.some((p) => /not in this profile/.test(p)), mesh.problems.join('; '));
  assert.equal(conformance(withSwap, 'linear-optical').valid, true);
  await assert.rejects(async () => outputProbabilities(withSwap, { profile: 'nearest-neighbour-mesh' }), /does not conform/);
  assert.throws(() => parsePhotonic('photonic 3 modes\nsqueeze 0 1'), /not a line this reader knows/);
  for (const profile of Object.values(PHOTONIC_PROFILES)) assert.ok(/Illustrative/.test(profile.note), `${profile.id} says what its numbers are`);
  assert.ok(limits().some((l) => /has run on photonic hardware/.test(l.limit)), 'and the limits say no hardware has run this');
  console.log(`     ${crossCheck(circuits[1]).reading.slice(0, 170)}`);
});

await check('a sheet submits jobs without blocking, keeps one job per cell, and shows pending as pending', 'GL-007', 'GL-006 GL-008 API-025', async () => {
  const { jobBook, recalculate, PENDING, ERROR } = await import('../src/core/sheet_jobs.js');
  const { run: runCircuit } = await import('../src/core/statevector.js');
  const book = jobBook({ run: async ({ args }) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    const [name, qubits, shots] = args;
    if (name !== 'ghz') throw new Error(`unknown circuit "${name}"`);
    const ops = [{ gate: 'h', qubits: [0] }];
    for (let q = 1; q < qubits; q++) ops.push({ gate: 'cx', qubits: [q - 1, q] });
    for (let q = 0; q < qubits; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] });
    return runCircuit({ qubits, clbits: qubits, ops }, { shots, seed: 7 });
  } });

  const cells = [
    { id: 'A1', formula: '=SQV.SUBMIT("ghz", 4, 512)' },
    { id: 'B1', formula: '=SQV.STATUS(A1)' },
    { id: 'C1', formula: '=SQV.RESULT(A1, "0000")' },
    { id: 'D1', formula: '=SQV.RESULT(A1, "1111")' },
    { id: 'E1', formula: '=NOT.A.FUNCTION(A1)' },
  ];
  const started = Date.now();
  const first = recalculate(cells, book);
  assert.ok(Date.now() - started < 60, 'the recalculation did not wait for the job');
  assert.match(first.values.A1, /^job-/);
  assert.equal(first.values.C1, PENDING, 'a pending result is #PENDING!, not zero');
  assert.equal(first.values.E1, ERROR, 'an unknown function is an error, not a crash');

  await book.settle();
  const second = recalculate(cells, book);
  assert.equal(second.values.A1, first.values.A1, 'the handle is stable, so a recalculating sheet does not requeue');
  assert.equal(book.size(), 1, 'two recalculations, one job');
  assert.equal(second.values.B1, 'done');
  assert.equal(second.values.C1 + second.values.D1, 512, 'and a GHZ gives only its two outcomes');
  assert.equal(book.functions['SQV.RESULT'](first.values.A1, '0101'), 0, 'an outcome that never came up is zero');

  // a failed job is an error with a readable reason
  const bad = book.functions['SQV.SUBMIT']('nonsense');
  await book.settle();
  assert.equal(book.functions['SQV.STATUS'](bad), 'failed');
  assert.equal(book.functions['SQV.RESULT'](bad, '0'), ERROR);
  assert.match(book.functions['SQV.WHY'](bad), /unknown circuit "nonsense"/);
  console.log(`     ${second.reading} 0000: ${second.values.C1}, 1111: ${second.values.D1}.`);
});

await check('distributed_2_4_worker_parity_and_scaling', 'V2-084 V2-086 V2-087', '', async () => {
  const { planDistribution, simulateDistributed } = await import('../src/core/distributed.js');
  const ghz5 = { qubits: 5, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cx', qubits: [3, 4] }] };
  for (const ranks of [2, 4]) {
    const out = simulateDistributed(ghz5, { ranks });
    assert.equal(out.matchesSingleNode, true);
    assert.ok(out.worstDifference < 1e-15);
    assert.ok(out.plan.exchangedBytes > 0);
  }
  const plans = [1, 2, 4, 8].map((ranks) => planDistribution(ghz5, { ranks }));
  for (let i = 1; i < plans.length; i++) {
    assert.ok(plans[i].bytesPerRank < plans[i - 1].bytesPerRank);
    assert.ok(plans[i].exchangedBytes >= plans[i - 1].exchangedBytes);
    assert.match(plans[i].honesty, /not from a network/i);
  }
});

await check('editor_diagnostics_and_goto_definition', 'V2-184', '', async () => {
  const { diagnoseSource, findDefinition } = await import('../public/app/editor.js');
  const qasm = 'OPENQASM 3.0;\nqubit[2] q;\ninput float alpha;\ngate mybell a, b {\n  h a;\n}\nrx(alpha) q[0];\nry(beta) q[1];\nh q[3];\ncx q[0], q[0];\n';
  const m = diagnoseSource(qasm, 'qasm');
  assert.ok(m.some((d) => d.code === 'UNBOUND_PARAM' && d.message.includes('beta')));
  assert.ok(m.some((d) => d.code === 'WIRE_RANGE'));
  assert.ok(m.some((d) => d.code === 'DUPLICATE_WIRE'));
  assert.deepEqual(findDefinition(qasm, 'q', 'qasm'), { line: 2, column: 10, kind: 'register' });
  assert.deepEqual(findDefinition(qasm, 'mybell', 'qasm'), { line: 4, column: 6, kind: 'gate' });
  const dslSrc = 'simulate(2) {\n  let t = 0.2\n  RX(missing, 5)\n}\nfn energy(x) {\n  return x\n}\n';
  const dm = diagnoseSource(dslSrc, 'dsl');
  assert.ok(dm.some((d) => d.code === 'UNBOUND_PARAM') && dm.some((d) => d.code === 'WIRE_RANGE'));
  assert.deepEqual(findDefinition(dslSrc, 'energy', 'dsl'), { line: 5, column: 4, kind: 'function' });
});

stopEngine();
const failures = results.filter((r) => !r.ok).length;
console.log(`${results.length - failures} passed, ${failures} failed`);
// The small HHL demo, compared amplitude by amplitude with the classical solution.
await check('hhl_demo_overlaps_the_classical_solution', 'V2-102', '', async () => {
  const { ALGORITHMS } = await import('../src/core/algorithms.js');
  const circuit = ALGORITHMS.find((a) => a.id === 'hhl_2x2').build({});
  const sv = await runEngine('statevector', { circuit: { ...circuit, ops: circuit.ops.filter((o) => o.gate !== 'measure') }, top: 16 });
  // ancilla (qubit 3) is 1 and the clock is back to 00: indices 8 and 9
  const got = [8, 9].map((i) => [sv.amplitudes[2 * i], sv.amplitudes[2 * i + 1]]);
  const success = got.reduce((s, [re, im]) => s + re * re + im * im, 0);
  const [a, b, c, d] = [1.5, 0.5, 0.5, 1.5], det = a * d - b * c, x = [d / det, -c / det], norm = Math.hypot(...x);
  const re = got.reduce((s, g, i) => s + g[0] * x[i] / norm, 0), im = got.reduce((s, g, i) => s + g[1] * x[i] / norm, 0);
  const overlap = (re * re + im * im) / success;
  assert.ok(overlap > 1 - 1e-9, `state overlap with the classical solution is ${overlap}`);
  assert.ok(success > 0.1 && success < 1, `post-selection succeeds with probability ${success}`);
});

// Imaginary time reaches the ground state of a small spin model; the conditioning half is not shown.
await check('imaginary_time_converges_on_a_small_spin_model', '', 'V2-107', async () => {
  const r = await runEngine('imaginary_time', { hamiltonian: { ZZ: 1, XI: 0.5, IX: 0.5 }, steps: 150, step: 0.1 });
  const exact = -Math.SQRT2;
  const found = (JSON.stringify(r).match(/-?\d+\.\d+/g) || []).map(Number).some((v) => Math.abs(v - exact) < 1e-3);
  assert.ok(found, `the ground energy ${exact} is not in ${JSON.stringify(r).slice(0, 400)}`);
});

console.log('CHECKS ' + JSON.stringify(results));
process.exitCode = failures ? 1 : 0;


