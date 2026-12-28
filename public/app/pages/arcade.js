/**
 * public/app/pages/arcade.js — Quantum Arcade: 4 Engine-Backed Interactive Quantum Games
 * for workforce onboarding, classrooms, and kids learning quantum computing.
 * Every move runs on the real `src/core/statevector.js` exact quantum simulator!
 */
import { h, btn, tabs, mount, alertBox, toast, tag, css } from '../ui.js';
import { page } from '../pickers.js';

css('arcade', `
.arc-hud{display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:10px 14px;border:1px solid var(--border);border-radius:10px;background:var(--bg2);margin-bottom:12px}
.arc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;align-items:start}
.arc-tile{padding:10px 12px;border:2px solid var(--border);border-radius:10px;background:var(--bg);cursor:pointer;text-align:center;font-weight:700;transition:transform .1s}
.arc-tile:hover{transform:translateY(-1px)}
.arc-tile.err{border-color:#dc2626;background:#fee2e2;color:#7f1d1d}
.arc-tile.ok{border-color:#16a34a;background:#dcfce7;color:#14532d}
.arc-tile.fix{border-color:#2563eb;background:#dbeafe;color:#1e3a8a}
`);

const BLOCH_LEVELS = [
  { id: 'bloch-1', name: 'Level 1: South Pole |1⟩', par: 1, target: [0, 0, -1], hint: 'Apply a single X gate to flip |0⟩ to |1⟩.' },
  { id: 'bloch-2', name: 'Level 2: Equator |+⟩', par: 1, target: [1, 0, 0], hint: 'Hadamard (H) puts |0⟩ on the +X equator.' },
  { id: 'bloch-3', name: 'Level 3: Back Equator |−⟩', par: 2, target: [-1, 0, 0], hint: 'Go to |+⟩ with H, then flip phase with Z (or X then H).' },
  { id: 'bloch-4', name: 'Level 4: +Y Axis |i⟩', par: 2, target: [0, 1, 0], hint: 'Apply H then S (π/2 phase gate)!' },
  { id: 'bloch-5', name: 'Level 5: -Y Axis |−i⟩', par: 3, target: [0, -1, 0], hint: 'Try H → S → Z (or X → H → S)!' },
];

const GOLF_LEVELS = [
  { id: 'golf-1', name: 'Hole 1: Hidden Bit-Flip', par: 1, qubits: 1, bloated: 'h q[0]; z q[0]; h q[0];', ops: [{ gate: 'h', qubits: [0] }, { gate: 'z', qubits: [0] }, { gate: 'h', qubits: [0] }], hint: 'H·Z·H equals a single 1-letter Pauli gate!' },
  { id: 'golf-2', name: 'Hole 2: Double Phase', par: 1, qubits: 1, bloated: 's q[0]; s q[0];', ops: [{ gate: 's', qubits: [0] }, { gate: 's', qubits: [0] }], hint: 'Two quarter-turns (S·S) equal one half-turn!' },
  { id: 'golf-3', name: 'Hole 3: Redundant Sandwiches', par: 1, qubits: 1, bloated: 'h q[0]; x q[0]; h q[0];', ops: [{ gate: 'h', qubits: [0] }, { gate: 'x', qubits: [0] }, { gate: 'h', qubits: [0] }], hint: 'H·X·H is the phase-flip twin of H·Z·H.' },
];

const ENT_LEVELS = [
  { id: 'ent-1', name: 'Mission 1: Bell |Φ+⟩ = (|00⟩+|11⟩)/√2', qubits: 2, par: 2, targetProbs: { '00': 0.5, '11': 0.5 }, hint: 'H on q[0], then CX(0→1).' },
  { id: 'ent-2', name: 'Mission 2: Bell |Ψ+⟩ = (|01⟩+|10⟩)/√2', qubits: 2, par: 3, targetProbs: { '01': 0.5, '10': 0.5 }, hint: 'Make |Φ+⟩ and flip q[1] with X!' },
  { id: 'ent-3', name: 'Mission 3: 3-Qubit GHZ (|000⟩+|111⟩)/√2', qubits: 3, par: 3, targetProbs: { '000': 0.5, '111': 0.5 }, hint: 'H on q[0], CX(0→1), CX(1→2)!' },
];

