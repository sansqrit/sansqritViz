/**
 * public/app/docs/kids_physics_articles.js — Part 18: Quantum Physics Fundamentals
 * (30 clear, plain-English foundation chapters with everyday analogies, concrete numbers,
 * animated/interactive SVG diagrams, and self-check exercises).
 */

const ka = (id, sub, title, kidAnalogy, diagram, diagram2, route, level, coreStory, workedExample, tryIt) => ({
  id,
  section: '18. Quantum Physics Fundamentals',
  sub,
  title,
  kidAnalogy,
  diagram,
  diagram2,
  route,
  level,
  body: `${coreStory}\n\n${workedExample}`,
  tryIt,
  sourceDoc: null,
});

export const KIDS_PHYSICS_ARTICLES = [
  ka('kp-tiny-world', 'The Quantum World', 'Why Tiny Things Act Differently Than Baseballs',
    'A baseball flying through the air follows one neat path—but an electron is so tiny it behaves like a ripple spreading across a swimming pool!',
    'double_slit', 'qubit_coin', 'composer', 'Beginner',
    `## Welcome to the Tiniest Playground in the Universe
When you throw a baseball to your friend, it travels along one single curve. You can watch it the whole way without changing where it lands. That everyday rulebook is called **classical physics**.

Now shrink yourself down one billion times until you are the size of a single **atom** or **photon** (a tiny packet of light). Down here, the everyday rulebook stops working! Particles do not sit in one single spot like marbles—they travel as **probability waves** that can spread out, bounce into themselves, and link together across giant distances.`,
    `## Concrete Example: Baseball vs. Electron
| Feature | Baseball (Everyday World) | Electron / Qubit (Quantum World) |
|---|---|---|
| Position | Always in 1 exact place | Spread across a wave of possibilities until measured |
| State | Either Heads (0) OR Tails (1) | Spinning blend α\|0⟩ + β\|1⟩ (superposition) |
| Peeking | Looking at a ball doesn't change it | Measuring a qubit makes it pick one outcome |
| Copying | You can take a photo anytime | Impossible to clone an unknown qubit! |`,
    'Open Circuit Composer (#/composer), drop an H gate on q[0], and watch the probability bars split 50/50!'),

  ka('kp-double-slit', 'The Quantum World', 'Waves vs. Particles: The Double-Slit Ripple Experiment',
    'Drop two pebbles into a pond at the same time—where two wave tops meet they make a tall splash, and where a wave top meets a valley the water turns completely flat!',
    'double_slit', 'interference_waves', 'composer', 'Beginner',
    `## The Most Famous Mystery in Science
Imagine shooting tiny glowing paintballs one by one at a wall with two narrow slits cut into it. You would expect two neat painted stripes on the back wall. Instead, when scientists shoot single electrons or photons through two slits, they see **many bright and dark zebra stripes**—an **interference pattern**!

Even when only **one single particle** flies through at a time, its probability wave passes through **both slits at once** and interferes with itself. Quantum computers turn this exact ripple trick into math!`,
    `## Recreating the Double-Slit Inside Sansqrit Visual
The famous **H → Z → H** circuit is the digital version of the double-slit experiment:
\`\`\`qasm
OPENQASM 2.0;
include "qelib1.inc";
qreg q[1];
creg c[1];
h q[0];   // Split into two wave paths (slit A and slit B)
z q[0];   // Flip the sign of path B (shift the wave half a step!)
h q[0];   // Recombine the two waves!
measure q[0] -> c[0]; // 100% lands on |1>, 0% on |0>!
\`\`\``,
    'Try Lesson 4 (Interference: H → Z → H) right here in Part 2 of Tutorials!'),

  ka('kp-superposition', 'Core Quantum Properties', 'Superposition: Spinning Coins, Musical Chords & Blended States',
    'A normal bit is playing ONE piano key at a time (either C or G). Superposition is pressing BOTH keys together to make a rich musical chord!',
    'qubit_coin', 'bloch_sphere', 'composer', 'Beginner',
    `## What Superposition Actually Means
You may have heard people say a qubit is "0 and 1 at the same time." A clearer picture is a **spinning coin** or a **musical chord** made of two notes mixed together: \`α|0⟩ + β|1⟩\`.
- \`α\` (alpha) tells you how strong the \`|0⟩\` wave is.
- \`β\` (beta) tells you how strong the \`|1⟩\` wave is.
- When you peek (measure), the chance of seeing \`0\` is \`|α|²\` and the chance of seeing \`1\` is \`|β|²\`. Notice those two chances **always add up to 100% (1.0)**!`,
    `## Real Numbers You Can Check Right Now
| Circuit on \`|0⟩\` | State Formula | Chance of \`0\` | Chance of \`1\` |
|---|---|---|---|
| *(nothing)* | \`1.0 |0⟩ + 0.0 |1⟩\` | 100% | 0% |
| \`H\` | \`0.707 |0⟩ + 0.707 |1⟩\` | 50% | 50% |
| \`RY(pi/3)\` | \`0.866 |0⟩ + 0.500 |1⟩\` | 75% | 25% |
| \`X\` | \`0.0 |0⟩ + 1.0 |1⟩\` | 0% | 100% |`,
    'Open Circuit Composer, add RY(pi/3) to q[0], and verify the bars show 75% |0⟩ and 25% |1⟩!'),

  ka('kp-phase', 'Core Quantum Properties', 'Quantum Phase: The Secret Hidden Direction of Every Wave',
    'Imagine two twins spinning identical coins—both land 50/50 Heads or Tails, yet one spins clockwise and the other spins counter-clockwise. You only see the difference when they collide!',
    'bloch_sphere', 'interference_waves', 'composer', 'Beginner',
    `## Why Phase Is the Secret Sauce of Quantum Computing
Look at these two states:
- \`|+⟩ = 0.707|0⟩ + 0.707|1⟩\`
- \`|−⟩ = 0.707|0⟩ − 0.707|1⟩\`

If you measure right away, BOTH give 50% \`0\` and 50% \`1\`! So why does that minus sign (\`−\`) matter? Because **phase** decides whether waves **add up** or **cancel out** when the next gate arrives! On the Bloch sphere, changing phase walks your arrow around the equator like hands on a compass.`,
    `## Watch Invisible Phase Become 100% Visible
1. Start at \`|0⟩\`, apply \`H\` → you get \`|+⟩\`. Apply \`H\` again → you return to **100% \`|0⟩\`**.
2. Start at \`|0⟩\`, apply \`H\`, then \`Z\` → you get \`|−⟩\`. Apply \`H\` again → you land on **100% \`|1⟩\`**!
That tiny invisible phase flip completely reversed the final answer!`,
    'Play Level 3 and Level 4 of Bloch Target Rush inside Quantum Arcade (#/arcade)!'),

  ka('kp-interference', 'Core Quantum Properties', 'Constructive & Destructive Interference: Canceling Wrong Answers',
    'Noise-canceling headphones listen to loud airplane roar and play the exact upside-down wave to erase it into silence—quantum algorithms do the exact same thing to wrong answers!',
    'interference_waves', 'grover_haystack', 'composer', 'Beginner',
    `## Why Quantum Computers Are NOT Just "Try Everything in Parallel"
A common myth says quantum computers test every answer at once and instantly print the best one. If you just put 20 qubits in equal superposition and measure, you only get a **random guess**.
The core mechanism of quantum algorithms (like **Grover**, **Deutsch-Jozsa**, and **Shor**) is **choreographing wave interference**:
1. **Destructive interference** makes wrong answer waves collide peak-to-valley and vanish to 0%.
2. **Constructive interference** stacks right answer waves peak-to-peak so the right answer pops out nearly 100% of the time!`,
    `## Wave Math Made Simple
Suppose an algorithm sends two paths toward answer \`|0⟩\` and two paths toward answer \`|1⟩\`:
- Path to \`|0⟩\`: \`(+0.5) + (-0.5) = 0.0\` → Probability \`0.0² = 0%\` (Erased!)
- Path to \`|1⟩\`: \`(+0.5) + (+0.5) = +1.0\` → Probability \`1.0² = 100%\` (Winner!)`,
    'Open Circuit Composer, turn on Inspect (step-through mode), and step gate-by-gate through H → Z → H!'),

  ka('kp-measurement', 'Core Quantum Properties', 'Measurement Collapse: Why Peeking Changes the Game',
    'Imagine shaking a mystery piggy bank to guess what coins are inside—the moment you smash it open, all the coins stop rattling and sit still forever!',
    'qubit_coin', 'gates_gallery', 'composer', 'Beginner',
    `## What Happens the Instant You Measure a Qubit?
Before measurement, a qubit lives as a smooth wave \`α|0⟩ + β|1⟩\`. The instant a detector measures it:
1. Nature rolls a weighted quantum die (\`|α|²\` chance of \`0\`, \`|β|²\` chance of \`1\`).
2. The wave **collapses** to that single answer (\`|0⟩\` or \`|1⟩\`).
3. If you measure a second time right away, you will get the **exact same bit** again—the old spin is gone!

That is why quantum computers run the same circuit **hundreds or thousands of times ("shots")** to build a crisp probability bar chart.`,
    `## Why Shot Count Matters (Real Statistics)
| Shots Run | Expected \`0\` vs \`1\` for \`H|0⟩\` | Typical Sampling Wiggle |
|---|---|---|
| 10 shots | ~5 vs ~5 | Could easily be 8 vs 2 (noisy!) |
| 100 shots | ~50 vs ~50 | Usually 45–55 (±5%) |
| 1,024 shots | ~512 vs ~512 | Usually 496–528 (±1.5%) |
| 10,000 shots | ~5,000 vs ~5,000 | Tight ±0.5% accuracy! |`,
    'Run a Bell circuit in Circuit Composer with 10 shots vs 4,096 shots and compare how smooth the bars get!'),

  ka('kp-entanglement', 'Core Quantum Properties', 'Entanglement: Correlated Twin States Across Any Distance',
    'Picture two linked dice that always roll the exact same number—even miles apart—yet neither die settles on a value until measured.',
    'bell_circuit', 'teleport_comic', 'arcade', 'Beginner',
    `## The Ultimate Quantum Teamwork
When two qubits are **entangled**, you can no longer describe qubit 0 on its own or qubit 1 on its own—they share ONE single combined wave!
The most famous entangled pair is the **Bell State**:
\`|Φ+⟩ = 0.707 |00⟩ + 0.707 |11⟩\`
Look closely: \`|01⟩\` and \`|10⟩\` have **0% chance**! If qubit 0 lands on \`0\`, qubit 1 is guaranteed to be \`0\`. If qubit 0 lands on \`1\`, qubit 1 is guaranteed to be \`1\`.`,
    `## Make All 4 Bell States in 3 Lines
- **\`|Φ+⟩\`** (Always agree, + phase): \`h q[0]; cx q[0],q[1];\`
- **\`|Φ−⟩\`** (Always agree, − phase): \`x q[0]; h q[0]; cx q[0],q[1];\`
- **\`|Ψ+⟩\`** (Always opposite, + phase): \`h q[0]; cx q[0],q[1]; x q[1];\`
- **\`|Ψ−⟩\`** (Singlet — opposite, − phase): \`x q[0]; h q[0]; cx q[0],q[1]; x q[1];\``,
    'Play Entanglement Maze inside Quantum Arcade (#/arcade) to build Bell and 3-qubit GHZ states!'),

  ka('kp-no-cloning', 'Core Quantum Properties', 'The No-Cloning Rule: Why You Cannot Photocopy a Secret Qubit',
    'You can hit Ctrl+C and Ctrl+V on any photo or text file on your laptop—but nature put a cosmic copy-protection lock on every unknown quantum state!',
    'teleport_comic', 'pqc_shield', 'composer', 'Beginner',
    `## Why Can't We Copy a Qubit?
Wait—can't \`CX\` copy \`|0⟩\` to \`|00⟩\` and \`|1⟩\` to \`|11⟩\`? YES, for plain classical \`0\` and \`1\`!
Watch what happens when you try to copy a **superposition** \`|+⟩ = (|0⟩+|1⟩)/√2\` onto a blank \`|0⟩\` using \`CX\`:
- What a photocopier would need: \`|+⟩|+⟩ = 0.5(|00⟩ + |01⟩ + |10⟩ + |11⟩)\`
- What \`CX\` actually produces: \`0.707(|00⟩ + |11⟩)\` (entangled, NOT two independent copies!)

Because quantum gates are linear, **no universal quantum photocopier can exist**. Far from being a bug, this rule is what makes **Quantum Key Distribution (BB84)** catch spies red-handed!`,
    `## No-Cloning in Action
| Attempted Operation | Classical Bit | Unknown Qubit \`α\|0⟩ + β\|1⟩\` |
|---|---|---|
| Copy \`0\` or \`1\` | Easy! | Easy (just use \`CX\`) |
| Copy unknown blend | Easy (read & write) | **IMPOSSIBLE** (No-Cloning Theorem) |
| Move state to another qubit | Copy then delete | **Quantum Teleportation** (destroys original!) |`,
    'Open Algorithms (#/algorithms) → BB84 and see how No-Cloning stops an eavesdropper!'),

  ka('kp-tunneling', 'The Quantum World', 'Quantum Tunneling: How Particles Walk Straight Through Solid Walls',
    'If you roll a soccer ball gently at a tall brick wall, it always bounces back. If a quantum proton rolls at a thin energy wall, its wave leaks right through the other side!',
    'quantum_tunneling', 'protein_folding', 'flow', 'Beginner',
    `## Why the Sun Shines and Your Body Stays Alive!
Quantum tunneling sounds like science fiction, yet **you would not exist without it**:
1. **Inside the Sun**: Hydrogen nuclei repel each other like magnets, and the Sun's core is actually too cool for classical collisions to fuse them. Protons **tunnel** through the barrier and fuse, lighting up our solar system!
2. **Inside Living Enzymes**: Enzymes like alcohol dehydrogenase and lipoxygenase use room-temperature **proton tunneling** to speed up chemistry millions of times faster!
3. **Inside Your Phone & Laptop**: Flash memory (SSDs) uses electron tunneling every time you save a file!`,
    `## Explore Real Tunneling Workflows in Sansqrit Visual
- **\`Q528\`**: Alcohol Dehydrogenase Hydride Quantum Tunneling
- **\`Q529\`**: Soybean Lipoxygenase-1 Deep Proton Tunneling (KIE ~ 80)
- **\`Q756\`**: Solar pp-Chain Deuterium Fusion Tunneling Rate VQE
Open any of these in **Flow Canvas → Examples** to watch \`bond_scan\` and \`vqe\` map the energy mountain!`,
    'Open Flow Canvas (#/flow) → Examples → search `Tunneling` and run Q529 or Q756!'),

  ka('kp-decoherence', 'Hardware & Reality', 'Decoherence & Noise: Why Qubits Live Inside Giant Golden Freezers',
    'Imagine trying to balance a pencil on its sharp tip during an earthquake—even one tiny bump of heat, Wi-Fi, or stray light knocks a fragile qubit out of superposition!',
    'quantum_fridge', 'noise_zne', 'simulators', 'Beginner',
    `## Meet the Biggest Villain in Quantum Computing: Noise!
A qubit's delicate superposition only lasts a tiny fraction of a second before the outside room accidentally "peeks" at it. That accidental peeking is called **decoherence**.
There are three main gremlins that attack qubits:
1. **T1 Relaxation (Energy Leak)**: A \`|1⟩\` qubit gets tired and drops down to \`|0⟩\`.
2. **T2 Dephasing (Phase Scramble)**: Stray vibrations shake the qubit's phase angle until interference blurs away.
3. **Readout Error (Blurry Camera)**: The qubit was \`|1⟩\`, but the detector misreads it as \`0\`.`,
    `## How Engineers Fight Back in 2026
- **Cool chips to 15 millikelvin** (100× colder than outer space!) inside golden dilution refrigerators.
- **Error Mitigation (\`zne\`, \`readout_fix\`)**: Clean up noisy averages mathematically.
- **Quantum Error Correction (QEC)**: Team up many physical qubits into one armored **logical qubit**!`,
    'Open Simulators & Noise (#/simulators) and run a Bell circuit with Ideal vs. Superconducting-like noise!'),

  ka('kp-hardware-types', 'Hardware & Reality', 'Inside Real Quantum Chips: Superconducting, Trapped-Ion, Neutral-Atom & Photonics',
    'Just like you can travel by racecar, airplane, train, or rocket, scientists build qubits out of 4 totally different physical ingredients!',
    'quantum_fridge', 'cloud_compare_map', 'compare', 'Explorer',
    `## The Four Leading Quantum Hardware Families in 2026
1. **Superconducting Transmons (IBM, Google, Rigetti)**: Tiny chilled electrical loops printed on silicon chips. Super fast (nanoseconds!) but only talk to nearby neighbors on a grid.
2. **Trapped Ions (Quantinuum, IonQ)**: Individual charged atoms floating in vacuum held by electromagnetic fields and nudged by lasers. Slower (microseconds), super high accuracy, and any qubit can talk to any other!
3. **Neutral Atoms (QuEra, Pasqal, Atom Computing)**: Hundreds of uncharged atoms gripped by laser "optical tweezers" that can physically move around to link up!
4. **Photonic & Silicon Spin Chips**: Single light photons zipping through glass waveguides or electron spins tucked inside regular silicon transistors.`,
    `## Side-by-Side Hardware Comparison
| Modality | Speed | Connectivity | Typical 2Q Accuracy | Cooling Needed |
|---|---|---|---|---|
| Superconducting | ~50 ns (fastest) | Nearest neighbors | ~99.5–99.8% | 0.015 K fridge |
| Trapped-Ion | ~250 µs | All-to-all! | ~99.8–99.9%+ | Vacuum chamber |
| Neutral-Atom | ~25 µs | Movable tweezers | ~99.5% | Laser cooling |
| Photonic | Speed of light | Fiber / waveguides | Loss-limited | Near room temp |`,
    'Open Cloud Comparator (#/compare) to compare how the exact same circuit performs across all 4 hardware types!'),

  ka('kp-qubits-vs-gpus', 'Hardware & Reality', 'CPUs vs. GPUs vs. QPUs: When Does Each Computer Win?',
    'Every processor is built for a specific class of work—just like specialized tools in a workshop, each architecture excels at different tasks.',
    'quantum_2026_map', 'arch_overview', 'estimator', 'Beginner',
    `## Will Quantum Computers Replace Your Laptop or Gaming GPU?
**NO!** Quantum computers are NOT faster at playing Minecraft, streaming video, or editing spreadsheets. Here is the honest truth:
- **CPU**: Champion of everyday logic, web browsers, file systems, and step-by-step decisions.
- **GPU**: Champion of doing millions of identical math operations at once (3D graphics, AI training, LLMs).
- **QPU (Quantum Processor)**: Specialist co-processor for problems whose math grows exponentially like quantum waves—simulating molecules/catalysts, factoring giant numbers, and structured quantum search/physics!`,
    `## Choosing the Right Tool Inside Sansqrit Visual
| Task | Best Engine | Why? |
|---|---|---|
| Sorting 100,000 CSV rows | Classical CPU / Flow ETL | Instant, exact, $0 |
| 12-qubit Bell / Grover demo | Local Exact Statevector | Exact, free, runs in milliseconds |
| 40-qubit Clifford stabilizer | Local Stabilizer Simulator | Exact up to 4,096 qubits! |
| Full FeMo-co nitrogenase catalyst | Future Fault-Tolerant QPU | Exponential classical Hilbert space |`,
    'Open Resource Estimator (#/estimator) to see how many physical qubits a real fault-tolerant calculation requires!'),

  ka('kp-gates-guide', 'Quantum Language & Math', 'Meet Every Quantum Gate: X, Y, Z, H, S, T, RX, RY, RZ & CNOT',
    'Quantum gates are like dance moves on the Bloch sphere—X does a front-flip, Z does a spin in place, H tilts halfway, and CX makes two dancers mirror each other!',
    'gates_gallery', 'bloch_sphere', 'composer', 'Beginner',
    `## Your Complete Pocket Guide to Quantum Gates
Every quantum circuit is just a recipe of gates applied from **left to right** along horizontal qubit wires:
- **\`X\` (Pauli-X / NOT)**: Flips \`|0⟩ ↔ |1⟩\` (180° around X-axis).
- **\`Y\` (Pauli-Y)**: Flips \`|0⟩ ↔ |1⟩\` AND adds an imaginary phase twist.
- **\`Z\` (Pauli-Z)**: Keeps \`|0⟩\` unchanged, flips sign of \`|1⟩ → −|1⟩\`.
- **\`H\` (Hadamard)**: Creates equal 50/50 superposition (\`|0⟩ → |+⟩\`, \`|1⟩ → |−⟩\`).
- **\`S\` & \`T\`**: Quarter-turn (90°) and eighth-turn (45°) phase twists. \`T\` is the non-Clifford gate needed for universal quantum computing.
- **\`RX(θ)\`, \`RY(θ)\`, \`RZ(θ)\`**: Smooth adjustable dials for any angle \`θ\`.
- **\`CX\` (CNOT)**: Flips target qubit ONLY when control qubit is \`|1⟩\`.`,
    `## Quick Gate Cheat-Sheet Identities (Great for Gate Golf!)
- \`X · X = I\` (doing X twice cancels out!)
- \`H · H = I\` (doing H twice cancels out!)
- \`H · Z · H = X\` (sandwiching Z between two H's turns it into X!)
- \`S · S = Z\` and \`T · T = S\` (two 45° turns make 90°, two 90° turns make 180°!)`,
    'Test these gate identities right now in Gate Golf inside Quantum Arcade (#/arcade)!'),

  ka('kp-braket', 'Quantum Language & Math', 'Reading Bra-Ket Notation |0⟩, |1⟩, |+⟩ & ⟨ψ|φ⟩',
    'Those pointy brackets `|...⟩` are just fancy nametags invented by physicist Paul Dirac so he wouldn’t have to draw tall columns of numbers every five seconds!',
    'qubit_coin', 'gates_gallery', 'composer', 'Beginner',
    `## Decoding the Pointy Brackets in 60 Seconds
Whenever you see **\`|something⟩\`** (called a **ket**), just read it as *"the quantum state named something"*:
- **\`|0⟩\`** = column vector \`[1, 0]\` (North Pole of Bloch sphere)
- **\`|1⟩\`** = column vector \`[0, 1]\` (South Pole of Bloch sphere)
- **\`|01⟩\`** = two-qubit state where top qubit \`q[0] = 1\` and \`q[1] = 0\` (remember Qiskit right-to-left bit order!)
- **\`⟨ψ|φ⟩\`** (bra meets ket = **bracket**!) = how much two states overlap! If \`|⟨ψ|φ⟩|² = 1\`, they are identical; if \`0\`, they are totally opposite!`,
    `## Little-Endian Bit Order Check (Golden Rule!)
In Sansqrit Visual (matching Qiskit & OpenQASM), **\`q[0]\` is the RIGHTMOST bit**—just like the ones digit in \`123\`:
- \`X\` on \`q[0]\` in a 2-qubit circuit → **\`|01⟩\`**
- \`X\` on \`q[1]\` in a 2-qubit circuit → **\`|10⟩\`**`,
    'Open Circuit Composer, drop X on q[0] of a 2-qubit circuit, and watch the State Vector tab highlight |01⟩!'),

  ka('kp-complex-clock', 'Quantum Language & Math', 'Complex Numbers & Spinning Clock Arrows Explained Simply',
    'Think of a complex number as a 2D clock hand with a LENGTH (magnitude) and a DIRECTION (angle).',
    'bloch_sphere', 'interference_waves', 'composer', 'Explorer',
    `## Why Quantum Mechanics Uses Complex Numbers
Regular numbers only walk left or right on a straight ruler (\`-2, -1, 0, +1, +2\`). Quantum waves also **rotate** like ripples or spinning wheels, so each amplitude has two pieces:
- **Real part** (left/right step)
- **Imaginary part** (up/down step, marked with \`i\`, where \`i² = -1\`)

Together they form a 2D arrow! Its **length squared** gives the measurement probability, and its **angle** is its **quantum phase**!`,
    `## Four Friendly Clock Directions
| Amplitude | Clock Direction | Length² (Probability) | Phase Angle |
|---|---|---|---|
| \`+1\` | 3 o'clock (East) | \`1.0\` (100%) | 0° |
| \`+i\` | 12 o'clock (North) | \`1.0\` (100%) | +90° (after \`S\` gate) |
| \`-1\` | 9 o'clock (West) | \`1.0\` (100%) | 180° (after \`Z\` gate) |
| \`-i\` | 6 o'clock (South) | \`1.0\` (100%) | −90° (after \`S†\` gate) |`,
    'Open Circuit Composer → Q-Sphere tab and notice how the dot color shows the clock phase direction!'),

  ka('kp-matrices-magic', 'Quantum Language & Math', 'Matrices as State Transformers: How Number Grids Rotate Qubits',
    'Think of a matrix like a vending machine for arrows—drop a qubit vector into the slot on the right, and a freshly rotated qubit pops out the left!',
    'matrix_engine', 'gates_gallery', 'matrixlab', 'Explorer',
    `## Why Every Quantum Gate Is a Tiny Square Grid of Numbers
When you apply a gate \`U\` to a state \`|ψ⟩\`, the computer multiplies a small square grid (a **matrix**) by your state vector:
- **1-qubit gate** = \`2 × 2\` grid (4 numbers)
- **2-qubit gate (\`CX\`)** = \`4 × 4\` grid (16 numbers)
- **10-qubit circuit** = \`1,024 × 1,024\` grid!

Every quantum gate matrix must be **unitary** (\`U† · U = I\`), which is math-speak for *"never loses total probability and can always run backward!"*`,
    `## Look Inside the X Gate and H Gate Grids
- **X Gate**: \`[[0, 1], [1, 0]]\` — literally swaps the top amplitude \`|0⟩\` with the bottom amplitude \`|1⟩\`!
- **Z Gate**: \`[[1, 0], [0, -1]]\` — leaves \`|0⟩\` alone and multiplies \`|1⟩\` by \`-1\`!
- **H Gate**: \`(1/√2) * [[1, 1], [1, -1]]\` — blends both rows evenly!`,
    'Open Matrix Lab (#/matrixlab) to inspect, multiply, and check unitarity of real quantum gate matrices live!'),

  ka('kp-tensor-2n', 'Quantum Language & Math', 'Tensor Products: How Adding 1 Qubit Doubles Your Whole Universe (2^n)',
    'Folding a sheet of paper in half 1 time gives 2 layers; 10 times gives 1,024 layers; 50 times reaches from Earth all the way to the Sun! Adding qubits works the exact same way!',
    'matrix_engine', 'arch_overview', 'simulators', 'Explorer',
    `## The Exponential Explosion of Hilbert Space
- **1 qubit** stores \`2¹ = 2\` complex amplitudes (\`|0⟩, |1⟩\`).
- **2 qubits** store \`2² = 4\` amplitudes (\`|00⟩, |01⟩, |10⟩, |11⟩\`).
- **10 qubits** store \`2¹⁰ = 1,024\` amplitudes.
- **26 qubits** store \`67,108,864\` amplitudes (**1 GiB of RAM**—Sansqrit Visual's honest exact dense limit!).
- **50 qubits** would need **18 Petabytes** of RAM—more than a giant supercomputer!
- **300 qubits** have more basis states than **every atom in the observable universe**!`,
    `## Why That Explains Both Quantum Power AND Simulator Limits
Classical computers choke when simulating 50+ entangled qubits because they must write down all \`2^n\` amplitudes. Quantum hardware holds that state naturally in just 50 physical atoms or superconducting loops!`,
    'Open Simulators & Noise (#/simulators) to watch the Backend Planner pick Dense vs. Stabilizer vs. MPS automatically!'),

  ka('kp-reversible', 'Quantum Language & Math', 'Reversible Computing: Why Quantum Gates Can Always Run Backward',
    'You can un-shuffle a deck of cards if you remember every swap, but you can NEVER un-blend a fruit smoothie! Quantum gates are always like careful card shuffles, never blenders!',
    'gates_gallery', 'synth_pareto', 'synthesize', 'Explorer',
    `## Uncomputing & Ancilla Qubits Explained Simply
In classical computing, an \`AND\` gate takes 2 inputs and outputs 1 bit—if the output is \`0\`, you forgot whether the input was \`00\`, \`01\`, or \`10\`! That destroys information.
In quantum computing, every gate (before measurement) is **100% reversible**: if you run a gate backward (its **inverse** \`U†\`), you return to the exact starting state!
Because of reversibility, helper scratchpad qubits (**ancillas**) inside adders or MCX gates must be **uncomputed** back to \`|0⟩\` so stray entanglement does not ruin interference!`,
    `## Watch Reversibility & Uncomputation in Functional Synthesizer
Open **Functional Synthesizer** (\`#/synthesize\`) → pick **Multi-Controlled X (MCX)** and notice how **V-Chain Clean Ancillas** runs Toffoli ladders forward AND backward to cleanly erase every ancilla back to \`|0⟩\`!`,
    'Open Functional Synthesizer (#/synthesize) and compare Ancilla-Free vs. V-Chain Clean Ancillas!'),

  ka('kp-qec-basics', 'Hardware & Reality', 'Quantum Error Correction: How Multiple Qubits Protect One Logical State',
    'Imagine whispering a secret word to 5 friends in a noisy gym—if 1 friend mishears a letter, the other 4 outvote them and save the message! Quantum error correction does that WITHOUT ever peeking at the secret!',
    'qec_surface_patch', 'arcade_games', 'qec', 'Explorer',
    `## The Genius Trick: Check Parity, Never Peek at the Data!
Earlier we saw two strict quantum rules:
1. You **cannot copy** an unknown qubit (No-Cloning).
2. If you **measure** a qubit directly, you destroy its superposition!

So how can you possibly fix errors? By measuring **parity checks (stabilizers)**—questions like *"Do qubit 0 and qubit 1 agree or disagree?"* That tells you **where** a flip happened without ever revealing whether the hidden logical state was \`0\`, \`1\`, or a delicate superposition!`,
    `## Try Being a Human QEC Decoder!
In **Quantum Arcade → Syndrome Detective**, 5 data qubits protect 1 logical bit. When an X-error hits qubit 2, stabilizers \`S1\` and \`S2\` on both sides of qubit 2 flash **RED**—pointing straight at qubit 2 like arrows!`,
    'Open Quantum Arcade (#/arcade) → Syndrome Detective to decode live quantum errors yourself!'),

  ka('kp-honest-future', 'The Quantum World', 'What Quantum Computers Can (and Cannot!) Do in Your Lifetime',
    'Every computing architecture has clear strengths and clear limits—understanding both keeps expectations grounded in real physics.',
    'quantum_2026_map', 'cloud_compare_map', 'learn', 'Beginner',
    `## Proven Capabilities vs. Common Myths
| Claim | True or Myth? | Honest 2026 Scientific Answer |
|---|---|---|
| Breaks old RSA/ECC locks (once FTQC scales) | **TRUE** | That is why banks & governments are migrating to NIST PQC (\`ML-KEM\`, \`ML-DSA\`) right now! |
| Simulates tough molecules, enzymes & batteries | **TRUE** | Nature is quantum—fault-tolerant QPUs excel at FeMo-co, PSII, catalysts & electrolytes! |
| Sends messages faster than light via entanglement | **MYTH!** | Teleportation still requires sending 2 ordinary classical bits at or below light speed! |
| Makes video games & normal web apps 1,000,000× faster | **MYTH!** | Classical CPUs & GPUs remain unbeatable for everyday apps and graphics! |`,
    `## How Sansqrit Visual Keeps You Honest
Every single simulation inside this app wears an honest **Truth Label** (\`exact\`, \`simulated\`, \`approximate\`, \`estimate\`, \`illustrative\`) and shows classical baselines right beside quantum solvers.`,
    'Explore Parts 13–17 and 19–20 to move from quantum foundations to runnable workflows.'),

  ka('kp-planck-quanta', 'Core Quantum Physics', 'Quantization & Photons: Why Energy Comes in Discrete Packets (E = hf)',
    'A ramp lets you stand at any height you choose, whereas a staircase only lets you stand on whole steps—at atomic scales, nature builds staircases instead of ramps.',
    'quantum_tunneling', 'double_slit', 'composer', 'Beginner',
    `## Where the Word "Quantum" Comes From
In 1900, Max Planck solved a puzzle called the ultraviolet catastrophe by proposing that oscillating atoms cannot emit arbitrary amounts of energy—they radiate energy in discrete packets called **quanta**, each carrying energy \`E = h · f\`, where \`h ≈ 6.626 × 10⁻³⁴ J·s\` is Planck's constant and \`f\` is frequency. Five years later, Albert Einstein showed that light itself travels as discrete packets (**photons**), explaining why dim ultraviolet light knocks electrons off metal while bright red light cannot.

## Why Discrete Energy Levels Make Qubits Possible
An artificial atom such as a superconducting transmon or a trapped ion has discrete energy rungs \`E₀, E₁, E₂, …\`. Hardware engineers design an **anharmonic** spacing (\`E₁ − E₀ ≠ E₂ − E₁\`) so a microwave or laser pulse tuned to \`f₀₁ = (E₁ − E₀)/h\` drives transitions ONLY between the bottom two levels—turning \`|0⟩\` and \`|1⟩\` into a controllable two-level **qubit** without leaking into \`|2⟩\`!`,
    `## Typical Qubit Transition Frequencies in Real Hardware
| Hardware Platform | Physical Two-Level System | Transition Frequency \`f₀₁\` | Control Signal |
|---|---|---|---|
| **Superconducting Transmon** | Josephson junction oscillator (\`|0⟩, |1⟩\`) | ~4.5 – 5.5 GHz | Microwave pulses (ns) |
| **Trapped Ion (Yb⁺ / Ba⁺)** | Hyperfine or optical clock levels | ~12.6 GHz or ~400 THz | Laser / RF pulses (µs) |
| **Neutral Atom (Rb / Sr)** | Hyperfine + Rydberg excited states | ~6.8 GHz + UV lasers | Optical tweezers + lasers |
| **Silicon Spin Dot** | Single electron spin in magnetic field | ~15 – 40 GHz | Microwave / electric dipole |`,
    'Open Hardware & Simulators (#/simulators) to compare gate durations and noise across qubit platforms.'),

  ka('kp-stern-gerlach', 'Core Quantum Physics', 'Quantum Spin & the Stern-Gerlach Experiment',
    'Spin a classical magnet randomly and it can point at any tilt from straight up to straight down—yet when silver atoms pass through a Stern-Gerlach magnet, they land ONLY at two crisp spots: Spin Up or Spin Down.',
    'stern_gerlach', 'bloch_sphere', 'composer', 'Beginner',
    `## The Experiment That Revealed Nature’s Built-In Qubit
In 1922, Otto Stern and Walther Gerlach fired a beam of neutral silver atoms through a specially shaped magnet whose field was stronger at the top than at the bottom. Classical physics predicted a smooth vertical smear on the glass collector plate because each atom's tiny magnetic axis could point in any random direction.

Instead, the beam split cleanly into **two sharp bands**—nothing in the middle! Electrons possess an intrinsic two-valued angular momentum called **spin-1/2**: whenever you measure spin along any axis (\`Z\`, \`X\`, or \`Y\`), you only ever obtain \`+ℏ/2\` (\`|0⟩\`, Spin Up) or \`−ℏ/2\` (\`|1⟩\`, Spin Down).

## Sequential Analyzers Prove Measurement Resets the State
1. Send atoms through a **Z-magnet** and keep only the **Up (\`|0⟩\`)** beam.
2. Send that \`|0⟩\` beam through an **X-magnet**: it splits **50% Right (\`|+⟩\`) / 50% Left (\`|−⟩\`)**.
3. Keep only the **Right (\`|+⟩\`)** beam and measure **Z** again: it splits **50% Up / 50% Down**—measuring \`X\` erased the earlier \`Z\` memory!`,
    `## Recreate Sequential Stern-Gerlach in OpenQASM
\`\`\`qasm
OPENQASM 2.0;
include "qelib1.inc";
qreg q[1];
creg c[1];
// Prepare Z-Up |0>, rotate to measure along an analyzer tilted by angle theta:
ry(1.04719755) q[0];   // theta = pi/3 (60 deg) -> P(Up) = cos^2(30 deg) = 75%, P(Down) = 25%
measure q[0] -> c[0];
\`\`\`
Use the **Analyzer Angle** buttons in the animated Stern-Gerlach diagram above to verify \`cos²(θ/2)\` at \`0°\`, \`60°\`, \`90°\`, and \`180°\`.`,
    'Toggle the Stern-Gerlach Analyzer Angle above and reproduce the exact ratio in Circuit Composer (#/composer).'),

  ka('kp-uncertainty', 'Core Quantum Physics', 'Heisenberg’s Uncertainty Principle (Δx · Δp ≥ ℏ/2) Explained Visually',
    'Try playing a single musical note that lasts only one millisecond: the shorter the burst in time, the more blurred its pitch becomes—quantum position and momentum obey that exact same wave tradeoff.',
    'heisenberg_uncertainty', 'interference_waves', 'composer', 'Explorer',
    `## Not a Flaw in Our Microscopes—A Built-In Property of Waves
Werner Heisenberg proved in 1927 that no quantum state can simultaneously have a razor-sharp position \`x\` and a razor-sharp momentum \`p\`:
\`Δx · Δp ≥ ℏ / 2\`

Why? Because a localized wave packet (small \`Δx\`) can ONLY be built by summing together many pure sine waves of different wavelengths—and since de Broglie linked wavelength to momentum (\`p = h / λ\`), squeezing a wave tightly in space automatically spreads out its momentum distribution \`Δp\`! Conversely, a single pure wavelength has exact momentum (\`Δp → 0\`) but stretches infinitely across space (\`Δx → ∞\`).

## Uncertainty Inside Quantum Circuits: Non-Commuting Observables
In qubit circuits, the Pauli operators **\`X\`** and **\`Z\`** do not commute (\`X · Z = −Z · X\`). Therefore:
- If a qubit is in an exact **Z** state (\`|0⟩\`, \`ΔZ = 0\`), its **X** measurement is completely uncertain (**50% \`|+⟩\`, 50% \`|−⟩\`**, \`ΔX = 1\`).
- If a qubit is in an exact **X** state (\`|+⟩\`, \`ΔX = 0\`), its **Z** measurement is completely uncertain (**50% \`|0⟩\`, 50% \`|1⟩\`**, \`ΔZ = 1\`).`,
    `## Uncertainty Tradeoff Across Qubit States
| Qubit State | \`⟨Z⟩\` | Spread \`ΔZ\` | \`⟨X⟩\` | Spread \`ΔX\` | Certainty |
|---|---|---|---|---|---|
| \`|0⟩\` | \`+1.0\` | \`0.0\` | \`0.0\` | \`1.0\` | Exact Z, random X |
| \`|+⟩\` | \`0.0\` | \`1.0\` | \`+1.0\` | \`0.0\` | Exact X, random Z |
| \`RY(π/4)|0⟩\` | \`+0.707\` | \`0.707\` | \`+0.707\` | \`0.707\` | Partial spread in both |
| \`|+i⟩\` | \`0.0\` | \`1.0\` | \`0.0\` | \`1.0\` | Exact Y (\`ΔY = 0\`), random X & Z |`,
    'Open Quantum Info (#/qinfo) or Circuit Composer to measure X, Y, and Z expectation values of |0⟩ vs |+⟩.'),

  ka('kp-schrodinger', 'Core Quantum Physics', 'The Schrödinger Equation & Hamiltonians: How Quantum States Evolve in Time',
    'In classical mechanics, Newton’s F = ma tells you where a planet moves next; in quantum mechanics, the Schrödinger equation uses the energy rulebook (the Hamiltonian H) to smoothly rotate the state vector forward in time.',
    'schrodinger_evolution', 'vqe_valley', 'dynamics', 'Explorer',
    `## The Master Equation of Quantum Dynamics
Every isolated quantum system evolves smoothly according to Erwin Schrödinger's time-dependent equation:
\`iℏ · d|ψ(t)⟩/dt = H · |ψ(t)⟩\`

When the **Hamiltonian** \`H\` (a Hermitian matrix representing total energy) does not change over time, the exact solution is a **unitary rotation**:
\`|ψ(t)⟩ = U(t) |ψ(0)⟩ = e^(−i H t / ℏ) |ψ(0)⟩\`

## Why Every Quantum Gate Is Just Timed Schrödinger Evolution
Every gate you drop in Circuit Composer corresponds to turning on a physical Hamiltonian \`H\` for a calibrated time \`t\`:
- Turning on \`H = (ω/2) Z\` for time \`t\` executes **\`RZ(ωt)\`** (phase precession around the Z-axis).
- Turning on \`H = (Ω/2) X\` for time \`t = π/Ω\` executes **\`RX(π) = −i X\`** (a bit-flip!).
- Turning on a two-qubit coupling \`H = J · Z₀Z₁\` for time \`t\` executes **\`RZZ(2Jt)\`**, generating entanglement!

## Trotterization: Simulating Real Molecules & Magnets
When \`H = H₁ + H₂\` has non-commuting terms (like transverse-field Ising spins \`−J Σ ZᵢZⱼ − h Σ Xᵢ\`), we slice time \`t\` into \`r\` tiny steps (**Lie-Trotter-Suzuki product formula**):
\`e^(−i(H₁+H₂)t) ≈ (e^(−i H₁ t/r) · e^(−i H₂ t/r))^r\``,
    `## Try Hamiltonian Time Evolution Live
| Physics Model | Hamiltonian \`H\` | Built-In Tool in Sansqrit Visual |
|---|---|---|
| Single-Qubit Precession | \`(ω/2) Z\` | Circuit Composer \`RZ(theta)\` |
| Transverse-Field Ising | \`−J Σ ZᵢZⱼ − h Σ Xᵢ\` | **Dynamics (#/dynamics)** & \`algo_ising_trotter\` |
| Heisenberg Spin Chain | \`Σ (XᵢXⱼ + YᵢYⱼ + Δ ZᵢZⱼ)\` | \`algo_heisenberg_xxz\` in Flow Canvas |
| Molecular Ground State | Electronic Fermion → Jordan-Wigner | **Chemistry (#/chemistry)** & \`vqe\` |`,
    'Open Dynamics (#/dynamics) to evolve a spin chain under its Hamiltonian and plot magnetization over time.'),

  ka('kp-rabi-pulses', 'Hardware & Control', 'Controlling Real Qubits: Microwave Pulses, Resonance & Rabi Oscillations',
    'Pushing a child on a swing only lifts them high if you push in rhythm with the swing’s natural frequency—microwave pulses drive a qubit cleanly between |0⟩ and |1⟩ only when tuned to its exact resonant frequency f₀₁.',
    'rabi_oscillation', 'bloch_sphere', 'composer', 'Explorer',
    `## How Hardware Executes an X Gate or H Gate Without Moving Parts
When you place an \`X\` gate on \`q[0]\`, no mechanical switch flips. Inside a superconducting or trapped-ion processor, an arbitrary-waveform generator fires a shaped **resonant microwave or laser pulse** at frequency \`f_drive = f₀₁\`.

Under a resonant drive of amplitude \`Ω\` (the **Rabi frequency**), the qubit rotates smoothly around the X-axis of the Bloch sphere, oscillating back and forth between \`|0⟩\` and \`|1⟩\`:
\`P(|1⟩, t) = (Ω² / (Ω² + Δ²)) · sin²(√(Ω² + Δ²) · t / 2)\`
where \`Δ = ω_drive − ω₀₁\` is the **detuning** (how far off-resonance the pulse is).

## Turning Pulse Duration into Exact Quantum Gates
- **\`π/2\` pulse (\`t = π / (2Ω)\`)**: Stops halfway at the equator — creates a 50/50 superposition (\`RX(π/2)\` / \`√X\` / \`SX\`, the real native gate on IBM Heron chips!).
- **\`π\` pulse (\`t = π / Ω\`)**: Completes a 180° flip from \`|0⟩\` to **100% \`|1⟩\`** (native \`X\` gate).
- **\`2π\` pulse (\`t = 2π / Ω\`)**: Rotates full circle back to \`|0⟩\` (with a global \`−1\` spinor phase!).
- **Off-Resonant Detuning (\`Δ ≠ 0\`)**: The oscillation speeds up slightly, but the peak probability **drops below 100%**—so the qubit never completes a clean flip!`,
    `## Calibrated Pulse Recipes on Real Chips
| Target Gate | Pulse Area (\`Ω · t\`) | Microwave Phase | Resulting State from \`|0⟩\` |
|---|---|---|---|
| \`√X\` (\`sx\`) | \`π / 2\` | 0° (I-channel) | \`(|0⟩ − i|1⟩)/√2\` (50/50) |
| \`X\` | \`π\` | 0° (I-channel) | \`|1⟩\` (100% flipped) |
| \`Y\` | \`π\` | 90° (Q-channel) | \`i|1⟩\` (100% flipped) |
| \`RZ(θ)\` | **0 ns (Virtual Z!)** | Shifts frame phase by \`θ\` | Zero physical duration, ~100% fidelity! |`,
    'Adjust the Pulse Area and Detuning sliders in the interactive Rabi Oscillation diagram above to hit exact π/2 and π gates.'),

  ka('kp-t1-t2-noise', 'Hardware & Control', 'T1 Relaxation, T2 Dephasing & Realistic Quantum Noise Channels',
    'T1 is like a hot cup of coffee cooling down to room temperature (energy leaks out to |0⟩), while T2 is like a group of synchronized metronomes slowly drifting out of beat (phase coherence scrambles).',
    'decoherence_t1t2', 'noise_zne', 'simulators', 'Explorer',
    `## The Two Clocks Racing Against Every Quantum Algorithm
Real qubits cannot be sealed off completely from their surroundings because we still need wires or lasers to control and read them. Environmental interactions create two fundamental coherence time limits:

1. **\`T₁\` — Energy Relaxation (Amplitude Damping)**: An excited qubit in \`|1⟩\` spontaneously drops its energy to the environment and decays back to the ground state \`|0⟩\` with probability \`1 − e^(−t/T₁)\`.
2. **\`T₂\` — Dephasing (Coherence Time)**: Random magnetic or charge fluctuations jiggle the qubit's frequency \`f₀₁\`, scrambling the relative phase \`φ\` of \`α|0⟩ + β e^(iφ)|1⟩\` so off-diagonal coherences shrink as \`e^(−t/T₂)\`.

Because every energy relaxation event also destroys phase, physics enforces a strict universal inequality:
\`1 / T₂ = 1 / (2 T₁) + 1 / T_φ   ⇒   T₂ ≤ 2 T₁\`

## Why Circuit Depth Matters More Than Raw Qubit Count
If a 2-qubit \`CX\` gate takes \`60 ns\` and \`T₂ = 120 µs\`, you have roughly \`2,000\` gate-time windows before coherence fades. Adding excessive \`SWAP\` routing gates pushes your circuit past \`T₂\`, turning interference peaks into flat uniform noise!`,
    `## Realistic Noise Channels Simulated in Sansqrit Visual
| Noise Channel | Physical Cause | Effect on Bloch Sphere | Mitigation Strategy |
|---|---|---|---|
| **Amplitude Damping (\`T₁\`)** | Spontaneous emission \`|1⟩ → |0⟩\` | Shrinks & pulls vector toward North Pole \`|0⟩\` | Shorter depth, dynamical decoupling |
| **Phase Damping (\`T₂\`)** | Flux / charge jitter | Shrinks X-Y equator into a vertical line | Spin echo (\`X\` midpoint), ZNE |
| **Depolarizing** | Imperfect control pulses | Shrinks entire Bloch sphere uniformly toward center | Gate fusion, transpiler optimization |
| **Readout Error** | Misclassifying \`0 ↔ 1\` | Blurs histogram bars even for exact states | Confusion-matrix \`readout_fix\` |`,
    'Slide the Time t, T1, and T2 controls in the animated Decoherence diagram above, then test noisy runs in Simulators (#/simulators).'),

  ka('kp-density-mixed', 'Quantum Language & Math', 'Pure States vs. Mixed States: Density Matrices (ρ) & Entanglement Entropy',
    'A pure state is a crisp statevector arrow reaching all the way to the Bloch sphere surface; a mixed state is a blurred statistical average sitting inside the sphere because information leaked to the environment or an entangled partner.',
    'density_matrix_purity', 'bloch_sphere', 'qinfo', 'Explorer',
    `## Why Statevectors |ψ⟩ Are Not Enough in the Real World
A statevector \`|ψ⟩\` describes a **pure** quantum state with complete knowledge. In two everyday quantum situations, a single qubit does NOT have its own statevector:
1. **Hardware noise** introduces classical uncertainty (e.g., 90% chance of \`|0⟩\`, 10% chance of \`|1⟩\`).
2. **Entanglement** hides information in joint correlations—if you inspect ONLY Alice's half of a Bell pair \`(|00⟩ + |11⟩)/√2\`, her reduced state is a **maximally mixed** 50/50 state!

## The Density Matrix \`ρ\` and Purity \`Tr(ρ²)\`
We write any quantum state (pure or mixed) as a Hermitian, positive semidefinite matrix with trace \`1\`:
\`ρ = ∑ pᵢ |ψᵢ⟩⟨ψᵢ|\`
- **Diagonal entries** = measurement probabilities (\`P(0)\`, \`P(1)\`).
- **Off-diagonal entries** = **quantum coherences** (the interference terms that distinguish \`|+⟩\` from a 50/50 classical coin!).
- **Purity \`γ = Tr(ρ²)\`**: Equals **\`1.0\`** for every pure state (surface of Bloch sphere, \`|r| = 1\`), and drops to **\`0.5\`** for a maximally mixed single qubit (exact center of Bloch sphere, \`|r| = 0\`)!`,
    `## Compare Superposition |+⟩ vs. Classical 50/50 Coin Mix
| Property | Pure Superposition \`|+⟩\` | Maximally Mixed State \`I/2\` |
|---|---|---|
| Density Matrix \`ρ\` | \`[[0.5, 0.5], [0.5, 0.5]]\` | \`[[0.5, 0.0], [0.0, 0.5]]\` |
| Z-basis Measurement | 50% \`0\`, 50% \`1\` | 50% \`0\`, 50% \`1\` |
| X-basis (after \`H\`) | **100% \`0\`** (interference!) | Still **50% \`0\`, 50% \`1\`** (no coherence!) |
| Purity \`Tr(ρ²)\` | \`1.0\` (Bloch radius \`1.0\`) | \`0.5\` (Bloch radius \`0.0\`) |
| Von Neumann Entropy \`S(ρ)\` | \`0.0\` bits | \`1.0\` bit |`,
    'Open Quantum Info (#/qinfo) to compute reduced density matrices, purity Tr(ρ²), and entanglement entropy for Bell and GHZ states.'),

  ka('kp-pauli-observables', 'Quantum Language & Math', 'Pauli Operators, Eigenvalues & Expectation Values (⟨ψ|O|ψ⟩)',
    'Pauli matrices X, Y, and Z are the three perpendicular compass axes of quantum measurement—any molecule energy or optimization cost function can be decomposed into a weighted recipe of Pauli strings.',
    'pauli_spin_algebra', 'matrix_engine', 'qinfo', 'Explorer',
    `## The Three Building Blocks of Quantum Observables
Any measurable physical quantity (spin, energy, magnetization) is represented by a **Hermitian operator** \`O\`. For a single qubit, every \`2 × 2\` Hermitian matrix is a linear combination of the identity \`I\` and the three **Pauli matrices**:
- **\`X = [[0, 1], [1, 0]]\`** (bit flip; eigenstates \`|+⟩\` with \`+1\`, \`|−⟩\` with \`−1\`)
- **\`Y = [[0, −i], [i, 0]]\`** (bit + phase flip; eigenstates \`|+i⟩, |−i⟩\`)
- **\`Z = [[1, 0], [0, −1]]\`** (phase flip; eigenstates \`|0⟩\` with \`+1\`, \`|1⟩\` with \`−1\`)

Every Pauli matrix squares to the identity (\`X² = Y² = Z² = I\`), has eigenvalues \`+1\` and \`−1\`, and obeys cyclic commutation: \`[X, Y] = 2iZ\`, \`[Y, Z] = 2iX\`, \`[Z, X] = 2iY\`.

## How Quantum Computers Measure Arbitrary Expectation Values \`⟨ψ|O|ψ⟩\`
Hardware natively measures only in the computational **\`Z\`** basis! To measure **\`⟨X⟩\`**, append **\`H\`** right before measurement (rotates X eigenstates onto Z). To measure **\`⟨Y⟩\`**, append **\`S†\` then \`H\`**. In **VQE** and **QAOA**, the Hamiltonian is expanded as \`H = ∑ cₖ Pₖ\` (e.g., \`−1.05 I + 0.39 Z₀ − 0.39 Z₁ + 0.18 X₀X₁\`), each Pauli term is measured across shots, and the weighted sum yields the exact energy estimate!`,
    `## Basis Rotation Recipe for Pauli Measurements
| Observable to Measure | Pre-Measurement Gate(s) | Outcome \`0\` Score | Outcome \`1\` Score |
|---|---|---|---|
| **\`Z\`** | *(none)* | \`+1\` | \`−1\` |
| **\`X\`** | \`h q[i];\` | \`+1\` | \`−1\` |
| **\`Y\`** | \`sdg q[i]; h q[i];\` | \`+1\` | \`−1\` |
| **\`Z₀Z₁\`** | *(measure both)* | \`+1\` if bits match (\`00, 11\`) | \`−1\` if bits differ (\`01, 10\`) |`,
    'Open Flow Canvas (#/flow) and wire `algo_bell → expectation` with observables `ZZ`, `XX`, and `YY` to verify (+1, +1, -1)!'),

  ka('kp-bell-nonlocality', 'Core Quantum Physics', 'EPR Paradox, Bell’s Theorem & Local Realism (S = 2√2)',
    'Imagine two separated players trying to coordinate answers using pre-agreed cheat sheets—classical cheat sheets can never score above 2.0 in the CHSH game, yet entangled qubits score 2√2 ≈ 2.828 every single time.',
    'bell_inequality_chsh', 'bell_circuit', 'algorithms', 'Explorer',
    `## Einstein’s Objection vs. John Bell’s Experimental Test
In 1935, Einstein, Podolsky, and Rosen (**EPR**) argued that quantum mechanics must be incomplete: surely entangled particles secretly carry pre-written classical instructions (**local hidden variables**) deciding their measurement outcomes in advance—just like separating a pair of left and right gloves into two boxes.

In 1964, physicist **John Stewart Bell** proved that local hidden variables MUST obey a strict mathematical ceiling—the **CHSH inequality**:
\`S = |E(a, b) − E(a, b') + E(a', b) + E(a', b')| ≤ 2\`

Yet quantum mechanics predicts that measuring a Bell pair at relative angles \`0°, 45°, 90°, 135°\` achieves the **Tsirelson bound**:
\`S_quantum = 2√2 ≈ 2.8284 > 2\`

## The 2022 Nobel Prize & Why Causality Still Holds
Alain Aspect, John Clauser, and Anton Zeilinger closed experimental loopholes and confirmed \`S ≈ 2.828\` in real labs, proving **nature is NOT locally realistic**. Crucially, this still cannot send faster-than-light messages: Alice's individual measurements remain uniformly 50/50 random; the violation appears only when Alice and Bob later bring their bitstrings together classically!`,
    `## CHSH Score Comparison (Run Live in Sansqrit Visual)
| Strategy / Regime | CHSH Correlation \`S\` | Win Rate in CHSH Game | Meaning |
|---|---|---|---|
| Random Guessing | \`0.000\` | 50.0% | No correlation |
| Best Classical Hidden-Variable Strategy | **\`2.000\`** | **75.0%** | Hard classical ceiling |
| Noisy Quantum Hardware (e.g. 5% error) | \`~2.45 – 2.65\` | ~81% – 83% | Still proves quantum entanglement! |
| Ideal Bell Pair (\`algo_chsh\`) | **\`2.828\`** (\`2√2\`) | **85.35%** | Tsirelson quantum maximum |`,
    'Open Algorithms (#/algorithms) → CHSH Bell Test (or Flow Example Q930) and watch S exceed the classical limit of 2.0!'),

  ka('kp-ftqc-stack', 'Hardware & Control', 'From Physical Qubits to Fault-Tolerant Quantum Computers: The Full Stack',
    'A modern laptop hides billions of noisy transistors beneath logic gates, CPUs, operating systems, and apps—a fault-tolerant quantum computer builds the same layered stack from physical qubits up to logical algorithms.',
    'fault_tolerant_stack', 'adiabatic_annealing', 'estimator', 'Explorer',
    `## The 6 Layers of a Fault-Tolerant Quantum Computer
Understanding quantum computing end to end means seeing how physics, electronics, compilers, and algorithms lock together:
1. **Layer 1 — Physical Qubits & Cryogenics**: Superconducting transmons (15 mK), trapped ions, neutral atoms, or silicon spins with physical error rate \`p ≈ 10⁻³ – 10⁻⁴\`.
2. **Layer 2 — Pulse Control & Readout**: Nanosecond microwave/laser pulses executing native gates (\`sx, rz, cz/cx\`) and dispersive readout.
3. **Layer 3 — Quantum Error Correction (QEC) & Real-Time Decoding**: Surface codes or qLDPC codes continuously measuring stabilizer syndromes and running FPGA/ASIC decoders to suppress logical error exponentially below threshold.
4. **Layer 4 — Fault-Tolerant Logical Gate Set & Magic-State T-Factories**: Transversal Clifford gates plus distilled non-Clifford \`T\` states enabling universal logical computation.
5. **Layer 5 — Compilers, Synthesis & Hybrid Orchestration**: Functional synthesis (\`#/synthesize\`), routing, ZX optimization, and classical HPC co-execution (SQD, VQE, QAOA).
6. **Layer 6 — Domain Applications**: Quantum chemistry, catalysts, materials, cryptography audits (PQC), biology, and astrophysics.

## Gate Model vs. Adiabatic Quantum Computing
Alongside the universal **circuit (gate) model** above, **adiabatic quantum computing** slowly morphs a simple initial Hamiltonian \`H₀\` into a problem Hamiltonian \`H₁\` via \`H(s) = (1 − s)H₀ + sH₁\`. If the evolution stays slower than \`1 / Δ_min²\` (where \`Δ_min\` is the minimum spectral energy gap), the system stays in the ground state—and QAOA can be viewed as a digitized Trotterized version of adiabatic evolution!`,
    `## Sizing the Full Stack in Sansqrit Visual
| Target Workload | Logical Qubits | Logical T-Gates | Approx. Physical Qubits (\`p = 10⁻³\`) | Tool to Inspect |
|---|---|---|---|---|
| Textbook Bell / Grover-4 | 2 – 4 | ~10 | Runs directly on NISQ / local sim | **Circuit Composer (#/composer)** |
| Small Catalyst Active Space | ~50 – 100 | \`10⁷ – 10⁹\` | ~100,000 – 500,000 | **Resource Estimator (#/estimator)** |
| RSA-2048 Shor Factoring | ~4,000 – 6,000 | \`~10⁹ – 10¹⁰\` | ~1 – 20 million | **PQC Lab (#/pqc) & Q926** |`,
    'Open Resource Estimator (#/estimator) and Functional Synthesizer (#/synthesize) to trace a circuit across every layer of the stack!'),

  ka('kp-quantum3d-lab', 'Core Quantum Physics', 'Interactive 3D Quantum & Atomic Lab (#/quantum3d): Orbitals, Bonding, Thermal Noise & 3D Gates',
    'Seeing a 2D equation on paper tells you the rules, while orbiting a live 3D electron cloud, pulling two bonded atoms apart, or watching a 3D Bloch sphere shrink as temperature climbs from 15 mK to 300 K makes the physics immediate.',
    'bloch_sphere', 'fault_tolerant_stack', 'quantum3d', 'Beginner',
    `## Five Unified 3D Studios Inside Sansqrit Visual (#/quantum3d)
The **3D Quantum & Atomic Lab** runs 100% offline with zero external packages using hardware-accelerated WebGL2 shaders (with automatic 2D Canvas 3D fallback) styled in Sansqrit Visual's native light and dark themes:
1. **Atoms & Orbitals 3D**: Explore all **118 elements** (including Sodium \`11 Na\`), exact hydrogenic/Slater \`R_{n,ℓ}(r)·Y_ℓ^m(θ,φ)\` Born-sampled electron clouds, \`+ / −\` signed phase lobes, cutaway node slices, clickable Aufbau spin-orbital boxes, and a clickable **200–1200 nm emission spectrum** that fires live 3D photon wave packets. Adjust **Temperature \`T\` (15 mK → 5,000 K)**, **Magnetic Field \`B\` (Zeeman splitting & Larmor precession)**, and **Electric Field \`E\` (Stark shift)**.
2. **Atom Interactions & Bonding 3D**: Drag **Bond Distance \`R (Å)\`** and **Temperature \`T\`** across \`H₂\` covalent \`σ\`, repulsive \`σ*\` antibonding, \`σ (p–p)\`, \`π (p–p)\`, \`NaCl\` ionic electron transfer, \`HeH⁺\`, \`H₂O\`, and \`CH₄\` while watching the live **Morse potential curve** and thermal bond dissociation.
3. **3D Gate Optical Bench (Composer-Linked)**: Two-way live link with **Circuit Composer (\`#/composer\`)**! Switch between **3D Optical Bench**, **3D Q-Sphere**, and **3D State City (\`ρ\`)**, run **10 built-in 3D experiments** (Grover 2q/3q/Overshoot, Bell, GHZ, Teleportation, Superdense Coding, Phase Kickback, QFT, Bernstein-Vazirani), click any gate live, and raise **QPU Temperature \`T\`** to watch Bose-Einstein thermal decoherence collapse Bloch vectors and off-diagonal coherences.
4. **7 Quantum Physics Experiments 3D**: Double-Slit, Stern-Gerlach, Mach-Zehnder + Elitzur-Vaidman Bomb Tester, Quantum Tunneling, QuTiP-style 3D Rabi/Ramsey Bloch trajectories, CHSH Bell Nonlocality (\`S = 2√2\`), and BB84 QKD with Eve.
5. **Powers-of-10 Scale & Nucleus Dive 3D**: Smooth logarithmic 3D zoom from \`10⁻¹⁵ m\` (Fibonacci-packed protons/neutrons + gluon exchange) up to \`10⁰ m\` (15 mK dilution cryostat).`,
    `## Two-Way Workflow Between Circuit Composer & 3D Lab
1. Design any problem or circuit in **Circuit Composer (#/composer)** and click **View in 3D** in the top toolbar.
2. Step through every gate on the **3D Optical Bench**, inspect the plain-English **What This Gate Does** physics narrator, switch to **3D Q-Sphere** or **3D State City**, and compare \`15 mK\` vs \`300 K Noisy\`.
3. Add or undo gates live in 3D and click **Edit in Composer** to send the updated circuit straight back to Circuit Composer!`,
    'Open 3D Quantum Lab (#/quantum3d) right now, orbit Sodium 3dz², then switch to 3D Gate Bench and compare 15 mK vs 300 K!'),
];
