/**
 * src/core/expr.js — tiny safe arithmetic expression evaluator.
 *
 * Used for gate parameters ("pi/2", "2*theta+0.5") in the composer, the
 * OpenQASM importer and the notebook. No eval / Function: a hand-written
 * recursive-descent parser over a fixed grammar.
 *
 *   expr   := term (('+'|'-') term)*
 *   term   := unary (('*'|'/') unary)*
 *   unary  := ('-'|'+') unary | power
 *   power  := atom ('^' | '**') unary | atom
 *   atom   := number | ident | ident '(' expr (',' expr)* ')' | '(' expr ')'
 *
 * Isomorphic: runs in the browser and in Node.
 */

const CONSTS = { pi: Math.PI, 'π': Math.PI, tau: 2 * Math.PI, 'τ': 2 * Math.PI, e: Math.E, euler: Math.E };
const FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan,
  exp: Math.exp, ln: Math.log, log: Math.log, log2: Math.log2, sqrt: Math.sqrt, abs: Math.abs,
  floor: Math.floor, ceil: Math.ceil, ceiling: Math.ceil, round: Math.round,
  min: Math.min, max: Math.max, pow: Math.pow, mod: (a, b) => a % b,
};

export class ExprError extends Error {}

function tokenize(src) {
  const out = [];
  const s = String(src);
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      const m = /^(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(s.slice(i));
      if (!m) throw new ExprError(`Bad number at ${i} in "${s}"`);
      out.push({ t: 'num', v: parseFloat(m[1]) }); i += m[1].length; continue;
    }
    if (/[A-Za-z_πτθφλγαβ$]/.test(ch)) {
      const m = /^[A-Za-z_πτθφλγαβ$][A-Za-z0-9_πτθφλγαβ$\[\]]*/.exec(s.slice(i));
      out.push({ t: 'id', v: m[0] }); i += m[0].length; continue;
    }
    if (ch === '*' && s[i + 1] === '*') { out.push({ t: 'op', v: '^' }); i += 2; continue; }
    if ('+-*/^(),'.includes(ch)) { out.push({ t: 'op', v: ch }); i++; continue; }
    throw new ExprError(`Unexpected "${ch}" at ${i} in "${s}"`);
  }
  return out;
}

/** Parse to a small AST: {k:'num',v} | {k:'sym',n} | {k:'un',op,a} | {k:'bin',op,a,b} | {k:'call',f,args} */
export function parseExpr(src) {
  if (typeof src === 'number') return { k: 'num', v: src };
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v) => { if (toks[p] && toks[p].t === 'op' && toks[p].v === v) { p++; return true; } return false; };
  function expr() {
    let a = term();
    for (;;) {
      if (eat('+')) a = { k: 'bin', op: '+', a, b: term() };
      else if (eat('-')) a = { k: 'bin', op: '-', a, b: term() };
      else return a;
    }
  }
  function term() {
    let a = unary();
    for (;;) {
      if (eat('*')) a = { k: 'bin', op: '*', a, b: unary() };
      else if (eat('/')) a = { k: 'bin', op: '/', a, b: unary() };
      else return a;
    }
  }
  function unary() {
    if (eat('-')) return { k: 'un', op: '-', a: unary() };
    if (eat('+')) return unary();
    return power();
  }
  function power() {
    const a = atom();
    if (eat('^')) return { k: 'bin', op: '^', a, b: unary() };
    return a;
  }
  function atom() {
    const t = peek();
    if (!t) throw new ExprError(`Unexpected end of expression "${src}"`);
    if (t.t === 'num') { p++; return { k: 'num', v: t.v }; }
    if (t.t === 'id') {
      p++;
      if (eat('(')) {
        const args = [];
        if (!eat(')')) { do { args.push(expr()); } while (eat(',')); if (!eat(')')) throw new ExprError(`Missing ")" in "${src}"`); }
        return { k: 'call', f: t.v, args };
      }
      return { k: 'sym', n: t.v };
    }
    if (eat('(')) { const a = expr(); if (!eat(')')) throw new ExprError(`Missing ")" in "${src}"`); return a; }
    throw new ExprError(`Unexpected "${t.v}" in "${src}"`);
  }
  const ast = expr();
  if (p < toks.length) throw new ExprError(`Unexpected "${toks[p].v}" in "${src}"`);
  return ast;
}

export function evalAst(ast, env = {}) {
  switch (ast.k) {
    case 'num': return ast.v;
    case 'sym': {
      if (Object.prototype.hasOwnProperty.call(env, ast.n)) return Number(env[ast.n]);
      const c = CONSTS[ast.n] ?? CONSTS[ast.n.toLowerCase()];
      if (c !== undefined) return c;
      throw new ExprError(`Unbound parameter "${ast.n}"`);
    }
    case 'un': return -evalAst(ast.a, env);
    case 'bin': {
      const a = evalAst(ast.a, env), b = evalAst(ast.b, env);
      switch (ast.op) { case '+': return a + b; case '-': return a - b; case '*': return a * b; case '/': return a / b; default: return Math.pow(a, b); }
    }
    case 'call': {
      const f = FUNCS[ast.f] ?? FUNCS[ast.f.toLowerCase()];
      if (!f) throw new ExprError(`Unknown function "${ast.f}"`);
      return f(...ast.args.map(x => evalAst(x, env)));
    }
    default: throw new ExprError('Bad AST');
  }
}

/** Evaluate a parameter (number or expression string) to a number. */
export function evalParam(p, env = {}) {
  if (typeof p === 'number') return p;
  if (p === null || p === undefined || p === '') throw new ExprError('Missing parameter');
  return evalAst(parseExpr(p), env);
}

/** Free symbols of an expression (excluding built-in constants). */
export function freeSymbols(p, acc = new Set()) {
  if (typeof p === 'number') return acc;
  const walk = (a) => {
    if (a.k === 'sym') { if (CONSTS[a.n] === undefined && CONSTS[a.n.toLowerCase()] === undefined) acc.add(a.n); }
    else if (a.k === 'un') walk(a.a);
    else if (a.k === 'bin') { walk(a.a); walk(a.b); }
    else if (a.k === 'call') a.args.forEach(walk);
  };
  try { walk(parseExpr(p)); } catch { /* invalid expressions have no symbols */ }
  return acc;
}

/** Pretty-print an angle as a multiple of pi where that is exact enough. */
export function formatAngle(x, digits = 4) {
  if (typeof x === 'string') return x;
  if (!Number.isFinite(x)) return String(x);
  if (Math.abs(x) < 1e-12) return '0';
  for (const den of [1, 2, 3, 4, 6, 8, 12, 16, 32]) {
    const num = (x / Math.PI) * den;
    const r = Math.round(num);
    if (r !== 0 && Math.abs(num - r) < 1e-9 && Math.abs(r) <= 64) {
      const sign = r < 0 ? '-' : '';
      const a = Math.abs(r);
      const top = a === 1 ? 'pi' : `${a}*pi`;
      return den === 1 ? `${sign}${top}` : `${sign}${top}/${den}`;
    }
  }
  return String(Number(x.toFixed(digits)));
}
