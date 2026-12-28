import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { installV4 } from '../src/server/api_v4.js';
import { runEngine, stopEngine } from '../src/server/engine.js';
import { amplitudeRows, CIRCUIT_TEMPLATES, executeResearchRun } from '../public/app/q3d/research_runs.js';
import { pureDensity } from '../public/app/q3d/matrix_views.js';
import { BELL, STUDIES, defaultsFor, executeStudy, reportRows, verifyStudy } from '../public/app/q3d/studies.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const api = { post: async (url, args) => ({ result: await runEngine(url.split('/').at(-1), args) }) };
const studyOf = name => STUDIES.find(study => study.operation === name);
const all = new Map();
const check = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

try {
  for (const study of STUDIES) {
    const defaults = defaultsFor(study);
    if (study.operation === 'calibration') {
      const synthetic = await runEngine('calibration', { action: 'fake', shape: 'line', qubits: 3, seed: 2 });
      defaults.action = 'ingest';
      defaults.document = JSON.stringify(synthetic.as_properties);
    }
    const run = await executeStudy(api, study, defaults, BELL, 'test');
    assert.equal(run.result.manifest.operation, study.operation);
    assert.equal(run.result.manifest.engine, 'Rust');
    assert.match(run.result.manifest.engineVersion, /^\d+\.\d+/);
    const restored = await verifyStudy(JSON.parse(JSON.stringify(run)));
    assert.equal(restored.result.manifest.inputHash, run.result.manifest.inputHash);
    all.set(study.operation, restored.result.data);
  }
  check(all.get('schmidt').coefficients[0], Math.SQRT1_2);
  check(all.get('schmidt').entanglement_entropy_bits, 1);
  check(all.get('state_analysis').two_qubit.concurrence, 1);
  assert.ok(all.get('state_tomography').fidelity_to_true > 0.97);
  assert.equal(all.get('channel').trace_preserving, true);
  assert.equal(all.get('channel').completely_positive, true);
  assert.equal(all.get('sample').counts['01'], undefined);
  assert.equal(all.get('sample').counts['10'], undefined);
  assert.equal(Object.values(all.get('sample').counts).reduce((a,b) => a + b), 512);
  assert.equal(all.get('threshold_study').results.length, 10);
  assert.equal(all.get('qec_code').n, 9);
  assert.ok(all.get('protocols').signal_error_rate > 0 && all.get('protocols').secret_key_rate_per_pulse >= 0);
  assert.ok(all.get('decode').syndrome_cleared);
  assert.ok(all.get('potential_curve').points.every(row => Number.isFinite(row.exact)));
  assert.ok(all.get('molecular_vqe').energy < -1);
  assert.equal(all.get('calibration').round_trip.same_after_writing_and_reading, true);
  assert.equal(all.get('qml_study').advantage_claim, false);
  assert.equal(all.get('capability_check').accepted, false);
  assert.equal(all.get('cross_validate').passed, true);
  assert.ok(all.get('bosonic').fock_output.every(output => output.pattern[0] !== 1));
  assert.equal(STUDIES.length, 112);
  assert.ok(all.get('vqe') && Number.isFinite(all.get('vqe').energy));
  assert.ok(all.get('qaoa_hamiltonian') && Number.isFinite(all.get('qaoa_hamiltonian').approximation_ratio));
  assert.ok(all.get('anyons') && all.get('anyons').unitary === true);
  assert.ok(all.get('bosonic_code') && Number.isFinite(all.get('bosonic_code').infidelity));
  assert.ok(all.get('industry_benchmark') && all.get('industry_benchmark').use_case === 'unit_commitment');
  assert.ok(all.get('risk_benchmark') && all.get('risk_benchmark').use_case === 'derivative_pricing');
  assert.ok(all.get('backend_choice') && Array.isArray(all.get('backend_choice').considered));
  // Verify multi-molecule chemistry presets (LiH, HeH+, H2O) execute cleanly natively
  const molStudy = studyOf('molecule');
  for (const m of ['heh', 'lih', 'h2o']) {
    const r = await executeStudy(api, molStudy, { ...defaultsFor(molStudy), molecule: m }, null, 'test');
    assert.ok(Number.isFinite(r.result.data.hartree_fock.energy), `Molecule ${m} HF energy`);
  }
  assert.ok(Number.isFinite(all.get('qfi').qfi) && all.get('qfi').qfi > 0);
  assert.ok(all.get('zx_simplify') && typeof all.get('zx_simplify') === 'object');
  assert.ok(all.get('phase_estimation') && typeof all.get('phase_estimation') === 'object');
  assert.ok(all.get('classical_shadows') && typeof all.get('classical_shadows') === 'object');
  assert.ok(all.get('error_injection') && typeof all.get('error_injection') === 'object');
  assert.ok(all.get('memory_noise') && typeof all.get('memory_noise') === 'object');
  assert.ok(all.get('qsvt') && typeof all.get('qsvt') === 'object');
  assert.ok(all.get('fault_analysis') && typeof all.get('fault_analysis') === 'object');
  assert.ok(all.get('lattice_surgery') && typeof all.get('lattice_surgery') === 'object');
  assert.ok(all.get('geometry_optimize') && typeof all.get('geometry_optimize') === 'object');
  assert.ok(all.get('reaction_energy') && typeof all.get('reaction_energy') === 'object');
  assert.ok(all.get('cost_preflight') && typeof all.get('cost_preflight') === 'object');
  const small = studyOf('plan_method');
  const preflight = await executeStudy(api, small, { memory: 1 }, BELL, 'test');
  assert.equal(preflight.result.data.caps.max_memory_bytes, 1024 * 1024);
  const invalid = { ...preflight, id: 'tampered' };
  await assert.rejects(verifyStudy(invalid), /integrity/);
  await assert.rejects(executeStudy(api, studyOf('decode'), { ...defaultsFor(studyOf('decode')), errors: '0, 0' }, BELL, 'test'), /distinct/);
  await assert.rejects(executeStudy(api, studyOf('sample'), { ...defaultsFor(studyOf('sample')), source: 'invalid' }, BELL, 'test'));
  await assert.rejects(executeStudy(api, studyOf('schmidt'), { cut: 2 }, BELL, 'test'), /qubit on each side/);

  const points = all.get('potential_curve').points;
  const report = await runEngine('research_report', { title: 'H₂ fixtures', metrics: reportRows(Object.keys(points[0]), points) });
  assert.equal(report.round_trip.parquet, true);
  assert.equal(Buffer.from(report.parquet_base64, 'base64').subarray(0, 4).toString(), 'PAR1');

  for (const [name, expected] of Object.entries({
    w: { '001': 1 / 3, '010': 1 / 3, '100': 1 / 3 }, dense: { '11': 1 },
  })) {
    const circuit = CIRCUIT_TEMPLATES[name];
    const run = await executeResearchRun(api, { kind: 'circuit', circuit, noise: 0.03,
      noiseChannel: 'amplitude_damping', seed: 7, shots: 512 }, 'test', () => {});
    const { amplitudes } = run.result.snapshots.at(-1);
    for (const row of amplitudeRows(amplitudes, circuit.qubits)) check(row.probability, expected[row.basis] ?? 0);
    const rho = pureDensity(amplitudes);
    check(rho.re.reduce((sum, row, i) => sum + row[i], 0), 1);
    for (let r = 0; r < rho.re.length; r++) for (let c = 0; c < rho.re.length; c++) {
      check(rho.re[r][c], rho.re[c][r]);
      check(rho.im[r][c], -rho.im[c][r]);
    }
    assert.equal(run.result.manifest.input.noiseChannel, 'amplitude_damping');
    check(run.result.artifacts.noisy.trace, 1);
  }
  const root = mkdtempSync(path.join(os.tmpdir(), 'sqv-3d-study-'));
  const server = new EventEmitter();
  const v4 = installV4(server, { ROOT: root, PUBLIC: path.resolve('public'), getBlocks: () => [] });
  try {
    const request = (method, url, payload) => new Promise((resolve, reject) => {
      const input = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]);
      Object.assign(input, { url, method, headers: { host: '127.0.0.1:3000', 'x-sansqrit-token': v4.TOKEN } });
      let status;
      server.emit('request', input, { writeHead(code) { status = code; },
        end(body) {
          const data = JSON.parse(body);
          if (status < 300) resolve(data);
          else reject(new Error(`${status}: ${data.error}`));
        } });
    });
    const realApi = { post: (url, payload) => request('POST', url, payload) };
    const saved = await executeStudy(realApi, studyOf('schmidt'), { cut: 1 }, BELL, 'test');
    await request('POST', '/api/v4/runs', saved);
    const listed = await request('GET', '/api/v4/runs?kind=quantum3d-study');
    assert.equal(listed.runs[0].id, saved.id);
    const restored = await verifyStudy(await request('GET', '/api/v4/runs/' + saved.id));
    check(restored.result.data.entanglement_entropy_bits, 1);
  } finally {
    await v4.stop();
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`ok   3D Advanced Studies: ${all.size} native workflows, provenance, diagnostics, QEC, Parquet, reference states and matrix invariants`);
} finally {
  stopEngine();
}
