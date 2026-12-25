// Timestamps that survive the trip, and deadlines measured rather than hoped for.
import assert from 'node:assert/strict';
import { readSeries, resample, align, percentiles, serviceLevel, routeByLatency, FILL } from '../src/data/timeseries.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const SECOND = 1000;
const base = Date.parse('2026-12-24T09:00:00Z');
// A sensor on a ten-second interval that was down for half a minute, with one empty reading and
// two points that arrived out of order.
const readings = [
  { t: new Date(base), v: 20.1 },
  { t: new Date(base + 10 * SECOND).toISOString(), v: 20.3 },
  { t: base + 20 * SECOND, v: null },
  { t: base + 30 * SECOND, v: 20.6 },
  { t: base + 70 * SECOND, v: 21.4 },                     // 30 seconds missing: three points
  { t: base + 90 * SECOND, v: 21.9 },
  { t: base + 80 * SECOND, v: 21.6 },                     // out of order
];

check('a series keeps its own timestamps, interval and gaps', () => {
  const series = readSeries(readings, { interval: 10 * SECOND });
  assert.equal(series.count, 7);
  assert.equal(series.first, base);
  assert.equal(series.last, base + 90 * SECOND, 'the last point is the latest one, not the one that arrived last');
  assert.equal(series.outOfOrder, true);
  assert.deepEqual(series.points.map((p) => p.t - base).map((ms) => ms / SECOND), [0, 10, 20, 30, 70, 80, 90]);
  assert.equal(series.intervalStated, 10 * SECOND);
  assert.equal(series.intervalMeasured, 10 * SECOND, 'measured from the timestamps, not taken on trust');
  assert.equal(series.intervalAgrees, true);
  assert.equal(series.gaps.length, 1);
  assert.deepEqual(series.gaps[0], { from: base + 30 * SECOND, to: base + 70 * SECOND, missing: 3 });
  assert.equal(series.missingValues, 1, 'a point that exists with no reading is not a gap');
  assert.match(series.reading, /1 gap\(s\) covering 3 missing point\(s\)/);

  // when the source states an interval the timestamps disagree with, it says so rather than picking one
  const wrong = readSeries(readings, { interval: 60 * SECOND });
  assert.equal(wrong.intervalAgrees, false);
  assert.match(wrong.reading, /the source says 60000 ms but the timestamps say 10000 ms/);
  // and with no interval stated, the measured one still comes out
  assert.equal(readSeries(readings).intervalMeasured, 10 * SECOND);
  assert.throws(() => readSeries([{ t: 'the other day', v: 1 }]), /no readable timestamp/);
});

check('resampling says what each point is, and invents nothing unless told to', () => {
  const series = readSeries(readings, { interval: 10 * SECOND });
  const left = resample(series, { every: 20 * SECOND, how: 'mean' });
  assert.deepEqual(left.points.map((p) => p.from), ['mean of 2 readings', 'reading', 'empty', 'reading', 'mean of 2 readings']);
  assert.equal(left.empty, 1);
  assert.equal(left.filled, 0);
  assert.equal(left.points[2].v, null, 'the stretch the sensor was down is still a hole');
  assert.match(left.reading, /No value was invented/);
  assert.ok(Math.abs(left.points[0].v - (20.1 + 20.3) / 2) < 1e-9, 'the empty reading is skipped, not counted as zero');

  const held = resample(series, { every: 20 * SECOND, fill: FILL.hold });
  assert.equal(held.filled, 1);
  assert.equal(held.points[2].v, held.points[1].v);
  assert.match(held.points[2].from, /^filled: held/);

  const lined = resample(series, { every: 20 * SECOND, fill: FILL.line });
  assert.equal(lined.filled, 1);
  assert.ok(lined.points[2].v > lined.points[1].v && lined.points[2].v < lined.points[3].v, 'a straight line sits between its neighbours');
  assert.match(lined.points[2].from, /straight line/);

  // the other reducers, and a refusal rather than a guess
  assert.equal(resample(series, { every: 20 * SECOND, how: 'count' }).points[0].v, 2);
  assert.equal(resample(series, { every: 20 * SECOND, how: 'max' }).points[0].v, 20.3);
  assert.throws(() => resample(series, { every: 30 * SECOND, how: 'vibes' }), /does not know how to "vibes"/);
  assert.throws(() => resample(series, { every: 0 }), /needs `every`/);
});

