/**
 * src/core/domains.js — the domain libraries: materials, physics, biology.
 *
 * Each entry here is one worked example, not a framework. Every one of them
 * returns the same four things, because without all four a domain example is a
 * demo rather than a result:
 *
 *   example    what was set up, in the domain's own words
 *   assumptions what had to be true for the number to mean anything — the
 *              truncation, the mean field, the lattice, the filling
 *   classical  the baseline, computed here, in the same run
 *   cost       qubits, Hamiltonian terms, measurement groups, and the time it took
 *
 * The baselines are real and they usually win: at these sizes exact
 * diagonalisation and closed-form spectra are both faster and right. That is the
 * honest state of the field at this scale, and the examples are built so the
 * comparison is visible rather than hidden.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { PauliSum, eigh } from './qinfo.js';
import { ladder, pauliGroundState, modelHamiltonian } from './chemistry.js';
import { exactQubo, anneal, Qubo } from './optimize.js';
import { evolveHamiltonian, trotterStudy } from './dynamics.js';

export class DomainError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'DomainError'; Object.assign(this, data); }
}

const started = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The shape every example returns. */
function result({ example, assumptions, classical, quantum, cost, reading }) {
  return { example, assumptions, classical, quantum, cost, reading };
}

// ── materials ────────────────────────────────────────────────────────────────

/**
 * The Fermi–Hubbard model on a rectangular lattice.
 *
 * Two spin orbitals a site, Jordan–Wigner ordered as (site 0 up, site 0 down,
 * site 1 up, ...). The hopping runs along the lattice edges, so a 2-D lattice is
 * not a chain: the Jordan–Wigner strings for a vertical bond are long, and the
 * term count shows it. That cost is the point of the example.
 */
export function hubbardLattice({ rows = 2, cols = 2, t = 1, U = 4, periodic = false } = {}) {
  const sites = rows * cols;
  const n = 2 * sites;
  if (rows < 1 || cols < 1) throw new DomainError('hubbardLattice: rows and cols must be at least 1.');
  if (n > 14) throw new DomainError(`A ${rows}x${cols} lattice needs ${n} qubits; this example stops at 14 (7 sites).`, { qubits: n });
  const t0 = started();
  const H = new PauliSum(n);
  const a = ladder('jordan-wigner', n);
  const acc = (sum, c) => { for (const [k, v] of sum.terms) H.addTerm(k, v[0] * c, v[1] * c); };
  const index = (r, c) => r * cols + c;
  const bonds = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols) bonds.push([index(r, c), index(r, c + 1), 'horizontal']);
      else if (periodic && cols > 2) bonds.push([index(r, c), index(r, 0), 'horizontal (wrapped)']);
      if (r + 1 < rows) bonds.push([index(r, c), index(r + 1, c), 'vertical']);
      else if (periodic && rows > 2) bonds.push([index(r, c), index(0, c), 'vertical (wrapped)']);
    }
  }
  for (const [x, y] of bonds) {
    for (let s = 0; s < 2; s++) {
      acc(a(2 * x + s, true).mul(a(2 * y + s, false)), -t);
      acc(a(2 * y + s, true).mul(a(2 * x + s, false)), -t);
    }
  }
  for (let i = 0; i < sites; i++) acc(a(2 * i, true).mul(a(2 * i, false)).mul(a(2 * i + 1, true).mul(a(2 * i + 1, false))), U);

  const ground = pauliGroundState(H);
  const ms = started() - t0;
  const atomic = modelHamiltonian({ model: 'hubbard', sites: Math.min(sites, 7), t, U });
  return result({
    example: `Fermi–Hubbard on a ${rows}×${cols} lattice (${sites} sites, ${n} spin orbitals), t = ${t}, U = ${U}${periodic ? ', periodic' : ', open'}`,
    assumptions: [
      'One orbital a site and nearest-neighbour hopping only: no longer-range terms, no phonons, no disorder.',
      'Jordan–Wigner ordering (site 0 up, site 0 down, site 1 up, …). A vertical bond on a 2-D lattice therefore carries a long Z string, which is why the term count grows faster than the bond count.',
      'The ground energy below is for the full Fock space, not a fixed particle number: no filling constraint is imposed.',
      'Units are whatever t and U are given in; nothing here is fitted to a material.',
    ],
    classical: { groundEnergy: ground, method: 'exact diagonalisation of the same qubit Hamiltonian (Lanczos)', note: 'At this size the exact answer is cheap. It is the baseline any quantum route has to be measured against, not a stand-in for one.' },
    quantum: { hamiltonian: H.toObject(), qubits: n, terms: H.terms.size, measurementGroups: H.groups().length, bonds: bonds.map(([x, y, kind]) => ({ from: x, to: y, kind })) },
    cost: { qubits: n, terms: H.terms.size, measurementGroups: H.groups().length, ms, chainComparison: { terms: atomic.terms, note: 'the same site count as a 1-D chain, for comparison' } },
    reading: `A ${rows}×${cols} Hubbard lattice is ${n} qubits and ${H.terms.size} Pauli terms in ${H.groups().length} measurement group(s); the exact ground energy is ${ground.toFixed(6)}. A chain of the same site count needs ${atomic.terms} terms, so the extra cost here is the Jordan–Wigner strings the second dimension adds.`,
  });
}

