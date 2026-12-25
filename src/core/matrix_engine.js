/**
 * src/core/matrix_engine.js — the Matrix Intelligence Core ("MatrixEngine") for Sansqrit Visual.
 *
 * Principle (from the product specification): compile structure once, bind coefficients at
 * run time, pick a compatible representation, enforce resource caps, and never default to a
 * full-system matrix. Reuse is tried largest object first:
 *   workflow (a whole circuit) → block (a local gate pattern) → expression DAG → structural plan → scalar.
 *
 * What is in this file
 *   • CoefficientPalette   exact-byte interning of complex128 scalars (equality check on every hash hit).
 *   • SparseMatrix         canonical sorted COO with optional palette codes, CSR adapter, BigInt ("wide")
 *                          coordinates for dimensions up to 2^500 and beyond.
 *   • MatrixIR (`IR`)      typed expression nodes: MatrixRef, Shape, Index, CoefficientRef, Sum, Product,
 *                          Conjugate, Tensor, Apply, Select, Compose. No string evaluation anywhere.
 *   • plan / bind / evaluate / fingerprint / explainPlan   structure-only plans with separate value binding.
 *   • compileProduct       Gustavson-style symbolic sparse product: shared-index join on k, each term is
 *                          four integers (out row, out col, A slot, B slot).
 *   • compileLocalGate / applyGate / localFormula   position-only local gate kernel on a sparse,
 *                          BigInt-indexed state (register width 1–500, local gates on 1–8 wires).
 *   • MatrixEngine         block library, expression cache, plan cache, numeric result cache, runCircuit.
 *   • SQR1 / SQCSR1 codec and an in-memory content-addressed ChunkStore.
 *   • benchmark            measured comparison against a plain CSR and a plain dense multiply.
 *
 * Honest limits (these are properties of the method, not temporary gaps)
 *   • The technique is symbolic/numeric separation for sparse products (Gustavson). Caching a plan does
 *     not remove arithmetic: a warm plan still performs every multiply-add. On dense or unstructured
 *     inputs a plain CSR or dense kernel is usually faster; `benchmark()` reports whatever it measures.
 *   • A sparse gate does not make a sparse state. m Hadamards on |0…0⟩ reach 2^m basis states; the kernel
 *     raises ResourceLimitExceeded instead of pretending. A 300-wire GHZ run demonstrates large-index
 *     handling for a structured state only, not general 300-qubit simulation.
 *   • Palette (dictionary) storage is small only when values repeat. With unique random values it saves
 *     nothing and the statistics say so (bytesSaved can be negative).
 *   • Arithmetic is IEEE complex128. "Exact" below means bit-exact reuse of complex128 bytes, not exact
 *     algebra. Nothing is pruned: only amplitudes that are exactly 0+0i are dropped from sparse states.
 *   • SHA-256 digests detect corruption; they are not signatures.
 *
 * Differences from the Python reference (`sansqrit.matrix_engine`, `matrix_a16`, `matrix_a18`, `matrix_a20`)
 *   • Local wire order follows this code base (gates.js): wires[j] is local bit j (least significant
 *     first). The Python `LocalFormula` uses the first wire as the local most-significant bit.
 *   • SQR1 rows and SQCSR1 manifests use the Python byte layout. A scratch copy of the reference's pure
 *     encoding functions produced the vectors pinned in tests/core/matrix.test.js; the Python package
 *     itself and its SQLite store were not executed, and the single-buffer "SQCB" bundle written by
 *     `encodeSQCSR1().bytes` is a JS-only container (the reference keeps chunks in SQLite).
 *   • Persistence is in memory only (no SQLite / Parquet). Plan fingerprints are not interchangeable
 *     with the Python ones (different canonical payload).
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';
import { GATES, gateDef, resolveOp, opMatrix } from './gates.js';
import { rng } from './linalg.js';
import { Sha256, sha256, toHex, fromHex, utf8 } from './sha256.js';

// ── constants, caps, errors ──────────────────────────────────────────────────

/** Semantic version of the plan templates. Part of every fingerprint: a change invalidates plan reuse. */
export const TEMPLATE_VERSION = 'sansqrit.matrix-engine.js/1';

/** Widest register the local gate kernel accepts, and the widest local gate. */
export const MAX_WIDTH = 500;
export const MAX_LOCAL_WIRES = 8;

/**
 * Default resource caps (conservative; the Python reference uses the same orders of magnitude).
 *   maxPositions  input / output positions of one operation: sparse-state support, operand and result nnz.
 *   maxTerms      planned products (candidate multiply-add terms) of one structural plan.
 *   maxBytes      modelled numeric buffers of one operation (plans, dense materialisation, encoded payloads).
 *   maxMs         elapsed wall-clock time of one call (checked cooperatively inside loops).
 *   maxWork       charged multiply-adds of one kernel application or numeric evaluation.
 */
export const DEFAULT_CAPS = Object.freeze({
  maxPositions: 100_000,
  maxTerms: 250_000,
  maxBytes: 64 * 1024 * 1024,
  maxMs: 10_000,
  maxWork: 5_000_000,
});

/** Base class of every error thrown by the matrix engine. `code` mirrors the Python error codes. */
export class MatrixEngineError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = new.target.name;
    this.code = 'SQ-000';
    this.details = details;
  }
}

/** Input failed validation (shape, range, non-finite value, malformed encoding). */
export class ValidationError extends MatrixEngineError {
  constructor(message, details) { super(message, details); this.code = 'SQ-200'; }
}

/** Values were bound to a plan whose structural pattern they do not match: recompile the plan. */
export class PatternMismatchError extends ValidationError {
  constructor(message, details) { super(message, details); this.code = 'SQ-210'; }
}

/** A stored chunk, manifest or bundle does not match its SHA-256 digest (corruption or tampering). */
export class IntegrityError extends ValidationError {
  constructor(message, details) { super(message, details); this.code = 'SQ-220'; }
}

/**
 * A cap would be exceeded. Raised before (or instead of) unsafe expansion; never a partial result.
 * Fields: `cap` (which cap), `limit`, `estimate` (what was predicted or reached) and `alternatives`
 * (representations or settings to use instead). A refusal is a safety pass, not a successful run.
 */
export class ResourceLimitExceeded extends MatrixEngineError {
  constructor(message, { cap, limit, estimate, alternatives = [] } = {}) {
    super(message, { cap, limit, estimate, alternatives });
    this.code = 'SQ-400';
    this.cap = cap; this.limit = limit; this.estimate = estimate; this.alternatives = alternatives;
  }
}

function limitError(what, cap, limit, estimate, alternatives) {
  const est = typeof estimate === 'object' && estimate !== null ? JSON.stringify(estimate, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) : String(estimate);
  return new ResourceLimitExceeded(
    `${what}: exceeds ${cap} = ${limit} (estimate ${est}). Use instead: ${alternatives.join('; ')}.`,
    { cap, limit, estimate, alternatives });
}

function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); }

/** Merge user caps over the defaults and validate them. */
export function resolveCaps(caps = {}) {
  const out = { ...DEFAULT_CAPS };
  for (const key of Object.keys(DEFAULT_CAPS)) {
    if (caps && caps[key] !== undefined) {
      if (!(typeof caps[key] === 'number' && caps[key] > 0)) throw new ValidationError(`cap ${key} must be a positive number`);
      out[key] = caps[key];
    }
  }
  return out;
}

function makeDeadline(caps, what) {
  const t0 = now();
  return {
    t0,
    check() {
      const el = now() - t0;
      if (el > caps.maxMs) throw limitError(`${what} ran out of time`, 'maxMs', caps.maxMs, { elapsedMs: Math.round(el) }, ['select fewer outputs', 'raise caps.maxMs explicitly', 'a dense or CSR kernel for feasible sizes']);
    },
  };
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Little-endian IEEE-754 bytes of a Float64Array (a view on little-endian hosts, a copy otherwise). */
function f64Bytes(arr) {
  if (LITTLE_ENDIAN) return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  const out = new Uint8Array(arr.length * 8), dv = new DataView(out.buffer);
  for (let i = 0; i < arr.length; i++) dv.setFloat64(8 * i, arr[i], true);
  return out;
}

function bitLength(n) {
  if (typeof n === 'bigint') return n === 0n ? 0 : n.toString(2).length;
  if (n < 2 ** 31) return n === 0 ? 0 : 32 - Math.clz32(n);
  return BigInt(n).toString(2).length;
}
/** Bits needed to write n, at least 1 (the Python reference's `_bits`). */
function bitsFor(n) { return Math.max(1, bitLength(n)); }

// ── coefficient palette ──────────────────────────────────────────────────────

const SCRATCH_F64 = new Float64Array(2);
const SCRATCH_U32 = new Uint32Array(SCRATCH_F64.buffer);

/**
 * Exact-byte interning of complex128 scalars.
 *
 * Two scalars share an id only when all 16 IEEE-754 bytes are identical, so +0 and −0 are different
 * entries and 0.1+0.2 is not 0.3. The hash only selects a bucket: every hash hit is followed by a full
 * bitwise comparison. NaN and ±Infinity are rejected.
 */
export class CoefficientPalette {
  constructor() { this.clear(); }

  /** Forget every entry and reset the counters. */
  clear() {
    this._vals = new Float64Array(64);
    this._words = new Uint32Array(this._vals.buffer);
    this._n = 0;
    this._buckets = new Map();
    this._refs = 0; this._hashHits = 0; this._eqChecks = 0; this._collisions = 0;
  }

  /** Number of distinct scalars. */
  get size() { return this._n; }

  /** Intern re + i·im and return its integer id. Throws ValidationError on NaN / Infinity. */
  intern(re, im = 0) {
    if (!Number.isFinite(re) || !Number.isFinite(im)) throw new ValidationError(`non-finite coefficient (${re}, ${im}) rejected by the palette`);
    SCRATCH_F64[0] = re; SCRATCH_F64[1] = im;
    const w0 = SCRATCH_U32[0], w1 = SCRATCH_U32[1], w2 = SCRATCH_U32[2], w3 = SCRATCH_U32[3];
    let h = Math.imul(w0 ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(w1 ^ 0x7f4a7c15, 0xc2b2ae35);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) ^ Math.imul(w2 ^ 0x165667b1, 0x27d4eb2f) ^ Math.imul(w3 ^ 0x61c88647, 0x9e3779b1);
    h ^= h >>> 13;
    this._refs++;
    const bucket = this._buckets.get(h);
    const words = this._words;
    if (bucket !== undefined) {
      this._hashHits++;
      if (typeof bucket === 'number') {
        this._eqChecks++;
        const o = 4 * bucket;
        if (words[o] === w0 && words[o + 1] === w1 && words[o + 2] === w2 && words[o + 3] === w3) return bucket;
      } else {
        for (const id of bucket) {
          this._eqChecks++;
          const o = 4 * id;
          if (words[o] === w0 && words[o + 1] === w1 && words[o + 2] === w2 && words[o + 3] === w3) return id;
        }
      }
      this._collisions++;
    }
    const id = this._n++;
    if (2 * this._n > this._vals.length) {
      const grown = new Float64Array(this._vals.length * 2);
      grown.set(this._vals);
      this._vals = grown; this._words = new Uint32Array(grown.buffer);
    }
    this._vals[2 * id] = re; this._vals[2 * id + 1] = im;
    if (bucket === undefined) this._buckets.set(h, id);
    else if (typeof bucket === 'number') this._buckets.set(h, [bucket, id]);
    else bucket.push(id);
    return id;
  }

  /** Scalar of an id as [re, im]. */
  get(id) {
    if (!Number.isInteger(id) || id < 0 || id >= this._n) throw new ValidationError(`palette id ${id} out of range`);
    return [this._vals[2 * id], this._vals[2 * id + 1]];
  }

  /** The 16 canonical little-endian complex128 bytes of an id. */
  bytesOf(id) {
    const [re, im] = this.get(id);
    const out = new Uint8Array(16), dv = new DataView(out.buffer);
    dv.setFloat64(0, re, true); dv.setFloat64(8, im, true);
    return out;
  }

  /**
   * Counters. `references` counts intern() calls over the palette's lifetime. `codedBytes` is the size
   * of dictionary + bit-packed ids for those references, `denseBytes` is 16 bytes per reference, and
   * `bytesSaved` is their difference — negative when values do not repeat.
   */
  stats() {
    const entries = this._n, references = this._refs;
    const codeBits = bitsFor(Math.max(0, entries - 1));
    const codedBytes = 16 * entries + Math.ceil((references * codeBits) / 8);
    const denseBytes = 16 * references;
    return {
      entries, references, hashHits: this._hashHits, equalityChecks: this._eqChecks, hashCollisions: this._collisions,
      dictionaryBytes: 16 * entries, codeBits, codedBytes, denseBytes, bytesSaved: denseBytes - codedBytes,
      dedupRatio: entries ? references / entries : 0,
    };
  }
}

// ── coordinates and shapes ───────────────────────────────────────────────────

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function normDim(n, what = 'dimension') {
  if (typeof n === 'bigint') {
    if (n <= 0n) throw new ValidationError(`${what} must be positive`);
    return n <= MAX_SAFE_BIG ? Number(n) : n;
  }
  if (!Number.isSafeInteger(n) || n <= 0) throw new ValidationError(`${what} must be a positive integer (use BigInt above 2^53)`);
  return n;
}
function normShape(shape) {
  if (!shape || shape.length !== 2) throw new ValidationError('shape must be [rows, cols]');
  return [normDim(shape[0], 'row count'), normDim(shape[1], 'column count')];
}
function isWide(shape) { return typeof shape[0] === 'bigint' || typeof shape[1] === 'bigint'; }
function sameDim(a, b) { return typeof a === typeof b ? a === b : BigInt(a) === BigInt(b); }
function sameShape(a, b) { return sameDim(a[0], b[0]) && sameDim(a[1], b[1]); }
function mulDim(a, b) { return normDim(BigInt(a) * BigInt(b)); }
function jsonDim(x) { return typeof x === 'bigint' ? x.toString() : x; }
function shapeText(shape) { return `${shape[0]}x${shape[1]}`; }
function cmpCoord(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** Returns a function that validates a coordinate against `limit` and converts it to the matrix mode. */
function coordChecker(wide, limit, what) {
  const big = BigInt(limit);
  return (x) => {
    if (typeof x === 'bigint') {
      if (x < 0n || x >= big) throw new ValidationError(`${what} ${x} out of range (0..${big - 1n})`);
      return wide ? x : Number(x);
    }
    if (!Number.isSafeInteger(x) || x < 0) throw new ValidationError(`${what} ${x} is not a non-negative integer`);
    if (wide) { const b = BigInt(x); if (b >= big) throw new ValidationError(`${what} ${x} out of range`); return b; }
    if (x >= limit) throw new ValidationError(`${what} ${x} out of range (0..${limit - 1})`);
    return x;
  };
}

function computePatternKey(shape, rows, cols, wide) {
  const sha = new Sha256().update(`SQPAT1|${shape[0]}|${shape[1]}|${rows.length}|`);
  const n = rows.length;
  if (wide) return sha.update(rows.join(',')).update('|').update(cols.join(',')).hex();
  const small = shape[0] <= 0xffffffff && shape[1] <= 0xffffffff;
  if (small && LITTLE_ENDIAN) {
    const buf = new Uint32Array(2 * n);
    for (let i = 0; i < n; i++) { buf[2 * i] = rows[i]; buf[2 * i + 1] = cols[i]; }
    return sha.update('u32|').update(new Uint8Array(buf.buffer)).hex();
  }
  const out = new Uint8Array(16 * n), dv = new DataView(out.buffer);
  for (let i = 0; i < n; i++) { dv.setFloat64(16 * i, rows[i], true); dv.setFloat64(16 * i + 8, cols[i], true); }
  if (small) {
    // same bytes as the Uint32 path so the key does not depend on host endianness
    const b32 = new Uint8Array(8 * n), d32 = new DataView(b32.buffer);
    for (let i = 0; i < n; i++) { d32.setUint32(8 * i, rows[i], true); d32.setUint32(8 * i + 4, cols[i], true); }
    return sha.update('u32|').update(b32).hex();
  }
  return sha.update('f64|').update(out).hex();
}

/**
 * A structural sparsity pattern: shape plus sorted (row, col) positions, no values.
 * `patternKey` is the SHA-256 of the canonical structure (shape + sorted positions).
 */
export class Pattern {
  constructor(shape, rows, cols, key = null) {
    this.shape = shape; this.wide = isWide(shape); this.rows = rows; this.cols = cols; this._patternKey = key;
  }
  get nnz() { return this.rows.length; }
  get patternKey() {
    if (!this._patternKey) this._patternKey = computePatternKey(this.shape, this.rows, this.cols, this.wide);
    return this._patternKey;
  }
  /** Build a validated pattern from unsorted positions [[row, col], …]. */
  static from(shape, positions) {
    return SparseMatrix.fromTriplets(shape, positions.map(([i, j]) => [i, j, 1, 0]), { zeros: 'keep' }).pattern;
  }
}

function patternOf(x) {
  if (x instanceof SparseMatrix) return x.pattern;
  if (x instanceof Pattern) return x;
  if (x && x.shape && Array.isArray(x.positions)) return Pattern.from(x.shape, x.positions);
  throw new ValidationError('expected a SparseMatrix, a Pattern or {shape, positions}');
}

// ── sparse matrices ──────────────────────────────────────────────────────────

function readValues(values, n, what) {
  let out;
  if (values instanceof Float64Array) {
    if (values.length !== 2 * n) throw new PatternMismatchError(`${what}: expected ${n} coefficient slots (${2 * n} numbers), got ${values.length / 2}`);
    out = values;
  } else {
    if (!Array.isArray(values) || values.length !== n) throw new PatternMismatchError(`${what}: expected ${n} coefficient slots, got ${values && values.length}`);
    out = new Float64Array(2 * n);
    for (let i = 0; i < n; i++) {
      const v = values[i];
      if (typeof v === 'number') out[2 * i] = v; else { out[2 * i] = v[0]; out[2 * i + 1] = v[1] || 0; }
    }
  }
  for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i])) throw new ValidationError(`${what}: non-finite coefficient at slot ${i >> 1}`);
  return out;
}

/**
 * Canonical sparse matrix: positions sorted row-major and unique, complex128 values in slot order
 * (`vals`, interleaved re/im). Slots may hold explicit zeros when built with `zeros: 'keep'` — a
 * zero-valued slot is still part of the pattern and can be rebound to a non-zero value later.
 * When a palette is supplied the values are also palette-coded (`codes`, one id per slot).
 * Matrices whose dimension exceeds 2^53−1 are "wide": every coordinate is then a BigInt.
 *
 * Note: the decoded `vals` array is kept next to the codes for kernel speed, so palette coding in
 * this port reduces the stored / transmitted size (see `storageBytes()`), not process memory.
 */
export class SparseMatrix {
  /** Use the static constructors; they validate and canonicalise. */
  constructor(shape, rows, cols, vals, patternKey = null) {
    this.shape = shape; this.wide = isWide(shape);
    this.rows = rows; this.cols = cols; this.vals = vals;
    this.palette = null; this.codes = null;
    this._pattern = new Pattern(shape, rows, cols, patternKey);
    this._valueDigest = null;
  }

  /** Number of stored slots (explicit zeros included). */
  get nnz() { return this.rows.length; }
  /** The structural pattern (shares the coordinate arrays). */
  get pattern() { return this._pattern; }
  /** SHA-256 of shape + sorted positions. Independent of the values. */
  get patternKey() { return this._pattern.patternKey; }
  /** SHA-256 of the canonical little-endian value bytes in slot order. Independent of the positions. */
  get valueDigest() {
    if (!this._valueDigest) this._valueDigest = new Sha256().update('SQVAL1|c16le|').update(f64Bytes(this.vals)).hex();
    return this._valueDigest;
  }

  /**
   * Build from triplets [[row, col, re, im?] | [row, col, [re, im]], …] in any order.
   * opts.zeros: 'drop' (default; exact zeros are structural zeros) | 'keep' (retain zero-valued slots).
   * opts.duplicates: 'error' (default) | 'sum' (deterministic: summed in input order).
   * opts.palette: a CoefficientPalette to code the values with.
   */
  static fromTriplets(shape, triplets, opts = {}) {
    const { palette = null, zeros = 'drop', duplicates = 'error' } = opts;
    if (zeros !== 'drop' && zeros !== 'keep') throw new ValidationError("zeros must be 'drop' or 'keep'");
    if (duplicates !== 'error' && duplicates !== 'sum') throw new ValidationError("duplicates must be 'error' or 'sum'");
    const sh = normShape(shape), wide = isWide(sh);
    const rowIn = coordChecker(wide, sh[0], 'row'), colIn = coordChecker(wide, sh[1], 'column');
    const n = triplets.length;
    const ri = new Array(n), ci = new Array(n), v = new Float64Array(2 * n);
    for (let t = 0; t < n; t++) {
      const tr = triplets[t];
      let re, im;
      if (Array.isArray(tr[2])) { re = tr[2][0]; im = tr[2][1] || 0; } else { re = tr[2]; im = tr[3] || 0; }
      if (!Number.isFinite(re) || !Number.isFinite(im)) throw new ValidationError(`non-finite entry at (${tr[0]}, ${tr[1]})`);
      ri[t] = rowIn(tr[0]); ci[t] = colIn(tr[1]); v[2 * t] = re; v[2 * t + 1] = im;
    }
    const order = Array.from({ length: n }, (_, i) => i);
    order.sort((a, b) => cmpCoord(ri[a], ri[b]) || cmpCoord(ci[a], ci[b]) || a - b);
    const rows = [], cols = [], vr = [], vi = [];
    for (let p = 0; p < n; p++) {
      const t = order[p], last = rows.length - 1;
      if (last >= 0 && rows[last] === ri[t] && cols[last] === ci[t]) {
        if (duplicates === 'error') throw new ValidationError(`duplicate entry at (${ri[t]}, ${ci[t]})`);
        vr[last] += v[2 * t]; vi[last] += v[2 * t + 1];
      } else { rows.push(ri[t]); cols.push(ci[t]); vr.push(v[2 * t]); vi.push(v[2 * t + 1]); }
    }
    return SparseMatrix._finish(sh, rows, cols, vr, vi, zeros, palette);
  }

  static _finish(sh, rows, cols, vr, vi, zeros, palette) {
    let R = rows, C = cols, n = rows.length;
    if (zeros === 'drop') {
      R = []; C = [];
      const kr = [], ki = [];
      for (let s = 0; s < n; s++) if (vr[s] !== 0 || vi[s] !== 0) { R.push(rows[s]); C.push(cols[s]); kr.push(vr[s]); ki.push(vi[s]); }
      vr = kr; vi = ki; n = R.length;
    }
    const vals = new Float64Array(2 * n);
    for (let s = 0; s < n; s++) {
      if (!Number.isFinite(vr[s]) || !Number.isFinite(vi[s])) throw new ValidationError('non-finite value after summing duplicates');
      vals[2 * s] = vr[s]; vals[2 * s + 1] = vi[s];
    }
    const m = new SparseMatrix(sh, R, C, vals);
    if (palette) m.encode(palette);
    return m;
  }

