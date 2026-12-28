/**
 * tests/bpmn.js — the process model, its conditions, the token engine and BPMN 2.0 XML.
 *
 *   node tests/bpmn.js
 *
 * Nothing here needs the network, Python or a provider: every step that would reach outside is a
 * handler the test supplies, which is also how the server runs them.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ELEMENTS, GROUPS, emptyProcess, makeNode, validate, START_TYPES, END_TYPES } from '../src/bpmn/model.js';
import { parseCondition, evalCondition, evalFilter, flowOpen, describeCondition, ConditionError } from '../src/bpmn/condition.js';
import { runProcess, ProcessError, BpmnError, dryRunHandlers } from '../src/bpmn/engine.js';
import { toBpmnXml, fromBpmnXml, parseXml } from '../src/bpmn/xml.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/** A tiny builder, so each test reads as the diagram it is. */
function build(name = 'test') {
  const p = emptyProcess(name);
  let x = 100;
  return {
    p,
    add(id, type, config = {}, extra = {}) { p.nodes.push({ ...makeNode(type, x += 150, 140), id, name: id, config, ...extra }); return this; },
    link(id, from, to, extra = {}) { p.flows.push({ id, kind: 'sequenceFlow', from, to, ...extra }); return this; },
    done() { return p; },
  };
}
const kinds = (r) => r.trace.map((t) => `${t.kind}:${t.id || ''}`);
const taskOrder = (r) => r.trace.filter((t) => t.kind === 'task' && t.state === 'done').map((t) => t.id);

// ── the element set ──────────────────────────────────────────────────────────────────────────────
test('the palette covers BPMN 2.0: events, activities, gateways, data, pools, artifacts', () => {
  const byGroup = {};
  for (const e of Object.values(ELEMENTS)) (byGroup[e.group] ||= []).push(e.type);
  for (const g of GROUPS) assert.ok(byGroup[g] && byGroup[g].length, `the palette has nothing in ${g}`);
  // the five gateways of the specification
  assert.deepEqual(byGroup.Gateways.sort(), ['complexGateway', 'eventBasedGateway', 'exclusiveGateway', 'inclusiveGateway', 'parallelGateway']);
  // the task types of the specification, plus this project's two
  for (const t of ['task', 'userTask', 'serviceTask', 'scriptTask', 'businessRuleTask', 'sendTask', 'receiveTask', 'manualTask', 'callActivity', 'subProcess']) assert.ok(ELEMENTS[t], `${t} is missing`);
  for (const t of ['quantumTask', 'ibmTask']) assert.equal(ELEMENTS[t].extension, true, `${t} must be marked as this project's own`);
  // every kind of start, end, intermediate and boundary event
  for (const t of ['messageStartEvent', 'timerStartEvent', 'conditionalStartEvent', 'signalStartEvent']) assert.ok(START_TYPES.includes(t));
  for (const t of ['messageEndEvent', 'errorEndEvent', 'escalationEndEvent', 'signalEndEvent', 'terminateEndEvent', 'cancelEndEvent', 'compensateEndEvent']) assert.ok(END_TYPES.includes(t), `${t} must be an end event`);
  for (const t of ['boundaryErrorEvent', 'boundaryTimerEvent', 'boundaryMessageEvent', 'boundarySignalEvent', 'boundaryEscalationEvent', 'boundaryConditionalEvent', 'boundaryCompensationEvent']) assert.equal(ELEMENTS[t].boundary, true);
  assert.ok(Object.keys(ELEMENTS).length >= 55, `only ${Object.keys(ELEMENTS).length} elements`);
  // every element says what it is and whether it runs
  for (const e of Object.values(ELEMENTS)) { assert.ok(e.name && e.group && e.shape, `${e.type} is not described`); assert.ok(e.runs === true || e.runs === 'draw', `${e.type} must say whether it runs`); }
});

test('a process that cannot run says so, element by element', () => {
  const empty = emptyProcess();
  assert.ok(validate(empty).some((p) => p.severity === 'error' && /needs a start event/.test(p.message)));
  const b = build();
  b.add('s', 'startEvent').add('t', 'task').add('e', 'endEvent').link('f1', 's', 't').link('f2', 't', 'e');
  assert.deepEqual(validate(b.done()).filter((p) => p.severity === 'error'), []);
  const loose = build(); loose.add('s', 'startEvent').add('t', 'task').add('e', 'endEvent').add('lost', 'task').link('f1', 's', 't').link('f2', 't', 'e');
  assert.ok(validate(loose.done()).some((p) => p.id === 'lost' && /Nothing can reach/.test(p.message)));
  const toStart = build(); toStart.add('s', 'startEvent').add('e', 'endEvent').link('f1', 's', 'e').link('f2', 'e', 's');
  assert.ok(validate(toStart.done()).some((p) => /cannot lead anywhere|cannot have anything flowing into/.test(p.message)));
  const boundary = build(); boundary.add('s', 'startEvent').add('e', 'endEvent').link('f', 's', 'e');
  boundary.p.nodes.push({ ...makeNode('boundaryErrorEvent'), id: 'b', name: 'b' });
  assert.ok(validate(boundary.done()).some((p) => p.id === 'b' && /must sit on an activity/.test(p.message)));
});

// ── conditions ───────────────────────────────────────────────────────────────────────────────────
test('conditions are read by a parser, never by eval', () => {
  const v = { amount: 1200, country: 'DE', tags: ['vip', 'new'], customer: { name: 'Ada', score: 0.8 }, flag: false, empty: '' };
  const yes = (text) => assert.equal(evalCondition(parseCondition(text), v), true, `${text} should be true`);
  const no = (text) => assert.equal(evalCondition(parseCondition(text), v), false, `${text} should be false`);
  yes('amount > 1000');
  no('amount <= 1000');
  yes('amount >= 1200 and country == "DE"');
  yes('country == "DE" or country == "FR"');
  no('not (amount > 1000)');
  yes('amount * 2 == 2400');
  yes('(amount - 200) / 2 == 500');
  yes('"vip" in tags');
  no('"gold" in tags');
  yes('customer.name == "Ada"');
  yes('customer.score > 0.5 and len(customer.name) == 3');
  yes('tags[0] == "vip"');
  yes('lower(country) == "de"');
  yes('isEmpty(empty)');
  yes('not flag');
  yes('max(amount, 10) == 1200');
  yes('round(customer.score * 10) == 8');
  yes('startsWith(customer.name, "A")');
  yes('amount > 1000 and ("vip" in tags or customer.score > 0.9)');
  // a missing variable is a plain message, not a silent false
  assert.throws(() => evalCondition(parseCondition('missing > 1'), v), (e) => e instanceof ConditionError && /has no value for/.test(e.message));
  // and nothing from the text can run
  assert.throws(() => parseCondition('process.exit(1)'), (e) => /no function called "process"|did not expect/.test(e.message) || e instanceof ConditionError);
  assert.throws(() => parseCondition('amount >'), ConditionError);
  assert.throws(() => parseCondition('amount 7'), ConditionError);
  assert.equal(evalCondition(parseCondition('amount > 1000'), { amount: 1 }), false);
});

