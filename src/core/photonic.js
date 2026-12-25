/**
 * src/core/photonic.js — linear-optical circuits, round-tripped and checked.
 *
 * A photonic circuit is not a qubit circuit with different gate names: the state
 * lives in Fock space (how many photons in each mode), the "gates" are beam
 * splitters and phase shifters acting on modes, and the output probabilities of a
 * single-photon input are PERMANENTS of submatrices of the interferometer — the
 * fact that makes boson sampling hard.
 *
 * What is built here:
 *  - a mode-based circuit with beam splitters, phase shifters and (where the device
 *    profile allows it) mode swaps;
 *  - the unitary of the whole interferometer, checked for unitarity;
 *  - output probabilities by permanent, with Ryser's formula, against an exact
 *    Fock-space walk for small cases — two independent routes to the same number;
 *  - a round trip to text and back, compared operation by operation;
 *  - conformance against device profiles that state what they can do, refusing
 *    anything they cannot rather than approximating it.
 *
 * Honest limits, enforced in code: permanents cost O(2^n · n), so the photon count
 * is capped; no squeezing, no photon loss model, no detector inefficiency; nothing
 * here has run on photonic hardware.
 *
 * Isomorphic: runs in the browser and in Node.
 */

export class PhotonicError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'PhotonicError'; Object.assign(this, data); }
}

export const LIMITS = { modes: 12, photons: 8, permanentPhotons: 8 };

/** Device profiles: what a photonic machine of each kind will accept. */
export const PHOTONIC_PROFILES = {
  'linear-optical': {
    id: 'linear-optical',
    elements: ['beamsplitter', 'phase', 'swap'],
    maxModes: 12,
    detectors: 'threshold',
    note: 'A generic universal linear-optical interferometer: beam splitters and phase shifters on neighbouring modes, threshold detectors. Illustrative of a device family, not any machine\'s calibration.',
  },
  'nearest-neighbour-mesh': {
    id: 'nearest-neighbour-mesh',
    elements: ['beamsplitter', 'phase'],
    maxModes: 8,
    neighboursOnly: true,
    detectors: 'threshold',
    note: 'A Clements-style mesh: elements only on adjacent modes, so a circuit asking for a non-adjacent pair has to be routed first, and no mode swaps in hardware. Illustrative of that family, not any machine\'s calibration.',
  },
};

/** Build a photonic circuit. */
export function photonicCircuit({ modes, elements = [], input }) {
  if (!Number.isInteger(modes) || modes < 2) throw new PhotonicError(`A photonic circuit needs at least 2 modes (got ${modes}).`, { modes });
  if (modes > LIMITS.modes) throw new PhotonicError(`${modes} modes is past this build's limit of ${LIMITS.modes}: the permanent costs O(2^n·n), so the limit is stated rather than discovered at run time.`, { modes, limit: LIMITS.modes });
  const photons = input ?? [1, ...new Array(modes - 1).fill(0)];
  if (photons.length !== modes) throw new PhotonicError(`The input has ${photons.length} mode(s) but the circuit has ${modes}.`, { modes });
  const total = photons.reduce((a, b) => a + b, 0);
  if (total > LIMITS.photons) throw new PhotonicError(`${total} photons is past this build's limit of ${LIMITS.photons}.`, { photons: total, limit: LIMITS.photons });
  for (const element of elements) checkElement(element, modes);
  return { modes, elements: elements.map((e) => ({ ...e })), input: [...photons], photons: total };
}

function checkElement(element, modes) {
  if (element.kind === 'phase') {
    if (!Number.isInteger(element.mode) || element.mode < 0 || element.mode >= modes) throw new PhotonicError(`A phase shifter needs a mode in 0…${modes - 1} (got ${element.mode}).`, { element });
    if (typeof element.phi !== 'number') throw new PhotonicError('A phase shifter needs a numeric phi.', { element });
    return;
  }
  if (element.kind === 'beamsplitter' || element.kind === 'swap') {
    const [a, b] = element.modes ?? [];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b || a < 0 || b < 0 || a >= modes || b >= modes) {
      throw new PhotonicError(`A ${element.kind} needs two different modes in 0…${modes - 1} (got ${JSON.stringify(element.modes)}).`, { element });
    }
    if (element.kind === 'beamsplitter' && typeof element.theta !== 'number') throw new PhotonicError('A beam splitter needs a numeric theta (its reflectivity angle).', { element });
    return;
  }
  throw new PhotonicError(`"${element.kind}" is not an element of this model (beamsplitter, phase, swap).`, { element });
}

