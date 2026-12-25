/**
 * src/flow/engine.js — checks and runs a flow.
 *
 * A flow is { version, name, vars: {name: value}, nodes: [{id, type, x, y, name, params, disabled, onError, retries}],
 * links: [{id, from, out, to, in, disabled}], notes, groups }.
 * Rules that never bend: a block that fails says why and gives nothing to the blocks after it; nothing is
 * passed through unless the block was switched off on purpose; an unknown block is an error.
 */
import { createHash } from 'node:crypto';
import { FlowError, isTable, isNull } from './table.js';

export const PORT_TYPES = ['table', 'circuit', 'model', 'value', 'chart', 'any'];
/** Can an output of type a feed an input of type b? */
export const fits = (a, b) => a === b || a === 'any' || b === 'any' || (b === 'value' && a === 'model');
export const ERROR_PORT = { id: 'error', type: 'table', label: 'Error' };
export const outputsOf = (def, node) => (node.onError === 'output' ? [...def.out, ERROR_PORT] : def.out);

const shown = (def, p, params) => !p.when || Object.entries(p.when).every(([k, v]) => [].concat(v).includes(params[k] ?? def.params.find((q) => q.id === k)?.default));
export function paramsOf(def, node) {
  const out = {};
  for (const p of def.params) out[p.id] = node.params && node.params[p.id] !== undefined ? node.params[p.id] : p.default;
  return out;
}
/** ${name} becomes the flow variable; a text that is only ${name} keeps the variable's type. */
export function fill(value, vars) {
  if (typeof value === 'string') {
    const whole = /^\$\{(\w+)\}$/.exec(value), get = (n) => { if (!Object.hasOwn(vars, n)) throw new FlowError(`The variable "${n}" is not defined. Add it under Variables.`); return vars[n]; };
    return whole ? get(whole[1]) : value.replace(/\$\{(\w+)\}/g, (_, n) => String(get(n)));
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

const nameOf = (node, def) => node.name || def?.name || node.type;
const active = (flow) => (flow.links || []).filter((l) => !l.disabled);

/** Order the blocks; blocks in a loop are returned separately. */
export function order(flow) {
  const need = new Map(flow.nodes.map((n) => [n.id, 0])), next = new Map(flow.nodes.map((n) => [n.id, []]));
  for (const l of active(flow)) if (need.has(l.from) && need.has(l.to)) { need.set(l.to, need.get(l.to) + 1); next.get(l.from).push(l.to); }
  const ready = [...need].filter(([, k]) => !k).map(([id]) => id), sorted = [];
  while (ready.length) { const id = ready.shift(); sorted.push(id); for (const t of next.get(id)) { need.set(t, need.get(t) - 1); if (!need.get(t)) ready.push(t); } }
  return { sorted, loop: flow.nodes.map((n) => n.id).filter((id) => !sorted.includes(id)) };
}

/** Everything wrong with a flow, before anything runs: [{node|link, level: 'error'|'warn', text}] */
export function check(flow, catalog) {
  const out = [], byId = new Map();
  const say = (level, text, at = {}) => out.push({ level, text, ...at });
  for (const n of flow.nodes || []) { if (byId.has(n.id)) say('error', `Two blocks have the id ${n.id}`, { node: n.id }); byId.set(n.id, n); }
  const defOf = (n) => catalog.get(n.type);
  for (const l of flow.links || []) {
    const a = byId.get(l.from), b = byId.get(l.to);
    if (!a || !b) { say('error', 'A connection has lost one of its blocks', { link: l.id }); continue; }
    const da = defOf(a), db = defOf(b);
    if (!da || !db || da.retired || db.retired) continue;
    const o = outputsOf(da, a).find((p) => p.id === l.out), i = db.in.find((p) => p.id === l.in);
    if (!o || !i) say('error', `${nameOf(a, da)} → ${nameOf(b, db)}: the ${o ? 'input' : 'output'} "${o ? l.in : l.out}" does not exist`, { link: l.id });
    else if (!fits(o.type, i.type)) say('error', `${nameOf(a, da)} gives a ${o.type}, but ${nameOf(b, db)} needs a ${i.type}`, { link: l.id });
  }
  for (const id of order(flow).loop) say('error', 'This block is part of a circle, so nothing in the circle can start', { node: id });
  for (const n of flow.nodes || []) {
    const d = defOf(n), at = { node: n.id };
    if (!d) { say('error', `Unknown block "${n.type}"`, at); continue; }
    if (d.retired) { say('error', `${d.name}: ${d.retired}`, at); continue; }
    if (n.disabled) continue;
    for (const p of d.in) {
      const k = active(flow).filter((l) => l.to === n.id && l.in === p.id).length;
      if (!k && !p.optional) say('error', `Connect a ${p.type} to "${p.label}"`, at);
      if (k > 1 && !p.many) say('error', `"${p.label}" takes one connection, but ${k} are attached`, at);
    }
    const params = paramsOf(d, n);
    for (const p of d.params) {
      if (!shown(d, p, params)) continue;
      let v; try { v = fill(params[p.id], flow.vars || {}); } catch (e) { say('error', e.message, at); continue; }
      if (p.required && (isNull(v) || (Array.isArray(v) && !v.length))) say('error', `${p.label} is empty`, at);
      else if (p.type === 'number' && !isNull(v)) {
        const x = Number(v);
        if (Number.isNaN(x)) say('error', `${p.label} must be a number`, at);
        else if (p.min !== undefined && x < p.min) say('error', `${p.label} must be at least ${p.min}`, at);
        else if (p.max !== undefined && x > p.max) say('error', `${p.label} must be at most ${p.max}`, at);
      } else if (p.type === 'select' && !isNull(v) && !p.options.some((o) => String(Array.isArray(o) ? o[0] : o) === String(v))) say('error', `${p.label}: "${v}" is not one of the choices`, at);
    }
    if (d.out.length && !active(flow).some((l) => l.from === n.id) && !d.end) say('warn', 'Nothing uses the result of this block', at);
  }
  if (!(flow.nodes || []).length) say('error', 'The flow has no blocks');
  return out;
}

const typedParams = (def, params) => {
  const out = {};
  for (const p of def.params) {
    let v = params[p.id];
    if (p.type === 'number') v = isNull(v) ? null : Number(v);
    else if (p.type === 'bool') v = v === true || v === 'true';
    out[p.id] = v;
  }
  return out;
};
const hash = (s) => createHash('sha256').update(s).digest('hex');
export const sizeOf = (v) => (isTable(v) ? v.rows.length : null);

/** What the screen needs to show a value, without sending all of it. */
export function preview(v, rows = 200) {
  if (isTable(v)) return { kind: 'table', columns: v.columns, rows: v.rows.slice(0, rows), total: v.rows.length, cut: v.rows.length > rows };
  if (v && v.svg && v.chart) return { kind: 'chart', ...v };
  if (v && v.gate_model) { const c = v.circuit || {}; const ops = c.ops || []; return { kind: 'circuit', circuit: c, qubits: c.qubits || 0, gates: ops.length, measures: ops.filter((o) => o.gate === 'measure').length, parameters: [...new Set(ops.flatMap((o) => (o.params || []).filter((p) => typeof p === 'string')))] }; }
  let text; try { text = JSON.stringify(v, null, 2); } catch { text = String(v); }
  return { kind: 'value', value: text === undefined ? null : text.length <= 60000 ? v : undefined, text: (text ?? 'nothing').slice(0, 60000), cut: (text ?? '').length > 60000 };
}

/**
 * Run a flow. opts: { catalog, emit(event), signal, cache: Map, until: node id, preview: true to skip slow and writing blocks, services }
 * → { status, results: Map(node → {port: value}), nodes: {id: {status, ms, rows, error}} }
 */
export async function run(flow, opts) {
  const { catalog, emit = () => {}, signal, cache, until, services = {} } = opts, vars = { ...(flow.vars || {}), ...(opts.vars || {}) };
  let wanted = new Set(flow.nodes.map((n) => n.id));
  if (until) {
    if (!wanted.has(until)) throw new FlowError('The block to run was not found');
    wanted = new Set([until]);
    for (let grew = true; grew;) { grew = false; for (const l of active(flow)) if (wanted.has(l.to) && !wanted.has(l.from)) { wanted.add(l.from); grew = true; } }
  }
  const part = { ...flow, vars, nodes: flow.nodes.filter((n) => wanted.has(n.id)), links: active(flow).filter((l) => wanted.has(l.from) && wanted.has(l.to)) };
  const problems = check(part, catalog).filter((p) => p.level === 'error');
  const bad = new Map(); for (const p of problems) { const id = p.node || part.links.find((l) => l.id === p.link)?.to; if (id && !bad.has(id)) bad.set(id, p.text); }
  if (!part.nodes.length) throw new FlowError('The flow has no blocks');
  if (problems.length && !opts.preview) return { status: 'invalid', problems, nodes: {}, results: new Map() };

  const results = new Map(), keys = new Map(), nodes = {}, started = performance.now();
  const say = (id, status, extra = {}) => { nodes[id] = { ...nodes[id], status, ...extra }; emit({ event: 'node', id, ...nodes[id] }); };
  const stop = new AbortController(), halted = () => signal?.aborted || stop.signal.aborted;
  let stopped = null;

  async function one(id) {
    const node = part.nodes.find((n) => n.id === id), def = catalog.get(node.type), links = part.links.filter((l) => l.to === id);
    if (halted()) return say(id, 'skipped', { note: signal?.aborted ? 'Stopped' : 'Stopped after an earlier error' });
    if (bad.has(id)) return say(id, 'failed', { error: bad.get(id) });
    const inputs = {}, inKeys = [];
    let failed = null, idle = 0;
    for (const p of def.in) {
      const mine = links.filter((l) => l.in === p.id), got = [];
      for (const l of mine) {
        const st = nodes[l.from].status, value = results.get(l.from)?.[l.out];
        if (value !== undefined) { got.push(value); inKeys.push(`${p.id}:${keys.get(l.from)}:${l.out}`); } else if (st === 'failed' || nodes[l.from].cause) failed = nodes[l.from].cause || l.from; else idle++;
      }
      if (p.many) inputs[p.id] = got; else inputs[p.id] = got[0];
      if (!got.length && mine.length && !p.optional) { if (failed) return say(id, 'skipped', { cause: failed, note: 'An earlier block failed' }); return say(id, 'skipped', { note: 'This branch was not taken' }); }
    }
    if (failed) return say(id, 'skipped', { cause: failed, note: 'An earlier block failed' });
    if (idle && links.length === idle) return say(id, 'skipped', { note: 'This branch was not taken' });
    if (node.disabled) {
      const out = {};
      for (const o of def.out) { const i = def.in.find((q) => inputs[q.id] !== undefined && !Array.isArray(inputs[q.id]) && fits(q.type, o.type)); if (i) out[o.id] = inputs[i.id]; }
      if (def.out.length && !Object.keys(out).length) return say(id, 'skipped', { note: 'Switched off, and it has no input to pass on' });
      results.set(id, out); keys.set(id, hash(`off:${inKeys}`));
      return say(id, 'off', { note: 'Switched off: the input is passed on unchanged' });
    }
    if (opts.preview && (def.effect || def.slow)) return say(id, 'skipped', { note: def.effect ? 'Runs only when you press Run' : 'Takes longer, so it waits for Run' });
    const raw = fill(paramsOf(def, node), vars), params = typedParams(def, raw), key = hash(JSON.stringify([node.type, raw, inKeys, def.stamp ? def.stamp(params, services) : 0]));
    keys.set(id, key);
    const keep = cache && !def.effect && !def.fresh, hit = keep && cache.get(key);
    const done = (out, extra) => {
      results.set(id, out);
      const ports = {}; for (const [k, v] of Object.entries(out)) if (v !== undefined) ports[k] = preview(v, opts.rows);
      say(id, extra.cached ? 'cached' : 'done', { ...extra, counts: Object.fromEntries(Object.entries(out).filter(([, v]) => isTable(v)).map(([k, v]) => [k, v.rows.length])) });
      emit({ event: 'result', id, ports, notes: extra.notes });
    };
    if (hit) { cache.delete(key); cache.set(key, hit); return done(hit.out, { ms: hit.ms, cached: true, notes: hit.notes }); }
    say(id, 'running');
    const t0 = performance.now(), tries = Math.min(10, Math.max(0, Number(node.retries) || 0)) + 1;
    for (let k = 1; ; k++) {
      const notes = [];
      try {
        const out = await def.run({ in: inputs, p: params, vars, signal, note: (t) => { notes.push(String(t)); }, node, services, depth: opts.depth || 0 });
        if (signal?.aborted) return say(id, 'skipped', { note: 'Stopped' });
        for (const o of def.out) if (o.type === 'table' && out[o.id] !== undefined && !isTable(out[o.id])) throw new Error(`internal: ${node.type}.${o.id} is not a table`);
        const ms = performance.now() - t0;
        if (keep) { cache.set(key, { out, ms, notes }); while (cache.size > 200) cache.delete(cache.keys().next().value); }
        return done(out, { ms, notes, tries: k > 1 ? k : undefined });
      } catch (e) {
        if (signal?.aborted) return say(id, 'skipped', { note: 'Stopped' });
        if (k < tries) { emit({ event: 'log', id, text: `Try ${k} failed: ${e.message}` }); await new Promise((r) => setTimeout(r, Math.min(5000, 200 * 2 ** k))); continue; }
        const ms = performance.now() - t0;
        if (node.onError === 'output') { const out = { error: { columns: ['block', 'message', 'tries'], rows: [[nameOf(node, def), e.message, k]] } }; done(out, { ms, notes: [`Failed, and the error was sent on: ${e.message}`] }); return say(id, 'warned', { error: e.message }); }
        say(id, 'failed', { error: e.message, ms, tries: k > 1 ? k : undefined });
        if (node.onError === 'stop') { stopped = id; stop.abort(); }
        return undefined;
      }
    }
  }
  // Every block starts as soon as the blocks before it have ended.
  const jobs = new Map(), { sorted, loop } = order(part);
  for (const id of loop) say(id, 'failed', { error: 'This block is part of a circle' });
  for (const id of sorted) say(id, 'waiting');
  for (const id of sorted) jobs.set(id, Promise.all(part.links.filter((l) => l.to === id && jobs.has(l.from)).map((l) => jobs.get(l.from))).then(() => new Promise((r) => { setImmediate(r); })).then(() => one(id)));
  await Promise.all(jobs.values());
  const states = Object.values(nodes).map((n) => n.status);
  const status = signal?.aborted ? 'stopped' : states.includes('failed') ? 'failed' : 'done';
  return { status, stoppedBy: stopped, results, nodes, keys, ms: performance.now() - started };
}
