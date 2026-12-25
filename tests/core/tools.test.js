import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { suite, test, ok, eq, done } from '../harness.js';
import { TOOLS, runTool } from '../../src/core/tools.js';

/** The harness is synchronous: finish the async work first, then report it. */
const atest = async (name, fn) => { let err; try { await fn(); } catch (e) { err = e; } test(name, () => { if (err) throw err; }); };

const CLI = fileURLToPath(new URL('../../bin/sqv.js', import.meta.url));
const BELL = 'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\nh q[0];\ncx q[0],q[1];\nmeasure q -> c;\n';
const mcp = (messages) => spawnSync(process.execPath, [CLI, 'mcp'], { input: messages.map(m => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 60000 }).stdout.trim().split('\n').map(JSON.parse);

suite('tools: registry, CLI and MCP');
await atest('every tool runs on a small input', async () => {
  const args = {
    run_circuit: { circuit: BELL, shots: 100 }, export_circuit: { circuit: BELL, format: 'qiskit' }, transpile_circuit: { circuit: BELL },
    list_algorithms: {}, build_algorithm: { id: 'bell' }, solve_optimization: { kind: 'maxcut', input: { edges: [[0, 1], [1, 2]] } },
    solve_molecule: { molecule: 'H2' }, cut_simulate: { circuit: BELL }, pauli_expectation: { circuit: BELL, observable: { ZZ: 1 } },
  };
  eq(Object.keys(args).length, Object.keys(TOOLS).length, 'a case per tool');
  for (const [name, a] of Object.entries(args)) ok(await runTool(name, a) !== undefined, name);
});
await atest('unknown tools and missing arguments are rejected', async () => {
  for (const [n, a] of [['constructor', {}], ['run_circuit', {}]]) { let threw = false; try { await runTool(n, a); } catch { threw = true; } ok(threw, n); }
});
test('MCP handshake, listing and a call', () => {
  const [init, list, call, bad] = mcp([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pauli_expectation', arguments: { circuit: BELL, observable: { ZZ: 1 } } } },
    { jsonrpc: '2.0', id: 4, method: 'nope' }]);
  eq(init.result.serverInfo.name, 'sansqrit-visual');
  eq(list.result.tools.length, Object.keys(TOOLS).length + 2); // plus engine_list and engine_run
  eq(JSON.parse(call.result.content[0].text).value, 1);
  eq(bad.error.code, -32601);
});
done();
