// What the server refuses to open: hostile addresses, paths, cells, documents and archives.
// Every fixture here is one that is known to go wrong in the wild, written out so the refusal is
// tested rather than assumed. Nothing in this file opens a connection or writes a file.
import assert from 'node:assert/strict';
import { checkUrl, checkPath, checkCell, checkCsv, checkJson, checkUpload, checkArchive } from '../src/safety.js';

let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failures += 1; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
};

await check('an address pointing back inside this network is refused, with the block named', () => {
  const inside = [
    ['http://127.0.0.1:8080/admin', /this host/],
    ['http://localhost/secrets', /this machine/],
    ['http://169.254.169.254/latest/meta-data/', /metadata/],
    ['http://10.0.0.5/db', /private network/],
    ['http://192.168.1.1/', /private network/],
    ['http://172.20.3.4/', /private network/],
    ['http://[::1]/', /inside this network/],
    ['http://db.internal/query', /own network/],
  ];
  for (const [url, why] of inside) {
    const r = checkUrl(url);
    assert.equal(r.ok, false, `${url} should be refused`);
    assert.match(r.reasons.join(' '), why, `${url}: ${r.reasons.join('; ')}`);
  }
  // and a deployment that really does read from inside its own network has to say so
  const allowed = checkUrl('http://10.0.0.5/db', { allowPrivate: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.details.private, true, 'it is still reported as private');
});

await check('a scheme that is not a network fetch, or an address carrying credentials, is refused', () => {
  for (const url of ['file:///etc/passwd', 'gopher://x/1', 'data:text/html,<script>', 'ftp://host/f', 'jar:http://h/a!/b']) {
    const r = checkUrl(url);
    assert.equal(r.ok, false, `${url} should be refused`);
    assert.match(r.reasons.join(' '), /never followed|not one of the schemes/);
  }
  const creds = checkUrl('https://user:pass@example.com/data.csv');
  assert.equal(creds.ok, false);
  assert.match(creds.reasons.join(' '), /user name or password/);
  // an address written as one number hides what it points at; Node itself unpacks some of these
  // back to four parts, so either reason is a correct refusal
  const packed = checkUrl('http://2130706433/');
  assert.equal(packed.ok, false);
  assert.match(packed.reasons.join(' '), /one number|this host/);
  assert.equal(checkUrl('http://0x7f000001/').ok, false);
  // a plain public address passes
  const fine = checkUrl('https://example.com/data.csv?page=2');
  assert.equal(fine.ok, true, fine.reasons.join('; '));
  assert.equal(fine.details.host, 'example.com');
  // and an allow-list, when a deployment sets one
  assert.equal(checkUrl('https://example.com/x', { allowedHosts: ['corp.example'] }).ok, false);
  assert.equal(checkUrl('https://api.corp.example/x', { allowedHosts: ['corp.example'] }).ok, true);
});

await check('a path that would be written outside its folder is refused', () => {
  const bad = [
    ['../../etc/passwd', /climbs out/],
    ['..\\..\\Windows\\System32\\config', /climbs out/],
    ['/etc/shadow', /absolute/],
    ['C:/Windows/notepad.exe', /absolute/],
    ['\\\\server\\share\\x', /network share/],
    ['data/%2e%2e/%2e%2e/etc', /percent-encoding/],
    ['reports/con.txt', /names a device/],
    ['bad\u0000.csv', /NUL byte/],
    ['trailing ', /space or a dot/],
  ];
  for (const [p, why] of bad) {
    const r = checkPath(p);
    assert.equal(r.ok, false, `${JSON.stringify(p)} should be refused`);
    assert.match(r.reasons.join(' '), why, `${p}: ${r.reasons.join('; ')}`);
  }
  assert.equal(checkPath('reports/2026/sales.csv').ok, true);
  assert.equal(checkPath('a.file.with.dots.json').ok, true);
});

await check('a cell a spreadsheet would run is caught, and a number is left alone', () => {
  for (const cell of ['=cmd|\' /c calc\'!A1', '+1+1', '@SUM(A1)', '-2+3+cmd|', '\tx']) {
    const r = checkCell(cell);
    assert.equal(r.ok, false, `${JSON.stringify(cell)} should be caught`);
    assert.equal(r.safe_form[0], "'", 'the safe form puts a quote in front');
  }
  for (const cell of ['-12.5', '42', '+3', '1e-9', 'ordinary text', '']) {
    assert.equal(checkCell(cell).ok, true, `${JSON.stringify(cell)} should pass`);
  }
  // the whole file, with the first offending cell located
  const csv = 'name,amount\nAcme,100\n=HYPERLINK("http://x","click"),3\n';
  const r = checkCsv(csv);
  assert.equal(r.ok, false);
  assert.equal(r.details.formula_cells[0].row, 3);
  assert.equal(r.details.formula_cells[0].column, 1);
  assert.equal(checkCsv('name,amount\nAcme,100\n').ok, true);
});

await check('JSON that is too deep, unbalanced or carries a prototype key is refused', () => {
  const deep = '['.repeat(200) + ']'.repeat(200);
  const r = checkJson(deep);
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(' '), /nests 200 deep/);
  const unbalanced = checkJson('{"a":[1,2}');
  assert.equal(unbalanced.ok, false);
  const proto = checkJson('{"__proto__":{"admin":true}}');
  assert.equal(proto.ok, false);
  assert.match(proto.reasons.join(' '), /__proto__/);
  const fine = checkJson('{"qubits":2,"ops":[{"gate":"h","qubits":[0]}]}');
  assert.equal(fine.ok, true, fine.reasons.join('; '));
  assert.equal(fine.value.qubits, 2);
  assert.ok(fine.details.depth >= 3);
  // a quoted brace is text, not nesting
  assert.equal(checkJson('{"text":"{{{{{{"}').ok, true);
});

