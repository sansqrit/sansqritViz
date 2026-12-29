/** Jobs & Runs: history, multi-run side-by-side comparison, evidence passports, IBM jobs & Paper Repro Bundles (.zip). */
import { h, icon, btn, tag, table, mount, empty, select, toast, fmtMs, fmtInt, timeAgo, maturity, download, confirmDialog, modal, debounce, alertBox, css } from '../ui.js';
import * as charts from '../charts.js';
import { toParquet } from '/core/parquet.js';
import { compareRuns, buildPaperReproBundle } from '/core/repro_bundle.js';
import { circuitPreview, CANVAS_CSS } from '../circuit_canvas.js';

css('canvas', CANVAS_CSS);
const KINDS = [['', 'All kinds'], ['circuit', 'Circuit'], ['notebook', 'Notebook cell'], ['transpile', 'Transpile'], ['noise', 'Noise simulation'], ['qec', 'Error correction'], ['matrix', 'Matrix engine'], ['experiment', 'Experiment'], ['function', 'Decision function'], ['estimate', 'Resource estimate']];
const statusEl = (s) => h('span', { class: s === 'succeeded' ? 'status-ok' : s === 'failed' ? 'status-err' : 'status-run' }, s === 'succeeded' ? 'Succeeded' : s === 'failed' ? 'Failed' : s || 'Unknown');

