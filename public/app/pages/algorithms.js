/** Algorithms gallery: parameterised circuit templates with a live diagram, a run and the template's own numerical check. */
import { h, icon, btn, tag, field, select, toggle, mount, splitter, spinner, empty, alertBox, maturity, toast, css, debounce, fmtMs, fmtNum, table, promptDialog } from '../ui.js';
import { countsChart } from '../charts.js';
import { circuitPreview, CANVAS_CSS } from '../circuit_canvas.js';
import { ALGORITHMS, CATEGORIES, KINDS, buildAlgorithm } from '/core/algorithms.js';
import { Circuit } from '/core/circuit.js';

css('canvas', CANVAS_CSS);
css('algorithms', `
.alg-list{padding:8px;gap:2px}
.alg-search{margin:4px 4px 8px}
.alg-cat{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--text3);padding:10px 8px 4px}
.alg-item{display:block;width:100%;text-align:left;border:0;background:none;color:var(--text);font:inherit;padding:6px 8px;border-radius:6px;cursor:pointer}
.alg-item:hover{background:var(--bg2)}
.alg-item.active{background:var(--bg3);font-weight:600}
.alg-item .small{font-weight:400}
.alg-detail{padding:18px 22px;gap:14px}
.alg-form{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px 14px}
.alg-stats{display:flex;flex-wrap:wrap;gap:6px}
.alg-verdict{font-weight:600}
.alg-kind{border-left:3px solid var(--line);padding-left:10px}
`);

/** What each truth label is called on screen, and the colour it wears. */
const KIND_WORDS = { exact: 'the algorithm itself', fixed_instance: 'one worked instance', heuristic: 'heuristic, no guarantee', approximate: 'approximate, error reported', demonstration: 'teaching demonstration' };
const KIND_COLOUR = { exact: 'green', fixed_instance: 'orange', heuristic: 'orange', approximate: 'orange', demonstration: '' };

