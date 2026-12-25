import { suite, test, ok, done } from '../harness.js';
import * as sv from '../../src/core/statevector.js';
import { fromQasm } from '../../src/core/qasm.js';
import { LESSONS, checkLesson } from '../../public/app/lessons.js';

suite('tutorial lessons');
for (const L of LESSONS) test(`${L.id}: solution passes and starter does not`, () => {
  const run = (src) => { const c = fromQasm(src); return checkLesson(L, c.toJSON ? c.toJSON() : c, { sv }); };
  ok(run(L.solution).ok, 'solution rejected');
  ok(!run(L.starter).ok, 'starter already passes');
});
done();
