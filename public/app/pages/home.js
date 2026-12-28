/** Home: quick create, recents, favourites, recent runs and a map of the product. */
import { h, icon, btn, tag, table, timeAgo, fmtMs, empty } from '../ui.js';

const QUICK = [
  { kind: 'circuit', icon: 'circuit', title: 'Circuit', text: 'Drag gates, watch the state update live.' },
  { route: 'synthesize', icon: 'wand', title: 'Functional Synthesizer', text: 'Declare intent & constraints — explore width-vs-depth Pareto circuits.' },
  { route: 'pqc', icon: 'lock', title: 'PQC & CBOM Scanner', text: 'Audit RSA/ECC exposure, export CycloneDX CBOM & test ML-KEM.' },
  { route: 'compare', icon: 'cloud', title: 'Cloud Cost Comparator', text: 'Compare fidelity, SWAP overhead & cost across 7 backends.' },
];
const AREAS = [
  ['composer', 'circuit', 'Circuit Composer', 'Visual editor with live probabilities, state vector, Q-sphere, Bloch spheres, step-through and two-way OpenQASM.'],
  ['quantum3d', 'box', '3D Quantum & Atomic Lab', 'Real 3D WebGL2 simulator for all 118 atomic orbitals, bonding, thermal noise, Composer-linked 3D gate bench, 7 physics experiments & scale dive.'],
  ['synthesize', 'wand', 'Functional Synthesizer', 'Classiq-style high-level synthesis (MCX, adders, QAOA, Trotter, AQFT) with Width vs. Depth Pareto exploration.'],
  ['pqc', 'lock', 'PQC & CBOM Security Lab', 'Offline Cryptography Bill of Materials scanner (CycloneDX 1.6) plus interactive NIST FIPS 203 ML-KEM lattice lab.'],
  ['compare', 'cloud', 'Cloud Comparator', 'Vendor-neutral cost, routing SWAP overhead, fidelity & queue estimates across 7 backends with HTML/PDF lab reports.'],
  ['arcade', 'star', 'Quantum Arcade', '4 engine-backed interactive games (Bloch Target Rush, QEC Syndrome Detective, Gate Golf, Entanglement Maze).'],
  ['flow', 'flow', 'Flow Canvas (1,014 Examples)', 'Block-and-wire builder with 1,000 real-world quantum workflows (Biology, Astronomy & 2026 Frontiers) and block answers.'],
  ['optimize', 'estimate', 'Optimisation & Benchmark Hub', 'Classical exact baselines vs QAOA plus QOBLIB, DIMACS, QUBO & TSPLIB public benchmark importer.'],
  ['learn', 'text', 'Tutorials & Handbook (471)', '471 plain-English chapters (2,000+ words each), 47 animated & interactive SVG diagrams, quizzes, and 10 live QASM labs.'],
  ['transpiler', 'transpile', 'Transpiler & ZX-Calculus', 'Layout, routing, ZX phase-gadget simplification, pass timeline and equivalence check.'],
  ['simulators', 'noise', 'Simulators & Noise', 'State vector, density matrix, stabilizer, MPS and sparse backends, a backend planner and noise models.'],
  ['matrix', 'matrix', 'Matrix Engine', 'Structural plans, coefficient palettes and block-level reuse, with measured cold and warm costs.'],
  ['qec', 'shield', 'Error Correction', 'Surface and repetition codes, a syndrome explorer, decoders and logical error rate scans.'],
];

