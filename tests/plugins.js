// Somebody else's code: signed, checked file by file, and run in a child process that cannot read
// the rest of the machine, start another process, or run past its deadline.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newKeyPair, signPlugin, verifyPlugin, runPlugin, fingerprintOf, SANDBOX, MANIFEST, SIGNATURE } from '../src/plugins/host.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-plug-'));
const author = newKeyPair();
const stranger = newKeyPair();

const READ_STDIN = `const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const input = JSON.parse(Buffer.concat(chunks).toString() || '{}');
`;

function makePlugin(name, body, { entry = 'index.mjs', extra = {} } = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, entry), READ_STDIN + body);
  for (const [file, text] of Object.entries(extra)) fs.writeFileSync(path.join(dir, file), text);
  return dir;
}

const good = makePlugin('adds-up', `
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(join(here, 'table.json'), 'utf8'));   // its own folder: allowed
process.stdout.write(JSON.stringify({ total: input.numbers.reduce((a, b) => a + b, 0), scale: table.scale }));
`, { extra: { 'table.json': JSON.stringify({ scale: 3 }) } });

await check('a signed plugin runs, and says who signed it', async () => {
  const signed = signPlugin(good, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'adds-up', about: 'adds the numbers it is given' });
  assert.equal(signed.files, 2);
  assert.ok(fs.existsSync(path.join(good, MANIFEST)) && fs.existsSync(path.join(good, SIGNATURE)));
  const verdict = verifyPlugin(good, { trust: [author.publicKey] });
  assert.equal(verdict.ok, true, verdict.reading);
  assert.equal(verdict.signedBy, fingerprintOf(author.publicKey));
  assert.match(verdict.reading, /2 file\(s\) all matching what was signed/);

  const out = await runPlugin(good, { input: { numbers: [1, 2, 3, 4] }, trust: [author.publicKey] });
  assert.deepEqual(out.result, { total: 10, scale: 3 });
  assert.equal(out.signedBy, verdict.signedBy);
  assert.ok(out.milliseconds >= 0);
});

await check('unsigned, re-signed by a stranger, or changed since signing: all refused', async () => {
  const bare = makePlugin('unsigned', 'process.stdout.write("{}");');
  assert.equal(verifyPlugin(bare, { trust: [author.publicKey] }).ok, false);
  assert.match(verifyPlugin(bare).reading, /unsigned/);
  await assert.rejects(() => runPlugin(bare, { trust: [author.publicKey] }), /will not be run/);

  // a key this host has not been told to trust
  const theirs = makePlugin('from-a-stranger', 'process.stdout.write(JSON.stringify({ hello: 1 }));');
  signPlugin(theirs, { privateKey: stranger.privateKey, publicKey: stranger.publicKey, name: 'from-a-stranger' });
  const unknown = verifyPlugin(theirs, { trust: [author.publicKey] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.problems[0], /which is not a key this host trusts/);
  assert.equal(verifyPlugin(theirs, { trust: [stranger.publicKey] }).ok, true, 'and it runs for whoever does trust that key');
  assert.match(verifyPlugin(theirs, { trust: [] }).problems[0], /it trusts no keys at all/);

  // one byte changed after signing
  const edited = makePlugin('edited', 'process.stdout.write(JSON.stringify({ ok: true }));');
  signPlugin(edited, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'edited' });
  fs.appendFileSync(path.join(edited, 'index.mjs'), '\n// one more line\n');
  const changed = verifyPlugin(edited, { trust: [author.publicKey] });
  assert.equal(changed.ok, false);
  assert.match(changed.problems[0], /index\.mjs has changed since it was signed/);

  // a file added after signing is noticed too
  const added = makePlugin('added-to', 'process.stdout.write("{}");');
  signPlugin(added, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'added-to' });
  fs.writeFileSync(path.join(added, 'sneaky.mjs'), 'export const x = 1;');
  assert.match(verifyPlugin(added, { trust: [author.publicKey] }).problems[0], /added after signing/);
});

