/**
 * Business Processes — draw a BPMN 2.0 diagram and run it.
 *
 * The palette is the BPMN element set; the shapes are the BPMN notation. A connection can carry a
 * condition, written as a filter or as an expression, and the canvas shows it on the line. A script
 * task takes Sansqrit Python with the process variables in hand; a quantum task runs a circuit from
 * your workspace here; an IBM task runs the same circuit on your own IBM machine.
 *
 * The diagram is held in this page and sent to the server to check, to run and to turn into BPMN
 * XML, so the running rules live in one place (src/bpmn) and not in two.
 */
import { h, btn, icon, tag, field, select, mount, toast, modal, spinner, empty, alertBox, confirmDialog, promptDialog, download, css, table, debounce, fmtMs } from '../ui.js';
import { drawNode, routeFlow, pathOf, arrowHead, flowDecoration, MARKS } from '../process/shapes.js';
import { REALTIME_EXAMPLES } from '../process/examples.js';
import { SAMPLE_QPU_ROUTING_DMN, evaluateDmnTable } from '/core/dmn.js';

const CSS_URL = new URL('../process/canvas.css', import.meta.url).href;
const OPS = ['=', '≠', '>', '≥', '<', '≤', 'contains', 'does not contain', 'starts with', 'ends with', 'is empty', 'is not empty', 'is one of', 'is not one of', 'matches pattern'];
const uid = (type) => `${type}_${Math.random().toString(36).slice(2, 8)}`;
const GRID = 10;
const snap = (v) => Math.round(v / GRID) * GRID;

