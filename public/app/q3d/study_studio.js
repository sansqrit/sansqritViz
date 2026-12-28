import { h, btn, css, mount, download } from '../ui.js';
import { CIRCUIT_TEMPLATES, callNative } from './research_runs.js';
import { BELL, GROUPS, STUDIES, STUDY_KIND, defaultsFor, executeStudy, reportRows, verifyStudy } from './studies.js';
import { matrixInspector, numberText } from './matrix_views.js';

css('q3d-studies', `
.q3d-studies{display:grid;grid-template-columns:minmax(200px,245px) minmax(290px,1fr) minmax(185px,235px);min-height:0;flex:1;overflow:hidden;background:var(--bg)}
.q3d-studies[hidden]{display:none}
.q3d-study-input,.q3d-study-output,.q3d-study-history{min-width:0;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:12px}
.q3d-study-input{border-right:1px solid var(--border)}
.q3d-study-history{border-left:1px solid var(--border)}
.q3d-studies h2{font-size:15px}
.q3d-studies h3{font-size:13px}
.q3d-studies p{margin:0;color:var(--text2);overflow-wrap:anywhere}
.q3d-study-status{min-height:18px;margin-top:4px!important}
.q3d-study-split{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.q3d-study-input textarea{min-height:108px;resize:vertical;font-family:var(--mono)}
.q3d-study-section{display:flex;flex-direction:column;gap:7px;min-width:0}
.q3d-study-section summary{cursor:pointer;font-weight:600}
.q3d-study-plot{display:block;width:100%;max-height:265px;background:var(--bg2);border:1px solid var(--border);border-radius:var(--r1)}
.q3d-study-legend{display:flex;gap:12px;flex-wrap:wrap;color:var(--text2);font-size:12px}
@container q3d-page (max-width: 760px){.q3d-studies{overflow:auto;grid-template-columns:minmax(170px,215px) minmax(0,1fr)}
.q3d-study-input,.q3d-study-output,.q3d-study-history{overflow:visible}.q3d-study-history{grid-column:1/-1;border-left:0;border-top:1px solid var(--border)}}
@container q3d-page (max-width: 490px){.q3d-studies{grid-template-columns:minmax(0,1fr)}.q3d-study-input{border-right:0;border-bottom:1px solid var(--border)}}
`);

const field = (label, node) => h('label', { class: 'q3d-work-field' }, label, node);
const buttonRow = (...children) => h('div', { class: 'q3d-work-actions' }, children);
const section = (...children) => h('section', { class: 'q3d-study-section' }, children);
const human = name => name.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
const simple = value => value === null || ['number','boolean','string'].includes(typeof value);
const fmt = value => value === null || value === undefined ? '—' : typeof value === 'number' ? numberText(value) :
  Array.isArray(value) ? value.map(item => simple(item) ? fmt(item) : JSON.stringify(item)).join(', ') : String(value);
const svgText = (x, y, text, anchor = 'middle') => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  el.setAttribute('x', x); el.setAttribute('y', y); el.setAttribute('text-anchor', anchor);
  el.setAttribute('font-size', '12'); el.setAttribute('fill', 'var(--text2)');
  el.textContent = text;
  return el;
};

function choose(label, values, selected, onChange, disabled) {
  return field(label, h('select', { class: 'select', disabled, onchange: e => onChange(e.target.value) },
    values.map(item => Array.isArray(item)
      ? h('option', { value: item[0], selected: String(selected) === String(item[0]) }, item[1])
      : h('optgroup', { label: item.group }, item.items.map(([value, title]) =>
        h('option', { value, selected: String(selected) === String(value) }, title))))));
}

function resultTable(title, columns, records) {
  return section(h('h3', title), h('div', { class: 'q3d-work-table', tabindex: '0', role: 'region', 'aria-label': title },
    h('table', { 'aria-label': title },
      h('thead', h('tr', columns.map(key => h('th', { scope: 'col' }, human(key))))),
      h('tbody', records.map(row => h('tr', columns.map(key => h('td', fmt(row[key])))))))));
}

