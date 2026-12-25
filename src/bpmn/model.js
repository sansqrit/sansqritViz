/**
 * src/bpmn/model.js — the BPMN 2.0 elements this project draws and runs.
 *
 * The set follows the OMG BPMN 2.0 specification's own names, so a diagram drawn here and one drawn
 * in bpmn.io mean the same thing and the XML in src/bpmn/xml.js round-trips. Every element says how
 * it is drawn (shape and marker), how it behaves when a token reaches it, and what may be attached
 * to it. Nothing here runs anything: src/bpmn/engine.js does that.
 *
 * What is honest about this: the engine below implements token semantics for the elements marked
 * `runs: true`. Those marked `runs: 'draw'` can be drawn, saved and exported, and the engine stops
 * with a plain message if a token reaches one, rather than quietly pretending it ran.
 */

/** The groups the palette shows, in the order bpmn.io shows them. */
export const GROUPS = ['Events', 'Activities', 'Gateways', 'Data', 'Containers', 'Artifacts'];

const el = (type, name, group, o = {}) => ({ type, name, group, shape: o.shape || 'task', runs: o.runs ?? true, ...o });

/**
 * Every element, keyed by its BPMN type name (the XML element name, minus the namespace).
 * shape:   how it is drawn — event | task | gateway | data | pool | lane | group | annotation
 * marker:  the small symbol inside the shape
 * runs:    true (the engine carries a token through it) or 'draw' (drawn and saved only)
 */
