/**
 * src/core/move_routing.js — routing by moving qubits, where the machine really moves them.
 *
 * A superconducting chip has fixed couplers, so a far-apart pair is brought
 * together with SWAP gates. A trapped-ion machine shuttles ions between zones,
 * and a neutral-atom machine picks atoms up and puts them down somewhere else.
 * Those are not SWAPs: they cost time rather than gates, they have their own
 * legality rules (a zone holds so many ions; a tweezer row cannot cross another),
 * and a router that emits SWAPs for them is describing a machine that does not
 * exist.
 *
 * So this module routes with *moves*, and only for architectures whose move model
 * is written down here and marked `validated`. Ask it for a move plan on anything
 * else — a superconducting chip, a photonic circuit, a profile whose move model is
 * a sketch — and it refuses by name rather than inventing one.
 *
 * The models are generic and teaching-scale: a two-zone linear trap and a
 * tweezer-grid of atoms. The timings are illustrative round numbers, labelled as
 * such in `profile.note`, not a datasheet for any vendor's machine.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { getDevice } from './devices.js';

export class MoveRoutingError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'MoveRoutingError'; Object.assign(this, data); }
}

/**
 * The move models this router will act on.
 *
 * `validated: true` means: the rules below are checked by tests in this repository
 * and every move this router emits is checked against them. It does NOT mean the
 * model matches a particular machine.
 */
export const MOVE_PROFILES = {
  'linear-trap-2zone': {
    id: 'linear-trap-2zone',
    family: 'trapped-ion',
    kind: 'shuttle',
    validated: true,
    zones: [
      { id: 'store', capacity: 8, gates: false },
      { id: 'gate', capacity: 2, gates: true },
    ],
    adjacency: [['store', 'gate']],
    shuttleNs: 20_000,
    gateNs: 200_000,
    note: 'A two-zone linear trap: ions sit in a storage zone and are shuttled, at most two at a time, into a gate zone where the entangling gate runs. Teaching-scale model with illustrative timings (20 µs a shuttle, 200 µs a gate), not a model of a vendor machine.',
  },
  'tweezer-grid': {
    id: 'tweezer-grid',
    family: 'neutral-atom',
    kind: 'atom-move',
    validated: true,
    rows: 4,
    cols: 4,
    rydbergRadius: 1,          // in site units: a gate needs the pair within this distance
    moveNs: 50_000,
    gateNs: 500_000,
    crossingAllowed: false,    // two atoms may not occupy a site, and a move may not land on one
    note: 'A 4×4 tweezer grid: atoms are moved between sites and a gate runs when a pair is within the Rydberg radius. Teaching-scale model with illustrative timings (50 µs a move, 500 µs a gate), not a model of a vendor machine.',
  },
};

/** Architectures that are deliberately refused, with the reason to give the caller. */
export const NO_MOVE_MODEL = {
  superconducting: 'a superconducting chip has fixed couplers: route it with SWAPs (transpile), not with moves',
  photonic: 'a photonic circuit routes light through a static interferometer: there is nothing to move',
  ideal: 'the ideal target is fully connected, so no routing of any kind is needed',
  'semiconductor-spin': 'no move model for spin qubits is written down here, so none is emitted',
};

/** Find the move profile for a device, or say why there is none. */
export function moveProfileFor(device) {
  const dev = typeof device === 'string' ? getDevice(device) : device;
  if (!dev) throw new MoveRoutingError(`No such device: ${device}`);
  const family = dev.family || 'unknown';
  const named = Object.values(MOVE_PROFILES).find((p) => p.family === family);
  if (!named) {
    const why = NO_MOVE_MODEL[family] || `no move model for the "${family}" family is written down here, so none is emitted`;
    throw new MoveRoutingError(`"${dev.name || dev.id}" cannot be routed with moves: ${why}.`, { family, refused: true, why });
  }
  if (!named.validated) throw new MoveRoutingError(`The move model "${named.id}" is not marked validated, so this router will not emit moves for it.`, { profile: named.id, refused: true });
  return named;
}

