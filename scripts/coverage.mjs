// Build our own coverage sheet: `node scripts/coverage.mjs [catalog.csv]`.
// A row is "implemented" only when an engine operation lists its ID AND every test
// named <operation>__… passed in this run. The source catalog is only read.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseCSV, toCSV } from '../src/core/dataio.js';
import { run } from '../tests/pool.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rust = path.join(root, 'rust');
const source = process.argv[2] || process.env.SQV_CATALOG
  || path.join(os.homedir(), 'OneDrive/Documents/sansqrit/Sansqrit_V2_Claude_Complete_Handoff/Sansqrit_V2_Claude_Handoff/handoff/CATALOG_BASELINE_A20.csv');

// Rows that software in this folder cannot satisfy, with the reason.
const NOT_CODE = {
  'business, legal or process work': 'NEW-002 NEW-012 NEW-013 NEW-014 NEW-015 COM-035 GL-100 REV-033 V2-186',
};
const EXTERNAL = {
  'needs an account, hardware or hosted service': 'V2-151 V2-152 V2-153 CG-022 COM-021 DATA-008 DATA-010 DATA-011 DATA-012 DATA-013 DATA-016 DATA-037 DATA-038 DATA-040 REV-004 REV-021 GL-079 GL-080',
  'needs a third-party library to run': 'V2-031 V2-032 V2-033 V2-034 V2-116 V2-117 V2-148 V2-149 V2-150 V2-154 GL-050 GL-051 GL-077 QML-046 QML-047 QML-048 QML-049 QML-050 CG-026',
  // IND-014 is not here: it accepts an FCI baseline, which this project can compute for small molecules
  'needs a classical baseline (DFT, CCSD(T), DMRG, EOM-CCSD or EDA tooling) that this build does not contain': 'IND-015 IND-019 IND-027 IND-028 IND-029 IND-033 IND-034 IND-042 IND-043 IND-049 IND-082 IND-085 IND-087 IND-103',
};
// Acceptance text that asks for evidence no test here produces: such a row can only be partial.
const UNPROVEN = /usability|against NumPy|against Qiskit|cost and latency within budget|held-out|user study|hardware calibration/i;
const reasonOf = (groups) => new Map(Object.entries(groups).flatMap(([why, ids]) => ids.split(/\s+/).map(id => [id, why])));
const notCode = reasonOf(NOT_CODE), external = reasonOf(EXTERNAL);

const target = process.env.CARGO_TARGET_DIR || path.join(rust, 'target');
const env = { ...process.env, CARGO_TARGET_DIR: target };
// The engine tests and the repository checks do not depend on each other, so they run together.
const [test, node] = await Promise.all([
  run('cargo', ['test', '--profile', 'quick', '--offline'], { cwd: rust, env }),
  run(process.execPath, [path.join(root, 'tests/catalog_checks.mjs')], { cwd: root }),
]);
const passed = new Map();
let total = 0, failed = 0;
for (const m of (test.stdout || '').matchAll(/^test (\S+) \.\.\. (ok|FAILED)\s*$/gm)) {
  total++;
  if (m[2] !== 'ok') failed++;
  const name = m[1].split('::').pop();
  const op = name.includes('__') ? name.slice(0, name.indexOf('__')) : null;
  if (!op) continue;
  const entry = passed.get(op) || { ok: true, tests: [] };
  entry.ok &&= m[2] === 'ok';
  entry.tests.push(name);
  passed.set(op, entry);
}
if (!total) { console.error(test.stderr || 'no test results'); process.exit(1); }

