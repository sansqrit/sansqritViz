/**
 * public/app/docs/quantum3d_platform_articles.js — Part 21 of the Tutorials & Complete Handbook:
 *   24 detailed, example-driven guides covering every tab of the 3D Quantum & Atomic Lab
 *   (#/quantum3d), Scientist Campaigns & Sweeps, Full-Environment REST API v1, Offline Swagger UI,
 *   OAuth 2.0 (Client Credentials, PKCE, Refresh Rotation, Introspect/Revoke), Scoped Tokens,
 *   and Streamable HTTP / Stdio MCP for connecting external LLMs and autonomous research agents.
 */

const art = (id, sub, title, analogy, body, opts = {}) => ({
  id,
  section: '21. 3D Quantum Lab, API, OAuth & MCP',
  sub,
  title,
  kidAnalogy: analogy,
  body,
  diagram: opts.diagram || 'arch_overview',
  route: opts.route || 'quantum3d',
  lessonId: null,
  tryIt: opts.tryIt || null,
  sourceDoc: opts.sourceDoc || 'docs/QUANTUM3D_API_MCP_GUIDE.md',
});

export const QUANTUM3D_PLATFORM_ARTICLES = [
  // ═══════════════════════════════════════════════════════════════════════════
  // A. 3D QUANTUM LAB OVERVIEW & RESEARCH STUDIO (5 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'q3d-01-overview',
    '3D Lab & Research Studio',
    'Complete Guide to the 3D Quantum & Atomic Lab (#/quantum3d)',
    'Think of the 3D Quantum & Atomic Lab as an entire university physics department inside one browser tab: an optics bench, a chemistry lab, a cryostat calibration rack, and an automated sweep cluster all wired to one native Rust solver.',
    `## 1. What the 3D Quantum & Atomic Lab Does
The **3D Quantum & Atomic Lab** (\`#/quantum3d\`) unites real-time WebGL2 3D physics rendering with exact numerical calculations executed on Sansqrit Visual's zero-dependency **native Rust engine** (\`sqv-engine\`). Unlike static textbook figures, every control updates live wavefunctions, density matrices, Bloch trajectories, molecular orbitals, and hardware error budgets directly from physical equations.

## 2. Which Tab Should You Use? (Decision Matrix)
| Tab | Best For | Backing Solver | Key Outputs |
|---|---|---|---|
| **Research Studio** | Step-by-step circuit snapshots, partial trace, 22 Lindblad models, tamper-evident provenance | Native Rust (\`statevector\`, \`sample\`, \`density\`, \`open_system\`) | Bloch sphere, 4×4 subsystem matrix, QASM 3, HTML/SVG/CSV/JSON |
| **Advanced Studies** | Running any of **112 curated native Rust workflows** across 11 domains + Raw JSON override | Native Rust (112 operations) | Tables, heatmaps, SVG plots, Parquet, JSON |
| **Campaigns & Sweeps** | Multi-point parameter sweeps, arbitrary Pauli Hamiltonians, 95% CI stats, LaTeX/BibTeX | Native Rust multi-run orchestrator | Linear/Log SVG, LaTeX, BibTeX, Python repro |
| **Atoms & Orbitals** | 118 elements, 16 orbital superpositions, Fresnel glass harmonics, Zeeman splitting | Exact hydrogenic \`ψ(n,ℓ,m)\` + WebGL2 GPU morph | 3D orbital cloud, 2D slice, radial \`P(r)\`, Grotrian |
| **Bonding & MD** | 20 molecules, 8 animated chemical reactions, Langevin thermostat Velocity-Verlet MD | Exact Slater overlap + Morse MD | 3D LCAO cloud, 2D ESP slice, force \`F(R)\` |
| **Gate Bench** | 24 flagship 3D circuits, 19 real 2024–2026 QPU profiles, clickable 3D gate editing | Exact statevector + noisy density metrics | 3D optical bench, Q-Sphere, State City, OpenQASM |
| **Calibration & TDSE** | 8 pulse/DD sequences (Hahn/CPMG/XY-4), 14 FFT TDSE potentials, 12 Wigner 3D states | RK4 Lindblad 9-spin + 128-pt Radix-2 FFT | 3D Bloch glass, spacetime carpet, Wigner relief |
| **Scale Explorer** | Continuous logarithmic zoom from \`1 m\` cryostat down to \`10⁻³⁵ m\` Planck foam | WebGL2 procedural 3D scenes | Multi-scale energy and length reference |

## 3. Recommended Scientist Workflow
1. **Build intuition visually** in **Gate Bench**, **Atoms & Orbitals**, or **Calibration & TDSE**.
2. **Verify exact numbers & provenance** in **Research Studio** (every checkpoint is SHA-256 hashed).
3. **Run specialized domain benchmarks** (QEC, Chemistry, QML, Compilers) in **Advanced Studies**.
4. **Produce publishable curves & tables** in **Campaigns & Sweeps**, exporting LaTeX, BibTeX, and Python scripts.
5. **Automate at scale** using the **REST API**, **OAuth 2.0**, **Swagger UI**, or **Streamable HTTP MCP**!`,
    { diagram: 'arch_overview', route: 'quantum3d', tryIt: 'Open 3D Quantum Lab (#/quantum3d) and click through all 8 tabs in the top ribbon to see each specialized workspace.' },
  ),

  art(
    'q3d-02-research-studio',
    '3D Lab & Research Studio',
    'Research Studio: 46 Circuit Templates, 32 Unitary Gates & Ordered Checkpoints',
    'Imagine filming a quantum computation in slow motion so you can pause after every single gate and measure the exact statevector, Bloch vector, and correlations before the next gate fires.',
    `## 1. What Research Studio Computes
In **Circuit state snapshots** mode, Research Studio validates your unitary circuit (up to 6 qubits, 64 gates, 8,192 shots), exports canonical **OpenQASM 3.0**, and calls the native Rust \`statevector\` kernel at **every gate index** \`0, 1, …, M\`. It then runs seeded \`sample\` shots on the final state and, whenever Noise probability \`> 0\`, executes a separate noisy \`density\` solve under your chosen Kraus channel.

## 2. Step-by-Step: Loading, Filtering & Editing Circuits
1. Open **3D Quantum Lab → Research Studio** (\`#/quantum3d\`).
2. Keep **Workflow** set to **Circuit state snapshots**.
3. Use **Filter templates** to search across **46 peer-reviewed circuits** grouped into 4 categories:
   - *Entanglement & Non-Locality* (16): Bell \`|Φ±⟩, |Ψ±⟩\`, GHZ 3–5q, W 3–4q, Dicke \`|D⁴₂⟩\`, 1D/2D Cluster states, Mermin–Bell, CHSH.
   - *Quantum Algorithms* (13): Deutsch–Jozsa, Bernstein–Vazirani 4–5q, Simon, Grover 2–3q, QFT 3–4q, IQFT, QPE, Coined Walk, Swap & Hadamard Tests.
   - *Communication, Arithmetic & QEC* (8): Superdense coding, Teleportation, Entanglement Swapping, 4q Ripple-Carry Adder, 3q Bit/Phase-Flip, \`[[4,2,2]]\` Iceberg, \`[[5,1,3]]\` Laflamme.
   - *Variational, Chemistry & Many-Body* (9): VQE H₂ UCCSD, VQE HEA-4q, QAOA Ring & Sherrington–Kirkpatrick, TFIM Ising, Heisenberg XXX, XY exchange, Random Circuit Sampling, QCNN.
4. Add or edit any of **32 native unitary gates** (\`H, X, Y, Z, SX, SXDG, S, SDG, T, TDG, RX, RY, RZ, P, U, CX, CY, CZ, CH, SWAP, ISWAP, CP, CRX, CRY, CRZ, RXX, RYY, RZZ, RZX, CCX, CSWAP\`) or paste OpenQASM 3 under **Import OpenQASM 3**.
5. Click **Run experiment**, then drag the **Checkpoint timeline** slider or click **Play** to watch the 3D Bloch sphere and probability table update gate-by-gate. Use **\`+X\`**, **\`+Y\`**, **\`+Z\`**, and **\`Reset camera\`** to inspect Bloch orientation cleanly.

## 3. Concrete Example: Verifying Grover 2-Qubit Search
Select **Grover 2-qubit search · |11⟩ (1 round)**, set Noise to \`0\`, and click **Run experiment**.
- At **Checkpoint 2** (after \`H 0; H 1\`), all 4 basis states have probability \`0.25\` and Bloch vector \`(+1, 0, 0)\`.
- At **Checkpoint 3** (after the \`CZ\` oracle), probabilities remain \`0.25\` while \`|11⟩\` flips phase to \`−0.5\`.
- At **Checkpoint 12** (after the diffuser), \`|11⟩\` reaches **probability \`1.00000\`**!`,
    { diagram: 'bell_circuit', route: 'quantum3d', tryIt: 'In Research Studio, type "QAOA" in Filter templates, load "QAOA MaxCut · 4-node ring", run it, and scrub checkpoints 0 through 12.' },
  ),

  art(
    'q3d-03-partial-trace',
    '3D Lab & Research Studio',
    'Inspecting Entanglement: 1-Qubit Bloch, 2-Qubit Partial Trace (Subsystem 2q) & ZZ Correlations',
    'Looking at only one qubit of an entangled pair is like reading every second word of a secret message: the individual qubit looks completely random (purity 0.5), while the 2-qubit subsystem reveals the hidden correlation.',
    `## 1. Why Partial Trace Matters for Scientists
A single qubit's reduced density matrix \`ρ_i = Tr_{≠i}(|ψ⟩⟨ψ|)\` tells you whether qubit \`i\` is entangled with the rest of the register (purity \`Tr(ρ_i²) < 1\`, Bloch radius \`|r| < 1\`). However, for 3- to 6-qubit systems, scientists need to know **how pairs of qubits share entanglement**—whether tracing out the remaining wires leaves a **pure entangled pair**, a **classical mixture**, or **residual bipartite entanglement**.

## 2. How to Use \`Subsystem (2q)\` and \`Z correlations\`
1. Run any 2–6 qubit circuit in **Research Studio** (for example, **GHZ state · 3 qubits** or **W state · 3 qubits**).
2. In the result tabs beneath the checkpoint timeline, click **\`Subsystem (2q)\`**.
3. Choose **Wire A** and **Wire B** (any two distinct qubits \`q[a]\`, \`q[b]\`).
4. Inspect the exact **4×4 reduced density matrix \`ρ_{ab}\`** heatmap (\`00\`, \`01\`, \`10\`, \`11\`), its **Trace** (always \`1.00000\`), and **Purity \`Tr(ρ_{ab}²)\`**.
5. Switch to **\`Z correlations\`** to read both raw \`⟨Z_a Z_b⟩\` and connected covariance \`⟨Z_a Z_b⟩ − ⟨Z_a⟩⟨Z_b⟩\`.

## 3. Benchmark Comparison: Bell vs GHZ-3 vs W-3
| State | 1-Qubit Purity \`Tr(ρ_0²)\` | 2-Qubit Subsystem \`Tr(ρ_{01}²)\` | Physical Interpretation |
|---|---|---|---|
| **Bell \`|Φ+⟩\` (2q)** | \`0.5000\` | \`1.0000\` (pure) | Complete system is pure; off-diagonal \`ρ_{00,11} = 0.5\` |
| **GHZ-3 (3q)** | \`0.5000\` | \`0.5000\` (classical mixture) | Tracing out \`q[2]\` destroys coherence: \`½(|00⟩⟨00| + |11⟩⟨11|)\` |
| **W-3 (3q)** | \`0.5556\` | \`0.5556\` (still entangled!) | Off-diagonal \`ρ_{01,10} = 1/3\` survives qubit loss |

## 4. Verifying Separability vs Entanglement
For a product state (like Checkpoint 0 or single-qubit rotations), every 1-qubit purity equals \`1.0\`, every 2-qubit purity equals \`1.0\`, and every connected ZZ correlation equals \`0.0\`. The moment an entangling gate (\`CX\`, \`CZ\`, \`RZZ\`, \`ISWAP\`) acts on a superposed control, watch the Bloch vector shrink inward toward the origin while off-diagonal matrix cells light up!`,
    { diagram: 'density_matrix_purity', route: 'quantum3d', tryIt: 'Run "GHZ state · 3 qubits" and "W state · 3 qubits" in Research Studio, then open Subsystem (2q) on wires q[0] and q[1] to compare their 4×4 heatmaps.' },
  ),

  art(
    'q3d-04-lindblad-dynamics',
    '3D Lab & Research Studio',
    'Open Quantum Systems in Research Studio: 22 Lindblad Models & Step-Refinement',
    'A real qubit is never completely alone in the dark; it constantly leaks energy to its fridge (T1) and loses phase rhythm from stray magnetic and electric jitter (T2). The Lindblad master equation tracks both.',
    `## 1. The Lindblad Master Equation Solved in Rust
When you switch Research Studio's **Workflow** to **Lindblad dynamics**, the Rust \`open_system\` solver integrates the single-qubit GKSL master equation in units \`ℏ = 1\`:
- **Coherent Hamiltonian**: \`H/ℏ = (Δ·Z + Ω·cos(ωt)·X) / 2\`
- **Energy Relaxation (\`T1\`)**: downward jump operator \`√(1/T1)·σ_-\` relaxing \`|1⟩ → |0⟩\`
- **Pure Dephasing (\`T2\`)**: enforces the physical positivity bound \`T2 ≤ 2·T1\` (setting \`T1 = 0\` or \`T2 = 0\` disables that channel).

## 2. How to Use the 22 Pre-Calibrated Models
1. Switch **Workflow** to **Lindblad dynamics**.
2. Use **Filter dynamics models** to search across **22 models** in 3 groups:
   - *Canonical Regimes* (8): Ideal Rabi, Detuned damped Rabi (\`Δ=1.5\`), Strong-drive dressed Rabi (\`Ω=12\`), Overdamped weak Rabi, Excited \`T1\` relaxation, Ramsey FID, Pure \`T2\` dephasing, and **Quantum Zeno freeze** (\`Ω=2, T2=0.25µs\`).
   - *Driven & Floquet Dynamics* (4): AC-modulated Floquet (\`ω=2.5\`), Subharmonic parametric Floquet, Ultrastrong Bloch–Siegert, and Off-resonant beating.
   - *Calibrated Hardware Modalities* (10): IBM Heron r2 (\`T1=250, T2=150µs\`), Google Willow (\`70/90µs\`), Rigetti Ankaa-3 (\`35/25µs\`), Heavy Fluxonium (\`800/400µs\`), Purcell cavity, Quantinuum H2 ion, QuEra Rydberg, Si/SiGe Spin, Diamond NV⁻ 300 K, and 300 K Thermal Collapse.
3. Click **Run experiment**. Research Studio automatically runs the RK4 integration **twice**—once at \`steps\` and once at \`2 × steps\`—and reports the **step-refinement difference \`Δ⟨Z⟩\`** so you know your integration step is numerically converged!

## 3. Observing the Quantum Zeno Effect
Load **Quantum Zeno strong-dephasing freeze (T2=0.25µs)** and click **Run experiment**. Even though a strong drive \`Ω = 2\` tries to flip the qubit from \`|0⟩\` to \`|1⟩\`, rapid environmental phase measurement (\`T2 = 0.25µs\`) pins \`⟨Z⟩\` near \`+1\`—proving the watched-pot quantum Zeno effect numerically!`,
    { diagram: 'decoherence_t1t2', route: 'quantum3d', tryIt: 'Switch Research Studio to Lindblad dynamics, load "Google Willow Transmon" and "Quantum Zeno strong-dephasing freeze", run both, and compare them with the Run Inspector Compare selector.' },
  ),

  art(
    'q3d-05-exports-provenance',
    '3D Lab & Research Studio',
    'Reproducible Science: Annotations, HTML Reports, SVG Plots & SHA-256 Checksums',
    'A lab notebook whose pages automatically seal themselves with a tamper-proof wax stamp: if even one decimal digit changes later, the lab refuses to load the altered file.',
    `## 1. Why Provenance Matters in Computational Physics
Every run saved by Research Studio or Advanced Studies carries a **versioned provenance manifest**:
- \`experimentVersion\`: SHA-256 hash of the exact input draft (circuit, seed, shots, noise, or Lindblad parameters)
- \`payloadChecksum\`: SHA-256 hash over the manifest, all ordered checkpoints, and artifacts
- \`engineVersion\` & \`appVersion\`: Exact native Rust binary version that generated the numbers
- \`note\`: Optional researcher annotation (hypothesis, device target, or parameter rationale, up to 600 characters)

## 2. Export Formats & When to Use Each
| Export Button | File Type | Best Use Case |
|---|---|---|
| **Export HTML Report** | \`.html\` (100% offline, XSS-escaped) | Sharing a clean, readable experiment report with colleagues or archiving in lab notebooks |
| **Export SVG** | \`.svg\` (vector graphics) | Dropping crisp, lossless Lindblad or study plots directly into papers and slide decks |
| **Export JSON** | \`.json\` (full float64 + checksums) | Re-opening later via **Open run file** with full tamper-detection verification |
| **Export CSV** | \`.csv\` | Importing amplitudes, counts, or time series into Excel, R, or Pandas |
| **Export Parquet** (Advanced Studies) | \`.parquet\` (Apache Parquet) | Large-scale columnar analytics verified by native Rust round-trip readback |

## 3. Side-by-Side Run Comparison
In the **Run inspector** (right pane), select any previous compatible run under **Compare with** to overlay its Lindblad \`⟨Z⟩\` curve (dashed amber) or inspect exact numerical deltas across checkpoints!`,
    { diagram: 'settings_map', route: 'quantum3d', tryIt: 'Add a note in the Annotation field of Research Studio, run any circuit, click Export HTML Report, and then test Compare with on two saved runs.' },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // B. ADVANCED STUDIES — 112 NATIVE RUST WORKFLOWS (5 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'q3d-06-studies-overview',
    'Advanced Studies (112 Workflows)',
    'Navigating 112 Native Rust Workflows Across 11 Research Areas & Raw JSON Override',
    'Think of Advanced Studies as a 112-instrument scientific console where a single search box finds the exact instrument you need, and an override hatch lets experts dial in any custom JSON payload with zero restrictions.',
    `## 1. All 11 Research Areas at a Glance
Open **3D Quantum Lab → Advanced Studies** (\`#/quantum3d?mode=studies\`). The 112 curated workflows span:
1. **Circuit & compiler (12)**: structure, ISA compilation, routing, DD scheduling, layout, preflight, dynamic OpenQASM 3, sweeps, cross-validation, ZX-calculus, e-graphs, superoptimization.
2. **Verification & synthesis (11)**: certified compile, SAT-CX, Hoare triples, reversible oracles, Litinski Pauli compile, exact Clifford+T, T-synthesis, KAK, ripple-carry adder, QPE, Grover 3-SAT.
3. **Algorithms & operator physics (10)**: BV/DJ/Simon, QAE, E91/BB84/Teleport, VQE (6 Hamiltonians), QAOA (5 graphs), QITE, Krylov, LCU/Block Encoding, Trotter, Quantum Walks.
4. **State, tomography & noise (17)**: entanglement/CHSH, Schmidt, Pauli expectation, State/Process Tomography, Kraus/Choi, MCWF Trajectories, ZNE, Readout Mitigation, PEC, Symmetry Verification, Classical Shadows, QFI, Helstrom/Holevo, QCVV (CS/DFE/GST/Contextuality), Crosstalk Faults, Repeatability.
5. **Dynamics, control & optics (8)**: 1–2 spin Lindblad, HEOM Memory Noise, GRAPE/CRAB/DRAG, Noise Spectroscopy, Bosonic Optics (HOM/Boson Sampling/Squeezing), QSVT, Gibbs Sampling, Free-Fermion Matchgates.
6. **Computing models (4)**: Qudits (qutrits/ququarts), Fibonacci & Ising Anyons, MBQC Cluster States, Adiabatic & Rydberg Annealing.
7. **Error correction & fault tolerance (14)**: 9 QEC/qLDPC codes, Thresholds, Floquet Honeycomb, 4 Decoders, Neural/ML/Crosstalk/Leakage Decoders, DEM, Flag Faults, Lattice Surgery, Bosonic Cat/GKP/Binomial, Cultivation, Magic-State Factories, Resource & FT Estimates, Logical Placement.
8. **Quantum networks & cryptography (5)**: 6 Crypto Protocols, Distributed Multi-QPU, Repeater Chains, Distributed QEC, Entanglement Routing.
9. **Quantum chemistry & materials (6)**: 7 Benchmark Molecules, XYZ/SDF Import, UCCSD/ADAPT-VQE/Deflation, PES Curves, Geometry Optimization, Reaction Thermochemistry.
10. **QML, optimization & industry benchmarks (13)**: 15 QML studies, Variational Diagnostics, Barren Plateaus, 5 QNN models, Quantum Kernels, Expressibility, Gradients, 37 QUBO Industry, 5 QAE Finance, 11 Control, 2 PDE Field, 13 Domain QML.
11. **Representations, hardware & assurance (12)**: MPS, Stabilizer, QMDD, Pauli Propagation, Magic Monotones, Circuit Cutting, Tensor Networks, Exact-vs-Approx Audit, 7 Real QPU Capability Checks, Calibration Twin, Cost Preflight, Multi-Vendor Backend Choice.

## 2. Smart Search & Zero-Limits Raw JSON Override
- Type **any keyword** into **Search all studies**—it searches study names, operations, descriptions, **and inside every dropdown option** (try typing \`LiH\`, \`Honeycomb\`, \`Willow\`, \`QAOA\`, or \`qLDPC\`).
- For circuit studies, **Circuit source** lets you pick Bell, your Research Studio draft, Gate Bench, or **any of the 46 circuit templates** directly.
- Need a parameter not shown in the form? Expand **Advanced: Raw Rust JSON override (zero limits)**, tick the checkbox, edit the raw JSON payload directly, and click **Run study**!`,
    { diagram: 'flow_pipeline', route: 'quantum3d', tryIt: 'Open Advanced Studies, type "LiH" in Search all studies, open Electronic structure, and expand the Raw Rust JSON override panel.' },
  ),

  art(
    'q3d-07-compiler-synthesis',
    'Advanced Studies (112 Workflows)',
    'Compiler, Hardware Routing, ZX-Calculus, E-Graphs & Certified Synthesis',
    'Before a quantum circuit can run on a physical chip, a compiler translates high-level gates into the chip’s native pulses, threads SWAPs around missing wires, and proves the compiled circuit still computes the exact same unitary.',
    `## 1. Targeting 5 Real Hardware Native Gate Sets
Select **Circuit & compiler → Compile & verify to hardware ISA** (\`compile_report\`). Pick any of 5 native targets:
- **IBM Heron / Eagle**: \`RZ, SX, X, CX\`
- **Rigetti Ankaa**: \`RX, RZ, CZ\`
- **Trapped-Ion QCCD**: \`RXX, RX, RZ\`
- **Neutral-Atom Rydberg**: \`CZ, U\`
- **Universal**: \`U3 + CX\`
Set **Optimization level** \`0–3\` and click **Run study** to compare before/after gate count, 2-qubit depth, T-count, and equivalence verification hash.

## 2. Topology Routing & Dynamical Decoupling
- **Hardware topology SWAP routing** (\`route\`): Map your circuit onto **1D Line**, **Ring**, **2D Grid**, **IBM Heavy-Hex**, or **All-to-All** using **Trivial**, **Graph-aware**, or **SABRE bidirectional** placement.
- **Gate scheduling & dynamical decoupling** (\`schedule\`): Compare **ASAP** vs **ALAP** timing and automatically insert echo pulses on idle wires to suppress \`T2*\` dephasing.

## 3. Formal Compiler Research & Synthesis Tools
- **ZX-calculus simplification** (\`zx_simplify\`): Converts circuits to spider graphs, fusing spiders and removing Hopf/identity pairs to shrink T-count.
- **E-graph equality saturation** (\`e_graph\`): Explores algebraic rewrite equivalences simultaneously and extracts the lowest-cost circuit.
- **Certified compilation** (\`certified_compile\`), **Hoare-logic verification** (\`hoare_check\`), **SAT-optimal CX synthesis** (\`sat_synthesis\`), **Cartan KAK decomposition** (\`kak\`), and **Litinski Pauli-based compilation** (\`pauli_compile\`) give formal mathematical guarantees rather than heuristic guesses.`,
    { diagram: 'transpiler_routing', route: 'quantum3d', tryIt: 'In Advanced Studies, run Compile & verify with Circuit source = "Quantum Fourier Transform · 3 qubits" across IBM and Trapped-Ion bases and compare 2-qubit counts.' },
  ),

  art(
    'q3d-08-chemistry-materials',
    'Advanced Studies (112 Workflows)',
    'Quantum Chemistry & Materials: 7 Benchmark Molecules, STO-3G/6-31G & ADAPT-VQE',
    'Computing a molecule’s ground-state energy is like finding the lowest valley in a multidimensional landscape where electrons repel each other while obeying the Pauli exclusion principle.',
    `## 1. First-Principles Gaussian Integrals in Native Rust
Sansqrit Visual's Rust chemistry core (\`rust/src/chem.rs\`) evaluates exact **1-electron and 2-electron Gaussian repulsion integrals** from scratch for elements **H, He, Li, Be, B, C, N, O, F** in both **STO-3G** and **6-31G** basis sets—with zero external chemistry packages!

## 2. Running the 7 Curated Benchmark Molecules
Open **Advanced Studies → Quantum chemistry & materials → Electronic structure (7 benchmark molecules)**:
| Molecule | Bond Length | Frozen Core | Qubits (JW) | Research Significance |
|---|---|---|---|---|
| **H₂** | \`0.7414 Å\` | 0 | 4 (→ 1 tapered) | Szabo–Ostlund reference (\`HF = −1.1167 Ha\`, \`FCI = −1.1373 Ha\`) |
| **HeH⁺** | \`0.774 Å\` | 0 | 4 | Primordial heteronuclear cation |
| **H₃⁺** | \`0.87 Å\` | 0 | 6 | Triangular 3-center 2-electron bond |
| **LiH** | \`1.595 Å\` | 1 | 10 (tapered) | Canonical NISQ VQE dipole benchmark (\`FCI ≈ −7.882 Ha\`) |
| **BeH₂** | \`1.33 Å\` | 2 | 10 | Linear triatomic Kandala et al. benchmark |
| **HF** | \`0.917 Å\` | 3 | 6 | Strong polar covalent dissociation |
| **H₂O** | \`0.958 Å\` | 3 | 8 | Bent 104.5° multi-reference correlation benchmark |

## 3. Fermion Mappings, VQE Algorithms & Thermochemistry
- Compare **Jordan–Wigner**, **Parity (2-qubit Z₂ tapering)**, and **Bravyi–Kitaev** encodings side-by-side.
- In **Molecular VQE**, switch between **UCCSD**, **ADAPT-VQE** (adaptive operator pool growth with fewer CNOTs), and **VQE Excited States by Deflation** (computing excited-state energies!).
- Run **Potential-energy dissociation curve**, **Molecular geometry optimization** (analytic Hartree–Fock forces), **Balanced chemical reaction thermochemistry** (\`H₂ ⇌ 2H\`, \`LiH ⇌ Li + H\`, \`LiH + H ⇌ Li + H₂\`), or paste any custom **XYZ / V2000 SDF** molecule file!`,
    { diagram: 'vqe_curve', route: 'quantum3d', tryIt: 'Run Electronic structure on LiH with Parity mapping, then run Molecular VQE on LiH with ADAPT-VQE and compare the 2-qubit gate count against UCCSD.' },
  ),

  art(
    'q3d-09-qec-ft',
    'Advanced Studies (112 Workflows)',
    'Quantum Error Correction & Fault Tolerance: 9 Code Families, Floquet Honeycomb & Bosonic QEC',
    'If a single physical qubit is a fragile soap bubble, a quantum error-correcting code weaves dozens of bubbles into a mathematical lattice where popping one bubble leaves the stored logical bit completely intact.',
    `## 1. Inspecting 9 Stabilizer & qLDPC Code Families
Open **Advanced Studies → Error correction & fault tolerance → Stabilizer & qLDPC code library (9 families)** (\`qec_code\`):
- **Topological 2D**: Rotated Surface Code, Kitaev Toric Code, 2D Color Code (transversal Clifford group).
- **Foundational & Subsystem**: Repetition, Shor \`[[9,1,3]]\`, Steane \`[[7,1,3]]\`, Bacon–Shor subsystem code.
- **High-Rate qLDPC**: **Hypergraph-product** and **Lifted-product / Bicycle qLDPC** codes (encoding multiple logical qubits at far lower overhead than surface codes!).
Inspect exact \`[[n, k, d]]\` parameters, check weights, transversal gate lists, and interactive **X-check / Z-check incidence matrix heatmaps**.

## 2. Decoders, Floquet Honeycomb & Bosonic Codes
- **Syndrome decoder bench** (\`decode\`): Inject arbitrary error qubits (e.g., \`0, 4\`) and compare **Union-Find**, **BP + OSD**, **MWPM Matching**, and **Lookup** decoders.
- **Advanced research decoders** (\`decoder_study\`): Benchmark **Tensor-Network Maximum-Likelihood**, **Neural**, **Crosstalk-aware**, **Transmon |2⟩ Leakage-aware**, and **Relay** decoders on equal syndromes.
- **Dynamic QEC protocols** (\`code_protocol\`): Run repeated surface cycles, **Hastings–Haah Floquet Honeycomb** rounds, gauge fixing, or patch deformation.
- **Bosonic QEC codes** (\`bosonic_code\`): Evaluate **Schrödinger Cat**, **GKP Grid**, and **Binomial** codes under cavity photon loss.
- **Fault-Tolerant Architecture**: Run **Magic-state cultivation** (Gidney et al.), **15-to-1 distillation factories**, **Logical lattice surgery** (\`XX\`, \`ZZ\`, \`CNOT\`), **Flag-qubit hook-error analysis**, and **Resource / FT sensitivity estimates**!`,
    { diagram: 'qec_surface_patch', route: 'quantum3d', tryIt: 'Inspect "Lifted-product / Bicycle qLDPC" in Stabilizer & qLDPC code library, then run "Bosonic QEC codes" on GKP Grid and Cat codes.' },
  ),

  art(
    'q3d-10-qml-industry',
    'Advanced Studies (112 Workflows)',
    'QML, Variational Physics, Non-Qubit Models & 68 Real-World Industry Benchmarks',
    'Before claiming a quantum model beats a classical algorithm, a serious scientist tests both on identical held-out data, equal tuning budgets, and multiple random seeds.',
    `## 1. Honest Quantum vs Classical ML Studies
Under **QML, optimization & industry benchmarks**:
- **15 Quantum vs Classical ML studies** (\`qml_study\`): Test \`timeseries\`, \`encoding\`, \`graph\`, \`convolution\`, \`generative\`, \`anomaly\`, \`clustering\`, \`reinforcement\`, \`gan\`, \`compression\`, \`boltzmann\`, \`transfer\`, \`ensemble\`, \`noise\`, and \`tensor\` with 95% confidence intervals and explicit advantage verdicts.
- **5 Quantum Neural Architectures** (\`quantum_model\`): Train **QCNN**, **QRNN**, **QGNN**, **Quantum Transformer**, and **Transfer** models against classical baselines.
- **Variational Theory**: Diagnose **Barren Plateaus** (\`barren_plateau\`), **Quantum Neural Tangent Kernel & Fubini–Study QGT** (\`variational_study\`), **Haar Expressibility & Meyer–Wallach Entangling Power** (\`ansatz_analysis\`), and **Parameter-Shift vs Adjoint vs SPSA** shot costs (\`gradient_methods\`).

## 2. Beyond Qubits: Non-Qubit Computing Models
Under **Computing models (non-qubit)**:
- **Qudits** (\`qudit\`): Simulate qutrits \`[3,3]\`, ququarts \`[4,4]\`, hybrid \`[2,3]\`, and 3-qutrit GHZ states.
- **Topological Anyons** (\`anyons\`): Compute exact **Fibonacci** and **Ising/Majorana** braid matrices and Yang–Baxter residuals.
- **MBQC** (\`measurement_based\`) & **Quantum Annealing / Rydberg Blockade** (\`annealing\`).

## 3. 68 Industry Optimization, Finance, Control & PDE Benchmarks
Benchmark quantum vs exact/classical baselines across **37 combinatorial QUBO problems** (Energy grid unit commitment, Finance clearing, Logistics stowage, Telecom 5G, Healthcare), **5 QAE financial risk tasks** (Derivative pricing, Market VaR, CVA, Catastrophe tail, Reserves), **11 continuous engineering control problems**, **2 PDE field solvers** (Turbomachinery flow, Seismic inversion), and **13 domain QML datasets**!`,
    { diagram: 'qml_feature_map', route: 'quantum3d', tryIt: 'Run "Barren plateau gradient-variance scaling" and "37 Industry combinatorial QUBO benchmarks" (Unit Commitment) to compare quantum routes against exact classical baselines.' },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // C. SCIENTIST CAMPAIGNS, SWEEPS & 3D PHYSICS VISUALIZERS (6 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'q3d-11-campaigns-sweeps',
    'Campaigns & 3D Physics',
    'Scientist Campaigns & Sweeps: Automated Parameter Grids, 95% CI & LaTeX/BibTeX Exports',
    'Running one parameter setting gives you a snapshot; running an automated sweep with confidence intervals, regression slopes, and LaTeX tables gives you a publishable figure.',
    `## 1. The 6 Multi-Point Scientific Campaigns
Open **3D Quantum Lab → Campaigns & Sweeps** (\`#/quantum3d\`) to run automated multi-point studies directly on the native Rust engine:
1. **Circuit Noise Degradation Sweep**: Sweeps depolarizing, amplitude-damping, phase-damping, or bit-flip noise \`p\` across any of the 46 circuits and plots Fidelity \`F(p)\`, Purity, and numerical derivative \`dF/dp\`.
2. **Lindblad Coherence / Detuning Sweep**: Sweeps detuning \`Δ\`, Rabi drive \`Ω\`, or coherence \`T2\` and tracks final \`⟨Z⟩\` and purity.
3. **Molecular PES & Chemical Accuracy Audit**: Sweeps bond length \`R\` for \`H₂\`, \`HeH⁺\`, or \`LiH\`, comparing Hartree–Fock, VQE, and Full CI with explicit **\`< 1.6 mHa\` chemical accuracy PASS/FAIL** columns.
4. **Shot-Noise \`1/√N\` Statistical Convergence Audit**: Sweeps shots \`64 → 4096\` and overlays the theoretical \`1/√N\` envelope against empirical sampling error.
5. **Arbitrary Pauli Hamiltonian Multi-Solver**: Paste **any** 1–6 qubit Pauli Hamiltonian JSON (e.g. \`{"ZZ": 1.0, "XX": 0.5, "YY": 0.5, "XI": 0.3, "IX": 0.3}\`) and benchmark **VQE + QITE + Krylov/Lanczos** simultaneously against exact diagonalization!
6. **Custom Arbitrary Rust Engine Parameter Sweep (Zero Limits)**: Name any of the 276 native Rust operations, supply a base JSON template, specify a dot-path parameter (e.g. \`noise.depolarizing\`) and metric dot-path, and sweep any numeric grid!

## 2. Statistical KPIs & Publication Exports
Every completed campaign computes **Mean ± 95% CI**, **Sample Std Dev**, **Min (argmin)**, **Max (argmax)**, and **Linear Slope \`dY/dX\` with \`R²\`**, plus one-click **Linear/Log₁₀ Y** plotting and exports to **SVG**, **LaTeX Table (\`.tex\`)**, **BibTeX (\`.bib\`)**, **Python Repro Script (\`.py\`)**, **CSV**, **JSON**, and **Save Run**!`,
    { diagram: 'noise_zne', route: 'quantum3d', tryIt: 'Open Campaigns & Sweeps, choose "5. Arbitrary Pauli Hamiltonian Multi-Solver", run it, and click LaTeX Table and Python Repro to inspect the generated publication files.' },
  ),

  art(
    'q3d-12-atoms-orbitals',
    'Campaigns & 3D Physics',
    '3D Atoms & Orbitals: 118 Elements, 16 Orbital Superpositions, Fresnel Glass & Zeeman Fans',
    'An electron in an atom is not a tiny marble on a racetrack—it is a 3D standing probability wave whose positive and negative phase lobes shimmer and interfere when two orbitals beat together.',
    `## 1. Exploring All 118 Elements & Quantum Numbers \`(n, ℓ, m)\`
Open **3D Quantum Lab → Atoms & Orbitals**:
- Search all **118 periodic elements** (or click **Table (118)** for the full interactive periodic table). Clicking any element automatically loads its valence orbital \`(n, ℓ, m)\`, real Aufbau spin-orbital boxes, atomic emission spectra, and nuclear proton/neutron packing.
- Toggle \`n = 1..5\`, \`ℓ = s, p, d, f\`, and magnetic quantum number \`m = −ℓ…+ℓ\`, or click any individual spin box to inspect that shell.
- Switch 3D WebGL2 render modes: **Glass + Cloud** (Fresnel harmonic surface + 15,000 Monte Carlo Born samples), **Fresnel Glass**, **Phase +/−**, **Heatmap**, **Point Cloud**, **Bohr Orbits**, or toggle **Cutaway Slice** to peer inside radial nodes!

## 2. 16 Live GPU-Morphed Quantum Superpositions
Open the superposition dropdown beneath the \`(n, ℓ, m)\` pills to animate **16 real atomic spectroscopy & Stark/Rydberg superpositions** at 60 FPS on the GPU:
- **Lyman-α Dipoles**: \`1s + 2pz\`, \`1s + 2px\`
- **Degenerate Hydrogen Stark Hybrids**: \`2s + 2pz\`, \`2s + 2px\`, \`3s + 3pz\`
- **Orbital Ring Currents**: \`2px + i·2py\` (\`Lz = +ℏ\`), \`3dxz + i·3dyz\`
- **Balmer-α, Quadrupole, Octupole & Rydberg Beats**: \`2s + 3dz²\`, \`2pz + 3dz²\`, \`3dz² + 3dxy\`, \`3pz + 4fz³\`, \`4s + 4pz\`, \`4dz² + 4fxyz\`.

## 3. Quantitative Plots in the Right Dock
Switch the right dock to **Analysis & Plots** to inspect the exact **2D Wavefunction Slice** (\`XZ/XY/YZ\`), **Radial Probability \`P(r) = r²|R_{nl}(r)|²\`**, and **Zeeman Energy Fan (\`E\` vs magnetic field \`B\`)**!`,
    { diagram: 'schrodinger_evolution', route: 'quantum3d', tryIt: 'In Atoms & Orbitals, pick Hydrogen (H), select "2px + i·2py · Rotating Ring Current" from the superposition dropdown, and inspect the 2D XY slice in Analysis & Plots.' },
  ),

  art(
    'q3d-13-bonding-md',
    'Campaigns & 3D Physics',
    '3D Molecular Bonding, 20 Molecules, 8 Live Reactions & Velocity-Verlet Langevin MD',
    'When two atoms approach each other, their electron waves either add constructively between the nuclei to glue a chemical bond together—or cancel out into a dark nodal wall that pushes them apart.',
    `## 1. 20 Real Molecular & VSEPR Bonding Models
Open **3D Quantum Lab → Bonding & MD** to inspect **20 calibrated chemical bond systems**:
- **Covalent & Antibonding**: \`H₂ (σ)\`, \`H₂* (σ* repulsive)\`, \`H₂⁺\` (1-electron bond), \`F₂ (σ p–p)\`, \`O₂\` (paramagnetic double bond), \`N₂\` & \`CO\` (triple bonds), \`NO\` (bond-order 2.5 radical).
- **Polar & Ionic Harpoon**: \`HeH⁺\`, \`LiH\`, \`HF\`, \`HCl\`, \`NaCl (Na⁺Cl⁻)\`, \`LiF\`.
- **3D VSEPR Geometries**: \`BeH₂\` & \`CO₂\` (linear 180°), \`H₂O\` (bent 104.5°), \`BH₃\` (trigonal planar 120°), \`NH₃\` (trigonal pyramidal 107.8°), \`CH₄\` (tetrahedral 109.5°).

## 2. Velocity-Verlet Molecular Dynamics & Live 3D Reactions
1. Drag **Bond Distance \`R\`** to stretch or compress the bond and watch the exact Morse potential energy \`V(R)\`, Slater overlap integral \`S(R)\`, and dipole moment respond live.
2. Click **▶ Run Verlet MD** and raise the **Langevin Thermostat \`T\`** from \`15 K\` toward \`4000 K\` to watch real stochastic thermal vibrations and thermal bond dissociation!
3. Click **Fire Photon (σ→σ*)** on \`H₂\` to excite a bonding electron into the repulsive antibonding state.
4. Click any of the **8 Live 3D Chemical Reactions** (\`H+H→H₂\`, \`Na+Cl→Na⁺Cl⁻\`, \`2H+O→H₂O\`, \`Li+H→LiH\`, \`H+F→HF\`, \`N+N→N₂\`, \`C+O→CO\`, \`3H+N→NH₃\`) to watch reaction coordinates evolve in 3D, and open **Analysis & Plots** for the live **2D Electrostatic Potential (ESP) contour slice**!`,
    { diagram: 'vqe_valley', route: 'quantum3d', tryIt: 'In Bonding & MD, click "▶ Na + Cl → Na⁺Cl⁻ (Ionic Harpoon)", then switch to Analysis & Plots to see charge density shift onto Chlorine in the 2D ESP slice.' },
  ),

  art(
    'q3d-14-gate-bench',
    'Campaigns & 3D Physics',
    '3D Gate Optical Bench: 24 Flagship Circuits, 19 Real Hardware Profiles & Decision Metrics',
    'Imagine an optical table where every quantum gate is a physical 3D prism you can click, move, retune, or delete—and a hardware dial lets you test whether your circuit survives on IBM Heron, Google Willow, Quantinuum H2, or melts at 300 K.',
    `## 1. 19 Real 2024–2026 Calibrated Quantum Hardware Profiles
Open **3D Quantum Lab → Gate Bench**. The **Hardware Calibration Profile (19)** dropdown lets you benchmark any circuit across every major physical qubit modality:
- **Superconducting**: IBM Heron r2 (156q), IBM Eagle r3 (127q), Google Willow (105q), Google Sycamore (70q), Rigetti Ankaa-3 (84q), IQM Garnet (20q), Heavy Fluxonium.
- **Bosonic Cat Qubits**: AWS Ocelot Cat, Alice & Bob Biased-Noise Cat.
- **Trapped-Ion QCCD**: Quantinuum H2-1 (56q), IonQ Forte Enterprise (36q), Oxford Ionics Electronic Trap.
- **Neutral-Atom Tweezers**: QuEra Aquila (256q), Atom Computing Yb-171 (1225q), Pasqal Fresnel (100q).
- **Semiconductor & Spin**: Si/SiGe Spin Qubit, Delft Diamond NV⁻ Center, plus **Ideal Unitary (0 K)** and **Unshielded 300 K Thermal Collapse**.

## 2. 24 Flagship Circuits & Interactive 3D Gate Editing
- Pick any of the **24 Flagship 3D Circuits** (Grover 2q/3q/Overshoot, Bell, GHZ, W-3, Mermin–Bell, Teleportation, Superdense, Phase Kickback, QFT, BV, Deutsch–Jozsa, Simon, QPE, VQE H₂, QAOA Ring, TFIM Ising, Cluster-4, Entanglement Swapping, Bit/Phase-Flip QEC, Hadamard Test, Ripple-Carry Adder) or click **Blank Bench** to build from scratch.
- **Click any 3D gate block** on the bench to change its gate type, target wire, rotation angle \`θ\`, move it left/right, or delete it (\`Del\`/\`Backspace\`).
- Switch between **3D Bench**, **Q-Sphere**, **State City (Re/Im)**, and **Wigner 3D**, and inspect **Physicist Decision Metrics** (State Fidelity \`F\`, Trace Distance \`D\`, Purity, Entanglement Entropy \`S(ρ_A)\`, Wootters Concurrence \`C\`, and VIABLE / CAUTION / CRITICAL verdict). Click **Edit in Composer** to hand off directly to Circuit Composer!`,
    { diagram: 'gates_gallery', route: 'quantum3d', tryIt: 'In Gate Bench, load "Quantum Teleportation", switch Hardware Profile from "IBM Heron r2" to "Quantinuum H2-1" and then "Unshielded 300 K", and watch State Fidelity and the Engineering Verdict update live.' },
  ),

  art(
    'q3d-15-calibration-tdse',
    'Campaigns & 3D Physics',
    '3D Calibration & Split-Step FFT TDSE: 8 Pulse Sequences & 14 Benchmark Potentials',
    'Before a quantum processor runs a single algorithm, physicists run pulse-calibration sequences to refocus dephasing spins—and solve the Time-Dependent Schrödinger Equation to watch wavepackets tunnel through real barriers.',
    `## 1. Hardware Calibration Rig: 8 Lindblad Pulse Sequences
Open **3D Quantum Lab → Calibration & TDSE → 1. Hahn Spin-Echo & Ramsey T2* Calibration**:
- Choose from **8 pulse & dynamical decoupling sequences**: **Hahn Echo**, **Ramsey T2***, **Rabi + DRAG**, **T1 Decay**, **CPMG-4 DD**, **CPMG-8 DD**, **XY-4 DD**, and **Spin-Lock T1ρ**.
- Compare **DRAG** (\`0.02%\` \`|2⟩\` leakage) vs **Gaussian** (\`0.45%\`) vs **Square** (\`2.85%\`) microwave pulse shaping on the live dual-channel AWG I/Q oscilloscope!
- Watch all 9 frequency-disordered spin vectors fan out across the Fresnel glass Bloch equator and snap back together into a coherent echo peak whenever a \`π\`-pulse fires.

## 2. Exact 128-Point Split-Step FFT Schrödinger Solver (14 Potentials)
Click **2. Real-Time Split-Step FFT Schrödinger Solver (TDSE 3D)** to integrate \`iℏ ∂ψ/∂t = (−ℏ²/2m ∂²/∂x² + V(x))ψ\` across **14 famous research benchmark potentials**:
- **Tunneling & Scattering**: Single Barrier, Double Barrier (Fabry–Pérot resonance), Triple-Barrier Superlattice, Potential Step, **Eckart Smooth Barrier** (exact analytical transmission), **Ramsauer–Townsend Square Well** (\`T = 1\` transparency), **Pöschl–Teller Reflectionless Well**.
- **Bound, Anharmonic & Crystal**: Symmetric Double-Well (ammonia inversion), **Asymmetric Double-Well** (false vacuum decay), Harmonic Oscillator, **Anharmonic Duffing Oscillator**, **Morse Vibrational Potential**, **Kronig–Penney Periodic Crystal**, and **Linear Stark / Gravity Bouncer**.
- Toggle **Solid Barrier + Helix** vs **3D Spacetime Carpet**, inspect live Heisenberg \`Δx·Δp ≥ 0.5\` and momentum spectrum \`|φ(k)|²\`, and click **Measure Collapse!** for live Born position collapse!`,
    { diagram: 'quantum_tunneling', route: 'quantum3d', tryIt: 'In Calibration & TDSE, compare Ramsey T2* vs CPMG-8 DD on the Bloch sphere, then switch to TDSE 3D and test "Eckart Smooth Barrier" and "Kronig–Penney Periodic Crystal".' },
  ),

  art(
    'q3d-16-wigner-scale',
    'Campaigns & 3D Physics',
    '3D Wigner Phase-Space Quasi-Probability (12 States) & Planck Scale Explorer',
    'In classical physics, probability is never negative. In quantum phase space, glowing crimson valleys below zero in the Wigner function W(x,p) are the unmistakable fingerprint of genuine quantum interference.',
    `## 1. 12 Quantum-Optics & Bosonic QEC Wigner States
Open **3D Quantum Lab → Calibration & TDSE → 3. 3D Wigner Phase-Space Function W(x,p)**:
- Explore **12 phase-space states**:
  - **Cat & Compass States**: Even Schrödinger Cat \`(|α⟩+|−α⟩)/√2\`, Odd Schrödinger Cat \`(|α⟩−|−α⟩)/√2\`, and **4-Component Zurek Quantum Compass** (sub-Planck checkerboard interference).
  - **Number (Fock) States**: Single-photon \`|n=1⟩\`, \`|n=2⟩\`, and \`|n=3⟩\` concentric Laguerre ripples.
  - **Squeezed States (LIGO-class)**: X-Squeezed Vacuum, P-Squeezed Vacuum, and Displaced Squeezed State \`D(α)S(r)|0⟩\`.
  - **Bosonic QEC Codewords**: **Binomial Kitten \`(|0⟩+|4⟩)/√2\`** and **GKP Grid Codeword** (Gottesman–Kitaev–Preskill periodic phase-space lattice!).
  - **Classical Reference**: Coherent Laser State \`|α⟩\` (strictly positive, Negativity \`0.000\`).
- Drag **Thermal Loss \`γ\`** from \`0%\` to \`100%\` to watch the crimson negative valleys melt away and Wigner Negativity \`N_W = ∬|W|dx dp − 1\` decay to zero!

## 2. Continuous Powers-of-10 Scale Explorer
Open **Scale Explorer** and click **Auto Dive** (or drag the \`10⁰ m → 10⁻³⁵ m\` slider) to fly continuously through 8 physical length scales: Dilution Cryostat (\`1 m\`), Transmon QPU (\`1 cm\`), Optical-Tweezer Trap (\`1 µm\`), Molecular Lattice (\`1 nm\`), Atom (\`1 Å\`), Nucleus (\`1 fm\`), Quarks & Gluon Flux Tubes (\`0.1 fm\`), and **Planck Spacetime Foam (\`10⁻³⁵ m\`)**.`,
    { diagram: 'heisenberg_uncertainty', route: 'quantum3d', tryIt: 'Open Wigner 3D, select "GKP Grid Codeword" and "4-Component Zurek Quantum Compass", then raise Thermal Loss γ to 80% to watch quantum negativity vanish.' },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // D. REST API, SWAGGER UI, OAUTH 2.0 & FULL-ENVIRONMENT MCP (8 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'q3d-17-rest-api',
    'REST API, Swagger & OAuth 2.0',
    'Full-Environment REST API v1 (/api/public/v1): Controlling Everything Programmatically',
    'Every capability you can click in the browser—running Rust quantum simulations, executing sweeps, reading/writing workspace files, saving runs, and launching BPMN workflows—is also a clean JSON HTTP endpoint.',
    `## 1. Complete REST API v1 Endpoint Reference
All endpoints live under \`http://localhost:3456/api/public/v1\` (replace \`3456\` with your active port) and accept \`Authorization: Bearer <sqv_key_or_oauth_jwt>\`:

| Method & Path | Required Scope | What It Controls |
|---|---|---|
| \`GET /health\` | *(none)* | Engine status, loaded operation count (276+), versions & discovery URLs |
| \`GET /auth/me\` | *(valid token)* | Active token identity (\`api_key\` or \`oauth_jwt\`), granted scopes, expiry |
| \`GET /operations?q=\` | \`read\` | Search all 276 native Rust engine operations with summaries & examples |
| \`POST /run\` | \`run\` | Run any native Rust operation synchronously (\`{ operation, arguments }\`) |
| \`GET/POST /jobs\` | \`jobs\` or \`run\` | List or start background jobs; \`GET /jobs/{id}\`, \`/artifact\`, \`POST /cancel\` |
| \`POST /lab/sweep\` | \`lab\` or \`run\` | Multi-point Rust parameter sweep with mean, std, 95% CI, slope, \`R²\` & SHA-256 |
| \`GET /workspace\` | \`workspace:read\` | List files and folders in \`workspace/\` |
| \`GET/POST/DELETE /workspace/file\` | \`workspace:read/write\` | Read, write (with \`.history\` snapshot), or trash workspace files |
| \`GET/POST /runs\` & \`GET/DELETE /runs/{id}\` | \`runs:read/write\` | Query, save, inspect, or delete experiment runs in \`data/runs/\` |
| \`POST /workflows/validate\` & \`/run\` | \`workflows\` or \`run\` | Validate or execute BPMN quantum/classical workflows |
| \`GET/PATCH /env/settings\` & \`GET /env/status\` | \`settings:read/write\` | Read system telemetry (CPU/RAM/counts) and read/update safe lab settings |
| \`POST /mcp\` | *(per-tool scope)* | Streamable HTTP Model Context Protocol (JSON-RPC 2.0) |

## 2. Quick Example: Multi-Point Noise Sweep via \`curl\`
\`\`\`bash
curl -X POST http://localhost:3456/api/public/v1/lab/sweep \\
  -H "Authorization: Bearer $SQV_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"operation":"density","parameter":"noise.depolarizing","values":[0,0.02,0.05,0.08],"baseArguments":{"noise":{"depolarizing":0},"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}},"metricPath":"fidelity_to_ideal"}'
\`\`\`
Every refusal (missing key \`401\`, missing scope \`403\`, schema error \`400\`, qubit/shot cap \`422\`) returns a structured JSON \`Problem\` object naming the exact field or limit.`,
    { diagram: 'ibm_pipeline', route: 'apidocs', tryIt: 'Open API, OAuth & MCP (#/apidocs), create a scoped key or OAuth JWT, and execute GET /api/public/v1/env/status in Swagger UI.' },
  ),

  art(
    'q3d-18-swagger-ui',
    'REST API, Swagger & OAuth 2.0',
    'Interactive Offline Swagger UI (/swagger) & OpenAPI 3.1 Specification',
    'Instead of guessing JSON field names from a static PDF, Swagger UI gives you a live control panel built directly from the server’s own OpenAPI 3.1 contract—100% offline with zero external CDNs.',
    `## 1. Opening & Navigating Swagger UI
Visit **\`http://localhost:3456/swagger\`** (or \`/api/public/v1/docs\`, or click **Open Interactive Swagger UI** in **API, OAuth & MCP** \`#/apidocs\` or **Settings**).
- The OpenAPI 3.1 machine-readable spec is served live at **\`/api/public/v1/openapi.json\`** and stays 100% synchronized with the server's runtime validator schemas.
- Endpoints are organized into **10 collapsible tag groups**: *System*, *Auth & OAuth*, *Environment*, *Engine*, *Async Jobs*, *Workspace*, *Saved Runs*, *Research Lab*, *Workflows*, and *MCP Transport*.
- Use the **Filter REST endpoints** search bar to jump immediately to any path or keyword (e.g. \`sweep\`, \`workspace\`, \`jobs\`, \`mcp\`).

## 2. Authorizing & Running Live Requests
1. In the top **Authentication** card, either:
   - Paste a Scoped API Key (\`sqv_…\`) and click **Set Bearer Token**, **OR**
   - Enter your **OAuth 2.0 Client ID & Client Secret** and click **Request OAuth 2.0 Token (\`POST /oauth/token\`)**—Swagger automatically captures the issued HS256 JWT into your session!
2. Click **Verify \`/auth/me\`** to confirm your active identity and granted scopes.
3. Expand any endpoint, edit query/path parameters or the pre-filled JSON request body, and click **Try it out → Execute**.
4. Swagger displays the **HTTP status badge**, **round-trip latency in ms**, a ready-to-paste **\`curl\` command**, and formatted **JSON response**.

## 3. Built-In Streamable HTTP MCP Tester Inside Swagger
Right below Authentication, Swagger includes a dedicated **Interactive Streamable HTTP MCP Tester (\`POST /mcp\`)** with one-click presets for \`initialize\`, \`tools/list\`, \`resources/list\`, \`prompts/list\`, and \`tools/call\`.`,
    { diagram: 'arch_overview', route: 'apidocs', tryIt: 'Open http://localhost:3456/swagger in a new tab, expand GET /api/public/v1/health, and click Try it out → Execute.' },
  ),

  art(
    'q3d-19-oauth2-server',
    'REST API, Swagger & OAuth 2.0',
    'OAuth 2.0 Authorization Server: Client Credentials, PKCE (S256), Refresh & Revocation',
    'Instead of handing a permanent master key to every script or agent, OAuth 2.0 issues short-lived, cryptographically signed passes that carry only the exact permissions needed and can be revoked in one millisecond.',
    `## 1. RFC-Compliant Local OAuth 2.0 Endpoints
Sansqrit Visual ships a pure Node.js (\`node:crypto\`) OAuth 2.0 server supporting:
- **RFC 8414 Discovery**: \`GET /.well-known/oauth-authorization-server\`
- **RFC 9728 Protected Resource Metadata (MCP Auth)**: \`GET /.well-known/oauth-protected-resource\`
- **RFC 6749 + RFC 7636 Consent & PKCE (\`S256\`)**: \`GET/POST /oauth/authorize\`
- **Token Issuance**: \`POST /oauth/token\` (\`client_credentials\`, \`authorization_code\`, \`refresh_token\`)
- **RFC 7662 Introspection**: \`POST /oauth/introspect\`
- **RFC 7009 Revocation**: \`POST /oauth/revoke\`

## 2. Flow 1: Machine-to-Machine (\`client_credentials\`)
1. Open **API, OAuth & MCP** (\`#/apidocs\`), select your desired scopes, and click **Register Client & Issue JWT**.
2. Save your \`client_id\` (\`sqv_cid_…\`) and \`client_secret\` (\`sqv_csec_…\`)—only the SHA-256 hash is stored in \`data/oauth_clients.json\`.
3. Request a 1-hour signed HS256 JWT at any time (JSON, form-urlencoded, or HTTP Basic Auth):
\`\`\`bash
curl -X POST http://localhost:3456/oauth/token \\
  -H "Content-Type: application/json" \\
  -d '{"grant_type":"client_credentials","client_id":"sqv_cid_...","client_secret":"sqv_csec_...","scope":"read run lab mcp"}'
\`\`\`

## 3. Flow 2: Authorization Code + PKCE (\`S256\`) & Refresh Rotation
1. Generate a random \`code_verifier\` and compute \`code_challenge = base64url(SHA256(code_verifier))\`.
2. Direct the user to \`/oauth/authorize?response_type=code&client_id=...&redirect_uri=...&code_challenge=...&code_challenge_method=S256&scope=read+run+mcp\`.
3. After local approval on the consent screen, exchange \`code\` + \`code_verifier\` at \`POST /oauth/token\` to receive both \`access_token\` (JWT) and \`refresh_token\` (\`sqv_rt_…\`).
4. Refresh tokens rotate on every use: if an already-used refresh token is ever replayed, the server rejects it and revokes the associated JWT!`,
    { diagram: 'pqc_shield', route: 'apidocs', tryIt: 'Open #/apidocs, click "Register Client & Issue JWT", then click "Introspect" and "Revoke JWT" in Section 3 to watch live token lifecycle management.' },
  ),

  art(
    'q3d-20-scoped-tokens',
    'REST API, Swagger & OAuth 2.0',
    'Scoped Personal Access Keys (sqv_…) & Least-Privilege Security Architecture',
    'Giving a read-only plotting script only workspace:read and runs:read is like giving a photographer a visitor badge to the museum without handing them the keys to rearrange the paintings.',
    `## 1. All 13 Granular Permission Scopes
Every API key (\`sqv_…\`) and OAuth 2.0 JWT (\`eyJ…\`) carries an explicit list of scopes checked before any operation runs:
| Scope | Grants Access To |
|---|---|
| \`read\` | \`GET /operations\`, \`/health\`, read-only inspection |
| \`run\` | \`POST /run\` synchronous Rust operations |
| \`jobs\` | \`GET/POST /jobs\`, \`/jobs/{id}\`, \`/artifact\`, \`/cancel\` |
| \`workspace:read\` | \`GET /workspace\`, \`GET /workspace/file\` |
| \`workspace:write\` | \`POST/DELETE /workspace/file\` (with automatic \`.history\` & \`.trash\`) |
| \`runs:read\` / \`runs:write\` | Reading, saving, and deleting experiment runs in \`data/runs/\` |
| \`lab\` | \`POST /lab/sweep\` automated multi-point scientific sweeps |
| \`workflows\` | \`POST /workflows/validate\` & \`POST /workflows/run\` |
| \`settings:read\` / \`settings:write\` | Reading telemetry/settings and updating non-secret lab defaults |
| \`mcp\` | Full Streamable HTTP MCP access |
| \`admin\` | Wildcard administrative access (implies all scopes) |

## 2. When to Use API Keys vs OAuth 2.0 JWTs
- **Scoped API Key (\`sqv_…\`)**: Best for personal local Python scripts, CLI pipelines, and local stdio MCP clients where you want one long-lived, revocable credential stored as a SHA-256 hash in \`data/api_keys.json\`.
- **OAuth 2.0 JWT (\`eyJ…\`)**: Best for autonomous LLM agents, web integrations, multi-client automation, or time-bounded sessions requiring 1-hour expiry, PKCE consent, introspection, and instant revocation.

## 3. Built-In Localhost Defense-in-Depth
Sansqrit Visual binds strictly to loopback (\`127.0.0.1\` / \`localhost\`), refuses cross-origin browser requests (\`403\`), never stores plaintext secrets on disk, never leaks IBM Cloud or AI provider keys via \`/env/settings\`, and enforces strict qubit/shot/body caps before starting any Rust computation.`,
    { diagram: 'settings_map', route: 'apidocs', tryIt: 'In #/apidocs, create a key with ONLY the "read" scope checked, load it into the Active Bearer Token box, and try calling workspace_write in the MCP tester to observe the 403 insufficient_scope guard.' },
  ),

  art(
    'q3d-21-mcp-overview',
    'MCP & Autonomous Agents',
    'Model Context Protocol (MCP) Architecture: Streamable HTTP (/mcp) vs Stdio (--full)',
    'MCP is the USB-C port for AI assistants: instead of copy-pasting circuit JSON back and forth with an LLM, you plug the LLM straight into Sansqrit Visual so it can run Rust physics, sweep parameters, and save verified results itself.',
    `## 1. Two Transports, One Unified Server
Sansqrit Visual implements **MCP Protocol \`2025-06-18\`** (JSON-RPC 2.0) over **two transports**, both backed 1-to-1 by the exact same \`/api/public/v1/*\` routes, schemas, limits, and Bearer/OAuth2 auth checks:
1. **Streamable HTTP MCP** (Recommended for modern clients & remote/web agents):
   - Discovery: \`GET http://localhost:3456/mcp\`
   - JSON-RPC 2.0: \`POST http://localhost:3456/mcp\` (also mounted at \`POST /api/public/v1/mcp\`)
   - Authentication: \`Authorization: Bearer <sqv_key_or_oauth_jwt>\`
2. **Stdio MCP** (Zero-port local child process):
   - Engine-only (7 tools): \`node scripts/mcp_server.mjs --key <sqv_key>\`
   - **Full Environment Control (20 tools + 5 resources + 4 prompts)**: \`node scripts/mcp_server.mjs --full --key <sqv_key>\` (or \`SQV_MCP_FULL=1\`).

## 2. Complete Inventory: 20 Tools, 5 Resources & 4 Prompts
- **Engine & Jobs (7)**: \`health\`, \`list_operations\`, \`run_operation\`, \`start_job\`, \`job_status\`, \`job_artifact\`, \`cancel_job\`.
- **Identity, Telemetry & Settings (4)**: \`auth_whoami\`, \`system_status\`, \`settings_get\`, \`settings_update\`.
- **Workspace Control (4)**: \`workspace_list\`, \`workspace_read\`, \`workspace_write\`, \`workspace_delete\`.
- **Saved Runs, Sweeps & Workflows (5)**: \`runs_list\`, \`runs_get\`, \`runs_save\`, \`lab_sweep\`, \`workflow_run\`.
- **Live MCP Resources (5)**: \`sansqrit://openapi\`, \`sansqrit://operations\`, \`sansqrit://env/status\`, \`sansqrit://workspace\`, \`sansqrit://runs\`.
- **Scientist MCP Prompts (4)**: \`benchmark_molecule\`, \`qec_threshold_campaign\`, \`noise_mitigation_study\`, \`hardware_preflight_audit\`.`,
    { diagram: 'emulator_twin', route: 'apidocs', tryIt: 'Open #/apidocs → Section 4 (Live Streamable HTTP MCP Tester) and click initialize, tools/list, resources/list, and prompts/list to inspect the live MCP manifest.' },
  ),

  art(
    'q3d-22-mcp-connect-llms',
    'MCP & Autonomous Agents',
    'Connecting Claude, Cursor, Antigravity, OpenAI & Python Agents via MCP',
    'Connecting an external AI assistant takes one JSON block—paste your local endpoint and Bearer token once, and your assistant immediately gains 20 native quantum and workspace tools.',
    `## 1. Streamable HTTP MCP Configuration (Cursor, Antigravity, Modern MCP Clients)
First, create a Scoped API Key or OAuth 2.0 JWT in **API, OAuth & MCP** (\`#/apidocs\`). Then paste this into your MCP client config:
\`\`\`json
{
  "mcpServers": {
    "sansqrit_http": {
      "type": "http",
      "url": "http://localhost:3456/mcp",
      "headers": {
        "Authorization": "Bearer <your sqv_ key or OAuth 2.0 JWT>"
      }
    }
  }
}
\`\`\`

## 2. Stdio MCP Configuration (Claude Desktop & Local CLI Clients)
If your client spawns local processes over stdin/stdout, pass \`--full\` to unlock all 20 environment-control tools:
\`\`\`json
{
  "mcpServers": {
    "sansqrit": {
      "command": "node",
      "args": ["D:/sansqrit/sansqritViz/scripts/mcp_server.mjs", "--full"],
      "env": {
        "SQV_API_KEY": "<your sqv_ key>"
      }
    }
  }
}
\`\`\`

## 3. Calling MCP Directly From Python (Zero Dependencies)
\`\`\`python
import json, urllib.request

def mcp_call(token, method, params=None):
    req = urllib.request.Request(
        "http://localhost:3456/mcp",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read().decode())

print(mcp_call("sqv_...", "tools/call", {"name": "system_status", "arguments": {}}))
\`\`\`

## 4. Troubleshooting Connection Issues
- **\`401 no_key\`**: Check that \`Authorization: Bearer …\` is set and the key was not revoked.
- **\`403 insufficient_scope\`**: Regenerate your key/OAuth token with the required scope (e.g. \`workspace:write\` or \`lab\`).
- **Connection refused**: Confirm Sansqrit Visual is running on the matching port (\`http://localhost:3456\`).`,
    { diagram: 'arch_overview', route: 'apidocs', tryIt: 'In #/apidocs Section 5, click "Copy Streamable HTTP MCP Config" and verify it works by running system_status in Section 4.' },
  ),

  art(
    'q3d-23-mcp-workflows',
    'MCP & Autonomous Agents',
    'Autonomous Research Agent Playbooks: Multi-Tool MCP Scientific Workflows',
    'A great research assistant does not stop at one calculation—it discovers available tools, runs a sweep, compares against classical baselines, saves the dataset to your workspace, and records provenance automatically.',
    `## 1. Playbook A: Automated Noise Mitigation Study via MCP
Ask your connected LLM agent to execute the built-in \`noise_mitigation_study\` prompt—or chain these 4 MCP tool calls:
1. **Sweep raw noise** with \`lab_sweep\`:
   \`\`\`json
   {"name":"lab_sweep","arguments":{"operation":"density","parameter":"noise.depolarizing","values":[0,0.01,0.03,0.05,0.08],"baseArguments":{"noise":{"depolarizing":0},"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}},"metricPath":"fidelity_to_ideal"}}
   \`\`\`
2. **Run ZNE mitigation** with \`run_operation\` (\`operation: "zne"\`).
3. **Run PEC mitigation** with \`run_operation\` (\`operation: "pec"\`).
4. **Archive the report** to your workspace via \`workspace_write\` (\`path: "reports/zne_vs_pec.md"\`) and persist structured provenance via \`runs_save\`.

## 2. Playbook B: Molecular Electronic Structure & VQE Benchmark
Invoke \`prompts/get\` with \`{"name": "benchmark_molecule", "arguments": {"molecule": "LiH"}}\`:
- The agent runs \`molecule\` across \`jordan_wigner\`, \`parity\`, and \`bravyi_kitaev\`, verifies Hartree–Fock vs Full-CI correlation energy, runs \`molecular_vqe\` with \`method: "adapt"\`, and compares CNOT gate counts.

## 3. Playbook C: Reading Live Environment Resources
Agents can inspect your environment without guessing file names by calling \`resources/read\` on:
- \`sansqrit://workspace\` (discover every \`.sqc\`, \`.sqnb\`, and \`.qasm\` file)
- \`sansqrit://runs\` (review prior experiments so the agent never repeats finished work)
- \`sansqrit://openapi\` (self-discover all REST schemas at runtime).`,
    { diagram: 'quantum_2026_map', route: 'apidocs', tryIt: 'In #/apidocs Section 4, select "lab_sweep" from the MCP Tool dropdown and click "Call Tool via POST /mcp" to watch an agent-style sweep execute live.' },
  ),

  art(
    'q3d-24-cookbook',
    'MCP & Autonomous Agents',
    'End-to-End Research Cookbook: From 3D Simulation to Automated Sweep to Published Paper',
    'This capstone connects every piece of Sansqrit Visual into one seamless scientific pipeline: visualize the physics in 3D, sweep it in Rust, automate it with OAuth + MCP, and export camera-ready LaTeX and BibTeX.',
    `## 1. Stage 1 — Visual Physics Exploration (#/quantum3d)
Suppose you are studying **how depolarizing noise and T₂ dephasing degrade a 4-qubit QAOA MaxCut circuit on IBM Heron r2 vs Quantinuum H2-1**:
1. Open **Gate Bench** (\`#/quantum3d\`), load **QAOA MaxCut 4-Node Ring**, and toggle **Hardware Calibration Profile** between **IBM Heron r2** and **Quantinuum H2-1** to inspect 3D Bloch shrinking, State Fidelity, and Trace Distance.
2. Click **Research Studio**, click **Use Gate Bench draft**, add an **Annotation** describing your hypothesis, run with \`noise = 0.01\`, and inspect **Subsystem (2q)** partial trace on qubits \`0, 1\`.

## 2. Stage 2 — Deep Native Benchmarks (Advanced Studies)
3. Switch to **Advanced Studies**, search **\`QAOA\`**, run **QAOA combinatorial optimization** on both \`4-Node Ring MaxCut\` and \`K₄ Sherrington–Kirkpatrick\`, then run **Hardware topology SWAP routing** comparing \`heavy_hex\` vs \`full\` all-to-all connectivity.

## 3. Stage 3 — Multi-Point Sweep & Publication Package (Campaigns & Sweeps)
4. Open **Campaigns & Sweeps**, choose **1. Circuit Noise Degradation Sweep**, select **QAOA MaxCut · 4-node ring**, sweep \`p ∈ [0, 0.10]\` over 11 points, and click **Run Campaign on Rust Engine**.
5. Export **SVG** (figure), **LaTeX Table** (results table), **BibTeX** (provenance citation with SHA-256 hash), and **Python Repro** script.

## 4. Stage 4 — Autonomous Scaling (OAuth 2.0 + Swagger + MCP)
6. Open **API, OAuth & MCP** (\`#/apidocs\`), register an OAuth 2.0 client, and hand the **Streamable HTTP MCP** endpoint (\`http://localhost:3456/mcp\`) to your LLM agent or run the exported Python script in CI—reproducing every number identically against the exact same native Rust engine!`,
    { diagram: 'fault_tolerant_stack', route: 'quantum3d', tryIt: 'Follow Stages 1–4 above on QAOA MaxCut 4-Node Ring: run it in Gate Bench, sweep it in Campaigns & Sweeps, and download the LaTeX Table + Python Repro bundle.' },
  ),
];
