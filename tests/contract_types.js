// The nine contracts, and the claim that local and service mode are the same system.
import assert from 'node:assert/strict';
import { CONTRACTS, CONTRACT_NAMES, check, must, versions, houseRules } from '../src/contracts/types.js';
import { createRuntime, createLog, ERRORS } from '../src/contracts/runtime.js';

let failures = 0;
const run = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const at = '2026-12-24T09:00:00.000Z';
const FUNCTIONS = {
  sample: { tenant: 'acme', at, name: 'sample', version: '4.0.0', kind: 'engine', summary: 'Sample a circuit', answers: 'counts', exactness: 'sampled', inputs: {}, outputs: {}, cost: { unit: 'milliseconds', typical: 12, measured: true }, uncertainty: { kind: 'sampling', about: 'about 1/sqrt(shots) per outcome' } },
  statevector: { tenant: 'acme', at, name: 'statevector', version: '4.0.0', kind: 'engine', summary: 'Every amplitude', answers: 'counts', exactness: 'exact', inputs: {}, outputs: {}, cost: { unit: 'milliseconds', typical: 40, measured: true } },
  expensive: { tenant: 'acme', at, name: 'expensive', version: '4.0.0', kind: 'service', summary: 'Costs real money', exactness: 'exact', inputs: {}, outputs: {}, cost: { unit: 'credits', typical: 500, measured: false } },
};
const engine = async (name, args) => {
  if (name === 'sample') return { counts: { '00': args.shots / 2, '11': args.shots / 2 } };
  if (name === 'statevector') return { amplitudes: [[1, 0], [0, 0]] };
  throw Object.assign(new Error('that backend is busy'), { retryable: true });
};
const request = (extra = {}) => ({ tenant: 'acme', at, id: 'req_1', function: 'sample', arguments: { shots: 100, seed: 7 }, ...extra });

await run('all nine contracts exist, are versioned, and check what they promise', () => {
  assert.deepEqual(CONTRACT_NAMES, ['FunctionManifest', 'ExecutionRequest', 'ProblemIR', 'CircuitIR', 'Plan', 'Job', 'Result', 'EvidencePassport', 'Error'],
    'the nine the review asked for, by the names it used');
  for (const name of CONTRACT_NAMES) {
    assert.match(CONTRACTS[name].version, /^\d+\.\d+\.\d+$/, `${name} needs a version`);
    assert.ok(CONTRACTS[name].about.length > 30, `${name} needs to say what it is for`);
    assert.equal(CONTRACTS[name].schema.type, 'object');
  }
  assert.equal(Object.keys(versions()).length, 9);
  // the two rules that hold across all of them
  const rules = houseRules();
  assert.equal(rules.everyObjectHasATenant, true, rules.reading);
  assert.equal(rules.everyResultHasAPassport, true, rules.reading);
  // and they are checks, not decoration
  assert.deepEqual(check('CircuitIR', { tenant: 'acme', at, qubits: 2, ops: [{ gate: 'h', qubits: [0] }] }), []);
  assert.deepEqual(check('CircuitIR', { at, qubits: 2, ops: [] }), ['CircuitIR.tenant is required']);
  assert.deepEqual(check('Plan', { tenant: 'acme', at, id: 'p', method: 'm', because: 'w', exactness: 'magic', mode: 'local' }).slice(0, 1), ['Plan.exactness should be one of exact, approximate, sampled']);
  assert.throws(() => must('Error', { tenant: 'acme', at, code: 'x' }), /does not hold.*message is required/s);
  assert.throws(() => check('Nonsense', {}), /no contract called "Nonsense"/);
});

await run('local mode runs in this process, with no gateway and no queue', async () => {
  const local = createRuntime({ mode: 'local', functions: FUNCTIONS, run: engine });
  assert.deepEqual(local.shape(), {
    mode: 'local', accessBoundary: false, queue: false, workers: false, quotas: false, inProcess: true,
    about: local.shape().about,
  });
  assert.match(local.shape().about, /no gateway, no queue and no quota/);
  const out = await local.execute(request());
  assert.equal(out.ok, true, JSON.stringify(out.error));
  assert.deepEqual(check('Result', out.result), []);
  assert.deepEqual(out.result.value, { counts: { '00': 50, '11': 50 } });
  assert.equal(out.result.exactness, 'sampled');
  assert.equal(out.result.uncertainty.kind, 'sampling');
  assert.deepEqual(out.result.passport.seeds, [7], 'the seed is in the passport, so the run can be done again');
  assert.equal(out.result.passport.artifacts.length, 1);
  assert.ok(out.result.passport.cost.milliseconds >= 0);
  assert.equal(out.result.passport.versions.function, '4.0.0');
  // there is no queue to submit to, and saying so is better than pretending
  assert.throws(() => local.submit(request()), /no queue in local mode/);
});

