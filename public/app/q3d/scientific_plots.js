/**
 * public/app/q3d/scientific_plots.js — Quantitative 2D scientific visualization renderers
 * for computational chemists & quantum physicists inside #/quantum3d:
 *   - 2D Orbital Wavefunction Cross-Section Slice (XY / XZ / YZ plane)
 *   - Exact Radial Probability Distribution P(r) = 4*pi*r^2*|R_{n,l}(r)|^2
 *   - Zeeman Energy Fan Diagram (E vs B from 0 to 20 T)
 *   - 2D Molecular Electrostatic Potential (ESP) & Electron Density Contour Slice
 *   - Quantitative Decision Parameter Sweep Plot (Fidelity, Concurrence, Purity vs T or p2q)
 *   - Time-Domain Hardware Calibration Plot (Rabi/DRAG, Ramsey T2*, Hahn Echo Revival, T1)
 */

import { evalOrbital, radialWave } from './atomic_physics.js';
import { phaseToRgb01 } from './webgl_engine.js';

/** Render real-time 2D signed wavefunction cross-section slice onto a <canvas>. */
export function renderWavefunctionSliceCanvas(canvas, n, l, m, plane = 'xz', dark = true) {
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d');
  const img = g.createImageData(w, h);
  const scaleR = (n * n * 1.45 + 2.4) * 1.65;
  let maxAbs = 1e-6;
  const vals = new Float32Array(w * h);

  for (let py = 0; py < h; py++) {
    const v = ((h / 2 - py) / (h / 2)) * scaleR;
    for (let px = 0; px < w; px++) {
      const u = ((px - w / 2) / (w / 2)) * scaleR;
      let x = u, y = v, z = 0;
      if (plane === 'xy') { x = u; y = 0; z = v; }
      else if (plane === 'yz') { x = 0; y = v; z = u; }
      const psi = evalOrbital(n, l, m, x, y, z);
      vals[py * w + px] = psi;
      if (Math.abs(psi) > maxAbs) maxAbs = Math.abs(psi);
    }
  }

  for (let i = 0; i < vals.length; i++) {
    const norm = vals[i] / maxAbs;
    const mag = Math.pow(Math.abs(norm), 0.52);
    const o = i * 4;
    if (norm >= 0) {
      img.data[o] = Math.round(dark ? (12 + 30 * mag) : (242 - 220 * mag));
      img.data[o + 1] = Math.round(dark ? (22 + 190 * mag) : (248 - 110 * mag));
      img.data[o + 2] = Math.round(dark ? (40 + 215 * mag) : (252 - 50 * mag));
    } else {
      img.data[o] = Math.round(dark ? (22 + 225 * mag) : (248 - 45 * mag));
      img.data[o + 1] = Math.round(dark ? (14 + 65 * mag) : (242 - 195 * mag));
      img.data[o + 2] = Math.round(dark ? (32 + 135 * mag) : (248 - 115 * mag));
    }
    img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  // Crisp center crosshairs & nodal legend
  g.strokeStyle = dark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.20)';
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.stroke();
}