check('two series are lined up on their timestamps, and the misses are counted', () => {
  const a = [{ t: base, v: 1 }, { t: base + SECOND, v: 2 }, { t: base + 2 * SECOND, v: 3 }];
  const b = [{ t: base, v: 10 }, { t: base + 2 * SECOND, v: 30 }];
  const joined = align(a, b);
  assert.deepEqual(joined.rows.map((r) => r.matched), [true, false, true]);
  assert.equal(joined.matched, 2);
  assert.equal(joined.unmatchedLeft, 1);
  assert.equal(joined.rows[1].b, null, 'no partner means no value, not the nearest one');
  // a tolerance is a choice the caller makes, not a default
  const near = align(a, [{ t: base + 100, v: 10 }], { tolerance: 200 });
  assert.equal(near.matched, 1);
  assert.equal(align(a, [{ t: base + 100, v: 10 }]).matched, 0);
});

check('percentiles come from the samples, by rank', () => {
  const samples = Array.from({ length: 100 }, (_, i) => i + 1);        // 1..100
  const p = percentiles(samples);
  assert.equal(p.n, 100);
  assert.equal(p.p.p50, 50);
  assert.equal(p.p.p90, 90);
  assert.equal(p.p.p99, 99);
  assert.equal(p.min, 1);
  assert.equal(p.max, 100);
  // every percentile is a sample that was actually seen
  for (const v of Object.values(p.p)) assert.ok(samples.includes(v), `${v} is not one of the measurements`);
  assert.equal(percentiles([]).n, 0);
  assert.equal(percentiles([7]).p.p99, 7);
});

check('a deadline is reported as kept or broken, with the misses named', () => {
  // ninety fast requests and ten slow ones: the mean looks fine and the tail does not
  const samples = [...Array.from({ length: 90 }, () => 40), ...Array.from({ length: 10 }, (_, i) => 300 + i)];
  const level = serviceLevel(samples, { deadlineMs: 200, promise: 95 });
  assert.equal(level.n, 100);
  assert.equal(level.misses, 10);
  assert.equal(level.missRate, 0.1);
  assert.equal(level.worstMiss, 309);
  assert.equal(level.met, false, 'the 95th percentile is in the slow tail, so the promise is broken');
  assert.ok(level.mean < 200, 'while the average is comfortably inside it — which is the point');
  assert.match(level.reading, /the promise is broken/);
  assert.match(level.reading, /10 over 200 ms \(10\.0%\)/);

  const kinder = serviceLevel(samples, { deadlineMs: 200, promise: 90 });
  assert.equal(kinder.met, true, 'at the 90th percentile the same service keeps the same deadline');
  assert.equal(kinder.misses, 10, 'and the misses are still counted and reported');
  assert.match(serviceLevel([], { deadlineMs: 10 }).reading, /nothing can be said/);
});

check('work goes to the route the measurements support, not the one that looks fast', () => {
  const fast = Array.from({ length: 50 }, () => 30);
  const slow = Array.from({ length: 50 }, (_, i) => (i < 40 ? 80 : 400));
  const out = routeByLatency([
    { name: 'far', samples: slow },
    { name: 'near', samples: fast },
    { name: 'brand new', samples: [5, 6] },
  ], { deadlineMs: 150, promise: 95, minSamples: 20 });
  assert.equal(out.chosen, 'near');
  assert.equal(out.onEvidence, true);
  assert.equal(out.routes.find((r) => r.name === 'brand new').enough, false);
  assert.match(out.routes.find((r) => r.name === 'brand new').why, /only 2 measurement\(s\)/);
  assert.equal(out.routes.find((r) => r.name === 'far').fits, false, 'its tail is outside the deadline');
  assert.equal(out.routes.find((r) => r.name === 'far').level.misses, 10);

  // with nothing proven, an untried route is tried — and the wording does not pretend otherwise
  const untried = routeByLatency([{ name: 'far', samples: slow }, { name: 'brand new', samples: [5, 6] }], { deadlineMs: 150 });
  assert.equal(untried.chosen, 'brand new');
  assert.equal(untried.onEvidence, false);
  assert.match(untried.reading, /being tried, not relied on/);

  // and when nothing can meet the deadline, that is what it says
  const hopeless = routeByLatency([{ name: 'far', samples: slow }], { deadlineMs: 10 });
  assert.equal(hopeless.onEvidence, false);
  assert.match(hopeless.reading, /least bad|no route meets/);
  assert.equal(routeByLatency([], { deadlineMs: 10 }).chosen, null);
});

console.log(failures ? `${failures} time-series checks failed` : 'all 6 time-series and deadline checks passed');
process.exitCode = failures ? 1 : 0;
