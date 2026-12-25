/**
 * src/flow/blocks/bpmn.js — BPMN 2.0 engine blocks for the visual Flow canvas.
 *
 * Exposes a dedicated `BPMN` group in the Flow palette so users can mix and match
 * full BPMN workflows, DMN-style business rules, BPMN gateways, BPMN service/script tasks,
 * and Flowable-style Rust / BPMN 2.0 XML export directly inside any visual data/quantum flow.
 */
import { FlowError, fromObjects, isNull, parseJSON, toObjects } from '../table.js';
import { P, IN, OUT } from './data.js';
import { tableOf } from './output.js';
import { runProcess, validate as validateBpmn } from '../../bpmn/engine.js';
import { createHandlers } from '../../bpmn/handlers.js';
import { parseCondition, evalCondition, evalValue } from '../../bpmn/condition.js';
import { toBpmnXml, fromBpmnXml } from '../../bpmn/xml.js';
import { generateRustWorkflow } from '../../bpmn/rust_codegen.js';
import { REALTIME_EXAMPLES } from '../../../public/app/process/examples.js';

const PRESETS = [
  ['rt_portfolio', 'Real-Time: Portfolio Optimization'],
  ['rt_routing', 'Real-Time: Fleet Vehicle Routing'],
  ['rt_chemistry', 'Real-Time: Drug Discovery Screening'],
  ['rt_qpu_dispatch', 'Real-Time: Cloud QPU Dispatch'],
  ['file', 'Workspace file (.bpmn.json / .bpmn)'],
  ['inline', 'Inline BPMN JSON'],
];

function loadProcess({ p, services }) {
  const src = p.source || 'rt_portfolio';
  if (src === 'file') {
    if (!p.path) throw new FlowError('Choose a .bpmn.json or .bpmn file in your workspace');
    const text = services.readText(p.path);
    return /\.bpmn$|\.xml$/i.test(p.path) ? fromBpmnXml(text).process : parseJSON(text, 'BPMN file');
  }
  if (src === 'inline') {
    const j = parseJSON(p.inline, 'Inline BPMN JSON');
    if (!j || !Array.isArray(j.nodes)) throw new FlowError('Inline BPMN JSON must contain a "nodes" array');
    return j;
  }
  const ex = REALTIME_EXAMPLES.find((e) => e.id === src);
  if (!ex) throw new FlowError(`Unknown BPMN preset "${src}"`);
  return ex.make();
}

