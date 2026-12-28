/**
 * public/app/docs/kids_projects_articles.js — Part 20: Hands-On Kid Projects,
 * Science Fair Starter Kit & Plain-English A–Z Quantum Encyclopedia (17 NEW articles).
 */

const kp = (id, sub, title, kidAnalogy, diagram, diagram2, route, level, content, tryIt) => ({
  id,
  section: '20. Kid Projects, Science Fair & A–Z Glossary',
  sub,
  title,
  kidAnalogy,
  diagram,
  diagram2,
  route,
  level,
  body: content,
  tryIt,
  sourceDoc: null,
});

export const KIDS_PROJECTS_ARTICLES = [
  kp('prj-qrng', '12 Hands-On Projects', 'Project 1: Build Your Own Unhackable Quantum Coin Flipper (QRNG)',
    'Normal computer "random" numbers are actually secret math formulas—a real quantum coin flip uses pure quantum superposition!',
    'qubit_coin', 'gates_gallery', 'composer', 'Beginner',
    `## What You Will Build
A 4-qubit **Quantum Random Number Generator (QRNG)** that rolls uniform random numbers from \`0\` to \`15\` (\`0000\` to \`1111\`)!
## Step-by-Step Build Instructions
1. Open **Circuit Composer** (\`#/composer\`) and set **4 qubits**.
2. Drop an **\`H\` (Hadamard)** gate onto \`q[0]\`, \`q[1]\`, \`q[2]\`, and \`q[3]\`.
3. Add **Measure** on all 4 wires and run **1,600 shots**.
4. Check the histogram: every single bitstring from \`0000\` to \`1111\` appears roughly **100 times (~6.25% each)**!
## Science Fair Bonus
Compare running with **Seed = 1** (deterministic reproducible simulator) vs changing seeds, and explain why real optical QRNG chips harness true quantum collapse!`,
    'Build the 4-Hadamard QRNG in Circuit Composer (#/composer) and test 1,600 shots right now!'),

  kp('prj-teleport', '12 Hands-On Projects', 'Project 2: Play the Quantum Teleportation Post-Office Game',
    'Send a secret tilted qubit across the circuit without moving it—and watch Bob’s final Bloch sphere match Alice’s starting arrow to 100%!',
    'teleport_comic', 'bloch_sphere', 'composer', 'Beginner',
    `## What You Will Build
Prepare a custom secret state \`RY(pi/3)|0⟩\` (75% \`|0⟩\`, 25% \`|1⟩\`) on Alice's \`q[0]\`, teleport it to Bob's \`q[2]\`, and verify Bob's probabilities match **75% / 25%**!
## Step-by-Step Build Instructions
1. Open **Algorithms (#/algorithms)** → **Quantum Teleportation** → click **Open in Composer**.
2. Inspect the starting gate on \`q[0]\` and change its angle to \`RY(pi/3)\`.
3. Turn on **Inspect (Step-through)** and click Next column-by-column to watch the entanglement form and Bob's qubit recover the exact secret state!`,
    'Open Algorithms (#/algorithms) → Quantum Teleportation → Open in Composer!'),

  kp('prj-spy', '12 Hands-On Projects', 'Project 3: Catch a Spy on Your Secret Clubhouse Line (BB84 Lab)',
    'Build an unhackable clubhouse walkie-talkie test where an eavesdropper leaves unmistakable quantum fingerprints!',
    'pqc_shield', 'bell_circuit', 'flow', 'Beginner',
    `## What You Will Build
Compare a clean **BB84** quantum key exchange against a noisy/intercepted channel inside **Flow Canvas**!
## Step-by-Step Build Instructions
1. Open **Flow Canvas (#/flow)** → **Examples** → search **\`Q929\`** (*BB84 Decoy-State Metropolitan Fiber QKD*).
2. Click **Open in Canvas** and press **Run**.
3. Click **\`Ideal Shot Counts\`** vs **\`Noisy\`** to observe how channel disturbance raises bit errors (QBER) and alerts Alice & Bob!`,
    'Open Flow Canvas (#/flow) → Examples → open Q929 and press Run!'),

  kp('prj-grover', '12 Hands-On Projects', 'Project 4: Find the Hidden Treasure Box with Grover’s Magnifying Glass',
    'Hide one secret 3-bit code out of 8 boxes and watch Grover’s amplitude wave find it in just 2 magical flips!',
    'grover_haystack', 'interference_waves', 'synthesize', 'Beginner',
    `## What You Will Build
Use the **Functional Circuit Synthesizer (#/synthesize)** to automatically synthesize 1-iteration vs. 2-iteration Grover circuits—zero manual gate wiring!
## Step-by-Step Build Instructions
1. Open **Functional Synthesizer (#/synthesize)** → select **Grover Multi-Target Phase Oracle & Diffuser**, Size = \`3\`.
2. Compare the **1-Iteration** vs **2-Iteration** Pareto dots (depth vs. amplification!).
3. Click **Open in Circuit Composer** on the 2-iteration winner and inspect the tall winning bar!`,
    'Open Functional Synthesizer (#/synthesize) → Grover Oracle (size 3) → Open in Circuit Composer!'),

  kp('prj-h2', '12 Hands-On Projects', 'Project 5: Simulate a Real Hydrogen Molecule (H2) Like a Nobel Chemist',
    'Stretch two hydrogen atoms apart like a tiny invisible spring and find the exact equilibrium distance where nature feels happiest!',
    'vqe_valley', 'protein_folding', 'chemistry', 'Explorer',
    `## What You Will Build
A complete molecular dissociation potential-energy curve comparing classical Hartree-Fock against quantum **UCCSD VQE** and exact FCI!
## Step-by-Step Build Instructions
1. Open **Chemistry (#/chemistry)** (or Flow Example **\`Q051\`** — *H2 Equilibrium Ground-State VQE*).
2. Run the bond scan across distances \`0.6 Å\` to \`1.8 Å\`.
3. Look at the **Dissociation Curve**: notice how the lowest energy valley sits right at **\`0.74 Å\`** (the real experimental bond length of hydrogen gas!) and how VQE stays accurate when stretched!`,
    'Open Flow Canvas (#/flow) → Examples → open Q051 and inspect the H2 Dissociation Curve chart!'),

  kp('prj-zne', '12 Hands-On Projects', 'Project 6: Fight Quantum Noise Using Zero-Noise Extrapolation (ZNE)',
    'Measure a blurry photo at 1× blur, 3× blur, and 5× blur—then trace the trend backward to 0× blur to sharpen the answer!',
    'noise_zne', 'quantum_fridge', 'flow', 'Explorer',
    `## What You Will Build
A 5-block Flow Canvas noise-fighting workbench!
## Step-by-Step Build Instructions
1. Open **Flow Canvas** → drag **\`Bell pair\`** (\`algo_bell\`), **\`Expected value\`** (\`expectation\`), and **\`Reduce noise by scaling\`** (\`zne\`).
2. Wire \`algo_bell.circuit\` into both \`expectation\` and \`zne\` (set observable \`ZZ\`, scales \`1, 3, 5\`).
3. Press **Run** and compare \`strength 1\`, \`strength 3\`, \`strength 5\`, \`extended to zero\`, and \`exact\`!`,
    'Wire algo_bell → zne in Flow Canvas (#/flow) and watch ZNE pull noisy ZZ closer to +1.0!'),

  kp('prj-qec', '12 Hands-On Projects', 'Project 7: Build a 5-Qubit Error-Correction Shield & Play Syndrome Detective',
    'Become a quantum superhero decoding flashing red stabilizer lights before noise corrupts your logical qubit!',
    'qec_surface_patch', 'arcade_games', 'arcade', 'Beginner',
    `## What You Will Build & Play
1. Open **Quantum Arcade (#/arcade)** → **Syndrome Detective (QEC)** and decode 5 rounds in a row without causing a logical flip!
2. Then open **Flow Canvas → Examples → \`Q801\`** (*Below-Threshold Surface Code Distance-3*) and run it to see the real \`Logical vs Physical Rate\` threshold curve!`,
    'Open Quantum Arcade (#/arcade) → Syndrome Detective, then inspect Q801 in Flow Canvas!'),

  kp('prj-bus', '12 Hands-On Projects', 'Project 8: Route a School Bus or Pizza Drone with QAOA + Classical Baselines',
    'Plan the shortest trip visiting 8 stops without wasting battery—and check whether a classical solver or QAOA wins!',
    'synth_pareto', 'flow_pipeline', 'optimize', 'Beginner',
    `## What You Will Build
1. Open **Optimisation Lab (#/optimize)** → **Public Benchmarks (QOBLIB / DIMACS / TSP)**.
2. Pick **TSPLIB 8-City Euclidean Tour (\`berlin8\`)** and press **Parse, Solve Baseline & Build QAOA**.
3. Inspect the verified 2-opt shortest tour AND click **Open QAOA Circuit in Composer** or **Compare Cloud Cost**!`,
    'Open Optimisation Lab (#/optimize) → Public Benchmarks → berlin8!'),

  kp('prj-cosmos', '12 Hands-On Projects', 'Project 9: Hunt for Exoplanet Biosignatures & Black-Hole Ripples',
    'Use the exact same quantum signal-processing blocks astronomers test for LIGO gravitational waves and James Webb exoplanet skies!',
    'gw_spacetime', 'astro_quantum_lab', 'flow', 'Explorer',
    `## Two Out-of-This-World Workflows
1. Open **Flow Canvas → Examples → Astronomy & Astrophysics (150)**.
2. Run **\`Q651\`** (*LIGO/Virgo/KAGRA Grover Matched-Filtering Template Search*) — 25 blocks, runs live in ~2 seconds!
3. Run **\`Q701\`** (*JWST NIRSpec Exoplanet Atmospheric Biosignature Classifier*) to watch \`QML vs Classical\` separate biotic vs. volcanic skies!`,
    'Open Flow Canvas (#/flow) → Examples → Astronomy & Astrophysics → run Q651 and Q701!'),

  kp('prj-bio', '12 Hands-On Projects', 'Project 10: Fold a 3D Protein & Model Photosynthesis',
    'See how living plants use quantum waves to catch sunlight and how scientists fold 3D polypeptides with QAOA!',
    'protein_folding', 'bio_quantum_lab', 'flow', 'Explorer',
    `## Two Living-World Workflows
1. Open **Flow Canvas → Examples → Biology & Life Sciences (150)**.
2. Open **\`Q501\`** (*3D Polypeptide Hydrophobic-Polar Lattice Folding*) — read its Problem & Block Answer, click **Compile & Rust** to inspect the standalone zero-crate Rust code, then click **Open in Canvas** and press **Run**!
3. Open **\`Q526\`** (*FMO Photosynthetic Complex Exciton Coherence*) to simulate coherent energy transport across plant chromophores!`,
    'Open Flow Canvas (#/flow) → Examples → Biology & Life Sciences → run Q501 and Q526!'),

  kp('prj-pqc', '12 Hands-On Projects', 'Project 11: Audit Your Own App’s Passwords with the PQC CBOM Scanner',
    'Play cybersecurity detective: scan sample server configs for old RSA locks, export a real CycloneDX CBOM, and try hacking ML-KEM!',
    'pqc_shield', 'settings_map', 'pqc', 'Beginner',
    `## What You Will Do
1. Open **PQC & CBOM Lab (#/pqc)** → run **Scan Pasted Text** (or **Scan Local Workspace**) and inspect your **Readiness Score** and **NIST FIPS 203/204/205** upgrades.
2. Switch to **ML-KEM (FIPS 203) Lattice Lab**, run a clean key exchange (Alice == Bob!), then check **Inject Active 1-Bit Ciphertext Tamper** to watch **Fujisaki-Okamoto implicit rejection** stop the hacker cold!`,
    'Open PQC & CBOM Lab (#/pqc) and run both tabs right now!'),

  kp('prj-synth', '12 Hands-On Projects', 'Project 12: Design a Quantum Adder & Compare 7 Cloud Backends',
    'Act like a real quantum systems architect: synthesize 3 quantum adders, pick the Pareto winner, and print a professional HTML/PDF lab report!',
    'synth_pareto', 'cloud_compare_map', 'synthesize', 'Explorer',
    `## What You Will Build
1. Open **Functional Synthesizer (#/synthesize)** → pick **Quantum Arithmetic Adder (Ripple vs Draper QFT)**.
2. Click the green Pareto dots to compare width, depth, CX, and T-counts.
3. Click **Compare Cloud Cost** → inspect all 7 backends (\`$0.00\` Local Exact vs. IBM, Quantinuum, IonQ, QuEra, Rigetti) → click **Export Shareable HTML Lab Report (Print to PDF)**!`,
    'Open Functional Synthesizer (#/synthesize) → Quantum Adder → Compare Cloud Cost → Export HTML Report!'),

  kp('prj-science-fair', 'Science Fair & Reference', 'Science Fair Starter Kit: How to Present Honest Quantum Experiments',
    'Judges love projects that tell the truth, show clear graphs, compare against a classical baseline, and explain every assumption in plain English!',
    'cloud_compare_map', 'arch_overview', 'compare', 'Beginner',
    `## 5-Part Winning Science Fair Poster Formula
1. **Clear Question**: e.g., *"How much does Zero-Noise Extrapolation (ZNE) reduce depolarizing error on a 4-qubit GHZ state?"*
2. **Hypothesis**: Predict what happens as noise or qubit count increases.
3. **Fair Baseline**: ALWAYS run the **Exact Noiseless Simulator** or **Classical Exact Solver** right beside your noisy/quantum run!
4. **Reproducible Evidence**: Record your exact OpenQASM circuit, **Seed**, **Shots**, **Truth Label**, and export an HTML/PDF Lab Report from \`#/compare\` or \`#/optimize\`.
5. **Honest Conclusion**: Explain both what worked AND what real hardware limits remain!`,
    'Pick any of Projects 1–12 above and export its HTML Lab Report to attach to your science fair board!'),

  kp('gloss-ag', 'A–Z Kids’ Quantum Dictionary', 'Kids’ A–G Quantum Dictionary (Amplitude to Gate Fidelity)',
    'Every fancy quantum word translated into everyday plain English you can explain to your friends at lunch!',
    'gates_gallery', 'bloch_sphere', 'learn', 'Beginner',
    `## Plain-English Dictionary: A through G
| Term | Simple Kid-Friendly Meaning | Everyday Analogy |
|---|---|---|
| **Amplitude (\`α, β\`)** | The wave height + direction of a quantum outcome; square it to get probability! | Height & angle of a water ripple |
| **Ancilla Qubit** | A temporary scratchpad qubit used during math and cleaned back to \`\|0⟩\`. | Scratch paper during a math quiz |
| **Ansatz** | A customizable starter circuit with adjustable rotation dials (used in VQE/QAOA). | A clay sculpture you mold until it fits |
| **Bell State** | Two maximally entangled twin qubits (\`\|00⟩ + \|11⟩\`). | Two magic dice that always match |
| **Bloch Sphere** | A 3D globe showing every possible single-qubit pure state. | Earth map: North=\`\|0⟩\`, South=\`\|1⟩\` |
| **CBOM** | Cryptography Bill of Materials — inventory list of every encryption lock you use. | Checklist of every lock in a castle |
| **Clifford Gate** | Fast gates (\`H, S, CX\`) simulatable up to 4,096 qubits via Stabilizer! | Easy Lego bricks (need \`T\` for full magic!) |
| **CNOT / CX** | Two-qubit gate that flips Target if Control is \`\|1⟩\` — creates entanglement! | Domino chain switch |
| **Decoherence** | Unwanted room noise destroying superposition before a calculation finishes. | Earthquake shaking a card tower |
| **Entanglement** | Deep quantum link where qubits share one combined fate across any distance. | Inseparable twin compasses |
| **Fidelity** | Score from 0% to 100% measuring how close your actual state is to the ideal target. | Bullseye accuracy score |`,
    'Bookmark this dictionary and check H–P and Q–Z right below!'),

  kp('gloss-hp', 'A–Z Kids’ Quantum Dictionary', 'Kids’ H–P Quantum Dictionary (Hadamard to Post-Quantum Cryptography)',
    'More big quantum vocabulary unlocked in plain, friendly English!',
    'interference_waves', 'pqc_shield', 'learn', 'Beginner',
    `## Plain-English Dictionary: H through P
| Term | Simple Kid-Friendly Meaning | Everyday Analogy |
|---|---|---|
| **Hadamard (\`H\`)** | Turns \`\|0⟩\` into an equal 50/50 spinning blend \`\|+⟩\`. | Tossing a coin straight into the air |
| **Hamiltonian (\`H\`)** | Energy rulebook of a molecule, magnet, or optimization puzzle. | Rulebook telling you the cost of every state |
| **Interference** | Waves adding up (bright/winner) or canceling out (dark/wrong answer erased). | Noise-canceling headphones |
| **Logical Qubit** | One super-reliable protected qubit built from a team of noisy physical qubits. | A superhero team guarding one treasure |
| **Matrix** | A neat grid of numbers representing how a quantum gate transforms qubits. | Number transformer machine |
| **ML-KEM (FIPS 203)** | NIST's new quantum-safe lattice key-exchange lock replacing RSA/ECDH. | Unpickable multi-dimensional maze lock |
| **NISQ** | Noisy Intermediate-Scale Quantum — today's bridge era before full fault tolerance. | Early airplanes before modern jumbo jets |
| **OpenQASM** | Standard text language for writing and sharing quantum circuits anywhere. | Sheet music for quantum computers |
| **Oracle** | A black-box circuit that recognizes winning answers and flips their phase. | Secret referee nodding yes/no |
| **Phase** | Hidden rotation direction of a quantum wave that controls interference. | Direction a clock hand points |
| **PQC** | Post-Quantum Cryptography — classical math locks safe from quantum computers! | Upgraded steel locks installed TODAY |`,
    'Try spotting 5 of these words live inside Circuit Composer (#/composer) and PQC Lab (#/pqc)!'),

  kp('gloss-qz', 'A–Z Kids’ Quantum Dictionary', 'Kids’ Q–Z Quantum Dictionary (QAOA to Zero-Noise Extrapolation)',
    'The final third of your pocket quantum encyclopedia — from QAOA all the way to ZNE!',
    'qec_surface_patch', 'noise_zne', 'learn', 'Beginner',
    `## Plain-English Dictionary: Q through Z
| Term | Simple Kid-Friendly Meaning | Everyday Analogy |
|---|---|---|
| **QAOA** | Hybrid quantum-classical pulse algorithm for graph & routing optimization. | Alternating shake-and-settle puzzle solver |
| **QEC** | Quantum Error Correction — fixing bumped qubits using stabilizer parity checks. | Outvoting a misheard whisper without peeking |
| **QFT** | Quantum Fourier Transform — finds hidden repeating rhythms in waves. | Musical prism separating chords into notes |
| **QKD (BB84)** | Sharing secret keys with single photons so any spy leaves detectable errors. | Disappearing-ink postcards |
| **Qubit** | Basic unit of quantum info: \`α\|0⟩ + β\|1⟩\`. | Spinning magic coin |
| **Shot** | One single run + measurement of a quantum circuit (typically 1,024+ shots). | One roll of the dice |
| **Superposition** | Being in a weighted wave blend of multiple basis states before measurement. | Playing a musical chord |
| **Syndrome** | Flashing parity clue telling a QEC decoder WHERE an error occurred. | Smoke detector pointing to the right room |
| **Transpiler** | Compiler that rewrites your ideal circuit to match a real chip's wiring & gates. | GPS routing a trip onto real roads |
| **Unitary** | Reversible probability-preserving quantum gate matrix (\`U†U = I\`). | Card shuffle you can always undo |
| **VQE** | Hybrid quantum-classical loop searching for a molecule's lowest energy. | Rolling downhill into an energy valley |
| **ZNE** | Zero-Noise Extrapolation — stretch noise (1×, 3×, 5×) and extrapolate back to 0! | Tracing blur backward to sharpen a photo |`,
    'Test your vocabulary by playing all 4 games in Quantum Arcade (#/arcade)!'),

  kp('prj-30day', 'Science Fair & Reference', 'Your 30-Day Quantum Explorer Roadmap (Beginner to Builder)',
    'Follow this fun 4-week adventure map—just 15 minutes a day turns you from a total beginner into someone who builds real quantum circuits, workflows, and Rust apps!',
    'quantum_2026_map', 'arcade_games', 'home', 'Beginner',
    `## Week 1 — Quantum Superpowers (Days 1–7)
- Read **Part 18** (*Why Tiny Things Act Differently*, *Superposition*, *Phase*, *Interference*, *Entanglement*).
- Complete **Interactive Lessons 1–5** in **Part 2** and earn 15 stars in **Quantum Arcade (#/arcade)**!

## Week 2 — Famous Algorithms & Composer Mastery (Days 8–14)
- Read **Part 19** (*Deutsch-Jozsa*, *Grover*, *QFT*, *Teleportation*, *BB84*).
- Build **Projects 1–4** in **Circuit Composer** and explore **Functional Synthesizer (#/synthesize)**!

## Week 3 — Real-World Science: Biology, Astronomy & Chemistry (Days 15–21)
- Explore **Parts 14 & 15** and run **\`Q051\` (H2)**, **\`Q501\` (Protein Folding)**, **\`Q526\` (Photosynthesis)**, **\`Q651\` (LIGO Gravitational Waves)**, and **\`Q701\` (JWST Exoplanets)** in **Flow Canvas**!

## Week 4 — Real Engineering: PQC, QEC, Cloud Cost & Rust (Days 22–30)
- Run **PQC & CBOM Lab (#/pqc)**, compare 7 backends in **Cloud Comparator (#/compare)**, import a **DIMACS/TSPLIB** benchmark in **Optimisation Lab (#/optimize)**, and compile your first zero-crate **Rust** quantum workflow!`,
    'Start Day 1 right now by opening Lesson 1 in Part 2 or Quantum Arcade (#/arcade)!'),
];