  /**
   * Build from a dense row-major interleaved array (linalg.js layout). Square unless opts.rows / opts.cols
   * are given. Exact zeros are structural zeros unless opts.zeros === 'keep'.
   */
  static fromDense(m, opts = {}) {
    const data = m instanceof Float64Array ? m : Float64Array.from(m);
    let { rows, cols } = opts;
    if (rows === undefined && cols === undefined) {
      rows = cols = Math.round(Math.sqrt(data.length / 2));
    } else if (rows === undefined) rows = data.length / 2 / cols; else if (cols === undefined) cols = data.length / 2 / rows;
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1 || 2 * rows * cols !== data.length) throw new ValidationError(`dense data of length ${data.length} is not a ${rows}×${cols} complex matrix`);
    const keep = opts.zeros === 'keep';
    const R = [], C = [], vr = [], vi = [];
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      const re = data[2 * (i * cols + j)], im = data[2 * (i * cols + j) + 1];
      if (!Number.isFinite(re) || !Number.isFinite(im)) throw new ValidationError(`non-finite entry at (${i}, ${j})`);
      if (keep || re !== 0 || im !== 0) { R.push(i); C.push(j); vr.push(re); vi.push(im); }
    }
    return SparseMatrix._finish([rows, cols], R, C, vr, vi, 'keep', opts.palette || null);
  }

  /** Matrix of a gate op on its own qubits (see `opMatrix` in gates.js; numeric params only). */
  static fromGate(op, opts = {}) { return SparseMatrix.fromDense(opMatrix(op), opts); }

  /** Explicit n×n identity. For huge n use `IR.identity(n)`, which stays an implicit rule (i = j). */
  static identity(n, opts = {}) {
    const cap = opts.maxPositions || DEFAULT_CAPS.maxPositions;
    if (typeof normDim(n) === 'bigint' || n > cap) throw limitError(`explicit ${n}×${n} identity`, 'maxPositions', cap, { positions: String(n) }, ['IR.identity(n) keeps the identity implicit (rule i = j)']);
    const idx = Array.from({ length: n }, (_, i) => i);
    const vals = new Float64Array(2 * n);
    for (let i = 0; i < n; i++) vals[2 * i] = 1;
    const m = new SparseMatrix([n, n], idx, idx.slice(), vals);
    if (opts.palette) m.encode(opts.palette);
    return m;
  }

  /** Diagonal matrix from n values (numbers, [re, im] pairs or an interleaved Float64Array). */
  static diagonal(values, opts = {}) {
    const n = values instanceof Float64Array ? values.length / 2 : values.length;
    const v = readValues(values, n, 'diagonal');
    const tr = [];
    for (let i = 0; i < n; i++) tr.push([i, i, v[2 * i], v[2 * i + 1]]);
    return SparseMatrix.fromTriplets([n, n], tr, opts);
  }

  /** Permutation matrix P with P|j⟩ = |perm[j]⟩, i.e. entry (perm[j], j) = 1. */
  static permutation(perm, opts = {}) {
    const n = perm.length, seen = new Uint8Array(n);
    for (const p of perm) { if (!Number.isInteger(p) || p < 0 || p >= n || seen[p]) throw new ValidationError('not a permutation'); seen[p] = 1; }
    return SparseMatrix.fromTriplets([n, n], perm.map((p, j) => [p, j, 1, 0]), opts);
  }

  /** Build from CSR arrays { shape, rowPtr, colIdx, values } (values interleaved re/im). */
  static fromCSR({ shape, rowPtr, colIdx, values }, opts = {}) {
    const tr = [];
    for (let i = 0; i < shape[0]; i++) for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) tr.push([i, colIdx[p], values[2 * p], values[2 * p + 1]]);
    return SparseMatrix.fromTriplets(shape, tr, { zeros: 'keep', ...opts });
  }

  /** Same pattern, new values (zeros allowed). The pattern key is inherited, not recomputed. */
  withValues(values) {
    const v = readValues(values, this.nnz, 'withValues');
    const m = new SparseMatrix(this.shape, this.rows, this.cols, v === values ? Float64Array.from(v) : v);
    m._pattern = this._pattern;
    if (this.palette) m.encode(this.palette);
    return m;
  }

  /** Code the values with a palette (idempotent for the same palette). Returns `this`. */
  encode(palette) {
    if (this.palette === palette && this.codes) return this;
    const codes = new Int32Array(this.nnz);
    for (let s = 0; s < codes.length; s++) codes[s] = palette.intern(this.vals[2 * s], this.vals[2 * s + 1]);
    this.palette = palette; this.codes = codes;
    return this;
  }

  /** Slot index of (i, j), or −1 when the position is not in the pattern. */
  slotOf(i, j) {
    if (this.wide) { i = BigInt(i); j = BigInt(j); } else { i = Number(i); j = Number(j); }
    let lo = 0, hi = this.nnz - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = cmpCoord(this.rows[mid], i) || cmpCoord(this.cols[mid], j);
      if (c === 0) return mid;
      if (c < 0) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  /** Value at (i, j) as [re, im]; [0, 0] for a structural zero. */
  get(i, j) {
    const s = this.slotOf(i, j);
    return s < 0 ? [0, 0] : [this.vals[2 * s], this.vals[2 * s + 1]];
  }

  /** All slots as [row, col, re, im]. */
  entries() {
    const out = [];
    for (let s = 0; s < this.nnz; s++) out.push([this.rows[s], this.cols[s], this.vals[2 * s], this.vals[2 * s + 1]]);
    return out;
  }

  /** Copy without zero-valued slots (the pattern changes when any were present). */
  dropZeros() {
    const R = [], C = [], v = [];
    for (let s = 0; s < this.nnz; s++) if (this.vals[2 * s] !== 0 || this.vals[2 * s + 1] !== 0) { R.push(this.rows[s]); C.push(this.cols[s]); v.push(this.vals[2 * s], this.vals[2 * s + 1]); }
    if (R.length === this.nnz) return this;
    return new SparseMatrix(this.shape, R, C, Float64Array.from(v));
  }

  /** Conjugate transpose. */
  adjoint() {
    return SparseMatrix.fromTriplets([this.shape[1], this.shape[0]], this.entries().map(([i, j, re, im]) => [j, i, re, -im]), { zeros: 'keep', palette: this.palette });
  }

  /** Dense row-major interleaved copy (rows·cols·16 bytes). Refused beyond opts.maxBytes. */
  toDense(opts = {}) {
    const cap = opts.maxBytes || DEFAULT_CAPS.maxBytes;
    const bytes = this.wide ? null : this.shape[0] * this.shape[1] * 16;
    if (bytes === null || bytes > cap) throw limitError(`dense materialisation of a ${shapeText(this.shape)} matrix`, 'maxBytes', cap, { bytes: this.wide ? (BigInt(this.shape[0]) * BigInt(this.shape[1]) * 16n).toString() : bytes }, ['keep the matrix sparse (COO / CSR)', 'evaluate selected entries only']);
    const [, c] = this.shape;
    const out = new Float64Array(bytes / 8);
    for (let s = 0; s < this.nnz; s++) { const o = 2 * (this.rows[s] * c + this.cols[s]); out[o] = this.vals[2 * s]; out[o + 1] = this.vals[2 * s + 1]; }
    return out;
  }

  /** CSR adapter { shape, rowPtr, colIdx, values }. Refused when the row-pointer array does not fit. */
  toCSR(opts = {}) {
    const cap = opts.maxBytes || DEFAULT_CAPS.maxBytes;
    const need = this.wide ? null : 4 * (this.shape[0] + 1) + 20 * this.nnz;
    if (need === null || need > cap || this.shape[0] >= 2 ** 31 || this.shape[1] >= 2 ** 31) throw limitError(`CSR row pointers for ${this.shape[0]} rows`, 'maxBytes', cap, { bytes: need === null ? 'more than 2^53' : need }, ['COO with wide coordinates (this class)', 'SQCSR1 occupied-row manifest']);
    const rowPtr = new Int32Array(this.shape[0] + 1), colIdx = Int32Array.from(this.cols);
    for (let s = 0; s < this.nnz; s++) rowPtr[this.rows[s] + 1]++;
    for (let i = 0; i < this.shape[0]; i++) rowPtr[i + 1] += rowPtr[i];
    return { shape: this.shape.slice(), rowPtr, colIdx, values: Float64Array.from(this.vals) };
  }

  /** Largest |difference| between two matrices of the same shape (missing slots count as zero). */
  maxAbsDiff(other) {
    if (!sameShape(this.shape, other.shape)) return Infinity;
    let worst = 0;
    for (let s = 0; s < this.nnz; s++) { const [re, im] = other.get(this.rows[s], this.cols[s]); worst = Math.max(worst, Math.hypot(this.vals[2 * s] - re, this.vals[2 * s + 1] - im)); }
    for (let s = 0; s < other.nnz; s++) if (this.slotOf(other.rows[s], other.cols[s]) < 0) worst = Math.max(worst, Math.hypot(other.vals[2 * s], other.vals[2 * s + 1]));
    return worst;
  }

  /**
   * Bytes of this matrix under the specification's sizing model (V = 16 value bytes, I = index bytes,
   * H = 64 header bytes, K = nnz): dense R·C·V+H, COO K(V+2I)+H, CSR K(V+I)+(R+1)I+H, and
   * `dictionary` = K·2I + 16·distinct + ⌈K·codeBits/8⌉ + H. Huge values are decimal strings.
   */
  storageBytes() {
    const K = BigInt(this.nnz), R = BigInt(this.shape[0]), C = BigInt(this.shape[1]);
    const maxDim = R > C ? R : C;
    const I = BigInt(Math.max(1, Math.ceil(bitsFor(maxDim - 1n) / 8)));
    const local = new CoefficientPalette();
    for (let s = 0; s < this.nnz; s++) local.intern(this.vals[2 * s], this.vals[2 * s + 1]);
    const codeBits = BigInt(bitsFor(Math.max(0, local.size - 1)));
    const num = (x) => (x <= MAX_SAFE_BIG ? Number(x) : x.toString());
    return {
      indexBytes: Number(I), distinctValues: local.size,
      dense: num(R * C * 16n + 64n), coo: num(K * (16n + 2n * I) + 64n), csr: num(K * (16n + I) + (R + 1n) * I + 64n),
      dictionary: num(K * 2n * I + 16n * BigInt(local.size) + (K * codeBits + 7n) / 8n + 64n),
    };
  }
}

/**
 * Classify a matrix for the planner. Accepts a SparseMatrix or a dense square interleaved array.
 * Returns { kind, isIdentity, square, shape, nnz, explicitZeros, density, maxPerRow, maxPerCol } with
 * kind ∈ 'diagonal' | 'permutation' | 'monomial' | 'dense' | 'sparse':
 *   diagonal     square, every non-zero on the diagonal (isIdentity when all n are exactly 1)
 *   permutation  square, exactly one non-zero per row and column, each exactly 1
 *   monomial     square, exactly one non-zero per row and column (a permutation times a diagonal)
 *   dense        at least half of the entries are non-zero
 *   sparse       everything else
 * Zero-valued slots are ignored (reported as `explicitZeros`).
 */
export function classify(matrix) {
  const m = matrix instanceof SparseMatrix ? matrix : SparseMatrix.fromDense(matrix);
  const square = sameDim(m.shape[0], m.shape[1]);
  let nnz = 0, onDiag = true, allOne = true;
  const perRow = new Map(), perCol = new Map();
  for (let s = 0; s < m.nnz; s++) {
    const re = m.vals[2 * s], im = m.vals[2 * s + 1];
    if (re === 0 && im === 0) continue;
    nnz++;
    if (m.rows[s] !== m.cols[s]) onDiag = false;
    if (re !== 1 || im !== 0) allOne = false;
    perRow.set(m.rows[s], (perRow.get(m.rows[s]) || 0) + 1);
    perCol.set(m.cols[s], (perCol.get(m.cols[s]) || 0) + 1);
  }
  let maxPerRow = 0, maxPerCol = 0;
  for (const c of perRow.values()) maxPerRow = Math.max(maxPerRow, c);
  for (const c of perCol.values()) maxPerCol = Math.max(maxPerCol, c);
  const cells = BigInt(m.shape[0]) * BigInt(m.shape[1]);
  const density = cells <= MAX_SAFE_BIG ? nnz / Number(cells) : 0;
  const full = square && !m.wide && nnz === m.shape[0] && maxPerRow === 1 && maxPerCol === 1;
  let kind;
  if (square && onDiag) kind = 'diagonal';
  else if (full && allOne) kind = 'permutation';
  else if (full) kind = 'monomial';
  else kind = density >= 0.5 ? 'dense' : 'sparse';
  return {
    kind, isIdentity: kind === 'diagonal' && full && allOne, square, shape: m.shape.map(jsonDim), nnz,
    explicitZeros: m.nnz - nnz, density, maxPerRow, maxPerCol,
  };
}

// ── selections ───────────────────────────────────────────────────────────────