/** Where every qubit starts: ions in the store, atoms on the grid in reading order. */
export function initialPositions(profile, qubits) {
  if (profile.kind === 'shuttle') {
    const store = profile.zones.find((z) => z.id === 'store');
    if (qubits > store.capacity) throw new MoveRoutingError(`This trap's storage zone holds ${store.capacity} ions and the circuit needs ${qubits}.`, { capacity: store.capacity });
    return Array.from({ length: qubits }, () => 'store');
  }
  const sites = profile.rows * profile.cols;
  if (qubits > sites) throw new MoveRoutingError(`This tweezer grid has ${sites} sites and the circuit needs ${qubits}.`, { capacity: sites });
  return Array.from({ length: qubits }, (_, q) => ({ row: Math.floor(q / profile.cols), col: q % profile.cols }));
}

const distance = (a, b) => Math.max(Math.abs(a.row - b.row), Math.abs(a.col - b.col));

/**
 * Plan the moves a circuit needs on one architecture.
 *
 * @param {object} circuit
 * @param {{device?: string|object, profile?: object}} opts
 * @returns {{moves: object[], ops: object[], ns: number, legal: true, profile: object, reading: string}}
 */
export function planMoves(circuit, opts = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  const profile = opts.profile ? (opts.profile.validated ? opts.profile : moveProfileFor(opts.device)) : moveProfileFor(opts.device);
  const positions = initialPositions(profile, c.qubits);
  const moves = [];
  const ops = [];
  let ns = 0;

  for (const op of c.ops) {
    if (op.gate === 'barrier' || op.gate === 'delay') { ops.push(op); continue; }
    const pair = [...(op.qubits || []), ...(op.controls || [])];
    if (pair.length < 2) { ops.push(op); ns += op.gate === 'barrier' ? 0 : 1000; continue; }
    if (pair.length > 2) throw new MoveRoutingError(`Operation "${op.gate}" acts on ${pair.length} qubits; decompose it to two-qubit gates before planning moves.`);
    const [a, b] = pair;

    if (profile.kind === 'shuttle') {
      const gateZone = profile.zones.find((z) => z.gates);
      // anything already in the gate zone that is not part of this gate goes back to the store
      for (let q = 0; q < positions.length; q++) {
        if (positions[q] === gateZone.id && q !== a && q !== b) {
          moves.push({ kind: 'shuttle', qubit: q, from: gateZone.id, to: 'store', ns: profile.shuttleNs });
          positions[q] = 'store'; ns += profile.shuttleNs;
        }
      }
      for (const q of [a, b]) {
        if (positions[q] !== gateZone.id) {
          moves.push({ kind: 'shuttle', qubit: q, from: positions[q], to: gateZone.id, ns: profile.shuttleNs });
          positions[q] = gateZone.id; ns += profile.shuttleNs;
        }
      }
      const inZone = positions.filter((z) => z === gateZone.id).length;
      if (inZone > gateZone.capacity) throw new MoveRoutingError(`The gate zone holds ${gateZone.capacity} ions and this plan put ${inZone} in it.`, { illegal: true });
      ops.push({ ...op, meta: { ...(op.meta || {}), zone: gateZone.id } });
      ns += profile.gateNs;
    } else {
      // atoms: move b next to a, taking the shortest path to a free site within the Rydberg radius
      const want = freeSiteNear(profile, positions, a, b);
      if (want) {
        const from = positions[b];
        const steps = distance(from, want);
        moves.push({ kind: 'atom-move', qubit: b, from: { ...from }, to: { ...want }, sites: steps, ns: steps * profile.moveNs });
        positions[b] = want; ns += steps * profile.moveNs;
      }
      if (distance(positions[a], positions[b]) > profile.rydbergRadius) {
        throw new MoveRoutingError(`No free site within the Rydberg radius of qubit ${a} for qubit ${b}: this circuit cannot be run on a ${profile.rows}×${profile.cols} grid without reloading.`, { illegal: true });
      }
      ops.push({ ...op, meta: { ...(op.meta || {}), site: { ...positions[a] }, partner: { ...positions[b] } } });
      ns += profile.gateNs;
    }
  }

  const plan = {
    profile: { id: profile.id, kind: profile.kind, family: profile.family, note: profile.note },
    moves, ops, ns, positions,
    circuit: { ...c.toJSON(), ops },
    legal: true,
    reading: `${moves.length} ${profile.kind === 'shuttle' ? 'shuttle' : 'atom'} move(s) for ${c.ops.filter((o) => (o.qubits || []).length + (o.controls || []).length === 2).length} two-qubit gate(s) on the ${profile.id} model, ${(ns / 1e6).toFixed(2)} ms in all. ${profile.note}`,
  };
  const problems = validateMoves(plan, profile);
  if (problems.length) throw new MoveRoutingError(`This plan breaks its own move model: ${problems.join('; ')}`, { illegal: true, problems });
  return plan;
}