test('a filter on a connection uses the same words as the rest of the canvas', () => {
  const v = { region: 'North', units: 12, note: '' };
  const f = (conditions, match) => evalFilter({ conditions, match }, v);
  assert.equal(f([{ variable: 'region', is: '=', value: 'North' }]), true);
  assert.equal(f([{ variable: 'region', is: '≠', value: 'North' }]), false);
  assert.equal(f([{ variable: 'units', is: '>', value: 10 }]), true);
  assert.equal(f([{ variable: 'units', is: '≤', value: 10 }]), false);
  assert.equal(f([{ variable: 'region', is: 'contains', value: 'nor' }]), true);
  assert.equal(f([{ variable: 'note', is: 'is empty', value: '' }]), true);
  assert.equal(f([{ variable: 'region', is: 'is one of', value: 'North, South' }]), true);
  assert.equal(f([{ variable: 'region', is: '=', value: 'South' }, { variable: 'units', is: '>', value: 10 }], 'any'), true);
  assert.equal(f([{ variable: 'region', is: '=', value: 'South' }, { variable: 'units', is: '>', value: 10 }], 'all'), false);
  assert.throws(() => f([{ variable: 'nope', is: '=', value: 1 }]), ConditionError);
  assert.equal(describeCondition({ filter: { conditions: [{ variable: 'units', is: '>', value: 10 }] } }), 'units > 10');
  assert.equal(describeCondition({ condition: 'units > 10' }), 'units > 10');
  assert.equal(describeCondition({ default: true }), 'otherwise');
  assert.equal(flowOpen({ default: true }, v), false);
  assert.equal(flowOpen({}, v), true, 'a connection with no condition always carries the token');
});

// ── the engine ───────────────────────────────────────────────────────────────────────────────────
test('a token runs from start to end, through the steps in order', async () => {
  const b = build('simple');
  b.add('s', 'startEvent').add('a', 'task').add('m', 'manualTask').add('e', 'endEvent').link('f1', 's', 'a').link('f2', 'a', 'm').link('f3', 'm', 'e');
  const r = await runProcess(b.done());
  assert.equal(r.status, 'completed');
  assert.deepEqual(taskOrder(r), ['a', 'm']);
  assert.ok(kinds(r).includes('end:e'));
  assert.equal(r.visited.a, 1);
  assert.ok(r.trace.find((t) => t.id === 'm').simulated, 'a manual task must be marked as not really done');
});

test('an either/or gateway takes one way out, and "otherwise" catches the rest', async () => {
  const make = () => { const b = build('gate'); b.add('s', 'startEvent').add('g', 'exclusiveGateway').add('big', 'task').add('small', 'task').add('e1', 'endEvent').add('e2', 'endEvent')
    .link('f1', 's', 'g').link('big', 'g', 'big', { condition: 'amount > 1000' }).link('small', 'g', 'small', { default: true })
    .link('f4', 'big', 'e1').link('f5', 'small', 'e2'); return b.done(); };
  assert.deepEqual(taskOrder(await runProcess(make(), { variables: { amount: 5000 } })), ['big']);
  assert.deepEqual(taskOrder(await runProcess(make(), { variables: { amount: 10 } })), ['small']);
  // the filter form decides the same way
  const filtered = make();
  filtered.flows.find((f) => f.id === 'big').condition = '';
  filtered.flows.find((f) => f.id === 'big').filter = { match: 'all', conditions: [{ variable: 'amount', is: '>', value: 1000 }] };
  assert.deepEqual(taskOrder(await runProcess(filtered, { variables: { amount: 5000 } })), ['big']);
  // and with no way open and no default, the run says so rather than stopping silently
  const stuck = make();
  stuck.flows.find((f) => f.id === 'small').default = false;
  stuck.flows.find((f) => f.id === 'small').condition = 'amount > 99999';
  const r = await runProcess(stuck, { variables: { amount: 10 } });
  assert.equal(r.status, 'failed');
  assert.match(r.trace.at(-1).message, /No way out of "g" is open/);
});

test('a parallel gateway splits the token and waits for every way back', async () => {
  const b = build('parallel');
  b.add('s', 'startEvent').add('split', 'parallelGateway').add('a', 'task').add('long', 'task').add('join', 'parallelGateway').add('after', 'task').add('e', 'endEvent')
    .link('f1', 's', 'split').link('f2', 'split', 'a').link('f3', 'split', 'long').link('f4', 'a', 'join').link('f5', 'long', 'join').link('f6', 'join', 'after').link('f7', 'after', 'e');
  const r = await runProcess(b.done());
  assert.equal(r.status, 'completed');
  assert.deepEqual(taskOrder(r), ['a', 'long', 'after']);
  assert.equal(r.visited.after, 1, 'the step after the join must run once, not once per branch');
  const waited = r.trace.filter((t) => t.kind === 'wait' && t.id === 'join');
  assert.equal(waited.length, 1, 'the join must report waiting for the second branch');
  assert.ok(r.trace.some((t) => t.kind === 'merge' && t.id === 'join'));
});

test('an inclusive gateway takes the ways that match, and waits only for those', async () => {
  const make = () => { const b = build('inclusive');
    b.add('s', 'startEvent').add('split', 'inclusiveGateway').add('mail', 'task').add('phone', 'task').add('post', 'task').add('join', 'inclusiveGateway').add('after', 'task').add('e', 'endEvent')
      .link('f1', 's', 'split')
      .link('m', 'split', 'mail', { condition: 'byMail' }).link('p', 'split', 'phone', { condition: 'byPhone' }).link('po', 'split', 'post', { default: true })
      .link('f5', 'mail', 'join').link('f6', 'phone', 'join').link('f7', 'post', 'join').link('f8', 'join', 'after').link('f9', 'after', 'e');
    return b.done(); };
  const both = await runProcess(make(), { variables: { byMail: true, byPhone: true } });
  assert.deepEqual(taskOrder(both), ['mail', 'phone', 'after']);
  assert.equal(both.visited.after, 1);
  const neither = await runProcess(make(), { variables: { byMail: false, byPhone: false } });
  assert.deepEqual(taskOrder(neither), ['post', 'after'], 'with nothing matching, the default way is taken');
});