function findSlot(rows, cols, i, j) {
  let lo = 0, hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cmpCoord(rows[mid], i) || cmpCoord(cols[mid], j);
    if (c === 0) return mid;
    if (c < 0) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

/**
 * Canonical form of a selected-output request against an output shape. Accepts
 *   [[i, j], …] or { entries: [[i, j], …] }   specific entries
 *   { rows: [...] } / { cols: [...] } / both   whole rows, whole columns, or their intersection
 * and returns { key, json, test(i, j), rowOk(i), count }.
 */
function normSelect(select, shape) {
  if (!select) return null;
  if (select._normalised) return select;
  if (Array.isArray(select)) select = { entries: select };
  const wide = isWide(shape);
  const rowIn = coordChecker(wide, shape[0], 'selected row'), colIn = coordChecker(wide, shape[1], 'selected column');
  const sortedSet = (list, check) => [...new Set(list.map(check))].sort(cmpCoord);
  let rows = null, cols = null, entries = null, key, json, count;
  if (select.entries) {
    if (select.rows || select.cols) throw new ValidationError('select: give either entries or rows/cols, not both');
    entries = new Map();
    for (const pos of select.entries) {
      if (!pos || pos.length !== 2) throw new ValidationError('select: an entry must be [row, col]');
      const r = rowIn(pos[0]), c = colIn(pos[1]);
      if (!entries.has(r)) entries.set(r, new Set());
      entries.get(r).add(c);
    }
    const list = [];
    for (const r of [...entries.keys()].sort(cmpCoord)) for (const c of [...entries.get(r)].sort(cmpCoord)) list.push([r, c]);
    if (!list.length) throw new ValidationError('select: no entries requested');
    key = 'e:' + list.map(([r, c]) => `${r},${c}`).join(';');
    json = { entries: list.map(([r, c]) => [jsonDim(r), jsonDim(c)]) };
    count = list.length;
  } else {
    if (select.rows) rows = new Set(sortedSet(select.rows, rowIn));
    if (select.cols) cols = new Set(sortedSet(select.cols, colIn));
    if (!rows && !cols) throw new ValidationError('select: expected entries, rows or cols');
    key = `r:${rows ? [...rows].join(',') : '*'}|c:${cols ? [...cols].join(',') : '*'}`;
    json = { rows: rows ? [...rows].map(jsonDim) : null, cols: cols ? [...cols].map(jsonDim) : null };
    count = null;
  }
  return {
    _normalised: true, key, json, count,
    rowOk: (i) => (entries ? entries.has(i) : !rows || rows.has(i)),
    test: (i, j) => (entries ? (entries.has(i) && entries.get(i).has(j)) : (!rows || rows.has(i)) && (!cols || cols.has(j))),
  };
}

function needMask(pattern, sel) {
  const mask = new Uint8Array(pattern.nnz);
  for (let s = 0; s < mask.length; s++) if (sel.test(pattern.rows[s], pattern.cols[s])) mask[s] = 1;
  return mask;
}

/** Build the result matrix of an evaluation from structural positions, values and an optional slot mask. */
function resultMatrix(pattern, vals, mask, zeros) {
  const keep = zeros === 'keep';
  if (!mask && keep) { const m = new SparseMatrix(pattern.shape, pattern.rows, pattern.cols, vals); m._pattern = pattern; return m; }
  const R = [], C = [], v = [];
  for (let s = 0; s < pattern.nnz; s++) {
    if (mask && !mask[s]) continue;
    if (!keep && vals[2 * s] === 0 && vals[2 * s + 1] === 0) continue;
    R.push(pattern.rows[s]); C.push(pattern.cols[s]); v.push(vals[2 * s], vals[2 * s + 1]);
  }
  return new SparseMatrix(pattern.shape, R, C, Float64Array.from(v));
}

function assertFinite(vals, what) {
  for (let i = 0; i < vals.length; i++) if (!Number.isFinite(vals[i])) throw new ValidationError(`${what}: non-finite result (overflow) at slot ${i >> 1}`);
}

// ── structural kernels: product, tensor, sum, slot maps ──────────────────────

/**
 * Structure-only plan of C = A·B for two sparsity patterns.
 *
 * Terms are grouped by output slot and, inside a slot, ordered by (A slot, B slot); evaluation adds
 * them in exactly that order, so results are deterministic and no contribution is overwritten.
 * Coefficients are not stored: the same plan evaluates any values bound to the same two patterns.
 */
export class ProductPlan {
  constructor(fields) {
    Object.assign(this, fields);
    this.kind = 'ProductPlan';
    this.version = TEMPLATE_VERSION;
    this._fingerprint = null;
  }

  /** Planned multiply-add terms. */
  get nTerms() { return this.termA.length; }
  /** Structural output positions. */
  get nOut() { return this.outRows.length; }
  /** Modelled bytes of the plan's index arrays. */
  get bytes() { return 12 * this.nTerms + 4 * (this.nOut + 1) + 16 * this.nOut; }

  /** SHA-256 over template version, both shapes, both sorted position sets and the selected outputs. */
  fingerprint() {
    if (!this._fingerprint) this._fingerprint = sha256(`SQPLAN1|product|${this.version}|${shapeText(this.left.shape)}|${shapeText(this.right.shape)}|${this.left.patternKey}|${this.right.patternKey}|${this.select ? this.select.key : ''}`);
    return this._fingerprint;
  }

  /** Iterate the terms as four integers [out row, out col, A slot, B slot]. */
  *terms() {
    for (let o = 0; o < this.nOut; o++) for (let t = this.outStart[o]; t < this.outStart[o + 1]; t++) yield [this.outRows[o], this.outCols[o], this.termA[t], this.termB[t]];
  }

  /** Readable slot expressions keyed "row,col" → "A[i,k]*B[k,j] + …" (bounded by opts.maxTerms). */
  formulas(opts = {}) {
    const cap = opts.maxTerms || 10_000;
    if (this.nTerms > cap) throw limitError('formula display', 'maxTerms', cap, { terms: this.nTerms }, ['explain(i, j) for single entries', 'raise maxTerms']);
    const out = {}, A = this.left, B = this.right;
    for (let o = 0; o < this.nOut; o++) {
      const parts = [];
      for (let t = this.outStart[o]; t < this.outStart[o + 1]; t++) {
        const x = this.termA[t], y = this.termB[t];
        parts.push(`A[${A.rows[x]},${A.cols[x]}]*B[${B.rows[y]},${B.cols[y]}]`);
      }
      out[`${this.outRows[o]},${this.outCols[o]}`] = parts.join(' + ');
    }
    return out;
  }

  /**
   * "Explain C(i, j)": the retained terms of one output entry, with values when a and b are given.
   * status: 'retained' | 'structural_zero' (in range, no term reaches it) | 'outside_plan' (excluded by
   * the plan's selection). This explains the plan; it cannot recover an original circuit from a matrix.
   */
  explain(i, j, a = null, b = null) {
    const wide = isWide(this.shape);
    const r = coordChecker(wide, this.shape[0], 'output row')(i), c = coordChecker(wide, this.shape[1], 'output column')(j);
    const position = [jsonDim(r), jsonDim(c)];
    if (this.select && !this.select.test(r, c)) return { position, status: 'outside_plan', expression: null, terms: [], value: null };
    const o = findSlot(this.outRows, this.outCols, r, c);
    if (o < 0) return { position, status: 'structural_zero', expression: '0', terms: [], value: a && b ? [0, 0] : null };
    if (a) this._check(a, b);
    const A = this.left, B = this.right, terms = [];
    let sr = 0, si = 0;
    for (let t = this.outStart[o]; t < this.outStart[o + 1]; t++) {
      const x = this.termA[t], y = this.termB[t];
      const term = { left: [jsonDim(A.rows[x]), jsonDim(A.cols[x])], right: [jsonDim(B.rows[y]), jsonDim(B.cols[y])], leftSlot: x, rightSlot: y };
      if (a && b) {
        const ar = a.vals[2 * x], ai = a.vals[2 * x + 1], br = b.vals[2 * y], bi = b.vals[2 * y + 1];
        term.leftValue = [ar, ai]; term.rightValue = [br, bi]; term.product = [ar * br - ai * bi, ar * bi + ai * br];
        sr += term.product[0]; si += term.product[1];
      }
      terms.push(term);
    }
    const expression = terms.map(t => `A[${t.left[0]},${t.left[1]}]*B[${t.right[0]},${t.right[1]}]`).join(' + ');
    return { position, status: 'retained', expression, terms, value: a && b ? [sr, si] : null };
  }

  _check(a, b) {
    checkOperand(a, this.left, 'left operand');
    checkOperand(b, this.right, 'right operand');
  }

  /**
   * Numeric phase. Returns the product as a SparseMatrix; opts.select restricts the outputs computed,
   * opts.zeros = 'keep' retains outputs that cancelled to exactly zero (default 'drop').
   * Throws PatternMismatchError when a or b does not have the planned pattern.
   */
  evaluate(a, b, opts = {}) {
    this._check(a, b);
    const mask = opts.select ? needMask(this.pattern, normSelect(opts.select, this.shape)) : null;
    const out = new Float64Array(2 * this.nOut);
    runProduct(this, a.vals, b.vals, mask, out);
    assertFinite(out, 'matrix product');
    return resultMatrix(this.pattern, out, mask, opts.zeros || 'drop');
  }

  /** Values of requested positions as a Map "row,col" → [re, im] (explicit zeros included). */
  selected(a, b, positions) {
    const sel = normSelect(positions, this.shape);
    const m = this.evaluate(a, b, { select: sel, zeros: 'keep' });
    const out = new Map();
    for (const [i, j] of sel.json.entries || []) out.set(`${i},${j}`, m.get(i, j));
    return out;
  }
}

function checkOperand(m, pattern, what) {
  if (!(m instanceof SparseMatrix)) throw new ValidationError(`${what}: expected a SparseMatrix`);
  if (m.pattern === pattern || (m.rows === pattern.rows && m.cols === pattern.cols && sameShape(m.shape, pattern.shape))) return;
  if (!sameShape(m.shape, pattern.shape) || m.nnz !== pattern.nnz || m.patternKey !== pattern.patternKey) {
    throw new PatternMismatchError(`${what}: sparsity pattern differs from the planned structure (${shapeText(m.shape)}, ${m.nnz} slots vs ${shapeText(pattern.shape)}, ${pattern.nnz} slots). Recompile the plan for the new pattern.`);
  }
}

/** Multiply-add loop of a product plan. `need` limits the output slots computed. Returns the work done. */
function runProduct(k, av, bv, need, out) {
  const { termOut, termA, termB, outStart } = k;
  const nT = termA.length;
  if (!need) {
    for (let t = 0; t < nT; t++) {
      const x = 2 * termA[t], y = 2 * termB[t], o = 2 * termOut[t];
      const ar = av[x], ai = av[x + 1], br = bv[y], bi = bv[y + 1];
      out[o] += ar * br - ai * bi; out[o + 1] += ar * bi + ai * br;
    }
    return nT;
  }
  let work = 0;
  for (let o = 0; o < need.length; o++) {
    if (!need[o]) continue;
    let sr = 0, si = 0;
    for (let t = outStart[o]; t < outStart[o + 1]; t++) {
      const x = 2 * termA[t], y = 2 * termB[t];
      const ar = av[x], ai = av[x + 1], br = bv[y], bi = bv[y + 1];
      sr += ar * br - ai * bi; si += ar * bi + ai * br;
    }
    out[2 * o] = sr; out[2 * o + 1] = si;
    work += outStart[o + 1] - outStart[o];
  }
  return work;
}

/**
 * Symbolic phase of a sparse product: join A(i,k) with B(k,j) on the shared index k and create only
 * reachable terms (Python: `compile_product` / `MatrixEngine.plan`). Structure only — no values.
 *
 * @param patternA SparseMatrix | Pattern | {shape, positions}
 * @param patternB SparseMatrix | Pattern | {shape, positions}
 * @param opts { select, caps } — `select` prunes the plan to the requested outputs.
 * @returns {ProductPlan}
 * @throws ValidationError on incompatible shapes; ResourceLimitExceeded (with the exact candidate-term
 *         count as estimate) before any expansion beyond caps.maxTerms / maxPositions / maxBytes.
 */
export function compileProduct(patternA, patternB, opts = {}) {
  const caps = resolveCaps(opts.caps);
  const A = patternOf(patternA), B = patternOf(patternB);
  if (!sameDim(A.shape[1], B.shape[0])) throw new ValidationError(`matrix inner dimensions differ: ${shapeText(A.shape)} · ${shapeText(B.shape)}`);
  const alternatives = ['select specific outputs (compileProduct(a, b, {select}))', 'a CSR or dense multiply for feasible sizes', 'raise the cap explicitly'];
  if (A.nnz > caps.maxPositions || B.nnz > caps.maxPositions) throw limitError('input support of a symbolic product', 'maxPositions', caps.maxPositions, { leftNnz: A.nnz, rightNnz: B.nnz }, alternatives);
  const deadline = makeDeadline(caps, 'symbolic product');
  const shape = [A.shape[0], B.shape[1]];
  const outWide = isWide(shape);
  const sel = normSelect(opts.select, shape);
  const starts = [], ends = [], bRange = new Map();
  for (let y = 0; y < B.nnz;) {
    const k = B.rows[y];
    let e = y + 1;
    while (e < B.nnz && B.rows[e] === k) e++;
    bRange.set(k, starts.length); starts.push(y); ends.push(e);
    y = e;
  }
  const same = (x) => x;
  const joinKey = A.wide === B.wide ? same : (B.wide ? BigInt : Number);
  const rowOut = A.wide === outWide ? same : (outWide ? BigInt : Number);
  const colOut = B.wide === outWide ? same : (outWide ? BigInt : Number);
  // pass 1: exact candidate count, before anything is expanded
  const aRange = new Int32Array(A.nnz).fill(-1);
  let candidates = 0;
  for (let x = 0; x < A.nnz; x++) {
    if (sel && !sel.rowOk(rowOut(A.rows[x]))) continue;
    const r = bRange.get(joinKey(A.cols[x]));
    if (r === undefined) continue;
    aRange[x] = r; candidates += ends[r] - starts[r];
  }
  if (candidates > caps.maxTerms) throw limitError('planned products of a symbolic matrix product', 'maxTerms', caps.maxTerms, { terms: candidates, leftNnz: A.nnz, rightNnz: B.nnz }, alternatives);
  if (12 * candidates > caps.maxBytes) throw limitError('term arrays of a symbolic matrix product', 'maxBytes', caps.maxBytes, { bytes: 12 * candidates }, alternatives);
  // pass 2: terms, row group by row group
  const tA = new Int32Array(candidates), tB = new Int32Array(candidates), tO = new Int32Array(candidates);
  const outRows = [], outCols = [];
  let nT = 0, groups = 0;
  for (let x = 0; x < A.nnz;) {
    const i = A.rows[x];
    let x1 = x + 1;
    while (x1 < A.nnz && A.rows[x1] === i) x1++;
    const io = rowOut(i), local = new Map(), js = [], first = nT;
    for (let a = x; a < x1; a++) {
      const r = aRange[a];
      if (r < 0) continue;
      for (let y = starts[r]; y < ends[r]; y++) {
        const j = colOut(B.cols[y]);
        if (sel && !sel.test(io, j)) continue;
        let li = local.get(j);
        if (li === undefined) { li = js.length; local.set(j, li); js.push(j); }
        tA[nT] = a; tB[nT] = y; tO[nT] = li; nT++;
      }
    }
    if (js.length) {
      const order = js.map((_, q) => q).sort((p, q) => cmpCoord(js[p], js[q]));
      const rank = new Int32Array(js.length), base = outRows.length;
      order.forEach((q, pos) => { rank[q] = pos; outRows.push(io); outCols.push(js[q]); });
      for (let t = first; t < nT; t++) tO[t] = base + rank[tO[t]];
    }
    x = x1;
    if ((++groups & 255) === 0) deadline.check();
  }
  const nOut = outRows.length;
  if (nOut > caps.maxPositions) throw limitError('output positions of a symbolic matrix product', 'maxPositions', caps.maxPositions, { positions: nOut }, alternatives);
  // stable counting sort by output slot keeps (A slot, B slot) order inside each output
  const outStart = new Int32Array(nOut + 1);
  for (let t = 0; t < nT; t++) outStart[tO[t] + 1]++;
  for (let o = 0; o < nOut; o++) outStart[o + 1] += outStart[o];
  const cursor = outStart.slice(0, nOut), termOut = new Int32Array(nT), termA = new Int32Array(nT), termB = new Int32Array(nT);
  for (let t = 0; t < nT; t++) { const p = cursor[tO[t]]++; termOut[p] = tO[t]; termA[p] = tA[t]; termB[p] = tB[t]; }
  const plan = new ProductPlan({ shape, left: A, right: B, outRows, outCols, outStart, termOut, termA, termB, select: sel, candidates, compileMs: now() - deadline.t0 });
  plan.pattern = new Pattern(shape, outRows, outCols, `derived:${plan.fingerprint()}`);
  return plan;
}

function rowGroups(p) {
  const out = [];
  for (let s = 0; s < p.nnz;) { let e = s + 1; while (e < p.nnz && p.rows[e] === p.rows[s]) e++; out.push([s, e]); s = e; }
  return out;
}

/**
 * Structure of the Kronecker product A ⊗ B (A on the high index, as numpy.kron): one output slot per
 * pair of slots, position (iA·rowsB + iB, jA·colsB + jB). Nothing is materialised beyond the pairs;
 * the count nnz(A)·nnz(B) is checked against the caps first.
 */
function compileTensor(A, B, caps) {
  const pairs = A.nnz * B.nnz;
  if (pairs > caps.maxTerms || pairs > caps.maxPositions) throw limitError('tensor product support', pairs > caps.maxTerms ? 'maxTerms' : 'maxPositions', Math.min(caps.maxTerms, caps.maxPositions), { positions: pairs }, ['keep the factors separate (factorised form)', 'select specific outputs', 'raise the cap explicitly']);
  const shape = [mulDim(A.shape[0], B.shape[0]), mulDim(A.shape[1], B.shape[1])];
  const wide = isWide(shape), conv = wide ? BigInt : (x) => x;
  const rB = conv(B.shape[0]), cB = conv(B.shape[1]);
  const outRows = new Array(pairs), outCols = new Array(pairs), termA = new Int32Array(pairs), termB = new Int32Array(pairs);
  let o = 0;
  const gB = rowGroups(B);
  for (const [a0, a1] of rowGroups(A)) for (const [b0, b1] of gB) for (let a = a0; a < a1; a++) for (let b = b0; b < b1; b++) {
    outRows[o] = conv(A.rows[a]) * rB + conv(B.rows[b]); outCols[o] = conv(A.cols[a]) * cB + conv(B.cols[b]);
    termA[o] = a; termB[o] = b; o++;
  }
  const fp = sha256(`SQPLAN1|tensor|${TEMPLATE_VERSION}|${A.patternKey}|${B.patternKey}`);
  return { kind: 'TensorPlan', shape, left: A, right: B, outRows, outCols, termA, termB, nTerms: pairs, nOut: pairs, bytes: 24 * pairs, fingerprint: () => fp, pattern: new Pattern(shape, outRows, outCols, `derived:${fp}`) };
}

/** Union of patterns of equal shape; maps[i][slot] is the output slot of input i's slot. */
function compileSum(patterns) {
  let total = 0;
  for (const p of patterns) total += p.nnz;
  const src = new Int32Array(total), slot = new Int32Array(total);
  let q = 0;
  patterns.forEach((p, i) => { for (let s = 0; s < p.nnz; s++) { src[q] = i; slot[q] = s; q++; } });
  const order = Array.from({ length: total }, (_, i) => i);
  order.sort((a, b) => cmpCoord(patterns[src[a]].rows[slot[a]], patterns[src[b]].rows[slot[b]]) || cmpCoord(patterns[src[a]].cols[slot[a]], patterns[src[b]].cols[slot[b]]) || a - b);
  const rows = [], cols = [], maps = patterns.map(p => new Int32Array(p.nnz));
  for (const idx of order) {
    const p = patterns[src[idx]], r = p.rows[slot[idx]], c = p.cols[slot[idx]], last = rows.length - 1;
    if (last < 0 || rows[last] !== r || cols[last] !== c) { rows.push(r); cols.push(c); }
    maps[src[idx]][slot[idx]] = rows.length - 1;
  }
  return { rows, cols, maps };
}

/** Slot map of conj / transpose / adjoint: output slot o reads input slot perm[o] (perm null = same slot). */
function compileSlotMap(p, mode) {
  if (mode === 'conj') return { shape: p.shape, rows: p.rows, cols: p.cols, perm: null, conj: true };
  const order = Array.from({ length: p.nnz }, (_, i) => i);
  order.sort((a, b) => cmpCoord(p.cols[a], p.cols[b]) || cmpCoord(p.rows[a], p.rows[b]));
  return { shape: [p.shape[1], p.shape[0]], rows: order.map(s => p.cols[s]), cols: order.map(s => p.rows[s]), perm: Int32Array.from(order), conj: mode === 'adjoint' };
}

// ── MatrixIR ─────────────────────────────────────────────────────────────────

const MATRIX_KINDS = new Set(['MatrixRef', 'Sum', 'Product', 'Conjugate', 'Tensor', 'Apply', 'Select', 'Compose']);

function irNode(kind, shape, args, extra, payloadKey) {
  const key = sha256(`SQIR1|${kind}|${shape ? shapeText(shape) : ''}|${payloadKey || ''}|${args.map(a => a.key).join(',')}`);
  return Object.freeze({ kind, shape, args: Object.freeze(args.slice()), ...extra, key });
}
function isIR(x) { return !!x && typeof x === 'object' && typeof x.kind === 'string' && typeof x.key === 'string'; }
function matrixArg(x, what) {
  if (!isIR(x) || !MATRIX_KINDS.has(x.kind)) throw new ValidationError(`${what}: expected a matrix-valued MatrixIR node`);
  return x;
}
function irName(name, what) {
  if (typeof name !== 'string' || !name.length || name.length > 128 || /^(const:|I\()/.test(name)) throw new ValidationError(`${what}: invalid name`);
  return name;
}

/**
 * MatrixIR node constructors. Every node is a frozen, typed object { kind, shape, args, key, … };
 * `key` is the SHA-256 of the type-tagged structure (kind, shape, payload, child keys) and never
 * depends on numeric values. Shapes are validated here, so an invalid expression fails when it is
 * built, before any planning. There is no string evaluation: expressions are data.
 *
 *   IR.shape(rows, cols)                 Shape
 *   IR.index(name)                       Index (symbolic index such as i, j, k in formula templates)
 *   IR.matrixRef(name, source)           MatrixRef; source = SparseMatrix | Pattern (pattern attached,
 *                                        values NOT captured) or a Shape / [rows, cols] (pattern supplied
 *                                        to plan() through opts.patterns)
 *   IR.constant(matrix)                  MatrixRef with its value embedded (named by value digest)
 *   IR.identity(n)                       MatrixRef of the implicit identity (rule i = j; any n, BigInt ok)
 *   IR.coefficientRef(name)              CoefficientRef: a scalar slot bound at evaluation time
 *   IR.sum(a, b, …)                      Sum (equal shapes)
 *   IR.product(a, b, …)                  Product, left to right; scalar CoefficientRefs may appear anywhere
 *   IR.conjugate(a, mode)                Conjugate; mode 'adjoint' (default) | 'conj' | 'transpose'
 *   IR.tensor(a, b)                      Tensor = a ⊗ b with a on the HIGH index (numpy.kron order);
 *                                        note kronLow(x, y) in linalg.js equals IR.tensor(y, x)
 *   IR.apply(op, vector)                 Apply: y[i] = Σ_k U[i,k] ψ[k], vector must be n×1
 *   IR.select(a, selection)              Select: only the requested entries / rows / cols
 *   IR.trace(a)                          Select of the diagonal summed to a 1×1 result
 *   IR.compose(first, second, …)         Compose in circuit order: compose(U1, U2) = U2·U1
 */
export const IR = Object.freeze({
  shape(rows, cols) { const sh = normShape([rows, cols]); return irNode('Shape', sh, [], {}, ''); },
  index(name) { return irNode('Index', null, [], { name: irName(name, 'Index') }, name); },
  matrixRef(name, source) {
    irName(name, 'MatrixRef');
    if (source instanceof SparseMatrix || source instanceof Pattern) {
      const pattern = patternOf(source);
      return irNode('MatrixRef', pattern.shape, [], { name, pattern }, `${name}|${pattern.patternKey}`);
    }
    const shape = isIR(source) && source.kind === 'Shape' ? source.shape : normShape(source);
    return irNode('MatrixRef', shape, [], { name, pattern: null }, `${name}|?`);
  },
  constant(matrix) {
    if (!(matrix instanceof SparseMatrix)) throw new ValidationError('IR.constant: expected a SparseMatrix');
    const name = `const:${matrix.valueDigest.slice(0, 24)}`;
    return irNode('MatrixRef', matrix.shape, [], { name, pattern: matrix.pattern, value: matrix }, `${name}|${matrix.patternKey}`);
  },
  identity(n) {
    const d = normDim(n, 'identity size');
    return irNode('MatrixRef', [d, d], [], { name: `I(${d})`, pattern: null, structure: 'identity' }, `identity`);
  },
  coefficientRef(name) { return irNode('CoefficientRef', null, [], { name: irName(name, 'CoefficientRef'), scalar: true }, name); },
  sum(...terms) {
    if (!terms.length) throw new ValidationError('Sum: needs at least one term');
    terms.forEach(t => matrixArg(t, 'Sum'));
    for (const t of terms) if (!sameShape(t.shape, terms[0].shape)) throw new ValidationError(`Sum: shape mismatch ${shapeText(terms[0].shape)} vs ${shapeText(t.shape)}`);
    return irNode('Sum', terms[0].shape, terms, {}, '');
  },
  product(...factors) {
    const mats = factors.filter(f => !(isIR(f) && f.kind === 'CoefficientRef'));
    if (!mats.length) throw new ValidationError('Product: needs at least one matrix factor');
    mats.forEach(m => matrixArg(m, 'Product'));
    for (let i = 1; i < mats.length; i++) if (!sameDim(mats[i - 1].shape[1], mats[i].shape[0])) throw new ValidationError(`Product: inner dimensions differ (${shapeText(mats[i - 1].shape)} · ${shapeText(mats[i].shape)})`);
    return irNode('Product', [mats[0].shape[0], mats[mats.length - 1].shape[1]], factors, {}, '');
  },
  conjugate(a, mode = 'adjoint') {
    matrixArg(a, 'Conjugate');
    if (!['adjoint', 'conj', 'transpose'].includes(mode)) throw new ValidationError(`Conjugate: unknown mode "${mode}"`);
    return irNode('Conjugate', mode === 'conj' ? a.shape : [a.shape[1], a.shape[0]], [a], { mode }, mode);
  },
  adjoint(a) { return IR.conjugate(a, 'adjoint'); },
  tensor(a, b, ...rest) {
    matrixArg(a, 'Tensor'); matrixArg(b, 'Tensor');
    const node = irNode('Tensor', [mulDim(a.shape[0], b.shape[0]), mulDim(a.shape[1], b.shape[1])], [a, b], {}, '');
    return rest.length ? IR.tensor(node, ...rest) : node;
  },
  apply(op, vector) {
    matrixArg(op, 'Apply'); matrixArg(vector, 'Apply');
    if (!sameDim(vector.shape[1], 1)) throw new ValidationError(`Apply: the operand must be a column vector (n×1), got ${shapeText(vector.shape)}`);
    if (!sameDim(op.shape[1], vector.shape[0])) throw new ValidationError(`Apply: operator ${shapeText(op.shape)} cannot act on a vector of length ${vector.shape[0]}`);
    return irNode('Apply', [op.shape[0], 1], [op, vector], {}, '');
  },
  select(a, selection) {
    matrixArg(a, 'Select');
    const sel = normSelect(selection, a.shape);
    if (!sel) throw new ValidationError('Select: a selection is required');
    return irNode('Select', a.shape, [a], { selection: sel }, sel.key);
  },
  trace(a) {
    matrixArg(a, 'Select');
    if (!sameDim(a.shape[0], a.shape[1])) throw new ValidationError(`trace: square matrix required, got ${shapeText(a.shape)}`);
    return irNode('Select', [1, 1], [a], { trace: true }, 'trace');
  },
  compose(...ops) {
    if (!ops.length) throw new ValidationError('Compose: needs at least one operator');
    ops.forEach(o => matrixArg(o, 'Compose'));
    for (let i = 1; i < ops.length; i++) if (!sameDim(ops[i].shape[1], ops[i - 1].shape[0])) throw new ValidationError(`Compose: step ${i} (${shapeText(ops[i].shape)}) cannot follow ${shapeText(ops[i - 1].shape)}`);
    return irNode('Compose', [ops[ops.length - 1].shape[0], ops[0].shape[1]], ops, {}, '');
  },
});

/**
 * Hash-consed expression DAG: structurally identical nodes become one shared object, so a repeated
 * subexpression is planned and evaluated once. Keys are structural; values never enter them.
 */
export class ExprDag {
  constructor() { this.nodes = new Map(); this.hits = 0; }
  /** Canonical instance of a node (children are interned first). */
  intern(node) {
    if (!isIR(node)) throw new ValidationError('ExprDag.intern: expected a MatrixIR node');
    const known = this.nodes.get(node.key);
    if (known) { if (known !== node) this.hits++; return known; }
    const args = node.args.map(a => this.intern(a));
    const canon = args.every((a, i) => a === node.args[i]) ? node : Object.freeze({ ...node, args: Object.freeze(args) });
    this.nodes.set(node.key, canon);
    return canon;
  }
  get size() { return this.nodes.size; }
  /** { nodes, internHits } */
  stats() { return { nodes: this.nodes.size, internHits: this.hits }; }
  clear() { this.nodes.clear(); this.hits = 0; }
}

/** Declarative formula templates (ME-007 … ME-015): the catalogue the plans above instantiate. */
export const FORMULA_TEMPLATES = Object.freeze({
  version: TEMPLATE_VERSION,
  matmul: { id: 'matmul', formula: 'C[i,j] = SUM(k, A[i,k] * B[k,j])', operands: 2, shape: 'A: m×k, B: k×p → C: m×p', term: ['out row', 'out col', 'A slot', 'B slot'], coefficient: 'complex128' },
  matvec: { id: 'matvec', formula: 'y[i] = SUM(k, U[i,k] * psi[k])', operands: 2, shape: 'U: m×k, psi: k×1 → y: m×1', coefficient: 'complex128' },
  tensor: { id: 'tensor', formula: 'C[iA*rB+iB, jA*cB+jB] = A[iA,jA] * B[iB,jB]', operands: 2, coefficient: 'complex128' },
  identity: { id: 'identity', formula: 'I[i,j] = 1 if i = j', operands: 0, note: 'implicit rule; never enumerated' },
  permutation: { id: 'permutation', formula: 'P[p(j), j] = 1', operands: 0, note: 'an index transform' },
  diagonal: { id: 'diagonal', formula: 'D[i,i] = d(i)', operands: 0, note: 'phase predicate + diagonal coefficient' },
  localGate: { id: 'local_gate', formula: "psi'[b with local bits := r] += U[r, local(b)] * psi[b]", wires: '1..8', width: '1..500', note: 'controls filter on control bits' },
});

// ── planner: MatrixIR → structural plan ──────────────────────────────────────

const KERNEL_FREE = { kernel(kind, a, b, select, caps) { return { kernel: kind === 'product' ? compileProduct(a, b, { select, caps }) : compileTensor(a, b, caps), reuse: 'none', cache: 'n/a' }; } };

function factorsOf(e) {
  if (e.kind === 'Compose') return e.args.slice().reverse();
  return e.args.slice();   // Product, Apply
}

/**
 * An executable, structure-only plan of a MatrixIR expression (immutable; treat it as read-only).
 *   nodes      topologically ordered plan nodes (children first); see `explainPlan` for a JSON view
 *   operands   { name: { shape, nnz, patternKey, constant } }  coefficient slots to bind
 *   coefficients  names of scalar CoefficientRef slots
 *   estimates  { terms, positions, work, bytes }
 *   provenance { reuse: 'expression' | 'none', cache: 'hit' | 'miss' | 'n/a' }
 */
export class StructuralPlan {
  constructor(fields) { Object.assign(this, fields); this.kind = 'StructuralPlan'; this.version = TEMPLATE_VERSION; }
  /** Plan fingerprint (see `fingerprint`). */
  fingerprint() { return this._fingerprint; }
  /** Numeric phase; see `evaluate`. */
  evaluate(values = {}, opts = {}) { return evaluate(this, values, opts); }
  /** JSON tree for the UI; see `explainPlan`. */
  explain(report) { return explainPlan(this, report); }
}

function buildPlan(expr, opts, ctx) {
  const t0 = now();
  const caps = resolveCaps(opts.caps);
  matrixArg(expr, 'plan');
  const rootExpr = opts.select ? IR.select(expr, opts.select) : expr;
  const nodes = [], memo = new Map(), operands = {}, constants = {}, coefficients = [], rules = {};
  const add = (n) => { n.id = nodes.length; n.shared = 0; n.shape = n.pattern.shape; nodes.push(n); return n; };
  const rule = (name) => { rules[name] = (rules[name] || 0) + 1; };

  function lowerRef(e) {
    let pattern = e.pattern, constant = false;
    if (e.structure === 'identity') {
      const m = SparseMatrix.identity(e.shape[0], { maxPositions: caps.maxPositions });
      constants[e.name] = m; pattern = m.pattern; constant = true; rule('identity_materialised');
    } else if (e.value) { constants[e.name] = e.value; constant = true; }
    else if (!pattern) {
      const given = opts.patterns && opts.patterns[e.name];
      if (!given) throw new ValidationError(`plan: no sparsity pattern for operand "${e.name}" (attach one with IR.matrixRef(name, matrix) or pass opts.patterns)`);
      pattern = patternOf(given);
      if (!sameShape(pattern.shape, e.shape)) throw new ValidationError(`plan: pattern for "${e.name}" is ${shapeText(pattern.shape)}, expected ${shapeText(e.shape)}`);
    }
    if (pattern.nnz > caps.maxPositions) throw limitError(`support of operand "${e.name}"`, 'maxPositions', caps.maxPositions, { positions: pattern.nnz }, ['select specific outputs', 'raise caps.maxPositions explicitly']);
    const known = operands[e.name];
    if (known && known.pattern.patternKey !== pattern.patternKey) throw new ValidationError(`plan: operand "${e.name}" is used with two different patterns`);
    operands[e.name] = { shape: pattern.shape, pattern, constant };
    return add({ op: 'ref', irKind: 'MatrixRef', label: e.name, operand: e.name, pattern, inputs: [], terms: 0, reuse: 'none', cache: 'n/a' });
  }

  function lowerProduct(e, select) {
    const all = factorsOf(e);
    const scalars = all.filter(f => f.kind === 'CoefficientRef');
    let mats = all.filter(f => f.kind !== 'CoefficientRef');
    if (mats.length > 1) {
      const kept = mats.filter(f => f.structure !== 'identity');
      for (let i = kept.length; i < mats.length; i++) rule('identity_factor_removed');
      mats = kept.length ? kept : [mats[0]];
    }
    let cur = lower(mats[0]);
    for (let i = 1; i < mats.length; i++) {
      const next = lower(mats[i]);
      const last = i === mats.length - 1;
      const { kernel, reuse, cache } = ctx.kernel('product', cur.pattern, next.pattern, last ? select : null, caps);
      cur = add({ op: 'product', irKind: e.kind, label: '', pattern: kernel.pattern, inputs: [cur.id, next.id], kernel, terms: kernel.nTerms, reuse, cache, selectKey: kernel.select ? kernel.select.key : '' });
    }
    if (select && mats.length === 1) cur = filterNode(cur, select);
    if (scalars.length) {
      for (const s of scalars) if (!coefficients.includes(s.name)) coefficients.push(s.name);
      cur = add({ op: 'scale', irKind: e.kind, label: scalars.map(s => s.name).join('·'), pattern: cur.pattern, inputs: [cur.id], coefs: scalars.map(s => s.name), terms: cur.pattern.nnz, reuse: 'none', cache: 'n/a' });
    }
    return cur;
  }

  function filterNode(child, sel) {
    const p = child.pattern, map = [], rows = [], cols = [];
    for (let s = 0; s < p.nnz; s++) if (sel.test(p.rows[s], p.cols[s])) { map.push(s); rows.push(p.rows[s]); cols.push(p.cols[s]); }
    return add({ op: 'filter', irKind: 'Select', label: '', pattern: new Pattern(p.shape, rows, cols, `derived:${sha256(`filter|${p.patternKey}|${sel.key}`)}`), inputs: [child.id], map: Int32Array.from(map), terms: 0, reuse: 'none', cache: 'n/a', selectKey: sel.key });
  }

  function lower(e) {
    const hit = memo.get(e.key);
    if (hit) { hit.shared++; return hit; }
    let n;
    switch (e.kind) {
      case 'MatrixRef': n = lowerRef(e); break;
      case 'Product': case 'Apply': case 'Compose': n = lowerProduct(e, null); break;
      case 'Sum': {
        const kids = e.args.map(lower);
        const s = compileSum(kids.map(k => k.pattern));
        let total = 0;
        for (const k of kids) total += k.pattern.nnz;
        n = add({ op: 'sum', irKind: 'Sum', label: '', pattern: new Pattern(e.shape, s.rows, s.cols, `derived:${sha256('sum|' + kids.map(k => k.pattern.patternKey).join('|'))}`), inputs: kids.map(k => k.id), maps: s.maps, terms: total, reuse: 'none', cache: 'n/a' });
        break;
      }
      case 'Tensor': {
        const a = lower(e.args[0]), b = lower(e.args[1]);
        const { kernel, reuse, cache } = ctx.kernel('tensor', a.pattern, b.pattern, null, caps);
        n = add({ op: 'tensor', irKind: 'Tensor', label: '', pattern: kernel.pattern, inputs: [a.id, b.id], kernel, terms: kernel.nTerms, reuse, cache });
        break;
      }
      case 'Conjugate': {
        const a = lower(e.args[0]);
        const m = compileSlotMap(a.pattern, e.mode);
        n = add({ op: 'slotmap', irKind: 'Conjugate', label: e.mode, pattern: new Pattern(m.shape, m.rows, m.cols, `derived:${sha256(`${e.mode}|${a.pattern.patternKey}`)}`), inputs: [a.id], perm: m.perm, conj: m.conj, mode: e.mode, terms: 0, reuse: 'none', cache: 'n/a' });
        break;
      }
      case 'Select': {
        const child = e.args[0];
        if (e.trace) {
          const a = lower(child), slots = [];
          for (let s = 0; s < a.pattern.nnz; s++) if (a.pattern.rows[s] === a.pattern.cols[s]) slots.push(s);
          n = add({ op: 'trace', irKind: 'Select', label: 'trace', pattern: new Pattern([1, 1], [0], [0]), inputs: [a.id], slots: Int32Array.from(slots), terms: slots.length, reuse: 'none', cache: 'n/a' });
        } else if (['Product', 'Apply', 'Compose'].includes(child.kind) && !memo.has(child.key)) {
          n = lowerProduct(child, e.selection);   // structural pruning: only selected outputs get terms
        } else n = filterNode(lower(child), e.selection);
        break;
      }
      default: throw new ValidationError(`plan: a ${e.kind} node is not a matrix expression`);
    }
    memo.set(e.key, n);
    return n;
  }

  const root = lower(rootExpr);
  for (const name of coefficients) if (operands[name]) throw new ValidationError(`plan: "${name}" names both a matrix operand and a coefficient`);
  let terms = 0, positions = 0, bytes = 0, work = 0;
  for (const n of nodes) {
    if (n.op === 'product' || n.op === 'tensor') { terms += n.terms; bytes += n.kernel.bytes; }
    if (n.op !== 'ref' && n.op !== 'filter' && n.op !== 'slotmap') work += n.terms;
    positions = Math.max(positions, n.pattern.nnz);
    bytes += 16 * n.pattern.nnz;
  }
  const alternatives = ['select specific outputs (opts.select)', 'split the expression', 'raise the cap explicitly'];
  if (terms > caps.maxTerms) throw limitError('planned products of the expression', 'maxTerms', caps.maxTerms, { terms }, alternatives);
  if (bytes > caps.maxBytes) throw limitError('modelled buffers of the expression plan', 'maxBytes', caps.maxBytes, { bytes }, alternatives);
  const names = Object.keys(operands).sort();
  const publicOperands = {};
  for (const name of names) publicOperands[name] = { shape: operands[name].shape, pattern: operands[name].pattern, nnz: operands[name].pattern.nnz, patternKey: operands[name].pattern.patternKey, constant: operands[name].constant };
  const fp = sha256(`SQPLAN1|${TEMPLATE_VERSION}|${rootExpr.key}|${names.map(n => `${n}=${operands[n].pattern.patternKey}`).join('|')}`);
  return new StructuralPlan({
    exprKey: rootExpr.key, root: root.id, nodes, operands: publicOperands, constants, coefficients,
    select: rootExpr.kind === 'Select' && rootExpr.selection ? rootExpr.selection.json : null,
    shape: root.pattern.shape, simplifications: rules, estimates: { terms, positions, work, bytes },
    exactness: 'complex128 arithmetic; bit-exact reuse; no pruning', caps, compileMs: now() - t0,
    provenance: { reuse: 'none', cache: 'n/a' }, _fingerprint: fp,
  });
}

/**
 * Compile a MatrixIR expression into a structural plan (no caches; use `MatrixEngine.plan` for reuse).
 * @param expr MatrixIR node
 * @param opts caps directly ({maxTerms, …}) or { caps, patterns: {name: SparseMatrix|Pattern}, select }
 * @returns {StructuralPlan}
 */
export function plan(expr, opts = {}) {
  return buildPlan(expr, splitPlanOpts(opts), KERNEL_FREE);
}

function splitPlanOpts(opts) {
  if (!opts) return {};
  if (opts.caps || opts.patterns || opts.select) return opts;
  const capKeys = Object.keys(opts).filter(k => k in DEFAULT_CAPS);
  return capKeys.length ? { caps: opts } : opts;
}

/**
 * Structural fingerprint of a plan: template version + shapes + sorted positions of every operand +
 * selected outputs. Coefficient values are never part of it.
 */
export function fingerprint(p) {
  if (p && typeof p.fingerprint === 'function') return p.fingerprint();
  throw new ValidationError('fingerprint: expected a plan');
}

/**
 * Bind coefficient values to a structural plan.
 * `values` maps every non-constant operand name to a SparseMatrix with the planned pattern or to raw
 * slot values (Float64Array of 2·nnz numbers, or an array of numbers / [re, im]), and every
 * CoefficientRef name to a number or [re, im]. Zero-valued slots are fine. A missing or unexpected
 * name is a ValidationError; a different sparsity pattern is a PatternMismatchError.
 * @returns a frozen BoundPlan { kind:'BoundPlan', plan, vals, coefs, sources, slots:{total,bound}, bindMs }
 */
export function bind(p, values = {}) {
  if (!(p instanceof StructuralPlan)) throw new ValidationError('bind: expected a StructuralPlan');
  const t0 = now();
  const vals = {}, coefs = {}, sources = {};
  let total = 0;
  for (const [name, info] of Object.entries(p.operands)) {
    let v = values[name];
    if (v === undefined && info.constant) v = p.constants[name];
    if (v === undefined) throw new ValidationError(`bind: missing binding for operand "${name}"`);
    if (v instanceof SparseMatrix) { checkOperand(v, info.pattern, `operand "${name}"`); vals[name] = v.vals; sources[name] = v; }
    else vals[name] = readValues(v, info.nnz, `operand "${name}"`);
    total += info.nnz;
  }
  for (const name of p.coefficients) {
    const v = values[name];
    if (v === undefined) throw new ValidationError(`bind: missing binding for coefficient "${name}"`);
    const c = typeof v === 'number' ? [v, 0] : [v[0], v[1] || 0];
    if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) throw new ValidationError(`bind: non-finite coefficient "${name}"`);
    coefs[name] = c; total++;
  }
  for (const name of Object.keys(values)) if (!(name in p.operands) && !p.coefficients.includes(name)) throw new ValidationError(`bind: unexpected binding "${name}"`);
  return Object.freeze({ kind: 'BoundPlan', plan: p, vals, coefs, sources, slots: { total, bound: total }, bindMs: now() - t0 });
}

function operandDigest(bound, name) {
  const src = bound.sources[name];
  return src ? src.valueDigest : new Sha256().update('SQVAL1|c16le|').update(f64Bytes(bound.vals[name])).hex();
}

/**
 * Demand-driven executor. Needs are propagated from the root (a slot mask, or null for "all slots")
 * to the leaves, then only needed slots are computed, bottom-up, in fixed term order.
 * `cache` (optional) is a numeric-result hook: { key(digest) → Float64Array | undefined, admit(...) }.
 */
function executePlan(p, bound, opts = {}) {
  const caps = resolveCaps(opts.caps || p.caps);
  const deadline = makeDeadline(caps, 'plan evaluation');
  const nodes = p.nodes, N = nodes.length, root = nodes[p.root];
  const sel = opts.select ? normSelect(opts.select, root.shape) : null;
  const need = new Array(N), vals = new Array(N), served = new Uint8Array(N);
  const cache = opts.cache || null;
  let digests = null, hashBytes = null;
  if (cache) {
    digests = new Array(N); hashBytes = new Float64Array(N);
    for (const n of nodes) {
      let payload;
      if (n.op === 'ref') { payload = `${shapeText(n.shape)}|${n.pattern.patternKey}|${operandDigest(bound, n.operand)}`; hashBytes[n.id] = 16 * n.pattern.nnz; }
      else {
        payload = n.inputs.map(i => digests[i]).join(',');
        if (n.op === 'scale') payload += '|' + n.coefs.map(c => toHex(f64Bytes(Float64Array.from(bound.coefs[c])))).join(',');
        if (n.selectKey) payload += '|' + n.selectKey;
        if (n.mode) payload += '|' + n.mode;
        for (const i of n.inputs) hashBytes[n.id] += hashBytes[i];
      }
      digests[n.id] = sha256(`SQNODE1|${n.op}|${payload}`);
    }
  }
  const want = (id, mask) => {
    const cur = need[id];
    if (cur === null) return;
    if (mask === null) need[id] = null;
    else if (cur === undefined) need[id] = mask.slice();
    else for (let i = 0; i < mask.length; i++) cur[i] |= mask[i];
  };
  need[root.id] = sel ? needMask(root.pattern, sel) : null;
  const perNode = [];
  let hits = 0, misses = 0;
  for (let id = N - 1; id >= 0; id--) {
    const m = need[id];
    if (m === undefined) continue;
    const n = nodes[id];
    if (cache && m === null && n.op !== 'ref') {
      const got = cache.get(digests[id]);
      if (got) { vals[id] = got; served[id] = 1; hits++; continue; }
    }
    switch (n.op) {
      case 'product': case 'tensor': {
        const k = n.kernel, [a, b] = n.inputs;
        if (m === null) { want(a, null); want(b, null); break; }
        const ma = new Uint8Array(nodes[a].pattern.nnz), mb = new Uint8Array(nodes[b].pattern.nnz);
        if (n.op === 'tensor') { for (let o = 0; o < m.length; o++) if (m[o]) { ma[k.termA[o]] = 1; mb[k.termB[o]] = 1; } }
        else for (let o = 0; o < m.length; o++) if (m[o]) for (let t = k.outStart[o]; t < k.outStart[o + 1]; t++) { ma[k.termA[t]] = 1; mb[k.termB[t]] = 1; }
        want(a, ma); want(b, mb);
        break;
      }
      case 'sum':
        n.inputs.forEach((c, i) => {
          if (m === null) return want(c, null);
          const map = n.maps[i], mc = new Uint8Array(map.length);
          for (let s = 0; s < map.length; s++) if (m[map[s]]) mc[s] = 1;
          want(c, mc);
        });
        break;
      case 'slotmap': {
        if (m === null || !n.perm) { want(n.inputs[0], m); break; }
        const mc = new Uint8Array(m.length);
        for (let o = 0; o < m.length; o++) if (m[o]) mc[n.perm[o]] = 1;
        want(n.inputs[0], mc);
        break;
      }
      case 'scale': want(n.inputs[0], m); break;
      case 'trace': case 'filter': {
        const list = n.op === 'trace' ? n.slots : n.map;
        const mc = new Uint8Array(nodes[n.inputs[0]].pattern.nnz);
        if (n.op === 'trace') { for (const s of list) mc[s] = 1; }
        else for (let o = 0; o < list.length; o++) if (m === null || m[o]) mc[list[o]] = 1;
        want(n.inputs[0], mc);
        break;
      }
      default: break;
    }
  }
  let work = 0;
  const subtreeWork = new Float64Array(N);
  for (let id = 0; id < N; id++) {
    const m = need[id];
    if (m === undefined) continue;
    const n = nodes[id];
    if (served[id]) { perNode.push({ id, work: 0, computedSlots: 0, nonzero: null, cache: 'hit' }); continue; }
    if (n.op === 'ref') { vals[id] = bound.vals[n.operand]; continue; }
    deadline.check();
    const nOut = n.pattern.nnz;
    if (work + (m === null ? n.terms : 0) > caps.maxWork) throw limitError('numeric evaluation of the plan', 'maxWork', caps.maxWork, { work: work + n.terms }, ['select specific outputs', 'a CSR or dense kernel for feasible sizes', 'raise caps.maxWork explicitly']);
    const out = new Float64Array(2 * nOut);
    let w = 0;
    const src = n.inputs.map(i => vals[i]);
    switch (n.op) {
      case 'product': w = runProduct(n.kernel, src[0], src[1], m, out); break;
      case 'tensor': {
        const k = n.kernel, av = src[0], bv = src[1];
        for (let o = 0; o < nOut; o++) {
          if (m && !m[o]) continue;
          const x = 2 * k.termA[o], y = 2 * k.termB[o];
          out[2 * o] = av[x] * bv[y] - av[x + 1] * bv[y + 1]; out[2 * o + 1] = av[x] * bv[y + 1] + av[x + 1] * bv[y];
          w++;
        }
        break;
      }
      case 'sum':
        n.inputs.forEach((c, i) => {
          const map = n.maps[i], v = src[i];
          for (let s = 0; s < map.length; s++) {
            const o = map[s];
            if (m && !m[o]) continue;
            out[2 * o] += v[2 * s]; out[2 * o + 1] += v[2 * s + 1]; w++;
          }
        });
        break;
      case 'slotmap': {
        const v = src[0], sign = n.conj ? -1 : 1;
        for (let o = 0; o < nOut; o++) {
          if (m && !m[o]) continue;
          const s = n.perm ? n.perm[o] : o;
          out[2 * o] = v[2 * s]; out[2 * o + 1] = sign * v[2 * s + 1];
        }
        break;
      }
      case 'scale': {
        let cr = 1, ci = 0;
        for (const name of n.coefs) { const [r, i] = bound.coefs[name]; const t = cr * r - ci * i; ci = cr * i + ci * r; cr = t; }
        const v = src[0];
        for (let o = 0; o < nOut; o++) {
          if (m && !m[o]) continue;
          out[2 * o] = v[2 * o] * cr - v[2 * o + 1] * ci; out[2 * o + 1] = v[2 * o] * ci + v[2 * o + 1] * cr; w++;
        }
        break;
      }
      case 'trace': { const v = src[0]; for (const s of n.slots) { out[0] += v[2 * s]; out[1] += v[2 * s + 1]; w++; } break; }
      case 'filter': { const v = src[0]; for (let o = 0; o < nOut; o++) { if (m && !m[o]) continue; out[2 * o] = v[2 * n.map[o]]; out[2 * o + 1] = v[2 * n.map[o] + 1]; } break; }
      default: throw new ValidationError(`unknown plan node "${n.op}"`);
    }
    assertFinite(out, `plan node #${id} (${n.op})`);
    vals[id] = out; work += w;
    subtreeWork[id] = w;
    for (const i of n.inputs) subtreeWork[id] += subtreeWork[i];
    let nonzero = 0, computedSlots = 0;
    for (let o = 0; o < nOut; o++) { if (m && !m[o]) continue; computedSlots++; if (out[2 * o] !== 0 || out[2 * o + 1] !== 0) nonzero++; }
    let cacheState = 'n/a';
    if (cache && m === null) { misses++; cacheState = cache.admit(digests[id], out, subtreeWork[id], hashBytes[id]) ? 'miss' : 'miss (not admitted)'; }
    perNode.push({ id, work: w, computedSlots, nonzero, cache: cacheState });
  }
  return { vals: vals[root.id], mask: need[root.id], work, perNode, hits, misses, rootDigest: digests ? digests[root.id] : null, ms: now() - deadline.t0 };
}

/**
 * Evaluate a plan and return the value together with a measured report.
 * @param p StructuralPlan or BoundPlan
 * @param values bindings (ignored when p is already bound)
 * @param opts { select, zeros: 'drop' | 'keep', caps }
 * @returns { value: SparseMatrix, report: { fingerprint, work, estimatedWork, ms, bindMs, numericMs,
 *            perNode: [{id, work, computedSlots, nonzero, cache}], slots: {total, bound}, select,
 *            structuralNnz, storedNnz, cancelledToZero } }
 */
export function evaluateDetailed(p, values = {}, opts = {}) {
  const t0 = now();
  const bound = p && p.kind === 'BoundPlan' ? p : bind(p, values);
  const pl = bound.plan;
  const run = executePlan(pl, bound, opts);
  const rootPattern = pl.nodes[pl.root].pattern;
  const value = resultMatrix(rootPattern, run.vals, run.mask, opts.zeros || 'drop');
  let structural = 0, nonzero = 0;
  for (let s = 0; s < rootPattern.nnz; s++) { if (run.mask && !run.mask[s]) continue; structural++; if (run.vals[2 * s] !== 0 || run.vals[2 * s + 1] !== 0) nonzero++; }
  return {
    value,
    report: {
      fingerprint: pl.fingerprint(), work: run.work, estimatedWork: pl.estimates.work, ms: now() - t0, bindMs: bound.bindMs, numericMs: run.ms,
      perNode: run.perNode, slots: bound.slots, select: opts.select ? normSelect(opts.select, pl.shape).json : null,
      structuralNnz: structural, storedNnz: value.nnz, cancelledToZero: structural - nonzero, cacheHits: run.hits, cacheMisses: run.misses,
    },
  };
}

/**
 * Evaluate a structural plan (Python: `plan.evaluate`). Only the requested outputs are computed when
 * opts.select is given ([[i, j], …] | {entries} | {rows} | {cols}). Outputs that cancel to exactly zero
 * are not stored unless opts.zeros === 'keep'.
 * @returns {SparseMatrix}
 */
export function evaluate(p, values = {}, opts = {}) {
  if (p instanceof ProductPlan) return p.evaluate(values.A, values.B, opts);
  return evaluateDetailed(p, values, opts).value;
}

/**
 * "Explain C(i, j)" for a structural plan: the contributing terms of one output entry of the root node.
 * Returns { position, status: 'retained' | 'structural_zero' | 'outside_plan', node, expression,
 * terms: [...], value } — `value` is filled when `values` are given. Operand labels are operand names
 * for leaves and '#id' for intermediate nodes.
 */
export function explainEntry(p, i, j, values = null) {
  if (p instanceof ProductPlan) return p.explain(i, j, values && values.A, values && values.B);
  if (!(p instanceof StructuralPlan)) throw new ValidationError('explainEntry: expected a plan');
  const root = p.nodes[p.root], wide = isWide(root.shape);
  const r = coordChecker(wide, root.shape[0], 'output row')(i), c = coordChecker(wide, root.shape[1], 'output column')(j);
  const position = [jsonDim(r), jsonDim(c)];
  const label = (id) => (p.nodes[id].op === 'ref' ? p.nodes[id].operand : `#${id}`);
  const at = (id, s) => { const q = p.nodes[id].pattern; return `${label(id)}[${q.rows[s]},${q.cols[s]}]`; };
  const o = findSlot(root.pattern.rows, root.pattern.cols, r, c);
  let value = null;
  if (values) value = evaluate(p, values, { select: [[r, c]], zeros: 'keep' }).get(r, c);
  if (o < 0) {
    const outside = root.op === 'filter' || (root.kernel && root.kernel.select && !root.kernel.select.test(r, c));
    return { position, status: outside ? 'outside_plan' : 'structural_zero', node: root.id, expression: outside ? null : '0', terms: [], value: outside ? null : value };
  }
  const terms = [];
  if (root.op === 'product') {
    const k = root.kernel, [a, b] = root.inputs;
    for (let t = k.outStart[o]; t < k.outStart[o + 1]; t++) terms.push({ expression: `${at(a, k.termA[t])}*${at(b, k.termB[t])}`, leftSlot: k.termA[t], rightSlot: k.termB[t] });
  } else if (root.op === 'tensor') terms.push({ expression: `${at(root.inputs[0], root.kernel.termA[o])}*${at(root.inputs[1], root.kernel.termB[o])}`, leftSlot: root.kernel.termA[o], rightSlot: root.kernel.termB[o] });
  else if (root.op === 'sum') root.inputs.forEach((cId, q) => { const s = root.maps[q].indexOf(o); if (s >= 0) terms.push({ expression: at(cId, s), slot: s }); });
  else if (root.op === 'ref') terms.push({ expression: at(root.id, o), slot: o });
  else if (root.op === 'trace') for (const s of root.slots) terms.push({ expression: at(root.inputs[0], s), slot: s });
  else if (root.op === 'scale') terms.push({ expression: `${root.coefs.join('*')}*${at(root.inputs[0], o)}`, slot: o });
  else { const s = root.op === 'filter' ? root.map[o] : (root.perm ? root.perm[o] : o); terms.push({ expression: (root.conj ? 'conj ' : '') + at(root.inputs[0], s), slot: s }); }
  return { position, status: 'retained', node: root.id, expression: terms.map(t => t.expression).join(' + ') || '0', terms, value };
}

/** Readable formulas of a plan's root product ("row,col" → expression); see ProductPlan.formulas. */
export function formulas(p, opts = {}) {
  if (p instanceof ProductPlan) return p.formulas(opts);
  if (p instanceof StructuralPlan) {
    const root = p.nodes[p.root], out = {};
    const cap = opts.maxTerms || 10_000;
    if (root.pattern.nnz > cap || root.terms > cap) throw limitError('formula display', 'maxTerms', cap, { terms: Math.max(root.terms, root.pattern.nnz) }, ['explainEntry(plan, i, j) for single entries']);
    for (let o = 0; o < root.pattern.nnz; o++) { const e = explainEntry(p, root.pattern.rows[o], root.pattern.cols[o]); out[`${e.position[0]},${e.position[1]}`] = e.expression; }
    return out;
  }
  throw new ValidationError('formulas: expected a plan');
}

const IR_OF_OP = { ref: 'MatrixRef', product: 'Product', tensor: 'Tensor', sum: 'Sum', slotmap: 'Conjugate', scale: 'Product', trace: 'Select', filter: 'Select' };

/**
 * JSON description of a plan for the UI (roadmap ME-069). Works for StructuralPlan, ProductPlan and
 * LocalGatePlan; pass the `report` of `evaluateDetailed` (or a BoundPlan) to fill the measured fields.
 *
 * Returns {
 *   planKind, fingerprint, templateVersion, exactness, shape, select, caps,
 *   reuse: { source: 'block'|'expression'|'plan'|'scalar'|'none', cache: 'hit'|'miss'|'n/a' },
 *   totals: { nodes, terms, positions, estimatedWork, actualWork|null, estimatedBytes,
 *             coefficientSlots: { total, bound, unbound } },
 *   operands: { name: { shape, nnz, patternKey, constant, bound } },
 *   simplifications: { rule: count },
 *   measured: { ms, bindMs, numericMs, cancelledToZero, cacheHits, cacheMisses } | null,
 *   root: Node, notes: [string]
 * }
 * Node = { id, kind, op, label, shape, nnzEstimate, nnzActual|null, terms, reuse, cache,
 *          coefficientSlots: { total, bound, unbound }, estimatedWork, actualWork|null, sharedBy, children: [Node] }
 * A subexpression that is used more than once appears in full the first time and afterwards as
 * { id, kind, ref: true, reuse: 'expression', … } without children.
 * `reuse` meanings: 'block' structure came from the block library; 'expression' a hash-consed
 * subexpression or an expression-cache hit; 'plan' a structural kernel found in the plan cache;
 * 'scalar' a bound leaf whose coefficients were all already in the palette; 'none' compiled here.
 */
export function explainPlan(p, report = null) {
  let bound = null;
  if (p && p.kind === 'BoundPlan') { bound = p; p = p.plan; }
  const notes = [
    'A plan stores structure only; coefficients are bound separately and a changed sparsity pattern needs a recompile.',
    'Reusing a plan skips the symbolic phase, not the arithmetic: actualWork multiply-adds are still performed.',
    'Estimated work counts planned multiply-adds; it is not a wall-clock prediction.',
  ];
  if (p instanceof ProductPlan || (p && p.kind === 'LocalGatePlan')) return explainKernel(p, notes);
  if (!(p instanceof StructuralPlan)) throw new ValidationError('explainPlan: expected a plan');
  const ran = report || null, isBound = !!(bound || ran);
  const byId = new Map();
  if (ran) for (const r of ran.perNode) byId.set(r.id, r);
  const slotsOf = (ids) => {
    let total = 0, boundSlots = 0;
    for (const name of ids.operands) { const info = p.operands[name]; total += info.nnz; if (isBound || info.constant) boundSlots += info.nnz; }
    total += ids.coefs.size; if (isBound) boundSlots += ids.coefs.size;
    return { total, bound: boundSlots, unbound: total - boundSlots };
  };
  const leavesMemo = new Map();
  const leaves = (id) => {
    if (leavesMemo.has(id)) return leavesMemo.get(id);
    const n = p.nodes[id], acc = { operands: new Set(), coefs: new Set() };
    if (n.op === 'ref') acc.operands.add(n.operand);
    if (n.coefs) for (const c of n.coefs) acc.coefs.add(c);
    for (const i of n.inputs) { const sub = leaves(i); sub.operands.forEach(x => acc.operands.add(x)); sub.coefs.forEach(x => acc.coefs.add(x)); }
    leavesMemo.set(id, acc);
    return acc;
  };
  const seen = new Set();
  const tree = (id) => {
    const n = p.nodes[id], r = byId.get(id);
    const base = { id, kind: n.irKind || IR_OF_OP[n.op], op: n.op, label: n.label || '', shape: n.shape.map(jsonDim), nnzEstimate: n.pattern.nnz, nnzActual: r && r.nonzero !== null ? r.nonzero : null, terms: n.terms };
    if (seen.has(id)) return { ...base, ref: true, reuse: 'expression', cache: 'hit', children: [] };
    seen.add(id);
    let reuse = n.reuse, cache = n.cache;
    if (n.op === 'ref') {
      const src = bound && bound.sources[n.operand];
      if (src && src.scalarReuse) reuse = 'scalar';
    }
    if (r && r.cache !== 'n/a') cache = r.cache;
    const work = n.op === 'ref' || n.op === 'filter' || n.op === 'slotmap' ? 0 : n.terms;
    return {
      ...base, reuse, cache, coefficientSlots: slotsOf(leaves(id)), estimatedWork: work,
      actualWork: r ? r.work : (ran && n.op === 'ref' ? 0 : null), sharedBy: n.shared + 1, children: n.inputs.map(tree),
    };
  };
  const operands = {};
  for (const [name, info] of Object.entries(p.operands)) operands[name] = { shape: info.shape.map(jsonDim), nnz: info.nnz, patternKey: info.patternKey, constant: info.constant, bound: isBound || info.constant };
  const all = { operands: new Set(Object.keys(p.operands)), coefs: new Set(p.coefficients) };
  return {
    planKind: 'StructuralPlan', fingerprint: p.fingerprint(), templateVersion: p.version, exactness: p.exactness,
    shape: p.shape.map(jsonDim), select: p.select, caps: { ...p.caps }, reuse: { source: p.provenance.reuse, cache: p.provenance.cache },
    totals: { nodes: p.nodes.length, terms: p.estimates.terms, positions: p.estimates.positions, estimatedWork: p.estimates.work, actualWork: ran ? ran.work : null, estimatedBytes: p.estimates.bytes, coefficientSlots: slotsOf(all) },
    operands, simplifications: { ...p.simplifications },
    measured: ran ? { ms: ran.ms, bindMs: ran.bindMs, numericMs: ran.numericMs, cancelledToZero: ran.cancelledToZero, cacheHits: ran.cacheHits, cacheMisses: ran.cacheMisses } : null,
    root: tree(p.root), notes,
  };
}

function explainKernel(p, notes) {
  if (p instanceof ProductPlan) {
    const slots = { total: p.left.nnz + p.right.nnz, bound: 0, unbound: p.left.nnz + p.right.nnz };
    const leaf = (name, q) => ({ id: name, kind: 'MatrixRef', op: 'ref', label: name, shape: q.shape.map(jsonDim), nnzEstimate: q.nnz, nnzActual: null, terms: 0, reuse: 'none', cache: 'n/a', coefficientSlots: { total: q.nnz, bound: 0, unbound: q.nnz }, estimatedWork: 0, actualWork: null, sharedBy: 1, children: [] });
    const prov = p.provenance || { reuse: 'none', cache: 'n/a' };
    return {
      planKind: 'ProductPlan', fingerprint: p.fingerprint(), templateVersion: p.version, exactness: 'complex128 arithmetic; bit-exact reuse; no pruning',
      shape: p.shape.map(jsonDim), select: p.select ? p.select.json : null, caps: null, reuse: { source: prov.reuse, cache: prov.cache },
      totals: { nodes: 3, terms: p.nTerms, positions: p.nOut, estimatedWork: p.nTerms, actualWork: null, estimatedBytes: p.bytes, coefficientSlots: slots },
      operands: { A: { shape: p.left.shape.map(jsonDim), nnz: p.left.nnz, patternKey: p.left.patternKey, constant: false, bound: false }, B: { shape: p.right.shape.map(jsonDim), nnz: p.right.nnz, patternKey: p.right.patternKey, constant: false, bound: false } },
      simplifications: {}, measured: null,
      root: { id: 'C', kind: 'Product', op: 'product', label: 'A·B', shape: p.shape.map(jsonDim), nnzEstimate: p.nOut, nnzActual: null, terms: p.nTerms, reuse: prov.reuse, cache: prov.cache, coefficientSlots: slots, estimatedWork: p.nTerms, actualWork: null, sharedBy: 1, children: [leaf('A', p.left), leaf('B', p.right)] },
      notes,
    };
  }
  const b = p.block, slots = { total: b.nnz, bound: 0, unbound: b.nnz };
  const prov = p.provenance || { reuse: 'none', cache: 'n/a' };
  return {
    planKind: 'LocalGatePlan', fingerprint: p.fingerprint(), templateVersion: TEMPLATE_VERSION, exactness: 'complex128 arithmetic; only exactly-zero amplitudes are dropped',
    shape: [`2^${p.width}`, `2^${p.width}`], select: null, caps: null, reuse: { source: prov.reuse, cache: prov.cache },
    totals: { nodes: 1, terms: b.nnz, positions: null, estimatedWork: null, actualWork: null, estimatedBytes: 8 * b.nnz + 64 * b.d, coefficientSlots: slots },
    operands: { U: { shape: [b.d, b.d], nnz: b.nnz, patternKey: b.key, constant: false, bound: false } }, simplifications: {}, measured: null,
    root: { id: 0, kind: 'Apply', op: 'local_gate', label: `wires [${p.wires.join(', ')}]${p.controls.length ? ` controls [${p.controls.join(', ')}]` : ''}`, shape: [`2^${p.width}`, `2^${p.width}`], width: p.width, wires: p.wires.slice(), controls: p.controls.slice(), structure: b.structure, fanout: b.fanout, nnzEstimate: b.nnz, nnzActual: null, terms: b.nnz, reuse: prov.reuse, cache: prov.cache, coefficientSlots: slots, estimatedWork: null, actualWork: null, sharedBy: 1, children: [] },
    notes: [...notes, `Work of a local gate is (reachable basis states that satisfy the controls) × (rows per column ≤ ${b.fanout}); it depends on the state, so it is only known after a run.`],
  };
}

// ── sparse state and the local gate kernel ───────────────────────────────────

function ampOf(v) {
  const a = typeof v === 'number' ? [v, 0] : [v[0], v[1] || 0];
  if (!Number.isFinite(a[0]) || !Number.isFinite(a[1])) throw new ValidationError('non-finite amplitude');
  return a;
}
function checkWidth(width) {
  if (!Number.isInteger(width) || width < 1 || width > MAX_WIDTH) throw new ValidationError(`register width must be an integer in 1..${MAX_WIDTH}, got ${width}`);
}

/**
 * Sparse quantum state: only reachable basis states are stored, as Map<bigint index, [re, im]>.
 * Indices are arbitrary-precision (bit q of the index is qubit q), so a 500-wire register is fine as
 * long as the SUPPORT stays small. Nothing here ever allocates 2^width entries except `toDense()`,
 * which is refused above 26 qubits.
 */
export class SparseState {
  constructor(width, amps = new Map()) { checkWidth(width); this.width = width; this.amps = amps; }

  /** |index⟩ on `width` wires (default |0…0⟩). */
  static basis(width, index = 0n) { return SparseState.from(width, [[index, 1]]); }

  /** From a Map / array of [index, amplitude] / object {decimalIndex: amplitude}; amplitude = number | [re, im]. */
  static from(width, entries) {
    if (entries instanceof SparseState) return entries.clone();
    const st = new SparseState(width);
    const list = entries instanceof Map ? entries.entries() : Array.isArray(entries) ? entries : Object.entries(entries);
    for (const [k, v] of list) { const a = ampOf(v); st.set(k, a[0], a[1]); }
    return st;
  }

  /** From a dense interleaved state vector (exact zeros are skipped). */
  static fromDense(vec, width) {
    const st = new SparseState(width);
    for (let i = 0; i < vec.length / 2; i++) if (vec[2 * i] !== 0 || vec[2 * i + 1] !== 0) st.amps.set(BigInt(i), [vec[2 * i], vec[2 * i + 1]]);
    return st;
  }

  /** Number of stored basis states. */
  get size() { return this.amps.size; }
  _index(index) {
    const i = typeof index === 'bigint' ? index : BigInt(index);
    if (i < 0n || i >= (1n << BigInt(this.width))) throw new ValidationError(`basis index ${i} outside 0..2^${this.width}-1`);
    return i;
  }
  /** Amplitude [re, im] of a basis state ([0, 0] when it is not in the support). */
  get(index) { const a = this.amps.get(this._index(index)); return a ? [a[0], a[1]] : [0, 0]; }
  /** Set an amplitude (an exact zero removes the entry). */
  set(index, re, im = 0) {
    const i = this._index(index);
    if (!Number.isFinite(re) || !Number.isFinite(im)) throw new ValidationError('non-finite amplitude');
    if (re === 0 && im === 0) this.amps.delete(i); else this.amps.set(i, [re, im]);
    return this;
  }
  clone() { const m = new Map(); for (const [k, a] of this.amps) m.set(k, [a[0], a[1]]); return new SparseState(this.width, m); }
  /** Σ|amplitude|². */
  norm2() { let s = 0; for (const a of this.amps.values()) s += a[0] * a[0] + a[1] * a[1]; return s; }
  /** Entries sorted by index: [[bigint index, [re, im]], …]. */
  entries() { return [...this.amps.entries()].sort((x, y) => cmpCoord(x[0], y[0])); }
  /** Bit string of an index, qubit 0 rightmost. */
  bitstring(index) { return index.toString(2).padStart(this.width, '0'); }
  /** Logical bytes of the support: (⌈width/8⌉ index bytes + 16 value bytes) per entry. */
  logicalBytes() { return this.amps.size * (Math.ceil(this.width / 8) + 16); }
  /** Dense interleaved vector; refused above 26 qubits. */
  toDense() {
    if (this.width > 26) throw limitError(`dense state vector of ${this.width} qubits`, 'maxBytes', 16 * 2 ** 26, { bytes: (16n << BigInt(this.width)).toString() }, ['keep the sparse state', 'query selected amplitudes with get(index)']);
    const out = new Float64Array(2 * 2 ** this.width);
    for (const [k, a] of this.amps) { out[2 * Number(k)] = a[0]; out[2 * Number(k) + 1] = a[1]; }
    return out;
  }
  /** JSON-safe listing, largest probabilities first: [{ index, bitstring, amplitude, probability }]. */
  toJSON(limit = 64) {
    const rows = this.entries().map(([k, a]) => ({ index: k.toString(), bitstring: this.bitstring(k), amplitude: [a[0], a[1]], probability: a[0] * a[0] + a[1] * a[1] }));
    rows.sort((x, y) => y.probability - x.probability);
    return rows.slice(0, limit);
  }
}

function denseLocal(matrix, what) {
  let u = matrix;
  if (matrix instanceof SparseMatrix) u = matrix.toDense();
  else if (!(matrix instanceof Float64Array)) u = Float64Array.from(matrix);
  const d = Math.round(Math.sqrt(u.length / 2));
  if (2 * d * d !== u.length || d < 2 || d > (1 << MAX_LOCAL_WIRES) || (d & (d - 1))) throw new ValidationError(`${what}: local matrix must be 2^k × 2^k with 1 ≤ k ≤ ${MAX_LOCAL_WIRES} (interleaved length ${u.length} given)`);
  for (let i = 0; i < u.length; i++) if (!Number.isFinite(u[i])) throw new ValidationError(`${what}: non-finite matrix entry`);
  return { u, d };
}

/** Position-independent structure of a local block: per column, the sorted non-zero rows. */
function makeBlock(u, d) {
  const mask = new Uint8Array(d * d), bits = new Uint8Array(Math.ceil((d * d) / 8));
  for (let q = 0; q < d * d; q++) if (u[2 * q] !== 0 || u[2 * q + 1] !== 0) { mask[q] = 1; bits[q >> 3] |= 1 << (q & 7); }
  return blockFromMask(d, mask, bits);
}
function blockKeyOf(u, d) {
  const bits = new Uint8Array(Math.ceil((d * d) / 8));
  for (let q = 0; q < d * d; q++) if (u[2 * q] !== 0 || u[2 * q + 1] !== 0) bits[q >> 3] |= 1 << (q & 7);
  return `${d}:${d <= 8 ? toHex(bits) : sha256(bits)}`;
}
function blockFromMask(d, mask, bits) {
  const rowsByColumn = [];
  let nnz = 0, fanout = 0, diagonal = true, onePer = true;
  const hit = new Uint8Array(d);
  for (let c = 0; c < d; c++) {
    const rows = [];
    for (let r = 0; r < d; r++) if (mask[r * d + c]) rows.push(r);
    if (rows.length > 1) { diagonal = false; onePer = false; }
    else if (rows.length === 1) { if (rows[0] !== c) diagonal = false; if (hit[rows[0]]++) onePer = false; }
    nnz += rows.length; fanout = Math.max(fanout, rows.length);
    rowsByColumn.push(Int32Array.from(rows));
  }
  return Object.freeze({ d, k: Math.log2(d), mask, rowsByColumn, nnz, fanout, structure: diagonal ? 'diagonal' : onePer ? 'monomial' : 'general', key: `${d}:${d <= 8 ? toHex(bits) : sha256(bits)}` });
}

/**
 * Structural plan of a local gate placed on a wide register. Holds bit masks and offsets only.
 *   width, wires (wires[j] ↔ local bit j), controls, block { d, rowsByColumn, nnz, fanout,
 *   structure: 'diagonal' | 'monomial' | 'general', key }
 */
export class LocalGatePlan {
  constructor(width, wires, controls, block) {
    this.kind = 'LocalGatePlan'; this.width = width; this.wires = wires; this.controls = controls; this.block = block;
    this.bits = wires.map(q => 1n << BigInt(q));
    let mask = 0n, cmask = 0n;
    for (const b of this.bits) mask |= b;
    for (const q of controls) cmask |= 1n << BigInt(q);
    this.mask = mask; this.controlMask = cmask; this.keepMask = ((1n << BigInt(width)) - 1n) ^ mask;
    this.offsets = Array.from({ length: block.d }, (_, r) => { let o = 0n; for (let j = 0; j < wires.length; j++) if (r & (1 << j)) o |= this.bits[j]; return o; });
    this._fingerprint = null;
  }
  /** SHA-256 over template version, width, wires, controls and the block's structural key. */
  fingerprint() {
    if (!this._fingerprint) this._fingerprint = sha256(`SQPLAN1|local|${TEMPLATE_VERSION}|${this.width}|${this.wires.join(',')}|${this.controls.join(',')}|${this.block.key}`);
    return this._fingerprint;
  }
  /** Apply to a sparse state with the given matrix values; see `applyGate`. */
  evaluate(state, matrix, opts) { return applyGate(state, this, matrix, opts); }
}

/**
 * Compile a local gate (Python: `compile_local_gate`). Structure only.
 * @param width register width, 1..500
 * @param wires 1..8 distinct target wires; wires[j] is local bit j (least significant first)
 * @param matrixPattern the 2^k×2^k target matrix (dense interleaved array or SparseMatrix); only its
 *        zero / non-zero pattern is used
 * @param opts { controls: [...] } — positive controls: the gate acts only where all control bits are 1
 * @returns {LocalGatePlan}
 */
export function compileLocalGate(width, wires, matrixPattern, opts = {}) {
  const { u, d } = denseLocal(matrixPattern, 'compileLocalGate');
  return placeBlock(width, wires, opts.controls || [], makeBlock(u, d));
}

function placeBlock(width, wires, controls, block) {
  checkWidth(width);
  if (!Array.isArray(wires) || wires.length < 1 || wires.length > MAX_LOCAL_WIRES) throw new ValidationError(`a local gate acts on 1..${MAX_LOCAL_WIRES} wires, got ${wires && wires.length}`);
  const all = [...wires, ...controls];
  for (const q of all) if (!Number.isInteger(q) || q < 0 || q >= width) throw new ValidationError(`wire ${q} outside 0..${width - 1}`);
  if (new Set(all).size !== all.length) throw new ValidationError('repeated wire among targets and controls');
  if (block.d !== 1 << wires.length) throw new ValidationError(`a ${block.d}×${block.d} matrix does not fit ${wires.length} wire(s)`);
  return new LocalGatePlan(width, wires.slice(), controls.slice(), block);
}

/**
 * Position-only local gate kernel (Python: `apply_gate` / `LocalFormula.evaluate`).
 * For each reachable basis index: skip it unless the control bits are all 1, extract the local bits,
 * and for every planned row substitute the row bits and accumulate coefficient × amplitude.
 * Diagonal and monomial (permutation-like) blocks give exactly one output per input.
 * Zero-valued planned slots are fine; a non-zero value outside the planned pattern is a
 * PatternMismatchError. Amplitudes that are exactly 0+0i after accumulation are dropped; nothing else is.
 *
 * @param state SparseState (not modified)
 * @param plan LocalGatePlan
 * @param matrixValues dense interleaved 2^k×2^k matrix (or SparseMatrix)
 * @param opts { caps }
 * @returns {SparseState} new state, with `info = { work, path, droppedZeros, supportIn, supportOut }`
 * @throws ResourceLimitExceeded when the support would exceed caps.maxPositions (estimate = upper bound
 *         support × fan-out), the work exceeds caps.maxWork or the time exceeds caps.maxMs.
 */
export function applyGate(state, plan, matrixValues, opts = {}) {
  if (!(state instanceof SparseState)) throw new ValidationError('applyGate: expected a SparseState');
  if (!plan || plan.kind !== 'LocalGatePlan') throw new ValidationError('applyGate: expected a LocalGatePlan');
  if (state.width !== plan.width) throw new ValidationError(`applyGate: state has ${state.width} wires, plan has ${plan.width}`);
  const caps = opts._caps || resolveCaps(opts.caps);
  const block = plan.block, d = block.d;
  const { u, d: du } = denseLocal(matrixValues, 'applyGate');
  if (du !== d) throw new ValidationError(`applyGate: matrix is ${du}×${du}, plan expects ${d}×${d}`);
  if (!opts._trusted) for (let q = 0; q < d * d; q++) if (!block.mask[q] && (u[2 * q] !== 0 || u[2 * q + 1] !== 0)) throw new PatternMismatchError(`applyGate: non-zero value at local (${Math.floor(q / d)}, ${q % d}) is outside the planned pattern. Recompile the gate plan.`);
  const alternatives = state.width <= 26
    ? ['the dense statevector backend (≤ 26 qubits)', 'the MPS backend for low entanglement', 'raise caps.maxPositions explicitly']
    : ['the stabilizer backend when the circuit is Clifford', 'the MPS backend for low entanglement', 'raise caps.maxPositions explicitly (support may still grow exponentially)'];
  if (state.size > caps.maxPositions) throw limitError('input support of a local gate', 'maxPositions', caps.maxPositions, { positions: state.size }, alternatives);
  const t0 = now();
  const { bits, keepMask, controlMask, offsets } = plan, k = bits.length;
  const out = new Map(), single = block.structure !== 'general';
  let work = 0, dropped = 0, seen = 0;
  for (const [basis, amp] of state.amps) {
    if ((++seen & 8191) === 0 && now() - t0 > caps.maxMs) throw limitError('local gate application ran out of time', 'maxMs', caps.maxMs, { elapsedMs: Math.round(now() - t0), processed: seen, support: state.size }, alternatives);
    if ((basis & controlMask) !== controlMask) { out.set(basis, [amp[0], amp[1]]); continue; }
    let col = 0;
    for (let j = 0; j < k; j++) if ((basis & bits[j]) !== 0n) col |= 1 << j;
    const rows = block.rowsByColumn[col], base = basis & keepMask, ar = amp[0], ai = amp[1];
    for (let q = 0; q < rows.length; q++) {
      const r = rows[q], o = 2 * (r * d + col), mr = u[o], mi = u[o + 1];
      const vr = mr * ar - mi * ai, vi = mr * ai + mi * ar;
      work++;
      const dest = base | offsets[r];
      if (single) { if (vr !== 0 || vi !== 0) out.set(dest, [vr, vi]); else dropped++; continue; }
      const cur = out.get(dest);
      if (cur) { cur[0] += vr; cur[1] += vi; } else out.set(dest, [vr, vi]);
    }
    if (out.size > caps.maxPositions) throw limitError('support of the sparse state after a local gate', 'maxPositions', caps.maxPositions, { positions: `more than ${caps.maxPositions}`, upperBound: state.size * block.fanout, supportBefore: state.size, fanout: block.fanout }, alternatives);
    if (work > caps.maxWork) throw limitError('work of a local gate application', 'maxWork', caps.maxWork, { work: state.size * block.fanout }, alternatives);
  }
  if (!single) for (const [key, a] of out) {
    if (a[0] === 0 && a[1] === 0) { out.delete(key); dropped++; }
    else if (!Number.isFinite(a[0]) || !Number.isFinite(a[1])) throw new ValidationError('applyGate: non-finite amplitude (overflow)');
  }
  const res = new SparseState(state.width, out);
  res.info = { work, path: block.structure, droppedZeros: dropped, supportIn: state.size, supportOut: out.size };
  return res;
}

/**
 * Reusable local formula (Python: `engine.local_formula(width, wires, matrix)`).
 * `formula.evaluate(state, matrix = the preparing matrix, opts)` accepts a SparseState, a Map
 * <bigint, amplitude> or an object {decimalIndex: amplitude} and returns a SparseState.
 * Example: localFormula(500, [499], H).evaluate({ 0: 1 }) has 2 amplitudes.
 * @returns { plan: LocalGatePlan, width, wires, evaluate }
 */
export function localFormula(width, wires, matrix, opts = {}) {
  const { u } = denseLocal(matrix, 'localFormula');
  const gatePlan = opts._plan || compileLocalGate(width, wires, u, opts);
  return Object.freeze({
    plan: gatePlan, width, wires: wires.slice(),
    evaluate(state, values = u, evalOpts = {}) { return applyGate(SparseState.from(width, state), gatePlan, values, { caps: opts.caps, ...evalOpts }); },
  });
}

// ── SQR1 packed rows and SQCSR1 manifests ────────────────────────────────────

const SQR1_HEADER = 18;          // ">4sHIHHI": magic, coordinate bits, count, delta bits, code bits, dictionary count
const SQR1_MAX_ENTRIES = 100_000;

/** MSB-first bit packing of non-negative BigInts, `width` bits each, zero padded to a byte. */
function packBits(values, width) {
  const out = new Uint8Array(Math.ceil((values.length * width) / 8)), w = BigInt(width);
  let acc = 0n, bits = 0, p = 0;
  for (const v of values) {
    acc = (acc << w) | v; bits += width;
    while (bits >= 8) { bits -= 8; out[p++] = Number(acc >> BigInt(bits)); acc &= (1n << BigInt(bits)) - 1n; }
  }
  if (bits) out[p++] = Number(acc << BigInt(8 - bits));
  return out;
}
function unpackBits(raw, width, count) {
  if (raw.length !== Math.ceil((width * count) / 8)) throw new ValidationError('SQR1: packed payload length');
  const out = [], w = BigInt(width);
  let acc = 0n, bits = 0;
  for (const byte of raw) {
    acc = (acc << 8n) | BigInt(byte); bits += 8;
    while (bits >= width && out.length < count) { bits -= width; out.push(acc >> BigInt(bits)); acc &= (1n << BigInt(bits)) - 1n; }
  }
  if (out.length !== count || acc !== 0n) throw new ValidationError('SQR1: non-canonical padding');
  void w;
  return out;
}

/**
 * Encode one sparse row as an SQR1 packed row (byte layout of the Python `matrix_a20.encode_row`):
 *   "SQR1" · u16 coordinate bits · u32 count · u16 delta bits · u16 code bits · u32 dictionary length
 *   (big-endian) · dictionary of exact little-endian complex128 values in first-use order ·
 *   bit-packed sorted column gaps (first column, then c − previous − 1) · bit-packed value codes.
 * @param row { columns: (number|bigint)[] strictly increasing, values: Float64Array interleaved | [re,im][] | number[],
 *              coordinateBits: 1..500 }
 * @param opts { maxEntries = 100000 }
 * @returns {Uint8Array}
 * Zero and non-finite values are rejected (as in the reference); +0/−0 components are kept distinct.
 */
export function encodeSQR1(row, opts = {}) {
  const maxEntries = opts.maxEntries || SQR1_MAX_ENTRIES;
  const bitsN = row.coordinateBits;
  if (!Number.isInteger(bitsN) || bitsN < 1 || bitsN > 500 || !Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > SQR1_MAX_ENTRIES) throw new ValidationError('SQR1: row bounds (coordinate bits 1..500, max entries 1..100000)');
  const n = row.columns.length;
  if (n < 1 || n > maxEntries) throw limitError('SQR1 row entry count', 'maxEntries', maxEntries, { entries: n }, ['split the row into chunks (encodeSQCSR1 does this)']);
  const vals = readValues(row.values, n, 'SQR1 row');
  const limit = 1n << BigInt(bitsN), deltas = [], codes = [], dict = [], lookup = new CoefficientPalette();
  let prev = -1n, maxDelta = 0n;
  for (let s = 0; s < n; s++) {
    const c = BigInt(row.columns[s]);
    if (c <= prev || c >= limit) throw new ValidationError('SQR1: column ordering or range');
    const delta = prev < 0n ? c : c - prev - 1n;
    deltas.push(delta); if (delta > maxDelta) maxDelta = delta; prev = c;
    const re = vals[2 * s], im = vals[2 * s + 1];
    if (re === 0 && im === 0) throw new ValidationError('SQR1: zero entry (structural zeros are not stored)');
    const before = lookup.size, id = lookup.intern(re, im);
    if (id === before) dict.push(lookup.bytesOf(id));
    codes.push(BigInt(id));
  }
  const dw = bitsFor(maxDelta), cw = bitsFor(dict.length - 1);
  const pd = packBits(deltas, dw), pc = packBits(codes, cw);
  const out = new Uint8Array(SQR1_HEADER + 16 * dict.length + pd.length + pc.length), dv = new DataView(out.buffer);
  out.set([0x53, 0x51, 0x52, 0x31], 0);
  dv.setUint16(4, bitsN); dv.setUint32(6, n); dv.setUint16(10, dw); dv.setUint16(12, cw); dv.setUint32(14, dict.length);
  dict.forEach((b, i) => out.set(b, SQR1_HEADER + 16 * i));
  out.set(pd, SQR1_HEADER + 16 * dict.length); out.set(pc, SQR1_HEADER + 16 * dict.length + pd.length);
  return out;
}

/**
 * Decode an SQR1 packed row. Every limit (bytes, count, widths) is checked before anything is expanded,
 * and non-canonical encodings (padding, dictionary order, unused or duplicate dictionary entries,
 * oversized delta width) are rejected.
 * @param bytes Uint8Array
 * @param opts { maxEntries = 100000, maxBytes = 8 MiB }
 * @returns { coordinateBits, columns: bigint[], values: Float64Array (interleaved), uniqueValues,
 *            encodedBytes, deltaBits, codeBits }
 */
export function decodeSQR1(bytes, opts = {}) {
  const maxEntries = opts.maxEntries || SQR1_MAX_ENTRIES, maxBytes = opts.maxBytes || 8 * 1024 * 1024;
  if (!(bytes instanceof Uint8Array)) throw new ValidationError('SQR1: expected a Uint8Array');
  if (bytes.length > maxBytes || bytes.length < SQR1_HEADER) throw limitError('SQR1 row byte size', 'maxBytes', maxBytes, { bytes: bytes.length }, ['smaller chunks']);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const bitsN = dv.getUint16(4), n = dv.getUint32(6), dw = dv.getUint16(10), cw = dv.getUint16(12), nd = dv.getUint32(14);
  if (magic !== 'SQR1' || bitsN < 1 || bitsN > 500 || n < 1 || n > Math.min(maxEntries, SQR1_MAX_ENTRIES) || nd < 1 || nd > n || dw < 1 || dw > bitsN || cw !== bitsFor(nd - 1)) throw new ValidationError('SQR1: row schema / version / limits');
  const p = SQR1_HEADER + 16 * nd, end = p + Math.ceil((dw * n) / 8);
  if (bytes.length !== end + Math.ceil((cw * n) / 8)) throw new ValidationError('SQR1: row packed length');
  const dictVals = new Float64Array(2 * nd), check = new CoefficientPalette();
  for (let i = 0; i < nd; i++) {
    const re = dv.getFloat64(SQR1_HEADER + 16 * i, true), im = dv.getFloat64(SQR1_HEADER + 16 * i + 8, true);
    if (!Number.isFinite(re) || !Number.isFinite(im) || (re === 0 && im === 0)) throw new ValidationError('SQR1: invalid dictionary value');
    if (check.intern(re, im) !== i) throw new ValidationError('SQR1: duplicate dictionary entry');
    dictVals[2 * i] = re; dictVals[2 * i + 1] = im;
  }
  const ds = unpackBits(bytes.subarray(p, end), dw, n), codes = unpackBits(bytes.subarray(end), cw, n);
  let maxDelta = 0n, nextNew = 0;
  for (const dlt of ds) if (dlt > maxDelta) maxDelta = dlt;
  if (dw !== bitsFor(maxDelta)) throw new ValidationError('SQR1: non-canonical delta width');
  const limit = 1n << BigInt(bitsN), columns = [], values = new Float64Array(2 * n);
  let prev = -1n;
  for (let s = 0; s < n; s++) {
    const c = prev < 0n ? ds[s] : prev + 1n + ds[s];
    if (c >= limit) throw new ValidationError('SQR1: decoded index range');
    columns.push(c); prev = c;
    const code = Number(codes[s]);
    if (code > nextNew || code >= nd) throw new ValidationError('SQR1: non-canonical dictionary order');
    if (code === nextNew) nextNew++;
    values[2 * s] = dictVals[2 * code]; values[2 * s + 1] = dictVals[2 * code + 1];
  }
  if (nextNew !== nd) throw new ValidationError('SQR1: unused dictionary entry');
  return { coordinateBits: bitsN, columns, values, uniqueValues: nd, encodedBytes: bytes.length, deltaBits: dw, codeBits: cw };
}

function asciiOf(bytes) { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return s; }
function isDigest(k) { return typeof k === 'string' && /^[0-9a-f]{64}$/.test(k); }
function concatBytes(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u32be(v) { return Uint8Array.of(v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); }

/**
 * Encode a matrix as an SQCSR1 root manifest plus SQR1 row chunks (layout of the Python
 * `SparseChunkStore.put`): occupied rows only, each row cut into chunks of `chunkEntries` entries, each
 * chunk addressed by its SHA-256, and the root = SHA-256 of the canonical JSON manifest
 * {"format":"SQCSR1","nnz":…,"rows":[["<row>",["<chunk digest>",…]],…],"shape":["<rows>","<cols>"]}.
 *
 * @param matrix SparseMatrix (dimensions up to 2^500)
 * @param opts { chunkEntries = 2048, zeroPolicy: 'reject' (default) | 'drop' } — the format has no
 *        explicit zeros; a matrix with zero-valued slots is rejected unless they may be dropped.
 * @returns { root: hex, manifest: Uint8Array, chunks: Map<hex, Uint8Array>, bytes: Uint8Array,
 *            stats: { rows, chunkRefs, uniqueChunks, manifestBytes, chunkBytes, totalBytes } }
 * `bytes` is a single-buffer bundle ("SQCB" · version 1 · 32-byte root · manifest · chunks) that is
 * specific to this JS port; `manifest` and `chunks` are the portable objects.
 */
export function encodeSQCSR1(matrix, opts = {}) {
  if (!(matrix instanceof SparseMatrix)) throw new ValidationError('SQCSR1: expected a SparseMatrix');
  const chunkEntries = opts.chunkEntries || 2048;
  if (!Number.isInteger(chunkEntries) || chunkEntries < 1 || chunkEntries > 2048) throw new ValidationError('SQCSR1: chunkEntries must be 1..2048');
  let m = matrix;
  if (m.dropZeros() !== m) {
    if (opts.zeroPolicy !== 'drop') throw new ValidationError("SQCSR1: the matrix has zero-valued slots, which the format cannot store; pass { zeroPolicy: 'drop' } to omit them");
    m = m.dropZeros();
  }
  const limit = 1n << 500n;
  if (BigInt(m.shape[0]) > limit || BigInt(m.shape[1]) > limit) throw limitError('SQCSR1 matrix dimension', 'coordinateBits', 500, { rows: String(m.shape[0]), cols: String(m.shape[1]) }, ['a recipe / implicit descriptor instead of stored coordinates']);
  const cb = bitsFor(BigInt(m.shape[1]) - 1n), chunks = new Map(), rowParts = [];
  let refs = 0, chunkBytes = 0;
  for (const [s0, s1] of rowGroups(m)) {
    const keys = [];
    for (let s = s0; s < s1; s += chunkEntries) {
      const e = Math.min(s1, s + chunkEntries);
      const raw = encodeSQR1({ columns: m.cols.slice(s, e), values: m.vals.slice(2 * s, 2 * e), coordinateBits: cb }, { maxEntries: chunkEntries });
      const key = sha256(raw);
      if (!chunks.has(key)) { chunks.set(key, raw); chunkBytes += raw.length; }
      keys.push(key); refs++;
    }
    rowParts.push(`["${m.rows[s0]}",[${keys.map(k => `"${k}"`).join(',')}]]`);
  }
  const manifest = utf8(`{"format":"SQCSR1","nnz":${m.nnz},"rows":[${rowParts.join(',')}],"shape":["${m.shape[0]}","${m.shape[1]}"]}`);
  const root = sha256(manifest);
  const parts = [utf8('SQCB'), Uint8Array.of(1), fromHex(root), u32be(manifest.length), manifest, u32be(chunks.size)];
  for (const raw of chunks.values()) parts.push(u32be(raw.length), raw);
  const bytes = concatBytes(parts);
  return { root, manifest, chunks, bytes, stats: { rows: rowParts.length, chunkRefs: refs, uniqueChunks: chunks.size, manifestBytes: manifest.length, chunkBytes, totalBytes: manifest.length + chunkBytes } };
}

function parseManifest(manifestBytes, maxEntries) {
  let obj;
  try { obj = JSON.parse(asciiOf(manifestBytes)); } catch { throw new ValidationError('SQCSR1: manifest is not valid JSON'); }
  const bad = () => new ValidationError('SQCSR1: invalid row manifest');
  if (!obj || obj.format !== 'SQCSR1' || !Array.isArray(obj.shape) || obj.shape.length !== 2 || !Array.isArray(obj.rows) || !Number.isInteger(obj.nnz)) throw bad();
  if (obj.shape.some(x => typeof x !== 'string' || !/^[0-9]{1,151}$/.test(x))) throw bad();
  const shape = obj.shape.map(BigInt), limit = 1n << 500n;
  if (shape[0] < 1n || shape[1] < 1n || shape[0] > limit || shape[1] > limit || obj.nnz < 0 || obj.rows.length > obj.nnz) throw bad();
  if (obj.nnz > maxEntries) throw limitError('SQCSR1 entry count', 'maxPositions', maxEntries, { positions: obj.nnz }, ['read single rows with ChunkStore.row()']);
  const rows = new Map();
  let prev = -1n, refs = 0;
  for (const r of obj.rows) {
    if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'string' || !/^[0-9]{1,151}$/.test(r[0]) || !Array.isArray(r[1]) || !r[1].length || !r[1].every(isDigest)) throw bad();
    const i = BigInt(r[0]);
    if (i <= prev || i >= shape[0]) throw bad();
    prev = i; refs += r[1].length;
    rows.set(i, r[1]);
  }
  if (refs > obj.nnz) throw bad();
  return { shape, nnz: obj.nnz, rows };
}

function decodeRowChunks(shape, keys, fetch) {
  const cb = bitsFor(shape[1] - 1n), out = new Map();
  let prev = -1n;
  for (const key of keys) {
    const raw = fetch(key);
    if (!(raw instanceof Uint8Array)) throw new IntegrityError(`SQCSR1: chunk ${key.slice(0, 12)}… is missing`);
    if (sha256(raw) !== key) throw new IntegrityError(`SQCSR1: chunk ${key.slice(0, 12)}… does not match its SHA-256 (corrupted or tampered)`);
    const row = decodeSQR1(raw, { maxEntries: 2048 });
    if (row.coordinateBits !== cb) throw new ValidationError('SQCSR1: row coordinate width mismatch');
    row.columns.forEach((c, s) => {
      if (c <= prev || c >= shape[1]) throw new ValidationError('SQCSR1: row ordering / range');
      out.set(c, [row.values[2 * s], row.values[2 * s + 1]]); prev = c;
    });
  }
  return out;
}

/**
 * Decode an SQCSR1 matrix with full integrity checking.
 * @param input the bundle bytes from `encodeSQCSR1().bytes`, or { root?, manifest, chunks } where chunks is
 *        a Map / object digest → bytes or a ChunkStore. When `root` is present the manifest must hash to it.
 * @param opts { maxPositions } and { palette } for the resulting matrix
 * @returns {SparseMatrix}
 * @throws IntegrityError when the manifest or any chunk does not match its SHA-256, or a chunk is missing.
 */
export function decodeSQCSR1(input, opts = {}) {
  let root = null, manifest, fetch;
  if (input instanceof Uint8Array) {
    if (input.length < 45 || asciiOf(input.subarray(0, 4)) !== 'SQCB' || input[4] !== 1) throw new ValidationError('SQCSR1: not an SQCB version 1 bundle');
    const dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
    root = toHex(input.subarray(5, 37));
    let p = 37;
    const take = () => { if (p + 4 > input.length) throw new ValidationError('SQCSR1: truncated bundle'); const n = dv.getUint32(p); p += 4; if (p + n > input.length) throw new ValidationError('SQCSR1: truncated bundle'); const part = input.subarray(p, p + n); p += n; return part; };
    manifest = take();
    if (p + 4 > input.length) throw new ValidationError('SQCSR1: truncated bundle');
    const count = dv.getUint32(p); p += 4;
    const map = new Map();
    for (let i = 0; i < count; i++) { const raw = take(); map.set(sha256(raw), raw); }
    if (p !== input.length) throw new ValidationError('SQCSR1: trailing bytes in bundle');
    fetch = (k) => map.get(k);
  } else if (input && input.manifest instanceof Uint8Array && input.chunks) {
    root = input.root || null; manifest = input.manifest;
    const src = input.chunks;
    fetch = src instanceof ChunkStore ? (k) => (src.has(k) ? src.get(k) : undefined) : src instanceof Map ? (k) => src.get(k) : (k) => src[k];
  } else throw new ValidationError('SQCSR1: expected bundle bytes or { manifest, chunks }');
  if (root !== null && sha256(manifest) !== root) throw new IntegrityError('SQCSR1: root manifest does not match its SHA-256 (corrupted or tampered)');
  const { shape, nnz, rows } = parseManifest(manifest, opts.maxPositions || DEFAULT_CAPS.maxPositions);
  const triplets = [];
  for (const [i, keys] of rows) for (const [c, v] of decodeRowChunks(shape, keys, fetch)) triplets.push([i, c, v[0], v[1]]);
  if (triplets.length !== nnz) throw new ValidationError('SQCSR1: manifest support mismatch');
  return SparseMatrix.fromTriplets(shape, triplets, { palette: opts.palette || null });
}

/**
 * In-memory content-addressed chunk store (the JS counterpart of the Python `SparseChunkStore`, without
 * SQLite). Chunks and root manifests are immutable and keyed by SHA-256; identical chunks are stored
 * once. `put` of a matrix is all-or-nothing against the byte quota. Digests are integrity checks only.
 */
export class ChunkStore {
  /** @param opts { maxBytes = 64 MiB (logical bytes incl. 64 per digest), maxEntries = 100000, chunkEntries = 2048 } */
  constructor(opts = {}) {
    this.maxBytes = opts.maxBytes || DEFAULT_CAPS.maxBytes; this.maxEntries = opts.maxEntries || 100_000; this.chunkEntries = opts.chunkEntries || 2048;
    this.chunks = new Map(); this.roots = new Map();
    this.bytes = 0; this.puts = 0; this.dedupHits = 0; this.bytesDeduped = 0;
  }
  /** Store raw chunk bytes; returns the SHA-256 hex digest. Re-putting identical bytes is a dedup hit. */
  put(bytes) { return this._put(this.chunks, bytes); }
  _put(table, bytes) {
    if (!(bytes instanceof Uint8Array)) throw new ValidationError('ChunkStore.put: expected a Uint8Array');
    const key = sha256(bytes);
    this.puts++;
    if (table.has(key)) { this.dedupHits++; this.bytesDeduped += bytes.length; return key; }
    if (this.bytes + bytes.length + 64 > this.maxBytes) throw limitError('content store quota', 'maxBytes', this.maxBytes, { bytes: this.bytes + bytes.length + 64 }, ['a larger store', 'remove unused roots by creating a new store']);
    table.set(key, Uint8Array.from(bytes)); this.bytes += bytes.length + 64;
    return key;
  }
  /** True when a chunk with this digest is stored. */
  has(digest) { return this.chunks.has(digest); }
  /** Chunk bytes by digest, re-verified against the digest. Throws IntegrityError on mismatch, ValidationError when absent. */
  get(digest) { return this._get(this.chunks, digest); }
  _get(table, digest) {
    if (!isDigest(digest)) throw new ValidationError('ChunkStore: invalid content key');
    const raw = table.get(digest);
    if (!raw) throw new ValidationError(`ChunkStore: no content for ${digest.slice(0, 12)}…`);
    if (sha256(raw) !== digest) throw new IntegrityError(`ChunkStore: content ${digest.slice(0, 12)}… failed its integrity check`);
    return raw;
  }
  /** Store a matrix (SQCSR1); returns the root digest. Nothing is stored when the quota would be exceeded. */
  putMatrix(matrix, opts = {}) {
    if (matrix.nnz > this.maxEntries) throw limitError('matrix support for the chunk store', 'maxEntries', this.maxEntries, { positions: matrix.nnz }, ['a store with a larger maxEntries']);
    const enc = encodeSQCSR1(matrix, { chunkEntries: this.chunkEntries, ...opts });
    let extra = this.roots.has(enc.root) ? 0 : enc.manifest.length + 64;
    for (const [k, raw] of enc.chunks) if (!this.chunks.has(k)) extra += raw.length + 64;
    if (this.bytes + extra > this.maxBytes) throw limitError('content store quota (nothing was stored)', 'maxBytes', this.maxBytes, { bytes: this.bytes + extra }, ['a larger store']);
    for (const raw of enc.chunks.values()) this._put(this.chunks, raw);
    this._put(this.roots, enc.manifest);
    return enc.root;
  }
  _manifest(root) { return parseManifest(this._get(this.roots, root), this.maxEntries); }
  /** One row of a stored matrix as Map<bigint column, [re, im]>; only that row's chunks are read. */
  row(root, index) {
    const { shape, rows } = this._manifest(root);
    const i = BigInt(index);
    if (i < 0n || i >= shape[0]) throw new ValidationError('ChunkStore.row: row index out of range');
    return decodeRowChunks(shape, rows.get(i) || [], (k) => this.chunks.get(k));
  }
  /** Load a stored matrix by root digest (every chunk is verified). */
  getMatrix(root, opts = {}) { return decodeSQCSR1({ root, manifest: this._get(this.roots, root), chunks: this.chunks }, { maxPositions: this.maxEntries, ...opts }); }
  /** { roots, chunks, logicalBytes (payload + 64 per digest), puts, dedupHits, bytesDeduped } */
  stats() { return { roots: this.roots.size, chunks: this.chunks.size, logicalBytes: this.bytes, puts: this.puts, dedupHits: this.dedupHits, bytesDeduped: this.bytesDeduped }; }
}

/**
 * Structure-only selected-output plan over two stored matrices (Python: `engine.chunk_formula_plan`).
 * Only the rows needed for the requested positions are read, so 2^500 × 2^500 operands are fine when
 * the touched rows are small.
 * @param store ChunkStore; leftRoot / rightRoot root digests; positions [[i, j], …]
 * @param opts { maxTerms = 100000 }
 * @returns { leftShape, rightShape, positions, terms: [[i, j, k]], evaluate(store, leftRoot, rightRoot) }
 *   evaluate returns Map "i,j" → [re, im]; it may be given other roots as long as every touched row has
 *   the planned column pattern (otherwise PatternMismatchError).
 */
export function chunkFormulaPlan(store, leftRoot, rightRoot, positions, opts = {}) {
  if (!(store instanceof ChunkStore)) throw new ValidationError('chunkFormulaPlan: chunk store required');
  const maxTerms = opts.maxTerms || 100_000;
  const L = store._manifest(leftRoot), R = store._manifest(rightRoot);
  if (L.shape[1] !== R.shape[0]) throw new ValidationError('chunkFormulaPlan: inner dimensions differ');
  const ps = positions.map(([i, j]) => [BigInt(i), BigInt(j)]);
  if (!ps.length || ps.length > 10_000 || new Set(ps.map(p => `${p[0]},${p[1]}`)).size !== ps.length) throw new ValidationError('chunkFormulaPlan: 1..10000 distinct positions required');
  for (const [i, j] of ps) if (i < 0n || i >= L.shape[0] || j < 0n || j >= R.shape[1]) throw new ValidationError('chunkFormulaPlan: position out of range');
  const fetch = (k) => store.chunks.get(k);
  const left = new Map(), right = new Map(), terms = [];
  let work = 0;
  for (const [i, j] of ps) {
    if (!left.has(i)) left.set(i, decodeRowChunks(L.shape, L.rows.get(i) || [], fetch));
    for (const k of left.get(i).keys()) {
      if (++work > maxTerms) throw limitError('stored formula work', 'maxTerms', maxTerms, { terms: `more than ${maxTerms}` }, ['fewer positions', 'raise maxTerms']);
      if (!right.has(k)) right.set(k, decodeRowChunks(R.shape, R.rows.get(k) || [], fetch));
      if (right.get(k).has(j)) terms.push([i, j, k]);
    }
  }
  const sig = (m) => [...m.keys()].join(',');
  const leftPatterns = [...left].map(([i, m]) => [i, sig(m)]), rightPatterns = [...right].map(([k, m]) => [k, sig(m)]);
  return Object.freeze({
    kind: 'ChunkFormulaPlan', leftShape: L.shape, rightShape: R.shape, positions: ps, terms,
    evaluate(st, lRoot, rRoot) {
      const l = st._manifest(lRoot), r = st._manifest(rRoot);
      if (l.shape[0] !== L.shape[0] || l.shape[1] !== L.shape[1] || r.shape[0] !== R.shape[0] || r.shape[1] !== R.shape[1]) throw new PatternMismatchError('chunkFormulaPlan: stored formula shape changed');
      const get = (k) => st.chunks.get(k), lv = new Map(), rv = new Map();
      for (const [i, pat] of leftPatterns) { const m = decodeRowChunks(l.shape, l.rows.get(i) || [], get); if (sig(m) !== pat) throw new PatternMismatchError(`chunkFormulaPlan: pattern of touched left row ${i} changed; recompile`); lv.set(i, m); }
      for (const [k, pat] of rightPatterns) { const m = decodeRowChunks(r.shape, r.rows.get(k) || [], get); if (sig(m) !== pat) throw new PatternMismatchError(`chunkFormulaPlan: pattern of touched right row ${k} changed; recompile`); rv.set(k, m); }
      const out = new Map();
      for (const [i, j] of ps) out.set(`${i},${j}`, [0, 0]);
      for (const [i, j, k] of terms) {
        const a = lv.get(i).get(k), b = rv.get(k).get(j), acc = out.get(`${i},${j}`);
        acc[0] += a[0] * b[0] - a[1] * b[1]; acc[1] += a[0] * b[1] + a[1] * b[0];
      }
      for (const v of out.values()) if (!Number.isFinite(v[0]) || !Number.isFinite(v[1])) throw new ValidationError('chunkFormulaPlan: non-finite product');
      return out;
    },
  });
}

// ── numeric result cache and sessions ────────────────────────────────────────

/** Cost model of the admission rule: hashing this many input bytes is charged as one multiply-add. */
export const HASH_BYTES_PER_WORK_UNIT = 4;

/**
 * Bounded numeric result cache. Keys must already contain namespace, dtype, precision, exactness and
 * every input digest. Policies: 'lru', 'work_priority' (evict the lowest saved-work-per-byte first and
 * never evict a more valuable entry for a less valuable one) and 'disabled'.
 * Admission ('model', default): a result is admitted only when the work it saves exceeds the modelled
 * cost of hashing its inputs (inputBytes / HASH_BYTES_PER_WORK_UNIT). 'always' and 'never' override.
 */
export class NumericCache {
  constructor(opts = {}) {
    this.policy = opts.policy || 'work_priority';
    if (!['lru', 'work_priority', 'disabled'].includes(this.policy)) throw new ValidationError(`unknown cache policy "${this.policy}"`);
    this.admission = opts.admission || 'model';
    if (!['model', 'always', 'never'].includes(this.admission)) throw new ValidationError(`unknown admission rule "${this.admission}"`);
    this.maxBytes = opts.maxBytes || 16 * 1024 * 1024; this.maxEntries = opts.maxEntries || 256;
    this.map = new Map(); this.bytes = 0;
    this.c = { hits: 0, misses: 0, admitted: 0, rejectedUnprofitable: 0, rejectedBudget: 0, evictions: 0, savedWork: 0 };
  }
  /** Cached value or undefined; counts a hit or a miss. */
  get(key) {
    const e = this.map.get(key);
    if (!e) { this.c.misses++; return undefined; }
    this.c.hits++; this.c.savedWork += e.work;
    this.map.delete(key); this.map.set(key, e);
    return e.value;
  }
  /** Try to admit a result; returns true when it was stored. */
  admit(key, value, bytes, work, inputBytes) {
    if (this.policy === 'disabled' || this.admission === 'never') { this.c.rejectedUnprofitable++; return false; }
    if (this.admission === 'model' && !(work > inputBytes / HASH_BYTES_PER_WORK_UNIT)) { this.c.rejectedUnprofitable++; return false; }
    const size = bytes + 128;
    if (size > this.maxBytes) { this.c.rejectedBudget++; return false; }
    const score = work / size;
    const victims = this.policy === 'lru' ? [...this.map.keys()] : [...this.map.keys()].sort((a, b) => this.map.get(a).score - this.map.get(b).score);
    const evict = [];
    let used = this.bytes, count = this.map.size;
    for (const k of victims) {
      if (used + size <= this.maxBytes && count < this.maxEntries) break;
      const e = this.map.get(k);
      if (this.policy === 'work_priority' && e.score >= score) break;
      evict.push(k); used -= e.size; count--;
    }
    if (used + size > this.maxBytes || count >= this.maxEntries) { this.c.rejectedBudget++; return false; }
    for (const k of evict) { this.bytes -= this.map.get(k).size; this.map.delete(k); this.c.evictions++; }
    this.map.set(key, { value, size, work, score }); this.bytes += size; this.c.admitted++;
    return true;
  }
  clear() { this.map.clear(); this.bytes = 0; }
  /** { policy, admission, entries, bytes, maxBytes, maxEntries, hits, misses, admitted, rejectedUnprofitable, rejectedBudget, evictions, savedWork } */
  stats() { return { policy: this.policy, admission: this.admission, entries: this.map.size, bytes: this.bytes, maxBytes: this.maxBytes, maxEntries: this.maxEntries, ...this.c }; }
}

let SESSION_COUNTER = 0;

/**
 * Numeric expression session (Python: `engine.numeric_session(policy=…)`): a private, bounded table of
 * numeric results keyed by bound-expression digests. Structural plans come from the engine's caches;
 * numeric results never leave the session.
 */
export class NumericSession {
  constructor(engine, opts = {}) {
    this.engine = engine; this.id = `session-${++SESSION_COUNTER}`;
    this.cache = new NumericCache(opts);
    this.handles = new Map(); this.values = new WeakMap(); this.errors = new Map(); this.closed = false; this.work = 0;
  }
  /**
   * Evaluate an expression.
   * @param expr MatrixIR node (leaves: IR.constant(matrix), or IR.matrixRef(name, …) bound through `bindings`)
   * @param bindings { name: SparseMatrix | slot values, coefficientName: number | [re, im] }
   * @param opts { precision: 'complex128' (default, exact namespace) | 'complex64' (approximate namespace,
   *               requires `tolerance`: the result is checked against the complex128 reference and
   *               rejected when the Frobenius error exceeds it), caps }
   * @returns { handle, value: SparseMatrix, work, misses, hits, namespace, precision, error, ms }
   *   `work` = multiply-adds performed by this call (0 when the root result was cached), `misses` /
   *   `hits` = plan nodes computed / served from the session cache. The same bound expression returns
   *   the same `handle` object.
   */
  evaluate(expr, bindings = {}, opts = {}) {
    if (this.closed) throw new ValidationError('numeric session closed');
    const t0 = now();
    const precision = opts.precision || 'complex128';
    let namespace;
    if (precision === 'complex128') {
      if (opts.tolerance !== undefined) throw new ValidationError('the exact namespace has no approximation tolerance');
      namespace = 'exact|c16|complex128|bitwise';
    } else if (precision === 'complex64') {
      if (!(typeof opts.tolerance === 'number' && Number.isFinite(opts.tolerance) && opts.tolerance >= 0)) throw new ValidationError('complex64 evaluation needs an explicit absolute tolerance');
      namespace = `approx|c16|complex64|tol=${opts.tolerance}`;
    } else throw new ValidationError(`unknown precision "${precision}"`);
    const patterns = {};
    for (const [name, v] of Object.entries(bindings)) if (v instanceof SparseMatrix) patterns[name] = v;
    const p = this.engine.plan(expr, { patterns, caps: opts.caps });
    let bound = bind(p, bindings);
    if (precision === 'complex64') {
      const vals = {};
      for (const [name, v] of Object.entries(bound.vals)) vals[name] = v.map(Math.fround);
      bound = Object.freeze({ ...bound, vals, sources: {} });
    }
    const cache = this.cache, prefix = `SQNUM1|${TEMPLATE_VERSION}|${namespace}|`;
    const hook = { get: (d) => cache.get(prefix + d), admit: (d, out, work, inputBytes) => cache.admit(prefix + d, out, out.byteLength, work, inputBytes) };
    const run = executePlan(p, bound, { cache: hook, caps: opts.caps });
    const key = prefix + run.rootDigest;
    let error = 0, vals = run.vals;
    if (precision === 'complex64') {
      vals = run.vals.map(Math.fround);
      if (this.errors.has(key) && run.work === 0) error = this.errors.get(key);
      else {
        const ref = executePlan(p, bind(p, bindings), { caps: opts.caps }).vals;
        let s = 0;
        for (let i = 0; i < ref.length; i++) s += (ref[i] - vals[i]) ** 2;
        error = Math.sqrt(s);
        if (!(error <= opts.tolerance)) throw new ValidationError(`approximation error ${error} exceeds the tolerance ${opts.tolerance}; nothing was returned`, { error, tolerance: opts.tolerance });
        this.errors.set(key, error);
      }
    }
    let handle = this.handles.get(key);
    if (!handle) {
      handle = Object.freeze({ sessionId: this.id, digest: run.rootDigest, namespace, shape: p.shape.map(jsonDim) });
      if (this.handles.size > 4 * this.cache.maxEntries) this.handles.clear();
      this.handles.set(key, handle);
    }
    const value = resultMatrix(p.nodes[p.root].pattern, vals, null, 'drop');
    this.values.set(handle, value);
    this.work += run.work;
    this.engine._count.workUnits += run.work;
    return { handle, value, work: run.work, misses: run.misses, hits: run.hits, namespace, precision, error, ms: now() - t0 };
  }
  /** Value of a handle issued by this session (still available after cache eviction). */
  resolve(handle) {
    if (this.closed) throw new ValidationError('numeric session closed');
    const v = handle && handle.sessionId === this.id ? this.values.get(handle) : undefined;
    if (!v) throw new ValidationError('foreign or unknown numeric result handle');
    return v;
  }
  /** Cache counters plus { sessionId, work, closed }. */
  stats() { return { sessionId: this.id, work: this.work, closed: this.closed, ...this.cache.stats() }; }
  clear() { this.cache.clear(); this.handles.clear(); this.errors.clear(); }
  close() { this.clear(); this.closed = true; }
}

// ── the engine ───────────────────────────────────────────────────────────────

function withProvenance(obj, reuse, cache) {
  const view = Object.create(obj);
  view.provenance = { reuse, cache };
  return view;
}

/**
 * MatrixEngine: ties palette, block library, expression cache, plan cache and numeric sessions together.
 * Reuse is probed largest object first: workflow (whole circuit) → block → expression → plan → scalar.
 * Every counter in `stats()` is measured; nothing is estimated after the fact.
 */
export class MatrixEngine {
  /**
   * @param opts { caps, maxPlans = 256, maxCachedTerms = 500000, maxBlocks = 256, maxWorkflows = 64,
   *               seedBlocks = true (pre-plan the block patterns of the standard gate set) }
   */
  constructor(opts = {}) {
    this.caps = resolveCaps(opts.caps);
    this.maxPlans = opts.maxPlans || 256; this.maxCachedTerms = opts.maxCachedTerms || 500_000;
    this.maxBlocks = opts.maxBlocks || 256; this.maxWorkflows = opts.maxWorkflows || 64;
    this.seedBlocks = opts.seedBlocks !== false;
    this.palette = new CoefficientPalette();
    this.dag = new ExprDag();
    this._ctx = { kernel: (kind, a, b, select, caps) => this._kernel(kind, a, b, select, caps) };
    this.reset();
  }

  /** Drop every cache and counter (the caps stay). */
  reset() {
    this.palette.clear(); this.dag.clear();
    this._plans = new Map(); this._cachedTerms = 0;
    this._exprs = new Map(); this._blocks = new Map(); this._local = new Map(); this._workflows = new Map();
    this._count = { plansCompiled: 0, plansReused: 0, planEvictions: 0, blockHits: 0, blockMisses: 0, blocksSeeded: 0, expressionHits: 0, expressionMisses: 0, workflowHits: 0, workflowMisses: 0, workUnits: 0, gateApplications: 0, compileMs: 0, numericMs: 0 };
    if (this.seedBlocks) this._seed();
  }

  _seed() {
    for (const g of Object.values(GATES)) {
      if (g.kind !== 'unitary' || g.variadic || !g.nq) continue;
      const { u } = resolveOp({ gate: g.id, qubits: Array.from({ length: g.nq }, (_, i) => i), params: g.params.map((_, i) => 0.37 + 0.41 * i) });
      const d = Math.round(Math.sqrt(u.length / 2)), key = blockKeyOf(u, d);
      if (!this._blocks.has(key)) { this._blocks.set(key, makeBlock(u, d)); this._count.blocksSeeded++; }
    }
  }

  // matrices coded with the engine palette
  /** SparseMatrix.fromTriplets coded with the engine palette. */
  sparse(shape, triplets, opts = {}) { return SparseMatrix.fromTriplets(shape, triplets, { palette: this.palette, ...opts }); }
  /** SparseMatrix.fromDense coded with the engine palette. */
  fromDense(m, opts = {}) { return SparseMatrix.fromDense(m, { palette: this.palette, ...opts }); }
  /** SparseMatrix.fromGate coded with the engine palette. */
  fromGate(op, opts = {}) { return SparseMatrix.fromGate(op, { palette: this.palette, ...opts }); }

  _kernel(kind, a, b, select, caps) {
    const sel = kind === 'product' ? normSelect(select, [a.shape[0], b.shape[1]]) : null;
    const key = `${kind}|${a.patternKey}|${b.patternKey}|${sel ? sel.key : ''}`;
    const hit = this._plans.get(key);
    if (hit) {
      if (hit.nTerms > caps.maxTerms) throw limitError('cached structural plan', 'maxTerms', caps.maxTerms, { terms: hit.nTerms }, ['select specific outputs', 'raise caps.maxTerms explicitly']);
      this._plans.delete(key); this._plans.set(key, hit);
      this._count.plansReused++;
      return { kernel: hit, reuse: 'plan', cache: 'hit' };
    }
    const t0 = now();
    const kernel = kind === 'product' ? compileProduct(a, b, { select: sel, caps }) : compileTensor(a, b, caps);
    this._count.compileMs += now() - t0; this._count.plansCompiled++;
    this._plans.set(key, kernel); this._cachedTerms += kernel.nTerms;
    while (this._plans.size > this.maxPlans || (this._cachedTerms > this.maxCachedTerms && this._plans.size > 1)) {
      const [oldKey, old] = this._plans.entries().next().value;
      this._plans.delete(oldKey); this._cachedTerms -= old.nTerms; this._count.planEvictions++;
    }
    return { kernel, reuse: 'none', cache: 'miss' };
  }

  /**
   * Plan with reuse (Python: `engine.plan`).
   *   plan(a, b, opts?)   two SparseMatrix / Pattern operands → ProductPlan for a·b (has .formulas(),
   *                        .evaluate(a, b), .explain(i, j), .selected(a, b, positions))
   *   plan(expr, opts?)   a MatrixIR expression → StructuralPlan; opts = caps or { caps, patterns, select }
   * The returned object carries `provenance = { reuse, cache }` for this particular call.
   */
  plan(x, y, z) {
    if (x instanceof SparseMatrix || x instanceof Pattern) {
      const opts = z || {};
      const r = this._kernel('product', patternOf(x), patternOf(y), opts.select || null, opts.caps ? resolveCaps(opts.caps) : this.caps);
      return withProvenance(r.kernel, r.reuse, r.cache);
    }
    const opts = splitPlanOpts(y || {});
    const caps = opts.caps ? resolveCaps(opts.caps) : this.caps;
    const expr = this.dag.intern(matrixArg(x, 'plan'));
    const sel = opts.select ? normSelect(opts.select, expr.shape) : null;
    const given = opts.patterns ? Object.keys(opts.patterns).sort().map(n => `${n}=${patternOf(opts.patterns[n]).patternKey}`).join('|') : '';
    const key = `${expr.key}|${sel ? sel.key : ''}|${given}`;
    const hit = this._exprs.get(key);
    if (hit) {
      if (hit.estimates.terms > caps.maxTerms) throw limitError('cached expression plan', 'maxTerms', caps.maxTerms, { terms: hit.estimates.terms }, ['select specific outputs', 'raise caps.maxTerms explicitly']);
      this._count.expressionHits++;
      this._exprs.delete(key); this._exprs.set(key, hit);
      return new StructuralPlan({ ...hit, caps, provenance: { reuse: 'expression', cache: 'hit' } });
    }
    this._count.expressionMisses++;
    const t0 = now();
    const built = buildPlan(expr, { ...opts, caps }, this._ctx);
    this._count.compileMs += now() - t0;
    built.provenance = { reuse: 'none', cache: 'miss' };
    this._exprs.set(key, built);
    if (this._exprs.size > this.maxPlans) this._exprs.delete(this._exprs.keys().next().value);
    return built;
  }

  /** Structural product plan with reuse (Python: `compile_product`). @returns {ProductPlan} */
  compileProduct(a, b, opts = {}) { return this.plan(patternOf(a), patternOf(b), opts); }

  /** Bind values to a plan; see `bind`. Leaves whose coefficients were all already in the palette are marked for explainPlan ('scalar'). */
  bind(p, values = {}) {
    const bound = bind(p, values);
    for (const src of Object.values(bound.sources)) if (!src.codes || src.palette !== this.palette) { const before = this.palette.size; src.encode(this.palette); src.scalarReuse = this.palette.size === before && src.nnz > 0; }
    return bound;
  }

  /** Evaluate a plan (StructuralPlan with a bindings object, or ProductPlan with { A, B }). @returns {SparseMatrix} */
  evaluate(p, values = {}, opts = {}) {
    if (p instanceof ProductPlan) { this._count.workUnits += p.nTerms; return p.evaluate(values.A, values.B, opts); }
    return this.evaluateDetailed(p, values, opts).value;
  }

  /** Like `evaluateDetailed`, charging the engine's work counters. @returns { value, report } */
  evaluateDetailed(p, values = {}, opts = {}) {
    const r = evaluateDetailed(p, values, { caps: this.caps, ...opts });
    this._count.workUnits += r.report.work; this._count.numericMs += r.report.numericMs;
    return r;
  }

  /** a·b through the plan cache (Python: `engine.multiply`). @returns {SparseMatrix} */
  multiply(a, b, opts = {}) {
    const r = this._kernel('product', a.pattern, b.pattern, null, this.caps);
    const t0 = now();
    const out = r.kernel.evaluate(a, b, opts);
    this._count.numericMs += now() - t0; this._count.workUnits += r.kernel.nTerms;
    return out;
  }

  /** explainPlan for a plan produced by this engine; see `explainPlan`. */
  explainPlan(p, report = null) { return explainPlan(p, report); }

  _localPlan(width, wires, controls, u, d) {
    const bkey = blockKeyOf(u, d);
    let block = this._blocks.get(bkey), blockHit = true;
    if (block) this._count.blockHits++;
    else {
      blockHit = false; this._count.blockMisses++;
      block = makeBlock(u, d);
      this._blocks.set(bkey, block);
      if (this._blocks.size > this.maxBlocks) this._blocks.delete(this._blocks.keys().next().value);
    }
    const key = `${bkey}|${width}|${wires.join(',')}|${controls.join(',')}`;
    let p = this._local.get(key);
    if (p) { this._count.plansReused++; return { plan: p, reuse: 'plan', cache: 'hit', blockKey: bkey }; }
    const t0 = now();
    p = placeBlock(width, wires, controls, block);
    this._count.compileMs += now() - t0; this._count.plansCompiled++;
    this._local.set(key, p);
    if (this._local.size > 16 * this.maxPlans) this._local.delete(this._local.keys().next().value);
    return { plan: p, reuse: blockHit ? 'block' : 'none', cache: 'miss', blockKey: bkey };
  }

  /** Local gate plan through the block library and plan cache (Python: `compile_local_gate`). @returns {LocalGatePlan} with `provenance` */
  compileLocalGate(width, wires, matrixPattern, opts = {}) {
    const { u, d } = denseLocal(matrixPattern, 'compileLocalGate');
    const r = this._localPlan(width, wires, opts.controls || [], u, d);
    return withProvenance(r.plan, r.reuse, r.cache);
  }

  /** Apply a local gate plan (Python: `apply_gate`); see `applyGate`. @returns {SparseState} */
  applyGate(state, gatePlan, matrixValues, opts = {}) {
    const out = applyGate(state, gatePlan, matrixValues, { caps: this.caps, ...opts });
    this._count.workUnits += out.info.work; this._count.gateApplications++;
    return out;
  }

  /** Reusable local formula (Python: `engine.local_formula(width, wires, matrix)`); see `localFormula`. */
  localFormula(width, wires, matrix, opts = {}) {
    const { u, d } = denseLocal(matrix, 'localFormula');
    const r = this._localPlan(width, wires, opts.controls || [], u, d);
    return localFormula(width, wires, u, { caps: this.caps, ...opts, _plan: r.plan });
  }

  /**
   * Numeric session (Python: `engine.numeric_session(policy=…)`).
   * @param policy 'work_priority' (default) | 'lru' | 'disabled', or { policy, admission, maxBytes, maxEntries }
   * @returns {NumericSession}
   */
  numericSession(policy = 'work_priority') { return new NumericSession(this, typeof policy === 'string' ? { policy } : policy); }

  /** New in-memory content-addressed store (Python: `engine.sparse_chunk_store`). */
  chunkStore(opts = {}) { return new ChunkStore(opts); }
  /** See `chunkFormulaPlan` (Python: `engine.chunk_formula_plan`). */
  chunkFormulaPlan(store, leftRoot, rightRoot, positions, opts = {}) { return chunkFormulaPlan(store, leftRoot, rightRoot, positions, { maxTerms: this.caps.maxTerms, ...opts }); }

  /**
   * Run a static circuit on the sparse BigInt-indexed kernel through workflow → block → plan reuse.
   *
   * @param circuit Circuit or its JSON (1..500 qubits; every gate must act on ≤ 8 target wires)
   * @param opts { caps, shots = 1024, seed = 1, params = {}, measureWarm = false }
   * @returns the standard run result
   *   { backend: 'matrix-engine', qubits, clbits, shots, dynamic: false, counts, measured,
   *     probabilities: Float64Array | null (only when qubits ≤ 20), state: SparseState, elapsedMs,
   *     support, memoryBytes (logical bytes of the support), norm, amplitudes: [{index, bitstring,
   *     amplitude, probability}] (up to 64, most probable first), notes: [string],
   *     engine: { plansCompiled, plansReused, blockHits, expressionHits, workflowHit, scalarInterned,
   *               paletteSize, cacheBytes, workUnits, gates, peakSupport, paths: {diagonal, monomial,
   *               general}, droppedZeros, coldMs, warmMs? } }
   *   engine.* counters are deltas of THIS call. `expressionHits` is 1 when the whole circuit structure
   *   (the workflow) was found in the cache; block and plan probes are then skipped. `coldMs` is the
   *   evolution time of a call that compiled at least one plan (null otherwise); `warmMs` is the
   *   evolution time of a fully reused pass — this call's own when nothing was compiled, or an
   *   immediate second pass when opts.measureWarm is true. Both are measured, including the arithmetic.
   * @throws ValidationError for dynamic circuits (mid-circuit measurement, reset, feed-forward): use the
   *         statevector backend. ResourceLimitExceeded when the reachable support outgrows the caps.
   */
  runCircuit(circuit, opts = {}) {
    const t0 = now();
    const caps = opts.caps ? resolveCaps({ ...this.caps, ...opts.caps }) : this.caps;
    const c = Circuit.from(circuit);
    c.validate();
    const b = c.bind(opts.params || {});
    const width = b.qubits;
    checkWidth(width);
    const gates = [], measureMap = [], measured = new Set();
    for (const op of b.ops) {
      const g = gateDef(op.gate);
      if (g.kind === 'barrier' || g.kind === 'delay') continue;
      const dyn = (why) => new ValidationError(`matrix-engine runCircuit handles static circuits only (${why}); use the statevector backend's run() for dynamic circuits (≤ 26 qubits).`);
      if (op.cond) throw dyn('classical feed-forward');
      if (g.kind === 'reset') throw dyn('reset');
      if (g.kind === 'measure') { if (measured.has(op.qubits[0])) throw dyn('repeated measurement'); measured.add(op.qubits[0]); measureMap.push([op.qubits[0], op.clbits[0]]); continue; }
      if ([...op.qubits, ...(op.controls || [])].some(q => measured.has(q))) throw dyn('gate after measurement');
      const { targets, controls, u } = resolveOp(op);
      if (targets.length > MAX_LOCAL_WIRES) throw new ValidationError(`gate "${op.gate}" acts on ${targets.length} target wires; the local kernel supports at most ${MAX_LOCAL_WIRES}`);
      gates.push({ name: op.gate, targets, controls, u: u instanceof Float64Array ? u : Float64Array.from(u), d: 1 << targets.length });
    }
    const before = { ...this._count }, paletteBefore = this.palette.size;
    for (const g of gates) for (let q = 0; q < g.u.length; q += 2) this.palette.intern(g.u[q], g.u[q + 1]);
    const pass = () => {
      const tp = now();
      const wfKey = sha256(`SQWF1|${width}|` + gates.map(g => `${blockKeyOf(g.u, g.d)}@${g.targets.join(',')}|${g.controls.join(',')}`).join(';'));
      let plans = this._workflows.get(wfKey), workflowHit = false;
      if (plans) { workflowHit = true; this._count.workflowHits++; this._count.expressionHits++; this._count.plansReused += plans.length; }
      else {
        this._count.workflowMisses++;
        plans = gates.map(g => this._localPlan(width, g.targets, g.controls, g.u, g.d).plan);
        this._workflows.set(wfKey, plans);
        if (this._workflows.size > this.maxWorkflows) this._workflows.delete(this._workflows.keys().next().value);
      }
      let state = SparseState.basis(width, 0n), work = 0, peak = 1, dropped = 0;
      const paths = { diagonal: 0, monomial: 0, general: 0 };
      for (let i = 0; i < gates.length; i++) {
        if (now() - t0 > caps.maxMs) throw limitError(`circuit run ran out of time at gate ${i}`, 'maxMs', caps.maxMs, { elapsedMs: Math.round(now() - t0), gateIndex: i, support: state.size }, ['raise caps.maxMs explicitly', 'a backend suited to the circuit (stabilizer / MPS / dense statevector)']);
        try { state = applyGate(state, plans[i], gates[i].u, { _caps: caps, _trusted: true }); } catch (e) {
          if (!(e instanceof ResourceLimitExceeded)) throw e;
          let bound = BigInt(state.size);
          const full = 1n << BigInt(width);
          for (let j = i; j < gates.length && bound < full; j++) bound *= BigInt(plans[j].block.fanout);
          if (bound > full) bound = full;
          throw limitError(`sparse-state run of a ${width}-qubit circuit stopped at gate ${i} ("${gates[i].name}" on [${gates[i].targets.join(', ')}])`, e.cap, e.limit,
            { gateIndex: i, gate: gates[i].name, supportBefore: state.size, supportUpperBoundAtEnd: bound.toString(), denseStateBytes: (16n << BigInt(width)).toString() }, e.alternatives);
        }
        work += state.info.work; dropped += state.info.droppedZeros; paths[state.info.path]++;
        if (state.size > peak) peak = state.size;
      }
      if (b.phase) { const cr = Math.cos(b.phase), ci = Math.sin(b.phase); for (const a of state.amps.values()) { const r = a[0]; a[0] = r * cr - a[1] * ci; a[1] = r * ci + a[1] * cr; } }
      this._count.workUnits += work; this._count.gateApplications += gates.length;
      return { state, work, peak, dropped, paths, workflowHit, ms: now() - tp };
    };
    const first = pass();
    const d = (k) => this._count[k] - before[k];
    const firstDelta = { plansCompiled: d('plansCompiled'), plansReused: d('plansReused'), blockHits: d('blockHits'), expressionHits: d('expressionHits'), workUnits: d('workUnits') };
    let coldMs = firstDelta.plansCompiled > 0 ? first.ms : null, warmMs = firstDelta.plansCompiled === 0 ? first.ms : undefined;
    if (opts.measureWarm && warmMs === undefined) warmMs = pass().ms;
    const state = first.state, shots = opts.shots ?? 1024, counts = {};
    const sorted = state.entries();
    let norm = 0;
    for (const [, a] of sorted) norm += a[0] * a[0] + a[1] * a[1];
    if (measureMap.length && shots > 0) {
      const rand = rng(opts.seed ?? 1), cdf = new Float64Array(sorted.length), tally = new Map();
      let acc = 0;
      sorted.forEach(([, a], i) => { acc += a[0] * a[0] + a[1] * a[1]; cdf[i] = acc; });
      const keyOf = sorted.map(([idx]) => { const bits = new Array(b.clbits).fill('0'); for (const [q, cl] of measureMap) bits[b.clbits - 1 - cl] = (idx >> BigInt(q)) & 1n ? '1' : '0'; return bits.join(''); });
      for (let s = 0; s < shots; s++) {
        const r = rand() * acc;
        let lo = 0, hi = sorted.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] > r) hi = mid; else lo = mid + 1; }
        tally.set(keyOf[lo], (tally.get(keyOf[lo]) || 0) + 1);
      }
      for (const [k, v] of tally) counts[k] = v;
    }
    let probabilities = null;
    if (width <= 20) { probabilities = new Float64Array(2 ** width); for (const [idx, a] of sorted) probabilities[Number(idx)] = a[0] * a[0] + a[1] * a[1]; }
    const notes = [
      `Sparse exact run: ${state.size} of 2^${width} basis states are reachable; this demonstrates structured-state handling, not general ${width}-qubit simulation.`,
      'Only amplitudes that are exactly 0+0i were dropped; no approximation or pruning was applied.',
    ];
    if (width > 20) notes.push('probabilities is null above 20 qubits; read the support from `amplitudes` / `state`.');
    if (Math.abs(norm - 1) > 1e-9) notes.push(`State norm is ${norm} (a non-unitary custom matrix was applied or rounding accumulated).`);
    const engine = {
      ...firstDelta, workUnits: first.work, workflowHit: first.workflowHit, scalarInterned: this.palette.size - paletteBefore, paletteSize: this.palette.size,
      cacheBytes: this._cacheBytes(), gates: gates.length, peakSupport: first.peak, paths: first.paths, droppedZeros: first.dropped, coldMs,
    };
    if (warmMs !== undefined) engine.warmMs = warmMs;
    return {
      backend: 'matrix-engine', qubits: width, clbits: b.clbits, shots, dynamic: false, counts, measured: measureMap.length > 0, probabilities, state,
      elapsedMs: now() - t0, support: state.size, memoryBytes: state.logicalBytes(), norm, amplitudes: state.toJSON(64), notes, engine,
    };
  }

  _cacheBytes() {
    let bytes = 16 * this.palette.size;
    for (const k of this._plans.values()) bytes += k.bytes;
    for (const p of this._local.values()) bytes += 8 * p.block.nnz + 64 * p.block.d;
    for (const e of this._exprs.values()) bytes += 16 * e.estimates.positions + 256 * e.nodes.length;
    return bytes;
  }

  /**
   * Measured counters:
   * { caps, plans: { compiled, reused, cached, cachedTerms, evictions, localCached },
   *   blocks: { hits, misses, cached, seeded }, expressions: { hits, misses, cached, dagNodes, internHits },
   *   workflows: { hits, misses, cached }, scalars: CoefficientPalette.stats(),
   *   work: { units, gateApplications }, timings: { compileMs, numericMs }, cacheBytes (modelled bytes of
   *   the structural caches + palette dictionary) }
   */
  stats() {
    const c = this._count, dag = this.dag.stats();
    return {
      caps: { ...this.caps },
      plans: { compiled: c.plansCompiled, reused: c.plansReused, cached: this._plans.size, cachedTerms: this._cachedTerms, evictions: c.planEvictions, localCached: this._local.size },
      blocks: { hits: c.blockHits, misses: c.blockMisses, cached: this._blocks.size, seeded: c.blocksSeeded },
      expressions: { hits: c.expressionHits, misses: c.expressionMisses, cached: this._exprs.size, dagNodes: dag.nodes, internHits: dag.internHits },
      workflows: { hits: c.workflowHits, misses: c.workflowMisses, cached: this._workflows.size },
      scalars: this.palette.stats(),
      work: { units: c.workUnits, gateApplications: c.gateApplications },
      timings: { compileMs: c.compileMs, numericMs: c.numericMs },
      cacheBytes: this._cacheBytes(),
    };
  }
}

