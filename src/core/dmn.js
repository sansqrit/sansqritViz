/**
 * src/core/dmn.js — Zero-dependency DMN 1.3 (Decision Model and Notation)
 * Decision Table Evaluator supporting FEEL range/comparison tests and
 * FIRST, UNIQUE, COLLECT, and PRIORITY hit policies.
 */

export const SAMPLE_QPU_ROUTING_DMN = {
  id: 'qpu_routing_policy',
  name: 'Quantum Hardware & Fallback Routing Policy (DMN 1.3)',
  hitPolicy: 'FIRST',
  inputs: ['qubits', 'fidelity', 'budgetUsd'],
  outputs: ['target', 'action'],
  rules: [
    { when: { qubits: '-', fidelity: '< 0.85', budgetUsd: '-' }, then: { target: 'local-exact', action: 'Fallback: fidelity below threshold' } },
    { when: { qubits: '<= 20', fidelity: '-', budgetUsd: '0' }, then: { target: 'rust-statevector', action: 'Run free on Multi-Thread Rust' } },
    { when: { qubits: '[21..36]', fidelity: '>= 0.98', budgetUsd: '>= 5' }, then: { target: 'ionq-forte', action: 'Dispatch to Trapped-Ion QPU' } },
    { when: { qubits: '[21..156]', fidelity: '>= 0.85', budgetUsd: '>= 1' }, then: { target: 'ibm-heron', action: 'Dispatch to IBM Heron QPU' } },
    { when: { qubits: '> 156', fidelity: '-', budgetUsd: '-' }, then: { target: 'quera-aquila', action: 'Route to 256-Atom Neutral-Atom Array' } },
    { when: { qubits: '-', fidelity: '-', budgetUsd: '-' }, then: { target: 'local-mps', action: 'Default local MPS approximate run' } },
  ],
};

/** Evaluate a single FEEL unary test against an input value. */
export function matchFeelTest(expr, val) {
  const s = String(expr ?? '').trim();
  if (!s || s === '-' || s === '*') return true;

  // Comma-separated disjunction: e.g. `"IBM", "IonQ"` or `1, 2, 3`
  if (s.includes(',') && !/^[\[\(].*[\]\)]$/.test(s)) {
    return s.split(',').some((part) => matchFeelTest(part, val));
  }
  const numVal = Number(val);
  // Interval: [a..b], (a..b), [a..b), (a..b]
  const rng = /^([\[\(])\s*(-?\d*\.?\d+)\s*\.\.\s*(-?\d*\.?\d+)\s*([\]\)])$/.exec(s);
  if (rng) {
    if (!Number.isFinite(numVal)) return false;
    const lo = Number(rng[2]), hi = Number(rng[3]);
    const okLo = rng[1] === '[' ? numVal >= lo : numVal > lo;
    const okHi = rng[4] === ']' ? numVal <= hi : numVal < hi;
    return okLo && okHi;
  }
  // Comparison operators
  const cmp = /^(<=|>=|!=|==|=|<|>)\s*(.+)$/.exec(s);
  if (cmp) {
    const rhsRaw = cmp[2].trim().replace(/^["']|["']$/g, '');
    const rhsNum = Number(rhsRaw);
    if (Number.isFinite(numVal) && Number.isFinite(rhsNum)) {
      if (cmp[1] === '<=') return numVal <= rhsNum;
      if (cmp[1] === '>=') return numVal >= rhsNum;
      if (cmp[1] === '<') return numVal < rhsNum;
      if (cmp[1] === '>') return numVal > rhsNum;
      if (cmp[1] === '!=') return numVal !== rhsNum;
      return numVal === rhsNum;
    }
    return cmp[1] === '!=' ? String(val) !== rhsRaw : String(val) === rhsRaw;
  }
  const clean = s.replace(/^["']|["']$/g, '');
  if (Number.isFinite(numVal) && Number.isFinite(Number(clean)) && clean !== '') return numVal === Number(clean);
  return String(val).toLowerCase() === clean.toLowerCase();
}

/** Evaluate a DMN 1.3 decision table on an input record. */
export function evaluateDmnTable(dmn, input = {}) {
  const hitPolicy = String(dmn.hitPolicy || 'FIRST').toUpperCase();
  const matched = [];
  (dmn.rules || []).forEach((rule, idx) => {
    const ok = (dmn.inputs || []).every((k) => matchFeelTest(rule.when?.[k], input[k]));
    if (ok) matched.push({ ruleIndex: idx + 1, ...rule.then });
  });
  if (hitPolicy === 'COLLECT') return { hitPolicy, matched, output: matched };
  if (hitPolicy === 'UNIQUE' && matched.length > 1) {
    return { hitPolicy, matched, output: matched[0], warning: `UNIQUE hit policy violated: ${matched.length} rules matched.` };
  }
  return { hitPolicy, matched, output: matched[0] || null };
}
