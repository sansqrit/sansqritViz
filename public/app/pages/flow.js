/**
 * public/app/pages/flow.js — the Flow canvas.
 *
 * Blocks on a grid, joined by connections that turn at right angles. Every block here really runs:
 * the flow is sent to the server, which works through it in a thread of its own and streams back what
 * each block did, so the canvas can show rows, timings, charts and errors as they happen.
 */
import { h, icon, btn, clear, toast, menu, modal, confirmDialog, promptDialog, download, debounce, esc } from '../ui.js';
import * as charts from '../charts.js';
import { FlowDoc, emptyFlow, box, size } from '../flow/model.js';
import { Canvas, COLOURS } from '../flow/canvas.js';
import { Palette, nextBlocks } from '../flow/palette.js';
import { Settings, Results } from '../flow/panel.js';

const DRAFT = 'flow.draft';
const SHORTCUTS = [
  ['Run', 'Ctrl+Enter'], ['Preview (no writing)', 'Ctrl+Shift+Enter'], ['Stop', 'Esc while running'], ['Run up to the picked block', 'Ctrl+Alt+Enter'],
  ['Find a block', '/'], ['Pick / hand / lasso / connect', 'V · H · L · C'], ['Add the next block', 'Tab'],
  ['Undo · Redo', 'Ctrl+Z · Ctrl+Shift+Z'], ['Copy · Paste · Duplicate', 'Ctrl+C · Ctrl+V · Ctrl+D'], ['Pick everything', 'Ctrl+A'],
  ['Delete', 'Delete'], ['Nudge', 'Arrow keys'], ['Tidy up', 'Ctrl+Shift+L'], ['Fit on screen · 100%', 'Ctrl+0 · Ctrl+1'], ['Save', 'Ctrl+S'],
];