export const ELEMENTS = Object.fromEntries([
  // ── Events ─────────────────────────────────────────────────────────────────────────────────────
  el('startEvent', 'Start', 'Events', { shape: 'event', ring: 'thin', about: 'Where the process begins. One token is created here when the process starts.' }),
  el('messageStartEvent', 'Message start', 'Events', { shape: 'event', ring: 'thin', marker: 'message', definition: 'messageEventDefinition', about: 'Begins when a named message arrives. In a run you supply the message.' }),
  el('timerStartEvent', 'Timer start', 'Events', { shape: 'event', ring: 'thin', marker: 'timer', definition: 'timerEventDefinition', about: 'Begins on a date or a repeat. A run here starts at once and records the schedule it would have followed.' }),
  el('conditionalStartEvent', 'Conditional start', 'Events', { shape: 'event', ring: 'thin', marker: 'condition', definition: 'conditionalEventDefinition', about: 'Begins when a condition over the process variables becomes true.' }),
  el('signalStartEvent', 'Signal start', 'Events', { shape: 'event', ring: 'thin', marker: 'signal', definition: 'signalEventDefinition', about: 'Begins when a signal is broadcast.' }),
  el('intermediateThrowEvent', 'Intermediate throw', 'Events', { shape: 'event', ring: 'double', about: 'Marks a point in the flow. The token passes straight through.' }),
  el('messageThrowEvent', 'Send message', 'Events', { shape: 'event', ring: 'double', marker: 'message', filled: true, definition: 'messageEventDefinition', about: 'Sends a named message. The run records it; this project does not deliver mail.' }),
  el('signalThrowEvent', 'Throw signal', 'Events', { shape: 'event', ring: 'double', marker: 'signal', filled: true, definition: 'signalEventDefinition', about: 'Broadcasts a signal that signal catch events in the same process receive.' }),
  el('escalationThrowEvent', 'Throw escalation', 'Events', { shape: 'event', ring: 'double', marker: 'escalation', filled: true, definition: 'escalationEventDefinition', about: 'Raises an escalation that a boundary escalation event can catch.' }),
  el('linkThrowEvent', 'Link out', 'Events', { shape: 'event', ring: 'double', marker: 'link', filled: true, definition: 'linkEventDefinition', about: 'Jumps to the link catch event with the same name, instead of drawing a long line.' }),
  el('linkCatchEvent', 'Link in', 'Events', { shape: 'event', ring: 'double', marker: 'link', definition: 'linkEventDefinition', about: 'Where a link out arrives.' }),
  el('messageCatchEvent', 'Receive message', 'Events', { shape: 'event', ring: 'double', marker: 'message', definition: 'messageEventDefinition', about: 'Waits for a named message. In a run the messages you supply are delivered at once.' }),
  el('timerCatchEvent', 'Timer', 'Events', { shape: 'event', ring: 'double', marker: 'timer', definition: 'timerEventDefinition', about: 'Waits for a date or a duration. A run does not sleep: it records the wait and carries on.' }),
  el('conditionalCatchEvent', 'Wait for a condition', 'Events', { shape: 'event', ring: 'double', marker: 'condition', definition: 'conditionalEventDefinition', about: 'Waits until a condition over the variables is true.' }),
  el('signalCatchEvent', 'Catch signal', 'Events', { shape: 'event', ring: 'double', marker: 'signal', definition: 'signalEventDefinition', about: 'Waits for a signal thrown anywhere in the process.' }),
  el('endEvent', 'End', 'Events', { shape: 'event', ring: 'thick', about: 'The token stops here. The process ends when no token is left.' }),
  el('messageEndEvent', 'End with a message', 'Events', { shape: 'event', ring: 'thick', marker: 'message', filled: true, definition: 'messageEventDefinition' }),
  el('errorEndEvent', 'End with an error', 'Events', { shape: 'event', ring: 'thick', marker: 'error', filled: true, definition: 'errorEventDefinition', about: 'Ends with a named error, which a boundary error event on the calling activity can catch.' }),
  el('escalationEndEvent', 'End with an escalation', 'Events', { shape: 'event', ring: 'thick', marker: 'escalation', filled: true, definition: 'escalationEventDefinition' }),
  el('signalEndEvent', 'End with a signal', 'Events', { shape: 'event', ring: 'thick', marker: 'signal', filled: true, definition: 'signalEventDefinition' }),
  el('terminateEndEvent', 'Terminate', 'Events', { shape: 'event', ring: 'thick', marker: 'terminate', filled: true, definition: 'terminateEventDefinition', about: 'Ends the whole process at once: every other token is dropped.' }),
  el('cancelEndEvent', 'Cancel', 'Events', { shape: 'event', ring: 'thick', marker: 'cancel', filled: true, definition: 'cancelEventDefinition', runs: 'draw', about: 'Cancels a transaction. Only meaningful inside one.' }),
  el('compensateEndEvent', 'End with compensation', 'Events', { shape: 'event', ring: 'thick', marker: 'compensate', filled: true, definition: 'compensateEventDefinition', runs: 'draw' }),

  // ── Boundary events (attached to an activity) ──────────────────────────────────────────────────
  el('boundaryErrorEvent', 'Boundary: error', 'Events', { shape: 'event', ring: 'double', marker: 'error', boundary: true, definition: 'errorEventDefinition', about: 'Catches an error raised by the activity it sits on, and sends the token down its own path.' }),
  el('boundaryTimerEvent', 'Boundary: timer', 'Events', { shape: 'event', ring: 'double', marker: 'timer', boundary: true, definition: 'timerEventDefinition', about: 'Fires if the activity takes longer than its duration. In a run, a timeout you set in the activity makes it fire.' }),
  el('boundaryMessageEvent', 'Boundary: message', 'Events', { shape: 'event', ring: 'double', marker: 'message', boundary: true, definition: 'messageEventDefinition' }),
  el('boundarySignalEvent', 'Boundary: signal', 'Events', { shape: 'event', ring: 'double', marker: 'signal', boundary: true, definition: 'signalEventDefinition' }),
  el('boundaryEscalationEvent', 'Boundary: escalation', 'Events', { shape: 'event', ring: 'double', marker: 'escalation', boundary: true, definition: 'escalationEventDefinition' }),
  el('boundaryConditionalEvent', 'Boundary: condition', 'Events', { shape: 'event', ring: 'double', marker: 'condition', boundary: true, definition: 'conditionalEventDefinition' }),
  el('boundaryCompensationEvent', 'Boundary: compensation', 'Events', { shape: 'event', ring: 'double', marker: 'compensate', boundary: true, definition: 'compensateEventDefinition', runs: 'draw' }),

  // ── Activities ─────────────────────────────────────────────────────────────────────────────────
  el('task', 'Task', 'Activities', { about: 'A step with no particular kind. In a run it simply passes the token on and is recorded.' }),
  el('userTask', 'User task', 'Activities', { marker: 'user', about: 'A person does this. A run either pauses for an answer or takes the answer you supplied.' }),
  el('serviceTask', 'Service task', 'Activities', { marker: 'service', about: 'Calls something: an HTTP endpoint, or one of this project\u2019s own operations.' }),
  el('scriptTask', 'Script task', 'Activities', { marker: 'script', about: 'Runs your own code: Sansqrit Python with the process variables in hand, or a short expression.' }),
  el('businessRuleTask', 'Business rule task', 'Activities', { marker: 'rule', about: 'Decides from a table of rules: the first row whose conditions match sets the outputs.' }),
  el('sendTask', 'Send task', 'Activities', { marker: 'send', about: 'Sends a message. The run records what would be sent; this project does not deliver it.' }),
  el('receiveTask', 'Receive task', 'Activities', { marker: 'receive', about: 'Waits for a message. In a run the messages you supplied are delivered at once.' }),
  el('manualTask', 'Manual task', 'Activities', { marker: 'manual', about: 'Work done away from any system. The run records it and carries on.' }),
  el('quantumTask', 'Quantum task', 'Activities', { marker: 'quantum', about: 'Runs a circuit from your workspace on a simulator on this computer, and puts the counts into the variables.', extension: true }),
  el('ibmTask', 'IBM hardware task', 'Activities', { marker: 'cloud', about: 'Compiles a circuit for one of your own IBM machines and runs it there. Needs credentials in Settings; IBM charges your account.', extension: true }),
  el('callActivity', 'Call another process', 'Activities', { marker: 'call', about: 'Runs another process file and brings its variables back.' }),
  el('subProcess', 'Sub-process', 'Activities', { marker: 'sub', about: 'A process inside this one, drawn on its own canvas.' }),
  el('transaction', 'Transaction', 'Activities', { marker: 'sub', runs: 'draw', about: 'A sub-process that is undone as a whole if it is cancelled.' }),
  el('eventSubProcess', 'Event sub-process', 'Activities', { marker: 'sub', runs: 'draw', about: 'A sub-process started by an event rather than by a sequence flow.' }),

  // ── Gateways ───────────────────────────────────────────────────────────────────────────────────
  el('exclusiveGateway', 'Exclusive (either/or)', 'Gateways', { shape: 'gateway', marker: 'x', about: 'Takes the first outgoing path whose condition holds, and no other. A default path catches the rest.' }),
  el('parallelGateway', 'Parallel (all)', 'Gateways', { shape: 'gateway', marker: 'plus', about: 'Splits the token down every path, and when merging waits for all of them.' }),
  el('inclusiveGateway', 'Inclusive (any that match)', 'Gateways', { shape: 'gateway', marker: 'circle', about: 'Takes every path whose condition holds, and when merging waits for the ones that were taken.' }),
  el('eventBasedGateway', 'Event-based', 'Gateways', { shape: 'gateway', marker: 'event', about: 'Waits, and the first event that happens wins its path.' }),
  el('complexGateway', 'Complex', 'Gateways', { shape: 'gateway', marker: 'star', runs: 'draw', about: 'A merge rule too unusual for the other gateways. Drawn, not run.' }),

  // ── Data ───────────────────────────────────────────────────────────────────────────────────────
  el('dataObjectReference', 'Data object', 'Data', { shape: 'data', runs: 'draw', about: 'A document or record the process reads or writes. Drawn, and exported with the diagram.' }),
  el('dataStoreReference', 'Data store', 'Data', { shape: 'data', marker: 'store', runs: 'draw', about: 'A database or file the process reads or writes.' }),
  el('dataInput', 'Data input', 'Data', { shape: 'data', marker: 'in', runs: 'draw' }),
  el('dataOutput', 'Data output', 'Data', { shape: 'data', marker: 'out', runs: 'draw' }),

  // ── Containers and artifacts ───────────────────────────────────────────────────────────────────
  el('participant', 'Pool', 'Containers', { shape: 'pool', runs: 'draw', about: 'One party in the process. Everything inside it is theirs.' }),
  el('lane', 'Lane', 'Containers', { shape: 'lane', runs: 'draw', about: 'A row inside a pool: a role or a team.' }),
  el('group', 'Group', 'Artifacts', { shape: 'group', runs: 'draw', about: 'A box drawn round part of the diagram. It changes nothing.' }),
  el('textAnnotation', 'Note', 'Artifacts', { shape: 'annotation', runs: 'draw', about: 'A note attached to anything.' }),
].map((e) => [e.type, e]));

