/**
 * src/core/describe.js — plain-English circuit input by fixed patterns, and
 * step explanations. This is pattern matching, not a language model: a phrase
 * it does not recognise is reported, never guessed at.
 */
import { Circuit } from './circuit.js';
import { evolve, probabilities } from './statevector.js';
import { evalParam } from './expr.js';

export const PHRASES = [
  'bell pair on 0 and 1', 'ghz on 4 qubits', 'superposition on all qubits', 'qft on 3 qubits', 'hadamard on qubit 0', 'x on qubit 2',
  'cnot 0 1', 'cz 1 2', 'swap 0 2', 'toffoli 0 1 2', 'rotate qubit 1 about y by pi/3', 'phase pi/4 on qubit 0', 'measure all',
];
const NAMES = { hadamard: 'h', h: 'h', x: 'x', not: 'x', y: 'y', z: 'z', s: 's', t: 't', 'sqrt x': 'sx' };
const TWO = { cnot: 'cx', cx: 'cx', 'controlled not': 'cx', cz: 'cz', swap: 'swap' };
const MAX = 24;

export function describeToCircuit(text) {
  const parts = String(text).toLowerCase().split(/\s*(?:[;,\n]|\.\s|\.$|\band then\b|\bthen\b)\s*/).map(s => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('Describe the circuit, for example: "ghz on 3 qubits, then measure all"');
  const ops = []; let n = 0;
  const q = (v) => { const i = Number(v); if (!(i >= 0 && i < MAX)) throw new Error(`Qubit ${v} is out of range (0–${MAX - 1})`); n = Math.max(n, i + 1); return i; };
  const add = (gate, qubits, params) => ops.push(params ? { gate, qubits, params } : { gate, qubits });
  const all = () => Array.from({ length: n }, (_, i) => i);
  const size = (v) => { const k = Number(v); if (!(k >= 1 && k <= MAX)) throw new Error(`Use 1–${MAX} qubits`); n = Math.max(n, k); return k; };
  let measure = false;
  for (const p of parts) {
    let m;
    if ((m = /^(?:make |create |prepare )?(?:a )?bell (?:pair|state)(?: (?:on|between) (?:qubits )?(\d+) (?:and )?(\d+))?$/.exec(p))) { const a = q(m[1] ?? 0), b = q(m[2] ?? 1); add('h', [a]); add('cx', [a, b]); }
    else if ((m = /^(?:make |create |prepare )?(?:a )?ghz(?: state)? (?:on |of |with )?(\d+)(?: qubits)?$/.exec(p))) { const k = size(m[1]); add('h', [0]); for (let i = 0; i + 1 < k; i++) add('cx', [i, i + 1]); }
    else if ((m = /^(?:uniform )?superposition(?: on| of)? (?:all(?: qubits)?|(\d+) qubits)$/.exec(p))) { if (m[1]) size(m[1]); if (!n) throw new Error('Say how many qubits: "superposition on 3 qubits"'); all().forEach(i => add('h', [i])); }
    else if ((m = /^(?:apply )?(?:a )?qft(?: on| of)? (\d+)(?: qubits)?$/.exec(p))) {
      const k = size(m[1]);
      for (let i = k - 1; i >= 0; i--) { add('h', [i]); for (let j = i - 1; j >= 0; j--) add('cp', [j, i], [Math.PI / 2 ** (i - j)]); }
      for (let i = 0; i < Math.floor(k / 2); i++) add('swap', [i, k - 1 - i]);
    }
    else if ((m = /^(?:apply )?(?:a )?(hadamard|sqrt x|not|[hxyzst])(?: gate)? (?:on|to) (all(?: qubits)?|(?:qubits? )?\d+(?: and \d+)*)$/.exec(p))) {
      const list = m[2].startsWith('all') ? all() : m[2].match(/\d+/g).map(q);
      if (!list.length) throw new Error(`"${p}": no qubits yet; name one, or set the width first`);
      list.forEach(i => add(NAMES[m[1]], [i]));
    }
    else if ((m = /^(cnot|cx|controlled not|cz|swap)(?: from| between| on)?(?: qubits?)? (\d+)(?: (?:to|and|with))? (\d+)$/.exec(p))) { const a = q(m[2]), b = q(m[3]); if (a === b) throw new Error(`"${p}": the two qubits must differ`); add(TWO[m[1]], [a, b]); }
    else if ((m = /^(?:toffoli|ccx|ccnot)(?: on)?(?: qubits)? (\d+) (\d+) (?:to |and )?(\d+)$/.exec(p))) { const list = [q(m[1]), q(m[2]), q(m[3])]; if (new Set(list).size < 3) throw new Error(`"${p}": the three qubits must differ`); add('ccx', list); }
    else if ((m = /^rotate qubit (\d+) (?:about|around) (x|y|z) by (.+)$/.exec(p))) add('r' + m[2], [q(m[1])], [evalParam(m[3])]);
    else if ((m = /^phase (.+?) (?:on|to) qubit (\d+)$/.exec(p))) add('p', [q(m[2])], [evalParam(m[1])]);
    else if (/^measure(?: all(?: qubits)?| everything)?$/.test(p)) measure = true;
    else throw new Error(`Not understood: "${p}". Recognised forms include: ${PHRASES.join(' · ')}`);
  }
  if (!n) throw new Error('No qubits were mentioned');
  if (measure) for (let i = 0; i < n; i++) ops.push({ gate: 'measure', qubits: [i], clbits: [i] });
  const c = { name: 'described circuit', qubits: n, clbits: measure ? n : 0, ops };
  Circuit.from(c).validate();
  return c;
}

/** One sentence on what a layer did, from the states before and after it. */
export function explainStep(before, after, ops) {
  const run = (c) => evolve({ ...c, ops: c.ops.filter(o => o.gate !== 'measure' && o.gate !== 'barrier') }).state;
  if ([...after.ops].some(o => o.cond || o.gate === 'reset' || o.gate === 'measure')) return 'This step or an earlier one measures or resets, so the outcome depends on chance.';
  const a = run(before), b = run(after), pa = probabilities(a), pb = probabilities(b), n = after.qubits;
  const names = ops.map(o => `${o.gate.toUpperCase()} on q${[...(o.controls || []), ...o.qubits].join(', q')}`).join('; ');
  const moved = [];
  for (let i = 0; i < pb.length; i++) if (Math.abs(pb[i] - pa[i]) > 1e-9) moved.push([i, pa[i], pb[i]]);
  if (!moved.length) {
    const same = a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
    return `${names}: ${same ? 'the state is unchanged.' : 'probabilities are unchanged; only phases moved.'}`;
  }
  moved.sort((x, y) => Math.abs(y[2] - y[1]) - Math.abs(x[2] - x[1]));
  return `${names}: ${moved.slice(0, 3).map(([i, x, y]) => `P(${i.toString(2).padStart(n, '0')}) ${x.toFixed(3)} → ${y.toFixed(3)}`).join(', ')}${moved.length > 3 ? `, and ${moved.length - 3} more` : ''}.`;
}
