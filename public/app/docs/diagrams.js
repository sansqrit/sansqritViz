/**
 * public/app/docs/diagrams.js — Crisp, animated, theme-aware offline SVG diagrams
 * embedded across the Tutorials documentation portal (#/learn). Zero external assets.
 * Animations use compositor-friendly CSS transforms/opacity/stroke-dashoffset, respect
 * prefers-reduced-motion, and pair with live interactive physics controls in interactive_svg.js.
 */

const wrap = (title, body, h = 230, key = '') => `
<figure class="tut-fig tut-anim"${key ? ` data-diagram="${key}"` : ''}>
  <svg viewBox="0 0 760 ${h}" width="100%" role="img" aria-label="${title}" xmlns="http://www.w3.org/2000/svg" style="font-family:system-ui,Segoe UI,sans-serif;max-width:760px;height:auto;display:block">
    <rect x="1" y="1" width="758" height="${h - 2}" rx="12" fill="var(--bg2,#f8fafc)" stroke="var(--border,#cbd5e1)" stroke-width="1.5"/>
    ${body}
  </svg>
  <figcaption>${title}</figcaption>
</figure>`;

const box = (x, y, w, h, fill, stroke, t1, t2 = '', tc = '#0f172a') => {
  const lines = t2 ? String(t2).split('\n') : [];
  const totalLines = (t1 ? 1 : 0) + lines.length;
  const step = Math.min(16, (h - 16) / Math.max(1, totalLines));
  const blockH = (totalLines - 1) * step;
  const startY = y + h / 2 - blockH / 2 + 4;
  const t1y = startY;
  const subStart = t1 ? startY + step + (lines.length === 1 ? 2 : 0) : startY;
  const sub = lines.map((ln, idx) => `<text x="${x + w / 2}" y="${(subStart + idx * step).toFixed(1)}" text-anchor="middle" font-size="10.2" fill="${tc}" opacity="0.86">${ln}</text>`).join('');
  return `
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${stroke}" stroke-width="1.6"/>
  ${t1 ? `<text x="${x + w / 2}" y="${t1y.toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${tc}">${t1}</text>` : ''}
  ${sub}`;
};

const arrow = (x1, y1, x2, y2, c = '#475569') => `
  <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="2" opacity="0.35"/>
  <line class="tut-flow-dash" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="2.2" stroke-dasharray="6 5" marker-end="url(#tutArr)"/>`;

const defs = `<defs><marker id="tutArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#475569"/></marker></defs>`;

