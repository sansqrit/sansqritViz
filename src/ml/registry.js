/**
 * A register of models, and the four questions it will not let anyone skip.
 *
 *   Which rows did it learn from?   Each split is hashed, so "we evaluated on held-out data" is a
 *                                   checkable statement. Overlapping splits are refused outright:
 *                                   leakage is the single most common way a model's reported score
 *                                   turns out to be fiction.
 *   Can this be reproduced?         The seed and every input digest are part of the manifest, and
 *                                   the manifest is sealed with a digest of its own.
 *   What is it not?                 A model card with the limits written down, refused if empty.
 *   Who said it could be used?      Approval is a recorded act by a named person, not a default.
 *                                   `canServe` refuses an unapproved model, a drifted one, and one
 *                                   whose manifest no longer matches its own digest.
 *
 * Drift is measured with the population stability index over fixed bins taken from training. It is
 * a comparison of distributions and nothing more: it says the inputs have moved, not that the model
 * has become wrong, and the wording of every answer here keeps that distinction.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DRIFT = { none: 0.1, some: 0.25 };      // the usual PSI thresholds, named rather than magic

const digestOf = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

/** The digest of a split: the row keys, sorted, so the order they were listed in does not matter. */
export const splitHash = (rows, key = (r, i) => (r && r.id !== undefined ? r.id : i)) => digestOf(rows.map(key).map(String).sort().join('\n'));

/** Fixed bins from the training data, and the share of it that fell in each. */
export function binsOf(values, count = 10) {
  const numbers = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (numbers.length < count) throw new Error(`${numbers.length} value(s) is too few to describe a distribution in ${count} bins`);
  const edges = [];
  for (let i = 1; i < count; i++) edges.push(numbers[Math.floor((i * numbers.length) / count)]);
  const share = shareIn(numbers, edges);
  return { edges, share, n: numbers.length };
}

function shareIn(values, edges) {
  const counts = new Array(edges.length + 1).fill(0);
  for (const v of values) {
    let at = 0;
    while (at < edges.length && v >= edges[at]) at += 1;
    counts[at] += 1;
  }
  const total = values.length || 1;
  return counts.map((c) => c / total);
}

/** The population stability index between the training share and a new sample. */
export function psi(trainingShare, edges, sample) {
  const numbers = sample.filter((v) => typeof v === 'number' && Number.isFinite(v));
  const now = shareIn(numbers, edges);
  let total = 0;
  const perBin = [];
  for (let i = 0; i < trainingShare.length; i++) {
    const a = Math.max(trainingShare[i], 1e-6), b = Math.max(now[i], 1e-6);
    const part = (b - a) * Math.log(b / a);
    total += part;
    perBin.push({ bin: i, was: Number(a.toFixed(4)), now: Number(b.toFixed(4)), part: Number(part.toFixed(5)) });
  }
  return { psi: Number(total.toFixed(5)), perBin, n: numbers.length };
}

