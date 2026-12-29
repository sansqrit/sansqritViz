/**
 * src/core/cube_parser.js — Zero-dependency Gaussian .cube Volumetric Orbital & Electron Density Parser
 * (standard output format of PySCF, Gaussian, ORCA, Quantum ESPRESSO, Q-Chem).
 *
 * Parses atoms, origin, 3D voxel lattice (nx x ny x nz), volumetric scalar field ψ(r),
 * and extracts normalized 3D isosurface point clouds (x, y, z, sign, magnitude) for WebGL2 rendering.
 */

const BOHR_TO_ANGSTROM = 0.529177210903;

/** Built-in sample H2 bonding σ_g molecular orbital Gaussian .cube file (12x12x12 grid) for instant testing. */
export function buildSampleH2Cube(gridN = 12) {
  const n = Math.max(8, Math.min(20, gridN | 0));
  const lo = -3.0, hi = 3.0, step = (hi - lo) / (n - 1);
  const lines = [
    'Sansqrit Visual H2 Bonding Orbital (sigma_g) Volumetric Cube',
    'Generated analytically in Bohr units (compatible with PySCF/Gaussian .cube)',
    `    2 ${lo.toFixed(6)} ${lo.toFixed(6)} ${lo.toFixed(6)}`,
    `   ${n} ${step.toFixed(6)} 0.000000 0.000000`,
    `   ${n} 0.000000 ${step.toFixed(6)} 0.000000`,
    `   ${n} 0.000000 0.000000 ${step.toFixed(6)}`,
    '    1 1.000000 0.000000 0.000000 -0.700000',
    '    1 1.000000 0.000000 0.000000  0.700000',
  ];
  const vals = [];
  for (let ix = 0; ix < n; ix++) {
    const x = lo + ix * step;
    for (let iy = 0; iy < n; iy++) {
      const y = lo + iy * step;
      for (let iz = 0; iz < n; iz++) {
        const z = lo + iz * step;
        const r1 = Math.hypot(x, y, z + 0.7);
        const r2 = Math.hypot(x, y, z - 0.7);
        // Bonding 1s_A + 1s_B (plus subtle anti-bonding lobe modulation for visual contrast)
        const psi = Math.exp(-1.2 * r1) + Math.exp(-1.2 * r2);
        vals.push(psi.toExponential(5));
      }
    }
  }
  for (let i = 0; i < vals.length; i += 6) lines.push(' ' + vals.slice(i, i + 6).join(' '));
  return lines.join('\n');
}

/**
 * Parse a Gaussian .cube volumetric file.
 * @returns {{ comment1, comment2, atoms, origin, axes, dims:[nx,ny,nz], values:Float32Array, minVal, maxVal, maxAbs }}
 */
export function parseGaussianCube(text) {
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  if (rawLines.length < 7) throw new Error('Invalid .cube file: fewer than 7 lines.');
  const comment1 = rawLines[0].trim();
  const comment2 = rawLines[1].trim();
  const nums = (line) => line.trim().split(/\s+/).map(Number);

  const l3 = nums(rawLines[2]);
  const natoms = Math.abs(Math.trunc(l3[0]));
  const origin = [l3[1] || 0, l3[2] || 0, l3[3] || 0];

  const v1 = nums(rawLines[3]), v2 = nums(rawLines[4]), v3 = nums(rawLines[5]);
  const nx = Math.abs(Math.trunc(v1[0])), ny = Math.abs(Math.trunc(v2[0])), nz = Math.abs(Math.trunc(v3[0]));
  if (!(nx >= 2 && ny >= 2 && nz >= 2) || nx * ny * nz > 2_000_000) {
    throw new Error(`Unsupported .cube grid dimensions (${nx}×${ny}×${nz}).`);
  }
  const scale = v1[0] < 0 ? 1 : BOHR_TO_ANGSTROM;
  const axes = [
    [v1[1] * scale, v1[2] * scale, v1[3] * scale],
    [v2[1] * scale, v2[2] * scale, v2[3] * scale],
    [v3[1] * scale, v3[2] * scale, v3[3] * scale],
  ];
  const originAng = origin.map((c) => c * scale);

  const atoms = [];
  for (let i = 0; i < natoms; i++) {
    const a = nums(rawLines[6 + i] || '');
    atoms.push({ Z: Math.trunc(a[0] || 1), charge: a[1] || 0, x: (a[2] || 0) * scale, y: (a[3] || 0) * scale, z: (a[4] || 0) * scale });
  }

  const total = nx * ny * nz;
  const values = new Float32Array(total);
  let k = 0;
  for (let lineIdx = 6 + natoms; lineIdx < rawLines.length && k < total; lineIdx++) {
    const parts = rawLines[lineIdx].trim().split(/\s+/);
    for (const p of parts) {
      if (!p) continue;
      const v = Number(p);
      if (Number.isFinite(v) && k < total) values[k++] = v;
    }
  }
  if (k < total) throw new Error(`Truncated .cube grid: expected ${total} voxels, read ${k}.`);

  let minVal = Infinity, maxVal = -Infinity;
  for (let i = 0; i < total; i++) {
    if (values[i] < minVal) minVal = values[i];
    if (values[i] > maxVal) maxVal = values[i];
  }
  return { comment1, comment2, atoms, origin: originAng, axes, dims: [nx, ny, nz], values, minVal, maxVal, maxAbs: Math.max(Math.abs(minVal), Math.abs(maxVal)) };
}

/**
 * Extract an interactive 3D point cloud from a parsed Gaussian .cube above `isoFraction * maxAbs`,
 * scaled cleanly into the 3D WebGL2 stage radius.
 */
export function cubeToPointCloud(cube, { isoFraction = 0.12, maxPoints = 6000, stageScale = 1.6 } = {}) {
  const [nx, ny, nz] = cube.dims;
  const [ox, oy, oz] = cube.origin;
  const [ax, ay, az] = cube.axes;
  const thresh = Math.max(1e-7, cube.maxAbs * isoFraction);
  const candidates = [];

  for (let ix = 0; ix < nx; ix++) {
    for (let iy = 0; iy < ny; iy++) {
      for (let iz = 0; iz < nz; iz++) {
        const v = cube.values[(ix * ny + iy) * nz + iz];
        const mag = Math.abs(v);
        if (mag < thresh) continue;
        const x = ox + ix * ax[0] + iy * ay[0] + iz * az[0];
        const y = oy + ix * ax[1] + iy * ay[1] + iz * az[1];
        const z = oz + ix * ax[2] + iy * ay[2] + iz * az[2];
        candidates.push({ x, y, z, sign: v >= 0 ? 1 : -1, mag: mag / (cube.maxAbs || 1) });
      }
    }
  }
  // Subsample evenly if needed
  const stride = Math.max(1, Math.ceil(candidates.length / maxPoints));
  const picked = [];
  let maxR = 1e-6;
  for (let i = 0; i < candidates.length; i += stride) {
    const p = candidates[i];
    maxR = Math.max(maxR, Math.hypot(p.x, p.y, p.z));
    picked.push(p);
  }
  const norm = stageScale / maxR;
  const positions = new Float32Array(picked.length * 3);
  const signs = new Float32Array(picked.length);
  const weights = new Float32Array(picked.length);
  for (let i = 0; i < picked.length; i++) {
    positions[3 * i] = picked[i].x * norm;
    positions[3 * i + 1] = picked[i].y * norm;
    positions[3 * i + 2] = picked[i].z * norm;
    signs[i] = picked[i].sign;
    weights[i] = picked[i].mag;
  }
  return { count: picked.length, positions, signs, weights, threshold: thresh };
}
