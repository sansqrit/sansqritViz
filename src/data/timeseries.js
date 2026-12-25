/**
 * Time, and promises about time.
 *
 * Two things that look like plumbing and are not:
 *
 * A time series is not a list of numbers. It has timestamps, and a sampling interval, and usually
 * gaps where a sensor was down. The quiet damage is resampling: average a minute of readings into a
 * point and the series still plots, but the gap has become a value nobody measured. Everything here
 * keeps the original timestamps, says what the interval actually is rather than assuming one, and
 * leaves a gap as a gap unless told exactly how to fill it — and then records which points were
 * filled and how.
 *
 * A deadline is not a hope. If a route is chosen because it is fast, the choice is only as good as
 * the measurement behind it, so latency here is measured from real samples, percentiles are taken
 * by nearest rank over the sorted samples (no interpolation, no model), and a miss is counted and
 * reported rather than averaged away. An average hides exactly the tail a deadline is about.
 */

// ── Reading a series as it is ─────────────────────────────────────────────────

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Take points as given. Nothing is resampled, reordered silently or filled.
 * @param {Array<{t: number|string|Date, v: number|null}>} points
 * @param {{interval?: number, tolerance?: number}} options interval: the one the source states, if any
 */
export function readSeries(points, { interval = null, tolerance = 0.25 } = {}) {
  const rows = points.map((p, i) => {
    const t = p.t instanceof Date ? p.t.getTime() : (typeof p.t === 'string' ? Date.parse(p.t) : Number(p.t));
    if (!Number.isFinite(t)) throw new Error(`point ${i} has no readable timestamp: ${JSON.stringify(p.t)}`);
    return { t, v: p.v === null || p.v === undefined ? null : Number(p.v), given: p.t };
  });
  const outOfOrder = rows.some((r, i) => i > 0 && r.t < rows[i - 1].t);
  const sorted = outOfOrder ? [...rows].sort((a, b) => a.t - b.t) : rows;
  const gaps = [];
  const steps = [];
  for (let i = 1; i < sorted.length; i++) steps.push(sorted[i].t - sorted[i - 1].t);
  const duplicates = steps.filter((s) => s === 0).length;
  const measured = median(steps.filter((s) => s > 0));
  const stated = interval === null ? null : Number(interval);
  const step = stated ?? measured;
  if (step) {
    for (let i = 1; i < sorted.length; i++) {
      const jump = sorted[i].t - sorted[i - 1].t;
      if (jump > step * (1 + tolerance) && jump > step) {
        gaps.push({ from: sorted[i - 1].t, to: sorted[i].t, missing: Math.max(0, Math.round(jump / step) - 1) });
      }
    }
  }
  const irregular = step ? steps.some((s) => s > 0 && Math.abs(s - step) > step * tolerance) : false;
  const missingValues = sorted.filter((r) => r.v === null).length;
  return {
    points: sorted,
    count: sorted.length,
    first: sorted.length ? sorted[0].t : null,
    last: sorted.length ? sorted[sorted.length - 1].t : null,
    intervalStated: stated,
    intervalMeasured: measured,
    intervalAgrees: stated === null || measured === null ? null : Math.abs(stated - measured) <= stated * tolerance,
    irregular,
    outOfOrder,
    duplicates,
    gaps,
    missingValues,
    reading: `${sorted.length} point(s)${step ? ` about ${step} ms apart` : ''}; ${gaps.length} gap(s) covering ${gaps.reduce((n, g) => n + g.missing, 0)} missing point(s); ${missingValues} point(s) present but empty`
      + (stated !== null && measured !== null && Math.abs(stated - measured) > stated * tolerance ? `; the source says ${stated} ms but the timestamps say ${measured} ms` : ''),
  };
}

export const FILL = {
  /** Leave the hole. The only choice that invents nothing. */
  leave: 'leave',
  /** Carry the last reading forward, and say so per point. */
  hold: 'hold',
  /** Straight line between the readings either side, and say so per point. */
  line: 'line',
};

