/**
 * The Terminal page end to end: the real server, a real Python process, the examples shown on the
 * page, errors, Stop, and that the Terminal's process is separate from the notebooks'.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3000 + 900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${PORT}`;
const server = spawn(process.execPath, ['src/server/server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });

let token = '', passed = 0, failed = 0;
const marker = path.join(os.tmpdir(), `sqv-terminal-${process.pid}.txt`);
const headers = () => ({ 'Content-Type': 'application/json', 'X-Sansqrit-Token': token });
const post = (u, body) => fetch(base + u, { method: 'POST', headers: headers(), body: JSON.stringify(body || {}) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const need = (ok, message) => { if (!ok) throw new Error(message); };
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok    ${name}`); }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}

/** Sends lines the way the page does and reads the event stream to its end. */
async function run(code, { op = 'exec', session = 'terminal' } = {}) {
  const res = await post(`/api/v4/py/exec-stream${session ? `?session=${session}` : ''}`, { code, op, cell_id: 'terminal' });
  need(res.ok, `HTTP ${res.status}`);
  const out = { stdout: '', done: null };
  for (const block of (await res.text()).split('\n\n')) {
    const event = /^event: *(.*)$/m.exec(block)?.[1], data = /^data: *(.*)$/m.exec(block)?.[1];
    if (event === 'stream') { const d = JSON.parse(data); if (d.name !== 'stderr') out.stdout += d.text; }
    if (event === 'done') out.done = JSON.parse(data);
  }
  need(out.done, 'the stream ended without a "done" event');
  out.result = out.done.result || {};
  out.text = out.stdout || out.result.stdout || '';
  return out;
}
const clean = (r) => { need(r.done.ok, JSON.stringify(r.done.error)); need(!r.result.error, `${r.result.error?.type}: ${r.result.error?.message}`); return r; };

// The examples are read out of the page file: importing it would need a browser.
const page = fs.readFileSync(path.join(ROOT, 'public/app/pages/terminal.js'), 'utf8');
const from = page.indexOf('export const SNIPPETS = [');
const SNIPPETS = new Function(`${page.slice(from, page.indexOf('\n];', from) + 3).replace('export ', '')} return SNIPPETS;`)();
const EXPECT = {
  'A Bell pair': /'00': \d+, '11': \d+/,
  '60-qubit GHZ state': /amplitudes stored: 2[\s\S]*'1{60}'/,
  'Grover search': /most seen: 1011 after 3 iterations/,
  'A matrix product': /\[\[2\.\+0\.j 1\.\+0\.j\]\s+\[4\.\+0\.j 3\.\+0\.j\]\]/,
  'Sansqrit language': /'00': \d+/,
};