const RAW_DIAGRAMS = {
  arch_overview: wrap('How Sansqrit Visual Really Works (4 Honest Layers from docs/ARCHITECTURE.md)', `
    ${defs}
    ${box(24, 16, 712, 46, '#dbeafe', '#2563eb', '1. Surfaces (What You Click & Type)', 'Visual Flow Canvas · Circuit Composer · Notebooks · BPMN Processes · Terminal · CLI · Python · MCP', '#1e3a8a')}
    ${arrow(380, 62, 380, 76)}
    ${box(24, 78, 712, 46, '#e0e7ff', '#4f46e5', '2. Control Plane (Node.js — Zero npm Packages)', '9 Contracts · Local Mode (in-process) & Service Mode (quotas/tenants) · Planner · Worker Threads', '#312e81')}
    ${arrow(380, 124, 380, 138)}
    ${box(24, 140, 712, 46, '#dcfce7', '#16a34a', '3. Execution (Native Rust sqv-engine — Zero External Crates)', '276 Ops · Dense State Vector · MPS · Stabilizer · Decision Diagrams · Density · Matrix Cache', '#14532d')}
    ${arrow(380, 186, 380, 200)}
    ${box(24, 202, 712, 44, '#fef3c7', '#d97706', '4. Foundations (One Unified Column: Storage & Safety)', 'SMX Matrix Store · CSV/JSON/Parquet/SQLite · Supply Chain Digest · Recovery · Signed Plugins · Audit', '#78350f')}
  `, 262),

  qubit_coin: wrap('Classical Bit (Light Switch) vs Qubit (Superposition)', `
    ${box(34, 34, 300, 162, '#e2e8f0', '#64748b', '', '')}
    <text x="184" y="62" text-anchor="middle" font-size="14" font-weight="700" fill="#0f172a">Classical Bit</text>
    <circle cx="124" cy="118" r="32" fill="#f8fafc" stroke="#334155" stroke-width="2.5"/>
    <text x="124" y="125" text-anchor="middle" font-size="22" font-weight="800" fill="#0f172a">0</text>
    <text x="184" y="124" text-anchor="middle" font-size="13" font-weight="700" fill="#64748b">OR</text>
    <circle cx="244" cy="118" r="32" fill="#0f172a" stroke="#0f172a" stroke-width="2.5"/>
    <text x="244" y="125" text-anchor="middle" font-size="22" font-weight="800" fill="#fff">1</text>
    <text x="184" y="176" text-anchor="middle" font-size="11.5" fill="#334155">Only one answer at a time — like a light switch</text>

    ${box(426, 34, 300, 162, '#dbeafe', '#2563eb', '', '')}
    <text x="576" y="62" text-anchor="middle" font-size="14" font-weight="700" fill="#1e3a8a">Quantum Bit (Qubit)</text>
    <ellipse class="tut-pulse" cx="576" cy="116" rx="74" ry="42" fill="#93c5fd" opacity="0.28"/>
    <ellipse class="tut-flow-dash" cx="576" cy="116" rx="68" ry="38" fill="#bfdbfe" stroke="#1d4ed8" stroke-width="2.5" stroke-dasharray="8 4"/>
    <g class="tut-spin-slow" style="transform-origin:576px 116px">
      <circle cx="644" cy="116" r="5.5" fill="#dc2626"/>
      <circle cx="508" cy="116" r="4.5" fill="#2563eb"/>
    </g>
    <text x="576" y="111" text-anchor="middle" font-size="14" font-weight="800" fill="#1e3a8a">α|0⟩ + β|1⟩</text>
    <text x="576" y="131" text-anchor="middle" font-size="10.8" fill="#1e40af">Coherent wave blend (|α|² + |β|² = 1)</text>
    <text x="576" y="176" text-anchor="middle" font-size="11.5" fill="#1e3a8a">Superposition persists until measured</text>
    <text x="380" y="122" text-anchor="middle" font-size="20" font-weight="800" fill="#2563eb">vs</text>
  `, 220),

  bloch_sphere: wrap('The Bloch Sphere: A Globe Map for One Qubit', `
    <circle cx="240" cy="118" r="82" fill="#eff6ff" stroke="#2563eb" stroke-width="2"/>
    <ellipse cx="240" cy="118" rx="82" ry="26" fill="none" stroke="#93c5fd" stroke-width="1.5" stroke-dasharray="5 4"/>
    <line x1="240" y1="24" x2="240" y2="212" stroke="#1e293b" stroke-width="1.5"/>
    <line x1="145" y1="118" x2="335" y2="118" stroke="#64748b" stroke-width="1.2"/>
    <line x1="240" y1="118" x2="292" y2="66" stroke="#dc2626" stroke-width="3"/>
    <circle cx="292" cy="66" r="5" fill="#dc2626"/>
    <text x="240" y="18" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">|0⟩ North Pole (Z = +1)</text>
    <text x="240" y="226" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">|1⟩ South Pole (Z = −1)</text>
    <text x="342" y="122" font-size="11.5" font-weight="700" fill="#2563eb">|+⟩</text>
    <text x="116" y="122" font-size="11.5" font-weight="700" fill="#2563eb">|−⟩</text>
    <text x="302" y="64" font-size="11" font-weight="700" fill="#dc2626">|ψ⟩ state</text>
    ${box(410, 38, 316, 158, '#f8fafc', '#cbd5e1', '', '')}
    <text x="430" y="68" font-size="13" font-weight="700" fill="#0f172a">How Gates Spin the Arrow:</text>
    <text x="430" y="96" font-size="12" fill="#334155">• X gate → flips North ↔ South (180° flip)</text>
    <text x="430" y="120" font-size="12" fill="#334155">• H gate → tips North Pole to the Equator |+⟩</text>
    <text x="430" y="144" font-size="12" fill="#334155">• Z gate → spins around Equator (|+⟩ ↔ |−⟩)</text>
    <text x="430" y="168" font-size="12" fill="#334155">• RX/RY/RZ → tilts by any angle you type!</text>
  `, 238),

  bell_circuit: wrap('Entanglement: Building a Bell Pair (Correlated Qubits)', `
    <text x="42" y="72" font-size="13" font-weight="700" fill="#0f172a">q[0] |0⟩</text>
    <text x="42" y="142" font-size="13" font-weight="700" fill="#0f172a">q[1] |0⟩</text>
    <line x1="110" y1="68" x2="610" y2="68" stroke="#334155" stroke-width="2"/>
    <line x1="110" y1="138" x2="610" y2="138" stroke="#334155" stroke-width="2"/>
    <line class="tut-flow-dash" x1="110" y1="68" x2="610" y2="68" stroke="#2563eb" stroke-width="2.4" stroke-dasharray="10 14" opacity="0.7"/>
    <line class="tut-flow-dash" x1="350" y1="138" x2="610" y2="138" stroke="#7c3aed" stroke-width="2.4" stroke-dasharray="10 14" opacity="0.7"/>
    <rect x="190" y="42" width="52" height="52" rx="8" fill="#2563eb"/>
    <text x="216" y="75" text-anchor="middle" font-size="22" font-weight="800" fill="#fff">H</text>
    <line class="tut-pulse" x1="350" y1="68" x2="350" y2="138" stroke="#7c3aed" stroke-width="3.5"/>
    <circle class="tut-pulse" cx="350" cy="68" r="9" fill="#7c3aed"/>
    <circle cx="350" cy="138" r="18" fill="#f5f3ff" stroke="#7c3aed" stroke-width="3"/>
    <line x1="336" y1="138" x2="364" y2="138" stroke="#7c3aed" stroke-width="2.5"/>
    <line x1="350" y1="124" x2="350" y2="152" stroke="#7c3aed" stroke-width="2.5"/>
    <rect x="490" y="46" width="44" height="44" rx="6" fill="#0f172a"/>
    <rect x="490" y="116" width="44" height="44" rx="6" fill="#0f172a"/>
    <text x="512" y="74" text-anchor="middle" font-size="14" font-weight="700" fill="#fff">M</text>
    <text x="512" y="144" text-anchor="middle" font-size="14" font-weight="700" fill="#fff">M</text>
    <text class="tut-pulse" x="640" y="96" font-size="13" font-weight="700" fill="#16a34a">50% → 00</text>
    <text class="tut-pulse" x="640" y="118" font-size="13" font-weight="700" fill="#16a34a">50% → 11</text>
    <text x="380" y="196" text-anchor="middle" font-size="12" fill="#475569">Correlated Bell state (|00⟩ + |11⟩)/√2 — both qubits always agree without noise.</text>
  `, 216),

  flow_pipeline: wrap('Visual Flow Canvas: Connecting Typed Blocks into Pipelines', `
    ${defs}
    ${box(22, 66, 122, 74, '#fef3c7', '#d97706', '1. Source', 'Data or Circuit', '#78350f')}
    ${arrow(144, 103, 174, 103)}
    ${box(176, 66, 128, 74, '#dbeafe', '#2563eb', '2. Prepare', 'Filter / Compile', '#1e3a8a')}
    ${arrow(304, 103, 334, 103)}
    ${box(336, 66, 128, 74, '#ede9fe', '#7c3aed', '3. Quantum Run', 'Sim / Noise / ZNE', '#4c1d95')}
    ${arrow(464, 103, 494, 103)}
    ${box(496, 66, 120, 74, '#dcfce7', '#16a34a', '4. Chart/Table', 'See the Answer!', '#14532d')}
    ${arrow(616, 103, 646, 103)}
    ${box(648, 66, 90, 74, '#fee2e2', '#dc2626', '5. End', 'Clean Finish', '#7f1d1d')}
    <text x="380" y="180" text-anchor="middle" font-size="12" fill="#475569">Color-coded ports prevent wrong plugs: circuit → circuit, table → table, chart → report!</text>
  `, 208),

  matrix_engine: wrap('Matrix Engine: Picking the Smartest Fast Brain for Your Circuit', `
    ${defs}
    ${box(24, 78, 150, 68, '#e0e7ff', '#4f46e5', 'Your Circuit', 'gates & qubits', '#312e81')}
    ${arrow(174, 112, 224, 46)}
    ${arrow(174, 112, 224, 96)}
    ${arrow(174, 112, 224, 146)}
    ${arrow(174, 112, 224, 196)}
    ${box(226, 20, 260, 40, '#dcfce7', '#16a34a', 'Stabilizer (Clifford)', 'Up to 4,096 qubits! Exact', '#14532d')}
    ${box(226, 70, 260, 40, '#dbeafe', '#2563eb', 'Sparse / Factorized', 'Few non-zero states · Exact', '#1e3a8a')}
    ${box(226, 120, 260, 40, '#fef3c7', '#d97706', 'Dense State Vector', 'Any gates up to 26 qubits · Exact', '#78350f')}
    ${box(226, 170, 260, 40, '#fce7f3', '#db2777', 'MPS / Pruning (Opt-in)', 'Low entanglement · Shows error!', '#831843')}
    ${arrow(486, 40, 536, 112)}
    ${arrow(486, 90, 536, 112)}
    ${arrow(486, 140, 536, 112)}
    ${arrow(486, 190, 536, 112)}
    ${box(538, 66, 198, 92, '#f1f5f9', '#475569', 'SMX Cache & Plan', 'Reuses work only when\nmeasured to be faster!', '#0f172a')}
  `, 232),

  bpmn_pool_lane: wrap('Business Processes (BPMN 2.0): Pool with Embedded Swimlanes', `
    ${defs}
    <rect x="28" y="24" width="704" height="176" rx="10" fill="#ffffff" stroke="#0f172a" stroke-width="2.2"/>
    <rect x="28" y="24" width="44" height="176" rx="8" fill="#1e293b"/>
    <text x="54" y="112" text-anchor="middle" transform="rotate(-90 54 112)" font-size="13" font-weight="700" fill="#fff">Quant Portfolio Pool</text>
    <line x1="72" y1="112" x2="732" y2="112" stroke="#64748b" stroke-width="1.5" stroke-dasharray="6 4"/>
    <text x="108" y="48" font-size="11" font-weight="700" fill="#2563eb">Lane 1: Market &amp; Quantum</text>
    <text x="108" y="136" font-size="11" font-weight="700" fill="#7c3aed">Lane 2: Risk &amp; Execution</text>
    <circle cx="122" cy="78" r="16" fill="#dcfce7" stroke="#16a34a" stroke-width="2.2"/>
    ${arrow(138, 78, 176, 78)}
    ${box(178, 56, 140, 44, '#dbeafe', '#2563eb', 'sqv-engine', 'optimize_model', '#1e3a8a')}
    ${arrow(318, 78, 356, 78)}
    ${box(358, 56, 126, 44, '#fef3c7', '#d97706', 'Rules Table', 'Volatility?', '#78350f')}
    ${arrow(421, 100, 421, 144)}
    ${box(358, 146, 126, 40, '#ede9fe', '#7c3aed', 'Python Task', 'Hedged Order', '#4c1d95')}
    ${arrow(484, 166, 540, 166)}
    ${box(542, 146, 118, 40, '#dcfce7', '#16a34a', 'Rust Export', 'Flowable .rs', '#14532d')}
    ${arrow(660, 166, 686, 166)}
    <circle cx="702" cy="166" r="14" fill="#fee2e2" stroke="#dc2626" stroke-width="3.2"/>
  `, 222),

  ibm_pipeline: wrap('IBM Quantum Step: 6 Safety Checkpoints (from docs/IBM_QUANTUM_STEP.md)', `
    ${defs}
    ${box(18, 66, 104, 72, '#dbeafe', '#2563eb', '1. Pre-flight', 'Caps & width', '#1e3a8a')}
    ${arrow(122, 102, 140, 102)}
    ${box(142, 66, 98, 72, '#e0e7ff', '#4f46e5', '2. Token', 'IAM in RAM', '#312e81')}
    ${arrow(240, 102, 258, 102)}
    ${box(260, 66, 104, 72, '#ede9fe', '#7c3aed', '3. Submit', 'Idempotent', '#4c1d95')}
    ${arrow(364, 102, 382, 102)}
    ${box(384, 66, 98, 72, '#fef3c7', '#d97706', '4. Poll', 'Backoff wait', '#78350f')}
    ${arrow(482, 102, 500, 102)}
    ${box(502, 66, 102, 72, '#dcfce7', '#16a34a', '5. Clean', 'Shots & bits', '#14532d')}
    ${arrow(604, 102, 622, 102)}
    ${box(624, 66, 118, 72, '#fee2e2', '#dc2626', '6. Quality Gate', 'OK or Fallback', '#7f1d1d')}
    <text x="380" y="176" text-anchor="middle" font-size="11.5" fill="#475569">If noise or drop rate fails the gate, the Fallback port runs instead of passing bad data!</text>
  `, 204),

  transpiler_map: wrap('Transpiler: Turning Any Circuit Into Real Chip Wiring', `
    ${defs}
    <text x="150" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">Line-5 Chip</text>
    ${[0, 1, 2, 3, 4].map((q) => `<circle cx="${62 + q * 44}" cy="96" r="14" fill="#dbeafe" stroke="#2563eb" stroke-width="2"/><text x="${62 + q * 44}" y="101" text-anchor="middle" font-size="11" font-weight="700" fill="#1e3a8a">q${q}</text>`).join('')}
    ${[0, 1, 2, 3].map((q) => `<line x1="${76 + q * 44}" y1="96" x2="${92 + q * 44}" y2="96" stroke="#2563eb" stroke-width="3"/>`).join('')}
    <text x="150" y="144" text-anchor="middle" font-size="11" fill="#475569">Only neighbors talk! Use SWAPs to move far qubits.</text>

    <text x="560" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">Grid-9 (3×3) Chip</text>
    ${[0, 1, 2].map((r) => [0, 1, 2].map((c) => `<circle cx="${480 + c * 80}" cy="${74 + r * 48}" r="14" fill="#dcfce7" stroke="#16a34a" stroke-width="2"/><text x="${480 + c * 80}" y="${79 + r * 48}" text-anchor="middle" font-size="11" font-weight="700" fill="#14532d">q${r * 3 + c}</text>`).join('')).join('')}
    ${[0, 1, 2].map((r) => [0, 1].map((c) => `<line x1="${494 + c * 80}" y1="${74 + r * 48}" x2="${546 + c * 80}" y2="${74 + r * 48}" stroke="#16a34a" stroke-width="2.5"/>`).join('')).join('')}
    ${[0, 1].map((r) => [0, 1, 2].map((c) => `<line x1="${480 + c * 80}" y1="${88 + r * 48}" x2="${480 + c * 80}" y2="${108 + r * 48}" stroke="#16a34a" stroke-width="2.5"/>`).join('')).join('')}
    <text x="560" y="206" text-anchor="middle" font-size="11" fill="#475569">More neighbors = fewer SWAP gates = shorter depth!</text>
  `, 222),

  qec_surface: wrap('Quantum Error Correction: Helper Qubits Spot Mistakes Without Peeking', `
    ${[0, 1, 2].map((r) => [0, 1, 2].map((c) => `<circle cx="${160 + c * 90}" cy="${56 + r * 62}" r="18" fill="#dbeafe" stroke="#2563eb" stroke-width="2.2"/><text x="${160 + c * 90}" y="${61 + r * 62}" text-anchor="middle" font-size="11" font-weight="700" fill="#1e3a8a">D${r * 3 + c}</text>`).join('')).join('')}
    ${[[205, 87], [295, 87], [205, 149], [295, 149]].map(([x, y], i) => `<rect x="${x - 14}" y="${y - 14}" width="28" height="28" rx="6" fill="#fef3c7" stroke="#d97706" stroke-width="2"/><text x="${x}" y="${y + 4}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#78350f">S${i}</text>`).join('')}
    ${box(430, 44, 296, 148, '#f8fafc', '#cbd5e1', '', '')}
    <text x="448" y="72" font-size="13" font-weight="700" fill="#0f172a">How Teams of Qubits Protect Data:</text>
    <text x="448" y="100" font-size="12" fill="#1e3a8a">● Blue circles (D) = Data qubits</text>
    <text x="448" y="124" font-size="12" fill="#92400e">■ Yellow squares (S) = Syndrome helpers</text>
    <text x="448" y="148" font-size="11.5" fill="#334155">Helpers check parity (even/odd) without</text>
    <text x="448" y="166" font-size="11.5" fill="#334155">destroying the secret quantum message!</text>
  `, 220),

  grover_amp: wrap('Grover Search: Amplifying the Marked State via Interference', `
    <text x="150" y="34" text-anchor="middle" font-size="12.5" font-weight="700" fill="#0f172a">Before Search (All Equal)</text>
    ${[0, 1, 2, 3].map((i) => `<rect x="${70 + i * 44}" y="114" width="32" height="58" rx="4" fill="#94a3b8"/><text x="${86 + i * 44}" y="190" text-anchor="middle" font-size="11" fill="#334155">${['00', '01', '10', '11'][i]}</text>`).join('')}
    <text x="380" y="112" text-anchor="middle" font-size="22" font-weight="800" fill="#7c3aed">→</text>
    <text x="560" y="34" text-anchor="middle" font-size="12.5" font-weight="700" fill="#14532d">After Oracle + Diffusion</text>
    ${[0, 1, 2, 3].map((i) => i === 3
      ? `<rect x="${480 + i * 44}" y="52" width="32" height="120" rx="4" fill="#16a34a"/><text x="${496 + i * 44}" y="46" text-anchor="middle" font-size="11" font-weight="800" fill="#14532d">100%</text>`
      : `<rect x="${480 + i * 44}" y="164" width="32" height="8" rx="2" fill="#cbd5e1"/>`).join('')}
    ${[0, 1, 2, 3].map((i) => `<text x="${496 + i * 44}" y="190" text-anchor="middle" font-size="11" fill="#334155">${['00', '01', '10', '11'][i]}</text>`).join('')}
  `, 212),

  vqe_curve: wrap('VQE Chemistry: Rolling Downhill to Find the Lowest-Energy Molecule Valley', `
    <line x1="80" y1="184" x2="680" y2="184" stroke="#64748b" stroke-width="1.5"/>
    <line x1="80" y1="30" x2="80" y2="184" stroke="#64748b" stroke-width="1.5"/>
    <path d="M 110 42 C 165 190, 240 185, 320 135 C 410 92, 520 82, 660 78" fill="none" stroke="#2563eb" stroke-width="3.5"/>
    <circle cx="222" cy="166" r="8" fill="#16a34a"/>
    <text x="222" y="150" text-anchor="middle" font-size="11.5" font-weight="700" fill="#14532d">Lowest Energy Valley (0.74 Å)</text>
    <text x="380" y="206" text-anchor="middle" font-size="12" fill="#334155">Bond Distance (Atoms Pulled Apart →)</text>
    <text x="42" y="108" text-anchor="middle" transform="rotate(-90 42 108)" font-size="12" fill="#334155">Energy</text>
  `, 220),

  ten_phases: wrap('10-Phase Handover & Build Journey (from docs/handoff/TEN_PHASE_SUMMARY.md)', `
    ${[[1, 'P0 IR'], [2, 'Compiler'], [3, 'Offline CI'], [4, 'Physics'], [5, 'TN/QML'], [6, 'Matrix'], [7, 'Multi-Wkr'], [8, 'Editor'], [9, 'Audits'], [10, 'Release']].map(([p, lbl], i) => {
      const col = i % 5, row = Math.floor(i / 5);
      return box(34 + col * 140, 32 + row * 82, 128, 60, row === 0 ? '#dbeafe' : '#dcfce7', row === 0 ? '#2563eb' : '#16a34a', `Phase ${p}`, lbl, row === 0 ? '#1e3a8a' : '#14532d');
    }).join('')}
    <text x="380" y="200" text-anchor="middle" font-size="11.5" fill="#475569">417/417 Rust engine tests passing · zero external crates · zero npm dependencies!</text>
  `, 220),

  settings_map: wrap('Safety & Settings Map: Everything Stays Private on Your Computer', `
    ${defs}
    ${box(270, 72, 220, 74, '#dbeafe', '#2563eb', 'Local Server (127.0.0.1)', 'Session token + same-origin', '#1e3a8a')}
    ${box(32, 24, 180, 56, '#dcfce7', '#16a34a', 'Python Kernel', 'User-picked interpreter', '#14532d')}
    ${box(32, 134, 180, 56, '#fef3c7', '#d97706', 'Rust sqv-engine', 'Offline native binary', '#78350f')}
    ${box(548, 24, 180, 56, '#ede9fe', '#7c3aed', 'IBM Cloud (Opt-in)', 'RAM token · never logged', '#4c1d95')}
    ${box(548, 134, 180, 56, '#fee2e2', '#dc2626', 'AI Keys (Opt-in)', 'Stored only by you', '#7f1d1d')}
    ${arrow(212, 52, 270, 96)}
    ${arrow(212, 162, 270, 122)}
    ${arrow(490, 96, 548, 52)}
    ${arrow(490, 122, 548, 162)}
  `, 214),

  pqc_shield: wrap('Post-Quantum Cryptography (PQC): Upgrading Old Locks Before Quantum Computers Arrive', `
    ${defs}
    ${box(18, 22, 224, 118, '#fee2e2', '#dc2626', 'Old Locks (Vulnerable)', 'RSA-2048 · ECDSA-P256\nAES-128 (halved to 64-bit)', '#7f1d1d')}
    ${arrow(242, 81, 268, 81, '#dc2626')}
    ${box(270, 22, 218, 118, '#fef3c7', '#d97706', 'Quantum Attacks', 'Shor (breaks RSA/ECC)\nGrover (√N on AES/SHA)', '#78350f')}
    ${arrow(488, 81, 514, 81, '#16a34a')}
    ${box(516, 22, 226, 118, '#dcfce7', '#16a34a', 'PQC Shields (Classical!)', 'ML-KEM-768 · ML-DSA-65\nSLH-DSA · AES-256 / SHA-384', '#14532d')}
    ${box(18, 156, 724, 48, '#dbeafe', '#2563eb', 'Inside Sansqrit Visual: Simulate Attacks + Size Qubits + Audit (policy_check / IND-099)', 'Zero quantum hardware needed for PQC — compare honestly against QKD (BB84 / CHSH)!', '#1e3a8a')}
  `, 222),

  emulator_twin: wrap('The Emulator Twin: Same Cockpit, Same Safety Rules, Offline on Your Laptop', `
    ${defs}
    ${box(16, 74, 128, 72, '#dbeafe', '#2563eb', 'Same Payload', 'circuit · shots · caps', '#1e3a8a')}
    ${arrow(144, 110, 168, 110)}
    ${box(170, 74, 114, 72, '#e0e7ff', '#4f46e5', 'Pre-flight', 'Same cap check', '#312e81')}
    ${arrow(284, 96, 320, 56)}
    ${arrow(284, 124, 320, 164)}
    ${box(322, 22, 192, 62, '#f1f5f9', '#64748b', 'IBM Hardware (Opt-in)', 'Needs key + approval', '#0f172a')}
    ${box(322, 128, 192, 74, '#dcfce7', '#16a34a', 'Local Emulator Twin', 'device wiring + noise\nemulated: true', '#14532d')}
    ${arrow(514, 53, 548, 96)}
    ${arrow(514, 165, 548, 124)}
    ${box(550, 74, 102, 72, '#fef3c7', '#d97706', 'Same Cleaner', 'quantum_result', '#78350f')}
    ${arrow(652, 110, 668, 110)}
    ${box(670, 58, 74, 42, '#dcfce7', '#16a34a', 'Results', 'pass', '#14532d')}
    ${box(670, 118, 74, 42, '#fee2e2', '#dc2626', 'Fallback', 'catch!', '#7f1d1d')}
  `, 222),

  quantum_2026_map: wrap('2026 Worldwide Quantum Computing Landscape: From Noisy NISQ to Fault-Tolerant Utility', `
    ${defs}
    ${box(16, 20, 166, 86, '#fef3c7', '#d97706', '1. Below-Threshold QEC', 'Willow · Nighthawk · qLDPC\nReal-time FPGA decoders', '#78350f')}
    ${arrow(182, 63, 204, 63, '#d97706')}
    ${box(206, 20, 168, 86, '#dbeafe', '#2563eb', '2. Hybrid QPU + HPC', 'SQD · KQD · ZNE · Cutting\nClassical + QPU co-design', '#1e3a8a')}
    ${arrow(374, 63, 396, 63, '#2563eb')}
    ${box(398, 20, 168, 86, '#dcfce7', '#16a34a', '3. Biology & Astronomy', 'Q501–Q650 Life Sciences\nQ651–Q800 Cosmic Physics', '#14532d')}
    ${arrow(566, 63, 588, 63, '#16a34a')}
    ${box(590, 20, 154, 86, '#ede9fe', '#7c3aed', '4. Global Frontiers', 'Fusion · Batteries · PQC\nClimate · 2nm EDA · 6G', '#4c1d95')}
    ${box(16, 130, 728, 68, '#f1f5f9', '#475569', 'Inside Sansqrit Visual: 1,000 Quantum Block Workflows (Q001–Q1000) + 14 Flagship Guides', 'Every example carries a real Problem Statement, a Block-Based Answer, 22–25 verified blocks, and zero-crate Rust + SDK compilation!', '#0f172a')}
  `, 216),

  bio_quantum_lab: wrap('How Sansqrit Visual Blocks Solve Biology & Life-Sciences Problems (Q501–Q650)', `
    ${defs}
    ${box(16, 22, 226, 76, '#dcfce7', '#16a34a', 'Enzymes & Folding (chem)', 'molecule -> bond_scan -> vqe\nPES curves · tunneling · FeMo-co', '#14532d')}
    ${box(266, 22, 226, 76, '#dbeafe', '#2563eb', 'Genomics & Cryo-EM (qml)', 'quantum_features -> qml_bench\nscRNA-seq · EEG · oncology', '#1e3a8a')}
    ${box(516, 22, 228, 76, '#fef3c7', '#d97706', 'CRISPR & Routing (optim)', 'algo_qaoa_maxcut + choose_items\nHP folding · IMRT · flux balance', '#78350f')}
    ${arrow(129, 98, 280, 132, '#16a34a')}
    ${arrow(379, 98, 379, 132, '#2563eb')}
    ${arrow(630, 98, 480, 132, '#d97706')}
    ${box(90, 134, 580, 68, '#ede9fe', '#7c3aed', 'Verified Outputs: Dissociation Curve · VQE Trace · QML vs Classical · FTQC Resources', 'Mitigated with zne & readout_fix · Compiled to QASM3 / Qiskit / Cirq / PennyLane + zero-crate Rust', '#4c1d95')}
  `, 220),

  astro_quantum_lab: wrap('How Sansqrit Visual Blocks Solve Astronomy & Astrophysics Problems (Q651–Q800)', `
    ${defs}
    ${box(16, 22, 226, 76, '#ede9fe', '#7c3aed', 'GW, SYK & Neutrinos (algo)', 'algo_grover · algo_heisenberg_xxz\nLIGO match · black holes · SNe', '#4c1d95')}
    ${box(266, 22, 226, 76, '#dbeafe', '#2563eb', 'JWST & LISA Alerts (qml/chem)', 'quantum_features · bond_scan\nbiosignatures · HeH+ · LISA QNN', '#1e3a8a')}
    ${box(516, 22, 228, 76, '#fef3c7', '#d97706', 'SKA, EHT & Missions (optim)', 'algo_qaoa_maxcut + routes/assign\nasteroid defense · DSN · Artemis', '#78350f')}
    ${arrow(129, 98, 280, 132, '#7c3aed')}
    ${arrow(379, 98, 379, 132, '#2563eb')}
    ${arrow(630, 98, 480, 132, '#d97706')}
    ${box(90, 134, 580, 68, '#dcfce7', '#16a34a', 'Verified Outputs: Shot Histograms · Entanglement Metrics · Classical Baselines · FTQC Cost', 'Hardware-routed via transpile (line-5 / grid-9 / ring-12 / grid-25) + standalone sqv-engine Rust', '#14532d')}
  `, 220),

  double_slit: wrap('Wave-Particle Duality: The Double-Slit Interference Experiment', `
    ${defs}
    ${box(16, 70, 128, 72, '#dbeafe', '#2563eb', 'Quantum Source', 'Fires 1 photon\nat a time', '#1e3a8a')}
    ${arrow(144, 106, 198, 106, '#2563eb')}
    <rect x="204" y="24" width="18" height="52" fill="#475569" rx="3"/>
    <rect x="204" y="92" width="18" height="28" fill="#475569" rx="3"/>
    <rect x="204" y="136" width="18" height="54" fill="#475569" rx="3"/>
    <text x="213" y="206" text-anchor="middle" font-size="11" fill="#475569">Two Slits</text>
    <path d="M226 84 Q300 40 374 62 M226 84 Q300 84 374 106 M226 128 Q300 128 374 106 M226 128 Q300 170 374 150" fill="none" stroke="#7c3aed" stroke-width="2" stroke-dasharray="5 3"/>
    ${box(382, 26, 174, 162, '#ede9fe', '#7c3aed', 'Interference Stripes!', 'Waves add (bright)\nWaves cancel (dark)\nEven 1 particle at a time!', '#4c1d95')}
    ${arrow(556, 106, 586, 106, '#16a34a')}
    ${box(590, 56, 152, 100, '#dcfce7', '#16a34a', 'Big Secret', 'Quantum computers\nuse wave canceling\nto erase wrong answers!', '#14532d')}
  `, 222),

  interference_waves: wrap('Constructive vs. Destructive Interference: How Quantum Answers Win', `
    ${defs}
    ${box(18, 22, 344, 82, '#dcfce7', '#16a34a', 'Constructive Interference (Wave + Wave = GIANT Wave)', 'Right Answer: peaks line up (+0.5 + 0.5 = +1.0)\nProbability jumps up so you measure the RIGHT answer!', '#14532d')}
    ${box(396, 22, 346, 82, '#fee2e2', '#dc2626', 'Destructive Interference (Wave - Wave = FLAT Zero)', 'Wrong Answer: peak meets valley (+0.5 - 0.5 = 0.0)\nProbability vanishes so wrong answers disappear!', '#7f1d1d')}
    <path d="M36 168 Q76 118 116 168 T196 168 T276 168 T344 168" fill="none" stroke="#16a34a" stroke-width="4"/>
    <text x="190" y="202" text-anchor="middle" font-size="12" font-weight="700" fill="#14532d">Tall Peak = 100% Winning Answer!</text>
    <line x1="414" y1="168" x2="724" y2="168" stroke="#dc2626" stroke-width="3.5" stroke-dasharray="8 4"/>
    <text x="569" y="202" text-anchor="middle" font-size="12" font-weight="700" fill="#7f1d1d">Flat Line = 0% Canceled Wrong Answer!</text>
  `, 218),

  gates_gallery: wrap('Meet the Quantum Gate Toolkit: Single & Two-Qubit Transformers', `
    ${defs}
    ${box(16, 22, 134, 78, '#fee2e2', '#dc2626', 'X Gate (NOT)', 'Flips |0> <-> |1>\nLight switch flip!', '#7f1d1d')}
    ${box(164, 22, 134, 78, '#dbeafe', '#2563eb', 'H Gate (Hadamard)', 'Spins coin 50/50\n|0> -> |+>', '#1e3a8a')}
    ${box(312, 22, 134, 78, '#ede9fe', '#7c3aed', 'Z Gate (Phase)', 'Flips + to - sign\n|+> -> |->', '#4c1d95')}
    ${box(460, 22, 134, 78, '#fef3c7', '#d97706', 'S & T Gates', '90 deg & 45 deg\nphase quarter-turns', '#78350f')}
    ${box(608, 22, 136, 78, '#dcfce7', '#16a34a', 'RX / RY / RZ', 'Smooth dial turns\nby any angle theta', '#14532d')}
    ${box(16, 120, 354, 78, '#e0e7ff', '#4f46e5', 'CX / CNOT (Two-Qubit Entangler)', 'If Control is |1>, flip Target.\nLinks two separate qubits into an entangled state.', '#312e81')}
    ${box(388, 120, 356, 78, '#f1f5f9', '#475569', 'Measure (Peek at the Spinning Coin)', 'Stops the spin and drops out a classical 0 or 1 bit.\nRun 1,024 shots to see the true probability bars!', '#0f172a')}
  `, 214),

  quantum_tunneling: wrap('Quantum Tunneling: Walking Straight Through an Energy Mountain', `
    ${defs}
    ${box(16, 74, 152, 76, '#dbeafe', '#2563eb', 'Incoming Particle', 'Proton or electron\napproaches wall', '#1e3a8a')}
    ${arrow(168, 112, 232, 112, '#2563eb')}
    <polygon points="240,176 346,34 452,176" fill="#fef3c7" stroke="#d97706" stroke-width="2.5"/>
    <text x="346" y="102" text-anchor="middle" font-size="13" font-weight="700" fill="#78350f">Energy Barrier</text>
    <text x="346" y="122" text-anchor="middle" font-size="11" fill="#92400e">Classical ball bounces!</text>
    <line x1="210" y1="140" x2="490" y2="140" stroke="#7c3aed" stroke-width="3" stroke-dasharray="6 4"/>
    ${arrow(458, 112, 536, 112, '#16a34a')}
    ${box(542, 66, 200, 92, '#dcfce7', '#16a34a', 'Tunneled Through!', 'Wave leaks across thin wall!\nPowers the Sun & living\nenzymes inside your body!', '#14532d')}
  `, 206),

  quantum_fridge: wrap('Inside a Quantum Computer: The Golden Dilution Refrigerator & 4 Hardware Types', `
    ${defs}
    ${box(18, 22, 172, 166, '#fef3c7', '#d97706', 'Golden Chandelier', '300 K Room Top\n4 K Cryo-CMOS Stage\n0.015 K QPU Bottom!\nColder than deep space!', '#78350f')}
    ${arrow(190, 105, 220, 105)}
    ${box(224, 22, 248, 76, '#dbeafe', '#2563eb', 'Superconducting Transmons', 'Nanosecond microwave pulses\nIBM Heron/Nighthawk · Google Willow', '#1e3a8a')}
    ${box(488, 22, 254, 76, '#ede9fe', '#7c3aed', 'Trapped Ions (QCCD)', 'Atoms held by laser & electric traps\nQuantinuum · IonQ (all-to-all links)', '#4c1d95')}
    ${box(224, 112, 248, 76, '#dcfce7', '#16a34a', 'Neutral Atoms (Tweezers)', 'Hundreds of rubidium/strontium atoms\nQuEra · movable optical arrays', '#14532d')}
    ${box(488, 112, 254, 76, '#f1f5f9', '#475569', 'Photonic & Silicon Spin', 'Light pulses on chips or CMOS dots\nRoom-temp optics & tiny silicon', '#0f172a')}
  `, 208),

  grover_haystack: wrap('Grover Search: Finding 1 Golden Needle in N Boxes in Only √N Steps!', `
    ${defs}
    ${box(16, 56, 146, 90, '#dbeafe', '#2563eb', '1. Equal Spread', 'Hadamard on all qubits\nEvery box gets equal\nstarting wave height', '#1e3a8a')}
    ${arrow(162, 101, 194, 101)}
    ${box(198, 56, 158, 90, '#fef3c7', '#d97706', '2. Oracle Flip (-)', 'Secret checker flips ONLY\nthe winning box upside\ndown (negative phase!)', '#78350f')}
    ${arrow(356, 101, 388, 101)}
    ${box(392, 56, 162, 90, '#ede9fe', '#7c3aed', '3. Diffuser Mirror', 'Reflects all bars around\nthe average — winning\nbar shoots WAY up!', '#4c1d95')}
    ${arrow(554, 101, 586, 101)}
    ${box(590, 56, 152, 90, '#dcfce7', '#16a34a', '4. Measure Winner', '1,000,000 boxes ->\nonly ~785 steps!\n(vs 500,000 classical)', '#14532d')}
  `, 190),

  teleport_comic: wrap('Quantum Teleportation: Sending a Secret Qubit Without Moving the Atom!', `
    ${defs}
    ${box(16, 26, 164, 150, '#dbeafe', '#2563eb', 'Step 1: Share Twins', 'Alice & Bob share an\nentangled Bell pair.\nAlice holds secret |psi>\nshe wants to send.', '#1e3a8a')}
    ${arrow(180, 101, 206, 101)}
    ${box(210, 26, 174, 150, '#ede9fe', '#7c3aed', 'Step 2: Bell Measure', 'Alice runs CX + H on\n|psi> & her Bell half,\nthen measures 2 classic\nbits (00, 01, 10, or 11).', '#4c1d95')}
    ${arrow(384, 101, 410, 101)}
    ${box(414, 26, 148, 150, '#fef3c7', '#d97706', 'Step 3: Phone Call', 'Alice texts the 2 classic\nbits to Bob (never faster\nthan light!).', '#78350f')}
    ${arrow(562, 101, 588, 101)}
    ${box(592, 26, 150, 150, '#dcfce7', '#16a34a', 'Step 4: Bob Decodes', 'Bob applies X and/or Z\nbased on the 2 bits.\nBob now holds |psi>.', '#14532d')}
  `, 196),

  shor_clock: wrap('Shor Period-Finding: Cracking Giant Locks with a Quantum Musical Rhythm', `
    ${defs}
    ${box(16, 56, 152, 92, '#fee2e2', '#dc2626', 'Giant Number N', 'Multiplying p x q is easy\nSplitting N back into\np and q takes ages!', '#7f1d1d')}
    ${arrow(168, 102, 198, 102)}
    ${box(202, 56, 162, 92, '#dbeafe', '#2563eb', 'Modular Clock', 'Compute a^x mod N\nin superposition — it\nrepeats every r steps!', '#1e3a8a')}
    ${arrow(364, 102, 394, 102)}
    ${box(398, 56, 158, 92, '#ede9fe', '#7c3aed', 'QFT Rhythm Finder', 'Quantum Fourier Transform\nspots the hidden period r\nlike hearing a musical beat!', '#4c1d95')}
    ${arrow(556, 102, 586, 102)}
    ${box(590, 56, 152, 92, '#dcfce7', '#16a34a', 'Classic GCD Math', 'gcd(a^(r/2) +/- 1, N)\npops out secret factors!\n(Why we upgrade to PQC!)', '#14532d')}
  `, 190),

  vqe_valley: wrap('VQE Valley Explorer: Hybrid Quantum-Classical Energy Finder', `
    ${defs}
    ${box(16, 30, 192, 86, '#dbeafe', '#2563eb', 'Quantum Chip (Ansatz)', 'Prepares trial molecule state\nusing adjustable gate dials\n(theta_1, theta_2, ...)', '#1e3a8a')}
    ${arrow(208, 73, 260, 73, '#2563eb')}
    ${box(264, 30, 206, 86, '#ede9fe', '#7c3aed', 'Measure Energy <H>', 'Measures Pauli terms (ZZ, XX)\nto compute trial energy score', '#4c1d95')}
    ${arrow(470, 73, 522, 73, '#7c3aed')}
    ${box(526, 30, 214, 86, '#dcfce7', '#16a34a', 'Classical Optimizer', 'L-BFGS / COBYLA turns dials\ndownhill toward lowest energy', '#14532d')}
    <path d="M633 116 L633 158 L112 158 L112 116" fill="none" stroke="#d97706" stroke-width="2" opacity="0.3"/>
    <path class="tut-flow-dash" d="M633 116 L633 158 L112 158 L112 116" fill="none" stroke="#d97706" stroke-width="2.5" stroke-dasharray="8 6" marker-end="url(#tutArr)"/>
    <text x="372" y="178" text-anchor="middle" font-size="12" font-weight="700" fill="#92400e">Hybrid loop iterates until expectation energy ⟨H⟩ converges to the ground state.</text>
  `, 196),

  qec_surface_patch: wrap('Quantum Error Correction: How a Team of Physical Qubits Protects 1 Logical Qubit', `
    ${defs}
    ${box(18, 24, 232, 154, '#dbeafe', '#2563eb', 'Data Qubits (The Vault)', 'Hold the secret quantum info\nspread across many qubits\nso 1 bump never ruins it!', '#1e3a8a')}
    ${arrow(250, 101, 286, 101)}
    ${box(290, 24, 212, 154, '#fef3c7', '#d97706', 'Stabilizer Guards', 'Check neighbor parity ONLY\n(never peek at the secret!)\nRed flash = error nearby!', '#78350f')}
    ${arrow(502, 101, 538, 101)}
    ${box(542, 24, 200, 154, '#dcfce7', '#16a34a', 'Fast Decoder Fix', 'MWPM / Relay-BP points to\nthe bumped qubit & flips it\nback -> Logical Qubit safe!', '#14532d')}
  `, 198),

  transpiler_routing: wrap('Transpiler & Chip Routing: Fitting Logical Circuits onto Real Hardware Wiring', `
    ${defs}
    ${box(16, 48, 158, 96, '#dbeafe', '#2563eb', '1. Your Circuit', 'Any gate on any qubit\n(ideal textbook layout)', '#1e3a8a')}
    ${arrow(174, 96, 202, 96)}
    ${box(206, 48, 162, 96, '#fef3c7', '#d97706', '2. Coupling Map', 'Real chips only link\nneighbors (line-5, grid-9,\nheavy-hex) -> inserts SWAPs', '#78350f')}
    ${arrow(368, 96, 396, 96)}
    ${box(400, 48, 162, 96, '#ede9fe', '#7c3aed', '3. ZX & Gate Fuse', 'Cancels redundant gates\n& translates into chip\nnative basis (rz, sx, cx)', '#4c1d95')}
    ${arrow(562, 96, 590, 96)}
    ${box(594, 48, 148, 96, '#dcfce7', '#16a34a', '4. Equivalence', 'same_circuit verifies\n0 logical drift before\nyou ever run!', '#14532d')}
  `, 188),

  noise_zne: wrap('Fighting Noise: Readout Mitigation & Zero-Noise Extrapolation (ZNE)', `
    ${defs}
    ${box(16, 30, 212, 134, '#fee2e2', '#dc2626', 'Real Hardware Noise', 'Bit flips, dephasing & T1\nshrink Bloch arrows inward\nand blur answer peaks.', '#7f1d1d')}
    ${arrow(228, 97, 260, 97)}
    ${box(264, 30, 224, 134, '#fef3c7', '#d97706', 'ZNE Trick (1x, 3x, 5x)', 'Intentionally stretch noise\nby folding gates U·U†·U,\nthen draw a line back to 0!', '#78350f')}
    ${arrow(488, 97, 520, 97)}
    ${box(524, 30, 218, 134, '#dcfce7', '#16a34a', 'Cleaner Estimate', 'ZNE + readout_fix recover\nanswers much closer to the\nexact noiseless value!', '#14532d')}
  `, 186),

  qml_feature_map: wrap('Quantum Machine Learning (QML): Lifting Messy Data into Quantum Feature Space', `
    ${defs}
    ${box(16, 48, 162, 94, '#f1f5f9', '#475569', '1. Classical Table', 'Features like temperature,\nsignal, or biomarker rows', '#0f172a')}
    ${arrow(178, 95, 206, 95)}
    ${box(210, 48, 168, 94, '#dbeafe', '#2563eb', '2. ZZ Feature Map', 'Encodes data into qubit\nangles & entanglement\n(quantum_features block)', '#1e3a8a')}
    ${arrow(378, 95, 406, 95)}
    ${box(410, 48, 158, 94, '#ede9fe', '#7c3aed', '3. Variational Layer', 'Trainable Ry/Rz ansatz\nseparates tangled classes', '#4c1d95')}
    ${arrow(568, 95, 596, 95)}
    ${box(600, 48, 142, 94, '#dcfce7', '#16a34a', '4. Honest Check', 'quantum_or_classical\nbenchmarks QML vs\nclassical baseline!', '#14532d')}
  `, 186),

  protein_folding: wrap('Quantum Biology: Protein Folding Energy Funnel & Enzyme Active Sites', `
    ${defs}
    ${box(16, 30, 214, 136, '#dcfce7', '#16a34a', 'Unfolded Amino Chain', 'Billions of possible 3D folds\nClassical search gets stuck\nin wrong local valleys!', '#14532d')}
    ${arrow(230, 98, 266, 98)}
    ${box(270, 30, 214, 136, '#dbeafe', '#2563eb', 'QAOA & VQE Blocks', 'HP contact graph -> QAOA\nActive-site H-bonds & FeMo-co\n-> molecule + bond_scan + vqe', '#1e3a8a')}
    ${arrow(484, 98, 520, 98)}
    ${box(524, 30, 218, 136, '#ede9fe', '#7c3aed', 'Native 3D Structure', 'Lowest free-energy fold +\nexact tunneling barrier curves\n(Q501–Q650 in Flow Canvas)', '#4c1d95')}
  `, 188),

  gw_spacetime: wrap('Quantum Astronomy: Catching Gravitational-Wave Ripples & Black-Hole Signals', `
    ${defs}
    ${box(16, 30, 206, 136, '#ede9fe', '#7c3aed', 'Colliding Black Holes', 'Ripples travel a billion\nlight-years to LIGO & LISA\nburied inside loud noise', '#4c1d95')}
    ${arrow(222, 98, 256, 98)}
    ${box(260, 30, 224, 136, '#dbeafe', '#2563eb', 'Quantum Signal Blocks', 'Grover matched filtering\nLISA QNN classifier\nIQFT EHT black-hole imaging', '#1e3a8a')}
    ${arrow(484, 98, 518, 98)}
    ${box(522, 30, 220, 136, '#dcfce7', '#16a34a', 'Cosmic Discovery!', 'Alerts optical telescopes in\nseconds & models SYK/neutrinos\n(Q651–Q800 in Flow Canvas)', '#14532d')}
  `, 188),

  synth_pareto: wrap('Functional Synthesizer (#/synthesize): Declare Intent, Pick Your Pareto Winner', `
    ${defs}
    ${box(16, 46, 174, 96, '#dbeafe', '#2563eb', '1. High-Level Intent', 'Pick MCX, Adder, Grover,\nTrotter, QAOA, or AQFT +\nmax qubits & max depth', '#1e3a8a')}
    ${arrow(190, 94, 220, 94)}
    ${box(224, 46, 232, 96, '#ede9fe', '#7c3aed', '2. Auto-Synthesize Trade-Offs', 'Ancilla-Free (smallest width)\nMargolus V-Chain (lowest CX)\nApproximate (shallowest depth)', '#4c1d95')}
    ${arrow(456, 94, 486, 94)}
    ${box(490, 46, 252, 96, '#dcfce7', '#16a34a', '3. Pareto Frontier & Handoff', 'Click any green Pareto dot ->\nSend to Composer, Transpiler,\nor Cloud Cost Comparator!', '#14532d')}
  `, 186),

  cloud_compare_map: wrap('Multi-Cloud Comparator (#/compare): Honest Cost, SWAPs & Fidelity Across 7 Backends', `
    ${defs}
    ${box(16, 28, 214, 140, '#dcfce7', '#16a34a', 'Local Simulators ($0.00)', 'Exact Statevector (<=26q)\nStabilizer / MPS (structured)\nAlways test here FIRST!', '#14532d')}
    ${arrow(230, 98, 264, 98)}
    ${box(268, 28, 230, 140, '#dbeafe', '#2563eb', '5 Cloud Hardware Profiles', 'Superconducting (Heavy-Hex/Grid)\nTrapped-Ion (All-to-All QCCD)\nNeutral-Atom (Reconfigurable)', '#1e3a8a')}
    ${arrow(498, 98, 532, 98)}
    ${box(536, 28, 206, 140, '#fef3c7', '#d97706', 'Shareable Lab Report', 'Routed CX + SWAPs, Est. $\nFidelity scatter chart +\nHTML/PDF Evidence Digest!', '#78350f')}
  `, 190),

  arcade_games: wrap('Quantum Arcade (#/arcade): 4 Engine-Backed Interactive Quantum Challenges', `
    ${defs}
    ${box(16, 24, 170, 148, '#dbeafe', '#2563eb', '1. Bloch Target Rush', 'Rotate a live qubit on\nthe Bloch sphere to hit\ntarget poles within par', '#1e3a8a')}
    ${box(200, 24, 170, 148, '#fee2e2', '#dc2626', '2. Syndrome Detective', 'Spot flashing red QEC\nstabilizers & fix bumped\ndata qubits fast', '#7f1d1d')}
    ${box(384, 24, 170, 148, '#fef3c7', '#d97706', '3. Gate Golf', 'Compress bloated gate\nsequences into minimal\nexact unitary matches', '#78350f')}
    ${box(568, 24, 174, 148, '#dcfce7', '#16a34a', '4. Entanglement Maze', 'Wire H & CX gates to\nbuild exact Bell & 3q\nGHZ entangled states', '#14532d')}
  `, 194),

  // ═══════════════════════════════════════════════════════════════════════════
  // 10 NEW ANIMATED QUANTUM PHYSICS & COMPUTING DIAGRAMS
  // ═══════════════════════════════════════════════════════════════════════════
  stern_gerlach: wrap('Stern-Gerlach Experiment: Discrete Spin-1/2 Quantization (Interactive)', `
    ${defs}
    ${box(16, 74, 114, 72, '#fef3c7', '#d97706', 'Silver Oven', 'Neutral Ag atoms\nrandom spin axis', '#78350f')}
    <line class="tut-flow-dash" x1="130" y1="110" x2="232" y2="110" stroke="#d97706" stroke-width="3" stroke-dasharray="6 6"/>
    <polygon points="236,36 376,36 376,84 306,98 236,84" fill="#fee2e2" stroke="#dc2626" stroke-width="2"/>
    <text x="306" y="66" text-anchor="middle" font-size="13" font-weight="700" fill="#7f1d1d">N (Sharp Pole)</text>
    <rect x="236" y="136" width="140" height="48" rx="6" fill="#dbeafe" stroke="#2563eb" stroke-width="2"/>
    <text x="306" y="165" text-anchor="middle" font-size="13" font-weight="700" fill="#1e3a8a">S (Flat Pole)</text>
    <path class="tut-flow-dash" d="M306 110 Q420 104 544 58" fill="none" stroke="#16a34a" stroke-width="3" stroke-dasharray="7 6"/>
    <path class="tut-flow-dash" d="M306 110 Q420 116 544 162" fill="none" stroke="#7c3aed" stroke-width="3" stroke-dasharray="7 6"/>
    <rect x="550" y="24" width="190" height="172" rx="10" fill="#f8fafc" stroke="#475569" stroke-width="1.6"/>
    <text x="645" y="44" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Detector Screen</text>
    <circle class="tut-pulse" cx="590" cy="68" r="9" fill="#16a34a"/>
    <text x="608" y="72" font-size="11.5" font-weight="700" fill="#14532d">|0⟩ Spin Up (+ℏ/2)</text>
    <circle class="tut-pulse" cx="590" cy="154" r="9" fill="#7c3aed"/>
    <text x="608" y="158" font-size="11.5" font-weight="700" fill="#4c1d95">|1⟩ Spin Down (−ℏ/2)</text>
    <text x="645" y="114" text-anchor="middle" font-size="10.5" fill="#64748b">Zero atoms in middle!</text>
  `, 220),

  heisenberg_uncertainty: wrap('Heisenberg Uncertainty (Δx · Δp ≥ ℏ/2): Position vs. Momentum Wave-Packet Tradeoff', `
    ${defs}
    ${box(16, 20, 344, 174, '#eff6ff', '#2563eb', '', '')}
    <text x="188" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#1e3a8a">Narrow Position (Small Δx → Large Δp)</text>
    <line x1="36" y1="138" x2="340" y2="138" stroke="#94a3b8" stroke-width="1.2"/>
    <path class="tut-bob" d="M40 138 Q140 138 164 132 Q178 46 188 52 Q198 46 212 132 Q236 138 336 138" fill="rgba(37,99,235,0.22)" stroke="#2563eb" stroke-width="3"/>
    <text x="188" y="166" text-anchor="middle" font-size="11" fill="#1e3a8a">Built from MANY wavelengths summed together</text>
    <text x="188" y="182" text-anchor="middle" font-size="10.5" fill="#475569">Qubit parallel: Exact |0⟩ (ΔZ=0) ⇒ Random X (ΔX=1)</text>

    ${box(400, 20, 344, 174, '#f5f3ff', '#7c3aed', '', '')}
    <text x="572" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#4c1d95">Exact Momentum (Small Δp → Wide Δx)</text>
    <line x1="420" y1="112" x2="724" y2="112" stroke="#94a3b8" stroke-width="1.2"/>
    <path class="tut-flow-dash" d="M420 112 Q442 66 464 112 T508 112 T552 112 T596 112 T640 112 T684 112 T724 112" fill="none" stroke="#7c3aed" stroke-width="3" stroke-dasharray="14 4"/>
    <text x="572" y="166" text-anchor="middle" font-size="11" fill="#4c1d95">Single pure wavelength λ = h/p spread everywhere</text>
    <text x="572" y="182" text-anchor="middle" font-size="10.5" fill="#475569">Qubit parallel: Exact |+⟩ (ΔX=0) ⇒ Random Z (ΔZ=1)</text>
  `, 214),

  schrodinger_evolution: wrap('Schrödinger Time Evolution: |ψ(t)⟩ = e^(−iHt/ℏ)|ψ(0)⟩ Unitary Rotation', `
    ${defs}
    ${box(16, 48, 152, 98, '#dbeafe', '#2563eb', 'Initial State |ψ(0)⟩', 'Prepared qubit state\non Bloch sphere\n(length = 1.0)', '#1e3a8a')}
    ${arrow(168, 97, 206, 97, '#2563eb')}
    ${box(210, 30, 290, 134, '#ede9fe', '#7c3aed', 'Hamiltonian Pulse U(t) = exp(−iHt/ℏ)', 'Energy operator H drives smooth unitary rotation\n• H = (ω/2)Z → RZ(ωt) phase precession\n• H = (Ω/2)X → RX(Ωt) bit-flip rotation\n• Multi-qubit H → Trotter steps (Dynamics)', '#4c1d95')}
    ${arrow(500, 97, 538, 97, '#16a34a')}
    ${box(542, 48, 202, 98, '#dcfce7', '#16a34a', 'Evolved State |ψ(t)⟩', 'Probability preserved:\n⟨ψ(t)|ψ(t)⟩ = 1.0\nReversible via U†(t)', '#14532d')}
    <text x="380" y="190" text-anchor="middle" font-size="11.5" fill="#475569">Every quantum gate is a calibrated slice of Schrödinger time evolution under a physical Hamiltonian.</text>
  `, 208),

  rabi_oscillation: wrap('Rabi Oscillations: Driving |0⟩ ↔ |1⟩ with Resonant Microwave Pulses (Interactive)', `
    ${defs}
    <line x1="64" y1="176" x2="716" y2="176" stroke="#64748b" stroke-width="1.5"/>
    <line x1="64" y1="26" x2="64" y2="176" stroke="#64748b" stroke-width="1.5"/>
    <text x="52" y="34" text-anchor="end" font-size="11" fill="#334155">1.0</text>
    <text x="52" y="104" text-anchor="end" font-size="11" fill="#334155">0.5</text>
    <text x="52" y="176" text-anchor="end" font-size="11" fill="#334155">0.0</text>
    <path class="tut-flow-dash" d="M64 176 C130 176, 150 32, 224 32 C298 32, 318 176, 384 176 C450 176, 470 32, 544 32 C618 32, 638 176, 704 176" fill="none" stroke="#2563eb" stroke-width="3.2" stroke-dasharray="10 4"/>
    <circle class="tut-pulse" cx="144" cy="104" r="7" fill="#d97706"/>
    <text x="144" y="88" text-anchor="middle" font-size="11" font-weight="700" fill="#92400e">π/2 (√X)</text>
    <circle class="tut-pulse" cx="224" cy="32" r="7" fill="#16a34a"/>
    <text x="224" y="20" text-anchor="middle" font-size="11" font-weight="700" fill="#14532d">π (X Gate = 100% |1⟩)</text>
    <circle class="tut-pulse" cx="384" cy="176" r="7" fill="#7c3aed"/>
    <text x="384" y="198" text-anchor="middle" font-size="11" font-weight="700" fill="#4c1d95">2π (Full Cycle → |0⟩)</text>
    <text x="28" y="102" text-anchor="middle" transform="rotate(-90 28 102)" font-size="11.5" fill="#334155">P(|1⟩)</text>
    <text x="560" y="198" text-anchor="middle" font-size="11.5" fill="#475569">Microwave Pulse Duration Ω·t →</text>
  `, 214),

  decoherence_t1t2: wrap('Quantum Decoherence: T1 Energy Relaxation & T2 Phase Decay (Interactive)', `
    ${defs}
    ${box(18, 22, 344, 174, '#fff7ed', '#d97706', '', '')}
    <text x="190" y="44" text-anchor="middle" font-size="13" font-weight="700" fill="#92400e">T1 Relaxation: |1⟩ Decays to |0⟩</text>
    <line x1="48" y1="162" x2="336" y2="162" stroke="#94a3b8" stroke-width="1.3"/>
    <line x1="48" y1="58" x2="48" y2="162" stroke="#94a3b8" stroke-width="1.3"/>
    <path class="tut-flow-dash" d="M48 64 Q126 122 332 158" fill="none" stroke="#ea580c" stroke-width="3.2" stroke-dasharray="9 4"/>
    <text x="190" y="182" text-anchor="middle" font-size="11" fill="#78350f">P(|1⟩, t) = e^(−t / T1) — energy leaks out</text>

    ${box(398, 22, 344, 174, '#f5f3ff', '#7c3aed', '', '')}
    <text x="570" y="44" text-anchor="middle" font-size="13" font-weight="700" fill="#4c1d95">T2 Dephasing: Coherence Spirals Inward</text>
    <circle cx="570" cy="112" r="52" fill="#ede9fe" stroke="#7c3aed" stroke-width="1.8" stroke-dasharray="5 4"/>
    <path class="tut-flow-dash" d="M622 112 C622 142, 540 154, 530 112 C522 80, 602 74, 598 112 C595 130, 554 128, 560 112 C564 104, 578 106, 570 112" fill="none" stroke="#7c3aed" stroke-width="2.6" stroke-dasharray="8 4"/>
    <circle class="tut-pulse" cx="570" cy="112" r="5" fill="#dc2626"/>
    <text x="570" y="182" text-anchor="middle" font-size="11" fill="#4c1d95">Off-diagonal coherence ∝ e^(−t / T2), always T2 ≤ 2·T1</text>
  `, 214),

  density_matrix_purity: wrap('Pure States vs. Mixed States: Density Matrix ρ & Bloch Purity Tr(ρ²)', `
    ${defs}
    ${box(16, 20, 348, 174, '#dcfce7', '#16a34a', '', '')}
    <text x="190" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#14532d">Pure Superposition |+⟩ (Surface, |r| = 1)</text>
    <circle cx="110" cy="114" r="46" fill="#f0fdf4" stroke="#16a34a" stroke-width="2"/>
    <line x1="110" y1="114" x2="156" y2="114" stroke="#16a34a" stroke-width="3.5"/>
    <circle class="tut-pulse" cx="156" cy="114" r="6" fill="#16a34a"/>
    <text x="256" y="88" text-anchor="middle" font-size="12" font-weight="700" fill="#14532d">ρ = [ 0.5   0.5 ]</text>
    <text x="256" y="108" text-anchor="middle" font-size="12" font-weight="700" fill="#14532d">    [ 0.5   0.5 ]</text>
    <text x="256" y="138" text-anchor="middle" font-size="11" fill="#166534">Coherence = 0.5 (Interferes!)</text>
    <text x="256" y="158" text-anchor="middle" font-size="11" font-weight="700" fill="#14532d">Purity Tr(ρ²) = 1.0</text>

    ${box(396, 20, 348, 174, '#fee2e2', '#dc2626', '', '')}
    <text x="570" y="42" text-anchor="middle" font-size="13" font-weight="700" fill="#7f1d1d">Maximally Mixed State I/2 (Center, |r| = 0)</text>
    <circle cx="490" cy="114" r="46" fill="#fef2f2" stroke="#dc2626" stroke-width="2" stroke-dasharray="5 4"/>
    <circle class="tut-pulse" cx="490" cy="114" r="8" fill="#dc2626"/>
    <text x="636" y="88" text-anchor="middle" font-size="12" font-weight="700" fill="#7f1d1d">ρ = [ 0.5   0.0 ]</text>
    <text x="636" y="108" text-anchor="middle" font-size="12" font-weight="700" fill="#7f1d1d">    [ 0.0   0.5 ]</text>
    <text x="636" y="138" text-anchor="middle" font-size="11" fill="#991b1b">Coherence = 0.0 (No interference)</text>
    <text x="636" y="158" text-anchor="middle" font-size="11" font-weight="700" fill="#7f1d1d">Purity Tr(ρ²) = 0.5 · Entropy = 1 bit</text>
  `, 212),

  pauli_spin_algebra: wrap('Pauli Operators (X, Y, Z): Perpendicular Measurement Axes & Hamiltonian Decomposition', `
    ${defs}
    ${box(16, 26, 214, 120, '#fee2e2', '#dc2626', 'Pauli X (Bit Flip)', 'Eigenstates: |+⟩ (+1), |−⟩ (−1)\nMeasure via: H → Measure Z\nX = [[0, 1], [1, 0]]', '#7f1d1d')}
    ${box(272, 26, 216, 120, '#dcfce7', '#16a34a', 'Pauli Y (Bit + Phase)', 'Eigenstates: |+i⟩ (+1), |−i⟩ (−1)\nMeasure via: S† · H → Measure Z\nY = [[0, −i], [i, 0]]', '#14532d')}
    ${box(530, 26, 214, 120, '#dbeafe', '#2563eb', 'Pauli Z (Phase Flip)', 'Eigenstates: |0⟩ (+1), |1⟩ (−1)\nNative hardware measurement\nZ = [[1, 0], [0, −1]]', '#1e3a8a')}
    ${arrow(230, 86, 270, 86, '#dc2626')}
    ${arrow(488, 86, 528, 86, '#16a34a')}
    ${box(16, 160, 728, 44, '#ede9fe', '#7c3aed', 'Cyclic Commutation: [X, Y] = 2iZ · [Y, Z] = 2iX · [Z, X] = 2iY  |  VQE Energy: ⟨H⟩ = ∑ c_k ⟨P_k⟩', '', '#4c1d95')}
  `, 220),

  bell_inequality_chsh: wrap('Bell’s Theorem & CHSH Inequality: Classical Limit (S ≤ 2) vs. Quantum Entanglement (2√2)', `
    ${defs}
    ${box(16, 22, 240, 164, '#e2e8f0', '#64748b', 'Classical Local Realism', 'Hidden variables (pre-agreed)\nMaximum CHSH score:\nS ≤ 2.000 (75% win rate)\nCannot cross the red barrier!', '#0f172a')}
    ${box(276, 22, 468, 164, '#f8fafc', '#cbd5e1', '', '')}
    <text x="510" y="44" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">CHSH Correlation Score S</text>
    <rect x="306" y="64" width="220" height="32" rx="6" fill="#94a3b8"/>
    <text x="416" y="85" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">Classical Max: S = 2.00</text>
    <rect class="tut-pulse" x="306" y="114" width="312" height="34" rx="6" fill="#2563eb"/>
    <text x="462" y="136" text-anchor="middle" font-size="12" font-weight="700" fill="#fff">Quantum Bell Pair: S = 2√2 ≈ 2.828 (85.35%)</text>
    <line x1="526" y1="54" x2="526" y2="164" stroke="#dc2626" stroke-width="2.5" stroke-dasharray="6 4"/>
    <text x="526" y="178" text-anchor="middle" font-size="11" font-weight="700" fill="#dc2626">Bell Limit (2.0)</text>
  `, 206),

  adiabatic_annealing: wrap('Adiabatic Quantum Evolution: Morphing H(s) = (1 − s)H₀ + sH₁ Across the Spectral Gap', `
    ${defs}
    <line x1="72" y1="176" x2="704" y2="176" stroke="#64748b" stroke-width="1.5"/>
    <line x1="72" y1="26" x2="72" y2="176" stroke="#64748b" stroke-width="1.5"/>
    <path d="M88 54 C240 58, 330 98, 392 102 C454 98, 560 62, 688 48" fill="none" stroke="#dc2626" stroke-width="2.5" stroke-dasharray="7 5"/>
    <path class="tut-flow-dash" d="M88 152 C240 148, 330 128, 392 126 C454 128, 560 156, 688 160" fill="none" stroke="#16a34a" stroke-width="3.5" stroke-dasharray="10 4"/>
    <line x1="392" y1="102" x2="392" y2="126" stroke="#7c3aed" stroke-width="3"/>
    <circle class="tut-pulse" cx="392" cy="126" r="6" fill="#16a34a"/>
    <text x="410" y="116" font-size="11.5" font-weight="700" fill="#4c1d95">Minimum Gap Δ_min</text>
    <text x="160" y="46" font-size="11" font-weight="700" fill="#991b1b">First Excited State E₁(s)</text>
    <text x="160" y="142" font-size="11" font-weight="700" fill="#14532d">Ground State E₀(s)</text>
    <text x="388" y="198" text-anchor="middle" font-size="11.5" fill="#475569">Schedule s: 0 (Simple H₀) ─────────→ 1 (Target Problem H₁)  |  Runtime scales as O(1 / Δ_min²)</text>
  `, 214),

  fault_tolerant_stack: wrap('Full Fault-Tolerant Quantum Computing Stack: Physical Qubits to Applications', `
    ${defs}
    ${box(24, 14, 712, 36, '#ede9fe', '#7c3aed', '6. Applications: Chemistry (VQE/QPE) · Materials · Cryptanalysis/PQC · Optimization', '', '#4c1d95')}
    ${arrow(380, 50, 380, 62)}
    ${box(24, 64, 712, 36, '#dbeafe', '#2563eb', '5. Synthesis & Compilation: Functional Synthesizer · Transpiler · ZX Optimization · HPC Hybrid', '', '#1e3a8a')}
    ${arrow(380, 100, 380, 112)}
    ${box(24, 114, 712, 36, '#dcfce7', '#16a34a', '4. Fault-Tolerant Logical Gates: Transversal Cliffords + Distilled Magic-State T-Factories', '', '#14532d')}
    ${arrow(380, 150, 380, 162)}
    ${box(24, 164, 712, 36, '#fef3c7', '#d97706', '3. QEC & Real-Time Decoding: Surface / qLDPC Codes + Microsecond FPGA/ASIC Decoders', '', '#78350f')}
    ${arrow(380, 200, 380, 212)}
    ${box(24, 214, 712, 36, '#fee2e2', '#dc2626', '1–2. Physical Qubits & Control: Transmons / Ions / Neutral Atoms + Microwave & Laser Pulses', '', '#7f1d1d')}
  `, 264),
};

export const DIAGRAMS = Object.fromEntries(
  Object.entries(RAW_DIAGRAMS).map(([k, html]) => [
    k,
    html.replace('<figure class="tut-fig tut-anim">', `<figure class="tut-fig tut-anim" data-diagram="${k}">`),
  ]),
);
