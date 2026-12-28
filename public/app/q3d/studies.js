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
const rounds = number('rounds', 'Rounds', 2, 1, 8);
const separation = number('separation', 'Bond distance (Å)', 0.7414, 0.3, 4, 0.0001);
const atomsH2 = sep => [['H', 0, 0, 0], ['H', 0, 0, sep]];

const BASIS_OPTS = [
  ['ibm', 'IBM Heron / Eagle (RZ, SX, X, CX)'],
  ['rigetti', 'Rigetti Ankaa (RX, RZ, CZ)'],
  ['ion', 'Trapped-Ion QCCD (RXX, RX, RZ)'],
  ['neutral_atom', 'Neutral-Atom Rydberg (CZ, U)'],
  ['u', 'Universal U3 + CX'],
];
const TOPO_OPTS = [
  ['line', 'Linear chain (1D)'],
  ['ring', 'Ring topology'],
  ['grid', '2D heavy/square grid'],
  ['heavy_hex', 'IBM Heavy-Hex'],
  ['full', 'All-to-all (Trapped-Ion QCCD)'],
];
const QEC_CODES = [
  ['surface', 'Rotated surface code'],
  ['toric', 'Toric code (Kitaev)'],
  ['repetition', 'Repetition code'],
  ['shor', 'Shor [[9,1,3]] code'],
  ['steane', 'Steane [[7,1,3]] CSS'],
  ['color', '2D Color code'],
  ['bacon_shor', 'Bacon–Shor subsystem code'],
  ['hypergraph_product', 'Hypergraph-product qLDPC'],
  ['lifted_product', 'Lifted-product / Bicycle qLDPC'],
];
const code = select('code', 'QEC code family', 'surface', QEC_CODES);
const distance = select('distance', 'Code distance d', 3, [[3, 'd = 3'], [5, 'd = 5'], [7, 'd = 7'], [9, 'd = 9']]);
const channel = select('channel', 'Noise channel', 'depolarizing', [
  ['depolarizing', 'Depolarizing'], ['amplitude_damping', 'Amplitude damping (T1)'],
  ['phase_damping', 'Phase damping (T2)'], ['bit_flip', 'Bit flip (X)'],
  ['phase_flip', 'Phase flip (Z)'], ['bit_phase_flip', 'Bit-phase flip (Y)'],
]);

// Benchmark chemistry molecules verified in Rust STO-3G & 6-31G
const MOL_PRESETS = {
  h2: { label: 'H₂ · Hydrogen (0.7414 Å · 4q)', atoms: s => [['H', 0, 0, 0], ['H', 0, 0, 0.7414 * s]], charge: 0, frozen: 0 },
  heh: { label: 'HeH⁺ · Helium hydride ion (0.774 Å · 4q)', atoms: s => [['He', 0, 0, 0], ['H', 0, 0, 0.774 * s]], charge: 1, frozen: 0 },
  h3p: { label: 'H₃⁺ · Trihydrogen equilateral (0.87 Å · 6q)', atoms: s => [['H', 0, 0, 0], ['H', 0.87 * s, 0, 0], ['H', 0.435 * s, 0.753 * s, 0]], charge: 1, frozen: 0 },
  lih: { label: 'LiH · Lithium hydride (1.595 Å · 1 frozen core)', atoms: s => [['Li', 0, 0, 0], ['H', 0, 0, 1.5949 * s]], charge: 0, frozen: 1 },
  beh2: { label: 'BeH₂ · Beryllium dihydride linear (1.33 Å · 2 frozen)', atoms: s => [['Be', 0, 0, 0], ['H', 0, 0, 1.33 * s], ['H', 0, 0, -1.33 * s]], charge: 0, frozen: 2 },
  hf: { label: 'HF · Hydrogen fluoride polar (0.917 Å · 3 frozen)', atoms: s => [['H', 0, 0, 0], ['F', 0, 0, 0.917 * s]], charge: 0, frozen: 3 },
  h2o: { label: 'H₂O · Water bent 104.5° (0.958 Å · 3 frozen)', atoms: s => [['O', 0, 0, 0.1173 * s], ['H', 0, 0.7572 * s, -0.4692 * s], ['H', 0, -0.7572 * s, -0.4692 * s]], charge: 0, frozen: 3 },
};
const molSelect = select('molecule', 'Benchmark molecule', 'h2', Object.entries(MOL_PRESETS).map(([k, v]) => [k, v.label]));
const mappingSelect = select('mapping', 'Fermion-to-qubit mapping', 'jordan_wigner', [
  ['jordan_wigner', 'Jordan–Wigner'], ['parity', 'Parity (2-qubit Z2 tapering)'], ['bravyi_kitaev', 'Bravyi–Kitaev'],
]);
const basisSelect = select('basis', 'Gaussian basis set', 'sto-3g', [
  ['sto-3g', 'STO-3G (Minimal Slater-type)'], ['6-31g', '6-31G (Split-valence double-zeta)'],
]);

// Physics Hamiltonians for VQE / QITE / Krylov / Trotter / Block Encoding
const PHYSICS_HAMS = {
  tfim2: { label: '2-Qubit Transverse-Field Ising (ZZ + 0.5 X)', qubits: 2, list: [['ZZ', 1], ['XI', 0.5], ['IX', 0.5]], obj: { ZZ: 1, XI: 0.5, IX: 0.5 } },
  tfim3: { label: '3-Qubit Transverse-Field Ising Chain', qubits: 3, list: [['ZZI', 1], ['IZZ', 1], ['XII', 0.7], ['IXI', 0.7], ['IIX', 0.7]], obj: { ZZI: 1, IZZ: 1, XII: 0.7, IXI: 0.7, IIX: 0.7 } },
  heis2: { label: '2-Qubit Antiferromagnetic Heisenberg XXX', qubits: 2, list: [['XX', 1], ['YY', 1], ['ZZ', 1]], obj: { XX: 1, YY: 1, ZZ: 1 } },
  xxz2: { label: '2-Qubit Anisotropic Heisenberg XXZ (Δ=1.5)', qubits: 2, list: [['XX', 1], ['YY', 1], ['ZZ', 1.5]], obj: { XX: 1, YY: 1, ZZ: 1.5 } },
  xy2: { label: '2-Qubit XY Spin-Exchange + Longitudinal Field', qubits: 2, list: [['XX', 0.8], ['YY', 0.8], ['ZI', 0.3], ['IZ', -0.3]], obj: { XX: 0.8, YY: 0.8, ZI: 0.3, IZ: -0.3 } },
  h2_2q: { label: 'H₂ Tapered 2-Qubit Molecular Hamiltonian (0.74 Å)', qubits: 2, list: [['II', -1.0523], ['ZI', 0.3979], ['IZ', -0.3979], ['ZZ', -0.0113], ['XX', 0.1809]], obj: { ZI: 0.3979, IZ: -0.3979, ZZ: -0.0113, XX: 0.1809 } },
};
const hamSelect = select('ham', 'Physics Hamiltonian', 'tfim2', Object.entries(PHYSICS_HAMS).map(([k, v]) => [k, v.label]));

const QAOA_GRAPHS = {
  ring4: { label: '4-Node Ring MaxCut (Farhi et al.)', qubits: 4, terms: [['IIZZ', 1], ['IZZI', 1], ['ZZII', 1], ['ZIIZ', 1]] },
  sk4: { label: 'K₄ Sherrington–Kirkpatrick Spin Glass (SupermarQ)', qubits: 4, terms: [['IIZZ', 1], ['IZIZ', -1], ['ZIIZ', 1], ['IZZI', 1], ['ZIZI', -1], ['ZZII', 1]] },
  star4: { label: '4-Node Star Hub Graph', qubits: 4, terms: [['IIZZ', 1], ['IZIZ', 1], ['ZIIZ', 1]] },
  diamond4: { label: 'Weighted 4-Node Diamond Graph', qubits: 4, terms: [['IIZZ', 1.2], ['IZZI', 0.8], ['ZZII', 1.2], ['ZIIZ', 0.8], ['IZIZ', 1.5]] },
  tri3: { label: '3-Node Frustrated Antiferromagnetic Triangle', qubits: 3, terms: [['IZZ', 1], ['ZZI', 1], ['ZIZ', 1]] },
};

const DEVICE_PROFILES = {
  ibm_heron: { label: 'IBM Heron r2 (156q · RZ/SX/X/CX)', device: { qubits: 156, basis_gates: ['id', 'rz', 'sx', 'x', 'cx', 'cz'], feed_forward: true, calibrated_at: 0 } },
  ibm_eagle: { label: 'IBM Eagle r3 (127q · ECR native)', device: { qubits: 127, basis_gates: ['id', 'rz', 'sx', 'x', 'ecr'], feed_forward: true, calibrated_at: 0 } },
  google_willow: { label: 'Google Willow (105q · √X/√Y/CZ)', device: { qubits: 105, basis_gates: ['id', 'x', 'y', 'z', 'rz', 'sx', 'cz', 'iswap'], feed_forward: true, calibrated_at: 0 } },
  rigetti_ankaa: { label: 'Rigetti Ankaa-3 (84q · RX/RZ/CZ)', device: { qubits: 84, basis_gates: ['rx', 'rz', 'cz', 'iswap'], feed_forward: false, calibrated_at: 0 } },
  quantinuum_h2: { label: 'Quantinuum H2-1 (56q · All-to-All RZZ)', device: { qubits: 56, basis_gates: ['rz', 'rx', 'ry', 'rzz', 'cx', 'cz'], feed_forward: true, calibrated_at: 0 } },
  ionq_forte: { label: 'IonQ Forte Enterprise (36q · RXX/GPi)', device: { qubits: 36, basis_gates: ['rx', 'ry', 'rz', 'rxx', 'cx'], feed_forward: false, calibrated_at: 0 } },
  quera_aquila: { label: 'QuEra Aquila (256q · Rydberg CZ/U)', device: { qubits: 256, basis_gates: ['h', 'rx', 'ry', 'rz', 'cz', 'ccx'], feed_forward: false, calibrated_at: 0 } },
  custom: { label: 'Custom device JSON (edit below)', device: null },
};

