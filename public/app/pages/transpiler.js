/** Transpiler: fit a logical circuit to a device's gate set and couplings, and show what each pass did. */
import { h, btn, tag, field, select, table, tabs, mount, alertBox, toast, promptDialog, download, fmtMs, fmtInt, css, spinner } from '../ui.js';
import * as charts from '../charts.js';
import { circuitPreview } from '../circuit_canvas.js';
import { CALIBRATION_SNAPSHOTS, applyDynamicalDecoupling } from '/core/calibration_dd.js';

/** Calibrations the pulse card starts with: one a gate, in the subset the parser reads. */
const DEFAULT_DEFCAL = [
  'defcal x $0 {',
  '  play(drive($0), gaussian(amp=0.2, sigma=40, duration=160));',
  '}',
  'defcal sx $0 {',
  '  play(drive($0), gaussian(amp=0.1, sigma=40, duration=160));',
  '}',
  'defcal rz(angle) $0 {',
  '  shift_phase(drive($0), -angle);',
  '}',
  'defcal cx $0 $1 {',
  '  play(control($0), gaussian_square(amp=0.3, sigma=16, width=240, duration=320));',
  '}',
].join('\n');

css('tp', `.tp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;align-items:end}
.tp-card{margin-bottom:16px}.tp-pad{padding:14px 16px;overflow:auto}`);

