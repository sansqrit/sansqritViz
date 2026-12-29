/** Error Correction lab: code catalogue, syndrome explorer, memory experiments, threshold scans and Stim exchange. */
import { h, icon, btn, tag, field, select, tabs, table, mount, alertBox, maturity, toast, download, copyText, css, fmtNum, fmtInt, fmtMs, spinner, empty } from '../ui.js';
import { lineChart } from '../charts.js';
import * as Q from '/core/qec.js';
import * as PF from '/core/pauli_frame.js';
import { QLDPC_CODES, buildBivariateBicycle, runQldpcBenchmark, buildSpacetimeDem } from '/core/qec_advanced.js';

const PAGE_CSS = `
.qec-lattice { max-width:100%; height:auto; user-select:none }
.qec-lattice .qec-q { cursor:pointer }
.qec-lattice .qec-q:focus { outline:none }
.qec-lattice .qec-q:focus circle { stroke:var(--primary); stroke-width:3 }
.qec-lattice text { font-family:var(--mono); font-size:10px; fill:var(--text); pointer-events:none }
.qec-legend { display:flex; flex-wrap:wrap; gap:12px; font-size:12px; color:var(--text2) }
.qec-legend i { display:inline-block; width:10px; height:10px; border-radius:2px; margin-right:4px; vertical-align:-1px }
.qec-form { display:grid; grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); gap:10px 14px; align-items:end }
.qec-pauli { font-family:var(--mono); word-break:break-all }
.qec-bar { height:8px; border-radius:4px; background:var(--bg3); overflow:hidden }
.qec-bar > div { height:100%; background:var(--primary); transition:width .15s }
.qec-text { width:100%; min-height:260px; font-family:var(--mono); font-size:12px; resize:vertical; white-space:pre }
`;
const COLOR = { X: 'var(--series2)', Z: 'var(--primary)', XZ: 'var(--warning)' };
const ERR_COLOR = { X: 'var(--danger)', Y: 'var(--warning)', Z: 'var(--success)' };
const CODE_OPTIONS = Object.values(Q.CODES).map(c => [c.id, c.name]);
const LIMITS = [
  'Matching decoders (MWPM, union-find) treat X and Z errors independently: correlations created by Y errors are ignored.',
  'MWPM is exact minimum-weight matching on weights quantised to 2⁻²⁰ of the longest path; it is limited to 3000 detectors and 400 defects per shot.',
  'Union-find is an approximate decoder: nearly linear time, slightly less accurate than MWPM.',
  'The lookup decoder is exact minimum weight but only for codes with at most 30 qubits and 30 checks, under code-capacity noise.',
  'Multi-round (phenomenological and circuit-level) experiments exist for the repetition and rotated surface codes only.',
  'All numbers are Monte Carlo estimates from a Pauli-frame simulation on this computer, not hardware results.',
];

const num = (value, attrs = {}) => h('input', { class: 'input', type: 'number', value, ...attrs });
const allowedDistance = (id, d) => { try { Q.getCode(id, d); return true; } catch { return false; } };
function distanceOptions(id) {
  if (!Q.CODES[id].parametric) return [[3, '3 (fixed)']];
  const out = [];
  for (let d = 2; d <= 11; d++) if (allowedDistance(id, d)) out.push([d, String(d)]);
  return out;
}

