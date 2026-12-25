/**
 * Writing an answer back into the business, which is the step where a tool stops being a toy and
 * starts being able to do real damage.
 *
 * Reading someone's order book is recoverable. Writing to it is not, and an optimiser that is
 * confidently wrong will write a thousand rows as happily as one. So the order here is deliberate:
 *
 *   1. Off. Write-back does nothing unless it was turned on for this workspace, by name.
 *   2. Export first. A report and a spreadsheet of exactly what would change, before anything does.
 *      `plan()` is always available; `apply()` is not, until the plan has been approved.
 *   3. Scoped credentials. A grant says which target, which fields and how many rows. A plan that
 *      exceeds any of those is refused with the limit named — not trimmed to fit.
 *   4. Approved by a person, against a plan's digest. Approving "the plan" means approving those
 *      exact rows: change one and the approval no longer matches.
 *   5. An idempotency key per row. Re-applying the same plan writes nothing twice, which is what
 *      makes a retry after a timeout safe.
 *
 * Nothing here opens a network connection. `apply` calls the `write` function it is given, which is
 * where a real system puts its own client — so the whole of this file can be tested without one.
 */
import crypto from 'node:crypto';

const digestOf = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const ACTIONS = ['insert', 'update'];     // deletion is not offered here, on purpose

/**
 * A grant: what a particular credential is allowed to touch.
 * Everything is a limit; there is no "allow everything" value.
 */
export function grant({ target, fields, maxRows = 100, actions = ['update'], by }) {
  if (!target) throw new Error('a grant has to name the target it is for');
  if (!Array.isArray(fields) || !fields.length) throw new Error('a grant has to list the fields it covers: there is no "every field" here');
  for (const action of actions) if (!ACTIONS.includes(action)) throw new Error(`"${action}" is not something this can grant. It grants: ${ACTIONS.join(', ')}.`);
  if (!by) throw new Error('a grant has to say who gave it');
  return { target, fields: [...fields], maxRows, actions: [...actions], by, at: new Date().toISOString() };
}

/**
 * What would change, written out in full. Always allowed: this is the step that replaces guessing.
 *
 * @param rows [{ key, action, before, after }]
 */
export function plan({ target, rows, grant: given, reason = '' } = {}) {
  if (!given) throw new Error('planning a write-back needs the grant it would be done under');
  if (given.target !== target) throw new Error(`that grant is for "${given.target}", not "${target}"`);
  if (!Array.isArray(rows) || !rows.length) throw new Error('a plan with no rows is not a plan');

  const problems = [];
  if (rows.length > given.maxRows) problems.push(`${rows.length} rows, and this grant covers ${given.maxRows}. The plan is refused rather than cut down to the first ${given.maxRows}.`);
  const changes = rows.map((row, index) => {
    const action = row.action || 'update';
    if (!given.actions.includes(action)) problems.push(`row ${index} (${row.key}) would ${action}, which this grant does not allow`);
    const fields = Object.keys(row.after || {});
    const outside = fields.filter((f) => !given.fields.includes(f));
    if (outside.length) problems.push(`row ${index} (${row.key}) would write ${outside.join(', ')}, which this grant does not cover`);
    const changed = fields.filter((f) => JSON.stringify((row.before || {})[f]) !== JSON.stringify(row.after[f]));
    return {
      key: row.key, action, fields, changed,
      before: row.before || null, after: row.after,
      idempotencyKey: digestOf({ target, key: row.key, action, after: row.after }),
      note: changed.length ? `${changed.length} field(s) change` : 'nothing changes in this row',
    };
  });
  const body = { target, reason, changes: changes.map(({ key, action, after, idempotencyKey }) => ({ key, action, after, idempotencyKey })) };
  const made = {
    target, reason, changes, grant: given,
    rows: changes.length,
    willChange: changes.filter((c) => c.changed.length).length,
    problems,
    ok: problems.length === 0,
    digest: digestOf(body),
    at: new Date().toISOString(),
    reading: problems.length
      ? `This plan is refused: ${problems.join('; ')}`
      : `${changes.length} row(s), of which ${changes.filter((c) => c.changed.length).length} would actually change. Nothing has been written: this is the plan.`,
  };
  return made;
}

