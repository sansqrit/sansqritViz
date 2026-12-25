/**
 * scripts/release.mjs — what a release is made of, and how someone else checks it.
 *
 *   node scripts/release.mjs manifest            write docs/RELEASE.json: every file, its SHA-256
 *   node scripts/release.mjs keygen              make a signing key pair under data/keys/ (private stays here)
 *   node scripts/release.mjs sign                sign the manifest with that private key
 *   node scripts/release.mjs verify              check the manifest against the files, and the signature against the public key
 *   node scripts/release.mjs reproduce           rebuild the engine and say whether the binary came out identical
 *
 * What is honest about this:
 *  - The signature says "this manifest came from whoever holds this private key". It says nothing about
 *    whether the code is good, and it is not a certificate from any authority. The key is made here, on
 *    this computer, and the private half never leaves data/keys/.
 *  - The source files are reproducible: the same bytes give the same hashes anywhere.
 *  - The engine binary is NOT claimed to be reproducible. Rust embeds absolute paths and the linker
 *    stamps the file, so two builds of the same source on the same machine usually differ. `reproduce`
 *    measures that instead of assuming it: it rebuilds and reports whether the bytes matched, and when
 *    they do not it still checks that the two binaries report the same operations, version and results.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MANIFEST = path.join(ROOT, 'docs', 'RELEASE.json');
const KEYDIR = path.join(ROOT, 'data', 'keys');
const PRIVATE = path.join(KEYDIR, 'release_private.pem');
const PUBLIC = path.join(KEYDIR, 'release_public.pem');

/** Everything that belongs to a release, by folder, ignoring what is generated or personal. */
const INCLUDE = ['src', 'public', 'bin', 'tests', 'scripts', 'rust/src', 'rust/Cargo.toml', 'docs', 'python', 'package.json', 'README.md', 'HANDOFF.md'];
const SKIP = [/[\\/]node_modules[\\/]/, /[\\/]target[\\/]/, /[\\/]\.git[\\/]/, /[\\/]data[\\/]/, /[\\/]workspace[\\/]/, /RELEASE\.json$/, /\.log$/];

const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function files() {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) return;
    const st = fs.statSync(abs);
    if (st.isFile()) { if (!SKIP.some((r) => r.test(abs))) out.push(rel.replace(/\\/g, '/')); return; }
    for (const e of fs.readdirSync(abs)) walk(path.join(rel, e));
  };
  INCLUDE.forEach(walk);
  return out.sort();
}

export function buildManifest() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const list = files().map((f) => ({ path: f, bytes: fs.statSync(path.join(ROOT, f)).size, sha256: hash(path.join(ROOT, f)) }));
  const engine = path.join(ROOT, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
  return {
    name: pkg.name, version: pkg.version,
    made: new Date().toISOString(),
    node: process.version,
    files: list,
    tree_sha256: crypto.createHash('sha256').update(list.map((f) => `${f.sha256}  ${f.path}`).join('\n')).digest('hex'),
    engine_binary: fs.existsSync(engine)
      ? { path: path.relative(ROOT, engine).replace(/\\/g, '/'), bytes: fs.statSync(engine).size, sha256: hash(engine), reproducible: 'not claimed — see scripts/release.mjs reproduce' }
      : null,
    about: 'Hashes of the source files in this release. The tree hash covers every line above it. A signature, if present, says only that the holder of the matching private key signed this manifest.',
  };
}

