/**
 * A bundle: one folder you can hand to somebody else so they can run exactly what you ran and
 * see whether they get the same answer.
 *
 * What goes in: the input file as it was, the result it produced here (with the seed), a small
 * script that runs it again and compares, a README written for the person receiving it, and a
 * manifest of SHA-256 hashes so a changed file is noticed.
 *
 * What is honest about it:
 *  - A circuit bundle needs only Node and the engine binary; the script says so and checks.
 *  - A flow or process bundle needs this project as well, because the blocks live here. The README
 *    says that plainly instead of pretending the folder stands alone.
 *  - "Same answer" means the recorded result, not a claim about hardware: a run with the same seed
 *    on the same engine build should match exactly, and the script says which part differs if not.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** What kind of thing is this file? Decided by its contents, not its name. */
export function kindOf(doc, name = '') {
  if (doc && Array.isArray(doc.ops) && typeof doc.qubits === 'number') return 'circuit';
  if (doc && doc.process && Array.isArray(doc.process.nodes)) return 'process';
  if (doc && Array.isArray(doc.nodes) && (Array.isArray(doc.links) || Array.isArray(doc.edges))) return 'flow';
  if (doc && Array.isArray(doc.blocks)) return 'flow';
  if (doc && Array.isArray(doc.cells)) return 'notebook';
  if (/\.qasm$/i.test(name)) return 'qasm';
  return 'unknown';
}

const RUNNER = `#!/usr/bin/env node
/**
 * run.mjs — runs the input in this folder again and compares with expected.json.
 *   node run.mjs                 run and compare
 *   node run.mjs --show          print the result instead of comparing
 * Needs: Node 20 or newer, and the engine binary. Point SQV_ENGINE at it, or put it in ./engine/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const info = JSON.parse(fs.readFileSync(path.join(here, 'bundle.json'), 'utf8'));
const input = JSON.parse(fs.readFileSync(path.join(here, info.input), 'utf8'));

function engine() {
  const guesses = [process.env.SQV_ENGINE, path.join(here, 'engine', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine')].filter(Boolean);
  for (const g of guesses) if (fs.existsSync(g)) return g;
  console.error('No engine binary. Set SQV_ENGINE to the sqv-engine built from this project, or copy it into ./engine/.');
  console.error('Looked in:\\n  ' + guesses.join('\\n  '));
  process.exit(2);
}

if (info.needs_project) {
  console.error(\`This bundle holds a \${info.kind}, which runs on the blocks that live in the Sansqrit Visual project.\`);
  console.error('Open the project and run:  ' + info.command);
  process.exit(2);
}

const out = JSON.parse(execFileSync(engine(), ['run', info.operation], { input: JSON.stringify(info.arguments), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }));
if (process.argv.includes('--show')) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }

const expected = JSON.parse(fs.readFileSync(path.join(here, 'expected.json'), 'utf8'));
// how long a run took is not part of the answer, so it is left out of the comparison
const TIMING = ['ms', 'milliseconds', 'seconds', 'elapsed', 'duration_ms', 'started', 'finished', 'recorded'];
const steady = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !TIMING.includes(k)).sort(([x], [y]) => x < y ? -1 : 1));
const a = JSON.stringify(steady(out));
const b = JSON.stringify(steady(expected.result));
if (a === b) { console.log('Same result as recorded, field for field.'); process.exit(0); }
const differs = [...new Set([...Object.keys(steady(out)), ...Object.keys(steady(expected.result))])]
  .filter((k) => JSON.stringify(out[k]) !== JSON.stringify(expected.result[k]));
console.log('The result differs from the one recorded on ' + expected.recorded + '.');
console.log('Fields that differ: ' + (differs.join(', ') || '(the shape itself changed)'));
console.log('Recorded with engine build ' + expected.engine + '. A different build can order sampling differently.');
process.exit(1);
`;

/**
 * Build the bundle. `run` is called to produce the recorded result; the caller passes the engine.
 * Returns the manifest it wrote.
 */