/* ------------------------------------------------------------- the unitary */

/** Complex matrix helpers, kept local: [re, im] pairs in a flat array. */
const idx = (n, r, c) => 2 * (r * n + c);

function identity(n) {
  const m = new Float64Array(n * n * 2);
  for (let i = 0; i < n; i++) m[idx(n, i, i)] = 1;
  return m;
}

/** left · right, both n×n complex. */
function multiply(n, left, right) {
  const out = new Float64Array(n * n * 2);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let re = 0, im = 0;
      for (let k = 0; k < n; k++) {
        const a = idx(n, r, k), b = idx(n, k, c);
        re += left[a] * right[b] - left[a + 1] * right[b + 1];
        im += left[a] * right[b + 1] + left[a + 1] * right[b];
      }
      out[idx(n, r, c)] = re;
      out[idx(n, r, c) + 1] = im;
    }
  }
  return out;
}

/**
 * The interferometer's mode unitary.
 *
 * A beam splitter of angle theta mixes two modes by [[cos, -sin], [sin, cos]] (with
 * an optional phase on one arm); a phase shifter multiplies one mode by e^{i phi}.
 */
export function modeUnitary(circuit) {
  const n = circuit.modes;
  let u = identity(n);
  for (const element of circuit.elements) {
    const step = identity(n);
    if (element.kind === 'phase') {
      const at = idx(n, element.mode, element.mode);
      step[at] = Math.cos(element.phi);
      step[at + 1] = Math.sin(element.phi);
    } else if (element.kind === 'swap') {
      const [a, b] = element.modes;
      step[idx(n, a, a)] = 0; step[idx(n, b, b)] = 0;
      step[idx(n, a, b)] = 1; step[idx(n, b, a)] = 1;
    } else {
      const [a, b] = element.modes;
      const cos = Math.cos(element.theta), sin = Math.sin(element.theta);
      const phi = element.phi ?? 0;
      step[idx(n, a, a)] = cos; step[idx(n, b, b)] = cos;
      // the reflected arm carries e^{i phi}
      step[idx(n, a, b)] = -sin * Math.cos(phi); step[idx(n, a, b) + 1] = -sin * Math.sin(phi);
      step[idx(n, b, a)] = sin * Math.cos(phi); step[idx(n, b, a) + 1] = -sin * Math.sin(phi);
    }
    u = multiply(n, step, u);
  }
  return u;
}

/** Is it unitary? U†U = I, to a tolerance. The worst deviation is reported. */
export function checkUnitary(u, n, tolerance = 1e-10) {
  let worst = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let re = 0, im = 0;
      for (let k = 0; k < n; k++) {
        const a = idx(n, k, r), b = idx(n, k, c);     // conjugate of column r times column c
        re += u[a] * u[b] + u[a + 1] * u[b + 1];
        im += u[a] * u[b + 1] - u[a + 1] * u[b];
      }
      const target = r === c ? 1 : 0;
      worst = Math.max(worst, Math.abs(re - target), Math.abs(im));
    }
  }
  return { unitary: worst <= tolerance, worst, tolerance };
}

/* ------------------------------------------------------------- permanents */

/**
 * The permanent of a complex matrix by Ryser's formula with Gray-code ordering:
 * O(2^n · n) rather than the n! of the definition.
 */
