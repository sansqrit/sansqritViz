/**
 * src/bpmn/handlers.js — what each kind of step actually does when a process runs for real.
 *
 * The engine knows nothing about files, Python, circuits or IBM: it calls one of these. They are
 * built from the same services the flow canvas uses, so a script task and a Python block run the
 * same interpreter, and a hardware task and the Run on IBM button go through the same service.
 *
 * Every handler returns `{variables, note, detail}`; anything it could not really do says so in the
 * note and sets `simulated`, so a run never reads as more than it was.
 */
import { Circuit } from '../core/circuit.js';
import { routeRun } from '../core/matrix_advanced.js';
import { parseCondition, evalCondition, evalValue } from './condition.js';
import { BpmnError, ProcessError } from './engine.js';

const asNumber = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? v : Number(v));

/**
 * @param services the flow services (file reading, python, http, engine, ibm)
 * @param opts { readProcess(path) } to load a process a call activity points at
 */
export function createHandlers(services, opts = {}) {
  const readJson = (path, what) => {
    const text = services.readText(path);
    try { return JSON.parse(text); } catch (e) { throw new ProcessError(`${what} "${path}" is not readable: ${e.message}`); }
  };
  const circuitOf = (node) => {
    const name = node.config?.circuit;
    if (!name) throw new ProcessError(`"${node.name}" has no circuit chosen.`);
    const file = typeof name === 'object' ? name : readJson(name, 'The circuit');
    const c = Circuit.from(file.circuit || file);
    const bind = node.config?.parameters || {};
    const bound = Object.keys(bind).length ? c.bind(bind) : c;
    const open = bound.parameters();
    if (open.length) throw new ProcessError(`The circuit "${name}" still needs values for ${open.join(', ')}.`);
    return bound;
  };

  return {
    /** Your own code, with the process variables in hand. Python by default; an expression for one line. */
    scriptTask: async ({ node, variables, signal }) => {
      const code = String(node.config?.code || '').trim();
      if (!code) throw new ProcessError(`"${node.name}" has no code in it.`);
      const language = node.config?.language || 'python';
      if (language === 'expression') {
        const name = node.config?.into || 'result';
        return { variables: { [name]: evalValue(parseCondition(code), variables) }, note: `${name} was worked out from the expression.` };
      }
      if (language !== 'python' && language !== 'sansqrit') throw new ProcessError(`"${language}" is not a language this project runs. Use Python, or an expression.`);
      const seconds = Number(node.config?.seconds) || 60;
      const out = await services.python(code, null, signal, seconds, variables);
      const given = out.result;
      if (given !== null && given !== undefined && (typeof given !== 'object' || Array.isArray(given))) {
        return { variables: { [node.config?.into || 'result']: given }, note: (out.text || '').trim().slice(0, 400) || undefined, detail: out.text || undefined };
      }
      return { variables: given || {}, note: (out.text || '').trim().slice(0, 400) || (given ? `Set ${Object.keys(given).join(', ')}.` : 'The script set nothing.'), detail: out.text || undefined };
    },

    /** A call to something: an HTTP endpoint, or one of the native engine's operations. */
    serviceTask: async ({ node, variables, signal }) => {
      const kind = node.config?.kind || 'http';
      if (kind === 'http') {
        const url = fill(node.config?.url, variables);
        if (!url) throw new ProcessError(`"${node.name}" has no address to call.`);
        const table = await services.http({ url, method: node.config?.method || 'GET', headers: node.config?.headers || '{}', body: fill(node.config?.body, variables), timeout: Number(node.config?.timeout) || 30, path: node.config?.path || '' }, signal);
        const into = node.config?.into || 'response';
        const rows = table.rows.map((r) => Object.fromEntries(table.columns.map((c, i) => [c, r[i]])));
        return { variables: { [into]: rows.length === 1 ? rows[0] : rows }, note: `${url} answered with ${rows.length} row(s).` };
      }
      if (kind === 'engine') {
        const op = node.config?.operation;
        if (!op) throw new ProcessError(`"${node.name}" has no engine operation chosen.`);
        let payload = node.config?.payload || {};
        if (typeof payload === 'string') { try { payload = JSON.parse(fill(payload, variables)); } catch (e) { throw new ProcessError(`The settings for "${node.name}" are not valid JSON: ${e.message}`); } }
        const result = await services.runEngine(op, payload);
        return { variables: { [node.config?.into || 'result']: result }, note: `The engine ran ${op}.` };
      }
      throw new ProcessError(`"${kind}" is not a kind of service call this project makes.`);
    },

    /** A decision table: the first row whose conditions all hold sets the outputs. */
    businessRuleTask: async ({ node, variables }) => {
      const rules = node.config?.rules || [];
      if (!rules.length) throw new ProcessError(`"${node.name}" has no rules in it.`);
      for (const [i, rule] of rules.entries()) {
        let holds = true;
        try { holds = !String(rule.when || '').trim() || evalCondition(parseCondition(rule.when), variables); }
        catch (e) { throw new ProcessError(`Rule ${i + 1} of "${node.name}": ${e.message}`); }
        if (holds) {
          const set = {};
          for (const [k, v] of Object.entries(rule.then || {})) set[k] = typeof v === 'string' && /^=/.test(v) ? evalValue(parseCondition(v.slice(1)), variables) : asNumber(v);
          return { variables: set, note: `Rule ${i + 1}${rule.name ? ` (${rule.name})` : ''} matched.`, detail: rule.when || 'always' };
        }
      }
      if (node.config?.otherwise) return { variables: node.config.otherwise, note: 'No rule matched, so the fallback was used.' };
      throw new BpmnError('NO_RULE', `No rule in "${node.name}" matched, and it has no fallback.`);
    },

    /** A circuit from your workspace, on a simulator on this computer. */
    quantumTask: async ({ node, variables }) => {
      const c = circuitOf(node);
      const shots = Number(node.config?.shots) || 1024, seed = Number(node.config?.seed) || 1;
      const measured = c.toJSON().ops.some((o) => o.gate === 'measure') ? c : c.copy().measureAll();
      const r = routeRun(measured.toJSON(), { shots, seed, allowApproximate: Boolean(node.config?.approximate) });
      const counts = r.result.counts, top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      const into = node.config?.into || 'counts';
      return {
        variables: { [into]: counts, [`${into}_top`]: top ? top[0] : null, [`${into}_share`]: top ? top[1] / shots : 0 },
        note: `${r.backend}${r.approximate ? ' (approximate)' : ' (exact)'}, ${shots} shots, most often ${top ? top[0] : 'nothing'}.`,
      };
    },

    /**
     * The same circuit, on one of your own IBM machines, or on the emulator: pre-flight, submit,
     * poll and clean. A result that cannot be trusted raises the BPMN error QUANTUM_FALLBACK, so a
     * boundary error event can take the classical path, and nothing downstream sees it unnoticed.
     */
    ibmTask: async ({ node, variables, signal }) => {
      const cfg = node.config || {};
      const c = circuitOf(node);
      const shots = Number(cfg.shots) || 1024;
      const emulated = cfg.target === 'emulator';
      const run = services.quantum ? await services.quantum() : (await import('../server/quantum_step.js')).run_quantum_step;
      const measured = c.toJSON().ops.some((o) => o.gate === 'measure') ? c : c.copy().measureAll();
      const r = await run({
        target: emulated ? 'emulator' : 'hardware', program_id: 'sampler', circuit: measured.toJSON(), shots,
        backend: cfg.backend || undefined, idempotency_key: cfg.idempotencyKey || `process-${node.id}-${shots}-${Date.now()}`,
        workflow_id: cfg.workflowId || node.id, timeout_ms: (Number(cfg.waitMinutes) || 20) * 60000,
        min_top_prob: Number(cfg.minTopProb) || 0, device: cfg.device || 'none', noise: cfg.noise || 'ideal', seed: Number(cfg.seed) || 1,
      }, { service: await services.ibm(), signal });
      // a missing or refused key is a setup mistake, not something to branch on
      if (r.error?.kind === 'credentials') throw new ProcessError(r.error.message);
      if (r.status === 'cancelled' && signal?.aborted) throw new ProcessError('Stopped. The job is still running at IBM.');
      if (r.should_fallback) throw new BpmnError('QUANTUM_FALLBACK', `${r.fallback_reason}${r.job_id ? ` (job ${r.job_id})` : ''}`);
      const top = Object.entries(r.counts).sort((a, b) => b[1] - a[1])[0];
      const into = cfg.into || 'counts';
      return {
        variables: {
          [into]: r.counts, [`${into}_top`]: top ? top[0] : null, [`${into}_share`]: top ? top[1] / r.quality.total_shots : 0,
          [`${into}_source`]: r.source, jobId: r.job_id, backend: r.backend,
        },
        note: r.emulated
          ? `EMULATED on this computer, ${r.quality.total_shots} shots. Not measured on IBM hardware.`
          : `IBM ${r.backend}, job ${r.job_id}, ${r.quality.total_shots} shots back. Real hardware: the counts carry that machine\u2019s noise.`,
      };
    },

    /** Another process file, run with the variables this one holds. */
    callActivity: async ({ node, variables, signal }) => {
      if (!opts.runProcess) throw new ProcessError('This run cannot call another process.');
      const path = node.config?.process;
      if (!path) throw new ProcessError(`"${node.name}" has no process chosen.`);
      const child = readJson(path, 'The process');
      const pass = node.config?.pass ? Object.fromEntries(String(node.config.pass).split(',').map((k) => k.trim()).filter(Boolean).map((k) => [k, variables[k]])) : variables;
      const r = await opts.runProcess(child, { variables: pass, signal, depth: (opts.depth || 0) + 1 });
      if (r.status === 'failed') throw new BpmnError('CALLED_PROCESS_FAILED', `The called process "${child.name}" failed: ${(r.trace.at(-1) || {}).message || 'no reason given'}.`);
      const back = node.config?.returns ? Object.fromEntries(String(node.config.returns).split(',').map((k) => k.trim()).filter(Boolean).map((k) => [k, r.variables[k]])) : r.variables;
      return { variables: back, note: `"${child.name}" ran ${r.steps} step(s) and finished as ${r.status}.`, detail: r.trace.map((t) => `${t.kind} ${t.name || t.id || ''}`).join('\n') };
    },

    /** A message this project records but does not deliver. */
    sendTask: async ({ node, variables }) => ({ note: `"${fill(node.config?.message || node.name, variables)}" was recorded as sent. This project delivers nothing itself.`, simulated: true }),
  };
}

/** Put variables into a piece of text: "order {id} for {customer.name}". */
export function fill(text, variables) {
  if (typeof text !== 'string' || !text.includes('{')) return text;
  return text.replace(/\{([A-Za-z_][\w.]*)\}/g, (whole, name) => (name.split('.')[0] in (variables || {}) ? readPath(variables, name) : whole));
}
function readPath(vars, name) {
  let v = vars;
  for (const part of name.split('.')) { if (v === null || v === undefined) return ''; v = v[part]; }
  return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
}
