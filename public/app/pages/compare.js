/**
 * public/app/pages/compare.js — Vendor-Neutral Multi-Cloud Hardware Cost, Fidelity,
 * Routing SWAP Overhead & Queue Comparator + Shareable HTML/Markdown Lab Report Exporter.
 */
import { h, btn, field, select, table, mount, alertBox, toast, tag, download, css } from '../ui.js';
import { page, grid } from '../pickers.js';
import { circuitPreview } from '../circuit_canvas.js';
import { compareHardwareBackends, buildComparisonHtmlReport } from '/core/cloud_compare.js';
import { circuitToQasm2 } from '/core/functional_synth.js';

css('cmp', `
.cmp-svg{width:100%;max-width:680px;height:auto;border:1px solid var(--border);border-radius:10px;background:var(--bg)}
.cmp-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:10px 0}
.cmp-kpi{border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:var(--bg)}
.cmp-val{font-size:20px;font-weight:700}
`);

const PRESETS = {
  bell: { name: 'Bell Entanglement Pair (2q)', circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] } },
  ghz5: { name: '5-Qubit GHZ Witness (5q)', circuit: { qubits: 5, clbits: 5, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cx', qubits: [3, 4] }, ...[0, 1, 2, 3, 4].map((q) => ({ gate: 'measure', qubits: [q], clbits: [q] }))] } },
  qft4: { name: '4-Qubit Quantum Fourier Transform', circuit: { qubits: 4, clbits: 4, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cp', qubits: [1, 0], params: [1.5708] }, { gate: 'cp', qubits: [2, 0], params: [0.7854] }, { gate: 'cp', qubits: [3, 0], params: [0.3927] }, { gate: 'h', qubits: [1] }, { gate: 'cp', qubits: [2, 1], params: [1.5708] }, { gate: 'cp', qubits: [3, 1], params: [0.7854] }, { gate: 'h', qubits: [2] }, { gate: 'cp', qubits: [3, 2], params: [1.5708] }, { gate: 'h', qubits: [3] }, { gate: 'swap', qubits: [0, 3] }, { gate: 'swap', qubits: [1, 2] }, ...[0, 1, 2, 3].map((q) => ({ gate: 'measure', qubits: [q], clbits: [q] }))] } },
  qaoa6: { name: '6-Qubit QAOA MaxCut (p=2)', circuit: { qubits: 6, clbits: 6, ops: [...[0, 1, 2, 3, 4, 5].map((q) => ({ gate: 'h', qubits: [q] })), ...[0, 1].flatMap(() => [...[[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [0, 3]].flatMap(([u, v]) => [{ gate: 'cx', qubits: [u, v] }, { gate: 'rz', qubits: [v], params: [0.6] }, { gate: 'cx', qubits: [u, v] }]), ...[0, 1, 2, 3, 4, 5].map((q) => ({ gate: 'rx', qubits: [q], params: [0.7] }))]), ...[0, 1, 2, 3, 4, 5].map((q) => ({ gate: 'measure', qubits: [q], clbits: [q] }))] } },
  wide30: { name: '30-Qubit Linear Entangler (Exceeds Exact Local)', circuit: { qubits: 30, clbits: 30, ops: [{ gate: 'h', qubits: [0] }, ...Array.from({ length: 29 }, (_, i) => ({ gate: 'cx', qubits: [i, i + 1] })), ...Array.from({ length: 30 }, (_, i) => ({ gate: 'measure', qubits: [i], clbits: [i] }))] } },
};

const SHORT_LABELS = {
  'local-sv': 'Local Exact',
  'local-mps': 'Local MPS/Stab',
  'ibm-heron': 'IBM Heavy-Hex',
  'quantinuum-h': 'Quantinuum H-Series',
  'ionq-forte': 'IonQ Forte',
  'quera-atom': 'QuEra Neutral-Atom',
  'rigetti-ankaa': 'Rigetti Ankaa',
};

function costFidelitySvg(rows) {
  const W = 680, H = 270, pad = { l: 56, r: 175, t: 34, b: 42 };
  const feasible = rows.filter((r) => r.fits);
  const maxCost = Math.max(5, ...feasible.map((r) => r.costUsd)) * 1.08;
  const sx = (c) => pad.l + (c / maxCost) * (W - pad.l - pad.r);
  const sy = (f) => H - pad.b - f * (H - pad.t - pad.b);

  // De-overlap labels vertically within nearby x bands so no two labels collide
  const placed = [];
  const items = feasible.map((r) => ({ r, cx: sx(r.costUsd), cy: sy(r.estFidelity) })).sort((a, b) => a.cy - b.cy);
  const pts = items.map(({ r, cx, cy }) => {
    const col = r.costUsd === 0 ? '#16a34a' : r.modality.includes('Ion') ? '#7c3aed' : r.modality.includes('Neutral') ? '#0891b2' : '#2563eb';
    const label = `${SHORT_LABELS[r.id] || r.device.slice(0, 18)} ($${r.costUsd.toFixed(2)})`;
    let ly = cy + 4;
    for (let tries = 0; tries < 8; tries++) {
      const clash = placed.some((p) => Math.abs(p.x - cx) < 135 && Math.abs(p.y - ly) < 14);
      if (!clash) break;
      ly += 14;
    }
    ly = Math.max(pad.t + 10, Math.min(H - pad.b - 4, ly));
    placed.push({ x: cx, y: ly });
    const lx = cx + 10;
    const leader = Math.abs(ly - (cy + 4)) > 4
      ? `<line x1="${(cx + 6).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(lx - 2).toFixed(1)}" y2="${(ly - 3).toFixed(1)}" stroke="#cbd5e1" stroke-width="1" />`
      : '';
    return `<g>
      ${leader}
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6.5" fill="${col}" stroke="#fff" stroke-width="1.5" />
      <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" font-size="11" font-family="system-ui,sans-serif" fill="#334155">${label}</text>
    </g>`;
  }).join('');

  return `<svg class="cmp-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="#94a3b8" />
    <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}" stroke="#94a3b8" />
    <text x="${pad.l}" y="18" font-size="11" font-weight="600" fill="#16a34a" font-family="system-ui,sans-serif">↑ Top-Left = Highest Fidelity &amp; Lowest Cost</text>
    <text x="${pad.l + (W - pad.l - pad.r) / 2}" y="${H - 10}" text-anchor="middle" font-size="11.5" fill="#475569" font-family="system-ui,sans-serif">Estimated Run Cost (USD — lower is better)</text>
    <text x="16" y="${H / 2}" text-anchor="middle" font-size="11.5" fill="#475569" font-family="system-ui,sans-serif" transform="rotate(-90 16 ${H / 2})">Estimated Fidelity (0–100%)</text>
    ${pts}
  </svg>`;
}

export default {
  async mount(el, ctx) {
    const qasm = await ctx.core('qasm');
    const handoff = ctx.store.get('handoff', null);
    let currentTitle = handoff?.name || PRESETS.qaoa6.name;
    let currentCircuit = handoff?.circuit?.ops ? handoff.circuit : PRESETS.qaoa6.circuit;

    const presetSel = select(Object.entries(PRESETS).map(([k, v]) => [k, v.name]), 'qaoa6');
    const shotsIn = h('input', { class: 'input', type: 'number', min: '100', max: '100000', value: '2048' });
    const tasksIn = h('input', { class: 'input', type: 'number', min: '1', max: '100', value: '1' });
    const qasmTa = h('textarea', { class: 'input mono small', style: 'width:100%;min-height:110px' }, circuitToQasm2(currentCircuit));
    const out = h('div');

    function runCompare() {
      let circ = currentCircuit;
      try {
        if (qasmTa.value.trim()) {
          const parsed = qasm.fromQasm(qasmTa.value);
          circ = typeof parsed.toJSON === 'function' ? parsed.toJSON() : parsed;
          currentCircuit = circ;
        }
      } catch (e) {
        mount(out, alertBox('err', `QASM parse error: ${e.message}`));
        return;
      }

      const comp = compareHardwareBackends(circ, { shots: Number(shotsIn.value) || 2048, tasks: Number(tasksIn.value) || 1 });
      const m = comp.circuitMetrics;

      mount(out,
        alertBox('ok', comp.verdict, h('div', { class: 'small muted', style: 'margin-top:4px' }, comp.disclaimer)),
        h('div', { class: 'cmp-kpis' },
          h('div', { class: 'cmp-kpi' }, h('div', { class: 'small muted' }, 'Qubits'), h('div', { class: 'cmp-val' }, String(m.qubits))),
          h('div', { class: 'cmp-kpi' }, h('div', { class: 'small muted' }, 'Depth'), h('div', { class: 'cmp-val' }, String(m.depth))),
          h('div', { class: 'cmp-kpi' }, h('div', { class: 'small muted' }, 'Logical 2Q (CX)'), h('div', { class: 'cmp-val' }, String(m.cxCount))),
          h('div', { class: 'cmp-kpi' }, h('div', { class: 'small muted' }, 'T-Equivalent Gates'), h('div', { class: 'cmp-val' }, String(m.tCount)))),
        h('div', { class: 'row gap4', style: 'margin:10px 0;flex-wrap:wrap' },
          btn('Export Shareable HTML Lab Report (Print to PDF)', { icon: 'download', kind: 'primary', onClick: () => download('hardware-comparison-report.html', buildComparisonHtmlReport(currentTitle, comp, qasmTa.value), 'text/html') }),
          btn('Download Comparison JSON', { icon: 'download', onClick: () => download('hardware-comparison.json', JSON.stringify(comp, null, 2), 'application/json') }),
          btn('Open Circuit in Composer', { icon: 'circuit', onClick: () => { ctx.store.set('handoff', { circuit: circ, name: currentTitle, params: {}, from: 'compare', at: Date.now() }); ctx.nav('composer', { from: 'compare' }); } }),
          btn('Run on IBM Hardware', { icon: 'cloud', onClick: async () => { const { runOnIbmDialog } = await import('../ibm_client.js'); runOnIbmDialog(ctx, circ, { shots: Number(shotsIn.value) || 2048, name: currentTitle }); } }),
          btn('Configure Multi-Cloud QPU', { icon: 'settings', onClick: () => ctx.nav('settings') })),
        m.qubits <= 10 ? h('div', { style: 'margin:10px 0' }, circuitPreview(circ)) : null,
        h('h3', { style: 'margin:14px 0 6px' }, 'Cost vs. Estimated Fidelity Map'),
        h('div', { html: costFidelitySvg(comp.rows) }),
        h('h3', { style: 'margin:16px 0 6px' }, '7-Backend Vendor-Neutral Comparison Table'),
        table([
          { label: 'Provider & Device', render: (r) => h('div', {}, h('strong', r.provider), h('div', { class: 'small muted' }, r.device)) },
          { label: 'Modality', render: (r) => `${r.modality} (${r.topology})` },
          { label: 'Fits', render: (r) => tag(r.fits ? 'Yes' : `Max ${r.maxQubits}q`, r.fits ? 'green' : 'red') },
          { label: 'Routed CX', render: (r) => `${r.routedCx}${r.extraSwaps ? ` (+${r.extraSwaps} SWAP)` : ''}`, num: true },
          { label: 'Est. Fidelity', render: (r) => r.fits ? `${(r.estFidelity * 100).toFixed(1)}%` : '—', num: true },
          { label: 'Est. Cost', render: (r) => h('strong', `$${r.costUsd.toFixed(2)}`), num: true },
          { label: 'Wait + Run', render: (r) => `${r.totalWaitMin} min`, num: true },
          { label: 'Label', render: (r) => tag(r.truthLabel, r.truthLabel === 'exact' ? 'green' : 'blue') },
        ], comp.rows, { compact: true }));
    }

    presetSel.onchange = () => {
      const p = PRESETS[presetSel.value];
      currentTitle = p.name;
      currentCircuit = p.circuit;
      qasmTa.value = circuitToQasm2(currentCircuit);
      runCompare();
    };

    el.append(...page('Hardware Cost & Fidelity Comparator',
      alertBox('', 'Compare any quantum circuit across local zero-cost simulators and 5 major cloud hardware modalities (Superconducting, Trapped-Ion QCCD, Neutral-Atom) before spending QPU credits — with shareable HTML/PDF lab reports.'),
      grid(field('Circuit Preset (or handoff from Composer/Synthesizer)', presetSel), field('Shots per Task', shotsIn), field('Number of Batches / Tasks', tasksIn)),
      field('OpenQASM 2.0 Circuit (editable)', qasmTa),
      h('div', { class: 'row gap4', style: 'margin:8px 0 12px' }, btn('Run Multi-Cloud Comparison', { icon: 'play', kind: 'primary', onClick: runCompare })),
      out));
    runCompare();
  },
};
