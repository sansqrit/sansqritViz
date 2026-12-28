/**
 * public/app/pages/quantum3d.js — Dynamic 60 FPS 3D Quantum & Atomic Lab (#/quantum3d)
 *
 * Uses Sansqrit Visual's native light & dark design tokens (app.css).
 * Powered by zero-dependency WebGL2 dual shaders (Live GPU probability-current + thermal
 * particle shader & Lit 3D Fresnel Glass harmonic mesh shader) + 2D HUD overlay.
 */

import { h, btn, tag, modal, toast, css, mount } from '../ui.js';
import { Stage3D, buildSphericalHarmonicMesh } from '../q3d/webgl_engine.js';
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
} from '../q3d/experiments_3d.js';

css('quantum3d', `
.q3d-root{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--bg);color:var(--text)}
.q3d-head{display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--border);background:var(--bg2);flex-wrap:wrap}
.q3d-tabs{display:flex;gap:4px;flex-wrap:wrap}
.q3d-tab{height:30px;padding:0 11px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:600 12px var(--font);cursor:pointer}
.q3d-tab:hover{border-color:var(--primary)}
.q3d-tab.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-body{flex:1;min-height:0;display:grid;grid-template-columns:272px minmax(0,1fr) 298px;overflow:hidden}
.q3d-body.left-collapsed{grid-template-columns:0 minmax(0,1fr) 298px}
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
.q3d-sec-h{font:700 11px var(--font);text-transform:uppercase;letter-spacing:.05em;color:var(--text2);margin-bottom:6px;display:flex;align-items:center;justify-content:space-between;gap:6px}
.q3d-pills{display:flex;gap:4px;flex-wrap:wrap}
.q3d-pill{padding:3px 8px;border-radius:var(--r1);border:1px solid var(--border2);background:var(--bg);color:var(--text);font:600 11.5px var(--font);cursor:pointer}
.q3d-pill:hover{border-color:var(--primary)}
.q3d-pill.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-slider{display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--text2)}
.q3d-slider-top{display:flex;justify-content:space-between;align-items:center}
.q3d-slider-top strong{color:var(--text);font-family:var(--mono);font-size:11.5px}
.q3d-slider input[type=range]{width:100%;accent-color:var(--primary);cursor:pointer}
.q3d-el-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;max-height:132px;overflow:auto;padding-right:2px}
.q3d-el-tile{padding:4px 2px;border-radius:var(--r1);border:1px solid var(--border);background:var(--bg);color:var(--text);cursor:pointer;text-align:center;line-height:1.15}
.q3d-el-tile:hover{border-color:var(--primary)}
.q3d-el-tile.active{background:var(--primary-tint2);border-color:var(--primary);color:var(--primary);font-weight:700}
.q3d-ptable{display:grid;grid-template-columns:repeat(18,minmax(34px,1fr));gap:3px;overflow:auto;padding:4px 0}
.q3d-pt-cell{padding:4px 2px;border-radius:4px;border:1px solid var(--border);text-align:center;cursor:pointer;line-height:1.1;background:var(--bg);color:var(--text)}
.q3d-pt-cell:hover{border-color:var(--primary);transform:scale(1.06)}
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
.q3d-ribbon{display:flex;flex-wrap:wrap;gap:3px;max-height:84px;overflow-y:auto;padding:4px 0;max-width:100%}
.q3d-step-chip{padding:2px 6px;border-radius:4px;border:1px solid var(--border);font:600 11px var(--mono);background:var(--bg);color:var(--text2);cursor:pointer;white-space:nowrap;flex:none}
.q3d-step-chip.active{background:var(--primary);color:var(--on-brand);border-color:var(--primary)}
.q3d-hist{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.q3d-hist-row{display:grid;grid-template-columns:46px 1fr 44px;gap:6px;align-items:center;font:11px var(--mono)}
.q3d-hist-track{height:10px;border-radius:4px;background:var(--bg3);overflow:hidden}
.q3d-hist-fill{height:100%;background:var(--primary);border-radius:4px}
.q3d-narr{padding:8px 10px;border-radius:var(--r1);border-left:3px solid var(--primary);background:var(--primary-tint);font-size:12px;line-height:1.45;color:var(--text);overflow-wrap:anywhere}
.q3d-pin-list{display:flex;flex-direction:column;gap:4px;max-height:120px;overflow:auto;font:11px var(--mono)}
.q3d-grot-rung{display:flex;align-items:center;justify-content:space-between;padding:2px 6px;border-radius:4px;font:11px var(--mono);cursor:pointer;border:1px solid transparent}
.q3d-grot-rung:hover,.q3d-grot-rung.active{background:var(--primary-tint2);border-color:var(--primary)}
@media(max-width:1120px){.q3d-body{grid-template-columns:236px minmax(0,1fr) 256px}}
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

// Standard 18-column periodic table coordinates for modal picker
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
      mode: params.mode || (params.from ? 'gates' : 'atoms'),
      backdrop: 'auto',
      playing: !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      leftOpen: true,
      rightOpen: true,
      rightTab: 'props',
      pins: [],
      // Mode 1: Atoms & Orbitals
      z: 11, n: 3, l: 2, m: 0,
      elQuery: '',
      renderStyle: 'hybrid', // 'hybrid' (Cloud + Fresnel Glass) | 'phase' | 'glass' | 'heat' | 'cloud' | 'bohr'
      superId: 'none', // 'none' | 'dipole' | 'quad' | 'current' | 'd_beat'
      cutaway: false,
      particleCount: 15000,
      pointSize: 1.0,
      atomTempK: 300,
      bFieldT: 2.0,
      eField: 0,
      photonPulse: null,
      // Mode 2: Bonding & Live Reactions
      bondId: 'h2_sigma',
      bondR: 0.74,
      bondTempK: 300,
      reactionPlaying: false,
      reactionId: 'h2_form',
      reactionProg: 1.0, // 0 (separated) -> 1 (bonded)
      // Mode 3: 3D Gate Optical Bench (Smooth Continuous Glide!)
      benchView: 'bench', // 'bench' | 'qsphere' | 'city'
      expId: 'grover2',
      circuit: null,
      circuitSource: 'Experiment Preset',
      zones: CIRCUIT_EXPERIMENTS[0].zones,
      sim: null,
      stepIdx: 0,
      stepFloat: 0, // Continuously interpolated float position for smooth 3D glide!
      benchPlaying: false,
      benchSpeed: 1.0,
      followReg: false,
      gateTempK: 0.015,
      gateNoise: 0.0,
      targetQ: 0,
      ctrlQ: 1,
      gateAngleDeg: 90,
      selectedOpIdx: -1,
      hoveredOpIdx: -1,
      armedGate: null, // Optional: arm a gate to click-drop directly onto any 3D qubit rail!
      collapsedBits: null,
      shotsCounts: null,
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
      // Mode 5: Scale Explorer (-35 to 0)
      scaleExp: -10,
      scaleDivePlaying: false,
    };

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

    function recomputeCircuit(jumpToEnd = false) {
      try {
        S.sim = evaluateCircuitSteps(svMod, S.circuit, S.gateTempK, S.gateNoise);
        const maxS = S.sim.steps.length - 1;
        S.stepIdx = jumpToEnd ? maxS : Math.min(S.stepIdx, maxS);
        if (jumpToEnd) S.stepFloat = Math.max(0, maxS - 1); // Smooth glide into the new gate!
        else S.stepFloat = Math.min(S.stepFloat, maxS);
        S.collapsedBits = null;
        const cur = S.sim.steps[S.stepIdx];
        S.shotsCounts = sampleShotsFromProbs(cur.probs, S.sim.n, 1024, 42 + S.stepIdx);
      } catch (e) {
        toast(`Circuit evaluation note: ${e.message}`, 'err');
      }
    }
    recomputeCircuit(true);

    // ── DOM Shell (100% Sansqrit Native Theme) ──────────────────────────────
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
    let cloudCacheKey = '';
    let bondCache = null;
    let bondCacheKey = '';
    let bondMorphReady = false;
    let nucleusCache = null;
    let nucleusCacheZ = -1;

    function rebuildAtomCloud() {
      const key = `${S.z}|${S.n}|${S.l}|${S.m}|${S.renderStyle}|${S.superId}|${S.cutaway}|${S.particleCount}|${S.pointSize}|${Math.round(S.atomTempK / 50)}|${S.eField}|${stage.isDarkTheme()}`;
      if (key === cloudCacheKey) return;
      cloudCacheKey = key;
      stage.clearMesh();
      stage.clearParticles();

      if (S.renderStyle === 'bohr') return;

      // Upload Lit 3D Fresnel Glass Spherical Harmonic Mesh for 'glass' or 'hybrid'!
      if ((S.renderStyle === 'glass' || S.renderStyle === 'hybrid') && S.superId === 'none') {
        const mesh = buildSphericalHarmonicMesh((th, ph) => realSphericalHarmonic(S.l, S.m, th, ph), 2.55, stage.isDarkTheme(), S.cutaway);
        stage.setMesh(mesh.data, mesh.count);
      }

      if (S.renderStyle === 'glass' && S.superId === 'none') return;

      // Two-Orbital Live GPU Quantum Superposition Morph!
      const sp = SUPERPOSITION_PRESETS.find((x) => x.id === S.superId);
      if (sp && sp.a && sp.b) {
        const cA = sampleOrbitalCloud({ n: sp.a[0], l: sp.a[1], m: sp.a[2], count: S.particleCount, style: 'phase', cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK, eField: S.eField, dark: stage.isDarkTheme(), seed: 42 });
        const cB = sampleOrbitalCloud({ n: sp.b[0], l: sp.b[1], m: sp.b[2], count: S.particleCount, style: 'phase', cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK, eField: S.eField, dark: stage.isDarkTheme(), seed: 108 });
        const morph = packMorphClouds(cA, cB);
        stage.setParticles(morph.packed, morph.count, 12);
      } else {
        const cloud = sampleOrbitalCloud({
          n: S.n, l: S.l, m: S.m, count: S.particleCount,
          style: S.renderStyle === 'hybrid' ? 'phase' : S.renderStyle,
          cutaway: S.cutaway, pointSize: S.pointSize, tempK: S.atomTempK,
          eField: S.eField, dark: stage.isDarkTheme(),
        });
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
        bondCache = cEq;
        bondMorphReady = true;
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
          type: 'button', class: `q3d-pill${heatmap === id ? ' active' : ''}`,
          onclick: () => { heatmap = id; renderPT(); },
        }, lbl));
        const grid = h('div', { class: 'q3d-ptable' });
        for (const e of ELEMENTS) {
          const [row, col] = ptCoords(e.Z);
          let bg = '';
          if (heatmap === 'en') bg = e.en ? `hsla(${Math.round(220 - e.en * 48)},78%,46%,0.28)` : 'transparent';
          else if (heatmap === 'radiusPm') bg = `hsla(${Math.round(210 - (e.radiusPm / 350) * 180)},75%,48%,0.28)`;
          else if (heatmap === 'ieEv') bg = `hsla(${Math.round(260 - (e.ieEv / 25) * 200)},75%,48%,0.28)`;
          else bg = e.Z === S.z ? 'var(--primary-tint2)' : '';
          const cell = h('button', {
            type: 'button', class: 'q3d-pt-cell',
            style: `grid-row:${row};grid-column:${col};${bg ? `background:${bg};` : ''}${e.Z === S.z ? 'border-color:var(--primary);font-weight:700' : ''}`,
            title: `${e.Z} ${e.name} (${e.config.text})`,
            onclick: () => {
              S.z = e.Z; S.n = Math.min(5, e.config.valenceN); S.l = Math.min(S.n - 1, e.config.valenceL); S.m = 0; S.superId = 'none';
              document.querySelector('.modal-ov')?.remove();
              rebuildAtomCloud(); renderChrome();
            },
          }, h('div', { style: 'font-size:8.5px;opacity:.7' }, String(e.Z)), h('div', { style: 'font-size:11.5px;font-weight:700' }, e.sym));
          grid.appendChild(cell);
        }
        mount(wrap, h('div', { class: 'q3d-pills', style: 'margin-bottom:8px' }, ...pills), grid);
      };
      renderPT();
      modal({ title: 'Interactive Periodic Table — All 118 Elements', wide: true, body: wrap, actions: [{ label: 'Close' }] });
    }

    const MODES = [
      ['atoms', '1. Atoms & Orbitals'],
      ['bonding', '2. Bonding & Reactions'],
      ['gates', '3. 3D Gate Bench'],
      ['experiments', '4. Quantum Experiments'],
      ['scale', '5. Scale & Planck Dive'],
    ];

    function setMode(m) {
      S.mode = m;
      S.benchPlaying = false;
      S.reactionPlaying = false;
      S.scaleDivePlaying = false;
      stage.clearParticles();
      stage.clearMesh();
      if (m === 'atoms') { stage.camera.setPreset(0.65, 0.32, 7.4); cloudCacheKey = ''; rebuildAtomCloud(); }
      else if (m === 'bonding') { stage.camera.setPreset(0.42, 0.28, 7.2); bondCacheKey = ''; rebuildBondCloud(); }
      else if (m === 'gates') { stage.camera.setPreset(0.52, 0.44, 9.4); S.benchPlaying = true; S.stepFloat = 0; S.stepIdx = 0; }
      else if (m === 'experiments') { stage.camera.setPreset(0.45, 0.42, 9.4); }
      else if (m === 'scale') { stage.camera.setPreset(0.68, 0.42, 7.2); }
      renderChrome();
    }

    function importFromComposer() {
      const draft = ctx.store.get('composer.draft', null) || ctx.store.get('handoff', null)?.circuit;
      if (!draft || !draft.ops) { toast('No saved Circuit Composer draft found yet — build a circuit in Composer first!', 'warn'); return; }
      S.circuit = { name: draft.name || 'Composer Circuit', qubits: Math.max(1, Math.min(6, draft.qubits || 3)), clbits: draft.clbits || draft.qubits || 3, ops: (draft.ops || []).map((o) => ({ ...o })) };
      S.zones = [];
      S.circuitSource = 'Imported from Circuit Composer';
      S.mode = 'gates';
      recomputeCircuit(true);
      S.benchPlaying = true; S.stepFloat = 0; S.stepIdx = 0;
      renderChrome();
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
      if (gateId === 'rx' || gateId === 'ry' || gateId === 'rz') {
        return { gate: gateId, qubits: [tq], params: [angRad] };
      }
      return { gate: gateId, qubits: [tq] };
    }

    function appendGate3D(gateId, tqOverride = null) {
      const op = buildGateOp(gateId, tqOverride);
      if (!op) return;
      let insertAt = S.circuit.ops.length;
      if (S.selectedOpIdx >= 0 && S.selectedOpIdx < S.circuit.ops.length) {
        insertAt = S.selectedOpIdx + 1;
        S.circuit.ops.splice(insertAt, 0, op);
      } else {
        S.circuit.ops.push(op);
      }
      S.zones = [];
      S.circuitSource = 'Custom 3D Circuit';
      S.benchPlaying = false;
      S.selectedOpIdx = insertAt;
      recomputeCircuit(false);
      S.stepIdx = insertAt + 1;
      S.stepFloat = Math.max(0, insertAt);
      S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx);
      renderChrome();
    }

    function deleteGateAt(idx) {
      if (idx < 0 || idx >= S.circuit.ops.length) return;
      const removed = S.circuit.ops.splice(idx, 1)[0];
      S.zones = [];
      S.circuitSource = 'Custom 3D Circuit';
      S.benchPlaying = false;
      if (S.selectedOpIdx === idx) S.selectedOpIdx = -1;
      else if (S.selectedOpIdx > idx) S.selectedOpIdx -= 1;
      recomputeCircuit(false);
      S.stepIdx = Math.min(S.stepIdx, S.sim.steps.length - 1);
      S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx);
      renderChrome();
      toast(`Removed #${idx + 1} ${removed.gate.toUpperCase()} gate from 3D bench.`, 'ok');
    }

    function moveGateAt(idx, delta) {
      const target = idx + delta;
      if (idx < 0 || target < 0 || idx >= S.circuit.ops.length || target >= S.circuit.ops.length) return;
      const [op] = S.circuit.ops.splice(idx, 1);
      S.circuit.ops.splice(target, 0, op);
      S.zones = [];
      S.selectedOpIdx = target;
      S.stepIdx = target + 1;
      recomputeCircuit(false);
      renderChrome();
    }

    function updateSelectedGate(mutator) {
      if (S.selectedOpIdx < 0 || S.selectedOpIdx >= S.circuit.ops.length) return;
      mutator(S.circuit.ops[S.selectedOpIdx]);
      S.zones = [];
      S.circuitSource = 'Custom 3D Circuit';
      recomputeCircuit(false);
      S.stepIdx = Math.min(S.selectedOpIdx + 1, S.sim.steps.length - 1);
      S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx);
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
      const items = [
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 8.2) }, 'Orbit'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.0, 1.38, 9.2) }, 'Top'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.0, 0.08, 8.2) }, 'Side'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 4.4) }, 'Zoom In'),
        h('button', { type: 'button', class: 'q3d-cam-btn', onclick: () => stage.camera.setPreset(0.62, 0.36, 8.5, [0, 0, 0]) }, 'Reset'),
      ];
      if (S.mode === 'gates') {
        items.unshift(h('button', {
          type: 'button', class: `q3d-cam-btn${S.followReg ? ' active' : ''}`,
          onclick: () => { S.followReg = !S.followReg; renderCamDock(); },
        }, S.followReg ? 'Follow: ON' : 'Follow Reg'));
      }
      mount(camDock, ...items);
    }

    function renderLeftDock() {
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        const searchIn = h('input', {
          class: 'input', type: 'search', value: S.elQuery, placeholder: 'Search 118 elements…',
          style: 'width:100%;margin-bottom:6px;height:28px',
          oninput: (e) => { S.elQuery = e.target.value; renderLeftDock(); },
        });
        const q = S.elQuery.trim().toLowerCase();
        const list = ELEMENTS.filter((e) => !q || e.sym.toLowerCase().includes(q) || e.name.toLowerCase().includes(q) || String(e.Z) === q);
        const grid = h('div', { class: 'q3d-el-grid' }, ...list.slice(0, 44).map((e) => h('button', {
          type: 'button', class: `q3d-el-tile${e.Z === S.z ? ' active' : ''}`,
          onclick: () => {
            S.z = e.Z; S.n = Math.min(5, e.config.valenceN); S.l = Math.min(S.n - 1, e.config.valenceL); S.m = 0; S.superId = 'none';
            rebuildAtomCloud(); renderChrome();
          },
        }, h('div', { style: 'font-size:9px;opacity:.7' }, String(e.Z)), h('div', { style: 'font-size:12px;font-weight:700' }, e.sym))));

        const nPills = [1, 2, 3, 4, 5].map((nv) => h('button', {
          type: 'button', class: `q3d-pill${S.n === nv && S.superId === 'none' ? ' active' : ''}`,
          onclick: () => { S.superId = 'none'; S.n = nv; S.l = Math.min(S.l, nv - 1); S.m = Math.max(-S.l, Math.min(S.l, S.m)); rebuildAtomCloud(); renderChrome(); },
        }, `n=${nv}`));
        const lChars = ['s', 'p', 'd', 'f'];
        const lPills = Array.from({ length: Math.min(4, S.n) }, (_, lv) => h('button', {
          type: 'button', class: `q3d-pill${S.l === lv && S.superId === 'none' ? ' active' : ''}`,
          onclick: () => { S.superId = 'none'; S.l = lv; S.m = Math.max(-lv, Math.min(lv, S.m)); rebuildAtomCloud(); renderChrome(); },
        }, `${lv}:${lChars[lv]}`));
        const mPills = Array.from({ length: 2 * S.l + 1 }, (_, i) => i - S.l).map((mv) => h('button', {
          type: 'button', class: `q3d-pill${S.m === mv && S.superId === 'none' ? ' active' : ''}`,
          onclick: () => { S.superId = 'none'; S.m = mv; rebuildAtomCloud(); renderChrome(); },
        }, `${mv >= 0 ? '+' : ''}${mv}`));

        const superSel = h('select', {
          class: 'input', style: 'width:100%;min-height:30px;padding:3px 6px;margin-top:6px',
          onchange: (e) => { S.superId = e.target.value; rebuildAtomCloud(); renderChrome(); },
        }, ...SUPERPOSITION_PRESETS.map((sp) => h('option', { value: sp.id, selected: sp.id === S.superId }, sp.name)));

        const spinBoxEls = elObj.config.boxes.map((sh) => h('div', { class: 'q3d-spin-row' },
          h('span', { style: 'font:700 11px var(--mono);min-width:24px;color:var(--text2)' }, sh.label),
          ...sh.spins.map((sp) => h('button', {
            type: 'button',
            class: `q3d-spin-box${S.n === Math.min(5, sh.n) && S.l === Math.min(3, sh.l) && S.m === sp.m ? ' active' : ''}`,
            onclick: () => { S.superId = 'none'; S.n = Math.min(5, sh.n); S.l = Math.min(3, Math.min(S.n - 1, sh.l)); S.m = Math.max(-S.l, Math.min(S.l, sp.m)); rebuildAtomCloud(); renderChrome(); },
          }, sp.up && sp.dn ? '↑↓' : sp.up ? '↑' : '·'))));

        const stylePills = [['hybrid', 'Glass + Cloud'], ['glass', 'Fresnel Glass'], ['phase', 'Phase +/−'], ['heat', 'Heatmap'], ['cloud', 'Point Cloud'], ['bohr', 'Bohr Orbits']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${S.renderStyle === id ? ' active' : ''}`,
          onclick: () => { S.renderStyle = id; rebuildAtomCloud(); renderChrome(); },
        }, lbl));

        const sPart = sliderRow('Particles', 4000, 26000, 1000, S.particleCount, (v) => `${(v / 1000).toFixed(0)}k`, (v) => { S.particleCount = v; rebuildAtomCloud(); });
        const sSize = sliderRow('Point Size', 0.6, 2.0, 0.1, S.pointSize, (v) => `${v.toFixed(1)}×`, (v) => { S.pointSize = v; rebuildAtomCloud(); });

        mount(leftDock,
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `${elObj.Z} ${elObj.name}`, btn('Table (118)', { sm: true, onClick: openPeriodicTableModal })),
            searchIn, grid),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `Orbital: ${orbitalName(S.n, S.l, S.m)} & ψ Superposition`),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...nPills),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...lPills),
            h('div', { class: 'q3d-pills' }, ...mPills),
            superSel),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Aufbau Spin-Orbital Boxes'), ...spinBoxEls),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, '3D WebGL Render Style'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...stylePills,
              h('button', { type: 'button', class: `q3d-pill${S.cutaway ? ' active' : ''}`, onclick: () => { S.cutaway = !S.cutaway; rebuildAtomCloud(); renderLeftDock(); } }, 'Cutaway Slice')),
            sPart.el, sSize.el));
      } else if (S.mode === 'bonding') {
        const bondBtns = BOND_PRESETS.map((b) => h('button', {
          type: 'button', class: `q3d-pill${S.bondId === b.id && !S.reactionPlaying ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => { S.reactionPlaying = false; S.bondId = b.id; S.bondR = b.rEq; rebuildBondCloud(); renderChrome(); },
        }, b.name));
        const rxBtns = CHEMICAL_REACTIONS.map((rx) => h('button', {
          type: 'button', class: `q3d-pill${S.reactionPlaying && S.reactionId === rx.id ? ' active' : ''}`, style: 'width:100%;text-align:left',
          onclick: () => {
            S.reactionId = rx.id; S.bondId = rx.bondId; S.reactionPlaying = true; S.reactionProg = 0;
            bondCacheKey = ''; rebuildBondCloud(); renderChrome();
            toast(`Animating 3D chemical reaction: ${rx.name}`, 'ok');
          },
        }, `▶ ${rx.name}`));
        const sR = sliderRow('Bond Distance R', 0.4, 3.4, 0.02, S.bondR, (v) => `${v.toFixed(2)} Å`, (v) => { S.reactionPlaying = false; S.bondR = v; rebuildBondCloud(); renderRightDock(); });
        const sT = sliderRow('Temperature T (Vibrate / Break)', 15, 5000, 15, S.bondTempK, (v) => `${v} K`, (v) => { S.bondTempK = v; rebuildBondCloud(); renderRightDock(); });
        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Live 3D Chemical Reactions'), h('div', { class: 'col', style: 'gap:4px' }, ...rxBtns)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Molecular Bonding & VSEPR'), h('div', { class: 'col', style: 'gap:4px' }, ...bondBtns)),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, 'Bond Distance & Photon'),
            sR.el, sT.el,
            btn('Fire Photon (Excite σ → σ*)', {
              sm: true, kind: 'primary',
              onClick: () => {
                S.reactionPlaying = false;
                S.photonPulse = { t0: performance.now() / 1000, nm: 486, color: '#22d3ee' };
                if (S.bondId === 'h2_sigma') { S.bondId = 'h2_anti'; rebuildBondCloud(); renderChrome(); toast('Photon absorbed! Excited H₂ from σ bonding to repulsive σ* antibonding.', 'ok'); }
                else toast('3D EM photon wave packet fired at molecule!', 'ok');
              },
            })));
      } else if (S.mode === 'gates') {
        const viewPills = [['bench', '3D Bench'], ['qsphere', '3D Q-Sphere'], ['city', '3D State City']].map(([id, lbl]) => h('button', {
          type: 'button', class: `q3d-pill${S.benchView === id ? ' active' : ''}`,
          onclick: () => { S.benchView = id; renderChrome(); },
        }, lbl));

        const expSelect = h('select', {
          class: 'input', style: 'width:100%;height:32px;padding:0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis',
          onchange: (e) => {
            const ex = CIRCUIT_EXPERIMENTS.find((x) => x.id === e.target.value);
            if (!ex) return;
            S.expId = ex.id;
            S.zones = ex.zones || [];
            S.circuit = { name: ex.name, qubits: ex.qubits, clbits: ex.qubits, ops: ex.ops.map((o) => ({ ...o })) };
            S.circuitSource = '3D Experiment Preset';
            recomputeCircuit(false);
            S.stepFloat = 0; S.stepIdx = 0; S.benchPlaying = true;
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

        const sAng = sliderRow('Rotation Angle θ', -180, 180, 5, S.gateAngleDeg, (v) => `${v}°`, (v) => { S.gateAngleDeg = v; });

        mount(leftDock,
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, '3D Representation'), h('div', { class: 'q3d-pills' }, ...viewPills)),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, '10 Flagship 3D Experiments'),
            expSelect,
            h('div', { class: 'row gap4', style: 'margin-top:6px;flex-wrap:wrap' },
              btn('Blank Bench', { sm: true, onClick: () => { S.circuit = { name: 'Custom 3D Circuit', qubits: Math.max(2, S.circuit.qubits), clbits: Math.max(2, S.circuit.qubits), ops: [] }; S.zones = []; S.selectedOpIdx = -1; S.circuitSource = 'Custom Blank Bench'; S.benchPlaying = false; recomputeCircuit(true); renderChrome(); toast('Started blank 3D bench — click gates below or click any 3D rail!', 'ok'); } }),
              btn('Import Composer', { sm: true, onClick: importFromComposer }),
              btn('Edit in Composer', { sm: true, kind: 'primary', onClick: sendToComposer }))),
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, `Add / Customize Gates (${S.circuit.qubits}q)`),
            h('div', { class: 'small muted', style: 'margin-bottom:3px' }, 'Target rail (or click rail in 3D):'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:5px' }, ...qSel),
            h('div', { class: 'small muted', style: 'margin-bottom:3px' }, 'Control rail (CX/CZ/CP):'),
            h('div', { class: 'q3d-pills', style: 'margin-bottom:6px' }, ...cSel),
            sAng.el,
            h('div', { class: 'q3d-pills', style: 'margin:4px 0 6px' }, ...[45, 90, 180].map((deg) => h('button', { type: 'button', class: `q3d-pill${S.gateAngleDeg === deg ? ' active' : ''}`, onclick: () => { S.gateAngleDeg = deg; renderLeftDock(); } }, `${deg}°`))),
            h('div', { class: 'q3d-gate-grid' }, ...gates.map((g) => h('button', {
              type: 'button', class: 'q3d-gate-btn',
              title: S.selectedOpIdx >= 0 ? `Insert ${g.toUpperCase()} after #${S.selectedOpIdx + 1}` : `Append ${g.toUpperCase()} onto q[${S.targetQ}]`,
              onclick: () => appendGate3D(g),
            }, g.toUpperCase()))),
            h('div', { class: 'row gap4', style: 'margin-top:6px;flex-wrap:wrap' },
              btn('+ Qubit', { sm: true, onClick: () => { if (S.circuit.qubits < 5) { S.circuit.qubits++; recomputeCircuit(false); renderChrome(); } } }),
              btn('− Qubit', { sm: true, onClick: () => { if (S.circuit.qubits > 1) { S.circuit.qubits--; S.circuit.ops = S.circuit.ops.filter((o) => o.qubits.every((q) => q < S.circuit.qubits)); S.targetQ = Math.min(S.targetQ, S.circuit.qubits - 1); S.ctrlQ = Math.min(S.ctrlQ, S.circuit.qubits - 1); S.selectedOpIdx = -1; recomputeCircuit(false); renderChrome(); } } }),
              btn('Undo', { sm: true, onClick: () => deleteGateAt(S.circuit.ops.length - 1) }),
              btn('Clear All', { sm: true, onClick: () => { S.circuit.ops = []; S.zones = []; S.selectedOpIdx = -1; recomputeCircuit(true); renderChrome(); } }))));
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
          onclick: () => { S.scaleDivePlaying = false; S.scaleExp = st.exp; renderChrome(); },
        }, `${st.label} — ${st.name}`));
        const sLog = sliderRow('Log₁₀ Scale (m)', -35, 0, 0.25, S.scaleExp, (v) => `10^(${v.toFixed(1)}) m`, (v) => { S.scaleDivePlaying = false; S.scaleExp = v; renderRightDock(); });
        mount(leftDock,
          h('div', { class: 'q3d-sec' },
            h('div', { class: 'q3d-sec-h' }, 'Powers of 10 → Planck', btn(S.scaleDivePlaying ? 'Stop Dive' : 'Auto Dive', { sm: true, kind: S.scaleDivePlaying ? 'ghost' : 'primary', onClick: () => { S.scaleDivePlaying = !S.scaleDivePlaying; if (S.scaleDivePlaying) S.scaleExp = 0; renderLeftDock(); } })),
            h('div', { class: 'col', style: 'gap:4px' }, ...stopBtns)),
          h('div', { class: 'q3d-sec' }, h('div', { class: 'q3d-sec-h' }, 'Continuous Logarithmic Zoom'), sLog.el));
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
          const levels = grotrianLevels(elObj, S.bFieldT).slice().reverse();
          const specEl = h('div', { class: 'q3d-spec-bar' }, ...elObj.spectra.map((nm) => {
            const pct = Math.max(4, Math.min(96, ((nm - 280) / 620) * 100));
            return h('button', {
              type: 'button', class: 'q3d-spec-line',
              style: `left:${pct.toFixed(1)}%;width:${Math.max(3, Math.min(10, 3 + S.atomTempK / 700)).toFixed(1)}px`,
              title: `Click to emit/absorb ${nm} nm photon!`,
              onclick: () => {
                S.photonPulse = { t0: performance.now() / 1000, nm, color: wavelengthToColor(nm) };
                S.superId = 'none';
                S.n = S.n >= 5 ? 2 : S.n + 1;
                S.l = Math.min(S.l, S.n - 1);
                S.m = Math.max(-S.l, Math.min(S.l, S.m));
                rebuildAtomCloud(); renderChrome();
                toast(`Triggered ${nm} nm optical transition → ${orbitalName(S.n, S.l, S.m)}!`, 'ok');
              },
            });
          }));

          const grotBox = h('div', { class: 'col', style: 'gap:2px' }, ...levels.slice(0, 6).map((lv) => h('div', {
            class: `q3d-grot-rung${S.n === lv.n && S.l === lv.l ? ' active' : ''}`,
            onclick: () => {
              S.photonPulse = { t0: performance.now() / 1000, nm: elObj.spectra[0] || 589, color: wavelengthToColor(elObj.spectra[0] || 589) };
              S.superId = 'none'; S.n = lv.n; S.l = lv.l; S.m = 0; rebuildAtomCloud(); renderChrome();
            },
          }, h('span', `${lv.label} (${lv.sublevels.length} Zeeman)`), h('strong', `${lv.energyEv} eV`))));

          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, `${elObj.sym} · ${elObj.name}`, tag('analytic / illustrative', 'blue')),
              h('div', { class: 'q3d-kv' },
                h('span', 'Electron Config'), h('strong', elObj.config.text.slice(-24)),
                h('span', 'Atomic Radius'), h('strong', `${elObj.radiusPm} pm`),
                h('span', 'Ionization Energy'), h('strong', `${elObj.ieEv} eV`),
                h('span', 'Slater Z_eff'), h('strong', String(elObj.zEff)),
                h('span', 'Nodes (Rad / Ang)'), h('strong', `${Math.max(0, S.n - S.l - 1)} / ${S.l}`))),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Temperature, Zeeman & Noise'),
              h('div', { class: 'small', style: 'margin-bottom:5px;font-weight:600;color:var(--primary)' }, th.regime),
              h('div', { class: 'q3d-kv' },
                h('span', 'Thermal k_B T'), h('strong', `${th.kBT.toFixed(4)} eV`),
                h('span', 'Boltzmann Exc.'), h('strong', `${(th.boltzmannExc * 100).toFixed(1)}%`),
                h('span', 'Zeeman Split'), h('strong', `${(th.zeemanSplitEv * 1000).toFixed(3)} meV`),
                h('span', 'Larmor Freq'), h('strong', `${th.larmorGhz.toFixed(1)} GHz`),
                h('span', 'de Broglie λ'), h('strong', `${th.deBrogliePm} pm`))),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Grotrian Levels & Spectrum'),
              grotBox,
              h('div', { style: 'margin-top:6px' }, specEl)));
        } else if (S.mode === 'bonding') {
          const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
          const rx = CHEMICAL_REACTIONS.find((x) => x.id === S.reactionId);
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Morse Potential Curve', tag(bp.dissociated ? 'Dissociated!' : 'Bound', bp.dissociated ? 'orange' : 'green')),
              h('div', { html: buildMorseSvg(S.bondId, S.bondR) })),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, S.reactionPlaying && rx ? `Reaction: ${rx.name}` : 'Live Interaction Telemetry'),
              h('div', { class: 'q3d-kv' },
                h('span', 'Bond Distance R'), h('strong', `${bp.R.toFixed(2)} Å (eq ${bp.preset.rEq} Å)`),
                h('span', 'Potential Energy'), h('strong', `${bp.energyEv} eV`),
                h('span', 'Overlap Integral S(R)'), h('strong', String(bp.overlap)),
                h('span', 'Zero-Point Energy'), h('strong', `${bp.zpeEv} eV`),
                h('span', 'Dipole Moment'), h('strong', `${bp.dipoleD} D`),
                h('span', 'Thermal k_B T'), h('strong', `${bp.kBT} eV`)),
              h('p', { class: 'small muted', style: 'margin-top:6px;margin-bottom:0' }, S.reactionPlaying && rx ? rx.desc : bp.preset.desc)));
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
            h('button', { type: 'button', class: `q3d-step-chip${S.stepIdx === 0 && S.selectedOpIdx < 0 ? ' active' : ''}`, onclick: () => { S.benchPlaying = false; S.selectedOpIdx = -1; S.stepIdx = 0; S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[0].probs, S.sim.n, 1024, 42); renderRightDock(); renderBottomBar(); } }, '0: |0…0⟩'),
            ...S.sim.ops.map((op, i) => h('span', { class: `q3d-step-chip${S.selectedOpIdx === i || (S.selectedOpIdx < 0 && S.stepIdx === i + 1) ? ' active' : ''}`, style: 'display:inline-flex;align-items:center;gap:4px' },
              h('span', {
                style: 'cursor:pointer',
                onclick: () => { S.benchPlaying = false; S.selectedOpIdx = i; S.stepIdx = i + 1; S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); renderChrome(); },
              }, `${i + 1}:${op.gate.toUpperCase()}(${op.qubits.join(',')})`),
              h('button', {
                type: 'button',
                title: `Remove #${i + 1} ${op.gate.toUpperCase()}`,
                style: 'border:0;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-weight:800;line-height:1;opacity:0.8',
                onclick: (ev) => { ev.stopPropagation(); deleteGateAt(i); },
              }, '×'))));

          // Direct Selected 3D Gate Customizer Card (when a 3D gate block or chip is clicked!)
          let selCard = null;
          if (S.selectedOpIdx >= 0 && S.selectedOpIdx < S.circuit.ops.length) {
            const sop = S.circuit.ops[S.selectedOpIdx];
            const sg = String(sop.gate || '').toLowerCase();
            const isRot = sg === 'rx' || sg === 'ry' || sg === 'rz' || sg === 'cp';
            const curDeg = isRot ? Math.round(((sop.params?.[0] ?? Math.PI / 2) * 180) / Math.PI) : 90;
            const singleGates = ['h', 'x', 'y', 'z', 's', 't', 'rx', 'ry', 'rz'];
            const twoGates = ['cx', 'cz', 'cp', 'swap'];
            const typeChoices = sop.qubits.length >= 2 ? twoGates : singleGates;
            const editBody = h('div', { class: 'col', style: 'gap:6px' },
              h('div', { class: 'q3d-pills' }, ...typeChoices.map((g) => h('button', {
                type: 'button', class: `q3d-pill${sg === g ? ' active' : ''}`,
                onclick: () => updateSelectedGate((o) => {
                  o.gate = g;
                  if (g === 'rx' || g === 'ry' || g === 'rz' || g === 'cp') o.params = [((curDeg || 90) * Math.PI) / 180];
                  else delete o.params;
                }),
              }, g.toUpperCase()))),
              h('div', { class: 'row gap4 wrap' },
                h('span', { class: 'small muted' }, 'Qubit:'),
                ...Array.from({ length: S.circuit.qubits }, (_, q) => h('button', {
                  type: 'button', class: `q3d-pill${sop.qubits[sop.qubits.length - 1] === q ? ' active' : ''}`,
                  onclick: () => updateSelectedGate((o) => {
                    if (o.qubits.length === 1) o.qubits = [q];
                    else if (o.qubits[0] !== q) o.qubits[o.qubits.length - 1] = q;
                    else { o.qubits[0] = o.qubits[o.qubits.length - 1]; o.qubits[o.qubits.length - 1] = q; }
                  }),
                }, `q[${q}]`))),
              isRot ? sliderRow('Gate Angle θ', -180, 180, 5, curDeg, (v) => `${v}°`, (v) => updateSelectedGate((o) => { o.params = [(v * Math.PI) / 180]; })).el : null,
              h('div', { class: 'row gap4 wrap' },
                btn('◀ Move', { sm: true, onClick: () => moveGateAt(S.selectedOpIdx, -1) }),
                btn('Move ▶', { sm: true, onClick: () => moveGateAt(S.selectedOpIdx, 1) }),
                btn('Delete Gate', { sm: true, kind: 'primary', onClick: () => deleteGateAt(S.selectedOpIdx) })));
            selCard = h('div', { class: 'q3d-sec', style: 'border-color:var(--primary)' },
              h('div', { class: 'q3d-sec-h' }, `Edit Gate #${S.selectedOpIdx + 1} (${sg.toUpperCase()})`, btn('Done', { sm: true, onClick: () => { S.selectedOpIdx = -1; renderRightDock(); } })),
              editBody);
          }

          if (selCard) panel.append(selCard);
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'What This Gate Does', tag(S.gateTempK <= 0.05 && S.gateNoise === 0 ? 'exact' : 'simulated', 'green')),
              h('div', { class: 'q3d-narr' }, cur.narration)),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Circuit Gates (Click to Edit · × Remove)'),
              ribbon),
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, 'Thermal Decoherence & 1,024 Shots'),
              h('div', { class: 'q3d-kv', style: 'margin-bottom:6px' },
                h('span', 'QPU Temperature T'), h('strong', S.gateTempK < 1 ? `${Math.round(S.gateTempK * 1000)} mK` : `${S.gateTempK.toFixed(1)} K`),
                h('span', 'Thermal Exc. n_th'), h('strong', String(cur.damp.nTh)),
                h('span', 'Coherence Vis.'), h('strong', `${(cur.damp.vis * 100).toFixed(1)}%`),
                h('span', 'Avg Qubit Purity'), h('strong', (cur.bloch.reduce((a, b) => a + b.purity, 0) / cur.bloch.length).toFixed(3))),
              hist));
        } else if (S.mode === 'experiments') {
          const ex = PHYSICS_EXPERIMENTS.find((x) => x.id === S.physId) || PHYSICS_EXPERIMENTS[0];
          panel.append(
            h('div', { class: 'q3d-sec' },
              h('div', { class: 'q3d-sec-h' }, ex.name, tag('live 3D', 'blue')),
              h('p', { class: 'small', style: 'line-height:1.5' }, ex.desc),
              h('div', { class: 'q3d-narr' }, S.physMetric || 'Watch live particles accumulate or adjust apparatus controls on the left.')));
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
          explore: 'Try This: (1) In Atoms, pick "1s + 2pz Oscillating Electric Dipole" to watch a real-time quantum superposition beat! (2) In Bonding, click "▶ Na + Cl → Na⁺Cl⁻ (Ionic Harpoon)"! (3) In 3D Gate Bench, hit Play Circuit and raise QPU Temp T to 300 K to see live Bloch jitter & decoherence!',
          why: 'Quantum states are dynamic complex probability waves—not frozen balls. Continuous phase rotation, orbital probability currents, geodesic Bloch trajectories, and thermal Brownian decoherence all emerge from the Schrödinger equation.',
          math: S.mode === 'atoms'
            ? 'ψ(r,t) = c₁ ψ₁ e^(−iE₁t/ℏ) + c₂ ψ₂ e^(−iE₂t/ℏ); Probability current J = (ℏ/m) Im(ψ*∇ψ); Zeeman ΔE = μ_B m_ℓ B.'
            : S.mode === 'bonding'
              ? 'LCAO: ψ_± = N_± (ψ_A ± ψ_B); Morse V(R) = D_e(1 − e^(−a(R−R_e)))² − D_e; Overlap S(R) = (1 + ρ + ρ²/3)e^(−ρ).'
              : 'Unitary evolution |ψ(t)⟩ = U(t)|ψ(0)⟩; Bloch geodesic r_k = Tr(ρ_q σ_k); Purity Tr(ρ²) = (1 + |r|²)/2; n_th = 1/(e^(hf/k_B T) − 1).',
          verify: 'Check your intuition: Why does an isolated eigenstate |2p⟩ have constant |ψ|², whereas a superposition (|1s⟩ + |2pz⟩)/√2 oscillates back and forth like a tiny antenna? Because the cross-term 2 Re(ψ₁* ψ₂ e^(−iΔEt/ℏ)) beats at the Bohr transition frequency ω = (E₂ − E₁)/ℏ!',
        };
        panel.append(h('div', { class: 'q3d-sec' },
          h('div', { class: 'q3d-sec-h' }, `${S.rightTab.toUpperCase()} GUIDE`),
          h('p', { class: 'small', style: 'line-height:1.55;margin-bottom:0' }, ped[S.rightTab])));
      }

      const pinBox = h('div', { class: 'q3d-sec' },
        h('div', { class: 'q3d-sec-h' }, 'Pinned Readings', btn('Pin Reading', { sm: true, onClick: pinCurrentReading })),
        S.pins.length
          ? h('div', { class: 'q3d-pin-list' }, ...S.pins.map((p) => h('div', { style: 'padding:3px 5px;border-radius:4px;background:var(--bg);border:1px solid var(--border)' }, p)))
          : h('div', { class: 'small muted' }, 'Pin snapshots to compare across temperatures, distances, or circuit steps.'));

      mount(rightDock, h('div', { class: 'q3d-pills' }, ...rTabs), panel, pinBox);
    }

    function renderBottomBar() {
      if (S.mode === 'atoms') {
        const sT = sliderRow('Temperature T', 0.015, 5000, 15, S.atomTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.atomTempK = v; rebuildAtomCloud(); renderRightDock(); });
        const sB = sliderRow('Magnetic Field B (Zeeman)', 0, 20, 0.5, S.bFieldT, (v) => `${v.toFixed(1)} T`, (v) => { S.bFieldT = v; renderRightDock(); });
        const sE = sliderRow('Electric Field E (Stark)', 0, 10, 0.5, S.eField, (v) => `${v.toFixed(1)} MV/m`, (v) => { S.eField = v; rebuildAtomCloud(); renderRightDock(); });
        sT.el.style.flex = '1 1 170px'; sB.el.style.flex = '1 1 145px'; sE.el.style.flex = '1 1 145px';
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
          renderRightDock();
        });
        sStep.el.style.flex = '1 1 140px';
        const sTemp = sliderRow('QPU Temp T', 0.015, 300, 1, S.gateTempK, (v) => v < 1 ? `${Math.round(v * 1000)} mK` : `${Math.round(v)} K`, (v) => { S.gateTempK = v; recomputeCircuit(false); renderRightDock(); });
        const sNoise = sliderRow('Gate Noise p', 0, 0.15, 0.005, S.gateNoise, (v) => `${(v * 100).toFixed(1)}%`, (v) => { S.gateNoise = v; recomputeCircuit(false); renderRightDock(); });
        sTemp.el.style.flex = '1 1 120px'; sNoise.el.style.flex = '1 1 110px';

        mount(bottomBar,
          btn(S.benchPlaying ? '❚❚ Pause Glide' : '▶ Play Circuit', {
            sm: true, kind: 'primary',
            onClick: () => {
              S.benchPlaying = !S.benchPlaying;
              if (S.benchPlaying && S.stepFloat >= maxS - 0.05) { S.stepFloat = 0; S.stepIdx = 0; }
              renderBottomBar();
            },
          }),
          btn('◀', { sm: true, onClick: () => { S.benchPlaying = false; S.stepIdx = Math.max(0, S.stepIdx - 1); S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); renderChrome(); } }),
          btn('▶', { sm: true, onClick: () => { S.benchPlaying = false; S.stepIdx = Math.min(maxS, S.stepIdx + 1); S.collapsedBits = null; S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx); renderChrome(); } }),
          sStep.el,
          btn('Read Once', {
            sm: true,
            onClick: () => {
              S.benchPlaying = false;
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
          h('span', { class: 'small muted' }, 'Live 60 FPS GPU Simulation · Drag to orbit · Shift+Drag to pan · Scroll to zoom · Space to Pause/Play · R to Reset.'),
          h('span', { class: 'small right mono muted' }, stage.hasWebGL ? 'WebGL2 Dual-Shader + 2D HUD (Offline)' : 'Software 3D Canvas (Offline)'));
      }
    }

    function renderOverlay() {
      const badges = [];
      if (S.mode === 'atoms') {
        const elObj = getElement(S.z);
        const sp = SUPERPOSITION_PRESETS.find((x) => x.id === S.superId);
        badges.push(h('span', { class: 'q3d-badge' }, sp && sp.a ? `${elObj.Z} ${elObj.sym} · ψ Superposition: ${sp.name}` : `VIEW ${(elObj.radiusPm / 50).toFixed(1)} × 10⁻¹⁰ m · ${elObj.Z} ${elObj.sym} ${orbitalName(S.n, S.l, S.m)} (n=${S.n}, ℓ=${S.l}, m=${S.m})`));
        badges.push(h('span', { class: 'q3d-badge' }, `T = ${S.atomTempK < 1 ? `${Math.round(S.atomTempK * 1000)} mK` : `${Math.round(S.atomTempK)} K`} · B = ${S.bFieldT} T`));
      } else if (S.mode === 'bonding') {
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        badges.push(h('span', { class: 'q3d-badge' }, `${S.reactionPlaying ? 'LIVE REACTION · ' : ''}${bp.preset.name} · R = ${bp.R.toFixed(2)} Å · E = ${bp.energyEv} eV`));
      } else if (S.mode === 'gates') {
        badges.push(h('span', { class: 'q3d-badge' }, `${S.circuit.name} (${S.circuitSource}) · Step ${S.stepIdx}/${S.sim.ops.length}`));
      } else if (S.mode === 'experiments') {
        const ex = PHYSICS_EXPERIMENTS.find((x) => x.id === S.physId);
        badges.push(h('span', { class: 'q3d-badge' }, ex ? ex.name : 'Quantum Experiment 3D'));
      } else {
        badges.push(h('span', { class: 'q3d-badge' }, `SCALE 10^(${S.scaleExp.toFixed(1)}) m · Powers-of-10 → Planck Dive`));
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

    // ── Main Dynamic 60 FPS GPU Render Loop ─────────────────────────────────
    let rafId = 0, lastTs = performance.now(), animT = 0, disposed = false;

    function drawFrame(ts) {
      if (disposed) return;
      const dt = Math.max(0, Math.min(0.05, (ts - lastTs) / 1000));
      lastTs = ts;
      stage.camera.stepLerp(dt);
      if (S.playing) animT += dt;

      if (S.mode === 'atoms') {
        rebuildAtomCloud();
        const elObj = getElement(S.z);
        const th = computeThermalEnvironment(elObj, S.atomTempK, S.bFieldT, S.eField);
        const sp = SUPERPOSITION_PRESETS.find((x) => x.id === S.superId);
        const morphVal = sp && sp.a ? (0.5 - 0.5 * Math.cos(animT * sp.omega)) : 0;
        const photonAge = S.photonPulse ? (performance.now() / 1000) - S.photonPulse.t0 : 99;
        const pulseGlow = photonAge < 1.6 ? Math.sin((photonAge / 1.6) * Math.PI) : 0;
        const flowSpeed = (S.m !== 0 ? Math.sign(S.m) * 0.95 : 0.42) + S.bFieldT * 0.14;
        const { pal } = stage.beginFrame({
          pointScale: 70, time: animT, jitter: th.jitter * 0.55,
          flow: flowSpeed, morph: morphVal, pulse: pulseGlow, fresnel: 0.9, meshSwirl: 0.28 + S.bFieldT * 0.05,
        });
        stage.axes3D(3.15, pal);

        // Thermal vibration of nucleus + Fibonacci protons/neutrons
        const jx = S.playing ? Math.sin(animT * 24) * th.jitter * 0.16 : 0;
        const jy = S.playing ? Math.cos(animT * 19) * th.jitter * 0.16 : 0;
        const jz = S.playing ? Math.sin(animT * 29) * th.jitter * 0.16 : 0;

        if (S.renderStyle === 'bohr') {
          const shells = elObj.config.shells.slice(0, 4);
          shells.forEach((sh, idx) => {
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

        // Precessing 3D Quantum Spin Arrow & Curved B-Field Dipole Lines!
        const spinAng = animT * (1.8 + S.bFieldT * 0.9);
        const sTip = [jx + 0.55 * Math.cos(spinAng), jy + 1.15, jz + 0.55 * Math.sin(spinAng)];
        stage.line3D([jx, jy, jz], sTip, pal.warning, 2.4);
        stage.sphere3D(sTip, 0.07, pal.warning, { glow: true });

        if (S.bFieldT > 0.2) {
          for (const side of [-1, 1]) {
            const loopPts = [];
            for (let a = -1.4; a <= 1.4; a += 0.2) {
              const rLoop = 2.6 * Math.cos(a) ** 2;
              loopPts.push([side * (1.2 + rLoop * 0.7), Math.sin(a) * 2.9, 0]);
            }
            stage.curve3D(loopPts, pal.purple, 1.5, [6, 5]);
          }
          stage.label3D([2.55, 2.75, 0], `B = ${S.bFieldT} T · Larmor ${(13.996 * S.bFieldT).toFixed(1)} GHz`, pal.purple, { size: 10.5, bold: true });
        }

        // Animated 3D Oscillating Transverse E+B EM Photon Wave Packet!
        if (S.photonPulse) {
          if (photonAge > 2.2) S.photonPulse = null;
          else {
            const px = -4.2 + photonAge * 3.8;
            stage.photonWave3D([px, 0, 0], [1, 0, 0], 1.7, S.photonPulse.color, animT, `γ (${S.photonPulse.nm} nm)`);
          }
        }
      } else if (S.mode === 'bonding') {
        if (S.reactionPlaying && S.playing) {
          const rx = CHEMICAL_REACTIONS.find((x) => x.id === S.reactionId) || CHEMICAL_REACTIONS[0];
          S.reactionProg = (S.reactionProg + dt * 0.22) % 1.35;
          const pClamped = Math.min(1, S.reactionProg);
          const ease = pClamped * pClamped * (3 - 2 * pClamped);
          S.bondR = rx.rStart + (rx.rEnd - rx.rStart) * ease;
          if (Math.abs(S.reactionProg - 0.92) < 0.025 && !S.photonPulse) {
            S.photonPulse = { t0: performance.now() / 1000, nm: 450, color: '#22d3ee' };
          }
        }
        rebuildBondCloud();
        const bp = evalBondPhysics(S.bondId, S.bondR, S.bondTempK);
        const morphVal = bondMorphReady ? Math.min(1, S.reactionProg) : 0;
        const { pal } = stage.beginFrame({
          pointScale: 70, time: animT, jitter: 0.015 + bp.vibAmp * 0.22,
          flow: 0.35, morph: morphVal, pulse: S.photonPulse ? 0.8 : 0,
        });
        stage.floorGrid(-2.3, 6, 1.2, pal);
        const vib = S.playing ? Math.sin(animT * (6 + S.bondTempK / 220)) * bp.vibAmp * 0.28 : 0;
        const drift = bp.dissociated && S.playing ? Math.min(1.4, 0.35 + 0.25 * Math.sin(animT * 2)) : 0;
        const halfSep = Math.min(2.6, S.bondR * 1.05);
        const ctrs = bp.preset.atoms.length === 2 ? [[-halfSep, 0, 0], [halfSep, 0, 0]] : (bondCache ? bondCache.centers : [[-1, 0, 0], [1, 0, 0]]);
        ctrs.forEach((c, idx) => {
          const sign = c[0] < 0 ? -1 : c[0] > 0 ? 1 : 0;
          const pos = [c[0] + sign * (vib + drift), c[1], c[2]];
          const sym = bp.preset.atoms[idx] || 'H';
          const col = sym === 'O' ? pal.danger : sym === 'C' ? pal.muted : sym === 'Na' ? pal.purple : sym === 'Cl' ? pal.success : pal.primary;
          stage.sphere3D(pos, sym === 'H' ? 0.22 : 0.32, col, { glow: true });
          stage.label3D([pos[0], pos[1] + 0.56, pos[2]], sym, pal.text, { bold: true, size: 12 });
        });
        if (ctrs.length === 2) {
          stage.line3D([ctrs[0][0] - vib - drift, 0, 0], [ctrs[1][0] + vib + drift, 0, 0], bp.dissociated ? pal.danger : pal.success, 2.2, [5, 4]);
          stage.label3D([0, -1.68, 0], `R = ${bp.R.toFixed(2)} Å · E = ${bp.energyEv} eV · ${bp.dissociated ? 'Antibonding / Dissociated' : 'Bound Molecular Orbital'}`, bp.dissociated ? pal.danger : pal.success, { bold: true });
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
            S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx);
            renderRightDock();
            renderOverlay();
          }
        } else {
          // Smoothly ease stepFloat toward selected stepIdx!
          S.stepFloat += (S.stepIdx - S.stepFloat) * Math.min(1, dt * 7.5);
        }
        if (S.followReg && S.benchView === 'bench' && maxS > 0) {
          const cols = Math.max(4, Math.min(20, S.sim.ops.length + 1));
          const benchLen = Math.max(7.6, cols * 0.88);
          const targetX = -benchLen / 2 + 0.65 + (S.stepFloat - 0.5) * ((benchLen - 1.6) / Math.max(1, S.sim.ops.length));
          stage.camera.target[0] += (targetX - stage.camera.target[0]) * Math.min(1, dt * 4);
        }
        if (S.benchView === 'bench') {
          lastBenchHits = drawOpticalBench3D(stage, S.sim, S.stepFloat, animT, S.collapsedBits, S.zones, {
            selectedOpIdx: S.selectedOpIdx, hoveredOpIdx: S.hoveredOpIdx, targetQ: S.targetQ,
          });
        } else if (S.benchView === 'qsphere') {
          lastBenchHits = null; drawQSphere3D(stage, S.sim, S.stepIdx);
        } else {
          lastBenchHits = null; drawStateCity3D(stage, S.sim, S.stepIdx);
        }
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
        if (S.scaleDivePlaying && S.playing) {
          S.scaleExp -= dt * 3.8;
          if (S.scaleExp < -35) S.scaleExp = 0;
          renderOverlay();
        }
        drawScaleExplorer3D(stage, S.scaleExp, animT);
      }

      rafId = requestAnimationFrame(drawFrame);
    }

    // ── Direct 3D Gate Picking & Hover on the Optical Bench ─────────────────
    let lastBenchHits = null;
    function findHitGate(rx, ry) {
      if (!lastBenchHits || !lastBenchHits.gateHits.length) return null;
      let best = null, bestZ = Infinity;
      for (const gh of lastBenchHits.gateHits) {
        if (Math.hypot(rx - gh.x, ry - gh.y) <= gh.r && gh.z < bestZ) { best = gh; bestZ = gh.z; }
      }
      return best;
    }
    function findHitRail(rx, ry) {
      if (!lastBenchHits || !lastBenchHits.railHits.length) return null;
      let best = null, bestD = 16;
      for (const rh of lastBenchHits.railHits) {
        const vx = rh.x2 - rh.x1, vy = rh.y2 - rh.y1;
        const l2 = vx * vx + vy * vy || 1;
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
        if (button === 2 || shift) {
          deleteGateAt(hit.opIndex);
        } else {
          S.benchPlaying = false;
          S.selectedOpIdx = hit.opIndex;
          S.stepIdx = hit.opIndex + 1;
          S.collapsedBits = null;
          S.shotsCounts = sampleShotsFromProbs(S.sim.steps[S.stepIdx].probs, S.sim.n, 1024, 42 + S.stepIdx);
          renderChrome();
        }
        return;
      }
      const rail = findHitRail(rx, ry);
      if (rail) {
        S.targetQ = rail.qubit;
        S.selectedOpIdx = -1;
        renderChrome();
        toast(`Selected Target Rail q[${rail.qubit}] — click any gate in the left palette to drop it on q[${rail.qubit}].`, 'ok');
      } else if (S.selectedOpIdx >= 0) {
        S.selectedOpIdx = -1;
        renderRightDock();
      }
    };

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
      stage.dispose();
    };
  },
};