// ── baselines and benchmark ──────────────────────────────────────────────────

/** Plain CSR × CSR (Gustavson, dense accumulator per row; output columns unsorted). Baseline only. */
export function csrMultiply(a, b) {
  const rows = a.shape[0], cols = b.shape[1];
  const accR = new Float64Array(cols), accI = new Float64Array(cols), mark = new Int32Array(cols).fill(-1);
  const rowPtr = new Int32Array(rows + 1);
  let colIdx = new Int32Array(Math.max(16, a.colIdx.length + b.colIdx.length)), values = new Float64Array(2 * colIdx.length), n = 0;
  for (let i = 0; i < rows; i++) {
    const start = n;
    for (let p = a.rowPtr[i]; p < a.rowPtr[i + 1]; p++) {
      const k = a.colIdx[p], ar = a.values[2 * p], ai = a.values[2 * p + 1];
      for (let q = b.rowPtr[k]; q < b.rowPtr[k + 1]; q++) {
        const j = b.colIdx[q], br = b.values[2 * q], bi = b.values[2 * q + 1];
        if (mark[j] < start) {
          if (n === colIdx.length) { const c2 = new Int32Array(2 * n); c2.set(colIdx); colIdx = c2; const v2 = new Float64Array(4 * n); v2.set(values); values = v2; }
          mark[j] = n; colIdx[n++] = j; accR[j] = 0; accI[j] = 0;
        }
        accR[j] += ar * br - ai * bi; accI[j] += ar * bi + ai * br;
      }
    }
    for (let p = start; p < n; p++) { values[2 * p] = accR[colIdx[p]]; values[2 * p + 1] = accI[colIdx[p]]; }
    rowPtr[i + 1] = n;
  }
  return { shape: [rows, cols], rowPtr, colIdx: colIdx.subarray(0, n), values: values.subarray(0, 2 * n) };
}

