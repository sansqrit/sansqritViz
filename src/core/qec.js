/**
 * src/core/qec.js — quantum error correction toolkit: code catalogue, memory experiments,
 * decoders (minimum-weight perfect matching, union-find, lookup table) and logical-error scans.
 *
 * Conventions used throughout this file
 *   • A Pauli string is written qubit 0 FIRST: character i acts on data qubit i ("XZZXI" has X on
 *     qubit 0). This is the Stim convention and differs from the bit-string printing convention of
 *     statevector.js (qubit 0 last); strings here are never mixed with those.
 *   • Memory experiments are returned in the noisy-circuit format of pauli_frame.js and can be
 *     exported with toStimText().
 *   • Decoding graphs come from the detector error model (single-fault analysis). An edge of
 *     probability p has weight ln((1−p)/p). Node `graph.boundary` is the boundary.
 *   • Decoders treat X and Z errors independently (standard uncorrelated matching): for a
 *     basis-B memory experiment only the basis-B detectors enter the graph. Projecting the error
 *     model on a subset of detectors is exact; ignoring the X/Z correlation is the approximation
 *     every plain matching decoder makes.
 *   • "Exact" MWPM here means exact on weights quantised to 2^-20 of the largest path length.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { rng } from './linalg.js';
import { sampleDetectors, detectorErrorModel } from './pauli_frame.js';

export class QecError extends Error {}
export class DecodeError extends QecError {}

// ── Pauli strings ────────────────────────────────────────────────────────────
/** True when two Pauli strings (qubit 0 first) commute. */
export function pauliCommute(a, b) {
  let anti = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== 'I' && b[i] !== 'I' && a[i] !== b[i]) anti ^= 1;
  return anti === 0;
}

/** Product of two Pauli strings up to phase. */
export function pauliProduct(a, b) {
  let out = '';
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    out += x === 'I' ? y : y === 'I' ? x : x === y ? 'I' : 'XYZ'.replace(x, '').replace(y, '');
  }
  return out;
}

/** Number of non-identity characters. */
export function pauliWeight(a) { let w = 0; for (const ch of a) if (ch !== 'I') w++; return w; }

function pauliOn(n, qubits, ch) {
  const s = new Array(n).fill('I');
  for (const q of qubits) s[q] = ch;
  return s.join('');
}
function supportOf(pauli) { const out = []; for (let i = 0; i < pauli.length; i++) if (pauli[i] !== 'I') out.push(i); return out; }
const hasX = (ch) => ch === 'X' || ch === 'Y';
const hasZ = (ch) => ch === 'Z' || ch === 'Y';

// ── code catalogue ───────────────────────────────────────────────────────────
function makeCode(spec) {
  const checks = spec.stabilizers.map((pauli, index) => {
    const x = /[XY]/.test(pauli), z = /[ZY]/.test(pauli);
    const qubits = supportOf(pauli);
    let pos = spec.checkPositions && spec.checkPositions[index];
    if (!pos) pos = [mean(qubits.map(q => spec.data[q][0])), mean(qubits.map(q => spec.data[q][1]))];
    return { index, type: x && z ? 'XZ' : x ? 'X' : 'Z', pauli, qubits, x: pos[0], y: pos[1] };
  });
  return {
    id: spec.id, name: spec.name, family: spec.family || spec.id, description: spec.description || '',
    n: spec.n, k: spec.logicalX.length, distance: spec.distance, dX: spec.dX, dZ: spec.dZ,
    quantumDistance: Math.min(spec.dX, spec.dZ),
    css: checks.every(c => c.type !== 'XZ'),
    stabilizers: spec.stabilizers.slice(), logicalX: spec.logicalX.slice(), logicalZ: spec.logicalZ.slice(),
    checks, data: spec.data.map(([x, y], index) => ({ index, x, y })),
    schedule: spec.schedule || null,
  };
}
function mean(v) { return v.reduce((a, b) => a + b, 0) / v.length; }

function repetitionCode(d, phase) {
  const ch = phase ? 'X' : 'Z', other = phase ? 'Z' : 'X';
  const stabilizers = [];
  for (let i = 0; i + 1 < d; i++) stabilizers.push(pauliOn(d, [i, i + 1], ch));
  const long = pauliOn(d, Array.from({ length: d }, (_, i) => i), other), short = pauliOn(d, [0], ch);
  return makeCode({
    id: phase ? 'repetition-phase' : 'repetition', family: 'repetition',
    name: `${phase ? 'Phase' : 'Bit'}-flip repetition code (d = ${d})`,
    description: `Protects against ${other} errors only: the ${other}-type logical operator has weight ${d}, the ${ch}-type one weight 1.`,
    n: d, distance: d, dX: phase ? 1 : d, dZ: phase ? d : 1,
    stabilizers, logicalX: [phase ? short : long], logicalZ: [phase ? long : short],
    data: Array.from({ length: d }, (_, i) => [2 * i, 0]),
    checkPositions: stabilizers.map((_, i) => [2 * i + 1, 0]),
  });
}

function shorCode() {
  const z = (a, b) => pauliOn(9, [a, b], 'Z');
  return makeCode({
    id: 'shor', name: 'Shor [[9,1,3]] code', n: 9, distance: 3, dX: 3, dZ: 3,
    description: 'Three bit-flip repetition blocks concatenated with a phase-flip repetition code.',
    stabilizers: [z(0, 1), z(1, 2), z(3, 4), z(4, 5), z(6, 7), z(7, 8), 'XXXXXXIII', 'IIIXXXXXX'],
    logicalX: ['ZIIZIIZII'], logicalZ: ['XXXIIIIII'],
    data: Array.from({ length: 9 }, (_, q) => [2 * (q % 3), 2 * Math.floor(q / 3)]),
    checkPositions: [[1, 0], [3, 0], [1, 2], [3, 2], [1, 4], [3, 4], [5.2, 1], [5.2, 3]],
  });
}

function steaneCode() {
  const rows = ['IIIXXXX', 'IXXIIXX', 'XIXIXIX'];
  const h = Math.sqrt(3);
  return makeCode({
    id: 'steane', name: 'Steane [[7,1,3]] code', n: 7, distance: 3, dX: 3, dZ: 3,
    description: 'CSS code built from the [7,4,3] Hamming code; the smallest 2D colour code.',
    stabilizers: [...rows, ...rows.map(r => r.replace(/X/g, 'Z'))],
    logicalX: ['XXXXXXX'], logicalZ: ['ZZZZZZZ'],
    data: [[0, 0], [4, 0], [2, 0], [2, 2 * h], [1, h], [3, h], [2, 2 * h / 3]],
  });
}

function fiveQubitCode() {
  const ring = (r) => Array.from({ length: 5 }, (_, i) => [r * Math.sin((2 * Math.PI * i) / 5), -r * Math.cos((2 * Math.PI * i) / 5)]);
  return makeCode({
    id: 'five-qubit', name: 'Five-qubit [[5,1,3]] perfect code', n: 5, distance: 3, dX: 3, dZ: 3,
    description: 'Smallest code correcting any single-qubit error; not CSS, so it is decoded with the lookup table.',
    stabilizers: ['XZZXI', 'IXZZX', 'XIXZZ', 'ZXIXZ'], logicalX: ['XXXXX'], logicalZ: ['ZZZZZ'],
    data: ring(2), checkPositions: ring(0.9),
  });
}

/** Interaction order of the four data neighbours of a plaquette (dx, dy); chosen so hook errors run against the logical operators. */
const SURFACE_X_ORDER = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
const SURFACE_Z_ORDER = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

function rotatedSurfaceCode(d) {
  const n = d * d;
  const dataAt = (x, y) => (x >= 1 && x <= 2 * d - 1 && y >= 1 && y <= 2 * d - 1 ? ((y - 1) / 2) * d + (x - 1) / 2 : -1);
  const stabilizers = [], checkPositions = [];
  for (let j = 0; j <= d; j++) for (let i = 0; i <= d; i++) {
    const odd = (i + j) % 2 !== 0;
    if ((i === 0 || i === d) && odd) continue;          // no X plaquettes on the left / right edges
    if ((j === 0 || j === d) && !odd) continue;         // no Z plaquettes on the top / bottom edges
    const qubits = [];
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const q = dataAt(2 * i + dx, 2 * j + dy); if (q >= 0) qubits.push(q); }
    stabilizers.push(pauliOn(n, qubits, odd ? 'X' : 'Z'));
    checkPositions.push([2 * i, 2 * j]);
  }
  return makeCode({
    id: 'surface', name: `Rotated surface code (d = ${d})`, n, distance: d, dX: d, dZ: d,
    description: 'Data qubits on odd coordinates, X and Z plaquettes on even coordinates; logical Z is the top row, logical X the left column.',
    stabilizers, checkPositions,
    logicalZ: [pauliOn(n, Array.from({ length: d }, (_, c) => c), 'Z')],
    logicalX: [pauliOn(n, Array.from({ length: d }, (_, r) => r * d), 'X')],
    data: Array.from({ length: n }, (_, q) => [2 * (q % d) + 1, 2 * Math.floor(q / d) + 1]),
    schedule: { xOrder: SURFACE_X_ORDER, zOrder: SURFACE_Z_ORDER },
  });
}

function unrotatedSurfaceCode(d) {
  const size = 2 * d - 1;
  const index = new Map(), data = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if ((r + c) % 2 === 0) { index.set(`${r},${c}`, data.length); data.push([c, r]); }
  const n = data.length;
  const stabilizers = [], checkPositions = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if ((r + c) % 2 === 0) continue;
    const qubits = [];
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) { const q = index.get(`${r + dr},${c + dc}`); if (q !== undefined) qubits.push(q); }
    stabilizers.push(pauliOn(n, qubits, r % 2 === 0 ? 'X' : 'Z'));
    checkPositions.push([c, r]);
  }
  const row0 = [], col0 = [];
  for (let k = 0; k < size; k += 2) { row0.push(index.get(`0,${k}`)); col0.push(index.get(`${k},0`)); }
  return makeCode({
    id: 'surface-unrotated', name: `Unrotated (planar) surface code (d = ${d})`, n, distance: d, dX: d, dZ: d,
    description: `Kitaev's planar code on a ${size}×${size} grid: ${n} data qubits for the same distance the rotated layout reaches with ${d * d}.`,
    stabilizers, checkPositions, logicalZ: [pauliOn(n, row0, 'Z')], logicalX: [pauliOn(n, col0, 'X')], data,
  });
}

function toricCode(L) {
  const n = 2 * L * L, m = (v) => ((v % L) + L) % L;
  const hEdge = (r, c) => m(r) * L + m(c), vEdge = (r, c) => L * L + m(r) * L + m(c);
  const stabilizers = [], checkPositions = [];
  for (let r = 0; r < L; r++) for (let c = 0; c < L; c++) {
    stabilizers.push(pauliOn(n, [hEdge(r, c), hEdge(r, c - 1), vEdge(r, c), vEdge(r - 1, c)], 'X'));
    checkPositions.push([2 * c, 2 * r]);
  }
  for (let r = 0; r < L; r++) for (let c = 0; c < L; c++) {
    stabilizers.push(pauliOn(n, [hEdge(r, c), hEdge(r + 1, c), vEdge(r, c), vEdge(r, c + 1)], 'Z'));
    checkPositions.push([2 * c + 1, 2 * r + 1]);
  }
  const all = Array.from({ length: L }, (_, i) => i);
  const data = [];
  for (let r = 0; r < L; r++) for (let c = 0; c < L; c++) data[hEdge(r, c)] = [2 * c + 1, 2 * r];
  for (let r = 0; r < L; r++) for (let c = 0; c < L; c++) data[vEdge(r, c)] = [2 * c, 2 * r + 1];
  return makeCode({
    id: 'toric', name: `Toric code (L = ${L})`, n, distance: L, dX: L, dZ: L,
    description: 'Periodic boundaries, two logical qubits, no boundary nodes in the decoding graph. One X and one Z check are redundant.',
    stabilizers, checkPositions, data,
    logicalZ: [pauliOn(n, all.map(c => hEdge(0, c)), 'Z'), pauliOn(n, all.map(r => vEdge(r, 0)), 'Z')],
    logicalX: [pauliOn(n, all.map(r => hEdge(r, 0)), 'X'), pauliOn(n, all.map(c => vEdge(0, c)), 'X')],
  });
}

