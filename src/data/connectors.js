/**
 * The connector registry: what this project can read data from, and what each one needs before it
 * will work — answered without importing a single driver.
 *
 * Why that matters: importing a database driver to find out whether it is installed costs time at
 * start-up and can fail in ways that have nothing to do with the user's question. Here each
 * connector is a small description, and `probe()` answers "is this usable on this computer?" by
 * resolving the module, never by loading it. A driver is imported only when `open()` is called.
 *
 * Honesty: a connector marked `needs` something is reported as unavailable with the exact reason,
 * rather than being listed as if it worked. Nothing in this file reaches the network.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require_ = createRequire(import.meta.url);

/** Can this module be found without loading it? */
export function resolvable(specifier) {
  if (specifier.startsWith('node:')) {
    // A built-in either exists in this Node or it does not; resolve tells us without running it.
    try { require_.resolve(specifier); return true; } catch { return false; }
  }
  try { require_.resolve(specifier); return true; } catch { return false; }
}

/**
 * Every connector. `kind` groups them, `needs` is what must be present, `load` is the lazy import
 * used only when somebody actually opens it.
 */
export const CONNECTORS = [
  {
    id: 'csv', name: 'CSV or TSV file', kind: 'file', reads: true, writes: true,
    about: 'Delimited text in the workspace. Reads headers, guesses the delimiter, and never changes the file it read.',
    needs: [], load: () => import('../core/dataio.js'),
  },
  {
    id: 'json', name: 'JSON or JSON Lines file', kind: 'file', reads: true, writes: true,
    about: 'One document, an array of rows, or one row per line.',
    needs: [], load: async () => ({ parse: JSON.parse }),
  },
  {
    id: 'parquet', name: 'Parquet file', kind: 'file', reads: true, writes: true,
    about: 'Columnar files written and read by this project itself, checked against Apache Arrow where pyarrow is installed.',
    needs: [], load: () => import('../core/parquet.js'),
  },
  {
    id: 'sqlite', name: 'SQLite database', kind: 'database', reads: true, writes: true,
    about: "Node's own built-in SQLite. No driver to install, but it is only in newer Node versions. Reading goes through one consistent snapshot, and a grant of table.column decides what may be read — checked against the compiled statement, so a filter cannot reach a column the output may not.",
    needs: ['node:sqlite'],
    load: async () => {
      const sqlite = await import('node:sqlite');
      const snapshot = await import('./sqlite.js');
      return { ...sqlite, ...snapshot };
    },
  },
  {
    id: 'http', name: 'HTTP endpoint', kind: 'service', reads: true, writes: true,
    about: 'A GET or POST to an address you give. Off unless you ask for it: nothing here calls out on its own.',
    needs: [], outbound: true,
    load: async () => {
      // every address goes through the safety checks first, so a fetch can never be aimed back
      // inside this network or at a scheme that is not a network fetch at all
      const { checkUrl } = await import('../safety.js');
      return {
        fetch: async (url, init) => {
          const verdict = checkUrl(typeof url === 'string' ? url : String(url && url.url), { allowPrivate: process.env.SQV_ALLOW_PRIVATE_FETCH === '1' });
          if (!verdict.ok) {
            const e = new Error(`that address was refused: ${verdict.reasons.join('; ')}`);
            e.name = 'AddressRefused';
            e.details = verdict.details;
            throw e;
          }
          return globalThis.fetch(url, init);
        },
        checkUrl,
      };
    },
  },
  {
    id: 'ibm-quantum', name: 'IBM Quantum (your account)', kind: 'service', reads: true, writes: true,
    about: 'Your own IBM Quantum Platform account over the Qiskit Runtime REST API. Needs the API key and instance CRN you saved in Settings.',
    needs: [], outbound: true, credentials: ['apiKey', 'instanceCrn'], load: () => import('../server/ibm.js'),
  },
  {
    id: 'postgres', name: 'PostgreSQL', kind: 'database', reads: true, writes: false,
    about: 'Needs the "pg" driver, which this project does not ship: it keeps no third-party packages.',
    needs: ['pg'], load: () => import('pg'),
  },
  {
    id: 'mysql', name: 'MySQL or MariaDB', kind: 'database', reads: true, writes: false,
    about: 'Needs the "mysql2" driver, which this project does not ship.',
    needs: ['mysql2'], load: () => import('mysql2/promise'),
  },
  {
    id: 'odbc', name: 'ODBC source', kind: 'database', reads: true, writes: false,
    about: 'Needs the "odbc" package and a system driver manager.',
    needs: ['odbc'], load: () => import('odbc'),
  },
  {
    id: 'rest-paged', name: 'Paged REST API', kind: 'service', reads: true, writes: false,
    about: 'Reads every page of an API that throttles. A retried page often re-sends the record on its boundary, so records are taken in by key and the repeats are dropped and counted, rather than read twice.',
    needs: [], outbound: true, load: () => import('./streams.js'),
  },
  {
    id: 'live-stream', name: 'Live stream (SSE or WebSocket)', kind: 'service', reads: true, writes: true,
    about: 'Server-sent events over node\u2019s own http, or a WebSocket spoken by hand (RFC 6455 framing, no package). Event ids are checked for holes, and a reconnect tells the server where it got to with Last-Event-ID.',
    needs: [], outbound: true, load: () => import('./streams.js'),
  },
  {
    id: 'folder-inbox', name: 'Watched folder', kind: 'file', reads: true, writes: true,
    about: 'Files dropped into a folder, handed over only when whole: either the writer renamed them into place, or their size and time have stopped changing. The second is an assumption and is labelled as one.',
    needs: [], load: () => import('./streams.js'),
  },
  {
    id: 'sqlite-cdc', name: 'SQLite change feed', kind: 'database', reads: true, writes: true,
    about: 'Changes as they happen, from an outbox written by triggers inside the same transaction as the change. One order across every table, deletions included as tombstones, and applying the same changes twice lands on the same result.',
    needs: ['node:sqlite'], load: () => import('./streams.js'),
  },
  {
    id: 'timeseries', name: 'Time series', kind: 'file', reads: true, writes: false,
    about: 'Readings with their own timestamps. The sampling interval is measured rather than assumed, gaps stay gaps unless a fill is asked for by name, and every resampled point says whether it is a reading, an aggregate or a fill.',
    needs: [], load: () => import('./timeseries.js'),
  },
  {
    id: 'workspace', name: 'Workspace folder', kind: 'file', reads: true, writes: true,
    about: 'The files beside your project: anything saved from the app lands here.',
    needs: [], load: () => import('../flow/services.js'),
  },
];

