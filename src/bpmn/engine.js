/**
 * src/bpmn/engine.js — run a BPMN process.
 *
 * Tokens, as the specification describes them: a start event makes one, a sequence flow carries it,
 * a gateway splits or merges it, an end event swallows it, and the process is over when none is
 * left. Everything a step does to the outside world — Python, HTTP, a circuit, IBM hardware — is a
 * function the caller passes in, so the engine itself touches nothing and a test can run every path.
 *
 * What it does not do, and says so rather than pretending:
 *   • It does not wait. A timer records the wait it would have made and the token carries on.
 *   • A user task either takes an answer the caller supplied or stops the run as "waiting".
 *   • Elements marked `runs: 'draw'` in model.js stop the run with a plain message.
 */
import { ELEMENTS, START_TYPES, END_TYPES, validate } from './model.js';
import { flowOpen, describeCondition, parseCondition, evalCondition, ConditionError } from './condition.js';

export class ProcessError extends Error {
  constructor(message, o = {}) { super(message); this.name = 'ProcessError'; Object.assign(this, o); }
}
/** A named error thrown by a step, which a boundary error event may catch. */
export class BpmnError extends ProcessError {
  constructor(code, message) { super(message || `Error "${code}"`); this.name = 'BpmnError'; this.code = code; }
}

const nowIso = (t) => new Date(t).toISOString();

/**
 * @param {object} process  a process as the editor saves it (model.js: emptyProcess)
 * @param {object} opts
 *   variables  starting values, by name
 *   messages   {name: payload} delivered the moment a step waits for them
 *   answers    {nodeId: {variables…}} answers for user tasks, so a run need not stop
 *   handlers   {scriptTask, serviceTask, quantumTask, ibmTask, businessRuleTask, sendTask, callActivity, userTask}
 *              each async ({node, variables, token, signal}) => ({variables?, note?, error?})
 *   maxSteps   a loop guard; the run stops as "too many steps" rather than running for ever
 *   onEvent    called with each trace line as it happens, for a live canvas
 */
