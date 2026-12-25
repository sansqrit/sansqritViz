/**
 * src/core/quantum_result.js — every quantum result goes through here before anything else sees it.
 *
 * Whether it came from IBM hardware or from the emulator, the raw response is unwrapped, typed,
 * checked bit by bit, reconciled against the shots asked for, pruned as configured and graded. What
 * comes out has one shape, and says in `quality` what was wrong with what went in.
 *
 * Nothing here throws for bad data: bad data is reported, counted and fails the quality gate, so the
 * block downstream takes its fallback path. It throws only when it is called wrongly.
 *
 * Isomorphic: runs in the browser and in Node.
 */

export class ResultError extends Error {
  constructor(message) { super(message); this.name = 'ResultError'; }
}

/** Every knob, with its default. */
export const CLEAN_DEFAULTS = Object.freeze({
  shots: null,                    // shots asked for; reconciled against what came back
  register: null,                 // classical register to report; default 'c', then 'meas', then the first
  num_bits: null,                 // width, when the response does not say
  bit_order: 'msb',               // 'msb': bit 0 rightmost (IBM's order); 'lsb': bit 0 leftmost
  strip_bits: [],                 // classical bit numbers to remove (idle or ancilla)
  min_count: 0,                   // drop outcomes seen fewer times than this
  min_prob: 0,                    // drop outcomes rarer than this share
  top_k: 0,                       // keep only the most frequent k (0 = all)
  renormalize: false,             // probabilities over the kept shots instead of all received
  clamp: false,                   // estimator: pull out-of-range values back to the bound
  bounds: null,                   // estimator: |value| limit, one number or one per value (default 1)
  include_raw: false,
  backend_version: null,
  calibration_timestamp: null,
  error_mitigation_applied: null,
  // the confidence gate
  min_shots: 1,
  min_top_prob: 0,
  max_dropped_fraction: 0.5,
  max_invalid_fraction: 0.01,
  max_shot_mismatch: 0.05,
  max_std_error: null,
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const PUB_KEYS = ['samples', 'counts', 'evs'];

/** A register or a data block: does it hold results directly? */
const looksLikePub = (o) => isObject(o) && isObject(o.data) && (o.data.evs !== undefined || Object.values(o.data).some((v) => isObject(v) && PUB_KEYS.some((k) => v[k] !== undefined)));

/** Strip whatever transport wrapped around the results. Returns {results, metadata} or null. */
export function unwrapResponse(raw) {
  let value = raw;
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } continue; }
    if (Array.isArray(value)) return { results: value, metadata: {} };
    if (!isObject(value)) return null;
    if (Array.isArray(value.results)) return { results: value.results, metadata: isObject(value.metadata) ? value.metadata : {} };
    if (looksLikePub(value)) return { results: [value], metadata: {} };
    const next = ['body', 'result', 'response', 'payload', 'data'].map((k) => value[k]).find((v) => v !== undefined && v !== null);
    if (next === undefined) return null;
    value = next;
  }
  return null;
}

/** One sample or counts key as a bit string, or null when it is not one. */
function toBits(value, width) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) return null;
    value = `0x${value.toString(16)}`;
  }
  if (typeof value !== 'string') return null;
  let s = value.replace(/[\s_]+/g, '');
  if (/^0x[0-9a-f]+$/i.test(s)) s = BigInt(s).toString(2);
  if (!/^[01]+$/.test(s)) return null;
  if (width) {
    if (s.length > width) {
      if (/^0*$/.test(s.slice(0, s.length - width))) s = s.slice(s.length - width);
      else return null;
    }
    s = s.padStart(width, '0');
  }
  return s;
}

function widthOf(reg, values, opts) {
  const said = Number(reg.num_bits ?? opts.num_bits);
  if (Number.isInteger(said) && said > 0) return { width: said, guessed: false };
  let widest = 1;
  for (const v of values) {
    const s = toBits(v, 0);
    if (s && s.length > widest) widest = s.length;
  }
  return { width: widest, guessed: true };
}

/** Remove chosen classical bits, then apply the ordering asked for. */
function arrange(bits, strip, order) {
  let s = bits;
  if (strip.length) {
    const n = s.length;
    s = [...s].filter((_, i) => !strip.includes(n - 1 - i)).join('') || '0';
  }
  return order === 'lsb' ? [...s].reverse().join('') : s;
}

function pickRegister(data, wanted, warnings) {
  const names = Object.keys(data).filter((k) => isObject(data[k]) && (Array.isArray(data[k].samples) || isObject(data[k].counts)));
  if (!names.length) return null;
  if (wanted) {
    if (names.includes(wanted)) return wanted;
    warnings.push(`there is no register "${wanted}"; the registers are ${names.join(', ')}`);
    return null;
  }
  const chosen = names.includes('c') ? 'c' : names.includes('meas') ? 'meas' : names[0];
  if (names.length > 1) warnings.push(`${names.length} registers came back (${names.join(', ')}); "${chosen}" is reported`);
  return chosen;
}