await check('an upload is checked by name, declared size and contents together', () => {
  const good = checkUpload({ name: 'data/sales.csv', bytes: 'region,amount\nnorth,10\n' });
  assert.equal(good.ok, true, good.reasons.join('; '));
  assert.equal(good.details.read_as, 'csv');

  const lying = checkUpload({ name: 'sales.csv', bytes: 'a,b\n1,2\n', declaredBytes: 9999 });
  assert.equal(lying.ok, false);
  assert.match(lying.reasons.join(' '), /says it is 9999 bytes/);

  const escaping = checkUpload({ name: '../../.ssh/authorized_keys', bytes: 'ssh-rsa AAAA' });
  assert.equal(escaping.ok, false);
  assert.match(escaping.reasons.join(' '), /climbs out/);

  const formula = checkUpload({ name: 'orders.csv', bytes: 'item,qty\n=1+1,2\n' });
  assert.equal(formula.ok, false);
  assert.match(formula.reasons.join(' '), /run as a formula/);

  const bomb = checkUpload({ name: 'circuit.json', bytes: '{' + '"a":{'.repeat(80) + '}'.repeat(80) + '}' });
  assert.equal(bomb.ok, false);
});

await check('an archive is judged before anything is unpacked', () => {
  const slip = checkArchive([
    { name: 'ok/readme.txt', size: 10, compressed: 10 },
    { name: '../../../etc/cron.d/evil', size: 20, compressed: 20 },
  ]);
  assert.equal(slip.ok, false);
  assert.match(slip.reasons.join(' '), /outside the folder/);
  assert.equal(slip.details.refused_entries.length, 1);

  const link = checkArchive([{ name: 'a', size: 1, compressed: 1, link: '/etc/passwd' }]);
  assert.equal(link.ok, false);
  assert.match(link.reasons.join(' '), /links/);

  const bomb = checkArchive([{ name: 'big', size: 1000 * 1000 * 1000, compressed: 1000 }]);
  assert.equal(bomb.ok, false);
  assert.match(bomb.reasons.join(' '), /times its packed size/);

  const fine = checkArchive([{ name: 'data/a.csv', size: 100, compressed: 40 }, { name: 'data/b.csv', size: 100, compressed: 40 }]);
  assert.equal(fine.ok, true, fine.reasons.join('; '));
  assert.equal(fine.details.entries, 2);
});

await check('the HTTP connector refuses a bad address before it opens a connection', async () => {
  const { open } = await import('../src/data/connectors.js');
  const driver = await open('http');
  await assert.rejects(() => driver.fetch('http://169.254.169.254/latest/meta-data/'), (e) => {
    assert.equal(e.name, 'AddressRefused');
    assert.match(e.message, /refused/);
    return true;
  });
  await assert.rejects(() => driver.fetch('file:///etc/passwd'), /refused/);
  assert.equal(typeof driver.checkUrl, 'function', 'the connector hands the check out so a caller can ask first');
  assert.equal(driver.checkUrl('https://example.com/x').ok, true);
});

console.log(failures ? `${failures} safety checks failed` : 'all 8 safety checks passed');
process.exitCode = failures ? 1 : 0;
