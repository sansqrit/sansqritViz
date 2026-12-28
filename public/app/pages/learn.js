/**
 * Tutorials (`#/learn`) — Complete Illustrated Quantum Reference & Learning Portal
 * covering 494+ detailed 2,000+ word chapters across 21 Parts, 47 animated & interactive
 * offline SVG diagrams, 10 live interactive QASM circuit labs, and self-check quizzes.
 */
import { h, btn, mount, alertBox, tag, markdown, esc, css } from '../ui.js';
import { circuitPreview } from '../circuit_canvas.js';
import { LESSONS, checkLesson } from '../lessons.js';
import { DIAGRAMS } from '../docs/diagrams.js';
import { enhanceTutorialDiagrams } from '../docs/interactive_svg.js';
import { STATIC_ARTICLES } from '../docs/articles.js';
import { buildDynamicBlockArticles } from '../docs/block_guides.js';
import { enrichArticle } from '../docs/enrich_articles.js';

css('learn', `
.tut-shell{display:grid;grid-template-columns:310px minmax(0,1fr);gap:16px;align-items:start}
.tut-nav{position:sticky;top:0;max-height:calc(100vh - 130px);overflow:auto;padding-right:6px}
.tut-pills{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px}
.tut-sec{margin-bottom:6px;border:1px solid var(--border);border-radius:8px;background:var(--bg)}
.tut-sec>summary{cursor:pointer;font-weight:700;font-size:12.5px;padding:7px 10px;user-select:none;list-style:none}
.tut-sec>summary::-webkit-details-marker{display:none}
.tut-sub{margin:2px 6px 6px 10px;border-left:2px solid var(--border);padding-left:6px}
.tut-sub>summary{cursor:pointer;font-weight:600;font-size:12px;color:var(--muted);padding:4px 4px;user-select:none}
.tut-item{display:block;width:100%;text-align:left;padding:5px 8px;margin:1px 0;border:0;border-radius:6px;background:transparent;color:var(--fg);font-size:12px;cursor:pointer;line-height:1.35}
.tut-item:hover{background:var(--bg2)}
.tut-item.active{background:var(--accent-bg,#dbeafe);color:var(--accent,#1d4ed8);font-weight:700}
.tut-art{padding:24px 28px;max-width:960px}
.tut-crumb{font-size:12px;color:var(--muted);margin-bottom:8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.tut-analogy{background:var(--accent-bg,#eff6ff);border:1px solid var(--accent-bd,#bfdbfe);border-radius:10px;padding:13px 15px;margin:12px 0;font-size:14px;line-height:1.55}
.tut-try{background:var(--ok-bg,#f0fdf4);border:1px solid var(--ok-bd,#bbf7d0);border-radius:10px;padding:12px 15px;margin:16px 0;font-size:13.5px}
.tut-fig{margin:16px 0;padding:10px;border-radius:10px;background:var(--bg);border:1px solid var(--border);--tut-speed:1}
.tut-fig figcaption{font-size:11.5px;color:var(--muted);text-align:center;margin-top:6px}
.tut-svg-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:center;margin-top:10px;padding-top:8px;border-top:1px dashed var(--border)}
.tut-svg-btn{padding:4px 9px;border-radius:6px;border:1px solid var(--border);background:var(--bg2);color:var(--fg);font-size:11.5px;font-weight:600;cursor:pointer;line-height:1.25}
.tut-svg-btn:hover{border-color:var(--accent,#2563eb)}
.tut-svg-btn.primary{background:var(--accent,#2563eb);color:#fff;border-color:var(--accent,#2563eb)}
.tut-svg-slider{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--muted);background:var(--bg2);padding:3px 8px;border-radius:6px;border:1px solid var(--border)}
.tut-svg-slider input{width:96px;accent-color:var(--accent,#2563eb);cursor:pointer}
.tut-svg-slider strong{color:var(--fg);min-width:34px;text-align:right;font-variant-numeric:tabular-nums}
@keyframes tutDashFlow{from{stroke-dashoffset:22}to{stroke-dashoffset:0}}
@keyframes tutPulse{0%,100%{opacity:1}50%{opacity:0.52}}
@keyframes tutSpinSlow{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes tutBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
@media (prefers-reduced-motion: no-preference){
  .tut-anim .tut-flow-dash{animation:tutDashFlow calc(1.4s * var(--tut-speed,1)) linear infinite}
  .tut-anim .tut-pulse{animation:tutPulse calc(2.4s * var(--tut-speed,1)) ease-in-out infinite}
  .tut-anim .tut-spin-slow{animation:tutSpinSlow calc(9s * var(--tut-speed,1)) linear infinite}
  .tut-anim .tut-bob{animation:tutBob calc(3s * var(--tut-speed,1)) ease-in-out infinite}
}
.tut-paused *{animation-play-state:paused !important}
.tut-toc{border:1px solid var(--border);border-radius:8px;padding:10px 14px;margin:12px 0 16px;background:var(--bg2);font-size:12.5px}
.tut-body{font-size:14.2px;line-height:1.7}
.tut-body h2{margin-top:24px;margin-bottom:8px;font-size:18.5px;border-bottom:1px solid var(--border);padding-bottom:5px}
.tut-body h3{margin-top:16px;margin-bottom:6px;font-size:15px}
.tut-body ul,.tut-body ol{padding-left:22px}
.tut-body table{width:100%;border-collapse:collapse;margin:12px 0;font-size:13px}
.tut-body th,.tut-body td{border:1px solid var(--border);padding:7px 10px;text-align:left;vertical-align:top}
.tut-body th{background:var(--bg2);font-weight:700}
.tut-body tr:nth-child(even) td{background:color-mix(in srgb,var(--bg2) 45%,transparent)}
.tut-body blockquote{margin:12px 0;padding:10px 14px;border-left:4px solid var(--accent,#2563eb);background:var(--bg2);border-radius:0 8px 8px 0}
.tut-body code{font-family:var(--mono,monospace);font-size:12.5px;background:var(--bg2);padding:1px 5px;border-radius:4px}
.tut-body pre{background:#0f172a;color:#e2e8f0;padding:12px 14px;border-radius:8px;overflow:auto;font-size:12.5px;line-height:1.5}
.tut-body pre code{background:transparent;color:inherit;padding:0}
.tut-code{width:100%;min-height:150px;font-family:var(--mono,monospace);font-size:12px}
.tut-quiz{margin-top:20px;padding:16px 18px;border:1px solid var(--border);border-radius:10px;background:var(--bg2)}
.tut-qitem{margin-top:12px;padding:12px;border:1px solid var(--border);border-radius:8px;background:var(--bg)}
.tut-qopt{display:block;width:100%;text-align:left;margin:5px 0;padding:8px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--fg);cursor:pointer;font-size:13px}
.tut-qopt:hover{background:var(--bg2)}
.tut-qopt.right{border-color:#16a34a;background:#dcfce7;color:#14532d;font-weight:600}
.tut-qopt.wrong{border-color:#dc2626;background:#fee2e2;color:#7f1d1d}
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

const AUDIENCE_FILTERS = [
  { id: 'all', label: 'All (21 Parts)', match: () => true },
  { id: 'q3d_api', label: '3D Lab, API & MCP', match: (n) => n === 21 },
  { id: 'kids', label: 'Fundamentals', match: (n) => [1, 2, 18, 19, 20].includes(n) },
  { id: 'science', label: 'Bio, Space & 2026', match: (n) => [11, 12, 13, 14, 15, 16, 17].includes(n) },
  { id: 'tools', label: 'Tabs, Blocks & Engine', match: (n) => [3, 4, 5, 6, 7, 8, 9, 10].includes(n) },
];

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
    let filterId = 'all';

    const headStats = h('span', { class: 'small muted' }, '');
    const pillsWrap = h('div', { class: 'tut-pills' });
    const searchIn = h('input', { class: 'input', type: 'search', placeholder: `Search ${ALL.length} illustrated chapters…`, style: 'width:100%;margin-bottom:8px' });
    const treeWrap = h('div');
    const navPane = h('nav', { class: 'tut-nav' }, pillsWrap, searchIn, treeWrap);
    const bodyPane = h('div');

    function updateStats() {
      const readCount = ALL.filter((a) => done[a.id] || (a.lessonId && done[a.lessonId])).length;
      headStats.textContent = `${ALL.length} chapters (2,000+ words each) · ${Object.keys(DIAGRAMS).length} animated SVGs · 10 live labs · ${readCount}/${ALL.length} read`;
    }

    function renderPills() {
      mount(pillsWrap, AUDIENCE_FILTERS.map((f) => btn(f.label, {
        sm: true,
        kind: filterId === f.id ? 'primary' : 'ghost',
        onClick: () => { filterId = f.id; renderPills(); renderTree(); },
      })));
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
      const fObj = AUDIENCE_FILTERS.find((f) => f.id === filterId) || AUDIENCE_FILTERS[0];
      const filtered = ALL.filter((a) => fObj.match(sectionOrder(a.section))
        && (!q || `${a.section} ${a.sub} ${a.title} ${a.kidAnalogy} ${a.body} ${a.sourceDoc || ''}`.toLowerCase().includes(q)));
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
        const isSecOpen = Boolean(q) || grouped.size === 1 || (curArt && curArt.section === sec);
        const subEls = [];
        for (const [sub, items] of subMap) {
          const isSubOpen = Boolean(q) || grouped.size === 1 || (curArt && curArt.section === sec && curArt.sub === sub);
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
      mount(treeWrap, secEls.length ? secEls : h('div', { class: 'small muted', style: 'padding:8px' }, 'No matching chapters.'));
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
      return h('div', { style: 'margin-top:14px;padding:14px;border:1px solid var(--border);border-radius:10px;background:var(--bg2)' },
        h('h3', { style: 'margin-top:0' }, 'Live Interactive Circuit Lab'),
        markdown(L.text),
        h('p', h('b', 'Your Interactive Task: '), L.task),
        code,
        h('div', { class: 'row gap4', style: 'margin:8px 0;flex-wrap:wrap' },
          btn('Check my circuit', { icon: 'play', kind: 'primary', onClick: tryRun }),
          btn('Show a solution', { onClick: () => { code.value = L.solution; } }),
          btn('Open in Composer', { icon: 'circuit', onClick: () => { try { const c = qasm.fromQasm(code.value); ctx.store.set('handoff', { circuit: c.toJSON ? c.toJSON() : c, params: {}, from: 'learn', at: Date.now() }); ctx.nav('composer', { from: 'learn' }); } catch (e) { mount(out, alertBox('err', e.message)); } } })),
        out);
    }

    function renderQuiz(quizList) {
      if (!quizList || !quizList.length) return null;
      const box = h('div', { class: 'tut-quiz' },
        h('strong', { style: 'font-size:15px' }, 'Check Your Understanding'));
      quizList.forEach((item, qi) => {
        const fb = h('div', { class: 'small', style: 'margin-top:6px' });
        const optBtns = item.options.map((opt, oi) => {
          const b = h('button', {
            type: 'button',
            class: 'tut-qopt',
            onclick: () => {
              optBtns.forEach((x) => { x.classList.remove('right', 'wrong'); });
              const ok = oi === item.answer;
              b.classList.add(ok ? 'right' : 'wrong');
              if (!ok) optBtns[item.answer].classList.add('right');
              mount(fb, alertBox(ok ? 'ok' : 'warn', '', h('span', { html: `<strong>${ok ? 'Correct. ' : 'Not quite. '}</strong>${inlineHtml(item.explain)}` })));
            },
          }, `${String.fromCharCode(65 + oi)}. ${opt}`);
          return b;
        });
        box.appendChild(h('div', { class: 'tut-qitem' },
          h('div', { style: 'font-weight:600;margin-bottom:6px' }, `Q${qi + 1}. ${item.q}`),
          ...optBtns,
          fb));
      });
      return box;
    }

    let stopSvgAnims = () => {};

    function renderArticle() {
      stopSvgAnims();
      const idx = Math.max(0, ALL.findIndex((a) => a.id === currentId));
      const A = enrichArticle(ALL[idx]);
      const prev = idx > 0 ? ALL[idx - 1] : null;
      const next = idx < ALL.length - 1 ? ALL[idx + 1] : null;
      const toc = extractToc(A.body);
      const isRead = Boolean(done[A.id] || (A.lessonId && done[A.lessonId]));
      const L = A.lessonId ? LESSONS.find((x) => x.id === A.lessonId) : null;

      mount(bodyPane, h('article', { class: 'card tut-art' },
        h('div', { class: 'tut-crumb' },
          h('span', A.section), h('span', '›'), h('span', A.sub),
          tag(A.level || 'Beginner', A.level === 'Beginner' ? 'green' : A.level === 'Explorer' ? 'blue' : 'orange'),
          tag(`${A.wordCount.toLocaleString('en-US')} words · ~${A.readMinutes} min read`),
          A.sourceDoc ? tag(A.sourceDoc, 'blue') : null,
          isRead ? tag('✓ Read', 'green') : null,
          A.route ? btn(`Open ${A.route}`, { sm: true, kind: 'ghost', onClick: () => ctx.nav(A.route) }) : null),
        h('h1', { style: 'margin:4px 0 10px' }, A.title.replace(/`/g, '')),
        h('div', { class: 'tut-analogy' }, h('strong', 'Analogy: '), h('span', { html: inlineHtml(A.kidAnalogy) })),
        A.diagram && DIAGRAMS[A.diagram] ? h('div', { html: DIAGRAMS[A.diagram] }) : null,
        L ? renderInteractiveLesson(L) : null,
        toc.length > 1 ? h('div', { class: 'tut-toc' },
          h('strong', `In This Chapter (${toc.filter((x) => x.level === 2).length} Sections)`),
          h('div', { style: 'margin-top:4px;display:flex;flex-direction:column;gap:2px' },
            ...toc.filter((x) => x.level === 2).map((t) => h('div', { style: 'font-weight:600', html: `• ${inlineHtml(t.text)}` })))) : null,
        h('div', { class: 'tut-body' }, markdown(A.body)),
        A.diagram2 && A.diagram2 !== A.diagram && DIAGRAMS[A.diagram2]
          ? h('div', { style: 'margin-top:14px' }, h('strong', { class: 'small muted' }, 'Companion Visual Diagram'), h('div', { html: DIAGRAMS[A.diagram2] }))
          : null,
        renderQuiz(A.quiz),
        A.tryIt ? h('div', { class: 'tut-try' }, h('strong', 'Try It Yourself: '), h('span', { html: inlineHtml(A.tryIt) })) : null,
        h('div', { class: 'tut-pager' },
          prev ? btn(`← ${shortLabel(prev.title)}`, { sm: true, onClick: () => openArticle(prev.id) }) : h('span'),
          btn(isRead ? '✓ Marked Read' : 'Mark Read', { sm: true, kind: isRead ? 'ghost' : 'primary', onClick: () => { done[A.id] = !done[A.id]; ctx.store.set('learn.done', done); renderTree(); renderArticle(); } }),
          next ? btn(`${shortLabel(next.title)} →`, { sm: true, onClick: () => openArticle(next.id) }) : h('span'))));
      stopSvgAnims = enhanceTutorialDiagrams(bodyPane);
    }

    searchIn.oninput = () => { query = searchIn.value; renderTree(); };

    el.append(
      h('div', { class: 'page-head' }, h('h1', 'Tutorials & Quantum Handbook'), headStats),
      h('div', { class: 'page-scroll' }, h('div', { class: 'tut-shell' }, navPane, bodyPane)));
    renderPills();
    renderTree();
    renderArticle();
    return () => stopSvgAnims();
  },
};