/** The two exports that come before anything is written. */
export const asReport = (made) => [
  `# What would change in ${made.target}`,
  '',
  made.reason ? `Because: ${made.reason}` : 'No reason was given for this change.',
  `Plan ${made.digest.slice(0, 12)}…, ${made.rows} row(s), ${made.willChange} of them changing. Under the grant ${made.grant.by} gave for ${made.grant.fields.join(', ')} (at most ${made.grant.maxRows} rows).`,
  '',
  ...(made.problems.length ? ['**This plan is refused:**', ...made.problems.map((p) => `- ${p}`), ''] : []),
  '| Row | Action | Field | From | To |',
  '|---|---|---|---|---|',
  ...made.changes.flatMap((c) => (c.changed.length ? c.changed : ['—']).map((f) => (f === '—'
    ? `| ${c.key} | ${c.action} | — | — | nothing changes |`
    : `| ${c.key} | ${c.action} | ${f} | ${JSON.stringify((c.before || {})[f]) ?? '—'} | ${JSON.stringify(c.after[f])} |`))),
  '',
  'Nothing above has been written. It is written only after someone approves this exact plan.',
].join('\n');

export const asSpreadsheet = (made) => {
  const escape = (v) => { const s = v === undefined || v === null ? '' : String(typeof v === 'object' ? JSON.stringify(v) : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const header = ['key', 'action', 'field', 'from', 'to', 'idempotency_key'];
  const lines = [header.join(',')];
  for (const c of made.changes) {
    if (!c.changed.length) { lines.push([c.key, c.action, '', '', '', c.idempotencyKey].map(escape).join(',')); continue; }
    for (const f of c.changed) lines.push([c.key, c.action, f, (c.before || {})[f], c.after[f], c.idempotencyKey].map(escape).join(','));
  }
  return lines.join('\n') + '\n';
};

/** Approval is against a digest: approve these rows, not "the plan" in general. */
export function approvePlan(made, { by, note = '' } = {}) {
  if (!by) throw new Error('an approval has to be by someone');
  if (!made.ok) throw new Error(`this plan cannot be approved while it is refused: ${made.problems.join('; ')}`);
  return { digest: made.digest, by, at: new Date().toISOString(), note };
}

/**
 * Write it. Needs: write-back turned on, a plan that holds, and an approval of that exact plan.
 * `already` is whatever the caller keeps of past writes — a Set of idempotency keys is enough.
 */
export async function apply(made, { approval, write, enabled = false, already = new Set(), by } = {}) {
  if (!enabled) throw new Error('write-back is off for this workspace. It is off by default; turn it on deliberately, for one target at a time.');
  if (typeof write !== 'function') throw new Error('applying a plan needs the function that does the writing');
  if (!made.ok) throw new Error(`this plan is refused: ${made.problems.join('; ')}`);
  if (!approval) throw new Error('nothing is written without an approval');
  if (approval.digest !== made.digest) throw new Error('that approval is for a different plan. Approving a plan approves those exact rows; this one has changed since.');

  const written = [], skipped = [], failed = [];
  for (const change of made.changes) {
    if (already.has(change.idempotencyKey)) { skipped.push({ key: change.key, why: 'already written: the same change under the same key' }); continue; }
    if (!change.changed.length) { skipped.push({ key: change.key, why: 'nothing in this row changes' }); continue; }
    try {
      const result = await write({ target: made.target, key: change.key, action: change.action, after: change.after, idempotencyKey: change.idempotencyKey });
      already.add(change.idempotencyKey);
      written.push({ key: change.key, idempotencyKey: change.idempotencyKey, result: result ?? null });
    } catch (e) {
      failed.push({ key: change.key, error: e.message });
    }
  }
  return {
    target: made.target, plan: made.digest,
    approvedBy: approval.by, appliedBy: by || approval.by, at: new Date().toISOString(),
    written, skipped, failed,
    ok: failed.length === 0,
    reading: `${written.length} row(s) written, ${skipped.length} skipped, ${failed.length} failed`
      + `${failed.length ? `: ${failed.map((f) => `${f.key} (${f.error})`).join(', ')}. The rows that were written stay written; nothing is rolled back behind your back.` : '.'}`,
  };
}
