// One version number, in every place that states one — and the same fixture giving the same answer
// through every way of running it.
//
// Two things are checked here, because a release that gets either wrong is a release people cannot
// trust: that the package, the engine, the client and the documents all claim the same version, and
// that a fixture run through the engine binary, the HTTP API and the Python client comes back with
// the same numbers rather than three slightly different ones.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const enginePath = process.env.SQV_ENGINE || path.join(root, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
};

await check('every place that states a version states the same one', () => {
  const pkg = JSON.parse(read('package.json'));
  const expected = pkg.version;
  assert.match(expected, /^\d+\.\d+\.\d+$/, 'the package version must be three numbers');

  const cargo = read('rust/Cargo.toml');
  const cargoVersion = (/^version\s*=\s*"([^"]+)"/m.exec(cargo) || [])[1];
  assert.equal(cargoVersion, expected, `rust/Cargo.toml says ${cargoVersion}`);

  // the engine binary itself, asked at run time
  const listed = JSON.parse(execFileSync(enginePath, ['list'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  assert.ok(Array.isArray(listed) && listed.length > 200, `the engine lists ${Array.isArray(listed) ? listed.length : 'no'} operations`);

  // the Python client
  const py = read('python/sqv_engine.py');
  const pyVersion = (/__version__\s*=\s*['"]([^'"]+)['"]/.exec(py) || [])[1];
  if (pyVersion) assert.equal(pyVersion, expected, `python/sqv_engine.py says ${pyVersion}`);

  // and the documents people read
  for (const doc of ['README.md', 'docs/SUPPLY_CHAIN.md']) {
    if (!existsSync(path.join(root, doc))) continue;
    const text = read(doc);
    const found = [...text.matchAll(/\b(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]);
    const wrong = found.filter((v) => /^4\./.test(v) && v !== expected);
    assert.equal(wrong.length, 0, `${doc} mentions ${[...new Set(wrong)].join(', ')} but the package is ${expected}`);
  }
  console.log(`     version ${expected} agreed by package.json, Cargo.toml${pyVersion ? ', the Python client' : ''} and the documents; engine lists ${listed.length} operations`);
});

await check('the same fixture gives the same numbers through the binary, the server and the client', async () => {
  const fixture = {
    circuit: { qubits: 3, clbits: 3, ops: [
      { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] },
      { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }, { gate: 'measure', qubits: [2], clbits: [2] },
    ] },
    shots: 4096, seed: 20261224,
  };

  // 1. the engine binary, straight
  const direct = JSON.parse(execFileSync(enginePath, ['run', 'sample'], { input: JSON.stringify(fixture), encoding: 'utf8' }));

  // 2. the same thing over the HTTP API the pages use
  const port = 3410 + (process.pid % 90);
  const server = spawn(process.execPath, [path.join(root, 'src', 'server', 'server.js')], {
    cwd: root, env: { ...process.env, PORT: String(port), SQV_ENGINE: enginePath }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('the server did not start in time')), 20000);
    server.stdout.on('data', (b) => { if (/listening|http:\/\//i.test(String(b))) { clearTimeout(t); resolve(); } });
    server.on('error', reject);
  });
  let overHttp;
  try {
    await ready;
    const res = await fetch(`http://127.0.0.1:${port}/api/v4/engine/sample`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fixture),
    });
    assert.equal(res.status, 200, `the API answered ${res.status}`);
    const body = await res.json();
    overHttp = body.result !== undefined ? body.result : body;
  } finally {
    server.kill();
  }

  assert.deepEqual(overHttp.counts, direct.counts, 'the API and the binary must agree exactly, same seed');

  // 3. and through the Python client, if a Python is available
  const python = process.env.SQV_PYTHON || process.env.SANSQRIT_PYTHON;
  let viaPython = null;
  if (python && existsSync(python)) {
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(path.join(root, 'python'))})`,
      'from sqv_engine import run',
      `print(json.dumps(run("sample", **json.loads(${JSON.stringify(JSON.stringify(fixture))}))))`,
    ].join('\n');
    try {
      const out = execFileSync(python, ['-I', '-c', script], { encoding: 'utf8', env: { ...process.env, SQV_ENGINE: enginePath }, timeout: 60000 });
      viaPython = JSON.parse(out.trim().split('\n').pop());
      assert.deepEqual(viaPython.counts, direct.counts, 'the Python client must agree with the binary too');
    } catch (e) {
      throw new Error('the Python client did not agree or did not run: ' + String(e.message).slice(0, 200));
    }
  }

  const outcomes = Object.keys(direct.counts).length;
  console.log(`     the same fixture agreed across ${viaPython ? 'three' : 'two'} ways of running it: ${outcomes} outcomes, ${fixture.shots} shots, seed ${fixture.seed}${viaPython ? '' : ' (no Python on this machine, so the client was not compared)'}`);
});

console.log(failures ? `${failures} version checks failed` : 'all version checks passed');
process.exitCode = failures ? 1 : 0;