function cleanSampler(pub, opts, label) {
  const warnings = [], failures = [];
  const data = isObject(pub?.data) ? pub.data : null;
  const name = data ? pickRegister(data, opts.register, warnings) : null;
  const out = { register: name, num_bits: 0, counts: {}, probabilities: {}, received: 0, kept: 0, invalid: 0, pruned: 0, warnings, failures };
  if (!name) { failures.push(`${label}no classical register with samples in it`); return out; }
  const reg = data[name];
  const fromSamples = Array.isArray(reg.samples);
  const entries = fromSamples ? reg.samples.map((s) => [s, 1]) : Object.entries(reg.counts);
  const { width, guessed } = widthOf(reg, entries.map((e) => e[0]), opts);
  if (guessed) warnings.push(`${label}the register width was not reported; bit strings are padded to the widest seen (${width})`);
  const strip = (opts.strip_bits || []).map(Number).filter((b) => Number.isInteger(b) && b >= 0);
  if (strip.some((b) => b >= width)) warnings.push(`${label}some bits to strip do not exist in a ${width}-bit register`);

  const counts = new Map();
  let badCounts = 0, badKeys = 0;
  for (const [key, n] of entries) {
    const count = typeof n === 'string' && n.trim() !== '' ? Number(n) : n;
    if (!Number.isInteger(count) || count < 0) { badCounts += 1; continue; }
    const bits = toBits(key, width);
    if (bits === null) { badKeys += count; out.invalid += count; continue; }
    if (!count) continue;
    const arranged = arrange(bits, strip, opts.bit_order);
    counts.set(arranged, (counts.get(arranged) || 0) + count);
    out.received += count;
  }
  out.received += out.invalid;
  out.num_bits = width - strip.filter((b) => b < width).length;
  if (badKeys) warnings.push(`${label}${badKeys} shot(s) were not valid ${width}-bit strings and were dropped`);
  if (badCounts) { warnings.push(`${label}${badCounts} count(s) were not whole numbers and were ignored`); failures.push(`${label}the counts were not all whole numbers`); }

  if (opts.shots !== null && opts.shots !== undefined && out.received !== opts.shots) {
    warnings.push(`${label}${out.received} shot(s) came back for ${opts.shots} asked: the totals do not match`);
    if (!opts.shots || Math.abs(out.received - opts.shots) / opts.shots > opts.max_shot_mismatch) failures.push(`${label}the shot total is off by more than ${(opts.max_shot_mismatch * 100).toFixed(1)} %`);
  }

  const total = out.received - out.invalid;
  let rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  rows = rows.filter(([, n]) => n >= opts.min_count && (total ? n / total >= opts.min_prob : false));
  if (opts.top_k > 0) rows = rows.slice(0, opts.top_k);
  out.kept = rows.reduce((a, r) => a + r[1], 0);
  out.pruned = total - out.kept;
  if (out.pruned) warnings.push(`${label}${out.pruned} shot(s) in rare outcomes were pruned`);
  const over = opts.renormalize ? out.kept : out.received;
  for (const [bits, n] of rows) { out.counts[bits] = n; out.probabilities[bits] = over ? n / over : 0; }

  if (!out.received) failures.push(`${label}no shots came back`);
  else if (!out.kept) failures.push(`${label}nothing was left after pruning`);
  else {
    if (out.invalid / out.received > opts.max_invalid_fraction) failures.push(`${label}too many shots were invalid`);
    if ((out.invalid + out.pruned) / out.received > opts.max_dropped_fraction) failures.push(`${label}more than ${(opts.max_dropped_fraction * 100).toFixed(0)} % of the shots were dropped`);
    if (opts.min_top_prob > 0 && rows[0][1] / out.received < opts.min_top_prob) failures.push(`${label}the most frequent outcome has ${(100 * rows[0][1] / out.received).toFixed(1)} %, below the ${(100 * opts.min_top_prob).toFixed(1)} % required`);
  }
  if (out.received && out.received < opts.min_shots) failures.push(`${label}${out.received} shot(s) is fewer than the ${opts.min_shots} required`);
  return out;
}

const flat = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v.flat(Infinity) : [v]);
const finite = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

