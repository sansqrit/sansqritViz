import { suite, test, ok, eq, close, throws, done } from '../harness.js';
import * as O from '../../src/core/optimize.js';
import * as D from '../../src/core/dataio.js';
import { rng } from '../../src/core/linalg.js';
import zlib from 'zlib';

suite('LP and MILP');
test('textbook LP', () => { const r = O.linearProgram(O.SAMPLES.linearProgram); close(r.objective, 36, 1e-7); close(r.solution.x, 2, 1e-7); ok(r.verified); });
test('MILP agrees with knapsack DP on 30 random instances', () => {
  const rand = rng(4);
  for (let t = 0; t < 30; t++) {
    const values = Array.from({ length: 8 }, () => 1 + Math.floor(rand() * 20)), weights = values.map(() => 1 + Math.floor(rand() * 10)), capacity = 20;
    const dp = O.knapsack({ values, weights, capacity }, { qaoa: false, sweeps: 10, restarts: 1 });
    const m = O.solveMILP({ sense: 'max', objective: Object.fromEntries(values.map((v, i) => [`x${i}`, v])), constraints: [{ name: 'w', coeffs: Object.fromEntries(weights.map((w, i) => [`x${i}`, w])), op: '<=', rhs: capacity }], integers: values.map((_, i) => `x${i}`), bounds: Object.fromEntries(values.map((_, i) => [`x${i}`, [0, 1]])) });
    close(m.objective, dp.objective, 1e-7, `instance ${t}`);
  }
});
test('infeasibility is explained by a minimal conflict', () => {
  const r = O.linearProgram({ sense: 'min', objective: { x: 1 }, constraints: [{ name: 'low', coeffs: { x: 1 }, op: '>=', rhs: 5 }, { name: 'high', coeffs: { x: 1 }, op: '<=', rhs: 3 }, { name: 'other', coeffs: { y: 1 }, op: '<=', rhs: 9 }] });
  eq(r.explanation.conflict.map(c => c.name).sort().join(), 'high,low');
});

suite('QUBO solvers');
test('equality penalty, Ising energies and exact/anneal agreement', () => {
  const q = new O.Qubo(); q.add('a', -1).add('b', -2).add('c', -3); q.equality({ a: 1, b: 1, c: 1 }, 2, 10);
  const e = O.exactQubo(q); eq(e.bits.join(''), '011'); eq(O.anneal(q).energy, e.energy);
  const is = q.toIsing(), x = [1, 0, 1], z = x.map(b => 1 - 2 * b);
  let E = is.offset + is.h.reduce((s, h, i) => s + h * z[i], 0);
  for (const [k, J] of Object.entries(is.J)) { const [i, j] = k.split(',').map(Number); E += J * z[i] * z[j]; }
  close(E, q.energy(x), 1e-9);
});
test('QAOA beats random guessing on MaxCut', () => {
  const q = new O.Qubo();
  for (const [a, b] of O.SAMPLES.maxcut.edges) { q.add(`n${a}`, -1); q.add(`n${b}`, -1); q.addQuad(`n${a}`, `n${b}`, 2); }
  const r = O.qaoa(q, { layers: 2 });
  ok(r.probabilityOfOptimum > r.randomGuessProbability * 1.5, `${r.probabilityOfOptimum} vs ${r.randomGuessProbability}`);
});

suite('problem templates');
test('every sample solves and verifies', () => {
  for (const kind of Object.keys(O.SAMPLES)) { const r = O.solve(kind, O.SAMPLES[kind]); ok(r.verified, `${kind} not verified: ${JSON.stringify(r).slice(0, 300)}`); }
});
test('vehicle routing exact is never worse than the heuristic (20 random)', () => {
  const rand = rng(9);
  for (let t = 0; t < 20; t++) {
    const customers = Array.from({ length: 7 }, (_, i) => ({ name: 'c' + i, x: rand() * 10, y: rand() * 10, demand: 1 + Math.floor(rand() * 4) }));
    const r = O.vehicleRouting({ depot: { x: 5, y: 5 }, capacity: 8, customers });
    ok(r.verified); ok(r.objective <= r.heuristicDistance + 1e-9);
  }
});
test('rostering reports why it cannot be staffed', () => {
  const r = O.rostering({ staff: [{ name: 'a', maxShifts: 1 }], shifts: [{ name: 'Mon', need: 1 }, { name: 'Tue', need: 1 }] });
  ok(!r.feasible === true && r.explanation.conflict.length >= 2);
});
test('power flow respects line limits', () => { const r = O.powerFlow(O.SAMPLES.powerFlow); for (const f of r.flows) ok(Math.abs(f.flow) <= f.limit + 1e-6); close(r.generation.reduce((s, g) => s + g.output, 0), 150, 1e-6); });

suite('data import');
test('CSV with quotes, mapping and solve', () => {
  const t = D.parseText('items.csv', 'Name,Value,Weight\n"pump, big",6,3\nvalve,5,2\nsensor,4,2\n');
  eq(t.rows[0][0], 'pump, big');
  const p = D.buildProblem('knapsack', t, D.suggestMapping('knapsack', t), { capacity: 4 });
  eq(O.knapsack(p, { qaoa: false }).objective, 9);
  throws(() => D.buildProblem('knapsack', D.parseText('a.csv', 'value,weight\nx,1\n'), { value: 'value', weight: 'weight' }), /row 2/);
});
test('profile flags types, missing values and emails', () => {
  const p = D.profile(D.parseText('a.csv', 'qty,contact\n1,a@b.com\n,c@d.org\n3,e@f.net\n'));
  eq(p[0].type, 'number'); eq(p[0].missing, 1); eq(p[1].sensitive, 'email');
});
test('CSV export neutralises formulas', () => ok(D.toCSV(['a'], [['=1+1']]).includes("'=1+1")));

// Build a real XLSX (ZIP) with deflated entries to exercise the reader.
function zip(entries) {
  const parts = [], dir = []; let off = 0;
  for (const [name, text] of entries) {
    const raw = Buffer.from(text), data = zlib.deflateRawSync(raw), n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(off, 42);
    parts.push(lh, n, data); dir.push(cd, n); off += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(d.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, d, end]));
}
const book = zip([
  ['xl/workbook.xml', '<workbook><sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>'],
  ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
  ['xl/sharedStrings.xml', '<sst><si><t>name</t></si><si><t>value</t></si><si><t>A &amp; B</t></si></sst>'],
  ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>2+3</f><v>5</v></c></row></sheetData></worksheet>'],
]);
const sheets = (await D.parseXLSX(book)).sheets;
test('XLSX reader: shared strings, entities, formulas', () => { eq(sheets[0].name, 'Items'); eq(sheets[0].rows[0][0], 'A & B'); eq(sheets[0].rows[0][1], 5); eq(sheets[0].formulas, 1); });

done();