/**
 * The band structure of a tight-binding chain, against the closed form.
 *
 * For a ring of N sites with hopping t the single-particle energies are
 * exactly -2t cos(2 pi k / N). Diagonalising the hopping matrix should return
 * those same numbers, and the difference is reported rather than assumed.
 */
export function bandStructure({ sites = 8, t = 1, periodic = true } = {}) {
  if (sites < 2 || sites > 256) throw new DomainError('bandStructure: between 2 and 256 sites.');
  const t0 = started();
  const dim = sites;
  const m = new Float64Array(2 * dim * dim);
  const put = (r, c, v) => { m[2 * (r * dim + c)] += v; };
  for (let i = 0; i < sites - 1; i++) { put(i, i + 1, -t); put(i + 1, i, -t); }
  if (periodic && sites > 2) { put(sites - 1, 0, -t); put(0, sites - 1, -t); }
  const { values } = eigh(m);
  const numeric = Array.from(values).sort((a, b) => a - b);
  const closed = periodic
    ? Array.from({ length: sites }, (_, k) => -2 * t * Math.cos((2 * Math.PI * k) / sites)).sort((a, b) => a - b)
    : Array.from({ length: sites }, (_, k) => -2 * t * Math.cos((Math.PI * (k + 1)) / (sites + 1))).sort((a, b) => a - b);
  let worst = 0;
  for (let i = 0; i < sites; i++) worst = Math.max(worst, Math.abs(numeric[i] - closed[i]));
  const ms = started() - t0;
  const gap = numeric.length > 1 ? numeric[1] - numeric[0] : 0;
  return result({
    example: `Tight-binding ${periodic ? 'ring' : 'chain'} of ${sites} sites, hopping t = ${t}`,
    assumptions: [
      'One orbital a site, nearest-neighbour hopping, no interaction between electrons: this is a single-particle band, not a many-body spectrum.',
      periodic ? 'Periodic boundaries, so the closed form is -2t·cos(2πk/N).' : 'Open boundaries, so the closed form is -2t·cos(πk/(N+1)) — a different formula from the ring, which is why the boundary condition is part of the example.',
      'Spin is a twofold degeneracy that is left out: every level below holds two electrons.',
    ],
    classical: { energies: closed, method: 'closed form', agreement: worst, note: `The numerically diagonalised spectrum agrees with the closed form to ${worst.toExponential(2)}.` },
    quantum: { energies: numeric, bandwidth: numeric[numeric.length - 1] - numeric[0], gapAboveGround: gap },
    cost: { qubits: 0, terms: sites * 2, measurementGroups: 0, ms, note: 'No qubits: a single-particle band structure is a matrix diagonalisation, and saying so is part of being honest about where a quantum computer would and would not help.' },
    reading: `${sites} levels from -2t to +2t, bandwidth ${(numeric[numeric.length - 1] - numeric[0]).toFixed(6)}, matching the closed form to ${worst.toExponential(2)}. This example needs no qubits at all, which is the useful thing to know about it.`,
  });
}

/**
 * The reduced BCS pairing Hamiltonian, exactly and in mean field.
 *
 * Exact: diagonalise in the seniority-zero sector (pairs only), where each level
 * is empty or doubly occupied, so the space is 2^levels rather than 4^levels.
 * Mean field: solve the gap equation for Delta and compare. The two disagree, and
 * by how much is the result.
 */