/** The ways two elements may be joined. */
export const CONNECTIONS = {
  sequenceFlow: { name: 'Sequence flow', line: 'solid', arrow: 'filled', about: 'The order of the work. A condition on it decides whether the token takes this way.' },
  messageFlow: { name: 'Message flow', line: 'dashed', arrow: 'open', about: 'A message from one pool to another. It never carries a token inside one pool.' },
  association: { name: 'Association', line: 'dotted', arrow: 'none', about: 'Ties a note or an artifact to something.' },
  dataAssociation: { name: 'Data association', line: 'dotted', arrow: 'open', about: 'Says that a step reads or writes a data object.' },
};

export const TASK_TYPES = Object.values(ELEMENTS).filter((e) => e.shape === 'task').map((e) => e.type);
export const EVENT_TYPES = Object.values(ELEMENTS).filter((e) => e.shape === 'event').map((e) => e.type);
export const GATEWAY_TYPES = Object.values(ELEMENTS).filter((e) => e.shape === 'gateway').map((e) => e.type);
export const START_TYPES = EVENT_TYPES.filter((t) => /StartEvent$/.test(t) || t === 'startEvent');
export const END_TYPES = EVENT_TYPES.filter((t) => /EndEvent$/.test(t) || t === 'endEvent');
export const BOUNDARY_TYPES = EVENT_TYPES.filter((t) => ELEMENTS[t].boundary);
export const isActivity = (t) => ELEMENTS[t] && ELEMENTS[t].shape === 'task';
export const isGateway = (t) => ELEMENTS[t] && ELEMENTS[t].shape === 'gateway';
export const isEvent = (t) => ELEMENTS[t] && ELEMENTS[t].shape === 'event';

