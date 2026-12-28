/**
 * public/app/docs/kids_algo_articles.js — Part 19: Famous Quantum Algorithms Made Super Easy
 * (18 step-by-step storybook guides explaining every landmark quantum algorithm in simple
 * English with analogies, diagrams, QASM code, and hands-on activities).
 */

const aa = (id, sub, title, kidAnalogy, diagram, diagram2, route, level, story, codeBlock, tryIt) => ({
  id,
  section: '19. Famous Quantum Algorithms Made Easy',
  sub,
  title,
  kidAnalogy,
  diagram,
  diagram2,
  route,
  level,
  body: `${story}\n\n${codeBlock}`,
  tryIt,
  sourceDoc: null,
});

export const KIDS_ALGO_ARTICLES = [
  aa('ka-dj', 'Oracle & Query Speedups', 'Deutsch-Jozsa: Checking a Trick Coin Box in Just ONE Peek',
    'Imagine a mystery box that either always gives the same answer (constant) or half 0s and half 1s (balanced)—classically you might need half the box plus one peek; a quantum wave checks the WHOLE box in ONE single query!',
    'interference_waves', 'gates_gallery', 'algorithms', 'Beginner',
    `## The First Proof That Quantum Waves Can Beat Classical Queries
Suppose someone hands you a sealed function \`f(x)\` promised to be either **constant** (all outputs identical) or **balanced** (half outputs \`0\`, half \`1\`).
- **Classical strategy**: For \`n\` input bits (\`2^n\` inputs), you might have to test \`2^(n-1) + 1\` inputs to be 100% sure!
- **Quantum Deutsch-Jozsa strategy**: Put all input qubits into superposition with \`H\`, kick the oracle's answer into **phase** using an ancilla prepared in \`|−⟩\`, then apply \`H\` again!
  - If \`f\` is **constant**, all waves add constructively on **\`|00..0⟩\`**!
  - If \`f\` is **balanced**, the \`+1\` and \`-1\` waves cancel completely on \`|00..0⟩\`, so you NEVER measure all zeros!`,
    `## Step-by-Step Result Check
\`\`\`qasm
// 2-input balanced oracle: CX from q[0] into ancilla q[2] prepared in |->
// Output register q[0..1] measures non-zero (|01>) with 100% certainty in 1 oracle call!
\`\`\``,
    'Open Algorithms (#/algorithms) → Deutsch-Jozsa and run both Constant and Balanced oracles!'),

  aa('ka-bv', 'Oracle & Query Speedups', 'Bernstein-Vazirani: Guessing a Secret Password in ONE Question',
    'Instead of guessing a secret locker combination one dial at a time, Bernstein-Vazirani asks ONE quantum wave question and the entire secret bitstring prints right on screen!',
    'interference_waves', 'bell_circuit', 'algorithms', 'Beginner',
    `## Reading an N-Bit Hidden Key in 1 Query Instead of N
Imagine a locked robot hiding a secret binary password \`s = 1011\`. When you feed it any guess \`x\`, it returns \`s · x (mod 2)\`.
- **Classical detective**: Tests \`1000\`, \`0100\`, \`0010\`, \`0001\` — takes **N queries** (one per bit!).
- **Quantum Bernstein-Vazirani**: Applies \`H\` to every wire, calls the oracle ONCE with phase kickback, applies \`H\` again — every wire that had a \`1\` in the secret password gets a \`Z\` phase flip, turning \`H·Z·H = X\` so the secret \`s\` appears directly in **1 single shot**!`,
    `## Why This Trick Shows Up Everywhere
Notice \`H · Z · H = X\`! That simple 3-gate interference identity from Lesson 4 is the entire engine powering Bernstein-Vazirani—and it also appears in our **AMR genomic motif search (\`Q562\`)** and **cryptographic oracle audits (\`Q940\`)**!`,
    'Open Algorithms (#/algorithms) → Bernstein-Vazirani, change the secret bitstring, and watch it decode in 1 run!'),

  aa('ka-simon', 'Oracle & Query Speedups', 'Simon’s Algorithm: Finding Hidden Mirrors Exponentially Fast',
    'Imagine a secret hall of mirrors where every twin location \`x\` and \`x ⊕ s\` shows the exact same picture—Simon’s quantum wave finds the hidden shift \`s\` exponentially faster than any classical searcher!',
    'shor_clock', 'interference_waves', 'algorithms', 'Explorer',
    `## The Bridge to Shor's Algorithm
Simon's algorithm was the breakthrough that inspired Peter Shor! Given a 2-to-1 black box where \`f(x) = f(x ⊕ s)\`:
- **Classical birthday search**: Needs \`~2^(n/2)\` queries (exponential!).
- **Quantum Simon's algorithm**: Each quantum run gives a random bitstring \`y\` perpendicular to the secret (\`y · s = 0 mod 2\`). After just \`n - 1\` runs, simple classroom linear equations reveal \`s\`!`,
    `## Real-World Cybersecurity Relevance
Cryptographers discovered that Simon's period-finding trick breaks certain legacy symmetric block-cipher modes (\`Even-Mansour\`, \`CBC-MAC\`) if an attacker gets superposition oracle access—explored in **\`Q932\`**!`,
    'Open Flow Canvas (#/flow) → Examples → search `Q932` (Simon-Attack Periodicity Audit)!'),

  aa('ka-grover', 'Search & Counting', 'Grover’s Search: Finding One Gold Coin in a Million-Box Warehouse',
    'Imagine 1,000,000 closed treasure chests with 1 gold coin inside. Classically you open ~500,000 chests on average. Grover’s quantum wave magnifies the hidden coin in only ~785 magical reflections!',
    'grover_haystack', 'interference_waves', 'algorithms', 'Beginner',
    `## The Two-Step Dance That Amplifies the Needle
Grover's algorithm repeats just two simple moves \`≈ (π/4)√N\` times:
1. **The Oracle (Mark the Winner)**: Flips the sign (phase) of ONLY the winning box upside down from \`+\` to \`−\`.
2. **The Diffuser (Inversion About the Mean)**: Mirrors every box's wave height across the average height. Because the winner was upside down below zero, flipping it over the average catapults its bar WAY above every other box!

Careful! If you repeat **too many** times, you overshoot the peak and the winning bar shrinks back down—like swinging too far on a playground swing!`,
    `## Quadratic Speedup Table
| Number of Boxes \`N\` | Classical Average Checks | Grover Quantum Steps (\`≈ 0.785 √N\`) |
|---|---|---|
| 4 boxes (2 qubits) | 2.25 checks | **1 step** (100% exact!) |
| 64 boxes (6 qubits) | 32 checks | **6 steps** |
| 1,000,000 boxes (20 qubits) | 500,000 checks | **785 steps** |`,
    'Open Algorithms (#/algorithms) → Grover, or open Q651 (LIGO Gravitational-Wave Grover Search) in Flow Canvas!'),

  aa('ka-counting', 'Search & Counting', 'Quantum Counting: Counting Treasures Without Opening Every Chest',
    'Instead of finding WHERE the gold coins are hiding, Quantum Counting measures HOW FAST Grover’s pendulum swings to tell you HOW MANY gold coins are inside!',
    'grover_haystack', 'shor_clock', 'algorithms', 'Explorer',
    `## Combining Grover + Quantum Phase Estimation
Every time you apply one Grover step, the quantum state rotates by an angle \`θ\` that depends directly on the fraction of winning items \`M / N\`.
- Lots of treasures → big rotation angle!
- Very few treasures → tiny rotation angle!
Quantum Counting uses **Quantum Phase Estimation (QPE)** to measure that rotation angle \`θ\` and solve for \`M\` in \`O(√N)\` queries!`,
    `## Real-World Applications in Sansqrit Visual
- **\`Q575\`**: Counting rare circulating tumor DNA (ctDNA) mutations
- **\`Q660\`**: Counting continuous gravitational-wave candidate crossings
- **\`Q746\`**: Counting unseen dark-matter subhalo gaps in Milky Way stellar streams!`,
    'Open Flow Canvas (#/flow) → Examples → open Q746 or Q575 to run Quantum Counting end-to-end!'),

  aa('ka-qft', 'Waves & Period Finding', 'Quantum Fourier Transform (QFT): Turning Waves into Musical Notes',
    'When you listen to an orchestra, your ear separates a messy air wave into violins, drums, and flutes—the QFT does that exact musical breakdown on quantum amplitudes exponentially fast!',
    'shor_clock', 'interference_waves', 'algorithms', 'Explorer',
    `## The Most Useful Subroutine in Quantum Computing
The classical Fast Fourier Transform (FFT) powers MP3 music, Wi-Fi, and JPEG photos in \`O(N log N)\` operations where \`N = 2^n\`.
The **Quantum Fourier Transform (QFT)** transforms \`2^n\` quantum amplitudes using only \`O(n²)\` gates (just \`H\` gates, controlled-phase \`CP\` rotations, and \`SWAP\`s)!
Even better: **Approximate QFT (AQFT)** drops tiny rotations smaller than \`π / 2^k\`, shrinking the gate count to \`O(n log n)\`!`,
    `## Where QFT Powers Real Science in Sansqrit Visual
- **Shor's algorithm** (period finding) & **QPE** (eigenvalue readout)
- **Draper QFT Adder** (quantum arithmetic inside Functional Synthesizer \`#/synthesize\`)
- **EHT Black-Hole Sparse VLBI Imaging (\`Q676\`)** & **CMB Acoustic Peaks (\`Q733\`)**!`,
    'Open Functional Synthesizer (#/synthesize) → Approximate QFT to compare Exact QFT vs. AQFT gate depth!'),

  aa('ka-qpe', 'Waves & Period Finding', 'Quantum Phase Estimation (QPE): Measuring a Spinning Wheel’s Exact Speed',
    'Imagine shining a strobe light at a spinning bicycle wheel until the spokes freeze—QPE uses a row of counting qubits and an inverse QFT to read a quantum operator’s exact rotation speed!',
    'shor_clock', 'vqe_valley', 'algorithms', 'Explorer',
    `## The Heart of Fault-Tolerant Quantum Chemistry & Shor's Algorithm
If a unitary gate \`U\` multiplies an eigenstate \`|u⟩\` by a phase \`e^(2πiφ)\`, **Quantum Phase Estimation** writes the binary digits of \`φ\` right onto a counting register:
1. Put \`t\` counting qubits into superposition with \`H\`.
2. Apply controlled-\`U^(2^k)\` powers (1, 2, 4, 8, … rotations).
3. Run **Inverse QFT (\`IQFT\`)** to decode the binary bits of \`φ\`!

And with **Iterative QPE (\`algo_iterative_qpe\`)**, you only need **1 single ancilla qubit** reused over and over using OpenQASM 3.0 mid-circuit measurement!`,
    `## Precision Table
| Counting Qubits \`t\` | Phase Precision | Example Binary Readout |
|---|---|---|
| 3 qubits | 1/8 = 0.125 | \`|010⟩\` → \`2/8 = 0.25\` (T-squared / S gate!) |
| 4 qubits | 1/16 = 0.0625 | \`|0010⟩\` → \`2/16 = 0.125\` (T gate!) |
| 10 qubits | 1/1024 ≈ 0.001 | Chemical-accuracy energy eigenvalues! |`,
    'Open Algorithms (#/algorithms) → Quantum Phase Estimation and inspect the binary phase readout!'),

  aa('ka-shor', 'Waves & Period Finding', 'Shor’s Algorithm: Cracking Giant Locks by Finding Hidden Rhythms',
    'Breaking a giant number \`N = p × q\` looks impossible—until you notice that multiplying a number over and over modulo \`N\` repeats like a musical beat, and hearing the beat unlocks the secret factors!',
    'shor_clock', 'pqc_shield', 'pqc', 'Explorer',
    `## Why Shor's Algorithm Changed Global Cybersecurity Forever
Internet locks like **RSA-2048** rely on one fact: multiplying two huge 300-digit prime numbers takes milliseconds, while factoring the result back takes classical supercomputers billions of years.
In 1994, Peter Shor proved a fault-tolerant quantum computer can turn factoring into **period finding** (\`a^x mod N\`), use **QFT** to measure the hidden repeat rhythm \`r\`, and pop out the secret primes with high-school GCD math!

### Honest 2026 Reality Check
Factoring **\`N = 15\`** (worked teaching circuit \`algo_shor_15\`) takes a handful of qubits, while breaking **RSA-2048** requires **thousands of logical qubits** (millions of physical qubits)—still years away, yet **"Harvest Now, Decrypt Later"** makes migrating to **NIST PQC (\`#/pqc\`)** urgent today!`,
    `## Worked Toy Example: Factoring \`N = 15\` with \`a = 7\`
- Powers \`7^x mod 15\`: \`1, 7, 4, 13, 1, 7, 4, 13...\` → Hidden rhythm **\`r = 4\`**!
- Compute \`gcd(7^(4/2) - 1, 15) = gcd(48, 15) = 3\` and \`gcd(48 + 2, 15) = gcd(50, 15) = 5\` → **\`3 × 5 = 15\`**!`,
    'Open PQC & CBOM Lab (#/pqc) to scan for RSA-2048 exposure and test quantum-safe ML-KEM!'),

  aa('ka-teleport', 'Quantum Communication & Security', 'Quantum Teleportation: Sending a Qubit Without Moving the Atom',
    'Think of faxing a magic origami swan where the original swan vanishes on your desk and the EXACT atomic fold reappears on your friend’s desk—using shared entangled twins plus a 2-bit text message!',
    'teleport_comic', 'bell_circuit', 'algorithms', 'Beginner',
    `## Teleportation Does NOT Break Einstein's Speed Limit!
Sci-fi movies teleport spaceships instantly. Real **quantum teleportation** transfers an unknown quantum state \`|ψ⟩ = α|0⟩ + β|1⟩\` from Alice to Bob across any distance in 4 real steps:
1. Alice and Bob share an entangled Bell pair (\`q[1]\` and \`q[2]\`).
2. Alice entangles her secret qubit \`q[0]\` with her half \`q[1]\` (\`CX\` then \`H\`) and measures both.
3. Alice sends those **2 classical bits** over ordinary fiber or radio (so it NEVER travels faster than light!).
4. Bob applies \`X\` and/or \`Z\` depending on Alice's 2 bits—and \`q[2]\` becomes the **exact copy of \`|ψ⟩\`** while Alice's original collapses (honoring No-Cloning)!`,
    `## Bob's 4-Case Decode Table
| Alice Measures | What Bob Applies to \`q[2]\` | Result on Bob's Qubit |
|---|---|---|
| \`00\` | Nothing (\`I\`) | Exact \`α\|0⟩ + β\|1⟩\`! |
| \`01\` | \`X\` gate | Exact \`α\|0⟩ + β\|1⟩\`! |
| \`10\` | \`Z\` gate | Exact \`α\|0⟩ + β\|1⟩\`! |
| \`11\` | \`X\` then \`Z\` | Exact \`α\|0⟩ + β\|1⟩\`! |`,
    'Open Algorithms (#/algorithms) → Quantum Teleportation and step through all 4 stages in Composer!'),

  aa('ka-superdense', 'Quantum Communication & Security', 'Superdense Coding: Packing 2 Secret Bits Inside 1 Single Qubit',
    'It is the exact mirror twin of Teleportation—using 1 shared entangled pair, Alice sends 1 single physical qubit to Bob and unpacks TWO full classical bits of information!',
    'bell_circuit', 'teleport_comic', 'algorithms', 'Beginner',
    `## Doubling Quantum Channel Capacity
Normally, sending 1 qubit carries at most 1 bit of classical info. When Alice and Bob pre-share an entangled Bell pair \`(|00⟩ + |11⟩)/√2\`, Alice can encode **4 different 2-bit messages (\`00, 01, 10, 11\`)** by applying just ONE local gate to her qubit before mailing it to Bob:
- Send \`00\`: do **\`I\`**
- Send \`01\`: do **\`X\`**
- Send \`10\`: do **\`Z\`**
- Send \`11\`: do **\`Z · X\`**
Bob runs \`CX\` then \`H\` and measures the exact 2-bit message with 100% accuracy!`,
    `## Teleportation vs. Superdense Coding
| Protocol | Shared Resource | What Travels Over Wire | What Gets Delivered |
|---|---|---|---|
| **Teleportation** | 1 Bell pair | 2 classical bits | **1 unknown qubit** |
| **Superdense Coding** | 1 Bell pair | 1 physical qubit | **2 classical bits** |`,
    'Open Algorithms (#/algorithms) → Superdense Coding to test all 4 encoded messages!'),

  aa('ka-bb84', 'Quantum Communication & Security', 'BB84 Quantum Key Distribution: Catching a Spy Red-Handed',
    'Imagine sending secret postcards written with disappearing ink that smudges the moment anyone peaks—if a spy reads even a few cards, Alice and Bob spot the smudges immediately and throw the key away!',
    'pqc_shield', 'qubit_coin', 'algorithms', 'Beginner',
    `## Physics-Backed Eavesdropper Detection
In **BB84** (Bennett & Brassard, 1984):
1. Alice encodes random bits in two random bases: **Rectilinear (+)** (\`|0⟩, |1⟩\`) or **Diagonal (×)** (\`|+⟩, |−⟩\`).
2. Bob measures each incoming photon in a random basis (+ or ×).
3. Afterward they publicly compare *which bases* they chose (never the bit values!) and keep only matching-basis bits (**sifting**).
4. Because of **No-Cloning** and **Measurement Collapse**, any eavesdropper (Eve) guessing the wrong basis disturbs 25% of sifted bits—making the **Quantum Bit Error Rate (QBER)** spike above alarm limits!`,
    `## Important Honest Note: QKD vs. PQC
QKD requires special optical fiber or satellites and protects link key exchange, whereas **Post-Quantum Cryptography (ML-KEM / ML-DSA in \`#/pqc\`)** runs in software on today's internet everywhere!`,
    'Open Algorithms (#/algorithms) → BB84 or Flow Example Q929 (Metropolitan Fiber QKD)!'),

  aa('ka-chsh', 'Quantum Communication & Security', 'The CHSH Bell Test Game: Proving Nature Really Uses Entanglement',
    'Two teammates in separate soundproof rooms play a trivia game where classical strategies can win at most 75% of the time—sharing an entangled Bell pair lets them win 85.4% of the time!',
    'bell_circuit', 'bloch_sphere', 'algorithms', 'Explorer',
    `## How Physicists Won the 2022 Nobel Prize
Einstein wondered if entangled particles simply carried hidden classical cheat-sheets inside them ("local hidden variables"). John Bell and Clauser-Horne-Shimony-Holt (CHSH) turned that philosophical debate into a testable score \`S\`:
- **Best possible classical cheat-sheet**: \`S ≤ 2.0\` (75% win rate)
- **Quantum entangled Bell pair**: \`S = 2√2 ≈ 2.828\` (85.4% win rate!)
Real laboratory experiments—even steered by light from ancient quasars (\`Q748\`)—consistently beat \`2.0\`, proving quantum entanglement is genuinely real!`,
    `## Real-World Use: Device-Independent Random Numbers (DI-QRNG)
If your hardware measures \`S > 2.0\`, physics itself certifies that the random bits cannot be predicted even by the manufacturer (\`Q931\`)!`,
    'Open Algorithms (#/algorithms) → CHSH Bell Test or Flow Example Q748 (Cosmic-Quasar CHSH Test)!'),

  aa('ka-vqe', 'Hybrid NISQ & Optimization', 'VQE: Rolling Down an Energy Valley to Simulate Molecules',
    'Imagine wearing a blindfold on a foggy mountain trying to find the lowest valley—your quantum chip measures your altitude, and your classical laptop tells you which direction slopes downhill!',
    'vqe_valley', 'protein_folding', 'chemistry', 'Beginner',
    `## Why VQE Was Invented for Today's Noisy Quantum Chips
Deep fault-tolerant algorithms like QPE need thousands of perfect gates. **Variational Quantum Eigensolver (VQE)** splits the workload into a short-circuit team effort:
1. Prepare a short, adjustable circuit (**ansatz**, like UCCSD or Hardware-Efficient) with dial angles \`θ\`.
2. Measure the molecule's energy \`⟨ψ(θ)|H|ψ(θ)⟩\` on the quantum simulator/chip.
3. Hand that single number to a classical optimizer (\`L-BFGS\` or \`COBYLA\`) to twist the dials downhill.
4. Repeat until the energy stops dropping—giving an upper bound on the molecule's true **ground-state energy**!`,
    `## Real Molecules You Can Run Right Now
Inside **Chemistry (\`#/chemistry\`)** and **Flow Canvas (\`molecule\`, \`bond_scan\`, \`vqe\`)**, you can scan \`H2\`, \`HeH+\`, and \`LiH\` across stretched bond lengths and watch **Hartree-Fock fail** while **VQE matches Exact FCI**!`,
    'Open Chemistry (#/chemistry) or Flow Example Q051 (H2 Ground-State VQE) to watch the dissociation curve!'),

  aa('ka-qaoa', 'Hybrid NISQ & Optimization', 'QAOA: Solving Giant Puzzle Maps with Alternating Quantum Pulses',
    'Imagine shaking a box of puzzle magnets gently between two rhythms—one rhythm nudges connected pieces apart (cost), the other mixes combinations (mixer)—until low-cost answers rise to the top!',
    'vqe_valley', 'synth_pareto', 'optimize', 'Explorer',
    `## Tackling Combinatorial Optimization (MaxCut, Routing & Scheduling)
The **Quantum Approximate Optimization Algorithm (QAOA)** encodes hard combinatorial problems (like splitting a social graph into maximum cuts, scheduling satellites, or folding 3D HP proteins) into a cost Hamiltonian \`H_C\`:
- Start in equal superposition (\`H\` on every qubit).
- Alternate \`p\` layers of **Problem Cost (\`e^(-iγ H_C)\`)** and **Mixer (\`e^(-iβ Σ X_i)\`)**.
- Measure bitstrings—the most frequent outputs represent high-scoring candidate solutions!`,
    `## Always Benchmark Honestly Against Classical Solvers!
In Sansqrit Visual, **Optimisation Lab (\`#/optimize\`)** and every \`optim\` Flow example ALWAYS solve the problem classically first (\`exact\`, \`2-opt\`, \`branch-and-bound\`) so you see the true gap!`,
    'Open Optimisation Lab (#/optimize) → Public Benchmarks (QOBLIB / DIMACS / TSP) to compare exact MaxCut vs. QAOA!'),

  aa('ka-hhl', 'Linear Algebra & Simulation', 'HHL Linear Solver: Solving Giant Equation Grids with Eigenvalues',
    'Solving \`A · x = b\` for a million equations is like untangling a giant spiderweb—HHL uses QPE to read the web’s vibration frequencies, flips them upside down (\`1/λ\`), and reads out properties of the solution!',
    'shor_clock', 'matrix_engine', 'algorithms', 'Pro',
    `## Exponential Speedup—With Honest Fine Print!
The **Harrow-Hassidim-Lloyd (HHL)** algorithm solves sparse, well-conditioned linear systems \`A x = b\` in time logarithmic in matrix size \`N\`:
1. Encode vector \`b\` into quantum amplitudes.
2. Run **QPE** to write eigenvalues \`λ_j\` into a clock register.
3. Controlled-rotate an ancilla qubit by \`1 / λ_j\` (inverting the matrix!).
4. Uncompute QPE and post-select the ancilla!

### Honest Fine Print
You do NOT get to print all \`N\` entries of \`x\` (that alone would take \`O(N)\` time!). Instead, HHL shines when you only need a summary expectation value \`⟨x|M|x⟩\` (like fluid drag, radar cross-section, or portfolio risk)!`,
    `## Try HHL Inside Sansqrit Visual
Run the worked \`2×2\` HHL circuit in **Algorithms (\`#/algorithms\`)** or explore **\`Q588\` (MEG Brain Sensor Inversion)**, **\`Q732\` (Dark-Matter Lensing Mass Maps)**, and **\`Q901\` (Atmospheric Advection)**!`,
    'Open Algorithms (#/algorithms) → HHL 2×2 to inspect the ancilla inversion circuit live!'),

  aa('ka-walk', 'Search & Counting', 'Quantum Walks: Exploring Mazes Faster Than a Wandering Robot',
    'A clumsy classical robot flipping a coin at every corner wanders slowly near the start (√t steps)—a quantum wave walker uses interference to glide smoothly across the maze linearly (t steps)!',
    'double_slit', 'interference_waves', 'algorithms', 'Explorer',
    `## Ballistic Quantum Spreading vs. Classical Diffusion
In a classical random walk, probabilities spread out in a bell curve centered at the start (width \`∝ √t\`).
In a **discrete-time quantum walk**, a "coin qubit" rotates with \`H\` and a conditional shift moves the walker left and right simultaneously. Constructive interference pushes amplitude rapidly toward the outer edges (width \`∝ t\`), enabling quadratic speedups for graph search, **FMO photosynthesis exciton modeling (\`Q526\`)**, and **cosmological MCMC sampling (\`Q735\`)**!`,
    `## Where You Can Run Quantum Walks Today
- **\`Q506\`**: Intrinsically Disordered Protein (IDP) Ensemble Sampling
- **\`Q526\`**: FMO Photosynthetic Complex Exciton Coherence
- **\`Q735\`**: Dark-Energy Equation-of-State Posterior Walk`,
    'Open Flow Canvas (#/flow) → Examples → open Q526 (FMO Photosynthesis) and view Ideal Shot Counts!'),

  aa('ka-swap-hadamard', 'Linear Algebra & Simulation', 'Swap Test & Hadamard Test: Comparing Two Secret States Without Peeking',
    'Want to check if two sealed gift boxes hold the exact same toy without tearing off the wrapping paper? The Swap Test balances them on a quantum scale and tells you their exact match score!',
    'interference_waves', 'qml_feature_map', 'algorithms', 'Beginner',
    `## Two Tiny Circuits With Massive Power
1. **Swap Test**: Uses 1 ancilla qubit (\`H → CSWAP → H\`). Measuring ancilla \`|0⟩\` happens with probability \`(1 + |⟨ψ|φ⟩|²) / 2\`:
   - Identical states → **100%** \`|0⟩\`!
   - Completely orthogonal states → **50%** \`|0⟩\`!
2. **Hadamard Test**: Uses 1 ancilla qubit (\`H → Controlled-U → H\`) to directly measure the real (or imaginary) part of \`⟨ψ|U|ψ⟩\`—critical for expectation values, overlaps, and quantum kernels!`,
    `## Real-World Workflows Powered by Swap & Hadamard Tests
- **\`Q522\`**: Protein-Protein Docking Electrostatic Complementarity
- **\`Q654\`**: Eccentric Black-Hole Waveform Template Overlap
- **\`Q717\`**: Exoplanet Cloud-Deck JWST Transmission Kernel Overlap`,
    'Open Algorithms (#/algorithms) → Swap Test & Hadamard Test to test identical vs. orthogonal states!'),

  aa('ka-qml', 'Hybrid NISQ & Optimization', 'Quantum Machine Learning (QML): Teaching Qubits to Spot Hidden Patterns',
    'Imagine red and blue marbles tangled together on a flat table so no straight ruler can separate them—lifting them into a higher-dimensional quantum space lets a clean flat slice separate them effortlessly!',
    'qml_feature_map', 'vqe_valley', 'qml', 'Explorer',
    `## How Variational QML & Quantum Kernels Work
1. **Feature Encoding (\`quantum_features\`)**: Turn classical table numbers (e.g. sensor temperature, EEG power, JWST spectral flux) into qubit rotation angles and \`ZZ\` entangling gates.
2. **Variational Classifier (\`RealAmplitudes\`, \`Hardware-Efficient\`)**: Tune parameterized gate angles to separate classes.
3. **Honest Head-to-Head Benchmark (\`quantum_or_classical\`)**: Always test your quantum classifier on held-out test rows right beside classical logistic regression / ridge / random forest!`,
    `## Explore Real QML Pipelines in Sansqrit Visual
- **\`Q505\`**: Cryo-EM Conformational Ensemble Substate Clustering
- **\`Q652\`**: LISA Space-Based Gravitational-Wave QNN Real-Time Detector
- **\`Q701\`**: JWST NIRSpec Exoplanet Atmospheric Biosignature Classifier`,
    'Open Machine Learning (#/qml) or Flow Example Q701 (JWST Biosignature Classifier) to run a live QML benchmark!'),
];