export function bcsPairing({ levels = 6, g = 0.4, spacing = 1, pairs = 3 } = {}) {
  if (levels < 2 || levels > 14) throw new DomainError('bcsPairing: between 2 and 14 levels.');
  if (pairs < 0 || pairs > levels) throw new DomainError('bcsPairing: pairs must be between 0 and levels.');
  const t0 = started();
  const energies = Array.from({ length: levels }, (_, i) => (i - (levels - 1) / 2) * spacing);

  // exact, in the fixed-pair sector: basis states are which levels hold a pair
  const states = [];
  for (let mask = 0; mask < 1 << levels; mask++) { let bits = 0; for (let i = 0; i < levels; i++) if (mask & (1 << i)) bits++; if (bits === pairs) states.push(mask); }
  const index = new Map(states.map((s, i) => [s, i]));
  const dim = states.length;
  if (!dim) throw new DomainError('bcsPairing: that pair count leaves no states.');
  const h = new Float64Array(2 * dim * dim);
  states.forEach((mask, row) => {
    let diagonal = 0;
    for (let i = 0; i < levels; i++) if (mask & (1 << i)) diagonal += 2 * energies[i];
    diagonal -= g * countBits(mask);               // the i = j part of the pairing term
    h[2 * (row * dim + row)] += diagonal;
    for (let i = 0; i < levels; i++) {
      if (!(mask & (1 << i))) continue;
      for (let j = 0; j < levels; j++) {
        if (i === j || (mask & (1 << j))) continue;
        const moved = (mask & ~(1 << i)) | (1 << j);
        const col = index.get(moved);
        h[2 * (row * dim + col)] += -g;
      }
    }
  });
  const exact = Math.min(...eigh(h).values);

  // mean field: Delta = g * sum_k u_k v_k, with the chemical potential fixed by the pair count
  const mf = gapEquation(energies, g, pairs);
  const ms = started() - t0;
  return result({
    example: `Reduced BCS pairing: ${levels} doubly degenerate levels spaced ${spacing} apart, coupling g = ${g}, ${pairs} pair(s)`,
    assumptions: [
      'Only pair scattering is kept (seniority zero): an unpaired electron is not representable, so this is the pairing part of superconductivity and not the whole of it.',
      'A constant coupling g between every pair of levels — no momentum dependence, no retardation, no Coulomb repulsion.',
      'The mean-field number below solves the gap equation with the chemical potential fixed by the pair count; it is a variational approximation, and the gap against the exact number is the point of showing both.',
    ],
    classical: { groundEnergy: exact, method: `exact diagonalisation in the ${dim}-state seniority-zero sector`, dimension: dim },
    quantum: { meanField: mf, qubitsIfSimulated: levels, note: 'A qubit encoding of this sector needs one qubit a level (occupied or not); the exact diagonalisation above does the same job here.' },
    cost: { qubits: 0, terms: dim, measurementGroups: 0, ms, sector: `${dim} of ${4 ** levels} states` },
    reading: `Exact ground energy ${exact.toFixed(6)} in a ${dim}-state sector. Mean field gives Δ = ${mf.delta.toFixed(6)} and energy ${mf.energy.toFixed(6)}, which is ${(mf.energy - exact).toFixed(6)} above the exact answer — the mean field's error, measured rather than assumed.`,
  });
}

function countBits(mask) { let c = 0; while (mask) { mask &= mask - 1; c++; } return c; }

function gapEquation(energies, g, pairs) {
  // self-consistent Delta and mu for the BCS ansatz, by bisection on both
  const occupancy = (mu, delta) => energies.reduce((sum, e) => sum + 0.5 * (1 - (e - mu) / Math.hypot(e - mu, delta)), 0);
  let delta = Math.max(1e-6, g);
  for (let iter = 0; iter < 500; iter++) {
    // fix mu for this Delta so the pair count comes out right
    let lo = Math.min(...energies) - 10, hi = Math.max(...energies) + 10;
    for (let b = 0; b < 200; b++) { const mid = (lo + hi) / 2; if (occupancy(mid, delta) < pairs) lo = mid; else hi = mid; }
    const mu = (lo + hi) / 2;
    const next = g * energies.reduce((sum, e) => sum + 0.5 * delta / Math.hypot(e - mu, delta), 0);
    if (Math.abs(next - delta) < 1e-12) { delta = next; return { delta, mu, energy: bcsEnergy(energies, delta, mu, g), converged: true }; }
    delta = next;
    if (delta < 1e-12) return { delta: 0, mu, energy: bcsEnergy(energies, 0, mu, g), converged: true, note: 'the gap collapsed to zero: at this coupling the mean field has no paired solution' };
  }
  return { delta, mu: NaN, energy: NaN, converged: false, note: 'the gap equation did not converge' };
}

function bcsEnergy(energies, delta, mu, g) {
  let e = 0;
  for (const level of energies) {
    const v2 = 0.5 * (1 - (level - mu) / Math.hypot(level - mu, delta));
    e += 2 * level * v2 - g * v2 * v2;
  }
  return e + (g ? -(delta * delta) / g : 0) + 0;
}

// ── physics ──────────────────────────────────────────────────────────────────

/**
 * Z2 lattice gauge theory on one plaquette, with Gauss's law as a projector.
 *
 * Links carry a Z2 gauge field (one qubit each), sites carry static charges. The
 * Hamiltonian is -1/g^2 * (plaquette term) - g^2 * sum(electric term), and the
 * physical states are the ones Gauss's law allows. Reporting how much of the
 * space survives the constraint is half the point.
 */
