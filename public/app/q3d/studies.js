/** Lab study specifications. Each template calls the existing, local Rust operation. */
import { callNative, sha256, validateCircuit } from './research_runs.js';

export const STUDY_KIND = 'quantum3d-study';
export const BELL = { name: 'Bell pair', qubits: 2, clbits: 2,
  ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] };

const number = (key, label, value, min, max, step = 1) => ({ key, label, value, min, max, step });
const select = (key, label, value, options) => ({ key, label, value, options });
const text = (key, label, value, maxLength = 80) => ({ key, label, value, maxLength });
const json = (key, label, value, maxLength = 12000) => ({ ...text(key, label, value, maxLength), multiline: true });
const shots = number('shots', 'Shots per setting', 512, 1, 8192);
const seed = number('seed', 'Seed', 7, 0, 4294967295);
const probability = number('p', 'Probability', 0.02, 0, 0.3, 0.001);
const code = select('code', 'Code', 'surface', [['surface', 'Rotated surface'], ['repetition', 'Repetition'], ['steane', 'Steane']]);
const distance = select('distance', 'Distance', 3, [[3, '3'], [5, '5'], [7, '7']]);
const rounds = number('rounds', 'Rounds', 2, 1, 8);
const separation = number('separation', 'H–H separation (Å)', 0.7414, 0.3, 4, 0.0001);
const atoms = separation => [['H', 0, 0, 0], ['H', 0, 0, separation]];
const channel = select('channel', 'Channel', 'depolarizing', [['depolarizing', 'Depolarizing'], ['amplitude_damping', 'Amplitude damping'],
  ['phase_damping', 'Phase damping'], ['bit_flip', 'Bit flip'], ['phase_flip', 'Phase flip'], ['bit_phase_flip', 'Bit-phase flip']]);