test('a loop runs again while its condition holds, and a runaway loop is stopped', async () => {
  const b = build('loop');
  b.add('s', 'startEvent').add('work', 'scriptTask').add('g', 'exclusiveGateway').add('e', 'endEvent')
    .link('f1', 's', 'work').link('f2', 'work', 'g').link('again', 'g', 'work', { condition: 'count < 3' }).link('done', 'g', 'e', { default: true });
  const r = await runProcess(b.done(), { variables: { count: 0 }, handlers: { scriptTask: async ({ variables }) => ({ variables: { count: variables.count + 1 } }) } });
  assert.equal(r.status, 'completed');
  assert.equal(r.variables.count, 3);
  assert.equal(r.visited.work, 3);
  const forever = build('forever');
  forever.add('s', 'startEvent').add('w', 'task').add('g', 'exclusiveGateway').add('e', 'endEvent').link('f1', 's', 'w').link('f2', 'w', 'g').link('again', 'g', 'w', { condition: 'true' }).link('out', 'g', 'e', { default: true });
  const stopped = await runProcess(forever.done(), { maxSteps: 50 });
  assert.equal(stopped.status, 'too many steps');
  assert.match(stopped.trace.at(-1).message, /loop with no way out/);
});

test('a script task runs the code it was given, and what it returns becomes process variables', async () => {
  const b = build('script');
  b.add('s', 'startEvent').add('calc', 'scriptTask', { language: 'python', code: 'result = {"total": vars["units"] * vars["price"]}' }).add('e', 'endEvent').link('f1', 's', 'calc').link('f2', 'calc', 'e');
  const seen = [];
  const r = await runProcess(b.done(), {
    variables: { units: 4, price: 2.5 },
    handlers: { scriptTask: async ({ node, variables }) => { seen.push({ code: node.config.code, variables: { ...variables } }); return { variables: { total: variables.units * variables.price }, note: 'Python ran in 0.2 s' }; } },
  });
  assert.equal(r.status, 'completed');
  assert.equal(r.variables.total, 10);
  assert.equal(seen[0].variables.units, 4, 'the script sees the process variables');
  assert.match(seen[0].code, /result = /);
  assert.equal(r.trace.find((t) => t.id === 'calc').message, 'Python ran in 0.2 s');
});

test('a step that fails stops the run, unless a boundary event catches it', async () => {
  const make = (boundary) => { const b = build('risky');
    b.add('s', 'startEvent').add('call', 'serviceTask').add('ok', 'task').add('e', 'endEvent').link('f1', 's', 'call').link('f2', 'call', 'ok').link('f3', 'ok', 'e');
    if (boundary) { b.add('fix', 'task').add('e2', 'endEvent'); b.p.nodes.push({ ...makeNode('boundaryErrorEvent'), id: 'oops', name: 'oops', attachedTo: 'call' }); b.link('f4', 'oops', 'fix').link('f5', 'fix', 'e2'); }
    return b.done(); };
  const handlers = { serviceTask: async () => { throw new BpmnError('HTTP_500', 'The service answered 500.'); } };
  const bare = await runProcess(make(false), { handlers });
  assert.equal(bare.status, 'failed');
  assert.match(bare.trace.at(-1).message, /answered 500/);
  const caught = await runProcess(make(true), { handlers });
  assert.equal(caught.status, 'completed');
  assert.deepEqual(taskOrder(caught), ['fix']);
  assert.equal(caught.variables.error.code, 'HTTP_500');
  assert.ok(caught.trace.some((t) => t.kind === 'caught' && t.id === 'oops'));
});

test('a user task waits for a person, and takes an answer when one is given', async () => {
  const b = build('approval');
  b.add('s', 'startEvent').add('approve', 'userTask', { fields: [{ name: 'approved', type: 'boolean' }] }).add('g', 'exclusiveGateway').add('pay', 'task').add('no', 'task').add('e1', 'endEvent').add('e2', 'endEvent')
    .link('f1', 's', 'approve').link('f2', 'approve', 'g').link('yes', 'g', 'pay', { condition: 'approved' }).link('nope', 'g', 'no', { default: true }).link('f5', 'pay', 'e1').link('f6', 'no', 'e2');
  const waiting = await runProcess(b.done());
  assert.equal(waiting.status, 'waiting');
  assert.deepEqual(waiting.waiting.map((w) => w.id), ['approve']);
  assert.equal(waiting.waiting[0].needs, 'answer');
  const answered = await runProcess(b.done(), { answers: { approve: { approved: true } } });
  assert.equal(answered.status, 'completed');
  assert.deepEqual(taskOrder(answered), ['approve', 'pay']);
  assert.equal(answered.variables.approved, true);
});

test('a message event waits for its message, and a timer says it did not really wait', async () => {
  const b = build('waiting');
  b.add('s', 'startEvent').add('wait', 'messageCatchEvent', { message: 'payment', into: 'payment' }).add('pause', 'timerCatchEvent', { timer: 'P2D' }).add('e', 'endEvent')
    .link('f1', 's', 'wait').link('f2', 'wait', 'pause').link('f3', 'pause', 'e');
  const stuck = await runProcess(b.done());
  assert.equal(stuck.status, 'waiting');
  assert.equal(stuck.waiting[0].message, 'payment');
  const r = await runProcess(b.done(), { messages: { payment: { amount: 99 } } });
  assert.equal(r.status, 'completed');
  assert.equal(r.variables.payment.amount, 99);
  const timer = r.trace.find((t) => t.id === 'pause');
  assert.equal(timer.simulated, true);
  assert.match(timer.message, /would wait P2D/);
});

