/**
 * public/app/ibm_client.js — the pages' side of IBM Quantum.
 *
 * Every call goes to this app's own server, which holds the credentials; the browser never sees the
 * API key. The dialog here is the one place a circuit is sent to hardware, so it always says what
 * will happen, on which machine, and that IBM charges the user's own account for it.
 */
import { h, btn, field, select, mount, spinner, tag, alertBox, modal, toast, icon, table, fmtInt } from './ui.js';
import * as charts from './charts.js';

/** Ask the server what is set up. Cheap, and safe to call on a page load. */
export async function ibmHealth(ctx) {
  try { return await ctx.api.get('/api/v4/ibm/health'); }
  catch (e) { return { ready: false, reachable: false, why: e.message }; }
}

export const ibmBackends = (ctx, simulators = false) => ctx.api.get(`/api/v4/ibm/backends${simulators ? '?simulators=1' : ''}`).then((r) => r.backends);
export const ibmCompile = (ctx, body) => ctx.api.post('/api/v4/ibm/compile', body);
export const ibmSubmit = (ctx, body) => ctx.api.post('/api/v4/ibm/jobs', body);
export const ibmStatus = (ctx, id) => ctx.api.get(`/api/v4/ibm/jobs/${encodeURIComponent(id)}`);
export const ibmResults = (ctx, id) => ctx.api.get(`/api/v4/ibm/jobs/${encodeURIComponent(id)}/results`);
export const ibmJobs = (ctx) => ctx.api.get('/api/v4/ibm/jobs').then((r) => r.jobs);
export const ibmCancel = (ctx, id) => ctx.api.post(`/api/v4/ibm/jobs/${encodeURIComponent(id)}/cancel`, {});

