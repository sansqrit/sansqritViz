/** tests/runtime_enterprise.js - the distributed plan, the durable runner, and the governance mechanisms. */
import assert from 'node:assert/strict';
import { planDistribution, simulateDistributed, targetPlan, durableRun, submitAsync, TARGETS, DistributedError } from '../src/core/distributed.js';
import { residencyPolicy, placeJob, replayAudit, meter, runDrill, metricStream, REGIONS, DRILLS, RATE_CARD, GovernanceError } from '../src/core/governance.js';

let passed = 0, failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

const GHZ5 = { qubits: 5, clbits: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [2, 3] }, { gate: 'cx', qubits: [3, 4] }] };

await check('a distributed plan prices the exchanges and matches the single node exactly', async () => {
  const out = simulateDistributed(GHZ5, { ranks: 4 });
  assert.equal(out.matchesSingleNode, true, out.reading);
  assert.ok(out.worstDifference < 1e-15, `worst amplitude difference ${out.worstDifference}`);
  assert.equal(out.plan.ranks, 4);
  assert.equal(out.plan.rankQubits, 2);
  assert.equal(out.plan.localQubits, 3);
  assert.equal(out.plan.amplitudesPerRank, 8);
  assert.equal(out.plan.bytesPerRank, 8 * 16);
  // the GHZ chain touches qubits 3 and 4, which select the rank, so exactly two
  // steps cross and three are local
  assert.equal(out.plan.steps.filter((s) => s.kind === 'exchange').length, 2, 'two of the five gates reach a rank-selecting qubit');
  assert.equal(out.plan.steps.filter((s) => s.kind === 'local').length, 3);
  assert.equal(out.plan.exchangedBytes, 2 * 8 * 16 * 4);
  assert.equal(out.plan.peakBytesPerRank, 2 * 8 * 16, 'a rank holding its partner\'s slice peaks at twice its own');
  // and the state really is GHZ
  assert.ok(Math.abs(out.probabilities[0] - 0.5) < 1e-12 && Math.abs(out.probabilities[31] - 0.5) < 1e-12, 'the rebuilt state is GHZ');
  assert.match(out.plan.honesty, /no interconnect|not .*cluster|has run on a cluster/i);
  console.log(`     ${out.reading.slice(0, 190)}`);
});

await check('the split changes with the rank count, and an impossible count is refused', () => {
  const one = planDistribution(GHZ5, { ranks: 1 });
  assert.equal(one.exchanges, 0, 'on one rank nothing crosses');
  assert.equal(one.localQubits, 5);
  const sixteen = planDistribution(GHZ5, { ranks: 16 });
  assert.equal(sixteen.localQubits, 1);
  assert.ok(sixteen.exchanges > one.exchanges, 'more ranks mean more exchanges');
  assert.ok(sixteen.bytesPerRank < one.bytesPerRank, 'and less memory a rank');
  assert.throws(() => planDistribution(GHZ5, { ranks: 3 }), (e) => e instanceof DistributedError && /power of two/.test(e.message));
  assert.throws(() => planDistribution(GHZ5, { ranks: 64 }), /needs 6 qubit\(s\) to address, but the circuit has 5/);
  // a measurement is a reduction, not a pairwise exchange
  const measured = planDistribution({ qubits: 3, clbits: 1, ops: [{ gate: 'h', qubits: [0] }, { gate: 'measure', qubits: [0], clbits: [0] }] }, { ranks: 2 });
  const reduction = measured.steps.find((s) => s.kind === 'reduction');
  assert.ok(reduction, 'the measurement is a reduction');
  assert.equal(reduction.bytes, 2 * 8);
});

await check('V2-086/V2-087: 2-worker workload parity and honest interconnect scaling', () => {
  const two = simulateDistributed(GHZ5, { ranks: 2 });
  assert.equal(two.matchesSingleNode, true);
  assert.ok(two.worstDifference < 1e-15);
  assert.ok(two.plan.exchangedBytes > 0);
  const counts = [1, 2, 4, 8].map((ranks) => planDistribution(GHZ5, { ranks }));
  // Memory per rank shrinks strictly while interconnect traffic rises or stays non-decreasing.
  for (let i = 1; i < counts.length; i++) {
    assert.ok(counts[i].bytesPerRank < counts[i - 1].bytesPerRank, 'per-rank memory must shrink');
    assert.ok(counts[i].exchangedBytes >= counts[i - 1].exchangedBytes, 'exchange overhead must not vanish');
    assert.match(counts[i].honesty, /no .*network|not from a network/i);
  }
});

