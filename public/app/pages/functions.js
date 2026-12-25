/**
 * Decision Functions: front end for the Sansqrit SDK function registry (through the Python kernel bridge),
 * plus the SDK roadmap (feature catalog) and the SDK doctor.
 *
 * Kernel ops used: functions, describe, plan, run_function, generate_code, evidence_pack,
 * catalog_summary, catalog_rows, doctor, tariffs. Everything shown comes from the SDK replies verbatim.
 */
import { h, icon, btn, tag, table, tabs, mount, empty, select, toggle, field, toast, spinner, alertBox, maturity, download, copyText, debounce, fmtMs, fmtInt, fmtNum, css, splitter } from '../ui.js';
import { createEditor } from '../editor.js';

css('functions', `
.fn-list{display:flex;flex-direction:column;min-height:0;height:100%}
.fn-filters{padding:10px 12px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:8px}
.fn-items{overflow:auto;flex:1;min-height:0}
.fn-item{display:block;width:100%;text-align:left;background:none;border:0;border-bottom:1px solid var(--border);padding:8px 12px;cursor:pointer;color:var(--text);font:inherit}
.fn-item:hover,.fn-item:focus-visible{background:var(--bg2)}
.fn-item.sel{background:var(--bg3);box-shadow:inset 3px 0 0 var(--primary)}
.fn-item .fn-name{font-family:var(--mono);font-size:12px;font-weight:600}
.fn-item .fn-title{font-size:12px;color:var(--text2);margin-top:2px}
.fn-detail{padding:16px 20px;overflow:auto;height:100%}
.fn-detail .card{margin-top:14px}
.fn-pad{padding:12px 16px}
.fn-pre{margin:0;padding:10px 12px;background:var(--bg2);border:1px solid var(--border);border-radius:6px;font-family:var(--mono);font-size:12px;white-space:pre-wrap;word-break:break-word;max-height:360px;overflow:auto}
.fn-verdict{font-size:14px;font-weight:600}
.fn-check{display:flex;gap:8px;align-items:flex-start;font-size:12px;padding:3px 0}
.fn-inputs{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.fn-ed{border:1px solid var(--border);border-radius:6px;overflow:hidden}
`);

const MATURITY_COLOR = { production: 'green', beta: 'blue', educational: 'orange' };
const matTag = (m) => (m ? tag(m, MATURITY_COLOR[m] || '') : null);
const errOf = (e) => (e && e.data && e.data.error) || { message: (e && e.message) || String(e) };
const kv = (rows) => h('div', { class: 'kv' }, rows.filter(x => x[1] !== undefined && x[1] !== null && x[1] !== '').flatMap(([k, v]) => [h('div', { class: 'muted' }, k), h('div', typeof v === 'number' || typeof v === 'boolean' ? String(v) : v)]));
const show = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const pre = (text) => h('pre', { class: 'fn-pre' }, text);
const isNested = (inp) => /array|list|dict|object|matrix|table|map|edges|json/i.test(String(inp.type || '')) || (inp.default !== null && typeof inp.default === 'object');

/** Typed SDK / bridge error, shown as the SDK wrote it. */
function errorBox(e, extra) {
  const x = errOf(e);
  return alertBox('err', h('div', { class: 'grow' },
    h('div', h('strong', [x.type, x.code].filter(Boolean).join(' · ') || 'Error'), x.type || x.code ? ': ' : ' ', x.message || ''),
    x.hint ? h('div', { class: 'small', style: 'margin-top:4px' }, x.hint) : null,
    extra || null));
}

/** Rows of plain objects → table; anything else → JSON. */
function dataView(value) {
  if (Array.isArray(value) && value.length && value.every(r => r && typeof r === 'object' && !Array.isArray(r))) {
    const cols = [];
    for (const r of value.slice(0, 200)) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
    return h('div', { style: 'overflow:auto' }, table(cols.map(k => ({ label: k, render: (r) => show(r[k]), num: value.every(r => typeof r[k] === 'number') })), value.slice(0, 200), { compact: true }),
      value.length > 200 ? h('div', { class: 'small muted', style: 'padding:6px 12px' }, `Showing 200 of ${value.length} rows.`) : null);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const flat = Object.entries(value).filter(([, v]) => v === null || typeof v !== 'object' || (Array.isArray(v) && v.every(i => i === null || typeof i !== 'object')));
    const nested = Object.entries(value).filter(([k]) => !flat.some(f => f[0] === k));
    return h('div', flat.length ? h('div', { class: 'fn-pad' }, kv(flat.map(([k, v]) => [k, h('span', { class: 'mono small' }, show(v))]))) : null,
      nested.map(([k, v]) => h('div', h('div', { class: 'small muted', style: 'padding:6px 16px 0' }, k), Array.isArray(v) ? dataView(v) : h('div', { class: 'fn-pad' }, pre(JSON.stringify(v, null, 2).slice(0, 40000))))));
  }
  return h('div', { class: 'fn-pad' }, pre(JSON.stringify(value, null, 2)));
}

