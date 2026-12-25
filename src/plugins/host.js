/**
 * Running somebody else's code: signed first, then fenced in, and never on trust.
 *
 * A plugin system is a way of inviting code you did not write onto a machine you care about. Two
 * questions have to be answered before it runs, and they are different questions:
 *
 *   Who wrote this, and is it what they wrote?  An Ed25519 signature over a manifest of every
 *   file's digest. An unsigned folder is refused; a folder signed by a key this host has not been
 *   told to trust is refused; a folder where one byte of one file has changed since signing is
 *   refused, by file name.
 *
 *   What can it reach while it runs?  It runs in a child process under Node's permission model,
 *   with reading allowed only inside its own folder and a small inbox, writing allowed only in a
 *   folder made for it, and child processes, workers and native addons denied outright. It gets
 *   its input on stdin and answers on stdout; it is killed at a deadline.
 *
 * What this does NOT stop, said plainly because a sandbox people misread is worse than none:
 *   • the network. Node's permission model does not cover sockets, so a plugin can still make
 *     requests. Run the host on a machine where that is acceptable, or block it outside Node.
 *   • time and memory beyond the deadline and whatever the operating system enforces.
 *   • anything the input itself hands over. Give a plugin only the data it needs.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const MANIFEST = 'plugin.json';
export const SIGNATURE = 'plugin.sig';
export const LIMITS = { timeoutMs: 5000, outputBytes: 1 << 20 };

const digestOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

const filesOf = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return filesOf(full, base);
  if (!entry.isFile()) return [];
  const relative = path.relative(base, full).split(path.sep).join('/');
  return relative === SIGNATURE ? [] : [relative];
}).sort();

/** A key pair for signing plugins. The private key never leaves whoever makes it. */
export function newKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    fingerprint: digestOf(publicKey.export({ type: 'spki', format: 'der' })).slice(0, 16),
  };
}

