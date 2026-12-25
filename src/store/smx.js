/**
 * SMX: one file that holds a matrix, a state or a result set, and a token that holds none of it.
 *
 * Two things people confuse, kept apart here on purpose:
 *
 *   The store is a container. Magic bytes, a version, a manifest, then content-addressed chunks.
 *   Every chunk is named by the SHA-256 of its own bytes, so writing the same chunk twice stores it
 *   once, and reading it back checks the digest before handing it over. A file whose bytes have
 *   changed is refused, not repaired: a matrix that is quietly one bit different is worse than one
 *   that will not open.
 *
 *   The token is a recipe. It carries how to make the thing — the operation, its parameters, the
 *   digest of the store it came from — and never the thing itself, never a key, never a credential.
 *   That is enforced rather than documented: `recipeToken` measures what it is given, refuses
 *   anything over the limit, and refuses any field whose name or value looks like a secret. A token
 *   you can paste into a chat message must be safe to paste into a chat message.
 *
 * The format is versioned from the first byte, so a reader that does not know version 2 says so by
 * name instead of reading version 2 as a damaged version 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const MAGIC = Buffer.from('SMX1');
export const VERSION = 1;
export const LIMITS = { token: 512, recipeBytes: 400, chunk: 64 * 1024 * 1024 };

const digestOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

/**
 * Write a store.
 *
 * @param {object} options
 *   name     what this is
 *   chunks   [{ role, bytes | json, compress }] — role is how a reader asks for it
 */
export function writeStore(file, { name, chunks = [], note = '', compress = true } = {}) {
  if (!name) throw new Error('a store needs a name: a file nobody can identify is a file nobody keeps');
  const stored = new Map();          // digest → { bytes, offset, length, compressed, plain }
  const index = [];
  for (const chunk of chunks) {
    const plain = chunk.bytes !== undefined ? Buffer.from(chunk.bytes) : Buffer.from(JSON.stringify(chunk.json));
    if (plain.length > LIMITS.chunk) throw new Error(`chunk "${chunk.role}" is ${plain.length} bytes, over the ${LIMITS.chunk}-byte limit for one chunk`);
    const digest = digestOf(plain);
    const useZip = chunk.compress ?? compress;
    if (!stored.has(digest)) stored.set(digest, { plain, bytes: useZip ? zlib.gzipSync(plain) : plain, compressed: !!useZip });
    index.push({ role: chunk.role, digest, bytes: plain.length, kind: chunk.json !== undefined ? 'json' : 'bytes' });
  }
  let offset = 0;
  const body = [];
  const placed = [];
  for (const [digest, held] of stored) {
    placed.push({ digest, at: offset, length: held.bytes.length, plain: held.plain.length, compressed: held.compressed });
    body.push(held.bytes);
    offset += held.bytes.length;
  }
  const manifest = {
    version: VERSION, name, note,
    written: new Date().toISOString(),
    index, chunks: placed,
    uniqueChunks: placed.length, totalChunks: index.length,
  };
  const header = Buffer.from(JSON.stringify(manifest));
  const out = Buffer.concat([MAGIC, u32(VERSION), u32(header.length), header, ...body]);
  const temp = `${file}.${process.pid}.part`;
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(temp, out);
  fs.renameSync(temp, file);         // whole or not at all
  return {
    file, digest: digestOf(out), bytes: out.length,
    manifest,
    reading: `${index.length} chunk(s) written as ${placed.length} unique one(s) in ${out.length} bytes; identical chunks are stored once and every one is named by the digest of its own bytes.`,
  };
}

/** Open a store. Nothing comes out of it that does not match the digest it was filed under. */
export function readStore(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 12 || !bytes.subarray(0, 4).equals(MAGIC)) throw new Error(`${path.basename(file)} is not an SMX store: it does not start with the right bytes.`);
  const version = bytes.readUInt32BE(4);
  if (version !== VERSION) throw new Error(`${path.basename(file)} is version ${version} and this reader knows version ${VERSION}. It is refused rather than read as something it is not.`);
  const headerLength = bytes.readUInt32BE(8);
  let manifest;
  try { manifest = JSON.parse(bytes.subarray(12, 12 + headerLength).toString('utf8')); }
  catch (e) { throw new Error(`the manifest of ${path.basename(file)} is damaged: ${e.message}`); }
  const base = 12 + headerLength;
  const at = new Map(manifest.chunks.map((c) => [c.digest, c]));

  const take = (digest) => {
    const where = at.get(digest);
    if (!where) throw new Error(`this store has no chunk ${digest.slice(0, 12)}…`);
    const raw = bytes.subarray(base + where.at, base + where.at + where.length);
    const plain = where.compressed ? zlib.gunzipSync(raw) : raw;
    const found = digestOf(plain);
    if (found !== digest) throw new Error(`chunk ${digest.slice(0, 12)}… does not match its digest (found ${found.slice(0, 12)}…). The file has changed since it was written; it is refused rather than repaired.`);
    return plain;
  };

  return {
    version, manifest,
    digest: digestOf(bytes),
    roles: manifest.index.map((i) => i.role),
    bytesOf: (role) => {
      const entry = manifest.index.find((i) => i.role === role);
      if (!entry) throw new Error(`this store has no "${role}". It has: ${manifest.index.map((i) => i.role).join(', ')}.`);
      return take(entry.digest);
    },
    jsonOf(role) { return JSON.parse(this.bytesOf(role).toString('utf8')); },
    verify() {
      const problems = [];
      for (const entry of manifest.index) {
        try { take(entry.digest); } catch (e) { problems.push(`${entry.role}: ${e.message}`); }
      }
      return { ok: problems.length === 0, problems, checked: manifest.index.length, reading: problems.length ? `${problems.length} of ${manifest.index.length} chunk(s) do not match what was written.` : `All ${manifest.index.length} chunk(s) match the digests they were filed under.` };
    },
  };
}

