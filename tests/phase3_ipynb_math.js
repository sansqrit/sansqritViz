/**
 * tests/phase3_ipynb_math.js — Verifies Phase 3 Notebook & Math Engine upgrades:
 *   1. Jupyter .ipynb (nbformat 4.5) <-> Sansqrit .sqnb two-way conversion
 *   2. Offline LaTeX Math Renderer (Greek, bra-ket, fractions, roots, matrices, price safety)
 */
import assert from 'node:assert/strict';
import { fromIpynb, toIpynb } from '../src/core/ipynb.js';
import { renderLatexToHtml, renderInlineMathInHtml } from '../src/core/math_render.js';

// 1. Two-way .ipynb round-trip
const sqnb = {
  format: 'sansqrit.notebook/1',
  title: 'Bell Hardware Study',
  defaultLanguage: 'qasm',
  settings: { shots: 2048, seed: 7 },
  cells: [
    { id: 'm1', type: 'markdown', source: '# Bell Pair\nState: $|\\Phi^+\\rangle = \\frac{1}{\\sqrt{2}}(|00\\rangle + |11\\rangle)$' },
    { id: 'q1', type: 'code', language: 'qasm', executionCount: 1, source: 'OPENQASM 3.0;\nqubit[2] q;\nh q[0]; cx q[0], q[1];', outputs: { counts: { '00': 1020, '11': 1028 } } },
    { id: 'p1', type: 'code', language: 'python', executionCount: 2, source: 'print("hello")', outputs: { streams: [{ type: 'stdout', text: 'hello\n' }] } },
  ],
};
const ipynb = toIpynb(sqnb);
assert.equal(ipynb.nbformat, 4);
assert.equal(ipynb.nbformat_minor, 5);
assert.equal(ipynb.cells.length, 3);
assert.equal(ipynb.cells[0].cell_type, 'markdown');
assert.ok(ipynb.cells[1].source.join('').startsWith('%%qasm\n'));
assert.equal(ipynb.cells[1].outputs[0].output_type, 'execute_result');
assert.equal(ipynb.cells[2].outputs[0].output_type, 'stream');

const back = fromIpynb(JSON.stringify(ipynb), 'Bell.ipynb');
assert.equal(back.format, 'sansqrit.notebook/1');
assert.equal(back.title, 'Bell Hardware Study');
assert.equal(back.cells.length, 3);
assert.equal(back.cells[1].language, 'qasm');
assert.ok(back.cells[1].source.includes('OPENQASM 3.0'));
assert.equal(back.cells[2].language, 'python');
assert.equal(back.cells[2].outputs.streams[0].text, 'hello\n');

// 2. Offline LaTeX Math Renderer
const bellHtml = renderLatexToHtml('\\ket{\\Phi^+} = \\frac{1}{\\sqrt{2}}(\\ket{00} + \\ket{11})', true);
assert.ok(bellHtml.includes('sq-math-block'));
assert.ok(bellHtml.includes('Φ') && bellHtml.includes('sq-frac') && bellHtml.includes('√'));

const matHtml = renderLatexToHtml('\\begin{pmatrix} 0 & 1 \\\\ 1 & 0 \\end{pmatrix}', false);
assert.ok(matHtml.includes('sq-mat') && matHtml.includes('<table>'));

const line = renderInlineMathInHtml('Cost is \\$100 and energy $E = \\hbar \\omega$ with <code>$x$</code> untouched.');
assert.ok(line.includes('Cost is $100'));
assert.ok(line.includes('ℏ') && line.includes('ω'));
assert.ok(line.includes('<code>$x$</code>'));

console.log('ok   Phase 3 .ipynb round-trip & offline LaTeX math renderer tests passed');