export default {
  async mount(el, ctx, params) {
    if (params.id) return detail(el, ctx, params.id);
    let kind = '', q = '';
    const picked = new Set();
    const body = h('div', { class: 'page-scroll' });
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search runs', style: 'width:200px', 'aria-label': 'Search runs', oninput: debounce(() => { q = search.value; load(); }, 200) });
    const cmpBtn = btn('Compare selected (0)', { icon: 'chart', disabled: true, onClick: () => openCompare() });
    const updateCmp = () => { cmpBtn.textContent = `Compare selected (${picked.size})`; cmpBtn.disabled = picked.size < 2; };
    async function openCompare() {
      const ids = [...picked].slice(0, 4);
      if (ids.length < 2) return;
      try {
        const full = await Promise.all(ids.map((id) => ctx.runs.get(id)));
        const cmp = compareRuns(full);
        modal({
          title: `Side-by-Side Run Comparison (${full.length} runs)`,
          wide: true,
          body: h('div', { class: 'col', style: 'gap:12px' },
            table([
              { label: 'Run', render: (x) => h('strong', x.name) },
              { label: 'Backend', render: (x) => tag(x.backend, x.exact ? 'green' : 'orange') },
              { label: 'Status', render: (x) => statusEl(x.status) },
              { label: 'Qubits', num: true, render: (x) => (x.qubits ?? '—') },
              { label: 'Shots', num: true, render: (x) => (x.shots ? fmtInt(x.shots) : '—') },
              { label: 'Top Outcome', mono: true, key: 'topOutcome' },
              { label: 'Duration', num: true, render: (x) => fmtMs(x.durationMs) },
            ], cmp.rows, { compact: true }),
            cmp.pairwise.length ? [
              h('h4', { style: 'margin:4px 0 0' }, 'Pairwise Distribution Divergence'),
              table([
                { label: 'Run A', key: 'a' },
                { label: 'Run B', key: 'b' },
                { label: 'TVD (lower = closer)', num: true, render: (p) => p.tvd.toFixed(4) },
                { label: 'Hellinger Fidelity', num: true, render: (p) => `${(p.hellingerFidelity * 100).toFixed(2)}%` },
                { label: 'Distinct Outcomes', num: true, key: 'sharedOutcomes' },
              ], cmp.pairwise, { compact: true }),
            ] : h('div', { class: 'small muted' }, 'Select runs with measurement counts to compute pairwise Total Variation Distance and Hellinger fidelity.'),
            h('div', { class: 'grid c2' }, cmp.rows.filter((x) => x.counts).map((x) => h('div', { class: 'card pad' },
              h('div', { class: 'small', style: 'font-weight:600;margin-bottom:6px' }, `${x.name} (${x.backend})`),
              charts.countsChart(x.counts, { height: 170 }))))),
          actions: [{ label: 'Close' }],
        });
      } catch (e) { toast(e.message, 'err'); }
    }
    el.append(h('div', { class: 'page-head' }, h('h1', 'Jobs & Runs'), h('div', { class: 'toolbar', style: 'margin-left:auto' }, cmpBtn, search, select(KINDS, kind, (v) => { kind = v; load(); }), btn('', { icon: 'refresh', kind: 'ghost', title: 'Refresh', onClick: () => load() }))), body);
    const ibmCard = h('div');
    loadIbmJobs(ctx, ibmCard);
    async function load() {
      let r;
      try { r = await ctx.runs.list({ ...(kind && { kind }), ...(q && { q }), limit: 300 }); } catch (e) { mount(body, empty('warn', 'Could not load runs', e.message)); return; }
      if (!r.runs.length) return void mount(body, empty('jobs', kind || q ? 'No runs match' : 'No runs yet', 'Every circuit run, notebook cell, experiment and estimate is recorded here with the backend, seed and exactness that produced it.', btn('Open the composer', { kind: 'primary', onClick: () => ctx.nav('composer') })));
      const ok = r.runs.filter(x => x.status === 'succeeded').length;
      mount(body, h('div', { class: 'grid c4', style: 'margin-bottom:16px' },
        stat('Runs', fmtInt(r.total)), stat('Succeeded', fmtInt(ok)), stat('Failed', fmtInt(r.runs.length - ok)), stat('Latest', timeAgo(r.runs[0].startedAt))),
        h('div', { class: 'card' }, table([
          { label: '', width: '32px', render: (x) => h('input', { type: 'checkbox', checked: picked.has(x.id), 'aria-label': `Select ${x.name || x.id} for comparison`, onclick: (ev) => ev.stopPropagation(), onchange: (ev) => { if (ev.target.checked) picked.add(x.id); else picked.delete(x.id); updateCmp(); } }) },
          { label: 'Run', render: (x) => h('span', { style: 'font-weight:500' }, x.name || x.id) },
          { label: 'Kind', render: (x) => h('span', { class: 'muted' }, (KINDS.find(k => k[0] === x.kind) || [0, x.kind || ''])[1]) },
          { label: 'Backend', render: (x) => (x.backend ? tag(x.backend, x.exact ? 'green' : x.exact === false ? 'orange' : '') : '') },
          { label: 'Status', render: (x) => statusEl(x.status) },
          { label: 'Shots', num: true, render: (x) => (x.shots ? fmtInt(x.shots) : '') },
          { label: 'Duration', num: true, render: (x) => fmtMs(x.durationMs) },
          { label: 'Started', render: (x) => h('span', { class: 'muted', 'data-tip': new Date(x.startedAt).toLocaleString() }, timeAgo(x.startedAt)) },
        ], r.runs, { onRow: (x) => ctx.nav('jobs', { id: x.id }) })),
        r.total > r.runs.length ? h('div', { class: 'small muted', style: 'margin-top:8px' }, `Showing the latest ${r.runs.length} of ${r.total}.`) : null,
        h('div', { style: 'margin-top:8px' }, btn('Download these runs (.parquet)', { icon: 'download', onClick: () => {
          const types = { id: 'string', name: 'string', kind: 'string', backend: 'string', exact: 'boolean', status: 'string', shots: 'int64', durationMs: 'double', startedAt: 'string' };
          const cols = Object.keys(types);
          download('runs.parquet', toParquet(cols, r.runs.map(x => cols.map(k => (k === 'startedAt' ? new Date(x.startedAt).toISOString() : x[k] ?? null))), { types }), 'application/vnd.apache.parquet');
        } })),
        h('details', { class: 'card pad', style: 'margin-top:16px' }, h('summary', `Usage by backend (the ${r.runs.length} runs listed)`), table([
          { label: 'Backend', render: (x) => x.backend }, { label: 'Runs', num: true, render: (x) => fmtInt(x.runs) },
          { label: 'Shots', num: true, render: (x) => fmtInt(x.shots) }, { label: 'Total time', num: true, render: (x) => fmtMs(x.ms) },
        ], Object.values(r.runs.reduce((acc, x) => { const k = x.backend || 'not recorded'; const a = acc[k] || (acc[k] = { backend: k, runs: 0, shots: 0, ms: 0 }); a.runs++; a.shots += x.shots || 0; a.ms += x.durationMs || 0; return acc; }, {})).sort((a, b) => b.ms - a.ms))),
        ibmCard);
    }
    await load();
  },
};
const stat = (label, value) => h('div', { class: 'card pad' }, h('div', { class: 'small muted' }, label), h('div', { style: 'font-size:22px;font-weight:600;margin-top:2px' }, value));