execFileSync('cargo', ['build', '--profile', 'quick', '--offline'], { cwd: rust, env, stdio: 'ignore' });
const ops = JSON.parse(execFileSync(path.join(target, 'quick', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine'), ['list'], { encoding: 'utf8', maxBuffer: 1 << 26 }));

const full = new Map(), part = new Map(), known = new Set();
// Checks of the repository, server, CLI and documents (they are not engine operations).
const marker = (node.stdout || '').split('\n').find(l => l.startsWith('CHECKS '));
if (!marker) { console.error(node.stderr || node.stdout || 'catalog checks produced no result'); process.exit(1); }
const checks = JSON.parse(marker.slice(7));
for (const c of checks) {
  total++;
  if (!c.ok) { failed++; continue; }
  const name = `check:${c.name}`;
  passed.set(name, { ok: true, tests: [name] });
  for (const [ids, map] of [[c.ids, full], [c.partial, part]]) for (const id of ids) { if (!map.has(id)) map.set(id, []); map.get(id).push(name); }
}
for (const op of ops) {
  if (!passed.get(op.name)?.ok) continue;
  for (const [ids, map] of [[op.ids, full], [op.partial, part]]) for (const id of ids) { if (!map.has(id)) map.set(id, []); map.get(id).push(op.name); }
}

// Row tags on single acceptance tests: "/// rows: …" and "/// partial: …" above a test function.
const byTest = new Map();
for (const m of (test.stdout || '').matchAll(/^test (\S+) \.\.\. (ok|FAILED)\s*$/gm)) byTest.set(m[1].split('::').pop(), m[2] === 'ok');
const heldOut = new Set();
// An operation whose own tests score on held-out data satisfies that phrase, but no other unproven phrase.
const HELD = /held-out/i;
const heldOps = new Set(ops.filter((o) => passed.get(o.name)?.tests.some((t) => t.includes('held_out'))).map((o) => o.name));
const waived = (id, text) => heldOut.has(id) || (HELD.test(text) && !UNPROVEN.test(text.replace(/held-out/gi, '')) && (full.get(id) || []).some((n) => heldOps.has(n)));
for (const f of fs.readdirSync(path.join(rust, 'src')).filter(f => f.endsWith('.rs'))) {
  for (const m of fs.readFileSync(path.join(rust, 'src', f), 'utf8').matchAll(/((?:[ \t]*\/\/\/ (?:rows|partial):[^\n]*\r?\n)+)[ \t]*#\[test\]\s*fn (\w+)/g)) {
    if (!byTest.get(m[2])) continue;
    const name = `test:${m[2]}`;
    passed.set(name, { ok: true, tests: [m[2]] });
    for (const t of m[1].matchAll(/\/\/\/ (rows|partial):([^\n]*)/g)) for (const id of t[2].trim().split(/\s+/)) {
      const map = t[1] === 'rows' ? full : part;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(name);
      // the test itself compares with a held-out reference
      if (t[1] === 'rows' && m[2].includes('held_out')) heldOut.add(id);
    }
  }
}

const parsed = parseCSV(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
const rows = Array.isArray(parsed) ? parsed : parsed.rows;
const header = rows[0].map(String);
const col = (name) => { const i = header.indexOf(name); if (i < 0) throw new Error(`catalog has no '${name}' column`); return i; };
const [cId, cSheet, cStream, cFeature, cPriority, cAccept] = ['id', 'sheet', 'workstream', 'feature', 'priority', 'acceptance'].map(col);

const out = [], count = {};
for (const r of rows.slice(1)) {
  const id = String(r[cId] || '').trim();
  if (!id) continue;
  known.add(id);
  const ops_ = full.get(id) || part.get(id) || [];
  const unproven = full.has(id) && UNPROVEN.test(String(r[cAccept] || '')) && !waived(id, String(r[cAccept] || ''));
  const status = full.has(id) && !unproven ? 'implemented' : full.has(id) || part.has(id) ? 'partial' : notCode.has(id) ? 'not code' : external.has(id) ? 'needs external' : 'not implemented';
  const priority = r[cPriority] || '-';
  count[priority] ||= {};
  count[priority][status] = (count[priority][status] || 0) + 1;
  out.push([id, priority, r[cSheet], r[cStream], r[cFeature], status, ops_.join(' '), ops_.flatMap(o => passed.get(o).tests).join(' '), notCode.get(id) || external.get(id) || (unproven ? 'acceptance asks for measurements or studies that were not done' : ''), r[cAccept]]);
}
const unknown = [...full.keys(), ...part.keys()].filter(id => !known.has(id));
if (unknown.length) { console.error(`operations claim IDs that are not in the catalog: ${unknown.join(' ')}`); process.exit(1); }

fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs/COVERAGE.csv'), '\uFEFF' + toCSV(['id', 'priority', 'sheet', 'workstream', 'feature', 'status', 'operations', 'tests', 'reason', 'acceptance'], out));
const statuses = ['implemented', 'partial', 'not implemented', 'needs external', 'not code'];
const sum = (p) => statuses.map(s => Object.entries(count).filter(([k]) => !p || k === p).reduce((a, [, v]) => a + (v[s] || 0), 0));
const line = (label, v) => `| ${label} | ${v.join(' | ')} | ${v.reduce((a, b) => a + b, 0)} |`;
const md = ['# Coverage of the feature catalog (Rust engine)', '',
  'Generated by `node scripts/coverage.mjs`; do not edit. A row is **implemented** when an engine',
  'operation or a repository check claims it and its tests passed. The claim that it satisfies a row',
  'is the author\'s reading of the row\'s acceptance text, not an independent review.', '',
  `Tests in this run: ${total - failed} passed, ${failed} failed. Operations: ${ops.length}.`, '',
  `| Priority | ${statuses.join(' | ')} | total |`, `|---|${'---|'.repeat(statuses.length + 1)}`,
  ...Object.keys(count).sort().map(p => line(p, sum(p))), line('**All**', sum()), ''].join('\n');
fs.writeFileSync(path.join(root, 'docs/COVERAGE_SUMMARY.md'), md);
console.log(md);
process.exit(failed ? 1 : 0);
