/**
 * Reading a SQLite database: one consistent snapshot, and only the columns you were granted.
 *
 * Two things go wrong when a tool reads somebody's database. It reads halfway through somebody
 * else's write and gets a picture that never existed; and it is handed a connection that can see
 * everything because narrowing it was hard. Both are solved here, and neither by trusting the
 * caller.
 *
 * **One snapshot.** The read runs inside a transaction, so every query in it sees the database as
 * it was when the transaction began. A writer committing halfway through changes nothing of what
 * this reader sees — in WAL mode the writer is not even blocked. You get the picture that existed
 * at one moment, which is the only picture worth reporting on.
 *
 * **Only what was granted.** The grant is a list of `table.column`. Checking it by reading the SQL
 * text would be guesswork — an alias, a subquery or a view would walk straight past it. Instead
 * every statement is compiled and its *bytecode* is read: SQLite itself says which table each
 * cursor opens and which column number each read touches. A column used only in a WHERE clause is
 * caught exactly like one in the output, because to filter on a column the engine must read it.
 * There is no phrasing that gets around it, because it is not the phrasing being inspected.
 *
 * The connection is opened read-only and `query_only` is set on top of that, so even a statement
 * that slipped through could not write. Nothing here is a login system: it narrows what one local
 * file hands over, and says so.
 *
 * Needs `node:sqlite`, which ships with Node; no package is installed.
 */
import { DatabaseSync } from 'node:sqlite';

/** Statements that may be run at all. Anything else is refused before it is compiled. */
const READ_ONLY_START = /^\s*(select|with)\b/i;
const FORBIDDEN = /\b(attach|detach|vacuum|pragma\s+\w+\s*=|insert|update|delete|drop|alter|create|replace|reindex|analyze)\b/i;

export class AccessRefused extends Error {
  constructor(message, details = {}) { super(message); this.name = 'AccessRefused'; this.details = details; }
}

/**
 * Open a read-only snapshot of a SQLite file.
 * @param {string} file path to the database
 * @param {{grant?: string[], allowAllColumnsOf?: string[]}} options
 *   grant: 'table.column' entries that may be read. An empty grant means nothing may be read.
 *   allowAllColumnsOf: tables whose every column is granted, for the ordinary "this table is fine" case.
 */