test('terminate drops every other token, and an error end stops the run', async () => {
  // the other branch is two steps long, so the terminate fires while its second step is still queued
  const b = build('terminate');
  b.add('s', 'startEvent').add('split', 'parallelGateway').add('fast', 'task').add('slowA', 'task').add('slowB', 'task').add('stop', 'terminateEndEvent').add('e', 'endEvent')
    .link('f1', 's', 'split').link('f2', 'split', 'fast').link('f3', 'split', 'slowA').link('f4', 'fast', 'stop').link('f5', 'slowA', 'slowB').link('f6', 'slowB', 'e');
  const r = await runProcess(b.done());
  assert.equal(r.status, 'completed');
  assert.ok(r.trace.some((t) => t.kind === 'end' && /every other token was dropped/.test(t.message || '')));
  assert.equal(r.visited.slowA, 1, 'what had already started still ran');
  assert.equal(r.visited.slowB, undefined, 'what had not started was dropped');
  const bad = build('bad');
  bad.add('s', 'startEvent').add('x', 'errorEndEvent', { error: 'NO_STOCK' }).link('f1', 's', 'x');
  const e = await runProcess(bad.done());
  assert.equal(e.status, 'failed');
  assert.equal(e.trace.at(-1).error, 'NO_STOCK');
});

test('link events jump across the diagram, and an event gateway takes the way that is ready', async () => {
  const b = build('links');
  b.add('s', 'startEvent').add('out', 'linkThrowEvent', { link: 'later' }).add('in', 'linkCatchEvent', { link: 'later' }).add('after', 'task').add('e', 'endEvent')
    .link('f1', 's', 'out').link('f2', 'in', 'after').link('f3', 'after', 'e');
  const r = await runProcess(b.done());
  assert.equal(r.status, 'completed');
  assert.deepEqual(taskOrder(r), ['after']);

  const g = build('race');
  g.add('s', 'startEvent').add('wait', 'eventBasedGateway').add('msg', 'messageCatchEvent', { message: 'reply' }).add('timer', 'timerCatchEvent', { timer: 'PT1H' })
    .add('onReply', 'task').add('onTimeout', 'task').add('e1', 'endEvent').add('e2', 'endEvent')
    .link('f1', 's', 'wait').link('f2', 'wait', 'msg').link('f3', 'wait', 'timer').link('f4', 'msg', 'onReply').link('f5', 'timer', 'onTimeout').link('f6', 'onReply', 'e1').link('f7', 'onTimeout', 'e2');
  assert.deepEqual(taskOrder(await runProcess(g.done(), { messages: { reply: 'yes' } })), ['onReply']);
  assert.deepEqual(taskOrder(await runProcess(g.done())), ['onTimeout'], 'with no message waiting, the timer path is taken');
});

test('a quantum task and an IBM task are steps like any other, and say what they really did', async () => {
  const b = build('hybrid');
  b.add('s', 'startEvent').add('sim', 'quantumTask', { circuit: 'bell.sqc', shots: 1000 }).add('g', 'exclusiveGateway').add('hw', 'ibmTask', { circuit: 'bell.sqc', shots: 100 }).add('e1', 'endEvent').add('e2', 'endEvent')
    .link('f1', 's', 'sim').link('f2', 'sim', 'g').link('run', 'g', 'hw', { condition: 'entangled > 0.9' }).link('skip', 'g', 'e2', { default: true }).link('f5', 'hw', 'e1');
  const calls = [];
  const handlers = {
    quantumTask: async ({ node }) => { calls.push(['quantum', node.config.circuit]); return { variables: { entangled: 0.98, counts: { '00': 500, 11: 500 } }, note: 'Exact simulator on this computer' }; },
    ibmTask: async ({ node }) => { calls.push(['ibm', node.config.circuit]); return { variables: { jobId: 'job-9', hardwareCounts: { '00': 48, 11: 44, '01': 5, 10: 3 } }, note: 'IBM ibm_fake, job job-9' }; },
  };
  const r = await runProcess(b.done(), { handlers });
  assert.equal(r.status, 'completed');
  assert.deepEqual(calls, [['quantum', 'bell.sqc'], ['ibm', 'bell.sqc']]);
  assert.equal(r.variables.jobId, 'job-9');
  assert.match(r.trace.find((t) => t.id === 'hw').message, /IBM ibm_fake/);
  const skipped = await runProcess(b.done(), { handlers: { ...handlers, quantumTask: async () => ({ variables: { entangled: 0.2 } }) } });
  assert.deepEqual(calls.filter((c) => c[0] === 'ibm').length, 1, 'the hardware step must not run when the gateway says no');
  assert.equal(skipped.status, 'completed');
});

test('a step with no handler, and an element that is only drawn, are both said out loud', async () => {
  const b = build('nohandler');
  b.add('s', 'startEvent').add('call', 'serviceTask').add('e', 'endEvent').link('f1', 's', 'call').link('f2', 'call', 'e');
  const r = await runProcess(b.done());
  assert.equal(r.status, 'failed');
  assert.match(r.trace.at(-1).message, /needs a service task handler/);
  const dry = await runProcess(b.done(), { handlers: dryRunHandlers() });
  assert.equal(dry.status, 'completed');
  assert.ok(dry.trace.find((t) => t.id === 'call').simulated);

  const drawn = build('drawn');
  drawn.add('s', 'startEvent').add('t', 'transaction').add('e', 'endEvent').link('f1', 's', 't').link('f2', 't', 'e');
  const stopped = await runProcess(drawn.done());
  assert.equal(stopped.status, 'stopped');
  assert.match(stopped.trace.at(-1).message, /does not run it yet/);
});

test('a process that cannot run is refused before any step is taken', async () => {
  const b = build('broken');
  b.add('a', 'task').add('e', 'endEvent').link('f', 'a', 'e');
  await assert.rejects(() => runProcess(b.done()), (e) => e instanceof ProcessError && /needs a start event/.test(e.message));
});

