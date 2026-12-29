/**
 * src/server/cloud_providers.js — Unified Multi-Cloud QPU Execution Hub
 * supporting IonQ Cloud, AWS Braket, Azure Quantum, and QuEra alongside IBM Quantum.
 *
 * Strictly opt-in: nothing contacts any external provider until the user saves
 * credentials in Settings -> Multi-Cloud QPU Accounts. Keys are masked on every
 * read and never echoed in logs or errors. Every path is testable via injected `fetch`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Circuit } from '../core/circuit.js';
import { toQasm3 } from '../core/qasm.js';

export const CLOUD_PROVIDERS = {
  ionq: {
    id: 'ionq',
    name: 'IonQ Cloud',
    modality: 'Trapped-Ion (All-to-All)',
    defaultEndpoint: 'https://api.ionq.co/v0.3',
    defaultTarget: 'simulator',
    fields: [{ id: 'apiKey', label: 'IonQ API Key', secret: true, placeholder: 'Paste your IonQ Cloud API key' }],
    catalogBackends: [
      { name: 'simulator', qubits: 29, status: 'online', simulator: true, modality: 'IonQ Ideal/Noise Simulator' },
      { name: 'qpu.aria-1', qubits: 25, status: 'online', simulator: false, modality: 'Trapped-Ion Aria-1' },
      { name: 'qpu.forte-1', qubits: 36, status: 'online', simulator: false, modality: 'Trapped-Ion Forte-1' },
    ],
  },
  braket: {
    id: 'braket',
    name: 'AWS Braket',
    modality: 'Multi-Modality (IonQ / IQM / QuEra / Rigetti)',
    defaultEndpoint: 'https://braket.us-east-1.amazonaws.com',
    defaultTarget: 'arn:aws:braket:::device/quantum-simulator/amazon/sv1',
    fields: [
      { id: 'apiKey', label: 'Braket Gateway Token / Access Key', secret: true, placeholder: 'Bearer token or IAM key' },
      { id: 's3Bucket', label: 'S3 Output Bucket', secret: false, placeholder: 'amazon-braket-my-bucket' },
      { id: 'region', label: 'AWS Region', secret: false, placeholder: 'us-east-1' },
    ],
    catalogBackends: [
      { name: 'arn:aws:braket:::device/quantum-simulator/amazon/sv1', qubits: 34, status: 'online', simulator: true, modality: 'AWS SV1 Statevector' },
      { name: 'arn:aws:braket:us-east-1::device/qpu/ionq/Forte-1', qubits: 36, status: 'online', simulator: false, modality: 'IonQ Forte via Braket' },
      { name: 'arn:aws:braket:us-east-1::device/qpu/quera/Aquila', qubits: 256, status: 'online', simulator: false, modality: 'QuEra Aquila Neutral-Atom' },
      { name: 'arn:aws:braket:eu-north-1::device/qpu/iqm/Garnet', qubits: 20, status: 'online', simulator: false, modality: 'IQM Garnet Superconducting' },
    ],
  },
  azure: {
    id: 'azure',
    name: 'Azure Quantum',
    modality: 'Multi-Modality (Quantinuum / IonQ / Pasqal)',
    defaultEndpoint: 'https://eastus.quantum.azure.com',
    defaultTarget: 'quantinuum.sim.h1-1e',
    fields: [
      { id: 'apiKey', label: 'Azure Bearer / SAS Token', secret: true, placeholder: 'Azure Quantum access token' },
      { id: 'resourceId', label: 'Workspace Resource ID', secret: false, placeholder: '/subscriptions/.../workspaces/...' },
    ],
    catalogBackends: [
      { name: 'quantinuum.sim.h1-1e', qubits: 20, status: 'online', simulator: true, modality: 'Quantinuum H1-1 Emulator' },
      { name: 'quantinuum.qpu.h1-1', qubits: 20, status: 'online', simulator: false, modality: 'Quantinuum H1-1 Trapped-Ion' },
      { name: 'quantinuum.qpu.h2-1', qubits: 56, status: 'online', simulator: false, modality: 'Quantinuum H2-1 Trapped-Ion' },
      { name: 'ionq.qpu.aria-1', qubits: 25, status: 'online', simulator: false, modality: 'IonQ Aria via Azure' },
    ],
  },
  quera: {
    id: 'quera',
    name: 'QuEra Cloud (Aquila / Bloqade)',
    modality: 'Neutral-Atom 2D Rydberg Array',
    defaultEndpoint: 'https://api.quera.com/v1',
    defaultTarget: 'aquila',
    fields: [{ id: 'apiKey', label: 'QuEra API Key', secret: true, placeholder: 'Paste your QuEra Cloud API key' }],
    catalogBackends: [
      { name: 'aquila', qubits: 256, status: 'online', simulator: false, modality: '256-Atom Rb-87 Rydberg QPU' },
    ],
  },
};

function mask(v) {
  if (!v) return null;
  const s = String(v);
  return s.length <= 8 ? '•'.repeat(s.length) : `${s.slice(0, 4)}${'•'.repeat(Math.max(4, s.length - 8))}${s.slice(-4)}`;
}

/** Convert a Sansqrit circuit JSON to native IonQ JSON body (v0.3 gate set). */
export function circuitToIonqPayload(circuitJson, { target = 'simulator', shots = 1024, name = 'sansqrit-job' } = {}) {
  const c = Circuit.from(circuitJson);
  const gates = [];
  for (const op of c.ops) {
    const g = String(op.gate || '').toLowerCase();
    if (g === 'measure' || g === 'barrier' || g === 'id') continue;
    if (['h', 'x', 'y', 'z', 's', 't'].includes(g)) gates.push({ gate: g, target: op.qubits[0] });
    else if (g === 'sdg') gates.push({ gate: 'si', target: op.qubits[0] });
    else if (g === 'tdg') gates.push({ gate: 'ti', target: op.qubits[0] });
    else if (g === 'sx') gates.push({ gate: 'v', target: op.qubits[0] });
    else if (g === 'sxdg') gates.push({ gate: 'vi', target: op.qubits[0] });
    else if (['rx', 'ry', 'rz'].includes(g)) gates.push({ gate: g, target: op.qubits[0], rotation: Number(op.params?.[0] ?? 0) });
    else if (g === 'cx' || g === 'cnot') gates.push({ gate: 'cnot', control: op.qubits[0], target: op.qubits[1] });
    else if (g === 'swap') gates.push({ gate: 'swap', targets: [op.qubits[0], op.qubits[1]] });
    else if (g === 'cz') {
      gates.push({ gate: 'h', target: op.qubits[1] });
      gates.push({ gate: 'cnot', control: op.qubits[0], target: op.qubits[1] });
      gates.push({ gate: 'h', target: op.qubits[1] });
    } else if (g === 'ccx' || g === 'toffoli') {
      gates.push({ gate: 'cnot', controls: [op.qubits[0], op.qubits[1]], target: op.qubits[2] });
    } else {
      throw new Error(`IonQ v0.3 translator does not directly map gate "${g}" — transpile to {h,rx,ry,rz,cx} first.`);
    }
  }
  return {
    name,
    target,
    shots,
    input: { qubits: c.qubits, gateset: 'qis', circuit: gates },
  };
}

