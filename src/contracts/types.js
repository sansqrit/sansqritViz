/**
 * The nine objects this system passes around, written down once.
 *
 * The architecture review's complaint was not that these did not exist — most of them did, in
 * pieces, under different names in different files — but that nothing said what they were. A
 * contract that lives in several heads is not a contract. So here they are, each with a version, a
 * shape that can be checked, and an example that is checked against its own shape by the tests.
 *
 *   FunctionManifest   what a callable thing is, and what it costs
 *   ExecutionRequest   someone asking for work, with who is asking and what they will accept
 *   ProblemIR          the business problem, in business words: objective, constraints, data
 *   CircuitIR          a quantum program: qubits, operations, parameters
 *   Plan               how the work will be done, by what, and why that was chosen
 *   Job                work in flight: state, attempts, lease, tenant
 *   Result             what came back, with the numbers and their uncertainty
 *   EvidencePassport   how to believe the result: inputs, versions, seeds, cost, artifacts
 *   Error              what went wrong, in a form a caller can act on
 *
 * Two rules hold everywhere:
 *
 *   Every object carries a tenant. Not "usually", not "in service mode": every one, because an
 *   object without an owner cannot be kept apart from another tenant's, cached safely, or billed.
 *
 *   Every Result carries an EvidencePassport. A number with no account of where it came from is
 *   not an answer this system is willing to hand over.
 */
import { validate } from '../server/api_public.js';

const str = (about, extra = {}) => ({ type: 'string', description: about, ...extra });
const num = (about, extra = {}) => ({ type: 'number', description: about, ...extra });
const bool = (about) => ({ type: 'boolean', description: about });
const arr = (items, about) => ({ type: 'array', items, description: about });
const obj = (properties, required = [], about = '') => ({ type: 'object', properties, required, description: about });

/** Carried by every object: who it belongs to, and when it was made. */
const STAMP = {
  tenant: str('Who this belongs to. Never optional: an object with no owner cannot be kept apart, cached or billed.'),
  at: str('When it was made, as an ISO-8601 time in UTC'),
};

