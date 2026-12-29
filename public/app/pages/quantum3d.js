/**
 * public/app/pages/quantum3d.js — Physicist & Scientist-Grade 3D Quantum & Atomic Lab (#/quantum3d)
 *
 * Uses Sansqrit Visual's native light & dark design system tokens (app.css).
 * Powered by zero-dependency WebGL2 dual shaders + genuine numerical physics solvers:
 *   1. Atoms & Orbitals 3D: 118 elements, GPU orbital swirl + Fresnel glass + superposition beats,
 *      2D Cross-Section Slice (XY/XZ/YZ), Radial P(r), Grotrian + Zeeman Fan (E vs B), CSV Export.
 *   2. Bonding, ESP & Verlet MD: Real-time Velocity-Verlet + Langevin Thermostat Molecular Dynamics,
 *      2D Electrostatic Potential (ESP) contour slice, HOMO-LUMO gap, Force F(R), 3D Reactions, CSV Export.
 *   3. 3D Gate Bench (Decision Studio): Clickable/editable/removable 3D gates, Hardware Profiles
 *      (IBM Heron, Google Willow, Quantinuum H2, QuEra, 300 K), Exact Noisy Density Matrix
 *      (Fidelity, Trace Distance, Purity, Entanglement Entropy, Wootters Concurrence, Pauli Tomography,
 *      Engineering Verdict), Parameter Sweeps (Temp/Noise), Live OpenQASM 2.0, Dual Re/Im State City,
 *      3D Q-Sphere, 3D Wigner, & two-way Circuit Composer sync.
 *   4. Quantum Experiments & Calibration 3D: RK4 Lindblad 9-Spin Hahn Echo / Ramsey / Rabi-DRAG / T1,
 *      128-pt Radix-2 FFT Split-Step Schrödinger Solver (TDSE) with Position Collapse, 3D Wigner W(x,p)
 *      with crimson negative valleys, Double-Slit, Stern-Gerlach, Mach-Zehnder, CHSH Bell, & BB84 QKD.
 *   5. Powers-of-10 -> Planck Scale Dive 3D (10^-35 m Planck Foam -> Quarks -> Nucleus -> Cryostat).
 */

import { h, btn, tag, modal, toast, download, css, mount } from '../ui.js';
import { buildSampleH2Cube, parseGaussianCube, cubeToPointCloud } from '/core/cube_parser.js';
import { createStudyStudio } from '../q3d/study_studio.js';
import { createResearchStudio } from '../q3d/research_studio.js';
import { createCampaignStudio } from '../q3d/campaign_studio.js';
import { Stage3D, buildSphericalHarmonicMesh, buildWignerMesh } from '../q3d/webgl_engine.js';
import {
  ELEMENTS, getElement, orbitalName, realSphericalHarmonic, computeThermalEnvironment,
  sampleOrbitalCloud, nucleusParticles, SUPERPOSITION_PRESETS, packMorphClouds,
  grotrianLevels, BOND_PRESETS, evalBondPhysics, sampleBondCloud, CHEMICAL_REACTIONS,
  wavelengthToColor,
} from '../q3d/atomic_physics.js';
import {
  CIRCUIT_EXPERIMENTS, evaluateCircuitSteps, sampleShotsFromProbs,
  drawOpticalBench3D, drawQSphere3D, drawStateCity3D,
} from '../q3d/gate_bench.js';
import {
  PHYSICS_EXPERIMENTS, SCALE_STOPS, drawPhysicsExperiment3D, drawScaleExplorer3D,
  drawCalibration3D, drawTDSE3D, drawWigner3D,
} from '../q3d/experiments_3d.js';
import {
  HARDWARE_PROFILES, getHardwareProfile, solveLindbladCalibration,
  TDSE_POTENTIALS, TDSE_PRESETS, TDSE1DSolver, WIGNER_STATES, evalWignerGrid,
  computeDecisionMetrics, runParameterSweep, VerletMDSimulator, circuitToOpenQasm2,
} from '../q3d/scientist_solvers.js';
import {
  renderWavefunctionSliceCanvas, buildRadialDistributionSvg, buildZeemanFanSvg,
  renderEspSliceCanvas, buildSweepPlotSvg, buildCalibrationPlotSvg,
  renderCalibrationOscilloscopeCanvas, renderTDSEOscilloscopeCanvas, renderTDSEMomentumCanvas,
} from '../q3d/scientific_plots.js';