/** Build a provider-specific submission payload (IonQ JSON or OpenQASM 3.0). */
export function buildCloudPayload(providerId, circuitJson, opts = {}) {
  const spec = CLOUD_PROVIDERS[providerId];
  if (!spec) throw new Error(`Unknown cloud provider "${providerId}"`);
  const shots = Math.max(1, Math.min(100000, Math.round(Number(opts.shots ?? 1024))));
  const target = opts.backend || spec.defaultTarget;
  if (providerId === 'ionq') return circuitToIonqPayload(circuitJson, { target, shots, name: opts.name || 'sansqrit-job' });
  const qasm = toQasm3(Circuit.from(circuitJson), { includeStdgates: true });
  return {
    provider: providerId,
    target,
    shots,
    name: opts.name || 'sansqrit-job',
    action: { braketSchemaHeader: { name: 'braket.ir.openqasm.program', version: '1' }, source: qasm },
    qasm,
  };
}

export function createCloudHub({ settings, fetch: customFetch, storeFile } = {}) {
  const call = customFetch || globalThis.fetch;
  const getSettings = () => (typeof settings === 'function' ? settings() : settings || {});
  const loadJobs = () => {
    if (!storeFile) return {};
    try { return JSON.parse(fs.readFileSync(storeFile, 'utf8')); } catch { return {}; }
  };
  const saveJobs = (obj) => {
    if (!storeFile) return;
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    fs.writeFileSync(storeFile, JSON.stringify(obj, null, 2));
  };
  let memJobs = loadJobs();

  const credsFor = (id) => {
    const saved = (getSettings().cloud || {})[id] || {};
    const spec = CLOUD_PROVIDERS[id];
    if (!spec) throw new Error(`Unknown provider "${id}"`);
    return {
      ...saved,
      endpoint: saved.endpoint || spec.defaultEndpoint,
      ready: Boolean(saved.apiKey),
    };
  };

  function listProviders() {
    return Object.values(CLOUD_PROVIDERS).map((spec) => {
      const c = credsFor(spec.id);
      return {
        id: spec.id,
        name: spec.name,
        modality: spec.modality,
        endpoint: c.endpoint,
        ready: c.ready,
        apiKey: mask(c.apiKey),
        defaultTarget: c.defaultTarget || spec.defaultTarget,
        fields: spec.fields,
        backends: spec.catalogBackends,
      };
    });
  }

  async function submit(providerId, { circuit, backend, shots = 1024, name } = {}) {
    const c = credsFor(providerId);
    if (!c.ready) throw new Error(`No API credentials saved for ${CLOUD_PROVIDERS[providerId].name}. Add them in Settings → Multi-Cloud QPU Accounts.`);
    const payload = buildCloudPayload(providerId, circuit, { backend: backend || c.defaultTarget, shots, name });
    const url = providerId === 'ionq' ? `${c.endpoint}/jobs` : `${c.endpoint}/quantum-tasks`;
    const headers = providerId === 'ionq'
      ? { 'Content-Type': 'application/json', Authorization: `apiKey ${c.apiKey}` }
      : { 'Content-Type': 'application/json', Authorization: `Bearer ${c.apiKey}` };
    const res = await call(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${CLOUD_PROVIDERS[providerId].name} returned HTTP ${res.status}: ${data.message || data.error || 'submission rejected'}`);
    const id = data.id || data.quantumTaskArn || `${providerId}_${Date.now().toString(36)}`;
    const record = {
      id, provider: providerId, backend: payload.target, shots,
      state: data.status || 'submitted', submittedAt: new Date().toISOString(),
    };
    memJobs[id] = record;
    saveJobs(memJobs);
    return record;
  }

  async function status(providerId, jobId) {
    const c = credsFor(providerId);
    if (!c.ready) throw new Error(`No credentials saved for ${providerId}.`);
    const url = providerId === 'ionq' ? `${c.endpoint}/jobs/${encodeURIComponent(jobId)}` : `${c.endpoint}/quantum-tasks/${encodeURIComponent(jobId)}`;
    const headers = providerId === 'ionq' ? { Authorization: `apiKey ${c.apiKey}` } : { Authorization: `Bearer ${c.apiKey}` };
    const res = await call(url, { method: 'GET', headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${CLOUD_PROVIDERS[providerId].name} status failed (${res.status})`);
    const state = data.status || 'unknown';
    const done = /^(completed|done|failed|canceled|cancelled)$/i.test(state);
    const failed = /^(failed|canceled|cancelled)$/i.test(state);
    // IonQ returns histogram probabilities keyed by decimal index string in data.data.histogram
    let counts = null;
    const hist = data.data?.histogram || data.results?.counts;
    if (hist && typeof hist === 'object') {
      const qubits = Number(data.qubits || 2);
      const totalShots = Number(data.shots || memJobs[jobId]?.shots || 1024);
      counts = {};
      for (const [k, v] of Object.entries(hist)) {
        const bs = (k.length === qubits && /^[01]+$/.test(k)) ? k : Number(k).toString(2).padStart(qubits, '0');
        counts[bs] = v <= 1 ? Math.round(v * totalShots) : Math.round(v);
      }
    }
    if (memJobs[jobId]) { memJobs[jobId].state = state; saveJobs(memJobs); }
    return { id: jobId, provider: providerId, state, done, failed, counts, raw: data };
  }

  return { listProviders, submit, status, jobs: () => Object.values(memJobs) };
}
