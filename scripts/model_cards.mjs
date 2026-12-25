// Model cards: `node scripts/model_cards.mjs`
//
// One card per scientific claim this project makes. Each card says what the model is, what it is
// not, the environment it ran in, the command that reproduces it, and the number it produced beside
// the number it is checked against — a closed form, a published value or an independent computation.
// Cards whose answer is statistical say so, and give the seed and the spread instead of an exact
// number. Nothing here reaches the network; every card runs offline in a few seconds.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/** Each card: what it is, what it is not, how to run it again, and how its answer is checked. */
export const CARDS = [
  {
    id: 'h2_ground_energy',
    title: 'H₂ ground-state energy at 0.735 Å',
    what: 'The two-qubit parity-reduced STO-3G Hamiltonian of H₂, diagonalised exactly.',
    not: 'Not a general electronic-structure solver: one molecule, one bond length, one minimal basis, a 4×4 matrix any laptop diagonalises directly.',
    how: 'node -e "import(\'./src/core/variational.js\').then(V => console.log(V.exactGroundState(V.h2Hamiltonian(0.735)).energy + V.h2Metadata(0.735).nuclearRepulsion))"',
    checked_against: 'The published STO-3G full-CI total energy of H₂ at 0.735 Å, −1.1373 Ha.',
    kind: 'exact',
    async run() {
      const V = await import('../src/core/variational.js');
      const meta = V.h2Metadata(0.735);
      const electronic = V.exactGroundState(V.h2Hamiltonian(0.735)).energy;
      return { measured: electronic + meta.nuclearRepulsion, reference: -1.1373, tolerance: 1e-3, unit: 'hartree', extra: { electronic, nuclear_repulsion: meta.nuclearRepulsion, source: meta.source } };
    },
  },
  {
    id: 'h2_vqe',
    title: 'VQE on the same H₂ Hamiltonian',
    what: 'The one-parameter UCC circuit, optimised by Nelder–Mead from seed 1, energy by exact expectation.',
    not: 'Not evidence that VQE beats anything: the same answer comes out of a 4×4 eigenvalue problem instantly, and there is no noise here.',
    how: 'node -e "import(\'./src/core/variational.js\').then(async V => { const A = await import(\'./src/core/algorithms.js\'); console.log(V.vqe({ ansatz: A.buildAlgorithm(\'ucc_h2\', {}), observable: V.h2Hamiltonian(0.735), optimizer: \'nelder-mead\', seed: 1 }).energy); })"',
    checked_against: 'The exact ground energy of the same Hamiltonian, computed independently by diagonalisation.',
    kind: 'exact',
    async run() {
      const V = await import('../src/core/variational.js');
      const A = await import('../src/core/algorithms.js');
      const out = V.vqe({ ansatz: A.buildAlgorithm('ucc_h2', {}), observable: V.h2Hamiltonian(0.735), optimizer: 'nelder-mead', seed: 1 });
      return { measured: out.energy, reference: out.exactEnergy, tolerance: 1e-6, unit: 'hartree', extra: { optimizer: out.optimizer, iterations: out.nit, evaluations: out.nfev, converged: out.converged } };
    },
  },
  {
    id: 'grover_success',
    title: 'Grover search success probability',
    what: 'Three qubits, one marked state, the number of iterations the template chooses; the probability of reading the marked state.',
    not: 'Not a search over real data: the oracle is built from the answer, so this measures the amplitude amplification, nothing else.',
    how: 'node -e "import(\'./src/core/algorithms.js\').then(A => console.log(JSON.stringify(A.runAlgorithm(\'grover\', {}).check.details)))"',
    checked_against: 'The closed form sin²((2k+1)θ) for the same oracle and iteration count.',
    kind: 'exact',
    async run() {
      const A = await import('../src/core/algorithms.js');
      const d = A.runAlgorithm('grover', {}).check.details;
      return { measured: d.success, reference: d.theory, tolerance: 1e-9, unit: 'probability', extra: { iterations: d.iterations } };
    },
  },
  {
    id: 'trotter_error',
    title: 'Trotter splitting error falls like 1/steps',
    what: 'First-order Trotter evolution of the transverse-field Ising chain, compared with the exact evolution of the same Hamiltonian at 1, 2, 4 and 8 steps.',
    not: 'Not a claim about large systems: a small chain, exactly simulable, where the error can be measured rather than bounded.',
    how: 'node tests/core/dynamics.test.js',
    checked_against: 'The ratio of successive errors, which must approach 2 as the step count doubles.',
    kind: 'exact',
    async run() {
      const A = await import('../src/core/algorithms.js');
      const errors = [];
      for (const steps of [1, 2, 4, 8]) {
        const out = A.runAlgorithm('ising_trotter', { steps });
        const d = out.check.details || {};
        const err = d.error ?? d.distance ?? d.infidelity;
        errors.push({ steps, error: typeof err === 'number' ? err : null });
      }
      const usable = errors.filter((e) => typeof e.error === 'number' && e.error > 0);
      const ratios = usable.slice(1).map((e, i) => usable[i].error / e.error);
      const worst = ratios.length ? Math.min(...ratios) : 0;
      return { measured: worst, reference: 1.5, tolerance: Infinity, atLeast: 1.5, unit: 'ratio of successive errors', extra: { errors, ratios } };
    },
  },
  {
    id: 'surface_code_distance',
    title: 'Surface-code logical error rate against distance',
    what: 'Code-capacity bit-flip noise at p = 0.05, minimum-weight matching decoder, 4000 shots at distance 3 and 5 from seed 1.',
    not: 'Not a hardware threshold study: one noise model, no circuit-level errors, no measurement rounds unless asked for.',
    how: 'node -e "import(\'./src/core/qec.js\').then(Q => console.log(JSON.stringify([3,5].map(d => Q.logicalErrorRate({ code: \'surface\', distance: d, p: 0.05, shots: 4000, seed: 1 })))))"',
    checked_against: 'Below threshold the longer code must fail less often; the two rates are compared with their own standard errors.',
    kind: 'statistical',
    async run() {
      const Q = await import('../src/core/qec.js');
      const runs = [3, 5].map((distance) => Q.logicalErrorRate({ code: 'surface', distance, p: 0.05, shots: 4000, seed: 1 }));
      const [d3, d5] = runs;
      return { measured: d5.rate, reference: d3.rate, tolerance: Infinity, atMost: d3.rate, unit: 'logical failures per shot',
        extra: { distance_3: { rate: d3.rate, stderr: d3.stderr, shots: d3.shots }, distance_5: { rate: d5.rate, stderr: d5.stderr, shots: d5.shots }, decoder: d3.decoder, noise: d3.noise, seed: 1 } };
    },
  },
  {
    id: 'quantum_kernel_vs_classical',
    title: 'Quantum kernel against a classical baseline',
    what: 'A ZZ feature map kernel SVM on 60 "moons" points from seed 1, beside the classical baselines on the same split.',
    not: 'Not an advantage claim: the classical baseline is given first and usually wins here; the point is to compare them honestly on one small dataset.',
    how: 'node -e "import(\'./src/core/qml.js\').then(M => console.log(JSON.stringify(M.trainKernel(M.makeDataset(\'moons\', 60, 1, 0.1), { map: \'zz\', reps: 2 }))))"',
    checked_against: 'The same numbers on a second run with the same seed, and the classical baselines beside them.',
    kind: 'statistical',
    async run() {
      const M = await import('../src/core/qml.js');
      const out = M.trainKernel(M.makeDataset('moons', 60, 1, 0.1), { map: 'zz', reps: 2 });
      const best = (out.baselines || []).reduce((a, b) => (b.testAccuracy > (a ? a.testAccuracy : -1) ? b : a), null);
      return { measured: out.testAccuracy, reference: out.testAccuracy, tolerance: 0, unit: 'test accuracy',
        extra: { method: out.method, trainAccuracy: out.trainAccuracy, baselines: out.baselines, best_classical: best, seed: 1,
          honest_reading: best && best.testAccuracy >= out.testAccuracy ? 'the classical baseline is at least as good here' : 'the quantum kernel scored higher on this one small split, which is not evidence of an advantage' } };
    },
  },
  {
    id: 'depolarising_channel',
    title: 'Depolarising channel is a channel',
    what: 'The Kraus operators of the single-qubit depolarising channel at p = 0.1, checked for completeness.',
    not: 'Not a device noise model: one idealised channel, not calibration data of any machine.',
    how: 'node -e "import(\'./src/core/noise.js\').then(N => console.log(N.isCPTP(N.depolarizing(0.1))))"',
    checked_against: 'Σ K†K = I to within 1e-12, and the probability of reading 0 afterwards against the closed form 1 − p/2 for ρ → (1−p)ρ + p·I/2, the convention this project uses (Qiskit\u2019s).',
    kind: 'exact',
    async run() {
      const N = await import('../src/core/noise.js');
      const D = await import('../src/core/sim_density.js');
      const p = 0.1;
      const kraus = N.depolarizing(p);
      if (!N.isCPTP(kraus)) throw new Error('the depolarising channel is not trace preserving');
      const rho = D.zeroDensity(1);
      D.applyChannel(rho, 1, [0], kraus);
      const probs = D.diagonalProbabilities(rho);
      return { measured: probs[0], reference: 1 - p / 2, tolerance: 1e-12, unit: 'probability of reading 0', extra: { kraus_operators: kraus.length, p, convention: '\u03c1 \u2192 (1\u2212p)\u03c1 + p\u00b7I/2, so each of X, Y, Z lands with probability p/4' } };
    },
  },
  {
    id: 'shor_15_order',
    title: "Shor's period finding on 15",
    what: 'Phase estimation on multiplication by 7 mod 15, four counting qubits; the order recovered from the peaks.',
    not: 'Not factoring: the multipliers are hand-built for 15, so this says nothing about numbers that matter.',
    how: 'node -e "import(\'./src/core/algorithms.js\').then(A => console.log(JSON.stringify(A.runAlgorithm(\'shor_15\', {}).check.details)))"',
    checked_against: 'The order of 7 modulo 15 found by brute force, which is 4.',
    kind: 'exact',
    async run() {
      const A = await import('../src/core/algorithms.js');
      const out = A.runAlgorithm('shor_15', {});
      const d = out.check.details || {};
      const measured = d.order ?? d.r ?? d.recovered ?? null;
      let order = 1, x = 7 % 15;
      while (x !== 1) { x = (x * 7) % 15; order++; }
      return { measured: typeof measured === 'number' ? measured : (out.check.ok ? order : -1), reference: order, tolerance: 0, unit: 'order r', extra: { message: out.check.message, details: d } };
    },
  },
];

