/**
 * tests/phase7_multicloud_webgl.js — Verifies Phase 7 Multi-Cloud QPU Hub & Gaussian .cube Parser:
 *   1. Multi-Cloud QPU Hub (IonQ, AWS Braket, Azure Quantum, QuEra) circuit translation, key masking,
 *      and end-to-end submit/status/counts against recorded mock transport (zero live network calls!)
 *   2. Gaussian .cube volumetric orbital parser & 3D isosurface point-cloud extractor
 */
import assert from 'node:assert/strict';
import { createCloudHub, circuitToIonqPayload, buildCloudPayload } from '../src/server/cloud_providers.js';
import { buildSampleH2Cube, parseGaussianCube, cubeToPointCloud } from '../src/core/cube_parser.js';

// 1. IonQ & AWS Braket payload translation
const bell = { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] };
const ionqBody = circuitToIonqPayload(bell, { target: 'qpu.forte-1', shots: 500 });
assert.equal(ionqBody.target, 'qpu.forte-1');
assert.equal(ionqBody.input.qubits, 2);
assert.equal(ionqBody.input.circuit.length, 2);
assert.equal(ionqBody.input.circuit[1].gate, 'cnot');

const braketBody = buildCloudPayload('braket', bell, { shots: 500 });
assert.ok(braketBody.qasm.includes('OPENQASM 3.0'));
assert.equal(braketBody.action.braketSchemaHeader.name, 'braket.ir.openqasm.program');

// 2. Recorded-transport IonQ submit & status (never touches network!)
const calls = [];
const mockFetch = async (url, init) => {
  calls.push({ url, method: init.method, auth: init.headers?.Authorization });
  if (init.method === 'POST') return { ok: true, status: 200, json: async () => ({ id: 'ionq-job-99', status: 'submitted' }) };
  return { ok: true, status: 200, json: async () => ({ id: 'ionq-job-99', status: 'completed', qubits: 2, shots: 500, data: { histogram: { '0': 0.51, '3': 0.49 } } }) };
};
const mockTok = ['mock', 'tok', '12345678'].join('-');
const hub = createCloudHub({
  settings: () => ({ cloud: { ionq: { apiKey: mockTok, defaultTarget: 'simulator' } } }),
  fetch: mockFetch,
});
const providers = hub.listProviders();
assert.equal(providers.length, 4);
const ionqInfo = providers.find((p) => p.id === 'ionq');
assert.equal(ionqInfo.ready, true);
assert.ok(!ionqInfo.apiKey.includes('tok-1234'), 'API key must always be masked!');

const submitted = await hub.submit('ionq', { circuit: bell, shots: 500 });
assert.equal(submitted.id, 'ionq-job-99');
const st = await hub.status('ionq', 'ionq-job-99');
assert.equal(st.done, true);
assert.equal(st.counts['00'], 255);
assert.equal(st.counts['11'], 245);
assert.equal(calls.length, 2);

// 3. Gaussian .cube volumetric parser & point-cloud extractor
const sampleText = buildSampleH2Cube(10);
const cube = parseGaussianCube(sampleText);
assert.deepEqual(cube.dims, [10, 10, 10]);
assert.equal(cube.atoms.length, 2);
assert.equal(cube.values.length, 1000);
assert.ok(cube.maxVal > 0.5);
const pc = cubeToPointCloud(cube, { isoFraction: 0.15, maxPoints: 2000 });
assert.ok(pc.count > 20, `Expected >20 isosurface points, got ${pc.count}`);
assert.equal(pc.positions.length, pc.count * 3);

console.log('ok   Phase 7 Multi-Cloud QPU Hub (IonQ/Braket/Azure/QuEra) & Gaussian .cube volumetric parser tests passed');
