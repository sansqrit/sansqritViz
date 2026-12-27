/**
 * Tutorials (`#/learn`) — Complete, kid-friendly, multi-level nested documentation portal
 * covering every tab, every block, Matrix Engine, handover docs, BPMN, Rust Packages,
 * 500 quantum use cases, 14 offline SVG diagrams, and 10 live interactive QASM circuit lessons.
 */
import { h, btn, mount, alertBox, tag, markdown, esc, css } from '../ui.js';
import { circuitPreview } from '../circuit_canvas.js';
import { LESSONS, checkLesson } from '../lessons.js';
import { DIAGRAMS } from '../docs/diagrams.js';
import { STATIC_ARTICLES } from '../docs/articles.js';
import { buildDynamicBlockArticles } from '../docs/block_guides.js';

css('learn', `
.tut-shell{display:grid;grid-template-columns:300px minmax(0,1fr);gap:16px;align-items:start}
.tut-nav{position:sticky;top:0;max-height:calc(100vh - 130px);overflow:auto;padding-right:6px}
.tut-sec{margin-bottom:6px;border:1px solid var(--border);border-radius:8px;background:var(--bg)}
.tut-sec>summary{cursor:pointer;font-weight:700;font-size:12.5px;padding:7px 10px;user-select:none;list-style:none}
.tut-sec>summary::-webkit-details-marker{display:none}
.tut-sub{margin:2px 6px 6px 10px;border-left:2px solid var(--border);padding-left:6px}
.tut-sub>summary{cursor:pointer;font-weight:600;font-size:12px;color:var(--muted);padding:4px 4px;user-select:none}
.tut-item{display:block;width:100%;text-align:left;padding:5px 8px;margin:1px 0;border:0;border-radius:6px;background:transparent;color:var(--fg);font-size:12px;cursor:pointer;line-height:1.35}
.tut-item:hover{background:var(--bg2)}
.tut-item.active{background:var(--accent-bg,#dbeafe);color:var(--accent,#1d4ed8);font-weight:700}
.tut-art{padding:22px 26px;max-width:920px}
.tut-crumb{font-size:12px;color:var(--muted);margin-bottom:6px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.tut-analogy{background:var(--accent-bg,#eff6ff);border:1px solid var(--accent-bd,#bfdbfe);border-radius:10px;padding:12px 14px;margin:12px 0;font-size:13.5px}
.tut-try{background:var(--ok-bg,#f0fdf4);border:1px solid var(--ok-bd,#bbf7d0);border-radius:10px;padding:10px 14px;margin:14px 0;font-size:13px}
.tut-fig{margin:16px 0;padding:8px;border-radius:10px;background:var(--bg)}
.tut-fig figcaption{font-size:11.5px;color:var(--muted);text-align:center;margin-top:6px}
.tut-toc{border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin:10px 0 14px;background:var(--bg2);font-size:12px}
.tut-body h2{margin-top:20px;margin-bottom:6px;font-size:18px;border-bottom:1px solid var(--border);padding-bottom:4px}
.tut-body h3{margin-top:14px;margin-bottom:4px;font-size:14.5px}
.tut-body ul,.tut-body ol{padding-left:22px}
.tut-body code{font-family:var(--mono,monospace);font-size:12px;background:var(--bg2);padding:1px 4px;border-radius:4px}
.tut-code{width:100%;min-height:150px;font-family:var(--mono,monospace);font-size:12px}
.tut-pager{display:flex;justify-content:space-between;gap:8px;margin-top:20px;padding-top:14px;border-top:1px solid var(--border);flex-wrap:wrap}
@media(max-width:960px){.tut-shell{grid-template-columns:1fr}.tut-nav{position:static;max-height:360px}}
`);

