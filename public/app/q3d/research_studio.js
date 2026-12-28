import { h, btn, css, mount, download } from '../ui.js';
import { matrixInspector, pureDensity } from './matrix_views.js';
import { Stage3D } from './webgl_engine.js';
import {
  BASIS, CIRCUIT_TEMPLATES, DYNAMICS_TEMPLATES, LIMITS, NOISE_CHANNELS, RUN_KIND, UNITARY_GATES,
  amplitudeRows, buildResearchHtmlReport, callNative, executeResearchRun, reducedQubit, reducedTwoQubit,
  validateCircuit, verifyResearchRun, zzCorrelations,
} from './research_runs.js';

css('q3d-research', `
.q3d-research{min-height:0;min-width:0;flex:1;display:grid;grid-template-columns:minmax(190px,232px) minmax(320px,1fr) minmax(240px,308px);background:var(--bg);overflow:hidden}
.q3d-research[hidden]{display:none}
.q3d-research>*{min-width:0;min-height:0;overflow:auto}
.q3d-research-dock,.q3d-research-results{padding:14px;display:flex;flex-direction:column;gap:12px}
.q3d-research-dock{border-right:1px solid var(--border)}
.q3d-research-results{border-left:1px solid var(--border)}
.q3d-research h2,.q3d-research h3,.q3d-research p{margin:0}
.q3d-research h2{font-size:15px}
.q3d-research h3{font-size:12px;font-weight:650}
.q3d-research p{font-size:12px;color:var(--text2);line-height:1.5;overflow-wrap:anywhere}
.q3d-work-section{display:flex;flex-direction:column;gap:8px}
.q3d-work-divider{padding-top:12px;border-top:1px solid var(--border)}
.q3d-work-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px}
.q3d-work-actions{display:flex;align-items:center;flex-wrap:wrap;gap:5px}
.q3d-work-field{display:flex;flex-direction:column;gap:4px;color:var(--text2);font-size:12px;min-width:0}
.q3d-work-field input,.q3d-work-field select,.q3d-work-field textarea{width:100%;min-width:0}
.q3d-work-field textarea{min-height:110px;resize:vertical;font:11px/1.45 var(--mono)}
.q3d-work-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.q3d-research summary{cursor:pointer;font-weight:600}
.q3d-work-center{display:flex;flex-direction:column;background:var(--bg2)}
.q3d-work-bar,.q3d-work-timeline,.q3d-work-data{padding:12px 14px}
.q3d-work-bar,.q3d-work-timeline{border-bottom:1px solid var(--border);background:var(--bg)}
.q3d-work-scene{height:clamp(235px,41vh,480px);flex:none;position:relative;background:var(--chrome);overflow:hidden}
.q3d-work-plot{width:100%;height:100%;display:block}
.q3d-work-scene-note{position:absolute;inset:0;display:grid;place-items:center;padding:20px;text-align:center}
.q3d-work-timeline{display:grid;gap:8px}
.q3d-work-timeline input{width:100%;accent-color:var(--primary)}
.q3d-work-status{min-height:18px}
.q3d-work-state{color:var(--primary);font-size:11px;font-family:var(--mono);overflow-wrap:anywhere}
.q3d-work-table{overflow:auto;max-height:305px;border:1px solid var(--border);border-radius:var(--r1);background:var(--bg)}
.q3d-work-table table{width:100%;border-collapse:collapse;text-align:left;font-size:11px}
.q3d-work-table th,.q3d-work-table td{padding:5px 7px;border-bottom:1px solid var(--border);white-space:nowrap}
.q3d-work-table th{position:sticky;top:0;background:var(--bg2);color:var(--text2)}
.q3d-work-table td{font-family:var(--mono)}
.q3d-work-table button{font:inherit}
.q3d-work-matrix td{text-align:center}
.q3d-work-pre{max-height:280px;overflow:auto;margin:0;padding:6px;font:11px/1.5 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.q3d-work-runs{display:flex;flex-direction:column;gap:4px;max-height:212px;overflow:auto}
.q3d-work-runs button{width:100%;justify-content:flex-start;white-space:normal;text-align:left}
.q3d-work-error{color:var(--danger)!important}
.q3d-work-hist{display:grid;gap:5px;max-height:180px;overflow:auto}
.q3d-work-hist-row{display:grid;grid-template-columns:58px minmax(36px,1fr) 58px;align-items:center;gap:7px;font:11px var(--mono)}
.q3d-work-hist-row progress{width:100%;accent-color:var(--primary)}
.q3d-work-guide{padding:8px 10px;border-left:2px solid var(--primary);background:var(--primary-tint)}
@container q3d-page (max-width: 1010px){.q3d-research{grid-template-columns:minmax(172px,196px) minmax(270px,1fr) minmax(205px,244px)}}
@container q3d-page (max-width: 770px){.q3d-research{grid-template-columns:minmax(160px,192px) minmax(0,1fr);overflow:auto}
.q3d-research>*{overflow:visible}.q3d-research-results{grid-column:1/-1;border:0;border-top:1px solid var(--border)}}
@container q3d-page (max-width: 530px){.q3d-research{grid-template-columns:minmax(0,1fr)}
.q3d-research-dock{border-right:0;border-bottom:1px solid var(--border)}}
`);

const clone = value => JSON.parse(JSON.stringify(value));
const textValue = value => Number.isFinite(value) ? (Math.abs(value) < 1e-12 ? '0' : value.toPrecision(6)) : '—';
const section = (...children) => h('section', { class: 'q3d-work-section q3d-work-divider' }, children);
const actions = (...children) => h('div', { class: 'q3d-work-actions' }, children);
const field = (name, input) => h('label', { class: 'q3d-work-field' }, name, input);
const option = (value, name, selected) => h('option', { value, selected: value === selected }, name);
const choose = (label, items, value, onChange) => field(label, h('select', {
  class: 'select', onchange: e => onChange(e.target.value),
}, items.map(item => Array.isArray(item)
  ? option(item[0], item[1], value)
  : h('optgroup', { label: item.group }, item.items.map(([id, name]) => option(id, name, value))))));