/**
 * Catalogue of codes. `parametric` codes take a distance; `rule` says which distances are allowed.
 * @type {Record<string, {id:string, name:string, parametric:boolean, defaultDistance:number, rule:string, circuitLevel:boolean}>}
 */
export const CODES = {
  repetition: { id: 'repetition', name: 'Bit-flip repetition code', parametric: true, defaultDistance: 3, rule: 'integer d ≥ 2', circuitLevel: true },
  'repetition-phase': { id: 'repetition-phase', name: 'Phase-flip repetition code', parametric: true, defaultDistance: 3, rule: 'integer d ≥ 2', circuitLevel: true },
  shor: { id: 'shor', name: 'Shor [[9,1,3]]', parametric: false, defaultDistance: 3, rule: 'fixed d = 3', circuitLevel: false },
  steane: { id: 'steane', name: 'Steane [[7,1,3]]', parametric: false, defaultDistance: 3, rule: 'fixed d = 3', circuitLevel: false },
  'five-qubit': { id: 'five-qubit', name: 'Five-qubit [[5,1,3]]', parametric: false, defaultDistance: 3, rule: 'fixed d = 3', circuitLevel: false },
  surface: { id: 'surface', name: 'Rotated surface code', parametric: true, defaultDistance: 3, rule: 'odd d ≥ 3', circuitLevel: true },
  'surface-unrotated': { id: 'surface-unrotated', name: 'Unrotated surface code', parametric: true, defaultDistance: 3, rule: 'integer d ≥ 2', circuitLevel: false },
  toric: { id: 'toric', name: 'Toric code', parametric: true, defaultDistance: 3, rule: 'integer L ≥ 3', circuitLevel: false },
};

const codeCache = new Map();

/**
 * Build (and cache) a code.
 * @returns {{id, name, n, k, distance, dX, dZ, quantumDistance, css, stabilizers:string[], logicalX:string[], logicalZ:string[],
 *            checks:Array<{index,type:'X'|'Z'|'XZ',pauli,qubits:number[],x,y}>, data:Array<{index,x,y}>, schedule}}
 */
export function getCode(id, distance) {
  const entry = CODES[id];
  if (!entry) throw new QecError(`Unknown code "${id}". Available: ${Object.keys(CODES).join(', ')}.`);
  const d = entry.parametric ? (distance ?? entry.defaultDistance) : 3;
  const bad = () => { throw new QecError(`${entry.name}: distance ${distance} is not allowed (${entry.rule}).`); };
  if (!Number.isInteger(d)) bad();
  if (id === 'surface' && (d < 3 || d % 2 === 0)) bad();
  if ((id === 'repetition' || id === 'repetition-phase' || id === 'surface-unrotated') && d < 2) bad();
  if (id === 'toric' && d < 3) bad();
  if (d > 99) throw new QecError(`${entry.name}: distance ${d} is beyond what this toolkit builds (limit 99).`);
  const key = `${id}:${d}`;
  if (!codeCache.has(key)) {
    const build = { repetition: () => repetitionCode(d, false), 'repetition-phase': () => repetitionCode(d, true), shor: shorCode, steane: steaneCode,
      'five-qubit': fiveQubitCode, surface: () => rotatedSurfaceCode(d), 'surface-unrotated': () => unrotatedSurfaceCode(d), toric: () => toricCode(d) }[id];
    codeCache.set(key, build());
  }
  return codeCache.get(key);
}

/**
 * Geometry and algebra of a code for the UI (plain JSON).
 * @returns {{id, name, description, parameters:string, n, k, distance, dX, dZ, css,
 *   dataQubits:Array<{index,x,y}>,
 *   plaquettes:Array<{index, type:'X'|'Z'|'XZ', pauli:string, qubits:number[], x:number, y:number}>,
 *   logicals:{x:Array<{pauli,qubits}>, z:Array<{pauli,qubits}>},
 *   schedule:{xOrder:number[][], zOrder:number[][]}|null, bounds:{minX,maxX,minY,maxY}}}
 */
export function codeInfo(id, distance) {
  const c = getCode(id, distance);
  const xs = [...c.data.map(q => q.x), ...c.checks.map(s => s.x)], ys = [...c.data.map(q => q.y), ...c.checks.map(s => s.y)];
  return {
    id: c.id, name: c.name, description: c.description, parameters: `[[${c.n},${c.k},${c.quantumDistance}]]`,
    n: c.n, k: c.k, distance: c.distance, dX: c.dX, dZ: c.dZ, css: c.css,
    dataQubits: c.data.map(q => ({ ...q })),
    plaquettes: c.checks.map(s => ({ index: s.index, type: s.type, pauli: s.pauli, qubits: s.qubits.slice(), x: s.x, y: s.y })),
    logicals: {
      x: c.logicalX.map(p => ({ pauli: p, qubits: supportOf(p) })),
      z: c.logicalZ.map(p => ({ pauli: p, qubits: supportOf(p) })),
    },
    schedule: c.schedule,
    bounds: { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) },
  };
}

function symplecticRank(paulis, n) {
  const rows = paulis.map((p) => { const v = new Uint8Array(2 * n); for (let i = 0; i < n; i++) { if (hasX(p[i])) v[i] = 1; if (hasZ(p[i])) v[n + i] = 1; } return v; });
  let rank = 0;
  for (let col = 0; col < 2 * n && rank < rows.length; col++) {
    let piv = -1;
    for (let r = rank; r < rows.length; r++) if (rows[r][col]) { piv = r; break; }
    if (piv < 0) continue;
    [rows[rank], rows[piv]] = [rows[piv], rows[rank]];
    for (let r = 0; r < rows.length; r++) if (r !== rank && rows[r][col]) for (let k = col; k < 2 * n; k++) rows[r][k] ^= rows[rank][k];
    rank++;
  }
  return rank;
}

/**
 * Smallest weight of a Pauli built from `letters` ('X', 'Z' or 'XYZ') that commutes with every
 * stabilizer yet anticommutes with a logical operator. Exhaustive; returns null when the search
 * would exceed `budget` visited nodes before reaching a conclusion.
 */
function bruteForceDistance(code, letters, budget) {
  const n = code.n, tests = [...code.stabilizers, ...code.logicalX, ...code.logicalZ];
  const nStab = code.stabilizers.length;
  const big = tests.length > 31;
  const zero = big ? 0n : 0;
  const stabMask = big ? (1n << BigInt(nStab)) - 1n : (nStab === 31 ? 0x7fffffff : (1 << nStab) - 1);
  const column = (q, ch) => {
    let mask = zero;
    tests.forEach((t, i) => { if (t[q] !== 'I' && t[q] !== ch) mask = big ? mask | (1n << BigInt(i)) : mask | (1 << i); });
    return mask;
  };
  const columns = [];
  for (let q = 0; q < n; q++) columns.push([...letters].map(ch => column(q, ch)));
  let visited = 0, exceeded = false;
  const search = (start, left, acc) => {
    if (exceeded) return false;
    if (left === 0) return (acc & stabMask) === zero && acc !== zero;
    for (let q = start; q <= n - left; q++) {
      for (const col of columns[q]) {
        if (++visited > budget) { exceeded = true; return false; }
        if (search(q + 1, left - 1, acc ^ col)) return true;
      }
    }
    return false;
  };
  for (let w = 1; w <= n; w++) {
    if (search(0, w, zero)) return w;
    if (exceeded) return null;
  }
  return null;
}

/**
 * Check a code definition from first principles.
 * @param code a code from getCode()
 * @param {{budget?:number}} opts  node budget of the brute-force distance search (default 2e7)
 * @returns {{ok:boolean, n:number, k:number, rank:number,
 *   checks:{stabilizersCommute:boolean, rankMatches:boolean, logicalsCommuteWithStabilizers:boolean, logicalsPairCorrectly:boolean, distanceMatches:boolean|null},
 *   distance:{dX:number|null, dZ:number|null, d:number|null, declared:{dX:number, dZ:number}, bruteForce:boolean},
 *   problems:string[], notes:string[]}}
 */
export function verifyCode(code, opts = {}) {
  const problems = [], notes = [];
  const S = code.stabilizers, LX = code.logicalX, LZ = code.logicalZ, n = code.n;
  for (const p of [...S, ...LX, ...LZ]) if (p.length !== n || /[^IXYZ]/.test(p)) problems.push(`"${p}" is not a Pauli string on ${n} qubits`);
  let stabilizersCommute = true;
  for (let i = 0; i < S.length; i++) for (let j = i + 1; j < S.length; j++) if (!pauliCommute(S[i], S[j])) { stabilizersCommute = false; problems.push(`stabilizers ${i} and ${j} anticommute`); }
  const rank = symplecticRank(S, n);
  const rankMatches = rank === n - code.k;
  if (!rankMatches) problems.push(`stabilizer rank ${rank} ≠ n − k = ${n - code.k}`);
  else if (rank < S.length) notes.push(`${S.length - rank} of the ${S.length} listed checks are redundant (products of the others).`);
  let logicalsCommuteWithStabilizers = true;
  [...LX, ...LZ].forEach((l, i) => S.forEach((s, j) => { if (!pauliCommute(l, s)) { logicalsCommuteWithStabilizers = false; problems.push(`logical operator ${i} anticommutes with stabilizer ${j}`); } }));
  let logicalsPairCorrectly = LX.length === LZ.length;
  for (let i = 0; i < LX.length; i++) for (let j = 0; j < LZ.length; j++) {
    if (pauliCommute(LX[i], LZ[j]) === (i === j)) { logicalsPairCorrectly = false; problems.push(`logical X${i} and Z${j} ${i === j ? 'commute' : 'anticommute'}`); }
    if (i < j && (!pauliCommute(LX[i], LX[j]) || !pauliCommute(LZ[i], LZ[j]))) { logicalsPairCorrectly = false; problems.push(`logical operators ${i} and ${j} of the same type anticommute`); }
  }
  const budget = opts.budget ?? 2e7;
  let dX = null, dZ = null, d = null;
  if (code.css) {
    dX = bruteForceDistance(code, 'X', budget);
    dZ = bruteForceDistance(code, 'Z', budget);
    d = dX !== null && dZ !== null ? Math.min(dX, dZ) : null;
  } else {
    d = bruteForceDistance(code, 'XYZ', budget);
    dX = dZ = d;
  }
  let distanceMatches = null;
  if (d === null) notes.push(`Distance not verified: the exhaustive search needs more than ${budget} nodes for n = ${n}.`);
  else {
    distanceMatches = dX === code.dX && dZ === code.dZ;
    if (!distanceMatches) problems.push(`brute-force distance (dX = ${dX}, dZ = ${dZ}) ≠ declared (dX = ${code.dX}, dZ = ${code.dZ})`);
  }
  return {
    ok: problems.length === 0, n, k: code.k, rank,
    checks: { stabilizersCommute, rankMatches, logicalsCommuteWithStabilizers, logicalsPairCorrectly, distanceMatches },
    distance: { dX, dZ, d, declared: { dX: code.dX, dZ: code.dZ }, bruteForce: d !== null },
    problems, notes,
  };
}

// ── memory experiments (noisy circuits) ──────────────────────────────────────
function normaliseNoise(noise) {
  const spec = typeof noise === 'number' ? { p: noise } : (noise || {});
  const p = spec.p ?? 0;
  const out = { p, measure: spec.measure ?? p, reset: spec.reset ?? p, idle: spec.idle ?? p };
  for (const [k, v] of Object.entries(out)) if (typeof v !== 'number' || !(v >= 0) || !(v <= 0.5)) throw new QecError(`noise.${k} must be a probability in [0, 0.5], got ${v}`);
  return out;
}

