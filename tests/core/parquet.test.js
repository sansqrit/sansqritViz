import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { suite, test, ok, eq, deepEq, done } from '../harness.js';
import { toParquet, typedRows } from '../../src/core/parquet.js';
import { rng } from '../../src/core/linalg.js';

const python = process.env.SANSQRIT_PYTHON || 'python';
const has = spawnSync(python, ['-I', '-c', 'import pyarrow.parquet'], { cwd: os.tmpdir() }).status === 0;
const READ = `
import sys, json, math, pyarrow.parquet as pq
t = pq.read_table(sys.argv[1])
def safe(v): return repr(v) if isinstance(v, float) and not math.isfinite(v) else (str(v) if isinstance(v, int) and not isinstance(v, bool) and abs(v) > 2**53 else v)
print(json.dumps({"rows": t.num_rows, "names": t.column_names, "types": [str(x) for x in t.schema.types],
                  "data": [[safe(v) for v in c.to_pylist()] for c in t.columns]}))
`;
function readBack(columns, rows, options) {
  const file = path.join(os.tmpdir(), `sqv-parquet-${process.pid}.parquet`);
  fs.writeFileSync(file, toParquet(columns, rows, options));
  try {
    const r = spawnSync(python, ['-I', '-c', READ, file], { cwd: os.tmpdir(), encoding: 'utf8', maxBuffer: 1 << 26 });
    if (r.status !== 0) throw new Error(r.stderr.trim().split('\n').pop());
    return JSON.parse(r.stdout);
  } finally { fs.rmSync(file, { force: true }); }
}

suite('Parquet export');
test('file framing and bad input', () => {
  const b = toParquet(['a'], [[1]]), text = (x) => String.fromCharCode(...x);
  eq(text(b.slice(0, 4)), 'PAR1'); eq(text(b.slice(-4)), 'PAR1');
  for (const bad of [[[], []], [['a', 'a'], []]]) { let threw = false; try { toParquet(...bad); } catch { threw = true; } ok(threw, 'accepted bad columns'); }
});
test('text data gets types; codes with leading zeros stay text', () => {
  const out = typedRows(['n', 'code', 'flag', 'gap'], [['1.5', '007', 'true', ''], ['-2', '12', 'FALSE', '3']]);
  deepEq(out, [[1.5, '007', true, null], [-2, '12', false, 3]]);
});
if (has) test('fixed column types hold for whole-number probabilities', () => {
  const r = readBack(['state', 'probability'], [['00', 1], ['01', 0]], { types: { state: 'string', probability: 'double' } });
  deepEq(r.types, ['string', 'double']);
});
if (!has) console.log('  Parquet NOT VERIFIED: no interpreter with pyarrow (set SANSQRIT_PYTHON).');
else {
  test('pyarrow reads types, nulls, unicode and extremes exactly', () => {
    const columns = ['flag', 'count', 'value', 'label', 'empty', 'mixed'];
    const rows = [
      [true, 1, 0.5, 'α |ψ⟩ "q", line\nbreak', null, 1],
      [false, null, -1e300, '', null, 'two'],
      [null, -9007199254740991, NaN, null, null, { a: 1 }],
      [true, 2n ** 62n, Infinity, 'z', null, null],
    ];
    const r = readBack(columns, rows);
    deepEq(r.names, columns);
    deepEq(r.types, ['bool', 'int64', 'double', 'string', 'string', 'string']);
    deepEq(r.data, [
      [true, false, null, true],
      [1, null, -9007199254740991, String(2n ** 62n)],
      [0.5, -1e300, 'nan', 'inf'],
      ['α |ψ⟩ "q", line\nbreak', '', null, 'z'],
      [null, null, null, null],
      ['1', 'two', '{"a":1}', null],
    ]);
  });
  test('pyarrow reads 40 columns by 5000 rows', () => {
    const r = rng(7), columns = Array.from({ length: 40 }, (_, c) => `column_${c}`);
    const rows = Array.from({ length: 5000 }, (_, i) => columns.map((_, c) => (r() < 0.1 ? null : [r() < 0.5, i * c - 7, r(), `s${i}-${c}`][c % 4])));
    const out = readBack(columns, rows);
    eq(out.rows, 5000);
    columns.forEach((_, c) => deepEq(out.data[c], rows.map(row => row[c]), `column ${c}`));
  });
  test('an empty table keeps its columns', () => { const r = readBack(['a', 'b'], []); eq(r.rows, 0); deepEq(r.names, ['a', 'b']); });
}
done();