/** Exact Radial Probability Distribution SVG: P(r) = 4*pi*r^2*|R_{n,l}(r)|^2 */
export function buildRadialDistributionSvg(n, l) {
  const rMax = n * n * 2.5 + 4;
  const pts = [];
  let maxP = 1e-6, rMean = 0, norm = 0;
  const N = 80;
  const dr = rMax / N;
  for (let i = 0; i <= N; i++) {
    const r = i * dr;
    const R = radialWave(n, l, r);
    const p = r * r * R * R;
    pts.push({ r, p });
    if (p > maxP) maxP = p;
    rMean += r * p * dr;
    norm += p * dr;
  }
  rMean /= norm || 1;
  let d = 'M 22 98';
  for (const pt of pts) {
    const x = 22 + (pt.r / rMax) * 216;
    const y = 98 - (pt.p / maxP) * 76;
    d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  const rx = 22 + (rMean / rMax) * 216;
  return `<svg viewBox="0 0 250 116" width="100%" style="display:block;border:1px solid var(--border);border-radius:6px;background:var(--bg)">
    <line x1="22" y1="98" x2="238" y2="98" stroke="var(--border2)"/>
    <path d="${d} L 238 98 Z" fill="var(--primary-tint2)"/>
    <path d="${d}" fill="none" stroke="var(--primary)" stroke-width="2"/>
    <line x1="${rx.toFixed(1)}" y1="18" x2="${rx.toFixed(1)}" y2="98" stroke="var(--warning)" stroke-dasharray="3 3"/>
    <text x="${Math.min(200, rx + 4).toFixed(1)}" y="26" font-size="9" fill="var(--warning)" font-weight="700">⟨r⟩=${rMean.toFixed(1)}a₀</text>
    <text x="130" y="111" text-anchor="middle" font-size="9" fill="var(--text2)">Radial P(r) = 4πr²|R_${n}${['s','p','d','f'][l]}(r)|² (${Math.max(0, n - l - 1)} nodes)</text>
  </svg>`;
}

/** Exact Zeeman Magnetic Sub-level Fan Diagram (E vs B from 0 to 20 T). */
export function buildZeemanFanSvg(l, curB = 2) {
  const lines = [];
  const cx = 24 + (Math.min(20, Math.max(0, curB)) / 20) * 210;
  for (let m = -l; m <= l; m++) {
    const yEnd = 52 - m * (34 / Math.max(1, l));
    const col = m > 0 ? '#22d3ee' : m < 0 ? '#e65b77' : 'var(--text2)';
    lines.push(`<line x1="24" y1="52" x2="234" y2="${yEnd.toFixed(1)}" stroke="${col}" stroke-width="1.8"/>`);
    lines.push(`<text x="237" y="${(yEnd + 3).toFixed(1)}" font-size="8.5" fill="${col}">m=${m > 0 ? '+' : ''}${m}</text>`);
  }
  return `<svg viewBox="0 0 264 106" width="100%" style="display:block;border:1px solid var(--border);border-radius:6px;background:var(--bg)">
    <line x1="24" y1="12" x2="24" y2="92" stroke="var(--border2)"/>
    <line x1="24" y1="92" x2="234" y2="92" stroke="var(--border2)"/>
    ${lines.join('')}
    <line x1="${cx.toFixed(1)}" y1="12" x2="${cx.toFixed(1)}" y2="92" stroke="var(--warning)" stroke-dasharray="3 3"/>
    <text x="128" y="103" text-anchor="middle" font-size="8.8" fill="var(--text2)">Zeeman Fan: ΔE = μ_B m_ℓ B (B = ${curB.toFixed(1)} T · ${2 * l + 1} levels)</text>
  </svg>`;
}

/** Live 2D Electrostatic Potential (ESP) / Density Contour Slice for Mode 2 (Bonding). */
export function renderEspSliceCanvas(canvas, preset, R, dark = true) {
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d');
  const img = g.createImageData(w, h);
  const half = Math.min(2.4, R * 0.9);
  const asym = preset.mode === 'ionic' ? 0.55 : preset.mode === 'polar' ? 0.28 : 0.0;
  const anti = preset.mode === 'sigma_anti';

  for (let py = 0; py < h; py++) {
    const y = ((h / 2 - py) / (h / 2)) * 2.4;
    for (let px = 0; px < w; px++) {
      const x = ((px - w / 2) / (w / 2)) * 3.4;
      const rA = Math.hypot(x + half, y) + 0.15;
      const rB = Math.hypot(x - half, y) + 0.15;
      const psi = anti ? (Math.exp(-rA * 1.3) - Math.exp(-rB * 1.3)) : ((1 - asym) * Math.exp(-rA * 1.25) + (1 + asym) * Math.exp(-rB * 1.25));
      const dens = Math.min(1, psi * psi * 1.6);
      // ESP polarity: red = electron-rich (negative), blue = electron-deficient (positive)
      const esp = Math.max(-1, Math.min(1, ((1 - asym) / rA - (1 + asym) / rB) * 0.45 + (anti ? -0.35 : 0.35) * dens));
      const o = (py * w + px) * 4;
      if (esp >= 0) {
        img.data[o] = Math.round(dark ? (18 + 215 * dens) : (246 - 20 * dens));
        img.data[o + 1] = Math.round(dark ? (24 + 90 * dens * (1 - esp)) : (246 - 165 * dens));
        img.data[o + 2] = Math.round(dark ? (38 + 45 * dens) : (248 - 175 * dens));
      } else {
        const em = -esp;
        img.data[o] = Math.round(dark ? (14 + 40 * dens) : (244 - 195 * dens));
        img.data[o + 1] = Math.round(dark ? (28 + 145 * dens) : (246 - 115 * dens));
        img.data[o + 2] = Math.round(dark ? (46 + 205 * Math.max(dens, em * 0.5)) : (252 - 35 * dens));
      }
      img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

/** Quantitative Decision Parameter Sweep Plot (Fidelity, Concurrence, Purity vs T or p2q). */
export function buildSweepPlotSvg(rows, sweepKind = 'temp') {
  if (!rows || !rows.length) return '';
  const pathFor = (key) => rows.map((r, i) => {
    const x = 24 + (i / Math.max(1, rows.length - 1)) * 212;
    const y = 104 - r[key] * 84;
    return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(' ');
  return `<svg viewBox="0 0 250 124" width="100%" style="display:block;border:1px solid var(--border);border-radius:6px;background:var(--bg)">
    <line x1="24" y1="20" x2="24" y2="104" stroke="var(--border2)"/>
    <line x1="24" y1="104" x2="236" y2="104" stroke="var(--border2)"/>
    <line x1="24" y1="${(104 - 0.9 * 84).toFixed(1)}" x2="236" y2="${(104 - 0.9 * 84).toFixed(1)}" stroke="var(--success)" stroke-dasharray="3 3" opacity="0.65"/>
    <line x1="24" y1="${(104 - 0.55 * 84).toFixed(1)}" x2="236" y2="${(104 - 0.55 * 84).toFixed(1)}" stroke="var(--danger)" stroke-dasharray="3 3" opacity="0.65"/>
    <path d="${pathFor('fidelity')}" fill="none" stroke="var(--primary)" stroke-width="2.2"/>
    <path d="${pathFor('concurrence')}" fill="none" stroke="var(--pink)" stroke-width="1.8"/>
    <path d="${pathFor('purity')}" fill="none" stroke="var(--teal)" stroke-width="1.6" stroke-dasharray="4 3"/>
    <text x="26" y="14" font-size="8.5" fill="var(--primary)" font-weight="700">■ Fidelity</text>
    <text x="82" y="14" font-size="8.5" fill="var(--pink)" font-weight="700">■ Concurrence</text>
    <text x="158" y="14" font-size="8.5" fill="var(--teal)" font-weight="700">-- Purity</text>
    <text x="24" y="117" font-size="8.5" fill="var(--text2)">${rows[0].xLabel}</text>
    <text x="130" y="117" text-anchor="middle" font-size="8.5" fill="var(--text2)">${sweepKind === 'temp' ? 'Temperature T (Log)' : '2-Qubit Error p2q'}</text>
    <text x="236" y="117" text-anchor="end" font-size="8.5" fill="var(--text2)">${rows[rows.length - 1].xLabel}</text>
  </svg>`;
}

/** Time-Domain Hardware Calibration Plot (Rabi/DRAG, Ramsey T2*, Hahn Echo Revival, T1). */
export function buildCalibrationPlotSvg(cal, frameIdx = 0) {
  if (!cal || !cal.curve.length) return '';
  const n = cal.curve.length;
  const sigPath = cal.curve.map((p, i) => `${i === 0 ? 'M' : 'L'}${(22 + (i / (n - 1)) * 214).toFixed(1)} ${(98 - p.signal * 76).toFixed(1)}`).join(' ');
  const cohPath = cal.curve.map((p, i) => `${i === 0 ? 'M' : 'L'}${(22 + (i / (n - 1)) * 214).toFixed(1)} ${(98 - p.coherence * 76).toFixed(1)}`).join(' ');
  const cx = 22 + (Math.min(n - 1, Math.max(0, frameIdx)) / (n - 1)) * 214;
  return `<svg viewBox="0 0 250 116" width="100%" style="display:block;border:1px solid var(--border);border-radius:6px;background:var(--bg)">
    <line x1="22" y1="98" x2="236" y2="98" stroke="var(--border2)"/>
    ${cal.seq === 'hahn_echo' ? '<line x1="129" y1="16" x2="129" y2="98" stroke="var(--warning)" stroke-dasharray="3 3"/><text x="132" y="25" font-size="8.5" fill="var(--warning)" font-weight="700">π Refocus</text>' : ''}
    <path d="${cohPath}" fill="none" stroke="var(--teal)" stroke-width="1.6" stroke-dasharray="4 3"/>
    <path d="${sigPath}" fill="none" stroke="var(--primary)" stroke-width="2.2"/>
    <line x1="${cx.toFixed(1)}" y1="16" x2="${cx.toFixed(1)}" y2="98" stroke="var(--danger)" stroke-width="1.5"/>
    <text x="24" y="13" font-size="8.5" fill="var(--primary)" font-weight="700">■ Signal</text>
    <text x="78" y="13" font-size="8.5" fill="var(--teal)" font-weight="700">-- Coherence</text>
    <text x="130" y="111" text-anchor="middle" font-size="8.8" fill="var(--text2)">Time τ (0 → ${cal.curve[n - 1].t} µs)</text>
  </svg>`;
}

/**
 * High-DPI Dual-Channel Hardware Calibration Oscilloscope (<canvas>, zero-flicker in-place):
 *   - Top Channel: Shaded Signal S(tau) + Coherence r_perp + T2 Envelope + Golden pi-Pulse Gate + Live Playhead
 *   - Bottom Channel: Microwave Control Pulse I(t) (In-Phase) & Q(t) (DRAG Quadrature)
 */
export function renderCalibrationOscilloscopeCanvas(canvas, cal, frameIdx = 0, dark = true) {
  if (!canvas || !cal || !cal.curve.length) return;
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, w, h);

  // Native background + crisp laboratory oscilloscope grid
  g.fillStyle = dark ? '#081224' : '#f8fbfe';
  g.fillRect(0, 0, w, h);
  const padL = 12, padR = 10, plotW = w - padL - padR;
  const topY = 18, topH = Math.round(h * 0.54);
  const botY = topY + topH + 18, botH = h - botY - 14;
  const n = cal.curve.length;

  g.strokeStyle = dark ? 'rgba(148,184,218,0.12)' : 'rgba(15,52,96,0.10)';
  g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const x = padL + (i / 4) * plotW;
    g.beginPath(); g.moveTo(x, topY); g.lineTo(x, topY + topH); g.stroke();
    g.beginPath(); g.moveTo(x, botY); g.lineTo(x, botY + botH); g.stroke();
  }
  g.beginPath();
  g.moveTo(padL, topY + topH); g.lineTo(padL + plotW, topY + topH);
  g.moveTo(padL, botY + botH * 0.65); g.lineTo(padL + plotW, botY + botH * 0.65);
  g.stroke();

  // Golden pi-pulse gate band for Hahn Echo
  if (cal.seq === 'hahn_echo') {
    const mx = padL + 0.5 * plotW;
    g.fillStyle = dark ? 'rgba(250,204,21,0.14)' : 'rgba(217,119,6,0.12)';
    g.fillRect(mx - 6, topY, 12, topH + botH + 18);
    g.strokeStyle = dark ? '#facc15' : '#d97706';
    g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(mx, topY); g.lineTo(mx, botY + botH); g.stroke();
    g.setLineDash([]);
    g.fillStyle = dark ? '#facc15' : '#b45309';
    g.font = '700 9px monospace';
    g.fillText('π-FLIP', mx + 4, topY + 9);
  }

  // Subtle T2 exponential decay envelope
  g.strokeStyle = dark ? 'rgba(148,163,184,0.38)' : 'rgba(100,116,139,0.40)';
  g.lineWidth = 1.1;
  g.setLineDash([2, 3]);
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const x = padL + (i / (n - 1)) * plotW;
    const y = topY + topH - (cal.curve[i].envT2 ?? 1) * topH;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
  g.setLineDash([]);

  // Shaded Signal Area + Crisp Primary Signal Trace
  g.beginPath();
  g.moveTo(padL, topY + topH);
  for (let i = 0; i < n; i++) {
    const x = padL + (i / (n - 1)) * plotW;
    const y = topY + topH - cal.curve[i].signal * topH;
    g.lineTo(x, y);
  }
  g.lineTo(padL + plotW, topY + topH);
  g.closePath();
  const grad = g.createLinearGradient(0, topY, 0, topY + topH);
  grad.addColorStop(0, dark ? 'rgba(34,211,238,0.28)' : 'rgba(3,105,161,0.20)');
  grad.addColorStop(1, 'rgba(34,211,238,0.01)');
  g.fillStyle = grad;
  g.fill();

  g.strokeStyle = dark ? '#22d3ee' : '#0369a1';
  g.lineWidth = 2.0;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const x = padL + (i / (n - 1)) * plotW;
    const y = topY + topH - cal.curve[i].signal * topH;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();

  // Coherence r_perp curve (teal dashed)
  g.strokeStyle = dark ? '#34d399' : '#04867d';
  g.lineWidth = 1.5;
  g.setLineDash([4, 3]);
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const x = padL + (i / (n - 1)) * plotW;
    const y = topY + topH - cal.curve[i].coherence * topH;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();
  g.setLineDash([]);

  // Bottom Channel: Microwave AWG Control Waveform I(t) & DRAG Quadrature Q(t)
  const pulses = cal.pulses || [];
  if (pulses.length) {
    const baseZ = botY + botH * 0.68;
    // In-Phase I(t) filled pulse envelope
    g.fillStyle = dark ? 'rgba(56,189,248,0.22)' : 'rgba(3,105,161,0.16)';
    g.beginPath();
    g.moveTo(padL, baseZ);
    for (let i = 0; i < pulses.length; i++) {
      const x = padL + (i / (pulses.length - 1)) * plotW;
      const y = baseZ - pulses[i].I * (botH * 0.62);
      g.lineTo(x, y);
    }
    g.lineTo(padL + plotW, baseZ);
    g.closePath();
    g.fill();

    g.strokeStyle = dark ? '#38bdf8' : '#0284c7';
    g.lineWidth = 1.5;
    g.beginPath();
    for (let i = 0; i < pulses.length; i++) {
      const x = padL + (i / (pulses.length - 1)) * plotW;
      const y = baseZ - pulses[i].I * (botH * 0.62);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();

    // DRAG Quadrature Q(t) derivative trace (orange)
    g.strokeStyle = dark ? '#fb923c' : '#c2410c';
    g.lineWidth = 1.4;
    g.beginPath();
    for (let i = 0; i < pulses.length; i++) {
      const x = padL + (i / (pulses.length - 1)) * plotW;
      const y = baseZ - pulses[i].Q * (botH * 0.85);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.stroke();
  }

  // Smooth Live Playhead Cursor across BOTH channels + Glowing Dot
  const idx = Math.max(0, Math.min(n - 1, frameIdx));
  const cx = padL + (idx / Math.max(1, n - 1)) * plotW;
  const cy = topY + topH - cal.curve[idx].signal * topH;
  g.strokeStyle = dark ? '#f43f5e' : '#c82d4c';
  g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(cx, topY); g.lineTo(cx, botY + botH); g.stroke();
  g.fillStyle = dark ? '#f43f5e' : '#c82d4c';
  g.beginPath(); g.arc(cx, cy, 3.6, 0, Math.PI * 2); g.fill();

  // Crisp Oscilloscope Legends
  g.font = '700 9px monospace';
  g.fillStyle = dark ? '#22d3ee' : '#0369a1';
  g.fillText('■ Signal', padL, 11);
  g.fillStyle = dark ? '#34d399' : '#04867d';
  g.fillText('-- Coh r⊥', padL + 58, 11);
  g.fillStyle = dark ? '#94a3b8' : '#64748b';
  g.fillText('·· T2 Env', padL + 122, 11);
  g.fillStyle = dark ? '#38bdf8' : '#0284c7';
  g.fillText('AWG Pulse: I(t)', padL, botY - 4);
  g.fillStyle = dark ? '#fb923c' : '#c2410c';
  g.fillText('Q(t) DRAG', padL + 92, botY - 4);
  g.fillStyle = dark ? '#94a3b8' : '#64748b';
  g.textAlign = 'right';
  g.fillText(`τ = ${cal.curve[idx].t} / ${cal.curve[n - 1].t} µs`, padL + plotW, h - 3);
  g.textAlign = 'left';
}

/**
 * High-DPI 2D Phase-Colored Position-Space TDSE Oscilloscope (<canvas>):
 * Renders rainbow phase-colored |psi(x,t)|^2, amber Potential V(x), dashed Energy E=<H>, and <x> marker!
 */
export function renderTDSEOscilloscopeCanvas(canvas, solver, obs, dark = true) {
  if (!canvas || !solver) return;
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d');
  g.fillStyle = dark ? '#081224' : '#f8fbfe';
  g.fillRect(0, 0, w, h);

  const padL = 8, padR = 8, padT = 16, padB = 14;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const N = solver.N;
  const i0 = 6, i1 = N - 6, span = i1 - i0;

  // Grid lines
  g.strokeStyle = dark ? 'rgba(148,184,218,0.12)' : 'rgba(15,52,96,0.10)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(padL, padT + plotH); g.lineTo(padL + plotW, padT + plotH);
  g.moveTo(padL + plotW / 2, padT); g.lineTo(padL + plotW / 2, padT + plotH);
  g.stroke();

  // 1. Amber Potential V(x) shaded barrier/well
  const vMax = 10.5;
  g.fillStyle = dark ? 'rgba(245,158,11,0.22)' : 'rgba(217,119,6,0.18)';
  g.beginPath();
  g.moveTo(padL, padT + plotH);
  for (let i = i0; i <= i1; i++) {
    const x = padL + ((i - i0) / span) * plotW;
    const y = padT + plotH - Math.min(1, solver.V[i] / vMax) * plotH;
    g.lineTo(x, y);
  }
  g.lineTo(padL + plotW, padT + plotH);
  g.closePath();
  g.fill();
  g.strokeStyle = dark ? '#f59e0b' : '#b45309';
  g.lineWidth = 1.4;
  g.stroke();

  // 2. Mean Energy E = <H> horizontal dashed line
  const yE = padT + plotH - Math.min(1, Math.max(0, (obs.energyMean || 0) / vMax)) * plotH;
  g.strokeStyle = dark ? 'rgba(34,211,238,0.75)' : 'rgba(3,105,161,0.70)';
  g.setLineDash([4, 3]);
  g.beginPath(); g.moveTo(padL, yE); g.lineTo(padL + plotW, yE); g.stroke();
  g.setLineDash([]);

  // 3. Phase-Colored Vertical Columns under |psi(x,t)|^2 (Falstad/Quantum Composer style!)
  const pMax = 0.85;
  const colW = Math.max(1.5, plotW / span + 0.6);
  for (let i = i0; i <= i1; i++) {
    const p = solver.re[i] * solver.re[i] + solver.im[i] * solver.im[i];
    if (p < 0.002) continue;
    const x = padL + ((i - i0) / span) * plotW;
    const barH = Math.min(1, p / pMax) * plotH;
    const rgb = phaseToRgb01(Math.atan2(solver.im[i], solver.re[i]), dark);
    g.fillStyle = `rgba(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)},0.72)`;
    g.fillRect(x, padT + plotH - barH, colW, barH);
  }

  // Crisp top outline of |psi(x,t)|^2
  g.strokeStyle = dark ? '#e2e8f0' : '#0f172a';
  g.lineWidth = 1.6;
  g.beginPath();
  for (let i = i0; i <= i1; i++) {
    const x = padL + ((i - i0) / span) * plotW;
    const p = solver.re[i] * solver.re[i] + solver.im[i] * solver.im[i];
    const y = padT + plotH - Math.min(1, p / pMax) * plotH;
    if (i === i0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.stroke();

  // Expectation <x> vertical marker
  const xMin = solver.x[i0], xMax = solver.x[i1];
  const mx = padL + Math.max(0, Math.min(1, (obs.xMean - xMin) / (xMax - xMin))) * plotW;
  g.strokeStyle = dark ? '#f43f5e' : '#c82d4c';
  g.lineWidth = 1.2;
  g.beginPath(); g.moveTo(mx, padT); g.lineTo(mx, padT + plotH); g.stroke();

  g.font = '700 8.8px monospace';
  g.fillStyle = dark ? '#e2e8f0' : '#0f172a';
  g.fillText('|ψ(x)|² (phase)', padL, 10);
  g.fillStyle = dark ? '#f59e0b' : '#b45309';
  g.fillText('■ V(x)', padL + 96, 10);
  g.fillStyle = dark ? '#22d3ee' : '#0369a1';
  g.fillText(`-- E=${obs.energyMean}`, padL + 140, 10);
  g.fillStyle = dark ? '#94a3b8' : '#64748b';
  g.fillText(`R ${(obs.reflection * 100).toFixed(0)}%`, padL, h - 3);
  g.textAlign = 'right';
  g.fillText(`T ${(obs.transmission * 100).toFixed(0)}%`, padL + plotW, h - 3);
  g.textAlign = 'left';
}

/**
 * High-DPI Momentum-Space Spectrum |psi_tilde(k,t)|^2 (<canvas>):
 * Displays incoming +k0 peak bifurcating into transmitted (+k, cyan) and reflected (-k, crimson) peaks!
 */
export function renderTDSEMomentumCanvas(canvas, solver, obs, dark = true) {
  if (!canvas || !obs || !obs.kSpec) return;
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d');
  g.fillStyle = dark ? '#081224' : '#f8fbfe';
  g.fillRect(0, 0, w, h);

  const padL = 8, padR = 8, padT = 15, padB = 13;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const ks = obs.kSpec;
  const N = ks.length;
  // Zoom into central half of FFT spectrum [-k_mid .. +k_mid] where physical wavepackets live
  const i0 = Math.floor(N * 0.25), i1 = Math.floor(N * 0.75), span = i1 - i0;
  const midX = padL + plotW / 2;

  g.strokeStyle = dark ? 'rgba(148,184,218,0.18)' : 'rgba(15,52,96,0.14)';
  g.beginPath();
  g.moveTo(padL, padT + plotH); g.lineTo(padL + plotW, padT + plotH);
  g.moveTo(midX, padT); g.lineTo(midX, padT + plotH);
  g.stroke();

  const barW = Math.max(2, plotW / span + 0.4);
  for (let i = i0; i <= i1; i++) {
    const val = ks[i];
    if (val < 0.01) continue;
    const x = padL + ((i - i0) / span) * plotW;
    const bh = val * plotH;
    const isPos = i >= N / 2;
    g.fillStyle = isPos
      ? (dark ? 'rgba(34,211,238,0.78)' : 'rgba(3,105,161,0.72)')
      : (dark ? 'rgba(244,63,94,0.78)' : 'rgba(200,45,76,0.72)');
    g.fillRect(x, padT + plotH - bh, barW, bh);
  }

  g.font = '700 8.8px monospace';
  g.fillStyle = dark ? '#f43f5e' : '#c82d4c';
  g.fillText('← Reflected (−k)', padL, 10);
  g.fillStyle = dark ? '#22d3ee' : '#0369a1';
  g.textAlign = 'right';
  g.fillText('Forward (+k) →', padL + plotW, 10);
  g.fillStyle = dark ? '#94a3b8' : '#64748b';
  g.textAlign = 'center';
  g.fillText(`Momentum |ψ̃(k)|² · ⟨p⟩ = ${obs.pMean}`, padL + plotW / 2, h - 2);
  g.textAlign = 'left';
}