export function z2Plaquette({ coupling = 1, charges = [0, 0, 0, 0] } = {}) {
  if (!Array.isArray(charges) || charges.length !== 4) throw new DomainError('z2Plaquette: four site charges, each 0 or 1.');
  if (charges.some((c) => c !== 0 && c !== 1)) throw new DomainError('z2Plaquette: a Z2 charge is 0 or 1.');
  const t0 = started();
  const links = 4;
  const H = new PauliSum(links);
  const label = (ops) => { const s = new Array(links).fill('I'); for (const [q, c] of ops) s[links - 1 - q] = c; return s.join(''); };
  // the plaquette: the product of Z around the loop; the electric term: X on each link
  H.addTerm(label([[0, 'Z'], [1, 'Z'], [2, 'Z'], [3, 'Z']]), -1 / (coupling * coupling));
  for (let l = 0; l < links; l++) H.addTerm(label([[l, 'X']]), -coupling * coupling);

  // Gauss's law at site s: the product of X on the links touching it equals (-1)^charge
  const touching = [[0, 3], [0, 1], [1, 2], [2, 3]];
  const physical = [];
  for (let basis = 0; basis < 1 << links; basis++) {
    // in the X basis a state is physical when every site's constraint holds
    let ok = true;
    charges.forEach((q, site) => {
      const parity = touching[site].reduce((p, l) => p ^ ((basis >> l) & 1), 0);
      if (parity !== q) ok = false;
    });
    if (ok) physical.push(basis);
  }
  const ground = pauliGroundState(H);
  const ms = started() - t0;
  return result({
    example: `Z₂ lattice gauge theory on one plaquette, coupling g = ${coupling}, site charges [${charges.join(', ')}]`,
    assumptions: [
      'The gauge group is truncated to Z₂: a real SU(2) or SU(3) field has infinitely many states a link, and that truncation is the whole reason this fits in four qubits.',
      'One plaquette only, with static charges. There is no dynamical matter, so no fermion doubling problem is being solved here.',
      'The Hamiltonian is the Kogut–Susskind form -g⁻²·(plaquette) - g²·Σ(electric), with the lattice spacing set to one.',
      `Gauss's law is applied as a constraint on the basis, not as a penalty term: ${physical.length} of ${1 << links} states are physical.`,
    ],
    classical: { groundEnergy: ground, method: 'exact diagonalisation of the 16-state link space', physicalStates: physical.length, note: `Only ${physical.length} of ${1 << links} states satisfy Gauss's law for these charges; the unconstrained ground energy above includes the rest.` },
    quantum: { hamiltonian: H.toObject(), qubits: links, terms: H.terms.size, measurementGroups: H.groups().length, physicalStates: physical },
    cost: { qubits: links, terms: H.terms.size, measurementGroups: H.groups().length, ms },
    reading: `Four link qubits, ${H.terms.size} terms, ground energy ${ground.toFixed(6)}; ${physical.length} of ${1 << links} basis states satisfy Gauss's law for charges [${charges.join(', ')}]. A Z₂ truncation is what makes this small — the untruncated field is not four qubits.`,
  });
}

/**
 * A free scalar field on a small lattice, with the field at each site truncated
 * to a finite number of levels. The closed form for the continuum-normalised
 * ground energy is the sum of half the mode frequencies, and the truncation
 * error against it is reported.
 */