function circuitBuilder(qubits) {
  const instructions = [];
  return {
    instructions,
    gate(op, targets) { if (targets.length) instructions.push({ op, targets: targets.slice() }); },
    noise(op, p, targets) { if (p > 0 && targets.length) instructions.push({ op, p, targets: targets.slice() }); },
    tick() { instructions.push({ op: 'TICK' }); },
    detector(rec, coords, basis) { instructions.push({ op: 'DETECTOR', rec, coords, basis }); },
    observable(index, rec) { instructions.push({ op: 'OBSERVABLE_INCLUDE', index, rec }); },
    qubits,
  };
}

/**
 * Repetition-code memory experiment with circuit-level noise.
 * basis 'Z' = bit-flip code (ZZ checks, protects a Z-basis bit); basis 'X' = phase-flip code (XX checks).
 * Qubits: data i ↦ 2i, ancilla i ↦ 2i+1. Each round: two CX layers, measure + reset of the ancillas.
 * Detectors compare consecutive rounds; the final data measurement closes them; observable 0 is data qubit 0.
 *
 * noise = { p, measure, reset, idle } (or a number p). p: depolarisation after every Clifford gate;
 * measure: flip before measurement; reset: flip after reset; idle: DEPOLARIZE1 on the data at the start
 * of each round. measure, reset and idle default to p (uniform circuit-level noise).
 * X-basis preparation / measurement of the data is treated as native (no gate noise on those H).
 *
 * @param {{distance:number, rounds:number, basis?:'Z'|'X', noise?:object|number}} opts
 * @returns noisy circuit { qubits, coords, instructions, meta }
 */
export function repetitionMemory(opts) {
  const d = opts.distance, rounds = opts.rounds ?? d, basis = opts.basis || 'Z';
  if (!Number.isInteger(d) || d < 2) throw new QecError(`repetitionMemory: distance must be an integer ≥ 2, got ${d}`);
  if (!Number.isInteger(rounds) || rounds < 1) throw new QecError(`repetitionMemory: rounds must be an integer ≥ 1, got ${rounds}`);
  if (basis !== 'Z' && basis !== 'X') throw new QecError(`repetitionMemory: basis must be 'Z' or 'X'`);
  const nz = normaliseNoise(opts.noise);
  const m = d - 1, total = 2 * d - 1;
  const data = Array.from({ length: d }, (_, i) => 2 * i), anc = Array.from({ length: m }, (_, i) => 2 * i + 1);
  const all = Array.from({ length: total }, (_, i) => i);
  const b = circuitBuilder(total);
  const pairs = (shift) => { const t = []; for (let i = 0; i < m; i++) { const dq = data[i + shift], a = anc[i]; if (basis === 'Z') t.push(dq, a); else t.push(a, dq); } return t; };
  b.gate('R', all); b.noise('X_ERROR', nz.reset, all);
  if (basis === 'X') b.gate('H', data);
  for (let r = 0; r < rounds; r++) {
    b.tick();
    b.noise('DEPOLARIZE1', nz.idle, data);
    if (basis === 'X') { b.gate('H', anc); b.noise('DEPOLARIZE1', nz.p, anc); }
    for (const shift of [0, 1]) { const t = pairs(shift); b.gate('CX', t); b.noise('DEPOLARIZE2', nz.p, t); b.tick(); }
    if (basis === 'X') { b.gate('H', anc); b.noise('DEPOLARIZE1', nz.p, anc); }
    b.noise('X_ERROR', nz.measure, anc); b.gate('M', anc); b.gate('R', anc); b.noise('X_ERROR', nz.reset, anc);
    for (let i = 0; i < m; i++) b.detector(r === 0 ? [-m + i] : [-m + i, -2 * m + i], [2 * i + 1, 0, r], basis);
  }
  if (basis === 'X') b.gate('H', data);
  b.noise('X_ERROR', nz.measure, data); b.gate('M', data);
  for (let i = 0; i < m; i++) b.detector([-d + i, -d + i + 1, -d - m + i], [2 * i + 1, 0, rounds], basis);
  b.observable(0, [-d]);
  const coords = {};
  for (const q of all) coords[q] = [q, 0];
  return { qubits: total, coords, instructions: b.instructions, meta: { code: basis === 'Z' ? 'repetition' : 'repetition-phase', distance: d, rounds, basis, noise: nz, mode: 'circuit' } };
}

/**
 * Rotated-surface-code memory experiment with circuit-level noise (the standard construction).
 * Qubits: data q ↦ q (0..d²−1), ancilla of plaquette s ↦ d² + s (plaquette order of getCode('surface', d)).
 * Each round: H on X ancillas, four CX layers in the hook-safe order (code.schedule), H, measure + reset.
 * Detectors: round 0 only for plaquettes of the memory basis, later rounds compare consecutive
 * measurements of every plaquette, and the final transversal data measurement closes the basis
 * plaquettes. Observable 0 is the logical operator of the memory basis. Every DETECTOR carries
 * coords [x, y, round] and basis 'X' | 'Z'. Noise parameters as in repetitionMemory.
 *
 * @param {{distance:number, rounds?:number, basis?:'Z'|'X', noise?:object|number}} opts
 * @returns noisy circuit { qubits, coords, instructions, meta }
 */
export function surfaceMemory(opts) {
  const d = opts.distance, rounds = opts.rounds ?? d, basis = opts.basis || 'Z';
  const code = getCode('surface', d);
  if (!Number.isInteger(rounds) || rounds < 1) throw new QecError(`surfaceMemory: rounds must be an integer ≥ 1, got ${rounds}`);
  if (basis !== 'Z' && basis !== 'X') throw new QecError(`surfaceMemory: basis must be 'Z' or 'X'`);
  const nz = normaliseNoise(opts.noise);
  const n = code.n, m = code.checks.length;
  const data = Array.from({ length: n }, (_, q) => q), anc = code.checks.map(s => n + s.index);
  const xAnc = code.checks.filter(s => s.type === 'X').map(s => n + s.index);
  const at = new Map(code.data.map(q => [`${q.x},${q.y}`, q.index]));
  const layers = [0, 1, 2, 3].map((k) => {
    const t = [], used = new Set();
    for (const s of code.checks) {
      const [dx, dy] = (s.type === 'X' ? SURFACE_X_ORDER : SURFACE_Z_ORDER)[k];
      const q = at.get(`${s.x + dx},${s.y + dy}`);
      if (q === undefined) continue;
      if (used.has(q)) throw new QecError('surfaceMemory: internal schedule conflict');
      used.add(q);
      if (s.type === 'X') t.push(n + s.index, q); else t.push(q, n + s.index);
    }
    return t;
  });
  const b = circuitBuilder(n + m);
  b.gate('R', [...data, ...anc]); b.noise('X_ERROR', nz.reset, [...data, ...anc]);
  if (basis === 'X') b.gate('H', data);
  for (let r = 0; r < rounds; r++) {
    b.tick();
    b.noise('DEPOLARIZE1', nz.idle, data);
    b.gate('H', xAnc); b.noise('DEPOLARIZE1', nz.p, xAnc); b.tick();
    for (const t of layers) { b.gate('CX', t); b.noise('DEPOLARIZE2', nz.p, t); b.tick(); }
    b.gate('H', xAnc); b.noise('DEPOLARIZE1', nz.p, xAnc); b.tick();
    b.noise('X_ERROR', nz.measure, anc); b.gate('M', anc); b.gate('R', anc); b.noise('X_ERROR', nz.reset, anc);
    for (const s of code.checks) {
      if (r === 0) { if (s.type === basis) b.detector([-m + s.index], [s.x, s.y, 0], s.type); }
      else b.detector([-m + s.index, -2 * m + s.index], [s.x, s.y, r], s.type);
    }
  }
  if (basis === 'X') b.gate('H', data);
  b.noise('X_ERROR', nz.measure, data); b.gate('M', data);
  for (const s of code.checks) if (s.type === basis) b.detector([...s.qubits.map(q => -n + q), -n - m + s.index], [s.x, s.y, rounds], s.type);
  b.observable(0, supportOf(basis === 'Z' ? code.logicalZ[0] : code.logicalX[0]).map(q => -n + q));
  const coords = {};
  for (const q of code.data) coords[q.index] = [q.x, q.y];
  for (const s of code.checks) coords[n + s.index] = [s.x, s.y];
  return { qubits: n + m, coords, instructions: b.instructions, meta: { code: 'surface', distance: d, rounds, basis, noise: nz, mode: 'circuit' } };
}

/**
 * Code-capacity memory experiment for any CSS code: noise hits the data once and the syndrome is
 * read perfectly (here: from a noiseless transversal measurement of the data, so no ancillas).
 * noise: 'bitflip' (X_ERROR), 'phaseflip' (Z_ERROR) or 'depolarizing' (DEPOLARIZE1), each with probability p.
 * Default: the error type the chosen basis is sensitive to (basis Z → bitflip, basis X → phaseflip).
 *
 * @param {{code:string, distance?:number, basis?:'Z'|'X', p:number, noise?:string}} opts
 * @returns noisy circuit { qubits, coords, instructions, meta }
 */
export function codeCapacityMemory(opts) {
  const code = getCode(opts.code, opts.distance);
  if (!code.css) throw new QecError(`${code.name} is not a CSS code: there is no transversal-measurement memory experiment. Use decoder 'lookup' (logicalErrorRate) instead.`);
  const basis = opts.basis || defaultBasis(code);
  const checks = code.checks.filter(s => s.type === basis);
  if (!checks.length) throw new QecError(`${code.name} has no ${basis}-type checks; use basis '${basis === 'Z' ? 'X' : 'Z'}'.`);
  const noise = opts.noise || (basis === 'Z' ? 'bitflip' : 'phaseflip');
  const channel = { bitflip: 'X_ERROR', phaseflip: 'Z_ERROR', depolarizing: 'DEPOLARIZE1' }[noise];
  if (!channel) throw new QecError(`Unknown code-capacity noise "${noise}" (bitflip, phaseflip, depolarizing).`);
  const p = opts.p ?? 0;
  if (typeof p !== 'number' || !(p >= 0) || !(p <= 0.75)) throw new QecError(`p must be a probability in [0, 0.75], got ${p}`);
  const n = code.n, data = Array.from({ length: n }, (_, q) => q);
  const b = circuitBuilder(n);
  b.gate('R', data);
  if (basis === 'X') b.gate('H', data);
  b.tick();
  b.noise(channel, p, data);
  b.tick();
  if (basis === 'X') b.gate('H', data);
  b.gate('M', data);
  for (const s of checks) b.detector(s.qubits.map(q => -n + q), [s.x, s.y, 0], basis);
  (basis === 'Z' ? code.logicalZ : code.logicalX).forEach((l, i) => b.observable(i, supportOf(l).map(q => -n + q)));
  const coords = {};
  for (const q of code.data) coords[q.index] = [q.x, q.y];
  return { qubits: n, coords, instructions: b.instructions, meta: { code: code.id, distance: code.distance, rounds: 0, basis, noise, p, mode: 'code-capacity' } };
}

function defaultBasis(code) { return code.checks.some(s => s.type === 'Z') ? 'Z' : 'X'; }

/**
 * One entry point for the three noise models.
 *   mode 'code-capacity'     → codeCapacityMemory (p = data error probability)
 *   mode 'phenomenological'  → rounds of noiseless gates with DEPOLARIZE1(p) on the data before each
 *                              round and measurement flips with probability p
 *   mode 'circuit'           → uniform circuit-level noise of strength p (or an explicit `noise` object)
 * Circuit and phenomenological modes exist for 'repetition', 'repetition-phase' and 'surface'.
 * @param {{code:string, distance?:number, rounds?:number, basis?:string, mode?:string, p?:number, noise?:object|string}} opts
 * @returns noisy circuit
 */