/** Watch a job from a page: calls onUpdate as the state changes, resolves with the counts. */
export async function ibmWatch(ctx, id, { onUpdate, everyMs = 5000, stop = () => false } = {}) {
  let last = null;
  for (;;) {
    if (stop()) return null;
    const s = await ibmStatus(ctx, id);
    if (s.state !== last && onUpdate) onUpdate(s);
    last = s.state;
    if (s.done) {
      if (s.failed) throw new Error(`The job ended as "${s.state}".`);
      return ibmResults(ctx, id);
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/** Ensure a circuit has at least one measure gate before sending to IBM Sampler v2. */
function ensureMeasured(circuit) {
  if (!circuit || !Array.isArray(circuit.ops)) return { circuit, autoMeasured: false };
  if (circuit.ops.some((o) => o.gate === 'measure')) return { circuit, autoMeasured: false };
  const n = Math.max(1, circuit.qubits || 1);
  const copy = {
    ...circuit,
    clbits: Math.max(circuit.clbits || 0, n),
    ops: [...circuit.ops, ...Array.from({ length: n }, (_, q) => ({ gate: 'measure', qubits: [q], clbits: [q] }))],
  };
  return { circuit: copy, autoMeasured: true };
}

/**
 * The dialog that sends a circuit to real hardware. Nothing is sent until the user presses the
 * button in it, and it shows the compiled circuit before they do.
 * @param ctx the page context
 * @param circuit the circuit to run, in this project's own form
 * @param opts { shots, params, name, onCounts(counts, info), onJob(job) }
 */
export async function runOnIbmDialog(ctx, circuit, opts = {}) {
  const health = await ibmHealth(ctx);
  if (!health.ready) {
    modal({
      title: 'Run on IBM hardware',
      body: h('div', alertBox('warn', 'No IBM Quantum token is saved on this computer yet.'),
        h('div', { class: 'small muted', style: 'margin-top:10px' }, 'Open Settings → IBM Quantum to paste your IBM Cloud API Token and Instance CRN. Once saved, Circuit Composer and Flow Canvas can submit directly to IBM hardware.')),
      actions: [{ label: 'Cancel' }, { label: 'Open Settings', kind: 'primary', onClick: (close) => { close(); ctx.nav('settings'); } }],
    });
    return null;
  }

  const prepared = ensureMeasured(circuit);
  const runCircuit = prepared.circuit;

  const shots = h('input', { class: 'input', type: 'number', min: 1, max: 100000, value: opts.shots || 1024 });
  const backend = select([['', 'the least busy machine']], '');
  const report = h('div', { class: 'small muted' }, prepared.autoMeasured
    ? 'No measure gates were on this circuit, so measurements on all qubits will be appended automatically. Pick a machine and click “Compile only” or “Send to IBM”.'
    : 'Pick a machine, then “Compile only” to inspect OpenQASM 3 or click “Send to IBM”.');
  const out = h('div');
  let compiled = null, watching = false, closed = false;

  ibmBackends(ctx).then((list) => {
    const usable = list.filter((b) => (b.qubits || 0) >= (runCircuit.qubits || 1));
    mount(backend, h('option', { value: '' }, `the least busy machine (${usable.length} big enough)`),
      ...usable.map((b) => h('option', { value: b.name }, `${b.name} — ${b.qubits} qubits, ${b.status}, queue ${b.queue ?? '?'}`)));
    if (health.defaultBackend && usable.some((b) => b.name === health.defaultBackend)) backend.value = health.defaultBackend;
  }).catch((e) => mount(report, alertBox('err', e.message)));

  async function compile() {
    mount(report, h('div', { class: 'row gap4' }, spinner(), 'Compiling for the machine…'));
    try {
      compiled = await ibmCompile(ctx, { circuit: runCircuit, backend: backend.value || undefined, params: opts.params });
      mount(report,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, tag(compiled.backend, 'blue'), tag(`${compiled.qubits} qubits`, ''), tag(`${compiled.gates} gates`, ''), tag(`${compiled.twoQubitGates} two-qubit`, ''), tag(`depth ${compiled.depth}`, '')),
        h('div', { class: 'small muted', style: 'margin-top:6px' }, `Native gates: ${compiled.basis.join(', ')}.`),
        prepared.autoMeasured ? h('div', { class: 'small muted', style: 'margin-top:4px' }, 'Note: Measure gates were automatically added to all qubits for IBM Sampler v2.') : null,
        compiled.notes.map((n) => h('div', { class: 'small', style: 'margin-top:4px' }, n)),
        h('details', { style: 'margin-top:8px' }, h('summary', { class: 'small' }, 'The OpenQASM 3 that would be sent'), h('pre', { class: 'mono small', style: 'max-height:220px;overflow:auto' }, compiled.qasm)));
    } catch (e) { compiled = null; mount(report, alertBox('err', e.message)); }
  }

  async function send(close) {
    const n = Math.max(1, Math.min(100000, +shots.value | 0));
    if (!compiled) await compile();
    if (!compiled) return;
    mount(out, h('div', { class: 'row gap4' }, spinner(), 'Sending the job to IBM…'));
    let job;
    try {
      job = await ibmSubmit(ctx, { circuit: runCircuit, backend: compiled.backend, shots: n, params: opts.params, idempotencyKey: `${opts.name || 'circuit'}-${compiled.backend}-${n}-${Date.now()}` });
    } catch (e) { mount(out, alertBox('err', e.message)); return; }
    if (opts.onJob) opts.onJob(job);
    mount(out, h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, tag(`job ${job.id}`, 'blue'), tag(job.state, 'orange'), h('span', { class: 'small muted' }, 'Queued at IBM. You can close this dialog; the job keeps running and the Jobs page lists it.')));
    watching = true;
    try {
      const counts = await ibmWatch(ctx, job.id, { stop: () => closed, onUpdate: (s) => mount(out, h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, tag(`job ${job.id}`, 'blue'), tag(s.state, s.done ? 'green' : 'orange'), s.queuePosition ? h('span', { class: 'small muted' }, `position ${s.queuePosition} in the queue`) : null)) });
      if (!counts) return;
      const rows = Object.entries(counts.counts || {}).sort((a, b) => b[1] - a[1]).slice(0, 12);
      mount(out,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' },
          tag(`job ${job.id}`, 'blue'), tag(compiled.backend, 'blue'), tag('Completed', 'green'),
          h('span', { class: 'small muted' }, `${fmtInt(counts.shots)} shots back`)),
        rows.length ? h('div', { class: 'row', style: 'align-items:flex-start;gap:14px;flex-wrap:wrap' },
          h('div', { style: 'overflow:auto;max-width:100%' }, charts.countsChart(counts.counts, { height: 170 })),
          table([
            { label: 'Outcome', mono: true, render: (x) => x[0] },
            { label: 'Counts', num: true, render: (x) => fmtInt(x[1]) },
            { label: 'Share', num: true, render: (x) => `${(100 * x[1] / counts.shots).toFixed(1)}%` },
          ], rows, { compact: true })) : null);
      if (opts.onCounts) opts.onCounts(counts.counts, { backend: compiled.backend, shots: counts.shots, jobId: job.id, exact: false });
      toast(`IBM job ${job.id} finished`, 'ok', 4000);
      if (close) close();
    } catch (e) { mount(out, alertBox('err', e.message)); }
    finally { watching = false; }
  }

  const m = modal({
    title: 'Run on IBM hardware',
    wide: true,
    body: h('div',
      h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'This sends the circuit to your own IBM Quantum account using the API token saved in Settings. IBM charges that account for hardware time, and the result is a real measurement.'),
      h('div', { class: 'grid c2' }, field('Shots', shots, 'How many times IBM measures the circuit'), field('Machine', backend, 'The queue length is from IBM, a moment ago')),
      h('div', { style: 'margin-top:10px' }, report),
      h('div', { style: 'margin-top:10px' }, out)),
    actions: [
      { label: 'Settings', onClick: (close) => { close(); ctx.nav('settings'); } },
      { label: 'Compile only', onClick: () => compile() },
      { label: 'Close' },
      { label: 'Send to IBM', kind: 'primary', onClick: () => { send(null); return false; } },
    ],
    onClose: () => { closed = true; if (watching) toast('The job is still running at IBM; the Jobs page has it', 'ok', 4000); },
  });
  return m;
}

/** A small button a page can put beside its own Run button. */
export function ibmRunButton(ctx, getCircuit, opts = {}) {
  return btn('Run on IBM', { icon: 'cloud', title: 'Compile for one of your IBM machines and send it there', onClick: async () => runOnIbmDialog(ctx, getCircuit(), opts) });
}
