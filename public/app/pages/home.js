/** Home: role-aware onboarding, live QPU status, quick create, recents, favourites, recent runs & product map. */
import { h, icon, btn, tag, table, timeAgo, fmtMs, empty, mount } from '../ui.js';

const MODE_PATHS = {
  student: {
    title: 'Student Guided Path (Start Here)',
    desc: 'Build your first Bell pair, see qubits rotate in 3D, play interactive puzzles, and read plain-English chapters.',
    steps: [
      { label: '1. Build a Bell Pair', route: 'composer', icon: 'circuit' },
      { label: '2. Explore 3D Bloch & Atoms', route: 'quantum3d', icon: 'box' },
      { label: '3. Play Quantum Arcade', route: 'arcade', icon: 'star' },
      { label: '4. Read Tutorials (Part 1)', route: 'learn', icon: 'text' },
    ],
  },
  engineer: {
    title: 'Quantum & Data Engineer Workbench',
    desc: 'Synthesize circuits, transpile for real chips, wire Flow/BPMN pipelines, audit PQC CBOMs, and automate via Swagger/OAuth/MCP.',
    steps: [
      { label: 'Flow Canvas (1,014 Examples)', route: 'flow', icon: 'flow' },
      { label: 'Transpiler & Hardware Compare', route: 'transpiler', icon: 'transpile' },
      { label: 'API, OAuth & MCP Console', route: 'apidocs', icon: 'lock' },
      { label: 'PQC & CBOM Scanner', route: 'pqc', icon: 'lock' },
    ],
  },
  scientist: {
    title: 'Research Scientist Studio',
    desc: 'Full 40-tab research environment: 112 native Rust studies, Campaigns & Sweeps, QEC thresholds, Chemistry, Pulse Control & IBM Hardware.',
    steps: [
      { label: '3D Research Studio & Campaigns', route: 'quantum3d', icon: 'box' },
      { label: 'Error Correction (QEC)', route: 'qec', icon: 'shield' },
      { label: 'Chemistry & Dynamics/Pulse', route: 'chemistry', icon: 'flask' },
      { label: 'Jobs, Passports & Repro Bundles', route: 'jobs', icon: 'jobs' },
    ],
  },
};

const QUICK = [
  { kind: 'circuit', icon: 'circuit', title: 'Circuit', text: 'Drag gates, watch the state update live, or Run on IBM.' },
  { route: 'quantum3d', icon: 'box', title: '3D Quantum Lab', text: '112 studies, Campaigns, Orbitals, Bonding, TDSE & Gate Bench.' },
  { route: 'synthesize', icon: 'wand', title: 'Functional Synthesizer', text: 'Declare intent & constraints — explore width-vs-depth Pareto circuits.' },
  { route: 'apidocs', icon: 'lock', title: 'API, OAuth & MCP', text: 'Swagger UI, OAuth 2.0, Scoped Tokens & 20-tool MCP server.' },
];
const AREAS = [
  ['composer', 'circuit', 'Circuit Composer', 'Visual editor with live probabilities, state vector, Q-sphere, Bloch spheres, OpenQASM 3 & direct Run on IBM.'],
  ['quantum3d', 'box', '3D Quantum & Atomic Lab', 'Research Studio, 112 native Rust studies, Campaigns & Sweeps, 118 atomic orbitals, bonding, Gate Bench, Calibration & TDSE.'],
  ['synthesize', 'wand', 'Functional Synthesizer', 'Classiq-style high-level synthesis (MCX, adders, QAOA, Trotter, AQFT) with Width vs. Depth Pareto exploration.'],
  ['pqc', 'lock', 'PQC & CBOM Security Lab', 'Offline Cryptography Bill of Materials scanner (CycloneDX 1.6) plus interactive NIST FIPS 203 ML-KEM lattice lab.'],
  ['compare', 'cloud', 'Cloud Comparator', 'Vendor-neutral cost, routing SWAP overhead, fidelity & queue estimates across 7 backends with HTML/PDF lab reports.'],
  ['arcade', 'star', 'Quantum Arcade', '4 engine-backed interactive games (Bloch Target Rush, QEC Syndrome Detective, Gate Golf, Entanglement Maze).'],
  ['flow', 'flow', 'Flow Canvas (1,014 Examples)', 'Block-and-wire builder with 1,000 real-world quantum workflows, Rust codegen & direct Run on IBM.'],
  ['optimize', 'estimate', 'Optimisation & Benchmark Hub', 'Classical exact baselines vs QAOA plus QOBLIB, DIMACS, QUBO & TSPLIB public benchmark importer.'],
  ['learn', 'text', 'Tutorials & Handbook (495)', '495 structured chapters across 21 Parts including 3D Lab, Campaigns, REST API, OAuth 2.0 & MCP.'],
  ['transpiler', 'transpile', 'Transpiler & ZX-Calculus', 'Layout, routing, ZX phase-gadget simplification, pass timeline and equivalence check.'],
  ['simulators', 'noise', 'Simulators & Noise', 'State vector, density matrix, stabilizer, MPS and sparse backends, a backend planner and noise models.'],
  ['matrix', 'matrix', 'Matrix Engine', 'Structural plans, coefficient palettes and block-level reuse, with measured cold and warm costs.'],
  ['qec', 'shield', 'Error Correction', 'Surface, repetition & qLDPC codes, syndrome explorer, decoders and logical error rate scans.'],
];

