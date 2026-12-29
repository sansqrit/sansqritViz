/**
 * Notebooks: cells in Markdown, OpenQASM, the Sansqrit DSL and Python.
 *
 *   OpenQASM cells  → parsed by the shared core, simulated in the browser worker (exact state vector).
 *   DSL cells       → run by the built-in JavaScript interpreter on the local server (/api/run).
 *   Python cells    → run in the Python kernel (the Sansqrit SDK), output streamed back.
 *
 * A first line such as %python, %qasm, %dsl or %md overrides the cell language (like Databricks magics).
 * File format: { format: "sansqrit.notebook/1", title, defaultLanguage, settings:{shots,seed}, cells:[{id,type,language,source,outputs,executionCount}] }
 */
import { h, icon, btn, tag, select, tabs, table, menu, toast, mount, empty, alertBox, maturity, spinner, css, uid, markdown, fmtMs, fmtInt, timeAgo, promptDialog, debounce, download } from '../ui.js';
import * as charts from '../charts.js';
import { createEditor } from '../editor.js';
import { circuitPreview, CANVAS_CSS } from '../circuit_canvas.js';
import { displayView, resultView } from '../py_output.js';
import { fromIpynb, toIpynb } from '/core/ipynb.js';

const LANGS = [['qasm', 'OpenQASM'], ['python', 'Python'], ['dsl', 'Sansqrit DSL'], ['markdown', 'Markdown']];
const LANG_LABEL = Object.fromEntries(LANGS);
const MAGIC = { '%python': 'python', '%py': 'python', '%qasm': 'qasm', '%ibm': 'ibm', '%dsl': 'dsl', '%sq': 'dsl', '%md': 'markdown', '%markdown': 'markdown' };