function rowsFor(data) {
  const objects = [data, ...Object.values(data).filter(value => value && !Array.isArray(value) && typeof value === 'object')];
  const groups = [];
  for (const object of objects) {
    for (const [key, array] of Object.entries(object)) {
      if (!Array.isArray(array) || !array.length) continue;
      if (array.every(value => value && !Array.isArray(value) && typeof value === 'object')) {
        const columns = [...new Set(array.flatMap(row => Object.keys(row).filter(k => simple(row[k]) ||
          (Array.isArray(row[k]) && row[k].every(simple)))))];
        if (columns.length) groups.push({ key, columns, rows: array });
      } else if (array.every(simple)) {
        groups.push({ key, columns: ['index', 'value'], rows: array.map((value, index) => ({ index, value })) });
      }
    }
  }
  if (data.counts && Object.values(data.counts).every(Number.isFinite)) {
    groups.unshift({ key: 'measurement_counts', columns: ['basis', 'count'],
      rows: Object.entries(data.counts).sort(([a], [b]) => a.localeCompare(b)).map(([basis, count]) => ({ basis, count })) });
  }
  return groups;
}

function matrixFor(data, operation) {
  for (const [key, candidate] of [['Reconstructed density matrix', data.estimate],
    ['Reduced density matrix', data.partition?.reduced], ['Choi matrix', data.choi]]) {
    if (candidate?.re?.length) return matrixInspector(candidate, { label: key });
  }
  if (data.pauli_transfer?.length) return matrixInspector({ re: data.pauli_transfer }, { label: 'Pauli transfer matrix' });
  if (operation === 'qec_code' && data.n <= 128) {
    const support = checks => checks.map(check => Array.from({ length: data.n }, (_, i) => check.includes(i) ? 1 : 0));
    return section(h('p', 'Rows are stabilizer checks. Columns are physical qubit indices. A value of 1 marks participation.'),
      data.x_checks?.length && matrixInspector({ re: support(data.x_checks) }, { label: 'X-check incidence matrix' }),
      data.z_checks?.length && matrixInspector({ re: support(data.z_checks) }, { label: 'Z-check incidence matrix' }));
  }
  return null;
}

function chartFor(operation, data) {
  switch (operation) {
    case 'parameter_sweep':
      return ['Rotation sweep', 'Angle (rad)', '⟨Z⟩', [{ name: '⟨Z⟩', points: data.results.map(row => [row.binding.theta, row.value]) }]];
    case 'open_system':
      return ['Spin and purity', 'Time (µs)', 'Observable value', [
        ...data.series[0].z.map((_, q) => ({ name: `⟨Z${q}⟩`, points: data.series.map(row => [row.t, row.z[q]]) })),
        { name: 'Purity', points: data.series.map(row => [row.t, row.purity]) },
      ]];
    case 'threshold_study':
      return ['Logical error sweep', 'Physical error probability', 'Logical error probability',
        [...new Set(data.results.map(row => row.distance))].map(distance => ({
          name: `Distance ${distance}`, points: data.results.filter(row => row.distance === distance).map(row => [row.physical_error, row.logical_error]),
        }))];
    case 'potential_curve':
      return ['Potential-energy curve', 'Separation (Å)', 'Energy (hartree)', [
        { name: 'Hartree–Fock', points: data.points.map(row => [row.distance_angstrom, row.hartree_fock]) },
        { name: 'Variational', points: data.points.map(row => [row.distance_angstrom, row.variational]) },
        { name: 'Full CI', points: data.points.map(row => [row.distance_angstrom, row.exact]) },
      ]];
    default:
      return null;
  }
}