/** Check a plan against the model it claims to follow. Returns the problems, empty when legal. */
export function validateMoves(plan, profile) {
  const model = profile || MOVE_PROFILES[plan.profile && plan.profile.id];
  if (!model) return ['there is no model to check this plan against'];
  const problems = [];
  if (model.kind === 'shuttle') {
    const ids = new Set(model.zones.map((z) => z.id));
    const links = new Set(model.adjacency.flatMap(([x, y]) => [`${x}>${y}`, `${y}>${x}`]));
    for (const m of plan.moves) {
      if (m.kind !== 'shuttle') problems.push(`a ${m.kind} move has no meaning in a trap`);
      if (!ids.has(m.from) || !ids.has(m.to)) problems.push(`a shuttle between unknown zones (${m.from} → ${m.to})`);
      else if (!links.has(`${m.from}>${m.to}`)) problems.push(`a shuttle between zones that are not adjacent (${m.from} → ${m.to})`);
      if (m.ns !== model.shuttleNs) problems.push(`a shuttle timed at ${m.ns} ns where the model says ${model.shuttleNs} ns`);
    }
  } else {
    const inside = (p) => p && p.row >= 0 && p.row < model.rows && p.col >= 0 && p.col < model.cols;
    for (const m of plan.moves) {
      if (m.kind !== 'atom-move') problems.push(`a ${m.kind} move has no meaning on a tweezer grid`);
      if (!inside(m.from) || !inside(m.to)) problems.push(`a move off the ${model.rows}×${model.cols} grid (${JSON.stringify(m.from)} → ${JSON.stringify(m.to)})`);
      if (m.sites !== Math.max(Math.abs(m.from.row - m.to.row), Math.abs(m.from.col - m.to.col))) problems.push('a move whose step count does not match its distance');
    }
  }
  return problems;
}

/** A free site within the Rydberg radius of qubit `a`, or null when `b` is already close enough. */
function freeSiteNear(profile, positions, a, b) {
  const home = positions[a];
  if (distance(home, positions[b]) <= profile.rydbergRadius) return null;
  const taken = new Set(positions.filter((_, q) => q !== b).map((p) => `${p.row},${p.col}`));
  const options = [];
  for (let dr = -profile.rydbergRadius; dr <= profile.rydbergRadius; dr++) {
    for (let dc = -profile.rydbergRadius; dc <= profile.rydbergRadius; dc++) {
      if (dr === 0 && dc === 0) continue;
      const site = { row: home.row + dr, col: home.col + dc };
      if (site.row < 0 || site.col < 0 || site.row >= profile.rows || site.col >= profile.cols) continue;
      if (profile.crossingAllowed === false && taken.has(`${site.row},${site.col}`)) continue;
      options.push(site);
    }
  }
  if (!options.length) return null;
  options.sort((x, y) => distance(positions[b], x) - distance(positions[b], y));
  return options[0];
}

/** What a plan costs, next to the SWAP routing the same circuit would need on a fixed-coupler chip. */
export function compareWithSwaps(plan, swapCount, swapNs = 500) {
  const moveNs = plan.moves.reduce((sum, m) => sum + m.ns, 0);
  return {
    moves: plan.moves.length, moveNs, swapCount, swapNs: swapCount * swapNs,
    reading: `${plan.moves.length} move(s) costing ${(moveNs / 1e6).toFixed(2)} ms of motion, against ${swapCount} SWAP(s) a fixed-coupler chip would need. The two are not interchangeable: moves cost time and no gate error, SWAPs cost three entangling gates each.`,
  };
}