export async function runProcess(process, opts = {}) {
  const started = opts.now || Date.now();
  const problems = validate(process);
  const fatal = problems.filter((p) => p.severity === 'error');
  if (fatal.length) throw new ProcessError(`This process cannot run yet: ${fatal[0].message}`, { problems: fatal });

  const nodes = new Map(process.nodes.map((n) => [n.id, n]));
  const seqs = (process.flows || []).filter((f) => (f.kind || 'sequenceFlow') === 'sequenceFlow');
  const outOf = (id) => seqs.filter((f) => f.from === id);
  const intoOf = (id) => seqs.filter((f) => f.to === id);
  const boundaries = (id) => process.nodes.filter((n) => n.attachedTo === id);
  const handlers = opts.handlers || {};
  const messages = { ...(opts.messages || {}) };
  const answers = opts.answers || {};
  const maxSteps = opts.maxSteps || 2000;

  const variables = { ...(process.variables || {}), ...(opts.variables || {}) };
  const trace = [];
  const say = (line) => { const t = { at: nowIso(started + trace.length), ...line }; trace.push(t); if (opts.onEvent) opts.onEvent(t); return t; };
  const waiting = [];
  const signals = new Set();

  // Tokens waiting to enter a node. Taken in order, so a run is the same every time.
  let queue = process.nodes.filter((n) => START_TYPES.includes(n.type)).map((n) => ({ node: n.id, from: null }));
  if (opts.startAt) queue = [{ node: opts.startAt, from: null }];
  const arrivals = new Map();       // gateway id → set of flow ids that have delivered a token
  const visits = new Map();         // node id → how many times a token entered it
  let steps = 0, status = 'completed', terminated = false;

  /** Can a token still reach `target`, given where the tokens are now? */
  const canStillReach = (target, from) => {
    const seen = new Set(from);
    for (let changed = true; changed;) {
      changed = false;
      for (const f of seqs) if (seen.has(f.from) && !seen.has(f.to)) { seen.add(f.to); changed = true; }
    }
    return seen.has(target);
  };

  const takeFlows = (node, flows, token) => {
    for (const f of flows) {
      say({ kind: 'flow', id: f.id, from: f.from, to: f.to, label: describeCondition(f) || undefined });
      queue.push({ node: f.to, from: f.id, parent: token.parent });
    }
  };

  while (queue.length && !terminated) {
    if (++steps > maxSteps) { status = 'too many steps'; say({ kind: 'stopped', message: `The run passed ${maxSteps} steps, so it was stopped. A loop with no way out is the usual reason.` }); break; }
    if (opts.signal?.aborted) { status = 'stopped'; say({ kind: 'stopped', message: 'Stopped.' }); break; }
    const token = queue.shift();
    const node = nodes.get(token.node);
    if (!node) throw new ProcessError(`A connection leads to "${token.node}", which is not in this process.`);
    const def = ELEMENTS[node.type];
    visits.set(node.id, (visits.get(node.id) || 0) + 1);

    if (def.runs === 'draw') {
      status = 'stopped';
      say({ kind: 'stopped', id: node.id, message: `"${node.name || def.name}" can be drawn and exported, but this project does not run it yet.` });
      break;
    }

    // ── gateways: merge first, then split ───────────────────────────────────────────────────────
    if (def.shape === 'gateway') {
      const into = intoOf(node.id), out = outOf(node.id);
      if (into.length > 1 && (node.type === 'parallelGateway' || node.type === 'inclusiveGateway')) {
        const got = arrivals.get(node.id) || new Set();
        if (token.from) got.add(token.from);
        arrivals.set(node.id, got);
        const othersComing = queue.some((t) => canStillReach(node.id, [t.node]));
        const everyone = node.type === 'parallelGateway' ? got.size >= into.length : !othersComing;
        if (!everyone) { say({ kind: 'wait', id: node.id, name: node.name, message: `${got.size} of ${into.length} ways in have arrived; waiting for the rest.` }); continue; }
        arrivals.delete(node.id);
        say({ kind: 'merge', id: node.id, name: node.name, message: `All ${got.size} way(s) in arrived.` });
      }
      let chosen = [];
      try {
        if (node.type === 'parallelGateway') chosen = out;
        else if (node.type === 'exclusiveGateway') {
          const open = out.filter((f) => !f.default && flowOpen(f, variables));
          chosen = open.length ? [open[0]] : out.filter((f) => f.default);
          if (!chosen.length) throw new ProcessError(`No way out of "${node.name || node.id}" is open, and there is no "otherwise" path.`, { id: node.id });
          if (open.length > 1) say({ kind: 'note', id: node.id, message: `${open.length} ways out were open; an either/or gateway takes the first, "${describeCondition(chosen[0]) || chosen[0].to}".` });
        } else if (node.type === 'inclusiveGateway') {
          chosen = out.filter((f) => !f.default && flowOpen(f, variables));
          if (!chosen.length) chosen = out.filter((f) => f.default);
          if (!chosen.length) throw new ProcessError(`No way out of "${node.name || node.id}" is open.`, { id: node.id });
        } else if (node.type === 'eventBasedGateway') {
          // the first event that can happen wins: a message that is here, else the first timer
          const ready = out.find((f) => { const n = nodes.get(f.to); return n && /message|signal/i.test(n.type) && (messages[n.config?.message || n.name] !== undefined || signals.has(n.config?.signal || n.name)); });
          chosen = [ready || out.find((f) => /timer/i.test(nodes.get(f.to)?.type || '')) || out[0]];
          say({ kind: 'note', id: node.id, message: ready ? `The message on "${nodes.get(chosen[0].to).name}" was already here, so that way won.` : 'No message was waiting, so the timer path was taken.' });
        }
      } catch (e) {
        if (e instanceof ConditionError && (opts.dryRun || trace.some((t) => t.simulated))) {
          const defOut = out.filter((f) => f.default);
          chosen = defOut.length ? defOut : (out.length ? [out[0]] : []);
          if (!chosen.length) { status = 'failed'; say({ kind: 'failed', id: node.id, message: e.message }); break; }
          say({ kind: 'note', id: node.id, message: `Dry run: ${e.message} Taking the default path.` });
        } else if (e instanceof ProcessError || e instanceof ConditionError) {
          status = 'failed'; say({ kind: 'failed', id: node.id, message: e.message }); break;
        } else {
          throw e;
        }
      }
      say({ kind: 'gateway', id: node.id, name: node.name || def.name, type: node.type, took: chosen.length });
      takeFlows(node, chosen, token);
      continue;
    }

    // ── events ──────────────────────────────────────────────────────────────────────────────────
    if (def.shape === 'event') {
      if (END_TYPES.includes(node.type)) {
        if (node.type === 'terminateEndEvent') { terminated = true; say({ kind: 'end', id: node.id, name: node.name || def.name, message: 'Terminate: every other token was dropped.' }); queue = []; break; }
        if (node.type === 'errorEndEvent') { status = 'failed'; say({ kind: 'end', id: node.id, name: node.name || def.name, message: `Ended with error "${node.config?.error || node.name || 'error'}".`, error: node.config?.error || node.name }); break; }
        say({ kind: 'end', id: node.id, name: node.name || def.name });
        continue;
      }
      if (node.type === 'linkThrowEvent') {
        const target = process.nodes.find((n) => n.type === 'linkCatchEvent' && (n.config?.link || n.name) === (node.config?.link || node.name));
        if (!target) { status = 'failed'; say({ kind: 'failed', id: node.id, message: `There is no "Link in" called "${node.config?.link || node.name}".` }); break; }
        say({ kind: 'event', id: node.id, name: node.name || def.name, message: `Jumped to "${target.name}".` });
        queue.push({ node: target.id, from: null, parent: token.parent });
        continue;
      }
      if (/signalThrowEvent|signalEndEvent/.test(node.type)) signals.add(node.config?.signal || node.name);
      if (node.type === 'messageCatchEvent' || node.type === 'receiveTask') {
        const name = node.config?.message || node.name;
        if (!(name in messages)) {
          waiting.push({ id: node.id, name: node.name, needs: 'message', message: name });
          status = 'waiting';
          say({ kind: 'wait', id: node.id, name: node.name, message: `Waiting for the message "${name}". Supply it and the run goes on from here.` });
          continue;
        }
        variables[node.config?.into || 'message'] = messages[name];
        say({ kind: 'event', id: node.id, name: node.name || def.name, message: `The message "${name}" was delivered.` });
      }
      if (/timer/i.test(node.type)) {
        const when = node.config?.timer || node.config?.duration || '';
        say({ kind: 'event', id: node.id, name: node.name || def.name, message: when ? `A real run would wait ${when} here; this one carried straight on.` : 'A timer with no time set: the run carried straight on.', simulated: true });
      }
      if (/conditional/i.test(node.type)) {
        const text = node.config?.condition || '';
        let open = true;
        try { open = text ? evalCondition(parseCondition(text), variables) : true; } catch (e) { status = 'failed'; say({ kind: 'failed', id: node.id, message: e.message }); break; }
        if (!open) { waiting.push({ id: node.id, name: node.name, needs: 'condition', condition: text }); status = 'waiting'; say({ kind: 'wait', id: node.id, name: node.name, message: `Waiting until ${text}.` }); continue; }
      }
      if (/messageThrowEvent|messageEndEvent|signalThrowEvent|escalationThrowEvent/.test(node.type)) {
        say({ kind: 'event', id: node.id, name: node.name || def.name, message: `Sent "${node.config?.message || node.config?.signal || node.name}". This project records it; it delivers nothing itself.`, simulated: true });
      } else if (!/^(messageCatchEvent|receiveTask)$/.test(node.type) && !/timer|conditional/i.test(node.type)) {
        say({ kind: 'event', id: node.id, name: node.name || def.name, type: node.type });
      }
      takeFlows(node, outOf(node.id), token);
      continue;
    }

    // ── activities ──────────────────────────────────────────────────────────────────────────────
    const line = say({ kind: 'task', id: node.id, name: node.name || def.name, type: node.type, state: 'running' });
    let result = null, failure = null;
    const handler = handlers[node.type];
    try {
      if (node.type === 'userTask') {
        const given = answers[node.id];
        if (given === undefined && !handlers.userTask) {
          waiting.push({ id: node.id, name: node.name, needs: 'answer', fields: node.config?.fields || [] });
          status = 'waiting';
          line.state = 'waiting'; line.message = 'Waiting for a person to do this and answer.';
          if (opts.onEvent) opts.onEvent(line);
          continue;
        }
        result = given !== undefined ? { variables: given } : await handlers.userTask({ node, variables, token, signal: opts.signal });
      } else if (handler) {
        result = await handler({ node, variables, token, signal: opts.signal });
      } else if (['task', 'manualTask', 'sendTask'].includes(node.type)) {
        result = { note: node.type === 'sendTask' ? 'Recorded as sent; this project delivers nothing itself.' : undefined, simulated: node.type !== 'task' };
      } else {
        failure = new ProcessError(`"${node.name || def.name}" needs a ${def.name.toLowerCase()} handler, and this run was given none.`, { id: node.id });
      }
    } catch (e) { failure = e; }

    if (!failure && result && result.error) failure = result.error instanceof Error ? result.error : new BpmnError(String(result.error));

    if (failure) {
      const code = failure instanceof BpmnError ? failure.code : undefined;
      const timeout = /timed out|took longer/i.test(failure.message);
      const catcher = boundaries(node.id).find((b) => (b.type === 'boundaryErrorEvent' && (!b.config?.error || b.config.error === code))
        || (b.type === 'boundaryTimerEvent' && timeout));
      line.state = 'failed'; line.message = failure.message;
      if (opts.onEvent) opts.onEvent(line);
      if (catcher) {
        variables[catcher.config?.into || 'error'] = { message: failure.message, code: code || null, from: node.id };
        say({ kind: 'caught', id: catcher.id, name: catcher.name, message: `"${node.name || def.name}" failed, and this boundary event caught it.` });
        takeFlows(catcher, outOf(catcher.id), token);
        continue;
      }
      status = 'failed';
      say({ kind: 'failed', id: node.id, message: failure.message });
      break;
    }

    Object.assign(variables, (result && result.variables) || {});
    line.state = 'done';
    if (result && result.note) line.message = result.note;
    if (result && result.simulated) line.simulated = true;
    if (result && result.detail) line.detail = result.detail;
    if (opts.onEvent) opts.onEvent(line);
    takeFlows(node, outOf(node.id), token);
  }

  if (status === 'completed' && queue.length) status = 'waiting';
  return {
    status, variables, trace, waiting, problems: problems.filter((p) => p.severity === 'warning'),
    steps, visited: Object.fromEntries(visits), elapsedMs: trace.length,
    ended: !queue.length && status === 'completed',
  };
}

/** The handlers a plain run uses when the caller gives none: everything is recorded, nothing is done. */
export function dryRunHandlers() {
  const note = (what) => async ({ node }) => ({ note: `${what}: recorded, not carried out.`, simulated: true });
  return {
    serviceTask: note('Service call'), scriptTask: note('Script'), quantumTask: note('Circuit'),
    ibmTask: note('IBM hardware run'), businessRuleTask: note('Rules'), callActivity: note('Called process'),
    userTask: async ({ node }) => ({ note: 'A person would do this.', simulated: true, variables: node.config?.defaults || {} }),
    subProcess: note('Sub-process'),
  };
}

export { validate, ConditionError };