export const CONTRACTS = {
  FunctionManifest: {
    version: '1.0.0',
    about: 'What a callable thing is: its name, what it takes, what it gives back, and what calling it costs.',
    schema: obj({
      ...STAMP,
      name: str('The name it is called by'),
      version: str('Its own version, which moves when its behaviour does'),
      kind: { type: 'string', enum: ['engine', 'python', 'service', 'composite'], description: 'Where the work happens' },
      summary: str('One line a person can read'),
      inputs: obj({}, [], 'A JSON Schema for the arguments'),
      outputs: obj({}, [], 'A JSON Schema for the result'),
      cost: obj({
        unit: { type: 'string', enum: ['milliseconds', 'shots', 'credits', 'none'] },
        typical: num('What a usual call costs, measured rather than guessed'),
        measured: bool('Whether `typical` came from measurement. false means it is an estimate, and it says so.'),
      }, ['unit', 'measured'], 'What calling it costs'),
      rows: arr(str('A catalog row id this function answers'), 'The rows this function is evidence for'),
    }, ['tenant', 'at', 'name', 'version', 'kind', 'inputs', 'outputs', 'cost']),
  },

  ExecutionRequest: {
    version: '1.0.0',
    about: 'Someone asking for work: what to run, with what, who is asking, and what they will accept.',
    schema: obj({
      ...STAMP,
      id: str('An id the caller chose, used to make the request safe to repeat'),
      function: str('The FunctionManifest name being asked for'),
      arguments: obj({}, [], 'The arguments, matching that manifest\u2019s inputs'),
      accept: obj({
        exactness: { type: 'string', enum: ['exact', 'approximate', 'sampled', 'any'], description: 'What kind of answer is acceptable' },
        deadlineMs: num('Give up after this long'),
        maxCost: num('Do not spend more than this, in the manifest\u2019s unit'),
      }, [], 'What the caller will accept. A request that cannot be met within these is refused, not quietly downgraded.'),
      idempotencyKey: str('Repeating a request with this key returns the first answer rather than doing the work twice'),
    }, ['tenant', 'at', 'id', 'function', 'arguments']),
  },

  ProblemIR: {
    version: '1.0.0',
    about: 'The business problem in business words, before anything decides it is a quantum problem.',
    schema: obj({
      ...STAMP,
      id: str('An id for this problem'),
      kind: { type: 'string', enum: ['optimisation', 'simulation', 'learning', 'estimation', 'search'] },
      objective: obj({
        sense: { type: 'string', enum: ['minimise', 'maximise'] },
        of: str('What is being optimised, in the problem\u2019s own words'),
      }, ['sense', 'of']),
      variables: arr(obj({ name: str('Its name'), domain: str('binary, integer, real or a set'), bounds: arr(num('A bound')) }, ['name', 'domain'])),
      constraints: arr(obj({ name: str('Its name'), kind: str('equality, inequality or logical'), about: str('What it requires') }, ['name', 'kind'])),
      data: arr(obj({ name: str('Its name'), rows: num('How many rows'), hash: str('A hash of the bytes, so a result can be tied to the data it used') }, ['name'])),
      baseline: str('The classical method this will be compared against. A problem with no baseline cannot show an advantage.'),
    }, ['tenant', 'at', 'id', 'kind', 'objective']),
  },

  CircuitIR: {
    version: '1.0.0',
    about: 'A quantum program: qubits, classical bits, operations and the parameters they are waiting for.',
    schema: obj({
      ...STAMP,
      qubits: num('How many qubits'),
      clbits: num('How many classical bits'),
      ops: arr(obj({
        gate: str('The gate name'),
        qubits: arr(num('A qubit index')),
        params: arr({ description: 'A number, or the name of a parameter' }),
        condition: obj({}, [], 'A classical condition, for a gate that only runs sometimes'),
      }, ['gate'])),
      parameters: arr(str('A parameter name still to be bound')),
      from: str('What this was built from: a ProblemIR id, a file, or a hand-written circuit'),
    }, ['tenant', 'at', 'qubits', 'ops']),
  },

  Plan: {
    version: '1.0.0',
    about: 'How the work will be done, by what, and why that was chosen over the alternatives.',
    schema: obj({
      ...STAMP,
      id: str('An id for this plan'),
      for: str('The ExecutionRequest id this plan answers'),
      method: str('What will actually run'),
      because: str('Why this one. A plan with no reason is a guess with a timestamp.'),
      alternatives: arr(obj({ method: str('Another way'), why_not: str('Why it was not chosen') }, ['method', 'why_not'])),
      exactness: { type: 'string', enum: ['exact', 'approximate', 'sampled'], description: 'What kind of answer this method gives' },
      estimate: obj({
        cost: num('What it is expected to cost'),
        unit: str('The unit of that cost'),
        measured: bool('Whether the estimate came from measurement rather than a formula'),
      }, ['unit', 'measured']),
      mode: { type: 'string', enum: ['local', 'service'], description: 'In this process, or across the access boundary' },
    }, ['tenant', 'at', 'id', 'method', 'because', 'exactness', 'mode']),
  },

  Job: {
    version: '1.0.0',
    about: 'Work in flight. The same shape whether it runs in this process or on a worker somewhere else.',
    schema: obj({
      ...STAMP,
      id: str('The job id'),
      state: { type: 'string', enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'dead_letter'] },
      function: str('What is being run'),
      attempts: num('How many times it has been tried'),
      leaseUntil: str('When the worker holding it loses its claim'),
      worker: str('Which worker holds it'),
      request: str('The ExecutionRequest id behind it'),
    }, ['tenant', 'at', 'id', 'state', 'function', 'attempts']),
  },

  Result: {
    version: '1.0.0',
    about: 'What came back: the numbers, how uncertain they are, and the passport that says why to believe them.',
    schema: obj({
      ...STAMP,
      id: str('The result id'),
      for: str('The ExecutionRequest id this answers'),
      ok: bool('Whether the work succeeded'),
      value: { description: 'The answer itself, in whatever shape the manifest promised' },
      exactness: { type: 'string', enum: ['exact', 'approximate', 'sampled'] },
      uncertainty: obj({
        kind: { type: 'string', enum: ['none', 'sampling', 'truncation', 'model', 'hardware'] },
        value: num('How much, in the units of the answer'),
        about: str('What that number means and what it does not cover'),
      }, ['kind'], 'An answer with no account of its uncertainty is not finished'),
      passport: obj({}, [], 'The EvidencePassport for this result'),
    }, ['tenant', 'at', 'id', 'ok', 'exactness', 'passport']),
  },

  EvidencePassport: {
    version: '1.0.0',
    about: 'How to believe a result: what went in, what ran, what it cost, and what it left behind.',
    schema: obj({
      ...STAMP,
      id: str('The passport id'),
      inputs: arr(obj({ name: str('What it is'), hash: str('A hash of the bytes') }, ['name', 'hash']), 'Everything the result depended on'),
      versions: obj({}, [], 'Every version that could change the answer: engine, app, method'),
      seeds: arr(num('A seed'), 'The seeds used, so the run can be done again'),
      cost: obj({
        milliseconds: num('Wall-clock time'),
        shots: num('Shots spent, where that applies'),
        money: num('Money spent, where that applies. 0 for work that ran here.'),
        currency: str('The currency of `money`, where any was spent'),
      }, ['milliseconds'], 'What it cost, measured'),
      artifacts: arr(str('An artifact id this run produced'), 'What it left behind, by id, so a claim can be traced to a file'),
      claims: arr(str('A claim this run supports'), 'What this run is evidence for, in plain words'),
      caveats: arr(str('Something this run does not show'), 'What it is not evidence for'),
    }, ['tenant', 'at', 'id', 'inputs', 'versions', 'cost', 'artifacts']),
  },

  Error: {
    version: '1.0.0',
    about: 'What went wrong, in a form the caller can act on rather than only read.',
    schema: obj({
      ...STAMP,
      code: str('A stable code a program can branch on'),
      message: str('What happened, in words'),
      retryable: bool('Whether trying again could work'),
      retryAfterMs: num('How long to wait before trying again, when the answer is known'),
      where: str('Which part of the system said so'),
      details: obj({}, [], 'Anything else that helps, such as the limit that was passed'),
    }, ['tenant', 'at', 'code', 'message', 'retryable']),
  },
};

