/**
 * A trial run of a draft flow. Blocks that write, send, run code or could spend money are skipped;
 * slow blocks that only compute are allowed to run.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { catalog, withFlows } from '../flow/catalog.js';
import { createServices } from '../flow/services.js';
import { run } from '../flow/engine.js';

// Slow blocks that only compute on this computer. Every other slow block stays skipped, the engine
// ones included, because some engine operations can write files.
const MAY_RUN = ['quantum_classifier', 'quantum_or_classical', 'ibm_emulator_step', 'vqe', 'qaoa_graph', 'molecule', 'bond_scan', 'code_error'];

try {
  const blocks = new Map(await catalog());
  for (const id of MAY_RUN) {
    const def = blocks.get(id);
    if (def && !def.effect) blocks.set(id, { ...def, slow: false });
  }
  const { flow, workspace, samples, python, share } = workerData;
  const services = withFlows(createServices({ workspace, samples, python: python || undefined }), blocks);
  const results = {};
  const r = await run(flow, { catalog: blocks, services, preview: true, rows: share ? 5 : 1, emit: (e) => { if (e.event === 'result') results[e.id] = e; } });
  const out = flow.nodes.map((n) => {
    const state = r.nodes[n.id] || {}, seen = results[n.id];
    const ports = Object.fromEntries(Object.entries(seen?.ports || {}).map(([port, v]) => [port, v.kind === 'table'
      ? { rows: v.total, columns: v.columns.slice(0, 40), ...(share ? { sample: v.rows.slice(0, 5) } : {}) }
      : v.kind === 'circuit' ? { qubits: v.qubits, gates: v.gates }
        : { kind: v.kind }]));
    // messages can quote cell values, so they are cut short when rows are not shared
    const cut = (t) => (share ? t : String(t).slice(0, 200));
    return { id: n.id, type: n.type, status: state.status || 'not run', ...(state.error ? { error: cut(state.error) } : {}), ...(state.note ? { note: state.note } : {}), ...(share && seen?.notes?.length ? { notes: seen.notes.slice(0, 5) } : {}), ...(Object.keys(ports).length ? { ports } : {}) };
  });
  parentPort.postMessage({ status: r.status, blocks: out });
} catch (e) {
  parentPort.postMessage({ error: e.message || String(e) });
}
