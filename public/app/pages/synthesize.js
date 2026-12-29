/**
 * public/app/pages/synthesize.js — Classiq-inspired High-Level Functional Quantum
 * Circuit Synthesizer & Width-vs-Depth Pareto Frontier Explorer.
 */
import { h, btn, field, select, table, mount, alertBox, toast, tag, download, esc, css } from '../ui.js';
import { page, grid } from '../pickers.js';
import { circuitPreview } from '../circuit_canvas.js';
import { SYNTH_MODELS, synthesizeFunctionalModel } from '/core/functional_synth.js';
import { synthesizeOracleDsl, synthesizeStatePrep } from '/core/synth_dsl.js';

css('synth', `
.sy-grid{display:grid;grid-template-columns:minmax(360px,1.05fr) minmax(0,1fr);gap:14px;align-items:start;margin-top:12px}
.sy-grid>*{min-width:0}
.sy-svg{width:100%;height:auto;border:1px solid var(--border);border-radius:10px;background:var(--bg);display:block}
.sy-circ{overflow-x:auto;max-width:100%;padding-bottom:4px}
@media(max-width:960px){.sy-grid{grid-template-columns:1fr}}
`);

function paretoSvg(candidates, selectedId) {
  const W = 540, H = 260, pad = { l: 54, r: 22, t: 22, b: 42 };
  const xs = candidates.map((c) => c.metrics.qubits);
  const ys = candidates.map((c) => c.metrics.depth);
  const minX = Math.max(0, Math.min(...xs) - 1), maxX = Math.max(...xs) + 1;
  const minY = 0, maxY = Math.max(10, Math.ceil(Math.max(...ys) * 1.15));
  const sx = (x) => pad.l + ((x - minX) / Math.max(1, maxX - minX)) * (W - pad.l - pad.r);
  const sy = (y) => H - pad.b - ((y - minY) / Math.max(1, maxY - minY)) * (H - pad.t - pad.b);

  const paretoPts = candidates.filter((c) => c.isPareto).sort((a, b) => a.metrics.qubits - b.metrics.qubits);
  const poly = paretoPts.length >= 2
    ? `<polyline fill="none" stroke="#16a34a" stroke-width="2" stroke-dasharray="5 3" points="${paretoPts.map((c) => `${sx(c.metrics.qubits).toFixed(1)},${sy(c.metrics.depth).toFixed(1)}`).join(' ')}" />`
    : '';

  const dots = candidates.map((c, idx) => {
    const cx = sx(c.metrics.qubits), cy = sy(c.metrics.depth);
    const active = c.id === selectedId;
    const fill = !c.fitsConstraints ? '#94a3b8' : c.isPareto ? '#16a34a' : '#2563eb';
    return `<g data-pick="${c.id}" style="cursor:pointer">
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${active ? 9 : 6.5}" fill="${fill}" stroke="${active ? '#0f172a' : '#fff'}" stroke-width="${active ? 2.5 : 1.5}" />
      <text x="${(cx + 10).toFixed(1)}" y="${(cy + 4).toFixed(1)}" font-size="11" font-family="system-ui,sans-serif" fill="#334155">#${idx + 1} (${c.metrics.qubits}q, d=${c.metrics.depth})</text>
    </g>`;
  }).join('');

  return `<svg class="sy-svg" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="${W}" height="${H}" fill="transparent" />
    <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="#94a3b8" />
    <line x1="${pad.l}" y1="${pad.t}" x2="${pad.l}" y2="${H - pad.b}" stroke="#94a3b8" />
    <text x="${W / 2}" y="${H - 10}" text-anchor="middle" font-size="11.5" fill="#475569" font-family="system-ui,sans-serif">Circuit Width (Qubits — lower is better)</text>
    <text x="16" y="${H / 2}" text-anchor="middle" font-size="11.5" fill="#475569" font-family="system-ui,sans-serif" transform="rotate(-90 16 ${H / 2})">Circuit Depth (Layers)</text>
    <text x="${W - pad.r}" y="15" text-anchor="end" font-size="10.5" fill="#16a34a" font-family="system-ui,sans-serif">● Green = Pareto-Optimal · Click dot to inspect</text>
    ${poly}${dots}
  </svg>`;
}

