/**
 * public/app/docs/frontiers_articles.js — Parts 13–16 of the Tutorials & Complete Handbook:
 *   Part 13: 2026 Worldwide Quantum Computing Landscape (5 articles)
 *   Part 14: Quantum Computing in Biology & Life Sciences — Q501–Q650 (7 articles)
 *   Part 15: Quantum Computing in Astronomy & Astrophysics — Q651–Q800 (7 articles)
 *   Part 16: 2026 Worldwide Quantum Frontiers — Q801–Q1000 (9 articles)
 *
 * Every article pairs kid-friendly analogies with authentic 2025–2026 research, concrete
 * practical problem statements, and exact block-by-block answers inside Sansqrit Visual.
 */

const art = (id, section, sub, title, kidAnalogy, body, opts = {}) => ({
  id,
  section,
  sub,
  title,
  kidAnalogy,
  body,
  diagram: opts.diagram || null,
  route: opts.route || null,
  lessonId: null,
  tryIt: opts.tryIt || null,
  sourceDoc: opts.sourceDoc || 'docs/QUANTUM_2026_RESEARCH_AND_EXAMPLES.md',
});

export const FRONTIER_ARTICLES = [
  // ═══════════════════════════════════════════════════════════════════════════
  // PART 13 — 2026 WORLDWIDE QUANTUM COMPUTING LANDSCAPE (5 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'f26-landscape',
    '13. 2026 Worldwide Quantum Landscape',
    'Current Scenario & Milestones',
    'The 2026 Quantum Turning Point: From Noisy NISQ to Below-Threshold Logical Qubits',
    'For 30 years, adding more qubits was like stacking wobbly Jenga towers taller until they fell. In 2025–2026, scientists finally learned to lock blocks together so bigger towers actually get STRONGER!',
    `## 1. Where Quantum Computing Stands Right Now (2025–2026)
Quantum computing has crossed the historic bridge from raw physics demonstrations into **scalable fault-tolerant engineering**:
- **Below-Threshold Error Correction**: Processors like Google's **Willow** architecture proved experimentally that increasing surface-code distance suppresses logical errors exponentially rather than amplifying noise.
- **Utility-Scale & Modular Systems**: Platforms such as IBM's **Nighthawk** / heavy-hex roadmaps, **Quantinuum** trapped-ion QCCD processors, **IonQ**, and **neutral-atom** reconfigurable arrays execute verifiable multi-thousand-gate circuits and early logical qubit operations.
- **Real-Time Decoding Loops**: FPGA and cryo-CMOS decoders now extract and decode error syndromes at microsecond latencies, preventing error backlogs during active computations.
- **Hybrid QPU + HPC Supercomputing**: Real enterprise and scientific teams pair classical supercomputers with QPUs—using **Sample-Based Quantum Diagonalization (SQD)**, **Zero-Noise Extrapolation (ZNE)**, and **tensor-network warm starts** so classical machines handle orchestration while quantum circuits target exponentially entangled subproblems.

## 2. What Changed in Real-World Priorities?
| Era | Primary Question | Metric That Matters |
|---|---|---|
| **NISQ (2018–2024)** | "How many raw physical qubits fit on a chip?" | Raw qubit count |
| **Bridge / Utility (2025–2026)** | "How many reliable logical operations can run end-to-end?" | Logical error rate, below-threshold distance, hybrid HPC accuracy |
| **Fault-Tolerant (Late 2020s–2030s)** | "Can we run 10⁶–10⁹ T-gates for catalysts, drugs & physics?" | Logical qubit fleet size & T-factory runtime |

## 3. Why Sansqrit Visual Tracks Both Today & Tomorrow
Every single one of our **1,000 quantum block workflows (\`Q001\`–\`Q1000\`)** shows you **both**:
1. **Today's noisy reality** via \`noisy_run\`, \`zne\`, and \`readout_fix\`.
2. **Tomorrow's fault-tolerant cost** via \`resources\` across 4 qubit technologies (\`gate_ns_e3\`, \`gate_ns_e4\`, \`gate_us_e3\`, \`gate_us_e4\`).
3. **Honest classical baselines** right beside quantum solvers so you never mistake hype for real advantage!`,
    {
      diagram: 'quantum_2026_map',
      route: 'flow',
      tryIt: 'Open Flow Canvas (#/flow) → click Examples → click the "2026 Worldwide Frontiers (200)" pill and open Q801 (Below-Threshold Surface Code)!',
    },
  ),

  art(
    'f26-hybrid-hpc',
    '13. 2026 Worldwide Quantum Landscape',
    'Current Scenario & Milestones',
    'Hybrid QPU + HPC Workflows: How Real Scientists Use Quantum Computers Today',
    'A quantum chip is like a turbo jet booster bolted onto a giant cargo plane (an HPC supercomputer)—the plane carries the luggage, and the booster kicks in right when climbing the steepest mountain!',
    `## 1. Why Nobody Runs a Whole Scientific Pipeline on a QPU Alone
Real problems in biology, astronomy, and materials involve gigabytes of data, classical pre-filtering, matrix diagonalization, and post-run auditing. Running everything inside fragile qubits wastes coherence time.

## 2. The 4 Winning Hybrid Patterns in 2026
1. **SQD (Sample-Based Quantum Diagonalization)**: Sample bitstrings from a noisy QPU, filter out symmetry-violating shots on a classical cluster, and diagonalize the reduced active-space Hamiltonian classically (\`Q826\`).
2. **Dynamic Mid-Circuit Feed-Forward**: Measure ancilla qubits mid-flight, reset them, and branch classically in OpenQASM 3.0 (\`algo_iterative_qpe\`, \`algo_teleportation\`, \`Q828\`, \`Q839\`).
3. **Error Mitigation Stack**: Combine \`readout_fix\` (confusion-matrix inversion) + \`zne\` (zero-noise extrapolation) + \`same_circuit\` (unitary equivalence check) on every circuit.
4. **Classical Baseline First**: Always pair \`algo_qaoa_maxcut\` with \`choose_items\`, \`routes\`, \`assign\`, \`portfolio\`, or \`engine_optimize_model\`, and pair \`quantum_features\` with \`quantum_or_classical\`!

## 3. Block Recipe Inside Sansqrit Visual
Every workflow in \`Q501\`–\`Q1000\` wires **22 to 25 blocks** into 4 clean rows:
- **Row 1**: Problem data / molecule / Hamiltonian / circuit synthesis + visualization.
- **Row 2**: Hardware-aware \`transpile\` (\`line-5\`, \`grid-9\`, \`ring-12\`, \`grid-25\`) + ideal vs noisy execution.
- **Row 3**: Diagnostics (\`expectation\`, \`zne\`, \`readout_fix\`, \`entanglement\`, \`bloch\`).
- **Row 4**: Fault-tolerant \`resources\` sizing + multi-SDK \`export_circuit\` + native Rust \`sqv-engine\` verification.`,
    {
      route: 'flow',
      tryIt: 'Open Flow Canvas (#/flow) → Examples → search `SQD` or open `Q826` and click "Compile & Rust" to inspect the standalone zero-crate Rust pipeline!',
    },
  ),

  art(
    'f26-reading-answers',
    '13. 2026 Worldwide Quantum Landscape',
    'Using the 1,000-Example Bank',
    'How to Read Problems & Block-Based Answers in the 1,014-Example Library',
    'Every example is like a cookbook recipe card: the Problem tells you what meal to cook, the Answer tells you which LEGO kitchen tools make it, and Open in Canvas drops the whole working kitchen onto your table!',
    `## 1. Anatomy of Every Example Card (\`Q001\`–\`Q1000\`)
When you click **Examples** in **Flow Canvas** (\`#/flow\`), you can browse **1,014 ready-to-run workflows**:
- **500 Core Industry & Science** (\`Q001\`–\`Q500\`, 20 groups)
- **150 Biology & Life Sciences** (\`Q501\`–\`Q650\`, 6 groups)
- **150 Astronomy & Astrophysics** (\`Q651\`–\`Q800\`, 6 groups)
- **200 2026 Worldwide Frontiers** (\`Q801\`–\`Q1000\`, 8 groups)
- **14 Flagship Guides** (starter data/ML/quantum tutorials)

Each card displays:
1. **ID & Metadata Badges**: e.g. \`Q501\`, \`22 blocks\`, \`line-5\`, \`qasm3\`, \`superconducting-like\`.
2. **Problem**: The exact real-world scientific or engineering question with domain parameters.
3. **Answer (using blocks)**: Exactly which connected blocks solve the problem and which output tables/charts (\`Dissociation Curve\`, \`VQE Converged Energy\`, \`QML vs Classical\`, \`Classical Decision\`, \`Quantum Bitstrings\`, \`Entanglement Metrics\`, \`Threshold Sweep\`) deliver the numerical answer!

## 2. The 5 Production Block Architectures
| Architecture | Core Solver Blocks | Primary Answer Outputs |
|---|---|---|
| **\`chem\`** | \`molecule\`, \`bond_scan\`, \`spin_model\`, \`lowest_energy\`, \`vqe\` | \`Dissociation Curve\`, \`PES Scan Data\`, \`Exact Ground Energy\`, \`VQE Converged Energy\` |
| **\`algo\`** | \`algo_grover\`, \`algo_qpe\`, \`algo_qft\`, \`algo_ising_trotter\`, \`algo_heisenberg_xxz\`, \`algo_hhl_2x2\`, \`algo_swap_test\` | \`Ideal Shot Counts\`, \`Noisy\`, \`Readout Mitigated\`, \`Entanglement Metrics\`, \`Compile Overhead\` |
| **\`optim\`** | \`algo_qaoa_maxcut\` + \`routes\` / \`choose_items\` / \`assign\` / \`portfolio\` / \`job_shop\` + \`engine_*\` | \`Classical Decision\`, \`Solver Report\`, \`Quantum Bitstrings\`, \`Transpile Delta\` |
| **\`qml\`** | \`sample_data\`, \`quantum_features\`, \`quantum_or_classical\`, \`algo_real_amplitudes\` | \`Quantum Features\`, \`QML vs Classical\`, \`zne\`, \`bloch\`, \`entanglement\` |
| **\`qec\`** | \`code_error\`, \`algo_steane_encoder\` / \`algo_repetition_code\`, \`engine_qec_code\`, \`engine_resource_estimate\` | \`Threshold Sweep\`, \`Logical vs Physical Rate\`, \`Corrected Syndromes\`, 4× \`resources\` |`,
    {
      route: 'flow',
      tryIt: 'Open Flow Canvas → Examples → try the field filter pills ("Biology & Life Sciences (150)", "Astronomy & Astrophysics (150)", "2026 Worldwide Frontiers (200)")!',
    },
  ),

  art(
    'f26-readiness-matrix',
    '13. 2026 Worldwide Quantum Landscape',
    'Current Scenario & Milestones',
    'Global Domain Readiness Matrix: Where Quantum Delivers Value (2026–2035)',
    'Not every sport uses the same shoes! Some fields like PQC need action TODAY, while full protein-scale quantum simulation grows step-by-step as logical qubits scale up.',
    `## 1. Honest Worldwide Readiness by Field
| Field | Examples in App | What Works Today (2026) | What Needs Full FTQC (2029–2035+) |
|---|---|---|---|
| **Post-Quantum Cryptography (PQC)** | \`Q926\`–\`Q950\` | **Deploy NOW** (NIST FIPS 203/204/205 against Harvest-Now-Decrypt-Later) | Shor RSA-2048 attacks (~millions of physical qubits) |
| **Quantum Chemistry & Catalysts** | \`Q051\`–\`Q075\`, \`Q526\`–\`Q550\`, \`Q876\`–\`Q900\` | Small active spaces, SQD/VQE + ZNE, metalloenzyme proxies | Full FeMo-co / PSII / battery electrolytes (100+ logical qubits) |
| **Biology & Structural Biophysics** | \`Q501\`–\`Q650\` | Hybrid AI + quantum active-site/folding loops, Q4Bio genomics | Whole-enzyme proton tunneling & de novo drug lead physics |
| **Astronomy & Astrophysics** | \`Q651\`–\`Q800\` | LISA/GW QNN prototypes, SYK/neutrino small-N lattice sims, SKA/mission QAOA | Trillion-template LIGO Grover & large-N supernova neutrino halos |
| **Fusion Plasma & Lattice Gauge** | \`Q851\`–\`Q875\` | 1+1D Schwinger/SU(2) digital sims, tokamak ELM QML | 3+1D Lattice QCD & full gyrokinetic turbulence |
| **Combinatorial Ops (6G, EDA, Space)** | \`Q776\`–\`Q800\`, \`Q951\`–\`Q1000\` | QAOA benchmarking beside exact classical solvers | Large structured speedups with low-overhead logical qubits |

## 2. How Sansqrit Visual Keeps Every Domain Honest
Every simulation carries a Truth Label (\`exact\`, \`simulated\`, \`approximate\`, \`estimate\`, \`illustrative\`). Local desktop runs never claim quantum advantage—they let students, researchers, and engineers prototype authentic circuits, measure real noise, size fault-tolerant budgets, and export production-ready OpenQASM 3.0 / Qiskit / Cirq / PennyLane / Rust code.`,
    {
      route: 'estimator',
      tryIt: 'Open Resource Estimator (#/estimator) to compare physical qubit requirements for 100 logical qubits at 10⁻³ vs 10⁻⁴ error rates!',
    },
  ),

  art(
    'f26-docs-and-files',
    '13. 2026 Worldwide Quantum Landscape',
    'Using the 1,000-Example Bank',
    'Where Every Example File, Rust Binary & Markdown Reference Lives',
    'Nothing is hidden in a secret black box—every single example is saved as real files you can open, edit, share on Git, or train AI models on!',
    `## 1. Repository Map of All 1,000 Quantum Workflows
- **Generator & Domain Definitions**:
  - \`src/flow/quantum_domains.js\` — Core 20 industry/science groups (\`Q001\`–\`Q500\`)
  - \`src/flow/domains_biology.js\` — 6 Biology & Life Sciences groups (\`Q501\`–\`Q650\`)
  - \`src/flow/domains_astronomy.js\` — 6 Astronomy & Astrophysics groups (\`Q651\`–\`Q800\`)
  - \`src/flow/domains_frontiers_2026.js\` — 8 Worldwide 2026 Frontier groups (\`Q801\`–\`Q1000\`)
  - \`src/flow/quantum_examples_500.js\` — 5 verified 22–25 block builders + zero-crate Rust compiler
- **Materialized Git Folders**:
  - \`examples/quantum/<groupSlug>/<ID>_<slug>.sq\` — Loadable JSON visual flow diagram
  - \`examples/quantum/<groupSlug>/<ID>_<slug>.rs\` — Standalone zero-crate Rust executable
  - \`examples/quantum/<groupSlug>/README.md\` — Group index with Problem + Block Answer tables
- **Documentation & AI Knowledge**:
  - \`docs/QUANTUM_2026_RESEARCH_AND_EXAMPLES.md\` — Full research guide + Q501–Q1000 catalog
  - \`llms.txt\`, \`llms-full.txt\`, \`public/llms-full.txt\` — LLM-crawlable knowledge base
  - \`datasets/huggingface/\` — Structured JSONL & SFT instruction datasets`,
    {
      route: 'workspace',
      tryIt: 'Open any `.sq` file from `examples/quantum/bio-protein/` or `examples/quantum/astro-gw/` directly in Flow Canvas!',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 14 — QUANTUM COMPUTING IN BIOLOGY & LIFE SCIENCES (Q501–Q650, 7 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'bio-overview',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Biology Overview',
    'Why Living Cells Need Quantum Physics: 150 Biological Workflows (Q501–Q650)',
    'Classical AI like AlphaFold is amazing at taking a photo of a folded origami bird—but quantum computing shows you the actual forces folding the paper, electrons jumping inside enzymes, and protons tunneling through walls!',
    `## 1. The 2026 Convergence of Biology and Quantum Computing
Even after AlphaFold revolutionized static protein structure prediction, **six biological frontiers still hit exponential classical walls**:
1. **Protein Folding & Structural Biophysics (\`Q501\`–\`Q525\`)**: Free-energy landscapes, mRNA pseudoknots, Cryo-EM ensembles, and allosteric transitions (inspired by Kipu/IonQ 3D folding & Haiqu 120-qubit structural circuits).
2. **Quantum Biology & Enzyme Catalysis (\`Q526\`–\`Q550\`)**: Photosynthetic exciton coherence (FMO/PSII), deep proton tunneling in enzymes (KIE ≈ 80), avian cryptochrome radical-pair compasses, metalloenzyme FeMo-co nitrogenase, and engineered **biological fluorescent-protein qubits**.
3. **Genomics, CRISPR & Precision Medicine (\`Q551\`–\`Q575\`)**: Wellcome Leap **Q4Bio** de novo genome assembly, diploid haplotype MaxCut phasing, CRISPR-Cas9 off-target Grover search & cleavage electrostatics, scRNA-seq, and neoantigen vaccine panels.
4. **Neuroscience, Ion Channels & Connectomics (\`Q576\`–\`Q600\`)**: KcsA potassium-channel selectivity filters, DTI brain connectome community cuts, pre-ictal EEG seizure QML, rhodopsin vision isomerization, and Posner nuclear-spin coherence.
5. **Oncology, Immunotherapy & mRNA/LNP Design (\`Q601\`–\`Q625\`)**: KRAS G12C covalent warhead VQE, LNP ionizable lipid pKa tuning, mRNA codon+structure co-optimization, CAR-T AND-gated antigen selection, PROTAC linkers, and IMRT radiotherapy beams.
6. **Synthetic Biology, Agriculture & Ecosystems (\`Q626\`–\`Q650\`)**: Metabolic flux balance, plastic-eating PETase catalysis, RuBisCO CO2 selectivity, CRISPR drought-tolerant rice trait stacking, and coral-reef resilience networks.

## 2. How to Explore All 150 Biology Workflows
Open **Flow Canvas → Examples → Biology & Life Sciences (150)**, pick any of the 6 Biology groups, read its **Problem** and **Answer (using blocks)** right on the card, then click **Open in Canvas** and press **Run**!`,
    {
      diagram: 'bio_quantum_lab',
      route: 'flow',
      tryIt: 'Open Flow Canvas → Examples → click "Biology & Life Sciences (150)" to browse all 6 Biology groups!',
    },
  ),

  art(
    'bio-protein-guide',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Six Biology Domains',
    'Protein Folding & Structural Biophysics (Q501–Q525): Worked Problems & Block Answers',
    'Think of folding a long beaded necklace so sticky beads touch inside while water-loving beads face outside—with billions of ways to fold, quantum blocks test whole energy valleys at once!',
    `## 1. Scientific Context
Static structure prediction does not give you **folding pathways**, **pseudoknotted mRNA hairpins**, **Cryo-EM substate ensembles**, or **water-bridge ligand displacement energies**. Those require thermodynamic free-energy minimization and multireference electrostatics.

## 2. Featured Worked Problems & Block Answers
- **\`Q501\` — 3D Polypeptide Hydrophobic-Polar Lattice Folding**:
  - *Problem*: Find the minimum free-energy 3D fold of a 12-residue HP polypeptide where classical heuristics stall in kinetic traps.
  - *Block Answer*: \`algo_qaoa_maxcut\` + \`transpile\` + \`simulate\` + \`bar_chart\` sample low-energy HP contact bitstrings while \`choose_items\` and \`engine_optimize_model\` verify the exact classical contact energy and \`zne\` corrects noisy expectation bias.
- **\`Q502\` — mRNA Hairpin Secondary Structure Free-Energy Folding**:
  - *Problem*: Minimize base-pairing free energy for a 48-nt mRNA vaccine stem-loop containing pseudoknots.
  - *Block Answer*: \`algo_qaoa_maxcut\` + \`noisy_run\` + \`zne\` evaluate pseudoknot interaction graphs against \`choose_items\` optimal selection and report FTQC scaling in \`resources\`.
- **\`Q503\` — Alpha-Helix Hydrogen-Bond Cooperativity VQE**:
  - *Problem*: Quantify non-additive electronic polarization across stacked backbone N–H···O=C hydrogen bonds.
  - *Block Answer*: \`molecule\` + \`bond_scan\` + \`vqe\` compute cooperative dissociation energies vs exact FCI in \`PES Scan Data\` and \`Dissociation Curve\`.
- **\`Q505\` — Cryo-EM Conformational Ensemble Substate Clustering**:
  - *Problem*: Partition noisy Cryo-EM 2D projections into discrete active/inactive kinase basins.
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` embed conformational descriptors into ZZ feature maps and report head-to-head accuracy in \`QML vs Classical\`.

## 3. Complete Range Covered (\`Q501\`–\`Q525\`)
Covers HP lattice folding (\`Q501\`), mRNA hairpins (\`Q502\`), alpha-helix cooperativity (\`Q503\`), amyloid-beta fibrils (\`Q504\`), Cryo-EM clustering (\`Q505\`), IDPs (\`Q506\`), GroEL chaperonin (\`Q507\`), disulfide topology (\`Q508\`), GPCR activation (\`Q509\`), antibody CDR-H3 (\`Q510\`), MHC-I neoantigens (\`Q511\`), cryptic pockets (\`Q512\`), structured water (\`Q513\`), aquaporin gating (\`Q514\`), prion conversion (\`Q515\`), collagen puckering (\`Q516\`), ribosome peptidyl transfer (\`Q517\`), rotamer design (\`Q518\`), viral capsids (\`Q519\`), NMR NOE folding (\`Q520\`), Spike-ACE2 (\`Q521\`), protein-protein docking (\`Q522\`), nucleosome tension (\`Q523\`), enzyme thermostability (\`Q524\`), and Cryo-ET alignment (\`Q525\`).`,
    {
      route: 'flow',
      tryIt: 'Open `Q501` (3D Polypeptide Folding) or `Q505` (Cryo-EM Clustering) in Flow Canvas and press Run!',
    },
  ),

  art(
    'bio-quantum-guide',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Six Biology Domains',
    'Quantum Biology & Enzyme Catalysis (Q526–Q550): Tunneling, Photosynthesis & Bio-Qubits',
    'Nature invented quantum technology billions of years ago! Plants use quantum waves to catch sunlight at ~100% efficiency, enzymes let protons walk straight through energy walls, and migrating birds carry a quantum compass in their eyes!',
    `## 1. Why Classical Chemistry Breaks Down in Living Enzymes
Metalloenzymes like **nitrogenase (FeMo-co)**, **Photosystem II (Mn4CaO5)**, and **Cytochrome P450** contain strongly correlated transition-metal d-electrons where classical Density Functional Theory (DFT) fails qualitatively. Meanwhile, enzymes like **soybean lipoxygenase-1** exhibit Kinetic Isotope Effects (KIE ≈ 80) driven by room-temperature **quantum proton tunneling**.

## 2. Featured Worked Problems & Block Answers
- **\`Q526\` — FMO Photosynthetic Complex Exciton Coherence**:
  - *Block Answer*: \`algo_quantum_walk\` + \`noisy_run\` + \`entanglement\` model environment-assisted quantum transport across chromophores and measure coherence persistence under dephasing.
- **\`Q527\` — Photosystem II Mn4CaO5 Oxygen-Evolving Cluster**:
  - *Block Answer*: \`spin_model\` + \`lowest_energy\` + \`vqe\` resolve Heisenberg spin-ladder ground states against exact diagonalization in \`Exact Ground Energy\` and \`VQE Converged Energy\`.
- **\`Q529\` — Soybean Lipoxygenase-1 Deep Proton Tunneling (KIE ~ 80)**:
  - *Block Answer*: \`molecule\` + \`bond_scan\` + \`vqe\` + \`zne\` trace donor-acceptor barrier narrowing across distance factors in \`PES Scan Data\` and \`Dissociation Curve\`.
- **\`Q530\` — Avian Cryptochrome-4 Radical-Pair Magnetoreception**:
  - *Block Answer*: \`algo_bell\` + \`expectation\` + \`noisy_run\` + \`entanglement\` track singlet-triplet coherence of \`[FAD•− TrpH•+]\` radical pairs in \`Entanglement Metrics\`.
- **\`Q534\` — Fluorescent Protein Biological Qubit (eYFP) Spin Sensor**:
  - *Block Answer*: \`algo_qpe\` + \`noisy_run\` + \`bloch\` + \`expectation\` resolve nanomolar intracellular magnetic phase shifts on engineered living-cell protein qubits.

## 3. Full Range (\`Q526\`–\`Q550\`)
Includes FMO (\`Q526\`), PSII (\`Q527\`), alcohol dehydrogenase (\`Q528\`), lipoxygenase (\`Q529\`), cryptochrome compass (\`Q530\`), DNA tautomerism (\`Q531\`), FeMo-co nitrogenase (\`Q532\`), CYP450 (\`Q533\`), eYFP bio-qubit (\`Q534\`), DNA hole transport (\`Q535\`), olfaction (\`Q536\`), luciferin (\`Q537\`), [FeFe]-hydrogenase (\`Q538\`), carbonic anhydrase (\`Q539\`), B12 mutase (\`Q540\`), LHCII (\`Q541\`), ATP synthase (\`Q542\`), PCET (\`Q543\`), SOD (\`Q544\`), chorismate mutase (\`Q545\`), photolyase (\`Q546\`), DHFR (\`Q547\`), magnetosomes (\`Q548\`), MMP9 (\`Q549\`), and artificial photosynthesis (\`Q550\`).`,
    {
      route: 'flow',
      tryIt: 'Open `Q526` (FMO Photosynthesis) and `Q532` (Nitrogenase FeMo-co) to see both `algo` and `chem` block architectures in action!',
    },
  ),

  art(
    'bio-genomics-guide',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Six Biology Domains',
    'Genomics, CRISPR & Precision Medicine (Q551–Q575): Q4Bio Workflows',
    'Reading a human genome is like reassembling a 3-billion-piece jigsaw puzzle shredded into tiny strips—and CRISPR is a pair of molecular scissors that needs to cut ONLY the exact broken word!',
    `## 1. Real-World Genomic Bottlenecks
Consortia like **Wellcome Leap Q4Bio** (Oxford, Wellcome Sanger Institute, Quantinuum) target combinatorial genomic problems that strain classical aligners: repetitive structural variants, diploid haplotype phasing, off-target CRISPR-Cas9 mismatch scanning, and high-dimensional single-cell transcriptomics.

## 2. Featured Worked Problems & Block Answers
- **\`Q551\` — De Novo Genome Overlap-Layout-Consensus Assembly**:
  - *Block Answer*: \`routes\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` compute shortest contiguous contig paths in \`Classical Decision\` alongside QAOA bitstrings and \`Transpile Delta\`.
- **\`Q552\` — Diploid Haplotype Phasing MaxCut Partitioning**:
  - *Block Answer*: \`algo_qaoa_maxcut\` + \`simulate\` + \`bar_chart\` separate conflicting maternal/paternal SNP read graphs while \`zne\` and \`readout_fix\` suppress switch errors.
- **\`Q553\` — CRISPR-Cas9 Guide RNA Off-Target Mismatch Search**:
  - *Block Answer*: \`algo_grover\` + \`simulate\` + \`bar_chart\` amplify high-specificity 20-nt spacer indices with quadratic oracle speedup.
- **\`Q555\` — Single-Cell RNA-Seq Rare Cell-Type Quantum Classifier**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` evaluate entangled ZZ kernel vs classical precision in \`QML vs Classical\`.

## 3. Full Range (\`Q551\`–\`Q575\`)
Covers genome assembly, haplotype phasing, CRISPR-Cas9 Grover & R-loop electrostatics, scRNA-seq, spatial transcriptomics, neoantigen panels, CYP2D6 pharmacogenomics, polygenic epistasis, CpG methylation, gut microbiome, AMR resistance motifs, phylogenetics, gene-regulatory attractors, Mendelian variants, multiplex PCR primers, prime-editing pegRNAs, CNV QFT, multi-omics survival, HLA transplant matching, nanopore 5mC squiggles, DNA data-storage QEC, ancestry PCA, BB84 federated biobanks, and ctDNA MRD counting.`,
    {
      route: 'flow',
      tryIt: 'Open `Q553` (CRISPR-Cas9 Off-Target Search) or `Q572` (Synthetic DNA Storage QEC) in Flow Canvas!',
    },
  ),

  art(
    'bio-neuro-guide',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Six Biology Domains',
    'Neuroscience, Ion Channels & Connectomics (Q576–Q600)',
    'Your brain has 86 billion neurons wired like a planetary internet, and every thought starts with tiny potassium and sodium ions squeezing one-by-one through nanometer molecular tunnels!',
    `## 1. Quantum Tools for the Brain & Nervous System
From atomic-scale ion selectivity inside **KcsA potassium channels** and 200-femtosecond **retinal rhodopsin photoisomerization** to macro-scale **DTI white-matter connectome partitioning**, **OPM-MEG quantum brain sensors**, and **pre-ictal epileptic seizure QML**, neuroscience spans both quantum biophysics and hard graph/signal problems.

## 2. Featured Worked Problems & Block Answers
- **\`Q576\` — Potassium Channel KcsA Selectivity Filter Ion Tunneling**:
  - *Block Answer*: \`molecule\` + \`bond_scan\` + \`vqe\` compute K+ vs Na+ coordination binding curves in \`Dissociation Curve\` and \`VQE Converged Energy\`.
- **\`Q577\` — Human Brain Connectome Modularity Partitioning (QAOA)**:
  - *Block Answer*: \`assign\` + \`algo_qaoa_maxcut\` + \`bar_chart\` resolve cortical community clusters in \`Quantum Bitstrings\` with classical parity checks.
- **\`Q578\` — EEG Epileptic Seizure Onset Quantum Classifier**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` measure pre-ictal detection performance in \`QML vs Classical\`.
- **\`Q588\` — MEG Magnetoencephalography Quantum Sensor Array Inversion**:
  - *Block Answer*: \`algo_hhl_2x2\` + \`simulate\` + \`transpile\` invert regularized cortical dipole localization matrices and export target SDK code.

## 3. Full Range (\`Q576\`–\`Q600\`)
Also covers Hopfield spin-glass memory (\`Q579\`), rhodopsin vision (\`Q580\`), dopamine D2 (\`Q581\`), BBB permeability (\`Q582\`), fMRI spectral QFT (\`Q583\`), Posner spin coherence (\`Q584\`), DBS electrodes (\`Q585\`), Nav1.7 pain blockers (\`Q586\`), Alzheimer tau cascades (\`Q587\`), gamma synchronization (\`Q589\`), BCI decoding (\`Q590\`), SNARE fusion (\`Q591\`), myelin conduction (\`Q592\`), stroke collateral routing (\`Q593\`), GABA-A anesthetics (\`Q594\`), sleep stages (\`Q595\`), alpha-synuclein (\`Q596\`), tubulin tryptophan superradiance (\`Q597\`), cochlear implants (\`Q598\`), circadian clocks (\`Q599\`), and neural spike sorting (\`Q600\`).`,
    {
      route: 'flow',
      tryIt: 'Open `Q577` (Brain Connectome QAOA) or `Q580` (Retinal Rhodopsin) in Flow Canvas!',
    },
  ),

  art(
    'bio-therapeutics-guide',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Six Biology Domains',
    'Oncology, Immunotherapy & mRNA/LNP Design (Q601–Q625)',
    'Designing a modern cancer medicine is like sending a tiny smart submarine through the bloodstream that unlocks ONLY cancer cells and leaves healthy cells untouched!',
    `## 1. Physics-Accurate Therapeutics Beyond Trial-and-Error
Modern pharma collaborations (IBM + Moderna on mRNA/LNPs, covalent KRAS/kinase chemistry, PROTAC degraders, and IMRT beam optimization) combine classical AI screening with physics-accurate quantum calculations on critical binding pockets and combinatorial treatment designs.

## 2. Featured Worked Problems & Block Answers
- **\`Q601\` — KRAS G12C Covalent Warhead Electrophilicity VQE**:
  - *Block Answer*: \`molecule\` + \`bond_scan\` + \`vqe\` calculate cysteine-12 thiol covalent attack barriers in \`Dissociation Curve\` with \`zne\` mitigation.
- **\`Q602\` — Lipid Nanoparticle (LNP) Ionizable Headgroup pKa Tuning**:
  - *Block Answer*: \`bond_scan\` + \`lowest_energy\` + \`vqe\` optimize endosomal-escape protonation energy (target pKa ~ 6.4) in \`VQE Converged Energy\`.
- **\`Q604\` — CAR-T Dual-Antigen Logic-Gate Target Selection**:
  - *Block Answer*: \`choose_items\` + \`algo_qaoa_maxcut\` + \`bar_chart\` select AND-gated tumor surface pairs minimizing off-tumor toxicity in \`Classical Decision\`.
- **\`Q606\` — IMRT Radiotherapy Beamlet Angle & Dose Optimization**:
  - *Block Answer*: \`choose_items\` + \`engine_linear_program\` + \`algo_qaoa_maxcut\` compute spinal-cord-sparing beam angles and export compiled SDK circuits.

## 3. Full Range (\`Q601\`–\`Q625\`)
Covers KRAS G12C, LNP pKa, mRNA codon+structure, CAR-T gates, PROTAC linkers, IMRT beams, multi-drug scheduling, PD-1/PD-L1, ADC linkers, tumor clonal trees, clinical-trial stratification, AMPs, PARP1, 177Lu-PSMA, BiTE affinity, histopathology QML, siRNA off-targets, p53 Y220C, TCR cross-reactivity, CYP3A4 DILI, oncolytic virus packaging, PK ODE HHL, CAR-T cold chain, molecular glues, and clinical adverse-event QAE.`,
    {
      route: 'flow',
      tryIt: 'Open `Q601` (KRAS G12C VQE) or `Q606` (IMRT Radiotherapy) in Flow Canvas and inspect `Dissociation Curve` / `Classical Decision`!',
    },
  ),

  art(
    'bio-ecology-guide',
    '14. Biology & Life Sciences (Q501–Q650)',
    'Six Biology Domains',
    'Synthetic Biology, Agriculture & Ecosystems (Q626–Q650)',
    'From bacteria that eat ocean plastic bottles to drought-proof rice and coral-reef rescue maps, quantum blocks help engineer a healthier living planet!',
    `## 1. Feeding 10 Billion People & Restoring Ecosystems
Engineered microbes, next-generation biocatalysts (**PETase**, **RuBisCO**, **pMMO methanotrophs**), multi-gene CRISPR crop trait stacking, and planetary conservation corridors combine quantum catalysis with constrained resource optimization.

## 2. Featured Worked Problems & Block Answers
- **\`Q626\` — Engineered E. coli Metabolic Flux Balance Optimization**:
  - *Block Answer*: \`choose_items\` + \`engine_linear_program\` + \`algo_qaoa_maxcut\` identify optimal knockout flux pathways in \`Classical Decision\` and \`Quantum Bitstrings\`.
- **\`Q627\` — PETase Plastic-Eating Enzyme Ester-Cleavage Barrier**:
  - *Block Answer*: \`molecule\` + \`bond_scan\` + \`vqe\` compute Ser-His-Asp catalytic ester hydrolysis barriers in \`Dissociation Curve\`.
- **\`Q628\` — RuBisCO CO2 vs O2 Carboxylation Selectivity VQE**:
  - *Block Answer*: \`bond_scan\` + \`lowest_energy\` + \`vqe\` evaluate photorespiration suppression energetics and size FTQC qubit cost in \`resources\`.
- **\`Q631\` — Coral Reef Thermal-Bleaching Resilience Corridor Cut**:
  - *Block Answer*: \`assign\` + \`algo_qaoa_maxcut\` + \`bar_chart\` identify high-connectivity larval-source reefs for Marine Protected Areas.

## 3. Full Range (\`Q626\`–\`Q650\`)
Includes metabolic flux, PETase, RuBisCO, bioreactor fermentation, drought-tolerant rice, coral reefs, precision irrigation/fertilizer, genetic toggle switches, biodiversity corridors, algal raceways, soil rhizobia, lignin biofuels, food-web cascades, vertical farms, zoonotic wastewater sentinels, bee-colony stress QML, cell-free synthesis, invasive-species drones, cultivated-meat media, mangrove blue carbon, pest RNAi Grover search, reforestation mixes, methanotrophs, aquaculture hypoxia, and biosensor riboswitches.`,
    {
      route: 'flow',
      tryIt: 'Open `Q627` (PETase Plastic-Eating Enzyme) or `Q631` (Coral Reef Corridors) in Flow Canvas!',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 15 — QUANTUM COMPUTING IN ASTRONOMY & ASTROPHYSICS (Q651–Q800, 7 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'astro-overview',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Astronomy Overview',
    'Quantum Tools for the Cosmos: 150 Astronomy & Astrophysics Workflows (Q651–Q800)',
    'Space telescopes and radio dishes flood Earth with millions of gigabytes of starlight, ripples in spacetime, and radio whispers—quantum blocks help catch black holes colliding, map invisible dark matter, and sniff alien atmospheres!',
    `## 1. Why Modern Astronomy Needs Quantum Computing
Next-generation observatories (**LIGO O5 / LISA**, **Square Kilometre Array (SKA)**, **Event Horizon Telescope (EHT)**, **JWST**, **Rubin LSST**, **Euclid**, and **Roman**) face three computational walls:
1. **Exascale Signal Search**: LIGO/Virgo/KAGRA matched-filtering checks trillions of waveforms; SKA correlates tens of thousands of radio baselines in real time.
2. **Genuine Many-Body Quantum Astrophysics**: Collective neutrino flavor oscillations inside exploding supernovae, **SYK holographic black-hole scrambling**, dense neutron-star matter, and primordial **HeH+/H2/LiH** molecular chemistry are inherently quantum mechanical.
3. **NP-Hard Space Mission & Observatory Scheduling**: Ordering JWST slews, preventing LEO mega-constellation Kessler collisions, deflecting Near-Earth Asteroids, and allocating Deep Space Network 70 m antennas.

## 2. Six Dedicated Astronomy Groups (\`Q651\`–\`Q800\`)
- **Gravitational Waves & Multi-Messenger Signals** (\`Q651\`–\`Q675\`)
- **Radio Interferometry, Pulsars & VLBI Imaging** (\`Q676\`–\`Q700\`)
- **Exoplanets, JWST Spectroscopy & Astrobiology** (\`Q701\`–\`Q725\`)
- **Cosmology, Dark Matter & Black Hole Physics** (\`Q726\`–\`Q750\`)
- **Supernovae, Neutrinos & Nuclear Astrophysics** (\`Q751\`–\`Q775\`)
- **Space Missions, Astrodynamics & Planetary Defense** (\`Q776\`–\`Q800\`)`,
    {
      diagram: 'astro_quantum_lab',
      route: 'flow',
      tryIt: 'Open Flow Canvas → Examples → click "Astronomy & Astrophysics (150)" to filter directly to all 6 Astronomy groups!',
    },
  ),

  art(
    'astro-gw-guide',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Six Astronomy Domains',
    'Gravitational Waves & Multi-Messenger Signals (Q651–Q675)',
    'When two black holes crash together a billion light-years away, they send a tiny ripple through spacetime smaller than a proton—Grover search and Quantum Neural Networks help spot that whisper inside loud Earth vibrations!',
    `## 1. Real-World Gravitational-Wave Milestones (2025–2026)
- **Grover Matched Filtering**: Offers quadratic O(√N) speedup over classical template-bank searches across compact-binary inspiral waveforms (\`Q651\`).
- **LISA Low-Latency QNNs**: Quantum Neural Networks classify simulated space-based millihertz GW signals from white-dwarf foreground noise at >98% accuracy for rapid electromagnetic follow-up (\`Q652\`).
- **Pulsar Timing Arrays (NANOGrav/IPTA)**: Detect nanohertz stochastic gravitational-wave backgrounds via cross-pulsar Hellings-Downs correlations (\`Q657\`).

## 2. Featured Worked Problems & Block Answers
- **\`Q651\` — LIGO/Virgo/KAGRA Grover Matched-Filtering Template Search**:
  - *Block Answer*: \`algo_grover\` + \`simulate\` + \`bar_chart\` amplify the matching coalescence template index while \`transpile\` + \`resources\` audit hardware CX depth and FTQC qubit counts.
- **\`Q652\` — LISA Space-Based Gravitational-Wave QNN Real-Time Detector**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` output head-to-head GW detection precision in \`QML vs Classical\`.
- **\`Q658\` — Kilonova Optical/X-Ray Follow-Up Telescope Triage**:
  - *Block Answer*: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` compute minimum-slew-time sky-tile tours across 60 deg² skymaps in \`Classical Decision\`.

## 3. Full Range (\`Q651\`–\`Q675\`)
Covers LIGO Grover, LISA QNN, chirp-mass QPE, eccentric swap-test overlap, BNS tidal QFT, glitch QML, NANOGrav PTAs, kilonova routing, Kerr ringdown IQFT, spinning neutron-star quantum counting, EMRIs, 5-detector HHL triangulation, squeezed-light readout mitigation, cosmic strings, supernova GW bounce, lensed echoes, primordial BH QAE, IceCube+GW fusion, Einstein Telescope QSP seismic filter, IMBH trees, LISA white-dwarf subtraction, GW memory, LISA laser GHZ sync, standard-siren H0 walk, and dynamic alert telemetry.`,
    {
      route: 'flow',
      tryIt: 'Open `Q651` (LIGO Grover Matched Filtering) or `Q652` (LISA QNN Detector) in Flow Canvas and click Run!',
    },
  ),

  art(
    'astro-radio-guide',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Six Astronomy Domains',
    'Radio Interferometry, Pulsars & VLBI Imaging (Q676–Q700)',
    'Linking radio dishes all around planet Earth turns the whole globe into one gigantic camera lens—quantum Fourier blocks and QAOA help turn faint radio static into razor-sharp black-hole pictures!',
    `## 1. Tackling SKA & Event Horizon Telescope Data Floods
Radio interferometry combines pairs of antennas (scaling quadratically with dish count) to reconstruct Fourier sky visibilities. Quantum IQFT/QFT, QAOA phase unwrapping, Grover FRB dedispersion, and QML satellite-RFI excision directly address SKA and EHT bottlenecks.

## 2. Featured Worked Problems & Block Answers
- **\`Q676\` — Event Horizon Telescope (EHT) Sparse VLBI Image Reconstruction**:
  - *Block Answer*: \`algo_iqft\` + \`simulate\` + \`zne\` perform Fourier visibility-to-sky inversion and track fidelity under realistic gate noise.
- **\`Q677\` — Square Kilometre Array (SKA) Subarray Observation Scheduling**:
  - *Block Answer*: \`assign\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` assign 197 dishes cleanly across pulsar, HI, and transient surveys in \`Classical Decision\`.
- **\`Q679\` — Fast Radio Burst (FRB) Dispersion-Measure Grover Search**:
  - *Block Answer*: \`algo_grover\` + \`simulate\` + \`bar_chart\` amplify true millisecond FRB dispersion bins quadratically faster.
- **\`Q680\` — Radio Frequency Interference (RFI) Satellite-Streak Excision**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` flag LEO satellite transmitter interference in \`QML vs Classical\`.

## 3. Full Range (\`Q676\`–\`Q700\`)
Also covers VLBI phase unwrapping, MeerKAT/LOFAR HHL self-calibration, pulsar glitches, 21 cm Reionization QSP foreground filter, VLBI atomic-clock GHZ sync, SKA correlator job-shop, double-pulsar QFT, space-VLBI baselines, Faraday rotation, solar CME radio bursts, ALMA line de-blending, Breakthrough Listen drift search, lunar far-side radio arrays, repeating FRB QPE, radio-galaxy QML, HERA redundant baselines, AGN jet knots, SKA archive tiering, optical/radio quantum repeaters, pulsar pair plasma, and ALMA dish de-icing.`,
    {
      route: 'flow',
      tryIt: 'Open `Q676` (EHT Black-Hole VLBI) or `Q677` (SKA Subarray Scheduling) in Flow Canvas!',
    },
  ),

  art(
    'astro-exoplanets-guide',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Six Astronomy Domains',
    'Exoplanets, JWST Spectroscopy & Astrobiology (Q701–Q725)',
    'When a distant planet passes in front of its star, starlight filters through its alien sky like sunlight through stained glass—quantum blocks read those chemical colors to hunt for signs of life!',
    `## 1. JWST, TESS/PLATO & Astrobiology in 2026
Isolating 84-ppm Earth-analog transits hidden under active starspots, classifying biotic CH4 + CO2 + DMS disequilibrium in **JWST NIRSpec/MIRI** spectra, and computing exact rovibrational curves of primordial **HeH+**, **H2**, and **LiH** are ideal showcases for QML and VQE blocks.

## 2. Featured Worked Problems & Block Answers
- **\`Q701\` — JWST NIRSpec Exoplanet Atmospheric Biosignature Classifier**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` separate biotic vs volcanic sub-Neptune spectra in \`QML vs Classical\` alongside \`zne\`.
- **\`Q702\` — Primordial Interstellar HeH+ Molecular Line VQE**:
  - *Block Answer*: \`molecule\` + \`bond_scan\` + \`vqe\` compute exact helium-hydride dissociation curves in \`Dissociation Curve\` and \`PES Scan Data\`.
- **\`Q705\` — TRAPPIST-1 Seven-Planet Mean-Motion Resonance Stability**:
  - *Block Answer*: \`choose_items\` + \`algo_qaoa_maxcut\` + \`bar_chart\` identify dynamically stable Laplace-chain orbital configurations.
- **\`Q708\` — Habitable Worlds Observatory (HWO) Coronagraph Wavefront Control**:
  - *Block Answer*: \`choose_items\` + \`engine_linear_program\` + \`algo_qaoa_maxcut\` compute 10⁻¹⁰ starlight-suppression deformable-mirror actuator patterns.

## 3. Full Range (\`Q701\`–\`Q725\`)
Covers JWST biosignatures, HeH+, TESS/PLATO starspot detrending, radial-velocity granulation, TRAPPIST-1, interstellar H2 grain catalysis, primordial LiH cooling, HWO coronagraphs, JWST thermal phase curves, Titan-like hazes, Roman rogue-planet microlensing, JWST/Ariel target portfolios, prebiotic amino-acid radicals, TTV HHL inversion, super-Earth iron spin crossover, Europa/Enceladus plumes, cloud-deck swap tests, protoplanetary dust walks, M-dwarf superflare QAE, CRIRES+ Grover line search, exomoons, Martian brines, Fulton-valley photoevaporation, Gaia astrometry, and multi-telescope campaigns.`,
    {
      route: 'flow',
      tryIt: 'Open `Q701` (JWST Biosignature Classifier) or `Q702` (Primordial HeH+ VQE) in Flow Canvas!',
    },
  ),

  art(
    'astro-cosmology-guide',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Six Astronomy Domains',
    'Cosmology, Dark Matter & Black Hole Physics (Q726–Q750)',
    'Can a quantum computer act like a tiny black hole in a lab? With the SYK model and holographic error-correcting codes, physicists test how black holes scramble information and how invisible dark matter whispers to superconducting qubits!',
    `## 1. Fundamental Cosmic Frontiers in 2025–2026
- **SYK Holography & Black-Hole Scrambling**: The Sachdev-Ye-Kitaev model bridges maximal quantum chaos on a boundary with AdS2 black-hole gravity in the bulk (\`Q726\`, \`Q727\`, \`Q734\`).
- **Superconducting-Qubit Dark-Matter Sensors**: Networks of superconducting qubits act as ultra-sensitive single-microwave-photon detectors hunting galactic dark-matter axions (\`Q728\`).
- **JWST High-Redshift "Black Hole Stars" (MoM-BH*)**: Deep JWST spectroscopy uncovered primordial gas-enshrouded black-hole seeds at z > 10 (\`Q730\`).

## 2. Featured Worked Problems & Block Answers
- **\`Q726\` — Sachdev-Ye-Kitaev (SYK) Black-Hole Quantum Chaos Scrambling**:
  - *Block Answer*: \`algo_heisenberg_xxz\` + \`entanglement\` + \`bloch\` + \`zne\` track scrambling and bipartite entanglement growth in \`Entanglement Metrics\`.
- **\`Q727\` — Hawking Radiation Page-Curve Entanglement Entropy Test**:
  - *Block Answer*: \`algo_ghz\` + \`entanglement\` + \`state\` + \`noisy_run\` measure von Neumann subsystem entropy turnover under ideal vs noisy evolution.
- **\`Q728\` — Axion Haloscope Superconducting Qubit Dark-Matter Sensor**:
  - *Block Answer*: \`algo_bell\` + \`expectation\` + \`readout_fix\` + \`zne\` verify quantum-enhanced microwave-photon sensing fidelity.
- **\`Q737\` — Quantum Error Correction as Holographic Bulk-Boundary Code**:
  - *Block Answer*: \`code_error\` + \`algo_steane_encoder\` + \`readout_fix\` verify bulk-information recovery under boundary erasures in \`Threshold Sweep\`.

## 3. Full Range (\`Q726\`–\`Q750\`)
Includes SYK scrambling, Hawking Page curve, axion haloscopes, cosmic-web QAOA, JWST MoM-BH*, inflaton vacuum decay, weak-lensing HHL mass maps, CMB acoustic QFT, holographic wormhole teleportation, dark-energy w0-wa quantum walks, BAO swap tests, holographic QEC, WIMP vs neutrino-fog QML, primordial f_NL, strong-lensing SMBH QPE, De Sitter QFT, SZ cluster mass QML, fuzzy dark matter, cosmic voids, Lyman-alpha QSP, subhalo stream counting, accretion QPOs, cosmic-quasar CHSH Bell test, final-parsec walk, and alternative-cosmology QAE.`,
    {
      route: 'flow',
      tryIt: 'Open `Q726` (SYK Black-Hole Scrambling) or `Q728` (Axion Dark-Matter Sensor) in Flow Canvas!',
    },
  ),

  art(
    'astro-nuclear-guide',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Six Astronomy Domains',
    'Supernovae, Neutrinos & Nuclear Astrophysics (Q751–Q775)',
    'Every gold ring and iron atom in your blood was forged inside exploding stars! Deep inside a supernova, trillions of ghost-like neutrinos entangle with each other so intensely that only quantum math can track them!',
    `## 1. Extreme Matter Where Mean-Field Physics Fails
Inside a collapsing massive star, neutrino density is so extreme that **neutrino-neutrino forward scattering creates many-body quantum entanglement** across flavor states—changing whether the shock revives and what heavy elements form.

## 2. Featured Worked Problems & Block Answers
- **\`Q751\` — Core-Collapse Supernova Collective Neutrino Flavor Oscillations**:
  - *Block Answer*: \`algo_heisenberg_xxz\` + \`entanglement\` + \`simulate\` + \`zne\` evolve the collective flavor-isospin Hamiltonian and report entanglement-driven flavor swaps in \`Entanglement Metrics\`.
- **\`Q755\` — High-Redshift Gamma-Ray Burst (GRB 250314A) Prompt Classifier**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` rapidly classify ultra-distant cosmic-dawn GRBs in \`QML vs Classical\` to trigger JWST follow-up.
- **\`Q756\` — Solar pp-Chain Deuterium Fusion Tunneling Rate VQE**:
  - *Block Answer*: \`bond_scan\` + \`vqe\` + \`line_chart\` map low-energy Gamow-peak Coulomb barrier profiles in \`Dissociation Curve\`.
- **\`Q758\` — Ultra-High-Energy Cosmic Ray (UHECR) Air-Shower Classifier**:
  - *Block Answer*: \`quantum_features\` + \`quantum_or_classical\` separate iron vs proton primaries above 10¹⁹ eV in \`QML vs Classical\`.

## 3. Full Range (\`Q751\`–\`Q775\`)
Covers collective neutrino oscillations, fast pairwise conversion, r-process nucleosynthesis, neutron-star hyperon EoS, GRB 250314A, solar pp-chain tunneling, magnetar QED vacuum birefringence, UHECR showers, Type Ia flames, Hoyle-state C-12 resonance, white-dwarf crystallization, solar-flare reconnection, IceCube flavor ratios, stiff nuclear-network HHL, X-ray bursters, SNR shock acceleration, SNEWS supernova sync, TDE vs supernova LSST QML, nuclear pasta, blazar TeV overlap, pair-instability mass gap, MRI modes, galactic-center gamma QSP, kilonova lanthanide Grover search, and helioseismology.`,
    {
      route: 'flow',
      tryIt: 'Open `Q751` (Supernova Neutrino Oscillations) or `Q755` (GRB 250314A Classifier) in Flow Canvas!',
    },
  ),

  art(
    'astro-missions-guide',
    '15. Astronomy & Astrophysics (Q651–Q800)',
    'Six Astronomy Domains',
    'Space Missions, Astrodynamics & Planetary Defense (Q776–Q800)',
    'Dodging space junk at 28,000 km/h, nudging dangerous asteroids off course, and steering rovers around dark Moon craters are giant 3D puzzle games made for quantum optimization blocks!',
    `## 1. Operational Spaceflight Optimization in 2026
With thousands of active LEO satellites, Artemis lunar exploration, multi-spacecraft deep-space relays, and planetary-defense initiatives, space agencies solve tightly constrained routing, scheduling, and resource-allocation problems daily.

## 2. Featured Worked Problems & Block Answers
- **\`Q776\` — Near-Earth Asteroid (NEA) Kinetic-Deflection Trajectory Plan**:
  - *Block Answer*: \`choose_items\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` compute highest-deflection launch/payload packages in \`Classical Decision\` and \`Quantum Bitstrings\`.
- **\`Q777\` — LEO Mega-Constellation Debris-Avoidance Maneuver Schedule**:
  - *Block Answer*: \`assign\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` schedule conflict-free conjunction-avoidance burns preventing Kessler cascades.
- **\`Q779\` — JWST & Roman Space Telescope Observation Queue Optimization**:
  - *Block Answer*: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` order sky targets minimizing propellant-burning slews in \`Classical Decision\`.
- **\`Q780\` — Lunar South-Pole Artemis Rover Traverse Path Planning**:
  - *Block Answer*: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` link shadowed ice craters and sunlit solar ridges under battery caps.

## 3. Full Range (\`Q776\`–\`Q800\`)
Covers NEA deflection, LEO debris avoidance, DSN 70 m antennas, JWST/Roman queues, Artemis rovers, Mars cargo, outer-planet gravity-assist tours, active debris removal, satellite QKD handover, cislunar propellant depots, SAR/hyperspectral imaging passes, Rubin satellite-streak avoidance, asteroid mining portfolios, radiation-hardened space QEC, L2 halo station-keeping, Mars laser relays, autonomous lander hazard QML, geomagnetic drag QAE, formation interferometers, Mars sample return, lunar-eclipse power shedding, solar-sail Grover search, CubeSat tomography, cold-atom space gravimeters, and reusable rocket turnaround.`,
    {
      route: 'flow',
      tryIt: 'Open `Q776` (Asteroid Deflection) or `Q780` (Artemis Lunar Rover) in Flow Canvas and press Run!',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 16 — 2026 WORLDWIDE QUANTUM FRONTIERS (Q801–Q1000, 9 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'fr26-overview',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Frontier Overview',
    'Eight Global Frontier Pillars Shaping 2026–2035 (Q801–Q1000)',
    'Beyond biology and outer space, quantum computers are helping humanity build cleaner batteries, tame nuclear fusion stars on Earth, lock our data against future hackers, design 2-nanometer chips, and guide smart-city robots!',
    `## 1. The Eight 2026 Worldwide Frontier Groups (200 Workflows)
1. **Below-Threshold QEC & Logical Qubit Fleets (\`Q801\`–\`Q825\`)**: Surface codes, qLDPC bivariate bicycle codes, real-time FPGA decoding, magic-state T-factories, and cat/erasure qubits.
2. **Hybrid QPU + HPC Quantum-Centric Supercomputing (\`Q826\`–\`Q850\`)**: SQD, Krylov KQD, dynamic QASM 3.0 feed-forward, circuit cutting, classical shadows, and QPU-GPU job routing.
3. **Nuclear Fusion Plasma & High-Energy Physics (\`Q851\`–\`Q875\`)**: Schwinger/SU(2) lattice gauge, tokamak ELM QML, stellarator coils, tungsten-wall tritium VQE, and HL-LHC jet clustering.
4. **Next-Gen Batteries, Carbon Capture & Green Catalysis (\`Q876\`–\`Q900\`)**: Solid-state Li-metal electrolytes, DAC amine-MOFs, iridium-free green hydrogen, ambient nitrogen fixation, and VPP grids.
5. **Climate Modeling, Earth Observation & Sustainability (\`Q901\`–\`Q925\`)**: Atmospheric advection HHL, cyclone intensification QML, wildfire/flood routing, hyperspectral methane detection, and green shipping.
6. **Post-Quantum Cryptography & Zero-Trust Defense (\`Q926\`–\`Q950\`)**: Harvest-Now-Decrypt-Later Shor/Grover sizing, NIST FIPS 203/204/205 migration, BB84/E91 QKD, and DI-QRNG.
7. **Semiconductors, Photonics & Quantum Hardware EDA (\`Q951\`–\`Q975\`)**: 2nm GAA VLSI placement, transmon frequency allocation, neutral-atom tweezer shuttling, EUV hotspot QML, and RTL formal Grover SAT.
8. **Autonomous Robotics, 6G Networks & Smart Cities (\`Q976\`–\`Q1000\`)**: AMR warehouse swarms, 6G RIS beamforming, V2X intersections, GPS-denied quantum inertial navigation, and smart-city traffic.`,
    {
      diagram: 'quantum_2026_map',
      route: 'flow',
      tryIt: 'Open Flow Canvas → Examples → click "2026 Worldwide Frontiers (200)" to explore all 8 groups!',
    },
  ),

  art(
    'fr26-qec',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Below-Threshold QEC & Logical Qubit Fleets (Q801–Q825)',
    'Think of a logical qubit like a superhero team where 17 or 49 physical qubits constantly watch each other’s backs and fix mistakes faster than noise can sneak in!',
    `## 1. Key Problems & Block Answers (\`Q801\`–\`Q825\`)
- **\`Q801\` — Below-Threshold Surface Code Distance-3 Exponential Suppression**: \`code_error\` + \`line_chart\` + \`engine_qec_code\` plot logical vs physical error curves alongside 4-technology FTQC budgets in \`resources\`.
- **\`Q802\` — Bivariate Bicycle qLDPC High-Rate Logical Memory**: \`code_error\` + \`engine_resource_estimate\` + \`resources\` compare constant-rate logical overhead across nanosecond and microsecond qubit platforms.
- **\`Q803\` — Real-Time FPGA MWPM Syndrome Decoder Latency Budget**: \`algo_repetition_code\` + \`readout_fix\` + \`show_table\` verify syndrome readout inversion and dynamic \`qasm3\` export.
- **\`Q804\` — 15-to-1 Magic-State Distillation T-Factory Sizing**: \`engine_resource_estimate\` + \`resources\` compute exact physical qubits and runtimes for 10⁶-T industrial workloads.`,
    {
      route: 'flow',
      tryIt: 'Open `Q801` or `Q804` in Flow Canvas and compare the 4 `resources` tables (`gate_ns_e3`..`gate_us_e4`)!',
    },
  ),

  art(
    'fr26-hpc',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Hybrid QPU + HPC Quantum-Centric Supercomputing (Q826–Q850)',
    'Instead of making a tiny quantum chip do everything alone, classical supercomputers and quantum chips pass the ball back and forth like teammates!',
    `## 1. Key Problems & Block Answers (\`Q826\`–\`Q850\`)
- **\`Q826\` — Sample-Based Quantum Diagonalization (SQD)**: \`vqe\` + \`simulate\` + \`noisy_run\` + \`zne\` benchmark noisy bitstring recovery against exact diagonalization.
- **\`Q827\` — Krylov Quantum Diagonalization (KQD)**: \`algo_ising_trotter\` + \`expectation\` + \`zne\` generate time-evolved Krylov basis matrix elements.
- **\`Q828\` — Dynamic Mid-Circuit Measurement Iterative QPE**: \`algo_iterative_qpe\` + \`transpile\` + \`export_circuit\` emit native OpenQASM 3.0 feed-forward instructions.
- **\`Q830\` — HPC-QPU Heterogeneous Backend Router**: \`engine_backend_choice\` + \`choose_items\` + \`algo_qaoa_maxcut\` pick the cheapest SLA-compliant execution backend.`,
    {
      route: 'flow',
      tryIt: 'Open `Q826` (SQD) or `Q828` (Dynamic Iterative QPE) in Flow Canvas!',
    },
  ),

  art(
    'fr26-fusion',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Nuclear Fusion Plasma & High-Energy Physics (Q851–Q875)',
    'A fusion reactor holds a miniature 150-million-degree star inside a magnetic donut—quantum blocks help simulate chaotic plasma waves, subatomic quark strings, and particle-collider jets!',
    `## 1. Key Problems & Block Answers (\`Q851\`–\`Q875\`)
- **\`Q851\` — 1+1D Schwinger Model Lattice QED String Breaking**: \`algo_ising_trotter\` + \`expectation\` + \`entanglement\` + \`zne\` simulate real-time pair creation without classical sign problems.
- **\`Q853\` — Tokamak ELM Disruption Classifier QML**: \`quantum_features\` + \`quantum_or_classical\` predict magnetic plasma disruptions 50 ms early in \`QML vs Classical\`.
- **\`Q854\` — Stellarator 3D Modular Coil-Winding Optimization**: \`choose_items\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` minimize neoclassical magnetic ripple.
- **\`Q855\` — ITER/SPARC Tungsten-Wall Tritium Retention VQE**: \`molecule\` + \`bond_scan\` + \`vqe\` compute interstitial hydrogen/tritium trapping curves in \`Dissociation Curve\`.`,
    {
      route: 'flow',
      tryIt: 'Open `Q851` (Schwinger String Breaking) or `Q854` (Stellarator Coils) in Flow Canvas!',
    },
  ),

  art(
    'fr26-energy',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Next-Gen Batteries, Carbon Capture & Green Catalysis (Q876–Q900)',
    'Discovering better EV batteries and carbon-sucking sponges usually takes 10 years of lab trial-and-error—quantum chemistry blocks test the exact electron bonds on screen first!',
    `## 1. Key Problems & Block Answers (\`Q876\`–\`Q900\`)
- **\`Q876\` — Solid-State Li-Metal Dendrite-Suppression Electrolyte VQE**: \`molecule\` + \`bond_scan\` + \`vqe\` output interfacial lithium-reduction curves in \`Dissociation Curve\`.
- **\`Q877\` — Direct Air Capture (DAC) Amine-MOF CO2 Chemisorption VQE**: \`bond_scan\` + \`lowest_energy\` + \`vqe\` screen low-regeneration-energy carbon-capture sorbents.
- **\`Q878\` — Iridium-Free PEM Electrolyzer Catalyst**: \`spin_model\` + \`vqe\` + \`resources\` compute transition-metal active-site energies and FTQC scaling.
- **\`Q886\` — Virtual Power Plant (VPP) EV + Battery Grid Dispatch QAOA**: \`choose_items\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` coordinate 10,000 V2G batteries smoothly.`,
    {
      route: 'flow',
      tryIt: 'Open `Q876` (Solid-State Li-Metal Battery) or `Q877` (Direct Air Capture MOF) in Flow Canvas!',
    },
  ),

  art(
    'fr26-climate',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Climate Modeling, Earth Observation & Sustainability (Q901–Q925)',
    'Predicting flash floods, routing firefighting tankers, and catching methane leaks from orbit all need fast solvers for messy, interconnected planet-scale math!',
    `## 1. Key Problems & Block Answers (\`Q901\`–\`Q925\`)
- **\`Q901\` — Atmospheric Navier-Stokes Linearized Advection Solver (HHL)**: \`algo_hhl_2x2\` + \`simulate\` + \`transpile\` solve fine-grid atmospheric pressure-velocity steps.
- **\`Q902\` — Tropical Cyclone Rapid-Intensification QML**: \`quantum_features\` + \`quantum_or_classical\` flag rapid-intensifying storms in \`QML vs Classical\`.
- **\`Q903\` — Wildfire Perimeter Containment Routing**: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` compute optimal hotshot-crew and air-tanker routes.
- **\`Q907\` — Global Maritime Green-Corridor Routing**: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` minimize zero-carbon vessel voyage fuel burn.`,
    {
      route: 'flow',
      tryIt: 'Open `Q902` (Cyclone Intensification QML) or `Q903` (Wildfire Containment Routing) in Flow Canvas!',
    },
  ),

  art(
    'fr26-pqc',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Post-Quantum Cryptography & Zero-Trust Defense (Q926–Q950)',
    'Hackers can steal encrypted secrets today and wait 10 years to crack them with a future quantum computer—so banks, hospitals, and satellites are upgrading to quantum-safe locks right now!',
    `## 1. Key Problems & Block Answers (\`Q926\`–\`Q950\`)
- **\`Q926\` — Harvest-Now-Decrypt-Later RSA-2048 Shor Resource Audit**: \`algo_shor_15\` + \`transpile\` + \`resources\` demonstrate period-finding mechanics and size full RSA-2048 FTQC costs.
- **\`Q927\` — Grover Impact on AES-128 vs AES-256**: \`algo_grover\` + \`circuit_facts\` + \`resources\` quantify quadratic oracle costs proving AES-256 resilience.
- **\`Q928\` — NIST FIPS 203 ML-KEM Enterprise Migration Prioritization**: \`choose_items\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` prioritize highest-HNDL-risk TLS endpoints.
- **\`Q930\` — E91 Entanglement-Based QKD Bell-CHSH Certificate**: \`algo_chsh\` + \`simulate\` + \`expectation\` + \`entanglement\` verify eavesdropper-sensitive CHSH violations.`,
    {
      route: 'flow',
      tryIt: 'Open `Q926` (RSA-2048 Shor Audit) or read Part 11 for the dedicated deep-dive on PQC!',
    },
  ),

  art(
    'fr26-semicon',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Semiconductors, Photonics & Quantum Hardware EDA (Q951–Q975)',
    'Wait—quantum computers can even help design BETTER chips AND better future quantum processors, from 2-nanometer transistors to movable laser-trapped atom arrays!',
    `## 1. Key Problems & Block Answers (\`Q951\`–\`Q975\`)
- **\`Q951\` — 2nm GAA Nanosheet VLSI Macro Placement QAOA**: \`assign\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` minimize inter-die 3D chiplet TSV wire cuts.
- **\`Q952\` — Superconducting Transmon Frequency-Crowding Allocation**: \`assign\` + \`algo_qaoa_maxcut\` + \`bar_chart\` produce crosstalk-free heavy-hex frequency maps.
- **\`Q953\` — Neutral-Atom Optical-Tweezer Qubit Shuttling Compiler**: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` compute minimal-heating parallel AOD atom moves.
- **\`Q958\` — Formal Hardware RTL Equivalence Checking (Grover SAT)**: \`algo_grover\` + \`simulate\` + \`bar_chart\` amplify counterexample netlist bugs quadratically.`,
    {
      route: 'flow',
      tryIt: 'Open `Q952` (Transmon Frequency Allocation) or `Q953` (Neutral-Atom Tweezer Shuttling) in Flow Canvas!',
    },
  ),

  art(
    'fr26-robotics',
    '16. 2026 Worldwide Frontiers (Q801–Q1000)',
    'Eight Frontier Pillars',
    'Autonomous Robotics, 6G Networks & Smart Cities (Q976–Q1000)',
    'Picture 80 warehouse robots gliding past each other without bumping, 6G radio beams bouncing cleanly around skyscrapers, and ambulances positioned to reach emergencies in minutes!',
    `## 1. Key Problems & Block Answers (\`Q976\`–\`Q1000\`)
- **\`Q976\` — Multi-Robot Warehouse Swarm Collision-Free Routing**: \`routes\` + \`engine_vehicle_routing\` + \`algo_qaoa_maxcut\` compute deadlock-free AMR fleet paths in \`Classical Decision\`.
- **\`Q977\` — 6G Reconfigurable Intelligent Surface (RIS) Beamforming QAOA**: \`choose_items\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` optimize 256-element metasurface phase states.
- **\`Q979\` — GPS-Denied Quantum Inertial Navigation Sensor Fusion**: \`algo_qpe\` + \`simulate\` + \`zne\` extract cold-atom accelerometer drift corrections cleanly.
- **\`Q986\` — Hospital Surgical-Robot OR Suite Scheduling**: \`job_shop\` + \`engine_optimize_model\` + \`algo_qaoa_maxcut\` minimize operating-room turnaround downtime.`,
    {
      route: 'flow',
      tryIt: 'Open `Q976` (Warehouse Robot Swarm) or `Q977` (6G RIS Beamforming) in Flow Canvas!',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 17 — 2026 PRODUCT SUITE: CBOM/ML-KEM, SYNTHESIZER, COMPARATOR & ARCADE
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'mkt-pqc-cbom',
    '17. New 2026 Product Suite',
    'Security & Compliance',
    'PQC & CBOM Security Lab (#/pqc): Scanning Code & Testing ML-KEM (FIPS 203)',
    'Before upgrading all the locks in a castle, you first walk through every door with a flashlight counting old rusty locks—that checklist is a CBOM (Cryptography Bill of Materials)!',
    `## 1. Why Every Organization Needs CBOM Scanning Today
Harvest-Now-Decrypt-Later (HNDL) threats target encrypted secrets *right now*. The **PQC & CBOM Security Lab** (\`#/pqc\`) runs 100% offline with zero external packages:
- **CBOM Inventory Scanner**: Scans your pasted TLS/SSH/JWT/code configs OR your local Workspace for \`RSA-1024/2048/4096\`, \`ECDSA\`, \`ECDH/X25519\`, \`Ed25519\`, \`DSA\`, \`SHA-1\`, \`MD5\`, \`3DES\`, \`AES-128\`, and \`ML-KEM/ML-DSA/SLH-DSA\`.
- **Readiness Score & CycloneDX 1.6 Export**: Grades exposure from \`0–100\`, maps every finding to its exact **NIST FIPS 203/204/205** replacement, and exports standard **CycloneDX 1.6 CBOM JSON** or Markdown audit reports.
- **Interactive ML-KEM (FIPS 203) Lattice Lab**: Runs genuine Module-LWE polynomial arithmetic over \`Z_3329[X]/(X^N + 1)\` (\`KeyGen → Encapsulate → Decapsulate\`) and lets you inject a **1-bit ciphertext tamper** to watch **Fujisaki-Okamoto implicit rejection** protect the shared secret!

## 2. Also Available as Flow Canvas Blocks
Drag **\`PQC CBOM scanner\`** (\`pqc_cbom_scan\`) or **\`ML-KEM (FIPS 203) test\`** (\`ml_kem_roundtrip\`) directly into any Flow Canvas pipeline.`,
    {
      diagram: 'pqc_shield',
      route: 'pqc',
      sourceDoc: 'docs/MARKET_AND_PLAN.md',
      tryIt: 'Open PQC & CBOM Lab (#/pqc), switch to ML-KEM Lattice Lab, and toggle "Inject Active 1-Bit Ciphertext Tamper" to watch Fujisaki-Okamoto implicit rejection in action!',
    },
  ),

  art(
    'mkt-synth',
    '17. New 2026 Product Suite',
    'Functional Compilation',
    'Functional Circuit Synthesizer (#/synthesize): Intent-Driven Pareto Exploration',
    'Instead of placing 60 tiny LEGO bricks one by one, tell the Synthesizer "build me a 4-control switch or a 3-bit quantum adder"—it hands you a whole chart of smart blueprints so you can pick the smallest OR fastest one!',
    `## 1. Closing the Classiq Functional-Modeling Gap
Manual gate-by-gate wiring breaks down quickly past 4–5 qubits. **Functional Circuit Synthesizer** (\`#/synthesize\`) accepts high-level models (\`mcx\`, \`adder\`, \`state_prep\`, \`grover_oracle\`, \`trotter_ising\`, \`qaoa_graph\`, \`qft_approx\`) and hardware constraints (\`Max Qubits\`, \`Max Depth\`):
- Generates competing implementations (e.g., **Ancilla-Free Gray-Code** vs **V-Chain Exact** vs **Margolus Relative-Phase CX-Optimal**; **Draper QFT Adder** vs **Approximate Draper** vs **Ripple-Carry Clifford+T**).
- Plots an interactive **Width vs. Depth Pareto Frontier SVG** highlighting non-dominated winners in green.
- One-click handoff to **Circuit Composer**, **Transpiler**, **Cloud Comparator**, or **OpenQASM 2.0 download**, plus the **\`Functional synthesizer\`** Flow block!`,
    {
      route: 'synthesize',
      sourceDoc: 'docs/MARKET_AND_PLAN.md',
      tryIt: 'Open Functional Synthesizer (#/synthesize), pick "Multi-Controlled X" or "Quantum Arithmetic Adder", click green Pareto dots, then click "Compare Cloud Cost"!',
    },
  ),

  art(
    'mkt-compare',
    '17. New 2026 Product Suite',
    'Cost & Multi-Cloud Governance',
    'Multi-Cloud Hardware Cost & Fidelity Comparator (#/compare) + HTML/PDF Reports',
    'Before booking a rocket ride, compare every airline’s ticket price, travel time, and safety score side-by-side—and see when riding your free bicycle at home is actually faster and 100% exact!',
    `## 1. Vendor-Neutral Decision Intelligence
To solve the #1 enterprise concern (**uncertain ROI & vendor lock-in**), **Cloud Comparator** (\`#/compare\`) evaluates any OpenQASM circuit across **7 modalities** simultaneously:
1. **Sansqrit Local Exact Statevector** (\$0.00, 100% exact up to 26 qubits)
2. **Sansqrit Local Stabilizer / MPS** (\$0.00)
3. **Superconducting Heavy-Hex** (IBM Heron/Nighthawk-class — fast gates, planar SWAP overhead)
4. **Trapped-Ion QCCD** (Quantinuum H-Series-class — all-to-all, highest fidelity, premium price)
5. **Trapped-Ion Chain** (IonQ Forte-class)
6. **Neutral-Atom Reconfigurable Array** (QuEra-class — 256q scale)
7. **Superconducting Square-Grid** (Rigetti Ankaa-class)

Every external figure carries an honest \`estimate\` truth label, and **Export Shareable HTML Lab Report** outputs a self-contained print-to-PDF evidence passport with a deterministic digest!`,
    {
      route: 'compare',
      sourceDoc: 'docs/MARKET_AND_PLAN.md',
      tryIt: 'Open Cloud Comparator (#/compare), try switching between "Bell Pair (2q)" and "30-Qubit Linear Entangler", and export an HTML Lab Report!',
    },
  ),

  art(
    'mkt-benchmarks',
    '17. New 2026 Product Suite',
    'Open Benchmarks',
    'Public Optimization Benchmark Hub (QOBLIB, DIMACS, QUBO & TSPLIB)',
    'Want to know if a quantum solver is really fast? Test it on the exact same standard race tracks scientists worldwide use—right beside a verified classical champion!',
    `## 1. Zero-Lock-In Public Benchmarking Inside Optimisation Lab (#/optimize)
Open **Optimisation Lab** (\`#/optimize\`) → **Public Benchmarks (QOBLIB / DIMACS / TSP)** tab:
- Auto-detects and parses **DIMACS \`.col\`/\`.dimacs\`**, **QOBLIB / QUBO JSON**, **QUBO CSV matrices**, and **TSPLIB \`.tsp\`** files.
- Ships with **6 canonical instances** (Karate Club MaxCut, Petersen Graph, QOBLIB 6-Asset Portfolio, QOBLIB 8-Node Sensor MIS, TSPLIB \`berlin8\`, Cloud VM QUBO).
- Computes an exact classical baseline (or 2-opt TSP tour), displays the Ising Z/ZZ term counts, synthesizes a ready-to-run **QAOA Circuit**, and hands it off directly to **Circuit Composer** or **Cloud Comparator**!`,
    {
      route: 'optimize',
      sourceDoc: 'docs/MARKET_AND_PLAN.md',
      tryIt: 'Open Optimisation Lab (#/optimize) → Public Benchmarks → load "Petersen Graph (DIMACS)" and click "Open QAOA Circuit in Composer"!',
    },
  ),

  art(
    'mkt-arcade',
    '17. New 2026 Product Suite',
    'Interactive Learning & Onboarding',
    'Quantum Arcade (#/arcade): 4 Engine-Backed Challenge Games',
    'Learning quantum computing should feel like beating boss levels in a video game—except every move runs real quantum physics under the hood!',
    `## 1. Four Live Quantum Simulator Games
1. **Bloch Target Rush**: Rotate a qubit on the live Bloch sphere using minimal gates (\`H, X, Y, Z, S, T\`) to hit target states within par!
2. **Syndrome Detective (QEC Decoding)**: Red stabilizer tiles flash when bit-flip errors strike a 5-qubit code—click faulty data qubits to clear all syndromes without triggering a logical error!
3. **Gate Golf**: Compress bloated multi-gate circuits (\`H·Z·H\`, \`S·S\`, \`H·X·H\`) down to par with exact unitary equivalence verification!
4. **Entanglement Maze**: Build exact Bell (\`|Φ+⟩\`, \`|Ψ+⟩\`) and 3-qubit \`GHZ\` entangled states while tracking Stars and XP!`,
    {
      route: 'arcade',
      sourceDoc: 'docs/MARKET_AND_PLAN.md',
      tryIt: 'Open Quantum Arcade (#/arcade) and try beating all 5 levels of Bloch Target Rush plus a round of Syndrome Detective!',
    },
  ),
];