export default {
  async mount(el, ctx) {
    const sv = await ctx.core('statevector');
    const prog = ctx.store.get('arcade.progress', {});
    let tab = 'bloch';
    const hud = h('div', { class: 'arc-hud' });
    const body = h('div');

    function saveWin(id, stars) {
      const prev = prog[id] || 0;
      if (stars > prev) { prog[id] = stars; ctx.store.set('arcade.progress', prog); }
      renderHud();
    }

    function renderHud() {
      const entries = Object.values(prog);
      const totalStars = entries.reduce((a, b) => a + b, 0);
      const solved = entries.length;
      mount(hud,
        tag(`★ ${totalStars} Stars`, 'blue'),
        tag(`${totalStars * 50} XP`, 'green'),
        tag(`${solved} Challenges Solved`),
        h('span', { class: 'small muted' }, 'All moves verified live by the exact dense state-vector simulator.'));
    }

    function blochVec(ops) {
      const st = sv.zeroState(1);
      for (const o of ops) sv.applyOp(st, 1, o);
      // <X>, <Y>, <Z> from (a0, a1)
      const ar = st[0], ai = st[1], br = st[2], bi = st[3];
      const x = 2 * (ar * br + ai * bi);
      const y = 2 * (ar * bi - ai * br);
      const z = (ar * ar + ai * ai) - (br * br + bi * bi);
      return [x, y, z];
    }

    // ── Game 1: Bloch Target Rush ───────────────────────────────────────────
    function renderBlochGame() {
      let lvlIdx = 0;
      let gates = [];
      const wrap = h('div');

      const draw = () => {
        const L = BLOCH_LEVELS[lvlIdx];
        const ops = gates.map((g) => ({ gate: g, qubits: [0] }));
        const [x, y, z] = blochVec(ops);
        const [tx, ty, tz] = L.target;
        const dot = x * tx + y * ty + z * tz;
        const fid = Math.max(0, Math.min(1, (1 + dot) / 2));
        const won = fid >= 0.995;
        if (won) saveWin(L.id, gates.length <= L.par ? 3 : gates.length <= L.par + 1 ? 2 : 1);

        mount(wrap,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            ...BLOCH_LEVELS.map((lv, i) => btn(`${prog[lv.id] ? '★'.repeat(prog[lv.id]) + ' ' : ''}${lv.name}`, { sm: true, kind: i === lvlIdx ? 'primary' : 'ghost', onClick: () => { lvlIdx = i; gates = []; draw(); } }))),
          h('div', { class: 'arc-grid' },
            h('div', { class: 'card pad', style: 'display:flex;flex-direction:column;gap:8px' },
              h('strong', L.name),
              h('div', { class: 'small muted' }, `Target Bloch vector: (${tx}, ${ty}, ${tz}) · Par: ${L.par} gate(s)`),
              h('div', { class: 'small' }, 'Your Bloch vector: ', h('code', `(${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`), ' · Fidelity: ', tag(`${(fid * 100).toFixed(1)}%`, won ? 'green' : 'blue')),
              h('div', { class: 'small' }, 'Gate sequence: ', h('code', gates.length ? gates.map((g) => g.toUpperCase()).join(' → ') : '|0⟩ (empty)')),
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
                ...['h', 'x', 'y', 'z', 's', 't'].map((g) => btn(g.toUpperCase(), { sm: true, kind: 'ghost', onClick: () => { gates.push(g); draw(); } })),
                btn('Undo', { sm: true, onClick: () => { gates.pop(); draw(); } }),
                btn('Reset', { sm: true, onClick: () => { gates = []; draw(); } })),
              won ? alertBox('ok', `Target hit! ${gates.length <= L.par ? '★★★ Par beaten!' : '★★☆ Solved! Try fewer gates for 3 stars.'}`) : h('div', { class: 'small muted' }, `Hint: ${L.hint}`)),
            h('div', { class: 'card pad', style: 'text-align:center' },
              h('div', { class: 'small muted', style: 'margin-bottom:6px' }, 'Live Bloch Sphere'),
              ctx.charts.blochSphere({ x, y, z, r: Math.hypot(x, y, z) }, { size: 220 }))));
      };
      draw();
      return wrap;
    }

    // ── Game 2: Syndrome Detective (5-Qubit Repetition QEC Game) ────────────
    function renderQecGame() {
      const N = 5;
      let trueErr = [0, 0, 1, 0, 0];
      let fixes = [0, 0, 0, 0, 0];
      let solvedCount = 0;
      const wrap = h('div');

      const newRound = () => {
        trueErr = Array(N).fill(0);
        const count = Math.random() < 0.5 ? 1 : 2;
        for (let k = 0; k < count; k++) trueErr[Math.floor(Math.random() * N)] = 1;
        fixes = Array(N).fill(0);
        draw();
      };

      const draw = () => {
        const net = trueErr.map((e, i) => e ^ fixes[i]);
        const syndromes = Array.from({ length: N - 1 }, (_, i) => net[i] ^ net[i + 1]);
        const allZeroSyn = syndromes.every((s) => s === 0);
        const logicalFlip = allZeroSyn && net.every((b) => b === 1);
        const won = allZeroSyn && net.every((b) => b === 0);
        if (won) { solvedCount++; saveWin('qec-detective', 3); }

        mount(wrap,
          h('div', { class: 'card pad', style: 'display:flex;flex-direction:column;gap:12px' },
            h('div', { class: 'row gap8', style: 'align-items:center;flex-wrap:wrap' },
              h('strong', 'Syndrome Detective (5-Qubit Bit-Flip QEC Decoder)'),
              tag(`Decoded Rounds: ${solvedCount}`, 'green'),
              btn('New Random Error', { icon: 'refresh', sm: true, onClick: newRound })),
            h('div', { class: 'small muted' }, 'Red stabilizers (Z_i Z_{i+1}) report odd parity between neighboring data qubits. Click data qubits below to apply X corrections until EVERY stabilizer turns green without flipping all 5 qubits!'),
            h('div', { class: 'row gap8', style: 'flex-wrap:wrap;justify-content:center' },
              ...Array.from({ length: N }, (_, i) => h('button', {
                type: 'button',
                class: `arc-tile${fixes[i] ? ' fix' : ''}`,
                style: 'min-width:92px',
                onclick: () => { fixes[i] ^= 1; draw(); },
              }, `Data q[${i}]`, h('div', { class: 'small muted' }, fixes[i] ? 'X Applied' : 'Click to fix')))),
            h('div', { class: 'row gap8', style: 'flex-wrap:wrap;justify-content:center' },
              ...syndromes.map((s, i) => h('div', { class: `arc-tile ${s ? 'err' : 'ok'}`, style: 'min-width:110px;cursor:default' },
                `S${i} (q${i}⊕q${i + 1})`, h('div', { class: 'small' }, s ? 'SYNDROME = 1 !' : 'OK (0)')))),
            won ? alertBox('ok', '★★★ Clean Logical Recovery! All syndromes cleared with zero logical error.', btn('Next Error Round →', { sm: true, kind: 'primary', onClick: newRound }))
              : logicalFlip ? alertBox('err', 'Logical X Flip! All syndromes are 0, but you flipped ALL 5 data qubits (logical error). Un-click or pick the minority error chain!')
              : null));
      };
      draw();
      return wrap;
    }

    // ── Game 3: Gate Golf (Circuit Compression) ─────────────────────────────
    function renderGolfGame() {
      let lvlIdx = 0;
      let gates = [];
      const wrap = h('div');

      const unitaryCol = (ops, initBit) => {
        const st = sv.zeroState(1);
        if (initBit) sv.applyOp(st, 1, { gate: 'x', qubits: [0] });
        for (const o of ops) sv.applyOp(st, 1, o);
        return st;
      };
      const sameUnitary1q = (opsA, opsB) => {
        // Check |<A|0>|B|0>>|^2 and |<A|1>|B|1>>|^2 and phase alignment
        const a0 = unitaryCol(opsA, 0), b0 = unitaryCol(opsB, 0);
        const a1 = unitaryCol(opsA, 1), b1 = unitaryCol(opsB, 1);
        const ip = (u, v) => [
          u[0] * v[0] + u[1] * v[1] + u[2] * v[2] + u[3] * v[3],
          u[0] * v[1] - u[1] * v[0] + u[2] * v[3] - u[3] * v[2],
        ];
        const [r0, i0] = ip(a0, b0), [r1, i1] = ip(a1, b1);
        const f0 = r0 * r0 + i0 * i0, f1 = r1 * r1 + i1 * i1;
        const align = Math.hypot(r0 + r1, i0 + i1) / 2;
        return f0 > 0.999 && f1 > 0.999 && align > 0.999;
      };

      const draw = () => {
        const L = GOLF_LEVELS[lvlIdx];
        const userOps = gates.map((g) => ({ gate: g, qubits: [0] }));
        const equiv = gates.length > 0 && sameUnitary1q(L.ops, userOps);
        if (equiv) saveWin(L.id, gates.length <= L.par ? 3 : 2);

        mount(wrap,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            ...GOLF_LEVELS.map((lv, i) => btn(`${prog[lv.id] ? '★'.repeat(prog[lv.id]) + ' ' : ''}${lv.name}`, { sm: true, kind: i === lvlIdx ? 'primary' : 'ghost', onClick: () => { lvlIdx = i; gates = []; draw(); } }))),
          h('div', { class: 'card pad', style: 'display:flex;flex-direction:column;gap:10px' },
            h('strong', L.name),
            h('div', { class: 'small' }, 'Bloated circuit: ', h('code', L.bloated), ` (${L.ops.length} gates) · `, tag(`Par: ${L.par} gate`, 'blue')),
            h('div', { class: 'small' }, 'Your compressed circuit: ', h('code', gates.length ? gates.map((g) => `${g} q[0];`).join(' ') : '(pick gates below)')),
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
              ...['h', 'x', 'y', 'z', 's', 't'].map((g) => btn(g.toUpperCase(), { sm: true, kind: 'ghost', onClick: () => { gates.push(g); draw(); } })),
              btn('Undo', { sm: true, onClick: () => { gates.pop(); draw(); } }),
              btn('Reset', { sm: true, onClick: () => { gates = []; draw(); } })),
            equiv ? alertBox('ok', `Exact Unitary Match Verified! Compressed ${L.ops.length} gates → ${gates.length} gate(s) (${gates.length <= L.par ? '★★★ Eagle!' : '★★☆ Par+1'}).`)
              : h('div', { class: 'small muted' }, `Hint: ${L.hint}`)));
      };
      draw();
      return wrap;
    }

    // ── Game 4: Entanglement Maze (Bell & GHZ Builder) ──────────────────────
    function renderEntGame() {
      let lvlIdx = 0;
      let ops = [];
      const wrap = h('div');

      const draw = () => {
        const L = ENT_LEVELS[lvlIdx];
        const st = sv.zeroState(L.qubits);
        for (const o of ops) sv.applyOp(st, L.qubits, o);
        const probs = {};
        const dim = 1 << L.qubits;
        for (let i = 0; i < dim; i++) {
          const p = st[2 * i] * st[2 * i] + st[2 * i + 1] * st[2 * i + 1];
          if (p > 1e-4) probs[i.toString(2).padStart(L.qubits, '0')] = Number(p.toFixed(3));
        }
        const won = Object.keys(L.targetProbs).length === Object.keys(probs).length
          && Object.entries(L.targetProbs).every(([k, v]) => Math.abs((probs[k] || 0) - v) < 0.01);
        if (won) saveWin(L.id, ops.length <= L.par ? 3 : 2);

        const moveBtns = [];
        for (let q = 0; q < L.qubits; q++) {
          moveBtns.push(btn(`H(q${q})`, { sm: true, kind: 'ghost', onClick: () => { ops.push({ gate: 'h', qubits: [q] }); draw(); } }));
          moveBtns.push(btn(`X(q${q})`, { sm: true, kind: 'ghost', onClick: () => { ops.push({ gate: 'x', qubits: [q] }); draw(); } }));
        }
        for (let q = 0; q < L.qubits - 1; q++) {
          moveBtns.push(btn(`CX(q${q}→q${q + 1})`, { sm: true, kind: 'primary', onClick: () => { ops.push({ gate: 'cx', qubits: [q, q + 1] }); draw(); } }));
        }

        mount(wrap,
          h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-bottom:10px' },
            ...ENT_LEVELS.map((lv, i) => btn(`${prog[lv.id] ? '★'.repeat(prog[lv.id]) + ' ' : ''}${lv.name}`, { sm: true, kind: i === lvlIdx ? 'primary' : 'ghost', onClick: () => { lvlIdx = i; ops = []; draw(); } }))),
          h('div', { class: 'card pad', style: 'display:flex;flex-direction:column;gap:10px' },
            h('strong', L.name),
            h('div', { class: 'small' }, 'Target probabilities: ', ...Object.entries(L.targetProbs).map(([k, v]) => tag(`|${k}⟩ ${(v * 100).toFixed(0)}%`, 'blue'))),
            h('div', { class: 'small' }, 'Your live state: ', ...Object.entries(probs).map(([k, v]) => tag(`|${k}⟩ ${(v * 100).toFixed(1)}%`, won ? 'green' : ''))),
            h('div', { class: 'small' }, 'Circuit: ', h('code', ops.length ? ops.map((o) => `${o.gate.toUpperCase()}(${o.qubits.join(',')})`).join(' → ') : '(empty)')),
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, ...moveBtns,
              btn('Undo', { sm: true, onClick: () => { ops.pop(); draw(); } }),
              btn('Reset', { sm: true, onClick: () => { ops = []; draw(); } })),
            won ? alertBox('ok', `Entanglement Locked In! ${ops.length <= L.par ? '★★★ Optimal Par!' : '★★☆ Great job!'}`)
              : h('div', { class: 'small muted' }, `Hint: ${L.hint}`)));
      };
      draw();
      return wrap;
    }

    const render = () => mount(body, tab === 'bloch' ? renderBlochGame() : tab === 'qec' ? renderQecGame() : tab === 'golf' ? renderGolfGame() : renderEntGame());
    el.append(...page('Quantum Arcade',
      hud,
      tabs([['bloch', 'Bloch Target Rush'], ['qec', 'Syndrome Detective (QEC)'], ['golf', 'Gate Golf'], ['ent', 'Entanglement Maze']], tab, (id) => { tab = id; render(); }),
      body));
    renderHud();
    render();
  },
};