export default {
  async mount(el, ctx) {
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const recentBox = h('div'), runsBox = h('div'), favBox = h('div');
    el.appendChild(h('div', { class: 'page-scroll' },
      h('div', { style: 'max-width:1180px;margin:0 auto' },
        h('h1', { style: 'margin:8px 0 4px' }, `${greet}, ${ctx.session.user}`),
        h('div', { class: 'muted', style: 'margin-bottom:20px' }, 'Build, simulate, compile and explain quantum programs. Everything runs on this machine.'),
        h('div', { class: 'grid c4' }, QUICK.map(c => h('div', { class: 'card pad hover', tabindex: 0, role: 'button', onclick: () => (c.kind ? ctx.createFile(c.kind) : ctx.nav(c.route)), onkeydown: (e) => { if (e.key === 'Enter') (c.kind ? ctx.createFile(c.kind) : ctx.nav(c.route)); } },
          h('div', { class: 'row', style: 'margin-bottom:6px' }, h('span', { style: 'color:var(--primary)' }, icon(c.icon, 20)), h('span', { style: 'font-weight:600' }, c.title), h('span', { class: 'right muted' }, icon('plus'))),
          h('div', { class: 'small muted' }, c.text)))),
        h('div', { class: 'grid c2', style: 'margin-top:20px;align-items:start' },
          h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('clock'), 'Recents', h('a', { class: 'right small', href: '#/recents', style: 'font-weight:400' }, 'View all')), recentBox),
          h('div', { class: 'card' }, h('div', { class: 'card-head' }, icon('jobs'), 'Latest runs', h('a', { class: 'right small', href: '#/jobs', style: 'font-weight:400' }, 'View all')), runsBox)),
        h('div', { class: 'card', style: 'margin-top:16px' }, h('div', { class: 'card-head' }, icon('star'), 'Favourites'), favBox),
        h('div', { class: 'section-title', style: 'margin-top:28px' }, 'Explore'),
        h('div', { class: 'grid auto' }, AREAS.map(([id, ic, title, text]) => h('a', { class: 'card pad hover', href: '#/' + id, style: 'color:inherit;text-decoration:none;display:block' },
          h('div', { class: 'row', style: 'margin-bottom:6px' }, h('span', { style: 'color:var(--primary)' }, icon(ic, 18)), h('span', { style: 'font-weight:600' }, title)),
          h('div', { class: 'small muted' }, text)))),
        h('div', { class: 'alert', style: 'margin-top:24px' }, icon('info'), h('div', { class: 'grow small' },
          h('strong', 'About results. '), 'Every result here comes from a simulator on this computer and carries a label saying which backend produced it and whether it is exact or approximate. Nothing here runs on quantum hardware, and no result is a claim of quantum advantage.')))));

    const fileRow = (r) => ({ ...r, name: r.path.split('/').pop(), folder: r.path.split('/').slice(0, -1).join('/') || 'Workspace' });
    const fileCols = [
      { label: 'Name', render: (r) => h('span', { class: 'row gap4' }, icon(ctx.KIND_ICON[r.kind] || 'file'), r.name) },
      { label: 'Location', render: (r) => h('span', { class: 'muted' }, r.folder) },
    ];
    const rec = ctx.recents.list().slice(0, 7).map(fileRow);
    recentBox.appendChild(rec.length ? table([...fileCols, { label: 'Opened', render: (r) => h('span', { class: 'muted' }, timeAgo(r.at)) }], rec, { onRow: (r) => ctx.openFile(r.path, r.kind), compact: true })
      : empty('clock', 'Nothing opened yet', 'Files you open appear here.', btn('Open the workspace', { onClick: () => ctx.nav('workspace') })));
    const favs = ctx.favourites.list().slice(0, 8).map(p => fileRow({ path: p, kind: null }));
    favBox.appendChild(favs.length ? table(fileCols, favs, { onRow: (r) => ctx.openFile(r.path), compact: true }) : h('div', { class: 'small muted', style: 'padding:12px 16px' }, 'Star a file in the Workspace to pin it here.'));
    try {
      const { runs } = await ctx.runs.list({ limit: 7 });
      runsBox.appendChild(runs.length ? table([
        { label: 'Run', render: (r) => r.name || r.id },
        { label: 'Backend', render: (r) => (r.backend ? tag(r.backend, r.exact ? 'green' : 'orange') : '') },
        { label: 'Status', render: (r) => h('span', { class: r.status === 'succeeded' ? 'status-ok' : r.status === 'failed' ? 'status-err' : 'status-run' }, r.status) },
        { label: 'Duration', num: true, render: (r) => fmtMs(r.durationMs) },
        { label: 'When', render: (r) => h('span', { class: 'muted' }, timeAgo(r.startedAt)) },
      ], runs, { onRow: (r) => ctx.nav('jobs', { id: r.id }), compact: true }) : empty('jobs', 'No runs yet', 'Run a circuit or a notebook cell and it is recorded here with its evidence passport.'));
    } catch (e) { runsBox.appendChild(h('div', { class: 'small status-err', style: 'padding:12px 16px' }, e.message)); }
  },
};