export function permanent(matrix, n) {
  if (n > LIMITS.permanentPhotons) throw new PhotonicError(`A permanent of size ${n} is past this build's limit of ${LIMITS.permanentPhotons}: the cost is O(2^n·n).`, { n, limit: LIMITS.permanentPhotons });
  if (n === 0) return [1, 0];
  let sumRe = 0, sumIm = 0;
  const rowRe = new Float64Array(n), rowIm = new Float64Array(n);
  let gray = 0;
  let sign = 1;
  for (let k = 1; k < (1 << n); k++) {
    const next = k ^ (k >> 1);               // Gray code: one bit changes a step
    const changed = next ^ gray;
    const bit = Math.log2(changed) | 0;
    const added = (next & changed) !== 0;
    for (let r = 0; r < n; r++) {
      const at = idx(n, r, bit);
      if (added) { rowRe[r] += matrix[at]; rowIm[r] += matrix[at + 1]; }
      else { rowRe[r] -= matrix[at]; rowIm[r] -= matrix[at + 1]; }
    }
    gray = next;
    // the product of the row sums
    let pRe = 1, pIm = 0;
    for (let r = 0; r < n; r++) {
      const re = pRe * rowRe[r] - pIm * rowIm[r];
      const im = pRe * rowIm[r] + pIm * rowRe[r];
      pRe = re; pIm = im;
    }
    const bits = popcount(next);
    sign = ((n - bits) % 2 === 0) ? 1 : -1;
    sumRe += sign * pRe;
    sumIm += sign * pIm;
  }
  return [sumRe, sumIm];
}

function popcount(x) { let c = 0; while (x) { c += x & 1; x >>= 1; } return c; }

/** Every output pattern of `photons` photons in `modes` modes. */
export function outputPatterns(modes, photons) {
  const out = [];
  const walk = (at, left, pattern) => {
    if (at === modes - 1) { out.push([...pattern, left]); return; }
    for (let k = left; k >= 0; k--) walk(at + 1, left - k, [...pattern, k]);
  };
  walk(0, photons, []);
  return out;
}

/**
 * Output probabilities by permanent.
 *
 * For an input with photons in modes S and an output pattern T, the amplitude is
 * perm(U[S, T]) divided by the square root of the products of the patterns'
 * factorials — the standard linear-optics formula.
 */
export function outputProbabilities(circuit, { profile } = {}) {
  if (profile) {
    const verdict = conformance(circuit, profile);
    if (!verdict.valid) throw new PhotonicError(`This circuit does not conform to "${profile}": ${verdict.problems.join('; ')}`, { problems: verdict.problems });
  }
  const n = circuit.modes;
  const u = modeUnitary(circuit);
  const sound = checkUnitary(u, n);
  if (!sound.unitary) throw new PhotonicError(`The interferometer is not unitary (worst deviation ${sound.worst.toExponential(2)}), so its output probabilities would be meaningless.`, sound);

  const inputModes = [];
  circuit.input.forEach((count, mode) => { for (let k = 0; k < count; k++) inputModes.push(mode); });
  const photons = inputModes.length;
  const rows = [];
  let total = 0;
  for (const pattern of outputPatterns(n, photons)) {
    const outModes = [];
    pattern.forEach((count, mode) => { for (let k = 0; k < count; k++) outModes.push(mode); });
    // the submatrix U[inputModes, outModes]
    const sub = new Float64Array(photons * photons * 2);
    for (let r = 0; r < photons; r++) {
      for (let c = 0; c < photons; c++) {
        const at = idx(n, outModes[r], inputModes[c]);
        sub[idx(photons, r, c)] = u[at];
        sub[idx(photons, r, c) + 1] = u[at + 1];
      }
    }
    const [re, im] = permanent(sub, photons);
    const normalisation = pattern.reduce((p, k) => p * factorial(k), 1) * circuit.input.reduce((p, k) => p * factorial(k), 1);
    const probability = (re * re + im * im) / normalisation;
    if (probability > 1e-15) rows.push({ pattern, probability });
    total += probability;
  }
  rows.sort((a, b) => b.probability - a.probability);
  return {
    photons, modes: n, rows, total, unitary: sound,
    reading: `${photons} photon(s) in ${n} mode(s): ${rows.length} output pattern(s) with non-zero probability, summing to ${total.toFixed(12)}. `
      + `Each amplitude is a permanent of a ${photons}×${photons} submatrix by Ryser's formula — the cost that makes this hard, not a shortcut around it.`,
  };
}

const factorial = (k) => (k <= 1 ? 1 : k * factorial(k - 1));

/**
 * The same probabilities by an exact Fock-space walk, for small cases: a second,
 * independent route to the same numbers. If the two disagree, one of them is wrong.
 */