await run('service mode is the same core behind a boundary, a queue and workers', async () => {
  const service = createRuntime({
    mode: 'service', functions: FUNCTIONS, run: engine,
    keys: { 'key-acme': { tenant: 'acme' }, 'key-globex': { tenant: 'globex' } },
  });
  assert.deepEqual(service.shape(), { mode: 'service', accessBoundary: true, queue: true, workers: true, quotas: true, inProcess: false, about: service.shape().about });

  // nothing runs without a key
  const refused = await service.execute(request());
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, ERRORS.NO_KEY);
  assert.deepEqual(check('Error', refused.error), []);

  const direct = await service.execute(request(), { key: 'key-acme' });
  assert.equal(direct.ok, true);

  // and through the queue, with a worker taking it
  const submitted = service.submit(request({ id: 'req_2' }), { key: 'key-acme' });
  assert.equal(submitted.ok, true);
  assert.deepEqual(check('Job', submitted.job), []);
  assert.equal(submitted.job.state, 'queued');
  assert.equal(service.queueDepth(), 1);
  const worked = await service.work({ worker: 'worker-a' });
  assert.equal(worked.ok, true);
  assert.equal(worked.job.state, 'succeeded');
  assert.equal(worked.job.worker, 'worker-a');
  assert.equal(worked.job.attempts, 1);
  assert.ok(worked.job.leaseUntil, 'a worker holds a lease, so a dead worker loses the job rather than keeping it');
  assert.deepEqual(check('Result', worked.result), []);
  assert.equal(service.queueDepth(), 0);
  assert.equal((await service.work()).idle, true);
});

await run('the same request gives the same shape in both modes', async () => {
  const local = createRuntime({ mode: 'local', functions: FUNCTIONS, run: engine, tenant: 'acme' });
  const service = createRuntime({ mode: 'service', functions: FUNCTIONS, run: engine, keys: { k: { tenant: 'acme' } } });
  const a = await local.execute(request());
  const b = await service.execute(request(), { key: 'k' });
  const shapeOf = (v, path = '') => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.keys(v).sort().flatMap((k) => shapeOf(v[k], `${path}.${k}`))
    : [`${path}:${Array.isArray(v) ? 'array' : typeof v}`]);
  const ignore = (list) => list.filter((f) => !/\.(id|at|artifacts|milliseconds|leaseUntil|passport\.id)/.test(f));
  assert.deepEqual(ignore(shapeOf(a.result)), ignore(shapeOf(b.result)), 'a Result is a Result either way');
  assert.deepEqual(a.result.value, b.result.value, 'and the answer itself is the same');
  assert.equal(a.result.exactness, b.result.exactness);
  assert.deepEqual(Object.keys(a.result.passport).sort(), Object.keys(b.result.passport).sort());
  assert.deepEqual(a.plan.method, b.plan.method);
  assert.equal(a.plan.mode, 'local');
  assert.equal(b.plan.mode, 'service');
  assert.deepEqual(local.contracts(), service.contracts(), 'both pin the same contract versions');
});

await run('a plan says why, and refuses rather than quietly giving something else', async () => {
  const local = createRuntime({ mode: 'local', functions: FUNCTIONS, run: engine });
  const made = local.plan(request());
  assert.equal(made.ok, true);
  assert.deepEqual(check('Plan', made.plan), []);
  assert.equal(made.plan.method, 'sample');
  assert.ok(made.plan.because.length > 10);
  assert.deepEqual(made.plan.alternatives.map((a) => a.method), ['statevector'], 'the other way of answering the same question is named');
  assert.equal(made.plan.estimate.measured, true);

  // asked for exact, offered sampled: refused, with both sides of the mismatch in the message
  const exact = local.plan(request({ accept: { exactness: 'exact' } }));
  assert.equal(exact.ok, false);
  assert.equal(exact.error.code, ERRORS.CANNOT_MEET);
  assert.match(exact.error.message, /nothing was downgraded quietly/);
  assert.deepEqual(exact.error.details, { request: 'req_1', wanted: 'exact', gives: 'sampled' });

  // too expensive for what the caller allowed
  const dear = local.plan(request({ function: 'expensive', accept: { maxCost: 10 } }));
  assert.equal(dear.ok, false);
  assert.equal(dear.error.details.measured, false, 'and it says the cost it refused on was an estimate');

  const nothing = local.plan(request({ function: 'teleport' }));
  assert.equal(nothing.error.code, ERRORS.UNKNOWN_FUNCTION);
  assert.match(nothing.error.message, /There are: sample, statevector, expensive/);
});

