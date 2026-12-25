/**
 * Opening files written by an older version, and writing them back for one.
 *
 * A tool people keep files in has to answer two questions honestly:
 *
 *   upgrade   can this version open what the last one wrote, and what changed on the way in?
 *   rollback  if this version turns out to be a mistake, can the files go back?
 *
 * Both are here. `migrate` takes a document of a known older shape and brings it forward, listing
 * every change it made and every field it could not carry. `rollback` takes a current document and
 * writes it in an older shape, listing what that shape cannot hold — because a rollback that
 * silently drops a field is worse than one that refuses.
 *
 * The shapes this knows are listed in SHAPES, with the version that wrote each. A document of a
 * shape this does not know is refused by name, never guessed at: guessing is how a migration
 * quietly corrupts someone's work.
 */

export const CURRENT = { circuit: 4, flow: 4, profile: 4, report: 1, process: 4 };

/** Old gate names, and what they are now. Only names whose meaning is identical are listed. */
const GATE_NAMES = {
  cnot: 'cx', c_not: 'cx', not: 'x', phase: 'p', u1: 'p', u3: 'u', sqrt_x: 'sx', sdag: 'sdg', tdag: 'tdg',
  rx_gate: 'rx', ry_gate: 'ry', rz_gate: 'rz', hadamard: 'h', toffoli: 'ccx', fredkin: 'cswap', measure_all: 'measure',
};

export const SHAPES = [
  { kind: 'circuit', version: 1, wrote: 'the original sansqritPy package', detect: (d) => d && Array.isArray(d.gates) && (d.n_qubits !== undefined || d.num_qubits !== undefined) },
  { kind: 'circuit', version: 3, wrote: 'this project before 4.0', detect: (d) => d && Array.isArray(d.ops) && d.qubits !== undefined && d.schema_version === 3 },
  { kind: 'flow', version: 1, wrote: 'the original visual canvas (.sanskrit)', detect: (d) => d && Array.isArray(d.nodes) && (Array.isArray(d.connections) || Array.isArray(d.edges)) },
  { kind: 'profile', version: 1, wrote: 'a provider properties export', detect: (d) => d && Array.isArray(d.qubits) && d.backend_name !== undefined },
];

/** Which of the shapes above a document is, or null. */
export function detect(doc) {
  for (const s of SHAPES) {
    try { if (s.detect(doc)) return s; } catch { /* a shape that throws on a document is not that shape */ }
  }
  if (doc && Array.isArray(doc.ops) && doc.qubits !== undefined) return { kind: 'circuit', version: CURRENT.circuit, wrote: 'this version' };
  if (doc && Array.isArray(doc.blocks) && Array.isArray(doc.links)) return { kind: 'flow', version: CURRENT.flow, wrote: 'this version' };
  return null;
}

function migrateCircuitV1(doc) {
  const changes = [];
  const dropped = [];
  const qubits = Number(doc.n_qubits ?? doc.num_qubits ?? 0);
  const ops = [];
  let clbits = Number(doc.n_clbits ?? doc.num_clbits ?? 0);
  for (const [i, g] of (doc.gates || []).entries()) {
    const oldName = String(g.name ?? g.gate ?? g.type ?? '').toLowerCase();
    const name = GATE_NAMES[oldName] || oldName;
    if (name !== oldName) changes.push(`gate ${i}: "${oldName}" is called "${name}" now`);
    const targets = g.qubits || [...(g.controls || []), ...(g.targets !== undefined ? [].concat(g.targets) : [])];
    const op = { gate: name, qubits: targets.map(Number) };
    if (g.params || g.parameters || g.angle !== undefined) {
      op.params = [].concat(g.params || g.parameters || [g.angle]).map((p) => (typeof p === 'string' ? p : Number(p)));
    }
    if (name === 'measure') {
      const b = g.clbits || (g.clbit !== undefined ? [g.clbit] : op.qubits);
      op.clbits = [].concat(b).map(Number);
      clbits = Math.max(clbits, ...op.clbits.map((x) => x + 1));
    }
    for (const key of Object.keys(g)) {
      if (!['name', 'gate', 'type', 'qubits', 'targets', 'controls', 'params', 'parameters', 'angle', 'clbits', 'clbit', 'label'].includes(key)) {
        dropped.push(`gate ${i}: "${key}" has no place in the current shape`);
      }
    }
    ops.push(op);
  }
  changes.push('"n_qubits" is called "qubits", and "gates" is called "ops"');
  if (clbits) changes.push(`the classical register is declared explicitly now: clbits ${clbits}`);
  return { doc: { qubits, clbits, ops, name: doc.name || doc.label || undefined, schema_version: CURRENT.circuit }, changes, dropped };
}

function migrateCircuitV3(doc) {
  return {
    doc: { ...doc, schema_version: CURRENT.circuit, clbits: doc.clbits ?? Math.max(0, ...(doc.ops || []).flatMap((o) => (o.clbits || []).map((b) => b + 1)), 0) },
    changes: ['the classical register is declared explicitly now, instead of being inferred from the measures'],
    dropped: [],
  };
}

