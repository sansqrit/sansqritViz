/**
 * src/bpmn/xml.js — BPMN 2.0 XML in and out, so a diagram drawn here opens in bpmn.io and back.
 *
 * The XML follows the OMG BPMN 2.0 interchange format: a <definitions> holding a <process> with the
 * flow elements, and a <bpmndi:BPMNDiagram> holding the shapes and the lines, which is what any
 * other modeller needs to lay the diagram out the way you drew it.
 *
 * Two kinds of element are this project's own — the quantum task and the IBM hardware task. They go
 * out as a serviceTask (so every other tool can still open the file) carrying a sansqrit extension
 * element that says what they really are. Read back here, they become themselves again.
 *
 * There is no XML library in this project, so there is a small parser at the bottom. It reads the
 * subset BPMN uses: elements, attributes, text, CDATA and comments. It never executes anything.
 */
import { ELEMENTS, emptyProcess } from './model.js';

export const NS = {
  bpmn: 'http://www.omg.org/spec/BPMN/20100524/MODEL',
  bpmndi: 'http://www.omg.org/spec/BPMN/20100524/DI',
  dc: 'http://www.omg.org/spec/DD/20100524/DC',
  di: 'http://www.omg.org/spec/DD/20100524/DI',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
  sqv: 'https://sansqrit.local/schema/bpmn',
};

/** The BPMN element name and event definition each of our types is written as. */
const AS_BPMN = {
  quantumTask: { tag: 'serviceTask', kind: 'quantum' },
  ibmTask: { tag: 'serviceTask', kind: 'ibm' },
  eventSubProcess: { tag: 'subProcess', attrs: { triggeredByEvent: 'true' } },
};
const DEFINITION_OF = Object.fromEntries(Object.values(ELEMENTS).filter((e) => e.definition).map((e) => [e.type, e.definition]));

/** base tag for a type: messageStartEvent → startEvent, boundaryTimerEvent → boundaryEvent … */
function baseTag(type) {
  if (AS_BPMN[type]) return AS_BPMN[type].tag;
  if (ELEMENTS[type]?.boundary) return 'boundaryEvent';
  if (/StartEvent$/.test(type)) return 'startEvent';
  if (/EndEvent$/.test(type)) return 'endEvent';
  if (/ThrowEvent$/.test(type)) return 'intermediateThrowEvent';
  if (/CatchEvent$/.test(type)) return 'intermediateCatchEvent';
  return type;
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => ` ${k}="${esc(v)}"`).join('');

