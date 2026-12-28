/**
 * tests/quantum_examples_500.js — Exhaustive verification of all 1,000 20+-block
 * real-time quantum use cases (ZERO BPMN blocks) across 40 domain groups
 * (500 Core Industry & Science + 150 Biology + 150 Astronomy + 200 2026 Frontiers):
 *   1. Count, uniqueness, group segregation (40 × 25 = 1,000) & explicit block answers
 *   2. Every single flow has >= 20 blocks and 0 bpmn_* blocks
 *   3. Every single flow passes check(flow, catalog) with 0 errors
 *   4. Executes full 21–25 block flows covering all 40 groups & every unique algo/arch variant
 *   5. Compiles and runs generated standalone zero-crate Rust binaries against sqv-engine
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { catalog, withFlows } from '../src/flow/catalog.js';
import { createServices } from '../src/flow/services.js';
import { check, run } from '../src/flow/engine.js';
import { getQuantumExamples, QUANTUM_GROUP_META } from '../src/flow/quantum_examples_500.js';
import { stopEngine } from '../src/server/engine.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const all = getQuantumExamples();

assert.equal(all.length, 1000, `Expected 1000 quantum examples, got ${all.length}`);
assert.equal(QUANTUM_GROUP_META.length, 40, `Expected 40 quantum groups, got ${QUANTUM_GROUP_META.length}`);
assert.equal(new Set(all.map((e) => e.id)).size, 1000, 'Duplicate quantum example IDs');
assert.equal(new Set(all.map((e) => e.title)).size, 1000, 'Duplicate quantum example titles');

for (const g of QUANTUM_GROUP_META) {
  assert.equal(g.count, 25, `Group ${g.group} has ${g.count} items instead of 25`);
}

const blocks = await catalog();
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-q1000-'));
const services = withFlows(createServices({ workspace: ws, samples: path.join(ROOT, 'public', 'sample-data') }), blocks);

// 1. Validate ALL 1,000 flows (0 errors, >= 20 blocks, 0 BPMN blocks, explicit block answers)
let invalid = 0;
let minBlocks = Infinity;
let maxBlocks = 0;
for (const ex of all) {
  assert.ok(ex.flow.nodes.length >= 20, `${ex.id} has only ${ex.flow.nodes.length} blocks (need >= 20)`);
  assert.ok(ex.statement && ex.statement.length > 20, `${ex.id} missing problem statement`);
  assert.ok(ex.answer && ex.answer.length > 20, `${ex.id} missing block-based answer`);
  minBlocks = Math.min(minBlocks, ex.flow.nodes.length);
  maxBlocks = Math.max(maxBlocks, ex.flow.nodes.length);
  const bpmnNodes = ex.flow.nodes.filter((n) => n.type.startsWith('bpmn_'));
  assert.equal(bpmnNodes.length, 0, `${ex.id} contains BPMN block(s): ${bpmnNodes.map((n) => n.type).join(',')}`);
  const probs = check(ex.flow, blocks);
  if (probs.length) {
    invalid++;
    if (invalid <= 15) console.log(`INVALID ${ex.id} (${ex.group}): ${probs.map((x) => `${x.level}: ${x.text}`).join('; ')}`);
  }
}
assert.equal(invalid, 0, `${invalid} of 1000 quantum flows failed validation`);
console.log(`ok   validated all 1000 quantum flows (${minBlocks}–${maxBlocks} blocks each, 0 BPMN blocks, 0 errors)`);

// 2. Pick a comprehensive execution matrix: first of every group + every unique algo/arch combo
const toRun = [];
const seenKey = new Set();
for (const g of QUANTUM_GROUP_META) {
  const first = all.find((e) => e.groupSlug === g.slug);
  toRun.push(first);
  seenKey.add(`${first.arch}:${first.algo}`);
}
for (const ex of all) {
  const key = `${ex.arch}:${ex.algo}`;
  if (!seenKey.has(key)) {
    seenKey.add(key);
    toRun.push(ex);
  }
}

let failedRuns = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqv-q500-rs-'));
const rustArchDone = new Set();
let rustOk = 0;

try {
  for (const ex of toRun) {
    const t0 = Date.now();
    const r = await run(ex.flow, { catalog: blocks, services, vars: ex.flow.vars || {} });
    const ms = Date.now() - t0;
    if (ms > 3000) console.log(`  slow ${ex.id} (${ex.arch}/${ex.algo}): ${ms} ms`);
    const bad = Object.entries(r.nodes).filter(([, v]) => v.status === 'failed');
    if (bad.length) {
      failedRuns++;
      console.log(`FAIL RUN ${ex.id} (${ex.group} / ${ex.algo}): ${bad.map(([k, v]) => `${k}(${ex.flow.nodes.find((n) => n.id === k)?.type}): ${v.error}`).join(' | ')}`);
      continue;
    }
    const tables = [...r.results.values()].flatMap((p) => Object.values(p)).filter((v) => v && v.columns);
    assert.ok(tables.length >= 3, `${ex.id} produced too few tables (${tables.length})`);

    // Compile & run standalone Rust executable for each of the 5 architectures
    if (!rustArchDone.has(ex.arch)) {
      const { rust } = ex.compileRust();
      const rs = path.join(tmp, `${ex.id}.rs`);
      const exe = path.join(tmp, process.platform === 'win32' ? `${ex.id}.exe` : ex.id);
      fs.writeFileSync(rs, rust);
      const comp = spawnSync('rustc', ['--edition', '2021', rs, '-o', exe], { encoding: 'utf8' });
      assert.equal(comp.status, 0, `${ex.id} rustc failed: ${comp.stderr}`);
      const engineBin = process.env.SQV_ENGINE || path.join(ROOT, 'rust', 'bin', process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine');
      const exec = spawnSync(exe, [], { encoding: 'utf8', env: { ...process.env, SQV_ENGINE: engineBin } });
      assert.equal(exec.status, 0, `${ex.id} rust binary failed: ${exec.stderr}`);
      const lastLine = exec.stdout.trim().split('\n').pop();
      const parsed = JSON.parse(lastLine);
      assert.equal(parsed.stages_ok, parsed.stages_total, `${ex.id} Rust stage failure: ${exec.stdout}`);
      rustArchDone.add(ex.arch);
      rustOk++;
    }
  }
  assert.equal(failedRuns, 0, `${failedRuns} representative quantum flows failed execution`);
  console.log(`ok   executed ${toRun.length} full 21–25 block flows covering all 40 groups & unique algo/arch variants (0 failures)`);
  console.log(`ok   compiled & ran ${rustOk}/5 standalone zero-crate Rust executables with 100% engine stage pass`);
} finally {
  stopEngine();
  try { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); } catch { /* Windows temp lock */ }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); } catch { /* Windows temp lock */ }
}