/**
 * Put a series on a regular grid, on purpose and on the record.
 *
 * Every point that comes out says where it came from: a reading, an aggregate of several readings,
 * or a fill — and empty buckets stay empty unless a fill was asked for by name.
 */
export function resample(series, { every, how = 'mean', fill = FILL.leave, from = null, to = null } = {}) {
  const read = series.points ? series : readSeries(series);
  if (!(every > 0)) throw new Error('resample needs `every` in milliseconds');
  if (!['mean', 'sum', 'min', 'max', 'first', 'last', 'count'].includes(how)) throw new Error(`resample does not know how to "${how}"`);
  if (!read.count) return { points: [], how, every, fill, filled: 0, empty: 0, from: null, to: null, reading: 'nothing to resample' };
  const start = from ?? read.first;
  const end = to ?? read.last;
  const buckets = new Map();
  for (const p of read.points) {
    if (p.t < start || p.t > end || p.v === null) continue;
    const at = start + Math.floor((p.t - start) / every) * every;
    if (!buckets.has(at)) buckets.set(at, []);
    buckets.get(at).push(p.v);
  }
  const reduce = {
    mean: (vs) => vs.reduce((a, b) => a + b, 0) / vs.length,
    sum: (vs) => vs.reduce((a, b) => a + b, 0),
    min: (vs) => Math.min(...vs),
    max: (vs) => Math.max(...vs),
    first: (vs) => vs[0],
    last: (vs) => vs[vs.length - 1],
    count: (vs) => vs.length,
  }[how];

  const out = [];
  for (let at = start; at <= end; at += every) {
    const vs = buckets.get(at);
    out.push(vs && vs.length
      ? { t: at, v: reduce(vs), from: vs.length === 1 ? 'reading' : `${how} of ${vs.length} readings` }
      : { t: at, v: null, from: 'empty' });
  }
  let filled = 0;
  if (fill === FILL.hold) {
    let last = null;
    for (const p of out) { if (p.v !== null) last = p.v; else if (last !== null) { p.v = last; p.from = 'filled: held from the reading before'; filled += 1; } }
  } else if (fill === FILL.line) {
    for (let i = 0; i < out.length; i++) {
      if (out[i].v !== null) continue;
      let before = i - 1; while (before >= 0 && out[before].v === null) before -= 1;
      let after = i + 1; while (after < out.length && out[after].v === null) after += 1;
      if (before < 0 || after >= out.length) continue;
      const span = after - before;
      out[i].v = out[before].v + (out[after].v - out[before].v) * ((i - before) / span);
      out[i].from = 'filled: a straight line between the readings either side';
      filled += 1;
    }
  }
  const empty = out.filter((p) => p.v === null).length;
  return {
    points: out, how, every, fill, filled, empty, from: start, to: end,
    reading: `${out.length} bucket(s) of ${every} ms by ${how}; ${filled} filled (${fill}), ${empty} left empty`
      + (fill === FILL.leave && empty ? '. No value was invented: the gaps are still gaps.' : ''),
  };
}

/** Line two series up on their timestamps, saying what matched and what did not. */
export function align(a, b, { tolerance = 0 } = {}) {
  const left = (a.points ? a : readSeries(a)).points;
  const right = (b.points ? b : readSeries(b)).points;
  const rows = [];
  let j = 0, matched = 0;
  for (const p of left) {
    while (j < right.length && right[j].t < p.t - tolerance) j += 1;
    const hit = j < right.length && Math.abs(right[j].t - p.t) <= tolerance;
    if (hit) matched += 1;
    rows.push({ t: p.t, a: p.v, b: hit ? right[j].v : null, matched: hit });
  }
  return { rows, matched, unmatchedLeft: left.length - matched, unmatchedRight: right.length - matched, reading: `${matched} of ${left.length} point(s) found a partner within ${tolerance} ms` };
}