export function openSnapshot(file, { grant = [], allowAllColumnsOf = [] } = {}) {
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA query_only = 1');          // belt as well as braces
  db.exec('BEGIN DEFERRED');                  // the snapshot starts at the first read

  const granted = new Set(grant.map((g) => g.toLowerCase()));
  const wholeTables = new Set(allowAllColumnsOf.map((t) => t.toLowerCase()));

  // rootpage -> what lives there, so a cursor in the bytecode can be named. An index counts as its
  // own table: reading a column through an index is still reading that column.
  const tables = new Map();
  for (const row of db.prepare("SELECT type, name, tbl_name, rootpage FROM sqlite_schema WHERE type IN ('table','index') AND rootpage IS NOT NULL AND rootpage > 0").all()) {
    tables.set(row.rootpage, { kind: row.type, name: row.name, table: row.tbl_name });
  }
  // an index column position means a column of the underlying table, which PRAGMA index_info names
  const indexCols = new Map();
  const indexColumnNames = (index) => {
    if (!indexCols.has(index)) {
      try { indexCols.set(index, db.prepare(`PRAGMA index_info(${JSON.stringify(index)})`).all().map((c) => c.name)); }
      catch { indexCols.set(index, []); }
    }
    return indexCols.get(index);
  };
  // table -> column names by position, for the same reason
  const columnsOf = new Map();
  const columnNames = (table) => {
    const key = table.toLowerCase();
    if (!columnsOf.has(key)) {
      try { columnsOf.set(key, db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all().map((c) => c.name)); }
      catch { columnsOf.set(key, []); }
    }
    return columnsOf.get(key);
  };
  const isGranted = (table, column) => wholeTables.has(String(table).toLowerCase()) || granted.has(`${table}.${column}`.toLowerCase());

  /** Which table.column a statement really reads, from SQLite's own compiled plan. */
  function columnsTouched(sql) {
    let plan;
    try { plan = db.prepare(`EXPLAIN ${sql}`).all(); }
    catch (e) { throw new AccessRefused(`that statement does not compile: ${e.message}`, { sql }); }
    const cursorOf = new Map();     // cursor -> { table, index? }
    const derived = new Set();      // sorters and temporary tables: their contents are already accounted for
    const touched = new Set();
    const unknown = [];
    for (const op of plan) {
      if (op.opcode === 'OpenRead' || op.opcode === 'OpenWrite') {
        const at = tables.get(op.p2);
        if (at) cursorOf.set(op.p1, at.kind === 'index' ? { table: at.table, index: at.name } : { table: at.name });
        else unknown.push(`a cursor was opened on root page ${op.p2}, which is not a table this reader can name`);
      } else if (/^(SorterOpen|OpenEphemeral|OpenPseudo|OpenDup|OpenAutoindex)$/.test(op.opcode)) {
        derived.add(op.p1);
      } else if (op.opcode === 'Column' || op.opcode === 'VColumn') {
        if (derived.has(op.p1)) continue;           // reading back a value already counted when it was read
        const at = cursorOf.get(op.p1);
        if (!at) { unknown.push(`column ${op.p2} was read from cursor ${op.p1}, whose table is not known`); continue; }
        const name = at.index ? indexColumnNames(at.index)[op.p2] : columnNames(at.table)[op.p2];
        touched.add(name === undefined ? `${at.table}.#${op.p2}` : `${at.table}.${name}`);
      } else if (op.opcode === 'Rowid' || op.opcode === 'IdxRowid') {
        const at = cursorOf.get(op.p1);
        if (at) touched.add(`${at.table}.rowid`);
      }
    }
    return { touched: [...touched].sort(), tables: [...new Set([...cursorOf.values()].map((c) => c.table))].sort(), unknown };
  }

  /** Check a statement without running it. Returns what it would read and whether that is allowed. */
  function check(sql) {
    if (!READ_ONLY_START.test(sql)) return { allowed: false, why: 'only SELECT (or WITH … SELECT) may be run on a snapshot', touched: [], denied: [] };
    if (FORBIDDEN.test(sql)) return { allowed: false, why: 'the statement contains a word that changes the database or the connection', touched: [], denied: [] };
    const { touched, tables: used, unknown } = columnsTouched(sql);
    const denied = touched.filter((t) => {
      const [table, column] = [t.slice(0, t.lastIndexOf('.')), t.slice(t.lastIndexOf('.') + 1)];
      if (column === 'rowid' && (wholeTables.has(table.toLowerCase()) || [...granted].some((g) => g.startsWith(`${table.toLowerCase()}.`)))) return false;
      return !isGranted(table, column);
    });
    if (unknown.length) return { allowed: false, why: unknown[0], touched, denied, tables: used };
    return {
      allowed: denied.length === 0,
      why: denied.length ? `the statement reads ${denied.join(', ')}, which ${denied.length === 1 ? 'is' : 'are'} not in the grant` : null,
      touched, denied, tables: used,
    };
  }

  /** Run a statement, or refuse it with the reason. */
  function all(sql, params = []) {
    const verdict = check(sql);
    if (!verdict.allowed) throw new AccessRefused(verdict.why, { sql, touched: verdict.touched, denied: verdict.denied });
    return db.prepare(sql).all(...params);
  }

  return {
    check, all,
    /** What this reader is allowed to see, in words. */
    grant: () => ({ columns: [...granted].sort(), whole_tables: [...wholeTables].sort(), rule: 'a column not listed here cannot be read, in the output or in a filter' }),
    tables: () => [...new Set([...tables.values()].filter((t) => t.kind === 'table').map((t) => t.name))].filter((t) => !t.startsWith('sqlite_')).sort(),
    /** End the snapshot. Everything read before this point was one consistent picture. */
    close() { try { db.exec('ROLLBACK'); } catch { /* the transaction was already done */ } db.close(); },
  };
}

/**
 * One consistent read across several queries, with the connection closed afterwards whatever
 * happens. `read` is given the snapshot and returns whatever the caller wants out of it.
 */
export function withSnapshot(file, options, read) {
  const snap = openSnapshot(file, options);
  try { return read(snap); } finally { snap.close(); }
}

/** A plain description of what a snapshot is and is not, for a screen or a log. */
export const explain = () => ({
  consistency: 'every query inside one snapshot sees the database as it was when the snapshot opened; a writer committing in the meantime does not change what is read',
  privilege: 'the reader is opened read-only with query_only set, and a grant of table.column decides what it may read',
  enforcement: "each statement is compiled and its bytecode inspected, so a column read by a WHERE clause, a subquery or a view is caught as exactly as one in the output",
  not_this: 'this is not an authentication or multi-tenant system: it narrows what one local file hands to one reader',
});