function groupedTemplateOptions(registry, placeholder, filterText = '') {
  const q = filterText.trim().toLowerCase();
  const buckets = new Map();
  for (const [key, item] of Object.entries(registry)) {
    const g = item.group || 'General';
    if (q && !item.name.toLowerCase().includes(q) && !g.toLowerCase().includes(q) && !key.toLowerCase().includes(q)) continue;
    if (!buckets.has(g)) buckets.set(g, []);
    buckets.get(g).push([key, item.name]);
  }
  const total = [...buckets.values()].reduce((s, a) => s + a.length, 0);
  return [['', q ? `${placeholder} (${total} matching)` : `${placeholder} (${total})`],
    ...[...buckets.entries()].map(([group, items]) => ({ group, items }))];
}
function number(label, value, onChange, { min, max, step = 'any' } = {}) {
  return field(label, h('input', { class: 'input', type: 'number', value, min, max, step,
    oninput: e => onChange(e.target.valueAsNumber) }));
}
function table(caption, columns, rows, className = '') {
  return h('div', { class: 'q3d-work-table ' + className, tabindex: '0', role: 'region', 'aria-label': caption },
    h('table', { 'aria-label': caption },
      h('thead', h('tr', columns.map(name => h('th', { scope: 'col' }, name)))),
      h('tbody', rows.map(row => h('tr', row.map(cell => h('td', cell)))))));
}

function drawBloch(stage, vector) {
  const { pal: colors } = stage.beginFrame({ jitter: 0, flow: 0, meshSwirl: 0 });
  const axes = [['X', [1, 0, 0]], ['Y', [0, 0, 1]], ['Z', [0, 1, 0]]];
  const radius = 1.55;
  for (const [name, axis] of axes) {
    stage.ring3D([0, 0, 0], radius, name === 'X' ? 'x' : name === 'Y' ? 'z' : 'y', colors.axis, 1, [4, 4]);
    stage.line3D(axis.map(v => -radius * v), axis.map(v => radius * v), colors.axis);
    stage.label3D(axis.map(v => 1.83 * v), '+' + name, colors.text);
  }
  stage.label3D([0, -1.83, 0], '−Z', colors.muted);
  const end = [vector[0] * radius, vector[2] * radius, vector[1] * radius];
  if (Math.hypot(...vector) > 1e-8) stage.arrow3D([0, 0, 0], end, colors.primary, 3, 10);
  stage.sphere3D(end, 0.055, colors.primary);
}

function svgText(x, y, label, anchor = 'start') {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  for (const [key, value] of Object.entries({ x, y, 'text-anchor': anchor, 'font-size': 11, fill: 'var(--text2)' })) {
    el.setAttribute(key, value);
  }
  el.textContent = label;
  return el;
}

function drawObservables(snapshots, at, comparison) {
  const last = snapshots.at(-1).time.value;
  const other = comparison?.result.snapshots;
  const domain = Math.max(last, other?.at(-1).time.value ?? 0);
  const x = time => 48 + (time / domain) * 524;
  const y = value => 208 - (value + 1) * 83;
  const line = (series, key) => series.map(row => `${x(row.time.value)},${y(row[key])}`).join(' ');
  return h('svg', { class: 'q3d-work-plot', viewBox: '0 0 600 255', role: 'img',
    'aria-label': 'Z expectation and purity over model time. The selected checkpoint and full numerical table appear below.' },
    [1, 0.5, 0, -0.5, -1].map(v => [
      h('line', { x1: 48, y1: y(v), x2: 572, y2: y(v), stroke: 'var(--border2)' }),
      svgText(40, y(v) + 4, v, 'end'),
    ]),
    h('polyline', { points: line(snapshots, 'z'), fill: 'none', stroke: 'var(--primary)', 'stroke-width': 2 }),
    h('polyline', { points: line(snapshots, 'purity'), fill: 'none', stroke: 'var(--success)', 'stroke-width': 2, 'stroke-dasharray': '5 4' }),
    other && h('polyline', { points: line(other, 'z'), fill: 'none', stroke: 'var(--warning)', 'stroke-width': 2, 'stroke-dasharray': '2 5' }),
    h('line', { x1: x(at.time.value), x2: x(at.time.value), y1: 42, y2: 208, stroke: 'var(--text2)', 'stroke-dasharray': '3 3' }),
    h('circle', { cx: x(at.time.value), cy: y(at.z), r: 4, fill: 'var(--primary)' }),
    h('circle', { cx: x(at.time.value), cy: y(at.purity), r: 4, fill: 'var(--success)' }),
    svgText(48, 228, '0'),
    svgText(572, 228, textValue(domain), 'end'),
    svgText(309, 245, 'Simulation time (µs)', 'middle'));
}