export const CONTRACT_NAMES = Object.keys(CONTRACTS);

/** Check one object against its contract. Returns the problems, empty when it holds. */
export function check(name, value) {
  const contract = CONTRACTS[name];
  if (!contract) throw new Error(`There is no contract called "${name}". There are: ${CONTRACT_NAMES.join(', ')}.`);
  return validate(contract.schema, value, name);
}

/** Check, and throw with every problem at once rather than the first. */
export function must(name, value) {
  const problems = check(name, value);
  if (problems.length) {
    const e = new Error(`${name} does not hold: ${problems.join('; ')}`);
    e.code = 'contract_broken';
    e.contract = name;
    e.problems = problems;
    throw e;
  }
  return value;
}

/** Every contract with its version — what a client pins against. */
export function versions() {
  return Object.fromEntries(CONTRACT_NAMES.map((name) => [name, CONTRACTS[name].version]));
}

/**
 * Two rules that hold across all nine, checked here rather than trusted:
 * every object carries a tenant, and every Result carries a passport.
 */
export function houseRules() {
  const missingTenant = CONTRACT_NAMES.filter((name) => !(CONTRACTS[name].schema.required || []).includes('tenant'));
  const resultWantsPassport = (CONTRACTS.Result.schema.required || []).includes('passport');
  return {
    everyObjectHasATenant: missingTenant.length === 0,
    withoutATenant: missingTenant,
    everyResultHasAPassport: resultWantsPassport,
    reading: missingTenant.length === 0 && resultWantsPassport
      ? `All ${CONTRACT_NAMES.length} contracts require a tenant, and a Result requires its passport.`
      : `These do not require a tenant: ${missingTenant.join(', ') || 'none'}${resultWantsPassport ? '' : '; and a Result does not require a passport'}.`,
  };
}