export async function makeBundle({ file, doc, outDir, run, engineVersion = 'unknown', appVersion = 'unknown', shots = 1024, seed = 1 }) {
  const name = path.basename(file);
  const kind = kindOf(doc, name);
  const needsProject = kind === 'flow' || kind === 'process' || kind === 'notebook';
  const operation = kind === 'circuit' ? 'run_circuit' : kind === 'qasm' ? 'import_qasm' : '';
  const args = kind === 'circuit' ? { circuit: doc, shots, seed, method: 'statevector' } : {};
  const command = kind === 'flow' ? `node bin/sqv.js flow run ${name}` : kind === 'process' ? `node bin/sqv.js process run ${name}` : `node run.mjs`;

  fs.mkdirSync(outDir, { recursive: true });
  const write = (rel, text) => { fs.writeFileSync(path.join(outDir, rel), text); return rel; };

  const inputName = `input/${name}`;
  fs.mkdirSync(path.join(outDir, 'input'), { recursive: true });
  write(inputName, `${JSON.stringify(doc, null, 2)}\n`);

  let result = null;
  let note = '';
  if (!needsProject && operation) {
    try { result = await run(operation, args); } catch (e) { note = `The result could not be recorded here: ${e.message}`; }
  } else note = 'No result is recorded: this kind runs inside the project, where the blocks live.';

  write('expected.json', `${JSON.stringify({ recorded: new Date().toISOString(), engine: engineVersion, app: appVersion, operation, arguments: args, result, note: note || undefined }, null, 2)}\n`);
  write('bundle.json', `${JSON.stringify({ kind, input: inputName, operation, arguments: args, command, needs_project: needsProject, shots, seed }, null, 2)}\n`);
  write('run.mjs', RUNNER);
  write('README.md', readme({ name, kind, needsProject, command, engineVersion, appVersion, shots, seed, note }));

  const list = [];
  const walk = (rel) => {
    const abs = path.join(outDir, rel);
    if (fs.statSync(abs).isDirectory()) { for (const e of fs.readdirSync(abs)) walk(path.join(rel, e)); return; }
    if (rel === 'manifest.json') return;
    list.push({ path: rel.replace(/\\/g, '/'), bytes: fs.statSync(abs).size, sha256: sha(fs.readFileSync(abs)) });
  };
  for (const e of fs.readdirSync(outDir)) walk(e);
  list.sort((a, b) => a.path.localeCompare(b.path));
  const manifest = { made: new Date().toISOString(), kind, app: appVersion, engine: engineVersion, files: list, tree_sha256: sha(list.map((f) => `${f.sha256}  ${f.path}`).join('\n')) };
  write('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Check a bundle folder against its own manifest. */
export function checkBundle(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const problems = [];
  for (const f of manifest.files) {
    const abs = path.join(dir, f.path);
    if (!fs.existsSync(abs)) { problems.push(`${f.path} is listed but missing`); continue; }
    if (sha(fs.readFileSync(abs)) !== f.sha256) problems.push(`${f.path} has changed since the bundle was made`);
  }
  return { problems, files: manifest.files.length, kind: manifest.kind };
}

function readme({ name, kind, needsProject, command, engineVersion, appVersion, shots, seed, note }) {
  return `# ${name} — a bundle from Sansqrit Visual ${appVersion}

This folder holds one ${kind} and the answer it gave here, so you can run it yourself and see whether
you get the same thing.

## Run it

\`\`\`
${needsProject ? `# inside the Sansqrit Visual project\n${command}` : `# anywhere, with Node 20 or newer\nSQV_ENGINE=/path/to/sqv-engine node run.mjs`}
\`\`\`

${needsProject
    ? `A ${kind} runs on blocks that live in the project, so this folder does not stand alone: open the
project and run the command above. Everything else here — the input, the manifest — travels fine.`
    : `\`run.mjs\` runs the input through the engine and compares the result with \`expected.json\`, field
by field. It needs the engine binary built from this project (\`node scripts/build_engine.mjs\`);
point \`SQV_ENGINE\` at it or copy it into \`engine/\`.`}

## What is in here

| File | What it is |
|---|---|
| \`input/${name}\` | the ${kind}, exactly as it was |
| \`expected.json\` | the result recorded here, with the engine build that produced it |
| \`bundle.json\` | the operation and arguments used, including shots (${shots}) and seed (${seed}) |
| \`run.mjs\` | the runner and comparison (how long a run took is not compared) |
| \`manifest.json\` | SHA-256 of every file above |

## What "the same answer" means

The recorded result came from engine build \`${engineVersion}\` with seed ${seed}. The same seed on the
same build gives the same numbers. A different build may give a different sampling order; the runner
says which fields differ rather than only passing or failing. None of this is a statement about any
real machine: these are simulator results.
${note ? `\n> ${note}\n` : ''}`;
}