function extractToc(md) {
  return String(md || '').split('\n')
    .filter((l) => /^#{2,3}\s+/.test(l))
    .map((l) => ({ level: l.startsWith('###') ? 3 : 2, text: l.replace(/^#{2,3}\s+/, '').trim() }));
}

function inlineHtml(text) {
  return esc(String(text || ''))
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
}

function sectionOrder(sec) {
  const m = /^(\d+)\./.exec(String(sec || ''));
  return m ? Number(m[1]) : 999;
}

function shortLabel(s, max = 34) {
  const clean = String(s || '').replace(/`/g, '').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 16 ? cut.slice(0, sp) : cut).trim()}…`;
}

export default {
  async mount(el, ctx) {
    const [qasm, sv, circuit] = await Promise.all([ctx.core('qasm'), ctx.core('statevector'), ctx.core('circuit')]);
    let dynamicArticles = [];
    try {
      const cat = await ctx.flow.catalog();
      dynamicArticles = buildDynamicBlockArticles(cat);
    } catch { /* catalog optional if offline */ }

    const ALL = [...STATIC_ARTICLES, ...dynamicArticles].sort((a, b) => sectionOrder(a.section) - sectionOrder(b.section));
    const done = ctx.store.get('learn.done', {});
    let currentId = ctx.store.get('learn.currentArticle', ALL[0].id);
    if (!ALL.some((a) => a.id === currentId)) currentId = ALL[0].id;
    let query = '';

    const headStats = h('span', { class: 'small muted' }, '');
    const searchIn = h('input', { class: 'input', type: 'search', placeholder: `Search ${ALL.length} articles, tabs, blocks…`, style: 'width:100%;margin-bottom:8px' });
    const treeWrap = h('div');
    const navPane = h('nav', { class: 'tut-nav' }, searchIn, treeWrap);
    const bodyPane = h('div');

    function updateStats() {
      const readCount = ALL.filter((a) => done[a.id] || (a.lessonId && done[a.lessonId])).length;
      headStats.textContent = `${ALL.length} detailed articles · ${Object.keys(DIAGRAMS).length} SVG diagrams · 10 live labs · ${readCount}/${ALL.length} read`;
    }

    function openArticle(id) {
      currentId = id;
      ctx.store.set('learn.currentArticle', id);
      renderTree();
      renderArticle();
      bodyPane.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    }

    function renderTree() {
      const q = query.trim().toLowerCase();
      const filtered = ALL.filter((a) => !q || `${a.section} ${a.sub} ${a.title} ${a.kidAnalogy} ${a.body} ${a.sourceDoc || ''}`.toLowerCase().includes(q));
      const grouped = new Map();
      for (const a of filtered) {
        if (!grouped.has(a.section)) grouped.set(a.section, new Map());
        const subMap = grouped.get(a.section);
        if (!subMap.has(a.sub)) subMap.set(a.sub, []);
        subMap.get(a.sub).push(a);
      }
      const curArt = ALL.find((a) => a.id === currentId);
      const secEls = [];
      for (const [sec, subMap] of grouped) {
        const isSecOpen = Boolean(q) || (curArt && curArt.section === sec);
        const subEls = [];
        for (const [sub, items] of subMap) {
          const isSubOpen = Boolean(q) || (curArt && curArt.section === sec && curArt.sub === sub);
          subEls.push(h('details', { class: 'tut-sub', open: isSubOpen },
            h('summary', `${sub} (${items.length})`),
            ...items.map((a) => {
              const ok = done[a.id] || (a.lessonId && done[a.lessonId]);
              return h('button', {
                type: 'button',
                class: `tut-item${a.id === currentId ? ' active' : ''}`,
                onclick: () => openArticle(a.id),
              }, `${ok ? '✓ ' : ''}${a.title.replace(/`/g, '')}`);
            })));
        }
        secEls.push(h('details', { class: 'tut-sec', open: isSecOpen },
          h('summary', `${sec}`),
          ...subEls));
      }
      mount(treeWrap, secEls.length ? secEls : h('div', { class: 'small muted', style: 'padding:8px' }, 'No matching articles.'));
      updateStats();
    }

    function renderInteractiveLesson(L) {
      const code = h('textarea', { class: 'input tut-code', spellcheck: 'false' }, L.starter);
      const out = h('div');
      const tryRun = () => {
        try {
          const c = qasm.fromQasm(code.value);
          const json = typeof c.toJSON === 'function' ? c.toJSON() : c;
          const r = checkLesson(L, json, { sv, circuit });
          const probs = r.probabilities.map((p, i) => [i.toString(2).padStart(json.qubits, '0'), p]).filter(([, p]) => p > 1e-9);
          if (r.ok) { done[L.id] = true; ctx.store.set('learn.done', done); renderTree(); }
          mount(out, alertBox(r.ok ? 'ok' : 'warn', r.message), circuitPreview(json),
            h('div', { class: 'small', style: 'margin-top:8px' }, 'Probabilities: ', probs.slice(0, 16).map(([k, p]) => tag(`|${k}⟩ ${p.toFixed(3)}`))));
        } catch (e) { mount(out, alertBox('err', e.message)); }
      };
      return h('div', { style: 'margin-top:14px' },
        markdown(L.text),
        h('p', h('b', 'Your Interactive Task: '), L.task),
        code,
        h('div', { class: 'row gap4', style: 'margin:8px 0;flex-wrap:wrap' },
          btn('Check my circuit', { icon: 'play', kind: 'primary', onClick: tryRun }),
          btn('Show a solution', { onClick: () => { code.value = L.solution; } }),
          btn('Open in Composer', { icon: 'circuit', onClick: () => { try { const c = qasm.fromQasm(code.value); ctx.store.set('handoff', { circuit: c.toJSON ? c.toJSON() : c, params: {}, from: 'learn', at: Date.now() }); ctx.nav('composer', { from: 'learn' }); } catch (e) { mount(out, alertBox('err', e.message)); } } })),
        out);
    }

    function renderArticle() {
      const idx = Math.max(0, ALL.findIndex((a) => a.id === currentId));
      const A = ALL[idx];
      const prev = idx > 0 ? ALL[idx - 1] : null;
      const next = idx < ALL.length - 1 ? ALL[idx + 1] : null;
      const toc = extractToc(A.body);
      const isRead = Boolean(done[A.id] || (A.lessonId && done[A.lessonId]));
      const L = A.lessonId ? LESSONS.find((x) => x.id === A.lessonId) : null;

      mount(bodyPane, h('article', { class: 'card tut-art' },
        h('div', { class: 'tut-crumb' },
          h('span', A.section), h('span', '›'), h('span', A.sub),
          A.sourceDoc ? tag(A.sourceDoc, 'blue') : null,
          isRead ? tag('✓ Read', 'green') : null,
          A.route ? btn(`Open ${A.route}`, { sm: true, kind: 'ghost', onClick: () => ctx.nav(A.route) }) : null),
        h('h1', { style: 'margin:4px 0 10px' }, A.title.replace(/`/g, '')),
        h('div', { class: 'tut-analogy' }, h('strong', 'Kid-Friendly Analogy: '), h('span', { html: inlineHtml(A.kidAnalogy) })),
        A.diagram && DIAGRAMS[A.diagram] ? h('div', { html: DIAGRAMS[A.diagram] }) : null,
        toc.length > 1 ? h('div', { class: 'tut-toc' },
          h('strong', 'In This Article'),
          h('div', { style: 'margin-top:4px;display:flex;flex-direction:column;gap:2px' },
            ...toc.map((t) => h('div', { style: t.level === 3 ? 'padding-left:14px;color:var(--muted)' : 'font-weight:600', html: `${t.level === 3 ? '◦ ' : '• '}${inlineHtml(t.text)}` })))) : null,
        h('div', { class: 'tut-body' }, markdown(A.body)),
        L ? renderInteractiveLesson(L) : null,
        A.tryIt ? h('div', { class: 'tut-try' }, h('strong', 'Try It Yourself: '), h('span', { html: inlineHtml(A.tryIt) })) : null,
        h('div', { class: 'tut-pager' },
          prev ? btn(`← ${shortLabel(prev.title)}`, { sm: true, onClick: () => openArticle(prev.id) }) : h('span'),
          btn(isRead ? '✓ Marked Read' : 'Mark Read', { sm: true, kind: isRead ? 'ghost' : 'primary', onClick: () => { done[A.id] = !done[A.id]; ctx.store.set('learn.done', done); renderTree(); renderArticle(); } }),
          next ? btn(`${shortLabel(next.title)} →`, { sm: true, onClick: () => openArticle(next.id) }) : h('span'))));
    }

    searchIn.oninput = () => { query = searchIn.value; renderTree(); };

    el.append(
      h('div', { class: 'page-head' }, h('h1', 'Tutorials & Complete Handbook'), headStats),
      h('div', { class: 'page-scroll' }, h('div', { class: 'tut-shell' }, navPane, bodyPane)));
    renderTree();
    renderArticle();
  },
};
