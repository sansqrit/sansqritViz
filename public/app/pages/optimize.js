/** Optimisation Lab: classical baseline first, then annealing/QAOA, on problems typed in or imported from data. */
import { h, btn, field, select, table, tabs, mount, alertBox, toast, spinner, tag, fmtNum, fmtMs, download, esc, css } from '../ui.js';
import { card, grid, page } from '../pickers.js';
import { toParquet, typedRows } from '/core/parquet.js';
import { CANONICAL_BENCHMARKS, parseBenchmark, solveAndBuildQaoa } from '/core/bench_import.js';
import { circuitPreview } from '../circuit_canvas.js';

css('opt', `.gantt{position:relative;height:26px;background:var(--bg-2,#8881);margin:3px 0;border-radius:4px}
.gantt i{position:absolute;top:2px;bottom:2px;border-radius:3px;font:11px sans-serif;font-style:normal;color:#fff;overflow:hidden;padding:3px}`);

const LABELS = { knapsack: 'Knapsack selection', maxcut: 'Maximum cut', portfolio: 'Portfolio selection', rostering: 'Staff rostering', vehicleRouting: 'Vehicle routing', jobShop: 'Job shop scheduling', powerFlow: 'Optimal power flow (DC)', linearProgram: 'Linear / integer program' };
const COLORS = ['#3574d6', '#d6641f', '#2e8b57', '#8a4fbf', '#c0392b', '#0f8b8d', '#b8860b'];

