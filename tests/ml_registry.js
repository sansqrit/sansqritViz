// A model is registered with its splits hashed, its seed kept and its limits written down; it is
// served only after a named person approves it, and only while the inputs still look familiar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry, splitHash, binsOf, psi, DRIFT } from '../src/ml/registry.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-reg-'));
const seeded = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
const rows = (n, from, random) => Array.from({ length: n }, (_, i) => ({ id: `${from}-${i}`, depth: Math.round(10 + random() * 20), error: Number((0.01 + random() * 0.02).toFixed(5)) }));

const CARD = {
  what: 'A small model that guesses how long a circuit will take from its depth and error rate.',
  not: 'Not a cost model for any real backend: it has seen one machine\u2019s worth of made-up rows.',
  how: 'Held-out rows, hashed, with the seed recorded. node tests/ml_registry.js re-runs it.',
};

check('a model goes on the register with its splits hashed and its seed kept', () => {
  const registry = createRegistry(path.join(dir, 'models.json'));
  const random = seeded(5);
  const train = rows(200, 'train', random), test = rows(60, 'test', random);
  const model = registry.register({ name: 'runtime-guess', version: '1.0.0', train, test, features: ['depth', 'error'], seed: 5, metrics: { mae: 0.12 }, card: CARD, trainedBy: 'the test' });
  assert.equal(model.id, 'runtime-guess@1.0.0');
  assert.equal(model.seed, 5);
  assert.equal(model.splits.train.rows, 200);
  assert.equal(model.splits.test.hash, splitHash(test));
  assert.notEqual(model.splits.train.hash, model.splits.test.hash);
  // the order the rows were listed in does not change the hash; the rows themselves do
  assert.equal(splitHash([...test].reverse()), model.splits.test.hash);
  assert.notEqual(splitHash(test.slice(1)), model.splits.test.hash);
  assert.equal(model.approval.state, 'not approved');
  assert.ok(model.digest.length === 64);
  assert.deepEqual(registry.list().map((m) => m.state), ['not approved']);
  assert.throws(() => registry.register({ name: 'runtime-guess', version: '1.0.0', train, test, seed: 5, card: CARD }), /already on the register/);
});

check('overlapping splits are refused, and so is a card with nothing in it', () => {
  const registry = createRegistry(path.join(dir, 'refused.json'));
  const random = seeded(9);
  const all = rows(100, 'row', random);
  assert.throws(() => registry.register({ name: 'leaky', train: all.slice(0, 80), test: all.slice(60), seed: 1, card: CARD }), /are in both splits/);
  assert.throws(() => registry.register({ name: 'leaky', train: all.slice(0, 80), test: all.slice(60), seed: 1, card: CARD }), /not a measurement/);
  assert.throws(() => registry.register({ name: 'no card', train: all.slice(0, 80), test: all.slice(80), seed: 1, card: { what: 'a model of how long a circuit takes' } }), /needs "not"/);
  assert.throws(() => registry.register({ name: 'thin card', train: all.slice(0, 80), test: all.slice(80), seed: 1, card: { what: 'short' } }), /needs "what"/);
  assert.throws(() => registry.register({ name: 'no seed', train: all.slice(0, 80), test: all.slice(80), card: CARD }), /needs the seed/);
  assert.throws(() => registry.register({ name: 'no test', train: all, test: [], seed: 1, card: CARD }), /not a score/);
  assert.equal(registry.list().length, 0, 'nothing was half-registered on the way');
});

