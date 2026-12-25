/**
 * src/core/governance.js — residency rules, metering, recovery drills, live metrics.
 *
 * Four enterprise concerns, each built so that the claim is checkable:
 *
 *  - **Data residency.** A policy names regions and what may leave them. Every
 *    placement decision is recorded, and `replayAudit` recomputes each decision from
 *    the record: if the replay disagrees with what was decided, the audit fails.
 *    A policy that cannot be satisfied refuses the job rather than picking a region.
 *  - **Metering.** Usage is counted per tenant and priced from a stated rate card.
 *    The counters are monotonic, the ledger reconciles to the sum of its events, and
 *    a quota that is exceeded blocks further work instead of being noticed later.
 *  - **Recovery drills.** A drill kills a component, measures how long the recovery
 *    takes against a stated objective, and reports pass or fail. A drill that was
 *    never run says "not run" rather than passing by default.
 *  - **Job metric streaming.** A job emits metrics as it runs; a subscriber sees
 *    them in order, late subscribers get the backlog, and a slow subscriber drops
 *    rather than stalling the job — with the drops counted.
 *
 * What is NOT claimed: no cloud region, billing system or paging rota is involved.
 * These are the mechanisms and their checks, running locally, and the reports say so.
 *
 * Isomorphic: runs in the browser and in Node.
 */

export class GovernanceError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'GovernanceError'; Object.assign(this, data); }
}

/* ---------------------------------------------------------------- residency */

/** What a region is allowed to hold, and where its data may go. */
export const REGIONS = {
  'eu-west': { id: 'eu-west', label: 'EU West', mayLeaveTo: ['eu-central'], classifications: ['public', 'internal', 'personal', 'regulated'] },
  'eu-central': { id: 'eu-central', label: 'EU Central', mayLeaveTo: ['eu-west'], classifications: ['public', 'internal', 'personal', 'regulated'] },
  'us-east': { id: 'us-east', label: 'US East', mayLeaveTo: ['us-west'], classifications: ['public', 'internal', 'personal'] },
  'us-west': { id: 'us-west', label: 'US West', mayLeaveTo: ['us-east'], classifications: ['public', 'internal', 'personal'] },
  'ap-south': { id: 'ap-south', label: 'AP South', mayLeaveTo: [], classifications: ['public', 'internal'] },
};

export const CLASSIFICATIONS = ['public', 'internal', 'personal', 'regulated'];

/**
 * Build a residency policy.
 *
 * @param {{home: string, allowProcessingIn?: string[], classification?: string, allowMetadataExport?: boolean}} cfg
 */
export function residencyPolicy(cfg) {
  const home = REGIONS[cfg.home];
  if (!home) throw new GovernanceError(`Unknown region "${cfg.home}". Known: ${Object.keys(REGIONS).join(', ')}.`, { region: cfg.home });
  const classification = cfg.classification ?? 'internal';
  if (!CLASSIFICATIONS.includes(classification)) throw new GovernanceError(`Unknown classification "${classification}".`, { classification });
  if (!home.classifications.includes(classification)) {
    throw new GovernanceError(`Region "${home.id}" is not approved for "${classification}" data in this policy, so it cannot be the home region.`, { region: home.id, classification });
  }
  const allowed = new Set([home.id, ...(cfg.allowProcessingIn ?? home.mayLeaveTo)]);
  for (const region of allowed) {
    if (!REGIONS[region]) throw new GovernanceError(`Unknown region "${region}" in allowProcessingIn.`, { region });
    if (!REGIONS[region].classifications.includes(classification)) allowed.delete(region);
  }
  return {
    home: home.id, classification, allowed: [...allowed].sort(),
    allowMetadataExport: cfg.allowMetadataExport ?? false,
    reading: `${classification} data homed in ${home.label}, processable in ${[...allowed].sort().join(', ')}`
      + `${cfg.allowMetadataExport ? '; metadata (job ids, timings, counts — never results or circuits) may leave those regions' : '; nothing, not even metadata, may leave those regions'}.`,
  };
}

/**
 * Decide where a job runs, and record why. A job that cannot be placed is refused.
 *
 * @param {object} policy
 * @param {{id: string, wants?: string, kind?: string, capacity?: Record<string, number>}} job
 */
