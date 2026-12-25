/**
 * The promise an interface makes, written down so breaking it is noticed here rather than by
 * whoever built against it.
 *
 * A contract is the shape of a request and a response: which fields exist and what type each one
 * is. It is pinned to a file, and every release compares the live shape against the pin. The
 * comparison tells the two apart, because they are not the same thing:
 *
 *   breaking   a field that was there is gone, or its type changed, or something that was always
 *              present is now sometimes missing. Code built against the old shape stops working.
 *   additive   a new field appeared, and everything that was promised is still promised. Old code
 *              carries on.
 *
 * What this cannot tell you is whether the *meaning* changed: a field called "shots" that quietly
 * starts counting something else keeps its shape. A contract catches the breakages a machine can
 * see, which is most of them, and is not a substitute for reading the change.
 */

/** The type of a value, as a contract cares about it. */
export function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return t === 'object' ? 'object' : t;
}

/**
 * Is this object a map whose keys are data rather than field names? A counts dictionary is: its
 * keys are the outcomes that happened to come up, and they change every run. Pinning those as
 * fields would break the contract on every call, which would teach a reader to ignore it.
 */
function looksLikeAMap(value) {
  const keys = Object.keys(value);
  if (keys.length < 2) return false;
  return keys.every((k) => /^[01]+$|^-?\d+(\.\d+)?$|^0x[0-9a-f]+$/i.test(k));
}

/**
 * The shape of a value: a flat map from path to type. An array becomes one entry for the array and
 * one for its elements (`[]`), using the first element, because a contract is about the kind of
 * thing in the list rather than how many there are. An object whose keys are data — a counts
 * dictionary, a histogram — becomes one entry for the object and one for its values (`{}`), so a
 * different set of outcomes does not read as a changed interface. `maps` names such paths
 * explicitly; obvious ones are recognised without being named.
 */
export function shapeOf(value, prefix = '', out = {}, depth = 0, maps = new Set()) {
  const t = typeOf(value);
  if (prefix) out[prefix] = t;
  if (depth > 12) return out;
  if (t === 'object') {
    const asMap = maps.has(prefix) || looksLikeAMap(value);
    if (asMap) {
      const first = Object.values(value)[0];
      if (first !== undefined) shapeOf(first, `${prefix}{}`, out, depth + 1, maps);
      return out;
    }
    for (const [k, v] of Object.entries(value)) shapeOf(v, prefix ? `${prefix}.${k}` : k, out, depth + 1, maps);
  } else if (t === 'array' && value.length) {
    shapeOf(value[0], `${prefix}[]`, out, depth + 1, maps);
  }
  return out;
}

/**
 * One pinned contract.
 * `optional` lists paths that may be absent without that being a breakage.
 * `maps` lists paths whose keys are data, so only the type of their values is pinned.
 */
export function pin(name, sample, { optional = [], maps = [], about = '' } = {}) {
  return { name, about, pinned_at: new Date().toISOString().slice(0, 10), optional: [...optional].sort(), maps: [...maps].sort(), shape: shapeOf(sample, '', {}, 0, new Set(maps)) };
}

/** Numbers widen safely: an integer field answering with a non-integer number is not a breakage. */
const widens = (from, to) => (from === 'integer' && to === 'number') || (from === 'null' && to !== undefined);

/**
 * Compare a pinned contract with a live sample.
 * Returns { ok, breaking[], additive[], unchanged, checked }.
 */
export function compare(contract, sample) {
  const now = shapeOf(sample, '', {}, 0, new Set(contract.maps || []));
  const optional = new Set(contract.optional || []);
  const breaking = [];
  const additive = [];
  let unchanged = 0;

  for (const [path, was] of Object.entries(contract.shape)) {
    const is = now[path];
    if (is === undefined) {
      if (!optional.has(path)) breaking.push({ path, was, is: 'gone', why: 'a field that was promised is no longer there' });
      continue;
    }
    if (is === was || widens(was, is)) { unchanged += 1; continue; }
    // null where something was promised is a breakage unless the field is optional
    if (is === 'null' && !optional.has(path)) breaking.push({ path, was, is, why: 'the field is now null, where it used to carry a value' });
    else if (is !== 'null') breaking.push({ path, was, is, why: `the type changed from ${was} to ${is}` });
  }
  for (const path of Object.keys(now)) {
    if (!(path in contract.shape)) additive.push({ path, is: now[path], why: 'a new field, which old callers will ignore' });
  }
  return { ok: breaking.length === 0, breaking, additive, unchanged, checked: Object.keys(contract.shape).length, name: contract.name };
}

/** A set of contracts, compared against a set of live samples in one go. */
export function compareAll(contracts, samples) {
  const results = [];
  for (const c of contracts.contracts || []) {
    const sample = samples[c.name];
    if (sample === undefined) { results.push({ name: c.name, ok: false, missing: true, breaking: [{ path: '(the whole response)', was: 'present', is: 'not sampled', why: 'nothing was captured for this contract in this run' }], additive: [], checked: 0, unchanged: 0 }); continue; }
    results.push(compare(c, sample));
  }
  const broken = results.filter((r) => !r.ok);
  return {
    ok: broken.length === 0,
    contracts: results.length,
    broken: broken.length,
    results,
    reading: broken.length
      ? `${broken.length} of ${results.length} contracts no longer hold: ${broken.map((b) => b.name).join(', ')}`
      : `all ${results.length} contracts hold; ${results.reduce((a, r) => a + r.additive.length, 0)} field${results.reduce((a, r) => a + r.additive.length, 0) === 1 ? '' : 's'} were added, which old callers ignore`,
  };
}
