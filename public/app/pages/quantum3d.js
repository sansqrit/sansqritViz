/**
 * public/app/pages/quantum3d.js — 3D Quantum & Atomic Lab (#/quantum3d)
 *
 * Uses Sansqrit Visual's native design system tokens (app.css light & dark themes).
 * Five interactive 3D studios backed by zero-dependency WebGL2 + Canvas2D fallback:
 *   1. Atoms & Orbitals 3D (all 118 elements, Born |psi|^2 clouds, +/- phase, cutaway,
 *      spin-orbital boxes, 200-1200nm spectroscopy, Temperature T, B-field Zeeman, E-field Stark)
 *   2. Atom Interactions & Bonding 3D (LCAO sigma, antibonding sigma-star, pi, NaCl ionic, VSEPR H2O/CH4,
 *      Bond Distance R, thermal vibration/dissociation, photon excitation, live Morse curve)
 *   3. 3D Gate Optical Bench (Composer-linked two-way sync, 3D Bloch spheres, Q-Sphere,
 *      State City density matrix, 10 experiments, Temperature/Noise decoherence, custom gates)
 *   4. Quantum Physics Experiments 3D (Double-Slit, Stern-Gerlach, Mach-Zehnder, Tunneling,
 *      Rabi/Ramsey 3D Bloch trajectory, CHSH Bell test, BB84 QKD with Eve)
 *   5. Powers-of-10 Scale & Nucleus Dive 3D (10^-15 m Nucleus -> 10^0 m 15 mK Cryostat)
 */

import { h, btn, tag, toast, css, mount } from '../ui.js';
import { Stage3D } from '../q3d/webgl_engine.js';
import {
  ELEMENTS, getElement, orbitalName, computeThermalEnvironment, sampleOrbitalCloud,
  nucleusParticles, BOND_PRESETS, evalBondPhysics, sampleBondCloud, wavelengthToColor,
} from '../q3d/atomic_physics.js';
import {
  CIRCUIT_EXPERIMENTS, evaluateCircuitSteps, sampleShotsFromProbs,
  drawOpticalBench3D, drawQSphere3D, drawStateCity3D,
} from '../q3d/gate_bench.js';
import {
  PHYSICS_EXPERIMENTS, SCALE_STOPS, drawPhysicsExperiment3D, drawScaleExplorer3D,
} from '../q3d/experiments_3d.js';

css('quantum3d', `
.q3d-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--bg);color:var(--text)}
.q3d-head{display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--border);background:var(--bg2);flex-wrap:wrap}
.q3d-tabs{display:flex;gap:4px;flex-wrap:wrap}
.q3d-tab{height:30px;padding:0 11px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:600 12px var(--font);cursor:pointer}
.q3d-tab:hover{border-color:var(--primary)}
.q3d-tab.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-body{flex:1;min-height:0;display:grid;grid-template-columns:268px minmax(0,1fr) 292px;overflow:hidden}
.q3d-body.left-collapsed{grid-template-columns:0 minmax(0,1fr) 292px}
.q3d-body.right-collapsed{grid-template-columns:268px minmax(0,1fr) 0}
.q3d-body.left-collapsed.right-collapsed{grid-template-columns:0 minmax(0,1fr) 0}
.q3d-dock{overflow:auto;padding:12px;background:var(--bg);border-right:1px solid var(--border);display:flex;flex-direction:column;gap:10px;min-width:0}
.q3d-dock.right{border-right:none;border-left:1px solid var(--border)}
.q3d-stage-col{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--chrome)}
.q3d-canvas-wrap{position:relative;flex:1;min-height:280px;overflow:hidden}
.q3d-overlay-top{position:absolute;top:10px;left:12px;right:12px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;pointer-events:none;z-index:4}
.q3d-badge{pointer-events:auto;padding:4px 10px;border-radius:999px;font:600 11.5px var(--mono);background:color-mix(in srgb,var(--bg) 86%,transparent);border:1px solid var(--border2);color:var(--text);backdrop-filter:blur(6px)}
.q3d-cam-dock{position:absolute;right:12px;top:48px;display:flex;flex-direction:column;gap:4px;z-index:4}
.q3d-cam-btn{padding:4px 8px;border-radius:var(--r1);border:1px solid var(--border2);background:color-mix(in srgb,var(--bg) 88%,transparent);color:var(--text);font:600 11px var(--font);cursor:pointer;backdrop-filter:blur(6px)}
.q3d-cam-btn:hover{border-color:var(--primary);color:var(--primary)}
.q3d-bottom-bar{padding:8px 12px;border-top:1px solid var(--border);background:var(--bg2);display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.q3d-sec{border:1px solid var(--border);border-radius:var(--r2);padding:9px 10px;background:var(--bg2);min-width:0;max-width:100%;overflow:hidden}
.q3d-sec-h{font:700 11px var(--font);text-transform:uppercase;letter-spacing:.05em;color:var(--text2);margin-bottom:6px;display:flex;align-items:center;justify-content:space-between}
.q3d-pills{display:flex;gap:4px;flex-wrap:wrap}
.q3d-pill{padding:3px 8px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:600 11.5px var(--font);cursor:pointer}
.q3d-pill:hover{border-color:var(--primary)}
.q3d-pill.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-slider{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--text2)}
.q3d-slider-top{display:flex;justify-content:space-between;align-items:center}
.q3d-slider-top strong{color:var(--text);font-family:var(--mono);font-size:11.5px}
.q3d-slider input[type=range]{width:100%;accent-color:var(--primary);cursor:pointer}
.q3d-el-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;max-height:146px;overflow:auto;padding-right:2px}
.q3d-el-tile{padding:4px 2px;border-radius:var(--r1);border:1px solid var(--border);background:var(--bg);color:var(--text);cursor:pointer;text-align:center;line-height:1.15}
.q3d-el-tile:hover{border-color:var(--primary)}
.q3d-el-tile.active{background:var(--primary-tint2);border-color:var(--primary);color:var(--primary);font-weight:700}
.q3d-spin-row{display:flex;align-items:center;gap:4px;margin:3px 0;flex-wrap:wrap}
.q3d-spin-box{min-width:24px;height:22px;border:1px solid var(--border2);border-radius:3px;display:inline-flex;align-items:center;justify-content:center;font:700 11px var(--mono);background:var(--bg);cursor:pointer;color:var(--text)}
.q3d-spin-box:hover,.q3d-spin-box.active{border-color:var(--primary);background:var(--primary-tint2);color:var(--primary)}
.q3d-spec-bar{position:relative;height:30px;border-radius:var(--r1);background:linear-gradient(90deg,#2e1065 0%,#3b0764 12%,#2563eb 24%,#06b6d4 38%,#22c55e 52%,#eab308 66%,#f97316 78%,#dc2626 90%,#450a0a 100%);border:1px solid var(--border2);overflow:hidden}
.q3d-spec-line{position:absolute;top:0;bottom:0;width:3px;cursor:pointer;background:#fff;box-shadow:0 0 6px #fff;border:0;padding:0}
.q3d-kv{display:grid;grid-template-columns:1fr auto;gap:3px 8px;font-size:11.8px}
.q3d-kv span{color:var(--text2)}
.q3d-kv strong{font-family:var(--mono);color:var(--text)}
.q3d-gate-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.q3d-gate-btn{height:28px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:700 11.5px var(--mono);cursor:pointer}
.q3d-gate-btn:hover{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-ribbon{display:flex;gap:3px;overflow-x:auto;padding:4px 0;max-width:100%}
.q3d-step-chip{padding:2px 6px;border-radius:4px;border:1px solid var(--border);font:600 11px var(--mono);background:var(--bg);color:var(--text2);cursor:pointer;white-space:nowrap;flex:none}
.q3d-step-chip.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-hist{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.q3d-hist-row{display:grid;grid-template-columns:46px 1fr 44px;gap:6px;align-items:center;font:11px var(--mono)}
.q3d-hist-track{height:10px;border-radius:4px;background:var(--bg3);overflow:hidden}
.q3d-hist-fill{height:100%;background:var(--primary);border-radius:4px}
.q3d-narr{padding:8px 10px;border-radius:var(--r1);border-left:3px solid var(--primary);background:var(--primary-tint);font-size:12px;line-height:1.45;color:var(--text);overflow-wrap:anywhere}
.q3d-pin-list{display:flex;flex-direction:column;gap:4px;max-height:120px;overflow:auto;font:11px var(--mono)}
@media(max-width:1120px){.q3d-body{grid-template-columns:230px minmax(0,1fr) 250px}}
@media(max-width:860px){.q3d-body{grid-template-columns:1fr;overflow:auto}.q3d-canvas-wrap{min-height:360px}}
`);

