/**
 * src/bpmn/condition.js — the conditions on a sequence flow.
 *
 * Two ways to write one, because two kinds of people write them:
 *   • a filter: a list of {variable, is, value} rows, the same words the canvas uses elsewhere;
 *   • an expression: amount > 1000 and country == "DE".
 *
 * The expression language is read by the small parser below — never by eval or new Function — so a
 * saved process file can be opened without running anything it brought with it. What it has:
 * numbers, "text", true/false/null, names with dots and [0], + - * / %, == != > >= < <=,
 * and/or/not, `in`, and the functions listed in FUNCTIONS.
 */
import { test as compareOp, OPS, OP_ALIAS } from '../flow/table.js';

export class ConditionError extends Error { constructor(m) { super(m); this.name = 'ConditionError'; } }

export const FUNCTIONS = {
  len: (v) => (v == null ? 0 : typeof v === 'object' ? Object.keys(v).length : String(v).length),
  lower: (v) => String(v ?? '').toLowerCase(),
  upper: (v) => String(v ?? '').toUpperCase(),
  trim: (v) => String(v ?? '').trim(),
  abs: Math.abs, round: (v, d = 0) => Number(Math.round(Number(v) * 10 ** d) / 10 ** d),
  floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt,
  min: (...a) => Math.min(...a.map(Number)), max: (...a) => Math.max(...a.map(Number)), sum: (...a) => a.flat().reduce((x, y) => x + Number(y), 0),
  number: (v) => Number(v), text: (v) => String(v ?? ''), bool: (v) => Boolean(v),
  contains: (a, b) => String(a ?? '').toLowerCase().includes(String(b ?? '').toLowerCase()),
  startsWith: (a, b) => String(a ?? '').toLowerCase().startsWith(String(b ?? '').toLowerCase()),
  endsWith: (a, b) => String(a ?? '').toLowerCase().endsWith(String(b ?? '').toLowerCase()),
  isEmpty: (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length),
  defined: (v) => v !== null && v !== undefined,
};

// ── the parser ───────────────────────────────────────────────────────────────────────────────────
const TOKEN = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?)|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([A-Za-z_][A-Za-z0-9_]*)|(>=|<=|==|!=|&&|\|\||[-+*/%<>()[\].,!]))/giy;

function lex(text) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const start = TOKEN.lastIndex, m = TOKEN.exec(text);
    if (!m) { if (!text.slice(start).trim()) break; throw new ConditionError(`I cannot read "${text.slice(start).trim().slice(0, 20)}" in this condition.`); }
    if (m[1] !== undefined) out.push({ k: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ k: 'str', v: m[2].replace(/\\(.)/g, '$1') });
    else if (m[3] !== undefined) out.push({ k: 'str', v: m[3].replace(/\\(.)/g, '$1') });
    else if (m[4] !== undefined) out.push({ k: 'word', v: m[4] });
    else out.push({ k: 'op', v: m[5] });
  }
  return out;
}

const WORD_OPS = { and: '&&', or: '||', not: '!' };

/** Read an expression into a tree. Throws a ConditionError the user can act on. */
export function parseCondition(text) {
  const t = lex(String(text));
  for (const x of t) if (x.k === 'word' && WORD_OPS[x.v.toLowerCase()]) { x.k = 'op'; x.v = WORD_OPS[x.v.toLowerCase()]; }
  let i = 0;
  const peek = () => t[i], eat = (v) => { if (t[i] && t[i].k === 'op' && t[i].v === v) { i++; return true; } return false; };
  const need = (v) => { if (!eat(v)) throw new ConditionError(`This condition needs a "${v}"${t[i] ? ` before "${t[i].v}"` : ' at the end'}.`); };

  const or = () => { let a = and(); while (eat('||')) a = { k: 'or', a, b: and() }; return a; };
  const and = () => { let a = cmp(); while (eat('&&')) a = { k: 'and', a, b: cmp() }; return a; };
  const cmp = () => {
    let a = add();
    for (;;) {
      const x = peek();
      if (x && x.k === 'op' && ['==', '!=', '>', '>=', '<', '<='].includes(x.v)) { i++; a = { k: 'cmp', op: x.v, a, b: add() }; continue; }
      if (x && x.k === 'word' && x.v.toLowerCase() === 'in') { i++; a = { k: 'in', a, b: add() }; continue; }
      return a;
    }
  };
  const add = () => { let a = mul(); for (;;) { if (eat('+')) a = { k: 'bin', op: '+', a, b: mul() }; else if (eat('-')) a = { k: 'bin', op: '-', a, b: mul() }; else return a; } };
  const mul = () => { let a = unary(); for (;;) { if (eat('*')) a = { k: 'bin', op: '*', a, b: unary() }; else if (eat('/')) a = { k: 'bin', op: '/', a, b: unary() }; else if (eat('%')) a = { k: 'bin', op: '%', a, b: unary() }; else return a; } };
  const unary = () => (eat('!') ? { k: 'not', a: unary() } : eat('-') ? { k: 'neg', a: unary() } : postfix());
  const postfix = () => {
    let a = atom();
    for (;;) {
      if (eat('.')) { const w = peek(); if (!w || w.k !== 'word') throw new ConditionError('A dot must be followed by a name.'); i++; a = { k: 'member', a, name: w.v }; continue; }
      if (eat('[')) { const idx = or(); need(']'); a = { k: 'index', a, idx }; continue; }
      return a;
    }
  };
  const atom = () => {
    const x = peek();
    if (!x) throw new ConditionError('This condition stops too early.');
    if (x.k === 'num' || x.k === 'str') { i++; return { k: 'lit', v: x.v }; }
    if (eat('(')) { const e = or(); need(')'); return e; }
    if (x.k === 'word') {
      i++;
      const low = x.v.toLowerCase();
      if (low === 'true') return { k: 'lit', v: true };
      if (low === 'false') return { k: 'lit', v: false };
      if (low === 'null' || low === 'none') return { k: 'lit', v: null };
      if (peek() && peek().k === 'op' && peek().v === '(') {
        i++;
        const args = [];
        if (!eat(')')) { do { args.push(or()); } while (eat(',')); need(')'); }
        if (!FUNCTIONS[x.v]) throw new ConditionError(`There is no function called "${x.v}". There is: ${Object.keys(FUNCTIONS).join(', ')}.`);
        return { k: 'call', name: x.v, args };
      }
      return { k: 'var', name: x.v };
    }
    throw new ConditionError(`I did not expect "${x.v}" here.`);
  };

  const tree = or();
  if (i < t.length) throw new ConditionError(`There is more after the end of this condition: "${t.slice(i).map((x) => x.v).join(' ')}".`);
  return tree;
}

