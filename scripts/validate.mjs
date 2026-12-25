// Everything that must hold before a push: `node scripts/validate.mjs`. Exit 0 only if all pass.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', 'node_modules', 'target', '__pycache__']);
const SECRET = /sk-ant-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|-----BEGIN [A-Z ]*PRIVATE KEY-----\r?\n[A-Za-z0-9+/]{40}/;
let failed = 0;
const report = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); if (!ok) failed++; };

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name) && !['rust/bin', 'data', 'workspace', 'jobs'].some((d) => p === path.join(root, d))) walk(p); } else files.push(p);
  }
})(root);
const text = files.filter((f) => /\.(js|mjs|rs|py|json|md|html|css|toml|sh|ps1|bat|txt|yml)$/.test(f) && fs.statSync(f).size < 2_000_000);
const rel = (f) => path.relative(root, f);
const marked = text.filter((f) => /^(<{7} |>{7} )/m.test(fs.readFileSync(f, 'utf8')));
report('no merge-conflict markers', !marked.length, marked.map(rel).join(', '));
const leaky = text.filter((f) => SECRET.test(fs.readFileSync(f, 'utf8')));
report('no key-shaped strings', !leaky.length, leaky.map(rel).join(', '));
const toml = fs.readFileSync(path.join(root, 'rust', 'Cargo.toml'), 'utf8');
const deps = (toml.split(/^\[dependencies\]\s*$/m)[1] || '').split(/^\[/m)[0];
report('no Rust crates', deps.split('\n').every((l) => !l.trim() || l.trim().startsWith('#')));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
report('no npm dependencies', !pkg.dependencies && !pkg.devDependencies);

const engine = process.env.SQV_ENGINE || path.join(root, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
report('engine is built', fs.existsSync(engine), fs.existsSync(engine) ? '' : 'run node scripts/build_engine.mjs');
if (!failed) {
  for (const [name, script] of [['supply-chain record refreshed', 'scripts/supply_chain.mjs'], ['release gate (all suites)', 'tests/release_gate.js']]) {
    const r = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    report(name, r.status === 0, r.status === 0 ? '' : `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /FAIL|Error/.test(l)).slice(0, 8).join(' | '));
  }
}
console.log(failed ? `VALIDATION FAILED (${failed})` : 'VALIDATION PASSED');
process.exit(failed ? 1 : 0);