// ── BPMN 2.0 XML ─────────────────────────────────────────────────────────────────────────────────
const sample = () => {
  const b = build('Order handling');
  b.p.id = 'Process_order';
  b.add('start', 'messageStartEvent', { message: 'order' }).add('check', 'businessRuleTask', { table: 'credit' })
    .add('gate', 'exclusiveGateway').add('pick', 'userTask', { fields: [{ name: 'approved' }] })
    .add('run', 'ibmTask', { circuit: 'portfolio.sqc', shots: 2000 }).add('tell', 'messageThrowEvent', { message: 'confirmation' })
    .add('stop', 'endEvent').add('reject', 'terminateEndEvent')
    .link('f1', 'start', 'check').link('f2', 'check', 'gate')
    .link('big', 'gate', 'pick', { condition: 'amount > 1000', name: 'large order' })
    .link('small', 'gate', 'run', { default: true })
    .link('f5', 'pick', 'run').link('f6', 'run', 'tell').link('f7', 'tell', 'stop').link('f8', 'check', 'reject');
  b.p.nodes.push({ ...makeNode('boundaryTimerEvent', 400, 300), id: 'slow', name: 'slow', attachedTo: 'run', config: { timer: 'PT30M' } });
  b.link('f9', 'slow', 'stop');
  b.p.flows.find((f) => f.id === 'small').filter = { match: 'all', conditions: [{ variable: 'amount', is: '≤', value: 1000 }] };
  return b.done();
};

