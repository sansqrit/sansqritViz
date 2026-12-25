/**
 * Terminal — write a few lines against the sansqrit package and see what they give back.
 *
 * The lines go to a Python process of the Terminal's own (`?session=terminal`), so variables carry
 * from one run to the next, and stopping or restarting here leaves notebooks alone. Python lines run
 * as Python; Sansqrit (.sq) lines go through the package's own translator. Nothing on this page runs
 * until the Run button or Ctrl+Enter.
 *
 * What is being run is kept outside `mount`, so leaving the page and coming back shows the same run.
 */
import { h, btn, icon, tag, select, mount, toast, css, download } from '../ui.js';
import { displayView } from '../py_output.js';

const CSS = `
.tm-page { display:flex; flex-direction:column; height:100%; min-height:0; }
.tm-head { display:flex; align-items:center; gap:8px; padding:6px 12px; border-bottom:1px solid var(--border); background:var(--chrome); flex-wrap:wrap; }
.tm-main { display:flex; flex:1; min-height:0; }
.tm-screen { flex:1; min-width:0; background:var(--term-bg, #0d1117); color:var(--term-fg, #d7e1ea); font:12.5px/1.65 var(--mono); padding:14px 16px; overflow:auto; }
html[data-theme="light"] .tm-screen { background:#0f2233; color:#e8f1f8; }
.tm-line { white-space:pre-wrap; word-break:break-word; }
.tm-line.is-input { color:#8fd3ff; margin-top:8px; }
.tm-line.is-note { color:#9fb3c8; font-style:italic; }
.tm-line.is-warn { color:#e3b866; }
.tm-line.is-error { color:#ff9c9c; }
.tm-line.is-result { color:#b8f0c2; }
.tm-shown { background:var(--bg); color:var(--text); border-radius:6px; padding:8px; margin:6px 0; max-width:760px; font-family:var(--font, inherit); }
.tm-shown pre { margin:0; white-space:pre-wrap; }
.tm-prompt { color:#7ee787; }
.tm-side { width:300px; border-left:1px solid var(--border); background:var(--bg2); overflow:auto; padding:12px; }
.tm-side h3 { margin:14px 0 6px; font-size:13px; }
.tm-side h3:first-child { margin-top:0; }
.tm-entry { border-top:1px solid var(--border); background:var(--bg); padding:8px 12px; display:flex; gap:8px; align-items:flex-start; }
.tm-input { flex:1; font:12.5px/1.6 var(--mono); min-height:58px; resize:vertical; }
.tm-var { display:flex; gap:8px; font:11.5px/1.6 var(--mono); border-bottom:1px solid var(--border); }
.tm-var span:last-child { color:var(--text2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; }
.tm-chip { display:inline-flex; align-items:center; gap:6px; padding:3px 8px; border:1px solid var(--border2); border-radius:999px; font-size:11.5px; color:var(--text2); background:var(--bg); cursor:pointer; margin:0 6px 6px 0; }
.tm-chip:hover { border-color:var(--primary); color:var(--primary); }
@media (max-width:760px) { .tm-side { display:none; } }
`;

const LANGS = [['py', 'Python'], ['sq', 'Sansqrit (.sq)']];

/** Every example here is run by tests/terminal.js; change one only together with that test. */
export const SNIPPETS = [
  { label: 'A Bell pair', lang: 'py', code: 'from sansqrit import Circuit\n\nc = Circuit(2)\nc.H(0)\nc.CNOT(0, 1)\nprint(c.run(shots=1000, seed=7))' },
  { label: '60-qubit GHZ state', lang: 'py', code: 'from sansqrit import engine\n\ne = engine.ghz_state(60, seed=3)\nprint("amplitudes stored:", e.nnz)\nprint(e.measure_all(shots=1000))' },
  { label: 'Grover search', lang: 'py', code: 'from sansqrit import algorithms\n\nr = algorithms.grover_search(4, 11, shots=200, seed=1)\nprint("most seen:", max(r.counts, key=r.counts.get), "after", r.iterations, "iterations")' },
  { label: 'A matrix product', lang: 'py', code: 'from sansqrit import matrix_engine as me\n\na = me.SparseMatrix.from_dense([[1, 2], [3, 4]])\nb = me.SparseMatrix.from_dense([[0, 1], [1, 0]])\nprint(me.MatrixEngine().multiply(a, b).to_dense())' },
  { label: 'Sansqrit language', lang: 'sq', code: 'simulate(2) {\n    let q = quantum_register(2)\n    H(q[0])\n    CNOT(q[0], q[1])\n    print(measure_all(q, shots=512))\n}' },
];