const INDUSTRY_CASES = [
  ['unit_commitment', 'Energy · Power grid unit commitment'],
  ['storage_dispatch', 'Energy · Battery storage dispatch'],
  ['grid_restoration', 'Energy · Black-start grid restoration'],
  ['carbon_capture_network', 'Energy · Carbon capture network'],
  ['pipeline_scheduling', 'Energy · Pipeline scheduling'],
  ['charging_coordination', 'Energy · EV charging coordination'],
  ['abatement_portfolio', 'Energy · Emissions abatement portfolio'],
  ['collateral_allocation', 'Finance · Collateral allocation'],
  ['settlement_netting', 'Finance · Clearing & settlement netting'],
  ['trade_execution', 'Finance · Optimal trade execution'],
  ['cargo_loading', 'Logistics · Air/ship cargo loading'],
  ['crew_pairing', 'Logistics · Airline crew pairing'],
  ['lot_sizing', 'Logistics · Production lot sizing'],
  ['robot_tasks', 'Logistics · Autonomous robot tasking'],
  ['warehouse_picking', 'Logistics · Warehouse order picking'],
  ['container_stowage', 'Logistics · Container vessel stowage'],
  ['network_design', 'Logistics · Supply-chain network design'],
  ['inventory_positioning', 'Logistics · Multi-echelon inventory'],
  ['site_logistics', 'Logistics · Industrial site logistics'],
  ['facility_allocation', 'Logistics · Facility location allocation'],
  ['assortment', 'Retail · Product assortment planning'],
  ['promotion_planning', 'Retail · Promotion scheduling'],
  ['shelf_allocation', 'Retail · Shelf-space allocation'],
  ['fulfillment_assignment', 'Retail · Order fulfillment assignment'],
  ['advertising_allocation', 'Retail · Ad budget allocation'],
  ['spectrum_assignment', 'Telecom · RF spectrum assignment'],
  ['network_routing', 'Telecom · Optical network routing'],
  ['cell_placement', 'Telecom · 5G cell tower placement'],
  ['sensor_placement', 'Telecom · IoT sensor placement'],
  ['treatment_resources', 'Healthcare · Clinical treatment allocation'],
  ['clinical_sites', 'Healthcare · Clinical trial site selection'],
  ['process_flowsheet', 'Materials · Chemical process flowsheet'],
  ['mine_production', 'Mining · Open-pit mine production'],
  ['food_formulation', 'Agri · Food formulation optimization'],
  ['crop_planning', 'Agri · Precision crop planning'],
  ['irrigation', 'Agri · Smart irrigation scheduling'],
  ['emergency_placement', 'Civic · Emergency response placement'],
];

const QML_STUDIES = [
  ['timeseries', 'Time-series forecasting (quantum vs classical)'],
  ['encoding', 'Feature-map encoding expressivity'],
  ['graph', 'Graph classification (QGNN vs classical)'],
  ['convolution', 'Quantum CNN trainability vs CNN'],
  ['generative', 'Born machine generative modeling'],
  ['anomaly', 'Quantum anomaly detection (5% FPR)'],
  ['clustering', 'Quantum kernel spectral clustering'],
  ['reinforcement', 'Variational policy reinforcement learning'],
  ['gan', 'Quantum GAN distribution matching'],
  ['compression', 'Quantum autoencoder state compression'],
  ['boltzmann', 'Quantum Boltzmann machine'],
  ['transfer', 'Hybrid classical-to-quantum transfer learning'],
  ['ensemble', 'Quantum ensemble aggregation'],
  ['noise', 'Hardware noise impact on QML generalization'],
  ['tensor', 'Tensor-network MPS classifier'],
];

const ML_BENCH_CASES = [
  ['credit_risk', 'Finance · Credit default risk scoring'],
  ['claims_triage', 'Insurance · Claims severity triage'],
  ['premium', 'Insurance · Actuarial premium pricing'],
  ['predictive_maintenance', 'Industry · Turbine predictive maintenance'],
  ['crash_surrogate', 'Auto · Crashworthiness surrogate model'],
  ['ligand_screening', 'Pharma · Virtual ligand screening'],
  ['ligand_scoring', 'Pharma · Protein-ligand binding score'],
  ['alloy_design', 'Materials · High-entropy alloy property'],
  ['renewable_forecast', 'Energy · Solar/wind renewable forecast'],
  ['demand_forecast', 'Retail · Multi-horizon demand forecast'],
  ['medical_image', 'Healthcare · Medical imaging classifier'],
  ['quality_inspection', 'Manufacturing · Wafer quality inspection'],
  ['defect_classification', 'Manufacturing · Surface defect classifier'],
];