/** A new, empty process. */
export function emptyProcess(name = 'New process') {
  return {
    version: 1, kind: 'bpmn', name, id: `Process_${Date.now().toString(36)}`,
    variables: {}, nodes: [], flows: [], messages: [], errors: [],
  };
}

/** A node as the editor holds it. */
export function makeNode(type, x = 120, y = 120, extra = {}) {
  const def = ELEMENTS[type];
  if (!def) throw new Error(`There is no BPMN element called "${type}"`);
  const size = def.shape === 'event' ? { w: 36, h: 36 } : def.shape === 'gateway' ? { w: 50, h: 50 } : def.shape === 'data' ? { w: 36, h: 50 } : def.shape === 'pool' ? { w: 600, h: 200 } : def.shape === 'group' ? { w: 240, h: 160 } : { w: 120, h: 80 };
  return { id: `${type}_${Math.random().toString(36).slice(2, 8)}`, type, name: def.name, x, y, ...size, config: {}, ...extra };
}

/**
 * Is this process one the engine can run? Returns the problems, each with the id it is about.
 * Drawing problems and running problems are kept apart: `severity` is 'error' or 'warning'.
 */
export function validate(process) {
  const problems = [];
  const say = (severity, id, message) => problems.push({ severity, id, message });
  const nodes = new Map((process.nodes || []).map((n) => [n.id, n]));
  const flows = (process.flows || []).filter((f) => (f.kind || 'sequenceFlow') === 'sequenceFlow');
  const out = new Map(), inc = new Map();
  for (const f of flows) {
    if (!nodes.has(f.from)) say('error', f.id, 'This connection starts at a step that is not here.');
    if (!nodes.has(f.to)) say('error', f.id, 'This connection ends at a step that is not here.');
    (out.get(f.from) || out.set(f.from, []).get(f.from)).push(f);
    (inc.get(f.to) || inc.set(f.to, []).get(f.to)).push(f);
  }
  for (const n of nodes.values()) {
    const def = ELEMENTS[n.type];
    if (!def) { say('error', n.id, `"${n.type}" is not a BPMN element this project knows.`); continue; }
    const o = out.get(n.id) || [], i = inc.get(n.id) || [];
    if (START_TYPES.includes(n.type)) { if (i.length) say('error', n.id, 'A start event cannot have anything flowing into it.'); if (!o.length) say('error', n.id, 'This start event leads nowhere.'); }
    else if (END_TYPES.includes(n.type)) { if (o.length) say('error', n.id, 'An end event cannot lead anywhere.'); if (!i.length) say('warning', n.id, 'Nothing reaches this end event.'); }
    else if (def.boundary) { if (!n.attachedTo || !nodes.has(n.attachedTo)) say('error', n.id, 'A boundary event must sit on an activity.'); if (!o.length) say('error', n.id, 'A boundary event must lead somewhere.'); }
    else if (def.shape === 'task' || def.shape === 'gateway') {
      if (!i.length) say('warning', n.id, 'Nothing reaches this step, so it never runs.');
      if (!o.length) say('warning', n.id, 'This step leads nowhere, so the token stops here.');
    }
    if (n.type === 'exclusiveGateway' && o.length > 1) {
      const conditioned = o.filter((f) => (f.condition && String(f.condition).trim()) || (f.filter && f.filter.conditions?.length));
      if (conditioned.length < o.length - 1) say('warning', n.id, 'An either/or gateway needs a condition on all but one way out; the one without is the default.');
    }
    if (def.runs === 'draw') say('warning', n.id, `"${def.name}" can be drawn and exported, but a run stops when a token reaches it.`);
    if (n.type === 'scriptTask' && !(n.config && (n.config.code || '').trim())) say('warning', n.id, 'This script task has no code yet.');
    if (n.type === 'ibmTask' && !(n.config && n.config.circuit)) say('warning', n.id, 'Choose the circuit this hardware task should run.');
  }
  const starts = [...nodes.values()].filter((n) => START_TYPES.includes(n.type));
  if (!starts.length) say('error', process.id, 'A process needs a start event.');
  if (![...nodes.values()].some((n) => END_TYPES.includes(n.type))) say('warning', process.id, 'A process should have an end event.');
  // every step should be reachable from a start
  const seen = new Set(starts.map((s) => s.id));
  for (let changed = true; changed;) {
    changed = false;
    for (const f of flows) if (seen.has(f.from) && !seen.has(f.to)) { seen.add(f.to); changed = true; }
    for (const n of nodes.values()) if (n.attachedTo && seen.has(n.attachedTo) && !seen.has(n.id)) { seen.add(n.id); changed = true; }
  }
  for (const n of nodes.values()) if (!seen.has(n.id) && ELEMENTS[n.type] && ['task', 'gateway', 'event'].includes(ELEMENTS[n.type].shape)) say('warning', n.id, 'Nothing can reach this step from a start event.');

  // A condition that names a variable nothing in the process carries is a mapping that will never
  // match. Say which name, rather than letting the run quietly take the other way out.
  const known = new Set(Object.keys(process.variables || {}));
  for (const n of nodes.values()) {
    const c = n.config || {};
    for (const key of ['into']) if (c[key]) known.add(String(c[key]));
    for (const rule of c.rules || []) for (const k of Object.keys(rule.then || {})) known.add(k);
    for (const k of Object.keys(c.otherwise || {})) known.add(k);
    for (const f of c.fields || []) if (f && f.name) known.add(f.name);
    if (n.type === 'quantumTask' || n.type === 'ibmTask') { const base = c.into || (n.type === 'ibmTask' ? 'hardware' : 'counts'); known.add(base); known.add(`${base}_share`); known.add(`${base}_top`); }
    if (n.type === 'scriptTask' && (c.language || 'python') === 'python') known.add('*');   // python can set anything
    if (n.type === 'callActivity' || n.type === 'serviceTask' || n.type === 'receiveTask' || /message|signal/i.test(n.type)) known.add('*');
  }
  if (!known.has('*')) {
    for (const f of flows) {
      for (const name of namesIn(f)) {
        if (!known.has(name)) say('warning', f.id, `This connection asks about "${name}", which nothing in the process sets. It will never be taken.`);
      }
    }
  }
  return problems;
}

