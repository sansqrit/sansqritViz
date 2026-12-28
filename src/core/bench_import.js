/**
 * src/core/bench_import.js — Public Optimization Benchmark Importer (QOBLIB JSON,
 * DIMACS Graph .col/.dimacs, QUBO Matrix JSON/CSV, TSPLIB .tsp) + Exact Classical
 * Baseline vs QAOA Circuit Builder.
 *
 * Addresses the 2026 market need for vendor-neutral, verifiable benchmarking against
 * public libraries (IBM QOBLIB, DIMACS, TSPLIB) with zero lock-in.
 *
 * Isomorphic (browser + Node), zero dependencies.
 */

export const CANONICAL_BENCHMARKS = [
  {
    id: 'dimacs-karate-10',
    name: 'Karate Club Subgraph (DIMACS MaxCut, 10 nodes)',
    format: 'dimacs',
    source: 'DIMACS / Social Network Benchmark',
    text: `c 10-node Karate Club core subgraph for MaxCut\np edge 10 15\ne 1 2\ne 1 3\ne 1 4\ne 2 3\ne 2 5\ne 3 4\ne 3 6\ne 4 7\ne 5 6\ne 5 8\ne 6 7\ne 6 9\ne 7 10\ne 8 9\ne 9 10`,
  },
  {
    id: 'dimacs-petersen',
    name: 'Petersen Graph (DIMACS MaxCut, 10 nodes, 15 edges)',
    format: 'dimacs',
    source: 'Canonical Cubic Graph Benchmark',
    text: `c Petersen 3-regular non-planar graph\np edge 10 15\ne 1 2\ne 2 3\ne 3 4\ne 4 5\ne 5 1\ne 6 8\ne 8 10\ne 10 7\ne 7 9\ne 9 6\ne 1 6\ne 2 7\ne 3 8\ne 4 9\ne 5 10`,
  },
  {
    id: 'qoblib-portfolio-6',
    name: 'QOBLIB-Style 6-Asset Portfolio QUBO (Cardinality-3)',
    format: 'qubo-json',
    source: 'QOBLIB / Finance QUBO Schema',
    text: JSON.stringify({
      name: 'QOBLIB 6-Asset Risk-Return QUBO',
      sense: 'min',
      Q: [
        [-4.2, 1.4, 0.8, 0.5, 0.3, 0.2],
        [0, -3.8, 1.1, 0.6, 0.4, 0.3],
        [0, 0, -4.5, 1.3, 0.7, 0.4],
        [0, 0, 0, -3.1, 0.9, 0.5],
        [0, 0, 0, 0, -3.6, 1.0],
        [0, 0, 0, 0, 0, -2.9],
      ],
    }, null, 2),
  },
  {
    id: 'qoblib-mis-8',
    name: 'QOBLIB Maximum Independent Set (8-Node Sensor Grid)',
    format: 'qubo-json',
    source: 'QOBLIB / Neutral-Atom MIS Class',
    text: JSON.stringify({
      name: '8-Node Sensor Placement MIS QUBO',
      sense: 'min',
      Q: [
        [-1, 2, 0, 2, 0, 0, 0, 0],
        [0, -1, 2, 0, 2, 0, 0, 0],
        [0, 0, -1, 0, 0, 2, 0, 0],
        [0, 0, 0, -1, 2, 0, 2, 0],
        [0, 0, 0, 0, -1, 2, 0, 2],
        [0, 0, 0, 0, 0, -1, 0, 2],
        [0, 0, 0, 0, 0, 0, -1, 2],
        [0, 0, 0, 0, 0, 0, 0, -1],
      ],
    }, null, 2),
  },
  {
    id: 'tsplib-berlin-8',
    name: 'TSPLIB 8-City Euclidean Tour (berlin8)',
    format: 'tsplib',
    source: 'TSPLIB Standard Format',
    text: `NAME: berlin8\nTYPE: TSP\nDIMENSION: 8\nEDGE_WEIGHT_TYPE: EUC_2D\nNODE_COORD_SECTION\n1 565.0 575.0\n2 25.0 185.0\n3 345.0 750.0\n4 945.0 685.0\n5 845.0 655.0\n6 880.0 660.0\n7 25.0 230.0\n8 525.0 1000.0\nEOF`,
  },
  {
    id: 'qubo-csv-vm',
    name: 'Cloud VM Consolidation QUBO (CSV Matrix, 6 vars)',
    format: 'qubo-csv',
    source: 'Cloud Operations Benchmark',
    text: `-3.5, 1.2, 0.8, 0.0, 0.6, 0.4\n0.0, -2.8, 1.5, 0.7, 0.0, 0.5\n0.0, 0.0, -4.1, 1.1, 0.9, 0.0\n0.0, 0.0, 0.0, -3.0, 1.3, 0.8\n0.0, 0.0, 0.0, 0.0, -3.4, 1.0\n0.0, 0.0, 0.0, 0.0, 0.0, -2.6`,
  },
];

