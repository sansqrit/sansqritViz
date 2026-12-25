/** Chemistry: molecular energies from first principles (STO-3G) and model Hamiltonians. */
import { h, btn, field, select, table, tabs, mount, alertBox, spinner, tag, fmtNum, fmtMs } from '../ui.js';
import { lineChart } from '../charts.js';
import { card, grid, num, page } from '../pickers.js';

export default {
  async mount(el, ctx) {
    const chem = await ctx.core('chemistry');
    const body = h('div'), out = h('div');
    let tab = 'molecule', disposed = false;
    const f = (x) => (x === null || x === undefined ? '—' : x.toFixed(6));
    const rows = (cols, data) => table(cols.map(([key, label, render]) => ({ key, label, render })), data);
    const run = async (label, fn, args, render) => {
      mount(out, h('div', { class: 'row gap4' }, spinner(), label));
      const started = Date.now();
      try {
        const r = await ctx.compute('chemistry', fn, args);
        if (disposed) return;
        mount(out, render(r));
        ctx.recordRun({ name: label, kind: 'chemistry', source: 'chemistry', backend: 'electronic structure (JavaScript)', status: 'succeeded', startedAt: started, durationMs: Date.now() - started, result: fn === 'solveMolecule' ? { hartreeFock: r.hartreeFock, fci: r.fci, uccsd: r.uccsd } : { rows: Array.isArray(r) ? r.length : r.groundEnergy } });
      } catch (e) { mount(out, alertBox('err', e.message)); }
    };
    const geometry = () => {
      const pick = select([...Object.keys(chem.MOLECULES).map(k => [k, k]), ['custom', 'Custom']], 'H2', (k) => { if (k !== 'custom') text.value = chem.MOLECULES[k]; });
      const text = h('textarea', { class: 'input pk-text', oninput: () => { pick.value = 'custom'; } }, chem.MOLECULES.H2);
      const file = h('input', { type: 'file', accept: '.xyz,.txt', onchange: async () => { if (file.files[0]) { text.value = await file.files[0].text(); pick.value = 'custom'; } } });
      const charge = num(0);
      return { nodes: [grid(field('Molecule', pick), field('Total charge (custom geometry)', charge), field('Load an XYZ file', file)), field('Geometry: element x y z in ångström', text)], input: () => (pick.value === 'custom' ? [text.value, +charge.value] : [pick.value, undefined]) };
    };

    const panels = {
      molecule() {
        const g = geometry(), frozen = num(0), active = num('', { placeholder: 'all' });
        const mapping = select(['jordan-wigner', 'parity', 'bravyi-kitaev'].map(x => [x, x]), 'jordan-wigner');
        const adapt = h('input', { type: 'checkbox' }), excited = h('input', { type: 'checkbox' });
        return [g.nodes, grid(field('Frozen core orbitals', frozen), field('Active orbitals', active), field('Qubit mapping', mapping), h('label', { class: 'row gap4' }, adapt, 'ADAPT-VQE'), h('label', { class: 'row gap4' }, excited, 'Excited state (VQD)')),
          h('div', { class: 'row gap4' }, btn('Solve', { icon: 'play', kind: 'primary', onClick: () => {
            const [input, charge] = g.input();
            run('Solving molecule…', 'solveMolecule', [input, { charge, frozen: +frozen.value || 0, ...(active.value ? { active: +active.value } : {}), mapping: mapping.value, adapt: adapt.checked, excited: excited.checked }], r => [
              h('div', { class: 'row gap4', style: 'flex-wrap:wrap' }, tag(`${r.electrons} electrons`), tag(`${r.qubits} qubits`, 'blue'), tag(`${r.determinants} determinants`), r.scfConverged ? tag('SCF converged', 'green') : tag('SCF did NOT converge', 'orange'), h('span', { class: 'small muted' }, fmtMs(r.elapsedMs))),
              rows([['name', 'Method'], ['energy', 'Energy (Hartree)', x => f(x.energy)], ['error', 'Above full CI', x => f(x.energy - r.fci)]], [
                { name: 'Hartree–Fock', energy: r.hartreeFock }, r.uccsd !== undefined && { name: `UCCSD (${r.uccsdParameters} parameters, simulated)`, energy: r.uccsd }, r.adapt && { name: `ADAPT-VQE (${r.adapt.operators} of ${r.adapt.pool} operators)`, energy: r.adapt.energy }, { name: 'Full CI (exact in this basis and active space)', energy: r.fci }].filter(Boolean)),
              h('div', { class: 'small' }, `Nuclear repulsion ${f(r.nuclearRepulsion)}; Hartree–Fock dipole ${fmtNum(r.dipoleDebye, 3)} D`),
              r.excited ? h('div', { class: 'small' }, `Excited state (VQD): ${f(r.excited.energy)} Hartree`) : null,
              r.hamiltonian ? [h('h3', `Qubit Hamiltonian, ${r.hamiltonian.mapping}: ${r.hamiltonian.terms} terms in ${r.hamiltonian.measurementGroups} measurement groups`), rows([['pauli', 'Pauli string'], ['coefficient', 'Coefficient', x => f(x.coefficient)]], r.hamiltonian.largest)] : null]);
          } }), btn('Stop', { icon: 'stop', onClick: () => ctx.cancelCompute() }))];
      },
      scan() {
        const g = geometry(), factors = h('input', { class: 'input', value: '0.7, 0.85, 1, 1.15, 1.35, 1.6, 2, 2.5' });
        return [g.nodes, field('Scale factors of the geometry (distances from the first atom)', factors), btn('Scan', { icon: 'play', kind: 'primary', onClick: () => {
          const [input, charge] = g.input();
          run('Scanning geometry…', 'energyScan', [input, factors.value.split(',').map(Number).filter(x => x > 0), { charge }], r => [
            lineChart([['hartreeFock', 'Hartree–Fock'], ['fci', 'Full CI']].map(([k, name]) => ({ name, points: r.map(p => ({ x: p.distance, y: p[k] })) }))),
            rows([['distance', 'First bond (Å)', x => fmtNum(x.distance, 3)], ['hartreeFock', 'Hartree–Fock', x => f(x.hartreeFock)], ['uccsd', 'UCCSD', x => f(x.uccsd)], ['fci', 'Full CI', x => f(x.fci)]], r)]);
        } })];
      },
      model() {
        const model = select([['ising', 'Transverse-field Ising'], ['heisenberg', 'Heisenberg'], ['hubbard', 'Fermi–Hubbard']], 'ising');
        const sites = num(6), J = num(1), field_ = num(1), U = num(4), t = num(1), periodic = h('input', { type: 'checkbox' });
        return [grid(field('Model', model), field('Sites', sites), field('J (spin models)', J), field('h (spin models)', field_), field('U (Hubbard)', U), field('t (Hubbard)', t), h('label', { class: 'row gap4' }, periodic, 'Periodic')),
          btn('Solve', { icon: 'play', kind: 'primary', onClick: () => run('Diagonalising…', 'modelHamiltonian', [{ model: model.value, sites: +sites.value, J: +J.value, h: +field_.value, U: +U.value, t: +t.value, periodic: periodic.checked }], r => [
            h('div', { class: 'row gap4' }, tag(`ground energy ${f(r.groundEnergy)}`, 'blue'), tag(`${r.qubits} qubits`), tag(`${r.terms} Pauli terms`), tag(`${r.measurementGroups} measurement groups`)),
            r.model === 'hubbard' ? h('div', { class: 'small muted' }, 'The minimum is taken over all particle numbers (no chemical potential).') : null]) })];
      },
    };
    const render = () => { mount(out); mount(body, panels[tab]()); };
    el.append(...page('Chemistry',
      alertBox('', 'Teaching-scale electronic structure: minimal STO-3G basis, elements H to Ne, fixed geometry. Variational methods run on a simulator. Not for research or drug-discovery claims.'),
      tabs([['molecule', 'Molecule'], ['scan', 'Energy curve'], ['model', 'Model Hamiltonians']], tab, (id) => { tab = id; render(); }),
      card('Input', body), card('Result', out)));
    render();
    return () => { disposed = true; };
  },
};
