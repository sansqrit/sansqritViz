/**
 * src/agent/tools.js — what the model may do with flows: find blocks, read them, check a draft,
 * try it and hand it in. Nothing here writes a file, sends a request or runs code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { check, order } from '../flow/engine.js';

const short = (text, n) => (String(text || '').length > n ? `${String(text).slice(0, n - 1)}…` : String(text || ''));
const clip = (value, n = 20000) => short(typeof value === 'string' ? value : JSON.stringify(value), n);

/** The model's draft as a flow the canvas can open: known fields only, links numbered, blocks placed. */
export function toFlow(draft) {
  if (!draft || typeof draft !== 'object' || !Array.isArray(draft.nodes)) throw new Error('A flow needs a "nodes" list');
  if (draft.nodes.length > 120) throw new Error('A flow may hold at most 120 blocks');
  const nodes = draft.nodes.map((n, i) => ({
    id: String(n?.id || `n${i + 1}`), type: String(n?.type || ''), ...(n?.name ? { name: String(n.name).slice(0, 80) } : {}),
    params: n?.params && typeof n.params === 'object' && !Array.isArray(n.params) ? n.params : {},
  }));
  const links = (Array.isArray(draft.links) ? draft.links : []).map((l, i) => ({ id: `l${i + 1}`, from: String(l?.from), out: String(l?.out || 'out'), to: String(l?.to), in: String(l?.in || 'in') }));
  const flow = { version: 5, name: String(draft.name || 'Flow from the assistant').slice(0, 80), about: String(draft.about || '').slice(0, 500), vars: draft.vars && typeof draft.vars === 'object' ? draft.vars : {}, nodes, links, notes: [], groups: [] };
  const depth = new Map(), row = new Map();
  for (const id of order(flow).sorted) depth.set(id, Math.max(0, ...links.filter((l) => l.to === id).map((l) => (depth.get(l.from) ?? -1) + 1)));
  for (const n of nodes) { const d = depth.get(n.id) || 0, r = row.get(d) || 0; row.set(d, r + 1); n.x = 60 + d * 250; n.y = 150 + r * 140; }
  flow.notes = (Array.isArray(draft.notes) ? draft.notes : []).slice(0, 6).map((t, i) => ({ id: `t${i + 1}`, x: 60 + i * 440, y: 20, w: 420, text: String(t?.text ?? t).slice(0, 600) }));
  return flow;
}

/** Blocks a finished flow holds that write, send, run code or can cost money. */
export function cautions(flow, blocks) {
  return flow.nodes.filter((n) => { const d = blocks.get(n.type); return d && (d.effect || n.type === 'sansqrit_code' || n.type === 'run_flow'); })
    .map((n) => ({ id: n.id, type: n.type, name: blocks.get(n.type).name }));
}

const brief = (b) => ({ id: b.id, name: b.name, group: b.group, about: short(b.about, 150), in: b.in.map((p) => `${p.id}:${p.type}`), out: b.out.map((p) => `${p.id}:${p.type}`) });
const full = (b) => ({
  id: b.id, name: b.name, group: b.group, about: short(b.about, 600), writes_or_sends: Boolean(b.effect),
  in: b.in.map((p) => ({ id: p.id, type: p.type, optional: Boolean(p.optional), many: Boolean(p.many) })), out: b.out.map((p) => ({ id: p.id, type: p.type })),
  settings: b.params.map((p) => ({ id: p.id, label: p.label, type: p.type, default: p.default, ...(p.options ? { options: p.options.map((o) => (Array.isArray(o) ? o[0] : o)) } : {}), ...(p.required ? { required: true } : {}), ...(p.when ? { only_when: p.when } : {}), ...(p.help ? { help: short(p.help, 160) } : {}) })),
});

/** The blocks most flows are made of, listed up front so the model need not search for them. */
export function blockIndex(blocks) {
  const groups = new Map();
  for (const b of blocks.values()) {
    if (b.retired || b.group.startsWith('Engine')) continue;
    if (!groups.has(b.group)) groups.set(b.group, []);
    groups.get(b.group).push(b.id);
  }
  return `Block ids by group (more engine operations are found with search_blocks):\n${[...groups].map(([g, ids]) => `${g}: ${ids.join(' ')}`).join('\n')}`;
}