export function createRegistry(file) {
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { models: [] });
  const save = (state) => {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const temp = `${file}.${process.pid}.part`;
    fs.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n');
    fs.renameSync(temp, file);
  };
  const sealed = (manifest) => digestOf({ ...manifest, digest: undefined, approval: undefined });

  return {
    /** Put a model on the register. It is not approved, and nothing will serve it until it is. */
    register({ name, version = '1.0.0', train = [], test = [], features = [], seed, metrics = {}, card = {}, trainedBy = 'unnamed' }) {
      if (!name) throw new Error('a model needs a name');
      if (seed === undefined || seed === null) throw new Error('a model needs the seed it was trained with, or nobody can reproduce it');
      if (!train.length || !test.length) throw new Error('a model needs both a training split and a test split: a score on the rows it learned from is not a score');
      for (const needed of ['what', 'not', 'how']) {
        if (!card[needed] || String(card[needed]).length < 10) throw new Error(`the model card needs "${needed}": what it is, what it is not, and how it was checked. An empty card is how a model ends up used for something it was never meant for.`);
      }
      const key = (r, i) => (r && r.id !== undefined ? r.id : i);
      const trainKeys = new Set(train.map((r, i) => String(key(r, i))));
      const overlap = test.map((r, i) => String(key(r, i))).filter((k) => trainKeys.has(k));
      if (overlap.length) throw new Error(`${overlap.length} row(s) are in both splits (${overlap.slice(0, 3).join(', ')}…). This is refused: a test score measured on training rows is not a measurement.`);

      const distributions = {};
      for (const feature of features) {
        const values = train.map((r) => r[feature]).filter((v) => typeof v === 'number');
        if (values.length < 10) throw new Error(`"${feature}" has ${values.length} number(s) in the training split: too few to compare against later`);
        distributions[feature] = binsOf(values);
      }
      const manifest = {
        id: `${name}@${version}`, name, version, seed, trainedBy,
        at: new Date().toISOString(),
        splits: {
          train: { rows: train.length, hash: splitHash(train, key) },
          test: { rows: test.length, hash: splitHash(test, key) },
        },
        features, distributions, metrics,
        card: { ...card },
        approval: { state: 'not approved', by: null, at: null, note: null },
      };
      manifest.digest = sealed(manifest);
      const state = load();
      if (state.models.some((m) => m.id === manifest.id)) throw new Error(`${manifest.id} is already on the register. Versions are not overwritten: give it a new version.`);
      state.models.push(manifest);
      save(state);
      return manifest;
    },

    get(id) { return load().models.find((m) => m.id === id) || null; },
    list() { return load().models.map((m) => ({ id: m.id, state: m.approval.state, metrics: m.metrics, at: m.at })); },

    /** Approval is an act by someone, recorded. There is no way to approve anonymously. */
    approve(id, { by, note = '' } = {}) {
      if (!by) throw new Error('approval has to be by someone: a name goes in the record');
      const state = load();
      const model = state.models.find((m) => m.id === id);
      if (!model) throw new Error(`there is no ${id} on the register`);
      if (sealed(model) !== model.digest) throw new Error(`${id} does not match its own digest: the record has been edited since it was written, and it will not be approved in that state.`);
      model.approval = { state: 'approved', by, at: new Date().toISOString(), note };
      save(state);
      return model.approval;
    },

    withdraw(id, { by, why }) {
      if (!by || !why) throw new Error('withdrawing a model needs a name and a reason');
      const state = load();
      const model = state.models.find((m) => m.id === id);
      if (!model) throw new Error(`there is no ${id} on the register`);
      model.approval = { state: 'withdrawn', by, at: new Date().toISOString(), note: why };
      save(state);
      return model.approval;
    },

    /** Have the inputs moved since training? A distribution answer, not a verdict on the model. */
    drift(id, sample) {
      const model = this.get(id);
      if (!model) throw new Error(`there is no ${id} on the register`);
      const perFeature = [];
      for (const feature of model.features) {
        const held = model.distributions[feature];
        const out = psi(held.share, held.edges, sample.map((r) => r[feature]));
        perFeature.push({
          feature, psi: out.psi, n: out.n,
          verdict: out.psi < DRIFT.none ? 'unchanged' : out.psi < DRIFT.some ? 'moved a little' : 'moved',
        });
      }
      const worst = perFeature.reduce((a, b) => (b.psi > a.psi ? b : a), { psi: -1, feature: null });
      return {
        id, perFeature, worst: worst.feature, worstPsi: worst.psi,
        drifted: worst.psi >= DRIFT.some,
        reading: worst.psi >= DRIFT.some
          ? `"${worst.feature}" has moved (PSI ${worst.psi}, over ${DRIFT.some}). The inputs are not the ones this model was trained on; that is a reason to look, not proof the model is wrong.`
          : `No feature has moved far from training (worst: "${worst.feature}" at PSI ${worst.psi}). This says the inputs look familiar, which is not the same as the model being right.`,
      };
    },

    /** The gate: approved, unchanged, and the inputs still look like the ones it was trained on. */
    canServe(id, sample = null) {
      const model = this.get(id);
      if (!model) return { ok: false, why: `there is no ${id} on the register` };
      if (sealed(model) !== model.digest) return { ok: false, why: `${id} does not match its own digest: the record has been edited since it was written` };
      if (model.approval.state !== 'approved') return { ok: false, why: `${id} is ${model.approval.state}${model.approval.by ? ` (${model.approval.by}: ${model.approval.note})` : ''}` };
      if (sample) {
        const moved = this.drift(id, sample);
        if (moved.drifted) return { ok: false, why: moved.reading, drift: moved };
      }
      return { ok: true, why: `${id} was approved by ${model.approval.by} on ${model.approval.at.slice(0, 10)}${sample ? ' and the sample looks like the training data' : ''}` };
    },
  };
}