await run('every tenant is kept apart, and a quota is a limit that is enforced', async () => {
  const service = createRuntime({
    mode: 'service', functions: FUNCTIONS, run: engine,
    keys: { 'key-acme': { tenant: 'acme' }, 'key-globex': { tenant: 'globex' } },
    quotas: { acme: { calls: 2 }, globex: { calls: 10 } },
  });
  // the key decides the tenant: a request cannot claim to be somebody else
  const pretending = await service.execute(request({ tenant: 'globex' }), { key: 'key-acme' });
  assert.equal(pretending.result.tenant, 'acme', 'the key said acme, so the result belongs to acme whatever the body said');

  assert.equal((await service.execute(request({ id: 'req_b' }), { key: 'key-acme' })).ok, true);
  const over = await service.execute(request({ id: 'req_c' }), { key: 'key-acme' });
  assert.equal(over.ok, false);
  assert.equal(over.error.code, ERRORS.OVER_QUOTA);
  assert.equal(over.error.retryable, true);
  assert.deepEqual(over.error.details, { request: 'req_c', field: 'calls', used: 2, allowed: 2 });
  // the other tenant is untouched by that
  assert.equal((await service.execute(request({ id: 'req_d' }), { key: 'key-globex' })).ok, true);
  assert.equal(service.usedBy('globex').calls, 1);
  assert.equal(service.usedBy('acme').calls, 2);

  // an idempotency key is per tenant: the same key from another tenant is another request
  const first = await service.execute(request({ id: 'req_e', idempotencyKey: 'abc' }), { key: 'key-globex' });
  const again = await service.execute(request({ id: 'req_f', idempotencyKey: 'abc' }), { key: 'key-globex' });
  assert.equal(again.repeated, true);
  assert.equal(again.result.id, first.result.id, 'the work was not done twice');
  const elsewhere = await service.execute(request({ id: 'req_g', idempotencyKey: 'abc' }), { key: 'key-acme' });
  assert.equal(elsewhere.ok, false, 'acme is over quota, which also shows the key was not shared across tenants');
  assert.equal(elsewhere.error.code, ERRORS.OVER_QUOTA);
});

await run('every log line says what it cost and what it left behind', async () => {
  const sent = [];
  const log = createLog({ sink: (r) => sent.push(r) });
  const service = createRuntime({ mode: 'service', functions: FUNCTIONS, run: engine, keys: { k: { tenant: 'acme' } }, quotas: { acme: { calls: 1 } }, log });
  const ok = await service.execute(request(), { key: 'k' });
  await service.execute(request({ id: 'req_2' }), { key: 'k' });            // refused: over quota
  await service.execute(request({ id: 'req_3', function: 'teleport' }), { key: 'k' });

  assert.equal(log.complete(), true, 'tenant, request, cost and artifacts on every record');
  assert.equal(sent.length, log.all().length, 'and each one reached the sink as it was made');
  const events = log.all().map((r) => r.event);
  assert.ok(events.includes('planned sample'), events.join(' | '));
  assert.ok(events.includes('succeeded'));
  assert.ok(events.some((e) => /over quota/.test(e)));
  const run1 = log.all().find((r) => r.event === 'succeeded');
  assert.equal(run1.tenant, 'acme');
  assert.equal(run1.mode, 'service');
  assert.deepEqual(run1.artifacts, ok.result.passport.artifacts, 'the artifact id in the log is the one in the passport');
  assert.ok(run1.cost.milliseconds >= 0);
  const spent = log.spentBy('acme');
  assert.ok(spent.records >= 4);
  assert.deepEqual(log.artifactsOf('globex'), [], 'one tenant\u2019s artifacts are not in another\u2019s account');

  // a log kept without these cannot answer for itself, and says so
  const thin = createLog();
  thin.write({ event: 'something happened' });
  assert.equal(thin.complete(), false);
});

