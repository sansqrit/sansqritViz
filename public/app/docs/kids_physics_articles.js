/**
 * public/app/docs/kids_physics_articles.js — Part 18: Quantum Physics for Curious Kids
 * (20 brand-new storybook foundation articles written in warm, simple English with everyday
 * analogies, concrete numbers, diagrams, and interactive try-it activities).
 */

const ka = (id, sub, title, kidAnalogy, diagram, diagram2, route, level, coreStory, workedExample, tryIt) => ({
  id,
  section: '18. Quantum Physics for Curious Kids',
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

  ka('kp-superposition', 'Core Superpowers', 'Superposition: Spinning Coins, Musical Chords & Blended States',
    'A normal bit is playing ONE piano key at a time (either C or G). Superposition is pressing BOTH keys together to make a rich musical chord!',
    'qubit_coin', 'bloch_sphere', 'composer', 'Beginner',
    `## What Superposition Really Means (Without Scary Myths!)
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

  ka('kp-phase', 'Core Superpowers', 'Quantum Phase: The Secret Hidden Direction of Every Wave',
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

  ka('kp-interference', 'Core Superpowers', 'Constructive & Destructive Interference: Canceling Wrong Answers',
    'Noise-canceling headphones listen to loud airplane roar and play the exact upside-down wave to erase it into silence—quantum algorithms do the exact same thing to wrong answers!',
    'interference_waves', 'grover_haystack', 'composer', 'Beginner',
    `## Why Quantum Computers Are NOT Just "Try Everything in Parallel"
A very common myth says quantum computers test every answer at once and magically print the best one. If you just put 20 qubits in equal superposition and measure, you only get a **random guess**!
The real magic of quantum algorithms (like **Grover**, **Deutsch-Jozsa**, and **Shor**) is **choreographing wave interference**:
1. **Destructive interference** makes wrong answer waves collide peak-to-valley and vanish to 0%.
2. **Constructive interference** stacks right answer waves peak-to-peak so the right answer pops out nearly 100% of the time!`,
    `## Wave Math Made Simple
Suppose an algorithm sends two paths toward answer \`|0⟩\` and two paths toward answer \`|1⟩\`:
- Path to \`|0⟩\`: \`(+0.5) + (-0.5) = 0.0\` → Probability \`0.0² = 0%\` (Erased!)
- Path to \`|1⟩\`: \`(+0.5) + (+0.5) = +1.0\` → Probability \`1.0² = 100%\` (Winner!)`,
    'Open Circuit Composer, turn on Inspect (step-through mode), and step gate-by-gate through H → Z → H!'),

  ka('kp-measurement', 'Core Superpowers', 'Measurement Collapse: Why Peeking Changes the Game',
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

  ka('kp-entanglement', 'Core Superpowers', 'Entanglement: Spooky Twin Dice Across the Galaxy',
    'Imagine two magic dice that always roll the exact same number—even if your friend flies one to Mars—yet neither die decides its number until someone peeks!',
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

  ka('kp-no-cloning', 'Core Superpowers', 'The No-Cloning Rule: Why You Cannot Photocopy a Secret Qubit',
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
    'You would not use a bulldozer to butter toast, and you would not use a butter knife to dig a subway tunnel—every processor has its own superpower!',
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
- **\`S\` & \`T\`**: Quarter-turn (90°) and eighth-turn (45°) phase twists! \`T\` is the magic non-Clifford ingredient needed for universal quantum computing!
- **\`RX(θ)\`, \`RY(θ)\`, \`RZ(θ)\`**: Smooth adjustable dials for any angle \`θ\`.
- **\`CX\` (CNOT)**: Flips target qubit ONLY when control qubit is \`|1⟩\`.`,
    `## Quick Gate Cheat-Sheet Identities (Great for Gate Golf!)
- \`X · X = I\` (doing X twice cancels out!)
- \`H · H = I\` (doing H twice cancels out!)
- \`H · Z · H = X\` (sandwiching Z between two H's turns it into X!)
- \`S · S = Z\` and \`T · T = S\` (two 45° turns make 90°, two 90° turns make 180°!)`,
    'Test these gate identities right now in Gate Golf inside Quantum Arcade (#/arcade)!'),

  ka('kp-braket', 'Quantum Language & Math', 'Reading Bra-Ket Notation |0⟩, |1⟩, |+⟩ & ⟨ψ|φ⟩ Without Fear',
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
    'Forget the scary word "imaginary"—a complex number is just a clock hand with a LENGTH (how big) and a DIRECTION (which hour it points to)!',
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

  ka('kp-matrices-magic', 'Quantum Language & Math', 'Matrices as Magic Transformers: How Number Grids Rotate Qubits',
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

  ka('kp-qec-kids', 'Hardware & Reality', 'Quantum Error Correction: How a Team of Qubits Protects One Secret',
    'Imagine whispering a secret word to 5 friends in a noisy gym—if 1 friend mishears a letter, the other 4 outvote them and save the message! Quantum error correction does that WITHOUT ever peeking at the secret!',
    'qec_surface_patch', 'arcade_games', 'qec', 'Explorer',
    `## The Genius Trick: Check Parity, Never Peek at the Data!
Earlier we learned two scary rules:
1. You **cannot copy** an unknown qubit (No-Cloning).
2. If you **measure** a qubit directly, you destroy its superposition!

So how can you possibly fix errors? By measuring **parity checks (stabilizers)**—questions like *"Do qubit 0 and qubit 1 agree or disagree?"* That tells you **where** a flip happened without ever revealing whether the hidden logical state was \`0\`, \`1\`, or a delicate superposition!`,
    `## Try Being a Human QEC Decoder!
In **Quantum Arcade → Syndrome Detective**, 5 data qubits protect 1 logical bit. When an X-error hits qubit 2, stabilizers \`S1\` and \`S2\` on both sides of qubit 2 flash **RED**—pointing straight at qubit 2 like arrows!`,
    'Open Quantum Arcade (#/arcade) → Syndrome Detective to decode live quantum errors yourself!'),

  ka('kp-honest-future', 'The Quantum World', 'What Quantum Computers Can (and Cannot!) Do in Your Lifetime',
    'A superhero has specific superpowers AND clear weaknesses—knowing both makes you a real scientist instead of falling for sci-fi hype!',
    'quantum_2026_map', 'cloud_compare_map', 'learn', 'Beginner',
    `## Real Superpowers vs. Sci-Fi Myths
| Claim | True or Myth? | Honest 2026 Scientific Answer |
|---|---|---|
| Breaks old RSA/ECC locks (once FTQC scales) | **TRUE** | That is why banks & governments are migrating to NIST PQC (\`ML-KEM\`, \`ML-DSA\`) right now! |
| Simulates tough molecules, enzymes & batteries | **TRUE** | Nature is quantum—fault-tolerant QPUs excel at FeMo-co, PSII, catalysts & electrolytes! |
| Sends messages faster than light via entanglement | **MYTH!** | Teleportation still requires sending 2 ordinary classical bits at or below light speed! |
| Makes video games & normal web apps 1,000,000× faster | **MYTH!** | Classical CPUs & GPUs remain unbeatable for everyday apps and graphics! |`,
    `## How Sansqrit Visual Keeps You Honest
Every single simulation inside this app wears an honest **Truth Label** (\`exact\`, \`simulated\`, \`approximate\`, \`estimate\`, \`illustrative\`) and shows classical baselines right beside quantum solvers!`,
    'Explore Parts 13–17 and 19–20 to go from curious beginner to building real quantum workflows!'),
];