/** Auto-detect format and parse DIMACS, QUBO JSON, QUBO CSV, or TSPLIB text into a unified problem model. */
export function parseBenchmark(text, hintFormat = 'auto') {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Benchmark input is empty.');

  let fmt = hintFormat;
  if (fmt === 'auto') {
    if (raw.startsWith('{') || raw.startsWith('[')) fmt = 'qubo-json';
    else if (/NODE_COORD_SECTION/i.test(raw)) fmt = 'tsplib';
    else if (/^\s*p\s+(edge|col|cnf)\b/m.test(raw) || /^\s*e\s+\d+\s+\d+/m.test(raw)) fmt = 'dimacs';
    else fmt = 'qubo-csv';
  }

  if (fmt === 'dimacs') {
    let n = 0;
    const edges = [];
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('c')) continue;
      const pm = /^p\s+\w+\s+(\d+)/i.exec(t);
      if (pm) { n = Math.max(n, Number(pm[1])); continue; }
      const em = /^e\s+(\d+)\s+(\d+)(?:\s+([-+]?\d*\.?\d+))?/i.exec(t);
      if (em) {
        const u = Number(em[1]) - 1, v = Number(em[2]) - 1, w = em[3] !== undefined ? Number(em[3]) : 1;
        if (u >= 0 && v >= 0 && u !== v) {
          n = Math.max(n, u + 1, v + 1);
          edges.push([Math.min(u, v), Math.max(u, v), w]);
        }
      }
    }
    if (!edges.length) throw new Error('No DIMACS edges ("e u v") found.');
    // Build MaxCut QUBO (minimize -sum w_ij (x_i + x_j - 2 x_i x_j))
    const Q = Array.from({ length: n }, () => Array(n).fill(0));
    for (const [u, v, w] of edges) {
      Q[u][u] -= w;
      Q[v][v] -= w;
      Q[u][v] += 2 * w;
    }
    return { format: 'dimacs', kind: 'maxcut', name: `DIMACS MaxCut (${n}v, ${edges.length}e)`, n, edges, Q, sense: 'max' };
  }

  if (fmt === 'tsplib') {
    const coords = [];
    let inSec = false, name = 'TSPLIB Instance';
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (/^NAME\s*:/i.test(t)) { name = t.split(':')[1].trim(); continue; }
      if (/^NODE_COORD_SECTION/i.test(t)) { inSec = true; continue; }
      if (/^EOF/i.test(t)) break;
      if (inSec) {
        const parts = t.split(/\s+/);
        if (parts.length >= 3 && !isNaN(Number(parts[1])) && !isNaN(Number(parts[2]))) {
          coords.push({ id: parts[0], x: Number(parts[1]), y: Number(parts[2]) });
        }
      }
    }
    if (coords.length < 3) throw new Error('Need at least 3 cities in NODE_COORD_SECTION.');
    const n = coords.length;
    const dist = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Math.hypot(coords[i].x - coords[j].x, coords[i].y - coords[j].y)));
    // Build nearest-neighbor + 2-opt tour and also graph cut proxy for QAOA visualization
    const edges = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) edges.push([i, j, Number(dist[i][j].toFixed(2))]);
    const Q = Array.from({ length: n }, () => Array(n).fill(0));
    for (const [u, v, w] of edges) { Q[u][u] -= w / n; Q[v][v] -= w / n; Q[u][v] += (2 * w) / n; }
    return { format: 'tsplib', kind: 'tsp', name, n, coords, dist, edges, Q, sense: 'min' };
  }

  if (fmt === 'qubo-json') {
    const j = JSON.parse(raw);
    const Q = Array.isArray(j) ? j : j.Q || j.matrix;
    if (!Array.isArray(Q) || !Q.length || !Array.isArray(Q[0])) throw new Error('QUBO JSON must contain a square 2D array "Q".');
    const n = Q.length;
    const edges = [];
    for (let i = 0; i < n; i++) for (let j2 = i + 1; j2 < n; j2++) {
      const w = (Number(Q[i][j2]) || 0) + (Number(Q[j2][i]) || 0);
      if (Math.abs(w) > 1e-12) edges.push([i, j2, w]);
    }
    return { format: 'qubo-json', kind: 'qubo', name: j.name || `QUBO (${n} vars)`, n, edges, Q, sense: j.sense || 'min' };
  }

  // qubo-csv
  const rows = raw.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(/[,\s]+/).filter(Boolean).map(Number));
  const n = rows.length;
  if (!n || rows.some((r) => r.length !== n || r.some(isNaN))) throw new Error('QUBO CSV must be an N×N numeric square matrix.');
  const edges = [];
  for (let i = 0; i < n; i++) for (let j2 = i + 1; j2 < n; j2++) {
    const w = rows[i][j2] + rows[j2][i];
    if (Math.abs(w) > 1e-12) edges.push([i, j2, w]);
  }
  return { format: 'qubo-csv', kind: 'qubo', name: `CSV QUBO (${n} vars)`, n, edges, Q: rows, sense: 'min' };
}

