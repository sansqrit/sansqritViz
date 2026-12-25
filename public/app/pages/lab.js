/**
 * Quantum Lab — six benches over the native engine, each one a thing you can actually try:
 *
 *   Designer      build a parameterised circuit by choosing its shape, and see what you built
 *   Training      train it by one of four gradient routes, against a classical baseline
 *   Device lab    read a machine's calibration (or a clearly-marked fake one), and run under it
 *   Repeatability run the same circuit many times and see whether the spread is only shot noise
 *   Profile editor change a machine's numbers by hand, with every refused change explained
 *   Exact or not  answer one circuit every way, check each claim, then the test an approximation
 *                 is supposed to fail
 *
 * Every number on this page comes from the local simulator unless a line says otherwise, and the
 * page says so where a reader might otherwise assume hardware.
 */
import { h, btn, field, select, table, mount, alertBox, spinner, tag, fmtNum, toast, confirmDialog, promptDialog } from '../ui.js';
import { lineChart, countsChart } from '../charts.js';
import { card, grid, num, page } from '../pickers.js';
import { buildPqc } from '../pqc.js';

const f = (x, d = 4) => (typeof x === 'number' ? fmtNum(x, d) : String(x ?? '—'));


export default {
  async mount(el, ctx) {
    let disposed = false;
    let built = buildPqc({ qubits: 4, layers: 2, rotations: ['ry'], entangler: 'line', reupload: true, features: 2 });

    const engineOp = async (name, args) => {
      const r = await ctx.api.post(`/api/v4/engine/${name}`, args);
      return r.result !== undefined ? r.result : r;
    };

    // ── Designer ─────────────────────────────────────────────────────────────
    const qubits = num(4, { min: 1, max: 12 });
    const layers = num(2, { min: 1, max: 12 });
    const features = num(2, { min: 1, max: 8 });
    const rotations = select([['ry', 'RY only'], ['rx,ry', 'RX then RY'], ['ry,rz', 'RY then RZ'], ['rx,ry,rz', 'RX, RY, RZ']], 'ry');
    const entangler = select([['line', 'Line (nearest neighbour)'], ['ring', 'Ring'], ['brick', 'Brickwork (alternating)'], ['all', 'All to all'], ['none', 'None']], 'line');
    const reupload = select([['yes', 'Yes: the data goes in again each layer'], ['no', 'No: the data goes in once']], 'yes');
    const designOut = h('div');

    function design() {
      built = buildPqc({
        qubits: Math.max(1, Math.min(12, +qubits.value | 0)),
        layers: Math.max(1, Math.min(12, +layers.value | 0)),
        rotations: rotations.value.split(','),
        entangler: entangler.value,
        reupload: reupload.value === 'yes',
        features: Math.max(1, Math.min(8, +features.value | 0)),
      });
      mount(designOut,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
          tag(`${built.parameters.length} parameters`, 'blue'),
          tag(`${built.gates} gates`, ''),
          tag(`${built.two_qubit_gates} two-qubit gates`, ''),
          tag(`about ${built.depth_estimate} layers deep`, ''),
          built.inputs.length ? tag(`${built.inputs.length} data inputs`, 'green') : null),
        h('div', { class: 'small muted', style: 'margin-bottom:8px' },
          'The parameters are named θ0, θ1, … and the data inputs x0, x1, …. Nothing is trained yet: this is the shape only.'),
        h('pre', { class: 'mono small', style: 'max-height:240px;overflow:auto;white-space:pre-wrap' },
          built.circuit.ops.map((o, i) => `${String(i).padStart(3)}  ${o.gate.padEnd(3)} q${o.qubits.join(',q')}${o.params ? `  ${o.params.join(', ')}` : ''}`).join('\n')));
    }

    const saveDesign = async () => {
      const name = await promptDialog('Save this circuit', 'A name for the file in your workspace.', 'pqc.json', 'Save');
      if (!name) return;
      try {
        await ctx.ws.write(name.endsWith('.json') ? name : `${name}.json`, JSON.stringify({ ...built.circuit, parameters: built.parameters, inputs: built.inputs }, null, 2));
        toast(`Saved ${name}`, 'ok', 2000);
      } catch (e) { toast(e.message, 'err', 5000); }
    };

    // ── Training ─────────────────────────────────────────────────────────────
    const route = select([['all', 'All three, side by side'], ['parameter_shift', 'Parameter shift (exact, two runs per parameter)'], ['adjoint', 'Adjoint (one sweep, simulator only)'], ['shot_adaptive', 'Shot-adaptive (buys shots until the error is met)']], 'all');
    const steps = num(60, { min: 5, max: 1000 });
    const rate = num(0.15, { min: 0.001, max: 2 });
    const trainSeed = num(1, { min: 0 });
    const trainOut = h('div', { class: 'small muted' }, 'Not trained yet.');

    async function train() {
      mount(trainOut, h('div', { class: 'row gap4' }, spinner(), 'Training on the local simulator…'));
      try {
        const r = await engineOp('gradient_methods', {
          study: 'training', method: route.value === 'all' ? undefined : route.value,
          steps: Math.max(5, +steps.value | 0), learning_rate: +rate.value, seed: +trainSeed.value | 0,
        });
        if (disposed) return;
        const runs = r.by_method || [];
        const ridge = r.classical_ridge_held_out_mse;
        const rows = runs.map((m) => ({
          route: m.method.replace(/_/g, ' '),
          train: f(m.train_mse, 6),
          held: f(m.held_out_mse, 6),
          beats: m.held_out_mse < ridge ? 'yes' : 'no',
          cost: `${f(m.counted, 0)} ${m.counted_what}`,
        }));
        rows.push({ route: 'ridge regression (classical)', train: '—', held: f(ridge, 6), beats: '—', cost: 'one least-squares solve' });
        const best = runs.length ? Math.min(...runs.map((m) => m.held_out_mse)) : Infinity;
        mount(trainOut,
          h('div', { class: 'small muted', style: 'margin-bottom:8px' }, r.task || ''),
          table([
            { key: 'route', label: 'Route' }, { key: 'train', label: 'Training error' },
            { key: 'held', label: 'Held-out error' }, { key: 'beats', label: 'Beats ridge?' }, { key: 'cost', label: 'Counted cost' },
          ], rows),
          runs.some((m) => (m.history || []).length)
            ? [h('h3', 'Loss while training'), lineChart(runs.filter((m) => (m.history || []).length).map((m) => ({ name: m.method.replace(/_/g, ' '), points: m.history.map((p) => ({ x: p.step, y: p.loss })) })))]
            : null,
          alertBox('', best < ridge
            ? 'The circuit model fit the held-out points better than ridge on this one split. One split at this size is not evidence of an advantage.'
            : 'Ridge matched or beat the circuit model here. That is the usual outcome at this size, and it is worth saying so.'),
          h('div', { class: 'small muted' }, r.note || ''),
          h('div', { class: 'small muted' }, 'Cost is counted in circuit runs or gate applications on this simulator. It is not a claim about time or money on any hardware.'));
      } catch (e) { if (!disposed) mount(trainOut, alertBox('err', e.message)); }
    }

    // ── Device lab ───────────────────────────────────────────────────────────
    const deviceShape = select([['line', 'Line'], ['ring', 'Ring'], ['grid', 'Grid']], 'line');
    const deviceQubits = num(5, { min: 2, max: 20 });
    const deviceSeed = num(2, { min: 0 });
    const deviceDoc = h('textarea', { class: 'input mono', rows: 5, placeholder: 'Paste a calibration document exported from your provider, or leave this empty to use a clearly-marked fake backend.', style: 'width:100%;font-size:12px' });
    const deviceOut = h('div', { class: 'small muted' }, 'Nothing loaded yet.');

    async function readDevice() {
      mount(deviceOut, h('div', { class: 'row gap4' }, spinner(), 'Reading…'));
      try {
        const text = deviceDoc.value.trim();
        const args = text
          ? { action: 'ingest', document: JSON.parse(text) }
          : { action: 'fake', shape: deviceShape.value, qubits: Math.max(2, +deviceQubits.value | 0), seed: +deviceSeed.value | 0 };
        const r = await engineOp('calibration', args);
        if (disposed) return;
        const profile = r.profile || r;
        const qubitRows = (profile.qubits || []).map((q, i) => ({ qubit: q.qubit ?? i, t1: f(q.t1_us, 1), t2: f(q.t2_us, 1), readout: f(q.readout_error ?? q.readout, 4), frequency: f(q.frequency_ghz, 3) }));
        mount(deviceOut,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            tag(profile.name || profile.backend || 'unnamed backend', 'blue'),
            tag(`${(profile.qubits || []).length} qubits`, ''),
            (r.synthetic || /synthetic/.test(profile.taken_at || '')) ? tag('synthetic: invented numbers, not a real machine', 'orange') : tag('from your document', 'green'),
            profile.taken_at ? tag(profile.taken_at.startsWith('synthetic') ? profile.taken_at : `calibrated ${profile.taken_at}`, '') : null),
          r.warnings && r.warnings.length ? alertBox('warn', `Fields the document did not carry: ${r.warnings.join('; ')}`) : null,
          r.noise_model ? h('div', { class: 'small', style: 'margin-bottom:8px' },
            `Noise model built from it: depolarising ${f(r.noise_model.depolarising_per_gate, 5)} per gate, readout flip ${f(r.noise_model.readout_flip, 4)}, mean T1 ${f(r.noise_model.mean_t1_us, 1)} µs.`) : null,
          qubitRows.length ? table([{ key: 'qubit', label: 'Qubit' }, { key: 't1', label: 'T1 (µs)' }, { key: 't2', label: 'T2 (µs)' }, { key: 'readout', label: 'Readout error' }, { key: 'frequency', label: 'Frequency (GHz)' }], qubitRows.slice(0, 20)) : null,
          r.round_trip ? h('div', { class: 'small muted' }, `Written back and read again: ${r.round_trip.same_after_writing_and_reading ? 'identical' : 'not identical — the document holds fields this does not keep'}.`) : null);
      } catch (e) { if (!disposed) mount(deviceOut, alertBox('err', e.message)); }
    }

    // ── Device profile editor ────────────────────────────────────────────────
    const editName = h('input', { class: 'input', value: 'my bench copy', style: 'width:100%' });
    const editChanges = h('textarea', { class: 'input mono', rows: 4, style: 'width:100%;font-size:12px', value: '0 t1_us 180\n1 readout_error 0.004' });
    const editOut = h('div', { class: 'small muted' }, 'Nothing edited yet.');
    let editedProfile = null;

    /** "0 t1_us 80" per line, with the lines that make no sense kept so the engine can say why. */
    function parseChanges() {
      return editChanges.value.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const bits = line.split(/[\s,=:]+/);
        return { qubit: Number(bits[0]), set: bits[1] || '', to: Number(bits[2]) };
      });
    }

    function editBase() {
      const text = deviceDoc.value.trim();
      return text
        ? { document: JSON.parse(text) }
        : { shape: deviceShape.value, qubits: Math.max(2, +deviceQubits.value | 0), seed: +deviceSeed.value | 0 };
    }

    async function applyEdits() {
      mount(editOut, h('div', { class: 'row gap4' }, spinner(), 'Applying…'));
      try {
        const r = await engineOp('calibration', { action: 'edit', name: editName.value || 'edited profile', changes: parseChanges(), ...editBase() });
        if (disposed) return;
        editedProfile = r;
        const profile = r.profile || {};
        const rows = (profile.qubits || []).map((q, i) => ({ qubit: q.qubit ?? i, t1: f(q.t1_us, 1), t2: f(q.t2_us, 1), readout: f(q.readout_error ?? q.readout, 4), frequency: f(q.frequency_ghz, 3) }));
        mount(editOut,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            tag(profile.name || 'edited profile', 'blue'),
            tag(`${r.applied} change${r.applied === 1 ? '' : 's'} applied`, r.applied ? 'green' : ''),
            r.refused ? tag(`${r.refused} refused`, 'orange') : null,
            r.synthetic ? tag('started from invented numbers', 'orange') : tag('started from your document', 'green'),
            tag(r.usable ? 'physically possible' : 'NOT physically possible', r.usable ? 'green' : 'red')),
          (r.physically_impossible || []).length ? alertBox('err', r.physically_impossible.join(' ')) : null,
          (r.changes_applied || []).length ? table([
            { key: 'qubit', label: 'Qubit' }, { key: 'field', label: 'Field' },
            { label: 'From', render: (x) => f(x.from, 4) }, { label: 'To', render: (x) => f(x.to, 4) },
          ], r.changes_applied) : null,
          (r.changes_refused || []).length ? h('div', { style: 'margin-top:10px' },
            h('h3', 'Refused, and why'),
            table([{ label: 'Change', render: (x) => `qubit ${x.change.qubit ?? '—'} · ${x.change.set || '—'} · ${x.change.to ?? '—'}` }, { key: 'why', label: 'Why' }], r.changes_refused)) : null,
          rows.length ? h('div', { style: 'margin-top:10px' }, h('h3', 'The profile now'),
            table([{ key: 'qubit', label: 'Qubit' }, { key: 't1', label: 'T1 (µs)' }, { key: 't2', label: 'T2 (µs)' }, { key: 'readout', label: 'Readout error' }, { key: 'frequency', label: 'Frequency (GHz)' }], rows.slice(0, 20))) : null,
          r.noise_model ? h('div', { class: 'small', style: 'margin-top:8px' },
            `Noise model that follows from it: depolarising ${f(r.noise_model.depolarising_per_gate, 5)} per gate, readout flip ${f(r.noise_model.readout_flip, 4)}, mean T1 ${f(r.noise_model.mean_t1_us, 1)} µs.`) : null,
          h('div', { class: 'small muted', style: 'margin-top:8px' }, r.honesty || ''));
      } catch (e) { if (!disposed) mount(editOut, alertBox('err', e.message)); }
    }

    async function saveProfile() {
      if (!editedProfile) { toast('Apply the changes first', 'warn'); return; }
      const name = await promptDialog('Save the profile as', `${(editName.value || 'profile').replace(/[^\w.-]+/g, '-')}.calibration.json`);
      if (!name) return;
      try {
        await ctx.ws.write(name.endsWith('.json') ? name : `${name}.json`, JSON.stringify(editedProfile.as_properties || editedProfile.profile, null, 2), { create: true });
        toast('Saved ' + name, 'ok');
      } catch (e) { toast(e.message, 'err', 6000); }
    }

    async function runEdited() {
      if (!editedProfile || !editedProfile.as_properties) { toast('Apply the changes first', 'warn'); return; }
      mount(editOut, h('div', { class: 'row gap4' }, spinner(), 'Running the design under the edited profile…'));
      try {
        const bound = { qubits: built.circuit.qubits, ops: built.circuit.ops.map((o) => ({ ...o, params: o.params ? o.params.map((p) => (typeof p === 'string' ? 0.4 : p)) : undefined })) };
        const r = await engineOp('calibration', { action: 'run', circuit: bound, shots: 4096, seed: 5, document: editedProfile.as_properties });
        if (disposed) return;
        mount(editOut,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            tag(r.backend || editName.value || 'edited profile', 'blue'),
            tag('edited profile: a model, not a machine', 'orange'),
            tag(`${f(r.shots, 0)} shots`, '')),
          h('div', { class: 'small', style: 'margin-bottom:8px' },
            `Distance between this run and the same run with no noise: ${f(r.distance_between_them, 4)}, against a sampling uncertainty of ${f(r.sampling_uncertainty, 4)}.`),
          alertBox('', r.reading || ''),
          h('h3', 'Under the edited profile'), countsChart(r.counts_under_the_machine || {}),
          h('h3', 'With no noise at all'), countsChart(r.counts_with_no_noise || {}),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, r.honesty || ''));
      } catch (e) { if (!disposed) mount(editOut, alertBox('err', e.message)); }
    }

    async function compareUnderDevice() {
      mount(deviceOut, h('div', { class: 'row gap4' }, spinner(), 'Running the designed circuit under this device…'));
      try {
        const bound = { qubits: built.circuit.qubits, ops: built.circuit.ops.map((o) => ({ ...o, params: o.params ? o.params.map((p) => (typeof p === 'string' ? 0.4 : p)) : undefined })) };
        const text = deviceDoc.value.trim();
        const document_ = text ? JSON.parse(text) : null;
        const r = await engineOp('calibration', {
          action: 'run', circuit: bound, shots: 4096, seed: 5,
          ...(document_ ? { document: document_ } : { shape: deviceShape.value, qubits: Math.max(2, +deviceQubits.value | 0) }),
        });
        if (disposed) return;
        const asRows = (counts) => Object.entries(counts || {}).map(([outcome, n]) => ({ outcome, n }));
        mount(deviceOut,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            tag(r.backend || 'backend', 'blue'),
            r.synthetic ? tag('invented device numbers', 'orange') : tag('from your document', 'green'),
            tag(`${f(r.shots, 0)} shots`, ''),
            r.repeats_itself ? tag('the same seed repeats', 'green') : tag('the same seed did not repeat', 'orange')),
          h('div', { class: 'small', style: 'margin-bottom:8px' },
            `Distance between the run under this machine and the same run with no noise: ${f(r.distance_between_them, 4)}, against a sampling uncertainty of ${f(r.sampling_uncertainty, 4)}.`),
          alertBox('', r.reading || ''),
          h('h3', 'Under the machine'),
          countsChart(r.counts_under_the_machine || {}),
          h('h3', 'With no noise at all'),
          countsChart(r.counts_with_no_noise || {}),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, r.honesty || ''));
      } catch (e) { if (!disposed) mount(deviceOut, alertBox('err', e.message)); }
    }

    // ── Repeatability ────────────────────────────────────────────────────────
    const repShots = num(2048, { min: 64, max: 200000 });
    const repRuns = num(8, { min: 2, max: 50 });
    const repConfidence = select([['0.9', '90%'], ['0.95', '95%'], ['0.99', '99%']], '0.95');
    const repOut = h('div', { class: 'small muted' }, 'Not run yet.');

    async function repeat() {
      mount(repOut, h('div', { class: 'row gap4' }, spinner(), 'Running the same circuit again and again…'));
      try {
        const bound = { qubits: built.circuit.qubits, ops: built.circuit.ops.map((o) => ({ ...o, params: o.params ? o.params.map((p) => (typeof p === 'string' ? 0.4 : p)) : undefined })) };
        const r = await engineOp('repeatability', { circuit: bound, shots: +repShots.value | 0, repeats: +repRuns.value | 0, confidence: +repConfidence.value });
        if (disposed) return;
        const rows = (r.per_outcome || []).map((o) => ({
          outcome: o.outcome,
          mean: f(o.mean_share, 4),
          interval: `${f(o.interval_low, 4)} – ${f(o.interval_high, 4)}`,
          spread: f(o.spread_between_runs, 5),
          noise: f(o.shot_noise_alone, 5),
          verdict: o.wider_than_shot_noise ? 'wider than shot noise' : 'within shot noise',
        }));
        const test = r.one_distribution_test || {};
        mount(repOut,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            tag(`${f(r.runs, 0)} runs × ${f(r.shots_each, 0)} shots`, 'blue'),
            r.same_seed_gives_the_same_counts ? tag('the same seed gives the same counts', 'green') : tag('the same seed gave different counts', 'orange'),
            tag(`χ² ${f(test.chi_square, 2)} on ${f(test.degrees_of_freedom, 0)} df, p ${f(test.p_value, 4)}`, '')),
          alertBox(test.p_value > 0.01 ? '' : 'warn', test.reading || ''),
          rows.length ? table([
            { key: 'outcome', label: 'Outcome' }, { key: 'mean', label: 'Mean share' },
            { key: 'interval', label: `Interval (${repConfidence.value * 100}%)` },
            { key: 'spread', label: 'Spread between runs' }, { key: 'noise', label: 'Shot noise alone' },
            { key: 'verdict', label: 'Reading' },
          ], rows.slice(0, 24)) : null,
          r.against_the_exact_answer && typeof r.against_the_exact_answer === 'object'
            ? h('div', { class: 'small muted' }, `Distance from the exact answer: mean ${f(r.against_the_exact_answer.mean_distance_from_exact, 4)}, largest ${f(r.against_the_exact_answer.largest_distance_from_exact, 4)}. Repeatable is not the same as right.`)
            : h('div', { class: 'small muted' }, String(r.against_the_exact_answer || '')),
          h('div', { class: 'small muted' }, r.interval_method ? `Intervals: ${r.interval_method}.` : ''));
      } catch (e) { if (!disposed) mount(repOut, alertBox('err', e.message)); }
    }

    // ── 6 · Exact or approximate ─────────────────────────────────────────────
    // The bench that checks the engine's own claims: run one circuit every way it can be run, and
    // then run the test an approximation is supposed to fail.
    const exQubits = num(6, { min: 2, max: 12 });
    const exDepth = num(60, { min: 4, max: 400 });
    const exBonds = h('input', { class: 'input', value: '2, 4, 8, 64', style: 'width:100%' });
    const ncBond = num(4, { min: 1, max: 64 });
    const ncDepths = h('input', { class: 'input', value: '4, 30, 120', style: 'width:100%' });
    const exOut = h('div');
    const parseList = (s, fallback) => {
      const out = String(s || '').split(/[,\s]+/).map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x) && x > 0);
      return out.length ? out : fallback;
    };

    async function compareWays() {
      mount(exOut, spinner('running the circuit every way the engine can…'));
      try {
        const r = await engineOp('exact_or_approximate', {
          qubits: +exQubits.value | 0, depth: +exDepth.value | 0, bonds: parseList(exBonds.value, [2, 4, 8, 64]), shots: 8192, seed: 7,
        });
        if (disposed) return;
        const rows = (r.ways || []).map((w) => ({
          method: w.method,
          kind: w.refused ? 'refused' : w.kind,
          fidelity: w.refused ? '—' : (w.fidelity_against_exact === undefined ? '—' : f(w.fidelity_against_exact, 6)),
          promised: w.fidelity_it_promised_at_least === undefined ? '—' : f(w.fidelity_it_promised_at_least, 6),
          distance: w.distance_against_exact === undefined ? '—' : f(w.distance_against_exact, 5),
          said: w.refused ? w.refused : (w.self_reported || '—'),
          held: w.refused ? '—' : (w.label_held ? 'yes' : 'NO'),
        }));
        mount(exOut,
          alertBox(r.every_label_held ? 'ok' : 'err', r.reading || ''),
          h('div', { class: 'small muted', style: 'margin:6px 0' },
            `${r.qubits} qubits, ${r.gates} gates, depth ${r.depth}. Every row is measured against the full exact state, which is why the size is small.`),
          table([
            { key: 'method', label: 'Way of answering' }, { key: 'kind', label: 'Kind' },
            { key: 'fidelity', label: 'Fidelity vs exact' }, { key: 'promised', label: 'Fidelity it promised' },
            { key: 'distance', label: 'Distance vs exact' },
            { key: 'said', label: 'What it said about itself' }, { key: 'held', label: 'Claim held' },
          ], rows),
          h('h4', { style: 'margin:14px 0 4px' }, 'What each way promises'),
          table([
            { key: 'method', label: 'Operation' }, { key: 'kind', label: 'Kind' },
            { key: 'knob', label: 'What controls the error' }, { key: 'good_for', label: 'Good for' },
          ], r.register || []),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, r.honesty || ''));
      } catch (e) { if (!disposed) mount(exOut, alertBox('err', e.message)); }
    }

    async function runNegativeControl() {
      mount(exOut, spinner('running the test an approximation should fail…'));
      try {
        const r = await engineOp('negative_control', {
          qubits: Math.min(+exQubits.value | 0, 12), max_bond: +ncBond.value | 0,
          depths: parseList(ncDepths.value, [4, 30, 120]), circuits_per_depth: 3, seed: 11,
        });
        if (disposed) return;
        const passed = r.promise_held_on_every_circuit && r.claimed_exact_while_wrong === 0;
        mount(exOut,
          alertBox(passed ? 'ok' : 'err', r.verdict || ''),
          h('div', { class: 'small muted', style: 'margin:6px 0' }, r.why_this_test || ''),
          table([
            { key: 'depth', label: 'Depth' }, { key: 'circuits', label: 'Circuits' },
            { key: 'mean', label: 'Mean fidelity' }, { key: 'worst', label: 'Worst fidelity' },
            { key: 'promised', label: 'Lowest it promised' }, { key: 'lost', label: 'Overlap lost' },
            { key: 'said', label: 'Discarded weight (indicator)' }, { key: 'kept', label: 'Promise kept everywhere' },
          ], (r.by_depth || []).map((row) => ({
            depth: row.depth, circuits: row.circuits, mean: f(row.mean_fidelity, 4),
            worst: f(row.worst_fidelity, 4), promised: f(row.lowest_fidelity_it_promised, 4),
            lost: f(row.mean_overlap_lost, 4), said: f(row.mean_discarded_weight_reported, 4),
            kept: row.kept_its_promise_on_every_circuit ? 'yes' : 'NO',
          }))),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, h('strong', 'Two numbers, not one. '), r.two_numbers_not_one || ''),
          h('div', { class: 'small muted', style: 'margin-top:8px' },
            `Control the other way round — ${r.positive_control?.circuit}: fidelity ${f(r.positive_control?.fidelity, 6)}. ${r.positive_control?.reading || ''}`),
          h('div', { class: 'small muted', style: 'margin-top:6px' }, r.honesty || ''));
      } catch (e) { if (!disposed) mount(exOut, alertBox('err', e.message)); }
    }

    design();

    el.append(...page('Quantum Lab',
      card('1 · Design a parameterised circuit',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Choose the shape; the parameters and the data inputs are named for you. This is the circuit the other three benches use.'),
        grid(field('Qubits', qubits), field('Layers', layers), field('Rotations per qubit', rotations), field('Entangler', entangler), field('Data re-uploading', reupload), field('Data features', features)),
        h('div', { class: 'row gap4', style: 'margin-top:12px' },
          btn('Build it', { icon: 'play', kind: 'primary', onClick: design }),
          btn('Save to workspace', { icon: 'save', onClick: saveDesign })),
        h('div', { style: 'margin-top:12px' }, designOut)),
      card('2 · Train it, and compare with a classical baseline',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Four ways of getting a gradient, all on the local simulator. The ridge baseline is fitted on the same data, because a quantum model that cannot beat ridge is worth knowing about.'),
        grid(field('Gradient route', route), field('Steps', steps), field('Learning rate', rate), field('Seed', trainSeed)),
        h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Train', { icon: 'play', kind: 'primary', onClick: train })),
        h('div', { style: 'margin-top:12px' }, trainOut)),
      card('3 · Device lab',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'Read a real calibration document if you have one. Without one, a fake backend is built and marked as invented, so nothing here can be mistaken for a measurement.'),
        grid(field('Fake backend shape', deviceShape), field('Qubits', deviceQubits), field('Seed', deviceSeed)),
        h('div', { style: 'margin-top:10px' }, field('Calibration document (optional)', deviceDoc)),
        h('div', { class: 'row gap4', style: 'margin-top:12px' },
          btn('Read the device', { icon: 'cpu', kind: 'primary', onClick: readDevice }),
          btn('Run the design under it', { icon: 'play', onClick: compareUnderDevice })),
        h('div', { style: 'margin-top:12px' }, deviceOut)),
      card('4 · Repeatability',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'The same circuit, many times. The question is whether the runs differ by more than shot noise alone would explain.'),
        grid(field('Shots per run', repShots), field('Runs', repRuns), field('Confidence', repConfidence)),
        h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Run it', { icon: 'play', kind: 'primary', onClick: repeat })),
        h('div', { style: 'margin-top:12px' }, repOut)),
      card('5 · Device profile editor',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Change a machine\'s numbers by hand and see what a run would do under them — useful for asking "how much better would this have to get?". ',
          'A change that cannot hold physically is refused with the reason rather than quietly clamped, and an edited profile is still a model of a machine, never the machine.'),
        h('div', { style: 'margin-bottom:10px' }, field('Profile name', editName)),
        h('div', { style: 'margin-bottom:10px' }, field('Changes, one per line as qubit field value', editChanges,
          'For example "0 t1_us 80" or "1 readout_error 0.004". Fields: t1_us, t2_us, readout_error, frequency_ghz.')),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('Apply the changes', { icon: 'play', kind: 'primary', onClick: applyEdits }),
          btn('Save the profile', { icon: 'save', onClick: saveProfile }),
          btn('Run the design under the edited profile', { icon: 'cpu', onClick: runEdited })),
        h('div', { style: 'margin-top:12px' }, editOut)),
      card('6 · Exact or approximate',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'The same circuit, answered every way this engine can answer it, each way measured against the full exact state. ',
          'Then the test an approximation is supposed to fail: random circuits, where a method that keeps only a few numbers per cut must lose the state. ',
          'What it must not do is lose it quietly — the question is whether its own error figure covers the error it made.'),
        grid(field('Qubits', exQubits), field('Depth', exDepth), field('Bond limits to compare', exBonds)),
        h('div', { style: 'margin-top:10px' },
          grid(field('Bond limit for the control', ncBond), field('Depths for the control', ncDepths))),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('Compare every way', { icon: 'play', kind: 'primary', onClick: compareWays }),
          btn('Run the negative control', { icon: 'shield', onClick: runNegativeControl })),
        h('div', { style: 'margin-top:12px' }, exOut))));

    return () => { disposed = true; };
  },
};
