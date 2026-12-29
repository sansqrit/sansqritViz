/**
 * src/core/math_render.js — Zero-dependency Offline LaTeX Math Renderer.
 * Converts inline $...$ and display $$...$$ quantum/physics LaTeX into clean,
 * accessible semantic HTML with no external CDN or npm libraries.
 */

const SYMBOLS = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  hbar: 'ℏ', ell: 'ℓ', infty: '∞', partial: '∂', nabla: '∇',
  otimes: '⊗', oplus: '⊕', cdot: '·', times: '×', pm: '±', mp: '∓',
  dagger: '†', star: '⋆', circ: '∘', approx: '≈', sim: '∼', equiv: '≡',
  neq: '≠', ne: '≠', le: '≤', leq: '≤', ge: '≥', geq: '≥',
  ll: '≪', gg: '≫', propto: '∝', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
  langle: '⟨', rangle: '⟩', lvert: '|', rvert: '|', lVert: '‖', rVert: '‖', mid: '|',
  forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
  dots: '…', ldots: '…', cdots: '⋯', vdots: '⋮',
  Re: 'Re', Im: 'Im', Tr: 'Tr',
  quad: '&nbsp;&nbsp;', qquad: '&nbsp;&nbsp;&nbsp;&nbsp;', ',': '&thinsp;', ';': '&ensp;', '!': '',
};

const BLACKBOARD = { Z: 'ℤ', R: 'ℝ', C: 'ℂ', N: 'ℕ', Q: 'ℚ', F: '𝔽', H: 'ℍ', P: 'ℙ', E: '𝔼' };

function escHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** Extract a balanced {...} group starting at idx; returns { content, next }. */
function readGroup(str, idx) {
  if (str[idx] !== '{') {
    const ch = str[idx] || '';
    return { content: ch, next: idx + (ch ? 1 : 0) };
  }
  let depth = 0, i = idx;
  while (i < str.length) {
    if (str[i] === '\\') { i += 2; continue; }
    if (str[i] === '{') depth++;
    else if (str[i] === '}') {
      depth--;
      if (depth === 0) return { content: str.slice(idx + 1, i), next: i + 1 };
    }
    i++;
  }
  return { content: str.slice(idx + 1), next: str.length };
}

function renderInner(tex) {
  const s = String(tex || '').trim();
  // Walk character by character for nested macros, matrices, fractions, roots, scripts
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '\\') {
      const m = /^\\([A-Za-z]+|[,;!%$#&_{}|])/.exec(s.slice(i));
      if (!m) { out += '\\'; i++; continue; }
      const cmd = m[1];
      i += m[0].length;
      if (cmd === 'begin') {
        const envG = readGroup(s, i); i = envG.next;
        const env = envG.content.trim();
        const endToken = `\\end{${env}}`;
        const endIdx = s.indexOf(endToken, i);
        const body = endIdx >= 0 ? s.slice(i, endIdx) : s.slice(i);
        i = endIdx >= 0 ? endIdx + endToken.length : s.length;
        const rows = body.trim().split(/\\\\/).map((r) => r.trim()).filter(Boolean)
          .map((r) => `<tr>${r.split('&').map((c) => `<td>${renderInner(c)}</td>`).join('')}</tr>`).join('');
        const br = env === 'bmatrix' ? ['[', ']'] : env === 'vmatrix' ? ['|', '|'] : ['(', ')'];
        out += `<span class="sq-mat"><span class="sq-mat-b">${br[0]}</span><table>${rows}</table><span class="sq-mat-b">${br[1]}</span></span>`;
      } else if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
        while (s[i] === ' ') i++;
        const num = readGroup(s, i); i = num.next;
        while (s[i] === ' ') i++;
        const den = readGroup(s, i); i = den.next;
        out += `<span class="sq-frac"><span class="sq-num">${renderInner(num.content)}</span><span class="sq-den">${renderInner(den.content)}</span></span>`;
      } else if (cmd === 'sqrt') {
        while (s[i] === ' ') i++;
        const arg = readGroup(s, i); i = arg.next;
        out += `<span class="sq-sqrt">√<span class="sq-rad">${renderInner(arg.content)}</span></span>`;
      } else if (cmd === 'ket') {
        const arg = readGroup(s, i); i = arg.next;
        out += `|${renderInner(arg.content)}⟩`;
      } else if (cmd === 'bra') {
        const arg = readGroup(s, i); i = arg.next;
        out += `⟨${renderInner(arg.content)}|`;
      } else if (cmd === 'braket') {
        const arg = readGroup(s, i); i = arg.next;
        out += `⟨${renderInner(arg.content)}⟩`;
      } else if (cmd === 'text' || cmd === 'mathrm' || cmd === 'operatorname') {
        const arg = readGroup(s, i); i = arg.next;
        out += `<span class="sq-rm">${escHtml(arg.content)}</span>`;
      } else if (cmd === 'mathbb') {
        while (s[i] === ' ') i++;
        const arg = readGroup(s, i); i = arg.next;
        out += [...arg.content].map((c) => BLACKBOARD[c] || escHtml(c)).join('');
      } else if (cmd === 'pmod') {
        while (s[i] === ' ') i++;
        const arg = readGroup(s, i); i = arg.next;
        out += `&nbsp;<span class="sq-rm">(mod ${renderInner(arg.content)})</span>`;
      } else if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm') {
        const arg = readGroup(s, i); i = arg.next;
        out += `<strong>${renderInner(arg.content)}</strong>`;
      } else if (cmd === 'hat') {
        const arg = readGroup(s, i); i = arg.next;
        out += `<span class="sq-hat">${renderInner(arg.content)}&#x0302;</span>`;
      } else if (cmd === 'vec') {
        const arg = readGroup(s, i); i = arg.next;
        out += `<strong>${renderInner(arg.content)}</strong>`;
      } else if (cmd === 'bar' || cmd === 'overline') {
        const arg = readGroup(s, i); i = arg.next;
        out += `<span style="text-decoration:overline">${renderInner(arg.content)}</span>`;
      } else if (cmd === 'left' || cmd === 'right' || cmd === 'big' || cmd === 'Big') {
        // pass through the delimiter token
      } else if (cmd in SYMBOLS) {
        out += SYMBOLS[cmd];
      } else if (/^[,;!%$#&_{}|]$/.test(cmd)) {
        out += cmd === '|' ? '‖' : escHtml(cmd);
      } else if (['sin', 'cos', 'tan', 'exp', 'log', 'ln', 'min', 'max', 'arg', 'det', 'dim', 'ker', 'lim'].includes(cmd)) {
        out += `<span class="sq-rm">${cmd}</span>`;
      } else {
        out += escHtml(cmd);
      }
      continue;
    }
    if (ch === '^' || ch === '_') {
      const tag = ch === '^' ? 'sup' : 'sub';
      i++;
      while (s[i] === ' ') i++;
      if (s[i] === '{') {
        const g = readGroup(s, i); i = g.next;
        out += `<${tag}>${renderInner(g.content)}</${tag}>`;
      } else if (s[i] === '\\') {
        const m = /^\\([A-Za-z]+)/.exec(s.slice(i));
        if (m && m[1] in SYMBOLS) { out += `<${tag}>${SYMBOLS[m[1]]}</${tag}>`; i += m[0].length; }
        else { out += `<${tag}>${escHtml(s[i] || '')}</${tag}>`; i++; }
      } else {
        out += `<${tag}>${escHtml(s[i] || '')}</${tag}>`; i++;
      }
      continue;
    }
    if (ch === '{' || ch === '}') { i++; continue; }
    out += escHtml(ch);
    i++;
  }
  return out;
}