export default {
  async mount(el, ctx) {
    const modelSel = select(SYNTH_MODELS.map((m) => [m.id, m.name]), 'mcx');
    const sizeIn = h('input', { class: 'input', type: 'number', min: '2', max: '6', value: '4' });
    const maxQIn = h('input', { class: 'input', type: 'number', min: '2', max: '32', value: '12' });
    const maxDIn = h('input', { class: 'input', type: 'number', min: '5', max: '500', value: '200' });
    const descEl = h('div', { class: 'small muted', style: 'margin:6px 0 10px' }, '');
    const out = h('div');

    let result = null;
    let selectedId = null;

    function handoffTo(route, cand) {
      ctx.store.set('handoff', { circuit: cand.circuit, name: cand.strategy, params: {}, from: 'synthesize', at: Date.now() });
      toast(`Sent "${cand.strategy}" (${cand.metrics.qubits}q, depth ${cand.metrics.depth}) to ${route}.`, 'ok');
      ctx.nav(route, { from: 'synthesize' });
    }

    function renderResult() {
      const mInfo = SYNTH_MODELS.find((x) => x.id === modelSel.value);
      descEl.textContent = mInfo ? mInfo.desc : '';
      const cand = result.candidates.find((c) => c.id === selectedId) || result.candidates[0];
      selectedId = cand.id;

      const svgWrap = h('div', { html: paretoSvg(result.candidates, selectedId) });
      svgWrap.querySelectorAll('[data-pick]').forEach((g) => {
        g.addEventListener('click', () => { selectedId = g.getAttribute('data-pick'); renderResult(); });
      });

      const tbl = table([
        { label: '#', render: (r) => `#${result.candidates.indexOf(r) + 1}` },
        { label: 'Synthesis Strategy', render: (r) => h('strong', r.strategy) },
        { label: 'Qubits', render: (r) => `${r.metrics.qubits}${r.ancillas ? ` (+${r.ancillas} anc)` : ''}`, num: true },
        { label: 'Depth', render: (r) => r.metrics.depth, num: true },
        { label: 'CX', render: (r) => r.metrics.cxCount, num: true },
        { label: 'T-equiv', render: (r) => r.metrics.tCount, num: true },
        { label: 'Est. Fidelity', render: (r) => `${(r.metrics.estFidelity * 100).toFixed(1)}%`, num: true },
        { label: 'Status', render: (r) => h('span', { class: 'row gap4' }, r.isPareto ? tag('Pareto', 'green') : tag('Dominated'), r.fitsConstraints ? null : tag('Over Limit', 'orange')) },
      ], result.candidates, { onRow: (r) => { selectedId = r.id; renderResult(); }, compact: true });

      const detail = h('div', { class: 'card pad', style: 'display:flex;flex-direction:column;gap:10px' },
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:center' },
          h('strong', cand.strategy),
          cand.isPareto ? tag('Pareto-Optimal', 'green') : tag('Dominated'),
          tag(`${cand.metrics.qubits} qubits`, 'blue'),
          tag(`depth ${cand.metrics.depth}`),
          tag(`${cand.metrics.cxCount} CX`),
          tag(`${cand.metrics.tCount} T-eq`)),
        h('div', { class: 'small muted' }, cand.notes),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
          btn('Open in Circuit Composer', { icon: 'circuit', kind: 'primary', sm: true, onClick: () => handoffTo('composer', cand) }),
          btn('Send to Transpiler', { icon: 'transpile', sm: true, onClick: () => handoffTo('transpiler', cand) }),
          btn('Compare Cloud Cost', { icon: 'cloud', sm: true, onClick: () => handoffTo('compare', cand) }),
          btn('Download OpenQASM', { icon: 'download', sm: true, onClick: () => download(`${cand.id}.qasm`, cand.qasm2, 'text/plain') })),
        h('div', { class: 'sy-circ' }, circuitPreview(cand.circuit)),
        h('details', {}, h('summary', { class: 'small muted', style: 'cursor:pointer' }, 'Inspect synthesized OpenQASM 2.0'),
          h('pre', { class: 'mono small', style: 'max-height:220px;overflow:auto;margin-top:6px' }, cand.qasm2)));

      mount(out,
        h('div', { class: 'sy-grid' },
          h('div', {}, h('h3', { style: 'margin:0 0 8px' }, `Width vs. Depth Pareto Frontier (${result.paretoCount} Pareto-optimal)`), svgWrap),
          detail),
        h('h3', { style: 'margin:16px 0 6px' }, 'Synthesized Candidates (Click any row to inspect)'),
        tbl);
    }

    function runSynth() {
      result = synthesizeFunctionalModel({
        model: modelSel.value,
        size: Number(sizeIn.value) || 4,
        maxQubits: Number(maxQIn.value) || 12,
        maxDepth: Number(maxDIn.value) || 200,
      });
      selectedId = result.candidates.find((c) => c.isPareto && c.fitsConstraints)?.id || result.candidates[0].id;
      renderResult();
    }

    modelSel.onchange = runSynth;
    const dslExpr = h('input', { class: 'input mono', value: '(a & b) ^ c', placeholder: 'e.g. (a & b) ^ c  or  x0 + x1 + x2 == 2' });
    const spVec = h('input', { class: 'input mono', value: '0.5, 0.5, -0.5, 0.5', placeholder: 'Power-of-2 amplitudes, e.g. 1, 0, 0, 1' });
    const dslOut = h('div', { style: 'margin-top:10px' });
    const runOracleDsl = () => {
      try {
        const r = synthesizeOracleDsl(dslExpr.value);
        mount(dslOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
            tag(`Oracle (${r.qubits}q)`, 'blue'), tag(`${r.markedCount} marked states`, 'green'), tag(`${r.gateCount} gates`),
            tag(r.verified ? 'Truth-Table Verified (100%)' : 'Mismatch', r.verified ? 'green' : 'red'),
            btn('Open in Composer', { icon: 'circuit', sm: true, kind: 'primary', onClick: () => handoffTo('composer', { strategy: `Oracle(${r.expr})`, metrics: { qubits: r.qubits, depth: r.gateCount }, circuit: r.circuit }) })),
          h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `Variables: ${r.vars.join(', ')} · Marked basis states: ${r.markedBitstrings.join(', ') || '(none)'}`),
          circuitPreview(r.circuit));
      } catch (e) { mount(dslOut, alertBox('err', e.message)); }
    };
    const runStatePrep = () => {
      try {
        const r = synthesizeStatePrep(spVec.value);
        mount(dslOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
            tag(`State Prep (${r.qubits}q)`, 'blue'), tag(`${r.gateCount} gates`),
            tag(`Fidelity: ${(r.fidelity * 100).toFixed(4)}%`, r.fidelity > 0.999 ? 'green' : 'orange'),
            btn('Open in Composer', { icon: 'circuit', sm: true, kind: 'primary', onClick: () => handoffTo('composer', { strategy: `StatePrep(${r.qubits}q)`, metrics: { qubits: r.qubits, depth: r.gateCount }, circuit: r.circuit }) })),
          circuitPreview(r.circuit));
      } catch (e) { mount(dslOut, alertBox('err', e.message)); }
    };

    el.append(...page('Functional Circuit Synthesizer',
      alertBox('', 'Declare high-level quantum intent and hardware constraints instead of hand-wiring gates. Compare ancilla-width, gate-depth, CX, and Clifford+T trade-offs along the Pareto frontier, or synthesize custom Boolean/arithmetic oracles and arbitrary state-preparation circuits.'),
      grid(field('Functional Model', modelSel), field('Problem Size (controls / bits / qubits)', sizeIn), field('Max Qubits Constraint', maxQIn), field('Max Depth Constraint', maxDIn)),
      descEl,
      h('div', { class: 'row gap4', style: 'margin-bottom:8px' }, btn('Synthesize & Explore Pareto Frontier', { icon: 'wand', kind: 'primary', onClick: runSynth })),
      out,
      h('div', { class: 'card pad', style: 'margin-top:16px' },
        h('h3', { style: 'margin:0 0 8px' }, 'Custom Functional DSL: Phase Oracle & Arbitrary State Preparation'),
        grid(field('Boolean / Arithmetic Oracle Expression (1–5 vars)', dslExpr, 'Operators: & | ^ ! == != < > + - and popcount'), field('Target State Amplitudes (2, 4, 8, or 16 values)', spVec, 'Auto-normalized exact Mottonen RY/RZ tree')),
        h('div', { class: 'row gap4', style: 'margin-top:8px;flex-wrap:wrap' },
          btn('Synthesize Phase Oracle', { icon: 'wand', kind: 'primary', onClick: runOracleDsl }),
          btn('Synthesize State-Prep Circuit', { icon: 'play', onClick: runStatePrep })),
        dslOut)));
    runSynth();
  },
};
