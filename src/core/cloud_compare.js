/**
 * src/core/cloud_compare.js — Vendor-Neutral Multi-Cloud Hardware Cost, Fidelity,
 * Routing Overhead & Queue Latency Comparator + Shareable HTML/Markdown Lab Report Generator.
 *
 * Every external hardware figure is explicitly labeled `estimate` / `illustrative`
 * so users get honest classical-vs-QPU decision guidance without vendor lock-in.
 *
 * Isomorphic (browser + Node), zero dependencies.
 */
import { analyzeCircuitMetrics } from './functional_synth.js';

export const HARDWARE_PROFILES = [
  {
    id: 'local-sv',
    provider: 'Sansqrit Local',
    device: 'Exact Dense Statevector',
    modality: 'Classical Exact (CPU)',
    maxQubits: 26,
    topology: 'all-to-all',
    swapMultiplier: 1.0,
    p1: 0,
    p2: 0,
    pReadout: 0,
    gateTimeUs: 0.05,
    queueMin: 0,
    perTaskUsd: 0,
    perShotUsd: 0,
    truthLabel: 'exact',
    note: 'Exact up to 26 qubits locally at $0 cost.',
  },
  {
    id: 'local-mps',
    provider: 'Sansqrit Local',
    device: 'Stabilizer / MPS Simulator',
    modality: 'Classical Structured (CPU)',
    maxQubits: 100,
    topology: 'all-to-all',
    swapMultiplier: 1.0,
    p1: 0,
    p2: 0,
    pReadout: 0,
    gateTimeUs: 0.2,
    queueMin: 0,
    perTaskUsd: 0,
    perShotUsd: 0,
    truthLabel: 'approximate',
    note: 'Exact for Clifford circuits; low-entanglement approximate for general circuits.',
  },
  {
    id: 'ibm-heron',
    provider: 'IBM Quantum (Illustrative)',
    device: 'Heavy-Hex Superconducting (Heron/Nighthawk-class)',
    modality: 'Superconducting Transmon',
    maxQubits: 156,
    topology: 'heavy-hex',
    swapMultiplier: 1.85,
    p1: 0.0003,
    p2: 0.0025,
    pReadout: 0.012,
    gateTimeUs: 0.068,
    queueMin: 6,
    perTaskUsd: 0.0,
    perShotUsd: 0.00045,
    truthLabel: 'estimate',
    note: 'Fast nanosecond gates; planar heavy-hex routing adds SWAPs for non-local circuits.',
  },
  {
    id: 'quantinuum-h',
    provider: 'Quantinuum / Azure (Illustrative)',
    device: 'Trapped-Ion QCCD (H-Series-class)',
    modality: 'Trapped-Ion',
    maxQubits: 56,
    topology: 'all-to-all',
    swapMultiplier: 1.0,
    p1: 0.00004,
    p2: 0.001,
    pReadout: 0.003,
    gateTimeUs: 500,
    queueMin: 18,
    perTaskUsd: 5.0,
    perShotUsd: 0.0075,
    truthLabel: 'estimate',
    note: 'Highest 2Q fidelity + all-to-all connectivity + mid-circuit measurement; premium pricing.',
  },
  {
    id: 'ionq-forte',
    provider: 'IonQ / Braket & Azure (Illustrative)',
    device: 'Trapped-Ion Chain (Forte-class)',
    modality: 'Trapped-Ion',
    maxQubits: 36,
    topology: 'all-to-all',
    swapMultiplier: 1.0,
    p1: 0.0003,
    p2: 0.004,
    pReadout: 0.005,
    gateTimeUs: 250,
    queueMin: 12,
    perTaskUsd: 0.30,
    perShotUsd: 0.01,
    truthLabel: 'estimate',
    note: 'All-to-all trapped-ion chain; zero routing SWAP penalty on dense circuits.',
  },
  {
    id: 'quera-atom',
    provider: 'QuEra / AWS Braket (Illustrative)',
    device: 'Neutral-Atom Array (Reconfigurable)',
    modality: 'Neutral-Atom',
    maxQubits: 256,
    topology: 'reconfigurable',
    swapMultiplier: 1.15,
    p1: 0.0005,
    p2: 0.005,
    pReadout: 0.01,
    gateTimeUs: 25,
    queueMin: 15,
    perTaskUsd: 0.30,
    perShotUsd: 0.01,
    truthLabel: 'estimate',
    note: 'Scalable 256-qubit neutral-atom geometry with low shuttling overhead.',
  },
  {
    id: 'rigetti-ankaa',
    provider: 'Rigetti / AWS Braket (Illustrative)',
    device: 'Square-Grid Superconducting (Ankaa-class)',
    modality: 'Superconducting Transmon',
    maxQubits: 84,
    topology: 'grid',
    swapMultiplier: 1.65,
    p1: 0.001,
    p2: 0.008,
    pReadout: 0.025,
    gateTimeUs: 0.072,
    queueMin: 4,
    perTaskUsd: 0.30,
    perShotUsd: 0.0009,
    truthLabel: 'estimate',
    note: 'Low-cost pay-as-you-go superconducting access with short queues.',
  },
];

