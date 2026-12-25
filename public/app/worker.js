/**
 * public/app/worker.js — module Web Worker that runs the shared quantum core off the UI thread.
 *
 * Protocol (see ctx.compute in main.js):
 *   → { id, module, fn, args }            call  (await import('/core/<module>.js'))[fn](...args)
 *   ← { id, progress: data }              zero or more, when the callee reports progress
 *   ← { id, ok: true, result }  |  { id, ok: false, error: { name, message, data } }
 *
 * Any argument that is the placeholder object {"__callback__": true} is replaced by a
 * function that posts its first argument back as a progress message, so core functions
 * taking `onProgress` / `callback` options work unchanged. Placeholders are also replaced
 * one level deep inside option objects.
 */
const modules = new Map();
async function load(name) {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Bad module name "${name}"`);
  if (!modules.has(name)) modules.set(name, import(`/core/${name}.js`));
  return modules.get(name);
}

function hydrate(arg, id) {
  const cb = (data) => { try { self.postMessage({ id, progress: data }); } catch { /* unclonable progress payloads are dropped */ } };
  if (arg && typeof arg === 'object' && arg.__callback__ === true) return cb;
  if (arg && typeof arg === 'object' && !ArrayBuffer.isView(arg) && !Array.isArray(arg)) {
    let out = arg;
    for (const [k, v] of Object.entries(arg)) if (v && typeof v === 'object' && v.__callback__ === true) { if (out === arg) out = { ...arg }; out[k] = cb; }
    return out;
  }
  return arg;
}

/** Strip functions and class instances that cannot be structured-cloned. */
function sanitize(v, depth = 0) {
  if (v === null || v === undefined) return v;
  const t = typeof v;
  if (t === 'function') return undefined;
  if (t === 'bigint') return v.toString();
  if (t !== 'object') return v;
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return v;
  if (depth > 12) return undefined;
  if (Array.isArray(v)) return v.map(x => sanitize(x, depth + 1));
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), sanitize(x, depth + 1)]));
  if (v instanceof Set) return [...v].map(x => sanitize(x, depth + 1));
  if (typeof v.toJSON === 'function' && v.constructor && v.constructor !== Object) return sanitize(v.toJSON(), depth + 1);
  const out = {};
  for (const [k, x] of Object.entries(v)) { const s = sanitize(x, depth + 1); if (s !== undefined) out[k] = s; }
  return out;
}

self.onmessage = async (ev) => {
  const { id, module, fn, args } = ev.data;
  try {
    const mod = await load(module);
    const target = fn.split('.').reduce((o, k) => (o === undefined || o === null ? o : o[k]), mod);
    if (typeof target !== 'function') throw new Error(`/core/${module}.js has no function "${fn}"`);
    const result = await target(...(args || []).map(a => hydrate(a, id)));
    self.postMessage({ id, ok: true, result: sanitize(result) });
  } catch (e) {
    self.postMessage({ id, ok: false, error: { name: e && e.name, message: (e && e.message) || String(e), data: sanitize(e && (e.data || e.details || e.estimate)) } });
  }
};