export function scalarField({ sites = 2, mass = 1, cutoff = 6, lambda = 0 } = {}) {
  if (sites < 1 || sites > 3) throw new DomainError('scalarField: 1 to 3 sites — the truncated field basis grows as cutoff^sites.');
  if (cutoff < 2 || cutoff > 12) throw new DomainError('scalarField: a cutoff between 2 and 12 levels a site.');
  const t0 = started();
  const omega = Array.from({ length: sites }, (_, k) => Math.sqrt(mass * mass + 4 * Math.sin((Math.PI * k) / sites) ** 2));
  const closed = omega.reduce((s, w) => s + w / 2, 0);

  const ground = (levels) => Math.min(...eigh(fieldHamiltonian(sites, mass, levels, lambda)).values);
  const here = ground(cutoff);
  // the honest way to report a truncation: show what one more level changes
  const finer = cutoff < 12 ? ground(cutoff + 2) : null;
  const ms = started() - t0;
  const dim = cutoff ** sites;
  const qubitsPerSite = Math.ceil(Math.log2(cutoff));
  const freeAgreement = lambda === 0 ? Math.abs(here - closed) : null;
  return result({
    example: `Scalar field on ${sites} lattice site(s), mass ${mass}, φ⁴ coupling λ = ${lambda}, field truncated to ${cutoff} level(s) a site`,
    assumptions: [
      lambda === 0
        ? 'Free field (λ = 0): the closed form below is exact, so this run is a check on the construction rather than a result about an interacting field.'
        : 'Interacting field: there is no closed form, so the baseline is the same calculation at a finer truncation. That is a convergence check, not a proof.',
      `The field at each site is truncated to ${cutoff} levels of a harmonic basis with reference frequency √(m²+2). The truncation is the approximation, and its effect is reported below rather than waved away.`,
      'Lattice spacing one, periodic boundaries; the mode frequencies are the discretised ω(k) = √(m² + 4sin²(πk/N)) — a lattice spectrum, not the continuum one.',
      'No renormalisation: the mass and coupling are bare lattice parameters, so these numbers do not continue to a continuum limit.',
    ],
    classical: lambda === 0
      ? { groundEnergy: closed, method: 'closed form: half the sum of the mode frequencies', modes: omega, agreement: freeAgreement }
      : { groundEnergy: finer, method: `the same calculation at ${cutoff + 2} level(s) a site`, modes: omega, shift: finer === null ? null : here - finer },
    quantum: { groundEnergy: here, atFinerCutoff: finer, basisSize: dim, qubitsPerSite, qubits: qubitsPerSite * sites },
    cost: { qubits: qubitsPerSite * sites, terms: dim * dim, measurementGroups: 0, ms, truncation: `${cutoff} level(s) a site, ${dim} basis state(s)` },
    reading: lambda === 0
      ? `${sites} site(s) at ${cutoff} levels each is ${dim} basis states and ${qubitsPerSite * sites} qubits in a binary encoding. The truncated ground energy is ${here.toFixed(9)} against the closed form ${closed.toFixed(9)} — a difference of ${freeAgreement.toExponential(2)}. The site basis is not the mode basis, so even a free field pays for the truncation here, and raising the cutoff is what makes that difference fall.`
      : `${sites} site(s) at ${cutoff} levels each is ${dim} basis states and ${qubitsPerSite * sites} qubits. With λ = ${lambda} the ground energy is ${here.toFixed(9)}; at ${cutoff + 2} levels it is ${finer === null ? 'not computed' : finer.toFixed(9)}, a shift of ${finer === null ? '—' : Math.abs(here - finer).toExponential(2)}. That shift is the truncation error, and it is the number to quote — there is no closed form to check an interacting field against.`,
  });
}

/**
 * The lattice Hamiltonian in a truncated harmonic basis at each site:
 *   H = sum_x [ pi(x)^2/2 + (m^2+2) phi(x)^2 / 2 + lambda phi(x)^4 ] - sum_x phi(x) phi(x+1)
 * with phi = (a + a†)/sqrt(2 Omega), pi = i sqrt(Omega/2) (a† - a), Omega = sqrt(m^2+2).
 */
function fieldHamiltonian(sites, mass, cutoff, lambda) {
  const Omega = Math.sqrt(mass * mass + 2);
  const dim = cutoff ** sites;
  const H = new Float64Array(2 * dim * dim);
  const level = (state, x) => Math.floor(state / cutoff ** x) % cutoff;
  const withLevel = (state, x, n) => state + (n - level(state, x)) * cutoff ** x;
  const add = (r, c, v) => { H[2 * (r * dim + c)] += v; };

  // phi and pi^2 on one site, in the number basis
  const phiElem = (n, m) => (m === n + 1 ? Math.sqrt(n + 1) : m === n - 1 ? Math.sqrt(n) : 0) / Math.sqrt(2 * Omega);
  for (let state = 0; state < dim; state++) {
    for (let x = 0; x < sites; x++) {
      const n = level(state, x);
      // pi^2/2 + Omega^2 phi^2/2 = Omega (n + 1/2); the rest of the mass term is a correction
      add(state, state, Omega * (n + 0.5));
      // (m^2 + 2 - Omega^2) phi^2 / 2 is zero by the choice of Omega, so nothing more here
      if (lambda) {
        // phi^4 within the truncated basis: sum over the two intermediate steps
        for (let a = Math.max(0, n - 4); a <= Math.min(cutoff - 1, n + 4); a++) {
          let sum = 0;
          for (let b = Math.max(0, n - 2); b <= Math.min(cutoff - 1, n + 2); b++) {
            for (let c = Math.max(0, n - 3); c <= Math.min(cutoff - 1, n + 3); c++) {
              for (let d = Math.max(0, a - 1); d <= Math.min(cutoff - 1, a + 1); d++) {
                sum += phiElem(n, b) * phiElem(b, c) * phiElem(c, d) * phiElem(d, a);
              }
            }
          }
          if (sum) add(withLevel(state, x, a), state, lambda * sum);
        }
      }
      // the gradient's off-diagonal part: -phi(x) phi(x+1)
      const y = (x + 1) % sites;
      if (sites > 1 && y !== x) {
        const m0 = level(state, y);
        for (const dn of [-1, 1]) {
          for (const dm of [-1, 1]) {
            const nn = n + dn, mm = m0 + dm;
            if (nn < 0 || nn >= cutoff || mm < 0 || mm >= cutoff) continue;
            const target = withLevel(withLevel(state, x, nn), y, mm);
            add(target, state, -phiElem(n, nn) * phiElem(m0, mm));
          }
        }
      }
    }
  }
  return H;
}

