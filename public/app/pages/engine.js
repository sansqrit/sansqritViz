// Every native (Rust) operation, runnable with its example or your own input.
import { h, btn, field, select, table, mount as render, alertBox, spinner, tag, fmtMs, css } from '../ui.js';
import { card, page } from '../pickers.js';

css('engine', `.eng-grid{display:grid;grid-template-columns:minmax(240px,300px) 1fr;gap:16px;align-items:start}
.eng-list{max-height:70vh;overflow:auto}.eng-list button{display:block;width:100%;text-align:left;background:none;border:0;padding:5px 8px;border-radius:4px;cursor:pointer;color:inherit;font:inherit}
.eng-list button:hover,.eng-list button.active{background:var(--hover,rgba(127,127,127,.14))}.eng-list h4{margin:10px 8px 4px;font-size:11px;text-transform:uppercase;opacity:.65}
.eng-grid textarea{width:100%;min-height:150px;font-family:var(--mono,monospace);font-size:12px}.eng-out{max-height:50vh;overflow:auto;font-size:12px;white-space:pre-wrap;word-break:break-word}
@media (max-width:800px){.eng-grid{grid-template-columns:1fr}}`);

export default {
  async mount(el, ctx, params) {
    const body = h('div', spinner('Loading operations…'));
    render(el, page('Native Engine', 'Operations implemented in Rust. They run on this computer; inputs are not sent anywhere else.', body));
    let ops;
    try { ops = (await ctx.api.get('/api/v4/engine')).operations; } catch (e) { render(body, alertBox('err', e.message)); return () => {}; }

    const list = h('div', { class: 'eng-list card pad' }), detail = h('div');
    const filter = h('input', { class: 'input', type: 'search', style: 'width:100%;margin-bottom:8px', placeholder: `Search ${ops.length} operations or a catalog ID` });
    let current = ops.find(o => o.name === params?.[0]) || ops[0];

    function drawList() {
      const q = filter.value.trim().toLowerCase();
      const hit = ops.filter(o => !q || `${o.name} ${o.summary} ${o.group} ${o.ids.join(' ')} ${o.partial.join(' ')}`.toLowerCase().includes(q));
      const groups = [...new Set(hit.map(o => o.group))];
      render(list, groups.map(g => h('div', h('h4', g), hit.filter(o => o.group === g).map(o => h('button', { type: 'button', class: o === current && 'active', onclick: () => { current = o; drawList(); drawDetail(); } }, o.name.replace(/_/g, ' '))))), !hit.length && h('p', { class: 'muted small' }, 'Nothing matches.'));
    }
    function drawDetail() {
      const op = current;
      const input = h('textarea', { class: 'input', spellcheck: 'false', 'aria-label': 'Input JSON' });
      input.value = JSON.stringify(op.example, null, 2);
      const out = h('div');
      const run = async () => {
        let args;
        try { args = JSON.parse(input.value); } catch (e) { return render(out, alertBox('err', `Input is not valid JSON: ${e.message}`)); }
        render(out, spinner('Running…'));
        const t = performance.now();
        try {
          const { result } = await ctx.api.post(`/api/v4/engine/${op.name}`, args);
          render(out, h('div', { class: 'small muted' }, `Finished in ${fmtMs(performance.now() - t)} including the round trip.`), views(result), h('pre', { class: 'eng-out card pad' }, JSON.stringify(result, null, 2)));
        } catch (e) { render(out, alertBox('err', e.message)); }
      };
      render(detail, card(op.name.replace(/_/g, ' '),
        h('p', op.summary),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:8px' }, op.ids.map(i => tag(i, 'green')), op.partial.map(i => tag(`${i} (partial)`))),
        field('Input (JSON)', input),
        h('div', { class: 'row gap4' }, btn('Run', { kind: 'primary', icon: 'play', onClick: run }), btn('Reset example', { onClick: () => { input.value = JSON.stringify(op.example, null, 2); } })),
        out));
    }
    // A table for any list of flat records in the result.
    function views(result) {
      return Object.entries(result || {}).filter(([, v]) => Array.isArray(v) && v.length && v.length <= 200 && v.every(r => r && typeof r === 'object' && !Array.isArray(r) && Object.values(r).every(x => x === null || typeof x !== 'object'))).slice(0, 3).map(([k, v]) => {
        const cols = Object.keys(v[0]);
        return h('div', { style: 'margin:8px 0' }, h('h4', k.replace(/_/g, ' ')), table(cols.map(c => ({ key: c, label: c.replace(/_/g, ' ') })), v));
      });
    }
    filter.addEventListener('input', drawList);
    render(body, h('div', { class: 'eng-grid' }, h('div', filter, list), detail));
    drawList(); drawDetail();
    return () => {};
  },
};
