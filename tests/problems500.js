/** Validate all 500 practical problem flows, run every domain archetype, and compile to Rust. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { catalog, withFlows } from '../src/flow/catalog.js';
import { createServices } from '../src/flow/services.js';
import { check, run } from '../src/flow/engine.js';
import { getProblemBank, PROBLEM_DOMAINS } from '../src/flow/problems500.js';
import { stopEngine } from '../src/server/engine.js';

const bank = getProblemBank();
assert.equal(bank.length, 500, `Expected 500 problems, got ${bank.length}`);
assert.equal(PROBLEM_DOMAINS.length, 20, `Expected 20 domains, got ${PROBLEM_DOMAINS.length}`);
assert.equal(new Set(bank.map((p) => p.id)).size, 500, 'Duplicate problem IDs');

const blocks = await catalog();
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-p500-'));
const services = withFlows(createServices({ workspace: ws }), blocks);

let invalid = 0;
for (const p of bank) {
  const probs = check(p.flow, blocks);
  if (probs.length) {
    invalid++;
    console.log(`INVALID ${p.id} (${p.domain}): ${probs.map((x) => x.text).join('; ')}`);
  }
}
assert.equal(invalid, 0, `${invalid} problem flows failed validation`);
console.log(`ok   validated all ${bank.length} visual flows across ${PROBLEM_DOMAINS.length} domains (0 errors)`);

// Run one problem from each of the 20 domains (plus engine/quantum/spin variants) end-to-end
const sampleIndices = [0, 4, 25, 29, 50, 54, 75, 100, 104, 125, 150, 154, 175, 200, 225, 253, 275, 303, 325, 350, 375, 400, 425, 450, 475];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-p500-rs-'));
let rustCompiled = 0;
try {
  for (const idx of sampleIndices) {
    const p = bank[idx];
    const r = await run(p.flow, { catalog: blocks, services, vars: p.flow.vars || {} });
    const bad = Object.entries(r.nodes).filter(([, v]) => v.status === 'failed');
    assert.deepEqual(bad, [], `${p.id} failed: ${JSON.stringify(bad)}`);
    const tables = [...r.results.values()].flatMap((ports) => Object.values(ports)).filter((v) => v && v.columns);
    assert.ok(tables.length > 0, `${p.id} produced no output table`);

    // Compile to Flowable-style Rust & run (first 5 distinct archetypes to keep test fast)
    if (rustCompiled < 6) {
      const { rust } = p.compileRust();
      const rs = path.join(tmp, `${p.id}.rs`);
      const exe = path.join(tmp, process.platform === 'win32' ? `${p.id}.exe` : p.id);
      fs.writeFileSync(rs, rust);
      const comp = spawnSync('rustc', ['--edition', '2021', rs, '-o', exe], { encoding: 'utf8' });
      assert.equal(comp.status, 0, `${p.id} rustc failed: ${comp.stderr}`);
      const engineBin = process.env.SQV_ENGINE || path.resolve('rust/bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
      const exec = spawnSync(exe, [], { encoding: 'utf8', env: { ...process.env, SQV_ENGINE: engineBin } });
      assert.equal(exec.status, 0, `${p.id} rust binary failed: ${exec.stderr}`);
      rustCompiled++;
    }
  }
  console.log(`ok   executed ${sampleIndices.length} representative flows across all 20 domains & compiled/ran ${rustCompiled} Rust binaries`);
} finally {
  stopEngine();
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
}
