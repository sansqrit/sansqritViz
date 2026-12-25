/**
 * src/core/formula.js — safe evaluator for the "formula column" data block.
 *
 * The text is parsed by hand; nothing is ever handed to eval/Function, and the
 * only values reachable are the row's own columns, literals and a fixed list of
 * functions.
 */
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const num = (v) => Number(v);
const FUNCS = {
  abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt, log: Math.log,
  log10: Math.log10, exp: Math.exp, pow: Math.pow, min: Math.min, max: Math.max, sign: Math.sign,
  Number: num, String: (v) => String(v), upper: (v) => String(v).toUpperCase(),
  lower: (v) => String(v).toLowerCase(), len: (v) => String(v).length, parseFloat, parseInt,
};
const LITERALS = { true: true, false: false, null: null, PI: Math.PI, E: Math.E };
// binary operators, loosest first
const LEVELS = [['||'], ['&&'], ['===', '!==', '==', '!='], ['<=', '>=', '<', '>'], ['+', '-'], ['*', '/', '%']];
const APPLY = {
  '||': (a, b) => a || b, '&&': (a, b) => a && b,
  '===': (a, b) => a === b, '!==': (a, b) => a !== b,
  '==': (a, b) => String(a) === String(b), '!=': (a, b) => String(a) !== String(b),
  '<=': (a, b) => num(a) <= num(b), '>=': (a, b) => num(a) >= num(b),
  '<': (a, b) => num(a) < num(b), '>': (a, b) => num(a) > num(b),
  // "+" concatenates only when a side is text that is not a number
  '+': (a, b) => (isText(a) || isText(b) ? String(a) + String(b) : num(a) + num(b)),
  '-': (a, b) => num(a) - num(b), '*': (a, b) => num(a) * num(b),
  '/': (a, b) => num(a) / num(b), '%': (a, b) => num(a) % num(b),
};
const isText = (v) => typeof v === 'string' && (v.trim() === '' || Number.isNaN(Number(v)));

function tokenize(src) {
  const out = [];
  const re = /\s+|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([A-Za-z_]\w*)|(===|!==|==|!=|<=|>=|&&|\|\||\*\*|[-+*/%<>!?:(),.[\]])/y;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    const m = re.exec(src);
    if (!m) throw new Error(`Unexpected character at ${at}`);
    if (m[1]) out.push({ k: 'num', v: Number(m[1]) });
    else if (m[2]) out.push({ k: 'str', v: m[2].slice(1, -1).replace(/\\(.)/g, '$1') });
    else if (m[3]) out.push({ k: 'id', v: m[3] });
    else if (m[4]) out.push({ k: 'op', v: m[4] });
  }
  return out;
}

/** Compile a formula once; the returned function evaluates it for one row. */
export function compileFormula(source) {
  const src = String(source ?? '');
  if (src.length > 2000) throw new Error('Formula is too long');
  const t = tokenize(src);
  let p = 0, depth = 0;
  const is = (v) => t[p] && t[p].k === 'op' && t[p].v === v;
  const eat = (v) => (is(v) ? (p++, true) : false);
  const need = (v) => { if (!eat(v)) throw new Error(`Expected "${v}"`); };
  const column = (name) => (row) => {
    if (!own(row, name)) throw new Error(`No column "${name}"`);
    return row[name];
  };
  const ternary = () => {
    if (++depth > 60) throw new Error('Formula is nested too deeply');
    const c = binary(0);
    let out = c;
    if (eat('?')) { const a = ternary(); need(':'); const b = ternary(); out = (r) => (c(r) ? a(r) : b(r)); }
    depth--;
    return out;
  };
  const binary = (level) => {
    if (level === LEVELS.length) return unary();
    let a = binary(level + 1);
    for (;;) {
      const op = LEVELS[level].find((o) => is(o));
      if (!op) return a;
      p++;
      const left = a, right = binary(level + 1), f = APPLY[op];
      a = (r) => f(left(r), right(r));
    }
  };
  const unary = () => {
    if (++depth > 60) throw new Error('Formula is nested too deeply');
    let out;
    if (eat('-')) { const a = unary(); out = (r) => -num(a(r)); }
    else if (eat('+')) { const a = unary(); out = (r) => num(a(r)); }
    else if (eat('!')) { const a = unary(); out = (r) => !a(r); }
    else {
      const base = atom();
      if (eat('**')) { const e = unary(); out = (r) => num(base(r)) ** num(e(r)); }
      else out = base;
    }
    depth--;
    return out;
  };
  const atom = () => {
    const tok = t[p++];
    if (!tok) throw new Error('Formula ends unexpectedly');
    if (tok.k === 'num' || tok.k === 'str') return () => tok.v;
    if (tok.k === 'op') {
      if (tok.v !== '(') throw new Error(`Unexpected "${tok.v}"`);
      const inner = ternary(); need(')'); return inner;
    }
    let name = tok.v;
    if (name === 'row') {                       // row["col"] or row.col
      if (eat('[')) { const k = t[p++]; if (!k || k.k !== 'str') throw new Error('row[...] needs a quoted column name'); need(']'); return column(k.v); }
      need('.'); const k = t[p++]; if (!k || k.k !== 'id') throw new Error('Expected a column name'); return column(k.v);
    }
    if (name === 'Math' && eat('.')) { const k = t[p++]; name = k ? k.v : ''; }
    if (eat('(')) {
      if (!own(FUNCS, name)) throw new Error(`Unknown function "${name}"`);
      const args = [];
      if (!eat(')')) { do args.push(ternary()); while (eat(',')); need(')'); }
      const fn = FUNCS[name];
      return (r) => fn(...args.map((a) => a(r)));
    }
    if (own(LITERALS, name)) return () => LITERALS[name];
    const lookup = column(name);
    // a column referred to by its sanitised name, e.g. unit_price for "unit price"
    return (r) => {
      if (own(r, name)) return lookup(r);
      const key = Object.keys(r).find((k) => k.replace(/[^a-zA-Z0-9_]/g, '_') === name);
      if (key === undefined) throw new Error(`No column "${name}"`);
      return r[key];
    };
  };
  const top = ternary();
  if (p !== t.length) throw new Error(`Unexpected "${t[p].v}"`);
  return (row) => top(row || {});
}