export default {
  async mount(el, ctx) {
    const [opt, io] = await Promise.all([ctx.core('optimize'), ctx.core('dataio')]);
    const body = h('div'), out = h('div');
    let tab = 'solve', disposed = false, last = null;
    const rows = (cols, data) => table(cols.map(([key, label, render]) => ({ key, label, render })), data);
    const f = (x) => (x === null || x === undefined ? '—' : fmtNum(x, 4));
    const editor = (value) => h('textarea', { class: 'input pk-text', style: 'min-height:180px' }, JSON.stringify(value, null, 1));

    function show(r) {
      if (r.feasible === false) return [alertBox('warn', `No feasible solution (${r.status || 'infeasible'}).`, r.explanation && r.explanation.conflict.length ? h('div', 'These requirements cannot all hold together:', h('ul', r.explanation.conflict.map(c => h('li', `${c.name}: ${c.text}`)))) : null)];
      const out2 = [h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, tag(`${r.sense === 'max' ? 'Best value' : 'Lowest cost'} ${f(r.objective)}`, 'blue'), tag(r.solver), tag(r.verified ? 'verified independently' : 'FAILED verification', r.verified ? 'green' : 'orange'), h('span', { class: 'small muted' }, fmtMs(r.elapsedMs)))];
      if (r.chosen) out2.push(h('div', 'Selected: ' + (r.chosen.join(', ') || 'nothing')));
      if (r.partition) out2.push(h('div', `Side A: ${r.partition.left.join(', ')} · Side B: ${r.partition.right.join(', ')}`));
      if (r.assignments) out2.push(rows([['shift', 'Shift'], ['need', 'Needed'], ['staff', 'Assigned', x => x.staff.join(', ')]], r.assignments));
      if (r.routes) out2.push(rows([['vehicle', 'Vehicle'], ['stops', 'Stops', x => ['depot', ...x.stops, 'depot'].join(' → ')], ['load', 'Load'], ['distance', 'Distance', x => f(x.distance)]], r.routes));
      if (r.schedule) for (const m of [...new Set(r.schedule.map(o => o.machine))].sort()) out2.push(h('div', { class: 'small' }, `Machine ${m}`), h('div', { class: 'gantt' }, r.schedule.filter(o => o.machine === m).map(o => h('i', { style: `left:${(o.start / r.objective) * 100}%;width:${((o.end - o.start) / r.objective) * 100}%;background:${COLORS[o.job % COLORS.length]}`, title: `job ${o.job + 1}, step ${o.step + 1}: ${o.start}–${o.end}` }, `J${o.job + 1}`))));
      if (r.generation) out2.push(rows([['generator', 'Generator'], ['output', 'Output', x => f(x.output)], ['max', 'Capacity']], r.generation), rows([['line', 'Line'], ['flow', 'Flow', x => f(x.flow)], ['limit', 'Limit', x => f(x.limit)]], r.flows));
      if (r.solution) out2.push(rows([['name', 'Variable'], ['value', 'Value', x => f(x.value)]], Object.entries(r.solution).map(([name, value]) => ({ name, value }))));
      if (r.rows && r.rows.length) out2.push(h('h3', 'Other solvers against the baseline'), rows([['solver', 'Solver'], ['objective', 'Objective', x => f(x.objective)], ['feasible', 'Feasible', x => (x.feasible ? 'yes' : 'no')], ['gapToBaseline', 'Gap', x => f(x.gapToBaseline)], ['probabilityOfOptimum', 'P(optimum)', x => f(x.probabilityOfOptimum)]], r.rows));
      if (r.verdict) out2.push(alertBox('', r.verdict));
      if (r.note) out2.push(h('div', { class: 'small muted' }, r.note));
      return out2;
    }

    async function solve(kind, input) {
      mount(out, h('div', { class: 'row gap4' }, spinner(), 'Solving…'));
      const started = Date.now();
      try {
        const r = await ctx.compute('optimize', 'solve', [kind, input]);
        if (disposed) return;
        last = { kind, input, result: r, at: new Date().toISOString() };
        mount(out, show(r), h('div', { class: 'row gap4', style: 'margin-top:10px' },
          btn('Download report (HTML)', { icon: 'download', onClick: () => report() }),
          btn('Download JSON', { onClick: () => download(`${kind}-result.json`, JSON.stringify(last, null, 2), 'application/json') })));
        ctx.recordRun({ name: LABELS[kind], kind: 'optimisation', source: 'optimize', backend: r.solver || 'classical', status: r.feasible === false ? 'failed' : 'succeeded', startedAt: started, durationMs: Date.now() - started, result: { input, result: r } });
      } catch (e) { mount(out, alertBox('err', e.message)); }
    }

    function report() {
      const pre = (o) => `<pre>${esc(JSON.stringify(o, null, 2))}</pre>`;
      download(`${last.kind}-report.html`, `<!doctype html><meta charset="utf-8"><title>${esc(LABELS[last.kind])} report</title><style>body{font:14px sans-serif;max-width:820px;margin:24px auto}pre{background:#f4f4f4;padding:8px;white-space:pre-wrap}</style><h1>${esc(LABELS[last.kind])}</h1><p>Produced ${esc(last.at)} by Sansqrit Visual, on this computer.</p><p><b>Solver:</b> ${esc(last.result.solver || '')}<br><b>Objective:</b> ${esc(String(last.result.objective))}<br><b>Independent verification:</b> ${last.result.verified ? 'passed' : 'not passed'}</p><p>${esc(last.result.verdict || '')}</p><h2>Input</h2>${pre(last.input)}<h2>Result</h2>${pre(last.result)}<p>Use the browser's Print command to save this page as PDF.</p>`, 'text/html');
    }

    const panels = {
      solve() {
        const kind = select(Object.entries(LABELS), 'knapsack', (k) => { ed.value = JSON.stringify(opt.SAMPLES[k], null, 1); mount(out); });
        const ed = editor(opt.SAMPLES.knapsack);
        return [field('Problem', kind), field('Data (edit the sample or paste your own)', ed), h('div', { class: 'row gap4' },
          btn('Solve', { icon: 'play', kind: 'primary', onClick: () => { try { solve(kind.value, JSON.parse(ed.value)); } catch (e) { mount(out, alertBox('err', e.message)); } } }),
          btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute() }))];
      },
      import() {
        const holder = h('div');
        const useTable = (t, source) => {
          const kind = select(Object.keys(io.MAPPINGS).map(k => [k, LABELS[k]]), 'knapsack', () => mapping());
          const area = h('div');
          const mapping = () => {
            const k = kind.value, guess = io.suggestMapping(k, t);
            const picks = io.MAPPINGS[k].fields.map(([name, required]) => [name, select([['', '—'], ...t.columns.map(c => [c, c])], guess[name]), required]);
            const extras = io.MAPPINGS[k].extra.map(([name, dflt]) => [name, h('input', { class: 'input', value: dflt })]);
            mount(area, grid(picks.map(([n, s, r]) => field(`Column for ${n}${r ? ' *' : ''}`, s)), extras.map(([n, i]) => field(n, i))),
              btn('Build problem and solve', { icon: 'play', kind: 'primary', onClick: () => { try {
                solve(k, io.buildProblem(k, t, Object.fromEntries(picks.map(([n, s]) => [n, s.value])), Object.fromEntries(extras.map(([n, i]) => [n, i.value]))));
              } catch (e) { mount(out, alertBox('err', e.message)); } } }));
          };
          mount(holder, h('div', { class: 'row gap4', style: 'margin:8px 0' }, tag(`${t.rows.length} rows`, 'blue'), tag(`${t.columns.length} columns`), h('span', { class: 'small muted' }, source),
            btn('Save as Parquet', { icon: 'download', onClick: () => { try { download('data.parquet', toParquet(t.columns, typedRows(t.columns, t.rows)), 'application/vnd.apache.parquet'); } catch (e) { toast(e.message, 'err'); } } })),
            rows([['name', 'Column'], ['type', 'Type'], ['confidence', 'Confidence', x => f(x.confidence)], ['missing', 'Missing'], ['distinct', 'Distinct'], ['min', 'Min', x => f(x.min)], ['max', 'Max', x => f(x.max)], ['sensitive', 'Possibly personal', x => (x.sensitive ? tag(x.sensitive, 'orange') : '')]], io.profile(t)),
            field('Use it for', kind), area);
          mapping();
        };
        const input = h('input', { type: 'file', accept: '.csv,.tsv,.txt,.json,.ndjson,.xlsx', onchange: async () => {
          const file = input.files[0];
          if (!file) return;
          try {
            if (file.size > 20 * 1024 * 1024) throw new Error('file is larger than 20 MB');
            if (/\.xlsx$/i.test(file.name)) {
              const { sheets } = await io.parseXLSX(new Uint8Array(await file.arrayBuffer()));
              useTable(sheets[0], `${file.name}, sheet "${sheets[0].name}"${sheets[0].formulas ? `, ${sheets[0].formulas} formula cells read from their saved values` : ''}`);
              if (sheets.length > 1) holder.prepend(field('Sheet', select(sheets.map((s, i) => [String(i), s.name]), '0', (i) => useTable(sheets[+i], `${file.name}, sheet "${sheets[+i].name}"`))));
            } else useTable(io.parseText(file.name, await file.text()), file.name);
          } catch (e) { mount(holder, alertBox('err', e.message)); }
        } });
        const db = h('input', { class: 'input', placeholder: 'database.db (inside the workspace folder)' }), sql = h('input', { class: 'input', placeholder: 'SELECT name, value, weight FROM items' });
        return [h('p', { class: 'small muted' }, 'CSV, TSV, JSON or Excel files are read in your browser and are not uploaded.'), input,
          h('details', { style: 'margin-top:8px' }, h('summary', 'Read from a SQLite database'), grid(field('Database file', db), field('Query (SELECT only)', sql)),
            btn('Run query', { onClick: async () => { try { const r = await ctx.api.post('/api/v4/data/sqlite', { path: db.value, query: sql.value }); useTable(r, db.value); } catch (e) { mount(holder, alertBox('err', e.message)); } } })),
          holder];
      },
      scenarios() {
        const kind = select(Object.entries(LABELS), 'knapsack', (k) => { a.value = b.value = JSON.stringify(opt.SAMPLES[k], null, 1); });
        const a = editor(opt.SAMPLES.knapsack), b = editor({ ...opt.SAMPLES.knapsack, capacity: 9 });
        return [field('Problem', kind), h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:12px' }, field('Scenario A', a), field('Scenario B', b)),
          btn('Compare', { icon: 'play', kind: 'primary', onClick: async () => {
            try {
              mount(out, spinner());
              const [x, y] = [await ctx.compute('optimize', 'solve', [kind.value, JSON.parse(a.value)]), await ctx.compute('optimize', 'solve', [kind.value, JSON.parse(b.value)])];
              const pick = (r) => (r.feasible === false ? 'infeasible' : f(r.objective));
              mount(out, rows([['name', ''], ['a', 'A'], ['b', 'B']], [{ name: 'Objective', a: pick(x), b: pick(y) }, { name: 'Change B − A', a: '', b: x.objective !== undefined && y.objective !== undefined ? f(y.objective - x.objective) : '—' }]),
                h('h3', 'Scenario A'), show(x), h('h3', 'Scenario B'), show(y));
            } catch (e) { mount(out, alertBox('err', e.message)); }
          } })];
      },
      benchmarks() {
        const bSel = select(CANONICAL_BENCHMARKS.map((b) => [b.id, `${b.name} (${b.format})`]), CANONICAL_BENCHMARKS[0].id);
        const layersIn = h('input', { class: 'input', type: 'number', min: '1', max: '4', value: '2' });
        const ta = h('textarea', { class: 'input mono small', style: 'width:100%;min-height:175px' }, CANONICAL_BENCHMARKS[0].text);
        const fileIn = h('input', { type: 'file', accept: '.col,.dimacs,.tsp,.json,.csv,.txt', onchange: async () => {
          const f = fileIn.files[0]; if (f) { ta.value = await f.text(); runBench(); }
        } });
        const runBench = () => {
          try {
            const parsed = parseBenchmark(ta.value, 'auto');
            const solved = solveAndBuildQaoa(parsed, { layers: Number(layersIn.value) || 2 });
            mount(out,
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' },
                tag(parsed.name, 'blue'),
                tag(`Format: ${parsed.format}`),
                tag(`${parsed.n} variables / nodes`),
                tag(`Ising: ${solved.isingTerms.zTerms} Z + ${solved.isingTerms.zzTerms} ZZ`),
                tag(`${solved.sense === 'max' ? 'Best Value' : 'Best Cost'}: ${solved.objective}`, 'green'),
                tag(solved.solver, solved.exact ? 'green' : 'orange'),
                h('span', { class: 'small muted' }, fmtMs(solved.elapsedMs))),
              h('div', { class: 'small', style: 'margin-bottom:8px' },
                parsed.kind === 'tsp' ? h('span', {}, h('strong', 'Best Tour: '), solved.bitstring) : h('span', {}, h('strong', 'Optimal Bitstring: '), h('code', solved.bitstring))),
              h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
                btn('Open QAOA Circuit in Composer', { icon: 'circuit', kind: 'primary', sm: true, onClick: () => {
                  ctx.store.set('handoff', { circuit: solved.qaoaCircuit, name: `${parsed.name} QAOA`, params: {}, from: 'optimize', at: Date.now() });
                  ctx.nav('composer', { from: 'optimize' });
                } }),
                btn('Compare Cloud Cost & Fidelity', { icon: 'cloud', sm: true, onClick: () => {
                  ctx.store.set('handoff', { circuit: solved.qaoaCircuit, name: `${parsed.name} QAOA`, params: {}, from: 'optimize', at: Date.now() });
                  ctx.nav('compare', { from: 'optimize' });
                } }),
                btn('Download QAOA JSON', { icon: 'download', sm: true, onClick: () => download(`${parsed.format}-qaoa.json`, JSON.stringify({ parsed: { name: parsed.name, format: parsed.format, n: parsed.n }, baseline: { solver: solved.solver, objective: solved.objective, bitstring: solved.bitstring }, qaoaCircuit: solved.qaoaCircuit }, null, 2), 'application/json') })),
              solved.qaoaCircuit.qubits <= 10 ? circuitPreview(solved.qaoaCircuit) : null);
          } catch (e) { mount(out, alertBox('err', e.message)); }
        };
        bSel.onchange = () => {
          const b = CANONICAL_BENCHMARKS.find((x) => x.id === bSel.value);
          if (b) { ta.value = b.text; runBench(); }
        };
        setTimeout(runBench, 0);
        return [
          h('p', { class: 'small muted' }, 'Import public optimisation benchmarks (IBM QOBLIB QUBO JSON, DIMACS .col/.dimacs MaxCut, TSPLIB .tsp, or CSV QUBO matrices), compute a verified classical baseline first, and synthesize a ready-to-run QAOA circuit.'),
          grid(field('Canonical Public Benchmark', bSel), field('QAOA Layers (p)', layersIn)),
          field('Benchmark Source (auto-detects QOBLIB JSON, DIMACS, TSPLIB, or QUBO CSV)', ta),
          h('div', { class: 'row gap8', style: 'align-items:center;flex-wrap:wrap' },
            btn('Parse, Solve Baseline & Build QAOA', { icon: 'play', kind: 'primary', onClick: runBench }),
            h('label', { class: 'small muted' }, 'Or load local file: ', fileIn)),
        ];
      },
    };
    const render = () => { mount(out); mount(body, panels[tab]()); };
    el.append(...page('Optimisation Lab',
      alertBox('', 'Every problem is solved classically first. Annealing and QAOA results are shown against that baseline; QAOA here runs on a simulator, not quantum hardware.'),
      tabs([['solve', 'Solve'], ['benchmarks', 'Public Benchmarks (QOBLIB / DIMACS / TSP)'], ['import', 'Import data'], ['scenarios', 'Compare scenarios']], tab, (id) => { tab = id; render(); }),
      card('Problem', body), card('Result', out)));
    render();
    return () => { disposed = true; };
  },
};
