import { suite, test, ok, close, throws, done } from '../harness.js';
import * as M from '../../src/core/qml.js';

suite('quantum machine learning');
test('quantum kernel is symmetric with unit diagonal', () => {
  const K = M.quantumKernel([[0.1, 0.7], [2, 1], [1, 3]], [[0.1, 0.7], [2, 1], [1, 3]]);
  for (let i = 0; i < 3; i++) { close(K[i][i], 1, 1e-9); for (let j = 0; j < 3; j++) close(K[i][j], K[j][i], 1e-9); }
});
test('SVM separates blobs with both kernels', () => {
  const r = M.trainKernel(M.makeDataset('blobs', 60, 2), { map: 'angle' });
  ok(r.testAccuracy >= 0.8, `quantum ${r.testAccuracy}`); ok(r.baselines[0].testAccuracy >= 0.8, `rbf ${r.baselines[0].testAccuracy}`);
});
test('variational classifier reduces its loss and learns moons', () => {
  const r = M.trainClassifier(M.makeDataset('moons', 40, 3), { epochs: 25 });
  ok(r.history.at(-1).loss < r.history[0].loss * 0.8, 'loss did not fall');
  ok(r.trainAccuracy >= 0.8, `train ${r.trainAccuracy}`);
});
test('bad data is refused', () => throws(() => M.trainKernel({ X: [[1]], y: [1] }), /at least 8/));
done();
