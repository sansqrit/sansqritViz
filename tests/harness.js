/** Minimal zero-dependency test harness shared by tests/core/*.test.js. */
let passed = 0, failed = 0;
const failures = [];
let current = '';

export function suite(name) { current = name; console.log(`\n── ${name}`); }

export function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    failures.push(`${current} › ${name}: ${e.message}`);
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

export function ok(cond, msg = 'expected truthy') { if (!cond) throw new Error(msg); }
export function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'not equal'}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); }
export function deepEq(a, b, msg) { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg || 'not deep-equal'}: got ${x}, expected ${y}`); }
export function close(a, b, tol = 1e-9, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg || 'not close'}: got ${a}, expected ${b} (±${tol})`); }
export function throws(fn, pattern, msg) {
  try { fn(); } catch (e) { if (pattern && !pattern.test(e.message)) throw new Error(`${msg || 'wrong error'}: "${e.message}" does not match ${pattern}`); return; }
  throw new Error(msg || 'expected an exception');
}

export function done() {
  console.log(`\n${'═'.repeat(48)}\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(failures.map(f => '  - ' + f).join('\n')); process.exitCode = 1; }
  return { passed, failed };
}
