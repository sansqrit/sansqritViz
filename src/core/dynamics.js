/**
 * src/core/dynamics.js — Hamiltonian dynamics (closed and Lindblad), Trotter
 * circuits, and a three-level transmon pulse model with optimal control.
 * Teaching models: nothing here is calibrated against a real device.
 * Units for pulses: time in ns, frequencies in GHz. Qubit 0 is the rightmost Pauli letter.
 */
import { eigh } from './qinfo.js';

const TAU = 2 * Math.PI;
const bit = (i, q) => (i >> q) & 1;

/** terms: [{pauli:'ZZ', coeff, envelope?}] → compiled masks. */
export function compile(terms) {
  if (!Array.isArray(terms) || !terms.length) throw new Error('Give at least one Hamiltonian term');
  const n = terms[0].pauli.length;
  return { n, terms: terms.map((t) => {
    const P = String(t.pauli).toUpperCase();
    if (P.length !== n || /[^IXYZ]/.test(P)) throw new Error(`Every Pauli string must be ${n} letters of I, X, Y, Z`);
    if (!Number.isFinite(+t.coeff)) throw new Error('Coefficients must be numbers');
    let flip = 0, zmask = 0, ys = 0;
    for (let q = 0; q < n; q++) { const c = P[n - 1 - q]; if (c === 'X' || c === 'Y') flip |= 1 << q; if (c === 'Z' || c === 'Y') zmask |= 1 << q; if (c === 'Y') ys++; }
    return { pauli: P, coeff: +t.coeff, envelope: t.envelope || null, flip, zmask, ys };
  }) };
}
const parity = (x) => { let p = 0; while (x) { p ^= 1; x &= x - 1; } return p; };
/** out[i ^ flip] += w · phase(i) · v[i], where w = wr + i·wi. */
function addPauli(t, v, out, wr, wi, stride = 1, offset = 0) {
  const d = v.length / 2 / stride;
  for (let i = 0; i < d; i++) {
    let pr = parity(i & t.zmask) ? -1 : 1, pi = 0;
    for (let k = 0; k < t.ys % 4; k++) [pr, pi] = [-pi, pr];
    const a = 2 * (i * stride + offset), b = 2 * ((i ^ t.flip) * stride + offset);
    const xr = pr * v[a] - pi * v[a + 1], xi = pr * v[a + 1] + pi * v[a];
    out[b] += wr * xr - wi * xi; out[b + 1] += wr * xi + wi * xr;
  }
}
export function envelopeValue(env, t, T) {
  if (!env || env.type === 'constant') return 1;
  if (env.type === 'ramp') return t / T;
  if (env.type === 'rampdown') return 1 - t / T;
  if (env.type === 'cos') return Math.cos(TAU * (env.frequency ?? 1) * t);
  if (env.type === 'gaussian') { const c = env.center ?? T / 2, s = env.sigma ?? T / 6; return Math.exp(-((t - c) ** 2) / (2 * s * s)); }
  throw new Error(`Unknown envelope "${env.type}"`);
}
const axpy = (a, x, y) => { const o = new Float64Array(y.length); for (let i = 0; i < y.length; i++) o[i] = y[i] + a * x[i]; return o; };
function rk4(y, t, dt, f) {
  const k1 = f(t, y), k2 = f(t + dt / 2, axpy(dt / 2, k1, y)), k3 = f(t + dt / 2, axpy(dt / 2, k2, y)), k4 = f(t + dt, axpy(dt, k3, y));
  const o = new Float64Array(y.length);
  for (let i = 0; i < y.length; i++) o[i] = y[i] + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
  return o;
}
function initialIndex(initial, n) {
  const s = initial || '0'.repeat(n);
  if (s.length !== n || /[^01+]/.test(s)) throw new Error(`Initial state must be ${n} characters of 0, 1 or +`);
  return s;
}
function productState(s) {
  const n = s.length, d = 1 << n, v = new Float64Array(2 * d), plus = [...s].filter(c => c === '+').length;
  for (let i = 0; i < d; i++) {
    let match = true;
    for (let q = 0; q < n; q++) { const c = s[n - 1 - q]; if (c !== '+' && bit(i, q) !== +c) { match = false; break; } }
    if (match) v[2 * i] = Math.SQRT1_2 ** plus;
  }
  return v;
}

/**
 * Evolve under H(t). With any non-zero rate the Lindblad master equation is integrated.
 * opts: {time, steps, initial, observables:[pauli], rates:{relaxation, dephasing, excitation}, points}
 */
