/**
 * Connectors: what this copy can read data from, and the connectors doing their job in front of you.
 *
 * The list is decided without importing a single driver, so a missing package is reported rather
 * than thrown. Each demo provokes the failure its connector exists to answer — a throttled API, a
 * hole in a stream, a half-written file, a deleted row — and shows the evidence. The last group is
 * about what happens after the data arrives: reading it, paying for precision, and re-running only
 * the steps that changed.
 */
import { h, btn, tag, mount, spinner, alertBox, table, toast, fmtNum } from '../ui.js';
import { page, card, grid } from '../pickers.js';

const KIND_COLOUR = { file: 'blue', database: 'purple', service: 'green' };
const when = (ms) => new Date(ms).toISOString().slice(11, 19) + 'Z';

const DEMOS = [
  { id: 'rest', label: 'Throttle a paged API', icon: 'refresh', about: 'Nine rows behind an API that answers 429 twice and re-sends the record on the page boundary.' },
  { id: 'stream', label: 'Drop events from a stream', icon: 'bolt', about: 'Events 4, 5 and 6 never arrive and 8 arrives twice.' },
  { id: 'inbox', label: 'Write a file slowly', icon: 'folder', about: 'A file written in two goes while the folder is being watched.' },
  { id: 'cdc', label: 'Change rows under a consumer', icon: 'table', about: 'Five changes to a table, one of them a deletion, read back as a feed.' },
  { id: 'timeseries', label: 'Lose half a minute of readings', icon: 'clock', about: 'A sensor that was down, and a service whose average hides its tail.' },
];

const WORK = [
  { id: 'extract', label: 'Read a note two ways', icon: 'file', about: 'Order notes written for people, including a date that has two meanings and a number that has two readings.' },
  { id: 'shots', label: 'Buy shots to a target', icon: 'bolt', about: 'Shots bought in rounds until a stated error is reached, and a sweep batched to a backend that answers in reverse.' },
  { id: 'incremental', label: 'Re-run only what changed', icon: 'refresh', about: 'A five-step pipeline edited four times, each answer checked against a full run from scratch.' },
];