/** Parse interactive widget directives: `# @param theta 0 6.28 1.57` or `// @param ...` */
function parseWidgetParams(src) {
  const out = [];
  const re = /^(?:#|\/\/)\s*@param\s+([A-Za-z_]\w*)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)\s+(-?\d*\.?\d+)/gm;
  let m;
  while ((m = re.exec(String(src || '')))) {
    const min = Number(m[2]), max = Number(m[3]), val = Number(m[4]);
    if (Number.isFinite(min) && Number.isFinite(max) && max > min) out.push({ name: m[1], min, max, value: Number.isFinite(val) ? val : min });
  }
  return out;
}
function applyWidgetValues(src, vals) {
  let out = String(src || '');
  for (const [k, v] of Object.entries(vals || {})) out = out.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g'), String(v));
  return out;
}

css('canvas', CANVAS_CSS);
css('notebook', `
.nb-wrap{max-width:1080px;margin:0 auto;padding:8px 0 120px}
.nb-cell{position:relative;border:1px solid var(--border);border-radius:8px;background:var(--bg);margin:0 0 4px}
.nb-cell.focus{border-color:var(--primary);box-shadow:0 0 0 1px var(--primary)}
.nb-cell.md{border-color:transparent}
.nb-cell.md:hover,.nb-cell.md.focus{border-color:var(--border)}
.nb-cell.md.focus{border-color:var(--primary)}
.nb-top{display:flex;align-items:center;gap:6px;padding:4px 6px 0 6px;min-height:30px}
.nb-top .lang{font-size:11px;color:var(--text2);margin-left:auto}
.nb-tools{display:flex;gap:2px;opacity:0;transition:opacity .1s}
.nb-cell:hover .nb-tools,.nb-cell.focus .nb-tools{opacity:1}
.nb-count{font:11px var(--mono);color:var(--text3);min-width:34px}
.nb-src{padding:2px 8px 8px 8px}
.nb-src .editor{border:0;background:transparent}
.nb-md{padding:4px 18px 8px;cursor:text;min-height:28px}
.nb-out{border-top:1px solid var(--border);padding:8px 14px 10px;background:var(--bg2);border-radius:0 0 8px 8px;overflow:auto}
.nb-out pre{margin:0;font:12px/1.5 var(--mono);white-space:pre-wrap;word-break:break-word}
.nb-out pre.err{color:var(--danger)}
.nb-meta{font-size:11px;color:var(--text3);display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
.nb-add{height:14px;position:relative;display:flex;justify-content:center;align-items:center;gap:6px;opacity:0;transition:opacity .1s}
.nb-add:hover,.nb-add:focus-within{opacity:1}
.nb-add::before{content:"";position:absolute;left:0;right:0;top:50%;border-top:1px solid var(--primary)}
.nb-add button{position:relative;height:20px;padding:0 8px;font-size:11px;border:1px solid var(--primary);color:var(--primary);background:var(--bg);border-radius:10px;cursor:pointer}
.nb-add button:hover{background:var(--primary);color:#fff}
`);

function effectiveLanguage(cell) {
  if (cell.type === 'markdown') return { lang: 'markdown', source: cell.source };
  const m = /^\s*(%\w+)[ \t]*\r?\n?/.exec(cell.source);
  if (m && MAGIC[m[1]]) return { lang: MAGIC[m[1]], source: cell.source.slice(m[0].length) };
  return { lang: cell.language || 'qasm', source: cell.source };
}

export default {
  async mount(el, ctx, params) {
    if (!params.path) return listNotebooks(el, ctx);
    const path = params.path;
    const isIpynb = /\.ipynb$/i.test(path);
    const plain = /\.(sq|py|qasm)$/i.test(path) ? (/\.py$/i.test(path) ? 'python' : /\.qasm$/i.test(path) ? 'qasm' : 'dsl') : null;
    let nb, mtime = null, disposed = false, focusId = null, running = null, execCount = 0;
    const abort = { ctl: null };
    try {
      const f = await ctx.ws.read(path); mtime = f.mtime;
      if (plain) nb = { format: 'sansqrit.notebook/1', title: path.split('/').pop(), defaultLanguage: plain, cells: [{ id: uid('c'), type: 'code', language: plain, source: f.content }] };
      else if (isIpynb) nb = fromIpynb(f.content, path.split('/').pop());
      else { nb = JSON.parse(f.content); if (!nb || !Array.isArray(nb.cells)) throw new Error('This file is not a Sansqrit notebook.'); }
    } catch (e) { el.appendChild(h('div', { class: 'page-scroll' }, empty('warn', 'Could not open the notebook', e.message, btn('Back to notebooks', { onClick: () => ctx.nav('notebook') })))); return; }
    nb.settings = { shots: 1024, seed: 1, ...(nb.settings || {}) };
    nb.defaultLanguage = nb.defaultLanguage || 'qasm';
    for (const c of nb.cells) { c.id = c.id || uid('c'); c.type = c.type || 'code'; c.source = c.source || ''; execCount = Math.max(execCount, c.executionCount || 0); }
    ctx.recents.touch(path, plain ? (plain === 'python' ? 'python' : plain) : 'notebook');
    ctx.setTitle(nb.title || path.split('/').pop());

    const views = new Map(); // cell id → { root, editor, out, renderOut, ... }
    const dirty = () => { ctx.setDirty(true); saveState.textContent = 'Unsaved changes'; };
    const titleInput = h('input', { class: 'input', style: 'width:220px;max-width:100%;font-weight:600', value: nb.title || '', 'aria-label': 'Notebook title', disabled: !!plain, onchange: () => { nb.title = titleInput.value.trim(); dirty(); } });
    const saveState = h('span', { class: 'small muted' }, 'Saved');
    const shots = h('input', { class: 'input', type: 'number', min: 1, max: 1000000, value: nb.settings.shots, style: 'width:84px', 'aria-label': 'Shots', 'data-tip': 'Shots used by OpenQASM cells', onchange: () => { nb.settings.shots = Math.max(1, Math.min(1e6, +shots.value | 0)); dirty(); } });
    const seed = h('input', { class: 'input', type: 'number', min: 0, value: nb.settings.seed, style: 'width:64px', 'aria-label': 'Seed', 'data-tip': 'Random seed used by OpenQASM cells', onchange: () => { nb.settings.seed = Math.max(0, +seed.value | 0); dirty(); } });
    const staleIds = new Set();
    const runStaleBtn = btn('Run stale (0)', { icon: 'play', kind: 'ghost', onClick: () => runStale() });
    runStaleBtn.style.display = 'none';
    function updateStaleBtn() {
      runStaleBtn.textContent = `Run stale (${staleIds.size})`;
      runStaleBtn.style.display = staleIds.size ? '' : 'none';
    }
    function markDownstreamStale(c) {
      const idx = nb.cells.indexOf(c);
      if (idx < 0) return;
      for (let j = idx + 1; j < nb.cells.length; j++) {
        const d = nb.cells[j];
        if (d.type === 'code' && d.outputs) {
          staleIds.add(d.id);
          const dv = views.get(d.id);
          if (dv?.staleTag) dv.staleTag.style.display = '';
        }
      }
      updateStaleBtn();
    }
    async function runStale() {
      for (const c of [...nb.cells]) {
        if (disposed) return;
        if (staleIds.has(c.id)) { const ok = await runCell(c); if (!ok) return; }
      }
    }
    const runAllBtn = btn('Run all', { icon: 'play-all', onClick: () => runAll() });
    const stopBtn = btn('Stop', { icon: 'stop', kind: 'danger', onClick: () => stop() });
    stopBtn.style.display = 'none';
    const wrap = h('div', { class: 'nb-wrap' });
    el.append(h('div', { class: 'page-head', style: 'flex-wrap:wrap;gap:8px' },
      h('div', { class: 'col', style: 'gap:2px;min-width:0;flex:1 1 240px' }, h('div', { class: 'crumbs', style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, h('a', { href: '#/notebook' }, 'Notebooks'), ...path.split('/').slice(0, -1).flatMap(p => [' / ', p]), ' / ', path.split('/').pop()), h('div', { class: 'row gap4' }, titleInput, saveState, isIpynb && tag('Jupyter .ipynb', 'blue'))),
      h('div', { class: 'toolbar', style: 'margin-left:auto' },
        !plain && h('span', { class: 'row gap4 small muted' }, 'Default', select(LANGS.slice(0, 3), nb.defaultLanguage, (v) => { nb.defaultLanguage = v; dirty(); })),
        h('span', { class: 'row gap4 small muted' }, 'Shots', shots, 'Seed', seed), h('span', { class: 'vsep' }),
        runStaleBtn, runAllBtn, stopBtn, btn('', { icon: 'more', kind: 'ghost', title: 'More actions', onClick: (e) => moreMenu(e.currentTarget) }), btn('Save', { icon: 'save', kind: 'primary', title: 'Save (Ctrl+S)', onClick: () => save() }))),
      h('div', { class: 'page-scroll', style: 'padding-top:10px' }, wrap));

    // ── cells ────────────────────────────────────────────────────────────────
    function adder(index) {
      if (plain) return h('div', { style: 'height:6px' });
      return h('div', { class: 'nb-add' }, h('button', { type: 'button', onclick: () => addCell(index, 'code') }, '+ Code'), h('button', { type: 'button', onclick: () => addCell(index, 'markdown') }, '+ Text'));
    }
    function renderAll() {
      views.clear();
      const kids = [adder(0)];
      nb.cells.forEach((c, i) => { kids.push(buildCell(c), adder(i + 1)); });
      if (!nb.cells.length) kids.push(empty('notebook', 'This notebook has no cells', 'Add a code cell or a text cell to start.', h('div', { class: 'row gap4' }, btn('Code cell', { kind: 'primary', icon: 'plus', onClick: () => addCell(0, 'code') }), btn('Text cell', { icon: 'plus', onClick: () => addCell(0, 'markdown') }))));
      mount(wrap, kids);
    }
    function addCell(index, type, language) {
      const c = { id: uid('c'), type, language: type === 'code' ? (language || nb.defaultLanguage) : undefined, source: '' };
      nb.cells.splice(index, 0, c); dirty(); focusId = c.id; renderAll();
      const v = views.get(c.id); if (v) { if (type === 'markdown') v.edit(); else v.editor.focus(); v.root.scrollIntoView({ block: 'nearest' }); }
    }
    function moveCell(c, d) { const i = nb.cells.indexOf(c), j = i + d; if (j < 0 || j >= nb.cells.length) return; nb.cells.splice(i, 1); nb.cells.splice(j, 0, c); dirty(); renderAll(); }
    function deleteCell(c) { const i = nb.cells.indexOf(c); nb.cells.splice(i, 1); dirty(); renderAll(); toast('Cell deleted', '', 2200); }
    function setFocus(id) { if (focusId === id) return; const old = views.get(focusId); if (old) old.root.classList.remove('focus'); focusId = id; const v = views.get(id); if (v) v.root.classList.add('focus'); }

    function buildCell(c) {
      const isMd = c.type === 'markdown';
      const root = h('div', { class: ['nb-cell', isMd && 'md', focusId === c.id && 'focus'], onmousedown: () => setFocus(c.id) });
      const out = h('div');
      const count = h('span', { class: 'nb-count' }, c.executionCount ? `[${c.executionCount}]` : '[ ]');
      const runB = btn('', { icon: 'play', kind: 'ghost', sm: true, title: 'Run cell (Ctrl+Enter). Shift+Enter runs and moves on.', onClick: () => runCell(c) });
      const langSel = isMd ? null : select(LANGS.slice(0, 3), c.language || nb.defaultLanguage, (v) => { c.language = v; view.editor.setLanguage(v); dirty(); }, 'sm');
      if (langSel) { langSel.style.height = '24px'; langSel.style.fontSize = '12px'; langSel.setAttribute('aria-label', 'Cell language'); }
      const tools = h('div', { class: 'nb-tools' },
        !plain && btn('', { icon: 'chev-up', kind: 'ghost', sm: true, title: 'Move up', onClick: () => moveCell(c, -1) }),
        !plain && btn('', { icon: 'chev-down', kind: 'ghost', sm: true, title: 'Move down', onClick: () => moveCell(c, 1) }),
        !isMd && btn('', { icon: 'x', kind: 'ghost', sm: true, title: 'Clear output', onClick: () => { delete c.outputs; view.renderOut(); dirty(); } }),
        !plain && btn('', { icon: 'trash', kind: 'ghost', sm: true, title: 'Delete cell', onClick: () => deleteCell(c) }));
      const view = { root, out, count, runB };
      if (isMd) {
        const shown = h('div', { class: 'nb-md prose', ondblclick: () => view.edit(), tabindex: 0, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); view.edit(); } } });
        const editor = createEditor({ value: c.source, language: 'markdown', minLines: 3, maxLines: 30, onChange: (t) => { c.source = t; dirty(); }, onRun: ({ advance }) => { view.show(); if (advance) focusNext(c); }, placeholder: 'Write Markdown. Shift+Enter to render.' });
        const srcBox = h('div', { class: 'nb-src', style: 'display:none' }, editor.el);
        view.editor = editor;
        view.show = () => { srcBox.style.display = 'none'; shown.style.display = ''; mount(shown, c.source.trim() ? markdown(c.source) : h('span', { class: 'muted' }, 'Empty text cell. Double-click to edit.')); };
        view.edit = () => { shown.style.display = 'none'; srcBox.style.display = ''; editor.refresh(); editor.focus(); };
        view.renderOut = () => {};
        root.append(h('div', { class: 'nb-top', style: 'position:absolute;right:4px;top:0;z-index:1' }, tools), shown, srcBox);
        view.show();
      } else {
        const staleTag = tag('Stale', 'orange');
        staleTag.style.display = staleIds.has(c.id) ? '' : 'none';
        view.staleTag = staleTag;
        const widgetBar = h('div', { class: 'row gap8', style: 'padding:4px 10px;border-top:1px dashed var(--border);flex-wrap:wrap;display:none' });
        c._widgetVals = c._widgetVals || {};
        const renderWidgets = () => {
          const defs = parseWidgetParams(c.source);
          if (!defs.length) { widgetBar.style.display = 'none'; return; }
          widgetBar.style.display = '';
          mount(widgetBar, h('span', { class: 'small muted', style: 'font-weight:600' }, 'Widgets:'), ...defs.map((d) => {
            if (!(d.name in c._widgetVals)) c._widgetVals[d.name] = d.value;
            const valLbl = h('span', { class: 'mono small' }, `${d.name}=${Number(c._widgetVals[d.name]).toFixed(3)}`);
            const sl = h('input', { type: 'range', min: d.min, max: d.max, step: (d.max - d.min) / 100, value: c._widgetVals[d.name], style: 'width:120px', oninput: () => {
              c._widgetVals[d.name] = Number(sl.value);
              valLbl.textContent = `${d.name}=${Number(sl.value).toFixed(3)}`;
            }, onchange: () => runCell(c) });
            return h('span', { class: 'row gap4' }, valLbl, sl);
          }));
        };
        const editor = createEditor({ value: c.source, language: c.language || nb.defaultLanguage, minLines: 2, maxLines: 40, onChange: (t) => { c.source = t; dirty(); markDownstreamStale(c); renderWidgets(); const eff = effectiveLanguage(c).lang; if (eff !== (c.language || nb.defaultLanguage)) editor.setLanguage(eff === 'ibm' ? 'qasm' : eff); }, onRun: ({ advance }) => { runCell(c); if (advance) focusNext(c, true); }, placeholder: 'Type code (or %ibm for IBM hardware, # @param theta 0 6.28 1.57 for sliders). Ctrl+Enter runs.' });
        view.editor = editor;
        view.renderOut = () => renderOutput(c, out);
        renderWidgets();
        root.append(h('div', { class: 'nb-top' }, runB, count, staleTag, h('span', { class: 'lang row gap4' }, langSel), tools), widgetBar, h('div', { class: 'nb-src' }, editor.el), out);
        view.renderOut();
      }
      views.set(c.id, view);
      return root;
    }
    function focusNext(c, createIfLast) {
      const i = nb.cells.indexOf(c);
      if (i === nb.cells.length - 1) { if (createIfLast && !plain) addCell(i + 1, 'code', c.language); return; }
      const n = nb.cells[i + 1]; setFocus(n.id); const v = views.get(n.id); if (v) { if (n.type === 'markdown') v.root.querySelector('.nb-md').focus(); else v.editor.focus(); }
    }

    // ── outputs ──────────────────────────────────────────────────────────────
    function renderOutput(c, host) {
      const o = c.outputs;
      if (!o) { host.className = ''; mount(host); return; }
      host.className = 'nb-out';
      const meta = h('div', { class: 'nb-meta' },
        o.status === 'running' ? h('span', { class: 'row gap4' }, spinner(), 'Running…') : o.status === 'error' ? h('span', { class: 'status-err' }, 'Failed') : o.status === 'cancelled' ? h('span', 'Stopped') : h('span', { class: 'status-ok' }, 'Finished'),
        o.durationMs !== undefined && h('span', fmtMs(o.durationMs)), o.backend && tag(o.backend), o.maturity && maturity(o.maturity),
        o.shots && h('span', `${fmtInt(o.shots)} shots · seed ${o.seed}`), o.at && h('span', timeAgo(o.at)));
      const kids = [meta];
      if (o.kind === 'circuit' && o.circuit) {
        let tab = o.measured ? 'hist' : 'diagram';
        const pane = h('div');
        const draw = () => {
          if (tab === 'diagram') mount(pane, circuitPreview(o.circuit));
          else if (tab === 'hist') mount(pane, o.measured ? h('div', { style: 'overflow:auto' }, charts.countsChart(o.counts, { height: 200 })) : alertBox('', 'No measurements in this circuit, so there are no counts. The Probabilities tab shows the exact distribution.'));
          else if (tab === 'prob') mount(pane, o.probabilities ? h('div', { style: 'overflow:auto' }, charts.probabilityChart(Float64Array.from(o.probabilities), o.circuit.qubits, { height: 200 })) : alertBox('', o.dynamic ? 'A circuit with mid-circuit measurement has no single probability vector.' : 'Probabilities are stored for circuits of up to 10 qubits.'));
          else mount(pane, table([{ label: 'Outcome', mono: true, render: (r) => r[0] }, { label: 'Counts', num: true, render: (r) => fmtInt(r[1]) }, { label: 'Share', num: true, render: (r) => (100 * r[1] / o.shots).toFixed(2) + '%' }], Object.entries(o.counts || {}).sort((a, b) => b[1] - a[1]).slice(0, 64), { compact: true, empty: 'No counts' }));
        };
        kids.push(h('div', { class: 'row', style: 'margin-bottom:6px' }, tabs([['hist', 'Histogram'], ['diagram', 'Circuit'], ['prob', 'Probabilities'], ['table', 'Table']], tab, (t) => { tab = t; draw(); }, true),
          h('span', { class: 'right' }, btn('Open in Composer', { icon: 'circuit', sm: true, kind: 'ghost', onClick: () => { ctx.store.set('handoff', { circuit: o.circuit, from: 'notebook', at: Date.now() }); ctx.nav('composer', { from: 'notebook' }); } }))), pane);
        draw();
      }
      for (const s of o.streams || []) kids.push(h('pre', { class: s.type === 'stderr' || s.type === 'error' ? 'err' : '' }, s.text));
      for (const d of o.displays || []) kids.push(displayView(d));
      if (o.result !== undefined && o.result !== null) kids.push(resultView(o.result));
      if (o.error) kids.push(h('pre', { class: 'err' }, o.error));
      if (o.hint) kids.push(h('div', { class: 'small muted', style: 'margin-top:6px' }, o.hint));
      mount(host, kids);
    }
    // ── execution ────────────────────────────────────────────────────────────
    function setRunning(c) { running = c; stopBtn.style.display = c ? '' : 'none'; runAllBtn.disabled = !!c; }
    async function runCell(c) {
      if (c.type === 'markdown') { const v = views.get(c.id); if (v) v.show(); return true; }
      if (running) { toast('A cell is already running. Stop it first or wait.', ''); return false; }
      const v = views.get(c.id);
      const { lang, source: rawSrc } = effectiveLanguage(c);
      const source = applyWidgetValues(rawSrc, c._widgetVals);
      staleIds.delete(c.id);
      if (v?.staleTag) v.staleTag.style.display = 'none';
      updateStaleBtn();
      if (lang === 'markdown') { c.outputs = { status: 'ok', streams: [], at: Date.now(), result: null }; mount(v.out, h('div', { class: 'nb-out prose' }, markdown(source))); return true; }
      if (!source.trim()) return true;
      if (lang === 'ibm') return runIbmMagic(source, c, v);
      const t0 = performance.now();
      c.outputs = { status: 'running', streams: [], lang };
      c.executionCount = ++execCount; v.count.textContent = '[*]'; setRunning(c); v.renderOut(); dirty();
      const finish = (patch) => { Object.assign(c.outputs, { durationMs: performance.now() - t0, at: Date.now() }, patch); if (c.outputs.status === 'running') c.outputs.status = 'ok'; v.count.textContent = `[${c.executionCount}]`; setRunning(null); markDownstreamStale(c); if (!disposed && views.get(c.id) === v) v.renderOut(); return c.outputs.status === 'ok'; };
      try {
        if (lang === 'qasm') return finish(await runQasm(source, c));
        if (lang === 'dsl') return finish(await runDsl(source));
        return finish(await runPython(source, c, v));
      } catch (e) {
        if (e.name === 'Cancelled' || e.name === 'AbortError') return finish({ status: 'cancelled' });
        return finish({ status: 'error', error: e.message });
      }
    }
    async function runIbmMagic(source, c, v) {
      const qasm = await ctx.core('qasm').catch(() => null);
      if (!qasm) { toast('OpenQASM module unavailable', 'err'); return false; }
      let circ;
      try { const p = qasm.fromQasm(source); circ = p.toJSON ? p.toJSON() : p; }
      catch (e) { c.outputs = { status: 'error', error: e.message, at: Date.now() }; v.renderOut(); return false; }
      const { runOnIbmDialog } = await import('../ibm_client.js');
      const started = new Date().toISOString();
      await runOnIbmDialog(ctx, circ, {
        shots: nb.settings.shots || 1024,
        name: `${nb.title || 'notebook'}-cell-${nb.cells.indexOf(c) + 1}`,
        onCounts: (counts, info) => {
          c.executionCount = ++execCount;
          v.count.textContent = `[${c.executionCount}]`;
          c.outputs = { kind: 'circuit', status: 'ok', circuit: circ, counts, measured: Object.keys(counts || {}).length > 0, shots: info.shots, seed: null, backend: `IBM ${info.backend} (job ${info.jobId})`, maturity: 'approximate', at: Date.now() };
          dirty();
          v.renderOut();
          ctx.recordRun({ name: `${nb.title || path.split('/').pop()} · %ibm cell`, kind: 'notebook', source: 'notebook', path, backend: `IBM ${info.backend}`, exact: false, status: 'succeeded', startedAt: started, shots: info.shots, qubits: circ.qubits, circuit: circ, result: { counts, jobId: info.jobId } });
        },
      });
      return true;
    }
    async function runQasm(source, c) {
      const qasm = await ctx.core('qasm').catch(() => null);
      if (!qasm) throw new Error('The OpenQASM module is not available in this build.');
      let circ;
      try { const p = qasm.fromQasm(source); circ = p.toJSON ? p.toJSON() : p; }
      catch (e) { const v = views.get(c.id); if (v && e.line) v.editor.setMarkers([{ line: e.line + (c.source.length - source.length ? 1 : 0), message: e.message }]); throw new Error(`${e.line ? `Line ${e.line}: ` : ''}${e.message}`); }
      const vw = views.get(c.id); if (vw) vw.editor.setMarkers([]);
      const { shots, seed } = nb.settings;
      const started = new Date().toISOString();
      const r = await ctx.compute('statevector', 'run', [circ, { shots, seed }]);
      const out = { kind: 'circuit', circuit: circ, counts: r.counts, measured: r.measured, dynamic: r.dynamic, shots, seed, backend: 'statevector', maturity: 'exact',
        probabilities: r.probabilities && circ.qubits <= 10 ? Array.from(r.probabilities, x => +x.toFixed(8)) : null };
      ctx.recordRun({ name: `${nb.title || path.split('/').pop()} · cell ${nb.cells.indexOf(c) + 1}`, kind: 'notebook', source: 'notebook', path, backend: 'statevector', exact: true, status: 'succeeded', startedAt: started, durationMs: r.elapsedMs, shots, seed, qubits: circ.qubits, circuit: circ, result: { counts: r.counts },
        passport: ctx.passport({ backend: 'statevector (JavaScript, exact)', exact: true, seed, shots, runtimeMs: r.elapsedMs, verdict: 'Exact state-vector simulation; counts sampled from the exact distribution.' }) });
      return out;
    }
    async function runDsl(source) {
      abort.ctl = new AbortController();
      const res = await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sansqrit-Token': ctx.session.token }, body: JSON.stringify({ code: source }), signal: abort.ctl.signal });
      const r = await res.json();
      const streams = (r.logs || []).filter(l => l.type === 'print' || l.type === 'measure').map(l => ({ type: 'stdout', text: l.text }));
      const merged = streams.length ? [{ type: 'stdout', text: streams.map(s => s.text).join('\n') }] : [];
      const illustrative = /\b(vqe|hartree_fock|dft)\s*\(/.test(source);
      const base = { streams: merged, backend: 'DSL interpreter (JavaScript)', maturity: illustrative ? 'illustrative' : 'simulated', hint: illustrative ? 'vqe(), hartree_fock() and dft() in the built-in DSL return reference table values, not a computed result. Use Experiments or a Python cell for a real calculation.' : undefined };
      if (!res.ok || r.success === false) return { ...base, status: 'error', error: r.error || `HTTP ${res.status}` };
      return base;
    }
    async function runPython(source, c, v) {
      await ctx.ensureKernel();
      abort.ctl = new AbortController();
      const o = c.outputs; o.backend = 'Python kernel (Sansqrit SDK)';
      const repaint = debounce(() => { if (views.get(c.id) === v) v.renderOut(); }, 60);
      const push = (type, text) => { if (!text) return; const last = o.streams[o.streams.length - 1]; if (last && last.type === type) last.text += text; else o.streams.push({ type, text }); if (o.streams.reduce((s, x) => s + x.text.length, 0) > 400000) { o.streams.push({ type: 'stderr', text: '\n[output truncated at 400,000 characters]' }); abort.ctl.abort(); } repaint(); };
      let patch = {};
      o.displays = [];
      await ctx.py.execStream({ code: source, cell_id: c.id }, (event, data) => {
        if (event === 'stream') push(data.name === 'stderr' ? 'stderr' : 'stdout', data.text || '');
        else if (event === 'display') { o.displays.push(data); repaint(); }
        else if (event === 'done') {
          const r = data.result || {};
          const err = data.ok === false ? data.error : r.error;
          if (err) { patch.status = 'error'; patch.error = err.traceback ? (Array.isArray(err.traceback) ? err.traceback.join('\n') : String(err.traceback)) : `${err.type || 'Error'}: ${err.message || ''}${err.hint ? `\nHint: ${err.hint}` : ''}`; }
          else if (r.result_repr && r.result_repr !== 'None' && !o.displays.length) patch.result = r.result_repr;
        }
      }, abort.ctl.signal);
      ctx.refreshKernel();
      return patch;
    }
    async function stop() {
      if (!running) return;
      const { lang } = effectiveLanguage(running);
      if (lang === 'qasm') ctx.cancelCompute();
      else if (lang === 'python') { try { await ctx.py.interrupt(); } catch { /* kernel may be gone */ } if (abort.ctl) abort.ctl.abort(); }
      else if (abort.ctl) abort.ctl.abort();
    }
    async function runAll() { for (const c of [...nb.cells]) { if (disposed) return; const ok = await runCell(c); if (!ok) { toast('Run all stopped at the first failing cell.', 'err'); return; } } }

    // ── save / menu ──────────────────────────────────────────────────────────
    async function save() {
      try {
        const sqnbObj = { format: 'sansqrit.notebook/1', title: nb.title, defaultLanguage: nb.defaultLanguage, settings: nb.settings, cells: nb.cells.map(c => ({ id: c.id, type: c.type, language: c.type === 'code' ? c.language : undefined, source: c.source, executionCount: c.executionCount, outputs: c.outputs && c.outputs.status !== 'running' ? c.outputs : undefined })) };
        const content = plain ? nb.cells.map(c => c.source).join('\n') : isIpynb ? JSON.stringify(toIpynb(sqnbObj), null, 2) : JSON.stringify(sqnbObj, null, 1);
        const r = await ctx.ws.write(path, content, { expectMtime: mtime || undefined });
        mtime = r.mtime; ctx.setDirty(false); saveState.textContent = 'Saved';
      } catch (e) {
        if (e.status === 409) toast('This file changed on disk since you opened it. Reload the page to see the new version, or use Save a copy.', 'err', 8000);
        else toast('Save failed: ' + e.message, 'err', 6000);
      }
    }
    function moreMenu(anchor) {
      menu(anchor, [
        { label: 'Clear all outputs', icon: 'x', onClick: () => { for (const c of nb.cells) delete c.outputs; dirty(); renderAll(); } },
        { label: 'Restart Python kernel', icon: 'refresh', onClick: () => ctx.kernelAction('restart') },
        '-',
        { label: 'Save a copy…', icon: 'copy', onClick: async () => { const n = await promptDialog('Save a copy', 'File name', (nb.title || 'Notebook') + ' copy', 'Save'); if (!n) return; const p = (path.includes('/') ? path.split('/').slice(0, -1).join('/') + '/' : '') + n.replace(/[\\/:*?"<>|]+/g, ' ').trim() + '.sqnb'; try { await ctx.ws.write(p, JSON.stringify({ ...nb, title: n }, null, 1), { create: true }); ctx.setDirty(false); ctx.openFile(p, 'notebook'); } catch (e) { toast(e.message, 'err'); } } },
        { label: 'Export as Jupyter (.ipynb)', icon: 'download', onClick: () => download((nb.title || 'notebook').replace(/[\\/:*?"<>|]+/g, '_') + '.ipynb', JSON.stringify(toIpynb(nb), null, 2), 'application/x-ipynb+json') },
        { label: 'Download notebook (.sqnb)', icon: 'download', onClick: () => download(path.split('/').pop(), plain ? nb.cells[0].source : JSON.stringify(nb, null, 1), 'application/json') },
        { label: 'Export as Markdown', icon: 'text', onClick: () => download((nb.title || 'notebook') + '.md', nb.cells.map(c => (c.type === 'markdown' ? c.source : '```' + (effectiveLanguage(c).lang) + '\n' + c.source + '\n```')).join('\n\n')) },
        { label: 'Version history', icon: 'history', onClick: () => ctx.nav('workspace', { path: path.split('/').slice(0, -1).join('/') }) },
      ], { alignRight: true, width: 230 });
    }
    function onKey(e) { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } }
    window.addEventListener('keydown', onKey);

    renderAll();
    ctx.setDirty(false);
    return () => { disposed = true; window.removeEventListener('keydown', onKey); if (running) stop(); };
  },
};

/** Landing view: every notebook in the workspace. */
async function listNotebooks(el, ctx) {
  const body = h('div', { class: 'page-scroll' });
  const ipynbIn = h('input', { type: 'file', accept: '.ipynb,.sqnb', style: 'display:none', onchange: async () => {
    const f = ipynbIn.files[0]; if (!f) return;
    try {
      const text = await f.text();
      const target = f.name.endsWith('.ipynb') ? f.name : f.name;
      if (/\.ipynb$/i.test(f.name)) fromIpynb(text, f.name); // validate before writing
      await ctx.ws.write(target, text);
      toast(`Imported ${target}`, 'ok');
      ctx.openFile(target, 'notebook');
    } catch (e) { toast(`Import failed: ${e.message}`, 'err', 6000); }
  } });
  el.append(h('div', { class: 'page-head' }, h('h1', 'Notebooks'), h('div', { class: 'toolbar', style: 'margin-left:auto' }, ipynbIn, btn('Import .ipynb', { icon: 'upload', onClick: () => ipynbIn.click() }), btn('New notebook', { icon: 'plus', kind: 'primary', onClick: () => ctx.createFile('notebook') }))), body);
  let all = [];
  try { all = (await ctx.ws.tree()).entries.filter(e => e.type === 'file' && ['notebook', 'dsl', 'python'].includes(e.kind)); }
  catch (e) { mount(body, empty('warn', 'Could not read the workspace', e.message)); return; }
  all.sort((a, b) => b.mtime - a.mtime);
  mount(body, h('div', { class: 'alert', style: 'margin-bottom:16px' }, icon('info'), h('div', { class: 'grow small' }, 'A notebook mixes Markdown with OpenQASM, Sansqrit DSL and Python cells. OpenQASM cells run in your browser; Python cells run in the Sansqrit SDK kernel on this machine.')),
    all.length ? h('div', { class: 'card' }, table([
      { label: 'Name', render: (e) => h('span', { class: 'row gap4' }, h('span', { style: 'color:var(--text2)' }, icon(ctx.KIND_ICON[e.kind] || 'notebook')), h('span', { style: 'font-weight:500' }, e.name)) },
      { label: 'Location', render: (e) => h('span', { class: 'muted' }, e.path.split('/').slice(0, -1).join(' / ') || 'Workspace') },
      { label: 'Type', render: (e) => h('span', { class: 'muted' }, e.kind === 'notebook' ? 'Notebook' : e.kind === 'python' ? 'Python file' : 'DSL program') },
      { label: 'Modified', render: (e) => h('span', { class: 'muted' }, timeAgo(e.mtime)) },
    ], all, { onRow: (e) => ctx.openFile(e.path, e.kind) })) : empty('notebook', 'No notebooks yet', 'Create one to combine notes, circuits and Python in a single page.', btn('New notebook', { kind: 'primary', icon: 'plus', onClick: () => ctx.createFile('notebook') })));
}