function drawPlot([title, xLabel, yLabel, input], exportId = 'study') {
  const datasets = input.map(({ name, points }) => ({ name, points: points.filter(([x,y]) => Number.isFinite(x) && Number.isFinite(y)) }));
  const points = datasets.flatMap(series => series.points);
  if (!points.length) return null;
  const [xMin, xMax] = [Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[0]))];
  const [yMin, yMax] = [Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[1]))];
  const x = value => xMax === xMin ? 300 : 67 + 495 * (value - xMin) / (xMax - xMin);
  const y = value => yMax === yMin ? 113 : 203 - 163 * (value - yMin) / (yMax - yMin);
  const ticks = (lo, hi) => hi === lo ? [lo] : [lo, (lo + hi) / 2, hi];
  const seriesStyle = [['var(--primary)', ''], ['var(--warning)', '6 4'], ['var(--success)', '2 4']];
  const svgEl = h('svg', { class: 'q3d-study-plot', viewBox: '0 0 600 250', role: 'img', 'aria-label': `${title}. ${yLabel} versus ${xLabel}.` },
      ticks(yMin, yMax).map(v => [h('line', { x1: 67, y1: y(v), x2: 562, y2: y(v), stroke: 'var(--border2)' }),
        svgText(61, y(v) + 4, numberText(v), 'end')]),
      ticks(xMin, xMax).map(v => svgText(x(v), 221, numberText(v))),
      datasets.map(({ points }, index) => {
        const [color, dash] = seriesStyle[index % seriesStyle.length];
        return [h('polyline', { points: points.map(([a,b]) => [x(a), y(b)].join(',')).join(' '),
          fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-dasharray': dash }),
          points.length <= 20 && points.map(([a,b]) => h('circle', { cx: x(a), cy: y(b), r: 3, fill: color }))];
      }),
      svgText(315, 240, xLabel));
  return section(
    h('div', { class: 'q3d-work-toolbar' }, h('h3', title), btn('Export SVG', { sm: true, onClick: () => download(`${exportId}-plot.svg`, svgEl.outerHTML, 'image/svg+xml') })),
    h('p', yLabel),
    svgEl,
    h('div', { class: 'q3d-study-legend' }, datasets.map(({ name }, i) =>
      h('span', `${i === 0 ? '━' : i === 1 ? '┄' : '···'} ${name}`))));
}

export function createStudyStudio(host, ctx, getBenchCircuit) {
  let group = GROUPS[0], study = group.studies[0], values = defaultsFor(study);
  let source = 'bell', current = null, comparison = null, history = [], active = null, disposed = false, reporting = false;
  let studyQuery = '', useRawJson = false, rawJsonText = '';
  let historySeq = 0, openSeq = 0, compareSeq = 0;
  const settings = h('aside', { class: 'q3d-study-input', 'aria-label': 'Study inputs' });
  const status = h('p', { class: 'q3d-study-status', role: 'status', 'aria-live': 'polite' });
  const results = h('section', { class: 'q3d-study-section' });
  const content = h('section', { class: 'q3d-study-output', 'aria-label': 'Study output' }, h('h2', 'Advanced Studies'), status, results);
  const saved = h('aside', { class: 'q3d-study-history', 'aria-label': 'Saved studies' });
  host.append(settings, content, saved);
  function message(value, error = false) {
    status.textContent = value;
    status.classList.toggle('q3d-work-error', error);
  }
  function selectStudy(operation) {
    const foundGroup = GROUPS.find(g => g.studies.some(item => item.operation === operation));
    if (foundGroup) group = foundGroup;
    study = group.studies.find(item => item.operation === operation) ?? group.studies[0];
    values = defaultsFor(study);
    useRawJson = false;
    try { rawJsonText = JSON.stringify(study.argumentsFor(values, study.hasCircuit ? getCircuit() : null), null, 2); } catch { rawJsonText = '{}'; }
    drawInputs();
  }
  function getCircuit() {
    if (source === 'research') return ctx.store.get('q3d.research.draft.v1', null)?.circuit ?? BELL;
    if (source === 'bench') return getBenchCircuit();
    if (source.startsWith('tpl:')) {
      const tpl = CIRCUIT_TEMPLATES[source.slice(4)];
      if (tpl) return { name: tpl.name, qubits: tpl.qubits, clbits: tpl.qubits, ops: tpl.ops.map(o => ({ ...o })) };
    }
    return BELL;
  }
  function circuitSourceOptions() {
    const groups = new Map();
    for (const [key, item] of Object.entries(CIRCUIT_TEMPLATES)) {
      const g = item.group || 'Templates';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(['tpl:' + key, item.name]);
    }
    return [
      { group: 'Active Drafts', items: [['bell', 'Bell reference'], ['research', 'Saved Research Studio draft'], ['bench', 'Gate Bench circuit']] },
      ...[...groups.entries()].map(([g, items]) => ({ group: g, items })),
    ];
  }
  function drawField(spec) {
    const { key, label, options, min, max, step, maxLength, multiline } = spec;
    if (options) return choose(label, options, values[key], value => {
      values[key] = options.find(([id]) => String(id) === value)?.[0];
    }, Boolean(active));
    const attrs = { class: 'input', value: values[key], disabled: Boolean(active), maxLength, spellcheck: 'false', min, max, step,
      oninput: e => { values[key] = maxLength ? e.target.value : e.target.valueAsNumber; } };
    return field(label, multiline ? h('textarea', attrs) : h('input', { ...attrs, type: maxLength ? 'text' : 'number' }));
  }
  function drawInputs() {
    const q = studyQuery.trim().toLowerCase();
    const matchesStudy = (s, g) =>
      s.name.toLowerCase().includes(q) || s.operation.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) || g.label.toLowerCase().includes(q) ||
      s.fields.some(f => f.label.toLowerCase().includes(q) || f.options?.some(([id, lbl]) => String(id).toLowerCase().includes(q) || String(lbl).toLowerCase().includes(q)));
    const filteredStudies = q
      ? GROUPS.map(g => ({
          group: g.label,
          items: g.studies.filter(s => matchesStudy(s, g)).map(s => [s.operation, s.name]),
        })).filter(g => g.items.length)
      : group.studies.map(s => [s.operation, s.name]);
    const matchCount = q ? filteredStudies.reduce((acc, g) => acc + g.items.length, 0) : group.studies.length;
    mount(settings, h('h2', `Study controls (${STUDIES.length} native)`),
      h('search', field('Search all studies', h('input', {
        class: 'input', type: 'search', value: studyQuery, disabled: Boolean(active),
        placeholder: `Filter ${STUDIES.length} studies (QEC, VQE, LiH, qLDPC, QAOA…)`,
        autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false',
        oninput: e => {
          const pos = e.target.selectionStart;
          studyQuery = e.target.value;
          drawInputs();
          const inp = settings.querySelector('search input');
          if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch {} }
        },
      }))),
      !q && choose(`Research area (${GROUPS.length})`, GROUPS.map(g => [g.id, `${g.label} (${g.studies.length})`]), group.id, id => {
        group = GROUPS.find(g => g.id === id); selectStudy(group.studies[0].operation);
      }, Boolean(active)),
      choose(q ? `Matching studies (${matchCount})` : `Study (${matchCount})`,
        filteredStudies.length ? filteredStudies : [['', 'No matching studies']], study.operation,
        op => { if (op) selectStudy(op); }, Boolean(active)),
      h('p', study.description),
      study.hasCircuit && choose('Circuit source', circuitSourceOptions(), source,
        value => { source = value; drawInputs(); }, Boolean(active)),
      study.hasCircuit && h('p', `${getCircuit().name || 'Current circuit'} · ${getCircuit().qubits} qubits · ${getCircuit().ops.length} operations`),
      study.fields.map(drawField),
      h('details', { open: useRawJson, ontoggle: e => {
        if (!e.target.isConnected) return;
        if (e.target.open && !rawJsonText) {
          try { rawJsonText = JSON.stringify(study.argumentsFor(values, study.hasCircuit ? getCircuit() : null), null, 2); } catch { rawJsonText = '{}'; }
        }
      } },
        h('summary', 'Advanced: Raw Rust JSON override (zero limits)'),
        h('label', { class: 'q3d-work-field' },
          h('span', h('input', { type: 'checkbox', checked: useRawJson, onchange: e => {
            useRawJson = e.target.checked;
            if (useRawJson) {
              try { rawJsonText = JSON.stringify(study.argumentsFor(values, study.hasCircuit ? getCircuit() : null), null, 2); } catch { rawJsonText = '{}'; }
            }
            drawInputs();
          } }), ' Run raw JSON below instead of form fields'),
          h('textarea', { class: 'input', value: rawJsonText, disabled: Boolean(active), spellcheck: 'false', oninput: e => { rawJsonText = e.target.value; } }))),
      buttonRow(btn('Run study', { kind: 'primary', sm: true, disabled: Boolean(active),
        onClick: () => launch(study, structuredClone(values), study.hasCircuit ? getCircuit() : null, useRawJson ? rawJsonText : null) }),
        active && btn('Stop waiting', { sm: true, disabled: active.signal.aborted, onClick: () => {
          active.abort(); message('Stopping after the current native operation returns.'); drawInputs();
        } })));
  }
  async function refreshHistory() {
    const request = ++historySeq;
    try {
      const result = await ctx.runs.list({ kind: STUDY_KIND, limit: 30 });
      if (disposed || request !== historySeq) return;
      history = result.runs;
      drawHistory();
    } catch (error) {
      if (!disposed && request === historySeq) message(`Study history is unavailable. ${error.message}`, true);
    }
  }
  async function launch(chosen, requested, circuit, rawOverride = null) {
    if (active) return;
    active = new AbortController();
    const { signal } = active;
    drawInputs(); drawResults();
    message(`Running ${chosen.name} on the local Rust engine…`);
    try {
      const targetStudy = rawOverride ? { ...chosen, fields: [], hasCircuit: false, argumentsFor: () => JSON.parse(rawOverride) } : chosen;
      const run = rawOverride
        ? await (async () => {
            const parsedArgs = JSON.parse(rawOverride);
            const t0 = performance.now();
            const startedAt = new Date().toISOString();
            const id = 'q3ds_' + globalThis.crypto.randomUUID();
            const data = await callNative(ctx.api, chosen.operation, parsedArgs);
            const durationMs = performance.now() - t0;
            const manifest = { schemaVersion: 1, runId: id, engine: 'Rust', engineVersion: ctx.session.version, appVersion: ctx.session.version, operation: chosen.operation, args: parsedArgs, startedAt, durationMs, draft: { values: requested, circuit }, finishedAt: new Date().toISOString(), inputHash: 'raw-json' };
            return { id, kind: STUDY_KIND, name: `${chosen.name} (Raw JSON)`, startedAt, durationMs, status: 'completed', backend: 'Local Rust engine', engine: 'rust', source: { path: '#/quantum3d?mode=studies' }, summary: chosen.operation, tags: [chosen.operation, 'raw-json'], result: { manifest, data } };
          })()
        : await executeStudy(ctx.api, targetStudy, requested, circuit, ctx.session.version, signal);
      if (disposed) return;
      openSeq++;
      compareSeq++;
      current = run; comparison = null;
      drawResults(); drawHistory();
      try {
        await ctx.runs.save(run);
        if (!disposed && current?.id === run.id) message('Study completed and saved.');
        if (!disposed) refreshHistory();
      } catch (error) {
        if (!disposed && current?.id === run.id) message(`Study completed. Export the result to keep it. Save failed: ${error.message}`, true);
      }
    } catch (error) {
      if (!disposed) message(signal.aborted ? 'Stopped waiting. No run was saved.' : error.message, !signal.aborted);
    } finally {
      active = null;
      if (!disposed) { drawInputs(); drawResults(); }
    }
  }
  async function openRun(id, compare = false) {
    const request = compare ? ++compareSeq : ++openSeq;
    const live = () => !disposed && request === (compare ? compareSeq : openSeq);
    try {
      const run = await verifyStudy(await ctx.runs.get(id));
      if (!live()) return;
      if (compare) {
        if (!current || current.summary !== run.summary || current.id === run.id) {
          throw new Error('Select a different run of the same study.');
        }
        if (current.result.data.metric !== run.result.data.metric) throw new Error('These runs use different metrics.');
        comparison = run;
      } else {
        current = run;
        compareSeq++;
        comparison = null;
      }
      message(compare ? 'Comparison loaded.' : 'Saved study loaded and checksum verified.');
      drawResults(); drawHistory();
    } catch (error) {
      if (live()) message(error.message, true);
    }
  }
  function drawHistory() {
    const compatible = history.filter(run => run.id !== current?.id && run.summary === current?.summary);
    mount(saved, h('h2', 'Saved studies'), btn('Refresh', { sm: true, onClick: refreshHistory }),
      !history.length && h('p', 'Completed studies appear here.'),
      h('div', { class: 'q3d-work-runs' }, history.map(run => btn(`${run.name} · ${new Date(run.startedAt).toLocaleString()}`,
        { sm: true, kind: run.id === current?.id ? 'primary' : 'ghost', onClick: () => openRun(run.id) }))),
      compatible.length > 0 && choose('Compare with', [['', 'Select a run'], ...compatible.map(run => [run.id, new Date(run.startedAt).toLocaleString()])],
        comparison?.id || '', id => {
          if (id) openRun(id, true);
          else { compareSeq++; comparison = null; drawResults(); }
        }));
  }
  async function exportParquet(group) {
    if (reporting || !current) return;
    const run = current;
    reporting = true;
    drawResults();
    try {
      const metrics = reportRows(group.columns, group.rows);
      const report = await callNative(ctx.api, 'research_report', { title: run.name, metrics });
      if (disposed) return;
      if (!report.round_trip?.parquet || !report.parquet_base64) throw new Error('The native Parquet round-trip check failed.');
      const bytes = Uint8Array.from(atob(report.parquet_base64), value => value.charCodeAt(0));
      download(`${run.id}-${group.key}.parquet`, bytes, 'application/vnd.apache.parquet');
    } catch (error) {
      if (!disposed) message(error.message, true);
    } finally {
      reporting = false;
      if (!disposed && current?.id === run.id) drawResults();
    }
  }
  function drawResults() {
    if (!current) { mount(results, h('p', 'Run a study or select a saved study to inspect its results.')); return; }
    const { manifest, data } = current.result;
    const datasets = rowsFor(data);
    const chart = chartFor(manifest.operation, data);
    const matching = comparison?.result.data;
    const headline = Object.entries(data).filter(([, value]) => simple(value)).map(([name, value]) => ({ name: human(name), value }));
    const comparable = matching && Object.keys(data).filter(key => Number.isFinite(data[key]) && Number.isFinite(matching[key]));
    const rerun = () => {
      const original = STUDIES.find(s => s.operation === manifest.operation);
      launch(original, manifest.draft.values, manifest.draft.circuit);
    };
    const csv = group => {
      const quote = value => {
        if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
        const cell = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
        return '"' + (/^[\s]*[=+@-]/.test(cell) ? "'" : '') + cell.replaceAll('"','""') + '"';
      };
      const rows = [group.columns, ...group.rows.map(row => group.columns.map(key => row[key]))];
      download(`${current.id}-${group.key}.csv`, rows.map(row => row.map(quote).join(',')).join('\n') + '\n', 'text/csv');
    };
    mount(results, h('h3', current.name),
      h('p', `Rust ${manifest.engineVersion || 'version unavailable'} · ${numberText(manifest.durationMs)} ms · ${manifest.inputHash.slice(7,19)}`),
      buttonRow(btn('Export JSON', { sm: true, onClick: () => download(current.id + '.json', JSON.stringify(current, null, 2), 'application/json') }),
        manifest.draft && btn('Rerun saved inputs', { sm: true, disabled: Boolean(active), onClick: rerun })),
      chart && drawPlot(chart, current.id),
      matrixFor(data, manifest.operation),
      headline.length > 0 && resultTable('Reported metrics', ['name','value'], headline),
      datasets.map(group => h('details', { open: group === datasets[0] }, h('summary', human(group.key) + ` (${group.rows.length})`),
        resultTable(human(group.key), group.columns, group.rows),
        buttonRow(btn('Export table CSV', { sm: true, onClick: () => csv(group) }),
          btn('Export Parquet', { sm: true, disabled: reporting, onClick: () => exportParquet(group) })))),
      comparable?.length > 0 && resultTable('Run comparison', ['metric','current','compared','delta'],
        comparable.map(key => ({ metric: human(key), current: data[key], compared: matching[key], delta: data[key] - matching[key] }))),
      comparison && !comparable.length && h('p', 'These runs have no matching scalar metrics. Their full results are available as JSON.'),
      h('details', h('summary', 'Input, provenance and full engine output'),
        h('pre', { class: 'q3d-work-pre' }, JSON.stringify(current.result, null, 2))));
  }
  drawInputs(); drawResults(); drawHistory();
  return { show: refreshHistory, dispose() { disposed = true; active?.abort(); } };
}