/**
 * Evaluate a circuit across all 7 backends and return cost, routed CX count,
 * predicted fidelity, runtime, feasibility, and honest recommendation verdict.
 */
export function compareHardwareBackends(circuit, { shots = 1024, tasks = 1 } = {}) {
  const m = analyzeCircuitMetrics(circuit);
  const sh = Math.max(1, Number(shots) || 1024);
  const tk = Math.max(1, Number(tasks) || 1);

  const rows = HARDWARE_PROFILES.map((p) => {
    const fits = m.qubits <= p.maxQubits;
    const routedCx = Math.round(m.cxCount * p.swapMultiplier);
    const extraSwaps = Math.max(0, Math.round((routedCx - m.cxCount) / 3));
    const routedDepth = Math.round(m.depth * (1 + (p.swapMultiplier - 1) * 0.6));
    const estFidelity = !fits ? 0
      : p.p2 === 0 && p.p1 === 0 ? 1.0
      : Math.max(0.001, Math.min(1,
          Math.pow(1 - p.p1, m.singleCount)
          * Math.pow(1 - p.p2, routedCx)
          * Math.pow(1 - p.pReadout, m.qubits)));
    const costUsd = Number((tk * (p.perTaskUsd + p.perShotUsd * sh)).toFixed(2));
    const execMs = Number(((routedDepth * p.gateTimeUs * sh * tk) / 1000).toFixed(2));
    const totalWaitMin = Number((p.queueMin + execMs / 60000).toFixed(2));

    return {
      id: p.id,
      provider: p.provider,
      device: p.device,
      modality: p.modality,
      topology: p.topology,
      fits,
      maxQubits: p.maxQubits,
      routedCx,
      extraSwaps,
      routedDepth,
      estFidelity: Number(estFidelity.toFixed(4)),
      costUsd,
      execMs,
      totalWaitMin,
      truthLabel: p.truthLabel,
      note: fits ? p.note : `Circuit needs ${m.qubits} qubits; device caps at ${p.maxQubits}.`,
    };
  });

  const feasibleQpus = rows.filter((r) => r.fits && r.costUsd > 0);
  const bestFidelityQpu = [...feasibleQpus].sort((a, b) => b.estFidelity - a.estFidelity)[0] || null;
  const cheapestQpu = [...feasibleQpus].sort((a, b) => a.costUsd - b.costUsd)[0] || null;

  const verdict = m.qubits <= 26
    ? `Recommendation: Run on Sansqrit Local Exact Statevector first ($0.00, 100% exact fidelity). For hardware benchmarking, ${bestFidelityQpu ? `${bestFidelityQpu.device} gives highest estimated fidelity (${(bestFidelityQpu.estFidelity * 100).toFixed(1)}% at $${bestFidelityQpu.costUsd})` : 'no QPU fits'} and ${cheapestQpu ? `${cheapestQpu.device} is lowest cost ($${cheapestQpu.costUsd})` : 'n/a'}.`
    : `Circuit exceeds local 26-qubit exact dense limit. Consider Local Stabilizer/MPS if structured, or ${bestFidelityQpu ? `${bestFidelityQpu.device} (est. fidelity ${(bestFidelityQpu.estFidelity * 100).toFixed(1)}%, $${bestFidelityQpu.costUsd})` : 'fault-tolerant resource estimation'}.`;

  return {
    generatedAt: new Date().toISOString(),
    shots: sh,
    tasks: tk,
    circuitMetrics: m,
    rows,
    bestFidelityQpu: bestFidelityQpu?.id || null,
    cheapestQpu: cheapestQpu?.id || null,
    verdict,
    disclaimer: 'All external QPU prices, queue times, and fidelities are illustrative planning estimates — verify live provider tariffs before submitting paid jobs.',
  };
}