export default {
  async mount(el, ctx, params) {
    let disposed = false, running = false;
    const S = {
      id: (params && params.id && ALGORITHMS.some(a => a.id === params.id)) ? params.id : ctx.store.get('algorithms.last', ALGORITHMS[0].id),
      query: '', values: {}, circuit: null, error: null,
      run: ctx.store.get('algorithms.run', { shots: 1024, seed: 1 }),
    };
    if (!ALGORITHMS.some(a => a.id === S.id)) S.id = ALGORITHMS[0].id;

    const listBox = h('div'), detail = h('div', { class: 'pane alg-detail' });
    const search = h('input', { class: 'input alg-search', type: 'search', placeholder: 'Search templates', 'aria-label': 'Search templates', oninput: (e) => { S.query = e.target.value.toLowerCase(); renderList(); } });
    const left = h('div', { class: 'pane alg-list' }, search, listBox);
    // The library's own audit: every named algorithm, the engine core it really runs on, and an
    // answer worked out another way to check it against. It is the page's answer to "is this real?".
    async function checkLibrary() {
      mount(detail, spinner('running every algorithm against a reference worked out another way…'));
      try {
        const r = await ctx.api.post('/api/v4/engine/algorithm_library', { action: 'validate' });
        const report = r.result !== undefined ? r.result : r;
        if (disposed) return;
        const n = (x, d = 5) => (typeof x === 'number' ? fmtNum(x, d) : String(x ?? '—'));
        mount(detail,
          h('div', { class: 'row', style: 'align-items:center;gap:10px;flex-wrap:wrap' },
            h('h2', { style: 'margin:0' }, 'Does the library do what it says?'),
            tag(`${report.passed} of ${report.checked} agreed`, report.failed && report.failed.length ? 'red' : 'green'),
            h('div', { style: 'margin-left:auto' }), btn('Back to the templates', { icon: 'arrow-left', onClick: renderDetail })),
          alertBox(report.failed && report.failed.length ? 'err' : 'ok', report.reading || ''),
          table([
            { key: 'name', label: 'Algorithm' },
            { key: 'core', label: 'Runs on' },
            { key: 'reference', label: 'Checked against' },
            { key: 'evidence', label: 'What came out' },
            { key: 'verdict', label: 'Agreed' },
          ], (report.results || []).map((row) => {
            const e = row.evidence || {};
            const pairs = Object.entries(e).filter(([k, v]) => k !== 'note' && k !== 'agrees_with_reference' && typeof v !== 'object');
            return {
              name: row.name, core: row.routes_through, reference: row.checked_against,
              evidence: pairs.map(([k, v]) => `${k.replace(/_/g, ' ')} ${typeof v === 'number' ? n(v) : v}`).join('; '),
              verdict: row.passed ? 'yes' : 'NO',
            };
          })),
          h('div', { class: 'small muted', style: 'margin-top:10px' },
            'Scale, stated plainly: ',
            h('ul', { class: 'alg-list', style: 'margin:4px 0 0;padding-left:18px' },
              ...(report.results || []).map((row) => h('li', `${row.name} — ${row.scale}`)))),
          h('div', { class: 'small muted', style: 'margin-top:10px' }, report.honesty || ''));
      } catch (e) { if (!disposed) mount(detail, alertBox('err', e.message), btn('Back to the templates', { icon: 'arrow-left', onClick: renderDetail })); }
    }

    el.append(
      h('div', { class: 'page-head' }, h('h1', 'Algorithms'), h('span', { class: 'muted small', style: 'margin-left:12px' }, `${ALGORITHMS.length} templates. Each one states what to expect and checks it numerically after a run.`),
        h('div', { style: 'margin-left:auto' }),
        btn('Check the library', { icon: 'shield', onClick: checkLibrary, title: 'Run every named algorithm against an answer worked out another way, and show which core each one runs on' })),
      splitter(left, detail, { size: 280, fixed: 'a', min: 200, key: 'algorithms' }));

    const entry = () => ALGORITHMS.find(a => a.id === S.id);

    function renderList() {
      const q = S.query;
      const groups = CATEGORIES.map(cat => [cat, ALGORITHMS.filter(a => a.category === cat && (!q || (a.name + ' ' + a.summary + ' ' + a.id + ' ' + KIND_WORDS[a.kind]).toLowerCase().includes(q)))]).filter(g => g[1].length);
      mount(listBox, groups.length ? groups.map(([cat, items]) => [h('div', { class: 'alg-cat' }, cat),
        items.map(a => h('button', { class: ['alg-item', a.id === S.id && 'active'], type: 'button', 'data-tip': a.summary, onclick: () => choose(a.id) }, a.name))])
        : h('div', { class: 'small muted', style: 'padding:12px' }, 'No template matches that search.'));
    }

    function choose(id) {
      if (running) { ctx.cancelCompute(); running = false; }
      S.id = id; S.values = {};
      ctx.store.set('algorithms.last', id);
      history.replaceState(null, '', '#/algorithms?id=' + encodeURIComponent(id));
      renderList(); renderDetail();
    }

    // ── right pane ───────────────────────────────────────────────────────────
    let previewBox, statsBox, expectedBox, resultBox, actionBtns = [];

    function control(p) {
      const cur = S.values[p.name] ?? p.default;
      const set = (v) => { S.values[p.name] = v; rebuild(); };
      if (p.type === 'select') return select(p.options.map(o => [String(o), String(o)]), String(cur), set);
      if (p.type === 'bool') return toggle(!!cur, set);
      if (p.type === 'int' || p.type === 'float') return h('input', { class: 'input', type: 'number', value: cur, min: p.min, max: p.max, step: p.type === 'int' ? 1 : 'any', oninput: (e) => { if (e.target.value !== '') set(Number(e.target.value)); } });
      return h('input', { class: 'input mono', type: 'text', value: cur, spellcheck: 'false', oninput: (e) => set(e.target.value) });
    }
    function hint(p) {
      if (p.type === 'bits') return p.list ? 'Bit strings, comma-separated; qubit 0 is the rightmost bit.' : 'Bit string; qubit 0 is the rightmost bit.';
      if ((p.type === 'int' || p.type === 'float') && p.min !== undefined) return `${Number(p.min.toFixed ? p.min.toFixed(3) : p.min)} to ${Number(p.max.toFixed ? p.max.toFixed(3) : p.max)}`;
      if (p.type === 'text') return 'Edges such as 0-1, 1-2 (add :weight for weights).';
      return null;
    }

    const rebuild = debounce(() => { if (!disposed) build(); }, 180);

    function build() {
      try { S.circuit = buildAlgorithm(S.id, S.values); S.error = null; }
      catch (e) { S.circuit = null; S.error = e.message; }
      for (const b of actionBtns) b.disabled = !S.circuit;
      if (!S.circuit) { mount(previewBox, alertBox('err', S.error)); mount(statsBox); mount(expectedBox); return; }
      const c = S.circuit;
      mount(expectedBox, alertBox('', h('strong', 'What to expect. '), c.meta.expected,
        c.meta.bindings ? h('div', { class: 'small muted', style: 'margin-top:4px' }, `This template has ${Object.keys(c.meta.bindings).length} symbolic parameter(s); the run below uses the example values stored with it.`) : null));
      let st;
      try { st = Circuit.from(c).stats(); } catch (e) { st = null; }
      mount(statsBox, st ? [tag(`${st.qubits} qubits`), tag(`${st.clbits} classical bits`), tag(`depth ${st.depth}`), tag(`${st.size} gates`), tag(`${st.twoQubit + st.multiQubit} multi-qubit`),
        st.parameters.length ? tag(`${st.parameters.length} parameters`, 'purple') : null, st.dynamic ? tag('dynamic (feed-forward)', 'orange') : null, st.clifford ? tag('Clifford', 'green') : null] : null);
      const big = c.ops.length > 1500;
      mount(previewBox, big ? h('div', { class: 'small muted' }, `The diagram is hidden because the circuit has ${c.ops.length} operations. Open it in the Composer to inspect it.`) : circuitPreview(c));
    }

    function handoff() {
      if (!S.circuit) return;
      ctx.store.set('handoff', { circuit: S.circuit, params: S.circuit.meta.bindings || {}, from: 'algorithms', at: Date.now() });
      ctx.nav('composer', { from: 'algorithms' });
    }
    async function save() {
      if (!S.circuit) return;
      const name = await promptDialog('Save to workspace', 'File name', `${S.id}.sqc`, 'Save');
      if (!name) return;
      const path = name.endsWith('.sqc') ? name : name + '.sqc';
      try { await ctx.ws.write(path, JSON.stringify(S.circuit, null, 2), { create: true }); toast('Saved ' + path, 'ok'); ctx.openFile(path, 'circuit'); }
      catch (e) { toast(e.message || 'Could not save', 'err'); }
    }

    async function run(shotsEl, seedEl, runBtn) {
      if (!S.circuit || running) return;
      const shots = Math.max(1, Math.min(1e6, Math.round(+shotsEl.value) || 1024)), seed = Math.max(0, Math.round(+seedEl.value) || 0);
      S.run = { shots, seed }; ctx.store.set('algorithms.run', S.run);
      const id = S.id, values = { ...S.values }, circuit = S.circuit, started = new Date().toISOString(), t0 = performance.now();
      running = true; runBtn.disabled = true;
      mount(resultBox, h('div', { class: 'row gap4' }, spinner(), 'Running on the exact state-vector simulator…', btn('Stop', { icon: 'stop', sm: true, onClick: () => ctx.cancelCompute() })));
      try {
        const out = await ctx.compute('algorithms', 'runAlgorithm', [id, values, { shots, seed }]);
        if (disposed || id !== S.id) return;
        const r = out.result, ms = performance.now() - t0;
        const hasCounts = r.measured && Object.keys(r.counts || {}).length > 0;
        mount(resultBox,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, maturity('exact'), tag('backend: statevector (JavaScript)'), tag(`${shots} shots`), tag(`seed ${seed}`), tag(fmtMs(ms))),
          alertBox(out.check.ok ? 'ok' : 'err', h('div', { class: 'alg-verdict' }, out.check.ok ? 'Check passed' : 'Check failed'), h('div', out.check.message),
            h('div', { class: 'small muted', style: 'margin-top:4px' }, 'The check compares this run with a closed form or an independent computation; it is not a stored answer.')),
          hasCounts ? h('div', { style: 'overflow:auto;max-width:100%' }, countsChart(r.counts, { height: 220 }))
            : h('div', { class: 'small muted' }, 'This template has no measurements, so there are no counts. Open it in the Composer to see the state.'),
          hasCounts ? h('div', { class: 'small muted' }, `Counts are ${r.dynamic ? 'one simulated trajectory per shot' : 'sampled from the exact output distribution'}; bit 0 is the rightmost character.`) : null);
        ctx.recordRun({ name: entry().name, kind: 'circuit', source: 'algorithms', backend: 'statevector', exact: true, status: 'succeeded', startedAt: started, durationMs: ms, shots, seed, qubits: circuit.qubits, circuit,
          result: { counts: hasCounts && Object.keys(r.counts).length <= 256 ? r.counts : undefined, check: out.check, template: id, params: circuit.meta.params },
          passport: ctx.passport({ backend: 'statevector (JavaScript, exact)', engine: 'js', exact: true, seed, shots, runtimeMs: ms, verdict: `${out.check.ok ? 'Check passed' : 'Check failed'}: ${out.check.message}`,
            notes: ['Template from the algorithm gallery; the verdict comes from the template\u2019s own numerical check.',
              `What this template is: ${KIND_WORDS[entry().kind]} \u2014 ${KINDS[entry().kind]}`,
              ...(out.bindings ? ['Symbolic parameters were bound to the template\u2019s example values.'] : [])] }) });
      } catch (e) {
        if (disposed) return;
        if (e.name === 'Cancelled') mount(resultBox, h('div', { class: 'small muted' }, 'Run stopped.'));
        else {
          mount(resultBox, alertBox('err', e.message));
          ctx.recordRun({ name: entry().name, kind: 'circuit', source: 'algorithms', backend: 'statevector', status: 'failed', startedAt: started, error: e.message, shots, seed, circuit });
        }
      } finally { running = false; runBtn.disabled = !S.circuit; }
    }

    function renderDetail() {
      const a = entry();
      if (!a) { mount(detail, empty('algo', 'Pick a template', 'Choose an algorithm on the left.')); return; }
      ctx.setTitle && ctx.setTitle(a.name);
      previewBox = h('div'); statsBox = h('div', { class: 'alg-stats' }); expectedBox = h('div'); resultBox = h('div', { class: 'col', style: 'gap:10px' });
      const shotsEl = h('input', { class: 'input', type: 'number', min: 1, max: 1000000, step: 1, value: S.run.shots, style: 'width:110px', 'aria-label': 'Shots' });
      const seedEl = h('input', { class: 'input', type: 'number', min: 0, step: 1, value: S.run.seed, style: 'width:90px', 'aria-label': 'Seed' });
      const runBtn = btn('Run', { icon: 'play', kind: 'primary', onClick: () => run(shotsEl, seedEl, runBtn) });
      const openBtn = btn('Open in Composer', { icon: 'circuit', onClick: handoff }), saveBtn = btn('Save to workspace', { icon: 'save', onClick: save });
      actionBtns = [runBtn, openBtn, saveBtn];
      mount(detail,
        h('div', { class: 'row', style: 'flex-wrap:wrap;gap:8px' }, h('h2', { style: 'margin:0' }, a.name), tag(a.category, 'blue'),
          tag(KIND_WORDS[a.kind], KIND_COLOUR[a.kind]), h('div', { class: 'toolbar', style: 'margin-left:auto' }, openBtn, saveBtn)),
        h('div', { class: 'muted' }, a.summary),
        h('div', a.description),
        h('div', { class: 'small muted alg-kind' }, h('strong', `${KIND_WORDS[a.kind]}. `), KINDS[a.kind]),
        a.params.length ? h('div', { class: 'card pad' }, h('div', { class: 'section-title', style: 'margin-top:0' }, 'Parameters'), h('div', { class: 'alg-form' }, a.params.map(p => field(p.label, control(p), hint(p))))) : null,
        expectedBox,
        h('div', { class: 'card pad' }, h('div', { class: 'row', style: 'margin-bottom:8px;flex-wrap:wrap;gap:8px' }, h('div', { class: 'section-title', style: 'margin:0' }, 'Circuit'), statsBox), previewBox),
        h('div', { class: 'card pad' },
          h('div', { class: 'row', style: 'gap:12px;flex-wrap:wrap;align-items:flex-end;margin-bottom:10px' }, h('div', { class: 'section-title', style: 'margin:0;align-self:center' }, 'Run and check'),
            h('div', { style: 'margin-left:auto' }), field('Shots', shotsEl), field('Seed', seedEl), runBtn),
          resultBox));
      mount(resultBox, h('div', { class: 'small muted' }, 'Run the circuit to see the counts and whether the outcome matches what the template promises.'));
      build();
      detail.scrollTop = 0;
    }

    renderList(); renderDetail();
    return () => { disposed = true; if (running) ctx.cancelCompute(); };
  },
};