function migrateFlowV1(doc) {
  const changes = ['"nodes" is called "blocks", and "connections" is called "links"'];
  const dropped = [];
  const blocks = (doc.nodes || []).map((n, i) => {
    const b = { id: String(n.id ?? `block-${i + 1}`), type: String(n.type ?? n.block ?? 'unknown'), title: n.title || n.label || undefined, config: { ...(n.params || n.config || {}) }, x: Number(n.x ?? 0), y: Number(n.y ?? 0) };
    for (const key of Object.keys(n)) {
      if (!['id', 'type', 'block', 'title', 'label', 'params', 'config', 'x', 'y'].includes(key)) dropped.push(`node ${b.id}: "${key}" has no place in the current shape`);
    }
    return b;
  });
  const links = (doc.connections || doc.edges || []).map((c, i) => ({
    id: String(c.id ?? `link-${i + 1}`),
    from: String(c.from ?? c.source ?? ''),
    to: String(c.to ?? c.target ?? ''),
    fromPort: c.fromPort ?? c.sourcePort ?? 'out',
    toPort: c.toPort ?? c.targetPort ?? 'in',
  }));
  const unknown = blocks.filter((b) => b.type === 'unknown').length;
  if (unknown) changes.push(`${unknown} node${unknown === 1 ? '' : 's'} had no type and will open as an unknown block, not as a guess`);
  return { doc: { blocks, links, name: doc.name || undefined, schema_version: CURRENT.flow }, changes, dropped };
}

function migrateProfileV1(doc) {
  // a provider properties export is already what the calibration operation reads, so nothing is
  // rewritten here: it is stamped so a later version knows what it is looking at
  return { doc: { ...doc, schema_version: CURRENT.profile }, changes: ['stamped with the shape version; the numbers are untouched'], dropped: [] };
}

const MIGRATIONS = {
  'circuit:1': migrateCircuitV1,
  'circuit:3': migrateCircuitV3,
  'flow:1': migrateFlowV1,
  'profile:1': migrateProfileV1,
};

/**
 * Bring a document forward. Returns { ok, kind, from, to, doc, changes, dropped, reading }.
 * A document already at the current version comes back untouched, and says so.
 */
export function migrate(doc) {
  const shape = detect(doc);
  if (!shape) {
    return { ok: false, reading: 'this is not a shape this version knows how to open, so nothing was guessed at. Open it in the version that wrote it, or say which kind it is.', kind: null, changes: [], dropped: [] };
  }
  if (shape.version === CURRENT[shape.kind]) {
    return { ok: true, kind: shape.kind, from: shape.version, to: shape.version, doc, changes: [], dropped: [], reading: `already a ${shape.kind} of this version: nothing to change` };
  }
  const step = MIGRATIONS[`${shape.kind}:${shape.version}`];
  if (!step) return { ok: false, kind: shape.kind, from: shape.version, reading: `a ${shape.kind} of version ${shape.version} is recognised but this version has no migration for it`, changes: [], dropped: [] };
  const r = step(doc);
  return {
    ok: true, kind: shape.kind, from: shape.version, to: CURRENT[shape.kind], doc: r.doc,
    changes: r.changes, dropped: r.dropped, wrote: shape.wrote,
    reading: r.dropped.length
      ? `opened a ${shape.kind} written by ${shape.wrote}; ${r.dropped.length} field${r.dropped.length === 1 ? '' : 's'} could not be carried and ${r.dropped.length === 1 ? 'is' : 'are'} listed`
      : `opened a ${shape.kind} written by ${shape.wrote}, with nothing lost`,
  };
}

/**
 * Write a current document back in an older shape, for going back a version.
 * Returns { ok, doc, lost[], reading }: `lost` names what the older shape cannot hold, so a
 * rollback is a decision rather than a surprise.
 */
export function rollback(doc, kind, version) {
  const lost = [];
  if (kind === 'circuit' && version === 1) {
    const gates = (doc.ops || []).map((o) => {
      const back = Object.entries(GATE_NAMES).find(([, now]) => now === o.gate);
      const g = { name: back ? back[0] : o.gate, qubits: o.qubits };
      if (o.params) g.params = o.params;
      if (o.clbits) g.clbits = o.clbits;
      if (o.params && o.params.some((p) => typeof p === 'string')) lost.push(`op on qubit ${o.qubits[0]}: a named parameter ("${o.params.find((p) => typeof p === 'string')}") has no place in version 1, which only held numbers`);
      return g;
    });
    if (doc.phase) lost.push('a global phase has no place in version 1');
    return { ok: true, doc: { n_qubits: doc.qubits, n_clbits: doc.clbits || 0, gates, name: doc.name }, lost, reading: lost.length ? 'written back to version 1, with what it cannot hold listed above' : 'written back to version 1 with nothing lost' };
  }
  if (kind === 'flow' && version === 1) {
    const nodes = (doc.blocks || []).map((b) => ({ id: b.id, type: b.type, title: b.title, params: b.config || {}, x: b.x, y: b.y }));
    const connections = (doc.links || []).map((l) => ({ id: l.id, from: l.from, to: l.to, fromPort: l.fromPort, toPort: l.toPort }));
    for (const l of doc.links || []) if (l.filter) lost.push(`link ${l.id}: a filter on a connection has no place in version 1, so the flow would run every path`);
    for (const b of doc.blocks || []) if (b.group) lost.push(`block ${b.id}: groups have no place in version 1`);
    return { ok: true, doc: { nodes, connections, name: doc.name }, lost, reading: lost.length ? 'written back to version 1; the fields listed above would be gone' : 'written back to version 1 with nothing lost' };
  }
  return { ok: false, lost, reading: `this version cannot write a ${kind} back to version ${version}: the shapes it can write back are a circuit or a flow at version 1` };
}

/** Everything this version can open and write back, for a release note or a support page. */
export function compatibility() {
  return {
    current: CURRENT,
    can_open: SHAPES.map((s) => ({ kind: s.kind, version: s.version, written_by: s.wrote, migration: Boolean(MIGRATIONS[`${s.kind}:${s.version}`]) })),
    can_write_back: [{ kind: 'circuit', version: 1 }, { kind: 'flow', version: 1 }],
    policy: 'A file written by this version opens in this version. A file written by an older shape listed here is migrated on the way in, with the changes listed. Going back a version is possible for the shapes under can_write_back, and what the older shape cannot hold is named rather than dropped silently.',
  };
}