export function memoryExperiment(opts) {
  const mode = opts.mode || 'code-capacity';
  if (mode === 'code-capacity') return codeCapacityMemory({ code: opts.code, distance: opts.distance, basis: opts.basis, p: opts.p, noise: typeof opts.noise === 'string' ? opts.noise : undefined });
  if (mode !== 'circuit' && mode !== 'phenomenological') throw new QecError(`Unknown mode "${mode}" (code-capacity, phenomenological, circuit).`);
  const p = opts.p ?? 0;
  const noise = mode === 'phenomenological' ? { p: 0, measure: p, reset: 0, idle: p } : (opts.noise && typeof opts.noise === 'object' ? opts.noise : { p });
  let out;
  if (opts.code === 'surface') out = surfaceMemory({ distance: opts.distance ?? 3, rounds: opts.rounds, basis: opts.basis || 'Z', noise });
  else if (opts.code === 'repetition' || opts.code === 'repetition-phase') {
    const basis = opts.code === 'repetition' ? 'Z' : 'X';
    if (opts.basis && opts.basis !== basis) throw new QecError(`${CODES[opts.code].name} is a basis-${basis} memory; basis '${opts.basis}' is not protected.`);
    out = repetitionMemory({ distance: opts.distance ?? 3, rounds: opts.rounds, basis, noise });
  } else {
    getCode(opts.code, opts.distance);
    throw new QecError(`${CODES[opts.code].name}: only code-capacity experiments are implemented (multi-round circuits exist for repetition and rotated surface codes).`);
  }
  out.meta.mode = mode;
  return out;
}

// ── decoding graph ───────────────────────────────────────────────────────────
const combine = (a, b) => a * (1 - b) + b * (1 - a);

/**
 * Build a matching graph from error mechanisms on `numNodes` nodes.
 * Mechanisms with one node become boundary edges, with two nodes ordinary edges. Larger ones are
 * decomposed into existing edges whose observable masks add up; those that cannot be decomposed
 * are left out and reported in graph.stats / graph.notes. Parallel edges that disagree about the
 * observable keep the more likely one (reported as ambiguousEdges).
 *
 * @param {number} numNodes
 * @param {Array<{p:number, nodes:number[], obs:number, label?:any}>} mechanisms  obs is a bit mask of flipped observables
 * @returns decoding graph {numNodes, boundary, hasBoundary, edges:[{u,v,p,weight,obs,label}], adjacency, stats, notes}
 */
export function graphFromMechanisms(numNodes, mechanisms) {
  const merged = new Map();
  for (const mech of mechanisms) {
    if (!(mech.p > 0)) continue;
    const nodes = mech.nodes.slice().sort((a, b) => a - b);
    const key = nodes.join(',') + '|' + mech.obs;
    const e = merged.get(key);
    if (e) e.p = combine(e.p, mech.p); else merged.set(key, { p: mech.p, nodes, obs: mech.obs, label: mech.label });
  }
  const variants = new Map();                      // "u,v" → Map(obs → {p, label})
  const addVariant = (key, obs, p, label) => {
    if (!variants.has(key)) variants.set(key, new Map());
    const v = variants.get(key).get(obs);
    if (v) v.p = combine(v.p, p); else variants.get(key).set(obs, { p, label });
  };
  const keyOf = (nodes) => (nodes.length === 1 ? `${nodes[0]},-1` : `${nodes[0]},${nodes[1]}`);
  const hyper = [];
  let undetectable = 0, graphlike = 0;
  for (const mech of merged.values()) {
    if (mech.nodes.length === 0) { if (mech.obs) undetectable = combine(undetectable, mech.p); continue; }
    if (mech.nodes.length <= 2) { graphlike++; addVariant(keyOf(mech.nodes), mech.obs, mech.p, mech.label); } else hyper.push(mech);
  }
  const decompose = (nodes, obs) => {
    if (!nodes.length) return obs === 0 ? [] : null;
    const [a, ...rest] = nodes;
    const options = [[a]];
    for (const b of rest) options.push([a, b]);
    for (const part of options) {
      const key = keyOf(part), vs = variants.get(key);
      if (!vs) continue;
      const remaining = rest.filter(x => x !== part[1]);
      for (const o of vs.keys()) {
        const tail = decompose(remaining, obs ^ o);
        if (tail) return [[key, o], ...tail];
      }
    }
    return null;
  };
  let decomposed = 0, undecomposed = 0, undecomposedProbability = 0;
  for (const mech of hyper) {
    const parts = decompose(mech.nodes, mech.obs);
    if (parts) { decomposed++; for (const [key, o] of parts) addVariant(key, o, mech.p); }
    else { undecomposed++; undecomposedProbability += mech.p; }
  }
  const edges = [], adjacency = Array.from({ length: numNodes }, () => []);
  let ambiguousEdges = 0, clamped = 0, hasBoundary = false;
  for (const [key, vs] of variants) {
    const [u, v] = key.split(',').map(Number);
    let best = null, bestObs = 0;
    for (const [o, e] of vs) if (!best || e.p > best.p) { best = e; bestObs = o; }
    if (vs.size > 1) ambiguousEdges++;
    let weight = Math.log((1 - best.p) / best.p);
    if (!(weight > 1e-9)) { weight = 1e-9; clamped++; }
    const edge = { u, v: v < 0 ? numNodes : v, p: best.p, weight, obs: bestObs, label: best.label };
    if (v < 0) hasBoundary = true;
    adjacency[u].push(edges.length);
    if (v >= 0) adjacency[v].push(edges.length);
    edges.push(edge);
  }
  const notes = [];
  if (decomposed) notes.push(`${decomposed} error mechanism(s) flipping more than two detectors were decomposed into existing edges.`);
  if (undecomposed) notes.push(`${undecomposed} error mechanism(s) (total probability ${undecomposedProbability.toExponential(2)}) flip more than two detectors and could not be decomposed; a matching decoder cannot represent them and they are left out of the graph.`);
  if (ambiguousEdges) notes.push(`${ambiguousEdges} edge(s) have parallel mechanisms that disagree about the observable; the more likely one is kept.`);
  if (undetectable > 0) notes.push(`Undetectable logical errors (no detector fires) have total probability ${undetectable.toExponential(2)}; no decoder can correct them.`);
  if (clamped) notes.push(`${clamped} edge(s) have p ≥ 0.5; their weight was clamped to a small positive value.`);
  return {
    numNodes, boundary: numNodes, hasBoundary, edges, adjacency,
    stats: { mechanisms: merged.size, graphlike, hyperedges: hyper.length, decomposed, undecomposed, undecomposedProbability, ambiguousEdges, undetectableLogicalProbability: undetectable },
    notes,
  };
}

/**
 * Decoding graph of a detector error model.
 * @param dem     result of detectorErrorModel()
 * @param {{basis?:'X'|'Z', detectors?:number[]}} opts  keep only detectors tagged with `basis`
 *        (when the model carries tags) or an explicit list; default: all detectors
 * @returns graph (see graphFromMechanisms) plus detectorOfNode:number[] and nodeOfDetector:Int32Array
 */
export function buildDecodingGraph(dem, opts = {}) {
  let keep;
  if (opts.detectors) keep = opts.detectors.slice();
  else if (opts.basis && dem.detectorBasis && dem.detectorBasis.some(Boolean)) keep = dem.detectorBasis.map((b, i) => (b === opts.basis ? i : -1)).filter(i => i >= 0);
  else keep = Array.from({ length: dem.numDetectors }, (_, i) => i);
  const nodeOfDetector = new Int32Array(dem.numDetectors).fill(-1);
  keep.forEach((d, i) => { nodeOfDetector[d] = i; });
  const mechanisms = dem.errors.map((e) => {
    let obs = 0;
    for (const k of e.observables) obs |= 1 << k;
    return { p: e.p, nodes: e.detectors.filter(d => nodeOfDetector[d] >= 0).map(d => nodeOfDetector[d]), obs };
  });
  const graph = graphFromMechanisms(keep.length, mechanisms);
  graph.detectorOfNode = keep;
  graph.nodeOfDetector = nodeOfDetector;
  graph.numObservables = dem.numObservables;
  return graph;
}

/**
 * Fewest edges of an undetectable logical error in the graph (the graph's effective distance):
 * the shortest closed walk through the boundary — or anywhere, without a boundary — whose edges
 * flip an odd combination of observables. Infinity when the graph contains no logical error.
 */
export function graphDistance(graph) {
  let mask = 0;
  for (const e of graph.edges) mask |= e.obs;
  if (!mask) return Infinity;
  const bits = 32 - Math.clz32(mask);
  if (bits > 6) throw new QecError('graphDistance supports at most 6 observables.');
  const states = 1 << bits, V = graph.numNodes + 1;
  const adj = Array.from({ length: V }, () => []);
  graph.edges.forEach((e) => { adj[e.u].push([e.v, e.obs]); adj[e.v].push([e.u, e.obs]); });
  const from = (source) => {
    const dist = new Int32Array(V * states).fill(-1);
    dist[source * states] = 0;
    const queue = [source * states];
    for (let h = 0; h < queue.length; h++) {
      const cur = queue[h], node = Math.floor(cur / states), o = cur % states;
      if (node === source && o !== 0) return dist[cur];
      for (const [next, eo] of adj[node]) {
        const id = next * states + (o ^ eo);
        if (dist[id] < 0) { dist[id] = dist[cur] + 1; queue.push(id); }
      }
    }
    return Infinity;
  };
  if (graph.hasBoundary) return from(graph.boundary);
  let best = Infinity;
  for (let s = 0; s < graph.numNodes; s++) best = Math.min(best, from(s));
  return best;
}

// ── shortest paths (for matching) ────────────────────────────────────────────
const pathCache = new WeakMap();
const MAX_MATCHING_NODES = 3000;

function shortestPaths(graph) {
  let paths = pathCache.get(graph);
  if (paths) return paths;
  const N = graph.numNodes, C = N + 1;
  if (N > MAX_MATCHING_NODES) throw new DecodeError(`The matching decoder keeps all-pairs shortest paths and is limited to ${MAX_MATCHING_NODES} detectors (this graph has ${N}). Use decoder 'union-find' for larger experiments.`);
  const dist = new Float64Array(N * C).fill(Infinity);
  const obs = new Int32Array(N * C);
  const via = new Int32Array(N * C).fill(-1);        // last edge on the shortest path source → node
  const heapKey = [], heapVal = [];
  const push = (k, v) => {
    let i = heapKey.length; heapKey.push(k); heapVal.push(v);
    while (i > 0) { const p = (i - 1) >> 1; if (heapKey[p] <= k) break; heapKey[i] = heapKey[p]; heapVal[i] = heapVal[p]; i = p; }
    heapKey[i] = k; heapVal[i] = v;
  };
  const pop = () => {
    const top = heapVal[0], k = heapKey.pop(), v = heapVal.pop(), len = heapKey.length;
    if (len) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= len) break;
        if (c + 1 < len && heapKey[c + 1] < heapKey[c]) c++;
        if (heapKey[c] >= k) break;
        heapKey[i] = heapKey[c]; heapVal[i] = heapVal[c]; i = c;
      }
      heapKey[i] = k; heapVal[i] = v;
    }
    return top;
  };
  const done = new Uint8Array(C);
  for (let s = 0; s < N; s++) {
    const base = s * C;
    done.fill(0);
    dist[base + s] = 0;
    push(0, s);
    while (heapKey.length) {
      const key = heapKey[0], u = pop();
      if (done[u] || key > dist[base + u]) continue;
      done[u] = 1;
      if (u === N) continue;                         // paths never continue through the boundary
      for (const ei of graph.adjacency[u]) {
        const e = graph.edges[ei], v = e.u === u ? e.v : e.u, nd = key + e.weight;
        if (nd < dist[base + v]) { dist[base + v] = nd; obs[base + v] = obs[base + u] ^ e.obs; via[base + v] = ei; push(nd, v); }
      }
    }
  }
  paths = { dist, obs, via, C };
  pathCache.set(graph, paths);
  return paths;
}