export function placeJob(policy, job, { at = 0 } = {}) {
  const wants = job.wants;
  const capacity = job.capacity ?? {};
  const candidates = policy.allowed.filter((r) => (capacity[r] ?? 1) > 0);
  let region = null;
  let why = '';
  if (wants && policy.allowed.includes(wants) && (capacity[wants] ?? 1) > 0) { region = wants; why = `asked for ${wants}, which the policy allows and which has capacity`; }
  else if (wants && !policy.allowed.includes(wants)) {
    if (!candidates.length) { why = `asked for ${wants}, which the policy forbids, and no allowed region has capacity`; }
    else { region = policy.home === candidates[0] || candidates.includes(policy.home) ? policy.home : candidates[0]; why = `asked for ${wants}, which the policy forbids for ${policy.classification} data; placed in ${region} instead`; }
  } else if (candidates.includes(policy.home)) { region = policy.home; why = `no preference; placed in the home region ${policy.home}`; }
  else if (candidates.length) { region = candidates[0]; why = `the home region ${policy.home} has no capacity; placed in ${region}, which the policy allows`; }
  else { why = `no allowed region has capacity (${policy.allowed.join(', ')})`; }

  const decision = {
    at, job: job.id, kind: job.kind ?? 'run', region, allowed: policy.allowed, classification: policy.classification,
    wanted: wants ?? null, capacity: { ...capacity }, placed: region !== null, why,
  };
  if (!region) {
    decision.refused = `Job "${job.id}" is refused: ${why}. A ${policy.classification} job is not placed outside its policy, so this fails rather than finding somewhere to run.`;
  }
  return decision;
}

/**
 * Replay an audit log: recompute every decision from what was recorded and check it
 * matches. This is what makes the log evidence rather than a story.
 */
export function replayAudit(log, policy) {
  const problems = [];
  let replayed = 0;
  for (const entry of log) {
    const again = placeJob(policy, { id: entry.job, kind: entry.kind, wants: entry.wanted ?? undefined, capacity: entry.capacity }, { at: entry.at });
    replayed += 1;
    if (again.region !== entry.region) problems.push(`job "${entry.job}" was placed in ${entry.region} but replays to ${again.region}`);
    if (again.placed !== entry.placed) problems.push(`job "${entry.job}" was ${entry.placed ? 'placed' : 'refused'} but replays as ${again.placed ? 'placed' : 'refused'}`);
    if (entry.region && !policy.allowed.includes(entry.region)) problems.push(`job "${entry.job}" ran in ${entry.region}, which the policy does not allow`);
    if (entry.classification !== policy.classification) problems.push(`job "${entry.job}" was recorded as ${entry.classification} but the policy says ${policy.classification}`);
  }
  return {
    valid: problems.length === 0, replayed, problems,
    reading: problems.length === 0
      ? `All ${replayed} decision(s) replay to the same region from the recorded inputs, and every placement is inside the policy.`
      : `${problems.length} problem(s) in ${replayed} decision(s): ${problems.join('; ')}`,
  };
}

/* ----------------------------------------------------------------- metering */

/** A rate card. Published numbers, not a quote. */
export const RATE_CARD = {
  'circuit-second': { unit: 'simulated second', price: 0.0, note: 'free in this build: local simulation costs the operator nothing to serve' },
  shots: { unit: '1k shots', price: 0.0, note: 'free in this build' },
  'engine-call': { unit: 'call', price: 0.0, note: 'free in this build' },
  bytes: { unit: 'GiB stored', price: 0.0, note: 'free in this build' },
};

/**
 * A meter: monotonic counters a tenant, a ledger of events, and quotas that block.
 */