/** Trotterised Hamiltonian simulation against the exact evolution of the same terms. */
export function hamiltonianSimulation({ model = 'heisenberg', sites = 4, time = 1, steps = [1, 2, 4, 8, 16, 32] } = {}) {
  const t0 = started();
  const spec = modelHamiltonian({ model, sites });
  const terms = Object.entries(spec.hamiltonian).map(([pauli, coeff]) => ({ pauli, coeff }));
  const study = trotterStudy(terms, { time, stepList: steps });
  const exact = evolveHamiltonian(terms, { time });
  const ms = started() - t0;
  const best = study.rows ? study.rows[study.rows.length - 1] : null;
  return result({
    example: `${model} model on ${sites} sites, evolved for t = ${time}, Trotterised at ${steps.join(', ')} step(s)`,
    assumptions: [
      'The exact evolution below is a dense matrix exponential of the same terms: it is the baseline, and at this size it is cheaper than the Trotter circuit.',
      'The error reported is against that exact evolution, so it measures the Trotter splitting only — no device noise, no sampling error.',
      'Term ordering is the order the Hamiltonian lists; a different ordering gives a different constant in the error.',
    ],
    classical: { method: 'dense matrix exponential of the same terms', state: exact.state ? 'computed' : 'unavailable', qubits: spec.qubits },
    quantum: { study: study.rows || study, bestStep: best },
    cost: { qubits: spec.qubits, terms: terms.length, measurementGroups: spec.measurementGroups, ms },
    reading: `${spec.qubits} qubits, ${terms.length} terms. ${best ? `At ${best.steps} Trotter step(s) the error against the exact evolution is ${Number(best.error ?? best.distance ?? 0).toExponential(2)}.` : 'The step study returned no rows.'} The exact evolution is the baseline here and it is faster at this size.`,
  });
}

// ── biology ──────────────────────────────────────────────────────────────────

/**
 * The HP lattice model of protein folding, as a QUBO, against exhaustive
 * enumeration of every self-avoiding walk.
 *
 * H residues are hydrophobic and want to touch each other; P residues are polar
 * and do not care. The energy is minus the number of non-consecutive H–H
 * contacts. The enumeration is the ground truth, and the annealer is judged
 * against it rather than reported alone.
 */
export function hpFold({ sequence = 'HPHPPHHPHH', lattice = 'square', seed = 1 } = {}) {
  const chars = [...sequence.toUpperCase()];
  if (!chars.length || chars.some((c) => c !== 'H' && c !== 'P')) throw new DomainError('hpFold: the sequence is letters H and P only.');
  if (chars.length > 12) throw new DomainError(`hpFold enumerates every fold; ${chars.length} residues is past the ${12}-residue limit.`, { residues: chars.length });
  if (lattice !== 'square') throw new DomainError(`hpFold: only the square lattice is implemented, not "${lattice}".`);
  const t0 = started();

  // every self-avoiding walk, with the first step fixed to quotient out the symmetry
  const moves = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const best = { energy: Infinity, fold: null, count: 0 };
  let walks = 0;
  const path = [[0, 0], [1, 0]];
  const taken = new Set(['0,0', '1,0']);
  const walk = (at) => {
    if (at === chars.length) {
      walks++;
      const e = contactEnergy(chars, path);
      if (e < best.energy) { best.energy = e; best.fold = path.map((p) => [...p]); best.count = 1; }
      else if (e === best.energy) best.count++;
      return;
    }
    const [x, y] = path[path.length - 1];
    for (const [dx, dy] of moves) {
      const key = `${x + dx},${y + dy}`;
      if (taken.has(key)) continue;
      taken.add(key); path.push([x + dx, y + dy]);
      walk(at + 1);
      path.pop(); taken.delete(key);
    }
  };
  if (chars.length >= 2) walk(2); else { walks = 1; best.energy = 0; best.count = 1; best.fold = [[0, 0]]; }
  if (!Number.isFinite(best.energy)) throw new DomainError('hpFold: no self-avoiding walk of that length exists on a square lattice.');
  const enumerateMs = started() - t0;

  // The same problem as a contact relaxation: one variable a candidate H-H contact,
  // keeping the two conditions a square lattice really imposes — the sequence
  // separation must be odd (the lattice is bipartite), and a residue has at most two
  // non-consecutive neighbours. That is a relaxation, so its optimum is an upper
  // bound on the number of contacts, and the gap to the enumerated answer is the
  // interesting number.
  const t1 = started();
  const { qubo: q, variables } = contactRelaxation(chars);
  const annealed = variables.length ? anneal(q, { reads: 200, sweeps: 400, seed }) : { energy: 0 };
  const exactQ = variables.length && variables.length <= 18 ? exactQubo(q) : null;
  const annealMs = started() - t1;
  const bound = exactQ ? -exactQ.energy : -annealed.energy;

  return result({
    example: `HP lattice folding of "${sequence}" (${chars.length} residues) on a square lattice`,
    assumptions: [
      'Two residue types only, H and P, on a square lattice with unit bond length: this is the HP model, not a force field, and its folds are not protein structures.',
      'The energy is minus the number of non-consecutive H–H contacts at lattice distance one. No electrostatics, no solvent, no backbone angles.',
      'The first step is fixed to remove the fourfold rotation, so the enumeration below counts folds up to that symmetry.',
      'The QUBO is a relaxation, not an encoding of the fold: it keeps only the conditions a square lattice imposes on which H–H pairs can touch (odd sequence separation, at most two non-consecutive contacts a residue). Its optimum is therefore an upper bound on the contacts, and it does not produce a fold. A QUBO that really encodes the walk needs O(n²) position variables and is not built here.',
    ],
    classical: {
      optimum: best.energy, degeneracy: best.count, walks, fold: best.fold,
      method: 'exhaustive enumeration of every self-avoiding walk', ms: enumerateMs,
    },
    quantum: {
      relaxationBound: bound, annealed: -annealed.energy, exactQubo: exactQ ? -exactQ.energy : null,
      variables: variables.length, ms: annealMs,
      note: 'An upper bound on the contacts, not a fold. The annealer samples the relaxation; where it falls short of the relaxation optimum, that is the sampler, and where the relaxation exceeds the enumerated answer, that is the relaxation.',
    },
    cost: { qubits: variables.length, terms: walks, measurementGroups: 0, ms: enumerateMs + annealMs },
    reading: `${walks} self-avoiding walk(s) enumerated: the best fold makes ${-best.energy} H–H contact(s), and ${best.count} fold(s) reach it. The contact relaxation over ${variables.length} candidate pair(s) allows at most ${bound}, so the bound is ${bound - -best.energy} contact(s) loose here${exactQ && -annealed.energy !== -exactQ.energy ? `, and annealing reached ${-annealed.energy} of that bound` : ''}. Enumeration took ${enumerateMs.toFixed(1)} ms and is exact — at this length it is the right tool.`,
  });
}