const truthy = (v) => !(v === false || v === null || v === undefined || v === 0 || v === '' || (Array.isArray(v) && !v.length));
const order = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
const equal = (a, b) => (a === b) || (a != null && b != null && typeof a !== 'object' && typeof b !== 'object' && String(a) === String(b)) || (typeof a === 'number' && b !== '' && Number(b) === a) || (typeof b === 'number' && a !== '' && Number(a) === b);

/**
 * The value a parsed expression works out to: a number, a text, a list, true or false.
 * `evalCondition` is this, read as a yes or a no.
 */
export function evalValue(tree, vars = {}) {
  const go = (n) => {
    switch (n.k) {
      case 'lit': return n.v;
      case 'var': { if (!(n.name in vars)) throw new ConditionError(`This condition uses "${n.name}", which the process has no value for.`); return vars[n.name]; }
      case 'member': { const o = go(n.a); return o == null ? null : o[n.name] ?? null; }
      case 'index': { const o = go(n.a), k = go(n.idx); return o == null ? null : o[k] ?? null; }
      case 'call': return FUNCTIONS[n.name](...n.args.map(go));
      case 'not': return !truthy(go(n.a));
      case 'neg': return -Number(go(n.a));
      case 'and': return truthy(go(n.a)) ? truthy(go(n.b)) : false;
      case 'or': return truthy(go(n.a)) ? true : truthy(go(n.b));
      case 'in': { const b = go(n.b), a = go(n.a); return Array.isArray(b) ? b.some((x) => equal(x, a)) : typeof b === 'object' && b ? a in b : String(b ?? '').includes(String(a ?? '')); }
      case 'bin': { const a = Number(go(n.a)), b = Number(go(n.b)); if (Number.isNaN(a) || Number.isNaN(b)) throw new ConditionError(`"${n.op}" needs numbers on both sides.`); return n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : n.op === '/' ? a / b : a % b; }
      case 'cmp': {
        const a = go(n.a), b = go(n.b);
        if (n.op === '==') return equal(a, b);
        if (n.op === '!=') return !equal(a, b);
        const c = order(a, b);
        return n.op === '>' ? c > 0 : n.op === '>=' ? c >= 0 : n.op === '<' ? c < 0 : c <= 0;
      }
      default: throw new ConditionError('This condition has a part I cannot work out.');
    }
  };
  return go(tree);
}

/** Does this condition hold? */
export const evalCondition = (tree, vars = {}) => truthy(evalValue(tree, vars));

/**
 * A filter: rows of {variable, is, value}, joined by all or any. `is` uses the same words as the
 * Filter rows block, so what a person learns in one place holds in the other.
 */
export function evalFilter(filter, vars = {}) {
  const rows = (filter.conditions || []).filter((c) => c && String(c.variable || '').trim());
  if (!rows.length) throw new ConditionError('This filter has no conditions in it yet.');
  const results = rows.map((c) => {
    if (!(c.variable in vars)) throw new ConditionError(`This filter uses "${c.variable}", which the process has no value for.`);
    const op = OP_ALIAS[c.is] || c.is || '=';
    if (!OPS.includes(op)) throw new ConditionError(`"${c.is}" is not one of: ${OPS.join(', ')}.`);
    return compareOp(op, c.value)(vars[c.variable]);
  });
  return filter.match === 'any' ? results.some(Boolean) : results.every(Boolean);
}

/** Is this way out of a gateway open? `flow.condition` is text, `flow.filter` is the row form. */
export function flowOpen(flow, vars) {
  if (flow.default) return false;                     // the default way is only taken if no other is
  if (flow.filter && (flow.filter.conditions || []).length) return evalFilter(flow.filter, vars);
  const text = String(flow.condition || '').trim();
  if (!text) return true;                             // no condition: always open
  return evalCondition(parseCondition(text), vars);
}

/** What a condition says, in words, for the canvas label. */
export function describeCondition(flow) {
  if (flow.default) return 'otherwise';
  if (flow.filter && (flow.filter.conditions || []).length) {
    const rows = flow.filter.conditions.filter((c) => c && c.variable);
    return rows.map((c) => `${c.variable} ${OP_ALIAS[c.is] || c.is || '='} ${c.value ?? ''}`.trim()).join(flow.filter.match === 'any' ? ' or ' : ' and ');
  }
  return String(flow.condition || '').trim();
}
