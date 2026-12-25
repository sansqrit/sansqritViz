/** Domain libraries: one worked example a field, each with its assumptions, a baseline and a cost. */
import { h, btn, tag, field, select, table, tabs, mount, alertBox, spinner, fmtMs, fmtNum } from '../ui.js';
import { lineChart } from '../charts.js';
import { card, grid, num, page } from '../pickers.js';

export default {
  async mount(el, ctx) {
    const [D, I, S] = await Promise.all([ctx.core('domains'), ctx.core('instruments'), ctx.core('semantics')]);

    const groups = [
      ...Object.entries(D.DOMAINS).map(([group, items]) => ({ group, items, from: 'domains' })),
      ...Object.entries(I.INSTRUMENTS).map(([group, items]) => ({ group, items, from: 'instruments' })),
    ];
    const names = { materials: 'Materials', physics: 'Physics', biology: 'Biology', control: 'Control', sensing: 'Sensing and metrology', experimental: 'Experimental research' };
    const options = groups.flatMap(({ group, items }) => items.map((it) => [`${group}/${it.id}`, `${names[group] || group} — ${it.name}`]));
    const pick = select(options, options[0][0], () => renderOptions());
    const out = h('div', { style: 'margin-top:14px' });
    const optionsBox = h('div', { style: 'margin-top:4px' });

    // each example takes a few numbers; the ones worth exposing are listed here
    const KNOBS = {
      'materials/hubbard-lattice': [['rows', 2], ['cols', 2], ['t', 1], ['U', 4]],
      'materials/band-structure': [['sites', 8], ['t', 1]],
      'materials/bcs-pairing': [['levels', 6], ['g', 0.4], ['pairs', 3]],
      'physics/z2-plaquette': [['coupling', 1]],
      'physics/scalar-field': [['sites', 2], ['mass', 1], ['cutoff', 6], ['lambda', 0]],
      'physics/hamiltonian-simulation': [['sites', 4], ['time', 1]],
      'biology/hp-fold': [],
      'biology/docking-score': [['maxContacts', 2]],
      'control/shaped-pulse': [['slices', 20], ['drift', 0.15], ['maxAmplitude', 2], ['iterations', 400]],
      'control/decoupling-sweep': [['noiseAmplitude', 1], ['correlationTime', 0.5], ['realisations', 400]],
      'sensing/ramsey-sensitivity': [['dephasing', 0]],
      'sensing/phase-estimation': [['phase', 0.7], ['shots', 2000], ['qubits', 1]],
      'experimental/benchmark-decay': [['errorPerGate', 0.01], ['sequences', 40], ['shots', 500]],
      'experimental/hamiltonian-learning': [['coupling', 1.37], ['detuning', 0.2], ['points', 24], ['shots', 800]],
    };
    const SEQUENCES = ['HPHPPHHPHH', 'HHPHPPHH', 'HPHPHPH', 'HHHPPHHH'];
    let inputs = {};
    const sequence = select(SEQUENCES.map((s) => [s, s]), SEQUENCES[0]);

    function renderOptions() {
      inputs = {};
      const knobs = KNOBS[pick.value] || [];
      const fields = knobs.map(([name, value]) => { inputs[name] = num(value); return field(name, inputs[name]); });
      if (pick.value === 'biology/hp-fold') fields.push(field('sequence', sequence));
      mount(optionsBox, fields.length ? grid(...fields) : h('div', { class: 'small muted' }, 'This example takes no settings.'));
    }

    function settings() {
      const values = {};
      for (const [name, input] of Object.entries(inputs)) values[name] = Number(input.value);
      if (pick.value === 'biology/hp-fold') values.sequence = sequence.value;
      return values;
    }

    function run() {
      const [group, id] = pick.value.split('/');
      const entry = groups.find((g) => g.group === group).items.find((it) => it.id === id);
      mount(out, h('div', { class: 'row gap4' }, spinner(), 'Running the example and its baseline…'));
      try {
        const r = entry.run(settings());
        mount(out, render(r, entry));
      } catch (e) { mount(out, alertBox('err', e.message)); console.error('[domain example]', e); }
    }

    const numberOf = (v) => (typeof v === 'number' ? fmtNum(v, 6) : v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v));

    function render(r, entry) {
      const costRows = Object.entries(r.cost).filter(([, v]) => typeof v !== 'object').map(([what, value]) => ({ what, value: what === 'ms' ? fmtMs(value) : numberOf(value) }));
      const series = [];
      if (r.quantum && Array.isArray(r.quantum.rows) && r.quantum.rows.length && typeof r.quantum.rows[0] === 'object') {
        const keys = Object.keys(r.quantum.rows[0]).filter((k) => typeof r.quantum.rows[0][k] === 'number');
        const x = keys[0];
        for (const y of keys.slice(1, 4)) series.push({ name: y, points: r.quantum.rows.map((row) => ({ x: row[x], y: row[y] })) });
      }
      if (r.quantum && Array.isArray(r.quantum.trace)) series.push({ name: 'fidelity', points: r.quantum.trace.map((y, x) => ({ x, y })) });
      if (r.quantum && Array.isArray(r.quantum.energies)) {
        series.push({ name: 'computed', points: r.quantum.energies.map((y, x) => ({ x, y })) });
        if (r.classical && Array.isArray(r.classical.energies)) series.push({ name: 'closed form', points: r.classical.energies.map((y, x) => ({ x, y })) });
      }
      return [
        h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, tag(entry.name, 'blue'), h('span', { class: 'small muted' }, r.example)),
        alertBox('', r.reading),
        h('div', { class: 'section-title', style: 'margin-top:14px' }, 'What had to be true'),
        h('ul', { class: 'small', style: 'margin:6px 0 0 18px;line-height:1.6' }, r.assumptions.map((a) => h('li', a))),
        h('div', { class: 'tp-grid', style: 'margin-top:14px' },
          h('div', {}, h('div', { class: 'section-title' }, 'The classical baseline'),
            table([{ key: 'what', label: 'What' }, { key: 'value', label: 'Value' }],
              Object.entries(r.classical).filter(([k]) => k !== 'fold' && k !== 'contacts' && k !== 'rows').map(([what, value]) => ({ what, value: numberOf(value) })), { compact: true })),
          h('div', {}, h('div', { class: 'section-title' }, 'What it cost'),
            table([{ key: 'what', label: 'What' }, { key: 'value', label: 'Value', num: true }], costRows, { compact: true }))),
        series.length ? [h('div', { class: 'section-title', style: 'margin-top:14px' }, 'The numbers'), lineChart(series)] : null,
        r.quantum && Array.isArray(r.quantum.rows) && r.quantum.rows.length
          ? [h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Row by row'),
            table(Object.keys(r.quantum.rows[0]).filter((k) => typeof r.quantum.rows[0][k] !== 'object').map((key) => ({ key, label: key, num: typeof r.quantum.rows[0][key] === 'number', render: (row) => numberOf(row[key]) })), r.quantum.rows.slice(0, 24), { compact: true })]
          : null,
      ];
    }

    // ── the semantics reference ────────────────────────────────────────────────
    const semanticsOut = h('div');
    function renderSemantics() {
      const checked = S.checkSemantics();
      mount(semanticsOut,
        h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
          tag(`${checked.passed} of ${checked.rows.length} checked`, checked.failed ? 'amber' : 'green'),
          checked.unchecked.length ? tag(`${checked.unchecked.length} without an example`, 'amber') : null),
        alertBox(checked.failed ? 'warn' : 'ok', checked.reading),
        table([
          { key: 'id', label: 'Convention' },
          { key: 'rule', label: 'The rule' },
          { key: 'saw', label: 'What the engine did', render: (r) => h('span', { class: r.ok ? '' : 'danger' }, String(r.saw)) },
        ], checked.rows, { compact: true }),
        h('div', { class: 'section-title', style: 'margin-top:16px' }, 'Where this stops'),
        table([{ key: 'limit', label: 'Limit' }, { key: 'value', label: 'Value' }, { key: 'enforcedBy', label: 'Enforced by', mono: true }, { key: 'note', label: 'What it means' }], S.limits(), { compact: true }),
        h('div', { class: 'section-title', style: 'margin-top:16px' }, 'Computing models'),
        table([{ key: 'id', label: 'Model' }, { key: 'implemented', label: 'Implemented', render: (m) => tag(String(m.implemented), m.implemented === true ? 'green' : m.implemented === false ? 'slate' : 'amber') },
          { key: 'description', label: 'What it is here' }], S.MODELS, { compact: true }));
    }

    renderOptions();
    renderSemantics();

    const examplesPanel = h('div', {},
      card('Pick an example',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Every example here reports four things: what it set up, what had to be true for the number to mean anything, ',
          'the classical baseline computed in the same run, and what it cost. The baselines usually win at these sizes — ',
          'that is the honest state of the field, and the comparison is shown rather than hidden.'),
        field('Example', pick), optionsBox,
        h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Run it', { icon: 'play', kind: 'primary', onClick: run }))),
      card('Result', out));
    const semanticsPanel = h('div', {},
      card('The conventions, and the examples that check them',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Most hard-to-find bugs in quantum software are two pieces of code disagreeing about a convention. ',
          'Each one here is written down with a small circuit whose outcome is stated by hand, and every example ',
          'is run against the engine below — a convention with no example is only a claim.'),
        semanticsOut));
    const body = h('div', {}, examplesPanel);
    const bar = tabs([['examples', 'Worked examples'], ['semantics', 'Gate-model semantics']], 'examples', (id) => {
      bar.setActive(id);
      mount(body, id === 'examples' ? examplesPanel : semanticsPanel);
    });

    el.append(...page('Domain Libraries', bar, body));
  },
};