/** Jobs sent to IBM Quantum from this computer: what this app knows, refreshed from IBM on demand. */
async function loadIbmJobs(ctx, el) {
  let jobs = [];
  try { jobs = await ctx.api.get('/api/v4/ibm/jobs').then((r) => r.jobs); } catch { return; }
  if (!jobs.length) return;
  const rows = h('div');
  const draw = () => mount(rows, table([
    { label: 'Job', render: (x) => h('span', { class: 'mono small' }, x.id) },
    { label: 'Machine', render: (x) => tag(x.backend || '—', 'blue') },
    { label: 'State', render: (x) => (/complete/i.test(x.state) ? tag(x.state, 'green') : /cancel|fail/i.test(x.state) ? tag(x.state, 'orange') : h('span', { class: 'status-run' }, x.state)) },
    { label: 'Shots', num: true, render: (x) => fmtInt(x.shots || 0) },
    { label: 'Sent', render: (x) => h('span', { class: 'muted', 'data-tip': new Date(x.submittedAt || 0).toLocaleString() }, timeAgo(x.submittedAt)) },
    { label: '', render: (x) => h('div', { class: 'row gap4' },
      btn('Check', { sm: true, onClick: async (e) => { e.stopPropagation(); try { const s = await ctx.api.get(`/api/v4/ibm/jobs/${x.id}`); x.state = s.state; draw(); } catch (err) { toast(err.message, 'err', 6000); } } }),
      /complete/i.test(x.state) ? btn('Counts', { sm: true, onClick: async (e) => { e.stopPropagation(); try { const r = await ctx.api.get(`/api/v4/ibm/jobs/${x.id}/results`); showCounts(x, r); } catch (err) { toast(err.message, 'err', 6000); } } })
        : btn('Cancel', { sm: true, onClick: async (e) => { e.stopPropagation(); if (!(await confirmDialog('Cancel this job', `IBM job ${x.id} is cancelled at IBM. Any hardware time already used is still charged to your account.`, 'Cancel the job', true))) return; try { await ctx.api.post(`/api/v4/ibm/jobs/${x.id}/cancel`, {}); x.state = 'Cancelled'; draw(); } catch (err) { toast(err.message, 'err', 6000); } } })) },
  ], jobs));
  const out = h('div');
  const showCounts = (job, r) => mount(out, h('div', { class: 'card pad', style: 'margin-top:10px' },
    h('div', { class: 'row gap4', style: 'margin-bottom:8px' }, h('strong', `Job ${job.id}`), tag(job.backend, 'blue'), tag(`${r.shots} shots`, ''), tag('real hardware', 'orange')),
    charts.countsChart(r.counts, { shots: r.shots })));
  draw();
  mount(el, h('div', { class: 'card', style: 'margin-top:16px' },
    h('div', { class: 'card-head' }, h('div', { class: 'row gap4' }, icon('cloud'), 'IBM Quantum jobs sent from this computer')),
    h('div', { style: 'padding:0 0 10px' }, rows),
    h('div', { style: 'padding:0 16px 14px' }, h('div', { class: 'small muted' }, 'This list is kept on this computer; “Check” asks IBM for the current state. Counts from hardware carry that machine\u2019s noise and no seed reproduces them.'), out)));
}