export function createResearchStudio(host, ctx, getBenchCircuit) {
  const cached = ctx.store.get('q3d.research.draft.v1', null);
  let draft = cached?.circuit && cached?.dynamics ? cached : {
    kind: 'circuit', circuit: clone(CIRCUIT_TEMPLATES.bell), dynamics: clone(DYNAMICS_TEMPLATES.rabi), shots: 1024, seed: 42, noise: 0,
  };
  let active = null, comparison = null, index = 0, selectedQubit = 0, subQubitA = 0, subQubitB = 1, busy = null, disposed = false, visible = false;
  let liveCheckpoint = null;
  let openRequest = 0, compareRequest = 0, historyRequest = 0, history = [], historyMessage = '';
  let gateName = 'h', wires = '0', params = '', editor = -1, oldDrafts = [], futureDrafts = [];
  let viewMode = 'scientist', resultView = 'state', playTimer = null, frame = 0, stage = null, vector = null;
  let playbackSpeed = 350, qasmSource = '', showQasm = false, templateFilter = '', modelFilter = '';

  const dock = h('aside', { class: 'q3d-research-dock', 'aria-label': 'Experiment input' });
  const title = h('div', { class: 'q3d-work-toolbar' });
  const status = h('p', { class: 'q3d-work-status', role: 'status', 'aria-live': 'polite' });
  const live = h('p', { class: 'q3d-work-state', hidden: true });
  const stageWrap = h('div', { class: 'q3d-work-scene' });
  const plot = h('div', { class: 'q3d-work-scene' });
  const timeline = h('div', { class: 'q3d-work-timeline' });
  const data = h('section', { class: 'q3d-work-section q3d-work-data', 'aria-label': 'Numerical result' });
  const inspector = h('aside', { class: 'q3d-research-results', 'aria-label': 'Run inspector' });
  const center = h('div', { class: 'q3d-work-center' }, h('div', { class: 'q3d-work-bar' }, title, status, live), stageWrap, plot, timeline, data);
  host.append(dock, center, inspector);

  const setStatus = (message, error = false) => {
    status.textContent = message;
    status.classList.toggle('q3d-work-error', error);
  };
  const persist = () => ctx.store.set('q3d.research.draft.v1', draft);
  const setDraft = (patch, redraw = true) => {
    oldDrafts = [...oldDrafts.slice(-29), clone(draft)];
    futureDrafts = [];
    draft = { ...draft, ...patch };
    persist();
    if (redraw) renderDraft();
    else {
      undoButton.disabled = false;
      redoButton.disabled = true;
    }
  };
  function restoreDraft(from, to) {
    if (!from.length) return;
    to.push(clone(draft));
    draft = from.pop();
    editor = -1;
    persist();
    renderDraft();
  }
  let undoButton, redoButton;

  async function refreshHistory() {
    const request = ++historyRequest;
    try {
      const result = await ctx.runs.list({ kind: RUN_KIND, limit: 30 });
      if (disposed || request !== historyRequest) return;
      history = result.runs;
      historyMessage = '';
    } catch (error) {
      if (disposed || request !== historyRequest) return;
      historyMessage = 'History unavailable. ' + error.message;
    }
    renderInspector();
  }

  function loadCircuit(circuit) {
    try {
      const clean = validateCircuit(circuit);
      editor = -1;
      setDraft({ circuit: clean });
      setStatus('Circuit loaded into the draft.');
    } catch (error) { setStatus(error.message, true); }
  }

  function commitGate() {
    try {
      const parse = raw => raw.trim() ? raw.split(',').map(part => part.trim() ? Number(part) : NaN) : [];
      const operation = { gate: gateName, qubits: parse(wires), params: UNITARY_GATES[gateName][1] ? parse(params) : [] };
      const ops = [...draft.circuit.ops];
      if (editor < 0) ops.push(operation);
      else ops[editor] = operation;
      loadCircuit({ ...draft.circuit, ops });
    } catch (error) { setStatus(error.message, true); }
  }

  async function importQasm() {
    const source = qasmSource;
    if (!source.trim() || source.length > 12000) {
      setStatus('Enter OpenQASM 3 source up to 12,000 characters.', true);
      return;
    }
    setStatus('Parsing OpenQASM 3 with the native engine…');
    try {
      const result = await callNative(ctx.api, 'import_circuit', { format: 'qasm3', source });
      if (disposed || draft.kind !== 'circuit' || source !== qasmSource) return;
      if (!result.valid) throw new Error(result.diagnostic?.full || result.diagnostic?.message || 'Invalid OpenQASM 3.');
      loadCircuit({ ...result.circuit, name: 'Imported OpenQASM 3' });
    } catch (error) { if (!disposed) setStatus(error.message, true); }
  }

  function editGate(op, i) {
    editor = i;
    gateName = op.gate;
    wires = op.qubits.join(', ');
    params = (op.params || []).join(', ');
    renderDraft();
    dock.querySelector('[data-q3d-gate-editor] select')?.focus();
  }

  function renderDraft() {
    const circuit = draft.circuit, dyn = draft.dynamics;
    undoButton = btn('Undo', { sm: true, disabled: !oldDrafts.length, onClick: () => restoreDraft(oldDrafts, futureDrafts) });
    redoButton = btn('Redo', { sm: true, disabled: !futureDrafts.length, onClick: () => restoreDraft(futureDrafts, oldDrafts) });
    mount(dock, h('h2', 'Experiment draft'),
      choose('Workflow', [['circuit', 'Circuit state snapshots'], ['dynamics', 'Lindblad dynamics']], draft.kind,
        kind => { editor = -1; setDraft({ kind }); }),
      choose('Workspace mode', [['explore', 'Explore'], ['scientist', 'Scientist'], ['engineer', 'Engineer']], viewMode,
        mode => { viewMode = mode; renderDraft(); renderResult(); }),
      draft.kind === 'circuit' ? [
        h('search', field('Filter templates', h('input', {
          class: 'input', type: 'search', value: templateFilter, placeholder: 'Search 46 circuits (QAOA, QFT, QEC, Ising…)',
          autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false',
          oninput: e => {
            const pos = e.target.selectionStart;
            templateFilter = e.target.value;
            renderDraft();
            const inp = dock.querySelector('search input');
            if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch {} }
          },
        }))),
        choose('Load template', groupedTemplateOptions(CIRCUIT_TEMPLATES, 'Select a template', templateFilter), '',
          key => { if (key) loadCircuit(CIRCUIT_TEMPLATES[key]); }),
        field('Experiment name', h('input', { class: 'input', value: circuit.name, maxlength: 100,
          oninput: e => setDraft({ circuit: { ...draft.circuit, name: e.target.value } }, false) })),
        actions(btn('Use Gate Bench draft', { sm: true, onClick: () => loadCircuit(getBenchCircuit()) }), undoButton, redoButton),
        section(h('h3', 'Circuit gates'),
          choose('Qubit count', Array.from({ length: LIMITS.qubits }, (_, i) => [i + 1, i + 1]), circuit.qubits,
            value => { loadCircuit({ ...circuit, qubits: Number(value) }); renderDraft(); }),
          circuit.ops.length ? table('Draft gate list', ['Step', 'Gate', 'Wires', ''], circuit.ops.map((op, i) => [
            i + 1, btn(op.gate.toUpperCase(), { sm: true, title: `Edit gate ${i + 1}`, onClick: () => editGate(op, i) }), op.qubits.join(','),
            btn('', { icon: 'close', title: `Remove gate ${i + 1}`, sm: true, onClick: () => loadCircuit({ ...circuit, ops: circuit.ops.filter((_, k) => k !== i) }) }),
          ])) : h('p', 'Initial state |0…0⟩. Add a gate to build a circuit.'),
          h('div', { class: 'q3d-work-section', 'data-q3d-gate-editor': '' },
            choose('Gate', Object.keys(UNITARY_GATES).map(g => [g, g.toUpperCase()]), gateName,
              value => { gateName = value; renderDraft(); dock.querySelector('[data-q3d-gate-editor] select')?.focus(); }),
            field('Wire indices (comma separated)', h('input', { class: 'input', value: wires, oninput: e => { wires = e.target.value; } })),
            UNITARY_GATES[gateName][1] > 0 && field('Parameters in radians', h('input', { class: 'input', value: params, oninput: e => { params = e.target.value; } })),
            actions(btn(editor < 0 ? 'Add gate' : 'Update gate', { sm: true, onClick: commitGate }),
              editor >= 0 && btn('Cancel edit', { sm: true, onClick: () => { editor = -1; renderDraft(); } })))),
        section(h('h3', 'Run settings'),
          h('div', { class: 'q3d-work-fields' },
            number('Shots', draft.shots, shots => setDraft({ shots }, false), { min: 1, max: LIMITS.shots, step: 1 }),
            number('Seed', draft.seed, seed => setDraft({ seed }, false), { min: 0, max: 4294967295, step: 1 })),
          choose('Noise channel', Object.entries(NOISE_CHANNELS), draft.noiseChannel ?? 'depolarizing',
            noiseChannel => setDraft({ noiseChannel }, false)),
          number('Noise probability', draft.noise, noise => setDraft({ noise }, false), { min: 0, max: 0.2, step: 0.001 })),
        h('details', { open: showQasm, ontoggle: e => { if (e.target.isConnected) showQasm = e.target.open; } },
          h('summary', 'Import OpenQASM 3'),
          field('OpenQASM 3 source', h('textarea', { class: 'input', value: qasmSource, maxlength: 12000, spellcheck: 'false',
            oninput: e => { qasmSource = e.target.value; } })),
          btn('Import into draft', { sm: true, onClick: importQasm })),
      ] : [
        h('search', field('Filter dynamics models', h('input', {
          class: 'input', type: 'search', value: modelFilter, placeholder: 'Search 22 models (Heron, Willow, Floquet, Zeno…)',
          autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false',
          oninput: e => {
            const pos = e.target.selectionStart;
            modelFilter = e.target.value;
            renderDraft();
            const inp = dock.querySelector('search input');
            if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch {} }
          },
        }))),
        choose('Load model', groupedTemplateOptions(DYNAMICS_TEMPLATES, 'Select a model', modelFilter), '',
          key => { if (key) setDraft({ dynamics: clone(DYNAMICS_TEMPLATES[key]) }); }),
        field('Experiment name', h('input', { class: 'input', value: dyn.name, maxlength: 100,
          oninput: e => setDraft({ dynamics: { ...draft.dynamics, name: e.target.value } }, false) })),
        actions(undoButton, redoButton),
        section(h('h3', 'Hamiltonian and relaxation'), h('p', 'H/ℏ = (Δ Z + Ω cos(ωt) X)/2. Zero T1 or T2 disables that input.'),
          choose('Initial basis state', [[0, '|0⟩'], [1, '|1⟩']], dyn.initial,
            v => setDraft({ dynamics: { ...draft.dynamics, initial: Number(v) } })),
          h('div', { class: 'q3d-work-fields' },
            [['omega', 'Ω (rad/µs)', -100, 100], ['detuning', 'Δ (rad/µs)', -100, 100], ['frequency', 'ω (rad/µs)', 0, 100],
              ['t1', 'T1 (µs)', 0, 10000], ['t2', 'T2 (µs)', 0, 10000], ['time', 'Duration (µs)', 0.001, 1000], ['steps', 'RK4 steps', 100, 2000]]
              .map(([key, label, min, max]) => number(label, dyn[key], value => setDraft({ dynamics: { ...draft.dynamics, [key]: value } }, false),
                { min, max, step: key === 'steps' ? 1 : 'any' })))),
      ],
      section(h('h3', 'Annotation'),
        field('Experiment note (saved in manifest)', h('input', {
          class: 'input', value: draft.note || '', maxlength: 600, placeholder: 'Hypothesis, device target, or parameter rationale…',
          oninput: e => setDraft({ note: e.target.value }, false),
        }))),
      viewMode === 'explore' && h('p', { class: 'q3d-work-guide' }, draft.kind === 'circuit'
        ? 'Run an experiment and scrub the checkpoints to see how each gate changes the selected qubit.'
        : 'Run the model to see the population difference ⟨Z⟩ evolve over simulation time.'));
  }

  async function launch(sourceDraft = draft) {
    if (busy) return;
    const controller = new AbortController();
    busy = controller;
    const capturedDraft = structuredClone(sourceDraft);
    live.hidden = true;
    liveCheckpoint = null;
    stopPlayback();
    renderTitle();
    try {
      const run = await executeResearchRun(ctx.api, capturedDraft, ctx.session.version,
        message => { if (!disposed) setStatus(message); }, controller.signal, event => {
          if (disposed) return;
          if (event.sequence !== (liveCheckpoint?.sequence ?? -1) + 1 ||
              (liveCheckpoint && event.runId !== liveCheckpoint.runId)) {
            throw new Error('The local checkpoint sequence was interrupted.');
          }
          liveCheckpoint = event;
          live.hidden = false;
          live.textContent = `Live checkpoint ${event.sequence + 1} / ${event.total} · ${event.operation ?? 'Initial state'} · norm ${textValue(event.norm)}`;
        });
      controller.signal.throwIfAborted();
      if (disposed) return;
      openRequest++;
      setActive(run);
      try {
        await ctx.runs.save(run);
        if (!disposed && active?.id === run.id) setStatus('Run completed and saved.');
        if (!disposed) refreshHistory();
      } catch (error) {
        if (!disposed && active?.id === run.id) setStatus('Run completed. Saving failed. Export the manifest and data. ' + error.message, true);
      }
    } catch (error) {
      if (!disposed) setStatus(controller.signal.aborted ? 'Stopped scheduling checkpoints.' : error.message, !controller.signal.aborted);
    } finally {
      busy = null;
      live.hidden = true;
      if (!disposed) renderTitle();
    }
  }

  async function loadSaved(id, compare = false) {
    const request = compare ? ++compareRequest : ++openRequest;
    const applies = () => !disposed && request === (compare ? compareRequest : openRequest);
    try {
      const run = await verifyResearchRun(await ctx.runs.get(id));
      if (!applies()) return;
      if (compare) {
        if (!active || active.id === run.id) throw new Error('Choose a different saved run.');
        const current = active.result.manifest.input, prior = run.result.manifest.input;
        if (prior.kind !== current.kind || (current.kind === 'circuit' && prior.circuit.qubits !== current.circuit.qubits)) {
          throw new Error('Comparison requires the same workflow and, for circuits, the same qubit count.');
        }
        comparison = run;
        setStatus('Comparison loaded.');
        renderResult();
      } else {
        setActive(run);
        setStatus('Saved run loaded. Checkpoint checksums verified.');
      }
    } catch (error) { if (applies()) setStatus(error.message, true); }
  }

  async function openRunFile(file) {
    if (!file) return;
    if (busy) { setStatus('Wait for the active run to finish before opening a file.', true); return; }
    if (file.size > 3 * 1024 * 1024) { setStatus('The run file exceeds 3 MiB.', true); return; }
    const request = ++openRequest;
    try {
      const run = await verifyResearchRun(JSON.parse(await file.text()));
      if (disposed || request !== openRequest) return;
      const { manifest, snapshots, artifacts } = run.result;
      if (!manifest.input || !Array.isArray(manifest.warnings) || typeof run.name !== 'string') {
        throw new Error('The run file is missing required provenance.');
      }
      if (manifest.input.kind === 'circuit') {
        const circuit = validateCircuit(manifest.input.circuit);
        if (snapshots.length !== circuit.ops.length + 1) throw new Error('The circuit and checkpoint counts do not match.');
        snapshots.forEach((snapshot, i) => {
          if (snapshot.time?.value !== i || snapshot.time?.unit !== 'gate index') throw new Error('A checkpoint has an invalid gate index.');
          const norm = amplitudeRows(snapshot.amplitudes, circuit.qubits).reduce((sum, row) => sum + row.probability, 0);
          if (Math.abs(norm - 1) > 1e-9) throw new Error('An imported checkpoint failed normalization.');
        });
        if (typeof artifacts?.qasm !== 'string' || !artifacts.sampling?.counts) throw new Error('The circuit result is missing QASM or sample counts.');
      } else if (manifest.input.kind !== 'dynamics' ||
        snapshots.some((row, i) => !Number.isFinite(row.time?.value) || row.time.unit !== 'µs' ||
          (i > 0 && row.time.value < snapshots[i - 1].time.value) ||
          !Number.isFinite(row.z) || !Number.isFinite(row.purity)) ||
        !Number.isFinite(artifacts?.refined?.trace) || !Number.isFinite(artifacts?.finalZDifference)) {
        throw new Error('The imported dynamics checkpoints are invalid.');
      }
      setActive(run);
      setStatus('Run file opened and checksum verified.');
    } catch (error) {
      if (!disposed && request === openRequest) setStatus(error.message, true);
    }
  }

  function setActive(run) {
    stopPlayback();
    compareRequest++;
    active = run;
    comparison = null;
    index = run.result.snapshots.length - 1;
    selectedQubit = 0;
    subQubitA = 0;
    subQubitB = run.result.manifest.input.kind === 'circuit' && run.result.manifest.input.circuit.qubits > 1 ? 1 : 0;
    resultView = 'state';
    renderTitle();
    renderTimeline();
    renderResult();
  }

  function exportCsv() {
    const { manifest, snapshots, artifacts } = active.result;
    const data = manifest.input.kind === 'circuit'
      ? [['basis', 'real', 'imaginary', 'phase_rad', 'ideal_probability', 'final_sample_count'],
        ...amplitudeRows(snapshots[index].amplitudes, manifest.input.circuit.qubits).map(row =>
          [row.basis, row.re, row.im, row.phase, row.probability,
            index === snapshots.length - 1 ? artifacts.sampling.counts[row.basis] ?? 0 : null])]
      : [['checkpoint', 'time_us', 'z_expectation', 'excited_probability', 'purity'],
        ...snapshots.map(row => [row.sequence, row.time.value, row.z, (1 - row.z) / 2, row.purity])];
    download(`${active.id}-${manifest.input.kind === 'circuit' ? 'checkpoint-' + index : 'dynamics'}.csv`,
      data.map(row => row.join(',')).join('\n') + '\n', 'text/csv');
  }

  function rerun() {
    const input = active.result.manifest.input;
    if (input.kind === 'circuit') {
      launch({ kind: 'circuit', circuit: input.circuit, shots: input.shots, seed: input.seed,
        noise: input.noise, noiseChannel: input.noiseChannel });
    } else {
      const a = input.args;
      launch({ kind: 'dynamics', dynamics: { name: input.name, omega: a.drive.X * 2, detuning: a.hamiltonian.Z * 2,
        frequency: a.drive_frequency, t1: a.t1, t2: a.t2, time: a.time, steps: a.steps, initial: a.initial_state } });
    }
  }

  function renderTitle() {
    mount(title, h('h2', 'Research Studio'),
      actions(btn('Run experiment', { sm: true, icon: 'play', kind: 'primary', disabled: Boolean(busy), onClick: () => launch() }),
        busy && btn('Stop', { sm: true, onClick: () => busy?.abort() }),
        active && btn('Rerun saved inputs', { sm: true, disabled: Boolean(busy), onClick: rerun }),
        active && btn('Export CSV', { sm: true, onClick: exportCsv }),
        active && btn('Export HTML Report', { sm: true, onClick: () => download(active.id + '-report.html', buildResearchHtmlReport(active, index), 'text/html') }),
        active && btn('Export run JSON', { sm: true, onClick: () => download(active.id + '.json', JSON.stringify(active, null, 2), 'application/json') })));
  }

  function selectCheckpoint(value) {
    if (!active) return;
    index = Math.max(0, Math.min(active.result.snapshots.length - 1, value));
    const range = timeline.querySelector('input[type=range]');
    if (range) range.value = index;
    timeline.querySelector('.q3d-work-state').textContent = checkpointLabel();
    renderResult(false);
  }

  function checkpointLabel() {
    const snap = active.result.snapshots[index];
    return snap.time.unit === 'gate index'
      ? `Checkpoint ${index} / ${active.result.snapshots.length - 1} · ${snap.operation?.toUpperCase() || 'Initial state'}`
      : `Checkpoint ${index} / ${active.result.snapshots.length - 1} · t = ${textValue(snap.time.value)} µs`;
  }

  function stopPlayback() {
    clearInterval(playTimer);
    playTimer = null;
    const play = timeline.querySelector('[data-replay]');
    if (play) play.textContent = 'Play checkpoints';
  }

  function togglePlayback() {
    if (playTimer) stopPlayback();
    else {
      if (index === active.result.snapshots.length - 1) selectCheckpoint(0);
      playTimer = setInterval(() => {
        selectCheckpoint(index + 1);
        if (index === active.result.snapshots.length - 1) {
          stopPlayback();
          renderTimeline();
        }
      }, playbackSpeed);
    }
    renderTimeline();
  }

  function renderTimeline() {
    timeline.hidden = !active;
    if (!active) return;
    const manual = step => { stopPlayback(); selectCheckpoint(index + step); };
    mount(timeline, h('div', { class: 'q3d-work-toolbar' }, h('span', { class: 'q3d-work-state' }, checkpointLabel()),
      actions(btn('Previous', { sm: true, onClick: () => manual(-1) }), btn('Next', { sm: true, onClick: () => manual(1) }),
        h('button', { class: 'btn sm', type: 'button', 'data-replay': '', onclick: togglePlayback }, playTimer ? 'Pause replay' : 'Play checkpoints'),
        choose('Replay interval', [[700, '700 ms'], [350, '350 ms'], [150, '150 ms']], playbackSpeed, value => {
          const playing = Boolean(playTimer);
          stopPlayback();
          playbackSpeed = Number(value);
          if (playing) togglePlayback();
          else renderTimeline();
        }))),
      h('input', { type: 'range', min: 0, max: active.result.snapshots.length - 1, step: 1, value: index,
        'aria-label': 'Simulation checkpoint', oninput: e => { stopPlayback(); selectCheckpoint(Number(e.target.value)); } }));
  }

  function renderInspector() {
    if (disposed) return;
    const manifest = active?.result.manifest;
    const available = history.filter(item => item.id !== active?.id);
    mount(inspector, h('h2', 'Run inspector'),
      manifest && h('div', { class: 'q3d-work-section' },
        h('h3', active.name), h('p', manifest.backend),
        h('p', `${manifest.representation} · ${textValue(manifest.durationMs)} ms wall time`),
        manifest.note && h('p', { class: 'q3d-work-guide' }, manifest.note),
        h('p', { class: 'q3d-work-state' }, `Version ${manifest.experimentVersion.slice(7, 19)}`),
        viewMode !== 'explore' && h('details', h('summary', 'Provenance and assumptions'),
          manifest.warnings.map(w => h('p', w)), h('pre', { class: 'q3d-work-pre' }, JSON.stringify(manifest, null, 2)))),
      section(h('div', { class: 'q3d-work-toolbar' }, h('h3', 'Saved runs'),
        btn('Refresh', { sm: true, onClick: refreshHistory })),
        field('Open run JSON', h('input', { type: 'file', class: 'input', accept: '.json,application/json',
          onchange: e => { openRunFile(e.target.files?.[0]); } })),
        historyMessage && h('p', { class: 'q3d-work-error' }, historyMessage),
        !history.length && !historyMessage && h('p', 'Completed experiments appear here.'),
        h('div', { class: 'q3d-work-runs' }, history.map(item => btn(`${item.name} · ${new Date(item.startedAt).toLocaleString()}`, {
          sm: true, kind: item.id === active?.id ? 'primary' : 'ghost', onClick: () => loadSaved(item.id),
        }))),
        active && available.length > 0 && choose('Compare with saved run', [['', 'None'], ...available.map(item => [item.id, item.name])],
          comparison?.id ?? '', id => {
            if (id) loadSaved(id, true);
            else { compareRequest++; comparison = null; renderResult(); }
          })),
      manifest && viewMode === 'engineer' && section(h('h3', 'Checkpoint log'),
        table('Checkpoint sequence and time', ['Sequence', 'Model time', 'Recorded UTC'],
          active.result.snapshots.map(row => [row.sequence, `${textValue(row.time.value)} ${row.time.unit}`, row.recordedAt]))),
      manifest && viewMode === 'engineer' && section(h('h3', 'Engine operations'),
        h('p', manifest.input.kind === 'circuit'
          ? 'export_circuit · statevector · sample · density (when enabled)'
          : 'open_system · coarse integration and a second solve with twice the steps')));
  }

  function renderResult(updateInspector = true) {
    const manifest = active?.result.manifest;
    const isCircuit = manifest?.input.kind === 'circuit';
    stageWrap.style.display = isCircuit ? '' : 'none';
    plot.style.display = isCircuit ? 'none' : '';
    if (!active) {
      mount(plot, h('div', { class: 'q3d-work-scene-note' }, h('p', 'Run a circuit or physics model to inspect its checkpoints.')));
      mount(data);
      renderInspector();
      return;
    }
    const { snapshots, artifacts } = active.result;
    const snap = snapshots[index];
    if (isCircuit) {
      const { circuit } = manifest.input;
      const reduced = reducedQubit(snap.amplitudes, circuit.qubits, selectedQubit);
      vector = reduced.bloch;
      if (!stage && visible) {
        stage = new Stage3D(stageWrap);
        stage.hudCanvas.setAttribute('aria-hidden', 'true');
        stage.camera.setPreset(0.62, 0.36, 5.8);
      }
      if (visible && stage && !frame) { lastTime = performance.now(); frame = requestAnimationFrame(animate); }
      const exact = amplitudeRows(snap.amplitudes, circuit.qubits);
      const final = amplitudeRows(snapshots.at(-1).amplitudes, circuit.qubits);
      let content;
      if (resultView === 'state') {
        content = [
          h('p', BASIS + ' A single-qubit reduction omits entanglement correlations in the global state.'),
          table('Selected qubit observables', ['⟨X⟩', '⟨Y⟩', '⟨Z⟩', 'Purity', 'Entropy (bits)'],
            [[...reduced.bloch, reduced.purity, reduced.entropy].map(textValue)]),
          viewMode !== 'explore' && table('Reduced density matrix ρ', ['Basis', '|0⟩', '|1⟩'],
            reduced.rho.map((row, i) => [`⟨${i}|`, ...row.map(([re, im]) => `${textValue(re)} ${im < 0 ? '−' : '+'} ${textValue(Math.abs(im))}i`)]), 'q3d-work-matrix'),
          table('Full statevector at the selected checkpoint', ['Basis', 'Real', 'Imaginary', 'Phase (rad)', 'Probability'],
            exact.map(row => [row.basis, row.re, row.im, row.phase, row.probability].map((v, i) => i ? textValue(v) : v))),
        ];
      } else if (resultView === 'matrix') {
        content = matrixInspector(pureDensity(snap.amplitudes), { label: 'Ideal global density matrix', basisQubits: circuit.qubits });
      } else if (resultView === 'subsystem') {
        if (circuit.qubits < 2) {
          content = h('p', 'Two-qubit subsystem partial trace requires at least two qubits.');
        } else {
          if (subQubitA >= circuit.qubits) subQubitA = 0;
          if (subQubitB >= circuit.qubits || subQubitB === subQubitA) subQubitB = (subQubitA + 1) % circuit.qubits;
          const sub = reducedTwoQubit(snap.amplitudes, circuit.qubits, subQubitA, subQubitB);
          const wireOpts = Array.from({ length: circuit.qubits }, (_, i) => [i, `q[${i}]`]);
          content = [
            actions(
              choose('Wire A', wireOpts, subQubitA, v => { subQubitA = Number(v); if (subQubitB === subQubitA) subQubitB = (subQubitA + 1) % circuit.qubits; renderResult(false); }),
              choose('Wire B', wireOpts.filter(([i]) => i !== subQubitA), subQubitB, v => { subQubitB = Number(v); renderResult(false); }),
            ),
            h('p', `2-qubit reduced density matrix ρ(q[${sub.qa}], q[${sub.qb}]) · Trace = ${textValue(sub.trace)} · Purity Tr(ρ²) = ${textValue(sub.purity)} (1 = pure separable from rest, < 1 = entangled with environment).`),
            matrixInspector(sub, { label: `Reduced subsystem ρ(q[${sub.qa}], q[${sub.qb}])`, basisQubits: 2 }),
          ];
        }
      } else if (resultView === 'shots') {
        const noisy = artifacts.noisy;
        const byBasis = new Map((noisy?.top || []).map(item => [item.state, item.p]));
        content = [
          h('p', `Final checkpoint only. Ideal sample · ${manifest.shots} shots · seed ${manifest.seed}.`),
          noisy && h('p', `Noisy final state · trace ${textValue(noisy.trace)} · purity ${textValue(noisy.purity)} · fidelity to ideal ${textValue(noisy.fidelity_to_ideal)}. Up to 32 noisy outcomes returned.`),
          h('div', { class: 'q3d-work-hist', role: 'region', 'aria-label': 'Sample frequency histogram', tabindex: '0' },
            final.filter(row => artifacts.sampling.counts[row.basis]).map(row => {
              const frequency = artifacts.sampling.counts[row.basis] / manifest.shots;
              return h('div', { class: 'q3d-work-hist-row' }, row.basis,
                h('progress', { value: frequency, max: 1, 'aria-label': `Sample frequency for ${row.basis}` }),
                `${(100 * frequency).toFixed(1)}%`);
            })),
          table('Final probabilities and seeded counts', ['Basis', 'Ideal P', 'Count', 'Frequency', ...(noisy ? ['Noisy P'] : [])],
            final.map(row => {
              const count = artifacts.sampling.counts[row.basis] ?? 0;
              return [row.basis, textValue(row.probability), count, textValue(count / manifest.shots), ...(noisy ? [textValue(byBasis.get(row.basis))] : [])];
            })),
        ];
      } else if (resultView === 'correlations') {
        const pairs = zzCorrelations(snap.amplitudes, circuit.qubits);
        content = [
          h('p', 'Connected correlation is ⟨ZiZj⟩ − ⟨Zi⟩⟨Zj⟩. A nonzero value alone does not establish entanglement.'),
          pairs.length ? table('Pairwise Z correlations at the selected checkpoint', ['First wire', 'Second wire', '⟨ZiZj⟩', 'Connected'],
            pairs.map(pair => [`q[${pair.a}]`, `q[${pair.b}]`, textValue(pair.zz), textValue(pair.connected)]))
            : h('p', 'Pairwise correlations require two or more qubits.'),
        ];
      } else {
        const other = comparison?.result;
        if (other) {
          const prior = amplitudeRows(other.snapshots.at(-1).amplitudes, circuit.qubits);
          const distance = final.reduce((sum, row, i) => sum + Math.abs(row.probability - prior[i].probability), 0) / 2;
          content = [h('p', `Final ideal states · ${active.name} and ${comparison.name} · probability total variation distance ${textValue(distance)}.`),
            table('Final distribution comparison', ['Basis', 'Active P', 'Compared P', 'ΔP'], final.map((row, i) =>
              [row.basis, textValue(row.probability), textValue(prior[i].probability), textValue(row.probability - prior[i].probability)]))];
        } else content = h('p', 'Select a compatible saved run in the inspector to compare final distributions.');
      }
      mount(data, h('div', { class: 'q3d-work-toolbar' }, h('h3', `Reduced qubit · ${active.name}`),
        actions(choose('Qubit', Array.from({ length: circuit.qubits }, (_, i) => [i, `q[${i}]`]), selectedQubit,
          value => { selectedQubit = Number(value); renderResult(); data.querySelector('select')?.focus(); }),
          btn('+X', { sm: true, onClick: () => stage?.camera.setPreset(0, 0.06, 5.8) }),
          btn('+Y', { sm: true, onClick: () => stage?.camera.setPreset(Math.PI / 2, 0.06, 5.8) }),
          btn('+Z', { sm: true, onClick: () => stage?.camera.setPreset(0.45, 1.38, 5.8) }),
          btn('Reset camera', { sm: true, onClick: () => stage?.camera.setPreset(0.62, 0.36, 5.8) }),
          btn('Export QASM 3', { sm: true, onClick: () => download(active.id + '.qasm', artifacts.qasm) }))),
        actions(...[['state', 'State'], ['matrix', 'Density matrix'], ['subsystem', 'Subsystem (2q)'], ['shots', 'Final measurements'], ['correlations', 'Z correlations'], ['compare', 'Compare']].map(([id, label]) =>
          h('button', { class: `btn sm${resultView === id ? ' primary' : ''}`, type: 'button', 'aria-pressed': String(resultView === id),
            'data-view': id, onclick: () => { resultView = id; renderResult(); data.querySelector(`[data-view="${id}"]`)?.focus(); } }, label))),
        content);
    } else {
      vector = null;
      const svgEl = drawObservables(snapshots, snap, comparison);
      mount(plot, svgEl);
      const compared = comparison?.result.snapshots.at(-1);
      mount(data, h('div', { class: 'q3d-work-toolbar' }, h('h3', `Lindblad observables · ${active.name}`),
        btn('Export SVG', { sm: true, onClick: () => download(active.id + '-plot.svg', svgEl.outerHTML, 'image/svg+xml') })),
        h('p', `Solid line: ⟨Z⟩. Dashed line: purity.${compared ? ' Dotted line: comparison ⟨Z⟩.' : ''}  Selected checkpoint t = ${textValue(snap.time.value)} µs.`),
        table('Selected dynamics checkpoint', ['⟨Z⟩', 'P(1)', 'Purity', 'Final trace', 'Final Δ⟨Z⟩ (step refinement)'],
          [[snap.z, (1 - snap.z) / 2, snap.purity, artifacts.refined.trace, artifacts.finalZDifference].map(textValue)]),
        compared && table('Final observable comparison', ['Run', 'End time (µs)', '⟨Z⟩', 'Purity'],
          [[active.name, snapshots.at(-1)], [comparison.name, compared]].map(([name, row]) =>
            [name, textValue(row.time.value), textValue(row.z), textValue(row.purity)])),
        h('details', h('summary', 'All numerical checkpoints'),
          table('Dynamics time series', ['Checkpoint', 'Time (µs)', '⟨Z⟩', 'P(1)', 'Purity'],
            snapshots.map(row => [row.sequence, row.time.value, row.z, (1 - row.z) / 2, row.purity].map(textValue)))));
    }
    if (updateInspector) renderInspector();
  }

  function animate(now) {
    if (!visible || disposed || !stage || !vector) { frame = 0; return; }
    stage.camera.stepLerp(Math.min(0.05, (now - lastTime) / 1000));
    drawBloch(stage, vector);
    lastTime = now;
    frame = requestAnimationFrame(animate);
  }
  let lastTime = 0;
  const resize = new ResizeObserver(() => { if (visible && vector) stage?.resize(); });
  resize.observe(stageWrap);
  renderDraft();
  renderTitle();
  renderTimeline();
  renderResult();
  return {
    show() {
      if (visible) return;
      visible = true;
      lastTime = performance.now();
      renderResult();
      if (vector) stage?.resize();
      refreshHistory();
    },
    hide() {
      visible = false;
      stopPlayback();
      cancelAnimationFrame(frame);
      frame = 0;
      renderTimeline();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      stopPlayback();
      busy?.abort();
      resize.disconnect();
      stage?.dispose();
    },
  };
}
