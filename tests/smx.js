// A container whose chunks are named by their own bytes, and a token that carries a recipe and
// nothing else — checked by trying to put data and secrets into one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeStore, readStore, recipeToken, readRecipeToken, secretsIn, VERSION, LIMITS, MAGIC } from '../src/store/smx.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-smx-'));
const file = (n) => path.join(dir, n);
const matrix = Float64Array.from({ length: 1024 }, (_, i) => Math.sin(i / 7));

check('a store holds what was put in it, and says what it is from its first bytes', () => {
  const out = writeStore(file('a.smx'), {
    name: 'a small matrix and its notes',
    chunks: [
      { role: 'matrix', bytes: Buffer.from(matrix.buffer) },
      { role: 'about', json: { rows: 32, columns: 32, made: 'by the test' } },
    ],
  });
  assert.equal(out.manifest.version, VERSION);
  assert.ok(out.bytes > 0);
  const head = fs.readFileSync(file('a.smx')).subarray(0, 4);
  assert.ok(head.equals(MAGIC), 'the file says what it is in its first four bytes');

  const store = readStore(file('a.smx'));
  assert.equal(store.version, VERSION);
  assert.deepEqual(store.roles, ['matrix', 'about']);
  assert.deepEqual(store.jsonOf('about'), { rows: 32, columns: 32, made: 'by the test' });
  const back = new Float64Array(Uint8Array.from(store.bytesOf('matrix')).buffer);
  assert.equal(back.length, matrix.length);
  for (let i = 0; i < matrix.length; i++) assert.equal(back[i], matrix[i], `value ${i} came back as it went in`);
  assert.equal(store.verify().ok, true);
  assert.match(store.verify().reading, /All 2 chunk\(s\) match/);
  assert.throws(() => store.bytesOf('nothing'), /has no "nothing"/);
});

check('the same bytes are stored once, however many times they are handed in', () => {
  const same = Buffer.from('the same bytes exactly');
  const out = writeStore(file('b.smx'), {
    name: 'repeats',
    chunks: [{ role: 'one', bytes: same }, { role: 'two', bytes: same }, { role: 'three', bytes: same }, { role: 'other', bytes: Buffer.from('different') }],
  });
  assert.equal(out.manifest.totalChunks, 4);
  assert.equal(out.manifest.uniqueChunks, 2, 'three identical chunks are one chunk on disk');
  const store = readStore(file('b.smx'));
  for (const role of ['one', 'two', 'three']) assert.equal(store.bytesOf(role).toString(), 'the same bytes exactly');
  assert.equal(store.bytesOf('other').toString(), 'different');
  assert.match(out.reading, /stored once/);
});

check('a file that has changed does not open, and neither does one from another version', () => {
  writeStore(file('c.smx'), { name: 'to be damaged', chunks: [{ role: 'data', bytes: Buffer.alloc(4096, 7) }], compress: false });
  const bytes = fs.readFileSync(file('c.smx'));
  bytes[bytes.length - 50] ^= 0xff;                       // one bit, in the middle of a chunk
  fs.writeFileSync(file('damaged.smx'), bytes);
  const store = readStore(file('damaged.smx'));
  assert.throws(() => store.bytesOf('data'), /does not match its digest/);
  assert.throws(() => store.bytesOf('data'), /refused rather than repaired/);
  const verdict = store.verify();
  assert.equal(verdict.ok, false);
  assert.equal(verdict.problems.length, 1);

  // a version this reader does not know is named, not guessed at
  const future = Buffer.from(fs.readFileSync(file('c.smx')));
  future.writeUInt32BE(2, 4);
  fs.writeFileSync(file('future.smx'), future);
  assert.throws(() => readStore(file('future.smx')), /is version 2 and this reader knows version 1/);
  fs.writeFileSync(file('not.smx'), Buffer.from('this is just a text file'));
  assert.throws(() => readStore(file('not.smx')), /is not an SMX store/);
});

check('a token carries a recipe and a reference, and refuses to carry anything else', () => {
  const store = writeStore(file('d.smx'), { name: 'the thing the token points at', chunks: [{ role: 'matrix', bytes: Buffer.from(matrix.buffer) }] });
  const made = recipeToken({ op: 'matrix_power', args: { power: 8, tolerance: 1e-9 }, note: 'the eighth power' }, { of: store.digest });
  assert.ok(made.length < 256, `${made.length} characters is short enough to paste or photograph`);
  assert.match(made.token, /^sqv1\./);
  const read = readRecipeToken(made.token);
  assert.equal(read.op, 'matrix_power');
  assert.deepEqual(read.args, { power: 8, tolerance: 1e-9 });
  assert.equal(read.of, store.digest, 'it refers to the store by digest rather than carrying it');
  assert.ok(!made.token.includes('matrix_power'), 'the token is not plain text to read off a screen');

  // the data itself cannot be put in one
  assert.throws(() => recipeToken({ op: 'load', args: { rows: Array.from({ length: 400 }, (_, i) => i) } }), /A token carries a recipe or a reference, never the data/);
  // nor can a secret, by name or by shape
  assert.throws(() => recipeToken({ op: 'run', args: { api_key: 'abc' } }), /named like a secret/);
  assert.throws(() => recipeToken({ op: 'run', args: { ibm: { token: 'x' } } }), /named like a secret/);
  assert.throws(() => recipeToken({ op: 'run', args: { value: 'sk-ABCDEFGHIJKLMNOPQRSTUVWX' } }), /looks like a key or a token/);
  assert.throws(() => recipeToken({ args: {} }), /does not say what to run/);
  assert.deepEqual(secretsIn({ fine: 1, nested: { password: 'x' } }), ['"nested.password" is named like a secret']);

  // and a token somebody edited does not open
  const broken = made.token.slice(0, -1) + (made.token.endsWith('a') ? 'b' : 'a');
  assert.throws(() => readRecipeToken(broken), /has been changed since it was made|damaged/);
  assert.throws(() => readRecipeToken('hello'), /not a recipe token/);
  assert.ok(LIMITS.recipeBytes < LIMITS.token);
});

check('a store and a token travel together: the token names the store it belongs to', () => {
  const first = writeStore(file('e1.smx'), { name: 'first', chunks: [{ role: 'data', json: { n: 1 } }] });
  const second = writeStore(file('e2.smx'), { name: 'second', chunks: [{ role: 'data', json: { n: 2 } }] });
  assert.notEqual(first.digest, second.digest);
  const token = recipeToken({ op: 'summarise', args: { over: 'data' } }, { of: first.digest });
  const asked = readRecipeToken(token.token);
  assert.equal(asked.of, first.digest);
  assert.notEqual(asked.of, second.digest, 'the token cannot be pointed at a different store by accident');
  // the check a reader makes before using the store it was handed
  const handed = readStore(file('e2.smx'));
  assert.equal(handed.digest === asked.of, false, 'and a reader can tell that this is not the store the token meant');
  assert.equal(readStore(file('e1.smx')).digest, asked.of);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} store checks failed` : 'all 5 store and token checks passed');
process.exitCode = failures ? 1 : 0;
