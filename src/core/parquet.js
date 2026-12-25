/**
 * src/core/parquet.js — a small Parquet writer: one row group, one uncompressed
 * PLAIN page per column, every column nullable. Export only.
 * Column types are inferred: boolean, int64, double, otherwise UTF-8 string.
 */
const BOOLEAN = 0, INT64 = 2, DOUBLE = 5, BYTE_ARRAY = 6;
const T_I32 = 5, T_I64 = 6, T_BINARY = 8, T_LIST = 9, T_STRUCT = 12;
const enc = new TextEncoder();

/** Thrift compact protocol, only what the Parquet footer and page headers need. */
class Thrift {
  constructor() { this.b = []; this.last = [0]; }
  varint(v) { let x = BigInt(v); while (x >= 128n) { this.b.push(Number(x & 127n) | 128); x >>= 7n; } this.b.push(Number(x)); }
  zigzag(v) { const x = BigInt(v); this.varint(x >= 0n ? x << 1n : (-x << 1n) - 1n); }
  field(id, type) {
    const delta = id - this.last[this.last.length - 1];
    if (delta > 0 && delta <= 15) this.b.push((delta << 4) | type);
    else { this.b.push(type); this.zigzag(id); }
    this.last[this.last.length - 1] = id;
  }
  i32(id, v) { this.field(id, T_I32); this.zigzag(v); }
  i64(id, v) { this.field(id, T_I64); this.zigzag(v); }
  raw(s) { const u = enc.encode(s); this.varint(u.length); for (const x of u) this.b.push(x); }
  str(id, s) { this.field(id, T_BINARY); this.raw(s); }
  list(id, type, items, each) {
    this.field(id, T_LIST);
    if (items.length < 15) this.b.push((items.length << 4) | type);
    else { this.b.push(0xf0 | type); this.varint(items.length); }
    items.forEach(each);
  }
  begin(id) { if (id !== undefined) this.field(id, T_STRUCT); this.last.push(0); }
  end() { this.b.push(0); this.last.pop(); }
}

const INT64_MIN = -(2n ** 63n), INT64_MAX = 2n ** 63n - 1n;
function columnType(values) {
  const present = values.filter(v => v !== null && v !== undefined);
  if (!present.length) return BYTE_ARRAY;
  if (present.every(v => typeof v === 'boolean')) return BOOLEAN;
  if (present.every(v => (typeof v === 'bigint' && v >= INT64_MIN && v <= INT64_MAX) || Number.isSafeInteger(v))) return INT64;
  if (present.every(v => typeof v === 'number')) return DOUBLE;
  return BYTE_ARRAY;
}
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };

function plain(type, present) {
  if (type === BOOLEAN) { const out = new Uint8Array(Math.ceil(present.length / 8)); present.forEach((v, i) => { if (v) out[i >> 3] |= 1 << (i & 7); }); return out; }
  if (type === INT64 || type === DOUBLE) {
    const out = new Uint8Array(8 * present.length), view = new DataView(out.buffer);
    present.forEach((v, i) => (type === INT64 ? view.setBigInt64(8 * i, BigInt(v), true) : view.setFloat64(8 * i, v, true)));
    return out;
  }
  return concat(present.flatMap((v) => { const u = enc.encode(typeof v === 'object' ? JSON.stringify(v) : String(v)); return [u32(u.length), u]; }));
}
/** Definition levels (0 = null, 1 = present) as RLE runs, length-prefixed. */
function levels(values) {
  const t = new Thrift();
  for (let i = 0; i < values.length;) {
    const on = values[i] !== null && values[i] !== undefined;
    let j = i + 1;
    while (j < values.length && (values[j] !== null && values[j] !== undefined) === on) j++;
    t.varint((j - i) * 2); t.b.push(on ? 1 : 0);
    i = j;
  }
  return concat([u32(t.b.length), Uint8Array.from(t.b)]);
}

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;
/** Give text-only data (parsed CSV) real types. Empty text becomes null; codes like "007" stay text. */
export function typedRows(columns, rows) {
  const kinds = columns.map((_, c) => {
    const present = rows.map(r => r[c]).filter(v => v !== '' && v !== null && v !== undefined);
    const all = (test) => present.length > 0 && present.every(v => typeof v === 'string' && test(v.trim()));
    if (all(v => NUMBER.test(v) && Number.isFinite(Number(v)) && (/[.eE]/.test(v) || Number.isSafeInteger(Number(v))))) return Number;
    if (all(v => /^(true|false)$/i.test(v))) return (v) => v.trim().toLowerCase() === 'true';
    return null;
  });
  return rows.map(r => columns.map((_, c) => (r[c] === '' || r[c] === undefined ? null : kinds[c] && r[c] !== null ? kinds[c](r[c]) : r[c])));
}

const NAMED = { boolean: BOOLEAN, int64: INT64, double: DOUBLE, string: BYTE_ARRAY };
/**
 * columns: names; rows: arrays in the same order (as toCSV takes them).
 * options.types: {name: 'boolean'|'int64'|'double'|'string'} fixes a column's type. → Uint8Array
 */
export function toParquet(columns, rows, options = {}) {
  const names = columns.map(String);
  if (!names.length) throw new Error('Parquet export needs at least one column');
  if (new Set(names).size !== names.length) throw new Error('Parquet export needs distinct column names');
  const magic = enc.encode('PAR1'), parts = [magic], chunks = [];
  let offset = 4;
  const types = names.map((name, c) => NAMED[options.types?.[name]] ?? columnType(rows.map(r => r[c])));
  if (rows.length) names.forEach((name, c) => {
    const values = rows.map(r => r[c]);
    const body = concat([levels(values), plain(types[c], values.filter(v => v !== null && v !== undefined))]);
    const head = new Thrift();
    head.begin();
    head.i32(1, 0); head.i32(2, body.length); head.i32(3, body.length);
    head.begin(5); head.i32(1, rows.length); head.i32(2, 0); head.i32(3, 3); head.i32(4, 3); head.end();
    head.end();
    const size = head.b.length + body.length;
    chunks.push({ name, type: types[c], offset, size });
    parts.push(Uint8Array.from(head.b), body);
    offset += size;
  });

  const m = new Thrift();
  m.begin();
  m.i32(1, 1);
  m.list(2, T_STRUCT, [null, ...names], (name, i) => {
    m.begin();
    if (name === null) { m.str(4, 'schema'); m.i32(5, names.length); }
    else { m.i32(1, types[i - 1]); m.i32(3, 1); m.str(4, name); if (types[i - 1] === BYTE_ARRAY) m.i32(6, 0); }
    m.end();
  });
  m.i64(3, rows.length);
  m.list(4, T_STRUCT, rows.length ? [chunks] : [], (group) => {
    m.begin();
    m.list(1, T_STRUCT, group, (col) => {
      m.begin();
      m.i64(2, col.offset);
      m.begin(3);
      m.i32(1, col.type);
      m.list(2, T_I32, [0, 3], v => m.zigzag(v));
      m.list(3, T_BINARY, [col.name], v => m.raw(v));
      m.i32(4, 0); m.i64(5, rows.length); m.i64(6, col.size); m.i64(7, col.size); m.i64(9, col.offset);
      m.end();
      m.end();
    });
    m.i64(2, group.reduce((s, col) => s + col.size, 0));
    m.i64(3, rows.length);
    m.end();
  });
  m.str(6, 'sansqrit-visual');
  m.end();
  parts.push(Uint8Array.from(m.b), u32(m.b.length), magic);
  return concat(parts);
}