await check('a target that is not built is named as not built, not quietly simulated', async () => {
  for (const [id, spec] of Object.entries(TARGETS)) {
    const plan = targetPlan(GHZ5, { target: id, ranks: 4 });
    assert.equal(plan.available, spec.available, `${id} reports its availability`);
    if (!spec.available) {
      assert.match(plan.reading, /is not built here/, `${id} says so`);
      assert.match(spec.note, /NOT available/);
      await assert.rejects(() => submitAsync(GHZ5, { target: id }), (e) => e instanceof DistributedError && /not built here, so this is refused/.test(e.message));
    } else {
      assert.ok(plan.flops > 0 && plan.bytes > 0, `${id} reports work and memory`);
    }
  }
  assert.throws(() => targetPlan(GHZ5, { target: 'quantum-advantage-9000' }), /Unknown target/);
  // the available target really runs
  const ran = await submitAsync(GHZ5, { target: 'cpu', shots: 512, seed: 5 });
  const total = Object.values(ran.counts).reduce((a, b) => a + b, 0);
  assert.equal(total, 512);
  assert.deepEqual(Object.keys(ran.counts).sort(), ['00000', '11111'], 'a GHZ gives only the two outcomes');
});

await check('a lost worker ends in a finished run, resumed from the last checkpoint', () => {
  const calls = [];
  const steps = [0, 1, 2, 3].map((i) => ({
    name: `step ${i}`,
    run: (state) => { calls.push(i); return { ...(state || {}), [`s${i}`]: i * 2 }; },
  }));
  const clean = durableRun({ steps, initial: {} });
  assert.equal(clean.finished, true);
  assert.deepEqual(clean.state, { s0: 0, s1: 2, s2: 4, s3: 6 });
  assert.equal(clean.restarts, 0);
  assert.equal(clean.checkpoints, 4);

  calls.length = 0;
  const lost = durableRun({ steps, initial: {}, loseWorkerAt: 2 });
  assert.equal(lost.finished, true, 'the run finished despite losing a worker');
  assert.deepEqual(lost.state, { s0: 0, s1: 2, s2: 4, s3: 6 }, 'and the state is the same as a clean run');
  assert.equal(lost.restarts, 1);
  assert.ok(lost.log.some((l) => l.event === 'worker lost'), 'the loss is in the log');
  assert.equal(calls.filter((c) => c === 2).length, 1, 'step 2 ran once after the resume, not twice');
  assert.ok(calls.filter((c) => c === 0).length === 1, 'and the steps before the checkpoint were not re-run');

  // a step that genuinely fails ends with a stated reason rather than a hang
  const broken = durableRun({ steps: [{ name: 'fine', run: () => 1 }, { name: 'broken', run: () => { throw new Error('disk is gone'); } }, { name: 'never', run: () => 3 }] });
  assert.equal(broken.finished, false);
  assert.match(broken.reason, /step 1 \("broken"\) failed: disk is gone/);
  assert.match(broken.reading, /a failure, not a hang/);
  assert.throws(() => durableRun({ steps: [] }), DistributedError);
  console.log(`     ${lost.reading}`);
});

await check('a residency policy places jobs, refuses what it cannot place, and replays', () => {
  const policy = residencyPolicy({ home: 'eu-west', classification: 'regulated' });
  assert.deepEqual(policy.allowed, ['eu-central', 'eu-west']);
  assert.equal(policy.allowMetadataExport, false);
  assert.match(policy.reading, /nothing, not even metadata, may leave/);

  const log = [];
  log.push(placeJob(policy, { id: 'a', kind: 'run' }, { at: 1 }));
  log.push(placeJob(policy, { id: 'b', kind: 'run', wants: 'us-east' }, { at: 2 }));
  log.push(placeJob(policy, { id: 'c', kind: 'run', wants: 'eu-central' }, { at: 3 }));
  log.push(placeJob(policy, { id: 'd', kind: 'run', capacity: { 'eu-west': 0, 'eu-central': 0 } }, { at: 4 }));

  assert.equal(log[0].region, 'eu-west');
  assert.equal(log[1].region, 'eu-west', 'a request for a forbidden region is placed inside the policy instead');
  assert.match(log[1].why, /which the policy forbids/);
  assert.equal(log[2].region, 'eu-central');
  assert.equal(log[3].placed, false, 'no capacity anywhere allowed means a refusal');
  assert.match(log[3].refused, /is not placed outside its policy/);

  const replay = replayAudit(log, policy);
  assert.equal(replay.valid, true, replay.reading);
  assert.equal(replay.replayed, 4);

  // a tampered log fails the replay — which is the whole point of replaying it
  const tampered = log.map((e, i) => (i === 1 ? { ...e, region: 'us-east' } : e));
  const bad = replayAudit(tampered, policy);
  assert.equal(bad.valid, false);
  assert.ok(bad.problems.some((p) => /ran in us-east, which the policy does not allow/.test(p)), bad.problems.join('; '));

  // a region not approved for a classification cannot be the home region
  assert.throws(() => residencyPolicy({ home: 'ap-south', classification: 'regulated' }), (e) => e instanceof GovernanceError && /not approved for "regulated"/.test(e.message));
  assert.throws(() => residencyPolicy({ home: 'atlantis' }), /Unknown region/);
  // ap-south may not export at all, so its policy allows one region
  assert.deepEqual(residencyPolicy({ home: 'ap-south', classification: 'internal' }).allowed, ['ap-south']);
  console.log(`     ${replay.reading}`);
});

