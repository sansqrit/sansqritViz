/** Tutorials: short lessons whose checks run the reader's own circuit on the simulator. */
import { h, btn, mount, alertBox, tag, markdown, css } from '../ui.js';
import { circuitPreview } from '../circuit_canvas.js';
import { LESSONS, checkLesson } from '../lessons.js';

css('learn', `.learn{display:grid;grid-template-columns:230px minmax(0,1fr);gap:16px}.learn nav button{display:block;width:100%;text-align:left;margin-bottom:4px}
.learn textarea{width:100%;min-height:150px;font-family:var(--mono,monospace);font-size:12px}@media(max-width:900px){.learn{grid-template-columns:1fr}}`);

export default {
  async mount(el, ctx) {
    const [qasm, sv, circuit] = await Promise.all([ctx.core('qasm'), ctx.core('statevector'), ctx.core('circuit')]);
    const done = ctx.store.get('learn.done', {});
    let current = ctx.store.get('learn.current', LESSONS[0].id);
    const list = h('nav'), body = h('div');
    function render() {
      const L = LESSONS.find(x => x.id === current) || LESSONS[0];
      mount(list, LESSONS.map((x, i) => btn(`${done[x.id] ? '✓ ' : ''}${i + 1}. ${x.title}`, { kind: x.id === L.id ? 'primary' : 'ghost', onClick: () => { current = x.id; ctx.store.set('learn.current', current); render(); } })));
      const code = h('textarea', { class: 'input', spellcheck: 'false' }, L.starter);
      const out = h('div');
      const tryRun = () => {
        try {
          const c = qasm.fromQasm(code.value);
          const json = typeof c.toJSON === 'function' ? c.toJSON() : c;
          const r = checkLesson(L, json, { sv, circuit });
          const probs = r.probabilities.map((p, i) => [i.toString(2).padStart(json.qubits, '0'), p]).filter(([, p]) => p > 1e-9);
          if (r.ok) { done[L.id] = true; ctx.store.set('learn.done', done); }
          mount(out, alertBox(r.ok ? 'ok' : 'warn', r.message), circuitPreview(json),
            h('div', { class: 'small', style: 'margin-top:8px' }, 'Probabilities: ', probs.slice(0, 16).map(([k, p]) => tag(`|${k}⟩ ${p.toFixed(3)}`))));
          if (r.ok) list.children[LESSONS.indexOf(L)].textContent = `✓ ${LESSONS.indexOf(L) + 1}. ${L.title}`;
        } catch (e) { mount(out, alertBox('err', e.message)); }
      };
      mount(body, h('div', { class: 'card', style: 'padding:16px' }, h('h2', L.title), h('div', { html: markdown(L.text) }), h('p', h('b', 'Your task: '), L.task), code,
        h('div', { class: 'row gap4', style: 'margin:8px 0' }, btn('Check my circuit', { icon: 'play', kind: 'primary', onClick: tryRun }),
          btn('Show a solution', { onClick: () => { code.value = L.solution; } }),
          btn('Open in Composer', { icon: 'circuit', onClick: () => { try { const c = qasm.fromQasm(code.value); ctx.store.set('handoff', { circuit: c.toJSON ? c.toJSON() : c, params: {}, from: 'learn', at: Date.now() }); ctx.nav('composer', { from: 'learn' }); } catch (e) { mount(out, alertBox('err', e.message)); } } })), out));
    }
    el.append(h('div', { class: 'page-head' }, h('h1', 'Tutorials')), h('div', { class: 'page-scroll' }, h('div', { class: 'learn' }, list, body)));
    render();
  },
};