export default {
  async mount(el, ctx) {
    const list = h('div', spinner('Asking what this copy can read…'));
    const demoArea = h('div');
    let connectors = [];

    const show = () => {
      const byKind = { file: [], database: [], service: [] };
      for (const c of connectors) (byKind[c.kind] || (byKind[c.kind] = [])).push(c);
      mount(list, ...Object.entries(byKind).filter(([, cs]) => cs.length).map(([kind, cs]) => h('div', { style: 'margin-bottom:18px' },
        h('div', { class: 'small muted', style: 'margin-bottom:8px;text-transform:uppercase;letter-spacing:.06em' }, kind),
        h('div', { style: 'display:grid;gap:10px' }, ...cs.map((c) => h('div', { style: 'border:1px solid var(--border);border-radius:8px;padding:10px 12px' },
          h('div', { class: 'row gap4', style: 'align-items:center;flex-wrap:wrap' },
            h('strong', c.name),
            c.available ? tag('ready', 'green') : tag('not available here', 'orange'),
            c.outbound ? tag('goes out only when asked', 'blue') : null,
            c.reads && c.writes ? tag('read and write', '') : c.reads ? tag('read', '') : tag('write', '')),
          h('div', { class: 'small muted', style: 'margin-top:6px' }, c.about),
          c.available && !c.outbound ? null : h('div', { class: 'small', style: 'margin-top:6px' }, c.why)))))));
    };

    const runDemo = async (demo) => {
      mount(demoArea, spinner(`Running "${demo.label}"…`));
      try {
        const out = await ctx.api.get(`/api/v4/connectors/demo/${demo.id}`);
        mount(demoArea, card(demo.label, render(demo, out)));
      } catch (e) {
        mount(demoArea, alertBox('err', e.message));
        toast(e.message, 'err', 5000);
      }
    };

    const render = (demo, out) => {
      const head = h('div',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, out.what, ' · ', fmtNum(out.milliseconds), ' ms, on this computer only'),
        alertBox(/did not|not as expected/.test(out.verdict) ? 'warn' : 'ok', out.verdict));
      const foot = h('div', { class: 'small muted', style: 'margin-top:12px' }, out.honest);

      if (demo.id === 'rest') {
        return h('div', head,
          h('div', { style: 'margin-top:12px' }, table(
            [{ key: 'asked', label: 'Asked from' }, { key: 'answer', label: 'The server said' }, { key: 'sent', label: 'Records sent' }, { key: 'ids', label: 'Which' }, { key: 'repeated', label: 'Already read' }],
            out.wire.map((w) => ({ asked: w.asked, answer: w.answer, sent: w.sent, ids: (w.ids || []).join(', ') || '—', repeated: w.repeated === null ? '—' : w.repeated })))),
          h('div', { class: 'kv', style: 'margin-top:12px' },
            h('div', { class: 'muted' }, 'Rows that came back'), h('div', { class: 'mono' }, out.rows.join(', ')),
            h('div', { class: 'muted' }, 'Records on the wire'), h('div', `${out.sentOnTheWire} for ${out.rows.length} rows`),
            h('div', { class: 'muted' }, 'Throttles met'), h('div', String(out.throttled)),
            h('div', { class: 'muted' }, 'Repeats dropped by key'), h('div', String(out.duplicatesDropped))),
          foot);
      }
      if (demo.id === 'stream') {
        return h('div', head,
          h('div', { style: 'margin-top:12px' }, table(
            [{ key: 'id', label: 'Event id' }, { key: 'taken', label: 'Taken in' }, { key: 'duplicate', label: 'Already had it' }, { key: 'gap', label: 'Gap found' }],
            out.log.map((l) => ({ id: l.id, taken: l.taken ? 'yes' : 'no', duplicate: l.duplicate ? 'yes' : '—', gap: l.gap || '—' })))),
          h('div', { class: 'kv', style: 'margin-top:12px' },
            h('div', { class: 'muted' }, 'Taken in'), h('div', String(out.state.delivered)),
            h('div', { class: 'muted' }, 'Missing'), h('div', String(out.state.missing)),
            h('div', { class: 'muted' }, 'Would resume from'), h('div', { class: 'mono' }, String(out.resumeFrom)),
            h('div', { class: 'muted' }, 'SSE events parsed'), h('div', { class: 'mono' }, out.sse.map((e) => `${e.id}:${JSON.stringify(e.data)}`).join('  ')),
            h('div', { class: 'muted' }, 'Half-arrived event kept'), h('div', { class: 'mono' }, JSON.stringify(out.sseLeftOver)),
            h('div', { class: 'muted' }, 'WebSocket handshake'), h('div', { class: 'mono small' }, out.websocket.handshakeExample, ' (the RFC 6455 example)'),
            h('div', { class: 'muted' }, 'Frame written and read back'), h('div', { class: 'mono small' }, `${out.websocket.frameBytes} bytes → ${out.websocket.readBack}`)),
          foot);
      }
      if (demo.id === 'inbox') {
        return h('div', head,
          h('div', { style: 'margin-top:12px' }, table(
            [{ key: 'step', label: 'What happened' }, { key: 'ready', label: 'Handed over' }, { key: 'waiting', label: 'Held back' }],
            out.steps.map((s) => ({ step: s.step, ready: s.ready.join(', ') || '—', waiting: s.waiting.join('; ') || '—' })))),
          h('div', { class: 'kv', style: 'margin-top:12px' },
            h('div', { class: 'muted' }, 'Read, whole'), h('div', { class: 'mono' }, JSON.stringify(out.read)),
            h('div', { class: 'muted' }, 'Handed over twice'), h('div', out.claimedTwice ? 'no, once only' : 'yes — that would be a bug'),
            h('div', { class: 'muted' }, 'Files in the folder'), h('div', { class: 'mono' }, out.filesNow.join(', '))),
          foot);
      }
      if (demo.id === 'cdc') {
        return h('div', head,
          h('div', { style: 'margin-top:12px' }, table(
            [{ key: 'seq', label: '#' }, { key: 'op', label: 'Change' }, { key: 'key', label: 'Key' }, { key: 'tombstone', label: 'Tombstone' }, { key: 'row', label: 'Row' }],
            out.changes.map((c) => ({ seq: c.seq, op: c.op, key: c.key, tombstone: c.tombstone ? 'yes' : '—', row: c.row ? JSON.stringify(c.row) : '—' })))),
          h('div', { class: 'small muted', style: 'margin:12px 0 6px' }, 'Rebuilt from the feed alone, beside the table as it stands:'),
          table([{ key: 'key', label: 'Key' }, { key: 'who', label: 'Who' }, { key: 'total', label: 'Total' }], out.rebuilt),
          h('div', { class: 'kv', style: 'margin-top:12px' },
            h('div', { class: 'muted' }, 'Feed and table agree'), h('div', out.agrees ? 'yes' : 'no — that would be a bug'),
            h('div', { class: 'muted' }, 'Applying twice'), h('div', out.sameTwice ? 'lands on the same result' : 'differs — that would be a bug'),
            h('div', { class: 'muted' }, 'A cursor at 3'), h('div', `${out.lag.behind} change(s) behind a head of ${out.lag.head}`)),
          foot);
      }
      if (demo.id === 'extract') {
        return h('div', head,
          h('div', { class: 'small muted', style: 'margin:12px 0 6px' }, 'What was found in the third note, and what made it a match:'),
          table([{ key: 'field', label: 'Field' }, { key: 'matched', label: 'Matched' }, { key: 'value', label: 'Taken as' }, { key: 'confidence', label: 'How sure' }, { key: 'readings', label: 'Other readings' }, { key: 'because', label: 'Why' }],
            out.found.map((f) => ({ field: f.field, matched: f.matched, value: f.value, confidence: f.confidence.toFixed(2), readings: f.readings.join(' · ') || '—', because: f.because }))),
          h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, 'The same digits, read by two continents:'),
          table([{ key: 'raw', label: 'As written' }, { key: 'readings', label: 'Can mean' }], out.numberReadings.map((n) => ({ raw: n.raw, readings: n.readings.join('  or  ') }))),
          h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, 'The schema is a proposal until someone answers its questions:'),
          table([{ key: 'field', label: 'Field' }, { key: 'type', label: 'Type' }, { key: 'seen', label: 'Seen in' }, { key: 'confidence', label: 'How sure' }], out.proposal.fields),
          h('ul', { class: 'small', style: 'margin:8px 0 0 18px' }, ...out.proposal.questions.map((q) => h('li', q))),
          out.refused ? alertBox('warn', `Asked for rows before confirming: ${out.refused}`) : null,
          h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, out.confirmedBy),
          table([{ key: 'email', label: 'Email' }, { key: 'money', label: 'Total' }, { key: 'quantity', label: 'Units' }, { key: 'slashDate', label: 'Date' }, { key: 'review', label: 'Needs review' }, { key: 'notes', label: 'Notes' }],
            out.rows.map((r) => ({ email: r.email || '—', money: r.money ?? '—', quantity: r.quantity ?? '—', slashDate: r.slashDate || '—', review: r.review ? 'yes' : 'no', notes: r.notes.join('; ') || '—' }))),
          foot);
      }
      if (demo.id === 'shots') {
        return h('div', head,
          h('div', { class: 'small muted', style: 'margin:12px 0 6px' }, 'Each round is sized from what the last one showed:'),
          table([{ key: 'round', label: 'Round' }, { key: 'asked', label: 'Shots asked for' }, { key: 'spentSoFar', label: 'Spent so far' }, { key: 'value', label: 'Estimate' }, { key: 'error', label: 'Its error' }],
            out.rounds.map((r) => ({ round: r.round, asked: fmtNum(r.asked), spentSoFar: fmtNum(r.spentSoFar), value: r.value === null ? '—' : r.value.toFixed(5), error: r.error.toFixed(5) }))),
          h('div', { class: 'kv', style: 'margin-top:12px' },
            h('div', { class: 'muted' }, 'Target met'), h('div', `${out.met.reading}`),
            h('div', { class: 'muted' }, 'Target missed'), h('div', out.missed.reading)),
          h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, `Eleven circuits in ${out.batches} batches, from a backend that answered each batch in reverse:`),
          table([{ key: 'asked', label: 'Asked at' }, { key: 'angle', label: 'Angle' }, { key: 'value', label: 'Came back' }, { key: 'expected', label: 'sin²(θ/2)' }],
            out.sweep.map((s) => ({ asked: s.asked, angle: s.angle, value: s.value, expected: s.expected }))),
          out.lostAnswer ? alertBox('ok', `A backend that dropped one answer was caught: ${out.lostAnswer}`) : null,
          foot);
      }
      if (demo.id === 'incremental') {
        return h('div', head,
          h('div', { class: 'small muted', style: 'margin:12px 0 6px' }, `Steps in order: ${out.order.join(' → ')}`),
          table([{ key: 'what', label: 'What happened' }, { key: 'ran', label: 'Re-ran' }, { key: 'reused', label: 'Reused' }, { key: 'report', label: 'The report said' }, { key: 'matchesFullRun', label: 'Matches a full run' }],
            out.steps.map((s) => ({ what: s.what, ran: s.ran.join(', ') || 'nothing', reused: s.reused.length, report: s.report, matchesFullRun: s.matchesFullRun ? 'yes' : 'NO' }))),
          h('div', { class: 'kv', style: 'margin-top:12px' },
            h('div', { class: 'muted' }, 'Downstream of "clean"'), h('div', { class: 'mono' }, out.downstream.of_clean.join(', ')),
            h('div', { class: 'muted' }, 'Downstream of "total"'), h('div', { class: 'mono' }, out.downstream.of_total.join(', ')),
            h('div', { class: 'muted' }, 'Downstream of "report"'), h('div', 'nothing — it is the last step')),
          alertBox(out.caughtStaleStep.agrees ? 'warn' : 'ok', `A step that ignores its own inputs: ${out.caughtStaleStep.reading}`),
          foot);
      }
      return h('div', head,
        h('div', { class: 'kv', style: 'margin-top:12px' },
          h('div', { class: 'muted' }, 'Interval the source states'), h('div', `${fmtNum(out.series.intervalStated)} ms`),
          h('div', { class: 'muted' }, 'Interval the timestamps show'), h('div', `${fmtNum(out.series.intervalMeasured)} ms${out.series.agrees ? ' — they agree' : ' — they do not agree'}`),
          h('div', { class: 'muted' }, 'Out of order on arrival'), h('div', out.series.outOfOrder ? 'yes, and sorted by time' : 'no'),
          h('div', { class: 'muted' }, 'Gaps'), h('div', out.series.gaps.map((g) => `${when(g.from)} → ${when(g.to)} (${g.missing} missing)`).join('; ') || 'none'),
          h('div', { class: 'muted' }, 'Points present but empty'), h('div', String(out.series.missingValues))),
        h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, 'Resampled to twenty seconds. Each point says what it is:'),
        table([{ key: 't', label: 'Time' }, { key: 'v', label: 'Value' }, { key: 'from', label: 'Where it came from' }],
          out.resampled.map((p, i) => ({ t: when(p.t), v: p.v === null ? '—' : p.v.toFixed(2), from: p.from === 'empty' ? 'empty: nothing was measured' : p.from }))),
        h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, 'The same thing with a fill asked for by name — note that the filled point says so:'),
        table([{ key: 't', label: 'Time' }, { key: 'v', label: 'Value' }, { key: 'from', label: 'Where it came from' }],
          out.resampledFilled.map((p) => ({ t: when(p.t), v: p.v === null ? '—' : p.v.toFixed(2), from: p.from }))),
        h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, 'And a deadline, measured:'),
        h('div', { class: 'kv' },
          h('div', { class: 'muted' }, 'Requests'), h('div', String(out.latency.n)),
          h('div', { class: 'muted' }, 'Mean'), h('div', `${Math.round(out.latency.mean)} ms — comfortably inside the deadline`),
          h('div', { class: 'muted' }, 'p50 / p90 / p95 / p99'), h('div', { class: 'mono' }, `${out.latency.p50} / ${out.latency.p90} / ${out.latency.p95} / ${out.latency.p99} ms`),
          h('div', { class: 'muted' }, 'Over the deadline'), h('div', `${out.latency.misses} of ${out.latency.n} (worst ${out.latency.worst} ms)`),
          h('div', { class: 'muted' }, 'The promise'), h('div', out.latency.met ? tag('kept', 'green') : tag('broken', 'orange'))),
        h('div', { class: 'small muted', style: 'margin:14px 0 6px' }, 'Which route the work goes to, and why:'),
        table([{ key: 'name', label: 'Route' }, { key: 'measurements', label: 'Measurements' }, { key: 'at', label: 'p95' }, { key: 'fits', label: 'Inside the deadline' }, { key: 'why', label: 'Why' }],
          out.routing.routes.map((r) => ({ name: r.name + (r.name === out.routing.chosen ? ' ←' : ''), measurements: r.measurements, at: r.at === null ? '—' : `${Math.round(r.at)} ms`, fits: r.fits ? 'yes' : 'no', why: r.why }))),
        foot);
    };

    el.append(...page('Connectors',
      card('What this copy can read',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'Each entry below was decided by resolving its driver, never by importing it, so a missing package is reported rather than thrown. Opening a connector is what loads its driver.'),
        list,
        h('div', { class: 'row gap4', style: 'margin-top:12px' },
          btn('Check again', { icon: 'refresh', onClick: async () => { mount(list, spinner('Asking again\u2026')); await load(); } }),
          btn('The API\u2019s own list', { icon: 'external', onClick: () => window.open('/api/v4/connectors', '_blank', 'noreferrer') }))),
      card('See them fail, and recover',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' }, 'Each of these provokes the problem on purpose, on data made here and now. Nothing leaves this computer.'),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, ...DEMOS.map((d) => btn(d.label, { icon: d.icon, onClick: () => runDemo(d), title: d.about })))),
      card('What happens to the data after it arrives',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'Reading text nobody wrote for a machine, buying shots against a stated error, and re-running only the steps that changed. '
          + 'Each one shows the uncertainty it found rather than tidying it away.'),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, ...WORK.map((d) => btn(d.label, { icon: d.icon, onClick: () => runDemo(d), title: d.about })))),
      demoArea));

    async function load() {
      try {
        const out = await ctx.api.get('/api/v4/connectors');
        connectors = out.connectors;
        show();
      } catch (e) { mount(list, alertBox('err', e.message)); }
    }
    await load();
  },
};