function contactEnergy(chars, path) {
  let e = 0;
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== 'H') continue;
    for (let j = i + 2; j < chars.length; j++) {
      if (chars[j] !== 'H') continue;
      const dx = Math.abs(path[i][0] - path[j][0]), dy = Math.abs(path[i][1] - path[j][1]);
      if (dx + dy === 1) e -= 1;
    }
  }
  return e;
}

/**
 * The contact relaxation: one binary variable for each H-H pair that a square
 * lattice could put in contact, maximising contacts under the degree limit.
 *
 * A square lattice is bipartite, so two residues can only touch when their
 * sequence separation is odd; and a residue has four neighbours, of which one or
 * two are its chain neighbours, so at most two non-consecutive contacts. Both are
 * necessary conditions, so the optimum is an upper bound.
 */
function contactRelaxation(chars) {
  const q = new Qubo();
  const variables = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== 'H') continue;
    for (let j = i + 3; j < chars.length; j++) {
      if (chars[j] !== 'H') continue;
      if ((j - i) % 2 === 0) continue;             // even separation cannot touch on a bipartite lattice
      variables.push({ name: `c${i}_${j}`, i, j });
    }
  }
  for (const v of variables) q.add(v.name, -1);     // every contact is worth -1 to the energy

  // Degree: at most two non-consecutive contacts a residue. This is an exact
  // inequality with binary slack variables, not a pairwise surrogate — a surrogate
  // would penalise two contacts as well as three, and the optimum would stop being
  // an upper bound.
  const byResidue = new Map();
  for (const v of variables) for (const r of [v.i, v.j]) { if (!byResidue.has(r)) byResidue.set(r, []); byResidue.get(r).push(v.name); }
  let slack = 0;
  for (const [residue, names] of byResidue) {
    if (names.length <= 2) continue;
    const coeffs = {};
    for (const name of names) coeffs[name] = 1;
    q.atMost(coeffs, 2, 4, `deg${residue}`);
    slack++;
  }
  return { qubo: q, variables, slackConstraints: slack };
}

/**
 * A contact-map docking score between two small molecules, as a QUBO over which
 * pairs of groups are in contact, against exhaustive search.
 */