export default {
  async mount(el, ctx) {
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    const recentBox = h('div'), runsBox = h('div'), favBox = h('div'), guideBox = h('div'), qpuBadge = h('div', { class: 'row gap4' });

    function renderGuide() {
      const m = MODE_PATHS[ctx.mode || 'scientist'] || MODE_PATHS.scientist;
      mount(guideBox, h('div', { class: 'card pad', style: 'margin-bottom:16px;border-left:4px solid var(--primary)' },
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:6px' },
          h('strong', m.title),
          tag(`Mode: ${ctx.mode || 'scientist'}`, 'blue'),
          h('span', { class: 'right small muted' }, 'Switch Student / Engineer / Scientist anytime in the top bar')),
        h('div', { class: 'small muted', style: 'margin-bottom:10px' }, m.desc),
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
          m.steps.map((s) => btn(s.label, { icon: s.icon, sm: true, onClick: () => ctx.nav(s.route) })))));
    }
    renderGuide();
    const onMode = () => renderGuide();
    window.addEventListener('sq-mode', onMode);

    ctx.api.get('/api/v4/ibm/health').then((info) => {
      mount(qpuBadge,
        info.ready ? tag(`IBM QPU: ${info.reachable ? `${info.online}/${info.backends} online` : 'credentials saved'}`, info.reachable ? 'green' : 'blue')
          : tag('Local Simulator Mode (IBM QPU optional in Settings)', ''),
        btn(info.ready ? 'Jobs' : 'Connect IBM Token', { sm: true, kind: 'ghost', onClick: () => ctx.nav(info.ready ? 'jobs' : 'settings') }));
    }).catch(() => {});

    el.appendChild(h('div', { class: 'page-scroll' },
      h('div', { style: 'max-width:1180px;margin:0 auto' },
        h('div', { class: 'row', style: 'flex-wrap:wrap;gap:10px;align-items:center;margin:8px 0 4px' },
          h('h1', { style: 'margin:0' }, `${greet}, ${ctx.session.user}`),
          h('span', { class: 'right' }, qpuBadge)),
        h('div', { class: 'muted', style: 'margin-bottom:16px' }, 'Build, simulate, compile and explain quantum programs locally — or dispatch directly to IBM Quantum hardware.'),
        guideBox,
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
          h('strong', 'About results. '), 'Local runs execute on exact or explicitly labeled approximate simulators on this computer. Hardware runs only contact IBM Cloud when you save your own API token in Settings and click “Run on IBM”. Every run carries an evidence passport.')))));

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
    return () => window.removeEventListener('sq-mode', onMode);
  },
};