const cases = [
  ['circuit', 'Circuit and compiler', [
    ['analyze_circuit', 'Circuit structure', 'Depth, gate counts, dependency graph and observable light cone.', [],
      (_, circuit) => ({ circuit, observe: [0] }), true],
    ['compile_report', 'Compile and verify', 'Native compilation report with input and output circuits, applied passes and verification data.',
      [select('basis', 'Basis', 'ibm', [['ibm', 'IBM'], ['u', 'Universal U + CX']]), number('level', 'Optimization level', 2, 0, 3)],
      ({ basis, level }, circuit) => ({ action: 'make', basis, level, circuit }), true],
    ['plan_method', 'Method and resource preflight', 'Native planning for the selected circuit with an explicit memory budget.',
      [number('memory', 'Memory budget (MiB)', 128, 1, 1024)],
      ({ memory }, circuit) => ({ circuit, max_memory_bytes: memory * 1024 ** 2, execute: false }), true],
    ['sample', 'Dynamic circuit and feed-forward', 'Run measurement, reset and classical control with the native sampler. The default circuit has support on 00 and 11.',
      [json('source', 'OpenQASM 3', 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\nc[0] = measure q[0];\nif (c[0] == 1) { x q[1]; }\nc[1] = measure q[1];'), shots, seed],
      ({ source, shots, seed }) => ({ format: 'qasm3', source, shots, seed }), false,
      async (api, { format, source, shots, seed }) => {
        const parsed = await callNative(api, 'import_circuit', { format, source });
        if (!parsed.valid) throw new Error(parsed.diagnostic?.full ?? 'The circuit source was rejected.');
        const { circuit } = parsed;
        if (circuit.qubits > 6 || circuit.clbits > 32 || circuit.ops.length > 128) {
          throw new Error('Dynamic studies accept up to 6 qubits, 32 classical bits and 128 operations.');
        }
        const output = await callNative(api, 'sample', { circuit, shots, seed });
        return { ...output, circuit, warnings: parsed.warnings };
      }],
    ['parameter_sweep', 'Rotation sweep', 'Run a parameterized Ry circuit and inspect its Z expectation across the angle range.',
      [number('points', 'Samples', 13, 2, 65), number('angle', 'Final angle (radians)', Math.PI, -12.57, 12.57, 0.000001)],
      ({ points, angle }) => ({ circuit: { qubits: 1, ops: [{ gate: 'ry', qubits: [0], params: ['theta'] }] },
        observable: [['Z', 1]], bindings: Array.from({ length: points }, (_, i) => ({ theta: i * angle / (points - 1) })) })],
    ['cross_validate', 'Cross-engine agreement', 'The native reference harness compares applicable simulator methods on small circuits.',
      [number('count', 'Reference circuits', 4, 1, 12), number('width', 'Qubits', 3, 2, 6)],
      ({ count, width }) => ({ random_circuits: count, qubits: width })],
    ['zx_simplify', 'ZX-calculus simplification', 'Convert the circuit into a ZX-diagram, apply native spider/phase fusion rules and inspect gate and T-count reduction.', [],
      (_, circuit) => ({ circuit }), true],
    ['phase_estimation', 'Quantum phase estimation', 'Estimate an eigenphase with n counting qubits using the native QPE reference circuit.',
      [number('phase', 'Target phase (turns in [0,1))', 0.3125, 0, 0.999, 0.0001), number('counting', 'Counting qubits', 4, 2, 6)],
      ({ phase, counting }) => ({ phase, counting_qubits: counting })],
  ]],
  ['state', 'State and noise', [
    ['state_analysis', 'Entanglement and purity', 'Von Neumann entropy, reduced states, negativity and two-qubit concurrence where defined.', [],
      (_, circuit) => ({ circuit }), true],
    ['schmidt', 'Schmidt decomposition', 'Run a bipartition of the ideal pure final state. Cut counts low-order qubits.',
      [number('cut', 'Low-order qubits', 1, 1, 5)], ({ cut }, circuit) => ({ cut, circuit }), true,
      async (api, { cut, circuit }) => {
        if (cut >= circuit.qubits) throw new Error('The cut must leave at least one qubit on each side.');
        const { amplitudes } = await callNative(api, 'statevector', { circuit });
        return callNative(api, 'schmidt', { state: amplitudes, cut });
      }],
    ['expectation', 'Pauli expectation and variance', 'Use a Pauli word in display order, with the lowest qubit on the right.',
      [text('pauli', 'Pauli word (empty uses Z on q0)', '')], ({ pauli }, circuit) => {
        const word = pauli.trim().toUpperCase() || 'I'.repeat(circuit.qubits - 1) + 'Z';
        if (word.length !== circuit.qubits || !/^[IXYZ]+$/.test(word)) throw new Error('Supply one I, X, Y or Z per wire.');
        return { circuit, observable: [[word, 1]] };
      }, true],
    ['state_tomography', 'State tomography', 'Simulated Pauli measurements and the physical reconstruction for a circuit of at most four qubits.',
      [shots, seed], ({ shots, seed }, circuit) => {
        if (circuit.qubits > 4) throw new Error('Tomography supports up to four qubits.');
        return { circuit, shots, seed };
      }, true],
    ['process_tomography', 'Process tomography', 'Reconstruct a one-qubit channel’s Pauli transfer matrix from simulated probe measurements.',
      [channel, probability, shots, seed], ({ channel, p, shots, seed }) => ({ name: channel, p, shots, seed })],
    ['channel', 'Channel and Kraus inspection', 'Inspect Kraus, Choi, superoperator and Pauli-transfer representations.',
      [channel, probability], ({ channel, p }) => ({ name: channel, p })],
    ['trajectories', 'Noise trajectory sampling', 'Monte Carlo estimate and sampling uncertainty for Z on q0 under the selected noise model.',
      [channel, probability, number('count', 'Trajectories', 300, 10, 2000), seed],
      ({ channel, p, count, seed }, circuit) => ({ circuit, trajectories: count, noise: { [channel]: p },
        observable: [['I'.repeat(circuit.qubits - 1) + 'Z', 1]], seed }), true],
    ['zne', 'Zero-noise extrapolation', 'Native unitary folding for Z on q0 under a specified depolarizing model.',
      [probability], ({ p }, circuit) => ({ circuit, noise: { depolarizing: p },
        observable: [['I'.repeat(circuit.qubits - 1) + 'Z', 1]] }), true],
    ['readout_mitigation', 'Readout mitigation', 'Correct up to four bits of counts under an independent readout model.',
      [json('counts', 'Measured bitstring counts JSON', '{"00":460,"01":37,"10":42,"11":485}'),
        number('p01', 'P(1|0)', 0.02, 0, 0.25, 0.001), number('p10', 'P(0|1)', 0.05, 0, 0.25, 0.001)],
      ({ counts, p01, p10 }) => {
        const data = JSON.parse(counts);
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Enter a JSON object of bitstrings and counts.');
        const entries = Object.entries(data), width = entries[0]?.[0].length;
        if (!width || width > 4 || !entries.every(([bits, count]) => /^[01]+$/.test(bits) && bits.length === width &&
          Number.isSafeInteger(count) && count >= 0) || entries.reduce((sum, [, n]) => sum + n, 0) <= 0) {
          throw new Error('Use equal-width bitstrings of one to four bits and positive total shot counts.');
        }
        return { counts: data, p01, p10 };
      }],
    ['pec', 'Probabilistic error cancellation', 'Native cancellation estimator for Z on the lowest qubit, with reported sampling overhead.',
      [probability, number('samples', 'Samples', 500, 10, 2500), seed],
      ({ p, samples, seed }, circuit) => ({ circuit, depolarizing: p, samples, seed,
        observable: [['I'.repeat(circuit.qubits - 1) + 'Z', 1]] }), true],
    ['mps_run', 'Matrix-product state', 'Choose a bond limit and inspect native discarded weight and its exactness label.',
      [number('bond', 'Maximum bond dimension', 16, 1, 64), shots, seed],
      ({ bond, shots, seed }, circuit) => ({ circuit, max_bond: bond, shots, seed }), true],
    ['stabilizer', 'Clifford stabilizer simulator', 'Native tableau simulation. A circuit with unsupported gates is refused.',
      [shots, seed], ({ shots, seed }, circuit) => ({ circuit, shots, seed, ...(circuit.qubits > 1 && { cut: 1 }) }), true],
    ['classical_shadows', 'Classical shadows tomography', 'Randomized Pauli snapshots predicting Pauli observables on the selected circuit.',
      [number('snapshots', 'Shadow snapshots', 1000, 100, 8000, 100)],
      ({ snapshots }, circuit) => ({
        snapshots, circuit,
        observables: circuit.qubits >= 2
          ? [['I'.repeat(circuit.qubits - 2) + 'ZZ', 1], ['I'.repeat(circuit.qubits - 2) + 'XX', 1]]
          : [['Z', 1], ['X', 1]],
      }), true],
    ['qfi', 'Quantum Fisher information', 'Exact Quantum Fisher Information and Cramér–Rao metrology precision for a collective Z generator.', [],
      (_, circuit) => ({ circuit }), true,
      async (api, { circuit }) => {
        const { amplitudes } = await callNative(api, 'statevector', { circuit });
        const generator = Array.from({ length: circuit.qubits }, (_, q) => [
          'I'.repeat(circuit.qubits - 1 - q) + 'Z' + 'I'.repeat(q), 0.5,
        ]);
        return callNative(api, 'qfi', { state: amplitudes, generator });
      }],
    ['error_injection', 'Correlated crosstalk & fault injection', 'Inject coherent over-rotation, ZZ crosstalk and spectator phase errors into the selected circuit.',
      [number('over', 'Over-rotation (rad)', 0.02, 0, 0.5, 0.005), number('zz', 'ZZ crosstalk (rad)', 0.05, 0, 0.5, 0.005),
        number('spec', 'Spectator phase (rad)', 0.02, 0, 0.5, 0.005)],
      ({ over, zz, spec }, circuit) => ({ over_rotation: over, zz_crosstalk: zz, spectator_phase: spec, circuit }), true],
  ]],
  ['physics', 'Dynamics and optics', [
    ['open_system', 'Custom spin Hamiltonian', 'One or two spins with explicit Pauli terms, optional cosine drive, and Lindblad T1/T2 relaxation.',
      [number('qubits', 'Qubits', 1, 1, 2), json('ham', 'Hamiltonian (Pauli coefficient JSON)', '{"Z":0}'),
        json('drive', 'Drive (Pauli coefficient JSON)', '{"X":0.5}'), number('frequency', 'Drive angular frequency', 0, 0, 20, 0.01),
        number('t1', 'T1 (µs, 0 disables)', 0, 0, 200, 0.1), number('t2', 'T2 (µs, 0 disables)', 0, 0, 200, 0.1),
        number('time', 'Duration (µs)', 3.14159265, 0.001, 100, 0.01), number('steps', 'RK4 steps', 400, 100, 2000),
        number('initial', 'Initial basis index', 0, 0, 3)],
      ({ qubits, ham, drive, frequency, t1, t2, time, steps, initial }) => {
        const terms = source => {
          const table = JSON.parse(source);
          if (!table || Array.isArray(table) || typeof table !== 'object' ||
            !Object.entries(table).every(([word, c]) => word.length === qubits && /^[IXYZ]+$/.test(word) && Number.isFinite(c) && Math.abs(c) <= 50)) {
            throw new Error('Pauli JSON must map width-matched Pauli words to finite coefficients between −50 and 50.');
          }
          return table;
        };
        const hamiltonian = terms(ham), driveTerms = terms(drive);
        const fastest = Math.max(2 * [...Object.values(hamiltonian), ...Object.values(driveTerms)].reduce((sum, x) => sum + Math.abs(x), 0),
          frequency, t1 ? 1 / t1 : 0, t2 ? 1 / t2 : 0);
        if (time / steps * fastest > 0.2 || initial >= 2 ** qubits || (t1 && t2 > 2 * t1)) {
          throw new Error('Check the time-step bound, basis index and T2 ≤ 2·T1 constraint.');
        }
        return { qubits, method: 'lindblad', hamiltonian, drive: driveTerms, drive_frequency: frequency, t1, t2, time, steps, initial_state: initial };
      }],
    ['bosonic', 'Two-mode Fock interference', 'Two input photons at a beam splitter. Inspect the native Fock-output probabilities.',
      [], () => ({ modes: 2, fock_input: [1, 1], operations: [{ type: 'beamsplitter', mode: 0, other: 1 }] })],
    ['optimal_control', 'Pulse optimization', 'Run a native GRAPE example for the selected target rotation.',
      [select('target', 'Target rotation', 'x', [['x', 'X'], ['h', 'H'], ['t', 'T']]), number('slices', 'Pulse slices', 12, 4, 32)],
      ({ target, slices }) => ({ method: 'grape', target, slices })],
    ['memory_noise', 'Non-Markovian memory noise', 'Simulate a qubit coupled to a finite-correlation-time bath and compare memory revival against Markovian decay.',
      [number('strength', 'Coupling strength', 2, 0.1, 10, 0.1), number('corr', 'Correlation time', 2, 0.1, 10, 0.1),
        number('depth', 'Time steps', 40, 10, 120), number('time', 'Duration', 4, 0.5, 20, 0.5)],
      ({ strength, corr, depth, time }) => ({ strength, correlation_time: corr, depth, time })],
    ['qsvt', 'Quantum singular value transform', 'Approximate polynomial operator functions cos(Ht), sin(Ht) or exp(−Ht) via native QSVT.',
      [select('fn', 'Function', 'cos', [['cos', 'cos(H·t)'], ['sin', 'sin(H·t)'], ['exp', 'exp(−H·t)']]),
        number('time', 'Evolution time', 1.5, 0.1, 6, 0.1), number('degree', 'Polynomial degree', 8, 2, 16)],
      ({ fn, time, degree }) => ({ function: fn, time, degree, hamiltonian: { Z: 0.6, X: 0.3 } })],
  ]],
  ['qec', 'Error correction and networks', [
    ['qec_code', 'Stabilizer code inspection', 'Inspect physical and logical qubit counts and the generated stabilizers.',
      [code, distance], ({ code, distance }) => ({ code, distance: code === 'steane' ? 3 : distance })],
    ['threshold_study', 'Logical error sweep', 'Compare logical errors at two code distances and several physical error probabilities.',
      [select('code', 'Code', 'surface', [['surface', 'Rotated surface'], ['repetition', 'Repetition']]),
        number('shots', 'Trials per point', 400, 20, 2000), seed],
      ({ code, shots, seed }) => ({ code, distances: [3, 5], probabilities: [0.01, 0.03, 0.06, 0.10, 0.15], shots, seed })],
    ['code_protocol', 'Repeated syndrome rounds', 'Simulate repeated surface-code checks with logical error statistics.',
      [distance, rounds, shots, seed], ({ distance, rounds, shots, seed }) => ({ protocol: 'surface', distance, rounds, shots, seed })],
    ['decode', 'Syndrome decoder', 'Inject X errors into a code and inspect the native syndrome and correction.',
      [code, distance, text('errors', 'Error qubits (comma separated)', '0'),
        select('decoder', 'Decoder', 'union_find', [['union_find', 'Union-find'], ['bp_osd', 'BP + OSD'], ['matching', 'Matching']])],
      ({ code, distance, errors, decoder }) => {
        if (!/^\s*\d+(?:\s*,\s*\d+)*\s*$/.test(errors)) throw new Error('Enter one or more comma-separated qubit indices.');
        const qubits = errors.split(',').map(Number);
        if (new Set(qubits).size !== qubits.length || qubits.length > 12) throw new Error('Supply up to 12 distinct qubit indices.');
        return { code, distance: code === 'steane' ? 3 : distance, error_qubits: qubits, decoder };
      }],
    ['resource_estimate', 'Fault-tolerant resource estimate', 'Model physical qubits and runtime for user-specified logical resources.',
      [number('logical', 'Logical qubits', 12, 1, 10000), number('tCount', 'T-gate count', 1000, 1, 100000000),
        number('error', 'Physical error', 0.001, 0.000001, 0.009, 0.000001)],
      ({ logical, tCount, error }) => ({ logical_qubits: logical, t_count: tCount, physical_error: error })],
    ['protocols', 'QKD link budget', 'Estimate an asymptotic decoy-state optical link under user-specified attenuation distance and detector assumptions.',
      [number('distance', 'Fiber distance (km)', 40, 0, 250), number('efficiency', 'Detector efficiency', 0.1, 0.001, 1, 0.001),
        number('dark', 'Dark count probability', 0.000001, 0, 0.01, 0.000001), number('misalignment', 'Misalignment probability', 0.015, 0, 0.1, 0.001)],
      ({ distance, efficiency, dark, misalignment }) => ({ protocol: 'decoy_qkd', distance_km: distance,
        detector_efficiency: efficiency, dark_count: dark, misalignment })],
    ['distribute_circuit', 'Distributed circuit layout', 'Plan placement over logical processors and inspect remote-gate scheduling.',
      [number('processors', 'Logical processors', 2, 2, 6)], ({ processors }, circuit) => {
        if (processors > circuit.qubits) throw new Error('Select at most one processor per circuit wire.');
        return { processors, circuit };
      }, true],
    ['repeater_chain', 'Entanglement repeater chain', 'Model distribution, purification and memory across a repeater chain.',
      [number('links', 'Elementary links', 4, 2, 16), number('length', 'Total length (km)', 80, 1, 500),
        number('fidelity', 'Link fidelity', 0.98, 0.5, 1, 0.001)],
      ({ links, length, fidelity }) => ({ links, total_km: length, link_fidelity: fidelity, purification_rounds: 1, memory_seconds: 5 })],
    ['fault_analysis', 'Flag-qubit fault propagation', 'Enumerate single-fault hook errors across a flagged syndrome extraction circuit.', [],
      () => ({ data_qubits: [0, 1, 2, 3], flag_bits: [1], circuit: { qubits: 6, clbits: 2, ops: [
        { gate: 'cx', qubits: [4, 0] }, { gate: 'cx', qubits: [4, 5] }, { gate: 'cx', qubits: [4, 1] },
        { gate: 'cx', qubits: [4, 2] }, { gate: 'cx', qubits: [4, 5] }, { gate: 'cx', qubits: [4, 3] },
        { gate: 'measure', qubits: [4], clbits: [0] }, { gate: 'measure', qubits: [5], clbits: [1] }] } })],
    ['lattice_surgery', 'Logical lattice surgery', 'Simulate logical XX or ZZ lattice-surgery merge and split across multiple syndrome rounds.',
      [select('op', 'Logical parity', 'xx', [['xx', 'XX merge/split'], ['zz', 'ZZ merge/split']]), rounds, number('shots', 'Shots', 50, 10, 500)],
      ({ op, rounds, shots }) => ({ operation: op, rounds, shots })],
  ]],
  ['applied', 'Chemistry and machine learning', [
    ['molecule', 'Hydrogen electronic structure', 'Native H₂ geometry, Hartree–Fock, full-CI reference and fermion-to-qubit mapping.',
      [separation, select('mapping', 'Fermion mapping', 'jordan_wigner', [['jordan_wigner', 'Jordan–Wigner'], ['bravyi_kitaev', 'Bravyi–Kitaev']])],
      ({ separation, mapping }) => ({ atoms: atoms(separation), mapping, states: 2, gradient: true })],
    ['molecule_file', 'Import XYZ molecular geometry', 'Parse molecular coordinates for a small closed-shell H/He example.',
      [json('geometry', 'XYZ geometry', '2\nHydrogen\nH 0 0 0\nH 0 0 0.7414')],
      ({ geometry }) => {
        const [size, , ...coordinates] = geometry.trimEnd().split(/\r?\n/);
        const atoms = Number(size);
        if (!Number.isInteger(atoms) || atoms < 1 || atoms > 4 || coordinates.length !== atoms ||
          !coordinates.every(line => {
            const [element, ...xyz] = line.trim().split(/\s+/);
            return ['H','He'].includes(element) && xyz.length === 3 && xyz.every(v => Number.isFinite(Number(v)));
          })) throw new Error('Use an XYZ file with one to four hydrogen or helium atoms and numeric coordinates.');
        return { text: geometry, hamiltonian: true };
      }],
    ['molecular_vqe', 'Molecular VQE', 'UCCSD energy estimate for H₂ with the full-CI reference available for comparison.',
      [separation], ({ separation }) => ({ atoms: atoms(separation), method: 'uccsd' })],
    ['potential_curve', 'Potential-energy curve', 'Sweep H₂ bond length and review computed energies and convergence.',
      [number('points', 'Geometry points', 7, 2, 17)], ({ points }) => ({ atoms: atoms(0.74),
        distances: Array.from({ length: points }, (_, i) => 0.5 + i * 1.5 / (points - 1)) })],
    ['qml_study', 'Quantum versus classical models', 'Run a matched QML and classical study with repeated seeds.',
      [select('study', 'Benchmark', 'timeseries', [['timeseries', 'Time series'], ['encoding', 'Feature encoding'], ['graph', 'Graph']]), number('seeds', 'Number of seeds', 2, 2, 5)],
      ({ study, seeds }) => ({ study, seeds })],
    ['variational_study', 'Adaptive variational study', 'Run the native adaptive ansatz workflow and inspect its reported diagnostics.',
      [], () => ({ study: 'adapt' })],
    ['geometry_optimize', 'Molecular geometry optimization', 'Relax H₂ interatomic bond length to minimum ground-state energy using native chemistry forces.',
      [number('initial', 'Initial H–H distance (Å)', 0.9, 0.4, 2.5, 0.05)],
      ({ initial }) => ({ atoms: atoms(initial) })],
    ['reaction_energy', 'Chemical reaction energy (H₂ ⇌ 2H)', 'Compute bond dissociation enthalpy between equilibrium H₂ and two isolated hydrogen atoms.',
      [separation], ({ separation }) => ({ species: [
        { name: 'H2', coefficient: 1, atoms: atoms(separation) },
        { name: 'H', coefficient: -2, atoms: [['H', 0, 0, 0]] }] })],
  ]],
  ['hardware', 'Hardware preflight', [
    ['capability_check', 'Capability and calibration checks', 'Validate circuit compatibility using a supplied device profile. The default device is a synthetic example.',
      [json('device', 'Device profile JSON', '{"qubits":5,"basis_gates":["id","h","x","rz","sx","cx"],"feed_forward":false,"calibrated_at":0}')],
      ({ device }, circuit) => {
        const parsed = JSON.parse(device);
        if (!parsed || !Number.isInteger(parsed.qubits) || parsed.qubits < 1 || parsed.qubits > 256 ||
          !Array.isArray(parsed.basis_gates) || parsed.basis_gates.length > 128 || !parsed.basis_gates.every(g => typeof g === 'string')) {
          throw new Error('A device needs 1–256 qubits and a basis-gate list.');
        }
        return { device: parsed, now_epoch_seconds: Math.floor(Date.now() / 1000), circuit };
      }, true],
    ['calibration', 'Import device calibration', 'Read a device calibration document provided by the user and inspect its profile and round-trip diagnostics.',
      [json('document', 'Provider properties JSON', '')], ({ document }) => ({ action: 'ingest', document: JSON.parse(document) })],
    ['cost_preflight', 'Shot & spend-cap cost preflight', 'Compare estimated execution cost across provider tariffs against an explicit spend ceiling.',
      [number('shots', 'Planned shots', 1000, 1, 1000000), number('cap', 'Spend cap ($)', 50, 1, 10000)],
      ({ shots, cap }) => ({ today: new Date().toISOString().slice(0, 10), shots, spend_cap: cap, tariffs: [
        { provider: 'example', device: 'sim-A', per_shot: 0.01, per_task: 0.3, read: '2026-01-02', source: 'contract', queue_minutes: 5 },
        { provider: 'example', device: 'sim-B', per_minute: 90, read: '2025-01-02', source: 'prior quote' }] })],
  ]],
];

export const GROUPS = cases.map(([id, label, entries]) => ({
  id, label, studies: entries.map(([operation, name, description, fields, argumentsFor, hasCircuit = false, execute]) => ({
    operation, name, description, fields, argumentsFor, hasCircuit, execute,
  })),
}));
export const STUDIES = GROUPS.flatMap(group => group.studies);
export const defaultsFor = study => Object.fromEntries(study.fields.map(field => [field.key, field.value]));

function argumentsFor(study, values, circuit) {
  const data = Object.fromEntries(study.fields.map(field => {
    const value = values[field.key];
    if (field.options) {
      if (!field.options.some(([option]) => option === value)) throw new Error(`Select a valid ${field.label}.`);
    } else if (field.maxLength) {
      if (typeof value !== 'string' || value.length > field.maxLength) throw new Error(`${field.label} exceeds its maximum size.`);
    } else if (!Number.isFinite(value) || value < field.min || value > field.max || (field.step === 1 && !Number.isInteger(value))) {
      throw new Error(`${field.label} must be between ${field.min} and ${field.max}.`);
    }
    return [field.key, value];
  }));
  return study.argumentsFor(data, study.hasCircuit ? validateCircuit(circuit) : null);
}

export async function executeStudy(api, study, values, circuit, appVersion, signal) {
  if (!STUDIES.includes(study)) throw new Error('Select a supported study.');
  const args = argumentsFor(study, values, circuit);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const id = 'q3ds_' + globalThis.crypto.randomUUID();
  signal?.throwIfAborted();
  const version = await callNative(api, 'function_catalog', { get: study.operation });
  signal?.throwIfAborted();
  const data = study.execute ? await study.execute(api, args) : await callNative(api, study.operation, args);
  signal?.throwIfAborted();
  const durationMs = performance.now() - started;
  const manifest = {
    schemaVersion: 1, runId: id, engine: 'Rust', engineVersion: version.version, appVersion,
    operation: study.operation, operationManifest: version.manifest_sha256, args, startedAt, durationMs,
    draft: { values: structuredClone(values), circuit: study.hasCircuit ? validateCircuit(circuit) : null },
    finishedAt: new Date().toISOString(), inputHash: await sha256({ operation: study.operation, args }),
  };
  manifest.checksum = await sha256({ manifest, data });
  signal?.throwIfAborted();
  return { id, kind: STUDY_KIND, name: study.name, startedAt, durationMs, status: 'completed',
    backend: 'Local Rust engine', engine: 'rust', source: { path: '#/quantum3d?mode=studies' },
    summary: study.operation, tags: [study.operation], result: { manifest, data } };
}

export async function verifyStudy(run) {
  const { manifest, data } = run?.result ?? {};
  if (!manifest || run.kind !== STUDY_KIND || manifest.runId !== run.id || manifest.schemaVersion !== 1 ||
    !STUDIES.some(study => study.operation === manifest.operation) ||
    await sha256({ manifest: { ...manifest, checksum: undefined }, data }) !== manifest.checksum) {
    throw new Error('The saved study failed integrity verification.');
  }
  return run;
}

/** The native report format requires a unique row ID and scalar column values. */
export function reportRows(columns, rows) {
  return rows.map((row, index) => {
    const values = columns.map(key => {
      const value = row[key] ?? null;
      return [key === 'id' ? 'source_id' : key, typeof value === 'object' && value !== null ? JSON.stringify(value) : value];
    });
    return { id: String(index + 1), ...Object.fromEntries(values) };
  });
}