/** Write the process as BPMN 2.0 XML, diagram included. */
export function toBpmnXml(process) {
  const nodes = process.nodes || [], flows = process.flows || [];
  const seqs = flows.filter((f) => (f.kind || 'sequenceFlow') === 'sequenceFlow');
  const others = flows.filter((f) => (f.kind || 'sequenceFlow') !== 'sequenceFlow');
  const inc = (id) => seqs.filter((f) => f.to === id).map((f) => `      <bpmn:incoming>${esc(f.id)}</bpmn:incoming>`);
  const out = (id) => seqs.filter((f) => f.from === id).map((f) => `      <bpmn:outgoing>${esc(f.id)}</bpmn:outgoing>`);
  const lines = [];

  const lanes = nodes.filter((n) => ELEMENTS[n.type]?.shape === 'lane');
  const laneRefs = (l) => nodes.filter((n) => {
    const sh = ELEMENTS[n.type]?.shape;
    if (!sh || sh === 'pool' || sh === 'lane' || sh === 'group') return false;
    const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
    return cx >= l.x && cx <= l.x + l.w && cy >= l.y && cy <= l.y + l.h;
  });
  const laneSetXml = lanes.length
    ? [`    <bpmn:laneSet id="LaneSet_${esc(process.id)}">`,
      ...lanes.flatMap((l) => [
        `      <bpmn:lane${attrs({ id: l.id, name: l.name })}>`,
        ...laneRefs(l).map((n) => `        <bpmn:flowNodeRef>${esc(n.id)}</bpmn:flowNodeRef>`),
        '      </bpmn:lane>',
      ]),
      '    </bpmn:laneSet>']
    : [];

  for (const n of nodes) {
    const def = ELEMENTS[n.type];
    if (!def || def.shape === 'pool' || def.shape === 'lane') continue;
    const tag = baseTag(n.type), kids = [];
    const extra = { ...(AS_BPMN[n.type]?.attrs || {}) };
    if (def.boundary) { extra.attachedToRef = n.attachedTo; extra.cancelActivity = n.config?.interrupting === false ? 'false' : 'true'; }
    if (n.type === 'exclusiveGateway' || n.type === 'inclusiveGateway') { const d = seqs.find((f) => f.from === n.id && f.default); if (d) extra.default = d.id; }
    const own = { ...(n.config || {}) };
    if (AS_BPMN[n.type]?.kind) own.sansqritKind = AS_BPMN[n.type].kind;
    if (Object.keys(own).length) {
      kids.push('      <bpmn:extensionElements>');
      kids.push(`        <sqv:settings${AS_BPMN[n.type]?.kind ? ` kind="${AS_BPMN[n.type].kind}"` : ''}>`);
      for (const [k, v] of Object.entries(n.config || {})) kids.push(`          <sqv:setting name="${esc(k)}">${typeof v === 'string' ? `<![CDATA[${String(v).replace(/]]>/g, ']]]]><![CDATA[>')}]]>` : esc(JSON.stringify(v))}</sqv:setting>`);
      kids.push('        </sqv:settings>', '      </bpmn:extensionElements>');
    }
    kids.push(...inc(n.id), ...out(n.id));
    if (DEFINITION_OF[n.type]) kids.push(`      <bpmn:${DEFINITION_OF[n.type]}${attrs(n.type.includes('timer') ? {} : {})} />`);
    lines.push(`    <bpmn:${tag}${attrs({ id: n.id, name: n.name, ...extra })}>`, ...kids, `    </bpmn:${tag}>`);
  }
  for (const f of seqs) {
    const cond = f.default ? '' : conditionText(f);
    lines.push(`    <bpmn:sequenceFlow${attrs({ id: f.id, name: f.name, sourceRef: f.from, targetRef: f.to })}${cond ? '>' : ' />'}`);
    if (cond) {
      lines.push(`      <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">${esc(cond)}</bpmn:conditionExpression>`);
      if (f.filter) lines.push(`      <bpmn:extensionElements><sqv:filter>${esc(JSON.stringify(f.filter))}</sqv:filter></bpmn:extensionElements>`);
      lines.push('    </bpmn:sequenceFlow>');
    }
  }

  const shapes = nodes.map((n) => `      <bpmndi:BPMNShape id="${esc(n.id)}_di" bpmnElement="${esc(n.id)}"${ELEMENTS[n.type]?.shape === 'task' || ELEMENTS[n.type]?.shape === 'pool' ? ' isExpanded="true"' : ''}>
        <dc:Bounds x="${Math.round(n.x)}" y="${Math.round(n.y)}" width="${Math.round(n.w)}" height="${Math.round(n.h)}" />
      </bpmndi:BPMNShape>`);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges = [...seqs, ...others].map((f) => {
    const a = nodeById.get(f.from), b = nodeById.get(f.to);
    const pts = f.waypoints && f.waypoints.length >= 2 ? f.waypoints
      : a && b ? [{ x: a.x + a.w, y: a.y + a.h / 2 }, { x: b.x, y: b.y + b.h / 2 }] : [];
    return `      <bpmndi:BPMNEdge id="${esc(f.id)}_di" bpmnElement="${esc(f.id)}">
${pts.map((p) => `        <di:waypoint x="${Math.round(p.x)}" y="${Math.round(p.y)}" />`).join('\n')}
      </bpmndi:BPMNEdge>`;
  });
  const messageFlows = others.filter((f) => f.kind === 'messageFlow').map((f) => `    <bpmn:messageFlow${attrs({ id: f.id, name: f.name, sourceRef: f.from, targetRef: f.to })} />`);
  const associations = others.filter((f) => f.kind !== 'messageFlow').map((f) => `    <bpmn:association${attrs({ id: f.id, sourceRef: f.from, targetRef: f.to })} />`);

  return `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="${NS.bpmn}" xmlns:bpmndi="${NS.bpmndi}" xmlns:dc="${NS.dc}" xmlns:di="${NS.di}" xmlns:xsi="${NS.xsi}" xmlns:sqv="${NS.sqv}" id="Definitions_${esc(process.id)}" targetNamespace="http://bpmn.io/schema/bpmn" exporter="Sansqrit Visual" exporterVersion="4.0.0">
  <bpmn:process id="${esc(process.id)}" name="${esc(process.name)}" isExecutable="true">
${laneSetXml.join('\n')}${laneSetXml.length ? '\n' : ''}${lines.join('\n')}
${associations.join('\n')}
  </bpmn:process>
${messageFlows.length ? `  <bpmn:collaboration id="Collaboration_${esc(process.id)}">\n${messageFlows.join('\n')}\n  </bpmn:collaboration>\n` : ''}  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="${esc(process.id)}">
${shapes.join('\n')}
${edges.join('\n')}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`;
}