export function evolveHamiltonian(terms, opts = {}) {
  const H = compile(terms), n = H.n, d = 1 << n;
  const T = opts.time ?? 1;
  if (!(T > 0)) throw new Error('Time must be positive');
  const g1 = +(opts.rates?.relaxation || 0), gp = +(opts.rates?.dephasing || 0), gu = +(opts.rates?.excitation || 0);
  const open = g1 > 0 || gp > 0 || gu > 0;
  if (n > (open ? 7 : 14)) throw new Error(`${open ? 'Open' : 'Closed'}-system integration is limited to ${open ? 7 : 14} qubits here`);
  const norm = H.terms.reduce((s, t) => s + Math.abs(t.coeff), 0) + (g1 + gp + gu) * n;
  const points = opts.points || 60;
  let steps = Math.max(points, opts.steps || Math.ceil(T * norm * 10));
  if (steps > 20000) throw new Error('This needs more than 20000 steps; shorten the time or reduce the coefficients');
  steps = Math.ceil(steps / points) * points;
  const obs = (opts.observables?.length ? opts.observables : [`${'I'.repeat(n - 1)}Z`]).map(p => compile([{ pauli: p, coeff: 1 }]));
  if (obs.some(o => o.n !== n)) throw new Error(`Observables must be ${n} letters`);
  const init = initialIndex(opts.initial, n), psi0 = productState(init);

  const closedRhs = (t, y) => {
    const o = new Float64Array(y.length);
    for (const term of H.terms) addPauli(term, y, o, 0, -term.coeff * envelopeValue(term.envelope, t, T));
    return o;
  };
  const openRhs = (t, rho) => {
    const hr = new Float64Array(rho.length);
    for (const term of H.terms) { const w = term.coeff * envelopeValue(term.envelope, t, T); for (let c = 0; c < d; c++) addPauli(term, rho, hr, w, 0, d, c); }
    const o = new Float64Array(rho.length);
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
      const x = 2 * (i * d + j), y = 2 * (j * d + i);
      // -i(Hρ − (Hρ)†)
      o[x] = hr[x + 1] + hr[y + 1]; o[x + 1] = -(hr[x] - hr[y]);
      let decay = 0;
      for (let q = 0; q < n; q++) {
        const bi = bit(i, q), bj = bit(j, q), m = 1 << q;
        decay += (g1 / 2) * (bi + bj) + (gu / 2) * (2 - bi - bj) + (bi !== bj ? gp : 0);
        if (!bi && !bj && g1) { const s = 2 * ((i | m) * d + (j | m)); o[x] += g1 * rho[s]; o[x + 1] += g1 * rho[s + 1]; }
        if (bi && bj && gu) { const s = 2 * ((i ^ m) * d + (j ^ m)); o[x] += gu * rho[s]; o[x + 1] += gu * rho[s + 1]; }
      }
      o[x] -= decay * rho[x]; o[x + 1] -= decay * rho[x + 1];
    }
    return o;
  };

  const integrate = (nSteps) => {
    let y = psi0;
    if (open) {
      y = new Float64Array(2 * d * d);
      for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
        const x = 2 * (i * d + j);
        y[x] = psi0[2 * i] * psi0[2 * j] + psi0[2 * i + 1] * psi0[2 * j + 1];
      }
    }
    const rhs = open ? openRhs : closedRhs, dt = T / nSteps, every = nSteps / points, series = obs.map(() => []), times = [];
    const measure = (t) => {
      times.push(t);
      obs.forEach((o, k) => {
        const term = o.terms[0]; let val = 0;
        if (!open) { const w = new Float64Array(y.length); addPauli(term, y, w, 1, 0); for (let i = 0; i < y.length; i++) val += y[i] * w[i]; }
        else { const w = new Float64Array(y.length); for (let c = 0; c < d; c++) addPauli(term, y, w, 1, 0, d, c); for (let i = 0; i < d; i++) val += w[2 * (i * d + i)]; }
        series[k].push(val);
      });
    };
    measure(0);
    for (let s = 1; s <= nSteps; s++) { y = rk4(y, (s - 1) * dt, dt, rhs); if (s % every === 0) measure(s * dt); }
    return { y, series, times };
  };
  const coarse = integrate(steps), fine = integrate(steps * 2);
  let error = 0;
  coarse.series.forEach((s, k) => s.forEach((v, i) => { error = Math.max(error, Math.abs(v - fine.series[k][i])); }));
  const probabilities = Array.from({ length: d }, (_, i) => (open ? fine.y[2 * (i * d + i)] : fine.y[2 * i] ** 2 + fine.y[2 * i + 1] ** 2));
  let purity = 1;
  if (open) { purity = 0; for (let i = 0; i < fine.y.length; i++) purity += fine.y[i] ** 2; }
  return {
    method: open ? 'Lindblad master equation, fourth-order Runge–Kutta' : 'Schrödinger equation, fourth-order Runge–Kutta',
    qubits: n, steps: steps * 2, stepErrorEstimate: error, times: fine.times,
    observables: obs.map((o, k) => ({ pauli: o.terms[0].pauli, values: fine.series[k] })),
    probabilities, purity, trace: probabilities.reduce((a, b) => a + b, 0),
    ...(open ? {} : { state: Array.from(fine.y) }),
  };
}