/** Plain dense complex multiply (i-k-j loops over interleaved arrays). Baseline only. */
export function denseMultiply(a, b, m, k, n) {
  const out = new Float64Array(2 * m * n);
  for (let i = 0; i < m; i++) for (let x = 0; x < k; x++) {
    const ar = a[2 * (i * k + x)], ai = a[2 * (i * k + x) + 1];
    if (ar === 0 && ai === 0) continue;
    const ro = 2 * i * n, bo = 2 * x * n;
    for (let j = 0; j < n; j++) { const br = b[bo + 2 * j], bi = b[bo + 2 * j + 1]; out[ro + 2 * j] += ar * br - ai * bi; out[ro + 2 * j + 1] += ar * bi + ai * br; }
  }
  return out;
}

function summarise(samples) {
  const s = samples.slice().sort((x, y) => x - y);
  return { median: s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2, min: s[0], max: s[s.length - 1], samples: s.length };
}

/**
 * Measured comparison on a random sparse square product A·B. Numbers only — read them, do not assume.
 *
 * @param cfg { size = 128, density = 0.05, distinctValues = 4 (0 = every value unique), repeats = 5, seed = 1 }
 * @returns {
 *   config, nnzA, nnzB, nnzC, terms,
 *   timingsMs: { engineCold, engineWarm, engineWarmFreshObjects, csr, dense | null }   each { median, min, max, samples }
 *     engineCold             new engine: pattern hashing + symbolic plan + numeric phase
 *     engineWarm             plan-cache hit, new values on the same pattern objects (no re-hash) + numeric phase
 *     engineWarmFreshObjects plan-cache hit for freshly built matrices (patterns hashed again) + numeric phase
 *     csr                    plain prepared CSR·CSR (conversion to CSR not timed)
 *     dense                  plain dense multiply (null above size 512; see `denseSkipped`)
 *   breakdownMs: { planCompile, patternHash, numeric }      medians of the cold path's parts
 *   ratios: { coldOverWarm, warmOverCsr, warmOverDense | null }   > 1 means the first is SLOWER
 *   fastest: name of the smallest median,
 *   storageBytes: { rawCoo, rawCsr, paletteCoded, dictionaryEntries, paletteOverRaw }   for A (SQCSR1 = palette coded)
 *   maxAbsError: { engineVsCsr, engineVsDense | null },
 *   denseSkipped: string | null, notes: [string] }
 */