export default {
  async mount(el, ctx, params) {
    if (!document.querySelector(`link[href="${CSS_URL}"]`)) document.head.append(h('link', { rel: 'stylesheet', href: CSS_URL }));
    let catalogue;
    try { catalogue = await ctx.api.get('/api/v4/process/elements'); }
    catch (e) { el.append(h('div', { class: 'page-scroll' }, empty('warn', 'The process engine did not answer', e.message))); return; }
    const ELEMENTS = Object.fromEntries(catalogue.elements.map((e) => [e.type, e]));
    const defOf = (type) => ELEMENTS[type] || { type, name: type, shape: 'task', runs: 'draw' };

    // ── the diagram ─────────────────────────────────────────────────────────
    const requestedId = sessionStorage.getItem('sqv.loadExample');
    if (requestedId) sessionStorage.removeItem('sqv.loadExample');
    const requestedEx = requestedId && EXAMPLES.find((e) => e.id === requestedId);
    let P = requestedEx ? requestedEx.make() : (ctx.store.get('process.draft', null) || starter());
    let selected = null, selectedFlow = null, problems = [], runState = null, zoom = 1, pan = { x: 0, y: 0 };
    const undo = [], redo = [];
    const edit = (fn) => { undo.push(JSON.stringify(P)); if (undo.length > 80) undo.shift(); redo.length = 0; fn(); save(); draw(); };
    const save = debounce(() => ctx.store.set('process.draft', P), 400);

    // ── chrome ──────────────────────────────────────────────────────────────
    const title = h('input', { class: 'pc-title', value: P.name, 'aria-label': 'Process name', oninput: () => { P.name = title.value; save(); } });
    const host = h('div', { class: 'pc-host', tabindex: 0 });
    const svg = h('svg', { class: 'pc-svg' });
    host.append(svg);
    const side = h('div', { class: 'pc-side' });
    // append, skipping the pieces that are not there: a bare null would show as the word "null".
    const put = (...kids) => side.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
    const putBottom = (...kids) => bottomBody.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
    const bottomBody = h('div', { class: 'pc-bottom-body' });
    const counts = h('span', { class: 'small muted' });
    const palette = buildPalette();

    const runBtn = btn('Run', { icon: 'play', kind: 'primary', title: 'Run the process on this computer', onClick: () => run(false) });
    el.classList.add('pc-page');
    el.append(
      h('div', { class: 'pc-head' },
        icon('bpmn'), title, counts,
        h('div', { class: 'pc-sep' }),
        runBtn,
        btn('Dry run', { icon: 'eye', title: 'Walk the process without calling anything: nothing is run, nothing is sent', onClick: () => run(true) }),
        btn('Check', { icon: 'shield', title: 'Look for problems without running', onClick: check }),
        h('div', { class: 'pc-sep' }),
        btn('', { icon: 'undo', kind: 'ghost', title: 'Undo', onClick: () => { const s = undo.pop(); if (!s) return; redo.push(JSON.stringify(P)); P = JSON.parse(s); selected = selectedFlow = null; save(); draw(); } }),
        btn('', { icon: 'redo', kind: 'ghost', title: 'Redo', onClick: () => { const s = redo.pop(); if (!s) return; undo.push(JSON.stringify(P)); P = JSON.parse(s); save(); draw(); } }),
        btn('', { icon: 'grid', kind: 'ghost', title: 'Tidy up: lay the steps out left to right', onClick: tidy }),
        btn('', { icon: 'zoom', kind: 'ghost', title: 'Fit the diagram in the window', onClick: fit }),
        h('div', { class: 'pc-sep' }),
        btn('Examples', { icon: 'folder-open', onClick: examples }),
        btn('DMN Table', { icon: 'table', title: 'Evaluate DMN 1.3 FEEL decision tables (QPU routing & fallback rules)', onClick: openDmnModal }),
        btn('Import BPMN', { icon: 'upload', title: 'Open a .bpmn file from bpmn.io, Camunda or any BPMN 2.0 tool', onClick: importBpmn }),
        btn('Export', { icon: 'download', onClick: exportMenu }),
        btn('Save', { icon: 'save', onClick: saveToWorkspace }),
        btn('Open', { icon: 'folder', title: 'Open a process saved in your workspace', onClick: openFromWorkspace }),
        btn('New', { icon: 'plus', kind: 'ghost', onClick: async () => { if (!(await confirmDialog('Start a new process', 'The diagram on screen is replaced. Save it first if you want to keep it.', 'Start new', true))) return; edit(() => { P = starter(); title.value = P.name; selected = selectedFlow = null; runState = null; }); } })),
      h('div', { class: 'pc-main' }, palette, h('div', { class: 'pc-stage' }, host), side),
      h('div', { class: 'pc-bottom' }, bottomBody));

    // ── palette ─────────────────────────────────────────────────────────────
    function buildPalette() {
      const search = h('input', { class: 'input pc-search', type: 'search', placeholder: 'Search elements', oninput: () => fill(search.value.toLowerCase()) });
      const list = h('div', { class: 'pc-palette-list' });
      const fill = (q = '') => {
        mount(list);
        for (const group of catalogue.groups) {
          const items = catalogue.elements.filter((e) => e.group === group && (!q || `${e.name} ${e.type} ${e.about || ''}`.toLowerCase().includes(q)));
          if (!items.length) continue;
          list.append(h('div', { class: 'pc-pal-group' }, group));
          for (const e of items) {
            const item = h('button', { class: ['pc-pal-item', e.runs === 'draw' ? 'pc-pal-draw' : ''].join(' '), type: 'button', draggable: 'true', 'data-tip': e.about || e.name, title: e.about || e.name,
              onclick: () => addNode(e.type), ondragstart: (ev) => ev.dataTransfer.setData('text/plain', e.type) },
              paletteIcon(e), h('span', e.name, e.runs === 'draw' ? h('span', { class: 'pc-pal-sub' }, ' · drawn only') : null));
            list.append(item);
          }
        }
        if (!list.children.length) list.append(h('div', { class: 'small muted', style: 'padding:12px 4px' }, 'Nothing matches.'));
      };
      fill();
      return h('div', { class: 'pc-palette' }, search, list);
    }
    function paletteIcon(e) {
      const s = h('svg', { width: 22, height: 22, viewBox: '0 0 22 22' });
      const stroke = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 };
      if (e.shape === 'event') { s.append(h('circle', { cx: 11, cy: 11, r: 8.5, ...stroke, 'stroke-width': e.ring === 'thick' ? 2.6 : 1.5 })); if (e.ring === 'double') s.append(h('circle', { cx: 11, cy: 11, r: 6, ...stroke, 'stroke-width': 1.1 })); }
      else if (e.shape === 'gateway') s.append(h('path', { d: 'M11 2l9 9-9 9-9-9z', ...stroke }));
      else if (e.shape === 'data') s.append(h('path', { d: 'M4 2h9l5 5v13H4z', ...stroke }));
      else if (e.shape === 'pool' || e.shape === 'lane') s.append(h('path', { d: 'M2 5h18v12H2zM7 5v12', ...stroke }));
      else if (e.shape === 'group') s.append(h('rect', { x: 2.5, y: 4.5, width: 17, height: 13, rx: 3, ...stroke, 'stroke-dasharray': '4 3' }));
      else if (e.shape === 'annotation') s.append(h('path', { d: 'M8 4H4v14h4', ...stroke }));
      else s.append(h('rect', { x: 2.5, y: 4.5, width: 17, height: 13, rx: 3.5, ...stroke }));
      if (e.marker && MARKS[e.marker]) s.append(h('g', { transform: e.shape === 'event' || e.shape === 'gateway' ? 'translate(5.5 5.5) scale(0.69)' : 'translate(4.5 6) scale(0.52)' }, h('path', { d: MARKS[e.marker], fill: 'none', stroke: 'currentColor', 'stroke-width': e.shape === 'task' ? 2 : 1.6, 'stroke-linejoin': 'round' })));
      return s;
    }

    // ── drawing ─────────────────────────────────────────────────────────────
    function draw() {
      mount(svg);
      const box = sizeOf();
      svg.setAttribute('viewBox', `${pan.x} ${pan.y} ${box.w / zoom} ${box.h / zoom}`);
      const byId = new Map(P.nodes.map((n) => [n.id, n]));
      const flowLayer = h('g'), nodeLayer = h('g');
      for (const f of P.flows) {
        const a = byId.get(f.from), b = byId.get(f.to);
        if (!a || !b) continue;
        const pts = routeFlow(a, b, f.waypoints);
        const lit = runState && runState.trace.some((t) => t.kind === 'flow' && t.id === f.id);
        const chosen = selectedFlow === f.id;
        flowLayer.append(h('g', { 'data-flow': f.id },
          h('path', { class: ['pc-flow', `kind-${f.kind || 'sequenceFlow'}`, chosen ? 'is-selected' : '', lit ? 'is-lit' : ''].filter(Boolean).join(' '), d: pathOf(pts) }),
          h('path', { class: 'pc-flow-hit', d: pathOf(pts), onclick: (e) => { e.stopPropagation(); selectedFlow = f.id; selected = null; draw(); showSide(); } }),
          arrowHead(pts, f.kind || 'sequenceFlow'),
          flowDecoration(pts, f),
          label(f, pts, chosen)));
      }
      const rank = (t) => { const sh = defOf(t).shape; return sh === 'pool' ? 0 : sh === 'lane' ? 1 : sh === 'group' ? 2 : 3; };
      for (const n of [...P.nodes].sort((a, b) => rank(a.type) - rank(b.type))) {
        const def = defOf(n.type);
        const line = runState && [...runState.trace].reverse().find((t) => t.id === n.id);
        const g = drawNode(def, n, {
          selected: selected === n.id,
          problem: problems.some((p) => p.id === n.id && p.severity === 'error'),
          state: line ? (line.state || (line.kind === 'failed' ? 'failed' : line.kind === 'wait' ? 'waiting' : 'done')) : null,
          visits: runState && runState.visited ? runState.visited[n.id] : 0,
        });
        nodeLayer.append(g);
        wire(g, n);
      }
      svg.append(flowLayer, nodeLayer, ghost);
      counts.textContent = `${P.nodes.length} element${P.nodes.length === 1 ? '' : 's'} · ${P.flows.length} connection${P.flows.length === 1 ? '' : 's'}`;
    }
    function label(f, pts, chosen) {
      const text = describe(f) || f.name || '';
      if (!text) return null;
      const mid = pts[Math.floor(pts.length / 2)] || pts[0];
      const shown = text.length > 28 ? `${text.slice(0, 27)}…` : text;
      return h('g', { transform: `translate(${mid.x} ${mid.y - 6})` },
        h('rect', { class: 'pc-label-bg', x: -shown.length * 3.1 - 3, y: -10, width: shown.length * 6.2 + 6, height: 14, rx: 3 }),
        h('text', { class: ['pc-cond-label', chosen ? 'is-selected' : ''].join(' '), 'text-anchor': 'middle', y: 0 }, shown));
    }
    const ghost = h('path', { class: 'pc-ghost', d: '' });
    const sizeOf = () => ({ w: host.clientWidth || 900, h: host.clientHeight || 600 });
    const toCanvas = (ev) => { const r = host.getBoundingClientRect(), b = sizeOf(); return { x: pan.x + (ev.clientX - r.left) * (b.w / zoom) / b.w, y: pan.y + (ev.clientY - r.top) * (b.h / zoom) / b.h }; };

    // ── interaction ─────────────────────────────────────────────────────────
    function wire(g, n) {
      g.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        if (ev.target.closest('[data-resize]')) {
          const start = toCanvas(ev), fromW = n.w, fromH = n.h;
          let moved = false;
          const move = (e2) => {
            const now = toCanvas(e2);
            if (!moved) { undo.push(JSON.stringify(P)); moved = true; }
            n.w = Math.max(160, snap(fromW + now.x - start.x));
            n.h = Math.max(80, snap(fromH + now.y - start.y));
            if (defOf(n.type).shape === 'pool') {
              for (const l of P.nodes.filter((c) => defOf(c.type).shape === 'lane' && (c.parentId === n.id || (c.x >= n.x && c.y >= n.y && c.y < n.y + n.h)))) {
                l.w = Math.max(160, n.w - 32);
              }
            }
            draw();
          };
          const up = () => { host.removeEventListener('pointermove', move); host.removeEventListener('pointerup', up); if (moved) { save(); draw(); showSide(); } };
          host.addEventListener('pointermove', move); host.addEventListener('pointerup', up);
          return;
        }
        const port = ev.target.closest('[data-port]');
        if (port) return startConnect(n, ev);
        selected = n.id; selectedFlow = null; draw(); showSide();
        const start = toCanvas(ev), from = { x: n.x, y: n.y };
        const defN = defOf(n.type);
        const inside = (parent, c) => c.id !== parent.id && c.x + c.w / 2 >= parent.x && c.x + c.w / 2 <= parent.x + parent.w && c.y + c.h / 2 >= parent.y && c.y + c.h / 2 <= parent.y + parent.h;
        const followers = (defN.shape === 'pool' || defN.shape === 'lane')
          ? P.nodes.filter((c) => (defN.shape === 'pool' && c.parentId === n.id) || inside(n, c)).map((c) => ({ node: c, x: c.x, y: c.y }))
          : [];
        let moved = false;
        const move = (e2) => {
          const now = toCanvas(e2);
          if (!moved) { undo.push(JSON.stringify(P)); moved = true; }
          const dx = snap(now.x - start.x), dy = snap(now.y - start.y);
          n.x = snap(from.x + dx); n.y = snap(from.y + dy);
          for (const f of followers) { f.node.x = snap(f.x + dx); f.node.y = snap(f.y + dy); }
          draw();
        };
        const up = () => { host.removeEventListener('pointermove', move); host.removeEventListener('pointerup', up); if (moved) { save(); draw(); } };
        host.addEventListener('pointermove', move); host.addEventListener('pointerup', up);
      });
      g.addEventListener('dblclick', (ev) => { ev.stopPropagation(); renameNode(n); });
    }
    function startConnect(from, ev) {
      host.classList.add('is-connecting');
      const move = (e2) => { const p = toCanvas(e2); ghost.setAttribute('d', `M${from.x + from.w / 2} ${from.y + from.h / 2}L${p.x} ${p.y}`); };
      const up = (e2) => {
        host.classList.remove('is-connecting'); ghost.setAttribute('d', '');
        host.removeEventListener('pointermove', move); host.removeEventListener('pointerup', up);
        const target = document.elementFromPoint(e2.clientX, e2.clientY)?.closest('.pc-node');
        const to = target && P.nodes.find((n) => n.id === target.dataset.id);
        if (!to || to.id === from.id) return;
        const kind = defOf(from.type).shape === 'annotation' || defOf(to.type).shape === 'annotation' ? 'association' : defOf(to.type).shape === 'data' || defOf(from.type).shape === 'data' ? 'dataAssociation' : 'sequenceFlow';
        edit(() => { P.flows.push({ id: uid('Flow'), kind, from: from.id, to: to.id }); selectedFlow = P.flows.at(-1).id; selected = null; });
        showSide();
      };
      host.addEventListener('pointermove', move); host.addEventListener('pointerup', up);
    }
    host.addEventListener('pointerdown', (ev) => {
      if (ev.target.closest('.pc-node') || ev.target.closest('[data-flow]')) return;
      selected = null; selectedFlow = null; draw(); showSide();
      const start = { x: ev.clientX, y: ev.clientY }, from = { ...pan }, b = sizeOf();
      host.classList.add('is-panning');
      const move = (e2) => { pan.x = from.x - (e2.clientX - start.x) / zoom; pan.y = from.y - (e2.clientY - start.y) / zoom; draw(); };
      const up = () => { host.classList.remove('is-panning'); host.removeEventListener('pointermove', move); host.removeEventListener('pointerup', up); };
      host.addEventListener('pointermove', move); host.addEventListener('pointerup', up);
    });
    host.addEventListener('wheel', (ev) => { ev.preventDefault(); const f = ev.deltaY < 0 ? 1.1 : 1 / 1.1; zoom = Math.max(0.3, Math.min(3, zoom * f)); draw(); }, { passive: false });
    host.addEventListener('dragover', (ev) => ev.preventDefault());
    host.addEventListener('drop', (ev) => { ev.preventDefault(); const type = ev.dataTransfer.getData('text/plain'); if (type) addNode(type, toCanvas(ev)); });
    host.addEventListener('keydown', (ev) => {
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && (selected || selectedFlow)) {
        ev.preventDefault();
        edit(() => {
          if (selected) {
            const drop = new Set(P.nodes.filter((n) => n.id === selected || n.parentId === selected).map((n) => n.id));
            P.nodes = P.nodes.filter((n) => !drop.has(n.id));
            P.flows = P.flows.filter((f) => !drop.has(f.from) && !drop.has(f.to));
            selected = null;
          } else { P.flows = P.flows.filter((f) => f.id !== selectedFlow); selectedFlow = null; }
        });
        showSide();
      }
    });

    function addNode(type, at) {
      const def = defOf(type);
      if (def.shape === 'lane') {
        const pools = P.nodes.filter((x) => defOf(x.type).shape === 'pool');
        let pool = (selected && pools.find((p) => p.id === selected))
          || (at && pools.find((p) => at.x >= p.x && at.x <= p.x + p.w && at.y >= p.y && at.y <= p.y + p.h))
          || pools[0];
        edit(() => {
          if (!pool) {
            const spot = at || { x: pan.x + 80, y: pan.y + 80 };
            pool = { id: uid('participant'), type: 'participant', name: 'Pool', x: snap(spot.x), y: snap(spot.y), w: 600, h: 220, config: {} };
            P.nodes.push(pool);
          }
          const existing = P.nodes.filter((x) => defOf(x.type).shape === 'lane' && (x.parentId === pool.id || (x.x >= pool.x && x.x < pool.x + pool.w && x.y >= pool.y && x.y < pool.y + pool.h)));
          const nextY = existing.length ? Math.max(...existing.map((l) => l.y + l.h)) : pool.y;
          const laneH = 110;
          if (nextY + laneH > pool.y + pool.h) pool.h = nextY + laneH - pool.y;
          const lane = { id: uid('lane'), type: 'lane', parentId: pool.id, name: `Lane ${existing.length + 1}`, x: pool.x + 32, y: nextY, w: Math.max(160, pool.w - 32), h: laneH, config: {} };
          P.nodes.push(lane);
          selected = lane.id; selectedFlow = null;
        });
        showSide();
        return;
      }
      const size = def.shape === 'event' ? [36, 36] : def.shape === 'gateway' ? [50, 50] : def.shape === 'data' ? [36, 50] : def.shape === 'pool' ? [600, 220] : def.shape === 'group' ? [240, 160] : [120, 80];
      const spot = at || { x: pan.x + 160 + (P.nodes.length % 6) * 170, y: pan.y + 140 + Math.floor(P.nodes.length / 6) * 130 };
      const node = { id: uid(type), type, name: def.name, x: snap(spot.x - size[0] / 2), y: snap(spot.y - size[1] / 2), w: size[0], h: size[1], config: {} };
      if (def.boundary) { const host0 = P.nodes.find((n) => defOf(n.type).shape === 'task'); if (host0) node.attachedTo = host0.id; }
      edit(() => { P.nodes.push(node); selected = node.id; selectedFlow = null; });
      showSide();
    }
    async function renameNode(n) {
      const name = await promptDialog('Rename', 'What this step is called on the diagram', n.name, 'Rename');
      if (name === null) return;
      edit(() => { n.name = name; });
    }
    function tidy() {
      // left to right, by how far each step is from a start event
      const depth = new Map(), starts = P.nodes.filter((n) => /start/i.test(n.type));
      for (const s of starts) depth.set(s.id, 0);
      for (let i = 0; i < P.nodes.length; i++) for (const f of P.flows) if (depth.has(f.from) && !depth.has(f.to)) depth.set(f.to, depth.get(f.from) + 1);
      const columns = new Map();
      edit(() => {
        for (const n of P.nodes) {
          const d = depth.get(n.id) ?? 0, row = columns.get(d) || 0;
          columns.set(d, row + 1);
          n.x = snap(80 + d * 190); n.y = snap(100 + row * 130 + (defOf(n.type).shape === 'event' ? 22 : 0));
        }
        for (const f of P.flows) delete f.waypoints;
      });
      fit();
    }
    function fit() {
      if (!P.nodes.length) { pan = { x: 0, y: 0 }; zoom = 1; return draw(); }
      const minX = Math.min(...P.nodes.map((n) => n.x)) - 60, minY = Math.min(...P.nodes.map((n) => n.y)) - 60;
      const maxX = Math.max(...P.nodes.map((n) => n.x + n.w)) + 60, maxY = Math.max(...P.nodes.map((n) => n.y + n.h)) + 60;
      const b = sizeOf();
      zoom = Math.max(0.3, Math.min(1.6, Math.min(b.w / (maxX - minX), b.h / (maxY - minY))));
      pan = { x: minX, y: minY };
      draw();
      return undefined;
    }

    // ── the side panel ──────────────────────────────────────────────────────
    function showSide() {
      mount(side);
      if (selectedFlow) return flowPanel(P.flows.find((f) => f.id === selectedFlow));
      if (selected) return nodePanel(P.nodes.find((n) => n.id === selected));
      put(h('h3', 'This process'), h('div', { class: 'pc-about' }, 'Drag an element from the left, or click one. Drag from the dot on a step\u2019s edge to connect it to another. Click a connection to put a condition on it.'),
        h('div', { class: 'pc-field' }, h('label', 'Starting variables (JSON)'),
          h('textarea', { class: 'input mono', style: 'width:100%;min-height:110px', value: JSON.stringify(P.variables || {}, null, 2), onchange: (e) => { try { P.variables = JSON.parse(e.target.value || '{}'); save(); toast('Saved', 'ok', 1200); } catch (err) { toast(`Not valid JSON: ${err.message}`, 'err', 5000); } } })),
        problems.length ? h('div', { class: 'pc-field' }, h('label', 'What the check found'), ...problems.map((p) => alertBox(p.severity === 'error' ? 'err' : 'warn', `${nameOf(p.id)}: ${p.message}`))) : null);
      return undefined;
    }
    const nameOf = (id) => { const n = P.nodes.find((x) => x.id === id); return n ? n.name || defOf(n.type).name : 'The process'; };

    function nodePanel(n) {
      if (!n) return;
      const def = defOf(n.type);
      const set = (key, value) => { n.config = { ...n.config, [key]: value }; save(); draw(); };
      const text = (key, label, hint, value = '') => h('div', { class: 'pc-field' }, h('label', label), h('input', { class: 'input', style: 'width:100%', value: n.config?.[key] ?? value, oninput: (e) => set(key, e.target.value) }), hint ? h('div', { class: 'small muted' }, hint) : null);
      const num = (key, label, value, hint) => h('div', { class: 'pc-field' }, h('label', label), h('input', { class: 'input', type: 'number', value: n.config?.[key] ?? value, oninput: (e) => set(key, Number(e.target.value)) }), hint ? h('div', { class: 'small muted' }, hint) : null);
      put(
        h('h3', n.name || def.name), h('div', { class: 'pc-about' }, def.about || def.name),
        h('div', { class: 'row gap4', style: 'margin-bottom:10px' }, tag(def.name, def.runs === 'draw' ? 'orange' : 'blue'), def.extension ? tag('this project\u2019s own', '') : null),
        h('div', { class: 'pc-field' }, h('label', 'Name'), h('input', { class: 'input', style: 'width:100%', value: n.name, oninput: (e) => { n.name = e.target.value; save(); draw(); } })));

      if (def.shape === 'pool' || def.shape === 'lane' || def.shape === 'group') {
        put(h('div', { class: 'row gap4' },
          h('div', { class: 'pc-field', style: 'flex:1' }, h('label', 'Width'), h('input', { class: 'input', type: 'number', step: 10, min: 160, value: n.w, oninput: (e) => { n.w = Math.max(160, snap(Number(e.target.value) || 160)); save(); draw(); } })),
          h('div', { class: 'pc-field', style: 'flex:1' }, h('label', 'Height'), h('input', { class: 'input', type: 'number', step: 10, min: 80, value: n.h, oninput: (e) => { n.h = Math.max(80, snap(Number(e.target.value) || 80)); save(); draw(); } }))));
      }
      if (def.shape === 'pool') {
        put(btn('Add lane', { icon: 'plus', sm: true, onClick: () => {
          const existing = P.nodes.filter((x) => defOf(x.type).shape === 'lane' && x.x >= n.x && x.x < n.x + n.w && x.y >= n.y && x.y < n.y + n.h);
          const nextY = existing.length ? Math.max(...existing.map((l) => l.y + l.h)) : n.y;
          const laneH = 110;
          edit(() => {
            if (nextY + laneH > n.y + n.h) n.h = nextY + laneH - n.y;
            const lane = { id: uid('lane'), type: 'lane', name: `Lane ${existing.length + 1}`, x: n.x + 32, y: nextY, w: Math.max(160, n.w - 32), h: laneH, config: {} };
            P.nodes.push(lane);
            selected = lane.id;
          });
          showSide();
        } }));
      }
      if (def.boundary) put(h('div', { class: 'pc-field' }, h('label', 'Sits on'),
        select(P.nodes.filter((x) => defOf(x.type).shape === 'task').map((x) => [x.id, x.name]), n.attachedTo || '', (v) => { n.attachedTo = v; save(); draw(); })));

      if (n.type === 'scriptTask') {
        const code = h('textarea', { class: 'input pc-code', spellcheck: 'false', value: n.config?.code || '', oninput: (e) => set('code', e.target.value) });
        put(
          h('div', { class: 'pc-field' }, h('label', 'Language'), select([['python', 'Sansqrit Python'], ['expression', 'One expression']], n.config?.language || 'python', (v) => { set('language', v); showSide(); })),
          h('div', { class: 'pc-field' }, h('label', n.config?.language === 'expression' ? 'Expression' : 'Python'), code,
            h('div', { class: 'small muted' }, n.config?.language === 'expression'
              ? 'One line over the process variables, for example units * price. It is read by this project\u2019s own parser, never by eval.'
              : h('span', 'The process variables arrive as ', h('span', { class: 'mono' }, 'vars'), '. Set ', h('span', { class: 'mono' }, 'result'), ' to a dict and its keys become process variables. ',
                h('span', { class: 'mono' }, 'import sansqrit'), ' works when the SDK is set up on the Compute page.'))),
          n.config?.language === 'expression' ? text('into', 'Put the answer in', 'The name of the variable to set', 'result') : null,
          num('seconds', 'Give up after (seconds)', 60),
          btn('Insert an example', { sm: true, onClick: () => { code.value = SCRIPT_EXAMPLE; set('code', SCRIPT_EXAMPLE); } }));
      }
      if (n.type === 'serviceTask') {
        put(h('div', { class: 'pc-field' }, h('label', 'Calls'), select([['http', 'A web address'], ['engine', 'An engine operation']], n.config?.kind || 'http', (v) => { set('kind', v); showSide(); })));
        if ((n.config?.kind || 'http') === 'http') put(text('url', 'Address', 'Variables in braces are filled in: https://api.example.com/orders/{id}'), h('div', { class: 'pc-field' }, h('label', 'Method'), select([['GET', 'GET'], ['POST', 'POST']], n.config?.method || 'GET', (v) => set('method', v))), text('body', 'Body (POST)'), text('path', 'Take this part of the answer', 'For example data.items'), text('into', 'Put it in', '', 'response'));
        else put(text('operation', 'Operation', 'The name of a native engine operation, as the Native Engine page lists them'), h('div', { class: 'pc-field' }, h('label', 'Settings (JSON)'), h('textarea', { class: 'input mono', style: 'width:100%;min-height:90px', value: typeof n.config?.payload === 'string' ? n.config.payload : JSON.stringify(n.config?.payload || {}, null, 2), oninput: (e) => set('payload', e.target.value) })), text('into', 'Put the answer in', '', 'result'));
      }
      if (n.type === 'businessRuleTask') put(rulesEditor(n, set));
      if (n.type === 'quantumTask' || n.type === 'ibmTask') {
        put(text('circuit', 'Circuit file', 'A .sqc file in your workspace, for example circuits/bell.sqc'),
          num('shots', 'Shots', n.type === 'ibmTask' ? 1024 : 2048));
        if (n.type === 'quantumTask') put(num('seed', 'Seed', 1, 'The same seed gives the same counts'));
        else put(h('div', { class: 'pc-field' }, h('label', 'Runs on'), select([['hardware', 'IBM Quantum hardware'], ['emulator', 'the emulator on this computer']], n.config?.target || 'hardware', (v) => { set('target', v); showSide(); })),
          ...(n.config?.target === 'emulator'
            ? [h('div', { class: 'pc-field' }, h('label', 'Emulated wiring and gates'), select(['none', 'line-5', 'ring-12', 'grid-9', 'heavy-hex-23', 'heavy-hex-65', 'heavy-hex-127'].map((d) => [d, d]), n.config?.device || 'none', (v) => set('device', v))),
              h('div', { class: 'pc-field' }, h('label', 'Noise (illustrative)'), select(['ideal', 'light-depolarizing', 'superconducting-like', 'trapped-ion-like', 'neutral-atom-like'].map((d) => [d, d]), n.config?.noise || 'ideal', (v) => set('noise', v))),
              num('seed', 'Seed', 1)]
            : [text('backend', 'Machine', 'Leave empty for the least busy one'), num('waitMinutes', 'Give up waiting after (minutes)', 20),
              alertBox('warn', 'This step sends the circuit to IBM and your account is charged for the time. Settings \u2192 IBM Quantum holds the credentials.')]),
          num('minTopProb', 'Trust it only if the top outcome has at least (0 to 1)', 0, 'Otherwise the step raises the error QUANTUM_FALLBACK, which a boundary error event can catch'));
        put(text('into', 'Put the counts in', '', 'counts'));
      }
      if (n.type === 'userTask') put(h('div', { class: 'pc-field' }, h('label', 'What the person answers'),
        h('textarea', { class: 'input mono', style: 'width:100%;min-height:80px', value: JSON.stringify(n.config?.fields || [{ name: 'approved', type: 'boolean' }], null, 1), oninput: (e) => { try { set('fields', JSON.parse(e.target.value)); } catch { /* while typing */ } } }),
        h('div', { class: 'small muted' }, 'A run stops here until an answer is given. On the Run dialog you can supply one.')));
      if (n.type === 'callActivity') put(text('process', 'Process file', 'A .bpmn.json file in your workspace'), text('pass', 'Variables to pass', 'Names, comma separated. Empty means all of them'), text('returns', 'Variables to bring back', 'Names, comma separated. Empty means all of them'));
      if (/message|signal|escalation/i.test(n.type) && def.shape === 'event') put(text('message', 'Name', 'Messages and signals are matched by this name'), text('into', 'Put the message in', '', 'message'));
      if (/timer/i.test(n.type)) put(text('timer', 'Time', 'An ISO 8601 time or duration, for example PT30M. A run records the wait rather than making it'));
      if (/conditional/i.test(n.type)) put(text('condition', 'Condition', 'For example stock > 0'));
      if (/errorEndEvent|boundaryError/i.test(n.type)) put(text('error', 'Error name', 'A boundary error event with the same name catches it'));
      if (n.type === 'linkThrowEvent' || n.type === 'linkCatchEvent') put(text('link', 'Link name', 'The two ends with the same name are joined'));

      put(h('div', { class: 'row gap4', style: 'margin-top:14px' },
        btn('Delete', { icon: 'trash', sm: true, onClick: () => { edit(() => { const drop = new Set(P.nodes.filter((x) => x.id === n.id || x.parentId === n.id).map((x) => x.id)); P.nodes = P.nodes.filter((x) => !drop.has(x.id)); P.flows = P.flows.filter((f) => !drop.has(f.from) && !drop.has(f.to)); selected = null; }); showSide(); } }),
        btn('Duplicate', { icon: 'copy', sm: true, onClick: () => {
          if (def.shape === 'lane') {
            const pool = P.nodes.find((p) => p.id === n.parentId);
            if (pool) {
              const sibs = P.nodes.filter((x) => x.parentId === pool.id && defOf(x.type).shape === 'lane');
              const bottom = sibs.reduce((m, x) => Math.max(m, x.y + x.h), pool.y);
              const copy = { ...JSON.parse(JSON.stringify(n)), id: uid(n.type), name: `${n.name} copy`, x: pool.x + 32, y: bottom, w: Math.max(200, pool.w - 32) };
              edit(() => { P.nodes.push(copy); pool.h = Math.max(pool.h, copy.y + copy.h - pool.y); selected = copy.id; });
              showSide();
              return;
            }
          }
          if (def.shape === 'pool') {
            const dx = 30, dy = 30;
            const copy = { ...JSON.parse(JSON.stringify(n)), id: uid(n.type), x: n.x + dx, y: n.y + dy };
            const childCopies = P.nodes.filter((x) => x.parentId === n.id).map((ch) => ({ ...JSON.parse(JSON.stringify(ch)), id: uid(ch.type), parentId: copy.id, x: ch.x + dx, y: ch.y + dy }));
            edit(() => { P.nodes.push(copy, ...childCopies); selected = copy.id; });
            showSide();
            return;
          }
          const copy = { ...JSON.parse(JSON.stringify(n)), id: uid(n.type), x: n.x + 30, y: n.y + 30 };
          edit(() => { P.nodes.push(copy); selected = copy.id; });
          showSide();
        } })));
      put(h('div', { class: 'small muted', style: 'margin-top:10px' }, 'Id ', h('span', { class: 'mono' }, n.id)));
    }

    function rulesEditor(n, set) {
      const rules = n.config?.rules || [];
      const box = h('div');
      const rerender = () => {
        mount(box);
        rules.forEach((rule, i) => {
          box.append(h('div', { class: 'card pad', style: 'margin-bottom:8px' },
            h('div', { class: 'row gap4', style: 'margin-bottom:6px' }, h('strong', { class: 'small' }, `Rule ${i + 1}`), h('span', { style: 'margin-left:auto' }, btn('', { icon: 'trash', sm: true, kind: 'ghost', onClick: () => { rules.splice(i, 1); set('rules', rules); rerender(); } }))),
            h('input', { class: 'input', style: 'width:100%;margin-bottom:6px', placeholder: 'Name (optional)', value: rule.name || '', oninput: (e) => { rule.name = e.target.value; set('rules', rules); } }),
            h('input', { class: 'input mono', style: 'width:100%;margin-bottom:6px', placeholder: 'When: amount > 1000 and country == "DE"', value: rule.when || '', oninput: (e) => { rule.when = e.target.value; set('rules', rules); } }),
            h('textarea', { class: 'input mono', style: 'width:100%;min-height:60px', placeholder: 'Then (JSON): {"tier": "gold", "fee": 0}', value: JSON.stringify(rule.then || {}, null, 1), oninput: (e) => { try { rule.then = JSON.parse(e.target.value); set('rules', rules); } catch { /* while typing */ } } })));
        });
        box.append(btn('Add a rule', { icon: 'plus', sm: true, onClick: () => { rules.push({ name: '', when: '', then: {} }); set('rules', rules); rerender(); } }));
      };
      rerender();
      return h('div', { class: 'pc-field' }, h('label', 'Rules, in order'), h('div', { class: 'small muted', style: 'margin-bottom:6px' }, 'The first rule whose condition holds sets the variables under “then”, and the rest are not looked at.'), box,
        h('div', { class: 'pc-field', style: 'margin-top:8px' }, h('label', 'If no rule matches (JSON)'), h('textarea', { class: 'input mono', style: 'width:100%;min-height:50px', value: JSON.stringify(n.config?.otherwise || {}, null, 1), oninput: (e) => { try { set('otherwise', JSON.parse(e.target.value)); } catch { /* while typing */ } } })));
    }

    /** A connection: where it goes, and the filter or expression that decides whether it is taken. */
    function flowPanel(f) {
      if (!f) return;
      const set = (key, value) => { f[key] = value; save(); draw(); };
      const mode = f.filter && (f.filter.conditions || []).length ? 'filter' : f.condition ? 'expression' : f.default ? 'default' : 'always';
      put(h('h3', 'Connection'), h('div', { class: 'pc-about' }, `${nameOf(f.from)} → ${nameOf(f.to)}`),
        h('div', { class: 'pc-field' }, h('label', 'Kind'), select([['sequenceFlow', 'Sequence flow (the order of the work)'], ['messageFlow', 'Message flow (between pools)'], ['association', 'Association (to a note)'], ['dataAssociation', 'Data association (reads or writes)']], f.kind || 'sequenceFlow', (v) => { set('kind', v); showSide(); })),
        h('div', { class: 'pc-field' }, h('label', 'Label'), h('input', { class: 'input', style: 'width:100%', value: f.name || '', oninput: (e) => set('name', e.target.value) })));
      if ((f.kind || 'sequenceFlow') !== 'sequenceFlow') { put(h('div', { class: 'small muted' }, 'Only a sequence flow carries a token, so only it can have a condition.'), deleteFlowButton(f)); return; }
      put(h('div', { class: 'pc-field' }, h('label', 'Take this way'),
        select([['always', 'always'], ['filter', 'when a filter matches'], ['expression', 'when an expression is true'], ['default', 'otherwise (the default way)']], mode, (v) => {
          delete f.condition; delete f.filter; delete f.default;
          if (v === 'filter') f.filter = { match: 'all', conditions: [{ variable: '', is: '=', value: '' }] };
          if (v === 'expression') f.condition = '';
          if (v === 'default') f.default = true;
          save(); draw(); showSide();
        })));
      if (mode === 'expression') put(h('div', { class: 'pc-field' }, h('label', 'Expression'),
        h('input', { class: 'input mono', style: 'width:100%', value: f.condition || '', placeholder: 'amount > 1000 and country == "DE"', oninput: (e) => set('condition', e.target.value) }),
        h('div', { class: 'small muted' }, 'Names are process variables. ', h('span', { class: 'mono' }, 'and or not'), ', ', h('span', { class: 'mono' }, '== != > >= < <='), ', ', h('span', { class: 'mono' }, 'in'), ', and these functions: ', h('span', { class: 'mono' }, catalogue.functions.join(', ')), '.')));
      if (mode === 'filter') put(filterEditor(f, set));
      if (mode === 'default') put(h('div', { class: 'small muted' }, 'This way is taken only when no other way out of the gateway is open.'));
      put(deleteFlowButton(f));
      return undefined;
    }
    const deleteFlowButton = (f) => h('div', { style: 'margin-top:14px' }, btn('Delete this connection', { icon: 'trash', sm: true, onClick: () => { edit(() => { P.flows = P.flows.filter((x) => x.id !== f.id); selectedFlow = null; }); showSide(); } }));

    function filterEditor(f, set) {
      const box = h('div');
      const rerender = () => {
        mount(box);
        f.filter.conditions.forEach((c, i) => {
          box.append(h('div', { class: 'pc-cond-row' },
            h('input', { class: 'input', placeholder: 'variable', value: c.variable || '', oninput: (e) => { c.variable = e.target.value; set('filter', f.filter); } }),
            select(OPS.map((o) => [o, o]), c.is || '=', (v) => { c.is = v; set('filter', f.filter); }),
            h('input', { class: 'input', placeholder: 'value', value: c.value ?? '', oninput: (e) => { c.value = e.target.value; set('filter', f.filter); } }),
            btn('', { icon: 'x', sm: true, kind: 'ghost', onClick: () => { f.filter.conditions.splice(i, 1); set('filter', f.filter); rerender(); } })));
        });
        box.append(btn('Add a condition', { icon: 'plus', sm: true, onClick: () => { f.filter.conditions.push({ variable: '', is: '=', value: '' }); set('filter', f.filter); rerender(); } }));
      };
      rerender();
      return h('div', { class: 'pc-field' },
        h('label', 'Take this way when'),
        select([['all', 'every condition holds'], ['any', 'any condition holds']], f.filter.match || 'all', (v) => { f.filter.match = v; set('filter', f.filter); }),
        h('div', { style: 'margin-top:8px' }, box));
    }

    // ── checking and running ────────────────────────────────────────────────
    async function check() {
      try {
        const r = await ctx.api.post('/api/v4/process/validate', { process: P });
        problems = r.problems;
        draw(); showSide(); showProblems();
        toast(problems.length ? `${problems.filter((p) => p.severity === 'error').length} problem(s), ${problems.filter((p) => p.severity === 'warning').length} thing(s) to look at` : 'Nothing wrong found', problems.some((p) => p.severity === 'error') ? 'warn' : 'ok', 3500);
      } catch (e) { toast(e.message, 'err', 6000); }
    }
    function showProblems() {
      mount(bottomBody);
      if (!problems.length) return void putBottom(h('div', { class: 'small muted' }, 'Nothing wrong found in this diagram.'));
      putBottom(table([
        { label: '', render: (p) => (p.severity === 'error' ? tag('must fix', 'orange') : tag('look at', '')) },
        { label: 'Element', render: (p) => nameOf(p.id) },
        { label: 'What', render: (p) => p.message },
      ], problems, { onRow: (p) => { const n = P.nodes.find((x) => x.id === p.id); if (n) { selected = n.id; selectedFlow = null; draw(); showSide(); } } }));
      return undefined;
    }

    async function run(dry) {
      const variables = h('textarea', { class: 'input mono', style: 'width:100%;min-height:90px', value: JSON.stringify(P.variables || {}, null, 2) });
      const messages = h('textarea', { class: 'input mono', style: 'width:100%;min-height:60px', value: '{}' });
      const answers = h('textarea', { class: 'input mono', style: 'width:100%;min-height:60px', value: '{}' });
      const go = async (close) => {
        let body;
        try { body = { process: P, variables: JSON.parse(variables.value || '{}'), messages: JSON.parse(messages.value || '{}'), answers: JSON.parse(answers.value || '{}'), dryRun: dry }; }
        catch (e) { toast(`Not valid JSON: ${e.message}`, 'err', 5000); return; }
        close();
        runBtn.disabled = true; mount(runBtn, spinner(), ' Running');
        mount(bottomBody, h('div', { class: 'row gap4' }, spinner(), dry ? 'Walking the process…' : 'Running…'));
        const startedAt = Date.now();
        try {
          runState = await ctx.api.post('/api/v4/process/run', body);
          draw(); showRun(Date.now() - startedAt, dry);
          if (!dry) ctx.recordRun({ name: P.name, kind: 'process', source: 'process', status: runState.status === 'completed' ? 'succeeded' : runState.status === 'failed' ? 'failed' : 'running', startedAt: new Date(startedAt).toISOString(), durationMs: Date.now() - startedAt, backend: 'BPMN process', summary: `${runState.steps} steps, ended as ${runState.status}`, result: { variables: runState.variables }, tags: ['process'] });
        } catch (e) { runState = null; mount(bottomBody, alertBox('err', e.message)); }
        finally { runBtn.disabled = false; mount(runBtn, icon('play'), 'Run'); }
      };
      modal({
        title: dry ? 'Walk through the process' : 'Run the process',
        body: h('div',
          h('div', { class: 'small muted', style: 'margin-bottom:10px' }, dry
            ? 'Nothing is really done: every step is recorded as it would run, so you can see which way the tokens go.'
            : 'Steps run for real: Python runs, addresses are called, and a hardware step sends your circuit to IBM.'),
          h('div', { class: 'pc-field' }, h('label', 'Starting variables (JSON)'), variables),
          h('div', { class: 'pc-field' }, h('label', 'Messages waiting (JSON)'), messages, h('div', { class: 'small muted' }, 'A message event with a matching name is given this, instead of waiting.')),
          h('div', { class: 'pc-field' }, h('label', 'Answers to user tasks (JSON)'), answers, h('div', { class: 'small muted' }, 'For example {"Approve": {"approved": true}} with the step\u2019s id.'))),
        actions: [{ label: 'Cancel' }, { label: dry ? 'Walk it' : 'Run', kind: 'primary', onClick: (close) => go(close) }],
      });
    }

    function showRun(ms, dry) {
      mount(bottomBody);
      const r = runState;
      const colour = r.status === 'completed' ? 'green' : r.status === 'failed' ? 'orange' : '';
      putBottom(h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
        tag(r.status, colour), tag(`${r.steps} steps`, ''), tag(fmtMs(ms), ''), dry ? tag('nothing was really done', 'orange') : null,
        r.waiting && r.waiting.length ? tag(`waiting on ${r.waiting.map((w) => nameOf(w.id)).join(', ')}`, 'orange') : null,
        h('span', { style: 'margin-left:auto' }, btn('Variables', { sm: true, onClick: () => modal({ title: 'Variables when the run stopped', body: h('pre', { class: 'mono small', style: 'max-height:50vh;overflow:auto' }, JSON.stringify(r.variables, null, 2)), actions: [{ label: 'Close' }] }) }))));
      putBottom(h('div', { class: 'pc-trace' }, ...r.trace.map((t) => h('div', { class: ['pc-trace-line', t.kind === 'failed' || t.state === 'failed' ? 'is-failed' : '', t.simulated ? 'is-sim' : ''].filter(Boolean).join(' ') },
        h('span', { class: 'pc-kind' }, t.kind === 'task' ? t.state || 'task' : t.kind),
        h('span', { style: 'min-width:170px' }, t.kind === 'flow' ? `${nameOf(t.from)} → ${nameOf(t.to)}` : t.name || nameOf(t.id) || ''),
        h('span', { class: 'muted' }, t.message || t.label || '')))));
      if (r.problems && r.problems.length) putBottom(h('div', { class: 'small muted', style: 'margin-top:10px' }, `${r.problems.length} thing(s) to look at: `, r.problems.map((p) => `${nameOf(p.id)} — ${p.message}`).join(' · ')));
    }

    // ── files ───────────────────────────────────────────────────────────────
    async function importBpmn() {
      const input = h('input', { type: 'file', accept: '.bpmn,.xml,.bpmn20.xml,application/xml,text/xml' });
      input.onchange = async () => {
        const file = input.files[0];
        if (!file) return;
        try {
          const xml = await file.text();
          const r = await ctx.api.post('/api/v4/process/import', { xml });
          edit(() => { P = r.process; title.value = P.name; selected = selectedFlow = null; runState = null; problems = []; });
          fit();
          showSide();
          toast(`${P.nodes.length} elements from ${file.name}${P.notes && P.notes.length ? `; ${P.notes.length} thing(s) could not be placed` : ''}`, 'ok', 5000);
          if (P.notes && P.notes.length) mount(bottomBody, h('div', { class: 'small' }, h('strong', 'When this file was opened:'), ...P.notes.map((n) => h('div', { class: 'muted' }, n))));
        } catch (e) { toast(e.message, 'err', 8000); }
      };
      input.click();
    }
    async function exportMenu() {
      try {
        const [{ xml }, { rust, cargoToml }] = await Promise.all([
          ctx.api.post('/api/v4/process/xml', { process: P }),
          ctx.api.post('/api/v4/process/rust', { process: P }),
        ]);
        const view = h('pre', { class: 'mono small', style: 'max-height:40vh;overflow:auto' }, xml.slice(0, 4000) + (xml.length > 4000 ? '\n…' : ''));
        let mode = 'bpmn';
        const switchTo = (next) => {
          mode = next;
          const text = next === 'rust' ? rust : xml;
          view.textContent = text.slice(0, 5000) + (text.length > 5000 ? '\n…' : '');
        };
        const m = modal({
          title: 'Export this process',
          wide: true,
          body: h('div',
            h('div', { class: 'row gap4', style: 'margin-bottom:8px' },
              btn('BPMN 2.0 XML', { sm: true, onClick: () => switchTo('bpmn') }),
              btn('Rust (Flowable-style)', { sm: true, onClick: () => switchTo('rust') }),
              btn('Packages & Crates docs', { sm: true, kind: 'ghost', onClick: () => { m.close(); ctx.nav('packages'); } })),
            h('div', { class: 'small muted', style: 'margin-bottom:8px' }, 'BPMN 2.0 opens in bpmn.io or Camunda Modeler; Rust (Flowable-style) compiles standalone with rustc and invokes sqv-engine.'),
            view),
          actions: [
            { label: 'Copy', onClick: () => navigator.clipboard.writeText(mode === 'rust' ? rust : xml).then(() => toast('Copied', 'ok', 1500)) },
            { label: 'Download .json', onClick: () => download(`${P.name.replace(/[^\w -]/g, '')}.bpmn.json`, JSON.stringify(P, null, 2), 'application/json') },
            { label: 'Download .rs', onClick: () => download(`${P.name.replace(/[^\w -]/g, '') || 'workflow'}.rs`, rust, 'text/plain') },
            { label: 'Download Cargo.toml', onClick: () => download('Cargo.toml', cargoToml, 'text/plain') },
            { label: 'Download .bpmn', kind: 'primary', onClick: () => download(`${P.name.replace(/[^\w -]/g, '')}.bpmn`, xml, 'application/xml') },
          ],
        });
      } catch (e) { toast(e.message, 'err', 6000); }
    }
    function openDmnModal() {
      const qIn = h('input', { class: 'input', type: 'number', value: '50', style: 'width:100px' });
      const fIn = h('input', { class: 'input', type: 'number', step: '0.01', value: '0.93', style: 'width:100px' });
      const bIn = h('input', { class: 'input', type: 'number', value: '2', style: 'width:100px' });
      const resBox = h('div', { style: 'margin-top:10px' });
      const runDmn = () => {
        const ev = evaluateDmnTable(SAMPLE_QPU_ROUTING_DMN, { qubits: +qIn.value, fidelity: +fIn.value, budgetUsd: +bIn.value });
        mount(resBox,
          ev.output ? alertBox('ok', h('strong', `Matched Rule #${ev.output.ruleIndex}: `), `${ev.output.target} — ${ev.output.action}`) : alertBox('warn', 'No rule matched.'),
          table([
            { label: '#', render: (r) => (ev.output && ev.output.ruleIndex === r._idx ? tag(`#${r._idx} ✓`, 'green') : String(r._idx)) },
            { label: 'qubits', mono: true, render: (r) => r.when.qubits },
            { label: 'fidelity', mono: true, render: (r) => r.when.fidelity },
            { label: 'budgetUsd', mono: true, render: (r) => r.when.budgetUsd },
            { label: '→ target', render: (r) => tag(r.then.target, 'blue') },
            { label: '→ action', render: (r) => r.then.action },
          ], SAMPLE_QPU_ROUTING_DMN.rules.map((r, idx) => ({ ...r, _idx: idx + 1 })), { compact: true }));
      };
      runDmn();
      modal({
        title: `DMN 1.3 Decision Table — ${SAMPLE_QPU_ROUTING_DMN.name}`,
        wide: true,
        body: h('div',
          h('div', { class: 'small muted', style: 'margin-bottom:8px' }, 'FEEL range & comparison rules (`Hit Policy: FIRST`) for automated quantum hardware dispatch and fallback governance.'),
          h('div', { class: 'row gap8', style: 'flex-wrap:wrap;align-items:flex-end' },
            field('qubits', qIn), field('fidelity', fIn), field('budgetUsd', bIn),
            btn('Evaluate Rules', { icon: 'play', kind: 'primary', onClick: runDmn })),
          resBox),
        actions: [{ label: 'Close' }],
      });
    }
    async function saveToWorkspace() {
      const name = await promptDialog('Save the process', 'File name in your workspace', `${P.name}.bpmn.json`, 'Save');
      if (!name) return;
      try { await ctx.api.post('/api/v4/ws/write', { path: name, content: JSON.stringify(P, null, 2), overwrite: true }); toast(`Saved as ${name}`, 'ok', 2500); }
      catch (e) { toast(e.message, 'err', 6000); }
    }
    async function openFromWorkspace() {
      let files = [];
      try { const tree = await ctx.ws.tree(); files = (tree.entries || []).filter((e) => e.type === 'file' && e.path.endsWith('.bpmn.json')).map((e) => e.path); }
      catch (e) { toast(e.message, 'err', 6000); return; }
      if (!files.length) { toast('No saved processes yet. "Save" puts one in your workspace.', 'warn', 5000); return; }
      const m = modal({
        title: 'Open a process',
        body: h('div', ...files.map((path) => h('div', { class: 'card pad', style: 'margin-bottom:6px;cursor:pointer', onclick: async () => {
          m.close();
          try {
            const file = await ctx.ws.read(path);
            const next = JSON.parse(file.content ?? file.text ?? '{}');
            if (!next.nodes) throw new Error('That file does not hold a process.');
            edit(() => { P = next; title.value = P.name || path; selected = selectedFlow = null; runState = null; problems = []; });
            fit();
            showSide();
          } catch (e) { toast(e.message, 'err', 6000); }
        } }, h('span', { class: 'mono small' }, path)))),
        actions: [{ label: 'Close' }],
      });
    }
    function examples() {
      const m = modal({
        title: 'Example processes',
        wide: true,
        body: h('div', { style: 'max-height:62vh;overflow:auto' }, ...EXAMPLES.map((ex) => h('div', { class: 'card pad', style: 'margin-bottom:8px;cursor:pointer', onclick: () => { edit(() => { P = ex.make(); title.value = P.name; selected = selectedFlow = null; runState = null; problems = []; }); fit(); showSide(); m.close(); } },
          h('div', { class: 'row gap4', style: 'align-items:center;margin-bottom:4px' },
            h('span', { style: 'font-weight:600' }, ex.name),
            ex.badge ? tag(ex.badge, 'accent') : null),
          h('div', { class: 'small muted' }, ex.about)))),
        actions: [{ label: 'Close' }],
      });
    }

    draw(); showSide();
    requestAnimationFrame(fit);
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  },
};