export const BPMN = [
  {
    id: 'bpmn_run_process',
    name: 'Run BPMN Process',
    group: 'BPMN',
    icon: 'bpmn',
    shape: 'task',
    slow: true,
    about: 'Execute a full BPMN 2.0 workflow (built-in real-time sample, workspace file, or inline JSON) inside this flow.',
    in: [{ ...IN[0], optional: true, label: 'Initial vars (table)' }],
    out: [
      { id: 'out', type: 'table', label: 'Variables' },
      { id: 'trace', type: 'table', label: 'Trace' },
      { id: 'value', type: 'value', label: 'Full result' },
    ],
    params: [
      P.pick('source', 'Workflow', PRESETS),
      P.text('path', 'Workspace BPMN file', '', { type: 'file', when: { source: 'file' } }),
      P.area('inline', 'Inline BPMN JSON', '', { json: true, when: { source: 'inline' } }),
      P.pick('mode', 'When table is connected', [['first', 'use row 1 as starting variables'], ['rows', 'run once per row']]),
      P.area('vars', 'Extra variables (JSON)', '{}', { json: true }),
      P.area('answers', 'User task answers (JSON)', '{"review":{"approved":true}}', { json: true, advanced: true }),
    ],
    run: async ({ in: i, p, services, signal }) => {
      const proc = loadProcess({ p, services });
      const probs = validateBpmn(proc).filter((x) => x.level === 'error');
      if (probs.length) throw new FlowError(`BPMN process invalid: ${probs[0].message}`);
      const extraVars = isNull(p.vars) ? {} : parseJSON(p.vars, 'Extra variables');
      const answers = isNull(p.answers) ? {} : parseJSON(p.answers, 'User task answers');
      const handlers = createHandlers(services, {
        readProcess: (rel) => {
          const t = services.readText(rel);
          return /\.bpmn$|\.xml$/i.test(rel) ? fromBpmnXml(t).process : JSON.parse(t);
        },
      });
      const inputRows = i.in ? toObjects(i.in) : [{}];
      if (!inputRows.length) return { out: fromObjects([]), trace: fromObjects([]), value: { status: 'completed', runs: [] } };

      if (p.mode === 'rows' && i.in) {
        const outRows = [], allTrace = [];
        for (const [idx, row] of inputRows.entries()) {
          const r = await runProcess(proc, { variables: { ...row, ...extraVars }, answers, handlers, signal });
          if (r.status === 'failed') throw new FlowError(`Row ${idx + 1} failed: ${(r.trace.at(-1) || {}).message || 'error'}`);
          outRows.push({ _row: idx + 1, _status: r.status, _steps: r.steps, ...r.variables });
          for (const t of r.trace) allTrace.push({ run: idx + 1, kind: t.kind, id: t.id || '', name: t.name || '', state: t.state || '', message: t.message || '' });
        }
        return { out: fromObjects(outRows), trace: fromObjects(allTrace), value: { status: 'completed', rows: outRows.length } };
      }

      const init = { ...(inputRows[0] || {}), ...extraVars };
      const r = await runProcess(proc, { variables: init, answers, handlers, signal });
      if (r.status === 'failed') throw new FlowError(`BPMN run failed: ${(r.trace.at(-1) || {}).message || 'error'}`);
      const traceRows = r.trace.map((t, k) => ({ step: k + 1, kind: t.kind, id: t.id || '', name: t.name || '', state: t.state || '', message: t.message || '' }));
      return { out: tableOf(r.variables), trace: fromObjects(traceRows), value: r };
    },
  },

  {
    id: 'bpmn_service_task',
    name: 'BPMN Service Task',
    group: 'BPMN',
    icon: 'cpu',
    shape: 'task',
    slow: true,
    about: 'Run a BPMN Service Task (native sqv-engine operation or HTTP request) with optional table row variables.',
    in: [{ ...IN[0], optional: true, label: 'Variables (table)' }],
    out: [
      { id: 'out', type: 'table', label: 'Table' },
      { id: 'value', type: 'value', label: 'Full result' },
    ],
    params: [
      P.pick('kind', 'Service kind', [['engine', 'Native sqv-engine op'], ['http', 'HTTP request']]),
      P.text('operation', 'Engine operation', 'optimize_model', { when: { kind: 'engine' } }),
      P.area('payload', 'Engine payload (JSON)', JSON.stringify({ model: { sense: 'max', variables: ['a', 'b', 'c'], objective: { linear: [10, 7, 6] }, constraints: [{ name: 'cap', terms: [[0, 4], [1, 3], [2, 2]], op: '<=', rhs: 6 }] } }, null, 2), { json: true, when: { kind: 'engine' } }),
      P.text('url', 'URL (supports {{var}})', '', { when: { kind: 'http' } }),
      P.pick('method', 'Method', ['GET', 'POST', 'PUT'], 'GET', { when: { kind: 'http' } }),
      P.text('into', 'Result variable name', 'result'),
    ],
    run: async ({ in: i, p, services, signal }) => {
      const vars = i.in ? (toObjects(i.in)[0] || {}) : {};
      const handlers = createHandlers(services);
      const res = await handlers.serviceTask({
        node: {
          id: 'flow_svc',
          name: 'BPMN Service Task',
          config: { kind: p.kind || 'engine', operation: p.operation, payload: p.payload, url: p.url, method: p.method, into: p.into || 'result' },
        },
        variables: vars,
        signal,
      });
      const val = res.variables[p.into || 'result'];
      return { out: tableOf(val), value: res.variables };
    },
  },

  {
    id: 'bpmn_business_rules',
    name: 'BPMN Business Rules',
    group: 'BPMN',
    icon: 'filter',
    shape: 'gateway',
    about: 'Evaluate a BPMN DMN-style rule table against every row of the input table and add matching outputs.',
    in: IN,
    out: [
      { id: 'out', type: 'table', label: 'Table' },
      { id: 'matched', type: 'table', label: 'Matched rules' },
    ],
    params: [
      P.area('rules', 'Rules (JSON array)', JSON.stringify([
        { name: 'high_vol', when: 'volatility >= 0.20', then: { regime: 'high_vol', hedge_ratio: 0.35 } },
        { name: 'normal', when: 'volatility > 0', then: { regime: 'normal', hedge_ratio: 0.10 } },
      ], null, 2), { json: true, required: true }),
      P.area('otherwise', 'Fallback (JSON)', '{"regime":"normal","hedge_ratio":0.10}', { json: true }),
    ],
    run: async ({ in: i, p, services }) => {
      const rules = parseJSON(p.rules, 'Rules');
      if (!Array.isArray(rules) || !rules.length) throw new FlowError('Rules must be a non-empty JSON array');
      const otherwise = isNull(p.otherwise) ? undefined : parseJSON(p.otherwise, 'Fallback');
      const handlers = createHandlers(services);
      const rows = toObjects(i.in);
      const outRows = [], matchedRows = [];
      for (const [idx, row] of rows.entries()) {
        const res = await handlers.businessRuleTask({ node: { id: 'rules', name: 'BPMN Business Rules', config: { rules, otherwise } }, variables: row });
        outRows.push({ ...row, ...res.variables });
        matchedRows.push({ row: idx + 1, rule: res.note, detail: res.detail || 'fallback' });
      }
      return { out: fromObjects(outRows), matched: fromObjects(matchedRows) };
    },
  },

  {
    id: 'bpmn_script_task',
    name: 'BPMN Script Task',
    group: 'BPMN',
    icon: 'code',
    shape: 'task',
    about: 'Run a BPMN expression or Python scriptTask with each row (or row 1) as process variables `vars`.',
    in: [{ ...IN[0], optional: true, label: 'Variables (table)' }],
    out: [
      { id: 'out', type: 'table', label: 'Table' },
      { id: 'value', type: 'value', label: 'Full result' },
    ],
    params: [
      P.pick('language', 'Language', [['expression', 'BPMN Expression'], ['python', 'Python (vars -> result)']]),
      P.area('code', 'Code / Expression', 'amount * 1.19', { required: true }),
      P.text('into', 'Output variable (for expression)', 'result'),
      P.pick('mode', 'When table is connected', [['first', 'run once using row 1'], ['rows', 'run once per row']]),
    ],
    run: async ({ in: i, p, services, signal }) => {
      const handlers = createHandlers(services);
      const rows = i.in ? toObjects(i.in) : [{}];
      if (p.mode === 'rows' && i.in) {
        const out = [];
        for (const row of rows) {
          const r = await handlers.scriptTask({ node: { id: 'script', name: 'BPMN Script Task', config: { language: p.language, code: p.code, into: p.into || 'result' } }, variables: row, signal });
          out.push({ ...row, ...r.variables });
        }
        return { out: fromObjects(out), value: out };
      }
      const r = await handlers.scriptTask({ node: { id: 'script', name: 'BPMN Script Task', config: { language: p.language, code: p.code, into: p.into || 'result' } }, variables: rows[0] || {}, signal });
      return { out: tableOf({ ...(rows[0] || {}), ...r.variables }), value: r.variables };
    },
  },

  {
    id: 'bpmn_gateway_route',
    name: 'BPMN Gateway',
    group: 'BPMN',
    icon: 'branch',
    shape: 'gateway',
    about: 'Route rows into Yes and No branches using a BPMN sequence-flow condition expression.',
    in: IN,
    out: [
      { id: 'yes', type: 'table', label: 'Condition true' },
      { id: 'no', type: 'table', label: 'Otherwise' },
    ],
    params: [
      P.text('condition', 'BPMN condition expression', 'amount > 1000', { required: true }),
    ],
    run: async ({ in: i, p, note }) => {
      const ast = parseCondition(p.condition);
      const rows = toObjects(i.in);
      const yes = [], no = [];
      for (const r of rows) (evalCondition(ast, r) ? yes : no).push(r);
      note(`${yes.length} matched, ${no.length} otherwise`);
      return { yes: fromObjects(yes), no: fromObjects(no) };
    },
  },

  {
    id: 'bpmn_export_rust',
    name: 'BPMN -> Rust (Flowable)',
    group: 'BPMN',
    icon: 'code',
    shape: 'store',
    about: 'Compile a BPMN workflow into standalone Flowable-style Rust + Cargo.toml stitched to sqv-engine.',
    in: [],
    out: [
      { id: 'out', type: 'table', label: 'Summary' },
      { id: 'value', type: 'value', label: 'Rust & Cargo.toml' },
    ],
    params: [
      P.pick('source', 'Workflow', PRESETS),
      P.text('path', 'Workspace BPMN file', '', { type: 'file', when: { source: 'file' } }),
      P.area('inline', 'Inline BPMN JSON', '', { json: true, when: { source: 'inline' } }),
      P.text('writeRs', 'Optional workspace .rs path', '', { hint: 'Leave empty to preview without writing a file' }),
    ],
    run: async ({ p, services }) => {
      const proc = loadProcess({ p, services });
      const { rust, cargoToml } = generateRustWorkflow(proc);
      if (!isNull(p.writeRs)) services.writeFile(p.writeRs, rust, true);
      return {
        out: fromObjects([{ process: proc.name, nodes: (proc.nodes || []).length, rust_bytes: rust.length, wrote: p.writeRs || '(preview only)' }]),
        value: { rust, cargoToml },
      };
    },
  },

  {
    id: 'bpmn_export_xml',
    name: 'BPMN 2.0 XML Export',
    group: 'BPMN',
    icon: 'save',
    shape: 'store',
    about: 'Export a BPMN workflow (with embedded Pool/Lane laneSet) to standard BPMN 2.0 XML.',
    in: [],
    out: [
      { id: 'out', type: 'table', label: 'Summary' },
      { id: 'value', type: 'value', label: 'BPMN XML' },
    ],
    params: [
      P.pick('source', 'Workflow', PRESETS),
      P.text('path', 'Workspace BPMN file', '', { type: 'file', when: { source: 'file' } }),
      P.area('inline', 'Inline BPMN JSON', '', { json: true, when: { source: 'inline' } }),
      P.text('writeXml', 'Optional workspace .bpmn path', '', { hint: 'Leave empty to preview without writing a file' }),
    ],
    run: async ({ p, services }) => {
      const proc = loadProcess({ p, services });
      const xml = toBpmnXml(proc);
      if (!isNull(p.writeXml)) services.writeFile(p.writeXml, xml, true);
      return {
        out: fromObjects([{ process: proc.name, nodes: (proc.nodes || []).length, xml_bytes: xml.length, wrote: p.writeXml || '(preview only)' }]),
        value: { xml },
      };
    },
  },
];
