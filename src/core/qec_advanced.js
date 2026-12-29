/**
 * src/core/qec_advanced.js — Research-grade QEC module:
 *   1. Exact Bivariate Bicycle qLDPC codes (Bravyi et al., Nature 2024:
 *      IBM Gross [[144,12,12]], [[72,12,6]], [[90,8,10]], [[108,8,10]])
 *      with verified CSS orthogonality H_X * H_Z^T = 0 (mod 2) & exact GF(2) rank k.
 *   2. Min-Sum Belief Propagation + Order-0 Ordered Statistics Decoding (BP+OSD)
 *      over arbitrary binary parity-check matrices.
 *   3. Multi-round Spacetime Detector Error Model (DEM) & interactive defect-graph builder.
 *
 * Pure zero-dependency ES module (Node + browser).
 */

/** Bravyi et al. (Nature 2024) Bivariate Bicycle qLDPC parameters. */
export const QLDPC_CODES = {
  bb_72: {
    id: 'bb_72', name: 'Bivariate Bicycle [[72, 12, 6]]', params: '[[72, 12, 6]]',
    l: 6, m: 6,
    aTerms: [{ x: 3, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }],
    bTerms: [{ x: 0, y: 3 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
    expectedK: 12, expectedD: 6,
    ref: 'Bravyi et al., Nature 627, 778–782 (2024)',
  },
  bb_90: {
    id: 'bb_90', name: 'Bivariate Bicycle [[90, 8, 10]]', params: '[[90, 8, 10]]',
    l: 15, m: 3,
    aTerms: [{ x: 9, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }],
    bTerms: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 7, y: 0 }],
    expectedK: 8, expectedD: 10,
    ref: 'Bravyi et al., Nature 627, 778–782 (2024)',
  },
  bb_108: {
    id: 'bb_108', name: 'Bivariate Bicycle [[108, 8, 10]]', params: '[[108, 8, 10]]',
    l: 9, m: 6,
    aTerms: [{ x: 3, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }],
    bTerms: [{ x: 0, y: 3 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
    expectedK: 8, expectedD: 10,
    ref: 'Bravyi et al., Nature 627, 778–782 (2024)',
  },
  bb_144: {
    id: 'bb_144', name: 'IBM Gross Code [[144, 12, 12]]', params: '[[144, 12, 12]]',
    l: 12, m: 6,
    aTerms: [{ x: 3, y: 0 }, { x: 0, y: 1 }, { x: 0, y: 2 }],
    bTerms: [{ x: 0, y: 3 }, { x: 1, y: 0 }, { x: 2, y: 0 }],
    expectedK: 12, expectedD: 12,
    ref: 'Bravyi et al., Nature 627, 778–782 (2024) — 10× fewer physical qubits than surface code',
  },
};

function mod(a, b) { return ((a % b) + b) % b; }

/** Build sparse/dense binary matrix M = sum_{(px,py)} x^{px} y^{py} of size (l*m) x (l*m) over GF(2). */
function polyMatrix(l, m, terms) {
  const N = l * m;
  const rows = Array.from({ length: N }, () => new Uint8Array(N));
  for (let r = 0; r < N; r++) {
    const i = Math.floor(r / m), j = r % m;
    for (const t of terms) {
      const ci = mod(i + t.x, l), cj = mod(j + t.y, m);
      const col = ci * m + cj;
      rows[r][col] ^= 1;
    }
  }
  return rows;
}

function transposeBin(M) {
  const R = M.length, C = M[0].length;
  const T = Array.from({ length: C }, () => new Uint8Array(R));
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) T[c][r] = M[r][c];
  return T;
}

/** Exact GF(2) rank via Gaussian elimination. */
export function gf2Rank(rows) {
  const m = rows.length, n = rows[0].length;
  const A = rows.map((r) => new Uint8Array(r));
  let rank = 0;
  for (let col = 0; col < n && rank < m; col++) {
    let piv = -1;
    for (let r = rank; r < m; r++) if (A[r][col]) { piv = r; break; }
    if (piv < 0) continue;
    if (piv !== rank) { const tmp = A[rank]; A[rank] = A[piv]; A[piv] = tmp; }
    for (let r = 0; r < m; r++) {
      if (r !== rank && A[r][col]) {
        for (let c = col; c < n; c++) A[r][c] ^= A[rank][c];
      }
    }
    rank++;
  }
  return rank;
}

/** Verify CSS orthogonality Hx * Hz^T == 0 (mod 2). */
export function verifyCssOrthogonal(Hx, Hz) {
  const n = Hx[0].length;
  for (let i = 0; i < Hx.length; i++) {
    for (let j = 0; j < Hz.length; j++) {
      let acc = 0;
      for (let c = 0; c < n; c++) acc ^= (Hx[i][c] & Hz[j][c]);
      if (acc) return false;
    }
  }
  return true;
}

/** Construct a Bivariate Bicycle CSS qLDPC code: H_X = [A | B], H_Z = [B^T | A^T]. */
export function buildBivariateBicycle(id = 'bb_144') {
  const spec = QLDPC_CODES[id];
  if (!spec) throw new Error(`Unknown qLDPC code "${id}"`);
  const { l, m, aTerms, bTerms } = spec;
  const N = l * m;
  const n = 2 * N;
  const A = polyMatrix(l, m, aTerms);
  const B = polyMatrix(l, m, bTerms);
  const AT = transposeBin(A);
  const BT = transposeBin(B);

  const Hx = Array.from({ length: N }, (_, r) => {
    const row = new Uint8Array(n);
    row.set(A[r], 0);
    row.set(B[r], N);
    return row;
  });
  const Hz = Array.from({ length: N }, (_, r) => {
    const row = new Uint8Array(n);
    row.set(BT[r], 0);
    row.set(AT[r], N);
    return row;
  });

  const commutes = verifyCssOrthogonal(Hx, Hz);
  const rankX = gf2Rank(Hx);
  const rankZ = gf2Rank(Hz);
  const k = n - rankX - rankZ;
  const checkWeights = Hx.map((r) => r.reduce((s, v) => s + v, 0));
  const rowWeight = checkWeights[0];

  return {
    ...spec,
    n, k, rankX, rankZ, commutes, rowWeight,
    Hx, Hz,
    encodingRate: k / n,
    surfaceCodeEquivalentQubits: k * 2 * spec.expectedD * spec.expectedD,
  };
}

/** Compute binary syndrome s = H * e (mod 2). */
export function computeSyndrome(H, e) {
  const m = H.length, n = H[0].length;
  const s = new Uint8Array(m);
  for (let i = 0; i < m; i++) {
    let acc = 0;
    const row = H[i];
    for (let j = 0; j < n; j++) acc ^= (row[j] & e[j]);
    s[i] = acc;
  }
  return s;
}

/** Check if e lies in the row space of stabilizer matrix S (trivial logical action). */
export function inRowSpace(S, vec) {
  const m = S.length, n = S[0].length;
  const aug = S.map((r) => new Uint8Array(r));
  aug.push(new Uint8Array(vec));
  return gf2Rank(aug) === gf2Rank(S);
}

/**
 * Min-Sum Belief Propagation + Order-0 Ordered Statistics Decoding (BP+OSD)
 * over an arbitrary binary parity-check matrix H (m x n).
 */
export function decodeBpOsd(H, syndrome, p = 0.01, opts = {}) {
  const m = H.length, n = H[0].length;
  const maxIter = opts.maxIter ?? 40;
  const alpha = opts.scale ?? 0.75; // normalized min-sum damping
  const pClamped = Math.max(1e-6, Math.min(0.499, Number(p) || 0.01));
  const llr0 = Math.log((1 - pClamped) / pClamped);

  // Sparse Tanner graph adjacency lists
  const checkToVar = Array.from({ length: m }, (_, c) => {
    const list = [];
    for (let v = 0; v < n; v++) if (H[c][v]) list.push(v);
    return list;
  });
  const varToCheck = Array.from({ length: n }, () => []);
  for (let c = 0; c < m; c++) for (const v of checkToVar[c]) varToCheck[v].push(c);

  // Check trivial zero syndrome
  if (syndrome.every((b) => b === 0)) {
    return { estimate: new Uint8Array(n), converged: true, stage: 'Zero', iterations: 0, weight: 0, syndromeMatched: true };
  }

  // Messages: q[c][idx] (var -> check), r[c][idx] (check -> var)
  const qMsg = checkToVar.map((vs) => new Float64Array(vs.length).fill(llr0));
  const rMsg = checkToVar.map((vs) => new Float64Array(vs.length));
  const posterior = new Float64Array(n).fill(llr0);
  const hard = new Uint8Array(n);

  let converged = false;
  let iters = 0;
  for (let it = 1; it <= maxIter; it++) {
    iters = it;
    // Check -> Variable update (normalized min-sum)
    for (let c = 0; c < m; c++) {
      const vs = checkToVar[c], qv = qMsg[c], rv = rMsg[c];
      const deg = vs.length;
      const synSign = syndrome[c] ? -1 : 1;
      for (let i = 0; i < deg; i++) {
        let sign = synSign, minAbs = Infinity;
        for (let j = 0; j < deg; j++) {
          if (i === j) continue;
          const val = qv[j];
          if (val < 0) sign = -sign;
          const a = Math.abs(val);
          if (a < minAbs) minAbs = a;
        }
        rv[i] = alpha * sign * (Number.isFinite(minAbs) ? minAbs : 0);
      }
    }
    // Variable posterior & hard decision
    posterior.fill(llr0);
    for (let c = 0; c < m; c++) {
      const vs = checkToVar[c], rv = rMsg[c];
      for (let i = 0; i < vs.length; i++) posterior[vs[i]] += rv[i];
    }
    for (let v = 0; v < n; v++) hard[v] = posterior[v] < 0 ? 1 : 0;

    // Check syndrome match
    let matched = true;
    for (let c = 0; c < m; c++) {
      let acc = 0;
      for (const v of checkToVar[c]) acc ^= hard[v];
      if (acc !== syndrome[c]) { matched = false; break; }
    }
    if (matched) {
      converged = true;
      break;
    }
    // Variable -> Check update
    for (let c = 0; c < m; c++) {
      const vs = checkToVar[c], qv = qMsg[c], rv = rMsg[c];
      for (let i = 0; i < vs.length; i++) qv[i] = posterior[vs[i]] - rv[i];
    }
  }

  if (converged) {
    return {
      estimate: hard,
      converged: true,
      stage: 'BP',
      iterations: iters,
      weight: hard.reduce((s, v) => s + v, 0),
      syndromeMatched: true,
    };
  }

  // OSD-0 fallback: order columns by increasing LLR (most likely error qubits first), solve H_S e_S = s over GF(2)
  const order = Array.from({ length: n }, (_, v) => v).sort((a, b) => posterior[a] - posterior[b]);
  const A = Array.from({ length: m }, (_, r) => {
    const row = new Uint8Array(n + 1);
    for (let j = 0; j < n; j++) row[j] = H[r][order[j]];
    row[n] = syndrome[r];
    return row;
  });
  const pivotCols = [];
  let rowIdx = 0;
  for (let j = 0; j < n && rowIdx < m; j++) {
    let piv = -1;
    for (let r = rowIdx; r < m; r++) if (A[r][j]) { piv = r; break; }
    if (piv < 0) continue;
    if (piv !== rowIdx) { const tmp = A[rowIdx]; A[rowIdx] = A[piv]; A[piv] = tmp; }
    for (let r = 0; r < m; r++) {
      if (r !== rowIdx && A[r][j]) {
        for (let c = j; c <= n; c++) A[r][c] ^= A[rowIdx][c];
      }
    }
    pivotCols.push({ row: rowIdx, col: j });
    rowIdx++;
  }
  const osdErr = new Uint8Array(n);
  for (const { row, col } of pivotCols) {
    if (A[row][n]) osdErr[order[col]] = 1;
  }
  const chk = computeSyndrome(H, osdErr);
  const matched = chk.every((b, idx) => b === syndrome[idx]);
  return {
    estimate: osdErr,
    converged: matched,
    stage: 'OSD-0',
    iterations: iters,
    weight: osdErr.reduce((s, v) => s + v, 0),
    syndromeMatched: matched,
  };
}

function lcg(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/** Run Monte Carlo Z-error decoding benchmark on a Bivariate Bicycle qLDPC code using BP+OSD. */
export function runQldpcBenchmark(codeId = 'bb_72', opts = {}) {
  const code = buildBivariateBicycle(codeId);
  const p = Math.max(0.0005, Math.min(0.25, Number(opts.p ?? 0.02)));
  const shots = Math.max(10, Math.min(500, Math.round(Number(opts.shots ?? 60))));
  const rand = lcg(opts.seed ?? 42);
  let logicalFailures = 0, bpHits = 0, osdHits = 0, zeroHits = 0, avgWeight = 0;
  const t0 = performance.now();

  for (let s = 0; s < shots; s++) {
    const err = new Uint8Array(code.n);
    for (let i = 0; i < code.n; i++) if (rand() < p) err[i] = 1;
    const syn = computeSyndrome(code.Hx, err);
    const dec = decodeBpOsd(code.Hx, syn, p, { maxIter: opts.maxIter ?? 30 });
    avgWeight += dec.weight;
    if (dec.stage === 'Zero') zeroHits++;
    else if (dec.stage === 'BP') bpHits++;
    else osdHits++;
    const residual = new Uint8Array(code.n);
    let nonZero = false;
    for (let i = 0; i < code.n; i++) { residual[i] = err[i] ^ dec.estimate[i]; if (residual[i]) nonZero = true; }
    // A non-zero residual Z error that commutes with Hx is a logical Z error iff it is NOT in row-space(Hz)
    if (nonZero && (!dec.syndromeMatched || !inRowSpace(code.Hz, residual))) logicalFailures++;
  }

  const rate = logicalFailures / shots;
  const stderr = Math.sqrt(Math.max(0, rate * (1 - rate)) / shots);
  return {
    code: code.name,
    params: code.params,
    n: code.n, k: code.k, d: code.expectedD,
    commutes: code.commutes,
    p, shots, logicalFailures, rate, stderr,
    bpHits, osdHits, zeroHits,
    avgCorrectionWeight: avgWeight / shots,
    elapsedMs: performance.now() - t0,
  };
}

/**
 * Build a multi-round Spacetime Detector Error Model (DEM) & interactive defect graph
 * (Crumble-style space × time view) for a distance-d repetition or surface memory experiment.
 */
export function buildSpacetimeDem({ distance = 5, rounds = 5, pData = 0.03, pMeas = 0.03, seed = 7 } = {}) {
  const d = Math.max(3, Math.min(11, distance | 0));
  const R = Math.max(2, Math.min(12, rounds | 0));
  const checks = d - 1;
  const rand = lcg(seed);

  // Sample data faults per round + measurement faults per check/round
  const dataErr = Array.from({ length: R }, () => new Uint8Array(d));
  const measErr = Array.from({ length: R }, () => new Uint8Array(checks));
  for (let t = 0; t < R; t++) {
    for (let q = 0; q < d; q++) if (rand() < pData) dataErr[t][q] = 1;
    if (t < R - 1) for (let c = 0; c < checks; c++) if (rand() < pMeas) measErr[t][c] = 1;
  }

  // Cumulative data parity & syndrome differences (detectors)
  const cum = new Uint8Array(d);
  const prevSyn = new Uint8Array(checks);
  const detectors = [];
  const defects = [];
  for (let t = 0; t < R; t++) {
    for (let q = 0; q < d; q++) cum[q] ^= dataErr[t][q];
    for (let c = 0; c < checks; c++) {
      const syn = (cum[c] ^ cum[c + 1] ^ measErr[t][c]);
      const fired = (syn ^ prevSyn[c]) === 1;
      const id = t * checks + c;
      detectors.push({ id, round: t, check: c, fired });
      if (fired) defects.push({ id, round: t, check: c });
      prevSyn[c] = syn;
    }
  }

  // Greedy nearest-spacetime matching (Manhattan distance in space+time) for visual defect pairing
  const unmatched = [...defects];
  const pairs = [];
  while (unmatched.length) {
    const a = unmatched.shift();
    const bDist = Math.min(a.check + 1, checks - a.check);
    let bestIdx = -1, bestCost = bDist;
    for (let i = 0; i < unmatched.length; i++) {
      const b = unmatched[i];
      const cost = Math.abs(a.check - b.check) + Math.abs(a.round - b.round);
      if (cost < bestCost) { bestCost = cost; bestIdx = i; }
    }
    if (bestIdx >= 0) {
      const b = unmatched.splice(bestIdx, 1)[0];
      pairs.push({ from: a, to: b, boundary: false, weight: bestCost });
    } else {
      pairs.push({ from: a, to: null, boundary: a.check < checks / 2 ? 'left' : 'right', weight: bDist });
    }
  }

  // Emit authentic Stim .dem lines
  const demLines = [];
  for (let t = 0; t < R; t++) {
    for (let q = 0; q < d; q++) {
      const dets = [];
      if (q > 0) dets.push(`D${t * checks + (q - 1)}`);
      if (q < checks) dets.push(`D${t * checks + q}`);
      const obs = q === 0 ? ' L0' : '';
      demLines.push(`error(${pData}) ${dets.join(' ')}${obs}`);
    }
    if (t < R - 1) {
      for (let c = 0; c < checks; c++) {
        demLines.push(`error(${pMeas}) D${t * checks + c} D${(t + 1) * checks + c}`);
      }
    }
  }

  return {
    distance: d,
    rounds: R,
    checksPerRound: checks,
    detectors,
    defects,
    pairs,
    demText: demLines.join('\n'),
  };
}
