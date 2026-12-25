// The work plan for the next model: reports/Sansqrit_Gemini_Plan.xlsx and docs/handoff/NEXT_STEPS.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workbook } from './xlsx_write.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { rows } = JSON.parse(fs.readFileSync(path.join(root, 'docs/RTM.json'), 'utf8'));
const open = 'To do';

// [title, files, how, done when]
const steps = [
  ['Set up and prove the starting point', 'GEMINI.md', 'Clone, set core.hooksPath, build the engine, run node scripts/validate.mjs. Note any failure before changing anything.', 'VALIDATION PASSED, or the failures are written down and reported to the owner'],
  ['DATA-052: resume a failed workflow', 'rust/src/platform.rs (fn workflow)', 'Keep finished step results (return them with the failure, or store them by hash). Accept resume input; skip a step only when its function and filled arguments are unchanged. Never rerun a completed step that has side effects.', 'Test: fail at step 3, resume, steps 1-2 are not run again and the result equals a clean run'],
  ['AR-211: report what measurement deferral costs', 'rust/src/compile.rs (fn op_defer)', 'Return gate count and depth before and after, ancillas or qubits changed, and compile time.', 'Test checks the numbers on a known circuit'],
  ['REV-019: repair feasibility before and after', 'rust/src/decompose.rs, rust/src/opt.rs', 'Check decompose_problem reports violations before and after repair; add it if not. Move the row id from rolling_horizon to it.', 'Test asserts infeasible before, feasible after, both reported'],
  ['CMP-094: Bell, GHZ, QFT and reset fixtures', 'rust/src/sim.rs, rust/src/stab.rs', 'One test running all four fixtures on every engine that applies; engines that cannot must refuse.', 'Test names all four and passes'],
  ['Audit P0 rows against acceptance text', 'docs/RTM.json, the cited tests', 'Use sheet "Audit". For each row read acceptance, then the test. Result: Holds, Partial or Wrong. For Partial/Wrong move the id to partial: or fix the test.', 'Every P0 row has a result and a one-line reason'],
  ['Fix the P0 rows that failed the audit', 'as found', 'Build what is missing, test against the acceptance text.', 'Each has a test of its acceptance text'],
  ['Audit and fix P1 rows', 'docs/RTM.json', 'Same as the two steps above, in batches of 20 rows, one branch per batch.', 'Every P1 row has a result'],
  ['Audit P2 then P3 rows', 'docs/RTM.json', 'Batches of 40. Start with groups where many rows share one check (qml_study has 26).', 'Every row has a result; counts corrected'],
  ['Add a browser test list for the pages', 'public/app/pages', 'There is no automated page test. Write the manual steps per page; try script tasks, Matrix Engine sizes above 8, Terminal.', 'docs/handoff/UI_CHECKS.md exists and was run once'],
  ['Finish the partial rows, P0 and P1 first', 'docs/COVERAGE.csv', 'One row or one operation per commit.', 'Row moves to implemented with a test of its acceptance text'],
  ['Build the not-implemented rows', 'docs/COVERAGE.csv', 'Ask the owner before anything that needs hardware, money or an account.', 'Implemented, or marked needs external with the reason'],
  ['First real Assistant run', 'src/agent', 'OWNER ACTION: they enter their own key in Settings. Fix what the real provider does differently.', 'One real flow built and checked'],
  ['First real IBM hardware run', 'src/server/quantum_step.js, docs/IBM_QUANTUM_STEP.md', 'OWNER ACTION: their key and their yes (it can cost money). Compare with the emulator.', 'One cleaned result reaches the next block'],
  ['Decide the licence', 'LICENSE, LICENSE-MIT, package.json, rust/Cargo.toml', 'OWNER DECISION: Apache-2.0 or MIT. Keep the MIT notice for code that arrived under it.', 'The files agree'],
];

const head = (list) => list.map((v) => ({ v, s: 'head' }));
const wrap = (list) => list.map((v) => ({ v: String(v ?? ''), s: 'wrap' }));
const table = (name, widths, titles, body) => ({ name, widths, freeze: 1, filter: 1, rows: [head(titles), ...body.map(wrap)] });
const order = { P0: 0, P1: 1, P2: 2, P3: 3 };
const byPriority = [...rows].sort((a, b) => (order[a.priority] ?? 4) - (order[b.priority] ?? 4) || a.id.localeCompare(b.id));
const rowLine = (r) => [r.id, r.priority, r.workstream, r.requirement, r.acceptance, r.state, (r.verifiedBy || []).join(', '), r.reason];
const rowTitles = ['ID', 'Priority', 'Workstream', 'Requirement', 'Acceptance', 'State', 'Checked by', 'Reason'];
const rowWidths = [12, 8, 22, 46, 56, 15, 44, 40];
const audited = { 'DATA-052': 'Wrong', 'AR-211': 'Partial', 'REV-019': 'Wrong', 'CMP-094': 'Partial', 'ME-053': 'Holds', 'DATA-050': 'Holds', 'QML-044': 'Holds', 'AR-180': 'Holds' };

const sheets = [
  table('Next steps', [6, 46, 34, 80, 52, 12], ['#', 'Step', 'Files', 'How', 'Done when', 'Status'], steps.map((s, i) => [i + 1, ...s, open])),
  table('Validate before push', [6, 70, 60], ['#', 'Check', 'Command or how'], [
    [1, 'Engine builds', 'node scripts/build_engine.mjs'], [2, 'All checks pass', 'node scripts/validate.mjs'],
    [3, 'Tests check the acceptance text', 'read both side by side'], [4, 'Changed pages work', 'browser, console clean'],
    [5, 'Only intended files staged', 'git status; git diff --cached --stat'], [6, 'Nothing private: the repository is public', 'read the diff'],
    [7, 'Report says what was not checked', 'in the pull request']]),
  table('Audit', [12, 8, 46, 56, 44, 14, 40], ['ID', 'Priority', 'Requirement', 'Acceptance', 'Checked by', 'Audit result', 'Note'],
    byPriority.filter((r) => r.state === 'implemented').map((r) => [r.id, r.priority, r.requirement, r.acceptance, (r.verifiedBy || []).join(', '), audited[r.id] || 'Not audited', ''])),
  table('Open rows', rowWidths, rowTitles, byPriority.filter((r) => r.state !== 'implemented').map(rowLine)),
  table('All rows', rowWidths, rowTitles, byPriority.map(rowLine)),
];
fs.mkdirSync(path.join(root, 'reports'), { recursive: true });
fs.writeFileSync(path.join(root, 'reports/Sansqrit_Gemini_Plan.xlsx'), workbook(sheets));
fs.mkdirSync(path.join(root, 'docs/handoff'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs/handoff/NEXT_STEPS.md'), `# Next steps (same as the Excel sheet)\n\nGenerated by \`node scripts/gemini_plan.mjs\`.\n\n${steps.map(([t, f, how, done], i) => `## ${i + 1}. ${t}\n- Files: ${f}\n- How: ${how}\n- Done when: ${done}\n`).join('\n')}`);
console.log(`plan: ${steps.length} steps, ${rows.length} rows`);
