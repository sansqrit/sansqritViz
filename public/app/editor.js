/**
 * public/app/editor.js — small dependency-free code editor.
 *
 * A transparent <textarea> over a highlighted <pre>, with a line-number gutter,
 * Tab / Shift+Tab indentation, auto-indent on Enter, comment toggling (Ctrl+/),
 * and lint markers. Good for cells and side panels; not a replacement for a full IDE.
 *
 *   const ed = createEditor({ value, language, onChange, readOnly, minLines, maxLines, onRun, placeholder });
 *   ed.el, ed.getValue(), ed.setValue(text), ed.setLanguage(lang), ed.setMarkers([{line, message, severity}]), ed.focus()
 */
import { h, esc } from './ui.js';

const KW = {
  python: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None print range len',
  dsl: 'and as break class continue def elif else for from if import in is not or pass return while True False None print range len let fn simulate qubits measure measure_all shots',
  qasm: 'OPENQASM include qreg creg qubit bit gate measure reset barrier if else for while in input output const float int uint bool angle let def return ctrl negctrl inv pow gphase opaque delay',
  json: 'true false null',
  javascript: 'const let var function return if else for while import export from class new this async await true false null undefined',
};
const GATE_RE = /^(id|x|y|z|h|s|sdg|t|tdg|sx|sxdg|rx|ry|rz|p|u|u1|u2|u3|r|swap|iswap|ecr|dcx|rxx|ryy|rzz|rzx|cx|cy|cz|ch|cs|csdg|csx|cp|crx|cry|crz|cu|cu1|cu3|ccx|ccz|cswap|mcx|mcz|mcp|H|X|Y|Z|S|T|Sdg|Tdg|SX|CNOT|CX|CZ|CY|SWAP|Rx|Ry|Rz|RX|RY|RZ|RZZ|RXX|RYY|CP|Toffoli|Fredkin|CCX|U|Phase)$/;
const kwSets = Object.fromEntries(Object.entries(KW).map(([k, v]) => [k, new Set(v.split(' '))]));
const COMMENT = { python: '#', dsl: '#', qasm: '//', javascript: '//', json: null, text: null, markdown: null };

export function highlight(src, language) {
  if (!language || language === 'text') return esc(src);
  if (language === 'markdown') return esc(src).replace(/^(#{1,4} .*)$/gm, '<span class="tok-kw">$1</span>').replace(/(`[^`\n]+`)/g, '<span class="tok-str">$1</span>');
  const kws = kwSets[language] || kwSets.python;
  const com = COMMENT[language];
  let out = '', i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (com && src.startsWith(com, i)) { let j = src.indexOf('\n', i); if (j < 0) j = n; out += `<span class="tok-com">${esc(src.slice(i, j))}</span>`; i = j; continue; }
    if (language === 'qasm' && src.startsWith('/*', i)) { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; out += `<span class="tok-com">${esc(src.slice(i, j))}</span>`; i = j; continue; }
    if (ch === '"' || ch === "'") {
      const triple = (language === 'python' || language === 'dsl') && src.startsWith(ch.repeat(3), i);
      let j;
      if (triple) { j = src.indexOf(ch.repeat(3), i + 3); j = j < 0 ? n : j + 3; }
      else { j = i + 1; while (j < n && src[j] !== ch && src[j] !== '\n') { if (src[j] === '\\') j++; j++; } j = Math.min(n, j + 1); }
      out += `<span class="tok-str">${esc(src.slice(i, j))}</span>`; i = j; continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F]+|\d*\.?\d+(?:[eE][+-]?\d+)?j?)/.exec(src.slice(i));
      if (m) { out += `<span class="tok-num">${m[0]}</span>`; i += m[0].length; continue; }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      const w = m[0];
      let rest = i + w.length; while (src[rest] === ' ') rest++;
      if (kws.has(w)) out += `<span class="tok-kw">${w}</span>`;
      else if (w === 'pi' || w === 'tau' || w === 'euler') out += `<span class="tok-num">${w}</span>`;
      else if ((language === 'qasm' || language === 'dsl') && GATE_RE.test(w)) out += `<span class="tok-gate">${w}</span>`;
      else if (src[rest] === '(') out += `<span class="tok-fn">${w}</span>`;
      else out += w;
      i += w.length; continue;
    }
    out += esc(ch); i++;
  }
  return out;
}