export default {
  async mount(el, ctx) {
    const state = { path: new URLSearchParams(location.hash.split('?')[1] || '').get('path') || '', running: null, states: {}, problems: [], log: [], follow: true };
    el.classList.add('fc-page');

    // ── the blocks this canvas can use ──────────────────────────────────────
    let cat;
    try { cat = await ctx.flow.catalog(); } catch (e) {
      el.appendChild(h('div', { class: 'empty' }, icon('warn', 32), h('div', {}, 'The flow engine did not answer'), h('p', { class: 'small muted' }, e.message)));
      return () => {};
    }
    const blocks = new Map(cat.blocks.map((b) => [b.id, b]));
    const doc = new FlowDoc(emptyFlow(), blocks);

    // ── frame ───────────────────────────────────────────────────────────────
    const head = h('div', { class: 'fc-head' });
    const main = h('div', { class: 'fc-main' });
    const stage = h('div', { class: 'fc-stage' });
    const side = h('aside', { class: 'fc-side' });
    const bottom = h('div', { class: 'fc-bottom' });
    const splitV = h('div', { class: 'fc-split-v', title: 'Drag to resize' });
    const splitH = h('div', { class: 'fc-split-h', title: 'Drag to resize' });
    main.append(stage, splitH, side);
    el.append(head, main, splitV, bottom);

    const results = new Results({
      onGo: (p) => { if (p.node) { doc.select(p.node); canvas.centreOn(p.node); } },
      onMore: async () => { const id = [...doc.selection][0]; if (!id) return; try { const r = await ctx.flow.peek(id, 'out', 500); if (r.value) results.show(nameOf(id), { out: r.value }, state.states[id]?.notes); } catch (e) { toast(e.message, 'err'); } },
    }).mount(bottom);

    const canvas = new Canvas(doc, {
      onPick: (id) => showResult(id),
      onOpen: (id) => peek(id),
      onRunTo: (id) => run({ until: id }),
      onAppend: (id, port, at) => appendMenu(id, port, at),
      onColour: (id) => colourMenu(id),
      onSay: (text, tone) => toast(text, tone === 'err' ? 'err' : 'warn'),
      onMenu: (id, e) => blockMenu(id, e),
      onBlank: (at) => palette.show(null, true) && void at,
      onNote: (id) => editNote(id),
      onTool: (t) => palette.setTool(t),
      onAdded: () => validate(),
    }).mount(stage);

    const palette = new Palette(blocks, {
      onTool: (t) => canvas.setTool(t),
      onAdd: (type) => {
        const r = canvas.svg.getBoundingClientRect(), at = canvas.at({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 3 });
        const s = size(blocks.get(type)), spot = doc.freeSpot(at.x - s.w / 2, at.y - s.h / 2, s);
        const id = doc.add(type, spot.x, spot.y);
        canvas.centreOn(id); validate();
      },
      onClose: () => canvas.el.focus(),
    }).mount(stage);

    const settings = new Settings(doc, {
      onRunTo: (id) => run({ until: id }),
      stateOf: (id) => state.states[id],
      columnsFor: (id, portId) => columnsFor(id, portId),
    }).mount(side);

    // ── what the canvas knows about the last run ────────────────────────────
    const nameOf = (id) => { const n = doc.node(id); return n ? (n.name || doc.def(n)?.name || n.type) : id; };
    const lastPorts = new Map();   // node id → { port: preview }
    function columnsFor(id, portId) {
      const link = doc.links.find((l) => l.to === id && l.in === portId) || doc.links.find((l) => l.to === id);
      if (!link) return [];
      const got = lastPorts.get(link.from)?.[link.out];
      return got?.kind === 'table' ? got.columns : [];
    }
    function showResult(id) { const ports = lastPorts.get(id); results.show(nameOf(id), ports || {}, state.states[id]?.notes); settings.draw(); }
    async function peek(id) {
      doc.select(id);
      if (lastPorts.has(id)) return showResult(id);
      return run({ until: id, preview: true });
    }

    const say = (text, tone = 'info') => { state.log.push({ at: new Date().toLocaleTimeString(), text, tone }); results.setLog(state.log); };

    // ── checking ────────────────────────────────────────────────────────────
    const validate = debounce(async () => {
      try {
        const r = await ctx.flow.validate(doc.toJSON());
        state.problems = r.problems;
        results.setProblems(r.problems);
        canvas.setStates(state.states, r.problems);
        count.textContent = summary();
      } catch (e) { toast(e.message, 'err'); }
    }, 250);

    const summary = () => {
      const errs = state.problems.filter((p) => p.level === 'error').length, warns = state.problems.length - errs;
      return `${doc.nodes.length} blocks · ${doc.links.length} connections${errs ? ` · ${errs} to fix` : ''}${warns ? ` · ${warns} to look at` : ''}`;
    };

    // ── running ─────────────────────────────────────────────────────────────
    async function run({ until, preview } = {}) {
      if (state.running) { toast('This flow is already running', 'warn'); return; }
      if (!doc.nodes.length) { toast('Add a block first', 'warn'); return; }
      state.states = {}; lastPorts.clear(); canvas.setStates({}, []);
      state.running = { until, preview, at: Date.now() };
      runBtn.disabled = true; stopBtn.hidden = false; progress.hidden = false;
      say(preview ? 'Preview started' : until ? `Run up to ${nameOf(until)}` : 'Run started', 'info');
      let done = 0;
      try {
        await ctx.flow.run({ flow: doc.toJSON(), until, preview, rows: 50 }, (e) => {
          if (e.event === 'node') {
            state.states[e.id] = { ...state.states[e.id], ...e };
            if (e.status === 'running' && state.follow) canvas.centreOn(e.id);
            if (['done', 'cached', 'failed', 'warned', 'off', 'skipped'].includes(e.status)) done++;
            if (e.error) say(`${nameOf(e.id)}: ${e.error}`, 'err');
            progress.textContent = `${done} of ${Object.keys(state.states).length}`;
            canvas.setStates(state.states, state.problems);
          } else if (e.event === 'result') {
            lastPorts.set(e.id, e.ports);
            for (const n of e.notes || []) say(`${nameOf(e.id)}: ${n}`, 'info');
            const picked = [...doc.selection][0];
            if (!picked || picked === e.id) showResult(e.id);
          } else if (e.event === 'log') say(`${nameOf(e.id)}: ${e.text}`, 'warn');
          else if (e.event === 'end') {
            state.states = Object.fromEntries(Object.entries(e.nodes).map(([k, v]) => [k, { ...state.states[k], ...v }]));
            state.problems = e.problems?.length ? e.problems : state.problems;
            results.setProblems(state.problems);
            canvas.setStates(state.states, state.problems);
            const failed = Object.entries(e.nodes).filter(([, v]) => v.status === 'failed');
            if (e.status === 'invalid') { results.tab = 'problems'; results.draw(); toast('Fix the marked blocks first', 'warn'); }
            else if (failed.length) toast(`${failed.length} block${failed.length > 1 ? 's' : ''} failed: ${failed[0][1].error}`, 'err');
            else toast(`${preview ? 'Preview' : 'Run'} finished in ${(e.ms / 1000).toFixed(1)} s`, 'ok');
            say(`${preview ? 'Preview' : 'Run'} ${e.status} in ${(e.ms / 1000).toFixed(1)} s`, e.status === 'done' ? 'ok' : 'warn');
          } else if (e.event === 'failed') { toast(e.error, 'err'); say(e.error, 'err'); }
        });
      } catch (e) { toast(e.message, 'err'); say(e.message, 'err'); } finally {
        state.running = null; runBtn.disabled = false; stopBtn.hidden = true; progress.hidden = true;
      }
    }
    async function stop() { try { await ctx.flow.stop(); say('Stopped', 'warn'); } catch (e) { toast(e.message, 'err'); } }

    // ── Run on IBM Quantum hardware from Flow Canvas ────────────────────────
    async function runOnIbm() {
      const { ibmHealth, runOnIbmDialog } = await import('../ibm_client.js');
      const health = await ibmHealth(ctx);
      if (!health.ready) {
        modal({
          title: 'Run on IBM hardware',
          body: h('div',
            h('p', {}, 'No IBM Quantum API token is saved on this computer yet.'),
            h('p', { class: 'small muted', style: 'margin-top:8px' }, 'Open Settings → IBM Quantum, paste your IBM Cloud API Token and Instance CRN, and click “Save and check”. Then return here to submit circuits directly to IBM hardware.')),
          actions: [
            { label: 'Cancel' },
            { label: 'Open Settings', kind: 'primary', onClick: (close) => { close(); ctx.nav('settings'); } },
          ],
        });
        return;
      }

      // Case 1: The flow already contains an IBM hardware block — run the full flow directly.
      const ibmNodes = doc.nodes.filter((n) => n.type === 'ibm_run' || n.type === 'ibm_quantum_step');
      if (ibmNodes.length) {
        say(`Running flow on IBM Quantum hardware (${ibmNodes.map((n) => nameOf(n.id)).join(', ')})`, 'info');
        return run({});
      }

      // Case 2: Find a circuit-producing block (picked node first, else last circuit output node).
      const outputsCircuit = (n) => (doc.def(n)?.out || []).some((p) => p.type === 'circuit');
      const picked = [...doc.selection].map((id) => doc.node(id)).find((n) => n && outputsCircuit(n));
      const targetNode = picked || [...doc.nodes].reverse().find(outputsCircuit);

      if (!targetNode) {
        modal({
          title: 'Run on IBM hardware',
          body: h('div',
            h('p', {}, 'This flow does not have a quantum circuit block yet.'),
            h('p', { class: 'small muted', style: 'margin-top:8px' }, 'Add a circuit block (such as New circuit, Circuit from text, or an Algorithm) or drop an “IBM Quantum hardware” block onto the canvas.')),
          actions: [
            { label: 'Close' },
            { label: 'Add IBM Hardware Block', kind: 'primary', onClick: (close) => {
              close();
              const r = canvas.svg.getBoundingClientRect();
              const at = canvas.at({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 3 });
              const def = blocks.get('ibm_quantum_step') || blocks.get('ibm_run');
              if (def) {
                const s = size(def), spot = doc.freeSpot(at.x - s.w / 2, at.y - s.h / 2, s);
                const id = doc.add(def.id, spot.x, spot.y);
                canvas.centreOn(id); validate();
              }
            } },
          ],
        });
        return;
      }

      // Extract the circuit JSON up to targetNode (use cached preview or run a quick local preview).
      const findCircuitPreview = (ports) => {
        if (!ports) return null;
        for (const v of Object.values(ports)) if (v?.kind === 'circuit' && v.circuit) return v.circuit;
        return null;
      };
      let circ = findCircuitPreview(lastPorts.get(targetNode.id));
      if (!circ) {
        say(`Preparing circuit from “${nameOf(targetNode.id)}” for IBM hardware…`, 'info');
        ibmBtn.disabled = true;
        try {
          await ctx.flow.run({ flow: doc.toJSON(), until: targetNode.id, preview: true, rows: 50 }, (e) => {
            if (e.event === 'result') lastPorts.set(e.id, e.ports);
          });
          circ = findCircuitPreview(lastPorts.get(targetNode.id));
        } catch (e) {
          toast(`Could not build circuit for IBM: ${e.message}`, 'err', 6000);
          say(`IBM prepare failed: ${e.message}`, 'err');
          return;
        } finally {
          ibmBtn.disabled = false;
        }
      }
      if (!circ) {
        toast(`Block “${nameOf(targetNode.id)}” did not output a valid circuit. Fix any flow errors first.`, 'err', 6000);
        return;
      }

      const started = new Date().toISOString();
      const shotsDefault = ctx.store.get('composer.run', { shots: 1024 }).shots;
      runOnIbmDialog(ctx, circ, {
        shots: shotsDefault,
        name: `${doc.flow.name || 'flow'}-${nameOf(targetNode.id)}`,
        onJob: (job) => {
          say(`Submitted IBM job ${job.id} on ${job.backend} (${job.state})`, 'info');
        },
        onCounts: (counts, info) => {
          const total = info.shots || Object.values(counts || {}).reduce((a, b) => a + b, 0) || 1;
          const rows = Object.entries(counts || {})
            .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
            .map(([bits, n]) => [bits, n, +(n / total).toFixed(6), info.backend, info.jobId]);
          const chartSvgEl = charts.countsChart(counts, { height: 220 });
          const chartSvg = chartSvgEl ? chartSvgEl.outerHTML : '';
          const ibmPorts = {
            counts: { kind: 'table', columns: ['bits', 'count', 'probability', 'backend', 'job_id'], rows, total: rows.length },
            ...(chartSvg ? { chart: { kind: 'chart', svg: chartSvg } } : {}),
            details: { kind: 'value', value: { jobId: info.jobId, backend: info.backend, shots: total, hardware: true, exact: false } },
          };
          lastPorts.set(targetNode.id, { ...(lastPorts.get(targetNode.id) || {}), ...ibmPorts });
          results.tab = 'data';
          results.show(`IBM Hardware (${info.backend} · job ${info.jobId})`, ibmPorts, [
            `Measured on real IBM Quantum hardware (${info.backend}, ${total} shots, job ${info.jobId}).`,
          ]);
          say(`IBM job ${info.jobId} completed on ${info.backend}: ${total} shots across ${rows.length} outcomes`, 'ok');
          ctx.recordRun({
            name: `${doc.flow.name || 'Flow'} · ${nameOf(targetNode.id)}`,
            kind: 'circuit', source: 'flow', path: state.path || null,
            backend: `IBM ${info.backend}`, exact: false, status: 'succeeded',
            startedAt: started, shots: total, qubits: circ.qubits, tags: ['hardware', 'ibm', 'flow'],
            circuit: circ, result: { counts, jobId: info.jobId },
          });
        },
      });
    }

    // ── files ───────────────────────────────────────────────────────────────
    async function open(path) {
      const r = await ctx.ws.read(path);
      let json;
      try { json = JSON.parse(r.content); }
      catch { throw new Error(path.endsWith('.sq') ? 'That .sq file is a text DSL program, not a JSON flow diagram.' : 'That file is not a flow'); }
      if (Array.isArray(json.blocks) && !Array.isArray(json.nodes)) {
        const conv = await ctx.flow.convert(json, path.split('/').pop());
        load(conv.flow, path.replace(/\.sanskrit$/, '.sq'));
        if (conv.notes.length) showNotes(conv.notes, path);
        toast('Opened a flow from the old canvas (will save as .sq JSON)', 'ok');
        return;
      }
      if (!Array.isArray(json.nodes)) throw new Error('That JSON file does not hold a flow diagram ("nodes" array missing).');
      load(json, path);
    }
    function load(flow, path) {
      doc.flow = { ...emptyFlow(), ...flow };
      doc.past.length = 0; doc.future.length = 0; doc.selection.clear(); doc.dirty = false;
      state.states = {}; lastPorts.clear(); state.log = []; results.setLog([]); results.show(null, {});
      state.path = path || '';
      title.value = doc.flow.name || 'Untitled flow';
      ctx.setDirty(false);
      if (path) { ctx.recents.touch(path, 'flow'); history.replaceState(null, '', `#/flow?path=${encodeURIComponent(path)}`); }
      else if (location.hash.startsWith('#/flow?')) { history.replaceState(null, '', '#/flow'); }
      doc.emit('change');
      canvas.fit();
      validate();
    }
    function showNotes(notes, path) {
      modal({
        title: `What changed when opening ${path.split('/').pop()}`, wide: true,
        body: h('div', {}, h('p', { class: 'small muted' }, 'The old canvas had blocks that this one does nothing for. Those are kept as “Old block”, with the reason, so nothing is quietly invented.'),
          ...notes.map((n) => h('div', { class: `alert ${n.level === 'warning' ? 'warn' : 'info'}` }, n.text))),
        actions: [{ label: 'Close', primary: true }],
      });
    }
    async function save(saveAs) {
      let path = state.path;
      if (!path || saveAs) {
        const suggested = path ? path.replace(/\.flow$/i, '.sq') : `${(doc.flow.name || 'flow').replace(/[^\w -]+/g, '') || 'flow'}.sq`;
        const name = await promptDialog('Save this diagram (.sq JSON)', 'File name', suggested);
        if (!name) return;
        path = /\.(sq|flow)$/i.test(name) ? name : `${name}.sq`;
      }
      await ctx.ws.write(path, JSON.stringify(doc.toJSON(), null, 2), { overwrite: true });
      state.path = path; doc.dirty = false; ctx.setDirty(false);
      ctx.recents.touch(path, 'flow');
      history.replaceState(null, '', `#/flow?path=${encodeURIComponent(path)}`);
      toast(`Saved to ${path}`, 'ok');
    }
    async function openDialog() {
      const tree = await ctx.ws.tree();
      const files = (tree.entries || []).filter((f) => f.type === 'file' && /\.(sq|flow|sanskrit)$/i.test(f.path));
      const body = h('div', { class: 'fc-open-list' });
      if (!files.length) body.appendChild(h('p', { class: 'small muted' }, 'There is no .sq diagram in your workspace yet. Build one and save it, or start from an example.'));
      const dlg = modal({ title: 'Open a diagram (.sq / .flow / .sanskrit)', body, actions: [{ label: 'Close' }] });
      for (const f of files) {
        const p = f.path;
        body.appendChild(h('button', { class: 'fc-open-row', type: 'button', onclick: async () => { dlg.close(); try { await open(p); } catch (e) { toast(e.message, 'err'); } } },
          icon('flow', 15), h('span', {}, p), p.endsWith('.sanskrit') ? h('span', { class: 'tag' }, 'old canvas') : p.endsWith('.flow') ? h('span', { class: 'tag' }, 'legacy .flow') : h('span', { class: 'tag blue' }, '.sq')));
      }
    }
    async function examples() {
      const meta = await ctx.api.get('/api/v4/flow/examples?limit=50');
      let category = 'All', group = 'All', q = '', offset = 0, limit = 50;
      const groups = meta.groups || [];
      const categories = meta.categories || [];
      const fmtInline = (s) => esc(String(s || '')).replace(/`([^`]+)`/g, '<code>$1</code>');
      const searchIn = h('input', { class: 'input', type: 'search', placeholder: `Search ${meta.bankSize} examples (protein, CRISPR, LIGO, JWST, SYK, Willow, VQE, QAOA…)`, style: 'flex:1;min-width:220px' });
      const groupSel = h('select', { class: 'input', style: 'max-width:300px' });
      const rebuildGroupOptions = () => {
        clear(groupSel);
        const visibleGroups = category === 'All' ? groups : groups.filter((g) => g.category === category);
        const countSum = category === 'All' ? meta.bankSize : visibleGroups.reduce((a, g) => a + (g.count || 0), 0);
        groupSel.appendChild(h('option', { value: 'All' }, `All groups (${countSum})`));
        for (const g of visibleGroups) groupSel.appendChild(h('option', { value: g.group }, `${g.group} (${g.count})`));
        if (!visibleGroups.some((g) => g.group === group)) group = 'All';
        groupSel.value = group;
      };
      rebuildGroupOptions();
      const sizeSel = h('select', { class: 'input', style: 'width:110px' },
        h('option', { value: '25' }, '25 / page'),
        h('option', { value: '50', selected: true }, '50 / page'),
        h('option', { value: '100' }, '100 / page'),
        h('option', { value: '1200' }, 'Show all'));
      const catBar = h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-top:8px' });
      const renderCatBar = () => {
        clear(catBar);
        const pills = [{ category: 'All', count: meta.bankSize }, ...categories];
        for (const p of pills) {
          catBar.appendChild(btn(`${p.category} (${p.count})`, {
            sm: true,
            kind: category === p.category ? 'primary' : 'ghost',
            onClick: () => { category = p.category; group = 'All'; offset = 0; rebuildGroupOptions(); renderCatBar(); refresh(); },
          }));
        }
      };
      renderCatBar();
      const summaryEl = h('div', { class: 'small muted', style: 'margin-top:6px;padding:6px 10px;background:var(--bg2);border-radius:6px' },
        `${meta.flagshipCount} Flagship Guides + ${meta.quantumCount} real-time quantum use cases (21–25 blocks each, zero BPMN, with block-based answers & native Rust compilation) across ${groups.length} groups.`);
      const statusEl = h('span', { class: 'small muted' }, '');
      const listEl = h('div', { style: 'max-height:48vh;overflow:auto;display:flex;flex-direction:column;gap:8px;margin-top:8px' });
      const prevBtn = btn('Prev', { sm: true, kind: 'ghost', onClick: () => { offset = Math.max(0, offset - limit); refresh(); } });
      const nextBtn = btn('Next', { sm: true, kind: 'ghost', onClick: () => { offset += limit; refresh(); } });
      const body = h('div',
        h('div', { class: 'row gap8', style: 'flex-wrap:wrap;align-items:center' }, searchIn, groupSel, sizeSel),
        catBar,
        summaryEl,
        h('div', { class: 'row gap8', style: 'margin-top:8px;align-items:center;justify-content:space-between' },
          statusEl, h('div', { class: 'row gap4' }, prevBtn, nextBtn)),
        listEl);
      const dlg = modal({ title: `Examples (${meta.bankSize})`, wide: true, body, actions: [{ label: 'Close' }] });

      async function refresh() {
        const gObj = groups.find((g) => g.group === group);
        summaryEl.textContent = gObj
          ? `${gObj.group} (${gObj.count}): ${gObj.summary}`
          : `${meta.flagshipCount} Flagship Guides + ${meta.quantumCount} real-time quantum use cases (21–25 blocks each, zero BPMN, with block-based answers & native Rust compilation) across ${groups.length} groups.`;
        const res = await ctx.api.get(`/api/v4/flow/examples?category=${encodeURIComponent(category)}&group=${encodeURIComponent(group)}&q=${encodeURIComponent(q)}&offset=${offset}&limit=${limit}`);
        clear(listEl);
        const end = Math.min(offset + res.examples.length, res.total);
        statusEl.textContent = res.total ? `Showing ${offset + 1}–${end} of ${res.total} examples` : 'No matching examples';
        prevBtn.disabled = offset <= 0;
        nextBtn.disabled = offset + limit >= res.total;
        for (const e of res.examples) {
          listEl.appendChild(h('div', { class: 'card pad', style: 'display:flex;flex-direction:column;gap:6px' },
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:center' },
              h('span', { class: e.kind === 'quantum' ? 'tag blue' : 'tag green' }, e.kind === 'quantum' ? e.id : 'Flagship'),
              h('strong', {}, e.name),
              h('span', { class: 'tag' }, e.group),
              h('span', { class: 'tag green' }, `${e.blocks} blocks`),
              e.target ? h('span', { class: 'tag' }, e.target) : null,
              e.format ? h('span', { class: 'tag' }, e.format) : null,
              e.noise ? h('span', { class: 'tag' }, e.noise) : null),
            h('div', { class: 'small muted' }, h('strong', {}, 'Problem: '), e.about),
            e.answer ? h('div', { class: 'small', style: 'background:var(--bg2);padding:6px 8px;border-radius:6px', html: `<strong>Answer (using blocks):</strong> ${fmtInline(e.answer)}` }) : null,
            h('div', { class: 'row gap4', style: 'margin-top:2px' },
              btn('Open in Canvas', { sm: true, kind: 'primary', onClick: async () => {
                dlg.close();
                const one = await ctx.flow.example(e.file);
                load(one.flow, '');
                toast(`Opened “${e.name}” (${e.blocks} blocks). Press Run to execute.`, 'ok');
              } }),
              btn('Compile & Rust', { sm: true, kind: 'ghost', onClick: async () => {
                const c = await ctx.api.post(`/api/v4/flow/example/${encodeURIComponent(e.file)}/compile`, {});
                modal({
                  title: `${e.id || e.name} — ${c.ok ? `Compiled (${c.blocks} blocks, 0 errors)` : 'Validation Issues'}`,
                  wide: true,
                  body: h('div',
                    h('div', { class: 'small', style: 'margin-bottom:8px' }, c.ok
                      ? `Validated all ${c.blocks} blocks with 0 errors${c.target ? ` · Target: ${c.target}` : ''}${c.format ? ` · SDK: ${c.format}` : ''}. Standalone zero-crate Rust invokes native sqv-engine directly.`
                      : JSON.stringify(c.problems)),
                    h('pre', { class: 'mono small', style: 'max-height:46vh;overflow:auto' }, c.rust.slice(0, 6000))),
                  actions: [
                    { label: 'Download .rs', onClick: () => download(`${e.id || 'example'}.rs`, c.rust, 'text/plain') },
                    { label: 'Download Cargo.toml', onClick: () => download('Cargo.toml', c.cargoToml, 'text/plain') },
                    { label: 'Close' },
                  ],
                });
              } }))));
        }
      }
      searchIn.oninput = () => { q = searchIn.value; offset = 0; refresh(); };
      groupSel.onchange = () => { group = groupSel.value; offset = 0; refresh(); };
      sizeSel.onchange = () => { limit = Number(sizeSel.value) || 50; offset = 0; refresh(); };
      await refresh();
    }

    // ── menus ───────────────────────────────────────────────────────────────
    function appendMenu(id, port, at) {
      const node = doc.node(id), def = doc.def(node);
      const out = def.out.find((p) => p.id === port) || def.out[0];
      if (!out) { toast(`${def.name} has nothing to pass on`, 'warn'); return; }
      const fitting = nextBlocks(blocks, out.type).slice(0, 400);
      const body = h('div', { class: 'fc-open-list' });
      const search = h('input', { class: 'input fc-find', type: 'search', placeholder: `What comes after this ${out.type}?` });
      const list = h('div');
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        clear(list);
        for (const b of fitting.filter((b2) => !q || b2.name.toLowerCase().includes(q) || b2.about.toLowerCase().includes(q)).slice(0, 60)) {
          list.appendChild(h('button', { class: 'fc-open-row', type: 'button', onclick: () => { dlg.close(); const made = doc.append(id, b.id, out.id); canvas.centreOn(made); validate(); } },
            icon(b.icon, 15), h('span', {}, h('strong', {}, b.name), h('span', { class: 'small muted' }, ` ${b.about}`))));
        }
      };
      search.addEventListener('input', debounce(draw, 80));
      body.append(search, list);
      const dlg = modal({ title: `After ${node.name || def.name}`, wide: true, body, actions: [{ label: 'Close' }] });
      draw(); search.focus();
      void at;
    }
    function colourMenu(id) {
      const n = doc.node(id), b = box(n, doc.def(n)), p = canvas.screen({ x: b.x + b.w, y: b.y + b.h });
      menu({ getBoundingClientRect: () => ({ left: p.x, top: p.y, right: p.x, bottom: p.y, width: 0, height: 0 }) },
        COLOURS.map((c) => ({ label: c ? c : 'No colour', onClick: () => doc.colour([id], c) })));
    }
    function blockMenu(id, e) {
      const anchor = { getBoundingClientRect: () => ({ left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY, width: 0, height: 0 }) };
      const items = id ? [
        { label: 'Run up to here', onClick: () => run({ until: id }) },
        { label: 'Look at the result', onClick: () => peek(id) },
        { label: 'Add the next block', onClick: () => appendMenu(id, null, null) },
        { label: 'Rename', onClick: async () => { const name = await promptDialog('Rename', 'Name on the canvas', doc.node(id).name || ''); if (name !== null) doc.rename(id, name); } },
        { label: doc.node(id).disabled ? 'Switch on' : 'Switch off', onClick: () => doc.disable([id], !doc.node(id).disabled) },
        { label: 'Duplicate', onClick: () => doc.duplicate([id]) },
        { label: 'Delete', danger: true, onClick: () => doc.remove([...doc.selection].includes(id) ? [...doc.selection] : [id]) },
      ] : [
        { label: 'Find a block', onClick: () => palette.show(null, true) },
        { label: 'Paste', onClick: () => pasteClip() },
        { label: 'Add a note', onClick: () => { const at = canvas.at(e); doc.addNote(at.x, at.y); } },
        { label: 'Tidy up', onClick: () => doc.layout() },
        { label: 'Fit on screen', onClick: () => canvas.fit() },
      ];
      menu(anchor, items);
    }
    async function editNote(id) {
      const note = (doc.flow.notes || []).find((n) => n.id === id);
      const text = await promptDialog('Note', 'Text', note?.text || '');
      if (text !== null) doc.setNote(id, text);
    }

    // ── clipboard ───────────────────────────────────────────────────────────
    let clip = null;
    const copyClip = () => { clip = doc.copy(); if (clip.nodes.length) { try { navigator.clipboard?.writeText(JSON.stringify(clip)); } catch { /* clipboard is not always allowed */ } toast(`${clip.nodes.length} block${clip.nodes.length > 1 ? 's' : ''} copied`, 'ok'); } };
    const pasteClip = async () => {
      let data = clip;
      try { const text = await navigator.clipboard?.readText(); const maybe = text && JSON.parse(text); if (maybe?.what === 'sansqrit-flow') data = maybe; } catch { /* keep what we copied here */ }
      const added = doc.paste(data);
      if (added.length) validate(); else toast('Nothing to paste', 'warn');
    };

    // ── the bar at the top ──────────────────────────────────────────────────
    const title = h('input', { class: 'fc-title', value: doc.flow.name, 'aria-label': 'Flow name' });
    title.addEventListener('change', () => doc.setName(title.value.trim() || 'Untitled flow'));
    const runBtn = btn('Run', { icon: 'play', kind: 'primary', onClick: () => run({}) });
    const ibmBtn = btn('Run on IBM', { icon: 'cloud', title: 'Run this flow’s circuit on real IBM Quantum hardware using your Settings token', onClick: () => runOnIbm().catch((e) => toast(e.message, 'err')) });
    const stopBtn = btn('Stop', { icon: 'stop', kind: 'danger', onClick: () => stop() }); stopBtn.hidden = true;
    const progress = h('span', { class: 'fc-progress small muted', hidden: true });
    const count = h('span', { class: 'small muted fc-count-all' }, summary());
    const zoomLabel = h('button', { class: 'btn ghost sm', type: 'button', 'data-tip': 'Fit on screen', onclick: () => canvas.fit() }, '100%');
    head.append(
      h('div', { class: 'fc-head-left' }, icon('flow', 18), title, count),
      h('div', { class: 'fc-head-mid' },
        runBtn, ibmBtn, stopBtn, progress,
        btn('', { icon: 'eye', kind: 'ghost', title: 'Preview: run everything except the blocks that write or take long  (Ctrl+Shift+Enter)', onClick: () => run({ preview: true }) }),
        h('span', { class: 'fc-sep' }),
        btn('', { icon: 'undo', kind: 'ghost', title: 'Undo  (Ctrl+Z)', onClick: () => doc.undo() }),
        btn('', { icon: 'redo', kind: 'ghost', title: 'Redo  (Ctrl+Shift+Z)', onClick: () => doc.redo() }),
        btn('', { icon: 'grid', kind: 'ghost', title: 'Tidy up  (Ctrl+Shift+L)', onClick: () => doc.layout() }),
        h('span', { class: 'fc-sep' }),
        btn('', { icon: 'zoom', kind: 'ghost', title: 'Zoom out', onClick: () => canvas.zoomBy(1 / 1.15) }),
        zoomLabel,
        btn('', { icon: 'plus', kind: 'ghost', title: 'Zoom in', onClick: () => canvas.zoomBy(1.15) }),
      ),
      h('div', { class: 'fc-head-right' },
        btn('Examples', { icon: 'book', kind: 'ghost', onClick: () => examples().catch((e) => toast(e.message, 'err')) }),
        btn('Open', { icon: 'folder', kind: 'ghost', onClick: () => openDialog().catch((e) => toast(e.message, 'err')) }),
        btn('Save', { icon: 'save', kind: 'ghost', onClick: () => save().catch((e) => toast(e.message, 'err')) }),
        btn('', { icon: 'more', kind: 'ghost', title: 'More', onClick: (e) => menu(e.currentTarget, [
          { label: 'New flow', onClick: async () => { if (doc.dirty && !(await confirmDialog('Start a new flow?', 'This one has changes that are not saved.', 'Start a new one'))) return; load(emptyFlow(), ''); } },
          { label: 'Save as…', onClick: () => save(true) },
          { label: 'Save selection as reusable Sub-Flow (.sq)…', onClick: async () => {
            const sub = doc.copy();
            if (!sub.nodes?.length) return toast('Select one or more blocks first to package as a Sub-Flow', 'warn');
            const name = await promptDialog('Save Sub-Flow Macro', 'Sub-Flow name', `${doc.flow.name || 'macro'}_subflow`, 'Save');
            if (!name) return;
            const path = `SubFlows/${name.replace(/[\\/:*?"<>|]+/g, '_').trim()}.sq`;
            await ctx.ws.write(path, JSON.stringify({ ...sub, name, what: 'sansqrit-flow', macro: true }, null, 2));
            toast(`Saved Sub-Flow "${path}" (${sub.nodes.length} blocks)`, 'ok');
          } },
          { label: 'Batch variable sweep…', onClick: async () => {
            const varNames = Object.keys(doc.flow.vars || {});
            const vName = await promptDialog('Batch Variable Sweep', 'Flow variable name (used as ${name} in blocks)', varNames[0] || 'shots', 'Next');
            if (!vName) return;
            const rawVals = await promptDialog('Sweep Values', `Comma-separated values for \${${vName}}`, '128, 512, 1024', 'Run Batch');
            if (!rawVals) return;
            const vals = rawVals.split(',').map((s) => s.trim()).filter(Boolean);
            const prevVars = { ...(doc.flow.vars || {}) };
            say(`Batch sweep started: ${vName} ∈ [${vals.join(', ')}]`, 'info');
            for (const v of vals) {
              doc.setVars({ ...prevVars, [vName]: v });
              await run({});
            }
            doc.setVars(prevVars);
            toast(`Batch sweep finished (${vals.length} runs for ${vName})`, 'ok');
          } },
          { label: 'Export as a picture (SVG)', onClick: () => download(`${doc.flow.name || 'flow'}.svg`, canvas.toSVG(), 'image/svg+xml') },
          { label: 'Export the diagram (.sq JSON)', onClick: () => download(`${(doc.flow.name || 'flow').replace(/[^\w -]+/g, '') || 'flow'}.sq`, JSON.stringify(doc.toJSON(), null, 2), 'application/json') },
          { label: 'Forget kept results', onClick: () => ctx.flow.forget().then(() => toast('The next run computes everything again', 'ok')) },
          { label: state.follow ? 'Stop following the running block' : 'Follow the running block', onClick: () => { state.follow = !state.follow; } },
          { label: 'Keyboard shortcuts', onClick: () => shortcuts() },
        ]) }),
      ),
    );
    canvas.hooks.onView = (v) => { zoomLabel.textContent = `${Math.round(v.k * 100)}%`; };

    function shortcuts() {
      modal({ title: 'Keyboard shortcuts', body: h('div', { class: 'fc-keys' }, ...SHORTCUTS.map(([what, keys]) => h('div', { class: 'fc-key-row' }, h('span', {}, what), h('kbd', {}, keys)))), actions: [{ label: 'Close', primary: true }] });
    }

    // ── keyboard ────────────────────────────────────────────────────────────
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
      const meta = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' && state.running) { stop(); return; }
      if (typing) return;
      if (meta && e.key === 'Enter') { e.preventDefault(); if (e.altKey) run({ until: [...doc.selection][0] }); else if (e.shiftKey) run({ preview: true }); else run({}); return; }
      if (meta && e.key.toLowerCase() === 's') { e.preventDefault(); save().catch((err) => toast(err.message, 'err')); return; }
      if (meta && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doc.redo(); else doc.undo(); validate(); return; }
      if (meta && e.key.toLowerCase() === 'y') { e.preventDefault(); doc.redo(); validate(); return; }
      if (meta && e.key.toLowerCase() === 'c') { copyClip(); return; }
      if (meta && e.key.toLowerCase() === 'v') { pasteClip(); return; }
      if (meta && e.key.toLowerCase() === 'd') { e.preventDefault(); doc.duplicate(); validate(); return; }
      if (meta && e.key.toLowerCase() === 'a') { e.preventDefault(); doc.selectAll(); return; }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'l') { e.preventDefault(); doc.layout(); return; }
      if (meta && e.key === '0') { e.preventDefault(); canvas.fit(); return; }
      if (meta && e.key === '1') { e.preventDefault(); canvas.zoomTo(1); return; }
      if (meta) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { if (doc.selection.size) { e.preventDefault(); doc.remove([...doc.selection]); validate(); } return; }
      if (e.key === '/') { e.preventDefault(); palette.show(null, true); return; }
      if (e.key === 'Tab' && doc.selection.size === 1) { e.preventDefault(); const id = [...doc.selection][0]; if (doc.node(id)) appendMenu(id, null, null); return; }
      if (['v', 'h', 'l', 'c'].includes(e.key.toLowerCase())) { canvas.setTool({ v: 'pick', h: 'hand', l: 'lasso', c: 'connect' }[e.key.toLowerCase()]); return; }
      if (e.key.startsWith('Arrow') && doc.selection.size) {
        e.preventDefault();
        const d = e.shiftKey ? 50 : 10;
        doc.move([...doc.selection], e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0, { coalesce: false });
      }
    };
    el.addEventListener('keydown', onKey);
    el.tabIndex = -1;
    // The small map is painted on a canvas, so it has to be redrawn when the colours change.
    const onTheme = () => { canvas.drawMini(); results.draw(); };
    window.addEventListener('sq-theme', onTheme);

    // ── panels that can be dragged wider ────────────────────────────────────
    drag(splitH, (dx) => { const w = Math.max(240, Math.min(560, side.offsetWidth - dx)); side.style.width = `${w}px`; ctx.store.set('flow.side', w); });
    drag(splitV, (dx, dy) => { const h2 = Math.max(120, Math.min(560, bottom.offsetHeight - dy)); bottom.style.height = `${h2}px`; ctx.store.set('flow.bottom', h2); });
    side.style.width = `${ctx.store.get('flow.side', 320)}px`;
    bottom.style.height = `${ctx.store.get('flow.bottom', 220)}px`;

    // ── changes: keep the title, the counts and a draft in step ─────────────
    const offDoc = doc.on((what) => {
      if (what !== 'change') { settings.draw(); return; }
      if (title.value !== doc.flow.name) title.value = doc.flow.name;
      count.textContent = summary();
      settings.draw();
      ctx.setDirty(doc.dirty);
      saveDraft();
      validate();
    });
    const saveDraft = debounce(() => { try { ctx.store.set(DRAFT, { path: state.path, flow: doc.toJSON(), at: Date.now() }); } catch { /* the draft is a nicety */ } }, 1500);

    // ── what to show first ──────────────────────────────────────────────────
    const handoff = ctx.store.get('handoff.flow', null);
    if (handoff?.flow) { ctx.store.set('handoff.flow', null); load(handoff.flow, handoff.path || ''); }
    else if (state.path) { try { await open(state.path); } catch (e) { toast(e.message, 'err'); load(emptyFlow(), ''); } }
    else {
      const draft = ctx.store.get(DRAFT, null);
      if (draft?.flow?.nodes?.length) { load(draft.flow, draft.path || ''); say('Carried on from your last draft', 'info'); }
      else { const one = await ctx.flow.examples().then((r) => r.examples[0]).catch(() => null); if (one) { const got = await ctx.flow.example(one.file); load(got.flow, ''); say(`Opened the example “${one.name}”. Press Run.`, 'info'); } }
    }
    ctx.setTitle('Flow canvas');

    // ── what the assistant panel may do with this canvas ────────────────────
    const assistantHost = ctx.agentHost = {
      flow: () => doc.toJSON(),
      selected: () => doc.selectedNodes.map((n) => `${n.id} (${nameOf(n.id)})`),
      // drafts from one request make one undo step
      apply: (flow, label) => {
        const changed = doc.edit(label, (d) => { d.name = flow.name; d.about = flow.about; d.vars = flow.vars; d.nodes = flow.nodes; d.links = flow.links; d.notes = flow.notes; d.groups = []; }, { coalesce: true });
        if (changed) { state.states = {}; lastPorts.clear(); results.show(null, {}); doc.keepSelection(); }
        canvas.fit();
      },
      show: (id) => { if (doc.node(id)) { doc.select(id); canvas.centreOn(id); } },
    };

    return () => { if (ctx.agentHost === assistantHost) delete ctx.agentHost; offDoc();el.removeEventListener('keydown', onKey); window.removeEventListener('sq-theme', onTheme); canvas.destroy(); palette.destroy(); settings.destroy(); results.destroy(); el.classList.remove('fc-page'); };
  },
};

/** Lets a thin bar be dragged, and reports how far it moved. */
function drag(handle, onMove) {
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    let last = { x: e.clientX, y: e.clientY };
    const move = (ev) => { onMove(ev.clientX - last.x, ev.clientY - last.y); last = { x: ev.clientX, y: ev.clientY }; };
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
  });
}