/** SVG drawing of a code. opts: { errors:{q:'X'|'Y'|'Z'}, fired:Set, correction:{q:pauli}, highlight:Set(qubits), onQubit(q) } */
function lattice(info, opts = {}) {
  const b = info.bounds, spanX = (b.maxX - b.minX) || 1, spanY = (b.maxY - b.minY) || 1;
  const cell = Math.max(14, Math.min(44, 460 / Math.max(spanX, spanY)));
  const pad = 26, W = spanX * cell + 2 * pad, H = spanY * cell + 2 * pad;
  const X = (x) => pad + (x - b.minX) * cell, Y = (y) => pad + (y - b.minY) * cell;
  const r = Math.max(6, Math.min(12, cell * 0.3));
  const svg = h('svg', { class: 'qec-lattice', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${info.name} layout` });
  const fired = opts.fired || new Set();
  for (const p of info.plaquettes) {
    const qs = p.qubits.map(q => info.dataQubits[q]);
    const far = qs.some(q => Math.hypot(q.x - p.x, q.y - p.y) > 2.6);
    const on = fired.has(p.index);
    const common = { fill: COLOR[p.type], 'fill-opacity': on ? 0.85 : 0.22, stroke: on ? 'var(--danger)' : COLOR[p.type], 'stroke-width': on ? 2.5 : 1,
      'data-tip': `${p.type === 'XZ' ? 'Mixed' : p.type} check ${p.index}: ${p.qubits.map(q => p.pauli[q] + q).join(' ')}${on ? ' (fired)' : ''}` };
    if (far || qs.length < 2) svg.appendChild(h('rect', { ...common, x: X(p.x) - 7, y: Y(p.y) - 7, width: 14, height: 14, transform: `rotate(45 ${X(p.x)} ${Y(p.y)})` }));
    else if (qs.length === 2 && Math.abs((qs[0].x - p.x) * (qs[1].y - p.y) - (qs[1].x - p.x) * (qs[0].y - p.y)) < 1e-6) {
      svg.appendChild(h('line', { x1: X(qs[0].x), y1: Y(qs[0].y), x2: X(qs[1].x), y2: Y(qs[1].y), stroke: on ? 'var(--danger)' : COLOR[p.type], 'stroke-width': on ? 7 : 5, 'stroke-opacity': on ? 0.9 : 0.4, 'stroke-linecap': 'round', 'data-tip': common['data-tip'] }));
    } else {
      const pts = qs.length === 2 ? [qs[0], { x: p.x, y: p.y }, qs[1]] : qs.slice().sort((a, c) => Math.atan2(a.y - p.y, a.x - p.x) - Math.atan2(c.y - p.y, c.x - p.x));
      svg.appendChild(h('polygon', { ...common, points: pts.map(q => `${X(q.x)},${Y(q.y)}`).join(' ') }));
    }
  }
  for (const q of info.dataQubits) {
    const err = opts.errors && opts.errors[q.index], fix = opts.correction && opts.correction[q.index];
    const hl = opts.highlight && opts.highlight.has(q.index);
    const tip = `Data qubit ${q.index}${err ? `, injected ${err} error` : ''}${fix ? `, decoder applies ${fix}` : ''}${opts.onQubit ? '. Click to cycle I → X → Y → Z.' : ''}`;
    const g = h('g', { class: opts.onQubit ? 'qec-q' : '', 'data-tip': tip, tabindex: opts.onQubit ? 0 : null, role: opts.onQubit ? 'button' : null, 'aria-label': tip,
      onclick: opts.onQubit ? () => opts.onQubit(q.index) : null, onkeydown: opts.onQubit ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); opts.onQubit(q.index); } } : null });
    if (fix) g.appendChild(h('circle', { cx: X(q.x), cy: Y(q.y), r: r + 4, fill: 'none', stroke: 'var(--text)', 'stroke-width': 1.5, 'stroke-dasharray': '3 2' }));
    g.appendChild(h('circle', { cx: X(q.x), cy: Y(q.y), r, fill: err ? ERR_COLOR[err] : 'var(--bg)', stroke: hl ? 'var(--purple, var(--warning))' : 'var(--text2)', 'stroke-width': hl ? 3.5 : 1.3 }));
    if (r >= 8) g.appendChild(h('text', { x: X(q.x), y: Y(q.y) + 3.5, 'text-anchor': 'middle' }, err || String(q.index)));
    svg.appendChild(g);
  }
  return svg;
}
const legend = (...items) => h('div', { class: 'qec-legend' }, items.map(([color, label]) => h('span', h('i', { style: `background:${color}` }), label)));

export default {
  async mount(el, ctx, params) {
    css('qec', PAGE_CSS);
    const saved = ctx.store.get('qec.state', {});
    const S = {
      tab: params.path ? 'stim' : (params.tab || saved.tab || 'codes'),
      code: 'surface', distance: 3, logical: 'none', errors: {}, explorerDecoder: 'auto',
      exp: { code: 'surface', distance: 3, rounds: 3, mode: 'circuit', p: 0.002, shots: 20000, seed: 1, decoder: 'mwpm' },
      scan: { code: 'surface', distances: '3, 5, 7', mode: 'code-capacity', pMin: 0.04, pMax: 0.16, points: 6, shots: 4000, seed: 1, decoder: 'union-find' },
      ...saved, busy: false,
    };
    if (!Q.CODES[S.code] || !allowedDistance(S.code, S.distance)) { S.code = 'surface'; S.distance = 3; S.errors = {}; }
    let disposed = false, stimText = '', stimNote = null, lastScan = null, lastExp = null;
    const persist = () => ctx.store.set('qec.state', { tab: S.tab, code: S.code, distance: S.distance, exp: S.exp, scan: S.scan, explorerDecoder: S.explorerDecoder });
    const body = h('div', { class: 'page-scroll' });
    const bar = tabs([['codes', 'Codes'], ['explorer', 'Syndrome explorer'], ['memory', 'Memory experiment'], ['scan', 'Threshold scan'], ['stim', 'Stim'], ['qldpc', 'qLDPC · BP+OSD · Spacetime DEM']], S.tab, (t) => { S.tab = t; persist(); render(); });
    el.append(h('div', { class: 'page-head' }, h('h1', 'Error Correction'), maturity('simulated'),
      h('div', { class: 'row',style: 'margin-left:auto' }, btn('Limits', { icon: 'info', onClick: () => ctx.ui.modal({ title: 'What these results are, and are not', body: h('ul', { class: 'small' }, LIMITS.map(t => h('li', t))), actions: [{ label: 'Close' }] }) }))), bar, body);

    const codePicker = (onChange) => {
      const dSel = h('span');
      const drawD = () => mount(dSel, select(distanceOptions(S.code), S.distance, (v) => { S.distance = +v; S.errors = {}; S.logical = 'none'; persist(); onChange(); }));
      drawD();
      return h('div', { class: 'row', style: 'gap:14px;flex-wrap:wrap;align-items:end' },
        field('Code', select(CODE_OPTIONS, S.code, (v) => { S.code = v; S.distance = allowedDistance(v, S.distance) ? S.distance : Q.CODES[v].defaultDistance; S.errors = {}; S.logical = 'none'; persist(); onChange(); })),
        field('Distance', dSel, Q.CODES[S.code].rule));
    };

    // ── tab 1: codes ───────────────────────────────────────────────────────────
    function renderCodes() {
      const info = Q.codeInfo(S.code, S.distance);
      let verify = null, verifyError = null;
      try { verify = Q.verifyCode(Q.getCode(S.code, S.distance), { budget: 3e6 }); } catch (e) { verifyError = e.message; }
      const logicals = [['none', 'None'], ...info.logicals.x.map((_, i) => [`x${i}`, `Logical X${info.k > 1 ? i : ''}`]), ...info.logicals.z.map((_, i) => [`z${i}`, `Logical Z${info.k > 1 ? i : ''}`])];
      const sel = S.logical !== 'none' ? info.logicals[S.logical[0]][+S.logical.slice(1)] : null;
      const check = (okv, label) => h('div', { class: 'row gap4 small' }, h('span', { class: okv === null ? 'muted' : okv ? 'status-ok' : 'status-err' }, icon(okv === null ? 'help' : okv ? 'check' : 'x', 14)), label);
      mount(body, h('div', { style: 'max-width:1180px;margin:0 auto' },
        codePicker(render),
        h('div', { class: 'grid c2', style: 'margin-top:16px;align-items:start' },
          h('div', { class: 'card pad' },
            h('div', { class: 'row', style: 'margin-bottom:10px;flex-wrap:wrap;gap:10px' }, h('strong', info.name), tag(info.parameters, 'blue'), info.css ? tag('CSS', 'green') : tag('not CSS', 'orange'),
              h('span', { class: 'right' }, field('Highlight', select(logicals, S.logical, (v) => { S.logical = v; render(); })))),
            h('div', { style: 'overflow:auto' }, lattice(info, { highlight: sel ? new Set(sel.qubits) : null })),
            legend([COLOR.X, 'X check'], [COLOR.Z, 'Z check'], [COLOR.XZ, 'Mixed check'], ['var(--bg)', 'Data qubit']),
            sel && h('div', { class: 'small', style: 'margin-top:8px' }, 'Highlighted operator: ', h('span', { class: 'qec-pauli' }, sel.pauli), ` (weight ${sel.qubits.length}; character i acts on qubit i)`)),
          h('div', { class: 'col', style: 'gap:16px' },
            h('div', { class: 'card pad' }, h('div', { class: 'section-title', style: 'margin-top:0' }, 'Parameters'),
              h('div', { class: 'kv' }, ...[['Data qubits n', info.n], ['Logical qubits k', info.k], ['Checks listed', info.plaquettes.length], ['Distance against X errors', info.dX], ['Distance against Z errors', info.dZ]].flatMap(([k, v]) => [h('span', { class: 'muted' }, k), h('span', String(v))])),
              h('div', { class: 'small muted', style: 'margin-top:8px' }, info.description)),
            h('div', { class: 'card pad' }, h('div', { class: 'row', style: 'margin-bottom:8px' }, h('span', { class: 'section-title', style: 'margin:0' }, 'Verification from first principles'), h('span', { class: 'right' }, maturity('exact'))),
              verifyError ? alertBox('err', verifyError) : [
                check(verify.checks.stabilizersCommute, 'All checks commute with each other'),
                check(verify.checks.rankMatches, `Check rank ${verify.rank} equals n − k`),
                check(verify.checks.logicalsCommuteWithStabilizers, 'Logical operators commute with every check'),
                check(verify.checks.logicalsPairCorrectly, 'Each logical X anticommutes with its own logical Z only'),
                check(verify.checks.distanceMatches, verify.distance.bruteForce ? `Distance by exhaustive search: dX = ${verify.distance.dX}, dZ = ${verify.distance.dZ}` : 'Distance not verified: the exhaustive search is too large for this size'),
                verify.problems.map(p => alertBox('err', p)), verify.notes.map(n => h('div', { class: 'small muted', style: 'margin-top:6px' }, n))]),
            h('div', { class: 'card' }, h('div', { class: 'card-head' }, 'Checks'),
              h('div', { style: 'max-height:260px;overflow:auto' }, table([{ label: '#', key: 'index', num: true, width: '40px' }, { label: 'Type', render: (p) => tag(p.type, p.type === 'X' ? 'orange' : p.type === 'Z' ? 'blue' : 'purple') }, { label: 'Acts on', mono: true, render: (p) => p.qubits.map(q => p.pauli[q] + q).join(' ') }], info.plaquettes, { compact: true })))))));
    }

    // ── tab 2: syndrome explorer ───────────────────────────────────────────────
    function renderExplorer() {
      const info = Q.codeInfo(S.code, S.distance);
      const errors = Object.entries(S.errors).map(([q, pauli]) => ({ qubit: +q, pauli }));
      let r = null, err = null;
      try { r = Q.injectAndDecode({ code: S.code, distance: S.distance, errors, decoder: S.explorerDecoder === 'auto' ? undefined : S.explorerDecoder }); } catch (e) { err = e.message; }
      const cycle = (q) => { const next = { undefined: 'X', X: 'Y', Y: 'Z', Z: undefined }[S.errors[q]]; if (next) S.errors[q] = next; else delete S.errors[q]; render(); };
      const correction = r ? Object.fromEntries(r.correction.map(c => [c.qubit, c.pauli])) : {};
      const verdict = !r ? null : r.errorWeight === 0 ? alertBox('', 'Click data qubits to inject errors.')
        : r.success ? alertBox('ok', h('strong', 'Corrected. '), 'Error times correction is a stabilizer: the logical state is unchanged.')
          : alertBox('err', h('strong', 'Logical error. '), !r.syndromeCleared ? 'The correction does not clear the syndrome.' : `The residual acts as a logical ${[r.logicalFlip.x && 'X (bit flip)', r.logicalFlip.z && 'Z (phase flip)'].filter(Boolean).join(' and ')}.`);
      mount(body, h('div', { style: 'max-width:1180px;margin:0 auto' },
        h('div', { class: 'row', style: 'gap:14px;flex-wrap:wrap;align-items:end' }, codePicker(render),
          field('Decoder', select([['auto', 'Automatic'], ['mwpm', 'Minimum-weight matching'], ['union-find', 'Union-find'], ['lookup', 'Lookup table'], ['none', 'No correction']], S.explorerDecoder, (v) => { S.explorerDecoder = v; persist(); render(); })),
          btn('Clear errors', { icon: 'trash', onClick: () => { S.errors = {}; render(); }, disabled: !errors.length }),
          btn('Random errors', { icon: 'wand', title: 'Each data qubit gets a random Pauli error with probability 10%', onClick: () => { S.errors = {}; for (let q = 0; q < info.n; q++) if (Math.random() < 0.1) S.errors[q] = 'XYZ'[Math.floor(Math.random() * 3)]; render(); } })),
        h('div', { class: 'grid c2', style: 'margin-top:16px;align-items:start' },
          h('div', { class: 'card pad' }, h('div', { style: 'overflow:auto' }, lattice(info, { errors: S.errors, fired: new Set(r ? r.syndrome : []), correction, onQubit: cycle })),
            legend([ERR_COLOR.X, 'X error'], [ERR_COLOR.Y, 'Y error'], [ERR_COLOR.Z, 'Z error'], [COLOR.X, 'X check'], [COLOR.Z, 'Z check'], ['var(--danger)', 'Fired check (outlined)']),
            h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Dashed ring: qubit the decoder corrects. Syndrome measurement is perfect here (code-capacity setting).')),
          h('div', { class: 'col', style: 'gap:12px' },
            err ? alertBox('err', err) : [verdict,
              h('div', { class: 'card pad' }, h('div', { class: 'row', style: 'margin-bottom:8px' }, h('strong', 'Decoding'), h('span', { class: 'right row gap4' }, tag(r.decoder, 'blue'), maturity(r.decoder === 'union-find' ? 'approximate' : 'exact'))),
                h('div', { class: 'kv' }, ...[['Injected error', r.error], ['Fired checks', r.syndrome.length ? r.syndrome.join(', ') : 'none'], ['Correction', r.correctionPauli], ['Residual', r.residual]].flatMap(([k, v]) => [h('span', { class: 'muted' }, k), h('span', { class: 'qec-pauli' }, v)]),
                  h('span', { class: 'muted' }, 'Weights'), h('span', `error ${r.errorWeight}, correction ${r.correction.length}, residual ${r.residualWeight}`),
                  h('span', { class: 'muted' }, 'Logical flip'), h('span', `X: ${r.logicalFlip.x ? 'yes' : 'no'}, Z: ${r.logicalFlip.z ? 'yes' : 'no'}`)),
                h('div', { class: 'small muted', style: 'margin-top:8px' }, r.decoder === 'mwpm' ? 'Exact minimum-weight matching, X and Z parts decoded separately (correlations in Y errors are ignored).' : r.decoder === 'union-find' ? 'Union-find cluster growth and peeling: valid but not always minimum weight; X and Z parts decoded separately.' : r.decoder === 'lookup' ? 'Exact minimum-weight correction from a table of all syndromes.' : 'No correction applied.'))]))));
    }

    // ── shared experiment form ─────────────────────────────────────────────────
    const MODES = [['code-capacity', 'Code capacity (perfect syndrome)'], ['phenomenological', 'Phenomenological (noisy syndrome)'], ['circuit', 'Circuit level (noisy gates)']];
    const DECODERS = [['mwpm', 'Minimum-weight matching (exact)'], ['union-find', 'Union-find (approximate)'], ['lookup', 'Lookup table (small codes)'], ['none', 'No decoding (baseline)']];
    const expArgs = (x) => ({ code: x.code, distance: Q.CODES[x.code].parametric ? +x.distance : undefined, rounds: x.mode === 'code-capacity' ? undefined : Math.max(1, +x.rounds | 0), mode: x.mode, p: +x.p, shots: Math.max(1, +x.shots | 0), seed: +x.seed | 0, decoder: x.decoder });

    // ── tab 3: memory experiment ───────────────────────────────────────────────
    function renderMemory() {
      const x = S.exp, out = h('div', { style: 'margin-top:16px' });
      const set = (k, cast = (v) => v) => (e) => { x[k] = cast(e.target ? e.target.value : e); persist(); };
      const dBox = h('span');
      const drawD = () => { if (!allowedDistance(x.code, x.distance)) x.distance = Q.CODES[x.code].defaultDistance; mount(dBox, select(distanceOptions(x.code), x.distance, (v) => { x.distance = +v; persist(); })); };
      drawD();
      const runBtn = btn('Run experiment', { icon: 'play', kind: 'primary', onClick: run }), stopBtn = btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute() });
      async function run() {
        if (S.busy) return;
        const args = expArgs(x), started = new Date().toISOString(), t0 = performance.now();
        S.busy = true; mount(out, h('div', { class: 'row gap4' }, spinner(), 'Sampling and decoding in a background worker…', stopBtn));
        try {
          const r = await ctx.compute('qec', 'logicalErrorRate', [args]);
          if (disposed) return;
          lastExp = r; showResult(r);
          ctx.recordRun({ name: `${Q.CODES[r.code].name} d=${r.distance}, ${r.mode}, p=${r.p}`, kind: 'qec', source: 'qec', backend: `pauli-frame + ${r.decoder}`, exact: false, status: 'succeeded', startedAt: started, durationMs: r.timeMs, shots: r.shots, seed: args.seed,
            result: { rate: r.rate, stderr: r.stderr, failures: r.failures, distance: r.distance, rounds: r.rounds, mode: r.mode, p: r.p, decoder: r.decoder },
            passport: ctx.passport({ backend: `Pauli-frame sampler (JavaScript) + ${r.decoder} decoder`, exact: false, seed: args.seed, shots: r.shots, runtimeMs: r.timeMs,
              verdict: `Monte Carlo estimate: logical error rate ${r.rate.toExponential(2)} ± ${r.stderr.toExponential(1)} (one standard error).`, notes: [...r.notes, `Decoder ${r.exact ? 'is exact minimum weight' : 'is approximate'}.`] }) });
        } catch (e) {
          if (disposed) return;
          if (e.name === 'Cancelled') mount(out, alertBox('warn', 'Stopped. No result was produced.'));
          else { mount(out, alertBox('err', e.message)); ctx.recordRun({ name: `${x.code} d=${x.distance}, ${x.mode}`, kind: 'qec', source: 'qec', backend: 'pauli-frame', status: 'failed', startedAt: started, durationMs: performance.now() - t0, error: e.message, shots: args.shots, seed: args.seed }); }
        } finally { S.busy = false; }
      }
      function showResult(r) {
        const stat = (label, value, sub) => h('div', { class: 'card pad stat' }, h('div', { class: 'small muted' }, label), h('div', { style: 'font-size:22px;font-weight:600' }, value), sub && h('div', { class: 'small muted' }, sub));
        mount(out,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, maturity('simulated'), tag(`pauli-frame + ${r.decoder}`, 'blue'), tag(r.exact ? 'decoder: exact minimum weight' : r.decoder === 'none' ? 'no decoder' : 'decoder: approximate', r.exact ? 'green' : 'orange'), h('span', { class: 'small muted' }, `seed ${S.exp.seed} · ${fmtInt(r.shots)} shots`)),
          h('div', { class: 'grid c4' },
            stat('Logical error rate per shot', r.failures ? r.rate.toExponential(2) : `< ${(3 / r.shots).toExponential(1)}`, r.failures ? `± ${r.stderr.toExponential(1)} (one standard error)` : 'no failures seen; 95% upper bound (rule of three)'),
            stat('Failures', `${fmtInt(r.failures)} / ${fmtInt(r.shots)}`, r.ratePerRound !== null && r.failures ? `${r.ratePerRound.toExponential(2)} per round over ${r.rounds} rounds` : r.rounds ? `${r.rounds} rounds` : 'single round'),
            stat('Speed', `${fmtInt(Math.round(r.shotsPerSecond))} shots/s`, `total ${fmtMs(r.timeMs)} including graph construction`),
            stat('Detectors', r.numDetectors === null ? '—' : fmtInt(r.numDetectors), r.graph ? `${fmtInt(r.graph.nodes)} in the decoding graph, ${fmtInt(r.graph.edges)} edges` : 'lookup decoder works on the syndrome directly')),
          h('div', { class: 'card pad', style: 'margin-top:12px' }, h('div', { class: 'section-title', style: 'margin-top:0' }, 'How to read this'),
            h('ul', { class: 'small', style: 'margin:0;padding-left:18px' }, [`Memory basis ${r.basis || 'n/a'}; noise: ${typeof r.noise === 'string' ? r.noise : `gate depolarisation ${r.noise.p}, measurement flip ${r.noise.measure}, reset flip ${r.noise.reset}, idle depolarisation ${r.noise.idle}`}.`, ...r.notes, 'Simulated on this computer; not a hardware result.'].map(t => h('li', t)))));
      }
      mount(body, h('div', { style: 'max-width:1180px;margin:0 auto' },
        h('div', { class: 'card pad' }, h('div', { class: 'qec-form' },
          field('Code', select(CODE_OPTIONS, x.code, (v) => { x.code = v; drawD(); persist(); })), field('Distance', dBox),
          field('Noise model', select(MODES, x.mode, set('mode'))), field('Rounds', num(x.rounds, { min: 1, max: 99, step: 1, oninput: set('rounds', Number) }), 'Ignored for code capacity'),
          field('Physical error rate p', num(x.p, { min: 0, max: 0.5, step: 0.001, oninput: set('p', Number) })), field('Shots', num(x.shots, { min: 1, max: 5e6, step: 1000, oninput: set('shots', Number) })),
          field('Seed', num(x.seed, { min: 0, step: 1, oninput: set('seed', Number) })), field('Decoder', select(DECODERS, x.decoder, set('decoder'))), h('div', runBtn))),
        out));
      if (lastExp) showResult(lastExp); else mount(out, empty('shield', 'No experiment run yet', 'Choose a code and a noise model, then run. Circuit-level noise applies p after every gate, before every measurement, after every reset and to idle data qubits once per round.'));
    }

    // ── tab 4: threshold scan ──────────────────────────────────────────────────
    function crossing(series, ps) {
      const out = [];
      for (let i = 0; i + 1 < series.length; i++) {
        const a = series[i].points, b = series[i + 1].points;
        for (let j = 0; j + 1 < ps.length; j++) {
          if (!(a[j] && b[j] && a[j + 1] && b[j + 1] && a[j].rate > 0 && b[j].rate > 0 && a[j + 1].rate > 0 && b[j + 1].rate > 0)) continue;
          const g0 = Math.log(b[j].rate / a[j].rate), g1 = Math.log(b[j + 1].rate / a[j + 1].rate);
          if (g0 < 0 && g1 >= 0) { out.push(Math.exp(Math.log(ps[j]) + (g0 / (g0 - g1)) * Math.log(ps[j + 1] / ps[j]))); break; }
        }
      }
      return out;
    }
    function renderScan() {
      const x = S.scan, out = h('div', { style: 'margin-top:16px' });
      const set = (k, cast = (v) => v) => (e) => { x[k] = cast(e.target ? e.target.value : e); persist(); };
      let stopRequested = false;
      const draw = (scan, running) => {
        const done = scan.series.reduce((s, c) => s + c.points.length, 0), total = scan.planned || scan.distances.length * scan.ps.length;
        const cr = !running && !scan.stopped && done === total ? crossing(scan.series, scan.ps) : null;
        const floor = 0.5 / scan.shots;
        mount(out,
          h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' }, maturity('simulated'), tag(`pauli-frame + ${scan.decoder}`, 'blue'), tag(scan.decoder === 'union-find' ? 'decoder: approximate' : scan.decoder === 'none' ? 'no decoder' : 'decoder: exact minimum weight', scan.decoder === 'union-find' || scan.decoder === 'none' ? 'orange' : 'green'),
            h('span', { class: 'small muted' }, `${scan.mode} · ${fmtInt(scan.shots)} shots per point · seed ${scan.seed}`)),
          running && h('div', { class: 'row', style: 'gap:10px;margin-bottom:10px' }, h('div', { class: 'qec-bar grow', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done }, h('div', { style: `width:${(100 * done) / total}%` })), h('span', { class: 'small muted' }, `${done} / ${total} points`), btn('Stop', { icon: 'stop', onClick: () => { stopRequested = true; ctx.cancelCompute(); } })),
          scan.stopped && alertBox('warn', `Stopped after ${done} of ${total} points. The plot shows only the points that finished.`),
          h('div', { class: 'card pad', style: 'overflow:auto' }, lineChart(scan.series.filter(s => s.points.length).map(s => ({ name: `d = ${s.distance}`, points: s.points.map(p => ({ x: p.p, y: p.rate })), band: s.points.filter(p => p.rate > 0).map(p => ({ x: p.p, lo: Math.max(floor, p.rate - p.stderr), hi: p.rate + p.stderr })) })),
            { width: 690, height: 340, xLog: true, yLog: true, xLabel: 'Physical error rate p', yLabel: 'Logical error rate per shot', markers: true, legend: true })),
          h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Bands show ± one standard error. Points with zero observed failures cannot be drawn on a log axis and are listed in the table only.'),
          cr && (cr.length ? alertBox('', h('strong', `Curves cross near p ≈ ${(100 * cr.reduce((a, c) => a + c, 0) / cr.length).toFixed(2)}%. `), `Mean crossing point of consecutive distances (${cr.map(c => (100 * c).toFixed(2) + '%').join(', ')}), log–log interpolation between scan points. This is a rough finite-size estimate from this scan, not a fitted threshold.`)
            : alertBox('', 'The curves of consecutive distances do not cross inside this range, so no threshold estimate is shown.')),
          h('div', { class: 'card', style: 'margin-top:12px' }, table([{ label: 'Distance', key: 'distance', num: true }, { label: 'p', num: true, render: (r) => fmtNum(r.p, 5) }, { label: 'Failures', num: true, render: (r) => `${fmtInt(r.failures)} / ${fmtInt(r.shots)}` }, { label: 'Logical error rate', num: true, render: (r) => (r.failures ? r.rate.toExponential(2) : `< ${(3 / r.shots).toExponential(1)}`) }, { label: 'Std. error', num: true, render: (r) => r.stderr.toExponential(1) }],
            scan.series.flatMap(s => s.points.map(p => ({ distance: s.distance, ...p }))), { compact: true, empty: 'No points yet' })),
          !running && done > 0 && h('div', { class: 'row',style: 'margin-top:10px' }, btn('Download data (JSON)', { icon: 'download', onClick: () => download('threshold-scan.json', JSON.stringify(scan, null, 2), 'application/json') })));
      };
      async function run() {
        if (S.busy) return;
        const distances = String(x.distances).split(/[\s,]+/).filter(Boolean).map(Number).sort((a, b) => a - b);
        const n = Math.max(2, Math.min(20, +x.points | 0)), lo = +x.pMin, hi = +x.pMax;
        try {
          if (!distances.length || distances.some(d => !allowedDistance(x.code, d))) throw new Error(`Distances must be a comma-separated list allowed for this code (${Q.CODES[x.code].rule}).`);
          if (!(lo > 0 && hi > lo && hi <= 0.5)) throw new Error('The p range needs 0 < from < to ≤ 0.5.');
        } catch (e) { mount(out, alertBox('err', e.message)); return; }
        const ps = Array.from({ length: n }, (_, i) => Number((lo * Math.pow(hi / lo, i / (n - 1))).toPrecision(4)));
        const scan = { code: x.code, mode: x.mode, decoder: x.decoder, shots: Math.max(1, +x.shots | 0), seed: +x.seed | 0, distances, ps, series: distances.map(distance => ({ distance, points: [] })), stopped: false };
        const started = new Date().toISOString(), t0 = performance.now();
        S.busy = true; stopRequested = false; draw(scan, true);
        try {
          for (let pi = 0; pi < ps.length && !stopRequested; pi++) for (let di = 0; di < distances.length && !stopRequested; di++) {
            const r = await ctx.compute('qec', 'logicalErrorRate', [{ code: x.code, distance: distances[di], mode: x.mode, p: ps[pi], shots: scan.shots, decoder: x.decoder, seed: scan.seed + 7919 * (di * ps.length + pi) }]);
            if (disposed) return;
            scan.series[di].points.push({ p: r.p, shots: r.shots, failures: r.failures, rate: r.rate, stderr: r.stderr });
            draw(scan, true);
          }
        } catch (e) {
          if (disposed) return;
          if (e.name !== 'Cancelled') { S.busy = false; mount(out, alertBox('err', e.message)); ctx.recordRun({ name: `Threshold scan, ${x.code}`, kind: 'qec', source: 'qec', backend: 'pauli-frame', status: 'failed', startedAt: started, durationMs: performance.now() - t0, error: e.message }); return; }
        }
        S.busy = false;
        // a row of p is only comparable when every distance has it: drop a half-finished last row
        const complete = Math.min(...scan.series.map(s => s.points.length));
        scan.stopped = complete < ps.length;
        for (const s of scan.series) s.points.length = complete;
        if (scan.stopped) { scan.planned = distances.length * ps.length; scan.ps = ps.slice(0, complete); }
        lastScan = scan; draw(scan, false);
        if (!scan.stopped) {
          const cr = crossing(scan.series, scan.ps), est = cr.length ? cr.reduce((a, c) => a + c, 0) / cr.length : null;
          ctx.recordRun({ name: `Threshold scan, ${Q.CODES[x.code].name} d=${distances.join('/')}`, kind: 'qec', source: 'qec', backend: `pauli-frame + ${x.decoder}`, exact: false, status: 'succeeded', startedAt: started, durationMs: performance.now() - t0, shots: scan.shots, seed: scan.seed,
            result: { series: scan.series, crossingEstimate: est, mode: scan.mode, decoder: scan.decoder },
            passport: ctx.passport({ backend: `Pauli-frame sampler (JavaScript) + ${x.decoder} decoder`, exact: false, seed: scan.seed, shots: scan.shots, runtimeMs: performance.now() - t0,
              verdict: est ? `Curves cross near p ≈ ${(100 * est).toFixed(2)}% (finite-size estimate from this scan, not a fit).` : 'No crossing inside the scanned range; no threshold estimate.', notes: [LIMITS[0], x.decoder === 'union-find' ? LIMITS[2] : LIMITS[1]] }) });
        }
      }
      mount(body, h('div', { style: 'max-width:1180px;margin:0 auto' },
        h('div', { class: 'card pad' }, h('div', { class: 'qec-form' },
          field('Code', select(CODE_OPTIONS, x.code, set('code'))), field('Distances', h('input', { class: 'input', value: x.distances, oninput: set('distances') }), 'Comma separated'),
          field('Noise model', select(MODES, x.mode, set('mode')), 'Rounds = distance'), field('p from', num(x.pMin, { min: 0, max: 0.5, step: 0.001, oninput: set('pMin', Number) })), field('p to', num(x.pMax, { min: 0, max: 0.5, step: 0.001, oninput: set('pMax', Number) })),
          field('Points', num(x.points, { min: 2, max: 20, step: 1, oninput: set('points', Number) }), 'Log spaced'), field('Shots per point', num(x.shots, { min: 1, step: 1000, oninput: set('shots', Number) })),
          field('Seed', num(x.seed, { min: 0, step: 1, oninput: set('seed', Number) })), field('Decoder', select(DECODERS, x.decoder, set('decoder'))), h('div', btn('Run scan', { icon: 'play', kind: 'primary', onClick: run })))),
        out));
      if (lastScan) draw(lastScan, false); else mount(out, empty('chart', 'No scan yet', 'Below the threshold a larger distance gives a lower logical error rate; above it, a higher one. Known reference: about 10.3% for the rotated surface code with matching under code-capacity bit-flip noise.'));
    }

    // ── tab 5: Stim ────────────────────────────────────────────────────────────
    function renderStim() {
      const area = h('textarea', { class: 'input qec-text', spellcheck: 'false', 'aria-label': 'Stim circuit text', placeholder: 'Paste Stim circuit text here, or generate it from the memory experiment settings.' });
      area.value = stimText; area.oninput = () => { stimText = area.value; };
      const out = h('div', { style: 'margin-top:12px' });
      const x = S.exp;
      const parse = () => PF.fromStimText(area.value);
      const generate = () => { try { const c = Q.memoryExperiment(expArgs(x)); stimText = area.value = PF.toStimText(c); stimNote = `Generated from the memory experiment settings: ${Q.CODES[x.code].name}, d = ${c.meta.distance}, ${c.meta.mode}, p = ${x.p}.`; inspect(); } catch (e) { mount(out, alertBox('err', e.message)); } };
      function inspect() {
        if (!area.value.trim()) { mount(out, h('div', { class: 'small muted' }, 'Nothing to inspect yet.')); return; }
        try {
          const d = PF.describe(parse());
          mount(out, stimNote && h('div', { class: 'small muted', style: 'margin-bottom:8px' }, stimNote),
            h('div', { class: 'card pad' }, h('div', { class: 'kv' }, ...[['Qubits', d.qubits], ['Instructions', d.instructions], ['Measurements', d.measurements], ['Detectors', d.detectors], ['Observables', d.observables], ['Elementary error mechanisms', d.elementaryFaults]].flatMap(([k, v]) => [h('span', { class: 'muted' }, k), h('span', fmtInt(v))]))));
        } catch (e) { mount(out, alertBox('err', e.message)); }
      }
      async function demText() {
        if (S.busy) return;
        try {
          const noisy = parse();
          S.busy = true; mount(out, h('div', { class: 'row gap4' }, spinner(), 'Propagating every single fault…'));
          const dem = await ctx.compute('pauli_frame', 'detectorErrorModel', [noisy]);
          if (disposed) return;
          const text = PF.toDemText(dem);
          mount(out, h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' }, maturity('exact'), h('span', { class: 'small muted' }, `${fmtInt(dem.errors.length)} error mechanisms from ${fmtInt(dem.elementaryFaults)} elementary faults (single-fault analysis; hyperedges are not decomposed)`),
            h('span', { class: 'right row' }, btn('Copy', { icon: 'copy', sm: true, onClick: () => copyText(text) }), btn('Download .dem', { icon: 'download', sm: true, onClick: () => download('experiment.dem', text) }))),
          h('textarea', { class: 'input qec-text', readonly: true, 'aria-label': 'Detector error model text' }, text.length > 400000 ? text.slice(0, 400000) + '\n# … truncated in this view; the download is complete\n' : text));
        } catch (e) { if (!disposed) mount(out, alertBox(e.name === 'Cancelled' ? 'warn' : 'err', e.name === 'Cancelled' ? 'Stopped.' : e.message)); } finally { S.busy = false; }
      }
      async function sample() {
        if (S.busy) return;
        const decoder = x.decoder === 'lookup' ? 'mwpm' : x.decoder, shots = Math.max(1, +x.shots | 0), seed = +x.seed | 0, started = new Date().toISOString();
        try {
          const noisy = parse();
          if (!PF.describe(noisy).observables) throw new Error('This circuit declares no OBSERVABLE_INCLUDE, so there is no logical outcome to score.');
          S.busy = true; mount(out, h('div', { class: 'row gap4' }, spinner(), 'Sampling and decoding…', btn('Stop', { icon: 'stop', sm: true, onClick: () => ctx.cancelCompute() })));
          const r = await ctx.compute('qec', 'runMemoryExperiment', [noisy, { shots, seed, decoder }]);
          if (disposed) return;
          mount(out, h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' }, maturity('simulated'), tag(`pauli-frame + ${r.decoder}`, 'blue'), h('span', { class: 'small muted' }, `seed ${seed} · ${fmtInt(r.shots)} shots · ${fmtMs(r.timeMs)}`)),
            h('div', { class: 'card pad' }, h('div', { style: 'font-size:20px;font-weight:600' }, r.failures ? `${r.rate.toExponential(2)} ± ${r.stderr.toExponential(1)}` : `< ${(3 / r.shots).toExponential(1)}`),
              h('div', { class: 'small muted' }, `Logical error rate per shot (${fmtInt(r.failures)} failures; ${fmtInt(r.numDetectors)} detectors, all of them in one decoding graph because imported text carries no basis tags)`),
              r.graph.notes.map(n => h('div', { class: 'small', style: 'margin-top:6px' }, n))));
          ctx.recordRun({ name: 'Imported Stim circuit', kind: 'qec', source: 'qec', path: params.path, backend: `pauli-frame + ${r.decoder}`, exact: false, status: 'succeeded', startedAt: started, durationMs: r.timeMs, shots, seed, result: { rate: r.rate, stderr: r.stderr, failures: r.failures, detectors: r.numDetectors },
            passport: ctx.passport({ backend: `Pauli-frame sampler (JavaScript) + ${r.decoder} decoder`, exact: false, seed, shots, runtimeMs: r.timeMs, verdict: `Monte Carlo estimate: ${r.rate.toExponential(2)} ± ${r.stderr.toExponential(1)}.`, notes: r.graph.notes }) });
        } catch (e) { if (!disposed) mount(out, alertBox(e.name === 'Cancelled' ? 'warn' : 'err', e.name === 'Cancelled' ? 'Stopped. No result was produced.' : e.message)); } finally { S.busy = false; }
      }
      mount(body, h('div', { style: 'max-width:1180px;margin:0 auto' },
        h('div', { class: 'row',style: 'margin-bottom:10px;flex-wrap:wrap' },
          btn('Generate from memory experiment settings', { icon: 'shield', onClick: generate, title: 'Uses the code, distance, rounds, noise model and p chosen on the Memory experiment tab' }),
          btn('Check text', { icon: 'check', onClick: () => { stimNote = null; inspect(); } }),
          btn('Copy', { icon: 'copy', onClick: () => copyText(area.value) }), btn('Download .stim', { icon: 'download', onClick: () => download('experiment.stim', area.value) }),
          btn('Detector error model', { icon: 'layers', onClick: demText, title: 'Which detectors and observables each single fault flips, in Stim .dem format' }),
          btn('Sample and decode', { icon: 'play', kind: 'primary', onClick: sample, title: 'Uses shots, seed and decoder from the Memory experiment tab' })),
        area,
        h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Supported subset: H, S, S_DAG, X, Y, Z, SQRT_X, SQRT_X_DAG, CX, CY, CZ, SWAP, M, R, MR, MX, MRX, RX, X_ERROR, Y_ERROR, Z_ERROR, DEPOLARIZE1, DEPOLARIZE2, DETECTOR, OBSERVABLE_INCLUDE, TICK, REPEAT, QUBIT_COORDS, SHIFT_COORDS. Anything else is refused with a message, never skipped. Exported text loads in Stim and Crumble.'),
        out));
      inspect();
    }

    // ── tab 6: qLDPC (IBM Gross), BP+OSD Decoder & Spacetime DEM Viewer ───────
    function renderQldpc() {
      const codeSel = select(Object.values(QLDPC_CODES).map((c) => [c.id, c.name]), 'bb_72');
      const pIn = num(0.02, { min: 0.001, max: 0.2, step: 0.005 });
      const shotsIn = num(40, { min: 10, max: 300, step: 10 });
      const seedIn = num(42, { min: 1, step: 1 });
      const qldpcOut = h('div', { style: 'margin-top:12px' });

      const demDist = num(5, { min: 3, max: 9, step: 2 });
      const demRounds = num(5, { min: 2, max: 10, step: 1 });
      const demP = num(0.06, { min: 0.005, max: 0.25, step: 0.01 });
      const demSeed = num(7, { min: 1, step: 1 });
      const demOut = h('div', { style: 'margin-top:12px' });

      const inspectCode = () => {
        const c = buildBivariateBicycle(codeSel.value);
        mount(qldpcOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
            tag(c.params, 'blue'),
            tag(c.commutes ? 'H_X·H_Zᵀ = 0 (Verified CSS)' : 'NOT orthogonal', c.commutes ? 'green' : 'red'),
            tag(`Exact GF(2) k = ${c.k}`, 'green'),
            tag(`Check weight ${c.rowWeight}`),
            tag(`Rate ${(c.encodingRate * 100).toFixed(1)}%`)),
          h('div', { class: 'small muted' }, `${c.ref}. Encoding ${c.k} logical qubits at distance ${c.expectedD} takes ${c.n} physical data qubits vs ~${c.surfaceCodeEquivalentQubits} for rotated surface codes (${(c.surfaceCodeEquivalentQubits / c.n).toFixed(1)}× reduction).`));
      };

      const runBpOsd = () => {
        const r = runQldpcBenchmark(codeSel.value, { p: +pIn.value, shots: +shotsIn.value, seed: +seedIn.value });
        mount(qldpcOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(r.params, 'blue'),
            tag(r.commutes ? 'CSS Verified' : 'Error', 'green'),
            tag(`Logical error rate: ${(r.rate * 100).toFixed(2)}% ± ${(r.stderr * 100).toFixed(2)}%`, r.rate < r.p ? 'green' : 'orange'),
            h('span', { class: 'small muted' }, fmtMs(r.elapsedMs))),
          table([{ label: 'Metric', key: 'k' }, { label: 'Value', num: true, key: 'v' }], [
            { k: 'Physical error rate p', v: `${(r.p * 100).toFixed(2)}%` },
            { k: 'Logical failures / shots', v: `${r.logicalFailures} / ${r.shots}` },
            { k: 'Decoded by Zero / BP / OSD-0', v: `${r.zeroHits} / ${r.bpHits} / ${r.osdHits}` },
            { k: 'Mean correction weight', v: r.avgCorrectionWeight.toFixed(2) },
          ], { compact: true }));
      };

      const drawDem = () => {
        const g = buildSpacetimeDem({ distance: +demDist.value, rounds: +demRounds.value, pData: +demP.value, pMeas: +demP.value, seed: +demSeed.value });
        const W = 560, H = 260, pad = { l: 56, r: 28, t: 22, b: 36 };
        const sx = (c) => pad.l + (g.checksPerRound > 1 ? (c / (g.checksPerRound - 1)) * (W - pad.l - pad.r) : (W - pad.l - pad.r) / 2);
        const sy = (r) => H - pad.b - (g.rounds > 1 ? (r / (g.rounds - 1)) * (H - pad.t - pad.b) : 0);
        const gridLines = [];
        for (let t = 0; t < g.rounds; t++) {
          const y = sy(t);
          gridLines.push(`<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--border2)" stroke-dasharray="3 3" /><text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--text2)">t=${t}</text>`);
        }
        for (let c = 0; c < g.checksPerRound; c++) {
          const x = sx(c);
          gridLines.push(`<line x1="${x}" y1="${pad.t}" x2="${x}" y2="${H - pad.b}" stroke="var(--border2)" /><text x="${x}" y="${H - 12}" text-anchor="middle" font-size="11" fill="var(--text2)">Z${c}</text>`);
        }
        const edges = g.pairs.map((p) => {
          const x1 = sx(p.from.check), y1 = sy(p.from.round);
          const x2 = p.to ? sx(p.to.check) : (p.boundary === 'left' ? pad.l - 18 : W - pad.r + 18);
          const y2 = p.to ? sy(p.to.round) : y1;
          return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#dc2626" stroke-width="2.5" stroke-dasharray="${p.to ? '' : '4 3'}" />`;
        }).join('');
        const dots = g.detectors.map((d) => `<circle cx="${sx(d.check)}" cy="${sy(d.round)}" r="${d.fired ? 7 : 4}" fill="${d.fired ? '#dc2626' : 'var(--bg)'}" stroke="${d.fired ? '#7f1d1d' : 'var(--text2)'}" stroke-width="${d.fired ? 2 : 1.2}"><title>D${d.id} (check ${d.check}, round ${d.round})${d.fired ? ' — FIRED DEFECT' : ''}</title></circle>`).join('');

        mount(demOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
            tag(`${g.detectors.length} spacetime detectors`, 'blue'),
            tag(`${g.defects.length} defects fired`, g.defects.length ? 'orange' : 'green'),
            tag(`${g.pairs.length} matched chains`),
            btn('Download Stim .dem', { icon: 'download', sm: true, onClick: () => download(`spacetime_d${g.distance}_r${g.rounds}.dem`, g.demText, 'text/plain') })),
          h('div', { html: `<svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:620px;border:1px solid var(--border);border-radius:8px;background:var(--bg)">${gridLines.join('')}${edges}${dots}</svg>` }),
          h('details', { style: 'margin-top:8px' }, h('summary', { class: 'small muted' }, 'Inspect generated Stim Detector Error Model (.dem)'), h('pre', { class: 'mono small', style: 'max-height:180px;overflow:auto' }, g.demText)));
      };

      mount(body, h('div', { style: 'max-width:1180px;margin:0 auto;display:flex;flex-direction:column;gap:16px' },
        h('div', { class: 'card pad' },
          h('h3', { style: 'margin:0 0 6px' }, 'IBM Bivariate Bicycle qLDPC Codes & Min-Sum BP+OSD Decoder'),
          h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Constructs exact cyclic shift parity-check matrices H_X = [A|B], H_Z = [Bᵀ|Aᵀ] from Bravyi et al. (Nature 2024), verifies CSS commutation and GF(2) logical dimension k, and runs Min-Sum Belief Propagation + Order-0 Ordered Statistics Decoding (OSD-0).'),
          h('div', { class: 'qec-form' },
            field('qLDPC Code', codeSel),
            field('Physical error p', pIn),
            field('Shots', shotsIn),
            field('Seed', seedIn)),
          h('div', { class: 'row gap4', style: 'margin-top:10px;flex-wrap:wrap' },
            btn('Verify Parity Matrices (GF(2))', { icon: 'check', onClick: inspectCode }),
            btn('Run BP+OSD Decoding Benchmark', { icon: 'play', kind: 'primary', onClick: runBpOsd })),
          qldpcOut),
        h('div', { class: 'card pad' },
          h('h3', { style: 'margin:0 0 6px' }, 'Interactive 2D+t Spacetime Detector Error Model (Crumble-Style)'),
          h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Visualizes multi-round syndrome differences (space × time), fired defects (red), and matched decoding chains with exportable Stim .dem output.'),
          h('div', { class: 'qec-form' },
            field('Distance d', demDist),
            field('Syndrome rounds', demRounds),
            field('Fault rate p', demP),
            field('Seed', demSeed)),
          h('div', { class: 'row gap4', style: 'margin-top:10px' },
            btn('Sample Spacetime Defects & Match', { icon: 'play', kind: 'primary', onClick: drawDem })),
          demOut)));
      inspectCode();
      drawDem();
    }

    function render() {
      if (disposed) return;
      try { ({ codes: renderCodes, explorer: renderExplorer, memory: renderMemory, scan: renderScan, stim: renderStim, qldpc: renderQldpc }[S.tab] || renderCodes)(); }
      catch (e) { mount(body, alertBox('err', e.message)); }
    }
    if (params.path) {
      try { const f = await ctx.ws.read(params.path); stimText = f.content; stimNote = `Opened ${params.path}.`; ctx.setTitle(params.path.split('/').pop()); }
      catch (e) { toast(`Could not open ${params.path}: ${e.message}`, 'err'); }
    }
    render();
    return () => { disposed = true; if (S.busy) ctx.cancelCompute(); };
  },
};