const cases = [
  ['circuit', 'Circuit & compiler', [
    ['analyze_circuit', 'Circuit structure & light cone', 'Depth, gate counts, dependency DAG, T-count and observable past light cone.', [],
      (_, circuit) => ({ circuit, observe: [0] }), true],
    ['compile_report', 'Compile & verify to hardware ISA', 'Native compilation report targeting IBM, Rigetti, Trapped-Ion, Neutral-Atom or Universal bases with verification hash.',
      [select('basis', 'Target hardware basis', 'ibm', BASIS_OPTS), number('level', 'Optimization level (0–3)', 2, 0, 3)],
      ({ basis, level }, circuit) => ({ action: 'make', basis, level, circuit }), true],
    ['route', 'Hardware topology SWAP routing', 'Map and route circuit onto real 1D, Ring, 2D Grid, IBM Heavy-Hex or All-to-All connectivity with lookahead SWAP insertion.',
      [select('topology', 'Device coupling graph', 'heavy_hex', TOPO_OPTS),
        select('placement', 'Initial qubit layout', 'bidirectional', [['trivial', 'Trivial (0→0)'], ['graph', 'Graph-aware'], ['bidirectional', 'SABRE bidirectional']])],
      ({ topology, placement }, circuit) => ({ topology, placement, circuit }), true],
    ['schedule', 'Gate scheduling & dynamical decoupling', 'ASAP/ALAP cycle timing, idle-window analysis and automatic XY/Hahn decoupling insertion.',
      [select('method', 'Scheduling policy', 'alap', [['alap', 'ALAP (As-Late-As-Possible)'], ['asap', 'ASAP (As-Soon-As-Possible)']]),
        select('decouple', 'Dynamical decoupling', 'yes', [['yes', 'Insert DD echoes on idle wires'], ['no', 'Raw schedule (no DD)']]),
        select('topology', 'Coupling topology', 'line', TOPO_OPTS)],
      ({ method, decouple, topology }, circuit) => ({ method, decouple: decouple === 'yes', topology, circuit }), true],
    ['layout_study', 'Calibration-aware qubit placement', 'Compare trivial, graph, bidirectional and noise-aware layouts under heterogeneous edge error rates.',
      [select('topology', 'Topology', 'line', [['line', 'Linear 5q'], ['ring', 'Ring 5q'], ['grid', '2D Grid'], ['heavy_hex', 'Heavy-Hex']]),
        number('steps', 'Search iterations', 60, 10, 200)],
      ({ topology, steps }, circuit) => ({ topology, device_qubits: Math.max(5, circuit.qubits + 1),
        edge_errors: [[0, 1, 0.05], [1, 2, 0.01], [2, 3, 0.01], [3, 4, 0.02]], search_steps: steps, circuit }), true],
    ['plan_method', 'Method & memory preflight', 'Native simulation-method planner with an explicit memory budget and refusal diagnostics.',
      [number('memory', 'Memory budget (MiB)', 128, 1, 1024)],
      ({ memory }, circuit) => ({ circuit, max_memory_bytes: memory * 1024 ** 2, execute: false }), true],
    ['sample', 'Dynamic circuit & feed-forward (OpenQASM 3)', 'Run mid-circuit measurement, reset and classical conditional control on the native sampler.',
      [json('source', 'OpenQASM 3 source', 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\nc[0] = measure q[0];\nif (c[0] == 1) { x q[1]; }\nc[1] = measure q[1];'), shots, seed],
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
    ['parameter_sweep', 'Parameterized rotation sweep', 'Sweep a parameterized RX, RY or RZ rotation and inspect ⟨Z⟩ or ⟨X⟩ across the full angle range.',
      [select('axis', 'Rotation gate', 'ry', [['ry', 'RY(θ) — measure ⟨Z⟩'], ['rx', 'RX(θ) — measure ⟨Z⟩'], ['rz', 'H · RZ(θ) · H — measure ⟨Z⟩']]),
        number('points', 'Samples', 17, 2, 65), number('angle', 'Final angle (radians)', 2 * Math.PI, -12.57, 12.57, 0.000001)],
      ({ axis, points, angle }) => {
        const ops = axis === 'rz'
          ? [{ gate: 'h', qubits: [0] }, { gate: 'rz', qubits: [0], params: ['theta'] }, { gate: 'h', qubits: [0] }]
          : [{ gate: axis, qubits: [0], params: ['theta'] }];
        return { circuit: { qubits: 1, ops }, observable: [['Z', 1]],
          bindings: Array.from({ length: points }, (_, i) => ({ theta: i * angle / (points - 1) })) };
      }],
    ['cross_validate', 'Cross-engine agreement harness', 'Compare all applicable native simulation backends (dense, sparse, MPS, stabilizer) on random circuits.',
      [number('count', 'Reference circuits', 4, 1, 12), number('width', 'Qubits', 3, 2, 6)],
      ({ count, width }) => ({ random_circuits: count, qubits: width })],
    ['zx_simplify', 'ZX-calculus spider simplification', 'Convert circuit to a ZX-diagram, apply spider fusion, identity removal and Hopf rules, and inspect gate/T reduction.', [],
      (_, circuit) => ({ circuit }), true],
    ['e_graph', 'E-graph equality saturation', 'Apply algebraic circuit rewrite rules via equality saturation with exact unitary verification.', [],
      (_, circuit) => ({ circuit }), true],
    ['superoptimize', 'Exhaustive shortest-circuit superoptimizer', 'Search for the provably minimal-gate equivalent circuit on 1–2 qubits.', [],
      (_, circuit) => ({ circuit: circuit.qubits <= 2 ? circuit : { qubits: 2, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'h', qubits: [0] }, { gate: 'z', qubits: [0] }, { gate: 'h', qubits: [0] }] } }), true],
  ]],

  ['synthesis', 'Verification & synthesis', [
    ['certified_compile', 'Certified equivalence compilation', 'Compile to a target hardware basis and emit a cryptographically re-checkable unitary equivalence certificate.',
      [select('basis', 'Target basis', 'ibm', BASIS_OPTS)],
      ({ basis }, circuit) => ({ basis, circuit }), true],
    ['sat_synthesis', 'SAT-optimal minimum-CX synthesis', 'Find the provably fewest CNOT gates for a linear reversible circuit via SAT solving.',
      [], () => ({ circuit: { qubits: 3, ops: [{ gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 1] }] } })],
    ['hoare_check', 'Quantum Hoare-logic verification', 'Verify pre/post-condition stabilizer Hoare triples across a Clifford circuit.',
      [select('triple', 'Hoare specification', 'bell', [
        ['bell', '{ZI, IZ} → H·CX → {XX, ZZ} (Bell pair)'],
        ['ghz', '{ZII, IZI, IIZ} → GHZ → {ZZI, IZZ, XXX}'],
        ['swap', '{ZI, IZ} → SWAP → {IZ, ZI}'],
      ])],
      ({ triple }) => {
        if (triple === 'ghz') return { precondition: ['ZII', 'IZI', 'IIZ'], postcondition: ['ZZI', 'IZZ', 'XXX'],
          circuit: { qubits: 3, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'cx', qubits: [1, 2] }] } };
        if (triple === 'swap') return { precondition: ['ZI', 'IZ'], postcondition: ['IZ', 'ZI'],
          circuit: { qubits: 2, ops: [{ gate: 'swap', qubits: [0, 1] }] } };
        return { precondition: ['ZI', 'IZ'], postcondition: ['XX', 'ZZ'], circuit: BELL };
      }],
    ['reversible_compile', 'Reversible Boolean oracle compiler', 'Synthesize a clean phase or bit oracle with automatic ancilla uncomputation and verified truth table.',
      [select('expr', 'Boolean oracle preset', 'maj3', [
        ['maj3', '3-Bit Majority: (a&b) | (b&c) | (a&c)'],
        ['clause', '3-SAT Clause: (a | b) & (~b | c)'],
        ['xor_and', 'Toffoli-XOR: (a & b) ^ (a & c)'],
        ['parity', '4-Input Parity: a ^ b ^ c'],
      ]), select('oracle', 'Oracle style', 'phase', [['phase', 'Phase kickback oracle'], ['bit', 'Bit-flip target oracle']])],
      ({ expr, oracle }) => {
        const src = {
          maj3: 'in a b c; let t = a & b; out f = (t | (b & c)) | (a & c)',
          clause: 'in a b c; let u = a | b; let v = (~b) | c; out f = u & v',
          xor_and: 'in a b c; let t = a & b; out f = (t | c) ^ (a & c)',
          parity: 'in a b c; out f = (a ^ b) ^ c',
        }[expr];
        return { source: src, phase_oracle: oracle === 'phase' };
      }],
    ['pauli_compile', 'Pauli-based Clifford+T compilation (Litinski)', 'Compile Clifford+T circuits into π/8 Pauli rotations and Pauli-product measurements.', [],
      (_, circuit) => ({ circuit }), true],
    ['exact_circuit', 'Exact algebraic Clifford+T amplitudes', 'Compute exact integer cyclotomic amplitudes in Z[1/√2, i] and measure float64/float32 rounding drift.', [],
      () => ({ circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 't', qubits: [0] }, { gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] } })],
    ['t_synthesis', 'Clifford+T single-qubit rotation synthesis', 'Approximate an arbitrary Rz(θ) angle in the fault-tolerant Clifford+T basis within a T-count budget.',
      [number('theta', 'Target angle θ (rad)', 0.3, -6.283, 6.283, 0.01), number('maxT', 'Maximum T gates', 8, 2, 18)],
      ({ theta, maxT }) => ({ theta, max_t: maxT })],
    ['kak', 'Cartan KAK two-qubit decomposition', 'Decompose a random SU(4) two-qubit gate into the theoretical minimum number of CX gates and Weyl chamber coordinates.',
      [number('rseed', 'SU(4) random seed', 3, 1, 9999)], ({ rseed }) => ({ random_seed: rseed })],
    ['arithmetic_adder', 'Reversible ripple-carry quantum adder', 'Construct and verify a Cuccaro/Vedral quantum ripple-carry adder computing (a + b) mod 2^n.',
      [number('bits', 'Register bits', 3, 2, 4), number('a', 'Integer a', 3, 0, 15), number('b', 'Integer b', 5, 0, 15)],
      ({ bits, a, b }) => ({ bits, a: a % (1 << bits), b: b % (1 << bits) })],
    ['phase_estimation', 'Quantum phase estimation (QPE)', 'Estimate an eigenphase φ ∈ [0, 1) with n counting qubits using the native QPE reference circuit.',
      [number('phase', 'Target eigenphase φ (turns)', 0.3125, 0, 0.999, 0.0001), number('counting', 'Counting qubits', 4, 2, 6)],
      ({ phase, counting }) => ({ phase, counting_qubits: counting })],
    ['grover', 'Grover 3-SAT CNF solver', 'Compile a Boolean 3-SAT CNF formula into a Grover phase oracle and run optimal amplitude amplification.',
      [select('sat', '3-SAT / CNF benchmark', 'unique3', [
        ['unique3', '3-Variable Unique Solution (4 clauses)'],
        ['two3', '3-Variable 2-Solution CNF (3 clauses)'],
        ['horn3', '3-Variable Horn-SAT Instance'],
      ])],
      ({ sat }) => ({
        variables: 3,
        clauses: {
          unique3: [[1, 2], [-1, 3], [-2, -3], [1, 3]],
          two3: [[1, 2], [-1, 3], [2, 3]],
          horn3: [[1], [-1, 2], [-2, 3]],
        }[sat],
      })],
  ]],

  ['algorithms', 'Algorithms & operator physics', [
    ['query_algorithm', 'Oracle query algorithms (BV / DJ / Simon)', 'Run Bernstein–Vazirani, Deutsch–Jozsa or Simon period-finding with real shot sampling and query-complexity comparison.',
      [select('algorithm', 'Query algorithm', 'simon', [
        ['simon', 'Simon period-finding (exponential speedup)'],
        ['bernstein_vazirani', 'Bernstein–Vazirani hidden bitstring'],
        ['deutsch_jozsa', 'Deutsch–Jozsa balanced vs constant'],
      ]), text('secret', 'Secret bitstring (2–5 bits)', '1011', 8)],
      ({ algorithm, secret }) => {
        const clean = secret.trim().replace(/[^01]/g, '') || '101';
        if (clean.length < 2 || clean.length > 5) throw new Error('Enter a binary string of 2 to 5 bits (e.g. 1011).');
        return { algorithm, secret: clean };
      }],
    ['amplitude_estimation', 'Quantum amplitude estimation & counting', 'Quadratic-speedup amplitude estimation and quantum counting over marked basis states.',
      [number('qubits', 'Search register qubits', 4, 2, 5), number('counting', 'Phase counting qubits', 5, 3, 6)],
      ({ qubits, counting }) => ({ qubits, marked: [1, 3].filter(x => x < (1 << qubits)), counting_qubits: counting })],
    ['communication', 'Quantum communication protocols', 'Run Teleportation, Superdense coding, BB84 QKD or E91 Ekert Bell-inequality cryptography.',
      [select('protocol', 'Protocol', 'e91', [
        ['e91', 'Ekert E91 (Entanglement CHSH S = 2√2)'],
        ['bb84', 'Bennett–Brassard BB84 QKD'],
        ['teleport', 'Quantum State Teleportation'],
        ['superdense', 'Superdense Coding (2 bits / qubit)'],
      ]), number('theta', 'State polar angle θ (rad)', 1.1, 0, 3.1416, 0.05)],
      ({ protocol, theta }) => protocol === 'teleport' ? { protocol, theta, phi: 0.7 } : { protocol }],
    ['vqe', 'Variational Quantum Eigensolver (VQE)', 'Optimize a parameterized ansatz against exact diagonalization across 6 canonical spin & chemistry Hamiltonians.',
      [hamSelect,
        select('ansatz', 'Variational ansatz', 'hardware_efficient', [
          ['hardware_efficient', 'Hardware-efficient (RY–CX)'],
          ['brickwork', 'Brickwork entangling layers'],
          ['excitation', 'Excitation-preserving (chem-inspired)'],
        ]),
        select('optimizer', 'Classical optimizer', 'adam', [
          ['adam', 'Adam (adaptive gradient)'],
          ['spsa', 'SPSA (shot-noise robust)'],
          ['nelder_mead', 'Nelder–Mead simplex (gradient-free)'],
        ]),
        number('layers', 'Ansatz layers', 1, 1, 3), number('iterations', 'Iterations', 120, 20, 300)],
      ({ ham, ansatz, optimizer, layers, iterations }) => {
        const h = PHYSICS_HAMS[ham];
        return { qubits: h.qubits, hamiltonian: h.list, ansatz, optimizer, layers, iterations };
      }],
    ['qaoa_hamiltonian', 'QAOA combinatorial optimization', 'Optimize QAOA circuits on MaxCut, Sherrington–Kirkpatrick spin glass, Star, Diamond or Frustrated Triangle graphs.',
      [select('graph', 'Problem graph Hamiltonian', 'ring4', Object.entries(QAOA_GRAPHS).map(([k, v]) => [k, v.label])),
        number('layers', 'QAOA depth p', 2, 1, 4)],
      ({ graph, layers }) => {
        const g = QAOA_GRAPHS[graph];
        return { qubits: g.qubits, hamiltonian: g.terms, layers, per_term_angles: true };
      }],
    ['imaginary_time', 'Quantum imaginary-time evolution (QITE)', 'Compare exact Wick-rotated imaginary-time cooling against variational QITE ground-state convergence.',
      [hamSelect, number('steps', 'Cooling steps', 100, 20, 250), number('step', 'Imaginary step Δτ', 0.1, 0.01, 0.4, 0.01)],
      ({ ham, steps, step }) => ({ hamiltonian: PHYSICS_HAMS[ham].obj, steps, step })],
    ['krylov', 'Quantum Krylov / Lanczos diagonalization', 'Project a many-body Hamiltonian into a low-dimensional Krylov subspace and inspect Ritz ground-state convergence.',
      [hamSelect, number('dim', 'Krylov subspace dimension', 6, 2, 10)],
      ({ ham, dim }) => ({ hamiltonian: PHYSICS_HAMS[ham].obj, dimension: dim })],
    ['block_encoding', 'Block encoding, LCU & qubitization', 'Compute LCU 1-norm α, ancilla count and qubitization walk operator metrics for a Pauli Hamiltonian.',
      [hamSelect], ({ ham }) => ({ hamiltonian: PHYSICS_HAMS[ham].obj })],
    ['pauli_evolution', 'Trotter–Suzuki Hamiltonian evolution', 'Synthesize a Trotterized time-evolution circuit exp(−iHt) and measure exact operator error vs step count.',
      [hamSelect, number('time', 'Evolution time t', 1.0, 0.1, 6, 0.1), number('steps', 'Trotter steps', 10, 1, 40)],
      ({ ham, time, steps }) => ({ qubits: PHYSICS_HAMS[ham].qubits, time, steps, hamiltonian: PHYSICS_HAMS[ham].list })],
    ['quantum_walk', 'Coined & continuous-time quantum walk', 'Compare quadratic ballistic quantum-walk spreading σ_Q ∝ t against classical diffusive scaling σ_C ∝ √t.',
      [select('kind', 'Walk model', 'coined', [['coined', 'Discrete-time Hadamard coined walk'], ['continuous', 'Continuous-time graph walk (4-cycle)']]),
        number('steps', 'Steps / time', 40, 4, 120)],
      ({ kind, steps }) => kind === 'continuous'
        ? { kind: 'continuous', matrix: [[0, 1, 0, 1], [1, 0, 1, 0], [0, 1, 0, 1], [1, 0, 1, 0]], time: steps / 10 }
        : { kind: 'coined', steps }],
  ]],

  ['state', 'State, tomography & noise', [
    ['state_analysis', 'Entanglement, concurrence & CHSH', 'Von Neumann entropy, reduced states, negativity, log-negativity, Wootters concurrence, CHSH bound and discord.', [],
      (_, circuit) => ({ circuit }), true],
    ['schmidt', 'Schmidt decomposition', 'Exact singular-value bipartition and Schmidt rank of the pure final state.',
      [number('cut', 'Low-order qubits in subsystem A', 1, 1, 5)], ({ cut }, circuit) => ({ cut, circuit }), true,
      async (api, { cut, circuit }) => {
        if (cut >= circuit.qubits) throw new Error('The cut must leave at least one qubit on each side.');
        const { amplitudes } = await callNative(api, 'statevector', { circuit });
        return callNative(api, 'schmidt', { state: amplitudes, cut });
      }],
    ['expectation', 'Pauli expectation & variance', 'Compute exact ⟨P⟩ and variance Var(P) for any multi-qubit Pauli string in display order.',
      [text('pauli', 'Pauli word (empty uses Z on q0)', '')], ({ pauli }, circuit) => {
        const word = pauli.trim().toUpperCase() || 'I'.repeat(circuit.qubits - 1) + 'Z';
        if (word.length !== circuit.qubits || !/^[IXYZ]+$/.test(word)) throw new Error('Supply one I, X, Y or Z per wire.');
        return { circuit, observable: [[word, 1]] };
      }, true],
    ['state_tomography', 'Quantum state tomography', 'Simulated Pauli-basis measurements with physical PSD density-matrix projection (up to 4 qubits).',
      [shots, seed], ({ shots, seed }, circuit) => {
        if (circuit.qubits > 4) throw new Error('Tomography supports up to four qubits.');
        return { circuit, shots, seed };
      }, true],
    ['process_tomography', 'Quantum process tomography', 'Reconstruct a single-qubit channel’s Pauli transfer matrix from simulated tomographically complete probes.',
      [channel, probability, shots, seed], ({ channel, p, shots, seed }) => ({ name: channel, p, shots, seed })],
    ['channel', 'Channel Kraus, Choi & PTM inspection', 'Inspect Kraus operators, Choi–Jamiołkowski matrix, superoperator, CPTP validity and average gate fidelity.',
      [channel, probability], ({ channel, p }) => ({ name: channel, p })],
    ['trajectories', 'Quantum trajectories (MCWF)', 'Monte Carlo wavefunction trajectory sampling with confidence interval for ⟨Z0⟩ under chosen noise.',
      [channel, probability, number('count', 'Trajectories', 300, 10, 2000), seed],
      ({ channel, p, count, seed }, circuit) => ({ circuit, trajectories: count, noise: { [channel]: p },
        observable: [['I'.repeat(circuit.qubits - 1) + 'Z', 1]], seed }), true],
    ['zne', 'Zero-noise extrapolation (ZNE)', 'Unitary gate-folding noise amplification with Richardson/linear zero-noise extrapolation.',
      [probability], ({ p }, circuit) => ({ circuit, noise: { depolarizing: p },
        observable: [['I'.repeat(circuit.qubits - 1) + 'Z', 1]] }), true],
    ['readout_mitigation', 'Measurement readout mitigation', 'Invert a calibrated confusion matrix (P(1|0), P(0|1)) over up to 4 bits of measured bitstring counts.',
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
    ['pec', 'Probabilistic error cancellation (PEC)', 'Quasi-probability decomposition error cancellation with exact sampling overhead γ².',
      [probability, number('samples', 'Monte Carlo samples', 500, 10, 2500), seed],
      ({ p, samples, seed }, circuit) => ({ circuit, depolarizing: p, samples, seed,
        observable: [['I'.repeat(circuit.qubits - 1) + 'Z', 1]] }), true],
    ['symmetry_verification', 'Symmetry verification post-selection', 'Detect and discard bit-flip errors violating a conserved Z-parity symmetry sector.',
      [probability, select('parity', 'Expected parity sector', 0, [[0, 'Even parity (0)'], [1, 'Odd parity (1)']])],
      ({ p, parity }, circuit) => ({ noise: { bit_flip: p }, parity, circuit }), true],
    ['classical_shadows', 'Classical shadows (Huang–Kueng–Preskill)', 'Randomized Pauli snapshot protocol predicting multiple observables via median-of-means.',
      [number('snapshots', 'Shadow snapshots', 1000, 100, 8000, 100)],
      ({ snapshots }, circuit) => ({
        snapshots, circuit,
        observables: circuit.qubits >= 2
          ? [['I'.repeat(circuit.qubits - 2) + 'ZZ', 1], ['I'.repeat(circuit.qubits - 2) + 'XX', 1]]
          : [['Z', 1], ['X', 1]],
      }), true],
    ['qfi', 'Quantum Fisher information & metrology', 'Exact QFI and quantum Cramér–Rao variance bound (Heisenberg vs Standard Quantum Limit) for collective Z.', [],
      (_, circuit) => ({ circuit }), true,
      async (api, { circuit }) => {
        const { amplitudes } = await callNative(api, 'statevector', { circuit });
        const generator = Array.from({ length: circuit.qubits }, (_, q) => [
          'I'.repeat(circuit.qubits - 1 - q) + 'Z' + 'I'.repeat(q), 0.5,
        ]);
        return callNative(api, 'qfi', { state: amplitudes, generator });
      }],
    ['discrimination', 'Quantum state discrimination (Helstrom / Holevo)', 'Compute Holevo accessible information bound, optimal Helstrom measurement and pretty-good measurement.',
      [select('pair', 'State ensemble', 'zero_plus', [
        ['zero_plus', '|0⟩ vs |+⟩ (45° non-orthogonal)'],
        ['zero_one', '|0⟩ vs |1⟩ (orthogonal, 100% success)'],
        ['trine', 'Symmetric trine states (3-state POVM)'],
      ])],
      ({ pair }) => {
        if (pair === 'zero_one') return { states: [{ state: [1, 0, 0, 0] }, { state: [0, 0, 1, 0] }] };
        if (pair === 'trine') return { states: [
          { state: [1, 0, 0, 0] },
          { state: [-0.5, 0, Math.sqrt(3) / 2, 0] },
          { state: [-0.5, 0, -Math.sqrt(3) / 2, 0] },
        ] };
        return { states: [{ state: [1, 0, 0, 0] }, { state: [1, 0, 1, 0] }] };
      }],
    ['characterize', 'Advanced QCVV characterization', 'Run Compressed Sensing tomography, Direct Fidelity Estimation (Flammia–Liu), Gate-Set Tomography or Peres–Mermin Contextuality.',
      [select('method', 'QCVV protocol', 'compressed_sensing', [
        ['compressed_sensing', 'Compressed sensing low-rank tomography'],
        ['direct_fidelity', 'Direct Fidelity Estimation (DFE)'],
        ['gate_set', 'Gate-Set Tomography (over-rotation GST)'],
        ['contextuality', 'Peres–Mermin magic-square contextuality'],
      ])],
      ({ method }, circuit) => ({ method, circuit }), true],
    ['error_injection', 'Correlated crosstalk & coherent fault injection', 'Inject systematic over-rotation, parasitic ZZ crosstalk and spectator phase errors into the circuit.',
      [number('over', 'Over-rotation (rad)', 0.02, 0, 0.5, 0.005), number('zz', 'ZZ crosstalk (rad)', 0.05, 0, 0.5, 0.005),
        number('spec', 'Spectator phase (rad)', 0.02, 0, 0.5, 0.005)],
      ({ over, zz, spec }, circuit) => ({ over_rotation: over, zz_crosstalk: zz, spectator_phase: spec, circuit }), true],
    ['repeatability', 'Statistical shot-noise repeatability test', 'Execute repeated independent batches and test chi-square consistency against ideal sampling variance.',
      [shots, number('repeats', 'Independent repeats', 6, 3, 20)],
      ({ shots, repeats }, circuit) => ({ circuit, shots, repeats }), true],
  ]],

  ['physics', 'Dynamics, control & optics', [
    ['open_system', 'Custom 1–2 spin Lindblad Hamiltonian', 'Evolve 1 or 2 coupled spins under arbitrary Pauli Hamiltonians, cosine AC drives and T1/T2 dissipation.',
      [select('preset', 'Hamiltonian preset (overrides JSON if chosen)', 'custom', [
        ['custom', 'Use custom JSON below'],
        ['rabi1', '1q Resonant Rabi: H=0, Drive=0.5X'],
        ['ising2', '2q ZZ Ising + Transverse X Drive (T1=30, T2=20)'],
        ['heis2', '2q Heisenberg XX+YY Exchange (|01⟩ → |10⟩)'],
        ['crosstalk2', '2q Spectator ZZ Crosstalk (0.4 ZZ + Drive on q0)'],
      ]),
        number('qubits', 'Qubits', 1, 1, 2), json('ham', 'Hamiltonian (Pauli coefficient JSON)', '{"Z":0}'),
        json('drive', 'Drive (Pauli coefficient JSON)', '{"X":0.5}'), number('frequency', 'Drive angular frequency', 0, 0, 20, 0.01),
        number('t1', 'T1 (µs, 0 disables)', 0, 0, 200, 0.1), number('t2', 'T2 (µs, 0 disables)', 0, 0, 200, 0.1),
        number('time', 'Duration (µs)', 3.14159265, 0.001, 100, 0.01), number('steps', 'RK4 steps', 400, 100, 2000),
        number('initial', 'Initial basis index', 0, 0, 3)],
      ({ preset, qubits, ham, drive, frequency, t1, t2, time, steps, initial }) => {
        if (preset === 'rabi1') return { qubits: 1, method: 'lindblad', hamiltonian: { Z: 0 }, drive: { X: 0.5 }, drive_frequency: 0, t1: 0, t2: 0, time: 6.2832, steps: 400, initial_state: 0 };
        if (preset === 'ising2') return { qubits: 2, method: 'lindblad', hamiltonian: { ZZ: 0.8 }, drive: { XI: 0.4, IX: 0.4 }, drive_frequency: 0, t1: 30, t2: 20, time: 6, steps: 400, initial_state: 0 };
        if (preset === 'heis2') return { qubits: 2, method: 'lindblad', hamiltonian: { XX: 0.5, YY: 0.5 }, drive: { II: 0 }, drive_frequency: 0, t1: 50, t2: 35, time: 6, steps: 400, initial_state: 1 };
        if (preset === 'crosstalk2') return { qubits: 2, method: 'lindblad', hamiltonian: { ZZ: 0.4 }, drive: { IX: 0.6 }, drive_frequency: 0, t1: 40, t2: 25, time: 6, steps: 400, initial_state: 2 };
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
    ['memory_noise', 'Non-Markovian HEOM memory bath', 'Truncated hierarchy solver for finite-correlation-time baths showing coherence revivals vs exact decay.',
      [number('strength', 'Coupling strength', 2, 0.1, 10, 0.1), number('corr', 'Correlation time τ_c', 2, 0.1, 10, 0.1),
        number('depth', 'Hierarchy steps', 40, 10, 120), number('time', 'Duration', 4, 0.5, 20, 0.5)],
      ({ strength, corr, depth, time }) => ({ strength, correlation_time: corr, depth, time })],
    ['optimal_control', 'Quantum optimal control (GRAPE / CRAB / DRAG)', 'Synthesize high-fidelity microwave control pulses or analyze DRAG |2⟩-state leakage suppression.',
      [select('method', 'Control method', 'grape', [
        ['grape', 'GRAPE (Gradient Ascent Pulse Engineering)'],
        ['crab', 'CRAB (Chopped Random Basis)'],
        ['drag', 'DRAG (Derivative Removal by Adiabatic Gate)'],
      ]),
        select('target', 'Target gate', 'x', [['x', 'Pauli-X (π pulse)'], ['h', 'Hadamard (H)'], ['t', 'T (π/8 phase)']]),
        number('slices', 'Time slices', 12, 4, 32)],
      ({ method, target, slices }) => ({ method, target, slices })],
    ['noise_analysis', 'Noise spectroscopy & dynamical decoupling filters', 'Evaluate DD filter functions (Ramsey / Hahn / CPMG), random telegraph noise motional narrowing or PSD spectroscopy.',
      [select('analysis', 'Analysis mode', 'filter', [
        ['filter', 'DD Filter Functions (FID / Hahn / CPMG)'],
        ['telegraph', 'Random Telegraph Noise (RTN motional narrowing)'],
        ['spectroscopy', 'CPMG Noise PSD Spectroscopy'],
        ['drift', 'Calibration Parameter Drift Monitor'],
      ]), number('time', 'Evolution time', 4, 1, 20, 0.5), number('pulses', 'DD pulse count', 4, 1, 16)],
      ({ analysis, time, pulses }) => {
        if (analysis === 'spectroscopy') return { analysis, time, pulses, coherences: [{ pulses: 1, coherence: 0.42 }, { pulses: 2, coherence: 0.64 }, { pulses: 4, coherence: 0.81 }, { pulses: 8, coherence: 0.92 }] };
        if (analysis === 'drift') return { analysis, calibrations: [{ time: 0, value: 0.996 }, { time: 1, value: 0.994 }, { time: 2, value: 0.991 }, { time: 3, value: 0.985 }, { time: 4, value: 0.978 }] };
        return { analysis, time, pulses };
      }],
    ['bosonic', 'Quantum optics & bosonic modes', 'Simulate Hong–Ou–Mandel interference, 3-mode Boson Sampling, Gaussian Squeezing or Coherent Displacement.',
      [select('setup', 'Photonic experiment', 'hom', [
        ['hom', 'Hong–Ou–Mandel 2-photon dip ([1,1] at 50:50 BS)'],
        ['boson3', '3-Mode Boson Sampling ([1,1,0] interferometer)'],
        ['squeeze', 'Single-Mode Squeezed Vacuum (r = 0.7)'],
        ['displace', 'Coherent Laser Displacement (α = 1.2)'],
      ])],
      ({ setup }) => ({
        hom: { modes: 2, fock_input: [1, 1], operations: [{ type: 'beamsplitter', mode: 0, other: 1 }] },
        boson3: { modes: 3, fock_input: [1, 1, 0], operations: [{ type: 'beamsplitter', mode: 0, other: 1 }, { type: 'beamsplitter', mode: 1, other: 2 }] },
        squeeze: { modes: 1, operations: [{ type: 'squeeze', mode: 0, r: 0.7 }] },
        displace: { modes: 1, operations: [{ type: 'displace', mode: 0, alpha: 1.2 }] },
      }[setup])],
    ['qsvt', 'Quantum singular value transform (QSVT)', 'Find QSP phase angles and approximate polynomial matrix functions cos(Ht), sin(Ht) or exp(−Ht).',
      [select('fn', 'Operator polynomial', 'cos', [['cos', 'cos(H·t)'], ['sin', 'sin(H·t)'], ['exp', 'exp(−H·t)']]),
        number('time', 'Evolution time t', 1.5, 0.1, 6, 0.1), number('degree', 'Polynomial degree', 8, 2, 16)],
      ({ fn, time, degree }) => ({ function: fn, time, degree, hamiltonian: { Z: 0.6, X: 0.3 } })],
    ['quantum_sampling', 'Thermal Gibbs state sampling', 'Sample thermal equilibrium populations ρ ∝ exp(−βH) and compute free energy vs exact Boltzmann reference.',
      [number('beta', 'Inverse temperature β = 1/kT', 1.2, 0.1, 10, 0.1), number('shots', 'Samples', 10000, 500, 50000, 500)],
      ({ beta, shots }) => ({ method: 'gibbs', hamiltonian: { Z: 1, X: 0.4 }, beta, shots })],
    ['fermion_gaussian', 'Free-fermion matchgate dynamics (up to 100 modes)', 'Exact covariance-matrix simulation of non-interacting fermions with particle-number conservation.',
      [number('modes', 'Fermionic lattice modes', 40, 4, 128), number('theta', 'Hopping angle θ (rad)', 0.7854, 0.05, 3.14, 0.05)],
      ({ modes, theta }) => ({ modes, occupied: [0, 1], operations: [
        { type: 'hop', i: 0, j: 1, theta }, { type: 'hop', i: 1, j: 2, theta: theta * 0.7 }, { type: 'swap', i: 2, j: modes - 1 }] })],
  ]],

  ['models', 'Computing models (non-qubit)', [
    ['qudit', 'High-dimensional qudits (qutrits / ququarts)', 'Simulate d-level registers with generalized Quantum Fourier Transform and controlled-SUM entangling gates.',
      [select('reg', 'Qudit register architecture', 'qutrit2', [
        ['qutrit2', '2 Qutrits [3, 3] — Maximally Entangled Bell'],
        ['ququart2', '2 Ququarts [4, 4] — d=4 Entangled Pair'],
        ['hybrid23', 'Hybrid Qubit–Qutrit [2, 3]'],
        ['qutrit3', '3 Qutrits [3, 3, 3] — Qutrit GHZ'],
      ])],
      ({ reg }) => ({
        qutrit2: { dimensions: [3, 3], operations: [{ gate: 'f', target: 0 }, { gate: 'sum', control: 0, target: 1 }] },
        ququart2: { dimensions: [4, 4], operations: [{ gate: 'f', target: 0 }, { gate: 'sum', control: 0, target: 1 }] },
        hybrid23: { dimensions: [2, 3], operations: [{ gate: 'f', target: 0 }, { gate: 'sum', control: 0, target: 1 }] },
        qutrit3: { dimensions: [3, 3, 3], operations: [{ gate: 'f', target: 0 }, { gate: 'sum', control: 0, target: 1 }, { gate: 'sum', control: 1, target: 2 }] },
      }[reg])],
    ['anyons', 'Topological anyons & braiding (Fibonacci / Ising)', 'Compute fusion space dimension, Yang–Baxter residual and exact unitary braid matrices for non-Abelian anyons.',
      [select('model', 'Topological phase', 'fibonacci', [
        ['fibonacci', 'Fibonacci anyons (universal topological QC)'],
        ['ising', 'Ising / Majorana zero modes'],
      ]), number('anyons', 'Anyon count', 6, 4, 8, 2)],
      ({ model, anyons }) => ({ model, anyons, braid: [1, 2, -1, 2] })],
    ['measurement_based', 'Measurement-based QC (MBQC cluster states)', 'Adaptive one-way quantum computation on a cluster graph with Pauli byproduct frame tracking.',
      [number('a0', 'Measurement angle θ₀', 0.4, -3.14, 3.14, 0.1), number('a1', 'Measurement angle θ₁', 1.1, -3.14, 3.14, 0.1),
        number('a2', 'Measurement angle θ₂', -0.7, -3.14, 3.14, 0.1)],
      ({ a0, a1, a2 }) => ({ angles: [a0, a1, a2] })],
    ['annealing', 'Quantum annealing & neutral-atom Rydberg blockade', 'Adiabatic Landau–Zener gap sweep, QuEra-style Rydberg blockade array or Chimera/grid minor embedding.',
      [select('mode', 'Analog / annealing regime', 'adiabatic', [
        ['adiabatic', 'Adiabatic sweep & minimum spectral gap'],
        ['rydberg', 'Rydberg neutral-atom blockade array (1D chain)'],
        ['minor_embedding', 'Graph minor embedding (K₃ triangle on 2D grid)'],
      ]), number('time', 'Sweep time / blockade scale', 25, 2, 80)],
      ({ mode, time }) => {
        if (mode === 'rydberg') return { mode: 'rydberg', positions: [[0, 0], [1, 0], [2, 0], [3, 0]], blockade_radius: Math.max(1.1, Math.min(2.5, time / 15)) };
        if (mode === 'minor_embedding') return { mode: 'minor_embedding', edges: [[0, 1], [1, 2], [0, 2]] };
        return { mode: 'adiabatic', qubits: 2, problem: { ZZ: 1, ZI: 0.4 }, total_time: time };
      }],
  ]],

  ['qec', 'Error correction & fault tolerance', [
    ['qec_code', 'Stabilizer & qLDPC code library (9 families)', 'Inspect physical/logical counts [[n,k,d]], check weights, transversal gates and X/Z incidence matrices across 9 QEC families.',
      [code, distance], ({ code, distance }) => ({ code, distance: ['steane', 'shor'].includes(code) ? 3 : distance })],
    ['threshold_study', 'Logical error threshold sweep', 'Monte Carlo physical-to-logical error curves across two distances with threshold crossing estimate.',
      [select('code', 'Code family', 'surface', [['surface', 'Rotated surface code'], ['repetition', 'Repetition code'], ['color', '2D Color code']]),
        number('shots', 'Trials per point', 400, 20, 2000), seed],
      ({ code, shots, seed }) => ({ code, distances: [3, 5], probabilities: [0.01, 0.03, 0.06, 0.10, 0.15], shots, seed })],
    ['code_protocol', 'Dynamic QEC & Floquet honeycomb protocols', 'Simulate repeated surface-code checks, Hastings–Haah Floquet honeycomb cycles, gauge fixing or patch deformation.',
      [select('protocol', 'QEC protocol', 'surface', [
        ['surface', 'Repeated surface-code syndrome cycles'],
        ['honeycomb', 'Hastings–Haah Floquet honeycomb code'],
        ['gauge_fixing', 'Subsystem gauge fixing'],
        ['deformation', 'Code deformation / growing patch'],
      ]), distance, rounds, number('shots', 'Shots', 100, 20, 1000), seed],
      ({ protocol, distance, rounds, shots, seed }) => ({ protocol, distance: Math.min(distance, 5), rounds, shots, seed })],
    ['decode', 'Syndrome decoder bench (4 decoders × 9 codes)', 'Inject physical X errors and compare Union-Find, BP+OSD, MWPM Matching or Lookup decoding.',
      [code, distance, text('errors', 'Error qubits (comma separated)', '0'),
        select('decoder', 'Decoder algorithm', 'union_find', [
          ['union_find', 'Union-Find (almost-linear time)'],
          ['bp_osd', 'BP + OSD (qLDPC standard)'],
          ['matching', 'Minimum-Weight Perfect Matching (MWPM)'],
          ['lookup', 'Exact lookup-table decoder'],
        ])],
      ({ code, distance, errors, decoder }) => {
        if (!/^\s*\d+(?:\s*,\s*\d+)*\s*$/.test(errors)) throw new Error('Enter one or more comma-separated qubit indices.');
        const qubits = errors.split(',').map(Number);
        if (new Set(qubits).size !== qubits.length || qubits.length > 12) throw new Error('Supply up to 12 distinct qubit indices.');
        return { code, distance: ['steane', 'shor'].includes(code) ? 3 : distance, error_qubits: qubits, decoder };
      }],
    ['decoder_study', 'Advanced research decoders (ML / Neural / Crosstalk / Leakage)', 'Benchmark maximum-likelihood tensor-network, neural, crosstalk-aware, leakage-aware and relay decoders on equal syndromes.',
      [select('study', 'Decoder benchmark', 'maximum_likelihood', [
        ['maximum_likelihood', 'Tensor-network Maximum-Likelihood decoder'],
        ['neural', 'Neural-network syndrome decoder'],
        ['crosstalk', 'Correlated crosstalk-aware decoder'],
        ['leakage', 'Transmon |2⟩ leakage-aware decoder'],
        ['relay', 'Iterative relay / belief-propagation decoder'],
      ]), number('shots', 'Syndrome shots', 80, 20, 500)],
      ({ study, shots }) => ({ study, shots })],
    ['detector_model', 'Stim-style detector error model (DEM)', 'Build, verify and sample a circuit-level detector error model with graphlike mechanism checks.',
      [select('code', 'Code', 'repetition', [['repetition', 'Repetition code'], ['surface', 'Rotated surface code']]),
        select('distance', 'Distance', 3, [[3, 'd = 3'], [5, 'd = 5']]), rounds, number('noise', 'Circuit noise p', 0.01, 0.0005, 0.1, 0.001)],
      ({ code, distance, rounds, noise }) => ({ code, distance, rounds, noise })],
    ['fault_analysis', 'Flag-qubit hook-error propagation', 'Enumerate every single-qubit fault in a Chao–Reichardt flagged syndrome extraction circuit.', [],
      () => ({ data_qubits: [0, 1, 2, 3], flag_bits: [1], circuit: { qubits: 6, clbits: 2, ops: [
        { gate: 'cx', qubits: [4, 0] }, { gate: 'cx', qubits: [4, 5] }, { gate: 'cx', qubits: [4, 1] },
        { gate: 'cx', qubits: [4, 2] }, { gate: 'cx', qubits: [4, 5] }, { gate: 'cx', qubits: [4, 3] },
        { gate: 'measure', qubits: [4], clbits: [0] }, { gate: 'measure', qubits: [5], clbits: [1] }] } })],
    ['lattice_surgery', 'Logical lattice surgery (XX / ZZ / CNOT)', 'Simulate fault-tolerant surface-code patch merge & split operations for logical XX, ZZ or CNOT.',
      [select('op', 'Logical operation', 'xx', [
        ['xx', 'Logical XX parity merge/split'],
        ['zz', 'Logical ZZ parity merge/split'],
        ['cnot', 'Logical lattice-surgery CNOT'],
      ]), rounds, number('shots', 'Shots', 50, 10, 500)],
      ({ op, rounds, shots }) => ({ operation: op, rounds, shots })],
    ['bosonic_code', 'Bosonic QEC codes (Cat / GKP / Binomial)', 'Evaluate continuous-variable bosonic codes under cavity photon loss with Fock-space cutoff convergence checks.',
      [select('code', 'Bosonic code family', 'cat', [
        ['cat', 'Schrödinger Cat code (biased-noise Kerr/dissipative)'],
        ['gkp', 'GKP Grid code (Gottesman–Kitaev–Preskill)'],
        ['binomial', 'Binomial kitten code'],
      ]), number('loss', 'Photon loss rate', 0.02, 0.001, 0.2, 0.005), number('shots', 'Monte Carlo shots', 500, 100, 4000, 100)],
      ({ code, loss, shots }) => ({ code, loss, shots })],
    ['cultivation', 'Magic-state cultivation (Gidney et al.)', 'Simulate post-selected T-state cultivation in the Steane code with full single-fault accounting.',
      [number('shots', 'Cultivation attempts', 30, 10, 200), number('checks', 'Verification check rounds', 1, 1, 3)],
      ({ shots, checks }) => ({ shots, checks })],
    ['magic_states', 'Magic-state distillation factory schedule', 'Design multi-level 15-to-1 distillation factories and verify physical qubit overhead for target T-gate fidelity.',
      [number('inputErr', 'Physical T injection error', 0.001, 0.0001, 0.01, 0.0001),
        number('tCount', 'Total logical T count', 500, 10, 10000000), number('factories', 'Parallel factories', 4, 1, 32)],
      ({ inputErr, tCount, factories }) => ({ input_error: inputErr, target_error: 1e-10, t_count: tCount, factories, distance: 15 })],
    ['resource_estimate', 'Surface-code physical resource estimate', 'Compute code distance, physical qubits and wall-clock runtime from logical qubit and T-gate counts.',
      [number('logical', 'Logical qubits', 100, 1, 10000), number('tCount', 'T-gate count', 1000000, 1, 1000000000),
        number('error', 'Physical error rate', 0.001, 0.000001, 0.009, 0.000001)],
      ({ logical, tCount, error }) => ({ logical_qubits: logical, t_count: tCount, physical_error: error })],
    ['ft_estimate', 'Fault-tolerant architecture sensitivity', 'Estimate physical cost and sensitivity derivatives for custom fault-tolerant quantum algorithm counts.',
      [number('qubits', 'Logical qubits', 100, 2, 10000), number('t', 'T-gates', 1000000, 100, 1000000000), number('depth', 'Logical depth', 100000, 100, 100000000)],
      ({ qubits, t, depth }) => ({ logical_counts: { qubits, t, depth } })],
    ['logical_placement', 'Logical qubit tile & routing placement', 'Optimize logical patch placement on a 2D surface-code floorplan so joint lattice-surgery measurements run in parallel.',
      [number('steps', 'Placement optimization steps', 40, 10, 200)],
      ({ steps }, circuit) => ({ steps, circuit: circuit.qubits >= 3 ? circuit : { qubits: 4, ops: [{ gate: 'cx', qubits: [0, 3] }, { gate: 'cx', qubits: [1, 2] }, { gate: 'cx', qubits: [0, 3] }] } }), true],
  ]],

  ['networks', 'Quantum networks & cryptography', [
    ['protocols', 'Quantum cryptography & protocol suite (6 protocols)', 'Analyze Decoy-state QKD, MDI-QKD, Quantum Secret Sharing, Blind Quantum Computing, Authentication or full PQC/QKD Stack.',
      [select('protocol', 'Cryptographic protocol', 'decoy_qkd', [
        ['decoy_qkd', 'Decoy-state BB84 fiber QKD link budget'],
        ['mdi_qkd', 'Measurement-Device-Independent (MDI-QKD)'],
        ['secret_sharing', 'Quantum Secret Sharing (GHZ/Hillery)'],
        ['blind_computation', 'Universal Blind Quantum Computing (UBQC)'],
        ['authentication', 'Quantum Message Authentication'],
        ['stack', 'Full Quantum-Safe + PQC Network Stack'],
      ]), number('distance', 'Fiber distance (km)', 40, 0, 250),
        number('efficiency', 'Detector efficiency', 0.1, 0.001, 1, 0.001)],
      ({ protocol, distance, efficiency }) => protocol === 'decoy_qkd'
        ? { protocol, distance_km: distance, detector_efficiency: efficiency, dark_count: 1e-6, misalignment: 0.015 }
        : protocol === 'mdi_qkd' ? { protocol, distance_km: distance } : { protocol }],
    ['distribute_circuit', 'Distributed multi-QPU circuit partitioning', 'Partition gates across networked QPUs and schedule remote Bell-pair teleported CNOTs.',
      [number('processors', 'Logical QPUs', 2, 2, 6)], ({ processors }, circuit) => {
        if (processors > circuit.qubits) throw new Error('Select at most one processor per circuit wire.');
        return { processors, circuit };
      }, true],
    ['repeater_chain', 'Entanglement repeater chain', 'Model elementary link generation, entanglement swapping, BBPSSW purification and quantum memory decoherence.',
      [number('links', 'Elementary links', 4, 2, 16), number('length', 'Total distance (km)', 80, 1, 500),
        number('fidelity', 'Elementary link fidelity', 0.98, 0.5, 1, 0.001)],
      ({ links, length, fidelity }) => ({ links, total_km: length, link_fidelity: fidelity, purification_rounds: 1, memory_seconds: 5 })],
    ['distributed_qec', 'Distributed QEC encoded Bell pairs', 'Compute logical Bell-pair error rate across noisy photonic interconnects between two fault-tolerant modules.',
      [number('err', 'Physical Bell-pair error', 0.05, 0.001, 0.2, 0.005), distance],
      ({ err, distance }) => ({ pair_error: err, distance })],
    ['network_route', 'Quantum network entanglement routing', 'Find optimal multi-hop entanglement distribution path by end-to-end fidelity, rate or hop count.',
      [select('metric', 'Routing objective', 'fidelity', [['fidelity', 'Highest end-to-end fidelity'], ['rate', 'Highest ebit rate'], ['hops', 'Fewest repeater hops']])],
      ({ metric }) => ({ from: 'a', to: 'd', metric, links: [
        { from: 'a', to: 'b', fidelity: 0.99, rate: 800 }, { from: 'b', to: 'd', fidelity: 0.99, rate: 750 },
        { from: 'a', to: 'c', fidelity: 0.96, rate: 1400 }, { from: 'c', to: 'd', fidelity: 0.97, rate: 1300 },
        { from: 'a', to: 'd', fidelity: 0.80, rate: 2500 }] })],
  ]],

  ['chemistry', 'Quantum chemistry & materials', [
    ['molecule', 'Electronic structure (7 benchmark molecules)', 'First-principles Gaussian integrals (STO-3G / 6-31G), Hartree–Fock, analytic forces, Full-CI reference, active space & Z₂ tapering.',
      [molSelect, basisSelect, mappingSelect, number('scale', 'Geometry scale factor', 1.0, 0.6, 2.5, 0.05)],
      ({ molecule, basis, mapping, scale }) => {
        const m = MOL_PRESETS[molecule];
        return { atoms: m.atoms(scale), charge: m.charge, basis, mapping, states: 2, gradient: true,
          ...(m.frozen ? { frozen_orbitals: m.frozen } : {}) };
      }],
    ['molecule_file', 'Import XYZ / SDF geometry (H through F)', 'Parse arbitrary XYZ or V2000 SDF molecular coordinates (elements H, He, Li, Be, B, C, N, O, F) and build the qubit Hamiltonian.',
      [json('geometry', 'XYZ or SDF coordinates', '2\nHydrogen\nH 0 0 0\nH 0 0 0.7414'), basisSelect],
      ({ geometry, basis }) => ({ text: geometry, basis, hamiltonian: true })],
    ['molecular_vqe', 'Molecular VQE (UCCSD / ADAPT-VQE / Excited Deflation)', 'Run chemically inspired UCCSD, iterative ADAPT-VQE or excited-state VQE deflation against exact Full CI.',
      [select('molecule', 'Molecule', 'h2', [
        ['h2', 'H₂ (0.7414 Å)'], ['heh', 'HeH⁺ (0.774 Å)'], ['lih', 'LiH (1.595 Å · 1 frozen core)'],
      ]),
        select('method', 'VQE algorithm', 'uccsd', [
          ['uccsd', 'UCCSD (Unitary Coupled Cluster)'],
          ['adapt', 'ADAPT-VQE (Grimsley et al., adaptive operator pool)'],
          ['deflation', 'VQE Excited States by Orthogonality Deflation'],
        ]),
        number('scale', 'Bond stretch scale', 1.0, 0.7, 2.2, 0.05)],
      ({ molecule, method, scale }) => {
        const m = MOL_PRESETS[molecule];
        return { atoms: m.atoms(scale), charge: m.charge, method, ...(m.frozen ? { frozen_orbitals: m.frozen } : {}) };
      }],
    ['potential_curve', 'Potential-energy dissociation curve (PES)', 'Sweep bond distance and compare Hartree–Fock, variational VQE and exact Full CI across dissociation.',
      [select('molecule', 'Diatomic molecule', 'h2', [
        ['h2', 'H₂ (0.5 – 2.2 Å)'], ['heh', 'HeH⁺ (0.5 – 2.2 Å)'], ['lih', 'LiH (1.0 – 3.0 Å)'],
      ]), number('points', 'Geometry points', 7, 3, 17)],
      ({ molecule, points }) => {
        if (molecule === 'heh') return { atoms: [['He', 0, 0, 0], ['H', 0, 0, 0.774]], charge: 1,
          distances: Array.from({ length: points }, (_, i) => +(0.5 + i * 1.7 / (points - 1)).toFixed(3)) };
        if (molecule === 'lih') return { atoms: [['Li', 0, 0, 0], ['H', 0, 0, 1.595]], frozen_orbitals: 1,
          distances: Array.from({ length: points }, (_, i) => +(1.0 + i * 2.0 / (points - 1)).toFixed(3)) };
        return { atoms: atomsH2(0.74), distances: Array.from({ length: points }, (_, i) => +(0.5 + i * 1.5 / (points - 1)).toFixed(3)) };
      }],
    ['geometry_optimize', 'Molecular geometry optimization', 'Relax interatomic bond coordinates to minimum ground-state energy using analytic Hartree–Fock forces.',
      [select('molecule', 'Molecule', 'h2', [
        ['h2', 'H₂ (starting stretched)'], ['heh', 'HeH⁺ (starting stretched)'], ['lih', 'LiH (starting stretched)'],
      ]), number('initial', 'Initial bond distance (Å)', 0.95, 0.5, 2.6, 0.05)],
      ({ molecule, initial }) => {
        if (molecule === 'heh') return { atoms: [['He', 0, 0, 0], ['H', 0, 0, initial]], charge: 1 };
        if (molecule === 'lih') return { atoms: [['Li', 0, 0, 0], ['H', 0, 0, Math.max(1.1, initial)]] };
        return { atoms: atomsH2(initial) };
      }],
    ['reaction_energy', 'Balanced chemical reaction thermochemistry', 'Compute reaction enthalpy (Hartree & kJ/mol) with propagated shot-noise 95% confidence intervals.',
      [select('rxn', 'Balanced reaction', 'h2_dissoc', [
        ['h2_dissoc', 'H₂ ⇌ 2 H (covalent bond dissociation)'],
        ['lih_dissoc', 'LiH ⇌ Li + H (heteronuclear dissociation)'],
        ['lih_exch', 'LiH + H ⇌ Li + H₂ (hydrogen abstraction)'],
      ]), separation],
      ({ rxn, separation }) => {
        if (rxn === 'lih_dissoc') return { species: [
          { name: 'LiH', coefficient: 1, atoms: [['Li', 0, 0, 0], ['H', 0, 0, 1.5949]] },
          { name: 'Li', coefficient: -1, atoms: [['Li', 0, 0, 0]] },
          { name: 'H', coefficient: -1, atoms: [['H', 0, 0, 0]] }] };
        if (rxn === 'lih_exch') return { species: [
          { name: 'LiH', coefficient: -1, atoms: [['Li', 0, 0, 0], ['H', 0, 0, 1.5949]] },
          { name: 'H', coefficient: -1, atoms: [['H', 0, 0, 0]] },
          { name: 'Li', coefficient: 1, atoms: [['Li', 0, 0, 0]] },
          { name: 'H2', coefficient: 1, atoms: atomsH2(0.7414) }] };
        return { species: [
          { name: 'H2', coefficient: 1, atoms: atomsH2(separation) },
          { name: 'H', coefficient: -2, atoms: [['H', 0, 0, 0]] }] };
      }],
  ]],

  ['qml_industry', 'QML, optimization & industry benchmarks', [
    ['qml_study', '15 Quantum vs Classical ML studies', 'Run any of the 15 matched peer-reviewed QML benchmarks against equal-budget classical baselines over multiple seeds.',
      [select('study', 'Matched QML benchmark (15 available)', 'timeseries', QML_STUDIES), number('seeds', 'Random seeds', 2, 2, 5)],
      ({ study, seeds }) => ({ study, seeds })],
    ['variational_study', 'Variational diagnostics (ADAPT / Shot-Adaptive / QNTK)', 'Inspect ADAPT ansatz growth, Rosalin shot-adaptive descent, or Quantum Neural Tangent Kernel + Fubini–Study QGT.',
      [select('study', 'Variational diagnostic', 'adapt', [
        ['adapt', 'ADAPT-VQE dynamic operator growth'],
        ['shot_adaptive', 'Shot-adaptive stochastic gradient descent'],
        ['tangent_kernel', 'Quantum Neural Tangent Kernel (QNTK) & QGT'],
      ])],
      ({ study }) => ({ study })],
    ['barren_plateau', 'Barren plateau gradient-variance scaling', 'Measure exponential vanishing of cost-gradient variance Var(∂θE) as circuit width increases (McClean et al.).',
      [number('layers', 'Circuit depth layers', 4, 1, 8), number('samples', 'Random parameter draws', 40, 15, 120)],
      ({ layers, samples }) => ({ qubits: [2, 4, 6], layers, samples })],
    ['quantum_model', 'Quantum neural architectures (5 models)', 'Train QCNN, QRNN, QGNN, Quantum Transformer or Transfer models against matched classical baselines.',
      [select('model', 'Quantum architecture', 'qcnn', [
        ['qcnn', 'QCNN — Quantum Convolutional Neural Network'],
        ['qrnn', 'QRNN — Quantum Recurrent Neural Network'],
        ['qgnn', 'QGNN — Quantum Graph Neural Network'],
        ['qtransformer', 'Quantum Self-Attention Transformer'],
        ['transfer', 'Hybrid Quantum-Classical Transfer Model'],
      ]), number('qubits', 'Qubits', 4, 2, 5), number('iterations', 'Training iterations', 20, 5, 60)],
      ({ model, qubits, iterations }) => ({ model, qubits, iterations })],
    ['quantum_kernel', 'Quantum kernel SVM & alignment', 'Compute fidelity kernel matrix, PSD repair, target alignment and test accuracy vs classical RBF SVM.',
      [select('kernel', 'Kernel family', 'fidelity', [['fidelity', 'Quantum fidelity kernel |⟨φ(x)|φ(x′)⟩|²'], ['projected', 'Projected 1-RDM quantum kernel (Huang et al.)']])],
      ({ kernel }) => ({ kernel, x: [[0, 0], [0, 1], [1, 0], [1, 1], [0.1, 0.1], [0.1, 0.9], [0.9, 0.1], [0.9, 0.9], [0.05, 0.2], [0.2, 0.95], [0.95, 0.15], [0.8, 0.85]], y: [0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0] })],
    ['ansatz_analysis', 'Ansatz expressibility & entangling power (Sim et al.)', 'Compare KL-divergence Haar expressibility and Meyer–Wallach entangling capability across circuit templates.',
      [number('qubits', 'Qubits', 3, 2, 5), number('layers', 'Layers', 2, 1, 4), number('samples', 'Haar samples', 150, 40, 500)],
      ({ qubits, layers, samples }) => ({ qubits, layers, samples })],
    ['gradient_methods', 'Quantum gradient estimators (Shift / Adjoint / SPSA)', 'Verify agreement and shot-cost scaling across Parameter-Shift, Adjoint, Finite-Difference and SPSA.',
      [number('err', 'Target gradient error', 0.05, 0.005, 0.2, 0.005)],
      ({ err }) => ({ circuit: { qubits: 2, ops: [{ gate: 'ry', qubits: [0], params: [0.4] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'rz', qubits: [1], params: [0.9] }, { gate: 'crx', qubits: [0, 1], params: [0.7] }] }, observable: { ZZ: 1, XI: 0.5 }, target_error: err, spsa: true })],
    ['symbolic_gradient', 'Nonlinear symbolic circuit differentiation', 'Differentiate a circuit whose gate angles are nonlinear expressions of shared symbols (2t+π/8, sin²(t)).',
      [number('t', 'Parameter t', 0.4, -3.14, 3.14, 0.05), number('w', 'Parameter w', 0.7, -3.14, 3.14, 0.05)],
      ({ t, w }) => ({ circuit: { qubits: 2, ops: [{ gate: 'rx', qubits: [0], params: ['2*t + pi/8'] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'crz', qubits: [0, 1], params: ['t*w'] }, { gate: 'ry', qubits: [1], params: ['sin(t)^2'] }] }, bind: { t, w }, observable: [['ZZ', 1], ['XI', 0.5]] })],
    ['industry_benchmark', '37 Industry combinatorial QUBO benchmarks', 'Compare exact classical baselines against quantum QUBO routes on held-out Energy, Finance, Logistics, Telecom & Healthcare problems.',
      [select('useCase', 'Industry problem (37 available)', 'unit_commitment', INDUSTRY_CASES),
        number('instances', 'Held-out instances', 3, 2, 8), number('sweeps', 'Annealing sweeps', 50, 20, 200)],
      ({ useCase, instances, sweeps }) => ({ use_case: useCase, instances, sweeps })],
    ['risk_benchmark', 'Quantitative finance amplitude-estimation benchmarks', 'Compare Quantum Amplitude Estimation oracle complexity against Monte Carlo on 5 financial risk/pricing tasks.',
      [select('useCase', 'Financial risk task', 'derivative_pricing', [
        ['derivative_pricing', 'European / Barrier Derivative Pricing'],
        ['market_var', 'Portfolio Market Value-at-Risk (VaR)'],
        ['counterparty_exposure', 'Counterparty Credit Exposure (CVA)'],
        ['catastrophe_tail', 'Insurance Catastrophe Tail Risk'],
        ['reserve_estimate', 'Actuarial Reserve Estimation'],
      ]), number('instances', 'Instances', 3, 2, 8), number('depth', 'QAE depth', 4, 2, 6)],
      ({ useCase, instances, depth }) => ({ use_case: useCase, instances, depth })],
    ['control_benchmark', '11 Continuous physics & engineering control benchmarks', 'Compare hybrid QUBO continuous design search against classical optimization across 11 engineering tasks.',
      [select('useCase', 'Engineering control problem', 'building_energy', [
        ['building_energy', 'Building HVAC energy optimization'],
        ['radiotherapy', 'IMRT radiotherapy beam dosing'],
        ['process_recipe', 'Semiconductor process recipe tuning'],
        ['drug_formulation', 'Pharmaceutical excipient formulation'],
        ['mineral_processing', 'Mineral flotation recovery control'],
        ['power_flow', 'AC optimal power-flow dispatch'],
        ['water_distribution', 'Municipal water pressure control'],
        ['data_center_cooling', 'Data-center thermal cooling control'],
        ['composite_layup', 'Aerospace composite fiber layup'],
        ['conformer_search', 'Molecular conformer dihedral search'],
        ['history_matching', 'Reservoir geophysical history matching'],
      ]), number('instances', 'Instances', 2, 1, 6), number('evals', 'Evaluations budget', 60, 20, 200)],
      ({ useCase, instances, evals }) => ({ use_case: useCase, instances, evaluations: evals })],
    ['field_benchmark', 'PDE & inverse-field solvers (Flow / Seismic)', 'Compare QSVT polynomial matrix inversion against adjoint and finite-difference PDE solvers.',
      [select('useCase', 'Physical field PDE', 'engine_flow', [
        ['engine_flow', 'Turbomachinery compressible flow field'],
        ['seismic_inversion', 'Full-waveform seismic velocity inversion'],
      ]), number('size', 'Grid dimension', 8, 4, 16), number('instances', 'Instances', 2, 1, 6)],
      ({ useCase, size, instances }) => ({ use_case: useCase, size, instances })],
    ['ml_benchmark', '13 Domain-specific QML industry benchmarks', 'Evaluate quantum kernel models against tuned classical baselines on 13 realistic industry datasets.',
      [select('kase', 'Industry dataset (13 available)', 'credit_risk', ML_BENCH_CASES)],
      ({ kase }) => ({ case: kase })],
  ]],

  ['representations', 'Representations, hardware & assurance', [
    ['mps_run', 'Matrix-product state (MPS) tensor simulator', 'Simulate with bounded bond dimension χ and inspect discarded weight and exactness certification.',
      [number('bond', 'Maximum bond dimension χ', 16, 1, 64), shots, seed],
      ({ bond, shots, seed }, circuit) => ({ circuit, max_bond: bond, shots, seed }), true],
    ['stabilizer', 'Clifford stabilizer tableau simulator', 'Aaronson–Gottesman tableau simulation (supports up to 4096 Clifford qubits; refuses non-Clifford gates).',
      [shots, seed], ({ shots, seed }, circuit) => ({ circuit, shots, seed, ...(circuit.qubits > 1 && { cut: 1 }) }), true],
    ['decision_diagram', 'Quantum decision diagram (QMDD)', 'Simulate circuits in a weighted decision diagram with dynamic variable reordering and node-compression stats.', [],
      (_, circuit) => ({ circuit }), true],
    ['pauli_propagation', 'Heisenberg Pauli propagation', 'Back-propagate Pauli observables through a circuit in the Heisenberg picture with truncation accounting.', [],
      (_, circuit) => ({ circuit, observable: [{ pauli: 'I'.repeat(Math.max(0, circuit.qubits - 1)) + 'Z', coefficient: 1 }] }), true],
    ['magic_analysis', 'Magic monotones & stabilizer rank', 'Compute stabilizer Rényi entropy M₂, stabilizer norm and Clifford+T simulation hardness bounds.', [],
      (_, circuit) => ({ circuit }), true],
    ['circuit_cut', 'Wire-cutting circuit knitting', 'Cut a multi-qubit circuit into smaller hardware fragments with exact quasi-probability recombination overhead.', [],
      () => ({ cut_qubit: 1, cut_after_operation: 2, circuit: { qubits: 3, ops: [
        { gate: 'ry', qubits: [0], params: [0.7] }, { gate: 'cx', qubits: [0, 1] },
        { gate: 'ry', qubits: [1], params: [0.4] }, { gate: 'cx', qubits: [1, 2] }] } })],
    ['tensor_network', 'Tensor-network contraction & amplitude', 'Plan contraction tree width/FLOPs and verify exact contracted amplitude against the dense statevector.', [],
      (_, circuit) => ({ circuit, amplitude: '0'.repeat(circuit.qubits), expectation: true }), true],
    ['exact_or_approximate', 'Exact vs Approximate vs Sampled audit', 'Run one circuit on every simulator backend and certify whether every reported error bound actually holds.',
      [number('qubits', 'Qubits', 4, 2, 6), number('depth', 'Random circuit depth', 16, 4, 40), seed],
      ({ qubits, depth, seed }) => ({ qubits, depth, bonds: [2, 4, 8], seed })],
    ['capability_check', 'Hardware ISA & calibration preflight (7 real QPUs)', 'Validate circuit basis gates, qubit width and calibration freshness against IBM, Google, Rigetti, Quantinuum, IonQ or QuEra profiles.',
      [select('preset', 'Hardware QPU profile', 'ibm_heron', Object.entries(DEVICE_PROFILES).map(([k, v]) => [k, v.label])),
        json('device', 'Custom device profile JSON (used when Custom selected)', '{"qubits":5,"basis_gates":["id","h","x","rz","sx","cx"],"feed_forward":false,"calibrated_at":0}')],
      ({ preset, device }, circuit) => {
        const parsed = preset !== 'custom' && DEVICE_PROFILES[preset]?.device
          ? DEVICE_PROFILES[preset].device
          : JSON.parse(device);
        if (!parsed || !Number.isInteger(parsed.qubits) || parsed.qubits < 1 || parsed.qubits > 512 ||
          !Array.isArray(parsed.basis_gates) || parsed.basis_gates.length > 128 || !parsed.basis_gates.every(g => typeof g === 'string')) {
          throw new Error('A device needs 1–512 qubits and a basis-gate list.');
        }
        return { device: parsed, now_epoch_seconds: Math.floor(Date.now() / 1000), circuit };
      }, true],
    ['calibration', 'Device calibration snapshot & digital twin', 'Generate a synthetic calibrated hardware twin or ingest a provider properties JSON document.',
      [select('action', 'Calibration mode', 'fake', [
        ['fake', 'Generate realistic 5-qubit calibrated hardware twin'],
        ['ingest', 'Ingest custom provider calibration JSON below'],
      ]), json('document', 'Provider properties JSON (for ingest mode)', '')],
      ({ action, document }) => action === 'fake'
        ? { action: 'fake', shape: 'line', qubits: 5, seed: 7 }
        : { action: 'ingest', document: JSON.parse(document) }],
    ['cost_preflight', 'Shot & spend-cap tariff preflight', 'Compare estimated execution spend across multi-vendor QPU tariffs against an explicit budget cap.',
      [number('shots', 'Planned shots', 2000, 1, 1000000), number('cap', 'Spend cap ($)', 50, 1, 10000)],
      ({ shots, cap }) => ({ today: new Date().toISOString().slice(0, 10), shots, spend_cap: cap, tariffs: [
        { provider: 'IBM', device: 'IBM-Heron-r2', per_shot: 0.0015, per_task: 0.30, read: '2026-01-15', source: 'cloud tariff', queue_minutes: 5 },
        { provider: 'Quantinuum', device: 'Quantinuum-H2-1', per_shot: 0.006, per_task: 0.50, read: '2026-01-15', source: 'cloud tariff', queue_minutes: 12 },
        { provider: 'IonQ', device: 'IonQ-Forte', per_shot: 0.003, per_task: 0.30, read: '2026-01-15', source: 'cloud tariff', queue_minutes: 8 },
        { provider: 'Rigetti', device: 'Rigetti-Ankaa-3', per_shot: 0.0009, per_task: 0.30, read: '2026-01-15', source: 'cloud tariff', queue_minutes: 3 }] })],
    ['backend_choice', 'Multi-vendor QPU selector', 'Rank available IBM, Quantinuum, IonQ and Rigetti backends by cost or queue time with explicit refusal reasons.',
      [select('prefer', 'Optimization priority', 'cheapest', [['cheapest', 'Lowest total spend'], ['fastest', 'Shortest queue wait']]),
        number('shots', 'Shots', 2000, 100, 100000), number('cap', 'Max spend ($)', 25, 1, 5000)],
      ({ prefer, shots, cap }, circuit) => {
        const now = Math.floor(Date.now() / 1000) - 3600;
        const today = new Date().toISOString().slice(0, 10);
        return { circuit, shots, prefer, today, budget: { max_spend: cap },
          devices: [
            { name: 'IBM-Heron-r2', qubits: 156, basis: ['rz', 'sx', 'x', 'cx', 'cz'], calibrated_at: now },
            { name: 'Quantinuum-H2-1', qubits: 56, basis: ['rz', 'rx', 'ry', 'rzz', 'cx'], calibrated_at: now },
            { name: 'IonQ-Forte', qubits: 36, basis: ['rx', 'ry', 'rz', 'rxx', 'cx'], calibrated_at: now },
            { name: 'Rigetti-Ankaa-3', qubits: 84, basis: ['rx', 'rz', 'cz'], calibrated_at: now },
          ],
          tariffs: [
            { provider: 'IBM', device: 'IBM-Heron-r2', per_shot: 0.0015, per_task: 0.30, read: today, source: 'cloud', queue_minutes: 5 },
            { provider: 'Quantinuum', device: 'Quantinuum-H2-1', per_shot: 0.006, per_task: 0.50, read: today, source: 'cloud', queue_minutes: 12 },
            { provider: 'IonQ', device: 'IonQ-Forte', per_shot: 0.003, per_task: 0.30, read: today, source: 'cloud', queue_minutes: 8 },
            { provider: 'Rigetti', device: 'Rigetti-Ankaa-3', per_shot: 0.0009, per_task: 0.30, read: today, source: 'cloud', queue_minutes: 3 },
          ] };
      }, true],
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