export default {
  async mount(el, ctx, params) {
    const [tp, dev, alg] = await Promise.all([ctx.core('transpiler'), ctx.core('devices'), ctx.core('algorithms')]);
    const S = { circuit: null, source: '', result: null, busy: false, stage: 'native', disposed: false };
    const card = (title, ...kids) => h('div', { class: 'card tp-card' }, h('div', { class: 'card-head' }, title), h('div', { class: 'tp-pad' }, kids));
    const srcInfo = h('div'), out = h('div');

    const algos = alg.listAlgorithms();
    const example = select([['', 'Choose an example…'], ...algos.map(a => [a.id, a.name])], '', (id) => { if (id) loadExample(id); });
    const device = select([...dev.DEVICES.map(d => [d.id, d.name]), ['custom', 'Custom target…']], dev.DEVICES.some(d => d.id === params.device) ? params.device : 'line-5', () => { custom.hidden = device.value !== 'custom'; });
    const cQubits = h('input', { class: 'input', type: 'number', min: 2, max: 200, value: 8 });
    const cTopo = select(['line', 'ring', 'grid', 'heavy-hex', 'star', 'tree', 'all-to-all'].map(t => [t, t]), 'line');
    const cBasis = select(Object.values(dev.BASIS_SETS).map(b => [b.id, b.name]), 'ibm-cx');
    const custom = h('div', { class: 'tp-grid', style: 'margin-top:12px' }, field('Physical qubits', cQubits, 'Grid and heavy-hex may round up'), field('Coupling topology', cTopo), field('Native gate set', cBasis));
    custom.hidden = device.value !== 'custom';
    const level = select([['0', '0: map only'], ['1', '1: light'], ['2', '2: heavier'], ['3', '3: heaviest, assumes |0⟩ start']], '1');
    const layout = select([['', 'Best of several (default)'], ['trivial', 'Trivial'], ['dense', 'Dense'], ['sabre', 'SABRE']], '');
    const routing = select([['', 'Default for level'], ['basic', 'Basic'], ['sabre', 'SABRE']], '');
    const seed = h('input', { class: 'input', type: 'number', value: 1 });
    const runBtn = btn('Transpile', { icon: 'play', kind: 'primary', onClick: () => run() });
    const stopBtn = btn('Stop', { icon: 'stop', disabled: true, onClick: () => ctx.cancelCompute() });

    // ── Compilation report (native engine) ───────────────────────────────────────────────────────
    const reportLevel = select([['0', '0: map only'], ['1', '1: light'], ['2', '2: heavier'], ['3', '3: heaviest']], '3');
    const reportBasis = select([['ibm', 'IBM (rz, sx, cx)'], ['rigetti', 'Rigetti (rx, rz, cz)'], ['ion', 'Ion trap'], ['neutral', 'Neutral atom'], ['u', 'U and CX']], 'ibm');
    const reportOut = h('div', { style: 'margin-top:14px' });
    const engineOp = async (name, args) => {
      const r = await ctx.api.post(`/api/v4/engine/${name}`, args);
      return r.result !== undefined ? r.result : r;
    };

    /** The engine needs the classical register declared, so count it from the measures if the circuit does not say. */
    function engineCircuit(c) {
      const ops = (c.ops || []).map((o) => ({ ...o }));
      const widest = ops.reduce((n, o) => Math.max(n, ...((o.clbits || []).map((b) => b + 1)), o.clbit !== undefined ? o.clbit + 1 : 0), 0);
      return { qubits: c.qubits, clbits: Math.max(c.clbits || 0, widest), ops };
    }

    async function makeReport() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(reportOut, h('div', { class: 'row gap4' }, spinner(), 'Compiling and checking…'));
      try {
        const r = await engineOp('compile_report', { action: 'make', level: +reportLevel.value, basis: reportBasis.value, circuit: engineCircuit(S.circuit) });
        if (S.disposed) return;
        S.report = r;
        showReport(r);
      } catch (e) { if (!S.disposed) mount(reportOut, alertBox('err', e.message)); }
    }

    function showReport(r) {
      const eq = r.equivalence || {};
      const ch = r.changed || {};
      const rows = [['Operations', 'operations'], ['Depth', 'depth'], ['Two-qubit gates', 'two_qubit_gates'], ['T count', 't_count']]
        .map(([label, key]) => ({ k: label, b: fmtInt((ch[key] || {}).before ?? 0), a: fmtInt((ch[key] || {}).after ?? 0), d: (ch[key] || {}).change > 0 ? '+' + fmtInt(ch[key].change) : fmtInt((ch[key] || {}).change ?? 0) }));
      const passes = (r.passes || []).map(p => ({ ...p, shrank: (p.ops_before ?? 0) - (p.ops_after ?? 0) }));
      mount(reportOut,
        h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
          tag(eq.same ? 'does the same thing' : 'DOES NOT match', eq.same ? 'green' : 'red'),
          tag(eq.exact ? 'proved at this size' : 'checked by sampling', eq.exact ? 'green' : 'orange'),
          tag(`level ${r.level}`, 'blue'), tag(r.basis)),
        table([{ label: 'Metric', key: 'k' }, { label: 'Before', num: true, key: 'b' }, { label: 'After', num: true, key: 'a' }, { label: 'Change', num: true, key: 'd' }], rows, { compact: true }),
        h('div', { class: 'small muted', style: 'margin:10px 0' }, eq.how, ` Largest difference ${Number(eq.largest_difference ?? 0).toExponential(2)} over ${fmtInt(eq.states_or_entries_checked || 0)} ${eq.exact ? 'entries' : 'states'}.`,
          eq.what_was_not_checked ? h('div', { style: 'margin-top:4px' }, eq.what_was_not_checked) : null),
        h('div', { class: 'small', style: 'margin-bottom:10px' }, h('b', 'Hash: '), h('code', r.report_sha256 || '—')),
        passes.length ? table([
          { label: 'Round', num: true, key: 'round' }, { label: 'Pass', key: 'pass' },
          { label: 'Operations', num: true, render: (p) => `${p.ops_before} → ${p.ops_after}` },
          { label: 'Removed', num: true, render: (p) => p.shrank > 0 ? String(p.shrank) : '—' },
          { label: 'Checked after', render: (p) => p.verified === null || p.verified === undefined ? tag('not checked', 'orange') : tag(p.verified ? 'yes' : 'no', p.verified ? 'green' : 'red') },
        ], passes, { compact: true }) : h('div', { class: 'small muted' }, 'This compiler ran no passes on that circuit.'),
        h('div', { class: 'small muted', style: 'margin-top:10px' }, r.claim));
    }

    // ── The staged stack: CircuitIR → DAG → MappedIR → ScheduledIR → TargetArtifact ────────────
    const stackDevice = select(dev.DEVICES.map(d => [d.id, d.name]), 'line-5');
    const stackFormat = select([['json', 'JSON (the whole artifact)'], ['qasm3', 'OpenQASM 3'], ['qasm2', 'OpenQASM 2'], ['qiskit', 'Qiskit'], ['cirq', 'Cirq']], 'qasm3');
    const stackOut = h('div', { style: 'margin-top:14px' });
    const zxOut = h('div', { style: 'margin-top:14px' });
    const exactDevice = select(dev.DEVICES.map(d => [d.id, d.name]), 'line-5');
    const exactOut = h('div', { style: 'margin-top:14px' });
    const searchBudget = select([['6', '6 orders'], ['12', '12 orders'], ['24', '24 orders'], ['120', 'every order (120)']], '24');
    const searchOut = h('div', { style: 'margin-top:14px' });
    const qirProfile = select([['base', 'Base profile'], ['adaptive', 'Adaptive profile']], 'base');
    // both exports need the circuit in a named gate set, and only a device target
    // fixes one — the ideal device keeps the universal U gate, which neither the
    // dialect nor a calibration can carry
    const namedBasisDevices = dev.DEVICES.filter(d => (dev.getDevice(d.id).basis?.gates || []).includes('cx') && d.id !== 'ideal-32');
    const qirDevice = select((namedBasisDevices.length ? namedBasisDevices : dev.DEVICES).map(d => [d.id, d.name]), (namedBasisDevices[0] || dev.DEVICES[0]).id);
    const qirOut = h('div', { style: 'margin-top:14px' });
    const pulseDevice = select((namedBasisDevices.length ? namedBasisDevices : dev.DEVICES).map(d => [d.id, d.name]), (namedBasisDevices[0] || dev.DEVICES[0]).id);
    const pulseProfile = select([['transmon-generic', 'Generic transmon'], ['ion-generic', 'Generic trapped ion']], 'transmon-generic');
    const defcalBox = h('textarea', { class: 'inp mono', rows: 8, spellcheck: 'false', style: 'width:100%;min-height:150px' });
    defcalBox.value = DEFAULT_DEFCAL;
    const pulseOut = h('div', { style: 'margin-top:14px' });

    async function runZx() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(zxOut, h('div', { class: 'row gap4' }, spinner(), 'Fusing the phase gadgets and checking the result…'));
      try {
        const zx = await ctx.core('zx');
        const out = zx.simplify(engineCircuit(S.circuit));
        const ok = out.verification.checked && out.verification.equal;
        mount(zxOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${out.before} → ${out.after} operations`, out.after < out.before ? 'green' : 'slate'),
            tag(`${out.twoQubitBefore} → ${out.twoQubitAfter} two-qubit`, out.twoQubitAfter < out.twoQubitBefore ? 'green' : 'slate'),
            tag(ok ? `checked: ${out.verification.method}` : 'not checked', ok ? 'green' : 'amber')),
          alertBox(ok ? 'ok' : 'warn', out.reading),
          table([{ key: 'kind', label: 'Region' }, { key: 'before', label: 'Before', num: true }, { key: 'after', label: 'After', num: true },
            { key: 'gadgets', label: 'Gadgets', num: true }, { key: 'fused', label: 'Fused', num: true }, { key: 'cancelled', label: 'Cancelled', num: true }, { key: 'why', label: 'What happened' }],
          out.report.map(r => ({ ...r, kind: r.kind === 'retained' ? `retained (${r.gate})` : 'phase gadgets', before: r.before ?? 1, after: r.after ?? 1, gadgets: r.gadgets ?? '–', fused: r.fused ?? '–', cancelled: r.cancelled ?? '–' })), { compact: true }),
          out.after < out.before ? h('div', { class: 'row gap4', style: 'margin-top:10px' }, btn('Open the smaller circuit in Composer', { icon: 'circuit', onClick: () => send('composer', out.circuit) })) : null);
      } catch (e) { mount(zxOut, alertBox('err', e.message)); }
    }

    async function runExact() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(exactOut, h('div', { class: 'row gap4' }, spinner(), 'Searching every placement, one swap deeper at a time…'));
      try {
        const [mapping, moves] = await Promise.all([ctx.core('mapping_exact'), ctx.core('move_routing')]);
        const circuit = engineCircuit(S.circuit);
        const exact = mapping.mapExact(circuit, exactDevice.value);
        const rows = [];
        let heuristic = null;
        if (exact.certificate === 'optimal' || exact.certificate === 'optimal-for-layout') {
          const h2 = tp.transpile(circuit, { target: exactDevice.value, seed: +seed.value || 1, level: 2 });
          heuristic = Math.round((h2.metrics.after.twoQubit - h2.metrics.before.twoQubit) / 3);
          rows.push({ what: 'Fewest swaps possible', value: `${exact.swapCount}`, note: exact.why });
          rows.push({ what: 'Swaps the heuristic router used', value: `${heuristic}`, note: mapping.compareWithHeuristic(exact, heuristic).reading });
        } else {
          rows.push({ what: 'Certificate', value: exact.certificate, note: exact.why });
        }
        rows.push({ what: 'States searched', value: fmtInt(exact.searched), note: 'iterative deepening with an admissible lower bound' });
        let movePlan = null, moveError = null;
        try { movePlan = moves.planMoves(circuit, { device: exactDevice.value }); }
        catch (e) { moveError = e.message; }
        mount(exactOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`certificate: ${exact.certificate}`, exact.certificate.startsWith('optimal') ? 'green' : 'amber')),
          table([{ key: 'what', label: 'What' }, { key: 'value', label: 'Value', num: true }, { key: 'note', label: 'Why' }], rows, { compact: true }),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Moving the qubits instead'),
          movePlan
            ? h('div', {}, alertBox('ok', movePlan.reading),
              table([{ key: 'kind', label: 'Move' }, { key: 'qubit', label: 'Qubit', num: true }, { key: 'where', label: 'From → to' }, { key: 'ns', label: 'Time (ns)', num: true }],
                movePlan.moves.slice(0, 20).map(m => ({ kind: m.kind, qubit: m.qubit, where: typeof m.from === 'string' ? `${m.from} → ${m.to}` : `(${m.from.row},${m.from.col}) → (${m.to.row},${m.to.col})`, ns: fmtInt(m.ns) })), { compact: true }))
            : alertBox('warn', moveError));
      } catch (e) { mount(exactOut, alertBox('err', e.message)); }
    }

    async function runPassSearch() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(searchOut, h('div', { class: 'row gap4' }, spinner(), 'Transpiling every candidate order and checking each one…'));
      try {
        const search = await ctx.core('pass_search');
        const circuit = engineCircuit(S.circuit);
        const budget = Math.max(1, +searchBudget.value || 24);
        const guided = search.searchPassOrder(circuit, { budget });
        const rows = [
          { what: 'Best order found', value: guided.best.order.join(' → '), note: `scores ${guided.best.score.toFixed(1)}` },
          { what: 'The default order', value: guided.baseline ? guided.baseline.order.join(' → ') : 'failed', note: guided.baseline ? `scores ${guided.baseline.score.toFixed(1)}` : '' },
          { what: 'Improvement', value: guided.improvement === null ? '—' : guided.improvement.toFixed(1), note: guided.improvement > 0 ? 'the order genuinely mattered on this circuit' : 'no order beat the default here, and that is the answer rather than a problem' },
          { what: 'Orders transpiled', value: `${guided.tried} of ${guided.total}`, note: 'every one measured, none predicted' },
          { what: 'Two-qubit gates after', value: `${guided.best.metrics.twoQubit}`, note: `depth ${guided.best.metrics.depth}` },
        ];
        mount(searchOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(guided.improvement > 0 ? `better by ${guided.improvement.toFixed(1)}` : 'no improvement', guided.improvement > 0 ? 'green' : 'slate'),
            tag(guided.best.equivalent ? 'equivalence checked' : 'not checked', guided.best.equivalent ? 'green' : 'amber')),
          alertBox(guided.improvement > 0 ? 'ok' : '', guided.reading),
          table([{ key: 'what', label: 'What' }, { key: 'value', label: 'Value' }, { key: 'note', label: 'Note' }], rows, { compact: true }),
          guided.improvement > 0
            ? h('div', { class: 'row gap4', style: 'margin-top:10px' }, btn('Open the better circuit in Composer', { icon: 'circuit', onClick: () => send('composer', guided.circuit) }))
            : null);
      } catch (e) { mount(searchOut, alertBox('err', e.message)); }
    }

    async function runQir() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(qirOut, h('div', { class: 'row gap4' }, spinner(), 'Building the module, verifying it, and lowering…'));
      try {
        const qir = await ctx.core('qir');
        // the dialect carries named gates, not raw matrices, so translate to a basis
        // whose gates it has: rz, √X, X and CX
        const translated = tp.transpile(engineCircuit(S.circuit), { target: qirDevice.value, basis: 'ibm-cx', level: 1 });
        const out = qir.exportCircuit(translated.circuit, { profile: qirProfile.value });
        const honesty = qir.compatibility();
        mount(qirOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(out.roundTrip.same ? 'round trip exact' : 'round trip differs', out.roundTrip.same ? 'green' : 'red'),
            tag(out.qirVerdict.valid ? 'QIR profile checks pass' : 'QIR problems', out.qirVerdict.valid ? 'green' : 'red'),
            tag(`${out.qir.functions.length} runtime functions`, 'blue'),
            btn('Download QIR (.ll)', { icon: 'download', sm: true, onClick: () => download(`${(S.circuit.name || 'circuit').replace(/\s+/g, '_')}.ll`, out.qir.text, 'text/plain') })),
          alertBox(out.roundTrip.same && out.qirVerdict.valid ? 'ok' : 'warn', out.reading),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'What has been checked here'),
          h('ul', { class: 'small' }, ...honesty.checkedHere.map(line => h('li', line))),
          h('div', { class: 'section-title', style: 'margin-top:10px' }, 'What has NOT been checked'),
          h('ul', { class: 'small' }, ...honesty.notChecked.map(line => h('li', line))),
          h('div', { class: 'section-title', style: 'margin-top:10px' }, 'The dialect module'),
          h('pre', { class: 'small', style: 'max-height:200px;overflow:auto;background:var(--surface-2);padding:10px;border-radius:8px' }, out.text.slice(0, 3000)),
          h('div', { class: 'section-title', style: 'margin-top:10px' }, 'The QIR text'),
          h('pre', { class: 'small', style: 'max-height:240px;overflow:auto;background:var(--surface-2);padding:10px;border-radius:8px' }, out.qir.text.slice(0, 4000)));
      } catch (e) { mount(qirOut, alertBox('err', e.message)); }
    }

    /**
     * Write one calibration per gate the translated circuit actually uses. The
     * amplitudes are the profile's illustrative numbers, not a real calibration —
     * the page says so, and every one is still checked before it is used.
     */
    function writeDefcals() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      const translated = tp.transpile(engineCircuit(S.circuit), { target: pulseDevice.value, basis: 'ibm-cx', level: 1 });
      const ion = pulseProfile.value === 'ion-generic';
      const single = new Map();
      const pairs = new Set();
      for (const op of translated.circuit.ops) {
        const qubits = [...(op.controls || []), ...(op.qubits || [])];
        if (op.gate === 'barrier' || op.gate === 'delay') continue;
        if (qubits.length === 2) pairs.add(`${op.gate}|${qubits.join(' ')}`);
        else if (qubits.length === 1) single.set(`${op.gate}|${qubits[0]}`, true);
      }
      const lines = [];
      for (const key of single.keys()) {
        const [gate, q] = key.split('|');
        if (gate === 'rz') { lines.push(`defcal rz(angle) $${q} {`, `  shift_phase(drive($${q}), -angle);`, '}'); continue; }
        if (gate === 'measure') continue;
        const amp = gate === 'sx' ? 0.1 : 0.2;
        lines.push(`defcal ${gate} $${q} {`,
          ion ? `  play(drive($${q}), constant(amp=${amp}, duration=4000));` : `  play(drive($${q}), gaussian(amp=${amp}, sigma=40, duration=160));`,
          '}');
      }
      for (const key of pairs) {
        const [gate, qs] = key.split('|');
        const [a] = qs.split(' ');
        lines.push(`defcal ${gate} ${qs.split(' ').map(q => `$${q}`).join(' ')} {`,
          ion ? `  play(drive($${a}), gaussian_square(amp=0.3, sigma=8, width=3000, duration=4000));`
            : `  play(control($${a}), gaussian_square(amp=0.3, sigma=16, width=240, duration=320));`,
          '}');
      }
      defcalBox.value = lines.join('\n');
      toast(`${single.size + pairs.size} calibration(s) written for the gates this circuit uses`, 'ok');
    }

    async function runPulse() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(pulseOut, h('div', { class: 'row gap4' }, spinner(), 'Parsing the calibrations and checking them…'));
      try {
        const pulse = await ctx.core('openpulse');
        const profile = pulseProfile.value;
        // a pulse export needs the circuit in the gates the calibrations cover, so
        // the circuit is translated to rz, √X, X and CX first — the same set the
        // default calibrations below are written for
        const translated = tp.transpile(engineCircuit(S.circuit), { target: pulseDevice.value, basis: 'ibm-cx', level: 1 });
        const parsed = pulse.parseDefcal(defcalBox.value, { profile });
        const verdicts = parsed.calibrations.map(c => ({ ...pulse.checkCalibration(c, { profile }), calibration: c }));
        const rows = verdicts.map(v => ({
          gate: `${v.gate} on ${v.qubits.map(q => `$${q}`).join(' ')}`,
          ok: v.valid ? 'yes' : 'no',
          note: v.valid ? 'passes every rule of this profile' : v.problems.join('; '),
        }));
        // what each waveform actually does, by integrating it
        const rotations = verdicts.filter(v => v.valid).map((v) => {
          try {
            const angle = v.gate === 'x' ? Math.PI : v.gate === 'sx' ? Math.PI / 2 : Math.PI;
            const against = pulse.validateAgainstGate(v.calibration, { gate: v.gate, angle, profile });
            return {
              gate: v.gate,
              area: Number.isFinite(against.pulseArea) ? against.pulseArea.toFixed(4) : '0 (virtual)',
              drive: Number.isFinite(against.impliedDriveStrength) ? against.impliedDriveStrength.toFixed(4) : '—',
              note: against.reading,
            };
          } catch (e) { return { gate: v.gate, area: '—', drive: '—', note: e.message }; }
        });
        let lowered = null, loweringError = null;
        try { lowered = pulse.lowerToPulses(translated.circuit, { profile, calibrations: parsed.calibrations }); }
        catch (e) { loweringError = e.message; }
        mount(pulseOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${verdicts.filter(v => v.valid).length} of ${verdicts.length} calibrations pass`, verdicts.every(v => v.valid) ? 'green' : 'amber'),
            tag(lowered ? `${lowered.ns.toFixed(1)} ns scheduled` : 'export refused', lowered ? 'green' : 'red')),
          parsed.problems.length ? alertBox('warn', parsed.problems.join('; ')) : null,
          table([{ key: 'gate', label: 'Calibration' }, { key: 'ok', label: 'Accepted' }, { key: 'note', label: 'Why' }], rows, { compact: true }),
          rotations.length
            ? h('div', {}, h('div', { class: 'section-title', style: 'margin-top:14px' }, 'What each pulse actually does'),
              table([{ key: 'gate', label: 'Gate' }, { key: 'area', label: 'Area (amp·ns)', num: true }, { key: 'drive', label: 'Drive needed', num: true }, { key: 'note', label: 'Reading' }], rotations, { compact: true }))
            : null,
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'The schedule'),
          lowered
            ? h('div', {}, alertBox('ok', lowered.reading),
              table([{ key: 'gate', label: 'Gate' }, { key: 'qubits', label: 'Qubits' }, { key: 'at', label: 'Starts (ns)', num: true }, { key: 'ns', label: 'Lasts (ns)', num: true }],
                lowered.schedule.map(s => ({ gate: s.gate, qubits: s.qubits.join(', '), at: s.at.toFixed(1), ns: s.ns.toFixed(1) })), { compact: true }))
            : alertBox('err', loweringError));
      } catch (e) { mount(pulseOut, alertBox('err', e.message)); }
    }

    async function runStack() {
      if (!S.circuit) { toast('Choose a source circuit first', 'warn'); return; }
      mount(stackOut, h('div', { class: 'row gap4' }, spinner(), 'Running the passes and checking each one…'));
      try {
        const stack = await ctx.core('compile_stack');
        const artifact = stack.compile(engineCircuit(S.circuit), { target: stackDevice.value, seed: +seed.value || 1 });
        const sent = await stack.exportArtifact(artifact, stackFormat.value);
        if (S.disposed) return;
        showStack(artifact, sent, stack);
      } catch (e) { if (!S.disposed) mount(stackOut, alertBox('err', e.message)); }
    }

    function showStack(a, sent, stack) {
      const stageRow = h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
        ...stack.STAGES.map((name, i) => h('span', { class: 'row gap4' },
          tag(name, i === stack.STAGES.length - 1 ? 'green' : 'blue'),
          i < stack.STAGES.length - 1 ? h('span', { class: 'small muted' }, '→') : null)));
      mount(stackOut,
        stageRow,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
          tag(a.verified ? 'same program as it started as' : 'equivalence not established', a.verified ? 'green' : 'orange'),
          tag(`${a.from.size} → ${a.to.size} operations`), tag(`seed ${a.seed}`),
          a.schedule ? tag(`${fmtInt(a.schedule.total)} ns on ${a.target.name}`) : null,
          a.swaps ? tag(`${a.swaps} swaps`, 'orange') : null),
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, a.verificationNote || ''),
        table([
          { label: 'Stage', key: 'stage' }, { label: 'Pass', key: 'pass' },
          { label: 'Operations', num: true, render: (p) => `${p.size.before} → ${p.size.after}` },
          { label: 'Needed first', render: (p) => p.required.length ? p.required.join(', ') : '—' },
          { label: 'Promised', render: (p) => p.ensured.length ? p.ensured.join(', ') : '—' },
          { label: 'Broke', render: (p) => p.invalidated.length ? tag(p.invalidated.join(', '), 'orange') : '—' },
          { label: 'Seed', render: (p) => p.seed === null ? h('span', { class: 'small muted', title: p.seedNote }, 'none') : String(p.seed) },
        ], a.passes, { compact: true }),
        h('div', { class: 'small muted', style: 'margin:10px 0' },
          'Every pass says what it needs, what it promises and what it breaks, and the manager checks all three against the circuit. ',
          'Routing takes the circuit back out of the target basis, so a schedule asked for straight after routing is refused rather than shipped.'),
        h('div', { class: 'card-head', style: 'margin-top:8px' }, `Sent as ${sent.format}`),
        sent.complete
          ? alertBox('ok', sent.reading)
          : alertBox('warn', sent.reading),
        h('div', { class: 'small', style: 'margin-top:8px' },
          h('b', 'This format carries: '), sent.capability.carries.join('; '), '.'),
        h('pre', { class: 'small', style: 'margin-top:10px;max-height:220px;overflow:auto;background:var(--surface-2);padding:10px;border-radius:8px' },
          String(sent.text).slice(0, 4000) + (String(sent.text).length > 4000 ? '\n… (truncated for the page)' : '')));
    }

    async function saveReport() {
      if (!S.report) { toast('Write the report first', 'warn'); return; }
      const name = await promptDialog('Save the report as', `${(S.circuit && S.circuit.name) || 'circuit'}.report.json`);
      if (!name) return;
      try {
        await ctx.ws.write(name, JSON.stringify(S.report, null, 2), { create: true });
        toast('Saved ' + name, 'ok');
      } catch (e) { toast(e.message, 'err', 6000); }
    }

    async function recheckReport() {
      const name = await promptDialog('Path of a saved report', `${(S.circuit && S.circuit.name) || 'circuit'}.report.json`);
      if (!name) return;
      mount(reportOut, h('div', { class: 'row gap4' }, spinner(), 'Re-checking…'));
      try {
        const f = await ctx.ws.read(name);
        const report = JSON.parse(typeof f === 'string' ? f : (f.content ?? f.text ?? ''));
        const v = await engineOp('compile_report', { action: 'verify', report });
        if (S.disposed) return;
        mount(reportOut,
          alertBox(v.stands ? 'ok' : 'err', v.reading),
          table([{ label: 'Check', key: 'k' }, { label: 'Result', key: 'v' }], [
            { k: 'Hash in the report', v: String(v.hash_in_the_report || '—').slice(0, 24) + '…' },
            { k: 'Hash recomputed now', v: String(v.hash_recomputed || '—').slice(0, 24) + '…' },
            { k: 'Hashes match', v: v.hash_matches ? 'yes' : 'no' },
            { k: 'Circuits do the same thing', v: (v.equivalence_now || {}).same ? 'yes' : 'no' },
            { k: 'How it was checked', v: (v.equivalence_now || {}).exact ? 'built both unitaries: a proof at this size' : 'random states: a sample, not a proof' },
            { k: 'What the report claimed', v: v.report_claimed ? 'they match' : 'they do not match' },
          ], { compact: true }));
      } catch (e) { if (!S.disposed) mount(reportOut, alertBox('err', e.message)); }
    }

    el.append(h('div', { class: 'page-head' }, h('h1', 'Transpiler')), h('div', { class: 'page-scroll' },
      card('Source circuit', h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, example, btn('Open in Composer', { icon: 'circuit', onClick: () => S.circuit && send('composer', S.circuit) })), srcInfo),
      card('Target and options',
        alertBox('', 'Device targets are generic profiles of device families. Topologies and gate sets are typical; durations and error rates are illustrative round numbers, not calibration data of any machine.'),
        h('div', { class: 'tp-grid', style: 'margin-top:12px' }, field('Target', device), field('Optimisation level', level), field('Layout', layout), field('Routing', routing), field('Seed', seed)),
        custom, h('div', { class: 'row gap4', style: 'margin-top:12px' }, runBtn, stopBtn)),
      out,
      card('Compilation report',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'A report the native engine writes about compiling the source circuit above: the circuit in, the circuit out, every pass that ran, and a hash over both. ',
          'Save it next to a result and anyone can re-check it here — if either circuit has been edited since, the hash stops matching and this says so.'),
        h('div', { class: 'tp-grid' }, field('Optimisation level', reportLevel), field('Native gate set', reportBasis)),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('Write the report', { icon: 'play', kind: 'primary', onClick: () => makeReport() }),
          btn('Save to workspace', { icon: 'save', onClick: () => saveReport() }),
          btn('Re-check a saved report', { icon: 'shield', onClick: () => recheckReport() })),
        reportOut),
      card('The staged stack',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'The same passes, run through the named stages — CircuitIR, DAG, MappedIR, ScheduledIR, TargetArtifact — by a manager that checks each pass ',
          'against the circuit: what it needed before it ran, what it promised afterwards, and which of those facts it broke for the passes behind it. ',
          'Then the artifact is written out in one format, with a report of anything that format cannot carry.'),
        h('div', { class: 'tp-grid' }, field('Target device', stackDevice), field('Send it as', stackFormat)),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('Run the stack', { icon: 'play', kind: 'primary', onClick: () => runStack() })),
        stackOut),
      card('Smaller, and proved to be the same circuit',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'The diagonal-and-CNOT part of a circuit is a parity network with phase gadgets hanging off it (the ZX view). ',
          'Two gadgets on the same parity add up, and one that adds to nothing disappears. Everything else — a Hadamard, ',
          'a measurement, a rotation this does not know — ends the block and is kept exactly where it is. The result is ',
          'checked against the original before it is shown.'),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, btn('Simplify and check', { icon: 'wand', kind: 'primary', onClick: () => runZx() })),
        zxOut),
      card('The optimal routing for a small circuit',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'For a small instance the fewest SWAPs can be found rather than guessed: this searches every initial placement ',
          'and deepens one swap at a time, so the answer comes with a certificate — optimal, optimal for a fixed layout, ',
          'a timeout, or "too big for this, use the heuristic". The heuristic router is then measured against it. ',
          'Machines that move their qubits instead of swapping them get a move plan rather than SWAPs.'),
        h('div', { class: 'tp-grid' }, field('Target device', exactDevice)),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' }, btn('Find the optimum', { icon: 'target', kind: 'primary', onClick: () => runExact() })),
        exactOut),
      card('Which order should the passes run in?',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          '"AI-assisted transpilation" here means something you can check: every pass order is actually transpiled and measured, ',
          'and only orders that still compute the same circuit can win. A small cost model, fitted on this project\'s own circuits, ',
          'decides which orders to try first when the budget is smaller than the number of orders — it never replaces a measurement, ',
          'and when it makes no difference the page says so.'),
        h('div', { class: 'tp-grid' }, field('Orders to transpile', searchBudget)),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' }, btn('Search the orders', { icon: 'wand', kind: 'primary', onClick: () => runPassSearch() })),
        searchOut),
      card('Export as QIR, through a dialect that verifies',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'The circuit becomes a module in an MLIR-shaped dialect where each qubit is an SSA value used exactly once, so a cloned ',
          'qubit is a verifier error rather than a silent bug. The module is printed, parsed back and compared, then lowered to QIR ',
          'text for the base profile. What no tool here has checked is listed underneath, because no MLIR or LLVM toolchain is available offline.'),
        h('div', { class: 'tp-grid' }, field('Device (fixes the gate set)', qirDevice), field('QIR profile', qirProfile)),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' }, btn('Lower to QIR', { icon: 'code', kind: 'primary', onClick: () => runQir() })),
        qirOut),
      card('Live IBM Calibration & Dynamical Decoupling (XY4 / CPMG)',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Pull live T₁, T₂, readout & 2Q gate calibration telemetry from your connected IBM backend (or inspect a reference snapshot), and insert exact-identity XY4 / CPMG dynamical decoupling pulses onto idle spectator qubits.'),
        (() => {
          const ddSeq = select([['XY4', 'XY4 (X-Y-X-Y, universal drift suppression)'], ['CPMG', 'CPMG (X-X Hahn echo)'], ['YY', 'YY (Y-Y phase echo)']], 'XY4');
          const snapSel = select(Object.values(CALIBRATION_SNAPSHOTS).map((c) => [c.id, c.name]), 'ibm_heron_r2');
          const ibmName = h('input', { class: 'input mono', placeholder: 'e.g. ibm_fez (leave blank for least busy)', style: 'width:100%' });
          const ddOut = h('div', { style: 'margin-top:12px' });

          const runDd = () => {
            const base = S.result?.circuit ? tp.compactCircuit(S.result.circuit, S.result.layout.initial).circuit.toJSON() : S.circuit;
            if (!base) return toast('Load a circuit first', 'warn');
            const dd = applyDynamicalDecoupling(base, { sequence: ddSeq.value });
            mount(ddOut,
              h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
                tag(`Sequence: ${dd.sequence}`, 'blue'),
                tag(`${dd.idleWindowsProtected} idle windows protected`, 'green'),
                tag(`+${dd.insertedPulses} echo pulses`),
                tag('Exact Identity (±I)', 'green')),
              h('div', { class: 'small muted', style: 'margin-bottom:8px' }, dd.note),
              h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
                btn('Open DD Circuit in Composer', { icon: 'circuit', sm: true, onClick: () => send('composer', dd.circuit) }),
                btn('Test DD in Simulators & Noise', { icon: 'noise', sm: true, onClick: () => send('simulators', dd.circuit) })),
              diagram(dd.circuit));
          };

          const loadSnap = () => {
            const cal = CALIBRATION_SNAPSHOTS[snapSel.value];
            mount(ddOut,
              h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
                tag(cal.name, 'blue'), tag('Reference snapshot (offline)', ''), tag(`${cal.qubits} qubits`)),
              table([{ label: 'Metric', key: 'k' }, { label: 'Value', num: true, key: 'v' }], [
                { k: 'Median T₁', v: `${cal.medianT1Us} µs` },
                { k: 'Median T₂', v: `${cal.medianT2Us} µs` },
                { k: 'Median 1Q gate error', v: cal.median1qError.toExponential(2) },
                { k: 'Median 2Q gate error', v: cal.median2qError.toExponential(2) },
                { k: 'Median readout error', v: `${(cal.medianReadoutError * 100).toFixed(2)}%` },
                { k: 'Gate durations (1Q / 2Q / Meas)', v: `${cal.gate1qNs} / ${cal.gate2qNs} / ${cal.measureNs} ns` },
              ], { compact: true }));
          };

          const fetchLiveIbm = async () => {
            mount(ddOut, h('div', { class: 'row gap4' }, spinner(), 'Fetching live calibration properties from IBM Quantum…'));
            try {
              let target = ibmName.value.trim();
              if (!target) {
                const lb = await ctx.api.get('/api/v4/ibm/least-busy?minQubits=2');
                target = lb.chosen?.name;
              }
              if (!target) throw new Error('No online IBM backend found.');
              const r = await ctx.api.get(`/api/v4/ibm/backend/${encodeURIComponent(target)}/properties`);
              const s = r.summary;
              mount(ddOut,
                h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
                  tag(`Live IBM: ${s.backend}`, 'green'), tag(`${s.qubits} qubits`, 'blue'),
                  s.lastUpdate ? tag(`Updated ${new Date(s.lastUpdate).toLocaleString()}`) : null),
                table([{ label: 'Calibration Metric', key: 'k' }, { label: 'Live Median', num: true, key: 'v' }], [
                  { k: 'T₁ relaxation', v: `${s.medianT1Us.toFixed(1)} µs` },
                  { k: 'T₂ coherence', v: `${s.medianT2Us.toFixed(1)} µs` },
                  { k: '1Q gate error', v: s.median1qError.toExponential(2) },
                  { k: '2Q gate error', v: s.median2qError.toExponential(2) },
                  { k: 'Readout error', v: `${(s.medianReadoutError * 100).toFixed(2)}%` },
                  { k: 'Gate times (1Q / 2Q / Meas)', v: `${s.gate1qNs.toFixed(0)} / ${s.gate2qNs.toFixed(0)} / ${s.measureNs.toFixed(0)} ns` },
                ], { compact: true }),
                s.worstEdges.length ? [h('h4', { style: 'margin:10px 0 4px' }, 'Noisiest 2-Qubit Couplers (Avoid during Routing)'),
                  table([{ label: 'Pair', mono: true, render: (e) => `${e.qubits[0]}–${e.qubits[1]}` }, { label: 'Gate', key: 'gate' }, { label: 'Error', num: true, render: (e) => `${(e.error * 100).toFixed(3)}%` }], s.worstEdges.slice(0, 8), { compact: true })] : null);
            } catch (e) { mount(ddOut, alertBox('warn', `${e.message} (Save your IBM API token in Settings → IBM Quantum for live calibration, or click "Inspect Snapshot" offline.)`)); }
          };

          return h('div',
            h('div', { class: 'tp-grid' },
              field('DD Pulse Sequence', ddSeq),
              field('Offline Reference Snapshot', snapSel),
              field('Live IBM Backend (Optional)', ibmName)),
            h('div', { class: 'row gap4', style: 'margin-top:10px;flex-wrap:wrap' },
              btn('Apply Dynamical Decoupling Pass', { icon: 'wand', kind: 'primary', onClick: runDd }),
              btn('Inspect Snapshot', { icon: 'info', onClick: loadSnap }),
              btn('Fetch Live IBM Calibration', { icon: 'cloud', onClick: fetchLiveIbm })),
            ddOut);
        })()),
      card('Export as pulses, from calibrations that are checked',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'A defcal block is read by a parser written here — not a regex over OpenQASM — and then checked against a device profile: ',
          'the sample grid, the amplitude limit, the channels that exist, the waveforms the profile supports. A gate with no calibration ',
          'stops the export instead of being skipped. Each waveform is integrated to say what rotation it actually produces.'),
        h('div', { class: 'tp-grid' }, field('Device (fixes the gate set)', pulseDevice), field('Pulse profile', pulseProfile)),
        h('div', { style: 'margin-top:10px' }, field('Calibrations', defcalBox)),
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('Lower to pulses', { icon: 'play', kind: 'primary', onClick: () => runPulse() }),
          btn('Write calibrations for this circuit', { icon: 'wand', onClick: () => writeDefcals() }),
          btn('Reset the calibrations', { icon: 'undo', onClick: () => { defcalBox.value = DEFAULT_DEFCAL; } })),
        pulseOut)));

    function send(page, circuit) { ctx.store.set('handoff', { circuit, params: {}, from: 'transpiler', at: Date.now() }); ctx.nav(page, { from: 'transpiler' }); }
    const diagram = (c) => {
      if ((c.ops || []).length > 400 || c.qubits > 32) return h('div', { class: 'small muted' }, `Diagram hidden: ${c.qubits} qubits and ${c.ops.length} operations. Open it in the Composer or export it to inspect.`);
      try { return circuitPreview(c); } catch (e) { return h('div', { class: 'small muted' }, 'Could not draw this circuit: ' + e.message); }
    };
    function setCircuit(c, source) {
      S.circuit = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
      S.source = source; S.result = null; mount(out);
      mount(srcInfo, h('div', { class: 'row gap4', style: 'margin-bottom:8px' }, h('b', S.circuit.name || 'circuit'), tag(`${S.circuit.qubits} qubits`, 'blue'), tag(`${S.circuit.ops.length} operations`), h('span', { class: 'small muted' }, source)), diagram(S.circuit));
    }
    function loadExample(id) {
      try {
        const a = algos.find(x => x.id === id);
        const p = Object.fromEntries((a.params || []).map(x => [x.name, x.default]));
        const c = alg.buildAlgorithm(id, p);
        S.bindings = (c.meta && c.meta.bindings) || undefined;
        setCircuit(c, 'Built-in example: ' + a.name);
      } catch (e) { toast(e.message, 'err'); }
    }

    async function run() {
      if (!S.circuit || S.busy) return;
      const target = device.value === 'custom'
        ? { id: 'custom', name: `Custom ${cTopo.value} (${cQubits.value})`, topology: cTopo.value, qubits: +cQubits.value, basis: cBasis.value }
        : device.value;
      const opts = { target, optimizationLevel: +level.value, seed: +seed.value || 1, stages: true, params: S.bindings };
      if (layout.value) opts.layoutMethod = layout.value;
      if (routing.value) opts.routingMethod = routing.value;
      S.busy = true; runBtn.disabled = true; stopBtn.disabled = false;
      mount(out, h('div', { class: 'row gap4' }, spinner(), 'Transpiling…'));
      const started = Date.now(), name = `${S.circuit.name || 'circuit'} → ${device.value}`;
      try {
        const r = await ctx.compute('transpiler', 'transpile', [S.circuit, opts]);
        if (S.disposed) return;
        S.result = r; S.target = typeof target === 'string' ? dev.getDevice(target) : dev.makeTarget(target); S.stage = 'native';
        show();
        ctx.recordRun({ name, kind: 'transpile', source: 'transpiler', backend: 'transpiler (JavaScript)', status: 'succeeded', startedAt: started, durationMs: r.elapsedMs, seed: opts.seed, qubits: S.circuit.qubits,
          result: { target: r.target, layout: r.layout, metrics: r.metrics, verification: r.verification, warnings: r.warnings },
          passport: ctx.passport({ backend: 'transpiler (JavaScript)', engine: 'js', exact: !r.metrics.approximation, seed: opts.seed, runtimeMs: r.elapsedMs, verdict: verdict(r.verification) }) });
      } catch (e) {
        if (S.disposed) return;
        mount(out, alertBox(e.name === 'Cancelled' ? 'warn' : 'err', e.name === 'Cancelled' ? 'Stopped.' : `${e.name}: ${e.message}`));
        if (e.name !== 'Cancelled') ctx.recordRun({ name: name + ' (failed)', kind: 'transpile', source: 'transpiler', backend: 'transpiler (JavaScript)', status: 'failed', startedAt: started, durationMs: Date.now() - started, error: `${e.name}: ${e.message}`, seed: opts.seed, qubits: S.circuit.qubits });
      } finally { S.busy = false; runBtn.disabled = false; stopBtn.disabled = true; }
    }

    const verdict = (v) => !v.checked ? 'equivalence not checked' : v.equal ? `equivalence check passed (${v.method})` : `equivalence check FAILED (${v.method})`;

    function couplingMap(r, t) {
      if (t.qubits > 160) return h('div', { class: 'small muted' }, `${t.qubits} qubits: too large to draw.`);
      const holds = new Map(r.layout.final.map((phys, logical) => [phys, logical]));
      const key = (a, b) => a < b ? `${a}-${b}` : `${b}-${a}`;
      const used = new Set(r.circuit.ops.filter(o => o.qubits.length === 2 && o.gate !== 'barrier').map(o => key(...o.qubits)));
      const nodes = Array.from({ length: t.qubits }, (_, i) => ({ id: i, label: holds.has(i) ? `q${holds.get(i)}@${i}` : String(i), color: holds.has(i) ? 'var(--primary)' : undefined, ...(t.coords && t.coords[i] ? { x: t.coords[i][0], y: t.coords[i][1] } : {}) }));
      return charts.graphView(nodes, t.edges.map(([a, b]) => [a, b]), { size: 420, edgeColor: (e) => used.has(key(e[0], e[1])) ? 'var(--primary)' : 'var(--border2)', edgeWidth: (e) => used.has(key(e[0], e[1])) ? 3 : 1 });
    }

    function stageView(r) {
      const box = h('div');
      const draw = () => {
        let c = S.stage === 'source' ? S.circuit : S.stage === 'logical' ? r.stages && r.stages.logical : S.stage === 'mapped' ? r.stages && r.stages.mapped : r.circuit;
        if (!c) return void mount(box, h('div', { class: 'small muted' }, 'This stage was not produced.'));
        let note = null;
        if (S.stage === 'mapped' || S.stage === 'native') {
          const k = tp.compactCircuit(c, r.layout.initial);
          c = k.circuit.toJSON(); note = h('div', { class: 'small muted', style: 'margin-bottom:8px' }, 'Wires, top to bottom, are physical qubits ' + k.qubits.join(', ') + '. Idle device qubits are not drawn.');
        }
        mount(box, note, diagram(c));
      };
      const bar = tabs([['source', 'Source'], ['logical', 'Logical (unrolled)'], ['mapped', 'Mapped (routed)'], ['native', 'Native']], S.stage, (s) => { S.stage = s; draw(); });
      draw();
      return h('div', bar, h('div', { style: 'margin-top:12px;overflow:auto' }, box));
    }

    async function exportQasm(version) {
      try {
        const q = await ctx.core('qasm');
        const text = version === 2 ? q.toQasm2(S.result.circuit) : q.toQasm3(S.result.circuit);
        const name = await promptDialog('Save to workspace', 'File name', `${S.circuit.name || 'circuit'}_${S.result.target.id}.qasm`, 'Save');
        if (!name) return;
        const path = /\.qasm$/i.test(name) ? name : name + '.qasm';
        await ctx.ws.write(path, text, { create: true }); toast('Saved ' + path, 'ok');
      } catch (e) { toast(e.message, 'err', 6000); }
    }

    function show() {
      const r = S.result, m = r.metrics, v = r.verification;
      const rows = [['Depth', 'depth'], ['Operations', 'size'], ['One-qubit gates', 'oneQubit'], ['Two-qubit gates', 'twoQubit'], ['Three-qubit and larger', 'multiQubit'], ['T count', 'tCount'], ['Active qubits', 'activeQubits']];
      mount(out,
        r.warnings.length ? alertBox('warn', r.warnings.join(' ')) : null,
        card('Result',
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, tag(r.target.name, 'blue'), tag(!v.checked ? 'not verified' : v.equal ? 'equivalent' : 'NOT equivalent', !v.checked ? 'orange' : v.equal ? 'green' : 'red'), tag(m.approximation ? 'approximate synthesis' : 'exact synthesis', m.approximation ? 'orange' : 'green'), h('span', { class: 'small muted' }, `${fmtMs(r.elapsedMs)} · basis ${r.target.basis.join(', ')}`)),
          table([{ label: 'Metric', key: 'k' }, { label: 'Before', num: true, key: 'b' }, { label: 'After', num: true, key: 'a' }], rows.map(([k, f]) => ({ k, b: fmtInt(m.before[f]), a: fmtInt(m.after[f]) })), { compact: true }),
          h('div', { class: 'small', style: 'margin-top:10px' }, `SWAPs inserted: ${m.swapsInserted}. Estimated duration ${fmtInt(Math.round(m.estimatedDurationNs))} ns and estimated success probability ${(m.estimatedFidelity * 100).toFixed(2)}%: estimates from the illustrative durations and error rates, not predictions.`),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, v.checked ? `Equivalence: ${verdict(v)}${v.fidelity !== undefined ? `, fidelity ${v.fidelity.toFixed(9)}` : ''}. ${v.note || ''}` : `Equivalence was not checked: ${v.reason || 'no reason given'}`),
          h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
            btn('Open in Composer', { icon: 'circuit', onClick: () => send('composer', tp.compactCircuit(r.circuit, r.layout.initial).circuit.toJSON()) }),
            btn('Send to Simulators', { icon: 'noise', onClick: () => send('simulators', tp.compactCircuit(r.circuit, r.layout.initial).circuit.toJSON()) }),
            btn('Save OpenQASM 3', { icon: 'save', onClick: () => exportQasm(3) }), btn('Save OpenQASM 2', { icon: 'save', onClick: () => exportQasm(2) }))),
        card('Circuit at each stage', stageView(r)),
        card('Coupling map and final layout', h('div', { class: 'small muted', style: 'margin-bottom:8px' }, `"q0@3" means logical qubit 0 ends on physical qubit 3. Highlighted couplings carry a two-qubit gate. Initial layout: ${tp.layoutToString(r.layout.initial)}`), couplingMap(r, S.target)),
        card('Pass timeline', table([
          { label: 'Pass', key: 'name' }, { label: 'Stage', render: (p) => tag(p.stage) },
          { label: 'Gates', num: true, render: (p) => `${p.before.size ?? '—'} → ${p.after.size ?? '—'}` },
          { label: 'Two-qubit', num: true, render: (p) => `${p.before.twoQubit ?? '—'} → ${p.after.twoQubit ?? '—'}` },
          { label: 'Depth', num: true, render: (p) => `${p.before.depth ?? '—'} → ${p.after.depth ?? '—'}` },
          { label: 'Time', num: true, render: (p) => fmtMs(p.ms) }, { label: 'Note', render: (p) => h('span', { class: 'small muted' }, p.note) },
        ], r.passes, { compact: true })));
    }

    try {
      const hand = params.from ? ctx.store.get('handoff', null) : null;
      if (hand && hand.circuit) { S.bindings = hand.params && Object.keys(hand.params).length ? hand.params : undefined; setCircuit(hand.circuit, 'Sent from ' + hand.from); }
      else if (params.path) {
        const file = await ctx.ws.read(params.path);
        const c = /\.qasm$/i.test(params.path) ? (await ctx.core('qasm')).fromQasm(file.content) : JSON.parse(file.content);
        setCircuit(c, 'Workspace file: ' + params.path);
      } else loadExample(algos.some(a => a.id === 'qft') ? 'qft' : algos[0].id);
    } catch (e) { mount(srcInfo, alertBox('err', 'Could not load the circuit: ' + e.message)); }

    return () => { S.disposed = true; if (S.busy) ctx.cancelCompute(); };
  },
};
