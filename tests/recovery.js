// A backup is a rumour until it has been restored: this restores one, compares it byte for byte,
// and then does the other emergency — withdrawing artifacts that were wrong.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup, restore, compare, createRevocations, RUNBOOK } from '../src/ops/recovery.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.stack || e.message).replace(/\n/g, '\n     ')); }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-dr-'));
const live = path.join(root, 'live');
const make = () => {
  fs.mkdirSync(path.join(live, 'runs', '2026-12-24'), { recursive: true });
  fs.writeFileSync(path.join(live, 'settings.json'), JSON.stringify({ kernel: 'python', theme: 'ocean' }, null, 2));
  fs.writeFileSync(path.join(live, 'runs', '2026-12-24', 'result.json'), JSON.stringify({ energy: -1.1373, shots: 4096 }));
  fs.writeFileSync(path.join(live, 'runs', '2026-12-24', 'state.bin'), Buffer.from(Float64Array.from({ length: 256 }, (_, i) => i / 3).buffer));
};
make();

check('what comes back is what went in, file by file and byte by byte', () => {
  const made = backup(live, path.join(root, 'backup.smx'), { note: 'before the upgrade' });
  assert.equal(made.files, 3);
  assert.match(made.reading, /A backup is a rumour until it has been restored/);

  const into = path.join(root, 'restored');
  const out = restore(path.join(root, 'backup.smx'), into);
  assert.equal(out.ok, true, out.reading);
  assert.equal(out.restored, 3);
  assert.match(out.reading, /every one matched the digest it was filed under/);
  for (const relative of ['settings.json', 'runs/2026-12-24/result.json', 'runs/2026-12-24/state.bin']) {
    assert.deepEqual(fs.readFileSync(path.join(into, relative)), fs.readFileSync(path.join(live, relative)), `${relative} came back unchanged`);
  }
  // and the comparison is per file, not a count
  const same = compare(into, path.join(root, 'backup.smx'));
  assert.equal(same.same, true, same.reading);
  assert.equal(same.checked, 3);
  fs.appendFileSync(path.join(into, 'settings.json'), ' ');
  const differs = compare(into, path.join(root, 'backup.smx'));
  assert.equal(differs.same, false);
  assert.match(differs.differences[0], /settings.json differs from the backup/);
  fs.writeFileSync(path.join(into, 'extra.txt'), 'something that was never backed up');
  assert.ok(compare(into, path.join(root, 'backup.smx')).differences.some((d) => d.includes('extra.txt is on disk and not in the backup')));
});

check('a backup that has rotted restores nothing at all, rather than half of itself', () => {
  const file = path.join(root, 'rotted.smx');
  backup(live, file);
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 100] ^= 0xff;
  fs.writeFileSync(file, bytes);
  const into = path.join(root, 'half');
  const out = restore(file, into);
  assert.equal(out.ok, false);
  assert.equal(out.restored, 0);
  assert.match(out.reading, /Nothing was restored/);
  assert.equal(fs.existsSync(into), false, 'and it did not leave a half-restored folder behind');
  // restoring over something that is already there is refused unless it is asked for
  const clash = restore(path.join(root, 'backup.smx'), path.join(root, 'restored'));
  assert.equal(clash.ok, false);
  assert.match(clash.reading, /already exist/);
  assert.equal(restore(path.join(root, 'backup.smx'), path.join(root, 'restored'), { overwrite: true }).ok, true);
  assert.throws(() => backup(path.join(root, 'nowhere'), path.join(root, 'x.smx')), /nothing at/);
  fs.mkdirSync(path.join(root, 'empty'));
  assert.throws(() => backup(path.join(root, 'empty'), path.join(root, 'y.smx')), /a backup of nothing would restore nothing/);
});

check('an artifact that was wrong is withdrawn by digest, with a reason and a name', () => {
  const revocations = createRevocations(path.join(root, 'revoked.json'));
  const digest = 'a'.repeat(64);
  assert.equal(revocations.isRevoked(digest).revoked, false);
  assert.throws(() => revocations.revoke({ digests: [], why: 'the units were wrong', by: 'someone' }), /withdrawing nothing is not an action/);
  assert.throws(() => revocations.revoke({ digests: [digest], why: 'oops', by: 'someone' }), /in a sentence someone outside this room can read/);
  assert.throws(() => revocations.revoke({ digests: [digest], why: 'the energies were reported in electronvolts, not hartrees' }), /a name goes in the record/);
  assert.throws(() => revocations.revoke({ digests: ['not-a-digest'], why: 'the energies were in the wrong unit', by: 'a reviewer' }), /is not a digest/);

  const out = revocations.revoke({ digests: [digest, 'b'.repeat(64)], why: 'the energies were reported in electronvolts and labelled hartrees', by: 'the reviewer who found it', affects: ['the December report'] });
  assert.equal(out.revoked, 2);
  const state = revocations.isRevoked(digest);
  assert.equal(state.revoked, true);
  assert.equal(state.by, 'the reviewer who found it');
  assert.match(state.reading, /electronvolts/);
  assert.equal(revocations.isRevoked('c'.repeat(64)).revoked, false);
  assert.equal(revocations.all().length, 2);
  // it survives a restart: the record is on disk, not in memory
  assert.equal(createRevocations(path.join(root, 'revoked.json')).isRevoked(digest).revoked, true);
});

check('the runbook keeps the two emergencies apart, and the wrong-science one withdraws things', () => {
  assert.match(RUNBOOK, /A\. The service is down, and nobody has been misled/);
  assert.match(RUNBOOK, /B\. The answers were wrong/);
  const downtime = RUNBOOK.slice(RUNBOOK.indexOf('## A.'), RUNBOOK.indexOf('## B.'));
  const wrong = RUNBOOK.slice(RUNBOOK.indexOf('## B.'), RUNBOOK.indexOf('## What a restore does not cover'));
  assert.match(downtime, /restore\(file, into\)/);
  assert.match(downtime, /compare\(dir, file\)/);
  assert.ok(!/revoke\(/.test(downtime), 'nothing is withdrawn for an outage: nobody was misled');
  assert.match(wrong, /Restarting fixes nothing here/);
  assert.match(wrong, /revoke\(\{ digests, why, by \}\)/);
  assert.match(wrong, /Tell the people who took them away/);
  assert.match(RUNBOOK, /It does not hold what was in flight/);
});

fs.rmSync(root, { recursive: true, force: true });
console.log(failures ? `${failures} recovery checks failed` : 'all 4 recovery checks passed');
process.exitCode = failures ? 1 : 0;
