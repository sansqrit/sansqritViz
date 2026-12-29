/**
 * tests/phase8_synth_dmn_flow.js — Verifies Phase 8 Custom Functional Quantum DSL,
 * State-Preparation Synthesizer, and DMN 1.3 FEEL Decision Tables:
 *   1. Boolean & arithmetic Oracle DSL synthesizes verified diagonal phase oracles
 *   2. Exact arbitrary state preparation reaches fidelity > 0.999999 for 1..4 qubits
 *   3. DMN 1.3 FEEL range/comparison evaluation and QPU routing policy rules
 */
import assert from 'node:assert/strict';
import { synthesizeOracleDsl, synthesizeStatePrep } from '../src/core/synth_dsl.js';
import { SAMPLE_QPU_ROUTING_DMN, matchFeelTest, evaluateDmnTable } from '../src/core/dmn.js';

// 1. Custom Boolean & Arithmetic Oracle DSL
const o1 = synthesizeOracleDsl('(a & b) ^ c');
assert.equal(o1.qubits, 3);
assert.equal(o1.verified, true);
assert.equal(o1.markedCount, 4);

const o2 = synthesizeOracleDsl('x0 + x1 + x2 == 2');
assert.equal(o2.qubits, 3);
assert.equal(o2.verified, true);
assert.equal(o2.markedCount, 3); // 011, 101, 110

// 2. Arbitrary Quantum State Preparation (exact Mottonen RY/RZ synthesis)
const sp2 = synthesizeStatePrep([0.5, 0.5, -0.5, 0.5]);
assert.equal(sp2.qubits, 2);
assert.ok(sp2.fidelity > 0.999999, `Expected 2q state-prep fidelity ~1, got ${sp2.fidelity}`);

const sp3 = synthesizeStatePrep([0.2, -0.3, 0.4, 0.1, -0.5, 0.6, 0.1, -0.25]);
assert.equal(sp3.qubits, 3);
assert.ok(sp3.fidelity > 0.999999, `Expected 3q state-prep fidelity ~1, got ${sp3.fidelity}`);

// 3. DMN 1.3 FEEL Decision Tables
assert.equal(matchFeelTest('[10..50]', 25), true);
assert.equal(matchFeelTest('[10..50]', 51), false);
assert.equal(matchFeelTest('< 0.85', 0.72), true);
assert.equal(matchFeelTest('"IBM", "IonQ"', 'IonQ'), true);

const d1 = evaluateDmnTable(SAMPLE_QPU_ROUTING_DMN, { qubits: 50, fidelity: 0.70, budgetUsd: 10 });
assert.equal(d1.output.target, 'local-exact'); // low fidelity triggers fallback rule #1

const d2 = evaluateDmnTable(SAMPLE_QPU_ROUTING_DMN, { qubits: 16, fidelity: 0.99, budgetUsd: 0 });
assert.equal(d2.output.target, 'rust-statevector');

const d3 = evaluateDmnTable(SAMPLE_QPU_ROUTING_DMN, { qubits: 100, fidelity: 0.92, budgetUsd: 5 });
assert.equal(d3.output.target, 'ibm-heron');

const d4 = evaluateDmnTable(SAMPLE_QPU_ROUTING_DMN, { qubits: 200, fidelity: 0.95, budgetUsd: 10 });
assert.equal(d4.output.target, 'quera-aquila');

console.log('ok   Phase 8 custom Oracle DSL, exact State-Prep synthesis & DMN 1.3 FEEL decision table tests passed');
