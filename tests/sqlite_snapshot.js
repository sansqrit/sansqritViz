// Reading a database: one picture, and only the columns that were granted.
//
// The two claims under test are the ones a data tool is usually trusted on without evidence: that
// a multi-query read sees one consistent state, and that a column it was not granted cannot be
// reached — not in the output, not in a filter, not through a view, not through a subquery.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSnapshot, withSnapshot, AccessRefused, explain } from '../src/data/sqlite.js';

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + String(e.message).replace(/\n/g, '\n     ')); }
};

// a small database with something in it that should not leave the building
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-db-'));
const file = path.join(dir, 'people.db');
{
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');   // so a writer can commit while a reader holds a snapshot
  db.exec(`CREATE TABLE staff (id INTEGER PRIMARY KEY, name TEXT, team TEXT, salary INTEGER, national_id TEXT);
           INSERT INTO staff VALUES (1,'ada','core',100,'AA-1'),(2,'bo','core',200,'BB-2'),(3,'cy','labs',150,'CC-3');
           CREATE TABLE teams (name TEXT PRIMARY KEY, site TEXT);
           INSERT INTO teams VALUES ('core','bristol'),('labs','leeds');
           CREATE VIEW paid AS SELECT name, salary FROM staff;
           CREATE VIEW senior AS SELECT name FROM staff WHERE salary > 120;`);
  db.close();
}

check('a granted column reads, and the rows are the real rows', () => {
  const plain = (rows) => rows.map((r) => ({ ...r }));   // node:sqlite hands back null-prototype rows
  const rows = withSnapshot(file, { grant: ['staff.name', 'staff.team'] }, (s) => plain(s.all('SELECT name, team FROM staff ORDER BY name')));
  assert.deepEqual(rows, [{ name: 'ada', team: 'core' }, { name: 'bo', team: 'core' }, { name: 'cy', team: 'labs' }]);
  const whole = withSnapshot(file, { allowAllColumnsOf: ['teams'] }, (s) => plain(s.all('SELECT site FROM teams WHERE name = ?', ['labs'])));
  assert.deepEqual(whole, [{ site: 'leeds' }]);
});

check('a column outside the grant is refused in the output', () => {
  withSnapshot(file, { grant: ['staff.name'] }, (s) => {
    assert.throws(() => s.all('SELECT name, national_id FROM staff'), (e) => e instanceof AccessRefused && /staff\.national_id/.test(e.message), 'the restricted column must be named in the refusal');
  });
});

check('and in a filter, where reading the SQL text would not have noticed', () => {
  withSnapshot(file, { grant: ['staff.name'] }, (s) => {
    // salary never appears in the output, but filtering on it means reading it
    const verdict = s.check("SELECT name FROM staff WHERE salary > 150");
    assert.equal(verdict.allowed, false, JSON.stringify(verdict));
    assert.deepEqual(verdict.denied, ['staff.salary']);
    assert.throws(() => s.all('SELECT name FROM staff WHERE national_id LIKE ?', ['AA%']), AccessRefused);
    // an ORDER BY on a restricted column is a read as well
    assert.equal(s.check('SELECT name FROM staff ORDER BY salary').allowed, false);
    // and so is a subquery
    assert.equal(s.check('SELECT name FROM staff WHERE id IN (SELECT id FROM staff WHERE salary > 100)').allowed, false);
    // an alias does not help: the plan is what is inspected, not the wording
    assert.equal(s.check('SELECT s.name, s.salary AS pay FROM staff s').allowed, false);
    // a view that filters on a restricted column is refused like anything else, because running it
    // reads that column
    assert.equal(s.check('SELECT name FROM senior').allowed, false, 'the view filters on salary');
    assert.deepEqual(s.check('SELECT name FROM senior').denied, ['staff.salary']);
    // and a view that merely *could* expose a column is judged by what the query actually reads:
    // selecting only the granted column out of it never touches the other one
    assert.equal(s.check('SELECT name FROM paid').allowed, true, 'this query reads only staff.name, whatever else the view offers');
    assert.equal(s.check('SELECT salary FROM paid').allowed, false);
  });
});

check('an empty grant grants nothing', () => {
  withSnapshot(file, {}, (s) => {
    assert.equal(s.check('SELECT name FROM staff').allowed, false);
    assert.deepEqual(s.grant().columns, []);
    assert.match(s.grant().rule, /cannot be read/);
  });
});

check('nothing but a read may be run at all', () => {
  withSnapshot(file, { allowAllColumnsOf: ['staff'] }, (s) => {
    for (const sql of ['DELETE FROM staff', "UPDATE staff SET salary = 1", 'DROP TABLE staff', "ATTACH DATABASE 'other.db' AS other", 'PRAGMA journal_mode = DELETE', 'CREATE TABLE x (a)']) {
      const verdict = s.check(sql);
      assert.equal(verdict.allowed, false, `${sql} was allowed`);
    }
    // and the connection itself could not write even if one slipped through
    assert.throws(() => s.all('DELETE FROM staff'), AccessRefused);
  });
});

check('every query in one snapshot sees the same database, even while somebody writes', () => {
  const snap = openSnapshot(file, { allowAllColumnsOf: ['staff'] });
  try {
    const before = snap.all('SELECT COUNT(*) AS n FROM staff')[0].n;
    assert.equal(before, 3);

    // somebody else commits a new row, from another connection, in the middle of our read
    const writer = new DatabaseSync(file);
    writer.exec("INSERT INTO staff VALUES (4,'di','labs',175,'DD-4')");
    writer.close();

    const during = snap.all('SELECT COUNT(*) AS n FROM staff')[0].n;
    assert.equal(during, before, 'the snapshot must not grow under the reader');
    const names = snap.all('SELECT name FROM staff ORDER BY id').map((r) => r.name);
    assert.deepEqual(names, ['ada', 'bo', 'cy'], 'the second query sees the same picture as the first');
  } finally { snap.close(); }

  // and a snapshot opened afterwards does see the new row: the old one was a snapshot, not a cache
  const after = withSnapshot(file, { allowAllColumnsOf: ['staff'] }, (s) => s.all('SELECT COUNT(*) AS n FROM staff')[0].n);
  assert.equal(after, 4);
});

check('the reader says what it is and what it is not', () => {
  const words = explain();
  assert.match(words.consistency, /as it was when the snapshot opened/);
  assert.match(words.enforcement, /bytecode/);
  assert.match(words.not_this, /not an authentication/);
  const snap = openSnapshot(file, { grant: ['staff.name'] });
  try {
    assert.deepEqual(snap.tables(), ['staff', 'teams']);
    const ok = snap.check('SELECT name FROM staff');
    assert.deepEqual(ok.touched, ['staff.name']);
    assert.deepEqual(ok.tables, ['staff']);
  } finally { snap.close(); }
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `${failures} database-snapshot checks failed` : 'all 7 database-snapshot checks passed');
process.exitCode = failures ? 1 : 0;
