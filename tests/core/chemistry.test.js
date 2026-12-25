import { suite, test, ok, eq, close, throws, done } from '../harness.js';
import * as C from '../../src/core/chemistry.js';

// Reference values are standard STO-3G literature results.
suite('STO-3G against literature');
test('H2 at 0.7414 Å: HF and FCI', () => {
  const r = C.solveMolecule('H2', { excited: true, adapt: true, mapping: 'jordan-wigner' });
  close(r.hartreeFock, -1.11668, 2e-4, 'HF'); close(r.fci, -1.13727, 2e-4, 'FCI'); close(r.uccsd, r.fci, 1e-6, 'UCCSD');
  close(r.adapt.energy, r.fci, 1e-6, 'ADAPT'); ok(r.excited.energy > r.fci + 0.1); eq(r.qubits, 4);
});
test('LiH and H2O Hartree–Fock and correlation', () => {
  const l = C.solveMolecule('LiH', { uccsd: false });
  close(l.hartreeFock, -7.862, 2e-3, 'LiH HF'); close(l.fci, -7.882, 2e-3, 'LiH FCI');
  const w = C.solveMolecule('H2O', { uccsd: false });
  close(w.hartreeFock, -74.963, 2e-3, 'H2O HF'); close(w.fci, -75.012, 3e-3, 'H2O FCI');
  ok(w.dipoleDebye > 1.5 && w.dipoleDebye < 2.0, `dipole ${w.dipoleDebye}`);
});
test('UCCSD on an active space of LiH is within chemical accuracy', () => {
  const r = C.solveMolecule('LiH', { frozen: 1, active: 3 });
  close(r.uccsd, r.fci, 1.6e-3); ok(r.fci >= C.solveMolecule('LiH', { uccsd: false }).fci - 1e-9);
});
test('HeH+ converges and is bound below HF', () => { const r = C.solveMolecule('HeH+'); close(r.hartreeFock, -2.8418, 5e-3); ok(r.fci <= r.hartreeFock); });

suite('mappings and models');
test('Jordan–Wigner, parity and Bravyi–Kitaev give the FCI energy', () => {
  const atoms = C.parseXYZ(C.MOLECULES.H2), ints = C.integrals(atoms), hf = C.hartreeFock(ints, 2), sp = C.activeSpace(ints, hf, 2);
  const e = ['jordan-wigner', 'parity', 'bravyi-kitaev'].map(m => C.pauliGroundState(C.qubitHamiltonian(sp, m)));
  for (const x of e) close(x, -1.13727, 2e-4);
});
test('ladder operators anticommute', () => {
  for (const kind of ['parity', 'bravyi-kitaev']) {
    const a = C.ladder(kind, 4);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
      const s = a(i, false).mul(a(j, true)).add(a(j, true).mul(a(i, false)));
      if (i === j) { eq(s.terms.size, 1, kind); close(s.terms.get('IIII')[0], 1, 1e-12); } else eq(s.terms.size, 0, `${kind} ${i},${j}`);
    }
  }
});
test('2-site Ising and Hubbard have their analytic ground energies', () => {
  close(C.modelHamiltonian({ model: 'ising', sites: 2, J: 1, h: 1 }).groundEnergy, -Math.sqrt(5), 1e-8);
  // Over all particle numbers the minimum for U = 4 is a single electron at −t (half filling gives −0.828).
  close(C.modelHamiltonian({ model: 'hubbard', sites: 2, t: 1, U: 4 }).groundEnergy, -1, 1e-8);
  // For small U the two-electron singlet (U − √(U² + 16t²))/2 is the minimum.
  close(C.modelHamiltonian({ model: 'hubbard', sites: 2, t: 1, U: 0.5 }).groundEnergy, (0.5 - Math.sqrt(0.25 + 16)) / 2, 1e-8);
});
test('energy curve has its minimum near equilibrium', () => {
  const s = C.energyScan('H2', [0.7, 1, 1.6]);
  ok(s[1].fci < s[0].fci && s[1].fci < s[2].fci);
});
test('bad input is refused', () => throws(() => C.parseXYZ('Fe 0 0 0'), /not available/));
done();
