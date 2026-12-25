/**
 * The old package's gate list, brought forward to CircuitIR — behind a flag, and with the losses named.
 *
 * The first version of this project kept circuits as `{ n_qubits, gates: [{ gate, qubits, params }] }`:
 * a GateOp list, with gate names of its own (cnot, u1, hadamard) and no room for a classical
 * condition, a named parameter or a target. CircuitIR has all of those, so the adapter is not a
 * rename pass — it is a widening, and widening is where silent loss lives.
 *
 * Three rules keep it honest:
 *
 *   1. It is off unless it is turned on. `SQV_LEGACY_IR=1` or `{ enabled: true }`. A compatibility
 *      path that runs by default is one nobody ever removes, and one that quietly accepts files the
 *      project has stopped supporting.
 *   2. Every rename is reported as a deprecation, with the old name, the new one and where it was.
 *      The caller gets the list whether or not it chooses to print it.
 *   3. Anything the old shape carried that CircuitIR cannot hold is listed as dropped, by field and
 *      by index. Nothing is discarded without being named.
 *
 * The equivalence is not asserted here: the golden fixtures in tests/legacy_ir.js run both the old
 * document and the converted IR on the engine and compare the results.
 */
import { CONTRACTS, check as checkContract } from './types.js';

/** Old gate names, and the names they have now. Only identical meanings appear here. */
export const RENAMES = {
  cnot: 'cx', c_not: 'cx', CNOT: 'cx', not: 'x', hadamard: 'h', H: 'h',
  phase: 'p', u1: 'p', u3: 'u', sqrt_x: 'sx', sdag: 'sdg', tdag: 'tdg',
  rx_gate: 'rx', ry_gate: 'ry', rz_gate: 'rz', toffoli: 'ccx', fredkin: 'cswap',
  measure_all: 'measure', meas: 'measure', barrier_all: 'barrier',
};

/** Fields the old shape used, and what became of them. */
const FIELDS = {
  n_qubits: 'qubits', num_qubits: 'qubits', nqubits: 'qubits', qubits: 'qubits',
  n_clbits: 'clbits', num_clbits: 'clbits', clbits: 'clbits',
  gates: 'ops', ops: 'ops', name: null, metadata: null, created: null, backend: null, shots: null,
};

export const FLAG = 'SQV_LEGACY_IR';

export class LegacyOff extends Error {
  constructor() {
    super(`Reading the old gate-list format is off. Turn it on for this call with { enabled: true }, or for the process with ${FLAG}=1. It is off by default because a compatibility path that always runs is one nobody ever removes.`);
    this.name = 'LegacyOff';
  }
}

export const looksLegacy = (doc) => !!doc && Array.isArray(doc.gates) && (doc.n_qubits !== undefined || doc.num_qubits !== undefined || doc.nqubits !== undefined);

/**
 * Convert one old document.
 *
 * @returns {{ ir, deprecations, dropped, report }}
 */