/** Product-formula step list for a time-independent H: [{term, angle}] meaning exp(-i·angle·P). */
function trotterSequence(H, T, steps, order) {
  const dt = T / steps, seq = [];
  for (let s = 0; s < steps; s++) {
    if (order === 2) { for (const t of H.terms) seq.push({ t, a: t.coeff * dt / 2 }); for (const t of [...H.terms].reverse()) seq.push({ t, a: t.coeff * dt / 2 }); }
    else for (const t of H.terms) seq.push({ t, a: t.coeff * dt });
  }
  return seq;
}
export function trotterCircuit(terms, { time = 1, steps = 1, order = 1, initial } = {}) {
  const H = compile(terms), n = H.n, ops = [], init = initialIndex(initial, n);
  for (let q = 0; q < n; q++) { const c = init[n - 1 - q]; if (c === '1') ops.push({ gate: 'x', qubits: [q] }); if (c === '+') ops.push({ gate: 'h', qubits: [q] }); }
  let phase = 0;
  for (const { t, a } of trotterSequence(H, time, steps, order)) {
    const act = [];
    for (let q = 0; q < n; q++) if (t.pauli[n - 1 - q] !== 'I') act.push([q, t.pauli[n - 1 - q]]);
    if (!act.length) { phase -= a; continue; }
    const basis = (sign) => { for (const [q, p] of act) { if (p === 'X') ops.push({ gate: 'h', qubits: [q] }); if (p === 'Y') ops.push({ gate: 'rx', qubits: [q], params: [sign * Math.PI / 2] }); } };
    const ladder = act.slice(1).map((x, i) => ({ gate: 'cx', qubits: [act[i][0], x[0]] }));
    basis(1); ops.push(...ladder, { gate: 'rz', qubits: [act[act.length - 1][0]], params: [2 * a] }, ...ladder.slice().reverse()); basis(-1);
  }
  return { name: `trotter_order${order}_${steps}`, qubits: n, clbits: 0, phase, ops };
}
export function trotterStudy(terms, { time = 1, initial, stepList = [1, 2, 4, 8, 16, 32] } = {}) {
  const H = compile(terms);
  if (H.n > 12) throw new Error('The Trotter study is limited to 12 qubits');
  if (H.terms.some(t => t.envelope)) throw new Error('The Trotter study needs a time-independent Hamiltonian');
  const ref = evolveHamiltonian(terms, { time, initial, observables: ['I'.repeat(H.n)] }).state;
  const start = productState(initialIndex(initial, H.n));
  const rows = stepList.map((steps) => {
    const row = { steps };
    for (const order of [1, 2]) {
      let y = start;
      for (const { t, a } of trotterSequence(H, time, steps, order)) { const o = new Float64Array(y.length); for (let i = 0; i < y.length; i++) o[i] = y[i] * Math.cos(a); addPauli(t, y, o, 0, -Math.sin(a)); y = o; }
      let re = 0, im = 0;
      for (let i = 0; i < y.length; i += 2) { re += ref[i] * y[i] + ref[i + 1] * y[i + 1]; im += ref[i] * y[i + 1] - ref[i + 1] * y[i]; }
      row[`order${order}`] = Math.max(0, 1 - (re * re + im * im));
      row[`gates${order}`] = trotterCircuit(terms, { time, steps, order, initial }).ops.length;
    }
    return row;
  });
  return { rows, reference: 'Runge–Kutta integration of the same Hamiltonian', metric: 'infidelity 1 − |⟨exact|Trotter⟩|²' };
}