export const fingerprintOf = (publicKeyPem) => digestOf(crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' })).slice(0, 16);

/** Sign a folder: a manifest of every file's digest, and an Ed25519 signature over that manifest. */
export function signPlugin(dir, { privateKey, publicKey, name, version = '1.0.0', entry = 'index.mjs', about = '' }) {
  if (!fs.existsSync(path.join(dir, entry))) throw new Error(`${entry} is not in ${dir}: a plugin needs the file it starts at`);
  const files = filesOf(dir).filter((f) => f !== MANIFEST);
  const manifest = {
    name: name || path.basename(dir), version, entry, about,
    signedAt: new Date().toISOString(),
    publicKey: publicKey.toString(),
    fingerprint: fingerprintOf(publicKey),
    files: files.map((relative) => ({ relative, digest: digestOf(fs.readFileSync(path.join(dir, relative))) })),
  };
  const bytes = Buffer.from(JSON.stringify(manifest));
  fs.writeFileSync(path.join(dir, MANIFEST), bytes);
  const signature = crypto.sign(null, bytes, crypto.createPrivateKey(privateKey));
  fs.writeFileSync(path.join(dir, SIGNATURE), signature.toString('base64'));
  return { manifest, signature: signature.toString('base64'), files: files.length };
}

/**
 * Check a folder before anything in it runs.
 * `trust` is the list of public keys this host accepts. An empty list trusts nothing, on purpose.
 */
export function verifyPlugin(dir, { trust = [] } = {}) {
  const problems = [];
  const manifestPath = path.join(dir, MANIFEST), signaturePath = path.join(dir, SIGNATURE);
  if (!fs.existsSync(manifestPath) || !fs.existsSync(signaturePath)) {
    return { ok: false, problems: ['this folder is not signed: it has no manifest and signature'], reading: 'Refused: unsigned. This host does not run code that nobody has put their name to.' };
  }
  const bytes = fs.readFileSync(manifestPath);
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch (e) { return { ok: false, problems: [`the manifest is damaged: ${e.message}`], reading: 'Refused: the manifest cannot be read.' }; }

  const trusted = trust.map((key) => fingerprintOf(key));
  if (!trusted.includes(manifest.fingerprint)) problems.push(`this plugin is signed by ${manifest.fingerprint}, which is not a key this host trusts${trusted.length ? ` (it trusts ${trusted.join(', ')})` : ' — it trusts no keys at all'}`);

  let signatureOk = false;
  try { signatureOk = crypto.verify(null, bytes, crypto.createPublicKey(manifest.publicKey), Buffer.from(fs.readFileSync(signaturePath, 'utf8'), 'base64')); }
  catch (e) { problems.push(`the signature could not be checked: ${e.message}`); }
  if (!signatureOk) problems.push('the signature does not match the manifest: the manifest has been changed since it was signed');

  const onDisk = new Set(filesOf(dir).filter((f) => f !== MANIFEST));
  for (const file of manifest.files || []) {
    const full = path.join(dir, file.relative);
    if (!fs.existsSync(full)) { problems.push(`${file.relative} is in the manifest and not in the folder`); continue; }
    onDisk.delete(file.relative);
    if (digestOf(fs.readFileSync(full)) !== file.digest) problems.push(`${file.relative} has changed since it was signed`);
  }
  for (const extra of onDisk) problems.push(`${extra} is in the folder and not in the manifest: it was added after signing`);

  return {
    ok: problems.length === 0,
    manifest, problems,
    signedBy: manifest.fingerprint,
    reading: problems.length === 0
      ? `${manifest.name} ${manifest.version}, signed by ${manifest.fingerprint}, ${manifest.files.length} file(s) all matching what was signed.`
      : `Refused: ${problems.join('; ')}`,
  };
}

/**
 * Run a verified plugin in a child process that cannot reach the rest of the machine.
 * Returns whatever JSON it writes to stdout.
 */
export async function runPlugin(dir, { input = {}, trust = [], timeoutMs = LIMITS.timeoutMs, writeTo = null, node = process.execPath } = {}) {
  const verdict = verifyPlugin(dir, { trust });
  if (!verdict.ok) throw new Error(`this plugin will not be run. ${verdict.reading}`);
  const entry = path.join(dir, verdict.manifest.entry);
  const args = [
    '--permission',
    `--allow-fs-read=${path.resolve(dir)}${path.sep}*`,
    ...(writeTo ? [`--allow-fs-write=${path.resolve(writeTo)}${path.sep}*`, `--allow-fs-read=${path.resolve(writeTo)}${path.sep}*`] : []),
    '--disallow-code-generation-from-strings',
    entry,
  ];
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(node, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH } });
    let out = '', err = '', tooMuch = false;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${verdict.manifest.name} did not finish in ${timeoutMs} ms and was stopped.`)); }, timeoutMs);
    child.stdout.on('data', (d) => {
      out += d.toString();
      if (out.length > LIMITS.outputBytes && !tooMuch) { tooMuch = true; child.kill('SIGKILL'); clearTimeout(timer); reject(new Error(`${verdict.manifest.name} wrote more than ${LIMITS.outputBytes} bytes and was stopped.`)); }
    });
    child.stderr.on('data', (d) => { err += d.toString().slice(0, 4000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (tooMuch) return;
      if (code !== 0) return reject(new Error(`${verdict.manifest.name} stopped with code ${code}${err ? `: ${err.trim().split('\n').slice(-3).join(' ')}` : ''}`));
      try { resolve({ plugin: verdict.manifest.name, signedBy: verdict.signedBy, milliseconds: Date.now() - started, result: JSON.parse(out || 'null'), stderr: err.trim() || null }); }
      catch (e) { reject(new Error(`${verdict.manifest.name} did not answer with JSON: ${out.slice(0, 200)}`)); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

/** What the fence does and does not stop, in the host's own words. */
export const SANDBOX = {
  stops: ['reading any file outside the plugin\u2019s own folder', 'writing anywhere except a folder given to it', 'starting a child process', 'starting a worker thread', 'loading a native addon', 'eval and new Function', 'running longer than the deadline', 'writing more output than the limit'],
  doesNotStop: ['network requests: Node\u2019s permission model does not cover sockets', 'memory use below whatever the operating system enforces', 'anything the input itself hands over'],
};
