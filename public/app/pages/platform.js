/** Platform: how work is spread, kept running, governed, metered — and a photonic backend. */
import { h, btn, tag, field, select, table, tabs, mount, alertBox, spinner, fmtInt } from '../ui.js';
import { card, grid, num, page } from '../pickers.js';

export default {
  async mount(el, ctx) {
    const [D, G, P, S] = await Promise.all([
      ctx.core('distributed'), ctx.core('governance'), ctx.core('photonic'), ctx.core('sheet_jobs'),
    ]);
    const core = await ctx.core('statevector');

    const ghz = (n) => {
      const ops = [{ gate: 'h', qubits: [0] }];
      for (let q = 1; q < n; q++) ops.push({ gate: 'cx', qubits: [q - 1, q] });
      return { qubits: n, clbits: 0, ops };
    };

    /* ------------------------------------------------------ distributed */

    const distQubits = num(5, 2, 20, 1);
    const distRanks = select([['1', '1 rank'], ['2', '2 ranks'], ['4', '4 ranks'], ['8', '8 ranks'], ['16', '16 ranks']], '4');
    const distTarget = select(Object.keys(D.TARGETS).map((t) => [t, `${t}${D.TARGETS[t].available ? '' : ' (not built here)'}`]), 'cpu');
    const distOut = h('div', { style: 'margin-top:14px' });

    async function runDistributed() {
      mount(distOut, h('div', { class: 'row gap4' }, spinner(), 'Splitting the state and comparing with the single node…'));
      try {
        const qubits = Math.max(2, Math.min(20, +distQubits.value || 5));
        const ranks = +distRanks.value;
        const circuit = ghz(qubits);
        const plan = D.planDistribution(circuit, { ranks });
        const target = D.targetPlan(circuit, { target: distTarget.value, ranks });
        // only simulate when it is small enough to be quick
        let checked = null;
        if (qubits <= 14) checked = D.simulateDistributed(circuit, { ranks });
        mount(distOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${plan.localQubits} local qubits a rank`, 'blue'),
            tag(`${plan.exchanges} of ${plan.steps.length} steps cross`, plan.exchanges ? 'amber' : 'green'),
            checked ? tag(checked.matchesSingleNode ? 'matches the single node' : 'DOES NOT match', checked.matchesSingleNode ? 'green' : 'red') : tag('too big to check here', 'slate')),
          alertBox('', plan.reading),
          checked ? alertBox(checked.matchesSingleNode ? 'ok' : 'err', checked.reading) : null,
          table([{ key: 'what', label: 'What' }, { key: 'value', label: 'Value', num: true }, { key: 'note', label: 'Note' }], [
            { what: 'Amplitudes a rank', value: fmtInt(plan.amplitudesPerRank), note: `${plan.localQubits} local qubit(s)` },
            { what: 'Memory a rank', value: bytes(plan.bytesPerRank), note: 'one complex double an amplitude' },
            { what: 'Peak memory a rank', value: bytes(plan.peakBytesPerRank), note: 'a rank holding its partner’s slice during an exchange' },
            { what: 'Bytes crossing ranks', value: bytes(plan.exchangedBytes), note: 'arithmetic from the split, not a measured network' },
          ], { compact: true }),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Step by step'),
          table([{ key: 'gate', label: 'Gate' }, { key: 'qubits', label: 'Qubits' }, { key: 'kind', label: 'Kind' }, { key: 'bytes', label: 'Bytes', num: true }, { key: 'why', label: 'Why' }],
            plan.steps.slice(0, 24).map((s) => ({ gate: s.gate, qubits: (s.qubits || []).join(', '), kind: s.kind, bytes: s.bytes ? bytes(s.bytes) : '—', why: s.why || 'every rank applies it to its own slice' })), { compact: true }),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, `Target: ${target.target.id}`),
          alertBox(target.available ? 'ok' : 'warn', target.reading));
      } catch (e) { mount(distOut, alertBox('err', e.message)); }
    }

    const bytes = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KiB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MiB` : `${(n / 1024 ** 3).toFixed(2)} GiB`);

    /* ------------------------------------------------------ reliability */

    const loseAt = select([['0', 'step 1'], ['1', 'step 2'], ['2', 'step 3'], ['3', 'step 4'], ['', 'lose nothing']], '2');
    const losses = select([['1', 'once'], ['2', 'twice'], ['3', 'three times']], '1');
    const drill = select(Object.keys(G.DRILLS).map((d) => [d, `${d} — kills ${G.DRILLS[d].kills}`]), 'engine-restart');
    const drillMs = num(150, 0, 120000, 50);
    const reliabilityOut = h('div', { style: 'margin-top:14px' });

    function runReliability() {
      try {
        const calls = [];
        const steps = ['prepare the circuit', 'transpile it', 'run the shots', 'write the result'].map((name, i) => ({
          name, run: (state) => { calls.push(i); return { ...(state || {}), [`step${i}`]: i }; },
        }));
        const clean = D.durableRun({ steps, initial: {} });
        calls.length = 0;
        const lost = D.durableRun({ steps, initial: {}, loseWorkerAt: loseAt.value === '' ? undefined : +loseAt.value, losses: +losses.value });
        const sameState = JSON.stringify(lost.state) === JSON.stringify(clean.state);

        let clock = 0;
        const verdict = G.runDrill(drill.value, () => { clock += Math.max(0, +drillMs.value || 0); return 'recovered'; }, { now: () => clock });

        mount(reliabilityOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(lost.finished ? 'the run finished' : 'the run stopped', lost.finished ? 'green' : 'red'),
            tag(`${lost.restarts} restart(s)`, lost.restarts ? 'amber' : 'slate'),
            tag(sameState ? 'same state as a clean run' : 'DIFFERENT state', sameState ? 'green' : 'red')),
          alertBox(lost.finished && sameState ? 'ok' : 'warn', lost.reading),
          table([{ key: 'at', label: 'Step', num: true }, { key: 'step', label: 'What' }, { key: 'event', label: 'Event' }, { key: 'note', label: 'Note' }],
            lost.log.map((l) => ({ at: l.at + 1, step: l.step, event: l.event, note: l.event === 'worker lost' ? `resumed from after step ${l.resumingFrom + 1}` : 'checkpoint written' })), { compact: true }),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Recovery drill'),
          alertBox(verdict.passed ? 'ok' : 'warn', verdict.reading),
          table([{ key: 'what', label: 'What' }, { key: 'value', label: 'Value' }], [
            { what: 'What it kills', value: verdict.kills || G.DRILLS[drill.value].kills },
            { what: 'Objective', value: `${verdict.rtoMs} ms` },
            { what: 'Measured', value: `${verdict.ms} ms` },
            { what: 'Most that can be lost', value: verdict.rpo || G.DRILLS[drill.value].rpo },
          ], { compact: true }));
      } catch (e) { mount(reliabilityOut, alertBox('err', e.message)); }
    }

    /* ------------------------------------------------------- governance */

    const home = select(Object.keys(G.REGIONS).map((r) => [r, G.REGIONS[r].label]), 'eu-west');
    const classification = select(G.CLASSIFICATIONS.map((c) => [c, c]), 'regulated');
    const wants = select([['', 'no preference'], ...Object.keys(G.REGIONS).map((r) => [r, `asks for ${r}`])], 'us-east');
    const governanceOut = h('div', { style: 'margin-top:14px' });

    function runGovernance() {
      try {
        const policy = G.residencyPolicy({ home: home.value, classification: classification.value });
        const log = [
          G.placeJob(policy, { id: 'nightly-batch' }, { at: 1 }),
          G.placeJob(policy, { id: 'ad-hoc-run', wants: wants.value || undefined }, { at: 2 }),
          G.placeJob(policy, { id: 'overflow-run', capacity: Object.fromEntries(policy.allowed.map((r) => [r, 0])) }, { at: 3 }),
        ];
        const replay = G.replayAudit(log, policy);
        const tampered = log.map((e, i) => (i === 1 ? { ...e, region: 'us-west' } : e));
        const tamperVerdict = G.replayAudit(tampered, policy);
        mount(governanceOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${policy.allowed.length} region(s) allowed`, 'blue'),
            tag(replay.valid ? 'the log replays' : 'the log does not replay', replay.valid ? 'green' : 'red'),
            tag(tamperVerdict.valid ? 'tampering NOT caught' : 'tampering caught', tamperVerdict.valid ? 'red' : 'green')),
          alertBox('', policy.reading),
          table([{ key: 'job', label: 'Job' }, { key: 'region', label: 'Placed in' }, { key: 'why', label: 'Why' }],
            log.map((e) => ({ job: e.job, region: e.region || 'refused', why: e.refused || e.why })), { compact: true }),
          alertBox(replay.valid ? 'ok' : 'err', replay.reading),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'And if a line of the log is edited'),
          alertBox(tamperVerdict.valid ? 'err' : 'ok',
            tamperVerdict.valid
              ? 'The replay did not notice an edited region — that would be a bug in the audit.'
              : `One region was changed to us-west in a copy of the log, and the replay caught it: ${tamperVerdict.problems.join('; ')}`));
      } catch (e) { mount(governanceOut, alertBox('err', e.message)); }
    }

    /* --------------------------------------------- metering and metrics */

    const quota = num(10, 1, 1000000, 1);
    const subscriberBuffer = num(4, 1, 64, 1);
    const meterOut = h('div', { style: 'margin-top:14px' });

    function runMetering() {
      try {
        const m = G.meter({ quotas: { shots: Math.max(1, +quota.value || 10) } });
        const asked = [4, 5, 3, 1, 1];
        const calls = asked.map((amount) => m.record('acme', 'shots', amount));
        m.record('acme', 'engine-call', 12);
        m.record('beta', 'engine-call', 7);
        m.record('beta', 'circuit-second', 2.5);
        const reconciled = m.reconcile();
        const invoice = m.invoice('acme');

        const stream = G.metricStream({ backlog: 32, perSubscriber: Math.max(1, +subscriberBuffer.value || 4) });
        const live = stream.subscribe('dashboard');
        for (let i = 0; i < 3; i++) stream.emit('shots done', (i + 1) * 100, { at: i });
        const delivered = live.drain();
        const late = stream.subscribe('audit log');
        const backfilled = late.drain();
        const slow = stream.subscribe('a slow consumer');
        for (let i = 0; i < 12; i++) stream.emit('queue depth', i);
        const stats = stream.stats();

        mount(meterOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${calls.filter((c) => !c.allowed).length} call(s) blocked by the quota`, 'amber'),
            tag(reconciled.valid ? 'the ledger reconciles' : 'the ledger does NOT reconcile', reconciled.valid ? 'green' : 'red'),
            tag(`${stats.dropped} metric(s) dropped`, stats.dropped ? 'amber' : 'green')),
          table([{ key: 'amount', label: 'Asked for', num: true }, { key: 'allowed', label: 'Allowed' }, { key: 'after', label: 'Counter after', num: true }, { key: 'why', label: 'Why' }],
            calls.map((c) => ({ amount: c.amount, allowed: c.allowed ? 'yes' : 'no', after: c.counterAfter, why: c.why || 'inside the quota' })), { compact: true }),
          alertBox(reconciled.valid ? 'ok' : 'err', reconciled.reading),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'The bill'),
          alertBox('', invoice.reading),
          table([{ key: 'kind', label: 'Metered' }, { key: 'quantity', label: 'Quantity', num: true }, { key: 'unit', label: 'Unit' }, { key: 'amount', label: 'Amount', num: true }, { key: 'note', label: 'Note' }],
            invoice.lines.map((l) => ({ ...l, amount: l.amount.toFixed(2) })), { compact: true }),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Metrics while a job runs'),
          alertBox('', stats.reading),
          table([{ key: 'id', label: 'Subscriber' }, { key: 'delivered', label: 'Delivered', num: true }, { key: 'dropped', label: 'Dropped', num: true }, { key: 'pending', label: 'Waiting', num: true }],
            [...stats.subscribers], { compact: true }),
          h('div', { class: 'small muted', style: 'margin-top:8px' },
            `The dashboard took ${delivered.length} metric(s) in order; the audit log subscribed late and was given the ${backfilled.length} it had missed; `
            + `the slow consumer's buffer filled at ${slow.stats().pending} and the rest were dropped and counted. The job was never held up.`));
      } catch (e) { mount(meterOut, alertBox('err', e.message)); }
    }

    /* --------------------------------------------------------- photonic */

    const photonicExample = select([
      ['hom', 'Hong–Ou–Mandel: two photons, one balanced splitter'],
      ['unbalanced', 'The same, with an unbalanced splitter'],
      ['three', 'Three photons through four modes'],
      ['bunched', 'Two photons starting in one mode'],
    ], 'hom');
    const photonicProfile = select(Object.keys(P.PHOTONIC_PROFILES).map((p) => [p, p]), 'linear-optical');
    const photonicOut = h('div', { style: 'margin-top:14px' });

    const PHOTONIC_CASES = {
      hom: { modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: Math.PI / 4 }], input: [1, 1] },
      unbalanced: { modes: 2, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.3 }], input: [1, 1] },
      three: { modes: 4, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.6 }, { kind: 'phase', mode: 1, phi: 0.4 }, { kind: 'beamsplitter', modes: [1, 2], theta: Math.PI / 4 }, { kind: 'beamsplitter', modes: [2, 3], theta: 0.9 }], input: [1, 1, 1, 0] },
      bunched: { modes: 3, elements: [{ kind: 'beamsplitter', modes: [0, 1], theta: 0.7 }, { kind: 'beamsplitter', modes: [1, 2], theta: 1.2 }, { kind: 'phase', mode: 2, phi: 0.3 }], input: [2, 0, 0] },
    };

    function runPhotonic() {
      try {
        const spec = PHOTONIC_CASES[photonicExample.value];
        const circuit = P.photonicCircuit(spec);
        const fits = P.conformance(circuit, photonicProfile.value);
        const out = P.outputProbabilities(circuit);
        let agreement = null;
        try { agreement = P.crossCheck(circuit); } catch (e) { agreement = { agree: null, reading: e.message }; }
        const trip = P.roundTrip(circuit);
        mount(photonicOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`${out.photons} photon(s) in ${out.modes} mode(s)`, 'blue'),
            tag(fits.valid ? `${photonicProfile.value}: accepted` : `${photonicProfile.value}: refused`, fits.valid ? 'green' : 'amber'),
            tag(trip.same ? 'round trip exact' : 'round trip differs', trip.same ? 'green' : 'red'),
            agreement.agree === null ? tag('cross-check too big', 'slate') : tag(agreement.agree ? 'two routes agree' : 'two routes DISAGREE', agreement.agree ? 'green' : 'red')),
          alertBox('', out.reading),
          fits.valid ? null : alertBox('warn', `${fits.problems.join('; ')} — ${fits.note}`),
          table([{ key: 'pattern', label: 'Output pattern' }, { key: 'probability', label: 'Probability', num: true }],
            out.rows.slice(0, 12).map((r) => ({ pattern: r.pattern.join(' · '), probability: r.probability.toFixed(6) })), { compact: true }),
          alertBox(agreement.agree ? 'ok' : '', agreement.reading),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'The circuit, as text'),
          h('pre', { class: 'small', style: 'background:var(--surface-2);padding:10px;border-radius:8px;overflow:auto' }, trip.text),
          h('div', { class: 'section-title', style: 'margin-top:14px' }, 'What this model does not include'),
          table([{ key: 'limit', label: 'Limit' }, { key: 'why', label: 'Why' }], P.limits(), { compact: true }));
      } catch (e) { mount(photonicOut, alertBox('err', e.message)); }
    }

    /* ------------------------------------------------------- sheet jobs */

    const sheetQubits = num(4, 1, 12, 1);
    const sheetShots = num(512, 1, 100000, 1);
    const sheetOut = h('div', { style: 'margin-top:14px' });
    let book = null;

    async function runSheet() {
      mount(sheetOut, h('div', { class: 'row gap4' }, spinner(), 'Submitting, then recalculating…'));
      try {
        book = S.jobBook({
          run: async ({ args }) => {
            const [name, qubits, shots] = args;
            if (name !== 'ghz') throw new Error(`unknown circuit "${name}"`);
            const ops = ghz(qubits).ops;
            for (let q = 0; q < qubits; q++) ops.push({ gate: 'measure', qubits: [q], clbits: [q] });
            return core.run({ qubits, clbits: qubits, ops }, { shots, seed: 7 });
          },
        });
        const qubits = Math.max(1, Math.min(12, +sheetQubits.value || 4));
        const shots = Math.max(1, +sheetShots.value || 512);
        const zeros = '0'.repeat(qubits);
        const ones = '1'.repeat(qubits);
        const cells = [
          { id: 'A1', formula: `=SQV.SUBMIT("ghz", ${qubits}, ${shots})` },
          { id: 'B1', formula: '=SQV.STATUS(A1)' },
          { id: 'C1', formula: `=SQV.RESULT(A1, "${zeros}")` },
          { id: 'D1', formula: `=SQV.RESULT(A1, "${ones}")` },
          { id: 'E1', formula: '=SQV.ELAPSED(A1)' },
        ];
        const started = Date.now();
        const first = S.recalculate(cells, book);
        const blockedFor = Date.now() - started;
        const show = (pass, label) => table([{ key: 'id', label: 'Cell' }, { key: 'formula', label: 'Formula' }, { key: 'value', label: label }],
          cells.map((c) => ({ id: c.id, formula: c.formula, value: String(pass.values[c.id]) })), { compact: true });
        mount(sheetOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`the recalculation took ${blockedFor} ms`, blockedFor < 50 ? 'green' : 'amber'),
            tag(`${first.pending} cell(s) pending`, first.pending ? 'amber' : 'green')),
          alertBox('', first.reading),
          show(first, 'Straight away'),
          h('div', { class: 'row gap4', style: 'margin-top:10px' }, spinner(), 'waiting for the job, as a sheet would on its next recalculation…'));
        await book.settle();
        const second = S.recalculate(cells, book);
        mount(sheetOut,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' },
            tag(`the first recalculation took ${blockedFor} ms`, blockedFor < 50 ? 'green' : 'amber'),
            tag(second.values.A1 === first.values.A1 ? 'the handle is stable' : 'the handle CHANGED', second.values.A1 === first.values.A1 ? 'green' : 'red'),
            tag(`${book.size()} job for ${2} recalculation(s)`, 'blue')),
          alertBox('ok', `The first pass returned in ${blockedFor} ms with the result still ${S.PENDING}; the second pass, after the job finished, has the counts. `
            + 'A sheet is never held up by a job, and a pending cell never shows a stale number.'),
          show(first, 'First pass'),
          h('div', { style: 'height:10px' }),
          show(second, 'After the job finished'));
      } catch (e) { mount(sheetOut, alertBox('err', e.message)); }
    }

    /* ------------------------------------------------------------ page */

    const panels = {
      distributed: h('div', {},
        card('Splitting a statevector across ranks',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' },
            'The low qubits stay local to a rank and the high ones select the rank, so a gate on a low qubit needs no communication ',
            'and a gate on a high qubit means every rank exchanges its slice. The plan says how many bytes that is and what each rank\'s ',
            'peak memory would be — then the same plan is executed here, as slices of one array, and compared amplitude by amplitude with ',
            'the single-node run. No cluster and no interconnect are involved: what is checked is that the plan computes the right state.'),
          grid(field('GHZ qubits', distQubits), field('Ranks', distRanks), field('Target', distTarget)),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Plan and check it', { icon: 'play', kind: 'primary', onClick: runDistributed })),
          distOut)),
      reliability: h('div', {},
        card('Losing a worker on purpose',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' },
            'A run of four steps with a checkpoint after each. A worker is killed at the step you choose, as many times as you choose, ',
            'and the run resumes from the last checkpoint. What matters is that it ends — in the same state a clean run reaches, or in a ',
            'stated failure — and never hangs. Underneath, a recovery drill is measured against its objective rather than assumed to pass.'),
          grid(field('Lose the worker at', loseAt), field('How many times', losses), field('Drill', drill), field('Recovery takes (ms)', drillMs)),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Run the drill', { icon: 'play', kind: 'primary', onClick: runReliability })),
          reliabilityOut)),
      governance: h('div', {},
        card('Where work may run, and proving where it ran',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' },
            'A policy names a home region and a classification; a job that cannot be placed inside it is refused rather than placed somewhere ',
            'convenient. Every decision is recorded with the inputs it was made from, and the audit is replayed: each decision is recomputed and ',
            'compared. A log that cannot be replayed is not evidence, which is why one line is edited below to show the replay catching it.'),
          grid(field('Home region', home), field('Classification', classification), field('The second job', wants)),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Place and replay', { icon: 'shield', kind: 'primary', onClick: runGovernance })),
          governanceOut)),
      metering: h('div', {},
        card('Counting usage, and watching a job',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' },
            'Usage is counted per tenant into a ledger, and the ledger is reconciled against the counters — if they disagree the meter is wrong, ',
            'and it says so. A call that would cross a quota is blocked before it is billed. Alongside, a running job emits metrics: a subscriber ',
            'sees them in order, one that arrives late is given the backlog, and one that cannot keep up drops them and has the drops counted, ',
            'rather than holding the job up.'),
          grid(field('Shots quota', quota), field('Subscriber buffer', subscriberBuffer)),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Meter and stream', { icon: 'play', kind: 'primary', onClick: runMetering })),
          meterOut)),
      photonic: h('div', {},
        card('A photonic circuit, by permanents',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' },
            'A linear-optical circuit is not a qubit circuit with other names: the state counts photons in modes, and the output probabilities ',
            'are permanents of submatrices of the interferometer — the cost that makes boson sampling hard. Each example is computed that way ',
            'and again by an exact walk through Fock space, two independent routes to the same numbers. The device profiles say what they accept, ',
            'and what this model leaves out is listed at the bottom.'),
          grid(field('Example', photonicExample), field('Device profile', photonicProfile)),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Compute the outputs', { icon: 'play', kind: 'primary', onClick: runPhotonic })),
          photonicOut)),
      sheet: h('div', {},
        card('A sheet that submits jobs',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' },
            'A spreadsheet has to return a value now; a quantum run does not finish now. So =SQV.SUBMIT returns a handle immediately, ',
            '=SQV.STATUS reports the state, and =SQV.RESULT is #PENDING! until the job is done — never a stale number or a zero. The handle ',
            'is stable, so a sheet that recalculates does not submit the job again, and a failed job is #ERROR! with a reason rather than a ',
            'plausible-looking value.'),
          grid(field('GHZ qubits', sheetQubits), field('Shots', sheetShots)),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Recalculate the sheet', { icon: 'play', kind: 'primary', onClick: runSheet })),
          sheetOut)),
    };

    const body = h('div', {}, panels.distributed);
    const bar = tabs([
      ['distributed', 'Distributed plan'], ['reliability', 'Reliability'], ['governance', 'Governance'],
      ['metering', 'Metering & metrics'], ['photonic', 'Photonic'], ['sheet', 'Sheet jobs'],
    ], 'distributed', (id) => { bar.setActive(id); mount(body, panels[id]); });

    el.append(...page('Platform', bar, body));
    runDistributed();
  },
};