export function fockProbabilities(circuit) {
  const n = circuit.modes;
  const photons = circuit.photons;
  if (photons > 3 || n > 6) throw new PhotonicError(`The Fock walk is the cross-check for small cases only (up to 3 photons in 6 modes); this has ${photons} in ${n}.`, { photons, modes: n });
  const u = modeUnitary(circuit);
  // state: a map from pattern string to a complex amplitude, built by applying the
  // creation operators a†_j -> sum_k U[k][j] a†_k one photon at a time
  let state = new Map([[new Array(n).fill(0).join(','), [1, 0]]]);
  const inputModes = [];
  circuit.input.forEach((count, mode) => { for (let k = 0; k < count; k++) inputModes.push(mode); });
  for (const mode of inputModes) {
    const next = new Map();
    for (const [key, [re, im]] of state) {
      const pattern = key.split(',').map(Number);
      for (let k = 0; k < n; k++) {
        const at = idx(n, k, mode);
        const uRe = u[at], uIm = u[at + 1];
        if (uRe === 0 && uIm === 0) continue;
        const grown = [...pattern];
        grown[k] += 1;
        const factor = Math.sqrt(grown[k]);     // a†|m> = sqrt(m+1)|m+1>
        const addRe = (re * uRe - im * uIm) * factor;
        const addIm = (re * uIm + im * uRe) * factor;
        const gk = grown.join(',');
        const had = next.get(gk) ?? [0, 0];
        next.set(gk, [had[0] + addRe, had[1] + addIm]);
      }
    }
    state = next;
  }
  const rows = [];
  let total = 0;
  // the sqrt(m+1) factors above already build normalised Fock states, so the only
  // normalisation left is the input's own: |1,1> needs no factor, |2,0> needs √2!
  const inputNormalisation = circuit.input.reduce((p, k) => p * factorial(k), 1);
  for (const [key, [re, im]] of state) {
    const pattern = key.split(',').map(Number);
    const probability = (re * re + im * im) / inputNormalisation;
    total += probability;
    if (probability > 1e-15) rows.push({ pattern, probability });
  }
  rows.sort((a, b) => b.probability - a.probability);
  return { rows, total, photons, modes: n };
}

/** Compare the permanent route with the Fock walk. */
export function crossCheck(circuit) {
  const byPermanent = outputProbabilities(circuit);
  const byFock = fockProbabilities(circuit);
  const map = new Map(byFock.rows.map((r) => [r.pattern.join(','), r.probability]));
  let worst = 0;
  for (const row of byPermanent.rows) worst = Math.max(worst, Math.abs(row.probability - (map.get(row.pattern.join(',')) ?? 0)));
  return {
    agree: worst < 1e-9, worst, patterns: byPermanent.rows.length,
    byPermanent: byPermanent.rows.slice(0, 6), byFock: byFock.rows.slice(0, 6),
    reading: `The permanent route and an exact Fock-space walk ${worst < 1e-9 ? 'agree' : 'DISAGREE'} on all ${byPermanent.rows.length} pattern(s): the worst difference is ${worst.toExponential(2)}. `
      + 'Two independent routes to the same probabilities, which is what makes either of them evidence.',
  };
}

/* --------------------------------------------------------- round trip & fit */

/** Write a circuit as text. */
export function printPhotonic(circuit) {
  const lines = [`photonic ${circuit.modes} modes`, `input ${circuit.input.join(' ')}`];
  for (const element of circuit.elements) {
    if (element.kind === 'phase') lines.push(`phase ${element.mode} ${element.phi}`);
    else if (element.kind === 'swap') lines.push(`swap ${element.modes.join(' ')}`);
    else lines.push(`bs ${element.modes.join(' ')} ${element.theta}${element.phi !== undefined ? ` ${element.phi}` : ''}`);
  }
  return lines.join('\n');
}

