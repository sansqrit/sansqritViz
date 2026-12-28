/** src/flow/catalog.js — every block, and the description of them that the canvas shows. */
import path from 'node:path';
import { DATA } from './blocks/data.js';
import { LEARN } from './blocks/learn.js';
import { QUANTUM } from './blocks/quantum.js';
import { OUTPUT } from './blocks/output.js';
import { BPMN } from './blocks/bpmn.js';
import { MARKET } from './blocks/market.js';
import { nativeBlock } from './blocks/native.js';
import { engineCatalog } from '../server/engine.js';
import { FlowError, isTable } from './table.js';
import { run } from './engine.js';

export const GROUPS = ['Sources', 'Rows', 'Columns', 'Combine', 'Summarise', 'Quality', 'Learn', 'Plan', 'Circuits', 'Algorithms', 'Run', 'Quantum studies', 'Charts', 'Outputs', 'Flow', 'BPMN'];
let cached = null;

/** What an old block becomes when nothing here does its work. It never runs, and it says why. */
export const OLD_BLOCK = {
  id: 'old_block', name: 'Old block', group: 'Flow', icon: 'alert', shape: 'task',
  about: 'A block from the old canvas that has no equivalent here. Its note says what it was and what to use instead. Replace it, or take it out, before the flow will run.',
  retired: 'this block came from the old canvas and does no work here. Its "Why" setting says what to use instead',
  in: [{ id: 'in', type: 'any', label: 'Anything', optional: true, many: true }], out: [],
  params: [{ id: 'was', label: 'It was', type: 'text', default: '' }, { id: 'why', label: 'Why it is here', type: 'code', default: '' }],
  run: ({ p }) => { throw new FlowError(`"${p.was || 'This old block'}" does no work here. ${p.why || ''}`.trim()); },
};

export async function catalog() {
  if (cached) return cached;
  const m = new Map(), add = (b) => { if (m.has(b.id)) throw new Error(`Two blocks are called ${b.id}`); m.set(b.id, b); };
  for (const b of [...DATA, ...LEARN, ...QUANTUM, ...OUTPUT, ...BPMN, ...MARKET, OLD_BLOCK]) add(b);
  try { for (const op of await engineCatalog()) add(nativeBlock(op)); cached = m; } catch (e) { m.missing = e.message; }   // without the engine the other blocks still work
  return m;
}
export const describe = (b) => { const { run: _, stamp: __, ...rest } = b; return rest; };

/** Services that can also run a saved flow as one block. */
export function withFlows(services, blocks, read) {
  const all = { ...services, runFlow: async (rel, { table, vars, depth, signal }) => {
    let flow; try { flow = JSON.parse(read ? read(rel) : services.readText(rel)); } catch (e) { throw e instanceof FlowError ? e : new FlowError(`"${rel}" is not a flow`); }
    if (!Array.isArray(flow.nodes)) throw new FlowError(`"${rel}" is an old flow. Open it once on the canvas and save it`);
    const missing = new Set(['flow_output']); const outs = flow.nodes.filter((n) => missing.has(n.type)); if (outs.length !== 1) throw new FlowError(`"${path.basename(rel)}" needs exactly one "Flow output" block`);
    const r = await run(flow, { catalog: blocks, vars, depth, signal, until: outs[0].id, services: { ...all, flowInput: table } });
    if (r.status === 'invalid') throw new FlowError(`"${path.basename(rel)}": ${r.problems[0].text}`);
    const bad = Object.values(r.nodes).find((n) => n.status === 'failed'); if (bad) throw new FlowError(`"${path.basename(rel)}": ${bad.error}`);
    const out = r.results.get(outs[0].id)?.out; if (!isTable(out)) throw new FlowError(`"${path.basename(rel)}" gave no table`); return out;
  } };
  return all;
}