/** Evaluate QUBO energy x^T Q x for bitmask x. */
function evalQuboMask(Q, mask) {
  const n = Q.length;
  let e = 0;
  for (let i = 0; i < n; i++) {
    if (!((mask >>> i) & 1)) continue;
    e += Q[i][i];
    for (let j = i + 1; j < n; j++) {
      if ((mask >>> j) & 1) e += (Q[i][j] || 0) + (Q[j][i] || 0);
    }
  }
  return e;
}

/** Solve exact classical baseline (exhaustive up to 16 variables, greedy+2opt above) and build QAOA circuit. */
export function solveAndBuildQaoa(parsed, { layers = 2 } = {}) {
  const t0 = Date.now();
  const n = parsed.n;

  if (parsed.kind === 'tsp') {
    // Nearest-neighbor + 2-opt classical TSP baseline
    const dist = parsed.dist;
    const tour = [0];
    const used = new Set([0]);
    while (tour.length < n) {
      const last = tour[tour.length - 1];
      let best = -1, bestD = Infinity;
      for (let j = 0; j < n; j++) if (!used.has(j) && dist[last][j] < bestD) { bestD = dist[last][j]; best = j; }
      tour.push(best); used.add(best);
    }
    const tourLen = (t) => t.reduce((s, c, i) => s + dist[c][t[(i + 1) % t.length]], 0);
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 1; i < n - 1; i++) {
        for (let k = i + 1; k < n; k++) {
          const cand = [...tour.slice(0, i), ...tour.slice(i, k + 1).reverse(), ...tour.slice(k + 1)];
          if (tourLen(cand) + 1e-9 < tourLen(tour)) { tour.splice(0, n, ...cand); improved = true; }
        }
      }
    }
    const bestLen = Number(tourLen(tour).toFixed(3));
    const qaoaQubits = Math.min(n, 8);
    const circuit = buildQaoaCircuitFromQubo(parsed.Q, qaoaQubits, layers);
    return {
      solver: '2-Opt Classical TSP Baseline',
      exact: false,
      objective: bestLen,
      sense: 'min',
      tour: tour.map((i) => parsed.coords[i].id),
      bitstring: tour.join(' → '),
      elapsedMs: Math.max(1, Date.now() - t0),
      isingTerms: countIsingTerms(parsed.Q),
      qaoaCircuit: circuit,
    };
  }

  let bestMask = 0, bestEnergy = Infinity;
  let exact = false;
  if (n <= 16) {
    exact = true;
    const total = 1 << n;
    for (let m = 0; m < total; m++) {
      const e = evalQuboMask(parsed.Q, m);
      if (e < bestEnergy) { bestEnergy = e; bestMask = m; }
    }
  } else {
    // Greedy 1-flip local search for larger QUBOs
    bestMask = 0;
    bestEnergy = evalQuboMask(parsed.Q, 0);
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < n; i++) {
        const cand = bestMask ^ (1 << i);
        const e = evalQuboMask(parsed.Q, cand);
        if (e < bestEnergy - 1e-9) { bestEnergy = e; bestMask = cand; improved = true; }
      }
    }
  }

  const bits = Array.from({ length: n }, (_, i) => (bestMask >>> i) & 1).join('');
  const reportedObj = parsed.kind === 'maxcut' ? Number((-bestEnergy).toFixed(4)) : Number(bestEnergy.toFixed(4));
  const qaoaQubits = Math.min(n, 10);
  const circuit = buildQaoaCircuitFromQubo(parsed.Q, qaoaQubits, layers);

  return {
    solver: exact ? 'Exact Brute-Force Enumeration' : 'Greedy 1-Flip Local Search',
    exact,
    objective: reportedObj,
    sense: parsed.sense,
    bitstring: bits,
    selectedIndices: Array.from({ length: n }, (_, i) => i).filter((i) => (bestMask >>> i) & 1),
    elapsedMs: Math.max(1, Date.now() - t0),
    isingTerms: countIsingTerms(parsed.Q),
    qaoaCircuit: circuit,
  };
}