/** Read it back. */
export function parsePhotonic(text) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const header = /^photonic (\d+) modes$/.exec(lines[0] ?? '');
  if (!header) throw new PhotonicError('This text does not start with "photonic <n> modes".', { parse: 'header' });
  const modes = Number(header[1]);
  let input = null;
  const elements = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(/\s+/);
    if (parts[0] === 'input') { input = parts.slice(1).map(Number); continue; }
    if (parts[0] === 'phase') { elements.push({ kind: 'phase', mode: Number(parts[1]), phi: Number(parts[2]) }); continue; }
    if (parts[0] === 'swap') { elements.push({ kind: 'swap', modes: [Number(parts[1]), Number(parts[2])] }); continue; }
    if (parts[0] === 'bs') {
      const element = { kind: 'beamsplitter', modes: [Number(parts[1]), Number(parts[2])], theta: Number(parts[3]) };
      if (parts[4] !== undefined) element.phi = Number(parts[4]);
      elements.push(element);
      continue;
    }
    throw new PhotonicError(`"${line}" is not a line this reader knows.`, { line });
  }
  return photonicCircuit({ modes, elements, input: input ?? undefined });
}

/** Does the round trip preserve the circuit, element by element? */
export function roundTrip(circuit) {
  const text = printPhotonic(circuit);
  const back = parsePhotonic(text);
  const differences = [];
  if (back.modes !== circuit.modes) differences.push(`${circuit.modes} modes against ${back.modes}`);
  if (back.input.join() !== circuit.input.join()) differences.push(`input ${circuit.input} against ${back.input}`);
  if (back.elements.length !== circuit.elements.length) differences.push(`${circuit.elements.length} elements against ${back.elements.length}`);
  for (let i = 0; i < Math.min(back.elements.length, circuit.elements.length); i++) {
    const a = circuit.elements[i], b = back.elements[i];
    if (a.kind !== b.kind) differences.push(`element ${i}: ${a.kind} against ${b.kind}`);
    if (JSON.stringify(a.modes ?? a.mode) !== JSON.stringify(b.modes ?? b.mode)) differences.push(`element ${i} modes`);
    if (Math.abs((a.theta ?? 0) - (b.theta ?? 0)) > 1e-12 || Math.abs((a.phi ?? 0) - (b.phi ?? 0)) > 1e-12) differences.push(`element ${i} angles`);
  }
  // and the unitary itself must come back the same
  const before = modeUnitary(circuit), after = modeUnitary(back);
  let worst = 0;
  for (let i = 0; i < before.length; i++) worst = Math.max(worst, Math.abs(before[i] - after[i]));
  if (worst > 1e-12) differences.push(`the unitary differs by ${worst.toExponential(2)}`);
  return { same: differences.length === 0, differences, text, worstUnitaryDifference: worst };
}

/** Will a device profile take this circuit? */
export function conformance(circuit, profileId = 'linear-optical') {
  const profile = PHOTONIC_PROFILES[profileId];
  if (!profile) throw new PhotonicError(`Unknown photonic profile "${profileId}". Known: ${Object.keys(PHOTONIC_PROFILES).join(', ')}.`, { profile: profileId });
  const problems = [];
  if (circuit.modes > profile.maxModes) problems.push(`${circuit.modes} modes is past this profile's ${profile.maxModes}`);
  for (const [i, element] of circuit.elements.entries()) {
    if (!profile.elements.includes(element.kind)) problems.push(`element ${i}: "${element.kind}" is not in this profile (${profile.elements.join(', ')})`);
    if (profile.neighboursOnly && element.modes && Math.abs(element.modes[0] - element.modes[1]) !== 1) {
      problems.push(`element ${i}: modes ${element.modes.join(' and ')} are not adjacent, and this profile has no way to reach them`);
    }
  }
  return { profile: profile.id, valid: problems.length === 0, problems, note: profile.note };
}

/** What this model does and does not include, said once and plainly. */
export function limits() {
  return [
    { limit: `at most ${LIMITS.modes} modes and ${LIMITS.photons} photons`, why: 'the permanent costs O(2^n·n); the cap is stated rather than discovered when a browser tab freezes' },
    { limit: 'no squeezing or continuous-variable states', why: 'this is the Fock-basis, single-photon model only — a Gaussian simulator is a different thing and is not here' },
    { limit: 'no photon loss, no detector inefficiency, no dark counts', why: 'every number here is for an ideal interferometer with perfect number-resolving detection' },
    { limit: 'threshold detection is named in the profiles but not modelled', why: 'collapsing patterns onto click/no-click is not implemented, so the probabilities are per pattern' },
    { limit: 'nothing here has run on photonic hardware', why: 'there is no photonic backend in this build; the profiles are generic device families' },
  ];
}