function pathEdges(graph, paths, s, t, into) {
  let node = t;
  while (node !== s) {
    const ei = paths.via[s * paths.C + node];
    if (ei < 0) throw new DecodeError('internal: broken shortest-path tree');
    into.push(ei);
    const e = graph.edges[ei];
    node = e.u === node ? e.v : e.u;
  }
}

// ── minimum-weight perfect matching ──────────────────────────────────────────
/**
 * Maximum-weight matching in a general graph: Edmonds' blossom algorithm with dual variables, O(n³).
 * weight(u, v) (0-based, u ≠ v) must be a positive integer for every pair. Returns mate[] (−1 = unmatched).
 */
function maxWeightMatching(n, weight) {
  const N = 2 * n + 1, F = n + 1;                    // ids 1..n are vertices, n+1..2n blossoms
  const gu = new Int32Array(N * N), gv = new Int32Array(N * N), gw = new Float64Array(N * N);
  const lab = new Float64Array(N), match = new Int32Array(N), slack = new Int32Array(N), st = new Int32Array(N), pa = new Int32Array(N);
  const S = new Int8Array(N), vis = new Int32Array(N), flowerFrom = new Int32Array(N * F);
  const flower = Array.from({ length: N }, () => []);
  let nx = n, stamp = 0, queue = [], head = 0;
  const slackOf = (u, v) => lab[gu[u * N + v]] + lab[gv[u * N + v]] - 2 * gw[u * N + v];
  const updateSlack = (u, x) => { if (!slack[x] || slackOf(u, x) < slackOf(slack[x], x)) slack[x] = u; };
  const setSlack = (x) => { slack[x] = 0; for (let u = 1; u <= n; u++) if (gw[u * N + x] > 0 && st[u] !== x && S[st[u]] === 0) updateSlack(u, x); };
  const pushQueue = (x) => { if (x <= n) queue.push(x); else for (const y of flower[x]) pushQueue(y); };
  const setSt = (x, b) => { st[x] = b; if (x > n) for (const y of flower[x]) setSt(y, b); };
  const getPr = (b, xr) => {
    const f = flower[b], pr = f.indexOf(xr);
    if (pr % 2 === 1) { flower[b] = [f[0], ...f.slice(1).reverse()]; return f.length - pr; }
    return pr;
  };
  const setMatch = (u, v) => {
    match[u] = gv[u * N + v];
    if (u <= n) return;
    const xr = flowerFrom[u * F + gu[u * N + v]], pr = getPr(u, xr);
    for (let i = 0; i < pr; i++) setMatch(flower[u][i], flower[u][i ^ 1]);
    setMatch(xr, v);
    flower[u] = [...flower[u].slice(pr), ...flower[u].slice(0, pr)];
  };
  const augment = (u, v) => {
    for (;;) {
      const xnv = st[match[u]];
      setMatch(u, v);
      if (!xnv) return;
      setMatch(xnv, st[pa[xnv]]);
      u = st[pa[xnv]]; v = xnv;
    }
  };
  const getLca = (u, v) => {
    stamp++;
    while (u || v) {
      if (u) {
        if (vis[u] === stamp) return u;
        vis[u] = stamp;
        u = st[match[u]];
        if (u) u = st[pa[u]];
      }
      const t = u; u = v; v = t;
    }
    return 0;
  };
  const addBlossom = (u, lca, v) => {
    let b = n + 1;
    while (b <= nx && st[b]) b++;
    if (b > nx) nx++;
    lab[b] = 0; S[b] = 0; match[b] = match[lca];
    const left = [];
    for (let x = u, y; x !== lca; x = st[pa[y]]) { left.push(x); y = st[match[x]]; left.push(y); pushQueue(y); }
    const f = [lca, ...left.reverse()];
    for (let x = v, y; x !== lca; x = st[pa[y]]) { f.push(x); y = st[match[x]]; f.push(y); pushQueue(y); }
    flower[b] = f;
    setSt(b, b);
    for (let x = 1; x <= nx; x++) { gw[b * N + x] = 0; gw[x * N + b] = 0; }
    for (let x = 1; x <= n; x++) flowerFrom[b * F + x] = 0;
    for (const xs of f) {
      for (let x = 1; x <= nx; x++) {
        if (gw[xs * N + x] > 0 && (gw[b * N + x] === 0 || slackOf(xs, x) < slackOf(b, x))) {
          gu[b * N + x] = gu[xs * N + x]; gv[b * N + x] = gv[xs * N + x]; gw[b * N + x] = gw[xs * N + x];
          gu[x * N + b] = gu[x * N + xs]; gv[x * N + b] = gv[x * N + xs]; gw[x * N + b] = gw[x * N + xs];
        }
      }
      for (let x = 1; x <= n; x++) if (flowerFrom[xs * F + x]) flowerFrom[b * F + x] = xs;
    }
    setSlack(b);
  };
  const expandBlossom = (b) => {
    for (const x of flower[b]) setSt(x, x);
    const xr = flowerFrom[b * F + gu[b * N + pa[b]]], pr = getPr(b, xr);
    const f = flower[b];
    for (let i = 0; i < pr; i += 2) {
      const xs = f[i], xns = f[i + 1];
      pa[xs] = gu[xns * N + xs];
      S[xs] = 1; S[xns] = 0;
      slack[xs] = 0; setSlack(xns);
      pushQueue(xns);
    }
    S[xr] = 1; pa[xr] = pa[b];
    for (let i = pr + 1; i < f.length; i++) { S[f[i]] = -1; setSlack(f[i]); }
    st[b] = 0;
  };
  const onFoundEdge = (eu, ev) => {
    const u = st[eu], v = st[ev];
    if (S[v] === -1) {
      pa[v] = eu; S[v] = 1;
      const nu = st[match[v]];
      slack[v] = 0; slack[nu] = 0;
      S[nu] = 0; pushQueue(nu);
    } else if (S[v] === 0) {
      const lca = getLca(u, v);
      if (!lca) { augment(u, v); augment(v, u); return true; }
      addBlossom(u, lca, v);
    }
    return false;
  };
  const phase = () => {
    S.fill(-1, 0, nx + 1); slack.fill(0, 0, nx + 1);
    queue = []; head = 0;
    for (let x = 1; x <= nx; x++) if (st[x] === x && !match[x]) { pa[x] = 0; S[x] = 0; pushQueue(x); }
    if (!queue.length) return false;
    for (;;) {
      while (head < queue.length) {
        const u = queue[head++];
        if (S[st[u]] === 1) continue;
        for (let v = 1; v <= n; v++) {
          if (gw[u * N + v] > 0 && st[u] !== st[v]) {
            if (slackOf(u, v) === 0) { if (onFoundEdge(gu[u * N + v], gv[u * N + v])) return true; }
            else updateSlack(u, st[v]);
          }
        }
      }
      let d = Infinity;
      for (let b = n + 1; b <= nx; b++) if (st[b] === b && S[b] === 1) d = Math.min(d, lab[b] / 2);
      for (let x = 1; x <= nx; x++) if (st[x] === x && slack[x]) {
        if (S[x] === -1) d = Math.min(d, slackOf(slack[x], x));
        else if (S[x] === 0) d = Math.min(d, slackOf(slack[x], x) / 2);
      }
      for (let u = 1; u <= n; u++) {
        if (S[st[u]] === 0) { if (lab[u] <= d) return false; lab[u] -= d; } else if (S[st[u]] === 1) lab[u] += d;
      }
      for (let b = n + 1; b <= nx; b++) if (st[b] === b) {
        if (S[b] === 0) lab[b] += 2 * d; else if (S[b] === 1) lab[b] -= 2 * d;
      }
      queue = []; head = 0;
      for (let x = 1; x <= nx; x++) {
        if (st[x] === x && slack[x] && st[slack[x]] !== x && slackOf(slack[x], x) === 0) {
          if (onFoundEdge(gu[slack[x] * N + x], gv[slack[x] * N + x])) return true;
        }
      }
      for (let b = n + 1; b <= nx; b++) if (st[b] === b && S[b] === 1 && lab[b] === 0) expandBlossom(b);
    }
  };
  let wMax = 0;
  for (let u = 0; u <= n; u++) st[u] = u;
  for (let u = 1; u <= n; u++) for (let v = 1; v <= n; v++) {
    const w = u === v ? 0 : weight(u - 1, v - 1);
    gu[u * N + v] = u; gv[u * N + v] = v; gw[u * N + v] = w;
    flowerFrom[u * F + v] = u === v ? u : 0;
    if (w > wMax) wMax = w;
  }
  for (let u = 1; u <= n; u++) lab[u] = wMax;
  while (phase()) { /* one augmentation per phase */ }
  const mate = new Int32Array(n);
  for (let u = 1; u <= n; u++) mate[u - 1] = match[u] - 1;
  return mate;
}

/**
 * Exact minimum-weight perfect matching on n nodes (n even).
 * cost(i, j) ≥ 0 for i ≠ j; Infinity forbids the pair. Costs are quantised to 2^-20 of the largest
 * finite cost before matching, so "exact" holds up to that resolution.
 *
 * @param {number} n
 * @param {(i:number, j:number) => number} cost  symmetric
 * @param {{method?:'blossom'|'dp'}} opts  'dp' is an independent O(2ⁿ·n) subset dynamic programme (n ≤ 22)
 * @returns {{mate:Int32Array, weight:number, method:string}}
 */
export function minWeightPerfectMatching(n, cost, opts = {}) {
  if (n % 2) throw new DecodeError(`A perfect matching needs an even number of nodes (got ${n}).`);
  const method = opts.method || 'blossom';
  const mate = new Int32Array(n).fill(-1);
  if (n === 0) return { mate, weight: 0, method };
  if (method === 'dp') {
    if (n > 22) throw new DecodeError(`The subset dynamic programme is limited to 22 nodes (got ${n}); use method 'blossom'.`);
    const full = (1 << n) - 1;
    const best = new Float64Array(full + 1).fill(Infinity), choice = new Int8Array(full + 1).fill(-1);
    best[0] = 0;
    for (let mask = 1; mask <= full; mask++) {
      const i = 31 - Math.clz32(mask & -mask);
      const rest = mask ^ (1 << i);
      for (let j = i + 1; j < n; j++) {
        if (!(rest & (1 << j))) continue;
        const sub = best[rest ^ (1 << j)];
        if (sub === Infinity) continue;
        const w = cost(i, j) + sub;
        if (w < best[mask]) { best[mask] = w; choice[mask] = j; }
      }
    }
    if (best[full] === Infinity) throw new DecodeError('No perfect matching exists on the allowed pairs.');
    for (let mask = full; mask;) {
      const i = 31 - Math.clz32(mask & -mask), j = choice[mask];
      mate[i] = j; mate[j] = i;
      mask ^= (1 << i) | (1 << j);
    }
    return { mate, weight: best[full], method };
  }
  let maxFinite = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const c = cost(i, j); if (c !== Infinity && c > maxFinite) maxFinite = c; }
  const scale = maxFinite > 0 ? 1048576 / maxFinite : 1;
  const wMax = Math.round(maxFinite * scale);
  const big = (n / 2) * wMax + 2;                    // makes every allowed perfect matching beat any other matching
  const result = maxWeightMatching(n, (i, j) => { const c = cost(i, j); return c === Infinity ? 1 : big - Math.round(c * scale); });
  let weight = 0;
  for (let i = 0; i < n; i++) {
    const j = result[i];
    if (j < 0 || cost(i, j) === Infinity) throw new DecodeError('No perfect matching exists on the allowed pairs.');
    mate[i] = j;
    if (j > i) weight += cost(i, j);
  }
  return { mate, weight, method };
}

const DP_DEFECT_LIMIT = 10;