/** The variable names a connection's condition or filter asks about. */
function namesIn(flow) {
  const found = new Set();
  for (const c of (flow.filter && flow.filter.conditions) || []) if (c && c.variable) found.add(String(c.variable).split('.')[0]);
  const text = typeof flow.condition === 'string' ? flow.condition : '';
  if (text) {
    const words = text.match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
    const reserved = new Set(['and', 'or', 'not', 'in', 'true', 'false', 'null', 'none', ...Object.keys(FUNCTIONS_IN_CONDITIONS)]);
    let prev = '';
    for (const w of words) {
      const at = text.indexOf(w, text.indexOf(prev) + prev.length);
      const after = text.slice(at + w.length).trimStart();
      prev = w;
      if (reserved.has(w) || after.startsWith('(')) continue;      // a function call, not a variable
      found.add(w);
    }
  }
  return found;
}

/** Kept here so the model can check a condition's names without pulling in the parser. */
const FUNCTIONS_IN_CONDITIONS = {
  len: 1, lower: 1, upper: 1, trim: 1, abs: 1, round: 1, floor: 1, ceil: 1, sqrt: 1, min: 1, max: 1, sum: 1,
  number: 1, text: 1, bool: 1, contains: 1, startsWith: 1, endsWith: 1, isEmpty: 1, defined: 1,
};