export function benchmark(cfg = {}) {
  const config = { size: cfg.size ?? 128, density: cfg.density ?? 0.05, distinctValues: cfg.distinctValues ?? 4, repeats: cfg.repeats ?? 5, seed: cfg.seed ?? 1 };
  const { size, density, distinctValues, repeats, seed } = config;
  if (!Number.isInteger(size) || size < 2 || size > 2048) throw new ValidationError('benchmark: size must be an integer in 2..2048');
  if (!(density > 0 && density <= 1)) throw new ValidationError('benchmark: density must be in (0, 1]');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 50) throw new ValidationError('benchmark: repeats must be 1..50');
  const rand = rng(seed);
  const paletteVals = Array.from({ length: distinctValues }, () => [rand() * 2 - 1, rand() * 2 - 1]);
  const value = () => (distinctValues > 0 ? paletteVals[Math.floor(rand() * distinctValues)] : [rand() * 2 - 1, rand() * 2 - 1]);
  const gen = () => {
    const rows = [], cols = [], vals = [];
    for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) if (rand() < density) { const v = value(); rows.push(i); cols.push(j); vals.push(v[0], v[1]); }
    if (!rows.length) { rows.push(0); cols.push(0); vals.push(1, 0); }
    return { rows, cols, vals: Float64Array.from(vals) };
  };
  const ga = gen(), gb = gen();
  const fresh = (g, vals = g.vals) => new SparseMatrix([size, size], g.rows, g.cols, vals);
  const caps = { maxPositions: 1e9, maxTerms: 1e9, maxBytes: 2 ** 40, maxMs: 600_000, maxWork: 1e12 };
  const other = (g) => g.vals.map((v, i) => (distinctValues > 0 ? g.vals[(i + 2) % g.vals.length] : v * 0.5 + 0.25));
  const cold = [], warm = [], warmFresh = [], csrT = [], denseT = [], tCompile = [], tHash = [], tNumeric = [];
  let result = null, terms = 0;
  for (let r = 0; r < repeats; r++) {
    const a = fresh(ga), b = fresh(gb), engine = new MatrixEngine({ caps, seedBlocks: false });
    let t = now();
    void a.patternKey; void b.patternKey;
    const t1 = now();
    const p = engine.plan(a, b);
    const t2 = now();
    result = p.evaluate(a, b);
    const t3 = now();
    cold.push(t3 - t); tHash.push(t1 - t); tCompile.push(t2 - t1); tNumeric.push(t3 - t2); terms = p.nTerms;
    const a2 = a.withValues(other(ga)), b2 = b.withValues(other(gb));
    t = now(); engine.multiply(a2, b2); warm.push(now() - t);
    const a3 = fresh(ga, other(ga)), b3 = fresh(gb, other(gb));
    t = now(); engine.multiply(a3, b3); warmFresh.push(now() - t);
  }
  const A = fresh(ga), B = fresh(gb), ca = A.toCSR({ maxBytes: 2 ** 40 }), cb = B.toCSR({ maxBytes: 2 ** 40 });
  let csrOut = null;
  for (let r = 0; r < repeats; r++) { const t = now(); csrOut = csrMultiply(ca, cb); csrT.push(now() - t); }
  const denseOk = size <= 512;
  let denseOut = null;
  if (denseOk) {
    const da = A.toDense({ maxBytes: 2 ** 40 }), db = B.toDense({ maxBytes: 2 ** 40 });
    for (let r = 0; r < repeats; r++) { const t = now(); denseOut = denseMultiply(da, db, size, size, size); denseT.push(now() - t); }
  }
  const kept = SparseMatrix.fromCSR(csrOut, { zeros: 'drop' });
  const timingsMs = { engineCold: summarise(cold), engineWarm: summarise(warm), engineWarmFreshObjects: summarise(warmFresh), csr: summarise(csrT), dense: denseOk ? summarise(denseT) : null };
  let fastest = null;
  for (const [name, s] of Object.entries(timingsMs)) if (s && (fastest === null || s.median < timingsMs[fastest].median)) fastest = name;
  const enc = encodeSQCSR1(A), sizes = A.storageBytes();
  const ratio = (x, y) => (y > 0 ? x / y : null);
  return {
    config, nnzA: A.nnz, nnzB: B.nnz, nnzC: result.nnz, terms, timingsMs,
    breakdownMs: { planCompile: summarise(tCompile).median, patternHash: summarise(tHash).median, numeric: summarise(tNumeric).median },
    ratios: { coldOverWarm: ratio(timingsMs.engineCold.median, timingsMs.engineWarm.median), warmOverCsr: ratio(timingsMs.engineWarm.median, timingsMs.csr.median), warmOverDense: denseOk ? ratio(timingsMs.engineWarm.median, timingsMs.dense.median) : null },
    fastest,
    storageBytes: { rawCoo: sizes.coo, rawCsr: sizes.csr, paletteCoded: enc.stats.totalBytes, dictionaryEntries: sizes.distinctValues, paletteOverRaw: enc.stats.totalBytes / sizes.coo },
    maxAbsError: { engineVsCsr: result.maxAbsDiff(kept), engineVsDense: denseOk ? SparseMatrix.fromDense(denseOut).maxAbsDiff(result) : null },
    denseSkipped: denseOk ? null : `dense baseline skipped above size 512 (requested ${size})`,
    notes: [
      'All timings are wall-clock medians measured in this process; small sizes are dominated by timer resolution and JIT warm-up.',
      'A warm plan skips the symbolic phase only; every multiply-add is still executed.',
      'paletteCoded is the SQCSR1 size (manifest + SQR1 chunks, 64-char hex digests included); it shrinks only when values repeat and columns cluster.',
      'Storage ratio is not a speed ratio.',
    ],
  };
}

