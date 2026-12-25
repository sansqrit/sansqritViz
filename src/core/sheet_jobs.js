/**
 * src/core/sheet_jobs.js — asynchronous job functions for a sheet.
 *
 * A spreadsheet recalculates synchronously: a formula must return a value now. A
 * quantum run does not finish now. The usual bad answer is to block the sheet; the
 * answer here is the one every async spreadsheet function uses:
 *
 *   =SQV.SUBMIT("ghz", 5, 1024)   → a handle, immediately
 *   =SQV.STATUS(A1)               → "queued" / "running" / "done" / "failed"
 *   =SQV.RESULT(A1, "00000")      → #PENDING! until it is done, then the number
 *
 * The properties that make this usable, each checked by a test:
 *  - a formula never blocks: `SUBMIT` returns in the same recalculation it was
 *    called in, whatever the job does;
 *  - the handle is stable: recalculating a cell with the same arguments returns the
 *    same handle instead of queueing the job again (otherwise a sheet with
 *    auto-recalculation would submit forever);
 *  - a pending result is `#PENDING!`, not a stale number or a zero;
 *  - a failed job is `#ERROR!` with the reason readable from `SQV.WHY`, never a
 *    plausible-looking value;
 *  - the sheet is told when something changed, so it can recalculate once rather
 *    than polling every cell.
 *
 * Isomorphic: runs in the browser and in Node.
 */

export class SheetJobError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'SheetJobError'; Object.assign(this, data); }
}

export const PENDING = '#PENDING!';
export const ERROR = '#ERROR!';

/**
 * A job book for a sheet.
 *
 * @param {{run: (spec: object) => Promise<any>, now?: () => number, maxJobs?: number}} cfg
 */
export function jobBook(cfg) {
  if (typeof cfg?.run !== 'function') throw new SheetJobError('A job book needs a run(spec) function: the thing that actually does the work.', {});
  const now = cfg.now ?? (() => Date.now());
  const maxJobs = cfg.maxJobs ?? 200;
  const jobs = new Map();          // handle -> job
  const byKey = new Map();         // argument key -> handle
  const listeners = new Set();
  let counter = 0;

  const announce = (job) => { for (const listener of listeners) listener({ handle: job.handle, state: job.state }); };

  const book = {
    /** The sheet's own functions, by the name a formula uses. */
    functions: {
      'SQV.SUBMIT': (...args) => book.submit(args),
      'SQV.STATUS': (handle) => book.status(handle).state,
      'SQV.RESULT': (handle, key) => book.result(handle, key),
      'SQV.WHY': (handle) => book.status(handle).why ?? '',
      'SQV.ELAPSED': (handle) => book.status(handle).ms ?? 0,
    },

    /**
     * Submit, and return a handle in this same recalculation. Calling it again with
     * the same arguments returns the same handle rather than a second job.
     */
    submit(args) {
      const key = JSON.stringify(args);
      if (byKey.has(key)) return byKey.get(key);
      if (jobs.size >= maxJobs) throw new SheetJobError(`This sheet already has ${jobs.size} job(s), the limit for one book. Clear the finished ones first.`, { jobs: jobs.size });
      const handle = `job-${++counter}`;
      const job = { handle, args, key, state: 'queued', submittedAt: now(), startedAt: null, finishedAt: null, value: null, why: null };
      jobs.set(handle, job);
      byKey.set(key, handle);
      // the work starts on a later turn of the event loop: the formula has already returned
      Promise.resolve().then(async () => {
        job.state = 'running';
        job.startedAt = now();
        announce(job);
        try {
          job.value = await cfg.run({ args });
          job.state = 'done';
        } catch (e) {
          job.state = 'failed';
          job.why = e.message;
        }
        job.finishedAt = now();
        announce(job);
      });
      return handle;
    },

    status(handle) {
      const job = jobs.get(handle);
      if (!job) return { state: ERROR, why: `"${handle}" is not a job of this sheet` };
      return {
        state: job.state, why: job.why,
        ms: job.finishedAt ? job.finishedAt - job.submittedAt : job.state === 'running' ? now() - job.submittedAt : 0,
      };
    },

    /** The value, or #PENDING! / #ERROR! — never a stale number. */
    result(handle, key) {
      const job = jobs.get(handle);
      if (!job) return ERROR;
      if (job.state === 'failed') return ERROR;
      if (job.state !== 'done') return PENDING;
      if (key === undefined || key === null || key === '') return job.value;
      if (job.value && typeof job.value === 'object') {
        if (key in job.value) return job.value[key];
        if (job.value.counts && key in job.value.counts) return job.value.counts[key];
        return 0;     // an outcome the run never produced really is zero, not an error
      }
      return job.value;
    },

    /** Tell the sheet when to recalculate, instead of having it poll. */
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },

    /** Wait for everything in flight — for a test or a batch export, never for a cell. */
    async settle() {
      for (let i = 0; i < 1000; i++) {
        if (![...jobs.values()].some((j) => j.state === 'queued' || j.state === 'running')) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      throw new SheetJobError('Jobs are still running after 1000 turns of the event loop.', {});
    },

    list() { return [...jobs.values()].map((j) => ({ handle: j.handle, state: j.state, args: j.args, ms: j.finishedAt ? j.finishedAt - j.submittedAt : null, why: j.why })); },
    clearFinished() {
      let removed = 0;
      for (const [handle, job] of [...jobs]) {
        if (job.state === 'done' || job.state === 'failed') { jobs.delete(handle); byKey.delete(job.key); removed += 1; }
      }
      return removed;
    },
    size: () => jobs.size,
  };
  return book;
}

/**
 * Recalculate a small sheet of formulas against a job book.
 *
 * Cells are `{ id, formula }` where a formula is `=FN(arg, …)`; an argument that is
 * a cell id is substituted with that cell's value, so `=SQV.STATUS(A1)` works.
 * Returns the values and whether anything is still pending.
 */
export function recalculate(cells, book) {
  const values = {};
  const order = cells.map((c) => c.id);
  for (const cell of cells) {
    if (!cell.formula?.startsWith('=')) { values[cell.id] = cell.formula; continue; }
    const call = /^=([A-Z.]+)\((.*)\)$/.exec(cell.formula.trim());
    if (!call) { values[cell.id] = ERROR; continue; }
    const [, name, argumentList] = call;
    const fn = book.functions[name];
    if (!fn) { values[cell.id] = ERROR; continue; }
    const args = splitArguments(argumentList).map((raw) => {
      const text = raw.trim();
      if (text === '') return undefined;
      if (/^"[^"]*"$/.test(text)) return text.slice(1, -1);
      if (/^-?[\d.]+$/.test(text)) return Number(text);
      if (order.includes(text)) return values[text];
      return text;
    });
    try { values[cell.id] = fn(...args); }
    catch (e) { values[cell.id] = ERROR; }
  }
  const pending = Object.values(values).filter((v) => v === PENDING).length;
  return {
    values, pending,
    reading: `${cells.length} cell(s) recalculated with ${pending} still pending. `
      + 'Every formula returned in this pass: a sheet is never held up waiting for a job.',
  };
}

function splitArguments(text) {
  const out = [];
  let depth = 0, quoted = false, current = '';
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === '(') depth += 1;
    if (!quoted && ch === ')') depth -= 1;
    if (ch === ',' && !quoted && depth === 0) { out.push(current); current = ''; continue; }
    current += ch;
  }
  if (current.trim() !== '' || out.length) out.push(current);
  return out;
}