const SECRET_NAMES = /(^|[_-])(key|token|secret|password|passwd|credential|cookie|authorization|api[_-]?key|crn)([_-]|$)/i;
const SECRET_VALUES = [/^sk-[A-Za-z0-9]{16,}/, /^gh[pousr]_[A-Za-z0-9]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /^[A-Za-z0-9+/]{40,}={0,2}$/];
/** A digest is a name for public bytes, not a secret, and this is what one looks like. */
const DIGEST = /^[a-f0-9]{32,128}$/;
const PUBLIC_NAMES = new Set(['of', 'digest', 'sha256', 'checksum']);

/** Everything in a recipe that must not be there. Returns the reasons, in words. */
export function secretsIn(value, trail = '') {
  const found = [];
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      const here = trail ? `${trail}.${key}` : key;
      if (PUBLIC_NAMES.has(key) && typeof inner === 'string' && DIGEST.test(inner)) continue;   // a digest names public bytes
      if (SECRET_NAMES.test(key)) found.push(`"${here}" is named like a secret`);
      found.push(...secretsIn(inner, here));
    }
    return found;
  }
  if (typeof value === 'string') {
    if (DIGEST.test(value)) return found;
    for (const pattern of SECRET_VALUES) if (pattern.test(value)) { found.push(`the value at "${trail || 'the recipe'}" looks like a key or a token`); break; }
  }
  return found;
}

/**
 * A token someone can paste anywhere: it says how to make a thing, and holds none of it.
 * `recipe` is the operation and its parameters; `of` is the digest of the store it refers to.
 */
export function recipeToken(recipe, { of = null } = {}) {
  if (!recipe || typeof recipe !== 'object' || !recipe.op) throw new Error('a recipe needs at least an "op": a token that does not say what to run is not a recipe.');
  const secrets = secretsIn(recipe);
  if (secrets.length) throw new Error(`this recipe carries something that must not travel in a token: ${secrets.join('; ')}. A token is pasted into chat messages and photographed off screens.`);
  const payload = { v: VERSION, op: recipe.op, args: recipe.args || {}, ...(of ? { of } : {}), ...(recipe.note ? { note: String(recipe.note).slice(0, 80) } : {}) };
  const json = Buffer.from(JSON.stringify(payload));
  if (json.length > LIMITS.recipeBytes) throw new Error(`this recipe is ${json.length} bytes and a token holds ${LIMITS.recipeBytes}. A token carries a recipe or a reference, never the data: put the data in a store and reference its digest.`);
  const body = zlib.gzipSync(json, { level: 9 }).toString('base64url');
  const token = `sqv1.${body}.${digestOf(json).slice(0, 8)}`;
  if (token.length > LIMITS.token) throw new Error(`the token came out at ${token.length} characters, over the ${LIMITS.token} a token may be.`);
  return { token, length: token.length, payload, reading: `${token.length} characters, carrying ${Object.keys(payload.args).length} parameter(s)${of ? ' and the digest of the store it refers to' : ''} — and no data of any kind.` };
}

/** Read a token back. A token that has been edited does not open. */
export function readRecipeToken(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3 || parts[0] !== 'sqv1') throw new Error('that is not a recipe token: it should look like sqv1.<body>.<check>');
  let json;
  try { json = zlib.gunzipSync(Buffer.from(parts[1], 'base64url')); }
  catch { throw new Error('the body of that token is damaged and cannot be read.'); }
  if (digestOf(json).slice(0, 8) !== parts[2]) throw new Error('that token has been changed since it was made: the check at the end does not match its body.');
  const payload = JSON.parse(json.toString('utf8'));
  if (payload.v !== VERSION) throw new Error(`that token is version ${payload.v} and this reader knows version ${VERSION}.`);
  const secrets = secretsIn(payload);
  if (secrets.length) throw new Error(`that token carries something that should never have been put in one: ${secrets.join('; ')}`);
  return payload;
}