/** Analog neutral-atom chain: H = Σ Ω/2·X − Δ·n + Σ V/r⁶·n·n, with n = (1 − Z)/2 and r in lattice spacings. */
export function rydbergTerms({ atoms = 3, omega = 1, detuning = 0, interaction = 10 } = {}) {
  if (!(atoms >= 1 && atoms <= 10)) throw new Error('Use 1–10 atoms');
  const sum = new Map(), add = (on, coeff) => {
    const chars = Array(atoms).fill('I');
    for (const [q, p] of on) chars[atoms - 1 - q] = p;
    const key = chars.join('');
    sum.set(key, (sum.get(key) || 0) + coeff);
  };
  for (let i = 0; i < atoms; i++) {
    add([[i, 'X']], omega / 2);
    add([], -detuning / 2); add([[i, 'Z']], detuning / 2);
    for (let j = i + 1; j < atoms; j++) {
      const v = interaction / (j - i) ** 6 / 4;
      add([], v); add([[i, 'Z']], -v); add([[j, 'Z']], -v); add([[i, 'Z'], [j, 'Z']], v);
    }
  }
  return [...sum].filter(([, c]) => Math.abs(c) > 1e-12).map(([pauli, coeff]) => ({ pauli, coeff }));
}

// ── three-level transmon ─────────────────────────────────────────────────────
function mul3(a, b) {
  const o = new Float64Array(18);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) {
    const x = 2 * (i * 3 + k), y = 2 * (k * 3 + j), z = 2 * (i * 3 + j);
    o[z] += a[x] * b[y] - a[x + 1] * b[y + 1]; o[z + 1] += a[x] * b[y + 1] + a[x + 1] * b[y];
  }
  return o;
}
function sliceUnitary(ux, uy, dt, detuning, alpha) {
  const H = new Float64Array(18), put = (i, j, re, im) => { H[2 * (i * 3 + j)] = TAU * re; H[2 * (i * 3 + j) + 1] = TAU * im; };
  put(1, 1, detuning, 0); put(2, 2, 2 * detuning + alpha, 0);
  put(0, 1, ux / 2, -uy / 2); put(1, 0, ux / 2, uy / 2);
  put(1, 2, Math.SQRT2 * ux / 2, -Math.SQRT2 * uy / 2); put(2, 1, Math.SQRT2 * ux / 2, Math.SQRT2 * uy / 2);
  const { values, vectors } = eigh(H), U = new Float64Array(18);
  values.forEach((lam, k) => {
    const c = Math.cos(lam * dt), s = -Math.sin(lam * dt), v = vectors[k];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const pr = v[2 * i] * v[2 * j] + v[2 * i + 1] * v[2 * j + 1], pi = v[2 * i + 1] * v[2 * j] - v[2 * i] * v[2 * j + 1];
      U[2 * (i * 3 + j)] += c * pr - s * pi; U[2 * (i * 3 + j) + 1] += c * pi + s * pr;
    }
  });
  return U;
}
const IDENTITY3 = () => { const u = new Float64Array(18); u[0] = u[8] = u[16] = 1; return u; };
const R = Math.SQRT1_2;
/** 2×2 targets, row major, [re, im] pairs. */
export const TARGETS = {
  X: [0, 0, 1, 0, 1, 0, 0, 0], Y: [0, 0, 0, -1, 0, 1, 0, 0], H: [R, 0, R, 0, R, 0, -R, 0],
  SX: [0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5],
};
/** Average-gate-style process fidelity on the qubit subspace, allowing a free virtual Z after the pulse. */
function gateFidelity(U, target) {
  const row = (r) => { let re = 0, im = 0; for (let c = 0; c < 2; c++) { const t = 2 * (r * 2 + c), u = 2 * (r * 3 + c); re += target[t] * U[u] + target[t + 1] * U[u + 1]; im += target[t] * U[u + 1] - target[t + 1] * U[u]; } return Math.hypot(re, im); };
  return ((row(0) + row(1)) ** 2) / 4;
}
const leakageOf = (U) => (U[12] ** 2 + U[13] ** 2 + U[14] ** 2 + U[15] ** 2) / 2;
function gaussianPulse({ duration, slices, amplitude, drag, alpha }) {
  const dt = duration / slices, sigma = duration / 4, mid = duration / 2, edge = Math.exp(-(mid ** 2) / (2 * sigma ** 2));
  return Array.from({ length: slices }, (_, k) => {
    const t = (k + 0.5) * dt, g = Math.exp(-((t - mid) ** 2) / (2 * sigma ** 2));
    const ux = amplitude * (g - edge) / (1 - edge), dux = -amplitude * ((t - mid) / sigma ** 2) * g / (1 - edge);
    return { t, ux, uy: drag ? -drag * dux / (TAU * alpha) : 0 };
  });
}
function run3(pulse, dt, detuning, alpha) {
  let U = IDENTITY3();
  const populations = [[1, 0, 0]];
  for (const p of pulse) { U = mul3(sliceUnitary(p.ux, p.uy, dt, detuning, alpha), U); populations.push([0, 1, 2].map(r => U[2 * r * 3] ** 2 + U[2 * r * 3 + 1] ** 2)); }
  return { U, populations };
}
/** Simulate a Gaussian (optionally DRAG-corrected) pulse; amplitude defaults to the two-level π value. */
export function transmonPulse({ duration = 20, slices = 100, amplitude, drag = 0, alpha = -0.3, detuning = 0, target = 'X' } = {}) {
  if (!(duration > 0) || !(slices >= 2 && slices <= 2000) || alpha === 0) throw new Error('Need a positive duration, 2–2000 slices and non-zero anharmonicity');
  const dt = duration / slices;
  const unit = gaussianPulse({ duration, slices, amplitude: 1, drag: 0, alpha }).reduce((s, p) => s + p.ux * dt, 0);
  const amp = amplitude ?? 0.5 / unit;
  const pulse = gaussianPulse({ duration, slices, amplitude: amp, drag, alpha });
  const { U, populations } = run3(pulse, dt, detuning, alpha);
  const rabi = Array.from({ length: 41 }, (_, i) => { const a = (i / 20) * (0.5 / unit) * 2; return { amplitude: a, p1: run3(gaussianPulse({ duration, slices: Math.min(slices, 60), amplitude: a, drag, alpha }), duration / Math.min(slices, 60), detuning, alpha).populations.at(-1)[1] }; });
  return { amplitude: amp, fidelity: gateFidelity(U, TARGETS[target]), leakage: leakageOf(U), pulse, populations, rabi, target, model: 'three-level transmon, rotating frame; teaching model, not a calibrated device' };
}
/** Gradient-ascent optimal control of piecewise-constant I/Q amplitudes. */
export function optimalControl({ target = 'X', duration = 10, slices = 20, alpha = -0.3, maxAmplitude = 0.2, iterations = 250 } = {}) {
  const goal = TARGETS[target];
  if (!goal) throw new Error(`Unknown target gate "${target}"`);
  if (!(slices >= 2 && slices <= 60)) throw new Error('Use 2–60 slices');
  const dt = duration / slices;
  const x = Array.from({ length: 2 * slices }, (_, i) => (i < slices ? (0.5 / duration) * (target === 'SX' ? 0.5 : 1) : 0.005 * Math.sin(i)));
  const m = x.map(() => 0), v = x.map(() => 0), history = [], h = 1e-6;
  let best = { f: -1, x: x.slice() };
  for (let it = 1; it <= iterations; it++) {
    const U = Array.from({ length: slices }, (_, k) => sliceUnitary(x[k], x[slices + k], dt, 0, alpha));
    const pre = [IDENTITY3()]; for (let k = 0; k < slices; k++) pre.push(mul3(U[k], pre[k]));
    const suf = new Array(slices + 1); suf[slices] = IDENTITY3(); for (let k = slices - 1; k >= 0; k--) suf[k] = mul3(suf[k + 1], U[k]);
    const f = gateFidelity(pre[slices], goal);
    history.push(f);
    if (f > best.f) best = { f, x: x.slice() };
    if (f > 0.99999) break;
    const grad = x.map((val, i) => {
      const k = i % slices, mod = sliceUnitary(i < slices ? val + h : x[k], i < slices ? x[slices + k] : val + h, dt, 0, alpha);
      return (gateFidelity(mul3(suf[k + 1], mul3(mod, pre[k])), goal) - f) / h;
    });
    const rate = 0.004 * (1 - 0.8 * it / iterations);
    x.forEach((_, i) => {
      m[i] = 0.9 * m[i] + 0.1 * grad[i]; v[i] = 0.999 * v[i] + 0.001 * grad[i] ** 2;
      x[i] = Math.max(-maxAmplitude, Math.min(maxAmplitude, x[i] + rate * (m[i] / (1 - 0.9 ** it)) / (Math.sqrt(v[i] / (1 - 0.999 ** it)) + 1e-8)));
    });
  }
  const pulse = Array.from({ length: slices }, (_, k) => ({ t: (k + 0.5) * dt, ux: best.x[k], uy: best.x[slices + k] }));
  const { U, populations } = run3(pulse, dt, 0, alpha);
  return { target, fidelity: gateFidelity(U, goal), leakage: leakageOf(U), pulse, populations, history, model: 'three-level transmon; gradient ascent on piecewise-constant amplitudes' };
}