/**
 * Python reference name → JS name in this module (methods of `MatrixEngine` unless a class is named).
 * Semantics follow the reference except where the header comment lists a difference.
 */
export const PY_API_MAP = Object.freeze({
  'MatrixEngine': 'MatrixEngine',
  'SparseMatrix.from_dense': 'SparseMatrix.fromDense',
  'SparseMatrix.from_entries': 'SparseMatrix.fromTriplets',
  'engine.plan': 'MatrixEngine#plan',
  'plan.formulas': 'ProductPlan#formulas / formulas(plan)',
  'plan.evaluate': 'ProductPlan#evaluate / StructuralPlan#evaluate / evaluate(plan, values, opts)',
  'plan.selected': 'ProductPlan#selected / evaluate(plan, values, {select})',
  'plan.fingerprint': 'fingerprint(plan)',
  'engine.multiply': 'MatrixEngine#multiply',
  'compile_product': 'compileProduct / MatrixEngine#compileProduct',
  'compile_local_gate': 'compileLocalGate / MatrixEngine#compileLocalGate',
  'apply_gate': 'applyGate / MatrixEngine#applyGate',
  'engine.local_formula': 'localFormula / MatrixEngine#localFormula',
  'LocalFormula.evaluate': 'localFormula(...).evaluate(state, matrix)',
  'engine.numeric_session': 'MatrixEngine#numericSession',
  'session.evaluate': 'NumericSession#evaluate',
  'session.resolve': 'NumericSession#resolve',
  'session.stats': 'NumericSession#stats',
  'engine.sparse_chunk_store': 'MatrixEngine#chunkStore / ChunkStore',
  'store.put': 'ChunkStore#putMatrix (matrix) / ChunkStore#put (raw chunk)',
  'store.get': 'ChunkStore#getMatrix (root) / ChunkStore#get (raw chunk)',
  'store.row': 'ChunkStore#row',
  'engine.chunk_formula_plan': 'chunkFormulaPlan / MatrixEngine#chunkFormulaPlan',
  'formula_source': 'explainEntry / ProductPlan#explain',
  'explain_plan': 'explainPlan / MatrixEngine#explainPlan',
  'encode_row': 'encodeSQR1',
  'decode_row': 'decodeSQR1',
  'scalar_dictionary': 'CoefficientPalette',
  'execution_plan': 'benchmark (measured) — no modelled eligibility report in this port',
  'ResourceLimitExceeded': 'ResourceLimitExceeded',
  'ValidationError': 'ValidationError',
  'Expr("matmul", …)': 'IR.product',
  'parameter(name, shape)': 'IR.matrixRef(name, shape)',
  'identity / kron / adjoint / add': 'IR.identity / IR.tensor / IR.adjoint / IR.sum',
});