export function dockingScore({ groupsA = ['polar', 'apolar', 'charged'], groupsB = ['apolar', 'charged'], maxContacts = 2, seed = 1 } = {}) {
  const pairs = [];
  groupsA.forEach((a, i) => groupsB.forEach((b, j) => pairs.push({ i, j, a, b, score: contactScore(a, b) })));
  if (pairs.length > 20) throw new DomainError(`dockingScore enumerates every contact set; ${pairs.length} pairs is past the 20-pair limit.`);
  const t0 = started();
  // exhaustive: every subset of pairs with at most maxContacts, no group used twice
  let bestScore = 0, bestSet = [], counted = 0;
  const choose = (at, used, usedA, usedB, score, picked) => {
    counted++;
    if (score < bestScore) { bestScore = score; bestSet = picked.slice(); }
    if (used === maxContacts) return;
    for (let k = at; k < pairs.length; k++) {
      const p = pairs[k];
      if (usedA.has(p.i) || usedB.has(p.j)) continue;
      usedA.add(p.i); usedB.add(p.j); picked.push(k);
      choose(k + 1, used + 1, usedA, usedB, score + p.score, picked);
      picked.pop(); usedA.delete(p.i); usedB.delete(p.j);
    }
  };
  choose(0, 0, new Set(), new Set(), 0, []);
  const exhaustiveMs = started() - t0;

  const t1 = started();
  const q = new Qubo();
  const penalty = Math.max(...pairs.map((p) => Math.abs(p.score))) * 4 + 1;
  const nameOf = (k) => `x${pairs[k].i}_${pairs[k].j}`;
  pairs.forEach((p, k) => q.add(nameOf(k), p.score));
  for (let k = 0; k < pairs.length; k++) {
    for (let l = k + 1; l < pairs.length; l++) {
      // a group takes part in one contact: sharing either end is penalised
      if (pairs[k].i === pairs[l].i || pairs[k].j === pairs[l].j) q.addQuad(nameOf(k), nameOf(l), penalty);
    }
  }
  // and at most `maxContacts` in all — an exact inequality with slack variables, so
  // that picking two allowed contacts is not penalised the way picking three is
  if (maxContacts < pairs.length) {
    const coeffs = {};
    pairs.forEach((p, k) => { coeffs[nameOf(k)] = 1; });
    q.atMost(coeffs, maxContacts, penalty, 'contacts');
  }
  const annealed = anneal(q, { reads: 200, sweeps: 300, seed });
  const exact = exactQubo(q);
  const annealMs = started() - t1;

  return result({
    example: `Contact-map docking of ${groupsA.length} group(s) against ${groupsB.length}, at most ${maxContacts} contact(s)`,
    assumptions: [
      'Groups are typed (polar, apolar, charged) and a contact scores by type alone: there is no geometry, no shape complementarity and no desolvation.',
      'The score table is illustrative, not parameterised against any binding data. A number from it is not a binding affinity.',
      'A group can take part in one contact, which the QUBO imposes with a penalty rather than by construction.',
    ],
    classical: { optimum: bestScore, contacts: bestSet.map((k) => pairs[k]), enumerated: counted, method: 'exhaustive search over contact sets', ms: exhaustiveMs },
    quantum: { annealed: annealed.energy, exactQubo: exact.energy, variables: pairs.length, ms: annealMs, penalty },
    cost: { qubits: pairs.length, terms: pairs.length + (pairs.length * (pairs.length - 1)) / 2, measurementGroups: 0, ms: exhaustiveMs + annealMs },
    reading: `${pairs.length} candidate contact(s); exhaustive search over ${counted} set(s) gives ${bestScore}, the QUBO's own optimum is ${exact.energy}, and annealing reached ${annealed.energy}. Where the QUBO optimum and the exhaustive optimum differ, the encoding's penalty is the reason — which is why both are printed.`,
  });
}

function contactScore(a, b) {
  const table = { 'apolar|apolar': -2, 'charged|charged': -3, 'polar|polar': -1, 'polar|charged': -2, 'apolar|charged': 1, 'apolar|polar': 0 };
  return table[`${a}|${b}`] ?? table[`${b}|${a}`] ?? 0;
}

/** Everything this module offers, for a menu. */
export const DOMAINS = {
  materials: [
    { id: 'hubbard-lattice', name: 'Fermi–Hubbard on a lattice', run: hubbardLattice },
    { id: 'band-structure', name: 'Tight-binding band structure', run: bandStructure },
    { id: 'bcs-pairing', name: 'BCS pairing, exactly and in mean field', run: bcsPairing },
  ],
  physics: [
    { id: 'z2-plaquette', name: 'Z₂ lattice gauge theory on a plaquette', run: z2Plaquette },
    { id: 'scalar-field', name: 'Free scalar field with a truncated basis', run: scalarField },
    { id: 'hamiltonian-simulation', name: 'Trotter against exact evolution', run: hamiltonianSimulation },
  ],
  biology: [
    { id: 'hp-fold', name: 'HP lattice folding against every fold', run: hpFold },
    { id: 'docking-score', name: 'Contact-map docking against exhaustive search', run: dockingScore },
  ],
};
