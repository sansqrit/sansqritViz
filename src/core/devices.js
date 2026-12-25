/**
 * src/core/devices.js — target / device catalogue for the transpiler.
 *
 * Sansqrit Visual is a local-first tool with NO hardware access. Everything in
 * this file is a *generic, illustrative* target profile: a coupling graph, a
 * native gate set and round order-of-magnitude durations / error rates chosen
 * to be typical of a technology family. None of it is calibration data of a
 * real machine and no profile is named after one.
 *
 * A target is a plain object:
 *
 *   {
 *     id, name, family, description, illustrative: true,
 *     qubits,                       // number of physical qubits
 *     edges: [[a, b], ...],         // coupling pairs. Undirected unless `directed`;
 *                                   // when directed, [a, b] means "a may control b".
 *     directed: boolean,
 *     coords: [[x, y], ...],        // 2-D positions for drawing the coupling map
 *     topology: { kind, ... },      // how the graph was generated
 *     basis: { id, name, gates, euler, entangler, native3q, description },
 *     durations: { oneQubit, twoQubit, threeQubit, measure, reset, virtualZ },   // ns
 *     errors:    { oneQubit, twoQubit, threeQubit, readout },                    // probabilities
 *     t1Us, t2Us,                   // microseconds (illustrative)
 *   }
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { hasGate } from './gates.js';

/** Error type for malformed targets and topologies. */
export class DeviceError extends Error {
  constructor(message) { super(message); this.name = 'DeviceError'; }
}

// ── topologies ───────────────────────────────────────────────────────────────

function needCount(n, min, what) {
  if (!Number.isInteger(n) || n < min) throw new DeviceError(`${what}: needs an integer ≥ ${min}, got ${n}`);
}