export function fromGateOps(doc, { enabled = process.env[FLAG] === '1', tenant = 'legacy', at = new Date().toISOString(), name = 'a legacy circuit' } = {}) {
  if (!enabled) throw new LegacyOff();
  if (!looksLegacy(doc)) throw new Error('that is not the old gate-list shape: it needs a "gates" array and a qubit count. Nothing is guessed at here.');
  const qubits = Number(doc.n_qubits ?? doc.num_qubits ?? doc.nqubits);
  if (!Number.isInteger(qubits) || qubits < 1) throw new Error(`"${doc.n_qubits ?? doc.num_qubits ?? doc.nqubits}" is not a number of qubits`);

  const deprecations = [];
  const dropped = [];
  const ops = [];
  doc.gates.forEach((old, index) => {
    if (!old || typeof old !== 'object') { dropped.push({ at: index, field: 'gate', why: 'the entry is not an object' }); return; }
    const raw = String(old.gate ?? old.name ?? old.op ?? '');
    if (!raw) { dropped.push({ at: index, field: 'gate', why: 'the entry names no gate' }); return; }
    const gate = RENAMES[raw] || raw.toLowerCase();
    if (gate !== raw) deprecations.push({ at: index, was: raw, now: gate, why: RENAMES[raw] ? 'renamed; the meaning is unchanged' : 'gate names are lower case now' });
    const on = old.qubits ?? old.targets ?? old.wires ?? (old.qubit !== undefined ? [old.qubit] : []);
    const list = (Array.isArray(on) ? on : [on]).map(Number);
    for (const q of list) if (!Number.isInteger(q) || q < 0 || q >= qubits) throw new Error(`gate ${index} ("${raw}") acts on qubit ${q}, which a ${qubits}-qubit circuit does not have`);
    const op = { gate, qubits: list };
    const params = old.params ?? old.parameters ?? (old.theta !== undefined ? [old.theta] : null);
    if (params) op.params = (Array.isArray(params) ? params : [params]).map((p) => (typeof p === 'string' ? p : Number(p)));
    if (old.condition || old.if) op.condition = old.condition || old.if;
    for (const [key, value] of Object.entries(old)) {
      if (['gate', 'name', 'op', 'qubits', 'targets', 'wires', 'qubit', 'params', 'parameters', 'theta', 'condition', 'if'].includes(key)) continue;
      dropped.push({ at: index, field: key, value, why: 'CircuitIR has nowhere to put this, so it is named rather than carried' });
    }
    ops.push(op);
  });

  for (const [key, value] of Object.entries(doc)) {
    if (FIELDS[key] === undefined) dropped.push({ at: null, field: key, value, why: 'the old shape carried this and CircuitIR does not' });
    else if (FIELDS[key] === null) dropped.push({ at: null, field: key, value, why: 'kept out of the IR on purpose: it belongs to a run, not to a circuit' });
  }

  const named = [...new Set(ops.flatMap((o) => (o.params || []).filter((p) => typeof p === 'string')))];
  const ir = {
    tenant, at, qubits, ops,
    ...(doc.n_clbits ?? doc.num_clbits ?? doc.clbits ? { clbits: Number(doc.n_clbits ?? doc.num_clbits ?? doc.clbits) } : {}),
    ...(named.length ? { parameters: named } : {}),
    from: `the old gate-list format (${name})`,
  };
  const problems = checkContract('CircuitIR', ir);
  if (problems.length) throw new Error(`the conversion did not produce a valid CircuitIR: ${problems.join('; ')}`);

  return {
    ir,
    deprecations,
    dropped,
    report: {
      name,
      contract: `CircuitIR ${CONTRACTS.CircuitIR.version}`,
      gatesIn: doc.gates.length,
      opsOut: ops.length,
      renamed: deprecations.length,
      droppedFields: dropped.length,
      reading: `${ops.length} of ${doc.gates.length} gate(s) carried into CircuitIR ${CONTRACTS.CircuitIR.version}`
        + `${deprecations.length ? `, ${deprecations.length} name(s) brought up to date (${[...new Set(deprecations.map((d) => `${d.was}→${d.now}`))].join(', ')})` : ''}`
        + `${dropped.length ? `, ${dropped.length} field(s) named as dropped` : ', nothing dropped'}.`,
    },
  };
}

/** Convert several, and summarise. Used to write a migration report before anyone commits to it. */
export function migrationReport(documents, options = {}) {
  const files = [];
  let carried = 0, total = 0, renamed = 0, droppedFields = 0, refused = 0;
  for (const { name, doc } of documents) {
    try {
      const out = fromGateOps(doc, { ...options, name });
      files.push({ name, status: out.dropped.length || out.deprecations.length ? 'carried, with notes' : 'carried', ...out.report, deprecations: out.deprecations, dropped: out.dropped });
      carried += out.report.opsOut; total += out.report.gatesIn; renamed += out.report.renamed; droppedFields += out.report.droppedFields;
    } catch (e) {
      refused += 1;
      files.push({ name, status: 'refused', why: e.message });
    }
  }
  return {
    contract: `CircuitIR ${CONTRACTS.CircuitIR.version}`,
    flag: FLAG,
    files,
    totals: { documents: documents.length, carried, gates: total, renamed, droppedFields, refused },
    reading: `${documents.length - refused} of ${documents.length} document(s) carried forward: ${carried} of ${total} gate(s), ${renamed} name(s) updated, ${droppedFields} field(s) named as dropped, ${refused} refused outright.`,
  };
}