/** MWPM decoding of a defect set: returns { obs, weight, edges? }. */
function decodeMatching(graph, defects, opts) {
  const k = defects.length;
  const out = { obs: 0, weight: 0 };
  if (opts.returnEdges) out.edges = [];
  if (!k) return out;
  if (k > (opts.maxDefects ?? 400)) throw new DecodeError(`${k} defects exceed the matching decoder's limit of ${opts.maxDefects ?? 400} per shot (O(n³) blossom). Use decoder 'union-find'.`);
  const paths = shortestPaths(graph), C = paths.C, B = graph.boundary;
  const D = (i, j) => paths.dist[defects[i] * C + defects[j]];
  const DB = (i) => paths.dist[defects[i] * C + B];
  const pairs = [];                                  // [i, j] with j = -1 for the boundary
  const method = opts.method || (k <= DP_DEFECT_LIMIT ? 'dp' : 'blossom');
  if (method === 'dp') {
    if (k > 20) throw new DecodeError(`The subset dynamic programme is limited to 20 defects (got ${k}).`);
    const full = (1 << k) - 1;
    const best = new Float64Array(full + 1).fill(Infinity), choice = new Int8Array(full + 1).fill(-2);
    best[0] = 0;
    for (let mask = 1; mask <= full; mask++) {
      const i = 31 - Math.clz32(mask & -mask), rest = mask ^ (1 << i);
      let w = DB(i) + best[rest], c = -1;
      if (!(w < Infinity)) { w = Infinity; c = -2; }
      for (let j = i + 1; j < k; j++) {
        if (!(rest & (1 << j))) continue;
        const cand = D(i, j) + best[rest ^ (1 << j)];
        if (cand < w) { w = cand; c = j; }
      }
      best[mask] = w; choice[mask] = c;
    }
    if (best[full] === Infinity) throw new DecodeError('The syndrome cannot be matched: an odd group of defects has no path to a boundary.');
    for (let mask = full; mask;) {
      const i = 31 - Math.clz32(mask & -mask), j = choice[mask];
      pairs.push([i, j]);
      mask ^= (1 << i) | (j >= 0 ? 1 << j : 0);
    }
  } else {
    // Each defect gets a private boundary copy; copies pair up among themselves for free.
    const withBoundary = graph.hasBoundary;
    if (!withBoundary && k % 2) throw new DecodeError('The syndrome cannot be matched: odd number of defects in a graph without boundary.');
    const n = withBoundary ? 2 * k : k;
    const cost = (a, b) => {
      if (a > b) { const t = a; a = b; b = t; }
      if (b < k) return D(a, b);
      if (a >= k) return 0;
      return b - k === a ? DB(a) : Infinity;
    };
    const { mate } = minWeightPerfectMatching(n, cost);
    for (let i = 0; i < k; i++) { const j = mate[i]; if (j >= k) pairs.push([i, -1]); else if (j > i) pairs.push([i, j]); }
  }
  for (const [i, j] of pairs) {
    const s = defects[i], t = j < 0 ? B : defects[j];
    out.obs ^= paths.obs[s * C + t];
    out.weight += paths.dist[s * C + t];
    if (out.edges) pathEdges(graph, paths, s, t, out.edges);
  }
  if (out.edges) out.edges = oddOccurrences(out.edges);
  return out;
}

function oddOccurrences(list) {
  const count = new Map();
  for (const e of list) count.set(e, (count.get(e) || 0) + 1);
  return [...count].filter(([, c]) => c % 2).map(([e]) => e).sort((a, b) => a - b);
}

// ── union-find decoder (Delfosse–Nickerson) ──────────────────────────────────
const ufCache = new WeakMap();

function gcd(a, b) { while (b) { const t = a % b; a = b; b = t; } return a; }

/**
 * Static structure for the union-find decoder. Every boundary edge gets its own virtual boundary
 * vertex so clusters never merge through the boundary. Edge lengths are even integers: 2 for an
 * unweighted graph, otherwise proportional to the edge weight at `resolution` steps per lightest edge.
 */
function unionFindStructure(graph, weighted, resolution) {
  const cacheKey = `${weighted ? 1 : 0}:${resolution}`;
  let byKey = ufCache.get(graph);
  if (!byKey) { byKey = new Map(); ufCache.set(graph, byKey); }
  if (byKey.has(cacheKey)) return byKey.get(cacheKey);
  const N = graph.numNodes, E = graph.edges.length;
  const eu = new Int32Array(E), ev = new Int32Array(E), length = new Int32Array(E);
  let V = N, wMin = Infinity;
  for (const e of graph.edges) wMin = Math.min(wMin, e.weight);
  graph.edges.forEach((e, i) => {
    eu[i] = e.u;
    ev[i] = e.v === graph.boundary ? V++ : e.v;
    length[i] = weighted ? Math.max(1, Math.round((resolution * e.weight) / wMin)) : 1;
  });
  let g = 0;
  for (let i = 0; i < E; i++) g = gcd(g, length[i]);
  for (let i = 0; i < E; i++) length[i] = 2 * (length[i] / (g || 1));
  const degree = new Int32Array(V + 1);
  for (let i = 0; i < E; i++) { degree[eu[i] + 1]++; degree[ev[i] + 1]++; }
  for (let v = 0; v < V; v++) degree[v + 1] += degree[v];
  const adjStart = degree, fill = adjStart.slice(0, V), adjEdge = new Int32Array(2 * E);
  for (let i = 0; i < E; i++) { adjEdge[fill[eu[i]]++] = i; adjEdge[fill[ev[i]]++] = i; }
  const s = {
    N, V, E, eu, ev, length, adjStart, adjEdge,
    parent: Int32Array.from({ length: V }, (_, i) => i), parity: new Uint8Array(V),
    boundaryVertex: Int32Array.from({ length: V }, (_, i) => (i >= N ? i : -1)),
    members: new Array(V).fill(null), growth: new Int32Array(E), defect: new Uint8Array(V),
    seen: new Int32Array(V), treeEdge: new Int32Array(V), stamp: 0,
  };
  byKey.set(cacheKey, s);
  return s;
}

/** Union-find decoding of a defect set: returns { obs, edges?, growthRounds }. */
function decodeUnionFind(graph, defects, opts) {
  const out = { obs: 0, growthRounds: 0 };
  if (opts.returnEdges) out.edges = [];
  if (!defects.length) return out;
  const s = unionFindStructure(graph, opts.weighted !== false, opts.resolution ?? 4);
  const { N, eu, ev, length, adjStart, adjEdge, parent, parity, boundaryVertex, members, growth, defect } = s;
  const touchedV = [], touchedE = [];
  const find = (v) => { while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v]; } return v; };
  const membersOf = (r) => members[r] || (members[r] = [r]);
  for (const v of defects) {
    if (defect[v]) { cleanup(); throw new DecodeError(`Defect ${v} listed twice.`); }
    defect[v] = 1; parity[v] = 1; touchedV.push(v);
  }
  function cleanup() {
    for (const v of touchedV) { parent[v] = v; parity[v] = 0; boundaryVertex[v] = v >= N ? v : -1; members[v] = null; defect[v] = 0; }
    for (const e of touchedE) growth[e] = 0;
  }
  try {
    let odd = defects.slice();
    while (odd.length) {
      out.growthRounds++;
      const full = [];
      let grew = false;
      for (const r of odd) {
        const list = membersOf(r);
        for (let k = 0, len = list.length; k < len; k++) {
          const v = list[k];
          for (let a = adjStart[v]; a < adjStart[v + 1]; a++) {
            const e = adjEdge[a];
            if (growth[e] >= length[e]) continue;
            if (growth[e] === 0) touchedE.push(e);
            grew = true;
            if (++growth[e] >= length[e]) full.push(e);
          }
        }
      }
      if (!grew) throw new DecodeError('The syndrome cannot be decoded: an odd cluster fills its whole component and there is no boundary.');
      for (const e of full) {
        let a = find(eu[e]), b = find(ev[e]);
        if (a === b) continue;
        const la = membersOf(a), lb = membersOf(b);
        if (la.length < lb.length) { const t = a; a = b; b = t; }
        touchedV.push(a, b);
        parent[b] = a;
        parity[a] ^= parity[b];
        if (boundaryVertex[a] < 0) boundaryVertex[a] = boundaryVertex[b];
        const big = members[a], small = members[b];
        for (const v of small) big.push(v);
        members[b] = null;
      }
      const next = [], taken = new Set();
      for (const r0 of odd) {
        const r = find(r0);
        if (parity[r] && boundaryVertex[r] < 0 && !taken.has(r)) { taken.add(r); next.push(r); }
      }
      odd = next;
    }
    // Peeling: spanning tree of every cluster, leaves first.
    const stamp = ++s.stamp, seen = s.seen, treeEdge = s.treeEdge;
    for (const d0 of defects) {
      if (seen[d0] === stamp) continue;
      const cluster = find(d0);
      const root = boundaryVertex[cluster] >= 0 ? boundaryVertex[cluster] : d0;
      const order = [root];
      seen[root] = stamp; treeEdge[root] = -1;
      for (let h = 0; h < order.length; h++) {
        const v = order[h];
        for (let a = adjStart[v]; a < adjStart[v + 1]; a++) {
          const e = adjEdge[a];
          if (growth[e] < length[e]) continue;
          const w = eu[e] === v ? ev[e] : eu[e];
          if (seen[w] === stamp) continue;
          seen[w] = stamp; treeEdge[w] = e; order.push(w);
        }
      }
      for (let h = order.length - 1; h > 0; h--) {
        const v = order[h];
        if (!defect[v]) continue;
        const e = treeEdge[v], up = eu[e] === v ? ev[e] : eu[e];
        defect[v] = 0; defect[up] ^= 1; touchedV.push(up);
        out.obs ^= graph.edges[e].obs;
        if (out.edges) out.edges.push(e);
      }
      if (root < N && defect[root]) throw new DecodeError('internal: union-find left an unpaired defect');
      defect[root] = 0;
    }
  } finally {
    cleanup();
  }
  if (out.edges) out.edges.sort((a, b) => a - b);
  return out;
}

/**
 * Decode one syndrome on a decoding graph.
 *
 * @param graph    from buildDecodingGraph / graphFromMechanisms
 * @param {number[]} defects  graph nodes whose detector fired
 * @param {{decoder?:'mwpm'|'union-find'|'none', returnEdges?:boolean, method?:'dp'|'blossom', weighted?:boolean, resolution?:number, maxDefects?:number}} opts
 *   mwpm: exact minimum-weight perfect matching (subset DP up to 10 defects, blossom beyond; `method` forces one)
 *   union-find: Delfosse–Nickerson cluster growth + peeling; `weighted` (default true) grows edges in proportion to their weight
 *   none: predicts no observable flip (baseline)
 * @returns {{obs:number, observables:number[], edges?:number[], weight?:number, decoder:string, exact:boolean}}
 *   obs is the bit mask of observables the correction flips; edges are indices into graph.edges
 */
export function decode(graph, defects, opts = {}) {
  const decoder = opts.decoder || 'mwpm';
  let r;
  if (decoder === 'mwpm') r = decodeMatching(graph, defects, opts);
  else if (decoder === 'union-find') r = decodeUnionFind(graph, defects, opts);
  else if (decoder === 'none') r = { obs: 0, edges: opts.returnEdges ? [] : undefined };
  else throw new DecodeError(`Unknown decoder "${decoder}" (mwpm, union-find, lookup, none). The lookup decoder works on codes, not graphs: see logicalErrorRate / injectAndDecode.`);
  const observables = [];
  for (let k = 0; k < 31; k++) if (r.obs & (1 << k)) observables.push(k);
  return { ...r, observables, decoder, exact: decoder === 'mwpm' };
}

// ── lookup-table decoder ─────────────────────────────────────────────────────
const lookupCache = new Map();

