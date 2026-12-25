/** Help: what each area does, keyboard shortcuts, conventions and honest limits. */
import { h, icon, table } from '../ui.js';

const SHORTCUTS = [
  ['Anywhere', 'Ctrl+K or Ctrl+P', 'Search files, pages, algorithms and actions'],
  ['Composer', 'Ctrl+Z / Ctrl+Y', 'Undo / redo'],
  ['Composer', 'Delete', 'Delete the selected gates'],
  ['Composer', 'Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+D', 'Copy, cut, paste, duplicate gates'],
  ['Composer', 'Ctrl+A', 'Select every gate'],
  ['Composer', 'Shift+click', 'Add a gate to the selection'],
  ['Composer', 'Ctrl+Enter', 'Open the Run dialog'],
  ['Composer', '← / → in Inspect mode', 'Step through the circuit'],
  ['Composer, Notebook', 'Ctrl+S', 'Save'],
  ['Notebook', 'Ctrl+Enter', 'Run the cell'],
  ['Notebook', 'Shift+Enter', 'Run the cell and move to the next one'],
  ['Editors', 'Tab / Shift+Tab', 'Indent / outdent'],
  ['Editors', 'Ctrl+/', 'Toggle comment'],
];
const AREAS = [
  ['circuit', 'Circuit Composer', 'Drag gates onto wires. Probabilities, the state vector, the Q-sphere and Bloch spheres update as you edit. Inspect mode steps through column by column. The OpenQASM tab is two-way: edit the text and the diagram follows.'],
  ['notebook', 'Notebooks', 'Cells in Markdown, OpenQASM, Sansqrit DSL and Python. Start a cell with %python, %qasm, %dsl or %md to switch its language.'],
  ['transpile', 'Transpiler', 'Maps a circuit onto a device: layout, routing over the coupling map, translation to the native gate set, optimisation, and an equivalence check.'],
  ['noise', 'Simulators & Noise', 'Several simulation backends and a planner that explains which one fits a circuit and why. Noise models for realistic runs.'],
  ['shield', 'Error Correction', 'Stabilizer codes, a syndrome explorer, decoders, and logical error rate experiments.'],
  ['estimate', 'Resource Estimator', 'Physical qubits and runtime for a fault-tolerant run. Every assumption is listed and editable.'],
  ['matrix', 'Matrix Engine', 'The Matrix Intelligence Core: compile the structure of a matrix product once, then bind numbers. Shows plans, reuse and measured costs.'],
  ['flask', 'Experiments', 'VQE, QAOA and error mitigation with convergence charts and exact classical references.'],
  ['bolt', 'Decision Functions', 'The Sansqrit SDK function registry (routing, scheduling, portfolios and more), run through the Python kernel with an evidence passport.'],
  ['flow', 'Flow Canvas', 'The block-and-wire workflow builder for ETL, data science and quantum blocks.'],
  ['jobs', 'Jobs & Runs', 'Every run with its evidence passport: backend, seed, shots, exactness and runtime.'],
];

export default {
  async mount(el, ctx) {
    el.append(h('div', { class: 'page-head' }, h('h1', 'Help')), h('div', { class: 'page-scroll' }, h('div', { style: 'max-width:980px' },
      h('div', { class: 'section-title' }, 'What is where'),
      h('div', { class: 'card' }, table([{ label: 'Area', width: '220px', render: (r) => h('a', { class: 'row gap4', href: '#/' + ({ circuit: 'composer', notebook: 'notebook', transpile: 'transpiler', noise: 'simulators', shield: 'qec', estimate: 'estimator', matrix: 'matrix', flask: 'experiments', bolt: 'functions', flow: 'flow', jobs: 'jobs' }[r[0]]) }, icon(r[0]), r[1]) }, { label: 'What it does', render: (r) => r[2] }], AREAS)),
      h('div', { class: 'section-title', style: 'margin-top:24px' }, 'Keyboard shortcuts'),
      h('div', { class: 'card' }, table([{ label: 'Where', width: '170px', render: (r) => h('span', { class: 'muted' }, r[0]) }, { label: 'Keys', width: '260px', render: (r) => h('span', { class: 'mono' }, r[1]) }, { label: 'Action', render: (r) => r[2] }], SHORTCUTS, { compact: true })),
      h('div', { class: 'section-title', style: 'margin-top:24px' }, 'Conventions'),
      h('div', { class: 'card pad prose' }, h('ul',
        h('li', 'Qubit 0 is the top wire and the least significant bit. Bit strings are printed with qubit 0 on the right, the same as Qiskit.'),
        h('li', 'For controlled gates the control qubits come first in the qubit list.'),
        h('li', 'Angles accept numbers, expressions such as 3*pi/8, and names such as theta that become sweepable parameters.'),
        h('li', 'Counts are reproducible: the same circuit, shots and seed give the same result.'))),
      h('div', { class: 'section-title', style: 'margin-top:24px' }, 'Honest limits'),
      h('div', { class: 'card pad prose' }, h('ul',
        h('li', 'Everything runs on simulators on this computer. Nothing here runs on quantum hardware.'),
        h('li', 'The exact state-vector simulator stores 2ⁿ amplitudes and is capped at 26 qubits. Wider circuits need a backend that fits their structure (stabilizer for Clifford circuits, MPS for low entanglement, sparse for few non-zero amplitudes); the planner says which one applies and refuses when none does.'),
        h('li', 'Every result carries a label: exact, simulated, approximate, estimate, research, toy or illustrative. Approximate backends report their truncation error.'),
        h('li', 'No result here is a claim of quantum advantage. Optimisation pages show the classical baseline next to the quantum heuristic.'),
        h('li', 'When a backend cannot run a circuit, you get an error that says why. There is no silent switch to another backend.'))),
      h('div', { class: 'small muted', style: 'margin-top:20px' }, `Sansqrit ${ctx.session.version}`))));
  },
};