export function createEditor(opts = {}) {
  let language = opts.language || 'text';
  let markers = [];
  const lineH = 19;
  const gut = h('div', { class: 'gut', 'aria-hidden': 'true' });
  const pre = h('pre', { 'aria-hidden': 'true' });
  const ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', wrap: 'off', readOnly: !!opts.readOnly, placeholder: opts.placeholder || '', 'aria-label': opts.ariaLabel || 'Code editor' });
  const scroller = h('div', { class: 'scroller' }, pre, ta);
  const el = h('div', { class: 'editor' }, gut, scroller);
  ta.value = opts.value || '';

  function paint() {
    const v = ta.value;
    const lines = v.split('\n');
    const bad = new Map(markers.map(m => [m.line, m]));
    let html = highlight(v, language);
    if (bad.size) html = html.split('\n').map((l, i) => (bad.has(i + 1) ? `<span class="lint-line tok-err" style="display:inline-block;min-width:100%">${l || ' '}</span>` : l)).join('\n');
    pre.innerHTML = html + '\n';
    gut.innerHTML = lines.map((_, i) => (bad.has(i + 1) ? `<span style="color:var(--danger)" title="${esc(bad.get(i + 1).message)}">${i + 1}</span>` : i + 1)).join('\n');
    const rows = Math.max(opts.minLines || 1, Math.min(opts.maxLines || Infinity, lines.length));
    if (!opts.fill) el.style.height = rows * lineH + 18 + 'px';
    ta.style.width = Math.max(pre.scrollWidth, scroller.clientWidth) + 'px';
    ta.style.height = Math.max(pre.scrollHeight, scroller.clientHeight) + 'px';
  }
  function edit(start, end, text, selStart, selEnd) {
    ta.focus(); ta.setSelectionRange(start, end);
    // execCommand keeps the native undo stack; fall back to direct assignment
    if (!document.execCommand || !document.execCommand('insertText', false, text)) { ta.value = ta.value.slice(0, start) + text + ta.value.slice(end); }
    ta.setSelectionRange(selStart, selEnd ?? selStart);
    changed();
  }
  const changed = () => { paint(); opts.onChange && opts.onChange(ta.value); };
  ta.addEventListener('input', changed);
  scroller.addEventListener('scroll', () => { gut.style.transform = `translateY(${-scroller.scrollTop}px)`; });
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); opts.onRun && opts.onRun({ advance: false }); return; }
    if (e.shiftKey && e.key === 'Enter') { e.preventDefault(); opts.onRun && opts.onRun({ advance: true }); return; }
    if (opts.readOnly) return;
    const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
    if (e.key === 'Tab') {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      if (s === en && !e.shiftKey) { edit(s, en, '    ', s + 4); return; }
      const block = v.slice(ls, en);
      const next = e.shiftKey ? block.replace(/^( {1,4}|\t)/gm, '') : block.replace(/^/gm, '    ');
      edit(ls, en, next, ls, ls + next.length);
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.shiftKey) {
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      const line = v.slice(ls, s);
      let indent = (/^\s*/.exec(line) || [''])[0];
      if (/[:{]\s*$/.test(line)) indent += '    ';
      if (indent) { e.preventDefault(); edit(s, en, '\n' + indent, s + 1 + indent.length); }
    } else if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      const c = COMMENT[language]; if (!c) return;
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1; let le = v.indexOf('\n', en); if (le < 0) le = v.length;
      const block = v.slice(ls, le).split('\n');
      const all = block.every(l => !l.trim() || l.trimStart().startsWith(c));
      const next = block.map(l => (all ? l.replace(new RegExp('^(\\s*)' + c.replace(/\//g, '\\/') + ' ?'), '$1') : (l.trim() ? l.replace(/^(\s*)/, `$1${c} `) : l))).join('\n');
      edit(ls, le, next, ls, ls + next.length);
    }
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => paint()).observe(scroller);
  paint();

  return {
    el, textarea: ta,
    getValue: () => ta.value,
    setValue(text) { if (ta.value !== text) { ta.value = text; paint(); } },
    setLanguage(l) { language = l; paint(); },
    setMarkers(m) { markers = m || []; paint(); },
    setReadOnly(f) { ta.readOnly = !!f; },
    focus: () => ta.focus(),
    refresh: paint,
  };
}
