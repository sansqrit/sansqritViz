/**
 * src/core/qml.js — quantum machine learning on an exact statevector:
 * angle/ZZ feature maps, a variational classifier trained with parameter-shift
 * gradients, quantum kernels with an SVM (simplified SMO) and classical
 * baselines on the same split. Simulated; datasets are small and synthetic
 * unless the user supplies one.
 */
import { rng } from './linalg.js';
import { gateDef } from './gates.js';
import * as SV from './statevector.js';

const G = (id, params = []) => gateDef(id).u(params);

export function makeDataset(kind = 'moons', n = 80, seed = 1, noise = 0.1) {
  const rand = rng(seed), gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  const X = [], y = [];
  for (let i = 0; i < n; i++) {
    const c = i % 2;
    let p;
    if (kind === 'moons') { const t = Math.PI * rand(); p = c ? [1 - Math.cos(t), 0.5 - Math.sin(t)] : [Math.cos(t), Math.sin(t)]; }
    else if (kind === 'circles') { const t = 2 * Math.PI * rand(), r = c ? 0.45 : 1; p = [r * Math.cos(t), r * Math.sin(t)]; }
    else if (kind === 'xor') { const a = rand() * 2 - 1, b = rand() * 2 - 1; X.push([a + noise * gauss(), b + noise * gauss()]); y.push(a * b > 0 ? 1 : 0); continue; }
    else p = c ? [1 + 0.6 * gauss(), 1 + 0.6 * gauss()] : [-1 + 0.6 * gauss(), -1 + 0.6 * gauss()];
    X.push([p[0] + noise * gauss(), p[1] + noise * gauss()]); y.push(c);
  }
  return { X, y };
}

/** Scale each column to [0, π] using the training set only. */
function scaler(train) {
  const d = train[0].length;
  const lo = Array.from({ length: d }, (_, j) => Math.min(...train.map(r => r[j]))), hi = Array.from({ length: d }, (_, j) => Math.max(...train.map(r => r[j])));
  return (r) => r.map((v, j) => (Math.PI * (v - lo[j])) / (hi[j] - lo[j] || 1));
}

export function featureState(x, map = 'zz', reps = 2) {
  const n = x.length, st = SV.zeroState(n), H = G('h');
  for (let r = 0; r < reps; r++) {
    if (map === 'zz') {
      for (let q = 0; q < n; q++) { SV.apply1(st, n, q, H); SV.apply1(st, n, q, G('p', [2 * x[q]])); }
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        SV.apply1(st, n, j, G('x'), 1 << i); SV.apply1(st, n, j, G('p', [2 * (Math.PI - x[i]) * (Math.PI - x[j])])); SV.apply1(st, n, j, G('x'), 1 << i);
      }
    } else if (r === 0) for (let q = 0; q < n; q++) SV.apply1(st, n, q, G('ry', [x[q]]));   // one rotation per feature: repeating it would alias the data
  }
  return st;
}

/**
 * Hold out a fraction of the rows, the same way every time for a given seed. The row numbers come
 * back too, so anyone can see exactly which rows were kept out of the fit.
 * @returns {{train: {X: number[][], y: number[]}, test: {X: number[][], y: number[]}, trainIndices: number[], testIndices: number[]}}
 */
export function trainTestSplit(data, testFraction = 0.3, seed = 1) {
  const rand = rng(seed + 7), order = data.X.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const nTest = Math.max(1, Math.round(order.length * testFraction));
  const take = (ids) => ({ X: ids.map(i => data.X[i]), y: ids.map(i => data.y[i]) });
  const testIndices = order.slice(0, nTest), trainIndices = order.slice(nTest);
  return { train: take(trainIndices), test: take(testIndices), trainIndices, testIndices };
}
const split = trainTestSplit;
const accuracy = (pred, y) => pred.filter((p, i) => p === y[i]).length / y.length;

function checkData(d) {
  if (!d || !d.X || d.X.length !== d.y.length || d.X.length < 8) throw new Error('need at least 8 labelled rows');
  if (d.X.length > 400) throw new Error('at most 400 rows');
  const k = d.X[0].length;
  if (k < 1 || k > 6 || d.X.some(r => r.length !== k || r.some(v => !Number.isFinite(v)))) throw new Error('each row needs 1..6 numeric features');
  if (d.y.some(v => v !== 0 && v !== 1)) throw new Error('labels must be 0 or 1');
}