const SCRIPT_EXAMPLE = `# The process variables arrive as a dict called vars.
# Whatever you put in result becomes process variables.
total = vars["units"] * vars["price"]
result = {"total": total, "large": total > 1000}
`;

function starter() {
  return {
    version: 1, kind: 'bpmn', id: `Process_${Date.now().toString(36)}`, name: 'New process', variables: { amount: 1200 },
    nodes: [
      { id: 'start', type: 'startEvent', name: 'Request arrives', x: 80, y: 160, w: 36, h: 36, config: {} },
      { id: 'decide', type: 'exclusiveGateway', name: 'Large?', x: 260, y: 153, w: 50, h: 50, config: {} },
      { id: 'review', type: 'userTask', name: 'Review it', x: 420, y: 60, w: 120, h: 80, config: { fields: [{ name: 'approved', type: 'boolean' }] } },
      { id: 'auto', type: 'scriptTask', name: 'Handle automatically', x: 420, y: 240, w: 120, h: 80, config: { language: 'expression', code: 'amount', into: 'handled' } },
      { id: 'done', type: 'endEvent', name: 'Done', x: 640, y: 160, w: 36, h: 36, config: {} },
    ],
    flows: [
      { id: 'f1', kind: 'sequenceFlow', from: 'start', to: 'decide' },
      { id: 'f2', kind: 'sequenceFlow', from: 'decide', to: 'review', condition: 'amount > 1000' },
      { id: 'f3', kind: 'sequenceFlow', from: 'decide', to: 'auto', default: true },
      { id: 'f4', kind: 'sequenceFlow', from: 'review', to: 'done' },
      { id: 'f5', kind: 'sequenceFlow', from: 'auto', to: 'done' },
    ],
  };
}