test('a diagram written as BPMN 2.0 XML comes back the same', () => {
  const before = sample();
  const xml = toBpmnXml(before);
  assert.match(xml, /<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<bpmn:definitions[^>]+xmlns:bpmn="http:\/\/www.omg.org\/spec\/BPMN\/20100524\/MODEL"/);
  assert.match(xml, /<bpmn:process id="Process_order" name="Order handling" isExecutable="true">/);
  assert.match(xml, /<bpmn:startEvent id="start"[\s\S]*?<bpmn:messageEventDefinition \/>/);
  assert.match(xml, /<bpmn:boundaryEvent id="slow" name="slow" attachedToRef="run" cancelActivity="true">/);
  assert.match(xml, /<bpmn:exclusiveGateway id="gate" name="gate" default="small">/);
  assert.match(xml, /<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">\$\{amount &gt; 1000\}<\/bpmn:conditionExpression>/);
  assert.match(xml, /<bpmndi:BPMNDiagram[\s\S]*<dc:Bounds x="\d+" y="\d+" width="\d+" height="\d+" \/>/);
  assert.match(xml, /<bpmndi:BPMNEdge id="f1_di" bpmnElement="f1">[\s\S]*?<di:waypoint/);
  // this project's own step goes out as a service task that any tool can open, and says what it is
  assert.match(xml, /<bpmn:serviceTask id="run"[\s\S]*?<sqv:settings kind="ibm">/);

  const after = fromBpmnXml(xml);
  assert.equal(after.id, before.id);
  assert.equal(after.name, before.name);
  assert.deepEqual(after.nodes.map((n) => n.type).sort(), before.nodes.map((n) => n.type).sort());
  for (const n of before.nodes) {
    const m = after.nodes.find((x) => x.id === n.id);
    assert.ok(m, `${n.id} came back`);
    assert.equal(m.type, n.type, `${n.id} kept its kind`);
    assert.deepEqual([m.x, m.y, m.w, m.h], [n.x, n.y, n.w, n.h], `${n.id} kept where it was drawn`);
    assert.deepEqual(m.config, n.config, `${n.id} kept its settings`);
  }
  assert.equal(after.nodes.find((n) => n.id === 'slow').attachedTo, 'run');
  const big = after.flows.find((f) => f.id === 'big');
  assert.equal(big.condition, 'amount > 1000');
  assert.equal(big.name, 'large order');
  assert.equal(after.flows.find((f) => f.id === 'small').default, true);
  assert.deepEqual(after.flows.find((f) => f.id === 'small').filter, undefined, 'the default way carries no condition');
  // and it still runs the same
  assert.deepEqual(validate(after).filter((p) => p.severity === 'error'), []);
});

test('a file written by another BPMN tool opens here', () => {
  const foreign = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
  <bpmn:process id="Process_1" isExecutable="false">
    <bpmn:startEvent id="StartEvent_1" name="Request arrives"><bpmn:outgoing>Flow_1</bpmn:outgoing></bpmn:startEvent>
    <bpmn:userTask id="Activity_1" name="Review &amp; sign"><bpmn:incoming>Flow_1</bpmn:incoming><bpmn:outgoing>Flow_2</bpmn:outgoing></bpmn:userTask>
    <bpmn:exclusiveGateway id="Gateway_1" name="Signed?" default="Flow_4"><bpmn:incoming>Flow_2</bpmn:incoming></bpmn:exclusiveGateway>
    <bpmn:sequenceFlow id="Flow_1" sourceRef="StartEvent_1" targetRef="Activity_1" />
    <bpmn:sequenceFlow id="Flow_2" sourceRef="Activity_1" targetRef="Gateway_1" />
    <bpmn:sequenceFlow id="Flow_3" name="yes" sourceRef="Gateway_1" targetRef="Event_ok">
      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">\${signed == true}</bpmn:conditionExpression>
    </bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="Flow_4" sourceRef="Gateway_1" targetRef="Event_no" />
    <bpmn:endEvent id="Event_ok" name="Done"><bpmn:incoming>Flow_3</bpmn:incoming></bpmn:endEvent>
    <bpmn:endEvent id="Event_no" name="Dropped"><bpmn:incoming>Flow_4</bpmn:incoming><bpmn:terminateEventDefinition id="Terminate_1" /></bpmn:endEvent>
    <bpmn:textAnnotation id="Note_1"><bpmn:text>Legal keeps the signed copy</bpmn:text></bpmn:textAnnotation>
    <bpmn:association id="Assoc_1" sourceRef="Activity_1" targetRef="Note_1" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1"><bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="Process_1">
    <bpmndi:BPMNShape id="StartEvent_1_di" bpmnElement="StartEvent_1"><dc:Bounds x="152" y="99" width="36" height="36" /></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="Activity_1_di" bpmnElement="Activity_1"><dc:Bounds x="240" y="77" width="100" height="80" /></bpmndi:BPMNShape>
    <bpmndi:BPMNEdge id="Flow_1_di" bpmnElement="Flow_1"><di:waypoint x="188" y="117" /><di:waypoint x="240" y="117" /></bpmndi:BPMNEdge>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`;
  const p = fromBpmnXml(foreign);
  assert.equal(p.id, 'Process_1');
  assert.deepEqual(p.nodes.map((n) => `${n.id}:${n.type}`).sort(), ['Activity_1:userTask', 'Event_no:terminateEndEvent', 'Event_ok:endEvent', 'Gateway_1:exclusiveGateway', 'Note_1:textAnnotation', 'StartEvent_1:startEvent'].sort());
  assert.equal(p.nodes.find((n) => n.id === 'Activity_1').name, 'Review & sign', 'entities must be decoded');
  assert.deepEqual([p.nodes.find((n) => n.id === 'StartEvent_1').x, p.nodes.find((n) => n.id === 'StartEvent_1').y], [152, 99]);
  assert.equal(p.flows.find((f) => f.id === 'Flow_3').condition, 'signed == true');
  assert.equal(p.flows.find((f) => f.id === 'Flow_4').default, true);
  assert.ok(p.flows.some((f) => f.kind === 'association'));
  assert.deepEqual(validate(p).filter((x) => x.severity === 'error'), []);
  return runProcess(p, { answers: { Activity_1: { signed: true } } }).then((r) => {
    assert.equal(r.status, 'completed');
    assert.ok(r.trace.some((t) => t.kind === 'end' && t.id === 'Event_ok'));
  });
});

test('the XML reader refuses a file that tries to bring its own entities', () => {
  assert.throws(() => parseXml('<!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><x>&xxe;</x>'), /entities/);
  assert.throws(() => parseXml('<a><b></a>'), /closes/);
  assert.throws(() => parseXml('<a><b></b>'), /still open/);
  const doc = parseXml('<a x="1"><b>text &amp; more</b><c /><!-- note --></a>');
  assert.equal(doc.children[0].attrs.x, '1');
  assert.equal(doc.children[0].children[0].text, 'text & more');
  assert.equal(doc.children[0].children.length, 2);
});

// ── the handlers that do the real work ───────────────────────────────────────────────────────────
test('the real handlers: rules, expressions, a circuit, a called process, a hardware step', async () => {
  const { createHandlers, fill } = await import('../src/bpmn/handlers.js');
  const { createIbm, memoryStore } = await import('../src/server/ibm.js');
  const bell = JSON.stringify({ circuit: { qubits: 2, clbits: 2, name: 'bell', ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] } });
  const child = JSON.stringify((() => { const c = build('child'); c.p.id = 'Process_child'; c.add('s', 'startEvent').add('t', 'scriptTask', { language: 'expression', code: 'size * 2', into: 'doubled' }).add('e', 'endEvent').link('f1', 's', 't').link('f2', 't', 'e'); return c.done(); })());
  const files = { 'bell.sqc': bell, 'child.bpmn.json': child };
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  const fakeIbm = createIbm({
    settings: { ibm: { apiKey: 'k'.repeat(44), instanceCrn: 'crn:v1:x' } }, env: {}, store: memoryStore(),
    fetch: async (url, init = {}) => {
      if (url.includes('iam.cloud')) return reply(200, { access_token: 't', expires_in: 3600 });
      if (/\/configuration$/.test(url)) return reply(200, { backend_name: 'ibm_fake', basis_gates: ['cz', 'rz', 'sx', 'x'], n_qubits: 4, coupling_map: [[0, 1], [1, 2], [2, 3]] });
      if (url.includes('/backends')) return reply(200, { devices: [{ name: 'ibm_fake', status: { name: 'online' }, is_simulator: false, qubits: 4, queue_length: 0 }] });
      if (/\/results$/.test(url)) return reply(200, { results: [{ data: { c: { samples: ['0x0', '0x0', '0x3'], num_bits: 2 } } }] });
      if (/\/jobs\/[^/]+$/.test(url)) return reply(200, { state: { status: 'Completed' } });
      if (url.endsWith('/jobs') && init.method === 'POST') return reply(200, { id: 'job-p1', state: 'Queued' });
      return reply(404, {});
    },
  });
  const services = {
    readText: (p) => { if (!(p in files)) throw new Error(`no file ${p}`); return files[p]; },
    ibm: async () => fakeIbm,
    runEngine: async (op, payload) => ({ ran: op, got: payload }),
    http: async ({ url }) => ({ columns: ['status'], rows: [[`called ${url}`]] }),
    python: async () => { throw new Error('this test does not use Python'); },
  };
  const handlers = createHandlers(services, { runProcess: (p, o) => runProcess(p, { ...o, handlers: createHandlers(services) }) });

  assert.equal(fill('order {id} for {who.name}', { id: 7, who: { name: 'Ada' } }), 'order 7 for Ada');
  assert.equal(fill('keeps {unknown}', {}), 'keeps {unknown}');

  // a decision table
  const rules = { config: { rules: [{ name: 'big', when: 'amount > 1000', then: { tier: 'gold', fee: 0 } }, { when: 'amount > 100', then: { tier: 'silver', fee: 5 } }], otherwise: { tier: 'bronze', fee: 9 } }, name: 'tier' };
  assert.deepEqual((await handlers.businessRuleTask({ node: rules, variables: { amount: 5000 } })).variables, { tier: 'gold', fee: 0 });
  assert.deepEqual((await handlers.businessRuleTask({ node: rules, variables: { amount: 500 } })).variables, { tier: 'silver', fee: 5 });
  assert.deepEqual((await handlers.businessRuleTask({ node: rules, variables: { amount: 5 } })).variables, { tier: 'bronze', fee: 9 });
  await assert.rejects(() => handlers.businessRuleTask({ node: { config: { rules: [{ when: 'amount > 1', then: {} }] }, name: 'x' }, variables: { amount: 0 } }), /No rule in "x" matched/);

  // an expression script
  assert.deepEqual((await handlers.scriptTask({ node: { config: { language: 'expression', code: 'units * price', into: 'total' }, name: 's' }, variables: { units: 3, price: 4 } })).variables, { total: 12 });

  // a circuit on this computer
  const sim = await handlers.quantumTask({ node: { config: { circuit: 'bell.sqc', shots: 400, seed: 7, into: 'counts' }, name: 'q' }, variables: {} });
  assert.equal(Object.values(sim.variables.counts).reduce((a, b) => a + b, 0), 400);
  assert.ok(['00', '11'].includes(sim.variables.counts_top));
  assert.ok(sim.variables.counts_share > 0.3);
  assert.match(sim.note, /exact|approximate/);

  // the same circuit on IBM, through the recorded transport
  const hw = await handlers.ibmTask({ node: { id: 'hw', config: { circuit: 'bell.sqc', shots: 3, backend: 'ibm_fake' }, name: 'hw' }, variables: {} });
  assert.deepEqual(hw.variables.counts, { '00': 2, 11: 1 });
  assert.equal(hw.variables.jobId, 'job-p1');
  assert.match(hw.note, /Real hardware/);

  // an engine call and an HTTP call
  assert.deepEqual((await handlers.serviceTask({ node: { config: { kind: 'engine', operation: 'shot_budget', payload: { precision: 0.1 }, into: 'budget' }, name: 'e' }, variables: {} })).variables.budget, { ran: 'shot_budget', got: { precision: 0.1 } });
  assert.deepEqual((await handlers.serviceTask({ node: { config: { kind: 'http', url: 'https://example.test/{id}', into: 'answer' }, name: 'h' }, variables: { id: 42 } })).variables.answer, { status: 'called https://example.test/42' });

  // one process calling another
  const called = await handlers.callActivity({ node: { config: { process: 'child.bpmn.json', pass: 'size', returns: 'doubled' }, name: 'c' }, variables: { size: 21 } });
  assert.deepEqual(called.variables, { doubled: 42 });
  assert.match(called.note, /"child" ran \d+ step\(s\)/);

  // a missing circuit, and a circuit with open parameters, are plain messages
  await assert.rejects(() => handlers.quantumTask({ node: { config: { circuit: 'nope.sqc' }, name: 'q' }, variables: {} }), /no file nope.sqc/);
  files['open.sqc'] = JSON.stringify({ circuit: { qubits: 1, clbits: 1, ops: [{ gate: 'rz', qubits: [0], params: ['theta'] }, { gate: 'measure', qubits: [0], clbits: [0] }] } });
  await assert.rejects(() => handlers.quantumTask({ node: { config: { circuit: 'open.sqc' }, name: 'q' }, variables: {} }), /still needs values for theta/);
});

test('a whole business process runs end to end, hardware step included', async () => {
  const { createHandlers } = await import('../src/bpmn/handlers.js');
  const b = build('Trade check');
  b.add('start', 'messageStartEvent', { message: 'trade' })
    .add('tier', 'businessRuleTask', { rules: [{ name: 'large', when: 'amount >= 100000', then: { review: true, desk: 'institutional' } }], otherwise: { review: false, desk: 'retail' } })
    .add('gate', 'exclusiveGateway')
    .add('optimise', 'quantumTask', { circuit: 'bell.sqc', shots: 200, seed: 3, into: 'counts' })
    .add('sign', 'userTask')
    .add('book', 'scriptTask', { language: 'expression', code: 'amount * 1.0', into: 'booked' })
    .add('done', 'endEvent').add('quick', 'endEvent')
    .link('f1', 'start', 'tier').link('f2', 'tier', 'gate')
    .link('big', 'gate', 'optimise', { filter: { match: 'all', conditions: [{ variable: 'review', is: '=', value: true }] } })
    .link('small', 'gate', 'quick', { default: true })
    .link('f5', 'optimise', 'sign').link('f6', 'sign', 'book').link('f7', 'book', 'done');
  const files = { 'bell.sqc': JSON.stringify({ circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] } }) };
  const handlers = createHandlers({ readText: (p) => files[p], python: async () => ({}) });

  const small = await runProcess(b.done(), { variables: { amount: 500 }, messages: { trade: {} }, handlers });
  assert.equal(small.status, 'completed');
  assert.equal(small.variables.desk, 'retail');
  assert.equal(small.visited.optimise, undefined, 'a small trade never reaches the circuit');

  const waiting = await runProcess(b.done(), { variables: { amount: 250000 }, messages: { trade: {} }, handlers });
  assert.equal(waiting.status, 'waiting', 'a large trade waits for a person to sign');
  assert.equal(waiting.waiting[0].id, 'sign');
  assert.equal(waiting.variables.desk, 'institutional');
  assert.equal(Object.values(waiting.variables.counts).reduce((a, c) => a + c, 0), 200);

  const signed = await runProcess(b.done(), { variables: { amount: 250000 }, messages: { trade: {} }, answers: { sign: { signedBy: 'Ada' } }, handlers });
  assert.equal(signed.status, 'completed');
  assert.equal(signed.variables.booked, 250000);
  assert.equal(signed.variables.signedBy, 'Ada');
  assert.deepEqual(taskOrder(signed), ['tier', 'optimise', 'sign', 'book']);
});

test('a Python script task can import the Sansqrit SDK from its source folder', async () => {
  const { createHandlers } = await import('../src/bpmn/handlers.js');
  const { createServices } = await import('../src/flow/services.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-sdk-'));
  const script = (sdkSrc, code) => createHandlers({ python: createServices({ workspace: dir, sdkSrc }).python })
    .scriptTask({ node: { name: 's', config: { language: 'python', code } }, variables: {}, signal: undefined });
  try {
    // A stand-in package, so this part runs on a computer without the SDK.
    fs.mkdirSync(path.join(dir, 'sansqrit'));
    fs.writeFileSync(path.join(dir, 'sansqrit', '__init__.py'), 'MARK = "stand-in"\n');
    const out = await script(dir, 'import os, site, sys, sansqrit\nuser = site.getusersitepackages()\nresult = {"mark": sansqrit.MARK, "src": os.environ["SANSQRIT_SDK_SRC"], "userPackages": sys.prefix != sys.base_prefix or not os.path.isdir(user) or user in sys.path}');
    assert.deepEqual(out.variables, { mark: 'stand-in', src: dir, userPackages: true });
    assert.ok(!fs.existsSync(path.join(dir, 'sansqrit', '__pycache__')), 'importing must not write into the SDK folder');
    await assert.rejects(() => script(path.join(dir, 'gone'), 'result = {}'), /SDK source folder not found/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a Python script task runs the real Sansqrit SDK', async () => {
  const { createHandlers } = await import('../src/bpmn/handlers.js');
  const { createServices } = await import('../src/flow/services.js');
  const { resolveKernelConfig } = await import('../src/server/pybridge.js');
  if (!resolveKernelConfig({}).sdkSrc) { console.log('     NOT VERIFIED: no Sansqrit SDK source folder on this computer'); return; }
  const out = await createHandlers({ python: createServices().python }).scriptTask({ node: { name: 's', config: { language: 'python', code: 'from sansqrit import Circuit\nc = Circuit(2)\nc.H(0)\nc.CNOT(0, 1)\nresult = {"counts": c.run(shots=200, seed=7)}' } }, variables: {}, signal: undefined });
  assert.equal(Object.values(out.variables.counts).reduce((a, b) => a + b, 0), 200);
  assert.ok(Object.keys(out.variables.counts).every((k) => k === '00' || k === '11'));
});

test('pools and embedded lanes export BPMN laneSet and compile to runnable Flowable-style Rust', async () => {
  const { toBpmnXml } = await import('../src/bpmn/xml.js');
  const { generateRustWorkflow } = await import('../src/bpmn/rust_codegen.js');
  const { spawnSync } = await import('node:child_process');
  const proc = {
    version: 1, kind: 'bpmn', id: 'Process_rust_e2e', name: 'Rust E2E Flow',
    variables: { amount: 1500 },
    nodes: [
      { id: 'pool1', type: 'participant', name: 'Ops Pool', x: 40, y: 40, w: 600, h: 220, config: {} },
      { id: 'lane1', type: 'lane', parentId: 'pool1', name: 'Quant Lane', x: 72, y: 40, w: 568, h: 110, config: {} },
      { id: 's', type: 'startEvent', name: 'Start', x: 90, y: 75, w: 36, h: 36, config: {} },
      { id: 'r', type: 'businessRuleTask', name: 'Tier', x: 160, y: 55, w: 120, h: 80, config: { rules: [{ name: 'big', when: 'amount >= 1000', then: { approved: true } }], otherwise: { approved: false } } },
      { id: 'g', type: 'exclusiveGateway', name: 'OK?', x: 310, y: 70, w: 50, h: 50, config: {} },
      { id: 'svc', type: 'serviceTask', name: 'Budget', x: 390, y: 55, w: 120, h: 80, config: { kind: 'engine', operation: 'shot_budget', payload: { precision: 0.1 }, into: 'budget' } },
      { id: 'e', type: 'endEvent', name: 'Done', x: 550, y: 75, w: 36, h: 36, config: {} },
    ],
    flows: [
      { id: 'f1', kind: 'sequenceFlow', from: 's', to: 'r' },
      { id: 'f2', kind: 'sequenceFlow', from: 'r', to: 'g' },
      { id: 'f3', kind: 'sequenceFlow', from: 'g', to: 'svc', condition: 'approved == true' },
      { id: 'f4', kind: 'sequenceFlow', from: 'g', to: 'e', default: true },
      { id: 'f5', kind: 'sequenceFlow', from: 'svc', to: 'e' },
    ],
  };
  const xml = toBpmnXml(proc);
  assert.ok(xml.includes('<bpmn:laneSet') && xml.includes('<bpmn:lane') && xml.includes('<bpmn:flowNodeRef>svc</bpmn:flowNodeRef>'));
  const { rust, cargoToml } = generateRustWorkflow(proc);
  assert.ok(rust.includes('call_sqv_engine') && cargoToml.includes('[package]'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-bpmn-rust-'));
  try {
    const rs = path.join(tmp, 'workflow.rs');
    const exe = path.join(tmp, process.platform === 'win32' ? 'workflow.exe' : 'workflow');
    fs.writeFileSync(rs, rust);
    const comp = spawnSync('rustc', ['--edition', '2021', rs, '-o', exe], { encoding: 'utf8' });
    assert.equal(comp.status, 0, comp.stderr);
    const engineBin = process.env.SQV_ENGINE || path.resolve('rust/bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
    const run = spawnSync(exe, [], { encoding: 'utf8', env: { ...process.env, SQV_ENGINE: engineBin } });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes('"steps": 5') && run.stdout.includes('Rule matched: big') && run.stdout.includes('sqv-engine shot_budget:'), run.stdout);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('all real-time BPMN workflow examples validate, export XML laneSet, execute end-to-end, and compile to Rust', async () => {
  const { REALTIME_EXAMPLES } = await import('../public/app/process/examples.js');
  const { toBpmnXml } = await import('../src/bpmn/xml.js');
  const { generateRustWorkflow } = await import('../src/bpmn/rust_codegen.js');
  const { createHandlers } = await import('../src/bpmn/handlers.js');
  const { createServices } = await import('../src/flow/services.js');
  const { spawnSync } = await import('node:child_process');

  const svc = createServices();
  const handlers = createHandlers({ python: svc.python, runEngine: svc.runEngine, ibm: async () => null, readText: () => '' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-rt-rust-'));
  try {
    for (const ex of REALTIME_EXAMPLES) {
      const proc = ex.make();
      const probs = validate(proc);
      assert.equal(probs.filter((p) => p.level === 'error').length, 0, `${ex.id} validation errors: ${JSON.stringify(probs)}`);

      const xml = toBpmnXml(proc);
      assert.ok(xml.includes('<bpmn:laneSet') && xml.includes('<bpmn:lane') && xml.includes('<bpmn:flowNodeRef>'), `${ex.id} missing laneSet`);

      const run = await runProcess(proc, {
        handlers,
        answers: ex.id === 'rt_chemistry' ? { review: { approved: true } } : {},
      });
      assert.equal(run.status, 'completed', `${ex.id} ended with ${run.status}: ${JSON.stringify(run.trace.slice(-3))}`);

      const { rust } = generateRustWorkflow(proc);
      const rs = path.join(tmp, `${ex.id}.rs`);
      const exe = path.join(tmp, process.platform === 'win32' ? `${ex.id}.exe` : ex.id);
      fs.writeFileSync(rs, rust);
      const comp = spawnSync('rustc', ['--edition', '2021', rs, '-o', exe], { encoding: 'utf8' });
      assert.equal(comp.status, 0, `${ex.id} rustc failed: ${comp.stderr}`);
      const engineBin = process.env.SQV_ENGINE || path.resolve('rust/bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
      const exec = spawnSync(exe, [], { encoding: 'utf8', env: { ...process.env, SQV_ENGINE: engineBin } });
      assert.equal(exec.status, 0, `${ex.id} rust binary failed: ${exec.stderr}`);
      assert.ok(exec.stdout.includes('"steps":'), `${ex.id} unexpected stdout: ${exec.stdout}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

let failed = 0;
for (const t of tests) {
  try { await t.fn(); console.log(`ok   ${t.name}`); }
  catch (e) { failed++; console.log(`FAIL ${t.name}\n       ${String(e.message).split('\n').slice(0, 4).join(' / ')}`); }
}
console.log(failed ? `${tests.length - failed} passed, ${failed} failed` : `all ${tests.length} BPMN checks passed`);
process.exitCode = failed ? 1 : 0;
