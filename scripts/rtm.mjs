/**
 * The traceability matrix: every requirement, what verifies it, and how to re-run that yourself.
 *
 * A release note that says "all P0 items are complete" is worth nothing on its own. This builds the
 * table that makes the claim checkable: one row per catalog row, carrying the operation or check
 * that claims it, the command that re-runs that check, and the state of the claim. Where a field
 * cannot be filled here — a commit, a CI run, a reviewer — it says so in those words rather than
 * being left blank for a reader to fill in optimistically.
 *
 *   node scripts/rtm.mjs            writes docs/RTM.md and docs/RTM.json
 *   node scripts/rtm.mjs --check    writes nothing; fails if a claim has no verification behind it
 *
 * It reads docs/COVERAGE.csv, which scripts/coverage.mjs writes from the tests that actually ran.
 * It never decides for itself that something passed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOT_RECORDED = 'not recorded here';

/** A small CSV reader for the file we wrote ourselves: quoted fields, doubled quotes inside. */
export function readCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (c === '\r') continue;
    field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  const header = rows.shift().map((h, i) => (i === 0 ? h.replace(/^\uFEFF/, '') : h));   // a sheet saved on Windows starts with a byte-order mark
  return rows.filter((r) => r.length === header.length).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

/**
 * What re-runs the verification named in the coverage sheet. `kind` says which column it came
 * from: an engine operation is proved by its Rust tests, a repository check by its own name.
 */
export function commandFor(claim, kind = 'test') {
  if (!claim) return null;
  if (claim.startsWith('check:')) return `SQV_ONLY=${claim.slice(6)} node tests/catalog_checks.mjs`;
  if (claim.startsWith('op:')) return `cargo test --release --offline ${claim.slice(3)}__   # in rust/`;
  if (claim.startsWith('test:')) return `node tests/${claim.slice(5)}`;
  if (claim.endsWith('.js') || claim.endsWith('.mjs')) return `node tests/${claim}`;
  if (kind === 'operation') return `cargo test --release --offline ${claim.split('__')[0]}__   # in rust/`;
  return `node scripts/coverage.mjs   # rebuilds every claim, including ${claim}`;
}

/** The git facts, where there are any. This copy may not be in a repository, and says so. */
export function provenance(root = ROOT) {
  const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const commit = git(['rev-parse', 'HEAD']);
    return { commit, branch: git(['rev-parse', '--abbrev-ref', 'HEAD']), dirty: git(['status', '--porcelain']).length > 0, ci: process.env.GITHUB_RUN_ID || process.env.CI_JOB_ID || NOT_RECORDED };
  } catch {
    return { commit: `${NOT_RECORDED}: this copy is not in a version control repository`, branch: NOT_RECORDED, dirty: null, ci: `${NOT_RECORDED}: nothing has run in CI for this copy` };
  }
}

const VERIFIED = new Set(['implemented', 'partial']);