css('quantum3d', `
.q3d-root{container-type:inline-size;container-name:q3d-page;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--bg);color:var(--text)}
.q3d-head{display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--border);background:var(--bg2);flex-wrap:wrap}
.q3d-tabs{display:flex;gap:4px;flex-wrap:wrap}
.q3d-tab{height:30px;padding:0 11px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:600 12px var(--font);cursor:pointer}
.q3d-tab:hover{border-color:var(--primary)}
.q3d-tab.active{color:var(--primary);background:var(--primary-tint);border-color:var(--primary)}
.q3d-body{flex:1;min-height:0;display:grid;grid-template-columns:272px minmax(0,1fr) 308px;overflow:hidden}
.q3d-body[hidden]{display:none}
.q3d-body.left-collapsed{grid-template-columns:0 minmax(0,1fr) 308px}
.q3d-body.right-collapsed{grid-template-columns:272px minmax(0,1fr) 0}
.q3d-body.left-collapsed.right-collapsed{grid-template-columns:0 minmax(0,1fr) 0}
.q3d-dock{overflow-x:hidden;overflow-y:auto;padding:12px;background:var(--bg);border-right:1px solid var(--border);display:flex;flex-direction:column;gap:10px;min-width:0;width:100%;max-width:100%}
.q3d-dock>*{min-width:0;max-width:100%}
.q3d-dock.right{border-right:none;border-left:1px solid var(--border)}
.q3d-stage-col{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--chrome)}
.q3d-canvas-wrap{position:relative;flex:1;min-height:280px;overflow:hidden}
.q3d-overlay-top{position:absolute;top:10px;left:12px;right:12px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;pointer-events:none;z-index:4}
.q3d-badge{pointer-events:auto;padding:4px 10px;border-radius:999px;font:600 11.5px var(--mono);background:color-mix(in srgb,var(--bg) 86%,transparent);border:1px solid var(--border2);color:var(--text);backdrop-filter:blur(6px)}
.q3d-cam-dock{position:absolute;right:12px;top:48px;display:flex;flex-direction:column;gap:4px;z-index:4}
.q3d-cam-btn{padding:4px 8px;border-radius:var(--r1);border:1px solid var(--border2);background:color-mix(in srgb,var(--bg) 88%,transparent);color:var(--text);font:600 11px var(--font);cursor:pointer;backdrop-filter:blur(6px)}
.q3d-cam-btn:hover,.q3d-cam-btn.active{border-color:var(--primary);color:var(--primary)}
.q3d-bottom-bar{padding:8px 12px;border-top:1px solid var(--border);background:var(--bg2);display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.q3d-sec{border:1px solid var(--border);border-radius:var(--r2);padding:9px 10px;background:var(--bg2);min-width:0;max-width:100%;overflow:hidden}
.q3d-sec-h{font:700 11px var(--font);text-transform:uppercase;letter-spacing:.05em;color:var(--text2);margin-bottom:6px;display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.q3d-pills{display:flex;gap:4px;flex-wrap:wrap}
.q3d-pill{padding:3px 8px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:600 11.5px var(--font);cursor:pointer}
.q3d-pill:hover{border-color:var(--primary)}
.q3d-pill.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-slider{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--text2)}
.q3d-slider-top{display:flex;justify-content:space-between;align-items:center}
.q3d-slider-top strong{color:var(--text);font-family:var(--mono);font-size:11.5px}
.q3d-slider input[type=range]{width:100%;accent-color:var(--primary);cursor:pointer}
.q3d-el-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;max-height:122px;overflow:auto;padding-right:2px}
.q3d-el-tile{padding:4px 2px;border-radius:var(--r1);border:1px solid var(--border);background:var(--bg);color:var(--text);cursor:pointer;text-align:center;line-height:1.15}
.q3d-el-tile:hover{border-color:var(--primary)}
.q3d-el-tile.active{background:var(--primary-tint2);border-color:var(--primary);color:var(--primary);font-weight:700}
.q3d-ptable{display:grid;grid-template-columns:repeat(18,minmax(34px,1fr));gap:3px;overflow:auto;padding:4px 0}
.q3d-pt-cell{padding:4px 2px;border-radius:4px;border:1px solid var(--border);text-align:center;cursor:pointer;line-height:1.1;background:var(--bg);color:var(--text)}
.q3d-pt-cell:hover{border-color:var(--primary);transform:scale(1.06)}
.q3d-spin-row{display:flex;align-items:center;gap:4px;margin:3px 0;flex-wrap:wrap}
.q3d-spin-box{min-width:24px;height:22px;border:1px solid var(--border2);border-radius:3px;display:inline-flex;align-items:center;justify-content:center;font:700 11px var(--mono);background:var(--bg);cursor:pointer;color:var(--text)}
.q3d-spin-box:hover,.q3d-spin-box.active{border-color:var(--primary);background:var(--primary-tint2);color:var(--primary)}
.q3d-spec-bar{position:relative;height:26px;border-radius:var(--r1);background:linear-gradient(90deg,#2e1065 0%,#3b0764 12%,#2563eb 24%,#06b6d4 38%,#22c55e 52%,#eab308 66%,#f97316 78%,#dc2626 90%,#450a0a 100%);border:1px solid var(--border2);overflow:hidden}
.q3d-spec-line{position:absolute;top:0;bottom:0;width:3px;cursor:pointer;background:#fff;box-shadow:0 0 6px #fff;border:0;padding:0}
.q3d-kv{display:grid;grid-template-columns:1fr auto;gap:3px 8px;font-size:11.6px}
.q3d-kv span{color:var(--text2)}
.q3d-kv strong{font-family:var(--mono);color:var(--text)}
.q3d-gate-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.q3d-gate-btn{height:28px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:700 11.5px var(--mono);cursor:pointer}
.q3d-gate-btn:hover{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-ribbon{display:flex;flex-wrap:wrap;gap:3px;max-height:84px;overflow-y:auto;padding:4px 0;max-width:100%}
.q3d-step-chip{padding:2px 6px;border-radius:4px;border:1px solid var(--border);font:600 11px var(--mono);background:var(--bg);color:var(--text2);cursor:pointer;white-space:nowrap;flex:none}
.q3d-step-chip.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-hist{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.q3d-hist-row{display:grid;grid-template-columns:46px 1fr 44px;gap:6px;align-items:center;font:11px var(--mono)}
.q3d-hist-track{height:10px;border-radius:4px;background:var(--bg3);overflow:hidden}
.q3d-hist-fill{height:100%;background:var(--primary);border-radius:4px}
.q3d-narr{padding:8px 10px;border-radius:var(--r1);border-left:3px solid var(--primary);background:var(--primary-tint);font-size:12px;line-height:1.45;color:var(--text);overflow-wrap:anywhere}
.q3d-verdict{padding:7px 9px;border-radius:var(--r1);font:600 11.5px var(--font);margin-bottom:6px;border:1px solid var(--border)}
.q3d-verdict.green{background:var(--success-bg);color:var(--success);border-color:var(--success)}
.q3d-verdict.orange{background:var(--warning-bg);color:var(--warning);border-color:var(--warning)}
.q3d-verdict.red{background:var(--danger-bg);color:var(--danger);border-color:var(--danger)}
.q3d-pin-list{display:flex;flex-direction:column;gap:4px;max-height:110px;overflow:auto;font:11px var(--mono)}
.q3d-grot-rung{display:flex;align-items:center;justify-content:space-between;padding:2px 6px;border-radius:4px;font:11px var(--mono);cursor:pointer;border:1px solid transparent}
.q3d-grot-rung:hover,.q3d-grot-rung.active{background:var(--primary-tint2);border-color:var(--primary)}
.q3d-slice-cv{width:100%;height:116px;border-radius:6px;border:1px solid var(--border);display:block}
.q3d-qasm-pre{margin:0;padding:8px;border-radius:6px;background:var(--bg);border:1px solid var(--border);font:11px var(--mono);overflow:auto;max-height:180px;white-space:pre}
@media(max-width:1120px){.q3d-body{grid-template-columns:236px minmax(0,1fr) 264px}}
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

function ptCoords(Z) {
  if (Z === 1) return [1, 1]; if (Z === 2) return [1, 18];
  if (Z <= 4) return [2, Z - 2]; if (Z <= 10) return [2, Z + 8];
  if (Z <= 12) return [3, Z - 10]; if (Z <= 18) return [3, Z];
  if (Z <= 36) return [4, Z - 18];
  if (Z <= 54) return [5, Z - 36];
  if (Z <= 56) return [6, Z - 54]; if (Z >= 57 && Z <= 71) return [8, Z - 53]; if (Z <= 86) return [6, Z - 68];
  if (Z <= 88) return [7, Z - 86]; if (Z >= 89 && Z <= 103) return [9, Z - 85];
  return [7, Z - 100];
}

export default {
  async mount(el, ctx, params = {}) {
    const svMod = await ctx.core('statevector');

    const S = {
      mode: params.mode || (params.from ? 'gates' : 'research'),
      backdrop: 'auto',
      playing: !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      leftOpen: true,
      rightOpen: true,
      rightTab: 'props', // 'props' | 'analysis' | 'qasm' | 'math'
      pins: [],
      // Mode 1: Atoms & Orbitals
      z: 11, n: 3, l: 2, m: 0,
      elQuery: '',
      renderStyle: 'hybrid',
      superId: 'none',
      customCube: null,
      slicePlane: 'xz',
      cutaway: false,
      particleCount: 15000,
      pointSize: 1.0,
      atomTempK: 300,
      bFieldT: 2.0,
      eField: 0,
      photonPulse: null,
      // Mode 2: Bonding, ESP & Verlet MD
      bondId: 'h2_sigma',
      bondR: 0.74,
      bondTempK: 300,
      mdRunning: false,
      mdInfo: { forceEvA: 0, kSpring: 34.0, homoLumo: 6.4, timeFs: 0 },
      reactionPlaying: false,
      reactionId: 'h2_form',
      reactionProg: 1.0,
      // Mode 3: 3D Gate Bench (Decision Studio)
      benchView: 'bench', // 'bench' | 'qsphere' | 'city' | 'wigner'
      hwId: 'ibm_heron',
      expId: 'grover2',
      circuit: null,
      circuitSource: 'Experiment Preset',
      zones: CIRCUIT_EXPERIMENTS[0].zones,
      sim: null,
      metrics: null,
      sweepKind: 'temp',
      sweepRows: [],
      stepIdx: 0,
      stepFloat: 0,
      benchPlaying: false,
      benchSpeed: 1.0,
      followReg: false,
      gateTempK: 0.015,
      gateNoise: 0.003,
      targetQ: 0,
      ctrlQ: 1,
      gateAngleDeg: 90,
      selectedOpIdx: -1,
      hoveredOpIdx: -1,
      collapsedBits: null,
      shotsCounts: null,
      // Mode 4: Real Numerical Quantum Experiments & Hardware Calibration
      physId: 'hahn_echo',
      calSeq: 'hahn_echo', // 'hahn_echo' | 'ramsey' | 'rabi' | 't1_decay'
      calPulse: 'drag', // 'drag' | 'gaussian' | 'square'
      calT1: 80, calT2: 50, calDetune: 0.25, calDisorder: 0.32,
      calData: null, calFrameIdx: 0, calPlaying: true,
      tdsePot: 'single_barrier', tdseV0: 4.8, tdseW: 0.7, tdseK0: 3.1,
      tdseView: 'solid', // 'solid' | 'spacetime'
      tdseSpeed: 1.0, tdsePlaying: true,
      wigState: 'cat', wigAlpha: 1.9, wigLoss: 0.0, wigData: null,
      physDetector: false, physAngle: 60, physPhase: 0, physTempK: 0.015, physEve: false,
      physMetric: '',
      // Mode 5: Scale Explorer (-35 to 0)
      scaleExp: -10,
      scaleDivePlaying: false,
    };

    // Live in-place oscilloscope & telemetry handles (avoids DOM flicker on every frame!)
    const liveHud = { calCv: null, calTauEl: null, calCohEl: null, calSigEl: null, calSlider: null, tdsePosCv: null, tdseMomCv: null, tdseVals: null };

    const mdSim = new VerletMDSimulator(BOND_PRESETS[0]);
    const tdseSolver = new TDSE1DSolver(128);

    const incoming = ctx.store.get('handoff', null);
    if (params.from && incoming && incoming.circuit) {
      S.mode = 'gates';
      S.circuit = {
        name: incoming.circuit.name || `From ${params.from}`,
        qubits: Math.max(1, Math.min(6, incoming.circuit.qubits || 3)),
        clbits: incoming.circuit.clbits || incoming.circuit.qubits || 3,
        ops: (incoming.circuit.ops || []).map((o) => ({ ...o })),
      };
      S.zones = [];
      S.circuitSource = `Linked from ${params.from}`;
    } else {
      const defExp = CIRCUIT_EXPERIMENTS[0];
      S.circuit = { name: defExp.name, qubits: defExp.qubits, clbits: defExp.qubits, ops: defExp.ops.map((o) => ({ ...o })) };
      S.zones = defExp.zones;
    }

    function activeHwProfile() {
      const base = getHardwareProfile(S.hwId);
      return { ...base, tempK: S.gateTempK, p2q: S.gateNoise, p1q: S.gateNoise * 0.1 };
    }

    function recomputeCircuit(jumpToEnd = false) {
      try {
        S.sim = evaluateCircuitSteps(svMod, S.circuit, S.gateTempK, S.gateNoise);
        const maxS = S.sim.steps.length - 1;
        S.stepIdx = jumpToEnd ? maxS : Math.min(S.stepIdx, maxS);
        if (jumpToEnd) S.stepFloat = Math.max(0, maxS - 1);
        else S.stepFloat = Math.min(S.stepFloat, maxS);
        S.collapsedBits = null;
        const cur = S.sim.steps[S.stepIdx];
        S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
        S.metrics = computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
        S.sweepRows = runParameterSweep(svMod, S.circuit, activeHwProfile(), S.sweepKind);
      } catch (e) {
        toast(`Circuit evaluation note: ${e.message}`, 'err');
      }
    }
    function rebuildCalibration() {
      S.calData = solveLindbladCalibration(S.calSeq, {
        t1Us: S.calT1, t2Us: S.calT2, tempK: S.physTempK,
        detuningMhz: S.calDetune, pulseShape: S.calPulse, disorderMhz: S.calDisorder,
      });
    }

    // ── DOM Shell (100% Native Sansqrit Theme) ──────────────────────────────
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
    const researchHost = h('div', { class: 'q3d-research', hidden: true });
    const studiesHost = h('div', { class: 'q3d-studies', hidden: true });
    const campaignHost = h('div', { class: 'q3d-camp', hidden: true });
    const root = h('div', { class: 'q3d-root' }, headBar, researchHost, studiesHost, campaignHost, bodyGrid);
    el.appendChild(root);

    const stage = new Stage3D(canvasWrap);
    let research, studies, campaigns;
    let cloudCacheKey = '', bondCache = null, bondCacheKey = '', bondMorphReady = false;
    let nucleusCache = null, nucleusCacheZ = -1, wignerCacheKey = '';

    function rebuildWignerMesh() {
      const loss = S.mode === 'gates' ? Math.max(0, 1 - (S.metrics?.cohVis ?? 1)) : S.wigLoss;
      const key = `${S.wigState}|${S.wigAlpha.toFixed(2)}|${loss.toFixed(2)}|${stage.isDarkTheme()}`;
      if (key === wignerCacheKey && S.wigData) return;
      wignerCacheKey = key;
      S.wigData = evalWignerGrid(S.wigState, { alpha: S.wigAlpha, loss, size: 34 });
      const mesh = buildWignerMesh(S.wigData, stage.isDarkTheme());
      stage.setMesh(mesh.data, mesh.count);
    }

    function rebuildAtomCloud() {
      const key = `${S.z}|${S.n}|${S.l}|${S.m}|${S.renderStyle}|${S.superId}|${S.customCube ? S.customCube.name : ''}|${S.cutaway}|${S.particleCount}|${S.pointSize}|${Math.round(S.atomTempK / 50)}|${S.eField}|${stage.isDarkTheme()}`;
      if (key === cloudCacheKey) return;
      cloudCacheKey = key;
      stage.clearMesh(); stage.clearParticles();
      if (S.customCube) {
        const pc = cubeToPointCloud(S.customCube.cube, { isoFraction: 0.14, maxPoints: Math.min(12000, S.particleCount), stageScale: 2.3 });
        const packed = new Float32Array(pc.count * 8);
        for (let i = 0; i < pc.count; i++) {
          const pos = pc.signs[i] >= 0;
          packed[8 * i] = pc.positions[3 * i];
          packed[8 * i + 1] = pc.positions[3 * i + 1];
          packed[8 * i + 2] = pc.positions[3 * i + 2];
          packed[8 * i + 3] = pos ? 0.18 : 0.95;
          packed[8 * i + 4] = pos ? 0.65 : 0.35;
          packed[8 * i + 5] = pos ? 1.00 : 0.25;
          packed[8 * i + 6] = 0.25 + 0.65 * pc.weights[i];
          packed[8 * i + 7] = 5.5 * S.pointSize;
        }
        stage.setParticles(packed, pc.count, 8);
        return;
      }
      if (S.renderStyle === 'bohr') return;
      if ((S.renderStyle === 'glass' || S.renderStyle === 'hybrid') && S.superId === 'none') {
        const mesh = buildSphericalHarmonicMesh((th, ph) => realSphericalHarmonic(S.l, S.m, th, ph), 2.55, stage.isDarkTheme(), S.cutaway);
        stage.setMesh(mesh.data, mesh.count);
      }
      if (S.renderStyle === 'glass' && S.superId === 'none') return;
      const sp = SUPERPOSITION_PRESETS.find((x) => x.id === S.superId);
      if (sp && sp.a && sp.b) {
        const cA = sampleOrbitalCloud({ n: sp.a[0], l: sp.a[1], m: sp.a[2], count: S.particleCount, style: 'phase', cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK, eField: S.eField, dark: stage.isDarkTheme(), seed: 42 });
        const cB = sampleOrbitalCloud({ n: sp.b[0], l: sp.b[1], m: sp.b[2], count: S.particleCount, style: 'phase', cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK, eField: S.eField, dark: stage.isDarkTheme(), seed: 108 });
        const morph = packMorphClouds(cA, cB);
        stage.setParticles(morph.packed, morph.count, 12);
      } else {
        const cloud = sampleOrbitalCloud({ n: S.n, l: S.l, m: S.m, count: S.particleCount, style: S.renderStyle === 'hybrid' ? 'phase' : S.renderStyle, cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK, eField: S.eField, dark: stage.isDarkTheme() });
        stage.setParticles(cloud.packed, cloud.count, 8);
      }
    }

    function rebuildBondCloud() {
      const key = `${S.bondId}|${S.bondR.toFixed(2)}|${Math.round(S.bondTempK / 100)}|${S.reactionPlaying}|${stage.isDarkTheme()}`;
      if (key === bondCacheKey && bondCache) return;
      bondCacheKey = key;
      stage.clearMesh();
      if (S.reactionPlaying) {
        const rx = CHEMICAL_REACTIONS.find((x) => x.id === S.reactionId) || CHEMICAL_REACTIONS[0];
        const cSep = sampleBondCloud(rx.bondId, rx.rStart, 11000, stage.isDarkTheme(), S.bondTempK);
        const cEq = sampleBondCloud(rx.bondId, rx.rEnd, 11000, stage.isDarkTheme(), S.bondTempK);
        const m = packMorphClouds(cSep, cEq);
        stage.setParticles(m.packed, m.count, 12);
        bondCache = cEq; bondMorphReady = true;
      } else {
        bondCache = sampleBondCloud(S.bondId, S.bondR, 12000, stage.isDarkTheme(), S.bondTempK);
        stage.setParticles(bondCache.packed, bondCache.count, 8);
        bondMorphReady = false;
      }
    }

    function openPeriodicTableModal() {
      let heatmap = 'category';
      const wrap = h('div');
      const renderPT = () => {
        const pills = [['category', 'Standard'], ['en', 'Electronegativity'], ['radiusPm', 'Atomic Radius'], ['ieEv', 'Ionization Energy']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${heatmap === id ? ' active' : ''}`, onclick: () => { heatmap = id; renderPT(); },
        }, lbl));
        const grid = h('div', { class: 'q3d-ptable' });
        for (const e of ELEMENTS) {
          const [row, col] = ptCoords(e.Z);
          let bg = '';
          if (heatmap === 'en') bg = e.en ? `hsla(${Math.round(220 - e.en * 48)},78%,46%,0.28)` : 'transparent';
          else if (heatmap === 'radiusPm') bg = `hsla(${Math.round(210 - (e.radiusPm / 350) * 180)},75%,48%,0.28)`;
          else if (heatmap === 'ieEv') bg = `hsla(${Math.round(260 - (e.ieEv / 25) * 200)},75%,48%,0.28)`;
          else bg = e.Z === S.z ? 'var(--primary-tint2)' : '';
          grid.appendChild(h('button', {
            type: 'button', class: 'q3d-pt-cell',
            style: `grid-row:${row};grid-column:${col};${bg ? `background:${bg};` : ''}${e.Z === S.z ? 'border-color:var(--primary);font-weight:700' : ''}`,
            title: `${e.Z} ${e.name} (${e.config.text})`,
            onclick: () => { S.z = e.Z; S.n = Math.min(5, e.config.valenceN); S.l = Math.min(S.n - 1, e.config.valenceL); S.m = 0; S.superId = 'none'; document.querySelector('.modal-ov')?.remove(); rebuildAtomCloud(); renderChrome(); },
          }, h('div', { style: 'font-size:8.5px;opacity:.7' }, String(e.Z)), h('div', { style: 'font-size:11.5px;font-weight:700' }, e.sym)));
        }
        mount(wrap, h('div', { class: 'q3d-pills', style: 'margin-bottom:8px' }, ...pills), grid);
      };
      renderPT();
      modal({ title: 'Interactive Periodic Table — All 118 Elements', wide: true, body: wrap, actions: [{ label: 'Close' }] });
    }

    const MODES = [
      ['research', 'Research Studio'],
      ['studies', 'Advanced Studies'],
      ['campaigns', 'Campaigns & Sweeps'],
      ['atoms', 'Atoms & Orbitals'],
      ['bonding', 'Bonding & MD'],
      ['gates', 'Gate Bench'],
      ['experiments', 'Calibration & TDSE'],
      ['scale', 'Scale Explorer'],
    ];

    function setMode(mode) {
      const m = MODES.some(([id]) => id === mode) ? mode : 'research';
      S.mode = m; S.benchPlaying = false; S.reactionPlaying = false; S.scaleDivePlaying = false; S.mdRunning = false;
      researchHost.hidden = m !== 'research';
      studiesHost.hidden = m !== 'studies';
      campaignHost.hidden = m !== 'campaigns';
      bodyGrid.hidden = m === 'research' || m === 'studies' || m === 'campaigns';
      if (m === 'research') {
        research ??= createResearchStudio(researchHost, ctx, () => S.circuit);
        research.show();
        renderHead();
        return;
      }
      research?.hide();
      if (m === 'studies') {
        studies ??= createStudyStudio(studiesHost, ctx, () => S.circuit);
        studies.show();
        renderHead();
        return;
      }
      if (m === 'campaigns') {
        campaigns ??= createCampaignStudio(campaignHost, ctx);
        campaigns.show();
        renderHead();
        return;
      }
      stage.resize();
      stage.clearParticles(); stage.clearMesh(); wignerCacheKey = '';
      if (m === 'atoms') { stage.camera.setPreset(0.65, 0.32, 7.4); cloudCacheKey = ''; rebuildAtomCloud(); }
      else if (m === 'bonding') { stage.camera.setPreset(0.42, 0.28, 7.2); bondCacheKey = ''; rebuildBondCloud(); }
      else if (m === 'gates') {
        if (!S.sim) recomputeCircuit(true);
        stage.camera.setPreset(0.52, 0.44, 9.4);
      }
      else if (m === 'experiments') {
        if (!S.calData) rebuildCalibration();
        stage.camera.setPreset(0.55, 0.42, 8.8);
        if (S.physId === 'wigner_3d') rebuildWignerMesh();
      }
      else if (m === 'scale') { stage.camera.setPreset(0.68, 0.42, 7.2); }
      renderChrome();
    }

    function importFromComposer() {
      const draft = ctx.store.get('composer.draft', null) || ctx.store.get('handoff', null)?.circuit;
      if (!draft || !draft.ops) { toast('No saved Circuit Composer draft found yet — build a circuit in Composer first!', 'warn'); return; }
      S.circuit = { name: draft.name || 'Composer Circuit', qubits: Math.max(1, Math.min(6, draft.qubits || 3)), clbits: draft.clbits || draft.qubits || 3, ops: (draft.ops || []).map((o) => ({ ...o })) };
      S.zones = []; S.selectedOpIdx = -1; S.circuitSource = 'Imported from Circuit Composer'; S.mode = 'gates';
      recomputeCircuit(true); renderChrome();
      toast(`Imported "${S.circuit.name}" (${S.circuit.qubits}q, ${S.circuit.ops.length} ops) into 3D Gate Bench!`, 'ok');
    }

    function sendToComposer() {
      ctx.store.set('handoff', { circuit: { name: S.circuit.name, qubits: S.circuit.qubits, clbits: S.circuit.qubits, ops: S.circuit.ops }, params: {}, from: 'quantum3d', at: Date.now() });
      ctx.nav('composer', { from: 'quantum3d' });
    }

    function buildGateOp(gateId, tqOverride = null) {
      const n = S.circuit.qubits;
      const tq = Math.min(n - 1, Math.max(0, tqOverride !== null ? tqOverride : S.targetQ));
      const angRad = (S.gateAngleDeg * Math.PI) / 180;
      if (gateId === 'cx' || gateId === 'cz' || gateId === 'swap' || gateId === 'cp') {
        const cq = S.ctrlQ === tq ? (tq + 1) % n : Math.min(n - 1, S.ctrlQ);
        if (n < 2) { toast('Need at least 2 qubits for a 2-qubit gate.', 'warn'); return null; }
        return { gate: gateId, qubits: [cq, tq], ...(gateId === 'cp' ? { params: [angRad] } : {}) };
      }
      if (gateId === 'ccx') {
        if (n < 3) { toast('Need at least 3 qubits for Toffoli (CCX).', 'warn'); return null; }
        const others = [0, 1, 2].filter((x) => x !== tq);
        return { gate: 'ccx', qubits: [others[0], others[1], tq] };
      }
      if (gateId === 'rx' || gateId === 'ry' || gateId === 'rz') return { gate: gateId, qubits: [tq], params: [angRad] };
      return { gate: gateId, qubits: [tq] };
    }

    function appendGate3D(gateId, tqOverride = null) {
      const op = buildGateOp(gateId, tqOverride);
      if (!op) return;
      let insertAt = S.circuit.ops.length;
      if (S.selectedOpIdx >= 0 && S.selectedOpIdx < S.circuit.ops.length) { insertAt = S.selectedOpIdx + 1; S.circuit.ops.splice(insertAt, 0, op); }
      else S.circuit.ops.push(op);
      S.zones = []; S.circuitSource = 'Custom 3D Circuit'; S.benchPlaying = false; S.selectedOpIdx = insertAt;
      recomputeCircuit(false);
      S.stepIdx = insertAt + 1; S.stepFloat = Math.max(0, insertAt);
      const cur = S.sim.steps[S.stepIdx];
      S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
      S.metrics = computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
      renderChrome();
    }

    function deleteGateAt(idx) {
      if (idx < 0 || idx >= S.circuit.ops.length) return;
      const removed = S.circuit.ops.splice(idx, 1)[0];
      S.zones = []; S.circuitSource = 'Custom 3D Circuit'; S.benchPlaying = false;
      if (S.selectedOpIdx === idx) S.selectedOpIdx = -1;
      else if (S.selectedOpIdx > idx) S.selectedOpIdx -= 1;
      recomputeCircuit(false);
      S.stepIdx = Math.min(S.stepIdx, S.sim.steps.length - 1);
      const cur = S.sim.steps[S.stepIdx];
      S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
      S.metrics = computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
      renderChrome();
      toast(`Removed #${idx + 1} ${removed.gate.toUpperCase()} gate from 3D bench.`, 'ok');
    }

    function moveGateAt(idx, delta) {
      const target = idx + delta;
      if (idx < 0 || target < 0 || idx >= S.circuit.ops.length || target >= S.circuit.ops.length) return;
      const [op] = S.circuit.ops.splice(idx, 1);
      S.circuit.ops.splice(target, 0, op);
      S.zones = []; S.selectedOpIdx = target; S.stepIdx = target + 1;
      recomputeCircuit(false); renderChrome();
    }

    function updateSelectedGate(mutator) {
      if (S.selectedOpIdx < 0 || S.selectedOpIdx >= S.circuit.ops.length) return;
      mutator(S.circuit.ops[S.selectedOpIdx]);
      S.zones = []; S.circuitSource = 'Custom 3D Circuit';
      recomputeCircuit(false);
      S.stepIdx = Math.min(S.selectedOpIdx + 1, S.sim.steps.length - 1);
      const cur = S.sim.steps[S.stepIdx];
      S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
      S.metrics = computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
      renderChrome();
    }

    function exportScientificData() {
      if (S.mode === 'gates') {
        const csv = 'param,fidelity,concurrence,purity\n' + (S.sweepRows || []).map((r) => `${r.x},${r.fidelity},${r.concurrence},${r.purity}`).join('\n');
        download(`sansqrit_3d_${S.sweepKind}_sweep.csv`, csv, 'text/csv');
        toast('Exported quantitative sweep CSV!', 'ok');
      } else if (S.mode === 'bonding') {
        const rows = ['R_angstrom,energy_eV,overlap_S'];
        for (let r = 0.4; r <= 3.4; r += 0.1) {
          const bp = evalBondPhysics(S.bondId, r, S.bondTempK);
          rows.push(`${r.toFixed(2)},${bp.energyEv},${bp.overlap}`);
        }
        download(`sansqrit_pes_${S.bondId}.csv`, rows.join('\n'), 'text/csv');
        toast('Exported Morse Potential Energy Surface CSV!', 'ok');
      } else if (S.mode === 'experiments' && S.physId === 'hahn_echo' && S.calData) {
        const rows = ['tau_us,signal,coherence,env_T2,pulse_I,pulse_Q'];
        S.calData.curve.forEach((c, i) => {
          const p = S.calData.pulses?.[i] || { I: 0, Q: 0 };
          rows.push(`${c.t},${c.signal},${c.coherence},${c.envT2 ?? 1},${p.I},${p.Q}`);
        });
        download(`sansqrit_calibration_${S.calSeq}.csv`, rows.join('\n'), 'text/csv');
        toast(`Exported ${S.calSeq} calibration trace CSV!`, 'ok');
      } else if (S.mode === 'experiments' && S.physId === 'tdse_solver') {
        const rows = ['x,V_x,prob_density,re_psi,im_psi'];
        for (let i = 0; i < tdseSolver.N; i++) {
          const p = tdseSolver.re[i] * tdseSolver.re[i] + tdseSolver.im[i] * tdseSolver.im[i];
          rows.push(`${tdseSolver.x[i].toFixed(3)},${tdseSolver.V[i].toFixed(3)},${p.toFixed(5)},${tdseSolver.re[i].toFixed(5)},${tdseSolver.im[i].toFixed(5)}`);
        }
        download(`sansqrit_tdse_${S.tdsePot}.csv`, rows.join('\n'), 'text/csv');
        toast(`Exported TDSE ${S.tdsePot} wavefunction CSV!`, 'ok');
      } else {
        const elObj = getElement(S.z);
        download(`sansqrit_atom_${elObj.sym}.json`, JSON.stringify({ element: elObj, orbital: orbitalName(S.n, S.l, S.m), tempK: S.atomTempK, bFieldT: S.bFieldT, thermal: computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField) }, null, 2), 'application/json');
        toast(`Exported ${elObj.sym} atomic physics JSON!`, 'ok');
      }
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
        line = `${S.hwId} Step ${S.stepIdx} | F=${S.metrics.fidelity} C=${S.metrics.concurrence} D=${S.metrics.traceDistance}`;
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

    function renderHead() {
      mount(tabsWrap, MODES.map(([id, lbl]) => h('button', {
        type: 'button', class: `q3d-tab${S.mode === id ? ' active' : ''}`, 'aria-pressed': String(S.mode === id),
        'data-q3d-mode': id, onclick: () => { setMode(id); tabsWrap.querySelector(`[data-q3d-mode="${id}"]`)?.focus(); },
      }, lbl)));
      if (bodyGrid.hidden) { mount(headRight); return; }
      const bgLabel = S.backdrop === 'auto' ? 'Theme: Native' : S.backdrop === 'dark' ? 'Canvas: Space' : 'Canvas: Light';
      mount(headRight,
        btn('Import Composer', { sm: true, kind: 'ghost', onClick: importFromComposer }),
        btn('Edit in Composer', { sm: true, kind: 'primary', onClick: sendToComposer }),
        btn('Export CSV', { sm: true, kind: 'ghost', onClick: exportScientificData }),
        btn(bgLabel, { sm: true, kind: 'ghost', onClick: () => { S.backdrop = S.backdrop === 'auto' ? 'dark' : S.backdrop === 'dark' ? 'light' : 'auto'; cloudCacheKey = ''; bondCacheKey = ''; wignerCacheKey = ''; if (S.mode === 'atoms') rebuildAtomCloud(); if (S.mode === 'bonding') rebuildBondCloud(); renderHead(); } }),
        btn(S.playing ? 'Pause 3D' : 'Play 3D', { sm: true, kind: S.playing ? 'ghost' : 'primary', onClick: () => { S.playing = !S.playing; renderHead(); } }),
        btn(S.leftOpen ? 'Hide Left' : 'Left', { sm: true, kind: 'ghost', onClick: () => { S.leftOpen = !S.leftOpen; bodyGrid.classList.toggle('left-collapsed', !S.leftOpen); setTimeout(() => stage.resize(), 40); renderHead(); } }),
        btn(S.rightOpen ? 'Hide Right' : 'Right', { sm: true, kind: 'ghost', onClick: () => { S.rightOpen = !S.rightOpen; bodyGrid.classList.toggle('right-collapsed', !S.rightOpen); setTimeout(() => stage.resize(), 40); renderHead(); } }));
    }

    function renderCamDock() {
      const items = [
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 8.2) }, 'Orbit'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.0, 1.38, 9.2) }, 'Top'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.0, 0.08, 8.2) }, 'Side'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 4.4) }, 'Zoom In'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 8.5, [0, 0, 0]) }, 'Reset'),
      ];
      if (S.mode === 'gates') items.unshift(h('button', { type: 'button', class: `q3d-cam-btn${S.followReg ? ' active' : ''}`, onclick: () => { S.followReg = !S.followReg; renderCamDock(); } }, S.followReg ? 'Follow: ON' : 'Follow Reg'));
      mount(camDock, ...items);
    }

    function renderLeftDock() {
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        const searchIn = h('input', { class: 'input', type: 'search', value: S.elQuery, placeholder: 'Search 118 elements…', style: 'width:100%;margin-bottom:6px;height:28px', oninput: (e) => { S.elQuery = e.target.value; renderLeftDock(); } });
        const q = S.elQuery.trim().toLowerCase();
        const list = ELEMENTS.filter((e) => !q || e.sym.toLowerCase().includes(q) || e.name.toLowerCase().includes(q) || String(e.Z) === q);
        const grid = h('div', { class: 'q3d-el-grid' }, ...list.slice(0, 44).map((e) => h('button', {
          type: 'button', class: `q3d-el-tile${e.Z === S.z ? ' active' : ''}`,
          onclick: () => { S.z = e.Z; S.n = Math.min(5, e.config.valenceN); S.l = Math.min(S.n - 1, e.config.valenceL); S.m = 0; S.superId = 'none'; rebuildAtomCloud(); renderChrome(); },
        }, h('div', { style: 'font-size:9px;opacity:.7' }, String(e.Z)), h('div', { style: 'font-size:12px;font-weight:700' }, e.sym))));

        const nPills = [1, 2, 3, 4, 5].map((nv) => h('button', { type: 'button', class: `q3d-pill${S.n === nv && S.superId === 'none' ? ' active' : ''}`, onclick: () => { S.superId = 'none'; S.n = nv; S.l = Math.min(S.l, nv - 1); S.m = Math.max(-S.l, Math.min(S.l, S.m)); rebuildAtomCloud(); renderChrome(); } }, `n=${nv}`));
        const lChars = ['s', 'p', 'd', 'f'];
        const lPills = Array.from({ length: Math.min(4, S.n) }, (_, lv) => h('button', { type: 'button', class: `q3d-pill${S.l === lv && S.superId === 'none' ? ' active' : ''}`, onclick: () => { S.superId = 'none'; S.l = lv; S.m = Math.max(-lv, Math.min(lv, S.m)); rebuildAtomCloud(); renderChrome(); } }, `${lv}:${lChars[lv]}`));
        const mPills = Array.from({ length: 2 * S.l + 1 }, (_, i) => i - S.l).map((mv) => h('button', { type: 'button', class: `q3d-pill${S.m === mv && S.superId === 'none' ? ' active' : ''}`, onclick: () => { S.superId = 'none'; S.m = mv; rebuildAtomCloud(); renderChrome(); } }, `${mv >= 0 ? '+' : ''}${mv}`));
        const superSel = h('select', { class: 'input', style: 'width:100%;height:30px;padding:0 6px;margin-top:6px', onchange: (e) => { S.superId = e.target.value; rebuildAtomCloud(); renderChrome(); } }, ...SUPERPOSITION_PRESETS.map((sp) => h('option', { value: sp.id, selected: sp.id === S.superId }, sp.name)));
        const spinBoxEls = elObj.config.boxes.map((sh) => h('div', { class: 'q3d-spin-row' },
          h('span', { style: 'font:700 11px var(--mono);min-width:24px;color:var(--text2)' }, sh.label),
          ...sh.spins.map((sp) => h('button', {
            type: 'button', class: `q3d-spin-box${S.n === Math.min(5, sh.n) && S.l === Math.min(3, sh.l) && S.m === sp.m ? ' active' : ''}`,
            onclick: () => { S.superId = 'none'; S.n = Math.min(5, sh.n); S.l = Math.min(3, Math.min(S.n - 1, sh.l)); S.m = Math.max(-S.l, Math.min(S.l, sp.m)); rebuildAtomCloud(); renderChrome(); },
          }, sp.up && sp.dn ? '↑↓' : sp.up ? '↑' : '·'))));
        const stylePills = [['hybrid', 'Glass + Cloud'], ['glass', 'Fresnel Glass'], ['phase', 'Phase +/−'], ['heat', 'Heatmap'], ['cloud', 'Point Cloud'], ['bohr', 'Bohr Orbits']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${S.renderStyle === id ? ' active' : ''}`, onclick: () => { S.renderStyle = id; rebuildAtomCloud(); renderChrome(); },
        }, lbl));
        const sPart = sliderRow('Particles', 4000, 26000, 1000, S.particleCount, (v) => `${(v / 1000).toFixed(0)}k`, (v) => { S.particleCount = v; rebuildAtomCloud(); });
        const sSize = sliderRow('Point Size', 0.6, 2.0, 0.1, S.pointSize, (v) => `${v.toFixed(1)}×`, (v) => { S.pointSize = v; rebuildAtomCloud(); });

        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, `${elObj.Z} ${elObj.name}`, btn('Table (118)', { sm: true, onClick: openPeriodicTableModal })), searchIn, grid),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, `Orbital: ${orbitalName(S.n, S.l, S.m)} & ψ Superposition`), h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...nPills), h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...lPills), h('div', { class: 'q3d-pills' }, ...mPills), superSel),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Aufbau Spin-Orbital Boxes'), ...spinBoxEls),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '3D WebGL Render Style'), h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...stylePills, h('button', { type: 'button', class: `q3d-pill${S.cutaway ? ' active' : ''}`, onclick: () => { S.cutaway = !S.cutaway; rebuildAtomCloud(); renderLeftDock(); } }, 'Cutaway Slice')), sPart.el, sSize.el),
          (() => {
            const cubeIn = h('input', { type: 'file', accept: '.cube,.cub,.txt', style: 'display:none', onchange: async () => {
              const f = cubeIn.files[0]; if (!f) return;
              try {
                const parsed = parseGaussianCube(await f.text());
                S.customCube = { name: f.name, cube: parsed };
                cloudCacheKey = ''; rebuildAtomCloud(); renderChrome();
                toast(`Loaded Gaussian .cube "${f.name}" (${parsed.dims.join('×')} voxels)`, 'ok');
              } catch (e) { toast(e.message, 'err'); }
            } });
            return h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'DFT / PySCF Volumetric .cube'),
              cubeIn,
              S.customCube ? h('div', { class: 'small', style: 'margin-bottom:6px' }, tag(`Active: ${S.customCube.name}`, 'blue')) : null,
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
                btn('Import .cube File', { sm: true, onClick: () => cubeIn.click() }),
                btn('Sample H₂ σ_g .cube', { sm: true, onClick: () => { S.customCube = { name: 'H2_sigma_g.cube', cube: parseGaussianCube(buildSampleH2Cube(14)) }; cloudCacheKey = ''; rebuildAtomCloud(); renderChrome(); toast('Loaded volumetric H₂ σ_g .cube onto WebGL2 stage', 'ok'); } }),
                S.customCube ? btn('Back to Hydrogenic', { sm: true, kind: 'ghost', onClick: () => { S.customCube = null; cloudCacheKey = ''; rebuildAtomCloud(); renderChrome(); } }) : null));
          })());
      } else if (S.mode === 'bonding') {
        const bondBtns = BOND_PRESETS.map((b) => h('button', {
          type: 'button', class: `q3d-pill${S.bondId === b.id && !S.reactionPlaying ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.reactionPlaying = false; S.bondId = b.id; S.bondR = b.rEq; mdSim.load(b); rebuildBondCloud(); renderChrome(); },
        }, b.name));
        const rxBtns = CHEMICAL_REACTIONS.map((rx) => h('button', {
          type: 'button', class: `q3d-pill${S.reactionPlaying && S.reactionId === rx.id ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.mdRunning = false; S.reactionId = rx.id; S.bondId = rx.bondId; S.reactionPlaying = true; S.reactionProg = 0; bondCacheKey = ''; rebuildBondCloud(); renderChrome(); toast(`Animating 3D reaction: ${rx.name}`, 'ok'); },
        }, `▶ ${rx.name}`));
        const sR = sliderRow('Bond Distance R', 0.4, 3.4, 0.02, S.bondR, (v) => `${v.toFixed(2)} Å`, (v) => { S.reactionPlaying = false; S.mdRunning = false; S.bondR = v; mdSim.R = v; mdSim.v = 0; rebuildBondCloud(); renderRightDock(); });
        const sT = sliderRow('Langevin Thermostat T', 15, 5000, 15, S.bondTempK, (v) => `${v} K`, (v) => { S.bondTempK = v; rebuildBondCloud(); renderRightDock(); });
        mount(leftDock,
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, 'Velocity-Verlet Molecular Dynamics'),
            h('div', { class: 'row gap4 wrap' },
              btn(S.mdRunning ? '❚❚ Stop MD' : '▶ Run Verlet MD', { sm: true, kind: 'primary', onClick: () => { S.reactionPlaying = false; S.mdRunning = !S.mdRunning; if (S.mdRunning) { mdSim.load(BOND_PRESETS.find((b) => b.id === S.bondId) || BOND_PRESETS[0]); mdSim.R = S.bondR; } renderLeftDock(); } }),
              btn('Fire Photon (σ→σ*)', { sm: true, onClick: () => { S.reactionPlaying = false; S.photonPulse = { t0: performance.now() / 1000, nm: 486, color: '#22d3ee' }; if (S.bondId === 'h2_sigma') { S.bondId = 'h2_anti'; mdSim.load(BOND_PRESETS[1]); rebuildBondCloud(); renderChrome(); toast('Photon absorbed! Excited H₂ → repulsive σ*.', 'ok'); } } })),
            sR.el, sT.el),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, `Live 3D Chemical Reactions (${CHEMICAL_REACTIONS.length})`), h('div', { class: 'col', style: 'gap:4px' }, ...rxBtns)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, `Molecular Bonding & VSEPR (${BOND_PRESETS.length})`), h('div', { class: 'col', style: 'gap:4px' }, ...bondBtns)));
      } else if (S.mode === 'gates') {
        const viewPills = [['bench', '3D Bench'], ['qsphere', 'Q-Sphere'], ['city', 'State City (Re/Im)'], ['wigner', 'Wigner 3D']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${S.benchView === id ? ' active' : ''}`,
          onclick: () => { S.benchView = id; wignerCacheKey = ''; if (id === 'wigner') rebuildWignerMesh(); else stage.clearMesh(); renderChrome(); },
        }, lbl));
        const hwSel = h('select', {
          class: 'input', style: 'width:100%;height:30px;padding:0 6px',
          onchange: (e) => {
            S.hwId = e.target.value;
            const p = getHardwareProfile(S.hwId);
            S.gateTempK = p.tempK; S.gateNoise = p.p2q;
            recomputeCircuit(false); renderChrome();
          },
        }, ...HARDWARE_PROFILES.map((p) => h('option', { value: p.id, selected: p.id === S.hwId }, p.name)));
        const expSelect = h('select', {
          class: 'input', style: 'width:100%;height:30px;padding:0 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis',
          onchange: (e) => {
            const ex = CIRCUIT_EXPERIMENTS.find((x) => x.id === e.target.value);
            if (!ex) return;
            S.expId = ex.id; S.zones = ex.zones || []; S.selectedOpIdx = -1;
            S.circuit = { name: ex.name, qubits: ex.qubits, clbits: ex.qubits, ops: ex.ops.map((o) => ({ ...o })) };
            S.circuitSource = '3D Experiment Preset';
            recomputeCircuit(false); S.stepFloat = 0; S.stepIdx = 0; S.benchPlaying = true; renderChrome();
          },
        }, ...CIRCUIT_EXPERIMENTS.map((ex) => h('option', { value: ex.id, selected: ex.id === S.expId }, ex.name)));
        const qSel = Array.from({ length: S.circuit.qubits }, (_, i) => h('button', { type: 'button', class: `q3d-pill${S.targetQ === i ? ' active' : ''}`, onclick: () => { S.targetQ = i; renderLeftDock(); } }, `q[${i}]`));
        const cSel = Array.from({ length: S.circuit.qubits }, (_, i) => h('button', { type: 'button', class: `q3d-pill${S.ctrlQ === i ? ' active' : ''}`, onclick: () => { S.ctrlQ = i; renderLeftDock(); } }, `c=q[${i}]`));
        const gates = ['h', 'x', 'y', 'z', 's', 't', 'rx', 'ry', 'rz', 'cx', 'cz', 'cp', 'swap', 'ccx'];
        const sAng = sliderRow('Rotation Angle θ', -180, 180, 5, S.gateAngleDeg, (v) => `${v}°`, (v) => { S.gateAngleDeg = v; });

        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '3D Representation'), h('div', { class: 'q3d-pills' }, ...viewPills)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, `Hardware Calibration Profile (${HARDWARE_PROFILES.length})`), hwSel),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `${CIRCUIT_EXPERIMENTS.length} Flagship 3D Circuits`),
            expSelect,
            h('div', { class: 'row gap4', style: 'margin-top:6px;flex-wrap:wrap' },
              btn('Blank Bench', { sm: true, onClick: () => { S.circuit = { name: 'Custom 3D Circuit', qubits: Math.max(2, S.circuit.qubits), clbits: Math.max(2, S.circuit.qubits), ops: [] }; S.zones = []; S.selectedOpIdx = -1; S.circuitSource = 'Custom Blank Bench'; S.benchPlaying = false; recomputeCircuit(true); renderChrome(); toast('Started blank 3D bench!', 'ok'); } }),
              btn('Import Composer', { sm: true, onClick: importFromComposer }),
              btn('Edit in Composer', { sm: true, kind: 'primary', onClick: sendToComposer }))),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `Add / Customize Gates (${S.circuit.qubits}q)`),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:4px' }, ...qSel),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...cSel),
            sAng.el,
            h('div', { class: 'q3d-pills', style: 'margin:4px 0 5px' }, ...[45, 90, 180].map((deg) => h('button', { type: 'button', class: `q3d-pill${S.gateAngleDeg === deg ? ' active' : ''}`, onclick: () => { S.gateAngleDeg = deg; renderLeftDock(); } }, `${deg}°`))),
            h('div', { class: 'q3d-gate-grid' }, ...gates.map((g) => h('button', { type: 'button', class: 'q3d-gate-btn', onclick: () => appendGate3D(g) }, g.toUpperCase()))),
            h('div', { class: 'row gap4', style: 'margin-top:6px;flex-wrap:wrap' },
              btn('+ Qubit', { sm: true, onClick: () => { if (S.circuit.qubits < 5) { S.circuit.qubits++; recomputeCircuit(false); renderChrome(); } } }),
              btn('− Qubit', { sm: true, onClick: () => { if (S.circuit.qubits > 1) { S.circuit.qubits--; S.circuit.ops = S.circuit.ops.filter((o) => o.qubits.every((q) => q < S.circuit.qubits)); S.targetQ = Math.min(S.targetQ, S.circuit.qubits - 1); S.ctrlQ = Math.min(S.ctrlQ, S.circuit.qubits - 1); S.selectedOpIdx = -1; recomputeCircuit(false); renderChrome(); } } }),
              btn('Undo', { sm: true, onClick: () => deleteGateAt(S.circuit.ops.length - 1) }),
              btn('Clear', { sm: true, onClick: () => { S.circuit.ops = []; S.zones = []; S.selectedOpIdx = -1; recomputeCircuit(true); renderChrome(); } }))));
      } else if (S.mode === 'experiments') {
        const expBtns = PHYSICS_EXPERIMENTS.map((p) => h('button', {
          type: 'button', class: `q3d-pill${S.physId === p.id ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => {
            S.physId = p.id; wignerCacheKey = ''; stage.clearMesh();
            if (p.id === 'wigner_3d') { rebuildWignerMesh(); stage.camera.setPreset(0.62, 0.54, 8.2, [0, 0, 0]); }
            else if (p.id === 'hahn_echo') { stage.camera.setPreset(0.58, 0.34, 8.2, [-0.2, -0.15, 0]); }
            else if (p.id === 'tdse_solver') { stage.camera.setPreset(S.tdseView === 'spacetime' ? 0.55 : 0.22, S.tdseView === 'spacetime' ? 0.52 : 0.36, S.tdseView === 'spacetime' ? 8.8 : 10.4, [0, -0.1, 0.15]); }
            renderChrome();
          },
        }, p.name));
        const ctrlBox = h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Solver & Apparatus Parameters'));
        if (S.physId === 'hahn_echo') {
          const seqPills = [
            ['hahn_echo', 'Hahn Echo'], ['ramsey', 'Ramsey T2*'], ['rabi', 'Rabi + DRAG'], ['t1_decay', 'T1 Decay'],
            ['cpmg4', 'CPMG-4 DD'], ['cpmg8', 'CPMG-8 DD'], ['xy4', 'XY-4 DD'], ['spin_lock', 'Spin-Lock T1ρ'],
          ].map(([id, lbl]) => h('button', {
            type: 'button', class: `q3d-pill${S.calSeq === id ? ' active' : ''}`, onclick: () => { S.calSeq = id; rebuildCalibration(); S.calFrameIdx = 0; renderChrome(); },
          }, lbl));
          const pPills = [['drag', 'DRAG'], ['gaussian', 'Gaussian'], ['square', 'Square']].map(([id, lbl]) => h('button', {
            type: 'button', class: `q3d-pill${S.calPulse === id ? ' active' : ''}`, onclick: () => { S.calPulse = id; rebuildCalibration(); renderChrome(); },
          }, lbl));
          ctrlBox.append(h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...seqPills));
          if (['rabi', 'hahn_echo', 'cpmg4', 'cpmg8', 'xy4'].includes(S.calSeq)) {
            ctrlBox.append(h('div', { class: 'small muted', style: 'margin-bottom:3px' }, 'Microwave Pulse Shaping:'));
            ctrlBox.append(h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...pPills));
          }
          ctrlBox.append(
            sliderRow('T1 Relaxation', 10, 250, 5, S.calT1, (v) => `${v} µs`, (v) => { S.calT1 = v; rebuildCalibration(); renderRightDock(); }).el,
            sliderRow('T2 Coherence', 5, 200, 5, S.calT2, (v) => `${v} µs`, (v) => { S.calT2 = v; rebuildCalibration(); renderRightDock(); }).el,
            sliderRow('Detuning Δ', 0, 1.0, 0.05, S.calDetune, (v) => `${v.toFixed(2)} MHz`, (v) => { S.calDetune = v; rebuildCalibration(); renderRightDock(); }).el,
            sliderRow('Static Disorder σ', 0, 0.8, 0.04, S.calDisorder, (v) => `${v.toFixed(2)} MHz`, (v) => { S.calDisorder = v; rebuildCalibration(); renderRightDock(); }).el,
            h('div', { style: 'margin-top:8px' }, btn('Run Calibration Sequence on IBM QPU', { sm: true, icon: 'cloud', kind: 'primary', onClick: async () => {
              const ops = S.calSeq === 't1_decay'
                ? [{ gate: 'x', qubits: [0] }, { gate: 'delay', qubits: [0], params: [200] }, { gate: 'measure', qubits: [0], clbits: [0] }]
                : S.calSeq === 'rabi'
                  ? [{ gate: 'rx', qubits: [0], params: [Math.PI] }, { gate: 'measure', qubits: [0], clbits: [0] }]
                  : S.calSeq === 'ramsey'
                    ? [{ gate: 'sx', qubits: [0] }, { gate: 'rz', qubits: [0], params: [S.calDetune * Math.PI] }, { gate: 'sx', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }]
                    : [{ gate: 'sx', qubits: [0] }, { gate: 'x', qubits: [0] }, { gate: 'sx', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }];
              const { runOnIbmDialog } = await import('../ibm_client.js');
              runOnIbmDialog(ctx, { name: `calib_${S.calSeq}`, qubits: 1, clbits: 1, ops }, { shots: 1024, name: `calibration-${S.calSeq}` });
            } })));
        } else if (S.physId === 'tdse_solver') {
          const viewPills = [['solid', 'Solid Barrier + Helix'], ['spacetime', '3D Spacetime Carpet']].map(([id, lbl]) => h('button', {
            type: 'button', class: `q3d-pill${S.tdseView === id ? ' active' : ''}`,
            onclick: () => {
              S.tdseView = id;
              stage.camera.setPreset(id === 'spacetime' ? 0.55 : 0.22, id === 'spacetime' ? 0.52 : 0.36, id === 'spacetime' ? 8.8 : 9.4, [0, -0.1, 0.15]);
              renderChrome();
            },
          }, lbl));
          const presetPills = TDSE_PRESETS.map((pr) => h('button', {
            type: 'button', class: `q3d-pill${S.tdsePot === pr.pot && Math.abs(S.tdseV0 - pr.v0) < 0.2 ? ' active' : ''}`,
            onclick: () => {
              S.tdsePot = pr.pot; S.tdseV0 = pr.v0; S.tdseW = pr.width; S.tdseK0 = pr.k0;
              tdseSolver.reset(S.tdsePot, { v0: S.tdseV0, width: S.tdseW, k0: S.tdseK0 });
              renderChrome();
            },
          }, pr.label));
          const potSel = h('select', {
            class: 'input', style: 'width:100%;height:30px;padding:0 6px;margin-bottom:6px',
            onchange: (e) => { S.tdsePot = e.target.value; tdseSolver.reset(S.tdsePot, { v0: S.tdseV0, width: S.tdseW, k0: S.tdseK0 }); renderChrome(); },
          }, ...TDSE_POTENTIALS.map((pt) => h('option', { value: pt.id, selected: pt.id === S.tdsePot }, pt.name)));
          ctrlBox.append(
            h('div', { class: 'small muted', style: 'margin-bottom:3px' }, '3D WebGL Representation:'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...viewPills),
            h('div', { class: 'small muted', style: 'margin-bottom:3px' }, 'Physicist Scenarios:'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...presetPills),
            potSel,
            sliderRow('Potential Height V₀', 0.5, 10.0, 0.25, S.tdseV0, (v) => `${v.toFixed(1)}`, (v) => { S.tdseV0 = v; tdseSolver.setPotential(S.tdsePot, { v0: S.tdseV0, width: S.tdseW }); }).el,
            sliderRow('Barrier Width L', 0.4, 2.4, 0.1, S.tdseW, (v) => `${v.toFixed(1)}`, (v) => { S.tdseW = v; tdseSolver.setPotential(S.tdsePot, { v0: S.tdseV0, width: S.tdseW }); }).el,
            sliderRow('Initial Momentum k₀', 1.0, 6.0, 0.2, S.tdseK0, (v) => `${v.toFixed(1)}`, (v) => { S.tdseK0 = v; tdseSolver.reset(S.tdsePot, { v0: S.tdseV0, width: S.tdseW, k0: S.tdseK0 }); }).el,
            h('div', { class: 'row gap4', style: 'margin-top:6px' },
              btn('Measure Collapse!', { sm: true, kind: 'primary', onClick: () => { const xHit = tdseSolver.measureCollapse(); toast(`Born position collapse at x = ${xHit}! Watching wavepacket re-disperse…`, 'ok'); } }),
              btn('Reset ψ(x,0)', { sm: true, onClick: () => tdseSolver.reset(S.tdsePot, { v0: S.tdseV0, width: S.tdseW, k0: S.tdseK0 }) })));
        } else if (S.physId === 'wigner_3d') {
          const wSel = h('select', {
            class: 'input', style: 'width:100%;height:30px;padding:0 6px;margin-bottom:6px',
            onchange: (e) => { S.wigState = e.target.value; wignerCacheKey = ''; rebuildWignerMesh(); renderRightDock(); },
          }, ...WIGNER_STATES.map((w) => h('option', { value: w.id, selected: w.id === S.wigState }, w.name)));
          ctrlBox.append(
            wSel,
            sliderRow('Cat Amplitude α', 0.8, 2.8, 0.1, S.wigAlpha, (v) => v.toFixed(1), (v) => { S.wigAlpha = v; wignerCacheKey = ''; rebuildWignerMesh(); renderRightDock(); }).el,
            sliderRow('Thermal Loss γ (Melts Fringes)', 0, 1.0, 0.05, S.wigLoss, (v) => `${(v * 100).toFixed(0)}%`, (v) => { S.wigLoss = v; wignerCacheKey = ''; rebuildWignerMesh(); renderRightDock(); }).el);
        } else {
          if (S.physId === 'double_slit' || S.physId === 'mach_zehnder') {
            ctrlBox.append(btn(S.physDetector ? (S.physId === 'mach_zehnder' ? 'Bomb Blocker: ON' : 'Which-Path Detector: ON') : (S.physId === 'mach_zehnder' ? 'Bomb Blocker: OFF' : 'Which-Path Detector: OFF'), {
              sm: true, kind: S.physDetector ? 'primary' : 'ghost', onClick: () => { S.physDetector = !S.physDetector; renderLeftDock(); },
            }));
          }
          if (S.physId === 'mach_zehnder') ctrlBox.append(sliderRow('Phase Shifter φ', 0, 360, 5, S.physPhase, (v) => `${v}°`, (v) => { S.physPhase = v; }).el);
          if (S.physId === 'stern_gerlach' || S.physId === 'chsh_bell') ctrlBox.append(sliderRow('Analyzer Angle θ', 0, 180, 5, S.physAngle, (v) => `${v}°`, (v) => { S.physAngle = v; }).el);
          if (S.physId === 'bb84_qkd') ctrlBox.append(btn(S.physEve ? 'Eve Eavesdropper: ACTIVE (Spy!)' : 'Eve Eavesdropper: OFF', { sm: true, kind: S.physEve ? 'primary' : 'ghost', onClick: () => { S.physEve = !S.physEve; renderLeftDock(); } }));
          ctrlBox.append(sliderRow('Thermal Noise T', 0.015, 500, 5, S.physTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.physTempK = v; }).el);
        }
        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '8 Numerical 3D Physics Rigs'), h('div', { class: 'col', style: 'gap:4px' }, ...expBtns)),
          ctrlBox);
      } else {
        const stopBtns = SCALE_STOPS.map((st) => h('button', {
          type: 'button', class: `q3d-pill${Math.abs(S.scaleExp - st.exp) < 0.8 ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.scaleDivePlaying = false; S.scaleExp = st.exp; renderChrome(); },
        }, `${st.label} — ${st.name}`));
        const sLog = sliderRow('Log₁₀ Scale (m)', -35, 0, 0.25, S.scaleExp, (v) => `10^(${v.toFixed(1)}) m`, (v) => { S.scaleDivePlaying = false; S.scaleExp = v; renderRightDock(); });
        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Powers of 10 → Planck', btn(S.scaleDivePlaying ? 'Stop Dive' : 'Auto Dive', { sm: true, kind: S.scaleDivePlaying ? 'ghost' : 'primary', onClick: () => { S.scaleDivePlaying = !S.scaleDivePlaying; if (S.scaleDivePlaying) S.scaleExp = 0; renderLeftDock(); } })), h('div', { class: 'col', style: 'gap:4px' }, ...stopBtns)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Continuous Logarithmic Zoom'), sLog.el));
      }
    }

    function renderRightDock() {
      const rTabs = [['props', 'Live Data'], ['analysis', 'Analysis & Plots'], ['qasm', 'OpenQASM'], ['math', 'Equations']].map(([id, lbl]) => h('button', {
        type: 'button', class: `q3d-pill${S.rightTab === id ? ' active' : ''}`, onclick: () => { S.rightTab = id; renderRightDock(); },
      }, lbl));

      const panel = h('div', { class: 'col', style: 'gap:8px' });
      if (S.rightTab === 'qasm') {
        panel.append(h('div', { class: 'q3d-sec' },
          h('div', { class: 'q3d-sec-h' }, 'Live OpenQASM 2.0 (Synced to 3D Bench)', btn('Copy', { sm: true, onClick: () => { navigator.clipboard?.writeText(circuitToOpenQasm2(S.circuit)); toast('Copied OpenQASM 2.0!', 'ok'); } })),
          h('pre', { class: 'q3d-qasm-pre' }, circuitToOpenQasm2(S.circuit))));
      } else if (S.rightTab === 'math') {
        const eqs = [
          'Lindblad Master Equation: dρ/dt = −(i/ℏ)[H, ρ] + γ₁(1+n_th)D[σ₋]ρ + γ₁n_th D[σ₊]ρ + (γ_φ/2)D[σ_z]ρ',
          'Split-Step Fourier TDSE: ψ(x, t+Δt) = e^(−iVΔt/2) · F⁻¹[e^(−ik²Δt/2) · F[e^(−iVΔt/2) ψ]]',
          'Wigner Function: W(x,p) = (1/πℏ) ∫ ⟨x−y|ρ|x+y⟩ e^(2ipy/ℏ) dy; Negativity N_W = ∬|W|dx dp − 1',
          'Decision Metrics: F = ⟨ψ|ρ|ψ⟩; Trace Dist D = ½Tr|ρ−σ|; Entanglement S(ρ_A) = −Tr(ρ_A log₂ ρ_A); Concurrence C ∈ [0,1]',
          'Verlet Langevin MD: m R̈ = −dV/dR − γ Ṙ + √(2γ k_B T) ξ(t)',
        ];
        panel.append(h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Exact Governing Equations'), ...eqs.map((e) => h('div', { class: 'q3d-narr', style: 'margin-bottom:6px;font-family:var(--mono);font-size:11px' }, e))));
      } else if (S.rightTab === 'analysis') {
        if (S.mode === 'atoms') {
          const sliceCv = h('canvas', { class: 'q3d-slice-cv', width: 240, height: 116 });
          renderWavefunctionSliceCanvas(sliceCv, S.n, S.l, S.m, S.slicePlane, stage.isDarkTheme());
          const planePills = ['xz', 'xy', 'yz'].map((pl) => h('button', { type: 'button', class: `q3d-pill${S.slicePlane === pl ? ' active' : ''}`, onclick: () => { S.slicePlane = pl; renderRightDock(); } }, pl.toUpperCase()));
          panel.append(
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '2D Wavefunction Slice', h('div', { class: 'q3d-pills' }, ...planePills)), sliceCv),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Radial Probability P(r)'), h('div', { html: buildRadialDistributionSvg(S.n, S.l) })),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Zeeman Energy Fan (E vs B)'), h('div', { html: buildZeemanFanSvg(S.l, S.bFieldT) })));
        } else if (S.mode === 'bonding') {
          const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
          const espCv = h('canvas', { class: 'q3d-slice-cv', width: 240, height: 116 });
          renderEspSliceCanvas(espCv, bp.preset, S.bondR, stage.isDarkTheme());
          panel.append(
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '2D ESP & Density Slice (Red=e⁻ Rich)'), espCv),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Morse Potential Surface'), h('div', { html: buildMorseSvg(S.bondId, S.bondR) })));
        } else {
          const swPills = [['temp', 'Sweep Temp T'], ['noise', 'Sweep 2Q Error']].map(([id, lbl]) => h('button', {
            type: 'button', class: `q3d-pill${S.sweepKind === id ? ' active' : ''}`,
            onclick: () => { S.sweepKind = id; S.sweepRows = runParameterSweep(svMod, S.circuit, activeHwProfile(), S.sweepKind); renderRightDock(); },
          }, lbl));
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Decision Parameter Sweep', btn('CSV', { sm: true, onClick: exportScientificData })),
              h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...swPills),
              h('div', { html: buildSweepPlotSvg(S.sweepRows, S.sweepKind) }),
              h('div', { class: 'small muted', style: 'margin-top:4px' }, 'Green dashed = 0.90 direct threshold · Red dashed = 0.55 QEC threshold.')));
        }
      } else {
        // 'props' — Live Data & Quantitative Decision Inspector
        if (S.mode === 'atoms') {
          const elObj = getElement(S.z);
          const th = computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField);
          const levels = grotrianLevels(elObj, S.bFieldT).slice().reverse();
          const sliceCv = h('canvas', { class: 'q3d-slice-cv', width: 240, height: 100 });
          renderWavefunctionSliceCanvas(sliceCv, S.n, S.l, S.m, S.slicePlane, stage.isDarkTheme());
          const specEl = h('div', { class: 'q3d-spec-bar' }, ...elObj.spectra.map((nm) => {
            const pct = Math.max(4, Math.min(96, ((nm - 280) / 620) * 100));
            return h('button', {
              type: 'button', class: 'q3d-spec-line', style: `left:${pct.toFixed(1)}%;width:${Math.max(3, Math.min(10, 3 + S.atomTempK / 700)).toFixed(1)}px`,
              title: `Click to emit/absorb ${nm} nm photon!`,
              onclick: () => { S.photonPulse = { t0: performance.now() / 1000, nm, color: wavelengthToColor(nm) }; S.superId = 'none'; S.n = S.n >= 5 ? 2 : S.n + 1; S.l = Math.min(S.l, S.n - 1); S.m = Math.max(-S.l, Math.min(S.l, S.m)); rebuildAtomCloud(); renderChrome(); toast(`Triggered ${nm} nm transition → ${orbitalName(S.n, S.l, S.m)}!`, 'ok'); },
            });
          }));
          const grotBox = h('div', { class: 'col', style: 'gap:2px' }, ...levels.slice(0, 5).map((lv) => h('div', {
            class: `q3d-grot-rung${S.n === lv.n && S.l === lv.l ? ' active' : ''}`,
            onclick: () => { S.photonPulse = { t0: performance.now() / 1000, nm: elObj.spectra[0] || 589, color: wavelengthToColor(elObj.spectra[0] || 589) }; S.superId = 'none'; S.n = lv.n; S.l = lv.l; S.m = 0; rebuildAtomCloud(); renderChrome(); },
          }, h('span', `${lv.label} (${lv.sublevels.length} Zeeman)`), h('strong', `${lv.energyEv} eV`))));

          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, `${elObj.sym} · 2D Slice (${S.slicePlane.toUpperCase()})`, btn('Plots', { sm: true, onClick: () => { S.rightTab = 'analysis'; renderRightDock(); } })),
              sliceCv),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Temperature, Zeeman & Atomic Data'),
              h('div', { class: 'small', style: 'margin-bottom:4px;font-weight:600;color:var(--primary)' }, th.regime),
              h('div', { class: 'q3d-kv' },
                h('span', 'Radius / IE'), h('strong', `${elObj.radiusPm}pm · ${elObj.ieEv}eV`),
                h('span', 'Thermal k_B T'), h('strong', `${th.kBT.toFixed(4)} eV`),
                h('span', 'Zeeman / Larmor'), h('strong', `${(th.zeemanSplitEv * 1000).toFixed(2)}meV · ${th.larmorGhz.toFixed(0)}GHz`),
                h('span', 'de Broglie λ'), h('strong', `${th.deBrogliePm} pm`))),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Grotrian Levels & Spectrum'), grotBox, h('div', { style: 'margin-top:6px' }, specEl)));
        } else if (S.mode === 'bonding') {
          const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
          const espCv = h('canvas', { class: 'q3d-slice-cv', width: 240, height: 92 });
          renderEspSliceCanvas(espCv, bp.preset, S.bondR, stage.isDarkTheme());
          panel.append(
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Morse Potential Curve', tag(bp.dissociated ? 'Dissociated!' : 'Bound', bp.dissociated ? 'orange' : 'green')), h('div', { html: buildMorseSvg(S.bondId, S.bondR) })),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '2D ESP Contour (Red=e⁻ Rich)'), espCv),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Chemistry & Verlet MD Metrics'),
              h('div', { class: 'q3d-kv' },
                h('span', 'Bond R / Force F'), h('strong', `${bp.R.toFixed(2)}Å · ${S.mdInfo.forceEvA} eV/Å`),
                h('span', 'Energy / Overlap S'), h('strong', `${bp.energyEv}eV · ${bp.overlap}`),
                h('span', 'HOMO–LUMO Gap'), h('strong', `${S.mdInfo.homoLumo} eV`),
                h('span', 'Spring k / ZPE'), h('strong', `${S.mdInfo.kSpring} · ${bp.zpeEv}eV`),
                h('span', 'MD Clock'), h('strong', `${S.mdInfo.timeFs} fs`))));
        } else if (S.mode === 'gates') {
          const cur = S.sim.steps[S.stepIdx];
          const M = S.metrics || computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
          const entries = Object.entries(S.shotsCounts || {}).sort((a, b) => b[1] - a[1]).slice(0, 6);
          const hist = h('div', { class: 'q3d-hist' }, ...entries.map(([bs, cnt]) => {
            const pct = (cnt / 1024) * 100;
            return h('div', { class: 'q3d-hist-row' }, h('span', `|${bs}⟩`), h('div', { class: 'q3d-hist-track' }, h('div', { class: 'q3d-hist-fill', style: `width:${pct.toFixed(1)}%` })), h('strong', `${pct.toFixed(1)}%`));
          }));
          const ribbon = h('div', { class: 'q3d-ribbon' },
            h('button', { type: 'button', class: `q3d-step-chip${S.stepIdx === 0 && S.selectedOpIdx < 0 ? ' active' : ''}`, onclick: () => { S.benchPlaying = false; S.selectedOpIdx = -1; S.stepIdx = 0; S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[0].probs, S.sim.n, 1024, 42); S.metrics = computeDecisionMetrics(S.sim.steps[0].state, S.sim.n, activeHwProfile(), []); renderRightDock(); renderBottomBar(); } }, '0: |0…0⟩'),
            ...S.sim.ops.map((op, i) => h('span', { class: `q3d-step-chip${S.selectedOpIdx === i || (S.selectedOpIdx < 0 && S.stepIdx === i + 1) ? ' active' : ''}`, style: 'display:inline-flex;align-items:center;gap:4px' },
              h('span', { style: 'cursor:pointer', onclick: () => { S.benchPlaying = false; S.selectedOpIdx = i; S.stepIdx = i + 1; S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); S.metrics = computeDecisionMetrics(S.sim.steps[S.stepIdx].state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx)); renderChrome(); } }, `${i + 1}:${op.gate.toUpperCase()}(${op.qubits.join(',')})`),
              h('button', { type: 'button', title: `Remove #${i + 1}`, style: 'border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-weight:800;line-height:1;opacity:0.8', onclick: (ev) => { ev.stopPropagation(); deleteGateAt(i); } }, '×'))));

          let selCard = null;
          if (S.selectedOpIdx >= 0 && S.selectedOpIdx < S.circuit.ops.length) {
            const sop = S.circuit.ops[S.selectedOpIdx];
            const sg = String(sop.gate || '').toLowerCase();
            const isRot = sg === 'rx' || sg === 'ry' || sg === 'rz' || sg === 'cp';
            const curDeg = isRot ? Math.round(((sop.params?.[0] ?? Math.PI / 2) * 180) / Math.PI) : 90;
            const typeChoices = sop.qubits.length >= 2 ? ['cx', 'cz', 'cp', 'swap'] : ['h', 'x', 'y', 'z', 's', 't', 'rx', 'ry', 'rz'];
            const editBody = h('div', { class: 'col', style: 'gap:6px' },
              h('div', { class: 'q3d-pills' }, ...typeChoices.map((g) => h('button', { type: 'button', class: `q3d-pill${sg === g ? ' active' : ''}`, onclick: () => updateSelectedGate((o) => { o.gate = g; if (g === 'rx' || g === 'ry' || g === 'rz' || g === 'cp') o.params = [((curDeg || 90) * Math.PI) / 180]; else delete o.params; }) }, g.toUpperCase()))),
              h('div', { class: 'row gap4 wrap' }, h('span', { class: 'small muted' }, 'Qubit:'), ...Array.from({ length: S.circuit.qubits }, (_, q) => h('button', { type: 'button', class: `q3d-pill${sop.qubits[sop.qubits.length - 1] === q ? ' active' : ''}`, onclick: () => updateSelectedGate((o) => { if (o.qubits.length === 1) o.qubits = [q]; else if (o.qubits[0] !== q) o.qubits[o.qubits.length - 1] = q; else { o.qubits[0] = o.qubits[o.qubits.length - 1]; o.qubits[o.qubits.length - 1] = q; } }) }, `q[${q}]`))),
              isRot ? sliderRow('Gate Angle θ', -180, 180, 5, curDeg, (v) => `${v}°`, (v) => updateSelectedGate((o) => { o.params = [(v * Math.PI) / 180]; })).el : null,
              h('div', { class: 'row gap4 wrap' }, btn('◀ Move', { sm: true, onClick: () => moveGateAt(S.selectedOpIdx, -1) }), btn('Move ▶', { sm: true, onClick: () => moveGateAt(S.selectedOpIdx, 1) }), btn('Delete Gate', { sm: true, kind: 'primary', onClick: () => deleteGateAt(S.selectedOpIdx) })));
            selCard = h('div', { class: 'q3d-sec', style: 'border-color:var(--primary)' }, h('div', { class: 'q3d-sec-h' }, `Edit Gate #${S.selectedOpIdx + 1} (${sg.toUpperCase()})`, btn('Done', { sm: true, onClick: () => { S.selectedOpIdx = -1; renderRightDock(); } })), editBody);
          }

          if (selCard) panel.append(selCard);
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Physicist Decision Metrics', btn('Sweep Plot', { sm: true, onClick: () => { S.rightTab = 'analysis'; renderRightDock(); } })),
              h('div', { class: `q3d-verdict ${M.verdictTone}` }, M.verdict),
              h('div', { class: 'q3d-kv' },
                h('span', 'State Fidelity F'), h('strong', `${(M.fidelity * 100).toFixed(2)}%`),
                h('span', 'Trace Distance D'), h('strong', String(M.traceDistance)),
                h('span', 'Purity Tr(ρ²)'), h('strong', String(M.purity)),
                h('span', 'Entanglement S(ρ_A)'), h('strong', `${M.entEntropy} bits`),
                h('span', 'Concurrence C'), h('strong', String(M.concurrence)),
                h('span', 'Tomography ⟨X,Y,Z⟩₀'), h('strong', `${M.exX0}, ${M.exY0}, ${M.exZ0}`),
                h('span', 'Correlation ⟨Z₀Z₁⟩'), h('strong', String(M.exZZ)),
                h('span', 'Duration / T₂'), h('strong', `${M.circUs}µs (${M.t2RatioPct}%)`))),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'What This Gate Does'), h('div', { class: 'q3d-narr' }, cur.narration)),
            h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Circuit Gates (Click Edit · × Remove)'), ribbon, hist));
        } else if (S.mode === 'experiments') {
          const ex = PHYSICS_EXPERIMENTS.find((x) => x.id === S.physId) || PHYSICS_EXPERIMENTS[0];
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, ex.name, tag('numerical 3D', 'blue')),
              h('p', { class: 'small', style: 'line-height:1.45;margin-bottom:6px' }, ex.desc),
              h('div', { class: 'q3d-narr' }, S.physMetric || 'Running real-time numerical integration…')));
          if (S.physId === 'hahn_echo' && S.calData) {
            const calCv = h('canvas', { class: 'q3d-slice-cv', width: 262, height: 154, style: 'height:154px' });
            renderCalibrationOscilloscopeCanvas(calCv, S.calData, S.calFrameIdx, stage.isDarkTheme());
            const fr = S.calData.frames[Math.min(S.calData.frames.length - 1, S.calFrameIdx)] || S.calData.frames[0];
            const tauEl = h('strong', `${fr.t.toFixed(1)} µs`);
            const cohEl = h('strong', `${(fr.coherence * 100).toFixed(1)}%`);
            const sigEl = h('strong', `${(fr.signal * 100).toFixed(1)}%`);
            liveHud.calCv = calCv; liveHud.calTauEl = tauEl; liveHud.calCohEl = cohEl; liveHud.calSigEl = sigEl;
            liveHud.tdsePosCv = null; liveHud.tdseMomCv = null; liveHud.tdseVals = null;
            const verdictTone = S.calSeq === 'hahn_echo' && S.calData.echoGain > 1.5 ? 'green' : S.calData.leakagePct > 1 ? 'red' : 'orange';
            const verdictTxt = S.calSeq === 'hahn_echo'
              ? `DD Gain ${S.calData.echoGain}× — π-refocus extends T2* (${S.calData.t2StarUs}µs) → T2 (${S.calData.effT2}µs)`
              : S.calSeq === 'rabi'
                ? `${S.calPulse.toUpperCase()} pulse: |2⟩ leakage = ${S.calData.leakagePct}% (${S.calPulse === 'drag' ? 'Optimal' : 'Switch to DRAG'})`
                : `Free T2* = ${S.calData.t2StarUs} µs · Thermal n_th = ${S.calData.nTh}`;
            panel.append(h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Dual-Channel Calibration Scope', tag(S.calSeq.replace('_', ' '), 'blue')),
              calCv,
              h('div', { class: `q3d-verdict ${verdictTone}`, style: 'margin-top:6px' }, verdictTxt),
              h('div', { class: 'q3d-kv' },
                h('span', 'Clock τ / Signal'), h('span', { style: 'display:flex;gap:6px' }, tauEl, sigEl),
                h('span', 'Coherence r⊥'), cohEl,
                h('span', 'T2 Echo / T2*'), h('strong', `${S.calData.effT2}µs / ${S.calData.t2StarUs}µs`),
                h('span', '|2⟩ Leakage / Echo Gain'), h('strong', `${S.calData.leakagePct}% · ${S.calData.echoGain}×`))));
          } else if (S.physId === 'tdse_solver') {
            const obs = tdseSolver.observables();
            const posCv = h('canvas', { class: 'q3d-slice-cv', width: 262, height: 118, style: 'height:118px' });
            const momCv = h('canvas', { class: 'q3d-slice-cv', width: 262, height: 84, style: 'height:84px;margin-top:6px' });
            renderTDSEOscilloscopeCanvas(posCv, tdseSolver, obs, stage.isDarkTheme());
            renderTDSEMomentumCanvas(momCv, tdseSolver, obs, stage.isDarkTheme());
            const vNorm = h('strong', String(obs.norm));
            const vEnergy = h('strong', `${obs.energyMean} (V₀=${S.tdseV0})`);
            const vXP = h('strong', `${obs.xMean} / ${obs.pMean}`);
            const vHeis = h('strong', `${obs.heisenberg} (≥ 0.500)`);
            const vT = h('strong', `${(obs.transmission * 100).toFixed(1)}%`);
            const vR = h('strong', `${(obs.reflection * 100).toFixed(1)}%`);
            liveHud.tdsePosCv = posCv; liveHud.tdseMomCv = momCv;
            liveHud.tdseVals = { vNorm, vEnergy, vXP, vHeis, vT, vR };
            liveHud.calCv = null;
            panel.append(
              h('div', { class: 'q3d-sec' },
                h('div', { class: 'q3d-sec-h' }, 'Live Phase Wavepacket & k-Spectrum', tag('128-pt FFT', 'blue')),
                posCv, momCv),
              h('div', { class: 'q3d-sec' },
                h('div', { class: 'q3d-sec-h' }, 'Exact SSFM FFT Observables'),
                h('div', { class: 'q3d-kv' },
                  h('span', 'Norm ∫|ψ|²dx'), vNorm,
                  h('span', 'Mean Energy ⟨H⟩'), vEnergy,
                  h('span', 'Expectation ⟨x⟩ / ⟨p⟩'), vXP,
                  h('span', 'Heisenberg Δx · Δp'), vHeis,
                  h('span', 'Transmission T'), vT,
                  h('span', 'Reflection R'), vR)));
          } else if (S.physId === 'wigner_3d' && S.wigData) {
            liveHud.calCv = null; liveHud.tdsePosCv = null; liveHud.tdseMomCv = null; liveHud.tdseVals = null;
            panel.append(h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Wigner Non-Classicality Audit'),
              h('div', { class: 'q3d-kv' },
                h('span', 'Negativity Volume N_W'), h('strong', String(S.wigData.negativity)),
                h('span', 'Min W(x,p)'), h('strong', String(S.wigData.minW)),
                h('span', 'Max W(x,p)'), h('strong', String(S.wigData.maxW)),
                h('span', 'Quantum Regime'), h('strong', S.wigData.negativity > 0.02 ? 'Non-Classical!' : 'Classical Positive'))));
          } else {
            liveHud.calCv = null; liveHud.tdsePosCv = null; liveHud.tdseMomCv = null; liveHud.tdseVals = null;
          }
        } else {
          const nearest = SCALE_STOPS.reduce((a, b) => (Math.abs(b.exp - S.scaleExp) < Math.abs(a.exp - S.scaleExp) ? b : a));
          panel.append(h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, nearest.name, tag(nearest.label, 'blue')),
            h('div', { class: 'q3d-kv' }, h('span', 'Length Scale'), h('strong', `10^(${S.scaleExp.toFixed(1)}) m`), h('span', 'Cube Volume'), h('strong', `10^(${(S.scaleExp * 3).toFixed(1)}) m³`), h('span', 'Energy Scale'), h('strong', nearest.energy)),
            h('p', { class: 'small muted', style: 'margin-top:6px;margin-bottom:0' }, nearest.desc)));
        }
      }

      const pinBox = h('div', { class: 'q3d-sec' },
        h('div', { class: 'q3d-sec-h' }, 'Pinned Readings', btn('Pin Reading', { sm: true, onClick: pinCurrentReading })),
        S.pins.length ? h('div', { class: 'q3d-pin-list' }, ...S.pins.map((p) => h('div', { style: 'padding:3px 5px;border-radius:4px;background:var(--bg);border:1px solid var(--border)' }, p))) : h('div', { class: 'small muted' }, 'Pin snapshots to compare across hardware profiles or temperatures.'));

      mount(rightDock, h('div', { class: 'q3d-pills' }, ...rTabs), panel, pinBox);
    }

    function renderBottomBar() {
      if (S.mode === 'atoms') {
        const sT = sliderRow('Temperature T', 0.015, 5000, 15, S.atomTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.atomTempK = v; rebuildAtomCloud(); renderRightDock(); });
        const sB = sliderRow('Magnetic Field B (Zeeman)', 0, 20, 0.5, S.bFieldT, (v) => `${v.toFixed(1)} T`, (v) => { S.bFieldT = v; renderRightDock(); });
        const sE = sliderRow('Electric Field E (Stark)', 0, 10, 0.5, S.eField, (v) => `${v.toFixed(1)} MV/m`, (v) => { S.eField = v; rebuildAtomCloud(); renderRightDock(); });
        sT.el.style.flex = '1 1 165px'; sB.el.style.flex = '1 1 140px'; sE.el.style.flex = '1 1 140px';
        mount(bottomBar,
          btn('15 mK', { sm: true, onClick: () => { S.atomTempK = 0.015; rebuildAtomCloud(); renderChrome(); } }),
          btn('300 K', { sm: true, onClick: () => { S.atomTempK = 300; rebuildAtomCloud(); renderChrome(); } }),
          btn('4,500 K Plasma', { sm: true, onClick: () => { S.atomTempK = 4500; rebuildAtomCloud(); renderChrome(); } }),
          sT.el, sB.el, sE.el);
      } else if (S.mode === 'gates') {
        const maxS = Math.max(0, S.sim.steps.length - 1);
        const sStep = sliderRow(`Step ${S.stepIdx} / ${maxS}`, 0, maxS, 1, S.stepIdx, (v) => `${v}/${maxS}`, (v) => {
          S.benchPlaying = false; S.stepIdx = v; S.collapsedBits = null;
          S.shotsCounts = sampleShotsFromProbs(S.sim.steps[v].probs, S.sim.n, 1024, 42 + v);
          S.metrics = computeDecisionMetrics(S.sim.steps[v].state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, v));
          renderRightDock();
        });
        sStep.el.style.flex = '1 1 130px';
        const sTemp = sliderRow('QPU Temp T', 0.015, 300, 1, S.gateTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.gateTempK = v; recomputeCircuit(false); renderRightDock(); });
        const sNoise = sliderRow('2Q Error p2q', 0, 0.15, 0.002, S.gateNoise, (v) => `${(v * 100).toFixed(1)}%`, (v) => { S.gateNoise = v; recomputeCircuit(false); renderRightDock(); });
        sTemp.el.style.flex = '1 1 115px'; sNoise.el.style.flex = '1 1 110px';
        mount(bottomBar,
          btn(S.benchPlaying ? '❚❚ Pause Glide' : '▶ Play Circuit', { sm: true, kind: 'primary', onClick: () => { S.benchPlaying = !S.benchPlaying; if (S.benchPlaying && S.stepFloat >= maxS - 0.05) { S.stepFloat = 0; S.stepIdx = 0; } renderBottomBar(); } }),
          btn('◀', { sm: true, onClick: () => { S.benchPlaying = false; S.stepIdx = Math.max(0, S.stepIdx - 1); S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); S.metrics = computeDecisionMetrics(S.sim.steps[S.stepIdx].state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx)); renderChrome(); } }),
          btn('▶', { sm: true, onClick: () => { S.benchPlaying = false; S.stepIdx = Math.min(maxS, S.stepIdx + 1); S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); S.metrics = computeDecisionMetrics(S.sim.steps[S.stepIdx].state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx)); renderChrome(); } }),
          sStep.el,
          btn('Read Once', { sm: true, onClick: () => { S.benchPlaying = false; const one = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1, Math.floor(Math.random() * 99999)); S.collapsedBits = Object.keys(one)[0]; toast(`Measured single collapse outcome: |${S.collapsedBits}⟩`, 'ok'); } }),
          sTemp.el, sNoise.el);
      } else if (S.mode === 'experiments' && S.physId === 'hahn_echo' && S.calData) {
        const maxF = S.calData.frames.length - 1;
        const sTau = sliderRow('Scrub Time τ', 0, maxF, 1, S.calFrameIdx, (v) => `${(S.calData.frames[Math.min(maxF, v)]?.t ?? 0).toFixed(1)} µs`, (v) => {
          S.calPlaying = false; S.calFrameIdx = v;
        });
        sTau.el.style.flex = '1 1 180px';
        liveHud.calSlider = sTau;
        mount(bottomBar,
          btn(S.calPlaying ? '❚❚ Pause' : '▶ Play', { sm: true, kind: 'primary', onClick: () => { S.calPlaying = !S.calPlaying; renderBottomBar(); } }),
          btn('Start (0µs)', { sm: true, onClick: () => { S.calPlaying = false; S.calFrameIdx = 0; sTau.set(0); } }),
          btn('Jump to π-Pulse', { sm: true, onClick: () => { S.calPlaying = false; S.calFrameIdx = S.calData.midStep || 80; sTau.set(S.calFrameIdx); } }),
          btn('Echo Peak', { sm: true, onClick: () => { S.calPlaying = false; S.calFrameIdx = maxF; sTau.set(maxF); } }),
          sTau.el);
      } else if (S.mode === 'experiments' && S.physId === 'tdse_solver') {
        liveHud.calSlider = null;
        const sSpd = sliderRow('Sim Speed', 0.25, 2.5, 0.25, S.tdseSpeed, (v) => `${v.toFixed(2)}×`, (v) => { S.tdseSpeed = v; });
        sSpd.el.style.flex = '0 1 140px';
        mount(bottomBar,
          btn(S.tdsePlaying ? '❚❚ Pause' : '▶ Evolve ψ', { sm: true, kind: 'primary', onClick: () => { S.tdsePlaying = !S.tdsePlaying; renderBottomBar(); } }),
          btn('Step +Δt', { sm: true, onClick: () => { S.tdsePlaying = false; tdseSolver.step(0.04, 2); renderBottomBar(); } }),
          btn('Measure Collapse!', { sm: true, onClick: () => { const xHit = tdseSolver.measureCollapse(); toast(`Born position collapse at x = ${xHit}!`, 'ok'); } }),
          btn('Reset ψ(x,0)', { sm: true, onClick: () => { tdseSolver.reset(S.tdsePot, { v0: S.tdseV0, width: S.tdseW, k0: S.tdseK0 }); } }),
          btn(S.tdseView === 'solid' ? 'Switch → Spacetime 3D' : 'Switch → Solid Barrier 3D', { sm: true, onClick: () => { S.tdseView = S.tdseView === 'solid' ? 'spacetime' : 'solid'; stage.camera.setPreset(S.tdseView === 'spacetime' ? 0.55 : 0.22, S.tdseView === 'spacetime' ? 0.52 : 0.36, S.tdseView === 'spacetime' ? 8.8 : 9.4, [0, -0.1, 0.15]); renderChrome(); } }),
          sSpd.el);
      } else {
        liveHud.calSlider = null;
        mount(bottomBar,
          h('span', { class: 'small muted' }, 'Real-Time Numerical 3D Physics · Drag to orbit · Shift+Drag to pan · Scroll to zoom · Space Play/Pause · R Reset.'),
          h('span', { class: 'small right mono muted' }, stage.hasWebGL ? 'WebGL2 Dual-Shader + Numerical Solvers (Offline)' : 'Software 3D Canvas (Offline)'));
      }
    }

    function renderOverlay() {
      const badges = [];
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        const sp = SUPERPOSITION_PRESETS.find((x) => x.id === S.superId);
        badges.push(h('span', { class: 'q3d-badge' }, sp && sp.a ? `${elObj.Z} ${elObj.sym} · ψ Superposition: ${sp.name}` : `VIEW ${(elObj.radiusPm / 50).toFixed(1)}×10⁻¹⁰ m · ${elObj.Z} ${elObj.sym} ${orbitalName(S.n, S.l, S.m)}`));
        badges.push(h('span', { class: 'q3d-badge' }, `T = ${S.atomTempK < 1 ? `${Math.round(S.atomTempK * 1000)} mK` : `${Math.round(S.atomTempK)} K`} · B = ${S.bFieldT} T`));
      } else if (S.mode === 'bonding') {
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        badges.push(h('span', { class: 'q3d-badge' }, `${S.mdRunning ? 'VERLET MD · ' : S.reactionPlaying ? 'REACTION · ' : ''}${bp.preset.name} · R = ${bp.R.toFixed(2)} Å · E = ${bp.energyEv} eV`));
      } else if (S.mode === 'gates') {
        badges.push(h('span', { class: 'q3d-badge' }, `${S.circuit.name} · ${getHardwareProfile(S.hwId).name.split('(')[0].trim()} · F=${((S.metrics?.fidelity ?? 1) * 100).toFixed(1)}%`));
      } else if (S.mode === 'experiments') {
        const ex = PHYSICS_EXPERIMENTS.find((x) => x.id === S.physId);
        badges.push(h('span', { class: 'q3d-badge' }, ex ? ex.name : 'Quantum Experiment 3D'));
      } else {
        badges.push(h('span', { class: 'q3d-badge' }, `SCALE 10^(${S.scaleExp.toFixed(1)}) m · Powers-of-10 → Planck Dive`));
      }
      mount(overlayTop, ...badges);
    }

    function renderChrome() { renderHead(); renderCamDock(); renderLeftDock(); renderRightDock(); renderBottomBar(); renderOverlay(); }

    // ── Direct 3D Gate Picking & Hover on Optical Bench ─────────────────────
    let lastBenchHits = null;
    function findHitGate(rx, ry) {
      if (!lastBenchHits || !lastBenchHits.gateHits.length) return null;
      let best = null, bestZ = Infinity;
      for (const gh of lastBenchHits.gateHits) if (Math.hypot(rx - gh.x, ry - gh.y) <= gh.r && gh.z < bestZ) { best = gh; bestZ = gh.z; }
      return best;
    }
    function findHitRail(rx, ry) {
      if (!lastBenchHits || !lastBenchHits.railHits.length) return null;
      let best = null, bestD = 16;
      for (const rh of lastBenchHits.railHits) {
        const vx = rh.x2 - rh.x1, vy = rh.y2 - rh.y1, l2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((rx - rh.x1) * vx + (ry - rh.y1) * vy) / l2));
        const d = Math.hypot(rx - (rh.x1 + t * vx), ry - (rh.y1 + t * vy));
        if (d < bestD) { bestD = d; best = rh; }
      }
      return best;
    }
    stage.onHover = (rx, ry) => {
      if (S.mode !== 'gates' || S.benchView !== 'bench') { S.hoveredOpIdx = -1; return false; }
      const hit = findHitGate(rx, ry);
      S.hoveredOpIdx = hit ? hit.opIndex : -1;
      return Boolean(hit || findHitRail(rx, ry));
    };
    stage.onPick = (rx, ry, button, shift) => {
      if (S.mode !== 'gates' || S.benchView !== 'bench') return;
      const hit = findHitGate(rx, ry);
      if (hit) {
        if (button === 2 || shift) deleteGateAt(hit.opIndex);
        else {
          S.benchPlaying = false; S.selectedOpIdx = hit.opIndex; S.stepIdx = hit.opIndex + 1; S.collapsedBits = null;
          const cur = S.sim.steps[S.stepIdx];
          S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
          S.metrics = computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
          renderChrome();
        }
        return;
      }
      const rail = findHitRail(rx, ry);
      if (rail) { S.targetQ = rail.qubit; S.selectedOpIdx = -1; renderChrome(); toast(`Selected Target Rail q[${rail.qubit}].`, 'ok'); }
      else if (S.selectedOpIdx >= 0) { S.selectedOpIdx = -1; renderRightDock(); }
    };

    // ── Main 60 FPS Numerical Physics + Dual-Shader WebGL2 Loop ─────────────
    let rafId = 0, lastTs = performance.now(), animT = 0, disposed = false, uiTick = 0;

    function drawFrame(ts) {
      if (disposed) return;
      const dt = Math.max(0, Math.min(0.05, (ts - lastTs) / 1000));
      lastTs = ts;
      if (bodyGrid.hidden) { rafId = requestAnimationFrame(drawFrame); return; }
      stage.camera.stepLerp(dt);
      if (S.playing) animT += dt;
      uiTick++;

      if (S.mode === 'atoms') {
        rebuildAtomCloud();
        const elObj = getElement(S.z);
        const th = computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField);
        const sp = SUPERPOSITION_PRESETS.find((x) => x.id === S.superId);
        const morphVal = sp && sp.a ? (0.5 - 0.5 * Math.cos(animT * sp.omega)) : 0;
        const photonAge = S.photonPulse ? (performance.now() / 1000) - S.photonPulse.t0 : 99;
        const pulseGlow = photonAge < 1.6 ? Math.sin((photonAge / 1.6) * Math.PI) : 0;
        const flowSpeed = (S.m !== 0 ? Math.sign(S.m) * 0.95 : 0.42) + S.bFieldT * 0.14;
        const { pal } = stage.beginFrame({ pointScale: 70, time: animT, jitter: th.jitter * 0.55, flow: flowSpeed, morph: morphVal, pulse: pulseGlow, fresnel: 0.9, meshSwirl: 0.28 + S.bFieldT * 0.05 });
        stage.axes3D(3.15, pal);
        const jx = S.playing ? Math.sin(animT * 24) * th.jitter * 0.16 : 0;
        const jy = S.playing ? Math.cos(animT * 19) * th.jitter * 0.16 : 0;
        const jz = S.playing ? Math.sin(animT * 29) * th.jitter * 0.16 : 0;
        if (S.renderStyle === 'bohr') {
          elObj.config.shells.slice(0, 4).forEach((sh, idx) => {
            const rad = 0.8 + idx * 0.62;
            stage.ring3D([jx, jy, jz], rad, 'y', pal.primary, 1.5);
            for (let k = 0; k < Math.min(8, sh.count); k++) {
              const a = animT * (2.2 / (idx + 1)) + (k / Math.min(8, sh.count)) * Math.PI * 2;
              stage.sphere3D([jx + Math.cos(a) * rad, jy, jz + Math.sin(a) * rad], 0.095, pal.teal, { glow: true });
            }
          });
        }
        if (nucleusCacheZ !== elObj.Z) { nucleusCache = nucleusParticles(elObj.Z, elObj.mass); nucleusCacheZ = elObj.Z; }
        for (const p of nucleusCache) stage.sphere3D([p.pos[0] + jx, p.pos[1] + jy, p.pos[2] + jz], 0.085, p.isProton ? pal.danger : pal.primary);
        const spinAng = animT * (1.8 + S.bFieldT * 0.9);
        const sTip = [jx + 0.55 * Math.cos(spinAng), jy + 1.15, jz + 0.55 * Math.sin(spinAng)];
        stage.line3D([jx, jy, jz], sTip, pal.warning, 2.4); stage.sphere3D(sTip, 0.07, pal.warning, { glow: true });
        if (S.bFieldT > 0.2) {
          for (const side of [-1, 1]) {
            const loopPts = [];
            for (let a = -1.4; a <= 1.4; a += 0.2) loopPts.push([side * (1.2 + 2.6 * Math.cos(a) ** 2 * 0.7), Math.sin(a) * 2.9, 0]);
            stage.curve3D(loopPts, pal.purple, 1.5, [6, 5]);
          }
          stage.label3D([2.55, 2.75, 0], `B = ${S.bFieldT} T · Larmor ${(13.996 * S.bFieldT).toFixed(1)} GHz`, pal.purple, { size: 10.5, bold: true });
        }
        if (S.photonPulse) {
          if (photonAge > 2.2) S.photonPulse = null;
          else stage.photonWave3D([-4.2 + photonAge * 3.8, 0, 0], [1, 0, 0], 1.7, S.photonPulse.color, animT, `γ (${S.photonPulse.nm} nm)`);
        }
      } else if (S.mode === 'bonding') {
        if (S.mdRunning && S.playing) {
          S.mdInfo = mdSim.step(0.04, S.bondTempK);
          S.bondR = S.mdInfo.R;
          if (uiTick % 12 === 0) { renderRightDock(); renderOverlay(); }
        } else if (S.reactionPlaying && S.playing) {
          const rx = CHEMICAL_REACTIONS.find((x) => x.id === S.reactionId) || CHEMICAL_REACTIONS[0];
          S.reactionProg = (S.reactionProg + dt * 0.22) % 1.35;
          const pC = Math.min(1, S.reactionProg);
          S.bondR = rx.rStart + (rx.rEnd - rx.rStart) * (pC * pC * (3 - 2 * pC));
          if (Math.abs(S.reactionProg - 0.92) < 0.025 && !S.photonPulse) S.photonPulse = { t0: performance.now() / 1000, nm: 450, color: '#22d3ee' };
        }
        rebuildBondCloud();
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        const { pal } = stage.beginFrame({ pointScale: 70, time: animT, jitter: 0.015 + bp.vibAmp * 0.22, flow: 0.35, morph: bondMorphReady ? Math.min(1, S.reactionProg) : 0, pulse: S.photonPulse ? 0.8 : 0 });
        stage.floorGrid(-2.3, 6, 1.2, pal);
        const vib = S.playing && !S.mdRunning ? Math.sin(animT * (6 + S.bondTempK / 220)) * bp.vibAmp * 0.28 : 0;
        const halfSep = Math.min(2.6, S.bondR * 1.05);
        const ctrs = bp.preset.atoms.length === 2 ? [[-halfSep, 0, 0], [halfSep, 0, 0]] : (bondCache ? bondCache.centers : [[-1, 0, 0], [1, 0, 0]]);
        ctrs.forEach((c, idx) => {
          const sign = c[0] < 0 ? -1 : c[0] > 0 ? 1 : 0;
          const pos = [c[0] + sign * vib, c[1], c[2]];
          const sym = bp.preset.atoms[idx] || 'H';
          const col = sym === 'O' ? pal.danger : sym === 'C' ? pal.muted : sym === 'Na' ? pal.purple : sym === 'Cl' ? pal.success : pal.primary;
          stage.sphere3D(pos, sym === 'H' ? 0.22 : 0.32, col, { glow: true });
          stage.label3D([pos[0], pos[1] + 0.56, pos[2]], sym, pal.text, { bold: true, size: 12 });
        });
        if (ctrs.length === 2) {
          stage.line3D([ctrs[0][0] - vib, 0, 0], [ctrs[1][0] + vib, 0, 0], bp.dissociated ? pal.danger : pal.success, 2.2, [5, 4]);
          stage.label3D([0, -1.68, 0], `R = ${bp.R.toFixed(2)} Å · E = ${bp.energyEv} eV · F = ${S.mdInfo.forceEvA} eV/Å`, bp.dissociated ? pal.danger : pal.success, { bold: true });
        }
        if (S.photonPulse) {
          const age = (performance.now() / 1000) - S.photonPulse.t0;
          if (age > 2.2) S.photonPulse = null;
          else stage.photonWave3D([-3.8 + age * 3.6, 1.3 - age * 0.55, 0], [1, -0.2, 0], 1.6, S.photonPulse.color, animT, 'hν Photon');
        }
      } else if (S.mode === 'gates') {
        const maxS = Math.max(0, S.sim.steps.length - 1);
        if (S.benchPlaying && S.playing && maxS > 0) {
          S.stepFloat += dt * 0.95 * S.benchSpeed;
          if (S.stepFloat >= maxS) { S.stepFloat = maxS; S.benchPlaying = false; renderBottomBar(); }
          const newIdx = Math.min(maxS, Math.round(S.stepFloat));
          if (newIdx !== S.stepIdx) {
            S.stepIdx = newIdx;
            const cur = S.sim.steps[S.stepIdx];
            S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
            S.metrics = computeDecisionMetrics(cur.state, S.sim.n, activeHwProfile(), S.sim.ops.slice(0, S.stepIdx));
            renderRightDock(); renderOverlay();
          }
        } else {
          S.stepFloat += (S.stepIdx - S.stepFloat) * Math.min(1, dt * 7.5);
        }
        if (S.followReg && S.benchView === 'bench' && maxS > 0) {
          const cols = Math.max(4, Math.min(20, S.sim.ops.length + 1));
          const benchLen = Math.max(7.6, cols * 0.88);
          const targetX = -benchLen / 2 + 0.65 + (S.stepFloat - 0.5) * ((benchLen - 1.6) / Math.max(1, S.sim.ops.length));
          stage.camera.target[0] += (targetX - stage.camera.target[0]) * Math.min(1, dt * 4);
        }
        if (S.benchView === 'bench') {
          lastBenchHits = drawOpticalBench3D(stage, S.sim, S.stepFloat, animT, S.collapsedBits, S.zones, { selectedOpIdx: S.selectedOpIdx, hoveredOpIdx: S.hoveredOpIdx, targetQ: S.targetQ });
        } else if (S.benchView === 'qsphere') {
          lastBenchHits = null; drawQSphere3D(stage, S.sim, S.stepIdx);
        } else if (S.benchView === 'city') {
          lastBenchHits = null; drawStateCity3D(stage, S.sim, S.stepIdx, S.metrics);
        } else {
          lastBenchHits = null; rebuildWignerMesh();
          drawWigner3D(stage, S.wigData, `Circuit Wigner (Loss ${((1 - (S.metrics?.cohVis ?? 1)) * 100).toFixed(0)}%)`, animT);
        }
      } else if (S.mode === 'experiments') {
        let out = null;
        if (S.physId === 'hahn_echo') {
          if (S.playing && S.calPlaying && S.calData) {
            S.calFrameIdx = (S.calFrameIdx + dt * 22) % S.calData.frames.length;
          }
          const fIdx = Math.floor(S.calFrameIdx);
          out = drawCalibration3D(stage, S.calData, fIdx, animT);
          if (uiTick % 3 === 0 && S.calData) {
            if (liveHud.calCv) renderCalibrationOscilloscopeCanvas(liveHud.calCv, S.calData, fIdx, stage.isDarkTheme());
            const fr = S.calData.frames[Math.min(S.calData.frames.length - 1, fIdx)];
            if (fr) {
              if (liveHud.calTauEl) liveHud.calTauEl.textContent = `${fr.t.toFixed(1)} µs`;
              if (liveHud.calCohEl) liveHud.calCohEl.textContent = `${(fr.coherence * 100).toFixed(1)}%`;
              if (liveHud.calSigEl) liveHud.calSigEl.textContent = `${(fr.signal * 100).toFixed(1)}%`;
              if (liveHud.calSlider && S.calPlaying) liveHud.calSlider.set(fIdx);
            }
          }
        } else if (S.physId === 'tdse_solver') {
          if (S.playing && S.tdsePlaying) tdseSolver.step(0.03 * S.tdseSpeed, 2);
          out = drawTDSE3D(stage, tdseSolver, animT, S.tdseView);
          if (uiTick % 3 === 0 && out && out.obs) {
            const obs = out.obs;
            if (liveHud.tdsePosCv) renderTDSEOscilloscopeCanvas(liveHud.tdsePosCv, tdseSolver, obs, stage.isDarkTheme());
            if (liveHud.tdseMomCv) renderTDSEMomentumCanvas(liveHud.tdseMomCv, tdseSolver, obs, stage.isDarkTheme());
            if (liveHud.tdseVals) {
              liveHud.tdseVals.vNorm.textContent = String(obs.norm);
              liveHud.tdseVals.vEnergy.textContent = `${obs.energyMean} (V₀=${S.tdseV0})`;
              liveHud.tdseVals.vXP.textContent = `${obs.xMean} / ${obs.pMean}`;
              liveHud.tdseVals.vHeis.textContent = `${obs.heisenberg} (≥ 0.500)`;
              liveHud.tdseVals.vT.textContent = `${(obs.transmission * 100).toFixed(1)}%`;
              liveHud.tdseVals.vR.textContent = `${(obs.reflection * 100).toFixed(1)}%`;
            }
          }
        } else if (S.physId === 'wigner_3d') {
          rebuildWignerMesh();
          const ws = WIGNER_STATES.find((w) => w.id === S.wigState);
          out = drawWigner3D(stage, S.wigData, ws ? ws.name : S.wigState, animT);
        } else {
          out = drawPhysicsExperiment3D(stage, S.physId, { detectorOn: S.physDetector, analyzerDeg: S.physAngle, phaseDeg: S.physPhase, tempK: S.physTempK, eveOn: S.physEve }, animT);
        }
        if (out && out.metric !== S.physMetric) {
          S.physMetric = out.metric;
          const narr = rightDock.querySelector('.q3d-narr');
          if (narr) narr.textContent = S.physMetric;
        }
      } else {
        if (S.scaleDivePlaying && S.playing) { S.scaleExp -= dt * 3.8; if (S.scaleExp < -35) S.scaleExp = 0; renderOverlay(); }
        drawScaleExplorer3D(stage, S.scaleExp, animT);
      }

      rafId = requestAnimationFrame(drawFrame);
    }

    const onResize = () => stage.resize();
    const onTheme = () => { cloudCacheKey = ''; bondCacheKey = ''; wignerCacheKey = ''; if (S.mode === 'atoms') rebuildAtomCloud(); if (S.mode === 'bonding') rebuildBondCloud(); };
    const onKey = (e) => {
      if (bodyGrid.hidden || e.defaultPrevented || e.target?.closest?.('input, textarea, select, button, a, [contenteditable]')) return;
      if (e.key === ' ') { e.preventDefault(); S.playing = !S.playing; renderHead(); }
      else if (e.key.toLowerCase() === 'r') stage.camera.setPreset(0.62, 0.36, 8.5, [0, 0, 0]);
      else if (S.mode === 'gates' && (e.key === 'Delete' || e.key === 'Backspace') && S.selectedOpIdx >= 0) { e.preventDefault(); deleteGateAt(S.selectedOpIdx); }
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
      window.removeEventListener('resize', onResize);
      window.removeEventListener('sq-theme', onTheme);
      window.removeEventListener('keydown', onKey);
      research?.dispose();
      studies?.dispose();
      stage.dispose();
    };
  },
};