await run('a function that fails comes back as an Error a caller can act on', async () => {
  const local = createRuntime({ mode: 'local', functions: { ...FUNCTIONS, busy: { ...FUNCTIONS.sample, name: 'busy', exactness: 'exact' } }, run: engine });
  const out = await local.execute(request({ function: 'busy' }));
  assert.equal(out.ok, false);
  assert.deepEqual(check('Error', out.error), []);
  assert.equal(out.error.code, ERRORS.FAILED);
  assert.equal(out.error.retryable, true, 'the engine said it was worth trying again, and that survived the trip');
  assert.match(out.error.message, /that backend is busy/);
  assert.equal(out.error.tenant, 'local');
  assert.match(out.error.where, /local mode/);
});

await run('the two IRs are joined by a transform that can be checked', async () => {
  const { problemToCircuit, describeCircuit, maxCut, costOf, costAt, objectiveAt, checkMapping } = await import('../src/contracts/transforms.js');
  // a square with a diagonal: the best cut is worth 4, and enumeration says which
  const problem = maxCut([['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a'], ['a', 'c']], { tenant: 'acme', id: 'prob_1' });
  assert.deepEqual(check('ProblemIR', problem), []);
  assert.equal(problem.baseline.length > 10, true, 'a problem with no baseline cannot show an advantage');

  const out = problemToCircuit(problem, { layers: 2, tenant: 'acme' });
  assert.deepEqual(check('CircuitIR', out.circuit), []);
  assert.equal(out.circuit.qubits, 4);
  assert.equal(out.circuit.from, 'ProblemIR prob_1', 'the circuit knows what it came from');
  assert.deepEqual(out.circuit.parameters, ['gamma0', 'beta0', 'gamma1', 'beta1']);
  assert.equal(out.cost.couplings.length, 5, 'one coupling per edge');

  // the check that matters: the cost the circuit encodes agrees with the objective everywhere
  assert.equal(out.mapping.exhaustive, true);
  assert.equal(out.mapping.disagreements.length, 0, JSON.stringify(out.mapping.disagreements.slice(0, 2)));
  assert.equal(out.mapping.checked, 16);
  assert.match(out.mapping.why, /all 16 assignments agree/);

  // and the best assignment by the cost is the best cut by enumeration
  const names = out.cost.variables;
  let best = null;
  for (let bits = 0; bits < 16; bits++) {
    const assignment = Object.fromEntries(names.map((n, i) => [n, Boolean((bits >> i) & 1)]));
    const value = costAt(out.cost, assignment);
    if (!best || value < best.value) best = { assignment, value, cut: -objectiveAt(problem, assignment) };
  }
  assert.equal(best.cut, 4, 'the best cut of this graph is four edges');
  assert.equal(best.value, -4, 'and the cost it minimises is the negative of that, as it said it would be');

  // a transform that cannot be checked says so rather than implying it was
  const wide = maxCut(Array.from({ length: 20 }, (_, i) => [`v${i}`, `v${(i + 1) % 20}`]));
  assert.equal(checkMapping(wide, costOf(wide)).exhaustive, false);
  assert.match(checkMapping(wide, costOf(wide)).why, /too many to check exhaustively/);

  // the other direction is honest about what a circuit cannot say
  const back = describeCircuit(out.circuit);
  assert.equal(back.from, 'ProblemIR prob_1');
  assert.equal(back.twoQubit, 20, 'five couplings, two CX each, over two layers');
  assert.match(back.whatIsNotHere, /objective, the constraints and the data are not in a circuit/);

  // refusals rather than guesses
  assert.throws(() => costOf({ ...problem, variables: [] }), /no variables/);
  assert.throws(() => costOf({ ...problem, objective: { sense: 'minimise', of: 'x', terms: [{ variables: ['a', 'b', 'c'], weight: 1 }] } }), /cannot go straight onto a circuit/);
  assert.throws(() => costOf({ ...problem, objective: { sense: 'minimise', of: 'x', terms: [{ variables: ['zzz'], weight: 1 }] } }), /not one of the variables/);
});

console.log(failures ? `${failures} contract checks failed` : 'all 9 contract, runtime and transform checks passed');
process.exitCode = failures ? 1 : 0;