/** Normalise an edge list: integer pairs, no self-loops, no duplicates (undirected duplicates are dropped unless `directed`). */
function cleanEdges(edges, qubits, directed = false) {
  const seen = new Set();
  const out = [];
  for (const e of edges) {
    if (!Array.isArray(e) || e.length !== 2) throw new DeviceError(`Edge ${JSON.stringify(e)} is not a pair`);
    const [a, b] = e;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= qubits || b >= qubits) {
      throw new DeviceError(`Edge [${a}, ${b}] is out of range for ${qubits} qubits`);
    }
    if (a === b) throw new DeviceError(`Edge [${a}, ${b}] is a self-loop`);
    const key = directed ? `${a},${b}` : `${Math.min(a, b)},${Math.max(a, b)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(directed ? [a, b] : [Math.min(a, b), Math.max(a, b)]);
  }
  return out;
}

/**
 * Heavy-hex lattice: a brick-wall of hexagons with one extra qubit on every
 * hexagon edge, so no qubit has more than three neighbours.
 *
 * `rows` × `cols` hexagonal cells. The lattice is `rows + 1` long horizontal
 * chains of `4·cols + 3` qubits, joined by `cols + 1` bridge qubits per gap;
 * bridges sit on columns 0, 4, 8, … in even gaps and 2, 6, 10, … in odd gaps.
 * The two corner qubits that would dangle off the first and last chain are
 * trimmed. Sizes: 2×1 → 23, 4×2 → 65, 6×3 → 127 qubits.
 */
function heavyHexCells(rows, cols) {
  needCount(rows, 1, 'heavyHex rows');
  needCount(cols, 1, 'heavyHex cols');
  const width = 4 * cols + 3;
  const index = new Map();          // "r,c" → qubit of chain r, column c
  const coords = [];
  const edges = [];
  let next = 0;
  const lastGapOdd = (rows - 1) % 2 === 1;
  const pendingBridges = [];        // bridges of the gap above the chain being built
  for (let r = 0; r <= rows; r++) {
    // chain r
    let prev = -1;
    for (let c = 0; c < width; c++) {
      if (r === 0 && c === width - 1) continue;                               // trimmed corner
      if (r === rows && rows >= 1 && (lastGapOdd ? c === 0 : c === width - 1)) continue; // trimmed corner
      const q = next++;
      index.set(`${r},${c}`, q);
      coords.push([c, 2 * r]);
      if (prev >= 0) edges.push([prev, q]);
      prev = q;
    }
    // close the bridges of the gap above
    for (const [bq, c] of pendingBridges) edges.push([bq, index.get(`${r},${c}`)]);
    pendingBridges.length = 0;
    // bridges of the gap below
    if (r < rows) {
      const offset = r % 2 === 0 ? 0 : 2;
      for (let k = 0; k <= cols; k++) {
        const c = offset + 4 * k;
        const bq = next++;
        coords.push([c, 2 * r + 1]);
        edges.push([index.get(`${r},${c}`), bq]);
        pendingBridges.push([bq, c]);
      }
    }
  }
  return { kind: 'heavy-hex', rows, cols, qubits: next, edges: cleanEdges(edges, next), coords };
}

/**
 * Coupling-graph generators. Every generator returns
 * `{ kind, qubits, edges: [[a,b],…] (a<b, undirected), coords: [[x,y],…], …parameters }`.
 */
export const TOPOLOGIES = {
  /** Open chain 0–1–2–…–(n−1). */
  line(n) {
    needCount(n, 1, 'line');
    const edges = [];
    for (let i = 0; i + 1 < n; i++) edges.push([i, i + 1]);
    return { kind: 'line', qubits: n, edges, coords: Array.from({ length: n }, (_, i) => [i, 0]) };
  },
  /** Closed ring of n ≥ 3 qubits. */
  ring(n) {
    needCount(n, 3, 'ring');
    const edges = [];
    for (let i = 0; i < n; i++) edges.push([i, (i + 1) % n]);
    const radius = n / (2 * Math.PI);
    const coords = Array.from({ length: n }, (_, i) => [radius * Math.cos((2 * Math.PI * i) / n), radius * Math.sin((2 * Math.PI * i) / n)]);
    return { kind: 'ring', qubits: n, edges: cleanEdges(edges, n), coords };
  },
  /** Square lattice, qubit index = row · cols + col. */
  grid(rows, cols) {
    needCount(rows, 1, 'grid rows');
    needCount(cols, 1, 'grid cols');
    const edges = [], coords = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const q = r * cols + c;
      coords.push([c, r]);
      if (c + 1 < cols) edges.push([q, q + 1]);
      if (r + 1 < rows) edges.push([q, q + cols]);
    }
    return { kind: 'grid', rows, cols, qubits: rows * cols, edges, coords };
  },
  /**
   * Heavy-hex lattice. Call as `heavyHex(distance)` with an odd distance ≥ 3
   * (→ `distance − 1` rows and `(distance − 1) / 2` columns of hexagons:
   * 23, 65, 127, 209 … qubits) or as `heavyHex({ rows, cols })` / `heavyHex(rows, cols)`
   * with explicit numbers of hexagonal cells.
   */
  heavyHex(arg, cols) {
    if (arg && typeof arg === 'object') {
      if (arg.distance !== undefined) return TOPOLOGIES.heavyHex(arg.distance);
      return heavyHexCells(arg.rows, arg.cols);
    }
    if (cols !== undefined) return heavyHexCells(arg, cols);
    if (!Number.isInteger(arg) || arg < 3 || arg % 2 === 0) throw new DeviceError(`heavyHex: distance must be an odd integer ≥ 3, got ${arg}`);
    return { ...heavyHexCells(arg - 1, (arg - 1) / 2), distance: arg };
  },
  /** Star: qubit 0 is coupled to every other qubit. */
  star(n) {
    needCount(n, 2, 'star');
    const edges = [], coords = [[0, 0]];
    for (let i = 1; i < n; i++) {
      edges.push([0, i]);
      coords.push([Math.cos((2 * Math.PI * (i - 1)) / (n - 1)), Math.sin((2 * Math.PI * (i - 1)) / (n - 1))]);
    }
    return { kind: 'star', qubits: n, edges, coords };
  },
  /** Complete `branching`-ary tree on n qubits; the parent of qubit i is ⌊(i−1)/branching⌋. */
  tree(n, branching = 2) {
    needCount(n, 1, 'tree');
    needCount(branching, 1, 'tree branching');
    const edges = [], coords = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) edges.push([Math.floor((i - 1) / branching), i]);
      // level and position inside the level, for drawing
      let level = 0, first = 0, size = 1;
      while (i >= first + size) { first += size; size *= branching; level++; }
      coords.push([(i - first + 0.5) / size, level]);
    }
    return { kind: 'tree', branching, qubits: n, edges, coords };
  },
  /** Every pair coupled. */
  allToAll(n) {
    needCount(n, 1, 'allToAll');
    const edges = [];
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) edges.push([a, b]);
    const radius = Math.max(1, n / (2 * Math.PI));
    const coords = Array.from({ length: n }, (_, i) => [radius * Math.cos((2 * Math.PI * i) / n), radius * Math.sin((2 * Math.PI * i) / n)]);
    return { kind: 'all-to-all', qubits: n, edges, coords };
  },
  /** User edge list. `qubits` defaults to the largest index + 1. Pass `directed` to keep edge orientation. */
  custom(edges, qubits, directed = false) {
    if (!Array.isArray(edges)) throw new DeviceError('custom topology: edges must be an array of [a, b] pairs');
    let n = qubits;
    if (n === undefined) { n = 0; for (const e of edges) n = Math.max(n, (e[0] | 0) + 1, (e[1] | 0) + 1); }
    needCount(n, 1, 'custom topology qubits');
    const clean = cleanEdges(edges, n, directed);
    const side = Math.ceil(Math.sqrt(n));
    return { kind: 'custom', qubits: n, edges: clean, coords: Array.from({ length: n }, (_, i) => [i % side, Math.floor(i / side)]) };
  },
};

// ── basis sets ───────────────────────────────────────────────────────────────

/**
 * Native gate sets. Fields:
 *   gates      gate ids allowed in a transpiled circuit (measure / reset / barrier / delay are always allowed)
 *   euler      how single-qubit unitaries are written: 'zsx' (rz·sx·rz·sx·rz), 'zyz' (rotations), 'u', or 'discrete' (Clifford+T, exact only)
 *   entangler  the two-qubit gate every other two-qubit gate is rewritten into
 *   native3q   three-qubit gates kept as they are (only used when listed)
 */
export const BASIS_SETS = {
  'ibm-cx': {
    id: 'ibm-cx', name: 'RZ · √X · X · CX', family: 'superconducting', gates: ['rz', 'sx', 'x', 'cx'], euler: 'zsx', entangler: 'cx', native3q: [],
    description: 'Fixed-frequency transmon style: virtual Z rotations, calibrated √X and X pulses, CNOT entangler.',
  },
  'ibm-ecr': {
    id: 'ibm-ecr', name: 'RZ · √X · X · ECR', family: 'superconducting', gates: ['rz', 'sx', 'x', 'ecr'], euler: 'zsx', entangler: 'ecr', native3q: [],
    description: 'Cross-resonance style: virtual Z, √X, X and the echoed cross-resonance gate (direction matters).',
  },
  'ibm-cz': {
    id: 'ibm-cz', name: 'RZ · √X · X · CZ', family: 'superconducting', gates: ['rz', 'sx', 'x', 'cz'], euler: 'zsx', entangler: 'cz', native3q: [],
    description: 'Tunable-coupler style: virtual Z, √X, X and CZ.',
  },
  'google-like': {
    id: 'google-like', name: 'RX · RY · RZ · CZ · iSWAP', family: 'superconducting', gates: ['rz', 'rx', 'ry', 'cz', 'iswap'], euler: 'zyz', entangler: 'cz', native3q: [],
    description: 'Phased-XZ single-qubit control written as rx / ry / rz rotations; CZ is the working entangler and iSWAP gates already in the circuit are kept.',
  },
  'ion-trap': {
    id: 'ion-trap', name: 'RX · RY · RZ · RXX', family: 'trapped-ion', gates: ['rx', 'ry', 'rz', 'rxx'], euler: 'zyz', entangler: 'rxx', native3q: [],
    description: 'Trapped-ion style: arbitrary single-qubit rotations and the Mølmer–Sørensen XX(θ) interaction, any pair.',
  },
  'neutral-atom': {
    id: 'neutral-atom', name: 'RX · RY · RZ · CZ · CCZ', family: 'neutral-atom', gates: ['rx', 'ry', 'rz', 'cz', 'ccz'], euler: 'zyz', entangler: 'cz', native3q: ['ccz'],
    description: 'Rydberg-blockade style: global/local rotations, CZ and a native CCZ on three atoms that sit on a connected path of the coupling graph.',
  },
  universal: {
    id: 'universal', name: 'U · CX', family: 'generic', gates: ['u', 'cx'], euler: 'u', entangler: 'cx', native3q: [],
    description: 'Textbook universal set: one general single-qubit gate U(θ,φ,λ) and CNOT.',
  },
  'clifford-t': {
    id: 'clifford-t', name: 'Clifford + T', family: 'fault-tolerant', gates: ['h', 's', 'sdg', 't', 'tdg', 'x', 'z', 'cx'], euler: 'discrete', entangler: 'cx', native3q: [],
    description: 'Discrete fault-tolerant set. Translation is exact only: rotations must be multiples of π/4 (no approximate synthesis is performed).',
  },
};

const ENTANGLER_PRIORITY = ['cx', 'cz', 'ecr', 'rxx', 'iswap'];

/**
 * Resolve a basis given as an id of `BASIS_SETS`, a basis object, or a list of gate ids.
 * For a gate list the Euler form and the entangler are inferred; throws `DeviceError`
 * when the list cannot express arbitrary circuits.
 */
export function resolveBasis(basis) {
  if (!basis) return BASIS_SETS.universal;
  if (typeof basis === 'string') {
    const b = BASIS_SETS[basis];
    if (!b) throw new DeviceError(`Unknown basis set "${basis}". Known: ${Object.keys(BASIS_SETS).join(', ')}`);
    return b;
  }
  if (!Array.isArray(basis)) {
    if (!Array.isArray(basis.gates)) throw new DeviceError('Basis object needs a `gates` array');
    if (basis.euler && basis.entangler) return { native3q: [], id: 'custom', name: basis.gates.join(' · '), ...basis };
    return { ...resolveBasis(basis.gates), ...basis };
  }
  const gates = [...new Set(basis.map(g => String(g).toLowerCase()))];
  for (const g of gates) if (!hasGate(g)) throw new DeviceError(`Basis gate "${g}" is not in the gate library`);
  const has = (g) => gates.includes(g);
  let euler = null;
  if (has('u')) euler = 'u';
  else if (has('rz') && has('sx')) euler = 'zsx';
  else if ([has('rx'), has('ry'), has('rz')].filter(Boolean).length >= 2) euler = 'zyz';
  else if (has('h') && has('t')) euler = 'discrete';
  if (!euler) throw new DeviceError(`Basis [${gates.join(', ')}] cannot express arbitrary single-qubit gates: include u, or rz+sx, or two of rx/ry/rz, or h+t (+s, sdg, tdg, x, z).`);
  if (euler === 'discrete') {
    for (const g of ['h', 's', 'sdg', 't', 'tdg', 'x', 'z']) if (!has(g)) throw new DeviceError(`A discrete (Clifford+T) basis needs h, s, sdg, t, tdg, x and z; "${g}" is missing.`);
  }
  const entangler = ENTANGLER_PRIORITY.find(has) || null;
  if (!entangler) throw new DeviceError(`Basis [${gates.join(', ')}] has no supported entangling gate (one of ${ENTANGLER_PRIORITY.join(', ')}).`);
  return {
    id: 'custom', name: gates.join(' · '), family: 'custom', gates, euler, entangler,
    native3q: has('ccz') ? ['ccz'] : [], description: 'User-defined basis.',
  };
}

// ── targets ──────────────────────────────────────────────────────────────────

const DEFAULT_DURATIONS = { oneQubit: 50, twoQubit: 300, threeQubit: 600, measure: 1000, reset: 1000, virtualZ: 0 };
const DEFAULT_ERRORS = { oneQubit: 0, twoQubit: 0, threeQubit: 0, readout: 0 };

function resolveTopology(topology, qubits, directed) {
  if (Array.isArray(topology)) return TOPOLOGIES.custom(topology, qubits, directed);
  if (topology && typeof topology === 'object' && Array.isArray(topology.edges) && topology.qubits) return topology;
  const spec = typeof topology === 'string' ? { kind: topology } : (topology || { kind: 'all-to-all' });
  const kind = String(spec.kind || '').toLowerCase().replace(/[_\s]/g, '-');
  const n = spec.qubits ?? qubits;
  switch (kind) {
    case 'line': case 'linear': return TOPOLOGIES.line(n);
    case 'ring': return TOPOLOGIES.ring(n);
    case 'star': return TOPOLOGIES.star(n);
    case 'tree': return TOPOLOGIES.tree(n, spec.branching || 2);
    case 'all-to-all': case 'alltoall': case 'full': return TOPOLOGIES.allToAll(n);
    case 'grid': case 'square': {
      if (spec.rows && spec.cols) return TOPOLOGIES.grid(spec.rows, spec.cols);
      if (!Number.isInteger(n) || n < 1) throw new DeviceError('grid topology needs rows and cols, or a qubit count');
      let rows = Math.floor(Math.sqrt(n));
      while (n % rows !== 0) rows--;
      return TOPOLOGIES.grid(rows, n / rows);
    }
    case 'heavy-hex': case 'heavyhex': {
      if (spec.rows && spec.cols) return TOPOLOGIES.heavyHex({ rows: spec.rows, cols: spec.cols });
      if (spec.distance) return TOPOLOGIES.heavyHex(spec.distance);
      for (let d = 3; d <= 21; d += 2) { const t = TOPOLOGIES.heavyHex(d); if (t.qubits === n) return t; }
      throw new DeviceError(`heavy-hex topology needs { distance } or { rows, cols }; ${n} qubits is not one of the generated sizes (23, 65, 127, 209, …).`);
    }
    case 'custom': return TOPOLOGIES.custom(spec.edges || [], n, directed);
    default: throw new DeviceError(`Unknown topology "${spec.kind}". Known: line, ring, grid, heavy-hex, star, tree, all-to-all, custom (edge list).`);
  }
}

/**
 * Build a user-defined target.
 *
 * @param {object} spec
 * @param {number} [spec.qubits]      number of physical qubits (needed unless the topology fixes it)
 * @param {string|object|Array} [spec.topology]  'line' | 'ring' | 'grid' | 'heavy-hex' | 'star' | 'tree' | 'all-to-all',
 *        an object such as { kind:'grid', rows:3, cols:4 } / { kind:'heavy-hex', distance:5 }, a generator result, or an edge list
 * @param {Array} [spec.edges]        explicit edge list (alternative to `topology`)
 * @param {string|object|string[]} [spec.basis]  id of BASIS_SETS, a basis object, or a list of gate ids (default 'universal')
 * @param {boolean} [spec.directed]   keep edge orientation: [a, b] means a may control b
 * @param {object} [spec.durations]   ns: { oneQubit, twoQubit, threeQubit, measure, reset, virtualZ }
 * @param {object} [spec.errors]      probabilities: { oneQubit, twoQubit, threeQubit, readout }
 * @returns {object} validated target (see the file header for the shape)
 */
export function makeTarget(spec = {}) {
  const directed = !!spec.directed;
  const topo = resolveTopology(spec.edges || spec.topology, spec.qubits, directed);
  let edges = topo.edges;
  if (directed && topo.kind !== 'custom') edges = edges.map(([a, b]) => [a, b]); // generator edges are oriented low → high
  const basis = resolveBasis(spec.basis);
  const target = {
    id: spec.id || `custom-${topo.kind}-${topo.qubits}`,
    name: spec.name || `${topo.kind} ${topo.qubits} (${basis.name})`,
    family: spec.family || basis.family || 'custom',
    description: spec.description || 'User-defined target.',
    illustrative: true,
    qubits: topo.qubits,
    edges,
    directed,
    coords: topo.coords,
    topology: Object.fromEntries(Object.entries(topo).filter(([k]) => k !== 'edges' && k !== 'coords')),
    basis,
    durations: { ...DEFAULT_DURATIONS, ...(spec.durations || {}) },
    errors: { ...DEFAULT_ERRORS, ...(spec.errors || {}) },
    t1Us: spec.t1Us ?? null,
    t2Us: spec.t2Us ?? null,
  };
  const check = validateTarget(target);
  if (!check.valid) throw new DeviceError(`Invalid target: ${check.errors.join('; ')}`);
  return target;
}

/**
 * Check a target for structural problems.
 * @returns {{ valid: boolean, errors: string[], warnings: string[] }}
 */
export function validateTarget(target) {
  const errors = [], warnings = [];
  if (!target || typeof target !== 'object') return { valid: false, errors: ['target is not an object'], warnings };
  const n = target.qubits;
  if (!Number.isInteger(n) || n < 1) errors.push(`qubits must be a positive integer (got ${n})`);
  if (!Array.isArray(target.edges)) errors.push('edges must be an array');
  else {
    const seen = new Set();
    for (const e of target.edges) {
      if (!Array.isArray(e) || e.length !== 2 || !Number.isInteger(e[0]) || !Number.isInteger(e[1])) { errors.push(`bad edge ${JSON.stringify(e)}`); continue; }
      if (e[0] === e[1]) errors.push(`self-loop on qubit ${e[0]}`);
      if (e[0] < 0 || e[1] < 0 || e[0] >= n || e[1] >= n) errors.push(`edge [${e[0]}, ${e[1]}] out of range (0..${n - 1})`);
      const key = target.directed ? `${e[0]},${e[1]}` : `${Math.min(e[0], e[1])},${Math.max(e[0], e[1])}`;
      if (seen.has(key)) warnings.push(`duplicate edge [${e[0]}, ${e[1]}]`);
      seen.add(key);
    }
  }
  const b = target.basis;
  if (!b || !Array.isArray(b.gates) || !b.gates.length) errors.push('basis.gates is missing');
  else {
    for (const g of b.gates) if (!hasGate(g)) errors.push(`basis gate "${g}" is not in the gate library`);
    if (!['zsx', 'zyz', 'u', 'discrete'].includes(b.euler)) errors.push(`basis.euler must be one of zsx, zyz, u, discrete (got ${b.euler})`);
    if (!ENTANGLER_PRIORITY.includes(b.entangler)) errors.push(`basis.entangler must be one of ${ENTANGLER_PRIORITY.join(', ')} (got ${b.entangler})`);
    else if (!b.gates.includes(b.entangler)) errors.push(`basis.entangler "${b.entangler}" is not listed in basis.gates`);
  }
  if (!errors.length && n > 1) {
    const components = connectedComponents(target);
    if (components.length > 1) warnings.push(`coupling graph has ${components.length} disconnected components; circuits must fit inside one of them`);
  }
  for (const [k, v] of Object.entries(target.errors || {})) if (!(v >= 0 && v < 1)) errors.push(`errors.${k} must be a probability in [0, 1)`);
  for (const [k, v] of Object.entries(target.durations || {})) if (!(v >= 0)) errors.push(`durations.${k} must be ≥ 0`);
  return { valid: errors.length === 0, errors, warnings };
}

const GRAPH_CACHE = new WeakMap();

/**
 * Adjacency information of a target (cached per target object).
 * @returns {{ adjacency: number[][], hasDirected: (a:number,b:number)=>boolean, coupled: (a:number,b:number)=>boolean, degree: number[] }}
 *   `adjacency` is undirected; `hasDirected(a,b)` says whether a two-qubit gate may be applied with `a` first
 *   (always true for coupled pairs of an undirected target).
 */
export function targetGraph(target) {
  let g = GRAPH_CACHE.get(target);
  if (g) return g;
  const n = target.qubits;
  const adjacency = Array.from({ length: n }, () => []);
  const directedSet = new Set();
  const undirectedSet = new Set();
  for (const [a, b] of target.edges) {
    if (!undirectedSet.has(a * n + b)) { adjacency[a].push(b); adjacency[b].push(a); }
    undirectedSet.add(a * n + b); undirectedSet.add(b * n + a);
    directedSet.add(a * n + b);
    if (!target.directed) directedSet.add(b * n + a);
  }
  for (const list of adjacency) list.sort((x, y) => x - y);
  g = {
    adjacency,
    degree: adjacency.map(l => l.length),
    coupled: (a, b) => undirectedSet.has(a * n + b),
    hasDirected: (a, b) => directedSet.has(a * n + b),
  };
  GRAPH_CACHE.set(target, g);
  return g;
}

/** Connected components of the (undirected) coupling graph, each a sorted list of qubits. */
export function connectedComponents(target) {
  const n = target.qubits;
  const adjacency = Array.from({ length: n }, () => []);
  for (const [a, b] of target.edges) { adjacency[a].push(b); adjacency[b].push(a); }
  const seen = new Uint8Array(n);
  const out = [];
  for (let s = 0; s < n; s++) {
    if (seen[s]) continue;
    const comp = [], queue = [s];
    seen[s] = 1;
    while (queue.length) {
      const v = queue.pop();
      comp.push(v);
      for (const w of adjacency[v]) if (!seen[w]) { seen[w] = 1; queue.push(w); }
    }
    out.push(comp.sort((x, y) => x - y));
  }
  return out;
}

const DISTANCE_CACHE = new WeakMap();

/**
 * All-pairs shortest-path lengths of the undirected coupling graph (breadth-first search from every qubit).
 * @returns {Int32Array[]} `d[a][b]` = number of edges on a shortest path, −1 when b cannot be reached from a. Cached per target.
 */
export function distanceMatrix(target) {
  let d = DISTANCE_CACHE.get(target);
  if (d) return d;
  const n = target.qubits;
  const { adjacency } = targetGraph(target);
  d = [];
  for (let s = 0; s < n; s++) {
    const row = new Int32Array(n).fill(-1);
    row[s] = 0;
    const queue = [s];
    for (let head = 0; head < queue.length; head++) {
      const v = queue[head];
      for (const w of adjacency[v]) if (row[w] < 0) { row[w] = row[v] + 1; queue.push(w); }
    }
    d.push(row);
  }
  DISTANCE_CACHE.set(target, d);
  return d;
}

// ── catalogue of generic profiles ────────────────────────────────────────────

const SUPERCONDUCTING = { durations: { oneQubit: 35, twoQubit: 300, measure: 1200, reset: 1000 }, errors: { oneQubit: 3e-4, twoQubit: 8e-3, readout: 1.5e-2 }, t1Us: 200, t2Us: 150 };
const SUPERCONDUCTING_FAST = { durations: { oneQubit: 25, twoQubit: 40, measure: 500, reset: 500 }, errors: { oneQubit: 8e-4, twoQubit: 5e-3, readout: 2e-2 }, t1Us: 30, t2Us: 25 };
const TRAPPED_ION = { durations: { oneQubit: 10000, twoQubit: 200000, measure: 300000, reset: 50000 }, errors: { oneQubit: 3e-5, twoQubit: 2.5e-3, readout: 3e-3 }, t1Us: 1e7, t2Us: 1e6 };
const NEUTRAL_ATOM = { durations: { oneQubit: 500, twoQubit: 400, threeQubit: 600, measure: 10000000, reset: 1000000 }, errors: { oneQubit: 5e-4, twoQubit: 5e-3, threeQubit: 2e-2, readout: 1e-2 }, t1Us: 4e6, t2Us: 1.5e6 };
const IDEAL = { durations: { oneQubit: 1, twoQubit: 1, threeQubit: 1, measure: 1, reset: 1 }, errors: { oneQubit: 0, twoQubit: 0, readout: 0 }, t1Us: null, t2Us: null };
const LOGICAL = { durations: { oneQubit: 1000, twoQubit: 2000, measure: 2000, reset: 2000 }, errors: { oneQubit: 1e-8, twoQubit: 1e-7, readout: 1e-7 }, t1Us: null, t2Us: null };

const PROFILE_NOTE = 'Generic illustrative profile: topology and gate set are typical of the family; durations and error rates are round order-of-magnitude numbers, not calibration data of any machine.';

function profile(id, name, family, topology, basis, numbers, description, extra = {}) {
  return makeTarget({ id, name, family, topology, basis, ...numbers, description: `${description} ${PROFILE_NOTE}`, ...extra });
}

/**
 * Generic target profiles offered in the UI. They are labelled by topology and size only
 * ("heavy-hex 127", "grid 54", "all-to-all 32 ion trap", …) and are NOT models of specific vendor machines.
 */
export const DEVICES = [
  profile('ideal-32', 'Ideal all-to-all 32 (U · CX)', 'ideal', TOPOLOGIES.allToAll(32), 'universal', IDEAL,
    'Noise-free, fully connected reference target: transpiling to it only changes the gate set.'),
  profile('line-5', 'Line 5 (RZ · √X · X · CX)', 'superconducting', TOPOLOGIES.line(5), 'ibm-cx', SUPERCONDUCTING,
    'Five qubits in a chain; the smallest target on which routing matters.'),
  profile('line-5-directed', 'Line 5, one-way couplers (RZ · √X · X · ECR)', 'superconducting', TOPOLOGIES.line(5), 'ibm-ecr', SUPERCONDUCTING,
    'Five qubits in a chain whose entangler only runs low → high; shows gate-direction fixing.', { directed: true }),
  profile('line-20', 'Line 20 (RZ · √X · X · CZ)', 'superconducting', TOPOLOGIES.line(20), 'ibm-cz', SUPERCONDUCTING,
    'Twenty qubits in a chain with CZ couplers.'),
  profile('ring-12', 'Ring 12 (RZ · √X · X · CX)', 'superconducting', TOPOLOGIES.ring(12), 'ibm-cx', SUPERCONDUCTING,
    'Twelve qubits in a closed ring.'),
  profile('grid-9', 'Grid 3×3 (RZ · √X · X · CZ)', 'superconducting', TOPOLOGIES.grid(3, 3), 'ibm-cz', SUPERCONDUCTING,
    'Small square lattice.'),
  profile('grid-25', 'Grid 5×5 (rotations · CZ · iSWAP)', 'superconducting', TOPOLOGIES.grid(5, 5), 'google-like', SUPERCONDUCTING_FAST,
    'Square lattice with fast tunable couplers.'),
  profile('grid-54', 'Grid 6×9 = 54 (rotations · CZ · iSWAP)', 'superconducting', TOPOLOGIES.grid(6, 9), 'google-like', SUPERCONDUCTING_FAST,
    'Larger square lattice with fast tunable couplers.'),
  profile('heavy-hex-23', 'Heavy-hex 23 (RZ · √X · X · CX)', 'superconducting', TOPOLOGIES.heavyHex(3), 'ibm-cx', SUPERCONDUCTING,
    'Smallest heavy-hex patch (2×1 hexagons); every qubit has at most three neighbours.'),
  profile('heavy-hex-65', 'Heavy-hex 65 (RZ · √X · X · CZ)', 'superconducting', TOPOLOGIES.heavyHex(5), 'ibm-cz', SUPERCONDUCTING,
    'Heavy-hex lattice of 4×2 hexagons with CZ couplers.'),
  profile('heavy-hex-127', 'Heavy-hex 127, one-way couplers (RZ · √X · X · ECR)', 'superconducting', TOPOLOGIES.heavyHex(7), 'ibm-ecr', SUPERCONDUCTING,
    'Heavy-hex lattice of 6×3 hexagons with a directed echoed cross-resonance entangler.', { directed: true }),
  profile('ion-11', 'All-to-all 11 ion trap (rotations · RXX)', 'trapped-ion', TOPOLOGIES.allToAll(11), 'ion-trap', TRAPPED_ION,
    'Single ion chain: every pair can interact, gates are slow and accurate.'),
  profile('ion-32', 'All-to-all 32 ion trap (rotations · RXX)', 'trapped-ion', TOPOLOGIES.allToAll(32), 'ion-trap', TRAPPED_ION,
    'Longer ion chain with full connectivity.'),
  profile('atom-grid-100', 'Neutral-atom grid 10×10 (rotations · CZ · CCZ)', 'neutral-atom', TOPOLOGIES.grid(10, 10), 'neutral-atom', NEUTRAL_ATOM,
    'Static tweezer array with nearest-neighbour blockade; CCZ is native on three atoms in a row or an L.'),
  profile('atom-24', 'Neutral-atom all-to-all 24 (rotations · CZ · CCZ)', 'neutral-atom', TOPOLOGIES.allToAll(24), 'neutral-atom', NEUTRAL_ATOM,
    'Reconfigurable array modelled as fully connected (atom transport is not costed).'),
  profile('star-7', 'Star 7 (RZ · √X · X · CZ)', 'superconducting', TOPOLOGIES.star(7), 'ibm-cz', SUPERCONDUCTING,
    'One central qubit coupled to six satellites.'),
  profile('tree-15', 'Binary tree 15 (U · CX)', 'generic', TOPOLOGIES.tree(15, 2), 'universal', SUPERCONDUCTING,
    'Complete binary tree; a worst case for routing because every path goes through the root region.'),
  profile('logical-grid-25', 'Logical grid 5×5 (Clifford + T)', 'fault-tolerant', TOPOLOGIES.grid(5, 5), 'clifford-t', LOGICAL,
    'Error-corrected logical layer illustration: discrete Clifford+T gate set, exact translation only.'),
];

/** Look up a catalogue profile by id; throws `DeviceError` when unknown. */
export function getDevice(id) {
  const d = DEVICES.find(x => x.id === id);
  if (!d) throw new DeviceError(`Unknown device profile "${id}". Known: ${DEVICES.map(x => x.id).join(', ')}`);
  return d;
}

/** Short one-line summary of a target for lists and logs. */
export function describeTarget(target) {
  const g = targetGraph(target);
  const maxDegree = g.degree.reduce((a, b) => Math.max(a, b), 0);
  return `${target.name}: ${target.qubits} qubits, ${target.edges.length} ${target.directed ? 'directed ' : ''}couplings, max degree ${maxDegree}, basis {${target.basis.gates.join(', ')}}`;
}
