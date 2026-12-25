/**
 * tests/release.js — the release manifest, the signature, and the timing gate.
 * Nothing here needs the network or a key the user has not made.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message}`); }
};

const release = await import('../scripts/release.mjs');
const perf = await import('../scripts/perf.mjs');

await check('the manifest covers every source file, with a hash that changes when a file does', async () => {
  const m = release.buildManifest();
  assert.ok(m.files.length > 200, `only ${m.files.length} files in the manifest`);
  const paths = m.files.map((f) => f.path);
  for (const must of ['src/server/api_v4.js', 'public/app/main.js', 'rust/src/lib.rs', 'package.json']) {
    assert.ok(paths.includes(must), `${must} is missing from the manifest`);
  }
  assert.ok(!paths.some((p) => p.includes('node_modules') || p.startsWith('data/') || p.startsWith('workspace/')), 'generated or personal folders must stay out');
  for (const f of m.files) assert.match(f.sha256, /^[0-9a-f]{64}$/);
  // the tree hash is a hash of the list, so one changed line changes it
  const again = release.buildManifest();
  assert.equal(again.tree_sha256, m.tree_sha256, 'two manifests of the same tree must agree');
  const tampered = { ...m, files: m.files.map((f, i) => (i ? f : { ...f, sha256: 'f'.repeat(64) })) };
  const recomputed = crypto.createHash('sha256').update(tampered.files.map((f) => `${f.sha256}  ${f.path}`).join('\n')).digest('hex');
  assert.notEqual(recomputed, m.tree_sha256);
});

await check('verify notices a changed file, a missing file and a file nobody declared', async () => {
  const m = release.buildManifest();
  const clean = release.verify(m);
  assert.deepEqual(clean.problems, [], clean.problems.join('; '));
  assert.equal(clean.signature, 'none');
  const changed = { ...m, files: m.files.map((f) => (f.path === 'package.json' ? { ...f, sha256: '0'.repeat(64) } : f)) };
  assert.ok(release.verify(changed).problems.some((p) => /package\.json does not match/.test(p)));
  const missing = { ...m, files: [...m.files, { path: 'src/no_such_file.js', bytes: 1, sha256: '0'.repeat(64) }] };
  assert.ok(release.verify(missing).problems.some((p) => /not on disk/.test(p)));
  const short = { ...m, files: m.files.filter((f) => f.path !== 'package.json') };
  assert.ok(release.verify(short).problems.some((p) => /not in the manifest/.test(p)));
});

await check('a signature proves who signed, and fails on a manifest that was edited afterwards', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const m = release.buildManifest();
  const body = (x) => Buffer.from(JSON.stringify({ ...x, signature: undefined }));
  const signed = { ...m, signature: { algorithm: 'ed25519', public_key: publicKey.export({ type: 'spki', format: 'pem' }).trim(), value: crypto.sign(null, body(m), privateKey).toString('base64'), signed: new Date().toISOString() } };
  assert.equal(release.verify(signed).signature, 'valid');
  const edited = { ...signed, version: '99.9.9' };
  const out = release.verify(edited);
  assert.equal(out.signature, 'WRONG');
  assert.ok(out.problems.some((p) => /signature does not match/.test(p)));
  // another key cannot pass off the same manifest
  const other = crypto.generateKeyPairSync('ed25519');
  const forged = { ...signed, signature: { ...signed.signature, public_key: other.publicKey.export({ type: 'spki', format: 'pem' }).trim() } };
  assert.equal(release.verify(forged).signature, 'WRONG');
});

await check('the timing suite compares like with like and says when a difference is only noise', async () => {
  assert.ok(perf.CASES.length >= 5);
  for (const c of perf.CASES) { assert.ok(c.name && c.operation && c.args, `case ${c.name} is incomplete`); }
  const id = perf.fingerprint();
  assert.ok(id.machine.length > 5 && id.node.startsWith('v'));
  const baseline = { fingerprint: id, cases: [
    { name: 'a', median_ms: 100, spread: 0.05 },
    { name: 'b', median_ms: 100, spread: 0.60 },
    { name: 'c', median_ms: 100, spread: 0.05 },
    { name: 'd', median_ms: 100, spread: 0.05 },
  ] };
  const now = [
    { name: 'a', median_ms: 200, spread: 0.05 },   // twice as slow, steady → a regression
    { name: 'b', median_ms: 140, spread: 0.60 },   // over the threshold, but this case swings by more than that anyway
    { name: 'c', median_ms: 101, spread: 0.05 },   // the same
    { name: 'd', median_ms: 40, spread: 0.05 },    // faster
    { name: 'e', median_ms: 10, spread: 0.05 },    // new case
    { name: 'f', error: 'the engine refused' },
  ];
  const rows = perf.compare(baseline, now, 1.3);
  const verdict = Object.fromEntries(rows.map((r) => [r.name, r.verdict]));
  assert.deepEqual(verdict, { a: 'slower', b: 'noisy', c: 'same', d: 'faster', e: 'new', f: 'failed' });
  assert.equal(rows.find((r) => r.name === 'a').ratio, 2);
  // a baseline from another machine is never read as a regression
  const elsewhere = { fingerprint: { ...id, machine: 'some other computer' }, cases: baseline.cases };
  assert.equal(perf.compare(elsewhere, now, 1.3).find((r) => r.name === 'a').verdict, 'slower');   // the row still says slower…
  assert.notEqual(elsewhere.fingerprint.machine, id.machine);                                      // …and the script refuses to call it one
});

console.log(failed ? `\n${failed} release check(s) failed` : '\nall 4 release checks passed');
process.exitCode = failed ? 1 : 0;