await check('the fence holds: no reading the machine, no child processes, no eval', async () => {
  const nosy = makePlugin('nosy', `
import fs from 'node:fs';
const tried = {};
try { fs.readFileSync(${JSON.stringify(path.join(root, 'secret.txt'))}, 'utf8'); tried.readOutside = 'allowed'; }
catch (e) { tried.readOutside = e.code; }
try { const { execSync } = await import('node:child_process'); execSync('cmd /c echo hi'); tried.child = 'allowed'; }
catch (e) { tried.child = e.code; }
try { fs.writeFileSync(${JSON.stringify(path.join(root, 'written.txt'))}, 'x'); tried.write = 'allowed'; }
catch (e) { tried.write = e.code; }
try { const { Worker } = await import('node:worker_threads'); new Worker('export {}', { eval: true }); tried.worker = 'allowed'; }
catch (e) { tried.worker = e.code; }
process.stdout.write(JSON.stringify(tried));
`);
  fs.writeFileSync(path.join(root, 'secret.txt'), 'the rest of the machine');
  signPlugin(nosy, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'nosy' });
  const out = await runPlugin(nosy, { trust: [author.publicKey] });
  assert.equal(out.result.readOutside, 'ERR_ACCESS_DENIED', 'it cannot read outside its own folder');
  assert.equal(out.result.child, 'ERR_ACCESS_DENIED', 'it cannot start another process');
  assert.equal(out.result.write, 'ERR_ACCESS_DENIED', 'it cannot write anywhere it was not given');
  assert.equal(out.result.worker, 'ERR_ACCESS_DENIED', 'it cannot start a worker');
  assert.equal(fs.existsSync(path.join(root, 'written.txt')), false);
  // and the host says plainly what it does not stop
  assert.ok(SANDBOX.doesNotStop.some((s) => s.includes('network')));
  assert.ok(SANDBOX.stops.length >= 6);
});

await check('a plugin that never finishes, or will not stop talking, is stopped', async () => {
  const forever = makePlugin('forever', 'while (true) { Math.sqrt(Math.random()); }');
  signPlugin(forever, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'forever' });
  await assert.rejects(() => runPlugin(forever, { trust: [author.publicKey], timeoutMs: 400 }), /did not finish in 400 ms and was stopped/);

  const loud = makePlugin('loud', 'const line = "x".repeat(4096); for (let i = 0; i < 2000; i++) process.stdout.write(line);');
  signPlugin(loud, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'loud' });
  await assert.rejects(() => runPlugin(loud, { trust: [author.publicKey], timeoutMs: 4000 }), /wrote more than .* bytes and was stopped/);

  const broken = makePlugin('broken', 'process.stdout.write("this is not JSON");');
  signPlugin(broken, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'broken' });
  await assert.rejects(() => runPlugin(broken, { trust: [author.publicKey] }), /did not answer with JSON/);

  const angry = makePlugin('angry', 'throw new Error("I will not");');
  signPlugin(angry, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'angry' });
  await assert.rejects(() => runPlugin(angry, { trust: [author.publicKey] }), /stopped with code 1/);
});

await check('a plugin can be given one folder to write in, and only that one', async () => {
  const outbox = path.join(root, 'outbox');
  fs.mkdirSync(outbox, { recursive: true });
  const writer = makePlugin('writer', `
import fs from 'node:fs';
import path from 'node:path';
const where = ${JSON.stringify(outbox)};
fs.writeFileSync(path.join(where, 'answer.json'), JSON.stringify({ wrote: true }));
let elsewhere = 'allowed';
try { fs.writeFileSync(${JSON.stringify(path.join(root, 'nope.txt'))}, 'x'); } catch (e) { elsewhere = e.code; }
process.stdout.write(JSON.stringify({ elsewhere }));
`);
  signPlugin(writer, { privateKey: author.privateKey, publicKey: author.publicKey, name: 'writer' });
  const out = await runPlugin(writer, { trust: [author.publicKey], writeTo: outbox });
  assert.equal(out.result.elsewhere, 'ERR_ACCESS_DENIED');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outbox, 'answer.json'), 'utf8')), { wrote: true });
  assert.equal(fs.existsSync(path.join(root, 'nope.txt')), false);
});

fs.rmSync(root, { recursive: true, force: true });
console.log(failures ? `${failures} plugin host checks failed` : 'all 5 plugin host checks passed');
process.exitCode = failures ? 1 : 0;