const describe = (f) => {
  if (f.default) return 'otherwise';
  if (f.filter && (f.filter.conditions || []).length) return f.filter.conditions.filter((c) => c.variable).map((c) => `${c.variable} ${c.is || '='} ${c.value ?? ''}`.trim()).join(f.filter.match === 'any' ? ' or ' : ' and ');
  return f.condition || '';
};

/** Processes that show what the canvas can do, each one runnable as it stands. */
const EXAMPLES = [
  ...REALTIME_EXAMPLES,
  {
    name: 'Order approval',
    about: 'A gateway with a filter on one way out and "otherwise" on the other, a user task, and a rule table.',
    make: () => ({
      version: 1, kind: 'bpmn', id: 'Process_order', name: 'Order approval', variables: { amount: 2500, country: 'DE' },
      nodes: [
        { id: 'start', type: 'messageStartEvent', name: 'Order arrives', x: 60, y: 180, w: 36, h: 36, config: { message: 'order' } },
        { id: 'tier', type: 'businessRuleTask', name: 'Work out the tier', x: 150, y: 158, w: 120, h: 80, config: { rules: [{ name: 'large', when: 'amount >= 1000', then: { tier: 'gold', review: true } }, { name: 'small', when: 'amount > 0', then: { tier: 'standard', review: false } }], otherwise: { tier: 'unknown', review: true } } },
        { id: 'gate', type: 'exclusiveGateway', name: 'Needs review?', x: 330, y: 173, w: 50, h: 50, config: {} },
        { id: 'review', type: 'userTask', name: 'Approve the order', x: 440, y: 70, w: 120, h: 80, config: { fields: [{ name: 'approved', type: 'boolean' }] } },
        { id: 'ship', type: 'scriptTask', name: 'Book it', x: 620, y: 158, w: 120, h: 80, config: { language: 'expression', code: 'amount * 1.19', into: 'withTax' } },
        { id: 'end', type: 'endEvent', name: 'Booked', x: 800, y: 180, w: 36, h: 36, config: {} },
      ],
      flows: [
        { id: 'f1', kind: 'sequenceFlow', from: 'start', to: 'tier' },
        { id: 'f2', kind: 'sequenceFlow', from: 'tier', to: 'gate' },
        { id: 'f3', kind: 'sequenceFlow', from: 'gate', to: 'review', filter: { match: 'all', conditions: [{ variable: 'review', is: '=', value: true }] } },
        { id: 'f4', kind: 'sequenceFlow', from: 'gate', to: 'ship', default: true },
        { id: 'f5', kind: 'sequenceFlow', from: 'review', to: 'ship' },
        { id: 'f6', kind: 'sequenceFlow', from: 'ship', to: 'end' },
      ],
    }),
  },
  {
    name: 'Quantum decision in a business flow',
    about: 'A circuit runs on this computer, and what it gives back decides which way the process goes.',
    make: () => ({
      version: 1, kind: 'bpmn', id: 'Process_quantum', name: 'Quantum decision', variables: { budget: 50000 },
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Start', x: 60, y: 180, w: 36, h: 36, config: {} },
        { id: 'opt', type: 'quantumTask', name: 'Sample the model', x: 150, y: 158, w: 120, h: 80, config: { circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] }, shots: 2000, seed: 1, into: 'counts' } },
        { id: 'gate', type: 'exclusiveGateway', name: 'Clear answer?', x: 330, y: 173, w: 50, h: 50, config: {} },
        { id: 'act', type: 'scriptTask', name: 'Act on it', x: 440, y: 70, w: 120, h: 80, config: { language: 'expression', code: 'budget * counts_share', into: 'commit' } },
        { id: 'again', type: 'manualTask', name: 'Look at it by hand', x: 440, y: 250, w: 120, h: 80, config: {} },
        { id: 'end', type: 'endEvent', name: 'Done', x: 640, y: 180, w: 36, h: 36, config: {} },
      ],
      flows: [
        { id: 'f1', kind: 'sequenceFlow', from: 'start', to: 'opt' },
        { id: 'f2', kind: 'sequenceFlow', from: 'opt', to: 'gate' },
        { id: 'f3', kind: 'sequenceFlow', from: 'gate', to: 'act', condition: 'counts_share > 0.4' },
        { id: 'f4', kind: 'sequenceFlow', from: 'gate', to: 'again', default: true },
        { id: 'f5', kind: 'sequenceFlow', from: 'act', to: 'end' },
        { id: 'f6', kind: 'sequenceFlow', from: 'again', to: 'end' },
      ],
    }),
  },
  {
    name: 'Compile, then run on IBM hardware',
    about: 'A circuit is sampled here first; only if the simulator agrees does the process spend hardware time, with a timer on the wait.',
    make: () => ({
      version: 1, kind: 'bpmn', id: 'Process_ibm', name: 'Hardware run', variables: {},
      nodes: [
        { id: 'start', type: 'startEvent', name: 'Start', x: 60, y: 200, w: 36, h: 36, config: {} },
        { id: 'sim', type: 'quantumTask', name: 'Check on a simulator', x: 140, y: 178, w: 130, h: 80, config: { circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] }, shots: 4000, seed: 1, into: 'sim' } },
        { id: 'gate', type: 'exclusiveGateway', name: 'Worth the time?', x: 330, y: 193, w: 50, h: 50, config: {} },
        { id: 'hw', type: 'ibmTask', name: 'Run on IBM', x: 440, y: 100, w: 130, h: 80, config: { circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] }, shots: 1024, waitMinutes: 20, into: 'hardware' } },
        { id: 'slow', type: 'boundaryTimerEvent', name: 'Took too long', x: 487, y: 162, w: 36, h: 36, attachedTo: 'hw', config: { timer: 'PT20M' } },
        { id: 'compare', type: 'scriptTask', name: 'Compare the two', x: 640, y: 100, w: 130, h: 80, config: { language: 'python', code: 'sim = vars["sim"]\nhw = vars["hardware"]\nkeys = set(sim) | set(hw)\ntotal_sim = sum(sim.values()) or 1\ntotal_hw = sum(hw.values()) or 1\ngap = max(abs(sim.get(k, 0) / total_sim - hw.get(k, 0) / total_hw) for k in keys)\nresult = {"largest_gap": gap}\n' } },
        { id: 'later', type: 'endEvent', name: 'Come back later', x: 640, y: 260, w: 36, h: 36, config: {} },
        { id: 'end', type: 'endEvent', name: 'Compared', x: 830, y: 122, w: 36, h: 36, config: {} },
        { id: 'skip', type: 'endEvent', name: 'Not worth it', x: 440, y: 300, w: 36, h: 36, config: {} },
      ],
      flows: [
        { id: 'f1', kind: 'sequenceFlow', from: 'start', to: 'sim' },
        { id: 'f2', kind: 'sequenceFlow', from: 'sim', to: 'gate' },
        { id: 'f3', kind: 'sequenceFlow', from: 'gate', to: 'hw', condition: 'sim_share > 0.3' },
        { id: 'f4', kind: 'sequenceFlow', from: 'gate', to: 'skip', default: true },
        { id: 'f5', kind: 'sequenceFlow', from: 'hw', to: 'compare' },
        { id: 'f6', kind: 'sequenceFlow', from: 'compare', to: 'end' },
        { id: 'f7', kind: 'sequenceFlow', from: 'slow', to: 'later' },
      ],
    }),
  },
];