export function meter({ rateCard = RATE_CARD, quotas = {} } = {}) {
  const tenants = new Map();
  const ledger = [];
  const blocked = [];

  const tenantOf = (id) => {
    if (!tenants.has(id)) tenants.set(id, { id, counters: {}, events: 0, blockedCalls: 0 });
    return tenants.get(id);
  };

  return {
    rateCard, quotas,
    /** Record usage. Returns {allowed, …}; a call over quota is blocked, not billed. */
    record(tenantId, kind, amount, { at = ledger.length } = {}) {
      if (!rateCard[kind]) throw new GovernanceError(`"${kind}" is not on the rate card (${Object.keys(rateCard).join(', ')}).`, { kind });
      if (!(amount >= 0)) throw new GovernanceError(`A usage amount must be zero or more (got ${amount}).`, { amount });
      const tenant = tenantOf(tenantId);
      const before = tenant.counters[kind] ?? 0;
      const quota = quotas[kind];
      if (quota !== undefined && before + amount > quota) {
        tenant.blockedCalls += 1;
        const refusal = { at, tenant: tenantId, kind, amount, allowed: false, why: `would take ${kind} to ${before + amount}, past the quota of ${quota}`, counterAfter: before };
        blocked.push(refusal);
        ledger.push(refusal);
        return refusal;
      }
      tenant.counters[kind] = before + amount;
      tenant.events += 1;
      const entry = { at, tenant: tenantId, kind, amount, allowed: true, counterAfter: tenant.counters[kind] };
      ledger.push(entry);
      return entry;
    },
    usage(tenantId) { return { ...tenantOf(tenantId), counters: { ...tenantOf(tenantId).counters } }; },
    /** The bill, from the rate card. Zero-priced lines are shown, not hidden. */
    invoice(tenantId) {
      const tenant = tenantOf(tenantId);
      const lines = Object.entries(tenant.counters).map(([kind, quantity]) => ({
        kind, quantity, unit: rateCard[kind].unit, price: rateCard[kind].price,
        amount: quantity * rateCard[kind].price, note: rateCard[kind].note,
      }));
      const total = lines.reduce((sum, l) => sum + l.amount, 0);
      return {
        tenant: tenantId, lines, total,
        reading: `${lines.length} metered line(s) for "${tenantId}", total ${total.toFixed(2)}. `
          + `${lines.every((l) => l.price === 0) ? 'Every line is priced at zero in this build: the meter is real, the prices are not a quote.' : ''}`,
      };
    },
    /** Does the ledger add up to the counters? If not, the meter is wrong. */
    reconcile() {
      const problems = [];
      const fromLedger = new Map();
      for (const entry of ledger) {
        if (!entry.allowed) continue;
        const key = `${entry.tenant}/${entry.kind}`;
        fromLedger.set(key, (fromLedger.get(key) ?? 0) + entry.amount);
      }
      for (const tenant of tenants.values()) {
        for (const [kind, value] of Object.entries(tenant.counters)) {
          const summed = fromLedger.get(`${tenant.id}/${kind}`) ?? 0;
          if (Math.abs(summed - value) > 1e-9) problems.push(`${tenant.id}/${kind}: counter ${value} against ledger ${summed}`);
        }
      }
      // and the counters must never have gone backwards
      const seen = new Map();
      for (const entry of ledger) {
        if (!entry.allowed) continue;
        const key = `${entry.tenant}/${entry.kind}`;
        const last = seen.get(key) ?? 0;
        if (entry.counterAfter < last) problems.push(`${key}: counter went backwards (${last} then ${entry.counterAfter})`);
        seen.set(key, entry.counterAfter);
      }
      return {
        valid: problems.length === 0, problems, events: ledger.length, blocked: blocked.length,
        reading: problems.length === 0
          ? `${ledger.length} ledger event(s) reconcile exactly with the counters, which never decrease; ${blocked.length} call(s) were blocked by a quota.`
          : `${problems.length} reconciliation problem(s): ${problems.join('; ')}`,
      };
    },
    ledger: () => [...ledger],
    blocked: () => [...blocked],
    tenants: () => [...tenants.keys()],
  };
}

/* ------------------------------------------------------------ recovery drills */

/** The drills, each with what it kills and the objective it is measured against. */
export const DRILLS = {
  'engine-restart': { id: 'engine-restart', kills: 'the engine process mid-job', rtoMs: 2000, rpo: 'the last completed job', how: 'the job is resubmitted against a fresh engine; the queue is the record of what was in flight' },
  'store-loss': { id: 'store-loss', kills: 'the primary job store', rtoMs: 5000, rpo: 'the last checkpoint', how: 'jobs are rebuilt from the checkpoint log; anything after the last checkpoint is re-run' },
  'region-loss': { id: 'region-loss', kills: 'a whole region', rtoMs: 60000, rpo: 'the last replicated checkpoint', how: 'work moves to another region the residency policy allows — and is refused if the policy allows none' },
};