/** The text form of a flow's condition, as BPMN writes it. */
function conditionText(f) {
  if (f.condition && String(f.condition).trim()) return `\${${String(f.condition).trim()}}`;
  if (f.filter && (f.filter.conditions || []).length) {
    const join = f.filter.match === 'any' ? ' or ' : ' and ';
    const op = { '=': '==', '≠': '!=', '≥': '>=', '≤': '<=' };
    return `\${${f.filter.conditions.filter((c) => c.variable).map((c) => `${c.variable} ${op[c.is] || c.is || '=='} ${/^-?\d+(\.\d+)?$/.test(String(c.value)) ? c.value : JSON.stringify(String(c.value ?? ''))}`).join(join)}}`;
  }
  return '';
}

/** Read BPMN 2.0 XML into a process this editor can draw. Anything it cannot place is reported. */
export function fromBpmnXml(text) {
  const doc = parseXml(text);
  const definitions = find(doc, 'definitions');
  if (!definitions) throw new Error('This file has no <definitions>, so it is not a BPMN 2.0 diagram.');
  const proc = find(definitions, 'process');
  if (!proc) throw new Error('This BPMN file has no <process> in it.');
  const notes = [];
  const out = emptyProcess(attr(proc, 'name') || 'Imported process');
  out.id = attr(proc, 'id') || out.id;

  const bounds = new Map(), waypoints = new Map();
  for (const shape of findAll(definitions, 'BPMNShape')) { const b = find(shape, 'Bounds'); if (b) bounds.set(attr(shape, 'bpmnElement'), { x: +attr(b, 'x') || 0, y: +attr(b, 'y') || 0, w: +attr(b, 'width') || 100, h: +attr(b, 'height') || 80 }); }
  for (const edge of findAll(definitions, 'BPMNEdge')) waypoints.set(attr(edge, 'bpmnElement'), findAll(edge, 'waypoint').map((p) => ({ x: +attr(p, 'x') || 0, y: +attr(p, 'y') || 0 })));

  const defaults = new Map();
  const place = (container) => {
    for (const child of container.children) {
      const tag = local(child.name);
      if (tag === 'sequenceFlow' || tag === 'association' || tag === 'textAnnotation' && false) continue;
      if (['incoming', 'outgoing', 'extensionElements', 'documentation', 'laneSet'].includes(tag)) continue;
      const type = typeOf(child, tag, notes);
      if (!type) { if (!['dataObject', 'property'].includes(tag)) notes.push(`"${tag}" is in the file but this project has no element for it, so it was left out.`); continue; }
      const b = bounds.get(attr(child, 'id')) || { x: 120 + out.nodes.length * 160, y: 140, w: 100, h: 80 };
      const node = { id: attr(child, 'id'), type, name: attr(child, 'name') || ELEMENTS[type].name, x: b.x, y: b.y, w: b.w, h: b.h, config: settingsOf(child) };
      if (ELEMENTS[type].boundary) node.attachedTo = attr(child, 'attachedToRef');
      if (attr(child, 'default')) defaults.set(attr(child, 'id'), attr(child, 'default'));
      out.nodes.push(node);
      if (tag === 'subProcess') place(child);         // its children become steps of the same process
    }
  };
  place(proc);

  for (const f of findAll(proc, 'sequenceFlow')) {
    const cond = find(f, 'conditionExpression');
    const filterText = findAll(f, 'filter').map((x) => x.text).find(Boolean);
    const flow = { id: attr(f, 'id'), kind: 'sequenceFlow', from: attr(f, 'sourceRef'), to: attr(f, 'targetRef'), name: attr(f, 'name') || '' };
    if (cond && cond.text.trim()) flow.condition = cond.text.trim().replace(/^\$\{/, '').replace(/\}$/, '').trim();
    if (filterText) { try { flow.filter = JSON.parse(filterText); } catch { notes.push(`The filter on ${flow.id} could not be read, so its text condition is used.`); } }
    const w = waypoints.get(flow.id); if (w && w.length >= 2) flow.waypoints = w;
    out.flows.push(flow);
  }
  for (const [gateway, flowId] of defaults) { const f = out.flows.find((x) => x.id === flowId); if (f && f.from === gateway) { f.default = true; delete f.condition; } }
  const collab = find(definitions, 'collaboration');
  if (collab) for (const f of findAll(collab, 'messageFlow')) out.flows.push({ id: attr(f, 'id'), kind: 'messageFlow', from: attr(f, 'sourceRef'), to: attr(f, 'targetRef'), name: attr(f, 'name') || '' });
  for (const a of findAll(proc, 'association')) out.flows.push({ id: attr(a, 'id'), kind: 'association', from: attr(a, 'sourceRef'), to: attr(a, 'targetRef') });

  const known = new Set(out.nodes.map((n) => n.id));
  out.flows = out.flows.filter((f) => { const ok = known.has(f.from) && known.has(f.to); if (!ok) notes.push(`A connection between ${f.from} and ${f.to} was left out: one end is not in the file.`); return ok; });
  out.notes = notes;
  return out;
}