function search(blocks, query, group) {
  const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const scored = [];
  for (const b of blocks.values()) {
    if (b.retired || (group && b.group.toLowerCase() !== String(group).toLowerCase())) continue;
    const head = `${b.id} ${b.name}`.toLowerCase(), body = `${b.about} ${b.group}`.toLowerCase();
    const score = words.length ? words.reduce((s, w) => s + (head.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0), 0) : 1;
    if (score) scored.push([score, b]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, 25).map(([, b]) => brief(b));
}

const OBJECT = (properties, required = []) => ({ type: 'object', properties, required });
const FLOW = { type: 'object', description: 'The flow: name, about, vars, nodes, links, notes' };

export const TOOL_SPECS = {
  search_blocks: { description: 'Find blocks by what they do. Returns id, name, ports.', parameters: OBJECT({ query: { type: 'string' }, group: { type: 'string' } }) },
  get_blocks: { description: 'Full settings and ports of up to 12 blocks.', parameters: OBJECT({ ids: { type: 'array', items: { type: 'string' } } }, ['ids']) },
  list_examples: { description: 'The example flows that ship with the app.', parameters: OBJECT({}) },
  get_example: { description: 'One example flow, as JSON.', parameters: OBJECT({ file: { type: 'string' } }, ['file']) },
  check_flow: { description: 'Problems the canvas would mark, without running anything.', parameters: OBJECT({ flow: FLOW }, ['flow']) },
  try_flow: { description: 'Run the draft. Blocks that write, send, run code or take very long are skipped.', parameters: OBJECT({ flow: FLOW }, ['flow']) },
  finish_flow: { description: 'Hand in the finished flow.', parameters: OBJECT({ flow: FLOW, explanation: { type: 'string' }, steps: { type: 'array', items: OBJECT({ id: { type: 'string' }, why: { type: 'string' } }, ['id', 'why']) } }, ['flow', 'explanation']) },
};
export const EXPLAIN_TOOLS = ['search_blocks', 'get_blocks'];
export const specs = (names = Object.keys(TOOL_SPECS)) => names.map((name) => ({ name, ...TOOL_SPECS[name] }));

/** Run a draft in its own thread, so a heavy block can be stopped. */
export function tryInWorker({ flow, workspace, samples, python, share, timeoutMs = 45000, signal }) {
  return new Promise((resolve) => {
    const w = new Worker(new URL('./try_worker.js', import.meta.url), { workerData: { flow, workspace, samples, python: python || null, share: Boolean(share) }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    const done = (v) => { clearTimeout(timer); signal?.removeEventListener('abort', halt); resolve(v); w.terminate(); };
    const timer = setTimeout(() => done({ error: `The trial run was stopped after ${Math.round(timeoutMs / 1000)} seconds` }), timeoutMs);
    const halt = () => done({ error: 'Stopped' });
    signal?.addEventListener('abort', halt, { once: true });
    w.once('message', done);
    w.once('error', (e) => done({ error: e.message }));
  });
}

/**
 * The tools as functions. `emit` hears about each draft, so the canvas can show it while the model works.
 * Returns { run(name, input) → { content, isError, summary }, finished() }.
 */
export function createToolbox({ blocks, examplesDir, tryFlow, emit = () => {} }) {
  let finished = null;
  const problemsOf = (flow) => check(flow, blocks).map((p) => ({ level: p.level, text: p.text, ...(p.node ? { block: p.node } : {}) }));
  const examples = () => (examplesDir && fs.existsSync(examplesDir) ? fs.readdirSync(examplesDir).filter((f) => f.endsWith('.flow')) : []);
  const readExample = (file) => JSON.parse(fs.readFileSync(path.join(examplesDir, path.basename(file)), 'utf8'));

  const handlers = {
    search_blocks: ({ query, group }) => { const found = search(blocks, query, group); return { value: found, summary: `searched blocks for “${short(query || group, 40)}”: ${found.length} found` }; },
    get_blocks: ({ ids }) => {
      const wanted = (Array.isArray(ids) ? ids : [ids]).slice(0, 12).map(String);
      return { value: wanted.map((id) => (blocks.has(id) ? full(blocks.get(id)) : { id, error: 'There is no such block' })), summary: `read ${wanted.join(', ')}` };
    },
    list_examples: () => ({ value: examples().map((file) => { const j = readExample(file); return { file, name: j.name, about: j.about }; }), summary: 'listed the examples' }),
    get_example: ({ file }) => {
      if (!examples().includes(path.basename(String(file)))) return { value: 'There is no such example', isError: true, summary: 'asked for a missing example' };
      return { value: readExample(String(file)), summary: `opened the example ${path.basename(String(file))}` };
    },
    check_flow: ({ flow }) => {
      const made = toFlow(flow), problems = problemsOf(made), errors = problems.filter((p) => p.level === 'error').length;
      emit({ event: 'draft', flow: made });
      return { value: { ok: !errors, problems }, summary: errors ? `checked the draft: ${errors} to fix` : `checked the draft of ${made.nodes.length} blocks: no errors` };
    },
    async try_flow({ flow }) {
      const made = toFlow(flow), problems = problemsOf(made).filter((p) => p.level === 'error');
      emit({ event: 'draft', flow: made });
      if (problems.length) return { value: { ran: false, problems }, summary: 'not tried: the draft has errors' };
      const result = await tryFlow(made);
      if (result.error) return { value: { ran: false, error: result.error }, isError: true, summary: `trial run: ${short(result.error, 80)}` };
      const count = (s) => result.blocks.filter((b) => b.status === s).length;
      return { value: { ran: true, ...result }, summary: `tried it: ${count('done') + count('cached')} ran, ${count('failed')} failed, ${count('skipped')} skipped` };
    },
    finish_flow: ({ flow, explanation, steps }) => {
      const made = toFlow(flow), problems = problemsOf(made).filter((p) => p.level === 'error');
      if (problems.length || !made.nodes.length) return { value: { accepted: false, problems }, isError: true, summary: `not accepted: ${problems.length} error(s) left` };
      finished = {
        flow: made, explanation: String(explanation || '').slice(0, 6000),
        steps: (Array.isArray(steps) ? steps : []).filter((s) => made.nodes.some((n) => n.id === String(s?.id))).map((s) => ({ id: String(s.id), type: made.nodes.find((n) => n.id === String(s.id)).type, why: String(s.why || '').slice(0, 400) })),
        cautions: cautions(made, blocks),
      };
      return { value: { accepted: true }, summary: `handed in ${made.nodes.length} blocks` };
    },
  };

  return {
    finished: () => finished,
    async run(name, input) {
      if (!Object.hasOwn(handlers, name)) return { content: `There is no tool called ${name}`, isError: true, summary: `asked for an unknown tool ${short(name, 40)}` };
      try {
        const r = await handlers[name](input || {});
        return { content: clip(r.value), isError: Boolean(r.isError), summary: r.summary };
      } catch (e) { return { content: e.message, isError: true, summary: `${name}: ${short(e.message, 80)}` }; }
    },
  };
}