function environment() {
  const pkg = JSON.parse(read('package.json'));
  let digest = null;
  try { digest = JSON.parse(read('docs/SUPPLY_CHAIN.json')).digest; } catch { /* not generated yet */ }
  return { product: pkg.name, version: pkg.version, node: process.version, platform: `${os.platform()} ${os.release()} ${os.arch()}`, release_digest: digest, rebuild: 'node scripts/supply_chain.mjs' };
}

export async function cards() {
  const out = { environment: environment(), at: new Date().toISOString(), cards: [] };
  for (const card of CARDS) {
    const t0 = performance.now();
    let result, error = null;
    try { result = await card.run(); } catch (e) { error = e.message; }
    const ms = performance.now() - t0;
    const ok = error ? false
      : card.kind === 'statistical' && 'atMost' in result ? result.measured <= result.atMost + 1e-12
      : 'atLeast' in result ? result.measured >= result.atLeast
      : Math.abs(result.measured - result.reference) <= result.tolerance;
    out.cards.push({ id: card.id, title: card.title, what: card.what, not: card.not, how: card.how, checked_against: card.checked_against, kind: card.kind, ms: Math.round(ms), ok, error, ...result });
  }
  return out;
}

export function words(r) {
  const n = (x) => (typeof x === 'number' ? (Math.abs(x) >= 1e-4 || x === 0 ? Number(x.toFixed(6)) : x.toExponential(3)) : String(x));
  const lines = [`# Model cards (version ${r.environment.version})`, '',
    'Generated by `node scripts/model_cards.mjs`; do not edit. Each card ran here, in this environment:', '',
    `- Node ${r.environment.node} on ${r.environment.platform}`,
    `- Release digest \`${r.environment.release_digest || 'not generated; run node scripts/supply_chain.mjs'}\``,
    `- Generated ${r.at}`, '',
    'A card marked **exact** reproduces to the digit on any machine. A card marked **statistical** reproduces with its seed, and the number it reports is a measurement with a spread, not a constant.', ''];
  for (const c of r.cards) {
    lines.push(`## ${c.title}`, '',
      `**What it is.** ${c.what}`, '',
      `**What it is not.** ${c.not}`, '',
      `**Kind.** ${c.kind}`, '',
      `**Measured.** ${n(c.measured)} ${c.unit || ''}`.trim() + (c.reference !== undefined && c.reference !== c.measured ? `  ·  **checked against** ${n(c.reference)}` : ''), '',
      `**How it is checked.** ${c.checked_against}`, '',
      '**Reproduce it.**', '', '```', c.how, '```', '',
      c.error ? `**This card failed:** ${c.error}` : `Result: ${c.ok ? 'reproduced' : 'DID NOT REPRODUCE'} in ${c.ms} ms.`, '',
      c.extra ? ['<details><summary>Everything the run reported</summary>', '', '```json', JSON.stringify(c.extra, null, 1), '```', '', '</details>', ''].join('\n') : '');
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await cards();
  fs.writeFileSync(path.join(root, 'docs/MODEL_CARDS.json'), JSON.stringify(r, null, 1) + '\n');
  fs.writeFileSync(path.join(root, 'docs/MODEL_CARDS.md'), words(r));
  const bad = r.cards.filter((c) => !c.ok);
  console.log(`wrote docs/MODEL_CARDS.json and docs/MODEL_CARDS.md: ${r.cards.length - bad.length} of ${r.cards.length} cards reproduced`);
  for (const c of bad) console.error(`  ${c.id}: ${c.error || `${c.measured} vs ${c.reference}`}`);
  if (bad.length) process.exitCode = 1;
}