await check('the meter counts, reconciles, and blocks at the quota', () => {
  const m = meter({ quotas: { shots: 10 } });
  m.record('acme', 'shots', 4);
  m.record('acme', 'shots', 5);
  const over = m.record('acme', 'shots', 3);
  assert.equal(over.allowed, false, 'the call that would cross the quota is blocked');
  assert.match(over.why, /past the quota of 10/);
  assert.equal(m.usage('acme').counters.shots, 9, 'and the counter is not advanced by a blocked call');
  m.record('acme', 'shots', 1);
  assert.equal(m.usage('acme').counters.shots, 10, 'the exact quota is allowed');
  assert.equal(m.record('acme', 'shots', 1).allowed, false, 'but not one more');

  m.record('beta', 'engine-call', 7);
  m.record('beta', 'circuit-second', 2.5);
  const reconciled = m.reconcile();
  assert.equal(reconciled.valid, true, reconciled.reading);
  assert.equal(reconciled.blocked, 2);
  assert.deepEqual(m.tenants().sort(), ['acme', 'beta']);

  const invoice = m.invoice('beta');
  assert.equal(invoice.lines.length, 2);
  assert.equal(invoice.total, 0);
  assert.match(invoice.reading, /not a quote/);
  for (const line of invoice.lines) assert.ok(line.note, 'every line says what its price means');

  assert.throws(() => m.record('acme', 'moonbeams', 1), (e) => e instanceof GovernanceError && /not on the rate card/.test(e.message));
  assert.throws(() => m.record('acme', 'shots', -1), /zero or more/);
  assert.equal(Object.keys(RATE_CARD).length, 4);
  console.log(`     ${reconciled.reading}`);
});

await check('a recovery drill is measured against its objective, and an unrun one says so', () => {
  let clock = 0;
  const now = () => clock;
  const fast = runDrill('engine-restart', () => { clock += 150; return 'engine back'; }, { now });
  assert.equal(fast.passed, true);
  assert.equal(fast.ms, 150);
  assert.equal(fast.rtoMs, DRILLS['engine-restart'].rtoMs);
  assert.match(fast.reading, /measures the recovery path, not a data centre/);

  clock = 0;
  const slow = runDrill('store-loss', () => { clock += 9000; return 'rebuilt'; }, { now });
  assert.equal(slow.passed, false, '9 s against a 5 s objective is a failure, reported as one');
  assert.match(slow.reading, /FAILED/);

  clock = 0;
  const threw = runDrill('engine-restart', () => { throw new Error('no spare capacity'); }, { now });
  assert.equal(threw.passed, false);
  assert.match(threw.reading, /the recovery threw "no spare capacity"/);

  const unrun = runDrill('region-loss');
  assert.equal(unrun.run, false);
  assert.match(unrun.reading, /It is not passing; it is unrun/);

  // a region-loss drill against a single-region policy fails by inspection
  const narrow = runDrill('region-loss', () => 'moved', { now, policy: residencyPolicy({ home: 'ap-south', classification: 'internal' }) });
  assert.equal(narrow.passed, false);
  assert.match(narrow.reading, /nowhere compliant to fail over to/);
  assert.throws(() => runDrill('asteroid'), /Unknown drill/);
});

await check('job metrics stream in order, backfill late subscribers, and drop rather than stall', () => {
  const stream = metricStream({ backlog: 32, perSubscriber: 4 });
  const live = stream.subscribe('dashboard');
  for (let i = 0; i < 3; i++) stream.emit('shots', (i + 1) * 100, { at: i });
  const first = live.drain();
  assert.equal(first.length, 3);
  assert.deepEqual(first.map((e) => e.seq), [0, 1, 2], 'in order, by sequence');
  assert.deepEqual(first.map((e) => e.value), [100, 200, 300]);

  // a subscriber that arrives late is given the backlog
  const late = stream.subscribe('audit');
  const backfilled = late.drain();
  assert.equal(backfilled.length, 3, 'the late subscriber gets what it missed');
  assert.deepEqual(backfilled.map((e) => e.seq), [0, 1, 2]);

  // a slow subscriber drops instead of holding up the job
  const slow = stream.subscribe('slow');
  for (let i = 0; i < 10; i++) stream.emit('depth', i);
  assert.equal(slow.stats().pending, 4, 'its buffer is bounded');
  assert.ok(slow.stats().dropped >= 6, `and the rest are dropped (${slow.stats().dropped})`);
  assert.equal(live.drain().length > 0, true, 'while the fast subscriber keeps receiving');

  const stats = stream.stats();
  assert.equal(stats.emitted, 13);
  assert.ok(stats.dropped > 0);
  assert.match(stats.reading, /counted rather than hidden/);
  assert.throws(() => stream.subscribe('dashboard'), /already subscribed/);
  stream.close();
  assert.throws(() => stream.emit('shots', 1), /closed/);
  console.log(`     ${stats.reading}`);
});

console.log(failed ? `${failed} runtime/enterprise checks failed` : `all ${passed} runtime/enterprise checks passed`);
process.exit(failed ? 1 : 0);
