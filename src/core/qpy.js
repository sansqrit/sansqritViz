/**
 * src/core/qpy.js — reading Qiskit's QPY container, as far as it can be read honestly.
 *
 * QPY is Qiskit's own binary circuit format. Its outer structure is documented and
 * fixed-width, so a file's header can be read without Qiskit: the magic bytes, the
 * format version, the Qiskit version that wrote it, how many programs it holds, and
 * then each program's header — name, global phase, qubit and clbit counts, how many
 * instructions and registers it declares. That is what this module does, and it is
 * all it claims to do.
 *
 * WHAT THIS IS NOT
 *
 *   • It does not decode instructions. The instruction payload refers to custom
 *     definitions, parameter expression trees and pickled Python objects, and a
 *     half-right decoder would hand you a circuit that is quietly wrong.
 *   • It does not write QPY. Writing a file that Qiskit will load cannot be
 *     verified here — Qiskit is not installed in this project and the engine takes
 *     no dependencies — so `dumpQpy` refuses and points at QASM 3 instead.
 *   • Nothing here has been checked against a file Qiskit itself produced. The
 *     layout follows the published format description; `readQpy` will tell you so
 *     in `provenance`, and the coverage sheet records this row as partial for that
 *     reason.
 *
 * What it is good for: telling a user what they just dropped on the page — "this is
 * QPY 13 written by Qiskit 1.2.4, holding one 27-qubit circuit called 'ansatz' with
 * 412 instructions" — and saying clearly, by version, when a file is too new to read.
 *
 * Isomorphic: runs in the browser and in Node (takes bytes, not paths).
 */

export class QpyError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'QpyError'; Object.assign(this, data); }
}

/** The file starts with these six bytes. */
export const MAGIC = 'QISKIT';

/**
 * Format versions whose *header* layout this reader knows.
 *
 * Version 1 wrote 2-byte Qiskit version fields and no symengine/standalone flags;
 * from version 2 the file header is the 10-byte struct below. Versions after
 * `KNOWN.max` are refused by number rather than guessed at.
 */
export const KNOWN = { min: 1, max: 13 };

const td = new TextDecoder('utf-8');

function view(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return { u8, dv: new DataView(u8.buffer, u8.byteOffset, u8.byteLength) };
}

function need(u8, offset, length, what) {
  if (offset + length > u8.length) throw new QpyError(`This file ends in the middle of ${what}: it has ${u8.length} bytes and ${what} needs ${offset + length}.`, { truncated: true, at: offset });
}

/**
 * Read a QPY file's headers.
 *
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {{version: number, writtenBy: string, programs: object[], readable: boolean, provenance: string}}
 */
export function readQpy(bytes) {
  const { u8, dv } = view(bytes);
  need(u8, 0, 6, 'the QPY magic bytes');
  const magic = td.decode(u8.subarray(0, 6));
  if (magic !== MAGIC) {
    throw new QpyError(`This is not a QPY file: it starts with ${JSON.stringify(magic)} rather than "${MAGIC}".`, { magic });
  }
  need(u8, 6, 1, 'the QPY version byte');
  const version = dv.getUint8(6);
  if (version < KNOWN.min) throw new QpyError(`QPY version ${version} is not a version this reader knows (it knows ${KNOWN.min} to ${KNOWN.max}).`, { version });
  if (version > KNOWN.max) {
    throw new QpyError(
      `This file is QPY version ${version}, and this reader knows up to ${KNOWN.max}. Rather than guess at a layout it has not seen, it stops here: export the circuit as QASM 3 from the Qiskit side, or open it with a Qiskit new enough to have written it.`,
      { version, tooNew: true },
    );
  }
  // file header: major, minor, patch (u8 each from v2; u16 in v1), then a u64 program count
  let offset = 7, writtenBy, programCount;
  if (version === 1) {
    need(u8, offset, 6 + 8, 'the version-1 file header');
    writtenBy = `${dv.getUint16(offset, false)}.${dv.getUint16(offset + 2, false)}.${dv.getUint16(offset + 4, false)}`;
    offset += 6;
  } else {
    need(u8, offset, 3 + 8, 'the file header');
    writtenBy = `${dv.getUint8(offset)}.${dv.getUint8(offset + 1)}.${dv.getUint8(offset + 2)}`;
    offset += 3;
  }
  const count = dv.getBigUint64(offset, false);
  offset += 8;
  if (count > 4096n) throw new QpyError(`This file says it holds ${count} programs, which is not a number a QPY file plausibly holds: it is probably not QPY, or it is damaged.`, { programs: Number(count) });
  programCount = Number(count);
  if (version >= 11) { need(u8, offset, 1, 'the symbolic-expression encoding byte'); offset += 1; }

  const programs = [];
  let bodyReadable = true;
  for (let i = 0; i < programCount; i++) {
    try { const head = readProgramHeader(u8, dv, offset, version); programs.push(head.program); offset = head.offset; bodyReadable = false; break; }
    catch (e) {
      if (e instanceof QpyError && e.truncated) throw e;
      throw e;
    }
  }

  return {
    version, writtenBy, programCount, programs,
    readable: true,
    bodyRead: false,
    provenance: 'Headers read from the published QPY layout. This reader has never been checked against a file Qiskit itself wrote, and it does not decode instructions; treat the counts as what the file declares, not as a loaded circuit.',
    reading: `QPY version ${version}, written by Qiskit ${writtenBy}, holding ${programCount} program${programCount === 1 ? '' : 's'}${programs.length ? `: ${programs.map((p) => `"${p.name}" on ${p.qubits} qubit(s) with ${p.instructions} instruction(s)`).join('; ')}` : ''}.`,
  };
}