/** Build the matrix. Returns the rows and the problems a release should block on. */
export function buildRtm({ root = ROOT } = {}) {
  const sheetPath = path.join(root, 'docs/COVERAGE.csv');
  if (!fs.existsSync(sheetPath)) throw new Error('docs/COVERAGE.csv is not there. Run node scripts/coverage.mjs first: this script never decides for itself that something passed.');
  const sheet = readCsv(fs.readFileSync(sheetPath, 'utf8'));
  const where = provenance(root);
  const rows = sheet.map((r) => {
    const ops = (r.operations || '').split(/[;, ]+/).filter(Boolean);
    const tests = (r.tests || '').split(/[;, ]+/).filter(Boolean);
    const claims = [...new Set([...ops, ...tests])];
    const kindOf = (claim) => (ops.includes(claim) && !claim.startsWith('check:') ? 'operation' : 'test');
    return {
      id: r.id,
      priority: r.priority || '—',
      workstream: r.workstream || '',
      requirement: r.feature,
      acceptance: r.acceptance || '',
      state: r.status,
      verifiedBy: claims,
      reRunWith: claims.map((c) => commandFor(c, kindOf(c))),
      reason: r.reason || '',
      commit: where.commit,
      ciRun: where.ci,
      reviewer: `${NOT_RECORDED}: no review has been recorded for this row`,
    };
  });
  const problems = [];
  for (const row of rows) {
    if (VERIFIED.has(row.state) && row.verifiedBy.length === 0) problems.push(`${row.id} is marked "${row.state}" with nothing named as verifying it`);
    if (!VERIFIED.has(row.state) && row.verifiedBy.length > 0 && row.state !== 'needs external') problems.push(`${row.id} is marked "${row.state}" but names ${row.verifiedBy.join(', ')} — one of the two is wrong`);
  }
  const counts = {};
  for (const row of rows) {
    counts[row.priority] = counts[row.priority] || {};
    counts[row.priority][row.state] = (counts[row.priority][row.state] || 0) + 1;
  }
  return { rows, problems, counts, provenance: where, generated: new Date().toISOString() };
}

const table = (rows) => [
  '| Row | Requirement | State | Verified by | Re-run with |',
  '|---|---|---|---|---|',
  ...rows.map((r) => `| ${r.id} | ${r.requirement.replace(/\|/g, '\\|')} | ${r.state} | ${r.verifiedBy.join(', ') || '—'} | ${(r.reRunWith[0] || '—').replace(/\|/g, '\\|')} |`),
].join('\n');

export function renderRtm(rtm) {
  const p0 = rtm.rows.filter((r) => r.priority === 'P0');
  const open = rtm.rows.filter((r) => r.state === 'not implemented' && r.priority !== '—');
  const external = rtm.rows.filter((r) => r.state === 'needs external');
  return `# Traceability matrix

Generated by \`node scripts/rtm.mjs\` from \`docs/COVERAGE.csv\`, which is itself written from the
tests that ran. Nothing here is a claim this script made: it only carries forward what passed.

- Commit: \`${rtm.provenance.commit}\`${rtm.provenance.dirty ? ' (with uncommitted changes)' : ''}
- CI run: ${rtm.provenance.ci}
- Reviewer: ${NOT_RECORDED} — no row below has been reviewed by a second person.

## Every P0 row, and what stands behind it

${table(p0)}

## Rows that are still open

${open.length ? table(open) : 'None at this priority.'}

## Rows that need something this computer does not have

${external.length ? table(external) : 'None.'}

## How to read a claim

A row is \`implemented\` while the named operation's Rust test or the named repository check passes,
and nothing else. "Verified by" names it; "re-run with" is the command. A row whose acceptance text
asks for a user study, a comparison against another vendor's library, or hardware calibration can
only ever be \`partial\` here, because this copy cannot produce that evidence.

${rtm.problems.length ? `## Problems found\n\n${rtm.problems.map((p) => `- ${p}`).join('\n')}\n` : '## Problems found\n\nNone: every row marked implemented or partial names what verifies it.\n'}`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const rtm = buildRtm();
  if (process.argv.includes('--check')) {
    if (rtm.problems.length) { process.stderr.write(rtm.problems.join('\n') + '\n'); process.exit(1); }
    process.stdout.write(`every claim in docs/COVERAGE.csv names what verifies it (${rtm.rows.length} rows)\n`);
  } else {
    fs.writeFileSync(path.join(ROOT, 'docs/RTM.md'), renderRtm(rtm));
    fs.writeFileSync(path.join(ROOT, 'docs/RTM.json'), JSON.stringify(rtm, null, 2) + '\n');
    const p0 = rtm.rows.filter((r) => r.priority === 'P0');
    process.stdout.write(`wrote docs/RTM.md and docs/RTM.json: ${rtm.rows.length} rows, ${p0.length} of them P0, ${rtm.problems.length} problem(s)\n`);
  }
}