check('nothing is served until a named person approves it', () => {
  const registry = createRegistry(path.join(dir, 'approve.json'));
  const random = seeded(11);
  registry.register({ name: 'runtime-guess', train: rows(200, 'train', random), test: rows(60, 'test', random), features: ['depth'], seed: 11, card: CARD });
  assert.equal(registry.canServe('runtime-guess@1.0.0').ok, false);
  assert.match(registry.canServe('runtime-guess@1.0.0').why, /is not approved/);
  assert.match(registry.canServe('nothing@1.0.0').why, /there is no nothing@1.0.0/);
  assert.throws(() => registry.approve('runtime-guess@1.0.0', {}), /has to be by someone/);

  const approval = registry.approve('runtime-guess@1.0.0', { by: 'a named reviewer', note: 'checked the held-out score' });
  assert.equal(approval.state, 'approved');
  assert.equal(approval.by, 'a named reviewer');
  assert.ok(approval.at);
  assert.equal(registry.canServe('runtime-guess@1.0.0').ok, true);
  assert.match(registry.canServe('runtime-guess@1.0.0').why, /approved by a named reviewer/);

  // withdrawing says who and why, and serving stops at once
  registry.withdraw('runtime-guess@1.0.0', { by: 'the same reviewer', why: 'the training data turned out to be wrong' });
  const after = registry.canServe('runtime-guess@1.0.0');
  assert.equal(after.ok, false);
  assert.match(after.why, /withdrawn.*training data turned out to be wrong/);
});

check('a record edited by hand stops being usable, and says why', () => {
  const file = path.join(dir, 'tamper.json');
  const registry = createRegistry(file);
  const random = seeded(13);
  registry.register({ name: 'runtime-guess', train: rows(200, 'train', random), test: rows(60, 'test', random), features: ['depth'], seed: 13, metrics: { mae: 0.2 }, card: CARD });
  registry.approve('runtime-guess@1.0.0', { by: 'a reviewer' });
  assert.equal(registry.canServe('runtime-guess@1.0.0').ok, true);
  // someone improves the score in the file
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  state.models[0].metrics.mae = 0.01;
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
  const verdict = registry.canServe('runtime-guess@1.0.0');
  assert.equal(verdict.ok, false);
  assert.match(verdict.why, /does not match its own digest/);
  assert.throws(() => registry.approve('runtime-guess@1.0.0', { by: 'someone' }), /will not be approved in that state/);
});

check('drift is measured, and the wording does not overclaim what it means', () => {
  const registry = createRegistry(path.join(dir, 'drift.json'));
  const random = seeded(17);
  const train = rows(400, 'train', random);
  registry.register({ name: 'runtime-guess', train, test: rows(100, 'test', random), features: ['depth', 'error'], seed: 17, card: CARD });
  registry.approve('runtime-guess@1.0.0', { by: 'a reviewer' });

  // more rows from the same distribution: familiar
  const familiar = rows(300, 'new', seeded(23));
  const quiet = registry.drift('runtime-guess@1.0.0', familiar);
  assert.equal(quiet.drifted, false, JSON.stringify(quiet.perFeature));
  assert.ok(quiet.worstPsi < DRIFT.some);
  assert.match(quiet.reading, /which is not the same as the model being right/);
  assert.equal(registry.canServe('runtime-guess@1.0.0', familiar).ok, true);

  // deeper circuits than anything it trained on
  const shifted = familiar.map((r) => ({ ...r, depth: r.depth + 25 }));
  const moved = registry.drift('runtime-guess@1.0.0', shifted);
  assert.equal(moved.drifted, true);
  assert.equal(moved.worst, 'depth');
  assert.ok(moved.worstPsi > DRIFT.some);
  assert.match(moved.reading, /that is a reason to look, not proof the model is wrong/);
  const refused = registry.canServe('runtime-guess@1.0.0', shifted);
  assert.equal(refused.ok, false);
  assert.ok(refused.drift.perFeature.length === 2);
  // the arithmetic itself, on a case with a known answer
  const bins = binsOf(Array.from({ length: 100 }, (_, i) => i));
  assert.equal(bins.share.length, bins.edges.length + 1);
  assert.ok(Math.abs(bins.share.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  assert.ok(psi(bins.share, bins.edges, Array.from({ length: 100 }, (_, i) => i)).psi < 0.01, 'the same data against itself has no drift');
  assert.ok(psi(bins.share, bins.edges, Array.from({ length: 100 }, (_, i) => i + 200)).psi > 1, 'and data from somewhere else has a great deal');
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} registry checks failed` : 'all 5 model registry checks passed');
process.exitCode = failures ? 1 : 0;