/** Logistic regression on raw and pairwise-product features: the classical baseline. */
export function logistic(train, test, opts = {}) {
  const lift = (r) => [1, ...r, ...(opts.quadratic ? r.flatMap((a, i) => r.slice(i).map(b => a * b)) : [])];
  const X = train.X.map(lift), w = new Array(X[0].length).fill(0);
  for (let it = 0; it < 2000; it++) {
    const g = new Array(w.length).fill(0);
    X.forEach((r, i) => { const p = 1 / (1 + Math.exp(-r.reduce((s, v, j) => s + v * w[j], 0))); r.forEach((v, j) => { g[j] += (p - train.y[i]) * v; }); });
    w.forEach((_, j) => { w[j] -= (0.5 / X.length) * g[j] + 1e-4 * w[j]; });
  }
  const pred = (d) => d.X.map(r => (lift(r).reduce((s, v, j) => s + v * w[j], 0) > 0 ? 1 : 0));
  return { model: opts.quadratic ? 'logistic regression (quadratic features)' : 'logistic regression', trainAccuracy: accuracy(pred(train), train.y), testAccuracy: accuracy(pred(test), test.y) };
}

/** Soft-margin SVM on a precomputed kernel (simplified SMO). */
export function svm(K, y01, opts = {}) {
  const n = y01.length, y = y01.map(v => (v ? 1 : -1)), C = opts.C ?? 1, a = new Array(n).fill(0), rand = rng(opts.seed ?? 3);
  let b = 0, quiet = 0, it = 0;
  const f = (i) => { let s = b; for (let k = 0; k < n; k++) if (a[k]) s += a[k] * y[k] * K[k][i]; return s; };
  while (quiet < 8 && it++ < 300) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const Ei = f(i) - y[i];
      if (!((y[i] * Ei < -1e-3 && a[i] < C) || (y[i] * Ei > 1e-3 && a[i] > 0))) continue;
      let j = Math.floor(rand() * (n - 1)); if (j >= i) j++;
      const Ej = f(j) - y[j], ai = a[i], aj = a[j];
      const L = y[i] !== y[j] ? Math.max(0, aj - ai) : Math.max(0, ai + aj - C), H = y[i] !== y[j] ? Math.min(C, C + aj - ai) : Math.min(C, ai + aj);
      const eta = 2 * K[i][j] - K[i][i] - K[j][j];
      if (L === H || eta >= 0) continue;
      a[j] = Math.min(H, Math.max(L, aj - (y[j] * (Ei - Ej)) / eta));
      if (Math.abs(a[j] - aj) < 1e-5) continue;
      a[i] = ai + y[i] * y[j] * (aj - a[j]);
      const b1 = b - Ei - y[i] * (a[i] - ai) * K[i][i] - y[j] * (a[j] - aj) * K[i][j];
      const b2 = b - Ej - y[i] * (a[i] - ai) * K[i][j] - y[j] * (a[j] - aj) * K[j][j];
      b = a[i] > 0 && a[i] < C ? b1 : a[j] > 0 && a[j] < C ? b2 : (b1 + b2) / 2;
      changed++;
    }
    quiet = changed ? 0 : quiet + 1;
  }
  return { alpha: a, b, predict: (row) => (a.reduce((s, v, k) => s + v * y[k] * row[k], b) > 0 ? 1 : 0), supportVectors: a.filter(v => v > 1e-8).length };
}

export function quantumKernel(rowsA, rowsB, map = 'zz', reps = 2) {
  const A = rowsA.map(x => featureState(x, map, reps)), B = rowsB === rowsA ? A : rowsB.map(x => featureState(x, map, reps));
  return A.map(a => B.map(b => SV.stateFidelity(a, b)));
}