const KEEP = 400, MAX_CHARS = 400000;
let lines = null, history = null;
let job = null;          // the run in progress, if any
let painter = null;      // redraws the open page, if it is open
let variables = [];

const errorText = (e) => {
  const tb = Array.isArray(e.traceback) ? e.traceback.join('\n') : e.traceback;
  let text = tb ? String(tb).replace(/\s+$/, '') : `${e.type || 'Error'}: ${e.message || ''}`;
  if (e.type === 'EOFError') text += '\nThe Terminal cannot ask you for input; put the value in the code.';
  if (e.hint) text += `\nHint: ${e.hint}`;
  return text;
};

export default {
  async mount(el, ctx) {
    css('terminal', CSS);
    lines = lines || ctx.store.get('terminal.log', [{ kind: 'note', text: 'Python starts on your first run. Variables stay until you restart it.' }]);
    history = history || ctx.store.get('terminal.history', []);
    let at = history.length, pending = false, status = null, disposed = false;
    let lang = ctx.store.get('terminal.lang', 'py');

    const screen = h('div', { class: 'tm-screen', role: 'log', 'aria-label': 'Terminal output' });
    const input = h('textarea', { class: 'input tm-input', spellcheck: 'false', 'aria-label': 'Code to run', placeholder: 'from sansqrit import Circuit', onkeydown: onKey });
    const langSel = select(LANGS, lang, (v) => setLang(v), 'sm');
    langSel.setAttribute('aria-label', 'Language');
    const state = h('span'), side = h('div', { class: 'tm-side' });
    const runBtn = btn('Run', { icon: 'play', kind: 'primary', sm: true, onClick: () => send() });
    const stopBtn = btn('Stop', { icon: 'stop', kind: 'danger', sm: true, title: 'Stops the run by restarting Python; variables are lost', onClick: () => stop() });

    function setLang(v) { lang = v; langSel.value = v; ctx.store.set('terminal.lang', v); input.placeholder = v === 'sq' ? 'simulate(2) { … }' : 'from sansqrit import Circuit'; }
    function save() {
      // Figures can be megabytes; what is kept across a reload says so instead of holding them.
      ctx.store.set('terminal.log', lines.slice(-KEEP).map((l) => (l.kind === 'display' && JSON.stringify(l.data).length > 20000 ? { kind: 'note', text: '(a figure or table shown here was not kept)' } : l)));
    }
    function add(entry) { lines.push(entry); if (lines.length > KEEP) lines.splice(0, lines.length - KEEP); save(); repaint(); }
    /** Output arrives in pieces; pieces of one kind are joined, and a runaway loop is cut off. */
    function append(run, kind, text) {
      if (!text || run.cut) return;
      run.chars += text.length;
      if (run.chars > MAX_CHARS) { run.cut = true; add({ kind: 'note', text: 'Output cut at 400,000 characters. The code is still running; press Stop to end it.' }); return; }
      const last = lines[lines.length - 1];
      if (last && last.kind === kind && last.run === run.id) { last.text += text; save(); repaint(); } else add({ kind, text, run: run.id });
    }

    function paint() {
      pending = false;
      if (disposed) return;
      const atEnd = screen.scrollHeight - screen.scrollTop - screen.clientHeight < 40;
      mount(screen, ...lines.map((l) => {
        if (l.kind === 'display') return h('div', { class: 'tm-shown' }, displayView(l.data));
        return h('div', { class: ['tm-line', `is-${l.kind}`] }, l.kind === 'input' ? h('span', { class: 'tm-prompt' }, l.lang === 'sq' ? 'sq> ' : '>>> ') : null, l.text.replace(/\n$/, ''));
      }), job ? h('div', { class: 'tm-line is-note' }, job.stopping ? 'Stopping…' : 'Running…') : null);
      if (atEnd || job) screen.scrollTop = screen.scrollHeight;
      runBtn.disabled = !!job;
      stopBtn.style.display = job ? '' : 'none';
      paintSide();
    }
    function repaint() { if (!pending) { pending = true; setTimeout(() => painter && painter(), 40); } }

    function paintSide() {
      const s = status || {}, hello = s.hello;
      const label = job ? ['running', 'blue'] : s.state === 'ready' || s.state === 'busy' ? ['Python ready', 'green'] : s.state === 'starting' ? ['Python starting…', 'blue'] : s.state === 'error' ? ['Python did not start', 'red'] : ['Python starts on first run', ''];
      mount(state, tag(...label));
      const noScipy = hello && (hello.degraded || []).some((d) => d.feature === 'scipy');
      mount(side,
        h('h3', 'Python'),
        h('div', { class: 'small muted', style: 'word-break:break-all' }, hello ? `Python ${hello.versions.python} · sansqrit ${hello.versions.sansqrit || 'not found'} · ` : '', s.python || ''),
        s.lastError && s.state === 'error' ? h('div', { class: 'small status-err', style: 'margin-top:4px' }, s.lastError.message) : null,
        noScipy ? h('div', { class: 'small', style: 'margin-top:6px' }, 'This Python has no SciPy, so QASM export, typed circuits and the function list will not work. ', h('a', { href: '#/compute?tab=python' }, 'Choose another interpreter'), '.') : null,
        h('div', { style: 'margin-top:8px' }, btn('Restart Python', { icon: 'refresh', sm: true, title: 'Clears all variables', disabled: !!job, onClick: restart })),
        h('h3', 'Variables'),
        variables.length ? h('div', variables.slice(0, 40).map((v) => h('div', { class: 'tm-var' }, h('span', v.name), h('span', { title: v.repr }, v.repr)))) : h('div', { class: 'small muted' }, 'None yet.'),
        h('h3', 'Lines to start from'),
        h('div', SNIPPETS.map((x) => h('button', { class: 'tm-chip', type: 'button', onclick: () => { setLang(x.lang); input.value = x.code; input.focus(); toast('Put in the editor; press Run', 'ok', 1800); } }, icon('code', 13), x.label))),
        h('h3', 'Keys'),
        h('div', { class: 'small muted' },
          h('div', h('span', { class: 'mono' }, 'Ctrl+Enter'), ' run'),
          h('div', h('span', { class: 'mono' }, '↑ ↓'), ' earlier lines'),
          h('div', h('span', { class: 'mono' }, 'Enter'), ' a new line')),
        h('h3', 'What this is'),
        h('div', { class: 'small muted' }, 'Real code, run on your computer with your own rights. Files it writes go to the app’s workspace folder. A run is stopped after 2 minutes.'));
    }

    async function refresh() {
      try { status = await ctx.py.terminal.status(); } catch (e) { status = { state: 'error', lastError: { message: e.message } }; }
      if (status.state === 'ready') { try { variables = await ctx.py.terminal.variables(); } catch { /* keep the last list */ } }
      else if (status.state === 'stopped') variables = [];
      else if (status.state === 'starting' && !disposed) setTimeout(refresh, 700);      // ask again once it is up
      if (painter) painter();
    }

    async function send() {
      const code = input.value.replace(/\s+$/, '');
      if (!code.trim()) return;
      if (job) { toast('A run is in progress. Stop it first or wait.'); return; }
      const run = job = { id: `${Date.now()}`, lang, chars: 0, printed: false, shown: false, done: false, stopping: false, cut: false };
      input.value = '';
      history.push(code); at = history.length; ctx.store.set('terminal.history', history.slice(-200));
      add({ kind: 'input', text: code, lang: run.lang });
      try {
        await ctx.py.terminal.execStream({ code, op: run.lang === 'sq' ? 'run_sq' : 'exec', cell_id: 'terminal' }, (event, data) => onEvent(run, event, data));
        if (!run.done) add({ kind: 'error', text: 'The connection to Python ended before it answered.' });
      } catch (e) {
        add({ kind: 'error', text: e.message });
      } finally {
        job = null;
        if (painter) painter();
        refresh();
      }
    }

    function onEvent(run, event, data) {
      if (event === 'stream') { run.printed = true; append(run, data.name === 'stderr' ? 'warn' : 'out', data.text || ''); return; }
      if (event === 'display') { run.shown = true; add({ kind: 'display', data }); return; }
      if (event !== 'done') return;
      run.done = true;
      if (data.ok === false) {
        const e = data.error || {};
        if (e.code === 'KERNEL_INTERRUPTED' || e.code === 'KERNEL_TIMEOUT') variables = [];
        if (e.code === 'KERNEL_INTERRUPTED') add({ kind: 'note', text: 'Stopped. Python was restarted, so variables from earlier lines are gone.' });
        else if (e.code === 'KERNEL_TIMEOUT') add({ kind: 'error', text: 'Stopped after 2 minutes. Python was restarted, so variables from earlier lines are gone.' });
        else add({ kind: 'error', text: errorText(e) });
        return;
      }
      const r = data.result || {};
      if (!run.printed) { append(run, 'out', r.stdout); append(run, 'warn', r.stderr); }
      if (r.error) add({ kind: 'error', text: errorText(r.error) });
      else if (r.result_repr && r.result_repr !== 'None' && !run.shown) add({ kind: 'result', text: r.result_repr });
      if (r.engine && r.engine.n_qubits) add({ kind: 'note', text: `Simulated ${r.engine.n_qubits} qubits.` });
      if (!r.error && !run.printed && !run.shown && !r.stdout && !r.result_repr) add({ kind: 'note', text: 'Done. Nothing was printed.' });
    }

    async function stop() {
      if (!job || job.stopping) return;
      job.stopping = true; repaint();
      try { await ctx.py.terminal.interrupt(); } catch (e) { toast(`Could not stop: ${e.message}`, 'err', 6000); job.stopping = false; }
    }
    async function restart() {
      try { await ctx.py.terminal.restart(); variables = []; add({ kind: 'note', text: 'Python restarted. Variables are cleared.' }); }
      catch (e) { toast(`Could not restart: ${e.message}`, 'err', 6000); }
      refresh();
    }

    function onKey(e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); return; }
      if (e.key === 'ArrowUp' && !input.value.includes('\n') && at > 0) { e.preventDefault(); at -= 1; input.value = history[at] || ''; }
      if (e.key === 'ArrowDown' && !input.value.includes('\n') && at < history.length) { e.preventDefault(); at += 1; input.value = history[at] || ''; }
    }

    el.classList.add('tm-page');
    el.append(
      h('div', { class: 'tm-head' }, icon('terminal'), h('strong', 'Terminal'), langSel, state,
        h('span', { style: 'margin-left:auto' }),
        stopBtn,
        btn('Save transcript', { icon: 'download', sm: true, onClick: () => download('terminal.txt', lines.map((l) => (l.kind === 'input' ? `${l.lang === 'sq' ? 'sq>' : '>>>'} ${l.text}` : l.kind === 'display' ? '(figure or table)' : l.text.replace(/\n$/, ''))).join('\n'), 'text/plain') }),
        btn('Clear', { icon: 'trash', sm: true, kind: 'ghost', title: 'Clears the screen; variables stay', onClick: () => { lines.length = 0; add({ kind: 'note', text: 'Screen cleared.' }); } })),
      h('div', { class: 'tm-main' },
        h('div', { style: 'flex:1;display:flex;flex-direction:column;min-width:0' },
          screen,
          h('div', { class: 'tm-entry' }, input,
            h('div', { style: 'display:flex;flex-direction:column;gap:6px' }, runBtn, h('span', { class: 'small muted' }, 'Ctrl+Enter')))),
        side));
    setLang(lang);
    painter = paint;
    paint();
    screen.scrollTop = screen.scrollHeight;
    refresh();
    input.focus();
    return () => { disposed = true; if (painter === paint) painter = null; };
  },
};