function pauliMasks(code) {
  if (code.n > 30 || code.checks.length > 30) throw new QecError(`The lookup decoder handles codes with at most 30 qubits and 30 checks (${code.name} has ${code.n} and ${code.checks.length}). Use 'mwpm' or 'union-find'.`);
  const col = (tests, q, ch) => { let m = 0; tests.forEach((t, i) => { if (t[q] !== 'I' && t[q] !== ch) m |= 1 << i; }); return m; };
  const n = code.n;
  return {
    synX: Array.from({ length: n }, (_, q) => col(code.stabilizers, q, 'X')),
    synZ: Array.from({ length: n }, (_, q) => col(code.stabilizers, q, 'Z')),
    logX: Array.from({ length: n }, (_, q) => col(code.logicalZ, q, 'X')),   // X on q flips these logical-Z values
    logZ: Array.from({ length: n }, (_, q) => col(code.logicalX, q, 'Z')),   // Z on q flips these logical-X values
  };
}

/**
 * Minimum-weight lookup table: syndrome → lightest Pauli error with that syndrome, found by
 * enumerating errors in order of weight (ties: first in lexicographic qubit order, X before Y before Z).
 *
 * @param code  from getCode()
 * @param {{errorTypes?:'X'|'Z'|'XYZ', budget?:number}} opts  which single-qubit errors are possible
 * @returns {{table:Map<number,{x:number,z:number,weight:number}>, errorTypes:string, maxWeight:number, entries:number}}
 *   keys are syndrome bit masks (bit s = check s fires); x / z are qubit bit masks of the correction
 */
export function buildLookup(code, opts = {}) {
  const errorTypes = opts.errorTypes || 'XYZ';
  const key = `${code.id}:${code.distance}:${errorTypes}`;
  if (lookupCache.has(key)) return lookupCache.get(key);
  const masks = pauliMasks(code), n = code.n;
  const letters = errorTypes === 'X' ? [1] : errorTypes === 'Z' ? [2] : [1, 3, 2];
  const budget = opts.budget ?? 2e7;
  const table = new Map([[0, { x: 0, z: 0, weight: 0 }]]);
  let visited = 0, maxWeight = 0;
  for (let w = 1; w <= n; w++) {
    let added = 0;
    const search = (start, left, x, z, syn) => {
      if (left === 0) { if (!table.has(syn)) { table.set(syn, { x, z, weight: w }); added++; } return; }
      for (let q = start; q <= n - left; q++) for (const l of letters) {
        if (++visited > budget) throw new QecError(`Lookup table for ${code.name} (${errorTypes} errors) needs more than ${budget} enumeration steps. Use 'mwpm' or 'union-find'.`);
        search(q + 1, left - 1, l & 1 ? x | (1 << q) : x, l & 2 ? z | (1 << q) : z, syn ^ (l & 1 ? masks.synX[q] : 0) ^ (l & 2 ? masks.synZ[q] : 0));
      }
    };
    search(0, w, 0, 0, 0);
    if (!added) break;
    maxWeight = w;
  }
  const out = { table, errorTypes, maxWeight, entries: table.size };
  lookupCache.set(key, out);
  return out;
}

function parity32(v) { v ^= v >>> 16; v ^= v >>> 8; v ^= v >>> 4; return (0x6996 >>> (v & 15)) & 1; }

/** Syndrome mask and logical-flip masks of the Pauli with X part `x` and Z part `z` (qubit bit masks). */
function evaluatePauli(masks, n, x, z) {
  let syn = 0, flipZ = 0, flipX = 0;
  for (let q = 0; q < n; q++) {
    if (x & (1 << q)) { syn ^= masks.synX[q]; flipZ ^= masks.logX[q]; }
    if (z & (1 << q)) { syn ^= masks.synZ[q]; flipX ^= masks.logZ[q]; }
  }
  return { syn, flipZ, flipX };
}
void parity32;

// ── single-shot syndrome explorer ────────────────────────────────────────────
const codeGraphCache = new Map();

/** Code-capacity matching graph for errors of type 'X' (detected by Z checks) or 'Z'. Edge label = data qubit. */
function codeGraph(code, errorType) {
  const key = `${code.id}:${code.distance}:${errorType}`;
  if (codeGraphCache.has(key)) return codeGraphCache.get(key);
  const detecting = errorType === 'X' ? 'Z' : 'X';
  const checks = code.checks.filter(s => s.type === detecting);
  const logicals = errorType === 'X' ? code.logicalZ : code.logicalX;
  const mechanisms = [];
  for (let q = 0; q < code.n; q++) {
    const nodes = [];
    checks.forEach((s, i) => { if (s.pauli[q] !== 'I') nodes.push(i); });
    if (nodes.length > 2) throw new DecodeError(`${code.name}: data qubit ${q} sits in ${nodes.length} ${detecting}-type checks, so ${errorType} errors are not matchable. Use decoder 'lookup'.`);
    let obs = 0;
    logicals.forEach((l, i) => { if (l[q] !== 'I') obs |= 1 << i; });
    mechanisms.push({ p: 0.01, nodes, obs, label: q });
  }
  const graph = graphFromMechanisms(checks.length, mechanisms);
  graph.checkOfNode = checks.map(s => s.index);
  codeGraphCache.set(key, graph);
  return graph;
}

/** True when every data qubit touches at most two checks of each type (CSS codes only), so matching applies. */
function isMatchable(code) {
  if (!code.css) return false;
  for (let q = 0; q < code.n; q++) for (const type of ['X', 'Z']) if (code.checks.filter(s => s.type === type && s.pauli[q] !== 'I').length > 2) return false;
  return true;
}

function maskToPauli(n, x, z) {
  let s = '';
  for (let q = 0; q < n; q++) s += (x >> q) & 1 ? ((z >> q) & 1 ? 'Y' : 'X') : ((z >> q) & 1 ? 'Z' : 'I');
  return s;
}

/**
 * Decode an error given as a Pauli string under perfect syndrome measurement.
 * @returns the same shape as injectAndDecode
 */
function decodePauli(code, errorPauli, decoderName) {
  const n = code.n;
  const decoder = decoderName || (isMatchable(code) ? 'mwpm' : 'lookup');
  const fired = code.checks.filter(s => !pauliCommute(s.pauli, errorPauli));
  let correction = 'I'.repeat(n);
  if (decoder === 'none') { /* identity */ } else if (decoder === 'lookup') {
    const masks = pauliMasks(code);
    let syn = 0;
    for (const s of fired) syn |= 1 << s.index;
    let cx = 0, cz = 0;
    if (code.css) {
      let zChecks = 0;
      for (const s of code.checks) if (s.type === 'Z') zChecks |= 1 << s.index;
      const ex = buildLookup(code, { errorTypes: 'X' }).table.get(syn & zChecks);
      const ez = buildLookup(code, { errorTypes: 'Z' }).table.get(syn & ~zChecks);
      if (!ex || !ez) throw new DecodeError('Syndrome missing from the lookup table.');
      cx = ex.x; cz = ez.z;
    } else {
      const e = buildLookup(code, { errorTypes: 'XYZ' }).table.get(syn);
      if (!e) throw new DecodeError('Syndrome missing from the lookup table.');
      cx = e.x; cz = e.z;
    }
    void masks;
    correction = maskToPauli(n, cx, cz);
  } else if (decoder === 'mwpm' || decoder === 'union-find') {
    if (!code.css) throw new DecodeError(`${code.name} is not CSS; matching decoders do not apply. Use decoder 'lookup'.`);
    const letters = new Array(n).fill(0);            // bit 0 = X, bit 1 = Z
    for (const [errorType, bit] of [['X', 1], ['Z', 2]]) {
      const detecting = errorType === 'X' ? 'Z' : 'X';
      if (!code.checks.some(s => s.type === detecting)) continue;
      const graph = codeGraph(code, errorType);
      const firedSet = new Set(fired.map(s => s.index));
      const defects = [];
      graph.checkOfNode.forEach((c, node) => { if (firedSet.has(c)) defects.push(node); });
      const r = decode(graph, defects, { decoder, returnEdges: true });
      for (const ei of r.edges) letters[graph.edges[ei].label] ^= bit;
    }
    correction = letters.map(l => 'IXZY'[l]).join('');
  } else throw new DecodeError(`Unknown decoder "${decoder}" (mwpm, union-find, lookup, none).`);

  const residual = pauliProduct(errorPauli, correction);
  const syndromeCleared = code.stabilizers.every(s => pauliCommute(s, residual));
  const flipX = code.logicalZ.map(l => !pauliCommute(l, residual));    // residual acts as logical X (or Y) on qubit i
  const flipZ = code.logicalX.map(l => !pauliCommute(l, residual));
  const toList = (p) => supportOf(p).map(q => ({ qubit: q, pauli: p[q] }));
  return {
    code: code.id, distance: code.distance, decoder,
    error: errorPauli, errorWeight: pauliWeight(errorPauli),
    syndrome: fired.map(s => s.index),
    firedPlaquettes: fired.map(s => ({ index: s.index, type: s.type, x: s.x, y: s.y })),
    correction: toList(correction), correctionPauli: correction,
    residual, residualWeight: pauliWeight(residual), syndromeCleared,
    logicalFlip: { x: flipX.some(Boolean), z: flipZ.some(Boolean), perQubit: flipX.map((fx, i) => ({ x: fx, z: flipZ[i] })) },
    success: syndromeCleared && !flipX.some(Boolean) && !flipZ.some(Boolean),
  };
}

/**
 * Syndrome explorer: inject Pauli errors on data qubits, measure the syndrome perfectly, decode.
 *
 * @param {{code:string, distance?:number, errors:Array<{qubit:number, pauli:'X'|'Y'|'Z'}>, decoder?:'mwpm'|'union-find'|'lookup'|'none'}} opts
 *   Several errors on one qubit multiply. Default decoder: 'mwpm' for matchable CSS codes (surface, toric, repetition, Shor), 'lookup' otherwise.
 * @returns {{code, distance, decoder, error:string, errorWeight:number,
 *   syndrome:number[],                         // indices of the plaquettes (checks) that fire
 *   firedPlaquettes:Array<{index,type,x,y}>,
 *   correction:Array<{qubit,pauli}>, correctionPauli:string,
 *   residual:string, residualWeight:number,    // error · correction (up to phase)
 *   syndromeCleared:boolean,                   // the residual commutes with every check
 *   logicalFlip:{x:boolean, z:boolean, perQubit:Array<{x,z}>},   // x: residual acts as a logical X (bit flip)
 *   success:boolean}}
 */
export function injectAndDecode(opts) {
  const code = getCode(opts.code, opts.distance);
  let error = 'I'.repeat(code.n);
  for (const e of opts.errors || []) {
    if (!Number.isInteger(e.qubit) || e.qubit < 0 || e.qubit >= code.n) throw new QecError(`injectAndDecode: qubit ${e.qubit} out of range (0..${code.n - 1})`);
    if (!/^[XYZ]$/.test(e.pauli)) throw new QecError(`injectAndDecode: pauli must be X, Y or Z, got "${e.pauli}"`);
    error = pauliProduct(error, pauliOn(code.n, [e.qubit], e.pauli));
  }
  return decodePauli(code, error, opts.decoder);
}

// ── logical error rate experiments ───────────────────────────────────────────
const SAMPLE_BATCH = 4096;

/**
 * Sample a memory experiment and decode every shot.
 * @param noisy   noisy circuit with DETECTORs and OBSERVABLE_INCLUDEs
 * @param {{shots?:number, seed?:number, decoder?:string, basis?:'X'|'Z', decoderOptions?:object}} opts
 *        basis selects the detectors that enter the graph (default noisy.meta.basis, else all)
 * @returns {{shots, failures, rate, stderr, decoder, numDetectors, graph:{nodes, edges, stats, notes}, timeMs, sampleMs, decodeMs}}
 */
