/**
 * The assistant panel: build a flow from a description or from code, repair one, or have the screen
 * explained. It uses the user's own model key and sends nothing until a button is pressed.
 */
import { h, btn, icon, seg, mount, toast, spinner, alertBox, tag } from './ui.js';

const MODES = [['build', 'Build'], ['code', 'From code'], ['fix', 'Fix'], ['explain', 'Explain']];
const HINTS = {
  build: 'For example: read sales.csv, keep the rows from 2026, total the amount by region and draw a bar chart.',
  code: 'Paste Python, SQL or OpenQASM. Each step becomes a block where one fits.',
  fix: 'What goes wrong? Leave empty to fix whatever the check finds.',
  explain: 'What should be explained? Leave empty to explain this page or flow.',
};

export function createAgentPanel(ctx, { pageTitle }) {
  let el = null, stop = null, mode = 'build', runNumber = 0, result = null;
  const input = h('textarea', { class: 'input ag-input', rows: 6, spellcheck: 'false', 'aria-label': 'What the assistant should do' });
  const who = h('div', { class: 'ag-who small muted' });
  const options = h('div', { class: 'ag-options' });
  const log = h('div', { class: 'ag-log', 'aria-live': 'polite' });
  const out = h('div', { class: 'ag-out' });
  const live = h('input', { type: 'checkbox', checked: ctx.store.get('agent.live', true), onchange: () => ctx.store.set('agent.live', live.checked) });
  const rows = h('input', { type: 'checkbox' });
  const screen = h('input', { type: 'checkbox' });
  const goBtn = btn('Go', { icon: 'wand', kind: 'primary', onClick: () => go() });
  const stopBtn = btn('Stop', { icon: 'stop', kind: 'danger', onClick: () => stop?.abort() }); stopBtn.hidden = true;
  const modes = h('div');

  const host = () => ctx.agentHost || null;            // the flow canvas offers one while it is open
  const tick = (box, text, note) => h('label', { class: 'ag-tick' }, box, h('span', {}, text, note ? h('span', { class: 'small muted' }, ` ${note}`) : null));

  function drawOptions() {
    mount(modes, seg(MODES, mode, (m) => { mode = m; drawOptions(); }));
    input.placeholder = HINTS[mode];
    goBtn.lastChild.textContent = { build: 'Build it', code: 'Turn into a flow', fix: 'Fix the flow', explain: 'Explain' }[mode];
    mount(options,
      mode !== 'explain' && host() ? tick(live, 'Show drafts on the canvas as they are made') : null,
      mode !== 'explain' ? tick(rows, 'Share sample rows', '(up to 5 rows of each block’s output go to the model)') : null,
      mode === 'explain' ? tick(screen, 'Send the text on this page', '(everything visible in the main area)') : null,
      h('div', { class: 'small muted' }, `Sent to the model: what you type${host() ? ', the flow on the canvas' : ''}${mode === 'explain' ? ' and the page name' : ''}. Nothing is sent before you press the button.`));
  }

  async function drawWho() {
    mount(who, 'Checking…');
    try {
      const info = await ctx.api.get('/api/v4/agent/providers');
      const p = info.providers.find((x) => x.id === info.active);
      mount(who, p ? h('span', {}, 'Using ', h('strong', {}, p.label), ` · ${p.model}`) : h('span', {}, 'No model is set up yet. '),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => ctx.nav('settings') }, p ? 'Change' : 'Add a key in Settings'));
      goBtn.disabled = !p;
    } catch (e) { mount(who, e.message); }
  }

  const line = (text, tone) => { log.appendChild(h('div', { class: ['ag-line', tone] }, text)); log.scrollTop = log.scrollHeight; };

  function canvasApply(flow, label) {
    const c = host();
    if (!c) return false;
    c.apply(flow, label);
    return true;
  }

  function showResult(r, label) {
    result = r;
    if (r.text !== undefined) {
      mount(out, r.unfinished ? alertBox('warn', 'The model stopped without handing in a flow.') : null, h('div', { class: 'ag-text' }, r.text || 'The model gave no answer.'));
      return;
    }
    const put = () => {
      if (canvasApply(r.flow, label)) toast('On the canvas. Ctrl+Z takes it back.', 'ok');
      else { ctx.store.set('handoff.flow', { flow: r.flow }); ctx.nav('flow'); }
    };
    const onCanvas = live.checked && Boolean(host());
    if (onCanvas) canvasApply(r.flow, label);
    const names = new Map((r.steps || []).map((s) => [s.id, s.why]));
    mount(out,
      h('div', { class: 'ag-title' }, r.flow.name, tag(`${r.flow.nodes.length} blocks`, 'blue')),
      h('div', { class: 'ag-text' }, r.explanation),
      r.cautions?.length ? alertBox('warn', `Check before you run: ${r.cautions.map((c) => `${c.name} (${c.id})`).join(', ')} can write, send, run code or cost money.`) : null,
      names.size ? h('ol', { class: 'ag-steps' }, (r.steps || []).map((s) => h('li', {}, h('button', { type: 'button', class: 'ag-link', onclick: () => host()?.show(s.id) }, `${s.id} · ${s.type}`), ` ${s.why}`))) : null,
      h('div', { class: 'row gap4' }, btn(onCanvas ? 'Put on the canvas again' : host() ? 'Put on the canvas' : 'Open on the canvas', { icon: 'flow', kind: onCanvas ? 'ghost' : 'primary', onClick: put })),
      h('div', { class: 'small muted' }, 'Nothing has been run for real. Read it, then press Run.'));
  }

  async function go() {
    if (stop) return;
    const label = `Assistant ${++runNumber}`, c = host();
    const flow = c ? c.flow() : null, request = input.value.trim();
    const body = { mode, request, flow: flow?.nodes?.length ? flow : undefined, shareRows: rows.checked };
    if (mode === 'explain') {
      const selected = c?.selected() || [];
      body.page = [`Page: ${pageTitle()}`, selected.length ? `Selected blocks: ${selected.join(', ')}` : '', screen.checked ? document.querySelector('#content').innerText.slice(0, 20000) : ''].filter(Boolean).join('\n');
    }
    stop = new AbortController();
    mount(log); mount(out); result = null;
    goBtn.disabled = true; stopBtn.hidden = false;
    const busy = h('div', { class: 'ag-busy small muted' }, spinner(), h('span', {}, 'Starting…'));
    log.before(busy);
    const say = (text) => { busy.lastChild.textContent = text; };
    let tokens = '';
    try {
      await ctx.api.lines('/api/v4/agent/run', body, (e) => {
        if (e.event === 'start') say(`Asking ${e.provider}…`);
        else if (e.event === 'thinking') say(`Step ${e.turn}: waiting for the model…${tokens}`);
        else if (e.event === 'usage') tokens = ` (${e.input.toLocaleString()} tokens in, ${e.output.toLocaleString()} out)`;
        else if (e.event === 'tool') line(e.summary, e.failed ? 'bad' : '');
        else if (e.event === 'say') { if (body.mode !== 'explain') line(e.text, 'note'); }   // an explanation is shown once, below
        else if (e.event === 'draft') { if (live.checked && mode !== 'explain') canvasApply(e.flow, label); }
        else if (e.event === 'done') { showResult(e, label); line(`Finished${tokens}`, 'good'); }
        else if (e.event === 'failed') mount(out, alertBox('err', e.error));
      }, stop.signal);
    } catch (e) {
      if (stop.signal.aborted) line('Stopped', 'bad');
      else mount(out, alertBox('err', e.message));
    } finally {
      busy.remove(); stop = null; goBtn.disabled = false; stopBtn.hidden = true;
    }
  }

  function open() {
    if (!el) {
      el = h('aside', { class: 'ag-panel', 'aria-label': 'Assistant' },
        h('div', { class: 'ag-head' }, icon('wand', 16), h('strong', {}, 'Assistant'), h('span', { class: 'ag-grow' }), btn('', { icon: 'x', kind: 'ghost', title: 'Close  (Ctrl+J)', onClick: () => close() })),
        h('div', { class: 'ag-body' }, who, modes, input, options, h('div', { class: 'row gap4' }, goBtn, stopBtn), log, out));
      input.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!goBtn.disabled) go(); } });
      el.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    }
    const shell = document.querySelector('#shell');
    shell.appendChild(el);
    shell.classList.add('ag-open');
    drawOptions(); drawWho();
    input.focus();
  }
  function close() { el?.remove(); document.querySelector('#shell').classList.remove('ag-open'); }
  const isOpen = () => Boolean(el?.isConnected);
  /** The page changed: what can be offered changes with it. */
  const refresh = () => { if (isOpen()) { drawOptions(); drawWho(); } };

  return { open, close, refresh, toggle: () => (isOpen() ? close() : open()), get result() { return result; } };
}