/** Which of our types a BPMN element is. */
function typeOf(node, tag) {
  const kind = findAll(node, 'settings').map((s) => attr(s, 'kind')).find(Boolean);
  if (kind === 'quantum') return 'quantumTask';
  if (kind === 'ibm') return 'ibmTask';
  const definition = node.children.map((c) => local(c.name)).find((n) => /EventDefinition$/.test(n));
  const prefix = { messageEventDefinition: 'message', timerEventDefinition: 'timer', errorEventDefinition: 'error', signalEventDefinition: 'signal', escalationEventDefinition: 'escalation', conditionalEventDefinition: 'conditional', terminateEventDefinition: 'terminate', linkEventDefinition: 'link', compensateEventDefinition: 'compensate', cancelEventDefinition: 'cancel' }[definition];
  const guess = (...names) => names.find((n) => ELEMENTS[n]);
  if (tag === 'startEvent') return guess(prefix && `${prefix}StartEvent`, 'startEvent');
  if (tag === 'endEvent') return guess(prefix && `${prefix}EndEvent`, 'endEvent');
  if (tag === 'intermediateThrowEvent') return guess(prefix && `${prefix}ThrowEvent`, 'intermediateThrowEvent');
  if (tag === 'intermediateCatchEvent') return guess(prefix && `${prefix}CatchEvent`, 'linkCatchEvent');
  if (tag === 'boundaryEvent') return guess(prefix && `boundary${prefix[0].toUpperCase()}${prefix.slice(1)}Event`, 'boundaryErrorEvent');
  if (tag === 'subProcess') return attr(node, 'triggeredByEvent') === 'true' ? 'eventSubProcess' : 'subProcess';
  return ELEMENTS[tag] ? tag : null;
}

function settingsOf(node) {
  const config = {};
  for (const s of findAll(node, 'setting')) {
    const name = attr(s, 'name');
    if (!name) continue;
    const text = s.text;
    config[name] = s.cdata ? text : (() => { try { return JSON.parse(text); } catch { return text; } })();
  }
  const cond = find(node, 'conditionalEventDefinition');
  if (cond) { const c = find(cond, 'condition'); if (c && c.text.trim()) config.condition = c.text.trim().replace(/^\$\{/, '').replace(/\}$/, ''); }
  const timer = find(node, 'timerEventDefinition');
  if (timer && !config.timer) { const t = timer.children[0]; if (t && t.text.trim()) config.timer = t.text.trim(); }
  return config;
}

// ── a small XML reader ───────────────────────────────────────────────────────────────────────────
const local = (name) => String(name).split(':').pop();
const attr = (node, name) => (node ? node.attrs[name] ?? node.attrs[Object.keys(node.attrs).find((k) => local(k) === name)] ?? '' : '');
function find(node, name) { for (const c of node.children) { if (local(c.name) === name) return c; const deep = find(c, name); if (deep) return deep; } return null; }
function findAll(node, name, out = []) { for (const c of node.children) { if (local(c.name) === name) out.push(c); findAll(c, name, out); } return out; }

/**
 * Parse the XML subset BPMN uses. Entities inside a document (<!ENTITY …>) are not expanded: a
 * file that declares one is refused, so no file can make this reader fetch or expand anything.
 */
export function parseXml(text) {
  const src = String(text);
  if (/<!ENTITY/i.test(src)) throw new Error('This XML declares its own entities, which this reader does not accept.');
  const root = { name: '#document', attrs: {}, children: [], text: '', cdata: false };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)]]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\s*\/\s*([^\s>]+)\s*>|<\s*([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)\s*>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) { top.text += m[1]; top.cdata = true; continue; }
    if (m[2]) { // close
      if (local(top.name) !== local(m[2])) throw new Error(`The XML closes </${m[2]}> while <${top.name}> is open.`);
      stack.pop(); continue;
    }
    if (m[3]) { // open
      const node = { name: m[3], attrs: {}, children: [], text: '', cdata: false };
      const at = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = at.exec(m[4] || ''))) node.attrs[a[1]] = unescapeXml(a[3] ?? a[4] ?? '');
      top.children.push(node);
      if (!m[5]) stack.push(node);
      continue;
    }
    if (m[6] !== undefined && m[6].trim()) top.text += unescapeXml(m[6]);
  }
  if (stack.length !== 1) throw new Error(`The XML ends while <${stack[stack.length - 1].name}> is still open.`);
  return root;
}
const unescapeXml = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&amp;/g, '&');