/** Render a LaTeX math expression to semantic HTML (inline or display block). */
export function renderLatexToHtml(tex, display = false) {
  const html = renderInner(tex);
  return display
    ? `<div class="sq-math-block" role="math" aria-label="${escHtml(tex)}">${html}</div>`
    : `<span class="sq-math" role="math" aria-label="${escHtml(tex)}">${html}</span>`;
}

/**
 * Replace inline $...$ and display $$...$$ math in an already HTML-escaped text line
 * (outside <code>...</code> spans). Escaped \$ is converted to literal $.
 */
export function renderInlineMathInHtml(htmlLine) {
  const parts = String(htmlLine).split(/(<code>[\s\S]*?<\/code>)/g);
  return parts.map((seg, idx) => {
    if (idx % 2 === 1) return seg; // never touch <code>...</code>
    let s = seg.replace(/\\\$/g, '\u0000DOLLAR\u0000');
    s = s.replace(/\$\$([^$]+?)\$\$/g, (_, tex) => renderLatexToHtml(tex, true));
    // Inline $...$: require non-space after opening $ and before closing $, not purely digits like $100
    s = s.replace(/\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (full, tex) => {
      if (/^\d[\d,.]*$/.test(tex.trim())) return full;
      return renderLatexToHtml(tex, false);
    });
    return s.replace(/\u0000DOLLAR\u0000/g, '$');
  }).join('');
}

export const MATH_CSS = `
.sq-math{font-family:Cambria,"Times New Roman",Georgia,serif;font-size:1.05em;white-space:nowrap}
.sq-math-block{font-family:Cambria,"Times New Roman",Georgia,serif;font-size:1.15em;text-align:center;margin:10px 0;padding:8px 12px;background:var(--bg2);border-radius:6px;overflow-x:auto}
.sq-frac{display:inline-flex;flex-direction:column;align-items:center;vertical-align:middle;margin:0 2px;line-height:1.05;font-size:0.88em}
.sq-num{border-bottom:1px solid currentColor;padding:0 3px 1px}
.sq-den{padding:1px 3px 0}
.sq-rad{border-top:1px solid currentColor;padding:0 2px}
.sq-rm{font-style:normal;font-family:var(--font,sans-serif);font-size:0.92em}
.sq-mat{display:inline-flex;align-items:center;vertical-align:middle;margin:0 2px}
.sq-mat table{border-collapse:collapse;margin:0 2px;width:auto}
.sq-mat td{border:0 !important;padding:1px 5px !important;text-align:center !important;background:transparent !important}
.sq-mat-b{font-size:1.9em;font-weight:300;line-height:1}
`;