/** One connector's state on this computer, decided without importing its driver. */
export function probe(connector) {
  const missing = connector.needs.filter((m) => !resolvable(m));
  return {
    id: connector.id, name: connector.name, kind: connector.kind,
    reads: connector.reads, writes: connector.writes, about: connector.about,
    outbound: Boolean(connector.outbound),
    credentials: connector.credentials || [],
    available: missing.length === 0,
    missing,
    why: missing.length
      ? `${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not installed. This project ships no third-party packages, so install it yourself if you need this connector.`
      : connector.outbound
        ? 'Ready, but it only goes out when you ask it to.'
        : 'Ready.',
  };
}

/** The whole registry, as the UI and the API show it. No driver is loaded by this call. */
export function listConnectors() {
  const list = CONNECTORS.map(probe);
  return {
    connectors: list,
    available: list.filter((c) => c.available).length,
    unavailable: list.filter((c) => !c.available).map((c) => c.id),
    about: 'Each entry was decided by resolving its driver, not by importing it. Opening a connector is what loads its driver.',
  };
}

/** Load one connector's driver — the only place an import happens. */
export async function open(id) {
  const c = CONNECTORS.find((x) => x.id === id);
  if (!c) throw new Error(`There is no connector called "${id}". There are: ${CONNECTORS.map((x) => x.id).join(', ')}.`);
  const state = probe(c);
  if (!state.available) throw new Error(`The ${c.name} connector cannot be used here: ${state.why}`);
  return c.load();
}

/** Where a connector's files live, for the ones that read the workspace. */
export function describeFile(workspace, rel) {
  const abs = path.join(workspace, rel);
  if (!fs.existsSync(abs)) return { exists: false, path: rel };
  const st = fs.statSync(abs);
  return { exists: true, path: rel, bytes: st.size, changed: st.mtime.toISOString(), kind: path.extname(rel).slice(1) || 'file' };
}