function sliderRow(label, min, max, step, val, fmt, onChange) {
  const out = h('strong', fmt(val));
  const inp = h('input', {
    type: 'range', min: String(min), max: String(max), step: String(step), value: String(val),
    oninput: (e) => { const v = Number(e.target.value); out.textContent = fmt(v); onChange(v); },
  });
  return {
    el: h('label', { class: 'q3d-slider' }, h('div', { class: 'q3d-slider-top' }, h('span', label), out), inp),
    set(v) { inp.value = String(v); out.textContent = fmt(v); },
  };
}

function buildMorseSvg(presetId, currentR) {
  const pr = BOND_PRESETS.find((b) => b.id === presetId) || BOND_PRESETS[0];
  let pts = '';
  const rMin = 0.4, rMax = 3.4;
  for (let i = 0; i <= 60; i++) {
    const r = rMin + (i / 60) * (rMax - rMin);
    const ev = evalBondPhysics(presetId, r, 300).energyEv;
    const x = 22 + ((r - rMin) / (rMax - rMin)) * 216;
    const y = 66 - Math.max(-6, Math.min(6, ev)) * (50 / Math.max(4.5, pr.dE + 1));
    pts += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${Math.max(8, Math.min(116, y)).toFixed(1)} `;
  }
  const curE = evalBondPhysics(presetId, currentR, 300).energyEv;
  const cx = 22 + ((Math.max(rMin, Math.min(rMax, currentR)) - rMin) / (rMax - rMin)) * 216;
  const cy = Math.max(8, Math.min(116, 66 - Math.max(-6, Math.min(6, curE)) * (50 / Math.max(4.5, pr.dE + 1))));
  return `<svg viewBox="0 0 250 128" width="100%" style="display:block;border:1px solid var(--border);border-radius:6px;background:var(--bg)">
    <line x1="22" y1="66" x2="238" y2="66" stroke="var(--border2)" stroke-dasharray="3 3"/>
    <line x1="22" y1="8" x2="22" y2="118" stroke="var(--border2)"/>
    <path d="${pts}" fill="none" stroke="var(--primary)" stroke-width="2.2"/>
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="var(--success)"/>
    <text x="130" y="123" text-anchor="middle" font-size="9.5" fill="var(--text2)">Bond Distance R (0.4 – 3.4 Å)</text>
    <text x="26" y="16" font-size="9.5" fill="var(--text2)">E = ${curE.toFixed(2)} eV</text>
  </svg>`;
}

export default {
  async mount(el, ctx, params = {}) {
    const svMod = await ctx.core('statevector');

    const S = {
      mode: params.mode || (params.from ? 'gates' : 'atoms'),
      backdrop: 'auto', // 'auto' | 'dark' | 'light'
      playing: !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      leftOpen: true,
      rightOpen: true,
      rightTab: 'props', // 'props' | 'explore' | 'why' | 'math' | 'verify'
      pins: [],
      // Mode 1: Atoms & Orbitals
      z: 11, // Sodium (Na) default showcasing 3dz^2 / valence
      n: 3, l: 2, m: 0,
      elQuery: '',
      renderStyle: 'phase', // 'phase' | 'cloud' | 'heat' | 'glass' | 'bohr'
      cutaway: false,
      particleCount: 12000,
      pointSize: 1.0,
      atomTempK: 300,
      bFieldT: 0,
      eField: 0,
      photonPulse: null, // { t0, nm, color }
      // Mode 2: Bonding
      bondId: 'h2_sigma',
      bondR: 0.74,
      bondTempK: 300,
      // Mode 3: 3D Gate Optical Bench (Composer-linked)
      benchView: 'bench', // 'bench' | 'qsphere' | 'city'
      expId: 'grover2',
      circuit: null,
      circuitSource: 'Experiment Preset',
      sim: null,
      stepIdx: 0,
      gateTempK: 0.015,
      gateNoise: 0.0,
      targetQ: 0,
      ctrlQ: 0,
      collapsedBits: null,
      shotsCounts: null,
      autoStepTimer: 0,
      // Mode 4: 7 Quantum Physics Experiments 3D
      physId: 'double_slit',
      physDetector: false,
      physAngle: 60,
      physPhase: 0,
      physBarW: 1.2,
      physBarH: 1.6,
      physDetune: 0.0,
      physTempK: 0.015,
      physEve: false,
      physMetric: '',
      // Mode 5: Scale Explorer
      scaleExp: -10,
    };

    // Check incoming handoff from Circuit Composer / Synthesizer / Algorithms
    const incoming = ctx.store.get('handoff', null);
    if (params.from && incoming && incoming.circuit) {
      S.mode = 'gates';
      S.circuit = {
        name: incoming.circuit.name || `From ${params.from}`,
        qubits: Math.max(1, Math.min(6, incoming.circuit.qubits || 3)),
        clbits: incoming.circuit.clbits || incoming.circuit.qubits || 3,
        ops: (incoming.circuit.ops || []).map((o) => ({ ...o })),
      };
      S.circuitSource = `Linked from ${params.from}`;
    } else {
      const defExp = CIRCUIT_EXPERIMENTS[0];
      S.circuit = { name: defExp.name, qubits: defExp.qubits, clbits: defExp.qubits, ops: defExp.ops.map((o) => ({ ...o })) };
    }

    function recomputeCircuit(jumpToEnd = false) {
      try {
        S.sim = evaluateCircuitSteps(svMod, S.circuit, S.gateTempK, S.gateNoise);
        S.stepIdx = jumpToEnd ? S.sim.steps.length - 1 : Math.min(S.stepIdx, S.sim.steps.length - 1);
        S.collapsedBits = null;
        const cur = S.sim.steps[S.stepIdx];
        S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
      } catch (e) {
        toast(`Circuit evaluation note: ${e.message}`, 'err');
      }
    }
    recomputeCircuit(true);

    // ── DOM Layout (100% Native Sansqrit Visual Shell) ───────────────────────
    const tabsWrap = h('div', { class: 'q3d-tabs' });
    const headRight = h('div', { class: 'row gap4 right wrap' });
    const headBar = h('div', { class: 'q3d-head' },
      h('strong', { style: 'font-size:14px;margin-right:4px' }, '3D Quantum & Atomic Lab'),
      tabsWrap,
      headRight);

    const leftDock = h('aside', { class: 'q3d-dock' });
    const rightDock = h('aside', { class: 'q3d-dock right' });
    const canvasWrap = h('div', { class: 'q3d-canvas-wrap' });
    const overlayTop = h('div', { class: 'q3d-overlay-top' });
    const camDock = h('div', { class: 'q3d-cam-dock' });
    const bottomBar = h('div', { class: 'q3d-bottom-bar' });
    canvasWrap.append(overlayTop, camDock);

    const stageCol = h('div', { class: 'q3d-stage-col' }, canvasWrap, bottomBar);
    const bodyGrid = h('div', { class: 'q3d-body' }, leftDock, stageCol, rightDock);
    const root = h('div', { class: 'q3d-root' }, headBar, bodyGrid);
    el.appendChild(root);

    const stage = new Stage3D(canvasWrap);
    let cloudCache = null;
    let cloudCacheKey = '';
    let bondCache = null;
    let bondCacheKey = '';
    let nucleusCache = null;
    let nucleusCacheZ = -1;

    function rebuildAtomCloud() {
      const key = `${S.z}|${S.n}|${S.l}|${S.m}|${S.renderStyle}|${S.cutaway}|${S.particleCount}|${S.pointSize}|${Math.round(S.atomTempK / 50)}|${S.eField}|${stage.isDarkTheme()}`;
      if (key === cloudCacheKey && cloudCache) return;
      cloudCacheKey = key;
      if (S.renderStyle === 'bohr') {
        cloudCache = { packed: new Float32Array(0), count: 0, radialNodes: Math.max(0, S.n - S.l - 1), angularNodes: S.l };
      } else {
        cloudCache = sampleOrbitalCloud({
          n: S.n, l: S.l, m: S.m, count: S.particleCount, style: S.renderStyle,
          cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK,
          eField: S.eField, dark: stage.isDarkTheme(),
        });
      }
      if (S.mode === 'atoms') stage.setParticles(cloudCache.packed, cloudCache.count);
    }

    function rebuildBondCloud() {
      const key = `${S.bondId}|${S.bondR.toFixed(2)}|${Math.round(S.bondTempK / 100)}|${stage.isDarkTheme()}`;
      if (key === bondCacheKey && bondCache) return;
      bondCacheKey = key;
      bondCache = sampleBondCloud(S.bondId, S.bondR, 11000, stage.isDarkTheme(), S.bondTempK);
      if (S.mode === 'bonding') stage.setParticles(bondCache.packed, bondCache.count);
    }

    const MODES = [
      ['atoms', '1. Atoms & Orbitals'],
      ['bonding', '2. Atom Bonding'],
      ['gates', '3. 3D Gate Bench'],
      ['experiments', '4. Quantum Experiments'],
      ['scale', '5. Scale & Nucleus'],
    ];

    function setMode(m) {
      S.mode = m;
      stage.clearParticles();
      if (m === 'atoms') { stage.camera.setPreset(0.65, 0.32, 7.6); cloudCacheKey = ''; rebuildAtomCloud(); }
      else if (m === 'bonding') { stage.camera.setPreset(0.42, 0.28, 7.4); bondCacheKey = ''; rebuildBondCloud(); }
      else if (m === 'gates') { stage.camera.setPreset(0.55, 0.44, 9.2); }
      else if (m === 'experiments') { stage.camera.setPreset(0.45, 0.42, 9.4); }
      else if (m === 'scale') { stage.camera.setPreset(0.68, 0.42, 7.2); }
      renderChrome();
    }

    function importFromComposer() {
      const draft = ctx.store.get('composer.draft', null) || ctx.store.get('handoff', null)?.circuit;
      if (!draft || !draft.ops) {
        toast('No saved Circuit Composer draft found yet — build a circuit in Composer first!', 'warn');
        return;
      }
      S.circuit = {
        name: draft.name || 'Composer Circuit',
        qubits: Math.max(1, Math.min(6, draft.qubits || 3)),
        clbits: draft.clbits || draft.qubits || 3,
        ops: (draft.ops || []).map((o) => ({ ...o })),
      };
      S.circuitSource = 'Imported from Circuit Composer';
      S.mode = 'gates';
      recomputeCircuit(true);
      renderChrome();
      toast(`Imported "${S.circuit.name}" (${S.circuit.qubits}q, ${S.circuit.ops.length} ops) into 3D Gate Bench!`, 'ok');
    }

    function sendToComposer() {
      ctx.store.set('handoff', {
        circuit: { name: S.circuit.name, qubits: S.circuit.qubits, clbits: S.circuit.qubits, ops: S.circuit.ops },
        params: {}, from: 'quantum3d', at: Date.now(),
      });
      ctx.nav('composer', { from: 'quantum3d' });
    }

    function appendGate3D(gateId) {
      const n = S.circuit.qubits;
      const tq = Math.min(n - 1, Math.max(0, S.targetQ));
      let op;
      if (gateId === 'cx' || gateId === 'cz' || gateId === 'swap' || gateId === 'cp') {
        const cq = S.ctrlQ === tq ? (tq + 1) % n : Math.min(n - 1, S.ctrlQ);
        if (n < 2) { toast('Need at least 2 qubits for a 2-qubit gate.', 'warn'); return; }
        op = { gate: gateId, qubits: [cq, tq], ...(gateId === 'cp' ? { params: [Math.PI / 2] } : {}) };
      } else if (gateId === 'ccx') {
        if (n < 3) { toast('Need at least 3 qubits for Toffoli (CCX).', 'warn'); return; }
        const q2 = tq;
        const others = [0, 1, 2].filter((x) => x !== q2);
        op = { gate: 'ccx', qubits: [others[0], others[1], q2] };
      } else if (gateId === 'rx' || gateId === 'ry' || gateId === 'rz') {
        op = { gate: gateId, qubits: [tq], params: [Math.PI / 2] };
      } else {
        op = { gate: gateId, qubits: [tq] };
      }
      S.circuit.ops.push(op);
      S.circuitSource = 'Custom 3D Circuit';
      recomputeCircuit(true);
      renderChrome();
    }

    function pinCurrentReading() {
      let line = '';
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        const th = computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField);
        line = `${elObj.sym} ${orbitalName(S.n, S.l, S.m)} | T=${S.atomTempK}K B=${S.bFieldT}T | λ_dB=${th.deBrogliePm}pm`;
      } else if (S.mode === 'bonding') {
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        line = `${bp.preset.atoms.join('-')} R=${bp.R.toFixed(2)}Å | E=${bp.energyEv}eV S=${bp.overlap}`;
      } else if (S.mode === 'gates') {
        const cur = S.sim.steps[S.stepIdx];
        line = `Step ${S.stepIdx}/${S.sim.ops.length} | T=${S.gateTempK}K | Vis=${(cur.damp.vis * 100).toFixed(0)}%`;
      } else if (S.mode === 'experiments') {
        line = `${S.physId}: ${S.physMetric}`;
      } else {
        line = `Scale 10^(${S.scaleExp.toFixed(1)}) m | Vol 10^(${(S.scaleExp * 3).toFixed(1)}) m³`;
      }
      S.pins.unshift(line);
      if (S.pins.length > 10) S.pins.pop();
      renderRightDock();
      toast('Pinned reading to comparison log.', 'ok');
    }

    // ── Render Top Bar, Camera Presets, Left Dock, Right Dock, Bottom Bar ────
    function renderHead() {
      mount(tabsWrap, MODES.map(([id, lbl]) => h('button', {
        type: 'button', class: `q3d-tab${S.mode === id ? ' active' : ''}`,
        onclick: () => setMode(id),
      }, lbl)));

      const playBtn = btn(S.playing ? 'Pause 3D' : 'Play 3D', {
        sm: true, kind: S.playing ? 'ghost' : 'primary',
        onClick: () => { S.playing = !S.playing; renderHead(); },
      });
      const bgLabel = S.backdrop === 'auto' ? 'Theme: Native' : S.backdrop === 'dark' ? 'Canvas: Space' : 'Canvas: Light';
      const bgBtn = btn(bgLabel, {
        sm: true, kind: 'ghost',
        onClick: () => {
          S.backdrop = S.backdrop === 'auto' ? 'dark' : S.backdrop === 'dark' ? 'light' : 'auto';
          cloudCacheKey = ''; bondCacheKey = '';
          if (S.mode === 'atoms') rebuildAtomCloud();
          if (S.mode === 'bonding') rebuildBondCloud();
          renderHead();
        },
      });
      const leftBtn = btn(S.leftOpen ? 'Hide Controls' : 'Show Controls', {
        sm: true, kind: 'ghost',
        onClick: () => { S.leftOpen = !S.leftOpen; bodyGrid.classList.toggle('left-collapsed', !S.leftOpen); setTimeout(() => stage.resize(), 40); renderHead(); },
      });
      const rightBtn = btn(S.rightOpen ? 'Hide Inspector' : 'Show Inspector', {
        sm: true, kind: 'ghost',
        onClick: () => { S.rightOpen = !S.rightOpen; bodyGrid.classList.toggle('right-collapsed', !S.rightOpen); setTimeout(() => stage.resize(), 40); renderHead(); },
      });

      mount(headRight,
        btn('Import Composer', { sm: true, kind: 'ghost', onClick: importFromComposer }),
        btn('Edit in Composer', { sm: true, kind: 'primary', onClick: sendToComposer }),
        bgBtn, playBtn, leftBtn, rightBtn);
    }

    function renderCamDock() {
      mount(camDock,
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 8.2) }, 'Orbit'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.0, 1.38, 9.2) }, 'Top'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.0, 0.08, 8.2) }, 'Side'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 4.4) }, 'Zoom In'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 8.5, [0, 0, 0]) }, 'Reset'));
    }

    function renderLeftDock() {
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        const searchIn = h('input', {
          class: 'input', type: 'search', value: S.elQuery, placeholder: 'Search 118 elements (Na, Au, C…)',
          style: 'width:100%;margin-bottom:6px;height:28px',
          oninput: (e) => { S.elQuery = e.target.value; renderLeftDock(); },
        });
        const q = S.elQuery.trim().toLowerCase();
        const list = ELEMENTS.filter((e) => !q || e.sym.toLowerCase().includes(q) || e.name.toLowerCase().includes(q) || String(e.Z) === q);
        const grid = h('div', { class: 'q3d-el-grid' }, ...list.slice(0, 48).map((e) => h('button', {
          type: 'button', class: `q3d-el-tile${e.Z === S.z ? ' active' : ''}`,
          onclick: () => {
            S.z = e.Z;
            S.n = Math.min(5, e.config.valenceN);
            S.l = Math.min(S.n - 1, e.config.valenceL);
            S.m = 0;
            rebuildAtomCloud(); renderChrome();
          },
        }, h('div', { style: 'font-size:9px;opacity:.7' }, String(e.Z)), h('div', { style: 'font-size:12px;font-weight:700' }, e.sym))));

        // Quantum Numbers (n, l, m)
        const nPills = [1, 2, 3, 4, 5].map((nv) => h('button', {
          type: 'button', class: `q3d-pill${S.n === nv ? ' active' : ''}`,
          onclick: () => { S.n = nv; S.l = Math.min(S.l, nv - 1); S.m = Math.max(-S.l, Math.min(S.l, S.m)); rebuildAtomCloud(); renderChrome(); },
        }, `n=${nv}`));
        const lChars = ['s', 'p', 'd', 'f'];
        const lPills = Array.from({ length: Math.min(4, S.n) }, (_, lv) => h('button', {
          type: 'button', class: `q3d-pill${S.l === lv ? ' active' : ''}`,
          onclick: () => { S.l = lv; S.m = Math.max(-lv, Math.min(lv, S.m)); rebuildAtomCloud(); renderChrome(); },
        }, `${lv}:${lChars[lv]}`));
        const mPills = Array.from({ length: 2 * S.l + 1 }, (_, i) => i - S.l).map((mv) => h('button', {
          type: 'button', class: `q3d-pill${S.m === mv ? ' active' : ''}`,
          onclick: () => { S.m = mv; rebuildAtomCloud(); renderChrome(); },
        }, `${mv >= 0 ? '+' : ''}${mv}`));

        // Clickable Spin-Orbital Boxes (Hund's Rule)
        const spinBoxEls = elObj.config.boxes.map((sh) => h('div', { class: 'q3d-spin-row' },
          h('span', { style: 'font:700 11px var(--mono);min-width:24px;color:var(--text2)' }, sh.label),
          ...sh.spins.map((sp) => h('button', {
            type: 'button',
            class: `q3d-spin-box${S.n === Math.min(5, sh.n) && S.l === Math.min(3, sh.l) && S.m === sp.m ? ' active' : ''}`,
            title: `Click to view orbital ${sh.label} (m=${sp.m})`,
            onclick: () => { S.n = Math.min(5, sh.n); S.l = Math.min(3, Math.min(S.n - 1, sh.l)); S.m = Math.max(-S.l, Math.min(S.l, sp.m)); rebuildAtomCloud(); renderChrome(); },
          }, sp.up && sp.dn ? '↑↓' : sp.up ? '↑' : '·'))));

        const stylePills = [['phase', 'Phase +/−'], ['cloud', 'Point Cloud'], ['heat', 'Heatmap'], ['glass', 'Glass Shell'], ['bohr', 'Bohr Orbits']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${S.renderStyle === id ? ' active' : ''}`,
          onclick: () => { S.renderStyle = id; rebuildAtomCloud(); renderChrome(); },
        }, lbl));

        const sPart = sliderRow('Particles', 3000, 24000, 1000, S.particleCount, (v) => `${(v / 1000).toFixed(0)}k`, (v) => { S.particleCount = v; rebuildAtomCloud(); });
        const sSize = sliderRow('Point Size', 0.6, 2.0, 0.1, S.pointSize, (v) => `${v.toFixed(1)}×`, (v) => { S.pointSize = v; rebuildAtomCloud(); });

        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, `Element (${elObj.Z} ${elObj.name})`), searchIn, grid),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `Quantum Orbital: ${orbitalName(S.n, S.l, S.m)}`),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...nPills),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...lPills),
            h('div', { class: 'q3d-pills' }, ...mPills)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Aufbau Spin-Orbital Boxes'), ...spinBoxEls),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, '3D Render Style'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...stylePills,
              h('button', { type: 'button', class: `q3d-pill${S.cutaway ? ' active' : ''}`, onclick: () => { S.cutaway = !S.cutaway; rebuildAtomCloud(); renderLeftDock(); } }, 'Cutaway Slice')),
            sPart.el, sSize.el));
      } else if (S.mode === 'bonding') {
        const bondBtns = BOND_PRESETS.map((b) => h('button', {
          type: 'button', class: `q3d-pill${S.bondId === b.id ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.bondId = b.id; S.bondR = b.rEq; rebuildBondCloud(); renderChrome(); },
        }, b.name));
        const sR = sliderRow('Bond Distance R', 0.4, 3.4, 0.02, S.bondR, (v) => `${v.toFixed(2)} Å`, (v) => { S.bondR = v; rebuildBondCloud(); renderRightDock(); });
        const sT = sliderRow('Temperature T (Vibration / Break)', 15, 5000, 15, S.bondTempK, (v) => `${v} K`, (v) => { S.bondTempK = v; rebuildBondCloud(); renderRightDock(); });
        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Interacting Atom Pairs & Molecules'), h('div', { class: 'col', style: 'gap:4px' }, ...bondBtns)),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, 'Interactive Bond Controls'),
            sR.el, sT.el,
            btn('Fire Photon (Excite σ → σ*)', {
              sm: true, kind: 'primary',
              onClick: () => {
                S.photonPulse = { t0: performance.now() / 1000, nm: 486, color: '#22d3ee' };
                if (S.bondId === 'h2_sigma') { S.bondId = 'h2_anti'; rebuildBondCloud(); renderChrome(); toast('Photon absorbed! Excited H₂ from σ bonding to repulsive σ* antibonding.', 'ok'); }
                else toast('Animated photon wave packet launched at molecule!', 'ok');
              },
            })));
      } else if (S.mode === 'gates') {
        const viewPills = [['bench', '3D Bench'], ['qsphere', '3D Q-Sphere'], ['city', '3D State City']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${S.benchView === id ? ' active' : ''}`,
          onclick: () => { S.benchView = id; renderChrome(); },
        }, lbl));

        const expSelect = h('select', {
          class: 'input', style: 'width:100%;min-height:32px;padding:4px 8px;line-height:1.35',
          onchange: (e) => {
            const ex = CIRCUIT_EXPERIMENTS.find((x) => x.id === e.target.value);
            if (!ex) return;
            S.expId = ex.id;
            S.circuit = { name: ex.name, qubits: ex.qubits, clbits: ex.qubits, ops: ex.ops.map((o) => ({ ...o })) };
            S.circuitSource = '3D Experiment Preset';
            recomputeCircuit(true);
            renderChrome();
          },
        }, ...CIRCUIT_EXPERIMENTS.map((ex) => h('option', { value: ex.id, selected: ex.id === S.expId }, ex.name)));

        const qSel = Array.from({ length: S.circuit.qubits }, (_, i) => h('button', {
          type: 'button', class: `q3d-pill${S.targetQ === i ? ' active' : ''}`,
          onclick: () => { S.targetQ = i; renderLeftDock(); },
        }, `q[${i}]`));
        const cSel = Array.from({ length: S.circuit.qubits }, (_, i) => h('button', {
          type: 'button', class: `q3d-pill${S.ctrlQ === i ? ' active' : ''}`,
          onclick: () => { S.ctrlQ = i; renderLeftDock(); },
        }, `c=q[${i}]`));
        const gates = ['h', 'x', 'y', 'z', 's', 't', 'rx', 'ry', 'rz', 'cx', 'cz', 'cp', 'swap', 'ccx'];

        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '3D Representation'), h('div', { class: 'q3d-pills' }, ...viewPills)),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, '10 Flagship 3D Experiments'),
            expSelect,
            h('div', { class: 'row gap4', style: 'margin-top:6px' },
              btn('Import Composer', { sm: true, onClick: importFromComposer }),
              btn('Edit in Composer', { sm: true, kind: 'primary', onClick: sendToComposer }))),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `Apply Gate Live (${S.circuit.qubits} Qubits)`),
            h('div', { class: 'small muted', style: 'margin-bottom:3px' }, 'Target qubit:'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...qSel),
            h('div', { class: 'small muted', style: 'margin-bottom:3px' }, 'Control qubit (for CX/CZ/CP):'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...cSel),
            h('div', { class: 'q3d-gate-grid' }, ...gates.map((g) => h('button', { type: 'button', class: 'q3d-gate-btn', onclick: () => appendGate3D(g) }, g.toUpperCase()))),
            h('div', { class: 'row gap4', style: 'margin-top:6px' },
              btn('+ Qubit', { sm: true, onClick: () => { if (S.circuit.qubits < 5) { S.circuit.qubits++; recomputeCircuit(true); renderChrome(); } } }),
              btn('Undo Gate', { sm: true, onClick: () => { S.circuit.ops.pop(); recomputeCircuit(true); renderChrome(); } }),
              btn('Clear', { sm: true, onClick: () => { S.circuit.ops = []; recomputeCircuit(true); renderChrome(); } }))));
      } else if (S.mode === 'experiments') {
        const expBtns = PHYSICS_EXPERIMENTS.map((p) => h('button', {
          type: 'button', class: `q3d-pill${S.physId === p.id ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.physId = p.id; renderChrome(); },
        }, p.name));
        const ctrlBox = h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Apparatus Controls'));
        if (S.physId === 'double_slit' || S.physId === 'mach_zehnder') {
          ctrlBox.append(btn(S.physDetector ? (S.physId === 'mach_zehnder' ? 'Bomb Blocker: ON' : 'Which-Path Detector: ON') : (S.physId === 'mach_zehnder' ? 'Bomb Blocker: OFF' : 'Which-Path Detector: OFF'), {
            sm: true, kind: S.physDetector ? 'primary' : 'ghost',
            onClick: () => { S.physDetector = !S.physDetector; renderLeftDock(); },
          }));
        }
        if (S.physId === 'mach_zehnder') ctrlBox.append(sliderRow('Phase Shifter φ', 0, 360, 5, S.physPhase, (v) => `${v}°`, (v) => { S.physPhase = v; }).el);
        if (S.physId === 'stern_gerlach' || S.physId === 'chsh_bell') ctrlBox.append(sliderRow('Analyzer Angle θ', 0, 180, 5, S.physAngle, (v) => `${v}°`, (v) => { S.physAngle = v; }).el);
        if (S.physId === 'tunneling') {
          ctrlBox.append(
            sliderRow('Barrier Width L', 0.4, 2.4, 0.1, S.physBarW, (v) => `${v.toFixed(1)} Å`, (v) => { S.physBarW = v; }).el,
            sliderRow('Barrier Height V₀', 0.5, 3.0, 0.1, S.physBarH, (v) => `${v.toFixed(1)} eV`, (v) => { S.physBarH = v; }).el);
        }
        if (S.physId === 'rabi_bloch') ctrlBox.append(sliderRow('Detuning Δ/Ω', 0, 2.5, 0.1, S.physDetune, (v) => v.toFixed(1), (v) => { S.physDetune = v; }).el);
        if (S.physId === 'bb84_qkd') {
          ctrlBox.append(btn(S.physEve ? 'Eve Eavesdropper: ACTIVE (Spy!)' : 'Eve Eavesdropper: OFF', {
            sm: true, kind: S.physEve ? 'primary' : 'ghost',
            onClick: () => { S.physEve = !S.physEve; renderLeftDock(); },
          }));
        }
        ctrlBox.append(sliderRow('Thermal Noise T', 0.015, 500, 5, S.physTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.physTempK = v; }).el);
        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '7 Quantum Physics Experiments'), h('div', { class: 'col', style: 'gap:4px' }, ...expBtns)),
          ctrlBox);
      } else {
        const stopBtns = SCALE_STOPS.map((st) => h('button', {
          type: 'button', class: `q3d-pill${Math.abs(S.scaleExp - st.exp) < 0.8 ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.scaleExp = st.exp; renderChrome(); },
        }, `${st.label} — ${st.name}`));
        const sLog = sliderRow('Log₁₀ Scale (m)', -15, 0, 0.2, S.scaleExp, (v) => `10^(${v.toFixed(1)}) m`, (v) => { S.scaleExp = v; renderRightDock(); });
        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Powers of 10 Landmarks'), h('div', { class: 'col', style: 'gap:4px' }, ...stopBtns)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Continuous Zoom'), sLog.el));
      }
    }

    function renderRightDock() {
      const rTabs = [['props', 'Live Data'], ['explore', 'Explore'], ['why', 'Why'], ['math', 'Math'], ['verify', 'Verify']].map(([id, lbl]) => h('button', {
        type: 'button', class: `q3d-pill${S.rightTab === id ? ' active' : ''}`,
        onclick: () => { S.rightTab = id; renderRightDock(); },
      }, lbl));

      const panel = h('div', { class: 'col', style: 'gap:8px' });
      if (S.rightTab === 'props') {
        if (S.mode === 'atoms') {
          const elObj = getElement(S.z);
          const th = computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField);
          const specEl = h('div', { class: 'q3d-spec-bar' }, ...elObj.spectra.map((nm) => {
            const pct = Math.max(4, Math.min(96, ((nm - 280) / 620) * 100));
            return h('button', {
              type: 'button', class: 'q3d-spec-line',
              style: `left:${pct.toFixed(1)}%;width:${Math.max(3, Math.min(10, 3 + S.atomTempK / 700)).toFixed(1)}px`,
              title: `Click to emit/absorb ${nm} nm photon!`,
              onclick: () => {
                S.photonPulse = { t0: performance.now() / 1000, nm, color: wavelengthToColor(nm) };
                S.n = S.n >= 5 ? 2 : S.n + 1;
                S.l = Math.min(S.l, S.n - 1);
                S.m = Math.max(-S.l, Math.min(S.l, S.m));
                rebuildAtomCloud(); renderChrome();
                toast(`Triggered ${nm} nm optical transition → ${orbitalName(S.n, S.l, S.m)}!`, 'ok');
              },
            });
          }));
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, `${elObj.sym} · ${elObj.name} Properties`, tag('analytic / illustrative', 'blue')),
              h('div', { class: 'q3d-kv' },
                h('span', 'Electron Config'), h('strong', elObj.config.text.slice(-26)),
                h('span', 'Atomic Radius'), h('strong', `${elObj.radiusPm} pm (${(elObj.radiusPm / 100).toFixed(2)} Å)`),
                h('span', 'Ionization Energy'), h('strong', `${elObj.ieEv} eV`),
                h('span', 'Slater Z_eff'), h('strong', String(elObj.zEff)),
                h('span', 'Nodes (Radial / Ang)'), h('strong', `${Math.max(0, S.n - S.l - 1)} / ${S.l}`))),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Temperature, Zeeman & Noise Physics'),
              h('div', { class: 'small', style: 'margin-bottom:6px;font-weight:600;color:var(--primary)' }, th.regime),
              h('div', { class: 'q3d-kv' },
                h('span', 'Thermal Energy k_B T'), h('strong', `${th.kBT.toFixed(4)} eV`),
                h('span', 'Boltzmann Excitation'), h('strong', `${(th.boltzmannExc * 100).toFixed(1)}%`),
                h('span', 'Zeeman Split ΔE'), h('strong', `${(th.zeemanSplitEv * 1000).toFixed(3)} meV`),
                h('span', 'Larmor Precession'), h('strong', `${th.larmorGhz.toFixed(1)} GHz`),
                h('span', 'Thermal de Broglie λ'), h('strong', `${th.deBrogliePm} pm`),
                h('span', 'Doppler Δλ/λ'), h('strong', `${(th.dopplerRatio * 1e6).toFixed(1)} ppm`))),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Emission Spectrum (Click Line → Photon)'),
              specEl,
              h('div', { class: 'small muted', style: 'margin-top:4px' }, `Lines: ${elObj.spectra.join(' nm, ')} nm (width broadens with T)`)));
        } else if (S.mode === 'bonding') {
          const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Morse Potential Curve', tag(bp.dissociated ? 'Dissociated!' : 'Bound', bp.dissociated ? 'orange' : 'green')),
              h('div', { html: buildMorseSvg(S.bondId, S.bondR) })),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Live Interaction Telemetry'),
              h('div', { class: 'q3d-kv' },
                h('span', 'Bond Distance R'), h('strong', `${bp.R.toFixed(2)} Å (eq ${bp.preset.rEq} Å)`),
                h('span', 'Potential Energy'), h('strong', `${bp.energyEv} eV`),
                h('span', 'Overlap Integral S(R)'), h('strong', String(bp.overlap)),
                h('span', 'Zero-Point Energy'), h('strong', `${bp.zpeEv} eV`),
                h('span', 'Dipole Moment'), h('strong', `${bp.dipoleD} D`),
                h('span', 'Thermal k_B T'), h('strong', `${bp.kBT} eV`)),
              h('p', { class: 'small muted', style: 'margin-top:6px;margin-bottom:0' }, bp.preset.desc)));
        } else if (S.mode === 'gates') {
          const cur = S.sim.steps[S.stepIdx];
          const entries = Object.entries(S.shotsCounts || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
          const hist = h('div', { class: 'q3d-hist' }, ...entries.map(([bs, cnt]) => {
            const pct = (cnt / 1024) * 100;
            return h('div', { class: 'q3d-hist-row' },
              h('span', `|${bs}⟩`),
              h('div', { class: 'q3d-hist-track' }, h('div', { class: 'q3d-hist-fill', style: `width:${pct.toFixed(1)}%` })),
              h('strong', `${pct.toFixed(1)}%`));
          }));
          const ribbon = h('div', { class: 'q3d-ribbon' },
            h('button', { type: 'button', class: `q3d-step-chip${S.stepIdx === 0 ? ' active' : ''}`, onclick: () => { S.stepIdx = 0; S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[0].probs, S.sim.n, 1024, 42); renderRightDock(); renderBottomBar(); } }, '0: |0…0⟩'),
            ...S.sim.ops.map((op, i) => h('button', {
              type: 'button', class: `q3d-step-chip${S.stepIdx === i + 1 ? ' active' : ''}`,
              onclick: () => { S.stepIdx = i + 1; S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); renderRightDock(); renderBottomBar(); },
            }, `${i + 1}:${op.gate.toUpperCase()}(${op.qubits.join(',')})`)));

          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'What This Gate Does', tag(S.gateTempK <= 0.05 && S.gateNoise === 0 ? 'exact' : 'simulated', 'green')),
              h('div', { class: 'q3d-narr' }, cur.narration)),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Synced 2D Circuit Ribbon'),
              ribbon),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Thermal Decoherence & 1,024 Shots'),
              h('div', { class: 'q3d-kv', style: 'margin-bottom:6px' },
                h('span', 'QPU Temperature T'), h('strong', S.gateTempK < 1 ? `${Math.round(S.gateTempK * 1000)} mK` : `${S.gateTempK.toFixed(1)} K`),
                h('span', 'Thermal Excitation n_th'), h('strong', String(cur.damp.nTh)),
                h('span', 'Coherence Visibility'), h('strong', `${(cur.damp.vis * 100).toFixed(1)}%`),
                h('span', 'Avg Qubit Purity'), h('strong', (cur.bloch.reduce((a, b) => a + b.purity, 0) / cur.bloch.length).toFixed(3))),
              hist));
        } else if (S.mode === 'experiments') {
          const ex = PHYSICS_EXPERIMENTS.find((x) => x.id === S.physId) || PHYSICS_EXPERIMENTS[0];
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, ex.name, tag('analytic 3D', 'blue')),
              h('p', { class: 'small', style: 'line-height:1.5' }, ex.desc),
              h('div', { class: 'q3d-narr' }, S.physMetric || 'Interact with apparatus sliders on the left to observe live quantum behavior.')));
        } else {
          const nearest = SCALE_STOPS.reduce((a, b) => (Math.abs(b.exp - S.scaleExp) < Math.abs(a.exp - S.scaleExp) ? b : a));
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, nearest.name, tag(nearest.label, 'blue')),
              h('div', { class: 'q3d-kv' },
                h('span', 'Length Scale'), h('strong', `10^(${S.scaleExp.toFixed(1)}) m`),
                h('span', 'Cube Volume'), h('strong', `10^(${(S.scaleExp * 3).toFixed(1)}) m³`),
                h('span', 'Energy Scale'), h('strong', nearest.energy)),
              h('p', { class: 'small muted', style: 'margin-top:6px;margin-bottom:0' }, nearest.desc)));
        }
      } else {
        const ped = {
          explore: 'Try This: Raise Temperature T from 15 mK to 300 K in Mode 3 (3D Gate Bench) to watch Bloch arrows collapse toward the mixed center—or slide Bond Distance R in Mode 2 to watch electron overlap S(R) drop and flip H₂ into antibonding σ*!',
          why: 'Classical computers store isolated bits 0 or 1. Quantum mechanics encodes complex wave amplitudes whose constructive/destructive interference drives chemical bonding, atomic spectra, and quantum gate algorithms like Grover and QFT.',
          math: S.mode === 'atoms'
            ? 'ψ_{n,ℓ,m}(r,θ,φ) = R_{n,ℓ}(r) · Y_ℓ^m(θ,φ); probability density P = |ψ|²; Zeeman shift ΔE = μ_B m_ℓ B; thermal excitation P_exc ∝ exp(−ΔE / k_B T).'
            : S.mode === 'bonding'
              ? 'LCAO: ψ_± = N_± (ψ_A ± ψ_B); Morse Potential V(R) = D_e(1 − e^(−a(R−R_e)))² − D_e; Overlap S(R) = (1 + ρ + ρ²/3)e^(−ρ).'
              : 'State evolution |ψ(t)⟩ = U|ψ(0)⟩; reduced single-qubit Bloch vector r_k = Tr(ρ_q σ_k); Purity γ = Tr(ρ²) = (1 + |r|²)/2; Bose-Einstein thermal noise n_th = 1/(e^(hf/k_B T) − 1).',
          verify: 'Check your intuition: (1) Why does a maximally entangled Bell pair qubit have Bloch length |r| = 0? Because all information resides in joint two-qubit correlations, not either qubit alone! (2) Why do superconducting QPUs run at 15 mK? At 300 K, k_B T ≈ 26 meV overwhelms the 5 GHz (~20 µeV) qubit gap by >1,000×!',
        };
        panel.append(h('div', { class: 'q3d-sec' },
          h('div', { class: 'q3d-sec-h' }, `${S.rightTab.toUpperCase()} GUIDE`),
          h('p', { class: 'small', style: 'line-height:1.55;margin-bottom:0' }, ped[S.rightTab])));
      }

      // Pin Readings Comparison Log
      const pinBox = h('div', { class: 'q3d-sec' },
        h('div', { class: 'q3d-sec-h' }, 'Pinned Readings', btn('Pin Reading', { sm: true, onClick: pinCurrentReading })),
        S.pins.length
          ? h('div', { class: 'q3d-pin-list' }, ...S.pins.map((p) => h('div', { style: 'padding:3px 5px;border-radius:4px;background:var(--bg);border:1px solid var(--border)' }, p)))
          : h('div', { class: 'small muted' }, 'Click "Pin Reading" to compare values across temperatures, distances, or circuit steps.'));

      mount(rightDock, h('div', { class: 'q3d-pills' }, ...rTabs), panel, pinBox);
    }

    function renderBottomBar() {
      if (S.mode === 'atoms') {
        const sT = sliderRow('Temperature T', 0.015, 5000, 15, S.atomTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.atomTempK = v; rebuildAtomCloud(); renderRightDock(); });
        const sB = sliderRow('Magnetic Field B (Zeeman)', 0, 20, 0.5, S.bFieldT, (v) => `${v.toFixed(1)} T`, (v) => { S.bFieldT = v; renderRightDock(); });
        const sE = sliderRow('Electric Field E (Stark)', 0, 10, 0.5, S.eField, (v) => `${v.toFixed(1)} MV/m`, (v) => { S.eField = v; rebuildAtomCloud(); renderRightDock(); });
        sT.el.style.flex = '1 1 180px'; sB.el.style.flex = '1 1 150px'; sE.el.style.flex = '1 1 150px';
        mount(bottomBar,
          btn('15 mK', { sm: true, onClick: () => { S.atomTempK = 0.015; rebuildAtomCloud(); renderChrome(); } }),
          btn('300 K', { sm: true, onClick: () => { S.atomTempK = 300; rebuildAtomCloud(); renderChrome(); } }),
          btn('4,500 K Plasma', { sm: true, onClick: () => { S.atomTempK = 4500; rebuildAtomCloud(); renderChrome(); } }),
          sT.el, sB.el, sE.el);
      } else if (S.mode === 'gates') {
        const maxS = Math.max(0, S.sim.steps.length - 1);
        const sStep = sliderRow(`Step ${S.stepIdx} / ${maxS}`, 0, maxS, 1, S.stepIdx, (v) => `${v}/${maxS}`, (v) => {
          S.stepIdx = v; S.collapsedBits = null;
          S.shotsCounts = sampleShotsFromProbs(S.sim.steps[v].probs, S.sim.n, 1024, 42 + v);
          renderRightDock();
        });
        sStep.el.style.flex = '1 1 160px';
        const sTemp = sliderRow('QPU Temp T', 0.015, 300, 1, S.gateTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.gateTempK = v; recomputeCircuit(false); renderRightDock(); });
        const sNoise = sliderRow('Gate Noise p', 0, 0.15, 0.005, S.gateNoise, (v) => `${(v * 100).toFixed(1)}%`, (v) => { S.gateNoise = v; recomputeCircuit(false); renderRightDock(); });
        sTemp.el.style.flex = '1 1 130px'; sNoise.el.style.flex = '1 1 120px';

        mount(bottomBar,
          btn('◀', { sm: true, onClick: () => { S.stepIdx = Math.max(0, S.stepIdx - 1); S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); renderChrome(); } }),
          btn('▶', { sm: true, onClick: () => { S.stepIdx = Math.min(maxS, S.stepIdx + 1); S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); renderChrome(); } }),
          sStep.el,
          btn('Read Once', {
            sm: true, kind: 'primary',
            onClick: () => {
              const one = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1, Math.floor(Math.random() * 99999));
              S.collapsedBits = Object.keys(one)[0];
              toast(`Measured single collapse outcome: |${S.collapsedBits}⟩`, 'ok');
            },
          }),
          btn('15 mK', { sm: true, onClick: () => { S.gateTempK = 0.015; S.gateNoise = 0; recomputeCircuit(false); renderChrome(); } }),
          btn('300 K Noisy', { sm: true, onClick: () => { S.gateTempK = 300; S.gateNoise = 0.04; recomputeCircuit(false); renderChrome(); } }),
          sTemp.el, sNoise.el);
      } else {
        mount(bottomBar,
          h('span', { class: 'small muted' }, 'Controls: Drag to orbit 3D · Shift+Drag to pan · Scroll to zoom · Use right camera presets or Pin Reading to save snapshots.'),
          h('span', { class: 'small right mono muted' }, stage.hasWebGL ? 'Renderer: WebGL2 + 2D HUD (Offline)' : 'Renderer: Software 3D Canvas (Offline)'));
      }
    }

    function renderOverlay() {
      const badges = [];
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        badges.push(h('span', { class: 'q3d-badge' }, `VIEW ${(elObj.radiusPm / 50).toFixed(1)} × 10⁻¹⁰ m · ${elObj.Z} ${elObj.sym} ${orbitalName(S.n, S.l, S.m)} (n=${S.n}, ℓ=${S.l}, m=${S.m})`));
        badges.push(h('span', { class: 'q3d-badge' }, `T = ${S.atomTempK < 1 ? `${Math.round(S.atomTempK * 1000)} mK` : `${Math.round(S.atomTempK)} K`} · B = ${S.bFieldT} T`));
      } else if (S.mode === 'bonding') {
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        badges.push(h('span', { class: 'q3d-badge' }, `${bp.preset.name} · R = ${bp.R.toFixed(2)} Å · E = ${bp.energyEv} eV`));
      } else if (S.mode === 'gates') {
        badges.push(h('span', { class: 'q3d-badge' }, `${S.circuit.name} (${S.circuitSource}) · Step ${S.stepIdx}/${S.sim.ops.length}`));
      } else if (S.mode === 'experiments') {
        const ex = PHYSICS_EXPERIMENTS.find((x) => x.id === S.physId);
        badges.push(h('span', { class: 'q3d-badge' }, ex ? ex.name : 'Quantum Experiment 3D'));
      } else {
        badges.push(h('span', { class: 'q3d-badge' }, `SCALE 10^(${S.scaleExp.toFixed(1)}) m · Powers-of-10 Dive`));
      }
      mount(overlayTop, ...badges);
    }

    function renderChrome() {
      renderHead();
      renderCamDock();
      renderLeftDock();
      renderRightDock();
      renderBottomBar();
      renderOverlay();
    }

    // ── Main 60 FPS Render Loop ─────────────────────────────────────────────
    let rafId = 0, lastTs = performance.now(), animT = 0, disposed = false;

    function drawFrame(ts) {
      if (disposed) return;
      const dt = Math.max(0, Math.min(0.05, (ts - lastTs) / 1000));
      lastTs = ts;
      stage.camera.stepLerp(dt);
      if (S.playing) {
        animT += dt;
        // Gentle Larmor precession in Atoms mode proportional to B-field
        if (S.mode === 'atoms') stage.camera.yaw += dt * (0.18 + S.bFieldT * 0.08);
        else if (S.mode === 'scale') stage.camera.yaw += dt * 0.22;
      }

      if (S.mode === 'atoms') {
        rebuildAtomCloud();
        const elObj = getElement(S.z);
        const th = computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField);
        const { pal } = stage.beginFrame(68);
        stage.axes3D(3.1, pal);

        // Thermal vibration jitter of the nucleus
        const jx = S.playing ? Math.sin(animT * 24) * th.jitter * 0.14 : 0;
        const jy = S.playing ? Math.cos(animT * 19) * th.jitter * 0.14 : 0;
        const jz = S.playing ? Math.sin(animT * 29) * th.jitter * 0.14 : 0;

        if (S.renderStyle === 'bohr') {
          const shells = elObj.config.shells.slice(0, 4);
          shells.forEach((sh, idx) => {
            const rad = 0.8 + idx * 0.62;
            stage.ring3D([jx, jy, jz], rad, 'y', pal.primary, 1.4);
            for (let k = 0; k < Math.min(8, sh.count); k++) {
              const a = animT * (1.8 / (idx + 1)) + (k / Math.min(8, sh.count)) * Math.PI * 2;
              stage.sphere3D([jx + Math.cos(a) * rad, jy, jz + Math.sin(a) * rad], 0.09, pal.teal, { glow: true });
            }
          });
        }

        // Fibonacci-packed 3D Nucleus (protons + neutrons)
        if (nucleusCacheZ !== elObj.Z) {
          nucleusCache = nucleusParticles(elObj.Z, elObj.mass);
          nucleusCacheZ = elObj.Z;
        }
        for (const p of nucleusCache) {
          stage.sphere3D([p.pos[0] + jx, p.pos[1] + jy, p.pos[2] + jz], 0.085, p.isProton ? pal.danger : pal.primary);
        }

        // Magnetic Field B-lines if B > 0
        if (S.bFieldT > 0.2) {
          for (const ox of [-2.2, 2.2]) {
            stage.line3D([ox, -2.8, 0], [ox, 2.8, 0], pal.purple, 1.3, [5, 5]);
          }
          stage.label3D([2.2, 2.95, 0], `B = ${S.bFieldT} T (Zeeman)`, pal.purple, { size: 10.5, bold: true });
        }

        // Animated 3D Photon Wave Packet on spectral click!
        if (S.photonPulse) {
          const age = (performance.now() / 1000) - S.photonPulse.t0;
          if (age > 2.2) S.photonPulse = null;
          else {
            const px = -4.2 + age * 3.8;
            let prev = null;
            for (let dx = -0.8; dx <= 0.8; dx += 0.12) {
              const pt = [px + dx, 0.35 * Math.sin(dx * 10 - age * 14), 0];
              if (prev) stage.line3D(prev, pt, S.photonPulse.color, 3.0);
              prev = pt;
            }
            stage.label3D([px, 0.72, 0], `γ (${S.photonPulse.nm} nm)`, S.photonPulse.color, { bold: true, size: 11 });
          }
        }
      } else if (S.mode === 'bonding') {
        rebuildBondCloud();
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        const { pal } = stage.beginFrame(68);
        stage.floorGrid(-2.3, 6, 1.2, pal);
        const vib = S.playing ? Math.sin(animT * (6 + S.bondTempK / 250)) * bp.vibAmp * 0.28 : 0;
        const drift = bp.dissociated && S.playing ? Math.min(1.4, 0.35 + 0.25 * Math.sin(animT * 2)) : 0;
        const ctrs = bondCache ? bondCache.centers : [[-1, 0, 0], [1, 0, 0]];
        ctrs.forEach((c, idx) => {
          const sign = c[0] < 0 ? -1 : c[0] > 0 ? 1 : 0;
          const pos = [c[0] + sign * (vib + drift), c[1], c[2]];
          const sym = bp.preset.atoms[idx] || 'H';
          const col = sym === 'O' ? pal.danger : sym === 'C' ? pal.muted : sym === 'Na' ? pal.purple : sym === 'Cl' ? pal.success : pal.primary;
          stage.sphere3D(pos, sym === 'H' ? 0.22 : 0.32, col, { glow: true });
          stage.label3D([pos[0], pos[1] + 0.55, pos[2]], sym, pal.text, { bold: true, size: 12 });
        });
        if (ctrs.length === 2) {
          stage.line3D([ctrs[0][0] - vib - drift, 0, 0], [ctrs[1][0] + vib + drift, 0, 0], bp.dissociated ? pal.danger : pal.success, 2.0, [5, 4]);
          stage.label3D([0, -1.65, 0], `R = ${bp.R.toFixed(2)} Å · ${bp.dissociated ? 'Antibonding / Thermally Dissociated' : 'Bound Equilibrium'}`, bp.dissociated ? pal.danger : pal.success, { bold: true });
        }
        if (S.photonPulse) {
          const age = (performance.now() / 1000) - S.photonPulse.t0;
          if (age > 2.2) S.photonPulse = null;
          else {
            const px = -4.0 + age * 3.6;
            stage.sphere3D([px, 1.3 - age * 0.6, 0], 0.14, S.photonPulse.color, { glow: true });
            stage.label3D([px, 1.75 - age * 0.6, 0], 'hν Photon', S.photonPulse.color, { bold: true });
          }
        }
      } else if (S.mode === 'gates') {
        if (S.benchView === 'bench') drawOpticalBench3D(stage, S.sim, S.stepIdx, animT, S.collapsedBits);
        else if (S.benchView === 'qsphere') drawQSphere3D(stage, S.sim, S.stepIdx);
        else drawStateCity3D(stage, S.sim, S.stepIdx);
      } else if (S.mode === 'experiments') {
        const out = drawPhysicsExperiment3D(stage, S.physId, {
          detectorOn: S.physDetector, analyzerDeg: S.physAngle, phaseDeg: S.physPhase,
          barrierWidth: S.physBarW, barrierHeight: S.physBarH,
          detuning: S.physDetune, tempK: S.physTempK, eveOn: S.physEve,
        }, animT);
        if (out && out.metric !== S.physMetric) {
          S.physMetric = out.metric;
          const narr = rightDock.querySelector('.q3d-narr');
          if (narr) narr.textContent = S.physMetric;
        }
      } else {
        drawScaleExplorer3D(stage, S.scaleExp, animT);
      }

      rafId = requestAnimationFrame(drawFrame);
    }

    const onResize = () => stage.resize();
    const onTheme = () => {
      cloudCacheKey = ''; bondCacheKey = '';
      if (S.mode === 'atoms') rebuildAtomCloud();
      if (S.mode === 'bonding') rebuildBondCloud();
    };
    const onKey = (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if (e.key === ' ') { e.preventDefault(); S.playing = !S.playing; renderHead(); }
      else if (e.key.toLowerCase() === 'r') stage.camera.setPreset(0.62, 0.36, 8.5, [0, 0, 0]);
      else if (S.mode === 'atoms' && e.key === 'ArrowRight') { S.z = Math.min(118, S.z + 1); rebuildAtomCloud(); renderChrome(); }
      else if (S.mode === 'atoms' && e.key === 'ArrowLeft') { S.z = Math.max(1, S.z - 1); rebuildAtomCloud(); renderChrome(); }
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('sq-theme', onTheme);
    window.addEventListener('keydown', onKey);

    setMode(S.mode);
    rafId = requestAnimationFrame(drawFrame);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearInterval(S.autoStepTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('sq-theme', onTheme);
      window.removeEventListener('keydown', onKey);
      stage.dispose();
    };
  },
};