// ── Deadlines, measured ───────────────────────────────────────────────────────

/** Percentiles by nearest rank over the samples themselves: no curve is fitted. */
export function percentiles(samples, which = [50, 90, 95, 99]) {
  const s = samples.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return { n: 0, p: {}, min: null, max: null, mean: null };
  const at = (q) => s[Math.min(s.length - 1, Math.max(0, Math.ceil((q / 100) * s.length) - 1))];
  const p = {};
  for (const q of which) p[`p${q}`] = at(q);
  return { n: s.length, p, min: s[0], max: s[s.length - 1], mean: s.reduce((x, y) => x + y, 0) / s.length };
}

/**
 * What a service actually did against what it promised.
 * @param {number[]} samples end-to-end milliseconds, one per request
 * @param {{deadlineMs: number, promise?: number}} options promise: the percentile the deadline is claimed at
 */
export function serviceLevel(samples, { deadlineMs, promise = 95 } = {}) {
  const stats = percentiles(samples, [50, 90, 95, 99, promise]);
  const misses = samples.filter((x) => x > deadlineMs);
  const kept = stats.n ? (stats.n - misses.length) / stats.n : null;
  const at = stats.p[`p${promise}`] ?? null;
  return {
    ...stats,
    deadlineMs,
    promise,
    misses: misses.length,
    missRate: stats.n ? misses.length / stats.n : null,
    worstMiss: misses.length ? Math.max(...misses) : null,
    keptFraction: kept,
    met: at !== null && at <= deadlineMs,
    reading: stats.n
      ? `${stats.n} request(s): p50 ${Math.round(stats.p.p50)} ms, p90 ${Math.round(stats.p.p90)} ms, p99 ${Math.round(stats.p.p99)} ms, worst ${Math.round(stats.max)} ms. `
        + `${misses.length} over ${deadlineMs} ms (${((misses.length / stats.n) * 100).toFixed(1)}%). `
        + `The ${promise}th percentile is ${Math.round(at)} ms, so the promise is ${at <= deadlineMs ? 'kept' : 'broken'}.`
      : 'no requests measured, so nothing can be said about the deadline',
  };
}

/**
 * Choose where to send work by what the routes have actually done, and report the misses.
 *
 * A route with too few measurements is not called fast: it is called unproven, and tried only when
 * nothing proven fits, because choosing on one lucky sample is how a deadline gets missed in
 * production and met in a demo.
 */
export function routeByLatency(routes, { deadlineMs, promise = 95, minSamples = 20 } = {}) {
  const scored = routes.map((route) => {
    const level = serviceLevel(route.samples || [], { deadlineMs, promise });
    return {
      name: route.name,
      enough: level.n >= minSamples,
      at: level.p[`p${promise}`] ?? null,
      fits: level.met && level.n >= minSamples,
      level,
      why: level.n < minSamples ? `only ${level.n} measurement(s); ${minSamples} are needed before it counts as proven`
        : level.met ? `${promise}th percentile ${Math.round(level.p[`p${promise}`])} ms is inside the ${deadlineMs} ms deadline`
          : `${promise}th percentile ${Math.round(level.p[`p${promise}`])} ms is outside the ${deadlineMs} ms deadline`,
    };
  });
  const proven = scored.filter((r) => r.fits).sort((a, b) => a.at - b.at);
  const unproven = scored.filter((r) => !r.enough);
  const chosen = proven[0] || unproven[0] || scored.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))[0] || null;
  return {
    chosen: chosen ? chosen.name : null,
    onEvidence: Boolean(proven.length),
    routes: scored,
    reading: !chosen ? 'there are no routes to choose between'
      : proven.length ? `${chosen.name}: ${chosen.why}`
        : unproven.length ? `${chosen.name} is untried, and nothing with enough measurements fits the deadline; it is being tried, not relied on`
          : `${chosen.name} is the least bad: no route meets the ${deadlineMs} ms deadline at the ${promise}th percentile`,
  };
}