export function runMemoryExperiment(noisy, opts = {}) {
  const t0 = now();
  const shots = opts.shots ?? 1000, decoder = opts.decoder || 'mwpm', seed = opts.seed ?? 1;
  if (!Number.isInteger(shots) || shots < 1) throw new QecError(`shots must be a positive integer, got ${shots}`);
  const dem = detectorErrorModel(noisy);
  const graph = buildDecodingGraph(dem, { basis: opts.basis || (noisy.meta && noisy.meta.basis) });
  const keep = graph.detectorOfNode, nDet = dem.numDetectors, nObs = dem.numObservables;
  const decoderOptions = { ...(opts.decoderOptions || {}), decoder };
  const cache = graph.numNodes <= 26 ? new Map() : null;
  let failures = 0, done = 0, batchIndex = 0, sampleMs = 0;
  const defects = [];
  while (done < shots) {
    const count = Math.min(SAMPLE_BATCH, shots - done);
    const ts = now();
    const sample = sampleDetectors(noisy, { shots: count, seed: seed + 104729 * batchIndex++ });
    sampleMs += now() - ts;
    for (let s = 0; s < count; s++) {
      let actual = 0;
      for (let k = 0; k < nObs; k++) if (sample.observables[s * nObs + k]) actual |= 1 << k;
      defects.length = 0;
      let key = 0;
      const row = s * nDet;
      for (let i = 0; i < keep.length; i++) if (sample.detectors[row + keep[i]]) { defects.push(i); key |= 1 << i; }
      let predicted = 0;
      if (defects.length && decoder !== 'none') {
        if (cache && cache.has(key)) predicted = cache.get(key);
        else { predicted = decode(graph, defects, decoderOptions).obs; if (cache) cache.set(key, predicted); }
      }
      if (predicted !== actual) failures++;
    }
    done += count;
  }
  const rate = failures / shots, timeMs = now() - t0;
  return {
    shots, failures, rate, stderr: Math.sqrt((rate * (1 - rate)) / shots), decoder, numDetectors: nDet,
    graph: { nodes: graph.numNodes, edges: graph.edges.length, stats: graph.stats, notes: graph.notes },
    timeMs, sampleMs, decodeMs: timeMs - sampleMs,
  };
}

/** Code-capacity Monte Carlo at the Pauli level with the lookup decoder. */
function lookupExperiment(code, { p, shots, seed, noise }) {
  const masks = pauliMasks(code), n = code.n;
  const errorTypes = noise === 'bitflip' ? 'X' : noise === 'phaseflip' ? 'Z' : 'XYZ';
  const css = code.css;
  let zChecks = 0;
  for (const s of code.checks) if (s.type === 'Z') zChecks |= 1 << s.index;
  const tableX = css && errorTypes !== 'Z' ? buildLookup(code, { errorTypes: 'X' }).table : null;
  const tableZ = css && errorTypes !== 'X' ? buildLookup(code, { errorTypes: 'Z' }).table : null;
  const tableAll = css ? null : buildLookup(code, { errorTypes }).table;
  const rand = rng(seed);
  let failures = 0;
  for (let s = 0; s < shots; s++) {
    let x = 0, z = 0;
    for (let q = 0; q < n; q++) {
      if (rand() >= p) continue;
      if (errorTypes === 'X') x |= 1 << q;
      else if (errorTypes === 'Z') z |= 1 << q;
      else { const l = 1 + Math.floor(rand() * 3); if (l & 1) x |= 1 << q; if (l & 2) z |= 1 << q; }
    }
    if (!x && !z) continue;
    const e = evaluatePauli(masks, n, x, z);
    let cx = 0, cz = 0;
    if (css) {
      if (tableX) { const c = tableX.get(e.syn & zChecks); if (!c) throw new DecodeError('Syndrome missing from the lookup table.'); cx = c.x; }
      if (tableZ) { const c = tableZ.get(e.syn & ~zChecks); if (!c) throw new DecodeError('Syndrome missing from the lookup table.'); cz = c.z; }
    } else {
      const c = tableAll.get(e.syn);
      if (!c) throw new DecodeError('Syndrome missing from the lookup table.');
      cx = c.x; cz = c.z;
    }
    const r = evaluatePauli(masks, n, x ^ cx, z ^ cz);
    if (r.syn || r.flipX || r.flipZ) failures++;
  }
  return failures;
}

/**
 * Monte-Carlo logical error rate of a memory experiment.
 *
 * @param {{
 *   code:string, distance?:number, rounds?:number, p:number, shots?:number, seed?:number,
 *   decoder?:'mwpm'|'union-find'|'lookup'|'none',
 *   mode?:'code-capacity'|'phenomenological'|'circuit',     // default 'code-capacity'
 *   basis?:'Z'|'X', noise?:string|object, decoderOptions?:object
 * }} opts
 *   code-capacity: p is the data error probability; noise 'bitflip' | 'phaseflip' | 'depolarizing'
 *     (default: the flip type the basis is sensitive to; 'depolarizing' for non-CSS codes).
 *   circuit: uniform circuit-level noise of strength p, or an explicit noise object {p, measure, reset, idle}.
 *   rounds defaults to the distance in the multi-round modes.
 *   decoder 'lookup' is code-capacity only and counts a shot as failed when the residual error is
 *   not a stabilizer (any logical X, Y or Z, or a leftover syndrome).
 * @returns {{code, distance, rounds, mode, basis, noise, p, decoder, exact:boolean, shots, failures, rate, stderr,
 *   ratePerRound:number|null, numDetectors:number|null, graph:object|null, timeMs, shotsPerSecond, notes:string[]}}
 */
export function logicalErrorRate(opts) {
  const t0 = now();
  const mode = opts.mode || 'code-capacity';
  const code = getCode(opts.code, opts.distance);
  const shots = opts.shots ?? 1000, seed = opts.seed ?? 1, p = opts.p;
  if (typeof p !== 'number' || !(p >= 0) || !(p <= 0.5)) throw new QecError(`p must be a probability in [0, 0.5], got ${p}`);
  if (!Number.isInteger(shots) || shots < 1) throw new QecError(`shots must be a positive integer, got ${shots}`);
  const decoder = opts.decoder || (isMatchable(code) ? 'mwpm' : 'lookup');
  const notes = [];
  let failures, basis = null, rounds = 0, noise, numDetectors = null, graph = null;
  if (decoder === 'lookup') {
    if (mode !== 'code-capacity') throw new QecError(`The lookup decoder only applies to code-capacity noise (single round, perfect syndrome). Use 'mwpm' or 'union-find' for mode '${mode}'.`);
    basis = code.css ? (opts.basis || defaultBasis(code)) : null;
    noise = typeof opts.noise === 'string' ? opts.noise : (code.css ? (basis === 'Z' ? 'bitflip' : 'phaseflip') : 'depolarizing');
    if (!['bitflip', 'phaseflip', 'depolarizing'].includes(noise)) throw new QecError(`Unknown code-capacity noise "${noise}" (bitflip, phaseflip, depolarizing).`);
    failures = lookupExperiment(code, { p, shots, seed, noise });
    notes.push('Lookup decoder: minimum-weight correction per syndrome; a shot fails when error · correction is not a stabilizer.');
  } else {
    if (!code.css) throw new QecError(`${code.name} is not a CSS code; use decoder 'lookup'.`);
    if (decoder !== 'none' && !isMatchable(code)) throw new QecError(`${code.name}: a data qubit sits in more than two checks of one type, so single errors are not edges of a matching graph. Use decoder 'lookup'.`);
    const noisy = memoryExperiment({ ...opts, code: code.id, distance: code.distance, mode });
    basis = noisy.meta.basis; rounds = noisy.meta.rounds; noise = noisy.meta.noise;
    const r = runMemoryExperiment(noisy, { shots, seed, decoder, decoderOptions: opts.decoderOptions });
    failures = r.failures; numDetectors = r.numDetectors; graph = r.graph;
    notes.push(...r.graph.notes);
    notes.push(decoder === 'mwpm' ? 'MWPM: exact minimum-weight perfect matching on the single-basis detector graph (X/Z correlations ignored).'
      : decoder === 'union-find' ? 'Union-find (Delfosse–Nickerson) with weighted growth: almost-linear time, slightly less accurate than MWPM.'
        : 'No decoding: the raw logical measurement is used (baseline).');
  }
  const rate = failures / shots;
  const ratePerRound = rounds > 0 && rate < 0.5 ? (1 - Math.pow(1 - 2 * rate, 1 / rounds)) / 2 : null;
  const timeMs = now() - t0;
  return {
    code: code.id, distance: code.distance, rounds, mode, basis, noise, p, decoder, exact: decoder === 'mwpm' || decoder === 'lookup',
    shots, failures, rate, stderr: Math.sqrt((rate * (1 - rate)) / shots), ratePerRound, numDetectors, graph,
    timeMs, shotsPerSecond: shots / Math.max(timeMs / 1000, 1e-9), notes,
  };
}

/**
 * Logical error rate versus physical error rate for several distances (threshold plot data).
 *
 * @param {{code:string, distances:number[], ps:number[], shots?:number, seed?:number, decoder?:string, mode?:string,
 *          basis?:string, noise?:string|object, rounds?:number|((d:number)=>number),
 *          onProgress?:(info:{done:number,total:number,point:object})=>void}} opts
 * @returns {{code, mode, decoder, shots,
 *   series:Array<{distance:number, points:Array<{p,shots,failures,rate,stderr,ratePerRound}>}>,
 *   threshold:{estimate:number|null, crossings:Array<{distances:[number,number], p:number}>, method:string},
 *   timeMs:number}}
 *   threshold.estimate is a rough finite-size estimate: the mean p at which the curves of consecutive
 *   distances cross (log–log interpolation between scan points), or null when they do not cross in the scan.
 */
export function thresholdScan(opts) {
  const t0 = now();
  const distances = opts.distances || [3, 5], ps = (opts.ps || []).slice().sort((a, b) => a - b);
  if (!ps.length) throw new QecError('thresholdScan: give at least one physical error rate in `ps`.');
  const total = distances.length * ps.length;
  let done = 0, decoder = null;
  const series = distances.map((distance, di) => ({
    distance,
    points: ps.map((p, pi) => {
      const rounds = typeof opts.rounds === 'function' ? opts.rounds(distance) : opts.rounds;
      const r = logicalErrorRate({ code: opts.code, distance, rounds, p, shots: opts.shots, decoder: opts.decoder, mode: opts.mode, basis: opts.basis,
        noise: opts.noise, decoderOptions: opts.decoderOptions, seed: (opts.seed ?? 1) + 7919 * (di * ps.length + pi) });
      decoder = r.decoder;
      const point = { p, shots: r.shots, failures: r.failures, rate: r.rate, stderr: r.stderr, ratePerRound: r.ratePerRound };
      done++;
      if (opts.onProgress) opts.onProgress({ done, total, point: { distance, ...point } });
      return point;
    }),
  }));
  const crossings = [];
  for (let i = 0; i + 1 < series.length; i++) {
    const a = series[i].points, b = series[i + 1].points;
    for (let j = 0; j + 1 < ps.length; j++) {
      if (!(a[j].rate > 0 && b[j].rate > 0 && a[j + 1].rate > 0 && b[j + 1].rate > 0)) continue;
      const g0 = Math.log(b[j].rate / a[j].rate), g1 = Math.log(b[j + 1].rate / a[j + 1].rate);
      if (g0 < 0 && g1 >= 0) {
        const t = g0 / (g0 - g1);
        crossings.push({ distances: [series[i].distance, series[i + 1].distance], p: Math.exp(Math.log(ps[j]) + t * Math.log(ps[j + 1] / ps[j])) });
        break;
      }
    }
  }
  return {
    code: opts.code, mode: opts.mode || 'code-capacity', decoder, shots: opts.shots ?? 1000, series,
    threshold: {
      estimate: crossings.length ? crossings.reduce((s, c) => s + c.p, 0) / crossings.length : null, crossings,
      method: 'mean crossing point of consecutive distances, log–log interpolation between scan points (finite-size estimate, not a fit)',
    },
    timeMs: now() - t0,
  };
}

function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); }