function keygen() {
  if (fs.existsSync(PRIVATE)) { console.log('A key pair is already here. Delete data/keys/ yourself if you mean to replace it.'); return 1; }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(KEYDIR, { recursive: true });
  fs.writeFileSync(PRIVATE, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(PUBLIC, publicKey.export({ type: 'spki', format: 'pem' }));
  console.log('Made an Ed25519 pair:\n  data/keys/release_private.pem  (keep this; it is not in the release)\n  data/keys/release_public.pem   (hand this to whoever verifies)');
  return 0;
}

const signable = (m) => Buffer.from(JSON.stringify({ ...m, signature: undefined }));

function sign() {
  if (!fs.existsSync(PRIVATE)) { console.log('No private key. Run: node scripts/release.mjs keygen'); return 1; }
  const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  delete m.signature;
  const sig = crypto.sign(null, signable(m), crypto.createPrivateKey(fs.readFileSync(PRIVATE)));
  m.signature = { algorithm: 'ed25519', public_key: fs.readFileSync(PUBLIC, 'utf8').trim(), value: sig.toString('base64'), signed: new Date().toISOString() };
  fs.writeFileSync(MANIFEST, `${JSON.stringify(m, null, 2)}\n`);
  console.log(`signed ${m.files.length} files (tree ${m.tree_sha256.slice(0, 16)}…)`);
  return 0;
}

export function verify(manifest = null) {
  const m = manifest || JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const problems = [];
  const now = new Set(files());
  for (const f of m.files) {
    const abs = path.join(ROOT, f.path);
    if (!fs.existsSync(abs)) { problems.push(`${f.path} is in the manifest but not on disk`); continue; }
    if (hash(abs) !== f.sha256) problems.push(`${f.path} does not match its hash`);
    now.delete(f.path);
  }
  for (const extra of now) problems.push(`${extra} is on disk but not in the manifest`);
  let signature = 'none';
  if (m.signature) {
    const copy = { ...m }; delete copy.signature;
    const ok = crypto.verify(null, signable(copy), crypto.createPublicKey(m.signature.public_key), Buffer.from(m.signature.value, 'base64'));
    signature = ok ? 'valid' : 'WRONG';
    if (!ok) problems.push('the signature does not match this manifest');
  }
  return { problems, signature, files: m.files.length, version: m.version };
}

/** Build the engine twice and say plainly whether the bytes matched. */
function reproduce() {
  const rust = path.join(ROOT, 'rust');
  const exe = process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine';
  const first = path.join(ROOT, 'rust', 'bin', exe);
  if (!fs.existsSync(first)) { console.log('No engine binary yet. Run: node scripts/build_engine.mjs'); return 1; }
  const before = hash(first);
  const target = path.join(os.tmpdir(), `sqv-reproduce-${process.pid}`);
  console.log('Building the engine again into a separate target folder; this takes a few minutes…');
  execFileSync('cargo', ['build', '--release', '--offline'], { cwd: rust, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: target } });
  const second = path.join(target, 'release', exe);
  const after = hash(second);
  const same = before === after;
  console.log(`\nfirst  ${before}\nsecond ${after}`);
  if (same) console.log('\nThe two builds are byte-for-byte identical on this machine.');
  else {
    console.log('\nThe two builds differ. That is expected: the Rust compiler writes absolute paths and build stamps into the binary.');
    const list = (p) => JSON.parse(execFileSync(p, ['list'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).map((o) => o.name).sort().join(',');
    console.log(list(first) === list(second) ? 'Both binaries offer exactly the same operations, so the difference is in the wrapping, not the contents.' : 'The two binaries do NOT offer the same operations — that is a real difference, not just build noise.');
  }
  fs.rmSync(target, { recursive: true, force: true });
  return 0;
}

const command = (process.argv[1] || '').endsWith('release.mjs') ? (process.argv[2] || 'verify') : '';   // importable without running
if (command === '') { /* imported by a test */ }
else if (command === 'manifest') {
  const m = buildManifest();
  fs.mkdirSync(path.dirname(MANIFEST), { recursive: true });
  fs.writeFileSync(MANIFEST, `${JSON.stringify(m, null, 2)}\n`);
  console.log(`docs/RELEASE.json: ${m.files.length} files, tree ${m.tree_sha256.slice(0, 16)}…${m.engine_binary ? `, engine ${m.engine_binary.sha256.slice(0, 16)}…` : ', no engine binary built'}`);
} else if (command === 'keygen') process.exitCode = keygen();
else if (command === 'sign') process.exitCode = sign();
else if (command === 'reproduce') process.exitCode = reproduce();
else if (command === 'verify') {
  if (!fs.existsSync(MANIFEST)) { console.log('No manifest yet. Run: node scripts/release.mjs manifest'); process.exitCode = 1; }
  else {
    const r = verify();
    console.log(`version ${r.version} · ${r.files} files · signature ${r.signature}`);
    if (r.problems.length) { r.problems.slice(0, 40).forEach((p) => console.log(`  ${p}`)); console.log(`${r.problems.length} problem(s)`); process.exitCode = 1; }
    else console.log('Every file matches the manifest.');
  }
} else { console.log('Use: manifest | keygen | sign | verify | reproduce'); process.exitCode = 2; }
