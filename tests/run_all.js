/** Runs every test suite in its own process and prints one summary. `npm test` */
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { pool, run } from './pool.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SUITES = ['test.js', 'test_dsl_advanced.js', ...readdirSync(path.join(here, 'core')).filter(f => f.endsWith('.test.js')).sort().map(f => 'core/' + f), 'bridge.test.js',
  'flow_blocks.js', 'flow_legacy.js', 'flow_examples.js', 'flow_server.js', 'bpmn.js', 'ibm_cloud.js', 'quantum_step.js', 'agent.js', 'terminal.js', 'public_api.js', 'oauth_swagger_mcp.js', 'release.js', 'cli.js', 'safety.js', 'migrate.js', 'versions.js', 'codegen.js', 'contracts.js', 'sqlite_snapshot.js', 'jobs_store.js', 'mcp.js', 'streams.js', 'timeseries.js', 'contract_types.js', 'device_profile.js', 'shots.js', 'incremental.js', 'extract.js', 'worker_net.js', 'legacy_ir.js', 'smx.js', 'ml_registry.js', 'writeback.js', 'recovery.js', 'plugins.js', 'compile_stack.js', 'synthesis_recursive.js', 'ansatz_synthesis.js', 'sparse_rewrite.js', 'workflow_jit.js', 'gpu_plan.js', 'qpy.js', 'zx.js', 'mapping_exact.js', 'qml_advanced.js', 'applications.js', 'qir.js', 'openpulse.js', 'runtime_enterprise.js', 'pass_photonic_sheet.js', 'editor_diagnostics.js', 'phase1_workspace_repro.js', 'phase2_composer_dynamic.js', 'phase3_ipynb_math.js', 'phase4_calib_mt_sim.js', 'phase5_qec_qldpc_bposd.js', 'phase6_chem_pulse_qml.js', 'phase7_multicloud_webgl.js', 'phase8_synth_dmn_flow.js'];
const only = process.argv.slice(2);
let failed = 0;
const chosen = SUITES.filter(s => !only.length || only.some(o => s.includes(o)));
const results = await pool(chosen, (s) => run(process.execPath, [path.join(here, s)], { cwd: path.dirname(here) }));
for (const [i, s] of chosen.entries()) {
  const r = results[i];
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split(/\r?\n/);
  const last = out.filter(l => /passed|failed|DEGRADED|NOT VERIFIED/i.test(l)).slice(-3).join(' | ') || out.slice(-1)[0] || '';
  const ok = r.status === 0;
  if (!ok) {
    failed++;
    console.log(out.slice(-25).join('\n'));
    if (process.env.GITHUB_ACTIONS) {
      const detail = out.slice(-5).join(' | ').replace(/[\r\n]+/g, ' ');
      console.log(`::error title=Suite failed: ${s}::${detail}`);
    }
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${s.padEnd(26)} ${String(r.ms).padStart(6)} ms  ${last}`);
}
console.log(failed ? `\n${failed} suite(s) failed` : '\nAll suites passed');
process.exit(failed ? 1 : 0);
