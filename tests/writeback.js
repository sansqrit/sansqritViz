// Writing back into a business system: off by default, exported first, scoped by a grant, approved
// against the exact rows, and safe to retry.
import assert from 'node:assert/strict';
import { grant, plan, approvePlan, apply, asReport, asSpreadsheet } from '../src/data/writeback.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const given = () => grant({ target: 'orders', fields: ['priority', 'slot'], maxRows: 10, actions: ['update'], by: 'the operations lead' });
const rows = [
  { key: 'A-1', action: 'update', before: { priority: 3, slot: 'morning' }, after: { priority: 1, slot: 'morning' } },
  { key: 'A-2', action: 'update', before: { priority: 2, slot: 'morning' }, after: { priority: 2, slot: 'afternoon' } },
  { key: 'A-3', action: 'update', before: { priority: 5, slot: 'evening' }, after: { priority: 5, slot: 'evening' } },
];

await check('the plan is always available, and it writes nothing', async () => {
  const made = plan({ target: 'orders', rows, grant: given(), reason: 'the schedule the optimiser found' });
  assert.equal(made.ok, true, made.reading);
  assert.equal(made.rows, 3);
  assert.equal(made.willChange, 2, 'the third row changes nothing, and says so');
  assert.equal(made.changes[2].note, 'nothing changes in this row');
  assert.match(made.reading, /Nothing has been written/);
  assert.equal(made.digest.length, 64);

  // the two exports that come before anything happens
  const report = asReport(made);
  assert.match(report, /# What would change in orders/);
  assert.match(report, /\| A-1 \| update \| priority \| 3 \| 1 \|/);
  assert.match(report, /Nothing above has been written/);
  const csv = asSpreadsheet(made).trim().split('\n');
  assert.equal(csv[0], 'key,action,field,from,to,idempotency_key');
  assert.equal(csv.length, 4, 'two changed fields and one row that changes nothing');
  assert.ok(csv[1].startsWith('A-1,update,priority,3,1,'));
});

await check('a grant is a limit in every direction, and a plan outside it is refused whole', async () => {
  const narrow = grant({ target: 'orders', fields: ['priority'], maxRows: 2, by: 'the operations lead' });
  const wide = plan({ target: 'orders', rows, grant: narrow });
  assert.equal(wide.ok, false);
  assert.ok(wide.problems.some((p) => p.includes('3 rows, and this grant covers 2')));
  assert.ok(wide.problems.some((p) => p.includes('would write slot')));
  assert.match(wide.reading, /refused/);
  assert.match(wide.problems[0], /rather than cut down/);

  assert.throws(() => plan({ target: 'customers', rows, grant: narrow }), /that grant is for "orders"/);
  assert.throws(() => plan({ target: 'orders', rows: [], grant: narrow }), /no rows is not a plan/);
  assert.throws(() => grant({ target: 'orders', fields: [], by: 'someone' }), /there is no "every field" here/);
  assert.throws(() => grant({ target: 'orders', fields: ['a'], actions: ['delete'], by: 'someone' }), /is not something this can grant/);
  assert.throws(() => grant({ target: 'orders', fields: ['a'] }), /who gave it/);
  // an insert where the grant allows only updates
  const inserts = plan({ target: 'orders', rows: [{ key: 'A-9', action: 'insert', after: { priority: 1 } }], grant: narrow });
  assert.equal(inserts.ok, false);
  assert.match(inserts.problems[0], /would insert, which this grant does not allow/);
});

await check('nothing is written while write-back is off, or without an approval of those exact rows', async () => {
  const made = plan({ target: 'orders', rows, grant: given() });
  const wrote = [];
  const write = async (change) => { wrote.push(change.key); return 'ok'; };
  const approval = approvePlan(made, { by: 'the operations lead', note: 'checked the top ten' });

  await assert.rejects(() => apply(made, { approval, write }), /write-back is off for this workspace/);
  await assert.rejects(() => apply(made, { write, enabled: true }), /nothing is written without an approval/);
  assert.deepEqual(wrote, [], 'and the write function was never called');

  // approving a plan approves those rows: change one and the approval stops matching
  const changed = plan({ target: 'orders', rows: [...rows.slice(0, 2), { key: 'A-3', action: 'update', before: { priority: 5 }, after: { priority: 1 } }], grant: given() });
  await assert.rejects(() => apply(changed, { approval, write, enabled: true }), /that approval is for a different plan/);
  assert.deepEqual(wrote, []);

  const refused = plan({ target: 'orders', rows, grant: grant({ target: 'orders', fields: ['priority'], maxRows: 1, by: 'someone' }) });
  assert.throws(() => approvePlan(refused, { by: 'someone' }), /cannot be approved while it is refused/);
  assert.throws(() => approvePlan(made, {}), /has to be by someone/);
});

await check('applying twice writes once, which is what makes a retry safe', async () => {
  const made = plan({ target: 'orders', rows, grant: given() });
  const approval = approvePlan(made, { by: 'the operations lead' });
  const wrote = [];
  const already = new Set();
  const write = async (change) => { wrote.push(change.idempotencyKey); return { id: change.key }; };

  const first = await apply(made, { approval, write, enabled: true, already });
  assert.equal(first.ok, true);
  assert.equal(first.written.length, 2);
  assert.equal(first.skipped.length, 1);
  assert.match(first.skipped[0].why, /nothing in this row changes/);
  assert.equal(wrote.length, 2);
  assert.equal(new Set(wrote).size, 2, 'each row has its own idempotency key');

  // the network timed out and the caller tries again with the same plan
  const second = await apply(made, { approval, write, enabled: true, already });
  assert.equal(second.written.length, 0);
  assert.equal(second.skipped.length, 3);
  assert.ok(second.skipped.some((s) => s.why.includes('already written')));
  assert.equal(wrote.length, 2, 'nothing was written a second time');
  assert.equal(second.approvedBy, 'the operations lead');
});

await check('a write that fails is reported as what it is, and the rest is not pretended away', async () => {
  const made = plan({ target: 'orders', rows, grant: given() });
  const approval = approvePlan(made, { by: 'the operations lead' });
  const out = await apply(made, {
    approval, enabled: true,
    write: async (change) => { if (change.key === 'A-2') throw new Error('the row is locked by someone else'); return 'ok'; },
  });
  assert.equal(out.ok, false);
  assert.equal(out.written.length, 1);
  assert.equal(out.failed.length, 1);
  assert.equal(out.failed[0].key, 'A-2');
  assert.match(out.reading, /1 row\(s\) written, 1 skipped, 1 failed/);
  assert.match(out.reading, /The rows that were written stay written; nothing is rolled back behind your back/);
});

console.log(failures ? `${failures} write-back checks failed` : 'all 5 write-back checks passed');
process.exitCode = failures ? 1 : 0;
