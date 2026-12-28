/**
 * src/flow/blocks/market.js — Flow Canvas blocks for the 2026 Market-Gap Product Suite:
 *   - pqc_cbom_scan: Scan text/config for RSA/ECC/SHA-1 exposure & NIST PQC replacements
 *   - ml_kem_roundtrip: Run interactive FIPS 203 Module-LWE ML-KEM KeyGen->Encaps->Decaps
 *   - functional_synthesize: High-level functional synthesis returning best Pareto circuit + table
 *   - cloud_hardware_compare: Compare any circuit across 7 local & cloud hardware backends
 */
import { fromObjects } from '../table.js';
import { circ } from './quantum.js';
import { SAMPLE_SCAN_CORPUS, scanCryptoInventory, runMlKemLab } from '../../core/pqc_cbom.js';
import { synthesizeFunctionalModel } from '../../core/functional_synth.js';
import { compareHardwareBackends } from '../../core/cloud_compare.js';

export const MARKET = [
  {
    id: 'pqc_cbom_scan',
    name: 'PQC CBOM scanner',
    group: 'Quantum studies',
    icon: 'lock',
    shape: 'task',
    about: 'Scans configuration or code text for quantum-vulnerable cryptography (RSA/ECDSA/ECDH/SHA-1) and maps NIST FIPS 203/204/205 replacements.',
    in: [],
    out: [{ id: 'out', type: 'table', label: 'CBOM findings' }],
    params: [
      { id: 'text', label: 'Config or code text', type: 'code', default: SAMPLE_SCAN_CORPUS },
    ],
    run: ({ p }) => {
      const audit = scanCryptoInventory([{ path: 'flow-input', content: String(p.text || SAMPLE_SCAN_CORPUS) }]);
      const rows = audit.summary.map((s) => ({
        algorithm: s.algorithm,
        family: s.family,
        count: s.count,
        quantum_risk: s.quantumRisk,
        hndl: s.hndl,
        replacement: s.replacement,
        fips: s.fips,
        readiness_score: audit.readinessScore,
      }));
      return { out: fromObjects(rows) };
    },
  },
  {
    id: 'ml_kem_roundtrip',
    name: 'ML-KEM (FIPS 203) test',
    group: 'Quantum studies',
    icon: 'shield',
    shape: 'task',
    about: 'Runs Module-LWE ML-KEM KeyGen → Encapsulate → Decapsulate over Z_3329[X]/(X^N+1) with optional ciphertext tamper check.',
    in: [],
    out: [{ id: 'out', type: 'table', label: 'KEM session' }],
    params: [
      { id: 'k', label: 'Module rank k (2=512, 3=768, 4=1024)', type: 'number', default: 3 },
      { id: 'n', label: 'Ring degree N (16/32/64/256)', type: 'number', default: 32 },
      { id: 'tamper', label: 'Inject 1-bit tamper (test FO rejection)', type: 'bool', default: false },
    ],
    run: ({ p }) => {
      const r = runMlKemLab({ k: Number(p.k) || 3, n: Number(p.n) || 32, tamperBit: Boolean(p.tamper) });
      return {
        out: fromObjects([{
          profile: r.profile,
          q: r.ringParams.q,
          n: r.ringParams.n,
          k: r.ringParams.k,
          tampered: r.tampered,
          fo_matched: r.foReEncryptionMatched,
          implicit_rejection: r.implicitRejectionTriggered,
          secrets_match: r.secretsMatch,
          bit_errors: r.recoveredBitErrors,
          alice_secret_prefix: r.sharedSecretAlice.slice(0, 16),
          bob_secret_prefix: r.sharedSecretBob.slice(0, 16),
        }]),
      };
    },
  },
  {
    id: 'functional_synthesize',
    name: 'Functional synthesizer',
    group: 'Circuits',
    icon: 'wand',
    shape: 'task',
    about: 'Synthesizes Pareto-optimal quantum circuits from high-level intent (mcx, adder, state_prep, grover_oracle, trotter_ising, qaoa_graph, qft_approx).',
    in: [],
    out: [
      { id: 'circuit', type: 'circuit', label: 'Best circuit' },
      { id: 'out', type: 'table', label: 'Pareto frontier' },
    ],
    params: [
      { id: 'model', label: 'Functional model', type: 'select', options: ['mcx', 'adder', 'state_prep', 'grover_oracle', 'trotter_ising', 'qaoa_graph', 'qft_approx'], default: 'mcx' },
      { id: 'size', label: 'Size (bits / controls / qubits)', type: 'number', default: 4 },
      { id: 'maxQubits', label: 'Max qubits', type: 'number', default: 12 },
    ],
    run: ({ p }) => {
      const res = synthesizeFunctionalModel({ model: p.model || 'mcx', size: Number(p.size) || 4, maxQubits: Number(p.maxQubits) || 12 });
      const best = res.candidates.find((c) => c.isPareto && c.fitsConstraints) || res.candidates[0];
      const rows = res.candidates.map((c) => ({
        strategy: c.strategy,
        qubits: c.metrics.qubits,
        ancillas: c.ancillas,
        depth: c.metrics.depth,
        cx: c.metrics.cxCount,
        t_equiv: c.metrics.tCount,
        est_fidelity: c.metrics.estFidelity,
        pareto: c.isPareto,
        fits: c.fitsConstraints,
      }));
      return {
        circuit: circ(best.circuit),
        out: fromObjects(rows),
      };
    },
  },
  {
    id: 'cloud_hardware_compare',
    name: 'Cloud cost comparator',
    group: 'Quantum studies',
    icon: 'cloud',
    shape: 'task',
    about: 'Estimates routing SWAP overhead, fidelity, queue time, and USD cost across 7 local and multi-cloud hardware profiles.',
    in: [{ id: 'circuit', type: 'circuit', label: 'Circuit' }],
    out: [{ id: 'out', type: 'table', label: 'Backend comparison' }],
    params: [
      { id: 'shots', label: 'Shots per task', type: 'number', default: 2048 },
      { id: 'tasks', label: 'Number of tasks', type: 'number', default: 1 },
    ],
    run: ({ in: i, p }) => {
      const c = i.circuit?.gate_model ? i.circuit.circuit : i.circuit;
      const comp = compareHardwareBackends(c, { shots: Number(p.shots) || 2048, tasks: Number(p.tasks) || 1 });
      const rows = comp.rows.map((r) => ({
        provider: r.provider,
        device: r.device,
        modality: r.modality,
        fits: r.fits,
        routed_cx: r.routedCx,
        extra_swaps: r.extraSwaps,
        est_fidelity: r.estFidelity,
        cost_usd: r.costUsd,
        wait_min: r.totalWaitMin,
        truth_label: r.truthLabel,
      }));
      return { out: fromObjects(rows) };
    },
  },
];