export function trainKernel(data, opts = {}) {
  checkData(data);
  const t0 = Date.now(), { train, test, trainIndices, testIndices } = split(data, opts.testFraction ?? 0.3, opts.seed ?? 1);
  const s = scaler(train.X), Xtr = train.X.map(s), Xte = test.X.map(s);
  const K = quantumKernel(Xtr, Xtr, opts.map ?? 'zz', opts.reps ?? 2);
  const model = svm(K, train.y, opts);
  const Kte = quantumKernel(Xte, Xtr, opts.map ?? 'zz', opts.reps ?? 2);
  const gamma = opts.gamma ?? 1, rbf = (A, B) => A.map(a => B.map(b => Math.exp(-gamma * a.reduce((t, v, j) => t + (v - b[j]) ** 2, 0))));
  const classic = svm(rbf(Xtr, Xtr), train.y, opts), Cte = rbf(Xte, Xtr);
  return {
    method: `quantum kernel SVM (${opts.map ?? 'zz'} feature map, ${Xtr[0].length} qubits, simulated)`,
    trainAccuracy: accuracy(K.map(r => model.predict(r)), train.y), testAccuracy: accuracy(Kte.map(r => model.predict(r)), test.y), supportVectors: model.supportVectors,
    baselines: [{ model: 'RBF kernel SVM', trainAccuracy: accuracy(rbf(Xtr, Xtr).map(r => classic.predict(r)), train.y), testAccuracy: accuracy(Cte.map(r => classic.predict(r)), test.y) }, logistic(train, test, { quadratic: true })],
    kernel: K.slice(0, 40).map(r => r.slice(0, 40)), rows: { train: train.y.length, test: test.y.length },
    heldOut: { trainIndices, testIndices, note: 'The fit, the scaling and the baselines all use the training rows only; these row numbers say which rows were kept out.' },
    elapsedMs: Date.now() - t0,
  };
}

/** Data re-uploading variational classifier; gradients by parameter shift. */
export function trainClassifier(data, opts = {}) {
  checkData(data);
  const t0 = Date.now(), { train, test, trainIndices, testIndices } = split(data, opts.testFraction ?? 0.3, opts.seed ?? 1);
  const s = scaler(train.X), Xtr = train.X.map(s), Xte = test.X.map(s);
  const n = Math.max(2, Xtr[0].length), layers = opts.layers ?? 3, epochs = opts.epochs ?? 30, lr = opts.learningRate ?? 0.2;
  const rand = rng(opts.seed ?? 1), theta = Array.from({ length: n * layers * 2 }, () => rand() * 0.6 - 0.3);
  const X1 = G('x');
  const output = (x, p) => {
    const st = SV.zeroState(n);
    let k = 0;
    for (let l = 0; l < layers; l++) {
      for (let q = 0; q < n; q++) SV.apply1(st, n, q, G('ry', [x[q % x.length]]));
      for (let q = 0; q < n; q++) { SV.apply1(st, n, q, G('ry', [p[k++]])); SV.apply1(st, n, q, G('rz', [p[k++]])); }
      for (let q = 0; q + 1 < n; q++) SV.apply1(st, n, q + 1, X1, 1 << q);
    }
    return 1 - 2 * SV.probabilityOfOne(st, n, n - 1);   // ⟨Z⟩ of the last qubit
  };
  const target = (y) => (y ? -1 : 1);
  const loss = (X, y) => X.reduce((t, x, i) => t + (output(x, theta) - target(y[i])) ** 2, 0) / X.length;
  const history = [], m = theta.map(() => 0), v = theta.map(() => 0);
  for (let e = 1; e <= epochs; e++) {
    const grad = theta.map(() => 0);
    Xtr.forEach((x, i) => {
      const err = 2 * (output(x, theta) - target(train.y[i])) / Xtr.length;
      theta.forEach((t, k) => {
        theta[k] = t + Math.PI / 2; const up = output(x, theta);
        theta[k] = t - Math.PI / 2; const down = output(x, theta);
        theta[k] = t; grad[k] += err * (up - down) / 2;
      });
    });
    theta.forEach((_, k) => { m[k] = 0.9 * m[k] + 0.1 * grad[k]; v[k] = 0.999 * v[k] + 0.001 * grad[k] ** 2; theta[k] -= lr * (m[k] / (1 - 0.9 ** e)) / (Math.sqrt(v[k] / (1 - 0.999 ** e)) + 1e-8); });
    history.push({ epoch: e, loss: loss(Xtr, train.y), gradientNorm: Math.hypot(...grad) });
    if (opts.onProgress) opts.onProgress(history[history.length - 1]);
  }
  const pred = (X) => X.map(x => (output(x, theta) < 0 ? 1 : 0));
  return {
    method: `variational classifier (${n} qubits, ${layers} layers, parameter-shift, simulated)`,
    trainAccuracy: accuracy(pred(Xtr), train.y), testAccuracy: accuracy(pred(Xte), test.y), history, parameters: theta,
    baselines: [logistic(train, test), logistic(train, test, { quadratic: true })], rows: { train: train.y.length, test: test.y.length },
    heldOut: { trainIndices, testIndices, note: 'Training, scaling and the baselines use the training rows only; these row numbers say which rows were kept out.' },
    elapsedMs: Date.now() - t0,
  };
}