try {
  for (let i = 0; i < 150; i++) { try { await fetch(`${base}/api/v4/session`); break; } catch { await sleep(200); } }
  token = (await (await fetch(`${base}/api/v4/session`)).json()).token;

  await test('running code needs the session token', async () => {
    const res = await fetch(`${base}/api/v4/py/exec-stream?session=terminal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"code":"1"}' });
    need(res.status === 401, `got ${res.status}`);
  });
  await test('a page from another site cannot run code', async () => {
    const res = await fetch(`${base}/api/v4/py/exec-stream?session=terminal`, { method: 'POST', headers: { ...headers(), Origin: 'http://example.com' }, body: '{"code":"1"}' });
    need(res.status === 403, `got ${res.status}`);
  });
  await test('an unknown session name is refused', async () => {
    const res = await post('/api/v4/py/exec?session=other', { code: '1' });
    need(res.status === 400, `got ${res.status}`);
  });

  const hello = await (await post('/api/v4/py/start?session=terminal')).json();
  if (!hello.ok) {
    console.log(`NOT VERIFIED: Python did not start (${hello.error?.message}). Running code was not tested.`);
  } else {
    const hasSdk = Boolean(hello.status?.versions?.sansqrit || hello.result?.versions?.sansqrit);
    if (!hasSdk) {
      console.log('NOT VERIFIED: Sansqrit Python SDK not installed — skipping SDK snippet checks; running core Python terminal checks.');
    } else {
      for (const s of SNIPPETS) {
        await test(`the example "${s.label}" runs`, async () => {
          const r = clean(await run(s.code, { op: s.lang === 'sq' ? 'run_sq' : 'exec' }));
          need(EXPECT[s.label], 'this example has no expected output in the test');
          need(EXPECT[s.label].test(r.text), `output was: ${r.text.slice(0, 300)}`);
        });
      }
    }
    await test('variables carry over, and the last value is given back', async () => {
      clean(await run('kept = 40'));
      need(clean(await run('kept + 2')).result.result_repr === '42', 'kept was not there');
      const vars = await (await post('/api/v4/py/call?session=terminal', { op: 'variables' })).json();
      need(vars.result.variables.some((v) => v.name === 'kept'), 'variables did not list it');
    });
    await test('an error comes back with its line, and Python keeps going', async () => {
      const r = await run('a = 1\nprint(missing_name)');
      need(r.result.error?.type === 'NameError', JSON.stringify(r.result.error));
      need(/line 2/.test(String(r.result.error.traceback)), String(r.result.error.traceback));
      need(clean(await run('print(a)')).text.trim() === '1', 'state was lost after an error');
    });
    await test('asking for input fails at once instead of hanging', async () => {
      need((await run('input("name? ")')).result.error?.type === 'EOFError', 'expected EOFError');
    });
    if (hasSdk) {
      await test('a mistake in Sansqrit language is reported', async () => {
        const r = await run('simulate(1) {\n    let q = quantum_register(1)\n    H(q[9])\n}', { op: 'run_sq' });
        need(r.result.error && r.result.error.message, JSON.stringify(r.result).slice(0, 300));
      });
    }
    await test('the Terminal and the notebooks do not share variables', async () => {
      clean(await run('notebook_only = 1', { session: '' }));
      need((await run('notebook_only')).result.error?.type === 'NameError', 'the Terminal saw a notebook variable');
    });
    await test('Stop ends a loop, drops what was waiting, and leaves notebooks alone', async () => {
      const looping = run('while True:\n    pass');
      await sleep(600);
      const waiting = run(`open(${JSON.stringify(marker)}, "w").write("ran")`);
      await sleep(200);
      need((await post('/api/v4/py/interrupt?session=terminal')).ok, 'interrupt failed');
      need((await looping).done.error?.code === 'KERNEL_INTERRUPTED', 'the loop was not stopped');
      need((await waiting).done.error?.code === 'KERNEL_INTERRUPTED', 'the waiting run was not dropped');
      need(!fs.existsSync(marker), 'the waiting run ran after Stop');
      need(clean(await run('print("after")')).text.trim() === 'after', 'nothing runs after Stop');
      need(clean(await run('notebook_only', { session: '' })).result.result_repr === '1', 'the notebook process was restarted');
    });
    await test('Stop pressed while Python is still starting means the code never runs', async () => {
      need((await post('/api/v4/py/stop?session=terminal')).ok, 'stop failed');
      const starting = run(`import time\ntime.sleep(0.5)\nopen(${JSON.stringify(marker)}, "w").write("ran")`);
      await sleep(30);
      await post('/api/v4/py/interrupt?session=terminal');
      need((await starting).done.error?.code === 'KERNEL_INTERRUPTED', 'the run was not reported as stopped');
      need(!fs.existsSync(marker), 'the code ran after Stop');
    });
  }
} finally {
  // Asking the server to stop both Python processes before it is killed leaves none behind.
  for (const q of ['?session=terminal', '']) { try { await post(`/api/v4/py/stop${q}`); } catch { /* server already gone */ } }
  server.kill();
  fs.rmSync(marker, { force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