async function detail(el, ctx, id) {
  let r;
  try { r = await ctx.runs.get(id); } catch (e) { el.appendChild(h('div', { class: 'page-scroll' }, empty('warn', 'Run not found', e.message, btn('All runs', { onClick: () => ctx.nav('jobs') })))); return; }
  const p = r.passport || {};
  const kv = (rows) => h('div', { class: 'kv' }, rows.filter(x => x[1] !== undefined && x[1] !== null && x[1] !== '').flatMap(([k, v]) => [h('div', { class: 'muted' }, k), h('div', v)]));
  const result = r.result || {};
  const counts = result.counts && Object.keys(result.counts).length ? result.counts : null;
  el.append(h('div', { class: 'page-head' },
    h('div', { class: 'col', style: 'gap:2px' }, h('div', { class: 'crumbs' }, h('a', { href: '#/jobs' }, 'Jobs & Runs'), ' / ', r.id), h('div', { class: 'row gap4' }, h('h1', r.name || r.id), statusEl(r.status))),
    h('div', { class: 'toolbar', style: 'margin-left:auto' },
      r.circuit && btn('Open circuit in Composer', { icon: 'circuit', onClick: () => { ctx.store.set('handoff', { circuit: r.circuit, from: 'jobs', at: Date.now() }); ctx.nav('composer', { from: 'jobs' }); } }),
      r.path && btn('Open source file', { icon: 'file', onClick: () => ctx.openFile(r.path) }),
      btn('Export Repro Bundle (.zip)', { icon: 'download', kind: 'primary', title: 'Download a reproducible paper bundle with QASM, counts CSV, passport, BibTeX & Python script', onClick: () => { const b = buildPaperReproBundle(r); download(b.filename, b.bytes, 'application/zip'); toast(`Exported ${b.entries.length} files in ${b.filename}`, 'ok'); } }),
      btn('Download record', { icon: 'download', onClick: () => download(`${r.id}.json`, JSON.stringify(r, null, 2), 'application/json') }),
      btn('Delete', { icon: 'trash', kind: 'danger', onClick: async () => { if (await confirmDialog('Delete run record', 'This permanently deletes the stored record of this run. It cannot be undone.', 'Delete', true)) { try { await ctx.runs.remove(r.id); toast('Run deleted'); ctx.nav('jobs'); } catch (e) { toast(e.message, 'err'); } } } }))),
    h('div', { class: 'page-scroll' }, h('div', { style: 'max-width:1100px' },
      r.error ? alertBox('err', h('strong', 'Error: '), String(r.error)) : null,
      h('div', { class: 'grid c2', style: 'align-items:start;margin-top:4px' },
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('passport'), 'Evidence passport'), h('div', { style: 'padding:12px 16px' },
          kv([['Backend that ran', p.backend || r.backend], ['Engine', p.engine === 'python' ? 'Python (Sansqrit SDK)' : p.engine === 'js' ? 'JavaScript (in the browser)' : p.engine],
            ['Exactness', p.exact === undefined && r.exact === undefined ? undefined : maturity((p.exact ?? r.exact) ? 'exact' : 'approximate')], ['Seed', p.seed ?? r.seed], ['Shots', (p.shots ?? r.shots) ? fmtInt(p.shots ?? r.shots) : undefined],
            ['Runtime', fmtMs(p.runtimeMs ?? r.durationMs)], ['Classical baseline', p.baseline], ['Gap to baseline', p.gap], ['Cost', p.cost === 0 ? 'None (local)' : p.cost], ['Fallback used', p.fallbackUsed === undefined ? undefined : p.fallbackUsed ? 'Yes' : 'No'],
            ['Versions', p.versions ? Object.entries(p.versions).map(([k, v]) => `${k} ${v}`).join(' · ') : undefined]]),
          p.verdict ? h('div', { class: 'alert', style: 'margin-top:12px' }, icon('info'), h('div', { class: 'grow small' }, p.verdict)) : null,
          (p.notes || []).length ? h('ul', { class: 'small muted', style: 'margin:8px 0 0 18px' }, p.notes.map(n => h('li', n))) : null,
          !r.passport ? h('div', { class: 'small muted' }, 'This run was recorded without a passport.') : null)),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('info'), 'Run details'), h('div', { style: 'padding:12px 16px' },
          kv([['Run ID', h('span', { class: 'mono' }, r.id)], ['Kind', r.kind], ['Started', new Date(r.startedAt).toLocaleString()], ['Duration', fmtMs(r.durationMs)], ['Qubits', r.qubits], ['Source', r.path || (typeof r.source === 'string' ? r.source : undefined)]])))),
      counts ? h('div', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'card-head' }, icon('chart'), 'Measurement counts'), h('div', { style: 'padding:12px 16px;overflow:auto' }, charts.countsChart(counts, { height: 220 }))) : null,
      r.circuit && r.circuit.ops ? h('div', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'card-head' }, icon('circuit'), 'Circuit'), h('div', { style: 'padding:8px 12px' }, r.circuit.ops.length <= 400 ? circuitPreview(r.circuit) : h('div', { class: 'small muted' }, `${r.circuit.ops.length} operations on ${r.circuit.qubits} qubits (too large to draw here).`))) : null,
      Object.keys(result).length ? h('div', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'card-head' }, icon('code'), 'Result data'), h('pre', { class: 'code-block', style: 'margin:0;border:0;max-height:360px;overflow:auto' }, JSON.stringify(result, null, 2).slice(0, 60000))) : null)));
}