function cleanEstimator(pub, opts, label, offset) {
  const warnings = [], failures = [];
  const data = isObject(pub?.data) ? pub.data : {};
  const out = { values: [], std_errs: [], warnings, failures, shots: finite(pub?.metadata?.shots) };
  const raw = flat(data.evs);
  if (!raw.length) { failures.push(`${label}no expectation values came back`); return out; }
  const errs = flat(data.stds ?? data.std_errs ?? data.ensemble_standard_error);
  if (errs.length !== raw.length) warnings.push(`${label}${errs.length} standard error(s) for ${raw.length} value(s)`);
  raw.forEach((v, i) => {
    let value = finite(v);
    const err = i < errs.length ? finite(errs[i]) : null;
    const at = `${label}value ${i}`;
    if (value === null) { warnings.push(`${at} is not a finite number (${String(v)})`); failures.push(`${at} is not a finite number`); }
    if (i < errs.length && (err === null || err < 0)) warnings.push(`${at} has no usable standard error`);
    const bound = Array.isArray(opts.bounds) ? opts.bounds[offset + i] ?? 1 : opts.bounds ?? 1;
    if (value !== null && Math.abs(value) > bound + 1e-9) {
      const excess = Math.abs(value) - bound;
      warnings.push(`${at} = ${value} is outside ±${bound}${opts.clamp ? ' and was clamped' : ''}`);
      if (excess > Math.max(3 * (err ?? 0), 0.05)) failures.push(`${at} is outside its physical range by more than its error allows`);
      if (opts.clamp) value = Math.sign(value) * bound;
    }
    if (opts.max_std_error !== null && opts.max_std_error !== undefined && (err === null || err > opts.max_std_error)) failures.push(`${at} has a standard error above ${opts.max_std_error}`);
    out.values.push(value);
    out.std_errs.push(err !== null && err >= 0 ? err : null);
  });
  return out;
}

/**
 * Clean one raw response.
 * @param rawResponse what the provider (or the emulator) answered, wrapped or not
 * @param {'sampler'|'estimator'} programId
 * @param {object} [options] see CLEAN_DEFAULTS
 */
export function clean_quantum_result(rawResponse, programId, options = null) {
  if (programId !== 'sampler' && programId !== 'estimator') throw new ResultError(`Unknown program "${programId}": use sampler or estimator.`);
  const opts = { ...CLEAN_DEFAULTS };
  for (const [k, v] of Object.entries(options || {})) if (v !== undefined && v !== null && v !== '') opts[k] = v;
  if (!['msb', 'lsb'].includes(opts.bit_order)) throw new ResultError('bit_order must be "msb" or "lsb".');

  const warnings = [], failures = [];
  const envelope = unwrapResponse(rawResponse);
  if (!envelope || !envelope.results.length) failures.push('the response had no results in it');
  const list = envelope ? envelope.results : [];
  const many = list.length > 1;
  let offset = 0;
  const pubs = list.map((pub, i) => {
    const label = many ? `pub ${i}: ` : '';
    const cleaned = programId === 'sampler' ? cleanSampler(pub, opts, label) : cleanEstimator(pub, opts, label, offset);
    offset += cleaned.values ? cleaned.values.length : 0;
    warnings.push(...cleaned.warnings);
    failures.push(...cleaned.failures);
    delete cleaned.warnings; delete cleaned.failures;
    return cleaned;
  });

  const meta = envelope ? envelope.metadata || {} : {};
  const sum = (key) => pubs.reduce((a, p) => a + (p[key] || 0), 0);
  const estimatorShots = pubs.length && pubs.every((p) => p.shots !== null && p.shots !== undefined) ? sum('shots') : opts.shots;
  const quality = {
    total_shots: programId === 'sampler' ? sum('received') : estimatorShots ?? null,
    unique_bitstrings: programId === 'sampler' ? new Set(pubs.flatMap((p) => Object.keys(p.counts))).size : 0,
    dropped_shots: programId === 'sampler' ? sum('invalid') + sum('pruned') : 0,
    truncated: programId === 'sampler' ? sum('pruned') > 0 : false,
    confidence_passed: failures.length === 0,
    warnings: [...new Set([...warnings, ...failures])],
    backend_version: opts.backend_version ?? meta.backend_version ?? null,
    calibration_timestamp: opts.calibration_timestamp ?? meta.calibration_timestamp ?? meta.last_update_date ?? null,
    error_mitigation_applied: opts.error_mitigation_applied ?? false,
  };

  const first = pubs[0] || {};
  const out = {
    program_id: programId,
    counts: programId === 'sampler' ? first.counts || {} : {},
    probabilities: programId === 'sampler' ? first.probabilities || {} : {},
    values: programId === 'estimator' ? pubs.flatMap((p) => p.values) : [],
    std_errs: programId === 'estimator' ? pubs.flatMap((p) => p.std_errs) : [],
    pubs,
    quality,
    should_fallback: !quality.confidence_passed,
    fallback_reason: failures.length ? failures.join('; ') : null,
  };
  if (opts.include_raw) out.raw = rawResponse;
  return out;
}