// ── plain-data wrappers (safe across a Web Worker boundary) ──────────────────

let SHARED_ENGINE = null;

/**
 * `MatrixEngine#runCircuit` on a module-level engine, with plain-data input and output, for callers that
 * cannot pass class instances (Web Workers). The engine persists between calls, so a second run of the
 * same circuit structure is a measured warm run.
 *
 * @param circuit circuit JSON
 * @param opts { caps, shots, seed, params, measureWarm, fresh = false (start from an empty engine) }
 * @returns { ok: true, result, stats } — `result` is the runCircuit result without `state`, with
 *            `probabilities` as a plain array or null; `stats` is `MatrixEngine#stats()` after the run —
 *          or { ok: false, error: { name, code, message, cap, limit, estimate, alternatives } } when the
 *            core raised a typed error (the fields beyond name/message exist for ResourceLimitExceeded).
 *          Errors that are not MatrixEngineError (e.g. circuit validation) are thrown as usual.
 */
export function runCircuitPlain(circuit, opts = {}) {
  const { fresh, ...runOpts } = opts;
  if (fresh || !SHARED_ENGINE) SHARED_ENGINE = new MatrixEngine();
  try {
    const { state, probabilities, ...rest } = SHARED_ENGINE.runCircuit(circuit, runOpts);
    void state;
    return { ok: true, result: { ...rest, probabilities: probabilities ? Array.from(probabilities) : null }, stats: SHARED_ENGINE.stats() };
  } catch (e) {
    if (!(e instanceof MatrixEngineError)) throw e;
    const plain = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))));
    return { ok: false, error: { name: e.name, code: e.code || null, message: e.message, cap: e.cap || null, limit: e.limit === undefined ? null : plain(e.limit), estimate: plain(e.estimate), alternatives: plain(e.alternatives) || [] } };
  }
}