export default {
  async mount(el, ctx, params) {
    let alive = true;
    let tab = ['functions', 'roadmap', 'doctor'].includes(params.tab) ? params.tab : 'functions';
    let hello = null;
    const body = h('div', { style: 'flex:1;min-height:0;display:flex;flex-direction:column' });
    const kernelBadge = h('span', { class: 'small muted' });
    const tabBar = tabs([['functions', 'Functions'], ['roadmap', 'SDK roadmap'], ['doctor', 'Doctor']], tab, (t) => { tab = t; render(); });
    el.append(h('div', { class: 'page-head' }, h('h1', 'Decision Functions'), tabBar,
      h('div', { class: 'toolbar', style: 'margin-left:auto' }, kernelBadge, btn('Python settings', { icon: 'python', kind: 'ghost', sm: true, onClick: () => ctx.nav('compute', { tab: 'python' }) }))), body);

    const call = (op, args, timeoutMs) => ctx.py.call(op, args || {}, timeoutMs);

    async function kernelStatus() {
      const r = await ctx.py.status();
      return (r && r.status && typeof r.status === 'object') ? r.status : r;
    }

    /** Gate: resolves true when the kernel is ready; otherwise renders the right state and returns false. */
    async function gate(autostart) {
      let st = null;
      try { st = await kernelStatus(); } catch (e) { mount(body, h('div', { class: 'page-scroll' }, errorBox(e, compLink()))); return false; }
      if (st && (st.state === 'ready' || st.state === 'busy')) { hello = st.hello; badge(st); return true; }
      if (st && st.state === 'starting') { mount(body, h('div', { class: 'page-scroll' }, h('div', { class: 'row gap4' }, spinner(), 'The Python kernel is starting…'))); setTimeout(() => alive && render(), 1500); return false; }
      if (autostart) {
        mount(body, h('div', { class: 'page-scroll' }, h('div', { class: 'row gap4' }, spinner(), 'Starting the Python kernel…')));
        try { await ctx.ensureKernel(); st = await kernelStatus(); hello = st.hello; badge(st); return true; } catch (e) {
          let last = null; try { last = (await kernelStatus()).lastError; } catch { /* status itself failed */ }
          if (alive) mount(body, h('div', { class: 'page-scroll' }, h('div', { style: 'max-width:760px' },
            alertBox('err', h('div', { class: 'grow' }, h('strong', 'The Python kernel could not start. '), (last && last.message) || errOf(e).message || '',
              last && last.hint ? h('div', { class: 'small', style: 'margin-top:4px' }, last.hint) : null,
              last && last.stderr ? pre(last.stderr) : null, compLink())),
            btn('Try again', { icon: 'refresh', onClick: () => render(true) }))));
          return false;
        }
      }
      badge(st);
      const failed = st && st.state === 'error';
      mount(body, h('div', { class: 'page-scroll' }, empty('python', failed ? 'The Python kernel is not available' : 'The Python kernel is not running',
        failed ? ((st.lastError && st.lastError.message) || 'It stopped with an error.') : 'Decision functions run in the Sansqrit Python SDK. Start the kernel to list and run them.',
        h('div', { class: 'row gap4', style: 'justify-content:center' }, btn('Start Python kernel', { kind: 'primary', icon: 'play', onClick: () => render(true) }), btn('Python settings', { onClick: () => ctx.nav('compute', { tab: 'python' }) })))));
      return false;
    }
    const compLink = () => h('div', { class: 'small', style: 'margin-top:6px' }, h('a', { href: '#/compute?tab=python' }, 'Open Compute → Python'), ' to choose an interpreter that has numpy and scipy.');
    function badge(st) {
      const v = st && st.hello && st.hello.versions;
      mount(kernelBadge, st && st.hello ? `Sansqrit SDK ${v.sansqrit || '?'} · Python ${v.python}` : `Kernel: ${(st && st.state) || 'unknown'}`);
    }
    function degradedBox() {
      const d = (hello && hello.degraded) || [];
      if (!d.length) return null;
      return alertBox('warn', h('div', { class: 'grow' }, h('strong', 'The kernel is running in degraded mode. '), 'Some SDK features are unavailable with this interpreter:',
        h('ul', { class: 'small', style: 'margin:6px 0 0 18px' }, d.map(x => h('li', h('strong', x.feature), ': ', x.error || '', x.impact ? h('span', { class: 'muted' }, ` (affects: ${x.impact})`) : null, x.hint ? h('div', { class: 'muted' }, x.hint) : null))),
        compLink()));
    }

    async function render(autostart) {
      if (!alive) return;
      tabBar.setActive(tab);
      if (!(await gate(autostart))) return;
      if (!alive) return;
      if (tab === 'functions') return functionsTab();
      if (tab === 'roadmap') return roadmapTab();
      return doctorTab();
    }

    // ── Functions ───────────────────────────────────────────────────────────────
    const sel = { name: params.name || ctx.store.get('functions.last', null) };
    const filters = { query: '', domain: '', maturity: '' };

    async function functionsTab() {
      const items = h('div', { class: 'fn-items' });
      const count = h('div', { class: 'small muted' });
      const detail = h('div', { class: 'fn-detail' });
      const domainSel = h('span');
      const search = h('input', { class: 'input', type: 'search', placeholder: 'Search functions', 'aria-label': 'Search functions', oninput: debounce(() => { filters.query = search.value; load(); }, 200), value: filters.query });
      const left = h('div', { class: 'fn-list' }, h('div', { class: 'fn-filters' }, search,
        h('div', { class: 'row gap4' }, domainSel, select([['', 'Any maturity'], ['production', 'Production'], ['beta', 'Beta'], ['educational', 'Educational']], filters.maturity, (v) => { filters.maturity = v; load(); })), count), items);
      const warn = degradedBox();
      mount(body, warn ? h('div', { style: 'padding:10px 16px 0' }, warn) : null,
        h('div', { style: 'flex:1;min-height:0;display:flex' }, splitter(left, detail, { size: 340, fixed: 'a', min: 240, key: 'functions.split' })));
      let domainsBuilt = false;

      async function load() {
        mount(items, h('div', { class: 'fn-pad row gap4' }, spinner(), 'Loading…'));
        let r;
        try { r = await call('functions', { query: filters.query, ...(filters.domain && { domain: filters.domain }), ...(filters.maturity && { maturity: filters.maturity }) }); } catch (e) { mount(items, h('div', { class: 'fn-pad' }, errorBox(e))); mount(count, ''); return; }
        if (!alive) return;
        if (!domainsBuilt) {
          domainsBuilt = true;
          mount(domainSel, select([['', 'All domains'], ...Object.entries(r.domains || {}).map(([d, n]) => [d, `${d} (${n})`])], filters.domain, (v) => { filters.domain = v; load(); }));
        }
        mount(count, `${fmtInt(r.total)} of ${fmtInt(r.registered)} registered functions`);
        if (!r.functions.length) return void mount(items, empty('search', 'No functions match', 'Change the search or the filters.'));
        mount(items, r.functions.map(f => h('button', { class: ['fn-item', f.name === sel.name && 'sel'], 'data-name': f.name, onclick: () => pick(f.name) },
          h('div', { class: 'row gap4' }, h('span', { class: 'fn-name ellipsis grow' }, f.name), f.available === false ? tag('unavailable', 'red') : null),
          h('div', { class: 'fn-title' }, f.title || ''),
          h('div', { class: 'row gap4', style: 'margin-top:4px' }, tag(f.domain || ''), matTag(f.maturity), (f.modes || []).includes('simulator') ? tag('simulator mode', 'purple') : null))));
        if (!sel.name && r.functions.length) pick(r.functions[0].name);
      }
      function pick(name) {
        sel.name = name; ctx.store.set('functions.last', name);
        for (const b of items.querySelectorAll('.fn-item')) b.classList.toggle('sel', b.getAttribute('data-name') === name);
        showFunction(detail, name);
      }
      mount(detail, empty('algo', 'Choose a function', 'Pick a decision function on the left to see its inputs, plan it and run it.'));
      await load();
      if (sel.name) showFunction(detail, sel.name);
    }

    async function showFunction(detail, name) {
      mount(detail, h('div', { class: 'row gap4' }, spinner(), `Loading ${name}…`));
      let m;
      try { m = await call('describe', { name }); } catch (e) { if (sel.name === name) mount(detail, errorBox(e)); return; }
      if (!alive || sel.name !== name) return;
      const saved = ctx.store.get(`functions.inputs.${name}`, {});
      const getters = [];
      const inputEls = (m.inputs || []).map((inp) => {
        const start = saved[inp.name] !== undefined ? saved[inp.name] : (inp.default !== null && inp.default !== undefined ? (typeof inp.default === 'string' ? inp.default : JSON.stringify(inp.default)) : '');
        let control, read, write;
        if (isNested(inp)) {
          const ed = createEditor({ value: start, language: 'json', minLines: 2, maxLines: 10, placeholder: 'JSON, for example [1, 2, 3]' });
          control = h('div', { class: 'fn-ed' }, ed.el); read = () => ed.getValue(); write = (v) => ed.setValue(v);
        } else {
          const i = h('input', { class: 'input', value: start, placeholder: inp.required ? 'required' : 'optional', 'aria-label': inp.name });
          control = i; read = () => i.value; write = (v) => { i.value = v; };
        }
        getters.push([inp, read, write]);
        return field(`${inp.name}${inp.required ? ' *' : ''}`, control, [inp.type, inp.unit && `unit: ${inp.unit}`, inp.description].filter(Boolean).join(' · '));
      });
      function collect() {
        const inputs = {}, raw = {};
        for (const [inp, read] of getters) {
          const text = String(read()).trim();
          raw[inp.name] = text;
          if (text === '') { if (inp.required) throw new Error(`Input "${inp.name}" is required.`); continue; }
          try { inputs[inp.name] = JSON.parse(text); } catch {
            if (isNested(inp)) throw new Error(`Input "${inp.name}" is not valid JSON.`);
            inputs[inp.name] = text;
          }
        }
        ctx.store.set(`functions.inputs.${name}`, raw);
        return inputs;
      }
      // the manifest's own example (from the SDK): an inputs object, or {inputs:{…}}, or a code string
      const exObj = m.example && typeof m.example === 'object' ? (m.example.inputs && typeof m.example.inputs === 'object' ? m.example.inputs : m.example) : null;
      const exKeys = exObj ? getters.filter(([inp]) => exObj[inp.name] !== undefined) : [];
      const fillExample = () => { for (const [inp, , write] of exKeys) { const v = exObj[inp.name]; write(typeof v === 'string' ? v : JSON.stringify(v)); } };
      const exampleBtn = exKeys.length ? btn('Fill with the SDK example', { icon: 'wand', sm: true, kind: 'ghost', onClick: fillExample }) : null;
      if (exKeys.length && !Object.keys(saved).length) fillExample();
      const opts = { mode: '', solver: '', seed: '', store: false };
      const seedIn = h('input', { class: 'input', type: 'number', style: 'width:110px', placeholder: 'none', 'aria-label': 'Seed', oninput: () => { opts.seed = seedIn.value; } });
      const runOptions = () => ({ ...(opts.mode && { mode: opts.mode }), ...(opts.solver && { solver: opts.solver }), ...(opts.seed !== '' && { seed: Number(opts.seed) }) });
      const out = h('div');
      const planBtn = btn('Plan (dry run)', { icon: 'eye', onClick: () => doPlan() });
      const runBtn = btn('Run', { icon: 'play', kind: 'primary', onClick: () => doRun() });
      let busy = false;
      const setBusy = (b) => { busy = b; planBtn.disabled = b; runBtn.disabled = b; };

      async function doPlan() {
        if (busy) return;
        let inputs; try { inputs = collect(); } catch (e) { toast(e.message, 'err'); return; }
        setBusy(true); mount(out, h('div', { class: 'row gap4', style: 'margin-top:14px' }, spinner(), 'Planning (nothing is executed)…'));
        try { const p = await call('plan', { name, inputs, ...runOptions() }); if (alive && sel.name === name) mount(out, planCard(p)); }
        catch (e) { if (alive && sel.name === name) mount(out, h('div', { style: 'margin-top:14px' }, errorBox(e))); }
        setBusy(false);
      }
      async function doRun() {
        if (busy) return;
        let inputs; try { inputs = collect(); } catch (e) { toast(e.message, 'err'); return; }
        setBusy(true); mount(out, h('div', { class: 'row gap4', style: 'margin-top:14px' }, spinner(), 'Running in the Python kernel… Simulator runs can take tens of seconds.',
          btn('Stop', { icon: 'stop', sm: true, kind: 'danger', title: 'Stops the run by restarting the Python kernel. Notebook variables held in the kernel are lost.', onClick: () => ctx.py.interrupt().catch((e) => toast(e.message, 'err')) })));
        const startedAt = new Date().toISOString(), t0 = performance.now();
        let plan = null;
        try { plan = await call('plan', { name, inputs, ...runOptions() }); } catch { /* the run itself reports the problem */ }
        try {
          const r = await call('run_function', { name, inputs, ...runOptions(), store: !!opts.store }, 10 * 60 * 1000);
          const p = r.passport || {};
          // exactness comes from the SDK plan's resources.exact; left unset when the plan did not say
          const exact = plan && plan.resources && typeof plan.resources.exact === 'boolean' ? plan.resources.exact : undefined;
          ctx.recordRun({
            name, kind: 'function', source: 'functions', backend: p.solver || r.status, exact, status: r.ok === false ? 'failed' : 'succeeded',
            startedAt, durationMs: performance.now() - t0, seed: p.seed ?? undefined,
            result: { status: r.status, objective: r.objective, feasible: r.feasible, solution: r.solution, passport: p, job_id: r.job_id, inputs },
            passport: ctx.passport({ engine: 'python', backend: p.solver, exact, seed: p.seed ?? undefined, runtimeMs: p.runtime_seconds != null ? p.runtime_seconds * 1000 : r.elapsed_ms,
              baseline: p.baseline_solver ? `${p.baseline_solver}${p.baseline_objective != null ? ` (objective ${p.baseline_objective})` : ''}` : undefined, gap: p.gap_to_baseline ?? undefined,
              cost: p.cost ? p.cost.amount : undefined, verdict: p.verdict, versions: { sansqrit: hello && hello.sdk && hello.sdk.version } }),
          });
          if (alive && sel.name === name) mount(out, plan ? planCard(plan, true) : null, resultView(r, name, inputs));
        } catch (e) {
          const x = errOf(e);
          ctx.recordRun({ name, kind: 'function', source: 'functions', backend: 'sansqrit-sdk', status: 'failed', startedAt, durationMs: performance.now() - t0, error: [x.type, x.code, x.message].filter(Boolean).join(': '), result: { inputs },
            passport: ctx.passport({ engine: 'python', backend: 'none (failed)', versions: { sansqrit: hello && hello.sdk && hello.sdk.version } }) });
          const storeNote = opts.store && /FileNotFound|artifacts|No such file/i.test(`${x.type} ${x.message}`)
            ? h('div', { class: 'small', style: 'margin-top:6px' }, 'Storing the result failed: the SDK writes artifacts under data/sansqrit_home, and on Windows that path is too long when the project sits in a deep folder. Turn "Store as job" off, or move the project to a shorter path.') : null;
          if (alive && sel.name === name) mount(out, h('div', { style: 'margin-top:14px' }, errorBox(e, storeNote)));
        }
        setBusy(false);
      }

      mount(detail,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, h('h2', { class: 'mono', style: 'margin:0;font-size:16px' }, m.name), tag(m.domain || ''), matTag(m.maturity), m.available === false ? tag('unavailable here', 'red') : null, h('span', { class: 'small muted' }, `v${m.version || '?'}`)),
        h('div', { style: 'margin-top:6px' }, m.title || ''),
        m.description && m.description !== m.title ? h('div', { class: 'small muted', style: 'margin-top:4px' }, m.description) : null,
        m.limitations ? alertBox('warn', h('div', { class: 'grow small' }, h('strong', 'Limitations (from the SDK): '), m.limitations)) : null,
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('info'), 'About this function'), h('div', { class: 'fn-pad' }, kv([
          ['Maturity', m.maturity], ['Modes', (m.modes || []).join(', ')], ['Default mode', m.default_mode], ['Solvers', (m.solvers || []).join(', ')],
          ['Classical baseline', (m.modes || []).includes('classical') ? 'Runs classically first; the plan names the baseline solver used for comparison.' : 'No classical mode is declared for this function.'],
          ['Outputs', (m.outputs || []).join(', ')], ['Extras needed', (m.extras || []).join(', ')], ['Register IDs', (m.register_ids || []).join(', ')], ['Keywords', (m.keywords || []).join(', ')]]))),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('sliders'), 'Inputs', h('span', { class: 'small muted', style: 'margin-left:8px;font-weight:400' }, 'Numbers, text, or JSON. Fields marked * are required.'), exampleBtn ? h('span', { style: 'margin-left:auto' }, exampleBtn) : null),
          h('div', { class: 'fn-pad' }, typeof m.example === 'string' && m.example ? h('div', { style: 'margin-bottom:12px' }, h('div', { class: 'small muted' }, 'Example from the SDK'), pre(m.example)) : null,
inputEls.length ? h('div', { class: 'fn-inputs' }, inputEls) : h('div', { class: 'muted small' }, 'This function declares no inputs.'),
            h('div', { class: 'row gap4', style: 'margin-top:14px;flex-wrap:wrap;align-items:flex-end' },
              field('Mode', select([['', `Default (${m.default_mode || 'auto'})`], ['auto', 'auto'], ...(m.modes || []).map(x => [x, x])], '', (v) => { opts.mode = v; })),
              field('Solver', select([['', 'Chosen by the planner'], ...(m.solvers || []).map(x => [x, x])], '', (v) => { opts.solver = v; })),
              field('Seed', seedIn),
              field('Store as job', h('span', { 'data-tip': 'Saves the result and passport in the SDK job store (data/sansqrit_home). Off by default: on Windows this fails when the project folder path is very long.' }, toggle(false, (v) => { opts.store = v; }))),
              h('div', { class: 'row gap4', style: 'margin-left:auto' }, planBtn, runBtn)),
            h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Plan first: it shows which solver would run, why, the resources and the cost, without executing anything.'))),
        out);
    }

    function planCard(p, compact) {
      const c = p.cost || {}, r = p.resources || {};
      return h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('eye'), compact ? 'Plan that was used' : 'Plan (dry run, nothing executed)', p.available === false ? tag('not available', 'red') : tag('eligible to run', 'green')),
        h('div', { class: 'fn-pad' }, kv([
          ['Mode', p.mode], ['Solver chosen', p.solver], ['Classical baseline', p.baseline_solver], ['Why', (p.reasons || []).join('; ')],
          ['Quantum path', p.quantum_path === null || p.quantum_path === undefined ? 'None: this plan is classical only' : show(p.quantum_path)],
          ['Resources', [r.variables != null && `${r.variables} variables`, r.constraints != null && `${r.constraints} constraints`, r.qubits ? `${r.qubits} qubits` : null, r.representation, r.memory_bytes != null && `${fmtInt(r.memory_bytes)} bytes`, r.exact === true ? 'exact' : r.exact === false ? 'not exact' : null].filter(Boolean).join(' · ')],
          ['Resource notes', r.notes], ['Cost', c.amount != null ? `${c.amount} ${c.currency || ''} (${c.basis || ''})` : undefined], ['Approval required', c.approval_required === undefined ? undefined : c.approval_required ? 'Yes' : 'No'],
          ['Tariff source', c.tariff_source ? `${c.tariff_source}${c.tariff_date ? ` (read ${c.tariff_date})` : ''}` : undefined]]),
        (p.warnings || []).length ? alertBox('warn', h('ul', { class: 'small', style: 'margin:0 0 0 16px' }, p.warnings.map(w => h('li', show(w))))) : null,
        !compact && p.explain ? h('div', { style: 'margin-top:10px' }, h('div', { class: 'small muted' }, 'Explanation from the SDK'), pre(p.explain)) : null));
    }

    function resultView(r, name, inputs) {
      const p = r.passport || {};
      const quantumRan = p.executed_mode && p.executed_mode !== 'classical';
      const plain = !quantumRan
        ? 'This result was produced by a classical solver. No quantum or simulator path was used.'
        : (p.gap_to_baseline != null && p.baseline_solver ? `A ${p.executed_mode} path ran (${p.solver}). Its gap to the classical baseline ${p.baseline_solver} is ${p.gap_to_baseline}${p.gap_to_baseline > 0 ? ': the classical baseline did at least as well.' : '.'}` : `A ${p.executed_mode} path ran (${p.solver}).`);
      const extra = h('div');
      const codeBtn = btn('Generated code', { icon: 'code', onClick: async () => {
        mount(extra, h('div', { class: 'row gap4' }, spinner(), 'Generating…'));
        try { const g = await call('generate_code', { name, inputs }); mount(extra, h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('code'), 'Generated Python code', h('span', { style: 'margin-left:auto' }, btn('Copy', { icon: 'copy', sm: true, kind: 'ghost', onClick: () => { copyText(g.code); toast('Copied'); } }))), h('div', { class: 'fn-pad' }, pre(g.code)))); }
        catch (e) { mount(extra, errorBox(e)); }
      } });
      const pack = async (format, ext, mime) => {
        try { const e = await call('evidence_pack', { result_id: r.result_id, format }); download(`${name.replace(/[^\w.-]+/g, '_')}_evidence.${ext}`, e.text, mime); }
        catch (e) { mount(extra, errorBox(e)); }
      };
      return h('div',
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('passport'), 'Evidence passport', p.verified === true ? tag('verified', 'green') : p.verified === false ? tag('not verified', 'orange') : null, p.fallback_used ? tag('fallback used', 'orange') : null, matTag(p.maturity),
          h('span', { style: 'margin-left:auto' }, maturity(quantumRan ? 'simulated' : 'classical'))),
          h('div', { class: 'fn-pad' },
            p.verdict ? h('div', { class: 'fn-verdict' }, p.verdict) : null,
            h('div', { class: 'small', style: 'margin:6px 0 12px' }, plain),
            kv([['Solver that ran', p.solver], ['Solver status', p.solver_status], ['Requested mode', p.requested_mode], ['Executed mode', p.executed_mode],
              ['Objective', p.objective], ['Classical baseline', p.baseline_solver], ['Baseline objective', p.baseline_objective], ['Gap to baseline', p.gap_to_baseline],
              ['Verified', p.verified === undefined ? undefined : p.verified ? 'Yes' : 'No'], ['Seed', p.seed === null ? 'None' : p.seed], ['Runtime', p.runtime_seconds != null ? fmtMs(p.runtime_seconds * 1000) : undefined],
              ['Cost', p.cost ? `${p.cost.amount} ${p.cost.currency || ''} (${p.cost.basis || ''})` : undefined], ['Data egress', p.data_egress], ['Fallback used', p.fallback_used === undefined ? undefined : p.fallback_used ? 'Yes' : 'No'],
              ['Input hash', p.input_hash ? h('span', { class: 'mono small' }, p.input_hash) : undefined], ['Versions', p.versions ? Object.entries(p.versions).map(([k, v]) => `${k} ${v}`).join(' · ') : undefined],
              ['Created', p.created_at], ['Job', r.job_id], ['Artifacts', (p.artifact_ids || []).join(', ')]]),
            (p.checks || []).length ? h('div', { style: 'margin-top:12px' }, h('div', { class: 'small muted' }, 'Checks'), p.checks.map(c => h('div', { class: 'fn-check' }, h('span', { class: c.passed ? 'status-ok' : 'status-err' }, c.passed ? 'Passed' : 'Failed'), h('span', h('strong', c.name), c.detail ? `: ${c.detail}` : '')))) : null)),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('check'), 'Result', tag(r.status || '', r.ok === false ? 'red' : 'green'), r.feasible === false ? tag('infeasible', 'red') : null),
          h('div', { class: 'fn-pad' }, kv([['Status', r.status], ['Objective', r.objective === null || r.objective === undefined ? undefined : typeof r.objective === 'number' ? fmtNum(r.objective, 6) : show(r.objective)], ['Feasible', r.feasible === undefined || r.feasible === null ? undefined : r.feasible ? 'Yes' : 'No']]),
            r.summary ? pre(r.summary) : null, r.error ? alertBox('err', show(r.error)) : null,
            (r.warnings || []).length ? alertBox('warn', h('ul', { class: 'small', style: 'margin:0 0 0 16px' }, r.warnings.map(w => h('li', `${w.category}: ${w.message}`)))) : null)),
        r.solution !== null && r.solution !== undefined ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('table'), 'Solution'), dataView(r.solution)) : null,
        r.report && Object.keys(r.report).length ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('chart'), 'Report'), dataView(r.report)) : null,
        r.quantum ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('circuit'), 'Quantum comparison'), dataView(r.quantum)) : null,
        h('div', { class: 'row gap4', style: 'margin-top:14px;flex-wrap:wrap' }, codeBtn,
          btn('Evidence pack (Markdown)', { icon: 'download', onClick: () => pack('markdown', 'md', 'text/markdown') }),
          btn('Evidence pack (HTML)', { icon: 'download', onClick: () => pack('html', 'html', 'text/html') }),
          btn('Evidence pack (JSON)', { icon: 'download', onClick: () => pack('json', 'json', 'application/json') }),
          btn('Download result JSON', { icon: 'download', kind: 'ghost', onClick: () => download(`${name.replace(/[^\w.-]+/g, '_')}_result.json`, JSON.stringify(r, null, 2), 'application/json') })),
        h('div', { style: 'margin-top:12px' }, extra));
    }

    // ── SDK roadmap (feature catalog) ─────────────────────────────────────────────
    async function roadmapTab() {
      const f = { query: '', status: '', priority: '', layer: '', offset: 0, limit: 50 };
      const head = h('div'), list = h('div'), pager = h('div', { class: 'row gap4', style: 'margin-top:10px' });
      mount(body, h('div', { class: 'page-scroll' }, head, list, pager));
      mount(head, h('div', { class: 'row gap4' }, spinner(), 'Loading the SDK catalog…'));
      let s;
      try { s = await call('catalog_summary'); } catch (e) { mount(head, errorBox(e)); return; }
      if (!alive) return;
      const opt = (facet, any) => [['', any], ...Object.entries((s.facets && s.facets[facet]) || {}).filter(([k]) => k !== '').map(([k, n]) => [k, `${k} (${n})`])];
      const search = h('input', { class: 'input', type: 'search', placeholder: 'Search features, APIs, notes', style: 'width:280px', 'aria-label': 'Search the catalog', oninput: debounce(() => { f.query = search.value; f.offset = 0; load(); }, 250) });
      const by = (s.summary && s.summary.by_status) || {};
      mount(head,
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, `The SDK's own feature catalog: ${fmtInt(s.total_rows)} rows (${fmtInt(s.summary.rows)} register rows and ${fmtInt(s.summary.gaps)} architecture gaps), with the status the SDK reports for each. Read from sansqrit.catalog; nothing here is edited by this app.`),
        h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `Register rows by status (${fmtInt(s.summary.rows)} rows; architecture gaps are counted in the filters below)`),
        h('div', { class: 'grid auto', style: 'margin-bottom:14px' }, Object.entries(by).map(([k, n]) => h('div', { class: 'card pad' }, h('div', { class: 'small muted' }, k), h('div', { style: 'font-size:20px;font-weight:600' }, fmtInt(n))))),
        h('div', { class: 'toolbar', style: 'margin-bottom:10px;flex-wrap:wrap' }, search,
          select(opt('status', 'Any status'), '', (v) => { f.status = v; f.offset = 0; load(); }), select(opt('priority', 'Any priority'), '', (v) => { f.priority = v; f.offset = 0; load(); }), select(opt('layer', 'Any layer'), '', (v) => { f.layer = v; f.offset = 0; load(); })));
      const statusColor = { available: 'green', available_0_3: 'green', partial: 'orange', partial_0_3: 'orange', not_available: 'red', out_of_package: '' };
      async function load() {
        let r;
        try { r = await call('catalog_rows', { query: f.query, offset: f.offset, limit: f.limit, ...(f.status && { status: f.status }), ...(f.priority && { priority: f.priority }), ...(f.layer && { layer: f.layer }) }); } catch (e) { mount(list, errorBox(e)); return; }
        if (!alive) return;
        mount(list, h('div', { class: 'card' }, table([
          { label: 'ID', mono: true, width: 90, key: 'id' },
          { label: 'Feature', render: (x) => h('div', h('div', x.feature), x.note ? h('div', { class: 'small muted' }, x.note) : null) },
          { label: 'Status', render: (x) => tag(x.status, statusColor[x.status] || '') }, { label: 'Priority', key: 'priority' }, { label: 'Layer', render: (x) => h('span', { class: 'small' }, x.layer) }, { label: 'Release', render: (x) => h('span', { class: 'small' }, x.release) },
        ], r.rows, { compact: true, empty: 'No catalog rows match.', onRow: (x) => ctx.ui.modal({ title: `${x.id} · ${x.feature}`, wide: true, body: h('div', kv(Object.entries(x).filter(([k]) => k !== 'apis').map(([k, v]) => [k, show(v)])), (x.apis || []).length ? h('div', { style: 'margin-top:10px' }, h('div', { class: 'small muted' }, 'APIs'), pre(x.apis.join('\n'))) : null), actions: [{ label: 'Close', onClick: (close) => close() }] }) })));
        const end = Math.min(r.total, f.offset + r.rows.length);
        mount(pager, btn('Previous', { icon: 'chev-left', sm: true, disabled: f.offset === 0, onClick: () => { f.offset = Math.max(0, f.offset - f.limit); load(); } }),
          h('span', { class: 'small muted' }, r.total ? `${fmtInt(f.offset + 1)}–${fmtInt(end)} of ${fmtInt(r.total)}` : '0 rows'),
          btn('Next', { icon: 'chev-right', sm: true, disabled: end >= r.total, onClick: () => { f.offset += f.limit; load(); } }));
      }
      await load();
    }

    // ── Doctor ─────────────────────────────────────────────────────────────────
    async function doctorTab() {
      const box = h('div', { style: 'max-width:1100px' });
      mount(body, h('div', { class: 'page-scroll' }, box));
      mount(box, h('div', { class: 'row gap4' }, spinner(), 'Asking the SDK doctor…'));
      const [d, t] = await Promise.all([call('doctor').catch(e => ({ __err: e })), call('tariffs').catch(e => ({ __err: e }))]);
      if (!alive) return;
      const opt = (hello && hello.optional_sdks) || {};
      mount(box, degradedBox(),
        d.__err ? errorBox(d.__err) : h('div',
          h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('info'), 'Environment (sansqrit.diagnostics.doctor)'), h('div', { class: 'fn-pad' }, kv([
            ['Sansqrit SDK', d.sansqrit_version], ['SDK imported from', hello && hello.sdk && hello.sdk.path], ['Python', `${d.python} (${hello ? hello.executable : ''})`], ['numpy / scipy', hello ? `${hello.versions.numpy || 'missing'} / ${hello.versions.scipy || 'missing'}` : undefined],
            ['Platform', d.platform], ['Processor', d.processor], ['Working folder', d.cwd], ['Lookup data present', d.lookup_data_present === undefined ? undefined : d.lookup_data_present ? 'Yes' : 'No'], ['Packaged examples', d.examples_count], ['Packaged docs', d.docs_count]]))),
          Array.isArray(d.backends) ? h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('cpu'), 'Backends reported by the SDK'), table([
            { label: 'Backend', mono: true, key: 'name' }, { label: 'Available', render: (x) => h('span', { class: x.available ? 'status-ok' : 'status-err' }, x.available ? 'Yes' : 'No') }, { label: 'Purpose', key: 'purpose' }, { label: 'Install hint', render: (x) => h('span', { class: 'small muted' }, x.install_hint || '') }], d.backends, { compact: true })) : null),
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('box'), 'Optional Python packages in this interpreter'), h('div', { class: 'fn-pad row gap4', style: 'flex-wrap:wrap' },
          Object.entries(opt).map(([k, v]) => h('span', { 'data-tip': v.installed ? `installed${v.version ? `, version ${v.version}` : ''}` : 'not installed' }, tag(`${k}${v.version ? ` ${v.version}` : ''}`, v.installed ? 'green' : ''))))),
        t.__err ? errorBox(t.__err) : h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('gauge'), 'Provider tariffs (reference data bundled with the SDK)'),
          h('div', { class: 'fn-pad small muted' }, 'These prices ship inside the SDK with the date they were read and their source. They are not live quotes; check the source before relying on them. This page never contacts or bills a provider.'),
          table([{ label: 'Provider', key: 'provider' }, { label: 'Device', mono: true, key: 'device' },
            { label: 'Price', render: (x) => Object.entries(x).filter(([k, v]) => /^per_/.test(k) && v != null).map(([k, v]) => `${v} ${x.currency || ''} ${k.replace(/_/g, ' ')}`).join(' · ') },
            { label: 'Billing', render: (x) => h('span', { class: 'small' }, x.billing || '') }, { label: 'Read on', key: 'read' }, { label: 'Source', render: (x) => h('span', { class: 'small muted' }, x.source || '') }], t.tariffs || [], { compact: true })));
    }

    // when the kernel becomes ready elsewhere (Compute page, status bar) leave the "not running" screen
    const onKernel = () => { if (alive && !hello && ctx.kernel && ctx.kernel.state === 'ready') render(); };
    window.addEventListener('sq-kernel', onKernel);
    await render(false);
    return () => { alive = false; window.removeEventListener('sq-kernel', onKernel); };
  },
};