/** The CIRCUIT_HEADER struct, which is fixed-width in every version this reader knows. */
function readProgramHeader(u8, dv, offset, version) {
  // name length (u16), global phase, qubits (u32), clbits (u32), metadata length (u64),
  // registers (u32), instructions (u64) — the global phase is a double from v2, a float from v1
  need(u8, offset, 2, 'a program name length');
  const nameLength = dv.getUint16(offset, false);
  offset += 2;
  let phase;
  if (version === 1) { need(u8, offset, 8, 'a global phase'); phase = dv.getFloat64(offset, false); offset += 8; }
  else {
    need(u8, offset, 1, 'a global-phase type tag');
    const tag = String.fromCharCode(dv.getUint8(offset)); offset += 1;
    if (tag === 'f') { need(u8, offset, 8, 'a global phase'); phase = dv.getFloat64(offset, false); offset += 8; }
    else if (tag === 'i') { need(u8, offset, 4, 'a global phase'); phase = dv.getInt32(offset, false); offset += 4; }
    else { phase = null; }   // a parameter expression: not decoded here
  }
  need(u8, offset, 4 + 4 + 8 + 4 + 8, 'a circuit header');
  const qubits = dv.getUint32(offset, false);
  const clbits = dv.getUint32(offset + 4, false);
  const metadataLength = Number(dv.getBigUint64(offset + 8, false));
  const registers = dv.getUint32(offset + 16, false);
  const instructions = Number(dv.getBigUint64(offset + 20, false));
  offset += 28;
  need(u8, offset, nameLength, 'a program name');
  const name = td.decode(u8.subarray(offset, offset + nameLength));
  offset += nameLength;
  let metadata = null;
  if (metadataLength) {
    need(u8, offset, metadataLength, 'a program metadata block');
    const text = td.decode(u8.subarray(offset, offset + metadataLength));
    try { metadata = JSON.parse(text); } catch { metadata = { raw: text.slice(0, 200) }; }
    offset += metadataLength;
  }
  return { program: { name, phase, qubits, clbits, registers, instructions, metadata }, offset };
}

/** Writing QPY is refused, with the reason and the alternative. */
export function dumpQpy() {
  throw new QpyError(
    'This project does not write QPY. A QPY file is only useful if Qiskit loads it, and that cannot be checked here: Qiskit is not installed and the engine takes no dependencies, so a file written from the format description alone would be a guess dressed as an export. Export OPENQASM 3 instead (exporters.js), which this project does round-trip against its own reader, and let Qiskit read that.',
    { refused: true, instead: 'qasm3' },
  );
}

/** Build the bytes of a minimal QPY header, for testing a reader against a known layout. */
export function qpyHeaderBytes({ version = 13, writtenBy = [1, 2, 4], programs = [] } = {}) {
  const parts = [];
  const enc = new TextEncoder();
  const head = new Uint8Array(6 + 1 + 3 + 8 + (version >= 11 ? 1 : 0));
  head.set(enc.encode(MAGIC), 0);
  const hv = new DataView(head.buffer);
  hv.setUint8(6, version);
  hv.setUint8(7, writtenBy[0]); hv.setUint8(8, writtenBy[1]); hv.setUint8(9, writtenBy[2]);
  hv.setBigUint64(10, BigInt(programs.length), false);
  if (version >= 11) hv.setUint8(18, 'e'.charCodeAt(0));
  parts.push(head);
  for (const p of programs) {
    const name = enc.encode(p.name ?? 'circuit');
    const metadata = enc.encode(JSON.stringify(p.metadata ?? {}));
    const body = new Uint8Array(2 + 1 + 8 + 28 + name.length + metadata.length);
    const bv = new DataView(body.buffer);
    let o = 0;
    bv.setUint16(o, name.length, false); o += 2;
    bv.setUint8(o, 'f'.charCodeAt(0)); o += 1;
    bv.setFloat64(o, p.phase ?? 0, false); o += 8;
    bv.setUint32(o, p.qubits ?? 1, false); o += 4;
    bv.setUint32(o, p.clbits ?? 0, false); o += 4;
    bv.setBigUint64(o, BigInt(metadata.length), false); o += 8;
    bv.setUint32(o, p.registers ?? 0, false); o += 4;
    bv.setBigUint64(o, BigInt(p.instructions ?? 0), false); o += 8;
    body.set(name, o); o += name.length;
    body.set(metadata, o);
    parts.push(body);
  }
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** What a page should say about a .qpy a user drops on it. */
export function describeQpy(bytes) {
  try {
    const read = readQpy(bytes);
    return {
      ok: true, ...read,
      advice: 'Only the headers were read. To work with the circuit itself, export it from Qiskit as OPENQASM 3 and open that here.',
    };
  } catch (e) {
    if (!(e instanceof QpyError)) throw e;
    return { ok: false, error: e.message, tooNew: !!e.tooNew, truncated: !!e.truncated, advice: 'Export the circuit as OPENQASM 3 from Qiskit and open that here instead.' };
  }
}