function countIsingTerms(Q) {
  let zz = 0, z = 0;
  for (let i = 0; i < Q.length; i++) {
    if (Math.abs(Q[i][i]) > 1e-12) z++;
    for (let j = i + 1; j < Q.length; j++) if (Math.abs((Q[i][j] || 0) + (Q[j][i] || 0)) > 1e-12) zz++;
  }
  return { zTerms: z, zzTerms: zz, total: z + zz };
}

function buildQaoaCircuitFromQubo(Q, maxQ, layers = 2) {
  const n = Math.min(Q.length, maxQ);
  const p = Math.max(1, Math.min(4, Number(layers) || 2));
  const ops = [];
  for (let i = 0; i < n; i++) ops.push({ gate: 'h', qubits: [i] });
  for (let l = 0; l < p; l++) {
    const gamma = 0.4 + 0.18 * l;
    const beta = 0.35 + 0.1 * l;
    for (let i = 0; i < n; i++) {
      const h = Number(Q[i][i]) || 0;
      if (Math.abs(h) > 1e-9) ops.push({ gate: 'rz', qubits: [i], params: [Number((gamma * h * 0.25).toFixed(4))] });
      for (let j = i + 1; j < n; j++) {
        const J = ((Number(Q[i][j]) || 0) + (Number(Q[j][i]) || 0)) * 0.25;
        if (Math.abs(J) > 1e-9) {
          ops.push({ gate: 'cx', qubits: [i, j] });
          ops.push({ gate: 'rz', qubits: [j], params: [Number((gamma * J).toFixed(4))] });
          ops.push({ gate: 'cx', qubits: [i, j] });
        }
      }
    }
    for (let i = 0; i < n; i++) ops.push({ gate: 'rx', qubits: [i], params: [Number((2 * beta).toFixed(4))] });
  }
  for (let i = 0; i < n; i++) ops.push({ gate: 'measure', qubits: [i], clbits: [i] });
  return { qubits: n, clbits: n, ops };
}