/**
 * Run a recovery drill. The recovery is a function; this measures it and compares
 * with the objective. A drill that has never run reports "not run".
 */
export function runDrill(id, recover, { now = () => Date.now(), policy } = {}) {
  const drill = DRILLS[id];
  if (!drill) throw new GovernanceError(`Unknown drill "${id}". Known: ${Object.keys(DRILLS).join(', ')}.`, { id });
  if (typeof recover !== 'function') return { drill: id, run: false, reading: `Drill "${id}" has not been run. It is not passing; it is unrun.` };
  if (id === 'region-loss' && policy && policy.allowed.length < 2) {
    return {
      drill: id, run: true, passed: false, ms: 0, rtoMs: drill.rtoMs,
      reading: `Drill "region-loss" fails by inspection: the residency policy allows only ${policy.allowed.join(', ')}, so there is nowhere compliant to fail over to. That is a real finding, not a drill error.`,
    };
  }
  const started = now();
  let outcome; let error = null;
  try { outcome = recover(); } catch (e) { error = e; }
  const ms = now() - started;
  const passed = !error && ms <= drill.rtoMs;
  return {
    drill: id, run: true, passed, ms, rtoMs: drill.rtoMs, rpo: drill.rpo, kills: drill.kills, outcome, error: error ? error.message : null,
    reading: error
      ? `Drill "${id}" failed: the recovery threw "${error.message}" after ${ms} ms.`
      : `Drill "${id}" ${passed ? 'passed' : 'FAILED'}: recovery took ${ms} ms against an objective of ${drill.rtoMs} ms, losing at most ${drill.rpo}. `
        + 'The component killed here is a local stand-in, so this measures the recovery path, not a data centre.',
  };
}

/* ---------------------------------------------------------- metric streaming */

/**
 * A metric stream for a running job: ordered delivery, a backlog for late
 * subscribers, and bounded buffers so a slow subscriber drops instead of stalling
 * the job. Drops are counted and reported, never silent.
 */
export function metricStream({ backlog = 64, perSubscriber = 16 } = {}) {
  const history = [];
  const subscribers = new Map();
  let sequence = 0;
  let closed = false;

  return {
    /** Emit a metric. Never blocks, whatever the subscribers are doing. */
    emit(name, value, extra = {}) {
      if (closed) throw new GovernanceError('This metric stream is closed.', {});
      const event = { seq: sequence++, at: extra.at ?? sequence, name, value, ...extra };
      history.push(event);
      if (history.length > backlog) history.shift();
      for (const subscriber of subscribers.values()) {
        if (subscriber.queue.length >= perSubscriber) { subscriber.dropped += 1; continue; }
        subscriber.queue.push(event);
      }
      return event;
    },
    /** Subscribe. A late subscriber is given the backlog first, in order. */
    subscribe(id, { fromStart = true } = {}) {
      if (subscribers.has(id)) throw new GovernanceError(`"${id}" is already subscribed.`, { id });
      const subscriber = { id, queue: fromStart ? [...history] : [], dropped: 0, delivered: 0 };
      subscribers.set(id, subscriber);
      return {
        id,
        /** Take what has arrived, in order. */
        drain() {
          const taken = subscriber.queue.splice(0, subscriber.queue.length);
          subscriber.delivered += taken.length;
          return taken;
        },
        stats: () => ({ id, delivered: subscriber.delivered, dropped: subscriber.dropped, pending: subscriber.queue.length }),
      };
    },
    close() { closed = true; return { closed: true, emitted: sequence }; },
    stats() {
      const perId = [...subscribers.values()].map((s) => ({ id: s.id, delivered: s.delivered, dropped: s.dropped, pending: s.queue.length }));
      const dropped = perId.reduce((sum, s) => sum + s.dropped, 0);
      return {
        emitted: sequence, backlogHeld: history.length, subscribers: perId, dropped,
        reading: `${sequence} metric(s) emitted, ${history.length} held for late subscribers, ${perId.length} subscriber(s), ${dropped} drop(s) from slow subscribers`
          + `${dropped ? ' — counted rather than hidden, and the job was never held up by a subscriber' : ''}.`,
      };
    },
  };
}