/** Generate a deterministic lightweight fingerprint for reproducible reports (works in browser & Node). */
export function reportFingerprint(text) {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** Build a clean standalone HTML Lab Report ready to archive or print to PDF. */
export function buildComparisonHtmlReport(title, comparison, qasm2 = '') {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const payload = JSON.stringify({ title, comparison, qasm2 });
  const digest = reportFingerprint(payload);
  const trs = comparison.rows.map((r) => `<tr>
    <td><b>${esc(r.provider)}</b><br><small>${esc(r.device)}</small></td>
    <td>${esc(r.modality)} (${esc(r.topology)})</td>
    <td>${r.fits ? 'Yes' : 'No'}</td>
    <td>${r.routedCx} (+${r.extraSwaps} SWAPs)</td>
    <td>${(r.estFidelity * 100).toFixed(2)}%</td>
    <td>$${r.costUsd.toFixed(2)}</td>
    <td>${r.totalWaitMin} min</td>
    <td><code>${esc(r.truthLabel)}</code></td>
  </tr>`).join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)} — Sansqrit Visual Hardware Report</title>
<style>
  body{font:14px/1.55 system-ui,sans-serif;max-width:980px;margin:28px auto;padding:0 16px;color:#0f172a}
  h1{margin:0 0 6px} .meta{color:#475569;font-size:12px;margin-bottom:16px}
  .box{background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:12px 14px;margin:14px 0}
  table{width:100%;border-collapse:collapse;margin:14px 0;font-size:13px}
  th,td{border:1px solid #cbd5e1;padding:7px 9px;text-align:left;vertical-align:top}
  th{background:#f1f5f9} pre{background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;font-size:12px}
</style></head><body>
<h1>${esc(title)} — Multi-Cloud Hardware Comparison Report</h1>
<div class="meta">Generated ${esc(comparison.generatedAt)} · Sansqrit Visual 4.0.0 · Digest <code>${digest}</code> · ${comparison.shots} shots × ${comparison.tasks} task(s)</div>
<div class="box"><b>Circuit Profile:</b> ${comparison.circuitMetrics.qubits} qubits · Depth ${comparison.circuitMetrics.depth} · ${comparison.circuitMetrics.gateCount} gates · ${comparison.circuitMetrics.cxCount} CX · ${comparison.circuitMetrics.tCount} T-equiv</div>
<div class="box"><b>Verdict:</b> ${esc(comparison.verdict)}<br><small>${esc(comparison.disclaimer)}</small></div>
<table><thead><tr><th>Backend</th><th>Modality</th><th>Fits</th><th>Routed CX</th><th>Est. Fidelity</th><th>Est. Cost</th><th>Wait + Run</th><th>Truth Label</th></tr></thead><tbody>${trs}</tbody></table>
${qasm2 ? `<h2>OpenQASM 2.0 Circuit</h2><pre>${esc(qasm2)}</pre>` : ''}
</body></html>`;
}
