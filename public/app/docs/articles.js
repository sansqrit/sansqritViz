/**
 * public/app/docs/articles.js — Detailed, multi-level nested documentation
 * articles for Sansqrit Visual 4 (Parts 1–8, ~146 hand-crafted articles).
 * Grounded directly in the repository's real code and docs/ handover files.
 */

import { FRONTIER_ARTICLES } from './frontiers_articles.js';
import { KIDS_PHYSICS_ARTICLES } from './kids_physics_articles.js';
import { KIDS_ALGO_ARTICLES } from './kids_algo_articles.js';
import { KIDS_PROJECTS_ARTICLES } from './kids_projects_articles.js';
import { QUANTUM3D_PLATFORM_ARTICLES } from './quantum3d_platform_articles.js';
import { PHASE_UPGRADES_ARTICLES } from './phase_upgrades_articles.js';

const art = (id, section, sub, title, kidAnalogy, body, opts = {}) => ({
  id,
  section,
  sub,
  title,
  kidAnalogy,
  body,
  diagram: opts.diagram || null,
  route: opts.route || null,
  lessonId: opts.lessonId || null,
  tryIt: opts.tryIt || null,
  sourceDoc: opts.sourceDoc || null,
});

const p = (id, sec, sub, title, analogy, what, steps, deep, tryIt, opts = {}) => art(
  id,
  sec,
  sub,
  title,
  analogy,
  `## 1. Big Idea (Simple Explanation)\n${what}\n\n## 2. Step-by-Step: How to Use It\n${steps}\n\n## 3. Going Deeper (Under the Hood)\n### Key Details & Rules\n${deep}`,
  { ...opts, tryIt },
);

export const STATIC_ARTICLES = [
  // ═══════════════════════════════════════════════════════════════════════════
  // PART 1 — WELCOME, FUNDAMENTALS & HOW THE TOOL WORKS (14 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  p('w-welcome', '1. Welcome & How It Works', 'Getting Started', 'Welcome to Sansqrit Visual',
    'Think of Sansqrit Visual as a self-contained local workbench where you can build quantum circuits, data workflows, charts, and process models offline.',
    'Sansqrit Visual is a local quantum and data workbench. You can connect **blocks** together, place **gates** onto qubit wires, write **Python or `.sq` code**, draw **BPMN process maps**, and inspect **exact linear algebra** — all privately on your own computer without needing the internet.',
    '1. Look at the **left sidebar**: every button opens a dedicated studio.\n2. Start in **Circuit Composer** to experiment with qubits and gates.\n3. Open **Flow Canvas** to connect typed data and quantum blocks.\n4. Click **Examples** in Flow Canvas to explore **1,014 ready-to-run projects** (including Biology, Astronomy & 2026 Frontiers).',
    'Every page runs inside `public/app/pages/<id>.js` and talks to a zero-dependency Node.js server (`src/server/server.js`) plus a zero-crate native Rust engine (`rust/bin/sqv-engine.exe`).',
    'Press `Ctrl+K` right now to jump to any room in the lab by typing its name!', { diagram: 'arch_overview', route: 'home' }),

  p('w-start', '1. Welcome & How It Works', 'Getting Started', 'Starting the App & Opening Your Browser',
    'Starting the server is like unlocking the front door of your science clubhouse before walking in.',
    'Sansqrit Visual runs as a tiny private web server on your own machine (`http://localhost:3456` or `http://localhost:3000`). Only your computer can knock on its door.',
    '1. Open a terminal in the project folder.\n2. Run `node src/server/server.js` (or set `PORT=3456` first).\n3. Wait until you see `[OK] Server http://localhost:3456`.\n4. Open that link in your browser — you are in!',
    'The server mounts the static UI from `public/`, core quantum modules from `src/core/` (served at `/core/*.js`), v4 REST APIs from `src/server/api_v4.js`, and the Flow worker thread (`src/flow/worker.js`).',
    'Bookmark `http://localhost:3456/#/learn` so you can always come right back to these Tutorials.', { route: 'workspace' }),

  p('w-tour', '1. Welcome & How It Works', 'Getting Started', 'Your First 5-Minute Tour (Top Bar, Sidebar & Palette)',
    'The top bar is your spaceship dashboard, the sidebar is your room map, and Ctrl+K is your instant teleporter!',
    'The shell (`public/app/main.js`) gives every page the same helpful frame:\n- **Left Sidebar**: Organized into groups (`Quantum`, `Matrix Intelligence`, `Applications`, `Hybrid & Decisions`, `Data Engineering`).\n- **Top Bar**: Page title, search (`Ctrl+K`), theme toggle, Help, and Settings.\n- **Command Palette (`Ctrl+K` or `Ctrl+P`)**: Jump instantly to pages, files, algorithms, or actions.',
    '1. Click **Circuit Composer** in the sidebar.\n2. Press `Ctrl+K` and type `flow` → press Enter.\n3. Click **Settings** (top-right gear) to see Python, IBM Quantum, and safety settings.\n4. Click **Help** anytime for keyboard shortcuts.',
    'Each page follows the contract in `docs/UI_CONTRACT.md`: `export default { mount(el, ctx, params) { return () => cleanup; } }`.',
    'Try jumping between `composer`, `matrix`, `flow`, and `packages` using only `Ctrl+K`!', { route: 'home', sourceDoc: 'docs/UI_CONTRACT.md' }),

  p('w-qubits', '1. Welcome & How It Works', 'Quantum Basics', 'What Is a Qubit? (Superposition Explained)',
    'A classical bit is a coin lying flat on a table: Heads (0) or Tails (1). A qubit is a coin spinning in the air before it lands.',
    'Normal computers use **bits** that are always `0` OR `1`. Quantum computers use **qubits** that can be in a **superposition** — a blend of `|0⟩` and `|1⟩` written as `α|0⟩ + β|1⟩`. When you measure the qubit, it lands on `0` with probability `|α|²` or `1` with probability `|β|²`.',
    '1. Open **Circuit Composer**.\n2. Start with one wire at `|0⟩`.\n3. Drop an **`H` (Hadamard)** gate on it to put it into equal superposition.\n4. Watch the probability bars change to **50% `0`** and **50% `1`**.',
    'Core modules store complex amplitudes as interleaved `Float64Array` pairs `[re, im, re, im, ...]`. Total probability `∑(|α_i|²)` always equals `1.0`.',
    'Try Interactive Lesson 2 (**Superposition**) in Part 2 below.', { diagram: 'qubit_coin', route: 'composer' }),

  p('w-bloch', '1. Welcome & How It Works', 'Quantum Basics', 'The Bloch Sphere (A Globe Map for One Qubit)',
    'Picture Earth: the North Pole is |0⟩, the South Pole is |1⟩, and the Equator holds equal superpositions like |+⟩ and |−⟩.',
    'Every single-qubit pure state sits on the surface of a ball called the **Bloch sphere**. Quantum gates are rotations of a state vector pointing from the center of the sphere to its surface.',
    '1. Open **Circuit Composer**.\n2. Drop `H` → arrow tips to the equator (`|+⟩`).\n3. Drop `Z` → arrow spins to the opposite side (`|−⟩`).\n4. Drop `X` → arrow flips North ↔ South.\n5. Drop `RY(pi/3)` → arrow tilts cleanly by 60°.',
    'Mixed (noisy or entangled) qubits shrink *inside* the sphere (`purity < 1`). A maximally entangled Bell-pair qubit sits right at the center (`x=0, y=0, z=0, purity=0.5`).',
    'Drop `H` then `CX` on 2 qubits and check the Bloch sphere purity — it drops to `0.5`.', { diagram: 'bloch_sphere', route: 'composer' }),

  p('w-entangle', '1. Welcome & How It Works', 'Quantum Basics', 'Entanglement: Correlated Qubit Pairs (Bell State)',
    'Picture two linked dice that always land on the same number — even miles apart — yet neither die settles on a value until measured.',
    'When you put qubit 0 into superposition (`H`) and link it to qubit 1 with **`CX` (CNOT)**, they become **entangled**. Measuring `00` happens 50% of the time and `11` happens 50% of the time — NEVER `01` or `10` (unless noise messes them up).',
    '1. Go to **Circuit Composer** or **Algorithms → Bell**.\n2. Put **`H`** on `q[0]`.\n3. Put **`CX`** from `q[0]` (control) to `q[1]` (target).\n4. Measure both qubits and run 1,000 shots!',
    'Entanglement entropy of each half of a Bell pair is `1.0` bit and concurrence is `1.0` (verified in `src/core/qinfo.js` and `tests/flow_blocks.js`).',
    'Try adding an `X` gate on `q[1]` before measuring — now they ALWAYS disagree (`01` or `10`)!', { diagram: 'bell_circuit', route: 'algorithms' }),

  p('w-arch', '1. Welcome & How It Works', 'Architecture & Handover', 'Real Architecture (and the 5 Spec Corrections!)',
    'Think of a blueprint that tells the truth about every room — no fake secret floors or imaginary elevators!',
    'From **`docs/ARCHITECTURE.md`**, this build corrects five myths from early design drafts:\n### Correction 1: Builder = Node/JS, Engine = Native Rust\nThe UI is plain ES-module JavaScript (zero npm packages, **no WebAssembly**). "Rust" means the native zero-crate binary `rust/bin/sqv-engine.exe`.\n### Correction 2: No Permanent Gateway in Local Mode\nIn local mode there is no load balancer or quota wall — the engine runs directly in-process.\n### Correction 3: Matrix Cache Lives Inside Execution\nIt is a measured cache & storage format (`matrix_plan`), not a separate middle layer.\n### Correction 4: Ops + Platform = One Unified Column\nAudit, keys, quotas, backup, and supply chain are one job, listed once.\n### Correction 5: Real Surfaces with Honest Status\nVisual Canvas, `.sq` DSL, Notebooks, BPMN Processes, Terminal, CLI, Python client, and MCP all hit the same API.',
    '1. Read the diagram above from top (what you click) to bottom (storage & safety).\n2. Open **Native Engine** (`#/engine`) to inspect all 276 Rust operations.\n3. Check `tests/catalog_checks.mjs` (`architecture_document_matches_the_code`), which automatically enforces these facts!',
    'Two planners exist today honestly: `plan()` in `src/contracts/runtime.js` (control-plane feasibility) and `run_circuit` inside `rust/` (simulator selection).',
    'Open `docs/ARCHITECTURE.md` or visit **Native Engine** (`#/engine`) to compare!', { diagram: 'arch_overview', sourceDoc: 'docs/ARCHITECTURE.md', route: 'engine' }),

  p('w-two-brains', '1. Welcome & How It Works', 'Architecture & Handover', 'Two Brains: Node.js + Native Rust (sqv-engine)',
    'Node.js handles the front desk and web UI; native Rust handles the heavy linear-algebra and simulation compute in the back room.',
    'Sansqrit Visual splits work cleanly:\n- **Browser (`public/app/`)**: Fast live previews (`src/core/` runs right inside your browser!).\n- **Node.js Server (`src/server/`)**: Serves pages, runs Flow workers (`src/flow/worker.js`), handles workspace files, BPMN processes, and streams progress.\n- **Rust Engine (`rust/bin/sqv-engine.exe`)**: Executes 276 heavy quantum, chemistry, optimization, QEC, and compiler operations over stdin/stdout.',
    '1. Run `node bin/sqv.js engine list` in a terminal to see the Rust brain answer.\n2. Visit **Compute** (`#/compute`) to check Python and Rust status.\n3. Any heavy Flow block with `Engine:` in its name calls Rust directly!',
    'Because `sqv-engine` uses zero external crates, it builds offline cleanly using only the Rust standard library (`rustc` / `cargo`).',
    'Visit **Native Engine** (`#/engine`) and try clicking **Run** on `statevector`!', { route: 'engine' }),

  p('w-zero-deps', '1. Welcome & How It Works', 'Architecture & Handover', 'Why Zero npm Packages & Zero Rust Crates?',
    'Cooking a full meal using only ingredients already in your kitchen means nothing breaks if a delivery truck gets stuck.',
    'Both `package.json` (zero npm dependencies) and `rust/Cargo.toml` (zero external crates) stay completely self-contained. That means:\n- Works **100% offline**!\n- Installs in **seconds** with no supply-chain surprises!\n- Every line of math can be read, tested, and trusted by you!',
    '1. Peek at **Packages** (`#/packages`) to learn the difference between the zero-crate core and *optional* external crates if you ever export a Rust workflow.\n2. Run `node scripts/supply_chain.mjs` to see the SHA-256 manifest of every file in the project.',
    'Supply chain integrity is tracked in `docs/SUPPLY_CHAIN.json` and `docs/SUPPLY_CHAIN.md` (auto-refreshed on commits).',
    'Visit **Packages** (`#/packages`) and toggle crates to watch `Cargo.toml` build live!', { route: 'packages' }),

  p('w-modes', '1. Welcome & How It Works', 'Architecture & Handover', 'Local Mode vs Service Mode',
    'Local mode is riding your bike in your own driveway; service mode is driving on a highway with traffic lights and toll booths.',
    'Inside `src/contracts/runtime.js`, one runtime supports two modes:\n- **Local Mode**: Single user, no gateway, no queue, no quota. Calls execute immediately.\n- **Service Mode**: Enforces tenant isolation (the API key picks the tenant!), quotas, queues, and cancellation.',
    '1. When you run `http://localhost:3456`, you are in **Local Mode**.\n2. Enterprise API & multi-tenant tests live in `tests/runtime_enterprise.js` (9/9 checks passing).',
    'Both modes return the exact same `Result` shape, so pages and notebooks never need separate parsing logic.',
    'Run `node tests/runtime_enterprise.js` in the Terminal or shell to watch service-mode checks!', { sourceDoc: 'docs/ARCHITECTURE.md' }),

  p('w-privacy', '1. Welcome & How It Works', 'Safety & Trust', 'How Your Files & Keys Stay Private',
    'Your workspace is like a locked diary inside your own bedroom — nothing leaves unless you explicitly choose to send it.',
    'All API calls require a per-session secret token (`X-Sansqrit-Token`) and same-origin check. Files live inside your local `workspace/` folder and path-traversal attempts like `../../secret` are blocked (`404` / refused).',
    '1. Check **Settings** (`#/settings`) to see every saved preference.\n2. Optional **IBM Quantum** and **AI Assistant** keys are never logged, and IAM tokens live only in RAM.',
    'In `src/flow/services.js`, `safe()` normalizes paths and rejects `..`, null bytes, and drive prefixes (`:`).',
    'Try viewing `Workspace` (`#/workspace`) to see all your local saved files safely organized.', { diagram: 'settings_map', route: 'settings' }),

  p('w-labels', '1. Welcome & How It Works', 'Safety & Trust', 'Truth Labels: Exact, Simulated, Approximate & More',
    'Every result wears a name tag telling you honestly how sure the computer is!',
    'Sansqrit Visual NEVER tricks you:\n- **`exact`**: Mathematically exact (like dense state vector or stabilizer).\n- **`simulated`**: Sampled with finite shots (like tossing a coin 1,000 times).\n- **`approximate`**: Shortcut method (like MPS or pruning) — **always reports its error bound!**\n- **`estimate`**: Calculated budget (like fault-tolerant qubit count).\n- **`illustrative` / `toy`**: Teaching model, NOT a real chip calibration.',
    '1. Look at the colored badge on every output in **Jobs & Runs** and **Simulators & Noise**.\n2. Whenever an approximate backend runs, inspect the reported `truncationError` or `error`.',
    'Truth labels are verified in `docs/TRUTH_LABELS.json` and enforced by `src/core/quantum_result.js` and `src/flow/`.',
    'Open **Jobs & Runs** (`#/jobs`) after running any circuit to inspect its evidence passport!', { route: 'jobs' }),

  p('w-limits', '1. Welcome & How It Works', 'Safety & Trust', 'Honest Limits (What Simulators Can & Cannot Do)',
    'A laptop simulator is like a flight simulator: ideal for learning and testing, while still running on classical hardware.',
    '### Qubit Limits\n- **Exact dense state vector**: stores `2^n` complex numbers, capped at **26 qubits** (`src/core/statevector.js`).\n- **Stabilizer (Clifford)**: exact up to **4,096 qubits**!\n- **MPS / Sparse**: handles wider circuits only when entanglement or support stays low.\n### No Fake Fallbacks\nIf a circuit is too wide or noisy for a backend, you get a plain error explaining *why* — never a silent wrong answer.',
    '1. Try checking a wide Clifford GHZ circuit (e.g., 40 qubits) in **Simulators & Noise** — Stabilizer runs it effortlessly!\n2. Try adding a `T` gate to 40 qubits — the planner honestly refuses!',
    'Every result also warns you that no local result claims quantum advantage; optimization pages always display classical baselines beside quantum heuristics.',
    'Open **Simulators & Noise** (`#/simulators`) to watch the planner explain its choice!', { route: 'simulators' }),

  p('w-conventions', '1. Welcome & How It Works', 'Safety & Trust', 'Qubit Ordering & Keyboard Shortcuts Reference',
    'Always read bit strings right-to-left: qubit 0 sits on the far right, just like the ones place in 123!',
    '### Golden Conventions\n1. **Qubit 0** is the top wire AND the rightmost bit (`qiskit` little-endian style).\n2. **Control qubits** come first in controlled gate lists.\n3. Angles accept numbers, formulas (`3*pi/8`), or parameter names (`theta`).\n4. Same circuit + same `shots` + same `seed` = **exact same counts every time!**\n### Fast Keys\n- `Ctrl+K` / `Ctrl+P`: Command Palette\n- `Ctrl+Enter`: Run cell / Run dialog\n- `Ctrl+S`: Save\n- `Ctrl+Z` / `Ctrl+Shift+Z`: Undo / Redo\n- `Ctrl+/`: Comment line',
    '1. Put an `X` gate on `q[0]` (top wire) of a 2-qubit circuit.\n2. Notice the state reads **`|01⟩`** (NOT `|10⟩`) because bit 0 is on the right!',
    'These rules are codified in `docs/CORE_CONTRACT.md` so Browser, Node, Rust, and Python all agree bit-for-bit.',
    'Open **Help** (`#/help`) anytime to see the full shortcut table.', { route: 'help', sourceDoc: 'docs/CORE_CONTRACT.md' }),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 2 — 10 INTERACTIVE CIRCUIT LESSONS (wired to live simulator checker!)
  // ═══════════════════════════════════════════════════════════════════════════
  art('les-x', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 1: Flip a Qubit (X Gate)',
    'The X gate is a light switch flipper: turn 0 into 1!',
    '## Learn by Doing\nEvery qubit starts at **`|0⟩`**. Drag or type `x q[0];` to flip it to **`|1⟩`**, then click **Check my circuit**!', { lessonId: 'x', diagram: 'qubit_coin' }),
  art('les-h', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 2: Superposition (H Gate)',
    'Flip your coin straight into the air so it spins evenly between 0 and 1!',
    '## Learn by Doing\nThe Hadamard gate **`h`** creates an equal 50/50 mix of `|0⟩` and `|1⟩`.', { lessonId: 'h', diagram: 'bloch_sphere' }),
  art('les-phase', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 3: Phase Matters (Z Gate)',
    'Phase is like which direction a spinning top faces — invisible on a single qubit alone, decisive when waves interfere.',
    '## Learn by Doing\nThe **`z`** gate flips the sign of `|1⟩`, turning `|+⟩` into `|−⟩`.', { lessonId: 'phase', diagram: 'bloch_sphere' }),
  art('les-interfere', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 4: Interference (H → Z → H)',
    'Two ripples can cancel or combine into a larger wave — quantum amplitudes interfere the exact same way.',
    '## Learn by Doing\nSandwich a **`z`** gate between two **`h`** gates and watch `|0⟩` turn into `|1⟩` with 100% certainty.', { lessonId: 'interfere' }),
  art('les-bell', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 5: Entanglement (Bell Pair)',
    'Link two qubits into a shared entangled state so their measurement outcomes always match.',
    '## Learn by Doing\nCombine **`h q[0];`** and **`cx q[0],q[1];`** to prepare `(|00⟩ + |11⟩)/√2`.', { lessonId: 'bell', diagram: 'bell_circuit' }),
  art('les-ghz', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 6: Three-Way Entanglement (GHZ)',
    'Extend entanglement to a third qubit so all three always measure 000 or 111 together.',
    '## Learn by Doing\nChain a second **`cx q[1],q[2];`** to build a 3-qubit GHZ state.', { lessonId: 'ghz', diagram: 'bell_circuit' }),
  art('les-kickback', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 7: Phase Kickback',
    'When a target qubit is in an eigenstate like |−⟩, applying a controlled gate transfers a phase back onto the control qubit.',
    '## Learn by Doing\nWith `q[1]` in `|−⟩`, watch `cx` kick a phase back onto `q[0]`.', { lessonId: 'kickback' }),
  art('les-grover', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 8: Grover Search on 2 Qubits',
    'Find a marked target item in a 4-item search space in a single oracle query.',
    '## Learn by Doing\nUse an **oracle** (`cz`) to mark `|11⟩`, then apply **diffusion** to make it pop up to 100%!', { lessonId: 'grover', diagram: 'grover_amp' }),
  art('les-superdense', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 9: Superdense Coding',
    'Send TWO classical bits by mailing only ONE entangled qubit!',
    '## Learn by Doing\nEncode `11` using `z` and `x` on `q[0]`, then decode the Bell pair.', { lessonId: 'superdense' }),
  art('les-qft', '2. Interactive Quantum Lessons', 'Hands-On Challenges', 'Lesson 10: Quantum Fourier Transform',
    'Turn a single note into a rainbow of spinning rhythm phases!',
    '## Learn by Doing\nBuild a 2-qubit **QFT** on `|01⟩` to produce equal weights with phases `1, i, −1, −i`.', { lessonId: 'qft' }),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 3 — COMPLETE TOUR OF ALL 34 TABS & PAGES + SETTINGS (35 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  p('tab-home', '3. Every Tab & Page Guide', 'Workspace & Core', 'Home Tab (`#/home`)',
    'Your welcome porch with quick shortcuts to jump straight into building!',
    'The **Home** page (`public/app/pages/home.js`) welcomes you with quick actions to create a circuit, open a notebook, start a Flow, or inspect recent runs.',
    '1. Click the **Sansqrit logo** at the top-left anytime to return Home.\n2. Pick a quick card to start your project in one click.',
    'Hidden from the main rail list (`hidden: true` in `NAV`), accessible via logo or `#/home`.', 'Jump to **Home** and open any quick card.', { route: 'home' }),

  p('tab-workspace', '3. Every Tab & Page Guide', 'Workspace & Core', 'Workspace Tab (`#/workspace`)',
    'Your organized backpack where every circuit, notebook, flow, CSV, and BPMN diagram lives!',
    'The **Workspace** (`public/app/pages/workspace.js`) browses your local `workspace/` folder with folders, previews, create/rename/delete actions, and safe file history.',
    '1. Click any `.sqc` / `.qasm` file to open it in **Circuit Composer**.\n2. Click any `.flow` file to open in **Flow Canvas**.\n3. Use **New** to create files or folders inside your workspace.',
    'Enforces workspace containment (`..` blocked) and backs up overwritten files into `.history/`.', 'Save a sample flow and spot it inside **Workspace**!', { route: 'workspace' }),

  p('tab-recents', '3. Every Tab & Page Guide', 'Workspace & Core', 'Recents Tab (`#/recents`)',
    'A bookmark ribbon that remembers the last things you opened!',
    '**Recents** (`public/app/pages/recents.js`) lists recently viewed files and runs so you never lose your place after closing the browser.',
    '1. Click **Recents** in the left rail.\n2. Click any item to jump right back to editing it.',
    'Stored locally in browser storage via `ctx.store`.', 'Open two pages and check that **Recents** tracks them.', { route: 'recents' }),

  p('tab-catalog', '3. Every Tab & Page Guide', 'Workspace & Core', 'Catalog Tab (`#/catalog`)',
    'A museum wall displaying all blocks, gates, datasets, and operations in one searchable place!',
    'The **Catalog** (`public/app/pages/catalog.js`) lets you explore available datasets, quantum components, and engine features before building.',
    '1. Type a word like `bell`, `vqe`, or `sales` in search.\n2. Read the summary and click through to the matching studio.',
    'Aggregates registry metadata served by the local v4 API.', 'Search `matrix` inside **Catalog**.', { route: 'catalog' }),

  p('tab-jobs', '3. Every Tab & Page Guide', 'Workspace & Core', 'Jobs & Runs Tab (`#/jobs`)',
    'Your science lab notebook recording every experiment, its time, and its honesty badge!',
    '**Jobs & Runs** (`public/app/pages/jobs.js`) keeps an **evidence passport** for every run: backend, seed, shots, status, runtime, tags, and outputs.',
    '1. Run a circuit, Flow, or BPMN process.\n2. Open **Jobs & Runs** to inspect the exact parameters and results.\n3. Filter by status (`succeeded`, `failed`, `running`).',
    'Backed by `src/jobs/store.js` and `POST /api/v4/runs`. IBM hardware jobs track job IDs and checkpoints here too.', 'Run a flow and check its passport in **Jobs & Runs**!', { route: 'jobs' }),

  p('tab-compute', '3. Every Tab & Page Guide', 'Workspace & Core', 'Compute Tab (`#/compute`)',
    'The engine room dashboard showing if your Python and Rust helpers are awake and healthy!',
    '**Compute** (`public/app/pages/compute.js`) shows connected backends: local JS simulator, native Rust `sqv-engine`, Python kernel status, and optional IBM Quantum status.',
    '1. Click **Compute**.\n2. Check Python path, NumPy/SciPy availability, and native engine health.',
    'Reads `resolveKernelConfig()` from `src/server/pybridge.js` and engine probes from `src/server/engine.js`.', 'Check your active Python interpreter on **Compute**!', { route: 'compute' }),

  p('tab-composer', '3. Every Tab & Page Guide', 'Quantum Studio', 'Circuit Composer Tab (`#/composer`)',
    'Your musical staff where qubits are horizontal strings and gates are notes you drop onto them!',
    'The **Circuit Composer** (`public/app/pages/composer.js`) is an interactive drag-and-drop quantum circuit builder with live probabilities, state vector, Bloch spheres, Q-sphere, Inspect step-by-step mode, and **two-way OpenQASM editing**!',
    '1. Drag **`H`** onto wire `q[0]`, then **`CX`** onto `q[0] → q[1]`.\n2. Watch probabilities update live without clicking Run.\n3. Click **Inspect** and press `←` / `→` to step column by column!\n4. Switch to the **OpenQASM** tab to edit text and watch the diagram follow.',
    'Runs `src/core/statevector.js` directly in the browser (up to 26 qubits cap; smooth live view on smaller widths). Supports undo/redo, copy/paste, parameters (`theta`), and `Ctrl+Enter` Run dialog.', 'Build a 3-qubit GHZ circuit and step through it with `←` / `→`!', { diagram: 'bell_circuit', route: 'composer' }),

  p('tab-algorithms', '3. Every Tab & Page Guide', 'Quantum Studio', 'Algorithms Tab (`#/algorithms`)',
    'A recipe book of famous quantum tricks ready to cook with one click!',
    '**Algorithms** (`public/app/pages/algorithms.js`) provides 40+ classic and modern circuits: Bell, GHZ, W, CHSH, Deutsch-Jozsa, Bernstein-Vazirani, Simon, Grover, QFT, QPE, Shor-15, Teleportation, Superdense Coding, BB84, QAOA, UCC-H2, Ising/Heisenberg Trotter, HHL, QSP, and more.',
    '1. Browse or search an algorithm.\n2. Tune sliders (qubits, iterations, angles, noise).\n3. Click **Open in Composer** or **Run** to see histograms immediately.',
    'Matches the `Algorithms` block group in Flow Canvas (`src/flow/blocks/quantum.js`).', 'Open **Grover** and compare 1 iteration vs 2 iterations!', { diagram: 'grover_amp', route: 'algorithms' }),

  p('tab-transpiler', '3. Every Tab & Page Guide', 'Quantum Studio', 'Transpiler Tab (`#/transpiler`)',
    'A smart translator that turns any circuit into wiring instructions a real quantum chip understands!',
    '**Transpiler** (`public/app/pages/transpiler.js`) performs layout mapping, SWAP routing over coupling graphs (`line-5`, `grid-9`, `ring-12`, `line-20`, `grid-25`, `grid-54`), native gate translation (`RZ·√X·X·CX/ECR/CZ/iSWAP`), optimization passes (levels 0–3), and equivalence checking.',
    '1. Choose or paste a circuit.\n2. Pick a target chip topology and optimization level `0–3`.\n3. Compare **before vs after** depth, gate count, and two-qubit CX/CZ swaps!',
    'Backed by `src/core/transpiler.js` and Rust `rust/src/compile.rs` (`translate`, `route`, `compile_optimize`, `compile_report`). Fixes barrier crossing bug (`CMP-064`).', 'Compile a 3-qubit GHZ onto `line-5` vs `grid-9` and compare CX count!', { diagram: 'transpiler_map', route: 'transpiler' }),

  p('tab-simulators', '3. Every Tab & Page Guide', 'Quantum Studio', 'Simulators & Noise Tab (`#/simulators`)',
    'A costume closet of different quantum simulators — each built to solve a different shape of circuit fast!',
    '**Simulators & Noise** (`public/app/pages/simulators.js`) lets you test dense state vector, density matrix, stabilizer (Clifford up to 4,096 qubits!), MPS, sparse, and trajectory backends — plus realistic noise channels (depolarizing, amplitude/phase damping, readout error) and mitigation (ZNE, readout fix).',
    '1. Pick a circuit and a noise model (`superconducting-like`, `trapped-ion-like`, `neutral-atom-like`).\n2. Compare ideal vs noisy counts.\n3. Read the **Planner explanation** telling you why a backend was picked or refused!',
    'Calls `routeRun()` in `src/core/matrix_advanced.js` and native Rust ops (`statevector`, `density`, `stabilizer`, `trajectories`, `zne`, `pec`).', 'Compare Bell-pair counts under `ideal` vs `superconducting-like` noise!', { diagram: 'matrix_engine', route: 'simulators' }),

  p('tab-qec', '3. Every Tab & Page Guide', 'Quantum Studio', 'Error Correction Tab (`#/qec`)',
    'Quantum bodyguards! Helper qubits spot bumps and flips without spoiling the secret data.',
    '**Error Correction** (`public/app/pages/qec.js`) lets you explore stabilizer codes (`repetition`, `repetition-phase`, `steane [[7,1,3]]`, `shor [[9,1,3]]`, `five-qubit [[5,1,3]]`, `surface`, `toric`), inspect syndromes, run decoders, and sweep logical error rates!',
    '1. Choose a code (try **Rotated surface code** or **Steane**).\n2. Sweep physical error rates and distances (`3, 5`).\n3. Watch logical errors drop BELOW threshold!',
    'Backed by `src/core/qec.js` and Rust `rust/src/qec.rs` (`qec_code`, `decode`, `threshold_study`, `pauli_frame`, `lattice_surgery`).', 'Run **Repetition Code** at `p = 0.05` vs `p = 0.25` to see the threshold flip!', { diagram: 'qec_surface', route: 'qec' }),

  p('tab-estimator', '3. Every Tab & Page Guide', 'Quantum Studio', 'Resource Estimator Tab (`#/estimator`)',
    'A construction budget calculator telling you how many real physical qubits and how much time a big dream needs!',
    '**Resource Estimator** (`public/app/pages/estimator.js`) estimates physical qubits, code distance, T-state magic factories, and runtime for fault-tolerant execution — with every single assumption visible and editable!',
    '1. Load a circuit or enter logical qubits + T-count.\n2. Toggle between superconducting (`ns`, `10⁻³`/`10⁻⁴`) and trapped-ion (`µs`, `10⁻³`/`10⁻⁴`).\n3. Read the honest **estimate** breakdown.',
    'Implemented in `src/core/resource.js` and Rust `resource_estimate` / `ft_estimate`.', 'Compare superconducting `10⁻³` vs `10⁻⁴` to see how dramatically physical qubits shrink!', { route: 'estimator' }),

  p('tab-matrix', '3. Every Tab & Page Guide', 'Matrix Intelligence', 'Matrix Engine Tab (`#/matrix`)',
    'A super-clever math planner that memorizes the *shape* of matrix puzzles so you never repeat boring work!',
    '**Matrix Engine** (`public/app/pages/matrix.js`) showcases the Matrix Intelligence Core: sparse matrix multiplication, structural plans (`compileProduct`), fingerprints, entry explanation (`explainEntry`), numeric sessions, and SQR1/SQCSR1 storage.',
    '1. Inspect a matrix expression or circuit plan.\n2. Run once (cold) and run again (warm cache hit!).\n3. Check break-even measurements before trusting any cache.',
    'See Part 4 of these Tutorials and `docs/MATRIX_ENGINE.md` for all 16 standalone guarantees.', 'Run the same expression twice and watch `hits` jump and `work` drop to `0`!', { diagram: 'matrix_engine', route: 'matrix', sourceDoc: 'docs/MATRIX_ENGINE.md' }),

  p('tab-matrixlab', '3. Every Tab & Page Guide', 'Matrix Intelligence', 'Matrix Lab Tab (`#/matrixlab`)',
    'A hands-on science desk for comparing matrix formats, compression, fusion, and pruning side by side!',
    '**Matrix Lab** (`public/app/pages/matrixlab.js`) runs visual experiments across dense, sparse, factorized, MPS, and decision-diagram formats with exact error readouts.',
    '1. Pick a matrix workload and format.\n2. Compare memory bytes, speed, and exactness labels.\n3. Check the negative control test to verify error bounds hold!',
    'Maps to native Rust `Matrix engine` & `Matrix storage` operations (`matrix_compress`, `fusion_study`, `pruning_study`, `negative_control`).', 'Test a small sparse circuit vs dense state vector and inspect memory bytes!', { route: 'matrixlab' }),

  p('tab-qinfo', '3. Every Tab & Page Guide', 'Matrix Intelligence', 'Quantum Information Tab (`#/qinfo`)',
    'A microscope for zooming inside quantum states to measure entanglement, similarity, and purity!',
    '**Quantum Information** (`public/app/pages/qinfo.js`) computes partial traces, von Neumann entropy, negativity, concurrence, CHSH inequality, state fidelity, trace distance, Schmidt decomposition, POVMs, and quantum Fisher information (QFI).',
    '1. Pick a state or circuit (try a Bell pair!).\n2. Read concurrence (`1.0` = maximally entangled!) and entropy (`1.0` bit).\n3. Compare two states to inspect fidelity and trace distance.',
    'Powered by `src/core/qinfo.js` and Rust `state_analysis`, `state_comparison`, `schmidt`, `povm`, `qfi`.', 'Check entanglement of `|00⟩` (`0.0`) vs Bell (`1.0`)!', { route: 'qinfo' }),

  p('tab-optimize', '3. Every Tab & Page Guide', 'Applications', 'Optimisation Lab Tab (`#/optimize`)',
    'Puzzle solver headquarters: pack backpacks, route delivery trucks, and schedule machines — comparing quantum vs classical fairly!',
    '**Optimisation Lab** (`public/app/pages/optimize.js`) solves knapsack, vehicle routing (VRP), job-shop scheduling, portfolio selection, linear programs, and QAOA MaxCut — always showing the **exact classical baseline right next to the quantum heuristic**!',
    '1. Choose an optimization template.\n2. Adjust capacity, risk, or stops.\n3. Compare classical objective value vs QAOA expectation honestly.',
    'Backed by `src/core/optimize.js` and Rust `optimize_model`, `qubo_convert`, `vehicle_routing`, `job_shop`, `linear_program`, `decompose_problem`.', 'Try switching `capacity` on Vehicle Routing and watch the truck routes redraw!', { route: 'optimize' }),

  p('tab-qml', '3. Every Tab & Page Guide', 'Applications', 'Machine Learning Tab (`#/qml`)',
    'Teaching mini quantum brains to sort patterns and comparing them honestly against normal machine learning!',
    '**Machine Learning** (`public/app/pages/qml.js`) provides ZZ/Z quantum feature maps, variational quantum classifiers (VQC), quantum kernels, born machines, barren-plateau diagnostics, and fairness audits.',
    '1. Pick a dataset and feature map (`zz` vs `z`).\n2. Compare quantum kernel accuracy beside classical logistic regression.\n3. Inspect entanglement and gradient variance.',
    'Backed by `src/core/qml.js`, `src/ml/registry.js`, and Rust `vqc`, `quantum_kernel`, `barren_plateau`, `ml_benchmark`.', 'Compare `zz` (entangled) vs `z` (unentangled) feature maps on the same dataset!', { route: 'qml' }),

  p('tab-domains', '3. Every Tab & Page Guide', 'Applications', 'Domain Libraries Tab (`#/domains`)',
    'Themed toolboxes built for finance, logistics, energy, chemistry, and manufacturing teams!',
    '**Domain Libraries** (`public/app/pages/domains.js`) houses industry benchmarks, KPI templates, pilot briefs, risk/control benchmarks, and domain-specific problem starters.',
    '1. Pick an industry group.\n2. Open a domain benchmark to inspect classical vs quantum metrics.',
    'Uses `src/core/domains.js` and Rust `Industry` ops (`business_template`, `business_kpi`, `risk_benchmark`, `pilot_brief`).', 'Inspect `derivative_pricing` inside **Domain Libraries**!', { route: 'domains' }),

  p('tab-lab', '3. Every Tab & Page Guide', 'Applications', 'Quantum Lab Tab (`#/lab`)',
    'A free-play workbench for running creative multi-step experiments across simulators and visual plots!',
    '**Quantum Lab** (`public/app/pages/lab.js`) brings interactive exploration together with quick presets, sweeps, and result comparisons.',
    '1. Pick an experiment template.\n2. Tweak shots, angles, or noise.\n3. Compare multiple runs side by side.',
    'Connects directly to `src/core/` and `/api/v4/engine/*`.', 'Run a parameter sweep and watch the curve smoothly bend!', { route: 'lab' }),

  p('tab-chemistry', '3. Every Tab & Page Guide', 'Applications', 'Chemistry Tab (`#/chemistry`)',
    'A digital potion lab where you stretch tiny molecules like H₂ and LiH to find their comfiest lowest energy!',
    '**Chemistry** (`public/app/pages/chemistry.js`) calculates molecular electronic structure (H₂, HeH⁺, H₄, LiH, BeH₂, H₂O, NH₃), UCCSD VQE ground states, Hartree-Fock references, exact FCI curves, and bond-dissociation scans.',
    '1. Pick **`H2`**.\n2. Run a bond-length scan from `0.6×` to `1.8×`.\n3. Spot the lowest-energy valley near `0.74 Å` where nature loves the bond!',
    'Powered by `src/core/chemistry.js` and Rust `molecule`, `molecular_vqe`, `potential_curve`, `reaction_energy`.', 'Notice how Hartree-Fock climbs too high when H₂ stretches far apart, while UCCSD matches exact FCI!', { diagram: 'vqe_curve', route: 'chemistry' }),

  p('tab-dynamics', '3. Every Tab & Page Guide', 'Applications', 'Dynamics & Pulse Tab (`#/dynamics`)',
    'Watch qubits wobble and dance over time like tiny spinning tops pushed by microwaves!',
    '**Dynamics & Pulse** (`public/app/pages/dynamics.js`) simulates open quantum systems, Lindblad/memory noise, Rabi/Ramsey oscillations, optimal control pulses, and noise injection.',
    '1. Pick a time-evolution or pulse experiment.\n2. Adjust evolution time, damping, or drive strength.\n3. Watch oscillations decay as noise increases.',
    'Uses `src/core/dynamics.js`, `src/core/openpulse.js`, and Rust `open_system`, `memory_noise`, `optimal_control`, `error_injection`.', 'Try increasing amplitude damping and watch the wave settle down faster!', { route: 'dynamics' }),

  p('tab-learn', '3. Every Tab & Page Guide', 'Applications', 'Tutorials Tab (`#/learn` — You Are Here!)',
    'Your giant illustrated handbook + 10 interactive quantum puzzle challenges!',
    '**Tutorials** (`public/app/pages/learn.js`) combines:\n- **260+ detailed nested articles** covering every tab, block group, Matrix Engine, handover doc, BPMN, Rust packages, and 500 quantum use cases!\n- **10 interactive QASM lessons** checked live on the real simulator!\n- **14 custom offline SVG diagrams**, instant search, nested headers, and reading checkmarks.',
    '1. Use the **left tree** to browse Parts 1–9.\n2. Use the **search bar** to find any topic, tab, or block instantly.\n3. Click **✓ Mark Read** or pass an interactive circuit lesson to earn checkmarks!',
    'Data lives in `public/app/docs/diagrams.js`, `public/app/docs/articles.js`, `public/app/docs/block_guides.js`, and `public/app/lessons.js`.', 'Type `matrix` or `pool` into the Tutorials search box right now!', { route: 'learn' }),

  p('tab-engine', '3. Every Tab & Page Guide', 'Applications', 'Native Engine Tab (`#/engine`)',
    'A control room displaying all 276 turbo-charged Rust engine tools with ready-to-run examples!',
    '**Native Engine** (`public/app/pages/engine.js`) lists every single operation compiled into `rust/bin/sqv-engine.exe` across Simulation, Noise, Verification, Compiler, Synthesis, Matrix Engine, Matrix Storage, Optimisation, Chemistry, Error Correction, QML, Networks, Symbolic, and Governance!',
    '1. Filter or click any operation (e.g., `optimize_model`, `vehicle_routing`, `molecular_vqe`, `qec_code`).\n2. Edit its JSON example input.\n3. Click **Run** and inspect the live JSON result straight from Rust!',
    'Talks to `POST /api/v4/engine/<operation>` backed by `src/server/engine.js`.', 'Run `statevector` and `expectation` directly from the Native Engine page!', { route: 'engine' }),

  p('tab-experiments', '3. Every Tab & Page Guide', 'Hybrid & Decisions', 'Experiments Tab (`#/experiments`)',
    'A trophy case for running VQE, QAOA, and noise-mitigation experiments with live convergence charts!',
    '**Experiments** (`public/app/pages/experiments.js`) runs repeatable hybrid quantum-classical experiments with exact classical baselines and downloadable results.',
    '1. Choose VQE, QAOA, or mitigation.\n2. Set restarts, optimizer, and seed.\n3. Watch convergence plots update and verify against exact ground truth.',
    'Results persist into `Jobs & Runs` with deterministic seeds.', 'Compare `l-bfgs` vs `spsa` convergence speed!', { route: 'experiments' }),

  p('tab-functions', '3. Every Tab & Page Guide', 'Hybrid & Decisions', 'Decision Functions Tab (`#/functions`)',
    'Pre-made smart math spells for routing, scheduling, and portfolios with proof receipts!',
    '**Decision Functions** (`public/app/pages/functions.js`) exposes the Sansqrit SDK function registry (routing, scheduling, portfolios, KPIs) executed through the Python kernel with an evidence passport.',
    '1. Pick a decision function.\n2. Inspect its checked schema and inputs.\n3. Run it and review the verified output.',
    'Backed by Rust `function_catalog` + Python bridge (`src/server/pybridge.js`).', 'Inspect schemas before calling any function from Python or BPMN!', { route: 'functions' }),

  p('tab-platform', '3. Every Tab & Page Guide', 'Hybrid & Decisions', 'Platform Tab (`#/platform`)',
    'The castle control desk managing workflows, locks, plugins, and classroom tools!',
    '**Platform** (`public/app/pages/platform.js`) covers operational tools: lockfiles, function catalogs, persistent workflow checkpoints (`DATA-052`), tenant administration, telemetry, and plugin manifests.',
    '1. Review platform governance and lock status.\n2. Inspect evaluation gates and approval records.',
    'Powered by `rust/src/platform.rs`, `src/plugins/host.js`, and `src/ops/recovery.js`.', 'Learn about persistent workflow resume in Part 5 (`TEN_PHASE_SUMMARY`).', { route: 'platform' }),

  p('tab-notebook', '3. Every Tab & Page Guide', 'Data Engineering', 'Notebooks Tab (`#/notebook`)',
    'An interactive lab notebook where each cell runs Python, OpenQASM, Sansqrit `.sq`, or Markdown.',
    '**Notebooks** (`public/app/pages/notebook.js`) lets you mix stories and live code cell by cell. Start a cell with **`%python`**, **`%qasm`**, **`%dsl`**, or **`%md`** to switch languages!',
    '1. Open **Notebooks** and create a new notebook.\n2. Type `%qasm` + a Bell circuit, press `Shift+Enter`.\n3. Add a `%python` cell right below to analyze results.\n4. Save with `Ctrl+S`!',
    'Python cells run in the interpreter configured in Settings (they are **not** sandboxed — only run code you trust!). `.sq` DSL cells *are* sandboxed.', 'Mix a `%md` title, `%qasm` Bell circuit, and `%python` print cell!', { route: 'notebook' }),

  p('tab-connectors', '3. Every Tab & Page Guide', 'Data Engineering', 'Connectors Tab (`#/connectors`)',
    'Adapters that plug CSV spreadsheets, Excel files, Parquet, JSON, SQLite, and web APIs right into your lab!',
    '**Connectors** (`public/app/pages/connectors.js`) manages data imports and exports across CSV, TSV, XLSX, JSON, NDJSON, XML, Parquet, SQLite, and HTTP endpoints.',
    '1. Choose a connector source.\n2. Test reading sample rows and inspecting detected column types.\n3. Feed those same files into Flow Canvas `Sources` blocks!',
    'Implemented in `src/data/connectors.js`, `src/data/sqlite.js`, `src/data/writeback.js`, and `src/core/dataio.js`.', 'Try loading `sales.csv` or `customers.csv` from `public/sample-data/`!', { route: 'connectors' }),

  p('tab-flow', '3. Every Tab & Page Guide', 'Data Engineering', 'Flow Canvas Tab (`#/flow`)',
    'A visual pipeline workbench where you connect 465+ data, ML, quantum, native Rust, and BPMN blocks.',
    '**Flow Canvas** (`public/app/pages/flow.js`) is the flagship visual studio combining:\n- **16 Core Groups** (Sources, Rows, Columns, Combine, Summarise, Quality, Learn, Plan, Circuits, Algorithms, Run, Quantum studies, Charts, Outputs, Flow, **BPMN**)\n- **276 Native Rust `Engine:` Blocks**\n- **Examples (514)**: 14 Flagship Guides + **500 pure-quantum 22–25 block use cases across 20 domain groups**!\n- Live **Preview**, **Run**, **Stop**, **Tidy Up**, **SVG/JSON export**, and **Rust compilation**.',
    '1. Click **Examples** in the top-right bar.\n2. Filter any of the 21 groups or search `VQE`, `QEC`, `Shor`, `routing`.\n3. Click **Open in Canvas**, then hit **Run**!\n4. Click **Compile & Rust** on any example to download standalone `.rs` + `Cargo.toml`!',
    'Runs in an isolated Node worker thread (`src/flow/worker.js`) so clicking **Stop** cleanly terminates stuck runs without freezing the server.', 'Open `Q001` from **Examples** and inspect all 23 connected blocks!', { diagram: 'flow_pipeline', route: 'flow' }),

  p('tab-process', '3. Every Tab & Page Guide', 'Data Engineering', 'Business Processes Tab (`#/process`)',
    'A map of how real teams get jobs done — with Swimlanes inside Pools, decision diamonds, quantum steps, and Rust codegen!',
    '**Business Processes** (`public/app/pages/process.js`) is a bpmn.io-inspired BPMN 2.0 designer & runner:\n- **Pools & Embedded Lanes**: Clicking **Lane** automatically embeds it inside a **Pool** (or auto-creates one!). Dragging a Pool moves its child lanes and contained steps together.\n- **Executable Tasks**: Script (Python / Expression), Business Rule tables, Service (`sqv-engine` / HTTP), Quantum simulator, IBM hardware/emulator (with `QUANTUM_FALLBACK` boundary error!), User tasks, Gateways (`exclusive`, `parallel`, `inclusive`).\n- **Export**: Standard **BPMN 2.0 XML** (`<bpmn:laneSet>`) + **Flowable-style Rust** (`main.rs` + `Cargo.toml`)!',
    '1. Click **Examples** to load any of the 4 real-time workflows (`Portfolio`, `Vehicle Routing`, `Drug Screening`, `QPU Dispatch`).\n2. Or click **Lane** directly to see auto-embedding inside a Pool.\n3. Click **Run** or **Walk** to watch tokens travel live.\n4. Click **Export → Rust (Flowable-style)** to inspect and download runnable Rust!',
    'Powered by `src/bpmn/model.js`, `engine.js`, `handlers.js`, `xml.js`, and `rust_codegen.js`. Passes 27/27 automated checks including `rustc` compilation.', 'Load **Portfolio Optimization & Risk Rebalance** and press **Run**!', { diagram: 'bpmn_pool_lane', route: 'process' }),

  p('tab-packages', '3. Every Tab & Page Guide', 'Data Engineering', 'Packages Tab (`#/packages`)',
    'A catalog of optional Rust crates and ready-to-run workflow code templates.',
    '**Packages** (`public/app/pages/packages.js`) explains `sqv-engine`’s **zero-crate offline core policy**, catalogs 12 optional external Rust crates (`tokio`, `serde`, `quick-xml`, `uuid`, `tracing`, `rayon`, `num-complex`, `faer`/`nalgebra`, `sprs`, `good_lp`, `axum`/`reqwest`, `rusqlite`/`parquet`), builds live `Cargo.toml` & `use` headers, AND showcases **4 Real-Time BPMN & `sqv-engine` Code Samples** with 1-click **Load Full BPMN in Studio**!',
    '1. Search or filter crates by category.\n2. Check/uncheck crates to regenerate `Cargo.toml` and `use` lines live.\n3. Scroll down to copy Python / Rust snippets or click **Load Full BPMN in Studio**!',
    'Keeps `rust/Cargo.toml` dependency-free while giving microservice teams exact crate recommendations.', 'Uncheck `tokio`, check `rayon`, and watch `Cargo.toml` update live!', { route: 'packages' }),

  p('tab-terminal', '3. Every Tab & Page Guide', 'Data Engineering', 'Terminal Tab (`#/terminal`)',
    'A walkie-talkie to chat directly with Python and Sansqrit `.sq` line by line!',
    '**Terminal** (`public/app/pages/terminal.js`) runs Python and Sansqrit `.sq` lines in its **own dedicated Python session** (`/api/v4/py/…?session=terminal`), so clicking Stop there never interrupts your open Notebooks!',
    '1. Open **Terminal**.\n2. Type a line like `print(2 + 2)` or a `.sq` circuit snippet.\n3. Click **Stop** anytime if a script runs too long.',
    'Executes real code with your own OS permissions; protected by session token and same-origin check.', 'Check `import sys; print(sys.version)` in **Terminal**!', { route: 'terminal' }),

  p('tab-settings', '3. Every Tab & Page Guide', 'System Pages', 'Settings Tab (`#/settings`) — Every Option Explained',
    'The control panel where you pick your theme, Python interpreter, optional IBM caps, and safety switches!',
    '**Settings** (`public/app/pages/settings.js`) configures everything safely:\n### General & Appearance\nLight/Dark theme, UI density, and local workspace preferences.\n### Python Kernel & SDK Path\nChoose which Python binary runs Notebooks, Terminal, Flow Python blocks, and BPMN scripts, plus optional `SANSQRIT_SDK_SRC`.\n### IBM Quantum (Opt-in)\nAPI key, service CRN, region, default backend, plan (`Open`/`Paid`), and hard **caps** on qubits, depth, and shots (requests can tighten caps, NEVER loosen them!).\n### AI Assistant (Opt-in)\nYour own API key — stays unused unless you add one.',
    '1. Click **Settings** (gear icon).\n2. Verify your Python path and click **Save** (changes take effect immediately in Flow/BPMN Python steps without restarting!).\n3. Leave IBM and AI blank if staying 100% offline.',
    'Saved locally to `data/settings.v4.json`. Secrets are never logged or committed to Git.', 'Verify your active Python path in **Settings → Python**!', { diagram: 'settings_map', route: 'settings' }),

  p('tab-help', '3. Every Tab & Page Guide', 'System Pages', 'Help Tab (`#/help`)',
    'A quick pocket cheat-sheet for shortcuts, qubit conventions, and honest limits!',
    '**Help** (`public/app/pages/help.js`) summarizes where each studio lives, every keyboard shortcut, qubit conventions (little-endian, bit 0 right), and honest simulator limits.',
    '1. Open **Help** anytime you forget a shortcut.\n2. Click any Area link to jump straight to that studio.',
    'Displays the live app version from `ctx.session.version`.', 'Check the **Conventions** box to double-check bit ordering!', { route: 'help' }),

  p('tab-agent', '3. Every Tab & Page Guide', 'System Pages', 'AI Assistant Side Panel',
    'An optional robot buddy that only wakes up if YOU give it your own key!',
    'The **AI Assistant panel** (`public/app/agent_panel.js`, `src/agent/`) can help draft flows and answer questions using your own model provider key configured in Settings. Without a key, it stays completely quiet and offline.',
    '1. Click the Assistant button in the top bar (optional).\n2. Never paste private passwords into prompts.',
    'Runs through `src/server/agent_api.js` and `src/agent/try_worker.js` using safe tool schemas.', 'Notice the entire app works 100% without any AI key!', { sourceDoc: 'docs/AI_AGENT_PLAN.md' }),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 4 — MATRIX ENGINE DEEP DIVE (14 articles from docs/MATRIX_ENGINE.md)
  // ═══════════════════════════════════════════════════════════════════════════
  ...[
    ['mx-intro', 'What Is the Matrix Engine?', 'Imagine multiplying giant checkerboards of numbers — the Matrix Engine skips all the zeros so your computer finishes way faster!', 'Everything in `src/core/matrix_engine.js` and `src/core/matrix_advanced.js` is zero-dependency ES-module JavaScript that runs in both Node and the browser. Conventions: little-endian qubits, controls first, interleaved `Float64Array` amplitudes.', 'Open **Matrix Engine** (`#/matrix`) to try interactive plans.'],
    ['mx-router', 'routeRun(): Smart Backend Picker', 'A smart train conductor who checks the size of your circuit and puts it on the fastest exact track!', '`routeRun(circuit, { shots, seed, allowApproximate })` inspects width, Clifford gates, sparsity, and entanglement. It returns `{ backend, reason, approximate, attempts, result, elapsedMs }` and refuses honestly if nothing fits.', 'Test `routeRun` with a 40-qubit GHZ circuit (Stabilizer) vs a 40-qubit T circuit (refused!).'],
    ['mx-sparse', 'SparseMatrix & multiply()', 'Instead of storing a million zeros, record only the coordinates that hold nonzero values.', '`new MatrixEngine().multiply(a, b)` multiplies two sparse matrices without expanding empty zeros. Call `.toDense()` when you want interleaved real/imaginary entries.', 'Run `node tests/matrix_engine_standalone.js` to verify check #3.'],
    ['mx-plan', 'compileProduct() & Structural Plans', 'Write down the recipe once ("multiply box A with box B"), then swap in fresh numbers over and over without re-reading the cookbook!', '`compileProduct(a, b)` compiles matrix product structure into a reusable plan with `.evaluate(a, b)`, `.formulas()`, `.terms()`, and `.fingerprint()`. Different numbers with the same shape share the exact same fingerprint!', 'Check that swapping values keeps `.fingerprint()` identical!'],
    ['mx-explain', 'explainEntry(): Showing Its Math Work!', 'Just like your math teacher asking you to show your steps, `explainEntry` prints the exact formula for any cell!', '`explainEntry(p, i, j, values)` prints an entry written out as `A[0,0]*B[0,1] + …` so learners can inspect every single multiplication contributing to an answer.', 'Use `plan(expr)` then `explainEntry` in Node or Matrix Lab.'],
    ['mx-session', 'numericSession(): Remembering Finished Work', 'If someone asks "what is 37 × 49?" twice, don’t multiply it twice — read your sticky note!', '`engine.numericSession(opts).evaluate(expr, bindings)` returns `{ handle, value, work, hits, misses, ms }`. On a repeated call, `work: 0` proves the cache reused the answer honestly!', 'Watch `hits` climb from `0` to `1` on the second call.'],
    ['mx-local-gate', 'compileLocalGate() & SparseState', 'To update one section of a large wall, touch only the cells wired to that qubit instead of repainting the entire surface.', '`compileLocalGate(width, wires, matrix)` + `applyGate(state, plan, matrix)` returns a new `SparseState` whose `.entries()` yields `[index, [re, im]]` using `BigInt` indices — supporting huge widths when support stays small!', 'Verify against dense gates in `tests/matrix_engine_standalone.js` check #9.'],
    ['mx-sqr1', 'SQR1 Row Storage Format', 'Zip up one row of numbers into a tight tiny parcel with a label so it fits neatly on disk!', '`encodeSQR1` and `decodeSQR1` convert a single sparse row to compact bytes and back bit-for-bit without losing precision.', 'Check SQR1 round-trip in `tests/matrix_engine_standalone.js` check #11.'],
    ['mx-sqcsr1', 'SQCSR1 Content-Addressed Matrix Bundles', 'Put a whole sparse matrix in a tamper-proof box whose name is calculated from its own fingerprint!', '`encodeSQCSR1` and `decodeSQCSR1` pack an entire sparse matrix into a content-addressed bundle (`smx1:`) that refuses wrong versions or tampered bytes (`MS-005`, `MS-031`).', 'Test `src/store/smx.js` integrity via `tests/smx.js`.'],
    ['mx-breakeven', 'Cache Admission & Break-Even Measurement', 'A shortcut only counts as a shortcut if you actually time it with a stopwatch!', 'As `docs/ARCHITECTURE.md` promises: `matrix_plan` reports a **measured break-even point**, or `null` when caching does not pay off. A cache that cannot prove savings is not admitted.', 'Run `cache_benefit` in **Native Engine** (`#/engine`).'],
    ['mx-approx', 'Exact vs Approximate Backends (MPS & Pruning)', 'Counting every marble in a jar is exact; estimating by handfuls is approximate — and you must tell everyone how close your guess is!', 'MPS (bond dimension) and pruning are **strictly opt-in** (`allowApproximate: true`). Every approximate run reports its `truncationError` or bound.', 'Run `exact_or_approximate` in **Native Engine** (`#/engine`).'],
    ['mx-negctrl', 'Negative Controls: Testing Where Shortcuts Break', 'A great scientist tries to break their own toy so they know exactly where its limits live!', '`negative_control` tests random circuits against exact state vectors to verify that an approximate method’s reported error actually covers its real error!', 'Run `negative_control` in **Native Engine** (`#/engine`).'],
    ['mx-errors', 'Matrix Engine Error Classes (Never Guess!)', 'When a puzzle doesn’t fit, raise a clear polite sign saying WHY instead of making up a guess!', 'Refusals raise `ValidationError`, `PatternMismatchError`, or `ResourceLimitExceeded` (all extending `MatrixEngineError`). Going past a cap stops cleanly rather than freezing your computer.', 'See `tests/matrix_engine_standalone.js` checks #6 and #10.'],
    ['mx-16checks', 'The 16 Standalone Promise Checks', 'Sixteen tiny robot inspectors checking every single promise the Matrix Engine makes — no server, no Python, no internet!', 'Run `node tests/matrix_engine_standalone.js` anytime to verify all 16 promises: routing, refusal, sparse multiply, compiled product, fingerprints, shape checks, explainEntry, cache hits, local gates, caps, SQR1, SQCSR1, numericSession, `runCircuitPlain`, `runCircuit`, and benchmarks.', 'Run it in your terminal — it finishes in seconds!'],
  ].map(([id, title, analogy, deep, tryIt]) => p(id, '4. Matrix Engine Deep Dive', 'Matrix Intelligence Core', title, analogy, deep,
    '1. Open **Matrix Engine** (`#/matrix`) or **Matrix Lab** (`#/matrixlab`).\n2. Try the matching operation inside **Native Engine** (`#/engine`).\n3. Verify against `node tests/matrix_engine_standalone.js`.',
    `Grounded directly in \`docs/MATRIX_ENGINE.md\` and \`src/core/matrix_engine.js\`.`, tryIt, { diagram: 'matrix_engine', route: 'matrix', sourceDoc: 'docs/MATRIX_ENGINE.md' })),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 5 — HANDOVER DOCS, CONTRACTS, SDKs & DEVELOPER GUIDES (20 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  ...[
    ['hd-ten-phase', '10-Phase Handover Summary', 'Like a chapter-by-chapter diary of every bug squashed and test passed!', 'Completed across 10 phases on `feat/fix-four-audit-gaps`: fixed `phase_fold` crossing barriers (`CMP-064`), added persistent `workflow` checkpoint resume (`DATA-052`), added `op_defer` metrics (`AR-211`), preserved `decompose_problem` feasibility before/after (`REV-019`), validated `schema_version`, rejected non-Hermitian coefficients, added VQE resume, and fixed editor `findDefinition` columns. Result: **417/417 Rust tests passed!**', 'docs/handoff/TEN_PHASE_SUMMARY.md', 'ten_phases'],
    ['hd-next-steps', 'Handover Next Steps & Owner Actions', 'The checklist showing what is already built and what waits for your own keys or approval!', 'Tracks setup, `DATA-052`, `AR-211`, `REV-019`, `CMP-094`, P0/P1/P2/P3 audits, browser check list (`UI_CHECKS.md`), plus owner-only items (first real IBM run, first real AI Assistant run, `sansqrit-v1.zip` hygiene).', 'docs/handoff/NEXT_STEPS.md', 'ten_phases'],
    ['hd-p0', 'P0 Audit Reference', 'The top-priority safety checklist — every critical rule inspected one by one!', '`docs/handoff/P0_AUDIT.md` records row-by-row acceptance audits for core IR, schemas, compiler invariants, and simulator honesty.', 'docs/handoff/P0_AUDIT.md', null],
    ['hd-p1', 'P1 Audit Reference (164 Rows)', 'The second wave of 164 careful quality inspections across compilers, noise, and optimization!', '`docs/handoff/P1_AUDIT.md` audits 164 requirement rows against real tests and acceptance criteria.', 'docs/handoff/P1_AUDIT.md', null],
    ['hd-p2p3', 'P2 & P3 Audit Reference (748 Rows)', 'A giant organized table ranking 748 remaining rows by shared-check risk!', '`docs/handoff/P2_P3_AUDIT.md` prioritizes groups where many rows share one check (such as `qml_study`).', 'docs/handoff/P2_P3_AUDIT.md', null],
    ['hd-git', 'Git Rules & Hook Safety', 'Playbook rules so commits stay clean, readable, and safe — never rewriting someone else’s work!', 'Use `.githooks`, rebase on pull, keep `core.autocrlf=false`, never force-push or push without owner consent, and refresh `docs/SUPPLY_CHAIN.*` on changes.', 'docs/handoff/GIT_RULES.md', null],
    ['hd-ui-checks', 'Manual UI Checklists (All 33+ Pages)', 'A scavenger hunt to click through every page and confirm zero console errors!', '`docs/handoff/UI_CHECKS.md` provides verification steps for every single page in `public/app/pages/`.', 'docs/handoff/UI_CHECKS.md', null],
    ['hd-core-contract', 'Core Module Contract (`src/core/`)', 'The strict clubhouse rules that let the same quantum math run in BOTH the browser and Node!', 'Rules from `docs/CORE_CONTRACT.md`: pure ES modules, zero dependencies, no Node built-ins or DOM, Qiskit little-endian order, interleaved `Float64Array`, deterministic `rng(seed)`, honest error subclasses, and standard `Result` shape.', 'docs/CORE_CONTRACT.md', 'arch_overview'],
    ['hd-compiler-sdk', 'Compiler SDK (v4.0.0)', 'Three doorways into the exact same Rust compiler: CLI, HTTP REST, and Python!', 'Stable Circuit JSON `{qubits, clbits, phase, ops, gates}`, OpenQASM 2/3 & `.sq` imports without `eval`, basis lowering (`ibm`, `zyz`, `u`, `rigetti`, `ion`, `neutral_atom`), routing (`line`, etc.), and parameter binding.', 'docs/COMPILER_SDK.md', 'transpiler_map'],
    ['hd-ibm-step', 'IBM Quantum Step & 6-Stage Safety Gate', 'Six safety helmets your circuit puts on before knocking on a real IBM Quantum machine!', 'Pre-flight caps → RAM-only IAM token → idempotent checkpointed submit → exponential-backoff poll → result cleaning → quality gate (`should_fallback` / BPMN `QUANTUM_FALLBACK`). Includes an offline **emulator twin**!', 'docs/IBM_QUANTUM_STEP.md', 'ibm_pipeline'],
    ['hd-python', 'Python Client (`python/`)', 'A tiny standard-library Python helper that dials the fast Rust engine for you!', 'Includes `sqv_engine.py` (`run()`), `sqv_functions.py` (typed generated wrappers), `sqv_circuit.py` (`Circuit`, `Parameter`, `adapt`, `quantity`, `Explorer`). Angles are parsed by the engine — never `eval`ed as Python!', 'docs/PYTHON.md', null],
    ['hd-ui-contract', 'UI Contract (`public/app/`)', 'How every page plugs cleanly into the Sansqrit Visual shell without stepping on neighbors!', 'Defines `mount(el, ctx, params) → cleanup`, `ctx.api`, `ctx.core`, `ctx.store`, `ctx.nav`, `ctx.flow`, theme tokens, and accessible helpers from `public/app/ui.js`.', 'docs/UI_CONTRACT.md', null],
    ['hd-compat', 'Compatibility & Parity Reports', 'Comparing JavaScript, Rust, and Python answers side by side to prove they match!', 'Tracked in `docs/COMPATIBILITY.md`, `docs/PARITY_REPORT.json`, and `docs/PERF.json`. Note: JS↔Python parity requires `scipy` installed in `SANSQRIT_PYTHON`.', 'docs/COMPATIBILITY.md', null],
    ['hd-cli', 'Command Line Tool (`bin/sqv.js`)', 'Control the engine, flows, processes, bundles, and MCP right from PowerShell or bash!', 'Commands: `node bin/sqv.js engine list`, `node bin/sqv.js engine translate --args req.json --out out.json`, `node bin/sqv.js tools`, `node bin/sqv.js run_circuit`, `node bin/sqv.js mcp`. Exit `0` = OK, `1` = op error, `2` = bad args.', 'docs/COMPILER_SDK.md', null],
    ['hd-mcp', 'MCP Server (`src/server/mcp.js`)', 'A universal translator plug letting AI coding tools call pure Sansqrit computations over stdio!', 'Run `node bin/sqv.js mcp`. Exposes pure computation tools with schema validation; none reads/writes files or touches the network.', 'docs/MATRIX_ENGINE.md', null],
    ['hd-rest', 'Local REST API (`/api/v4/*`)', 'How web pages and scripts knock cleanly on the local server’s door!', 'Key endpoints: `POST /api/v4/engine/<op>`, `GET /api/v4/flow/catalog`, `GET /api/v4/flow/examples` (514 merged!), `POST /api/v4/flow/example/:file/compile`, `POST /api/v4/process/run`, `POST /api/v4/process/xml`, `POST /api/v4/process/rust`. Requires `X-Sansqrit-Token`.', 'docs/ENGINE_API.md', null],
    ['hd-dsl', 'Sansqrit `.sq` DSL Language', 'A clean, sandboxed mini-language for writing quantum circuits without unsafe JavaScript `eval`.', 'Interpreted and sandboxed in `src/dsl/interpreter.js` (zero `eval`, no constructor escape). Over 820 documented programs compile cleanly (`docs/SQ_PROGRAMS_REPORT.json`).', 'docs/ARCHITECTURE.md', null],
    ['hd-supply-chain', 'Supply Chain & Integrity (`SUPPLY_CHAIN.json`)', 'A tamper-evident receipt listing every file and its SHA-256 fingerprint!', 'Run `node scripts/supply_chain.mjs` to regenerate `docs/SUPPLY_CHAIN.json` and `docs/SUPPLY_CHAIN.md`. Combined with zero npm deps and zero Rust crates, every byte is auditable.', 'docs/SUPPLY_CHAIN.md', 'settings_map'],
    ['hd-ci', 'Offline CI & Validation Scripts', 'An automatic robot referee that runs tests every time code changes — completely offline!', '`.github/workflows/ci.yml` validates syntax, Node suites, and Rust tests offline. Run `node scripts/validate.mjs` or `npm test` locally anytime.', 'docs/handoff/TEN_PHASE_SUMMARY.md', 'ten_phases'],
    ['hd-troubleshoot', 'Troubleshooting & Common Fixes', 'A friendly first-aid kit when a port is busy, a circuit is too wide, or Python is missing!', '### Port Already in Use\nSet `$env:PORT="3457"` or stop the older Node process.\n### Missing `sqv-engine`\nBuild with `cargo build --release` in `rust/` and set `SQV_ENGINE`.\n### Python Not Found\nPick your Python binary in **Settings → Python** (`C:\\Python314\\python.exe` etc.).\n### Browser Shows Old JS\nHard refresh (`Ctrl+Shift+R`) after editing frontend files.', 'docs/handoff/NEXT_STEPS.md', 'settings_map'],
  ].map(([id, title, analogy, deep, sourceDoc, diagram]) => p(id, '5. Handover, Contracts & SDKs', 'Official Handover & Dev Docs', title, analogy, deep,
    `1. Open \`${sourceDoc}\` in the repository to inspect the full verbatim file.\n2. Cross-check the live code cited above.`,
    `Synthesized faithfully from \`${sourceDoc}\` inside the Sansqrit Visual repository.`, `Search \`${sourceDoc.split('/').pop()}\` in your editor to explore raw data!`, { sourceDoc, diagram })),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 6 — BUSINESS PROCESSES (BPMN 2.0), POOLS/LANES & RUST PACKAGES (12)
  // ═══════════════════════════════════════════════════════════════════════════
  ...[
    ['bp-intro', 'What Is a BPMN 2.0 Process?', 'Like a board game map showing who does what step, which fork to take, and where the finish flag sits!', 'BPMN 2.0 lets teams draw executable business workflows (`#/process`) combining rules, Python scripts, `sqv-engine` ops, user approvals, quantum simulator steps, and IBM hardware jobs with fallback!', 'process'],
    ['bp-pools', 'Pools & Embedded Swimlanes (bpmn.io Style)', 'A Pool is a swimming pool for one team; Lanes are lane ropes INSIDE that pool — they move together!', 'Clicking or dropping **Lane** automatically embeds it inside the selected/existing **Pool** (or auto-creates a Pool first!). Dragging a Pool moves its child lanes and contained nodes together; resizing a Pool widens its lanes; deleting a Pool deletes its child lanes.', 'process'],
    ['bp-events', 'Events: Start, End, Message, Timer & Error', 'Green circles start the race, red thick circles finish it, and border circles catch surprises!', 'Supports `startEvent`, `messageStartEvent`, `endEvent`, `terminateEndEvent`, `errorEndEvent`, `boundaryTimerEvent`, `boundaryErrorEvent` (`QUANTUM_FALLBACK`), and link events.', 'process'],
    ['bp-gateways', 'Gateways: Exclusive, Parallel & Inclusive', 'Diamonds are traffic cops: send 1 car left/right (Exclusive), clone cars down ALL lanes (Parallel), or send down EVERY matching lane (Inclusive)!', 'Conditions are read by a **safe parser** (`src/bpmn/condition.js`), NEVER `eval`! Supports visual filter builders and `"otherwise"` fallback branches.', 'process'],
    ['bp-tasks', 'Tasks: Script, Rules, Service, User & Quantum', 'Rectangular cards are the workers doing real chores along the path!', '`scriptTask` (Python or Expression), `businessRuleTask` (DMN-style rule table), `serviceTask` (HTTP or native `sqv-engine` op), `userTask` (waits for human answer), `quantumTask` (local simulator), `ibmTask` (IBM hardware or emulator).', 'process'],
    ['bp-xml', 'BPMN 2.0 XML Export & Import (`<bpmn:laneSet>`)', 'Save your diagram in a universal language that bpmn.io and Camunda Modeler both understand!', '`src/bpmn/xml.js` emits `<bpmn:laneSet>`, `<bpmn:lane>`, and `<bpmn:flowNodeRef>` inside `<bpmn:process>`, skips pools/lanes as standalone flow nodes, and rejects XML entity-expansion attacks!', 'process'],
    ['bp-rust', 'Flowable-Style Rust Codegen & sqv-engine Stitch', 'Turn your picture into a real compiled Rust program that zips through every step and calls `sqv-engine`!', '`src/bpmn/rust_codegen.js` + `POST /api/v4/process/rust` emits standalone zero-crate Rust (`enum Val`, `resolve_val`, `eval_cond`, `eval_num`, `call_sqv_engine`) plus a `Cargo.toml` template. Download `.rs` and build with `rustc --edition 2021`!', 'process'],
    ['bp-packages', 'Packages & Optional Rust Crates (`#/packages`)', 'A catalog of optional external Rust crates you can include if you expand an exported workflow into a standalone service.', 'Documents `tokio`, `serde`/`serde_json`, `quick-xml`, `uuid`, `tracing`, `rayon`, `num-complex`, `faer`/`nalgebra`, `sprs`, `good_lp`, `axum`/`reqwest`, and `rusqlite`/`parquet` — plus an interactive `Cargo.toml` builder!', 'packages'],
    ['bp-rt-portfolio', 'Real-Time Workflow 1: Portfolio Optimization', 'Automatically re-balance investments when markets get bumpy — powered by `optimize_model` + Python!', 'Pool: `Quant Portfolio Desk` with 2 lanes (`Market & Optimization`, `Risk & Execution`). Runs `optimize_model`, checks volatility rules (`high_vol` → `hedge_ratio: 0.35`), sizes hedged order in Python (`order_usd: 162500`), and compiles to Rust!', 'process'],
    ['bp-rt-routing', 'Real-Time Workflow 2: Fleet Vehicle Routing & Audit', 'Pick the shortest truck paths AND check policy rules at the same time using an inclusive gateway!', 'Runs `vehicle_routing` on `sqv-engine`, fans out to `policy_check` and express landed-cost expression, joins, and builds the dispatch manifest in Python.', 'process'],
    ['bp-rt-chem', 'Real-Time Workflow 3: Drug Discovery Screening', 'Test a tiny molecule’s energy and noisy fidelity in parallel before sending it to a doctor to approve!', 'Runs `molecular_vqe` (H₂) + noisy `density` in parallel, scores pass/fail in Python, and pauses at a `Clinician Sign-off` `userTask`.', 'process'],
    ['bp-rt-qpu', 'Real-Time Workflow 4: Cloud QPU Dispatch & Fallback', 'Pick the cheapest quantum machine, test locally first, and catch bad noise automatically!', 'Runs `backend_choice`, pre-flights on local simulator, executes emulator `ibmTask`, and catches `QUANTUM_FALLBACK` with a Python classical fallback!', 'process'],
  ].map(([id, title, analogy, deep, route]) => p(id, '6. Business Processes & Rust Packages', 'BPMN 2.0 + Flowable Rust', title, analogy, deep,
    '1. Open **Business Processes** (`#/process`) or **Packages** (`#/packages`).\n2. Click **Examples** to load any real-time workflow.\n3. Run it live or click **Export → Rust (Flowable-style)**!',
    'Also available as composable blocks inside the **BPMN** section of **Flow Canvas** (`src/flow/blocks/bpmn.js`).', 'Try dragging a Pool left header strip and watch all embedded Lanes move together!', { diagram: 'bpmn_pool_lane', route })),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 7 — THE 500 PRACTICAL QUANTUM USE CASES GUIDE (21 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  p('q500-overview', '7. The 500 Quantum Use Cases', 'Overview', 'How to Browse, Run & Compile All 500 Use Cases',
    'A structured library of 500 working quantum workflows grouped into 20 domains — each built from 22 to 25 connected blocks.',
    'All **500 practical quantum use cases** (`Q001`–`Q500`) live inside **Flow Canvas → Examples (514)** alongside the 14 flagship guides! Every single one has **zero BPMN blocks**, **22–25 connected blocks**, **0 errors, 0 warnings**, and compiles to **standalone zero-crate Rust** (`rustc --edition 2021`) + target quantum SDKs (`qasm3`, `qasm2`, `qiskit`, `cirq`, `braket`, `pennylane`, `qsharp`, `quil`).',
    '1. Open **Flow Canvas** (`#/flow`).\n2. Click **Examples** (top right).\n3. Pick any of the **21 groups**, search a keyword (`VQE`, `Shor`, `QEC`, `routing`), or choose **Show all**!\n4. Click **Open in Canvas** → **Run**, or **Compile & Rust** → **Download .rs**!',
    'Generated from `src/flow/quantum_domains.js` + `src/flow/quantum_examples_500.js` across 5 architectures (`algo`, `chem`, `optim`, `qec`, `qml`). Verified by `tests/quantum_examples_500.js` (all 500 validated, 79 unique variants executed, 5/5 Rust binaries compiled & run!).', 'Try searching `Q001` or `VQE` inside **Examples**!', { diagram: 'flow_pipeline', route: 'flow' }),

  ...[
    ['q500-finance', 'Group 1: Finance & Quantitative Pricing (Q001–Q025)', 'Using quantum math to estimate risky odds faster and pick smarter baskets of stocks!', '25 workflows covering European/Asian/Barrier options (Amplitude Estimation), VaR/CVaR, Markowitz QAOA portfolios, FX arbitrage, credit default correlation, CVA, repo haircuts, index tracking, and yield-curve PCA.'],
    ['q500-logistics', 'Group 2: Combinatorial Optimization & Logistics (Q026–Q050)', 'Helping vans, planes, trains, and drones find shorter paths without bumping into limits!', '25 workflows covering last-mile VRP, cold-chain vaccines, port cranes, air cargo balance, drone battery swaps, rail yards, cross-dock doors, airport gates, blood couriers, and snowplow routing.'],
    ['q500-chem', 'Group 3: Quantum Chemistry & Drug Discovery (Q051–Q075)', 'Simulating tiny atoms and medicine molecules to discover new cures and better batteries!', '25 VQE workflows scanning H₂, HeH⁺, and LiH dissociation curves, hydrogen-bond screens, nitrogenase proxies, CO₂ electroreduction, cathode redox, OLED gaps, and carbon-capture MOFs.'],
    ['q500-materials', 'Group 4: Condensed Matter & Materials (Q076–Q100)', 'Watching rows of tiny magnetic arrows wiggle together to design future superconductors!', '25 simulation workflows covering TFIM quenches, Heisenberg XXZ Néel/domain-wall dynamics, periodic rings, magnon spectra (QFT), Kondo proxies, band block-encoding, and QSP filtering.'],
    ['q500-qml', 'Group 5: Quantum Machine Learning & AI (Q101–Q125)', 'Sorting clues using spinning quantum maps and checking honestly if they beat normal AI!', '25 hybrid QML pipelines with ZZ/Z Pauli feature maps, train/test splits, classical vs quantum kernel benchmarks, barren-plateau diagnostics, expressibility checks, and sensor/fraud/demand datasets.'],
    ['q500-crypto', 'Group 6: Cryptography, Security & QKD (Q126–Q150)', 'Secret-code adventures using quantum coins that catch eavesdroppers red-handed!', '25 security workflows covering BB84 eavesdropper detection, CHSH Bell tests, QRNG true entropy, Shor-15 period finding, ModMul-15, Simon, Grover key search, Bernstein-Vazirani, and Cuccaro/Draper adders.'],
    ['q500-net', 'Group 7: Quantum Networking & Distributed (Q151–Q175)', 'Linking faraway quantum computers with teleportation, superdense mail, and entanglement repeaters!', '25 networking workflows covering teleportation feed-forward, superdense coding, entanglement swapping, GHZ star LANs, W-state mesh links, optical clock QPE sync, and multi-rack QFT barriers.'],
    ['q500-qec', 'Group 8: Quantum Error Correction & FTQC (Q176–Q200)', 'Training qubit guardian teams so tiny mistakes never ruin long calculations!', '25 QEC workflows sweeping repetition, phase-flip, Steane `[[7,1,3]]`, Shor `[[9,1,3]]`, five-qubit `[[5,1,3]]`, rotated/unrotated surface, and toric codes with 4-technology FTQC resource matrices!'],
    ['q500-comp', 'Group 9: Hardware Compilation & Transpilation (Q201–Q225)', 'Translating any dream circuit onto real chip shapes (`line-5`, `grid-9`, `ring-12`, `grid-54`) and 8 SDKs!', '25 compiler workflows lowering circuits across RZ·√X·X·CX/ECR/CZ/iSWAP topologies at opt levels 1–3, comparing overhead, and exporting QASM2/3, Qiskit, Cirq, Braket, PennyLane, Q#, and Quil.'],
    ['q500-noise', 'Group 10: Noise Modeling & Error Mitigation (Q226–Q250)', 'Cleaning fuzzy static off quantum measurements using clever math erasers (ZNE & Readout Fix)!', '25 noise studies comparing superconducting-like, trapped-ion-like, neutral-atom-like, and depolarizing channels with ZNE unitary folding and confusion-matrix readout inversion.'],
    ['q500-linalg', 'Group 11: Linear Algebra, PDEs & Science (Q251–Q275)', 'Solving giant math equations and wave puzzles using HHL, QSP, block encoding, and QFT!', '25 scientific-computing workflows covering HHL 2×2 solvers, Chebyshev QSP, block encoding, QFT/IQFT spectral solvers, iterative QPE, Hadamard/swap tests, and quantum walks.'],
    ['q500-energy', 'Group 12: Energy, Smart Grid & Climate (Q276–Q300)', 'Keeping lights on cleanly with solar, batteries, smart EV charging, and carbon-offset math!', '25 grid workflows covering peak shaving, unit commitment, EV charger feeders, wind wake cuts, breaker switching, pumped hydro, green hydrogen, wildfire shutoffs, and black-start sequencing.'],
    ['q500-aero', 'Group 13: Aerospace, Defense & Satellites (Q301–Q325)', 'Planning satellite chats, airplane crew shifts, radar searches, and rocket cargo packing!', '25 aerospace workflows covering LEO downlink windows, optical cross-links, imaging knapsacks, crew pairing, airspace deconfliction, radar Grover search, launch manifests, and QEC radiation margins.'],
    ['q500-mfg', 'Group 14: Manufacturing, Robotics & Industry 4.0 (Q326–Q350)', 'Helping factory robots weld, paint, schedule machines, and pack boxes without wasting a second!', '25 industrial workflows covering 3-machine job-shops, wafer-fab lots, AGV kitting, welding robots, SMT feeders, paint-shop sequencing, battery formation racks, and 3D-printing nesting.'],
    ['q500-health', 'Group 15: Healthcare, Genomics & Bio (Q351–Q375)', 'Spotting health warning signs early and planning clinical trials with smart quantum features!', '25 medical QML pipelines covering sepsis telemetry, ECG waveforms, radiology triage, ICU alerts, biomarker correlations, biobank cold chain, readmission kernels, and trial stratification.'],
    ['q500-telecom', 'Group 16: Telecom & Cloud Orchestration (Q376–Q400)', 'Sharing 5G radio waves and giant GPU servers fairly with zero dropped calls!', '25 telecom/cloud workflows covering 5G network slicing, tower coloring, GPU pod bin-packing, multi-region failover, CDN caching, DWDM grooming, spot-VM hedges, and multi-cloud QPU routing.'],
    ['q500-retail', 'Group 17: Retail, E-Commerce & Planning (Q401–Q425)', 'Stocking the right shelves, picking smart discounts, and shipping orders with fewer boxes!', '25 retail workflows covering shelf-space knapsacks, multi-warehouse splits, promo budgets, seasonal markdowns, dual sourcing, BOPIS waves, loyalty coupons, and demand-shock tail risk.'],
    ['q500-ins', 'Group 18: Insurance, Banking & Governance (Q426–Q450)', 'Preparing fair safety cushions for storms, spotting sneaky fraud rings, and auditing models!', '25 risk workflows covering hurricane tail-risk AE, reinsurance layers, adjuster VRP, fraud-ring MaxCut, capital reserves, loan diversity, AML triage, and multi-backend model audits.'],
    ['q500-sense', 'Group 19: Semiconductors, Photonics & Sensing (Q451–Q475)', 'Building ultra-sensitive quantum compasses, clocks, and cameras that measure tiny wobbles!', '25 sensing workflows covering atomic-clock QPE, GHZ gradiometers, CHSH radar, swap-test interferometry, NV-center probes, spin-echo mirrors, cryo-CMOS RB, and Rydberg dipole sensing.'],
    ['q500-bench', 'Group 20: Benchmarking, Verification & Standards (Q476–Q500)', 'Grading quantum computers with fair report cards across every brand and coding language!', '25 standards workflows covering QV-16, Clifford RB, Mirror Circuits, Bell/GHZ sanity checks, all 8 SDK exports (`qasm3`/`qasm2`/`qiskit`/`cirq`/`braket`/`pennylane`/`qsharp`/`quil`), and adder benchmarks.'],
  ].map(([id, title, analogy, deep]) => p(id, '7. The 500 Quantum Use Cases', 'All 20 Domain Groups', title, analogy, deep,
    '1. Go to **Flow Canvas** (`#/flow`) → click **Examples**.\n2. Pick this group in the dropdown (`25` items).\n3. Click **Open in Canvas** and press **Run**, or click **Compile & Rust**!',
    'Every workflow in this group contains **22–25 real connected blocks**, zero BPMN blocks, and zero validation errors/warnings.', 'Pick the first workflow in this group and export its `.rs` Rust source!', { route: 'flow' })),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 8 — FLOW CANVAS & ALL 16 CORE BLOCK GROUPS (20 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  p('fl-start', '8. Flow Canvas & Block Groups', 'Canvas Basics', 'Building Your First Flow (Connect, Wire, Run)',
    'Building a flow is like drawing a clean engineering flowchart where each typed block passes its output along wires to the next stage.',
    'Open **Flow Canvas** (`#/flow`), pick a block from the left palette rail, drop it on the grid, drag a dot from an **output port** to an **input port**, and click **Run**!',
    '1. Click **More → New flow**.\n2. Add a source (`sample_data` or `algo_bell`).\n3. Drag from its right dot to add the next matching block.\n4. Click **Tidy up** (`Ctrl+Shift+L`) to line everything up neatly.\n5. Press **Run** (or **Preview** to skip slow/write steps)!',
    'The Flow engine caches unchanged upstream results so tweaking a late chart re-runs in milliseconds. Click **Forget kept results** in `More` to recompute fresh.', 'Try wiring `algo_bell → simulate → bar_chart`!', { diagram: 'flow_pipeline', route: 'flow' }),

  p('fl-ports', '8. Flow Canvas & Block Groups', 'Canvas Basics', 'Port Types & Smart Color Wiring',
    'Just like a square peg goes in a square hole, every block port checks its plug type so you can’t wire it backwards!',
    'Data types flowing along wires:\n- **`table`**: spreadsheets of columns and rows\n- **`circuit`**: quantum circuit objects (`Circuit` JSON)\n- **`model`**: trained ML models\n- **`chart`**: crisp offline SVG pictures\n- **`value`**: raw JSON / numbers / text\n- **`any`**: accepts anything (like `End` and `Write report`)',
    '1. Hover any block dot to see its port name and type.\n2. Notice incompatible targets dim out while dragging a wire!',
    'Validated by `check(flow, catalog)` in `src/flow/engine.js` both live in the UI and before every server run.', 'Hover the dots on `transpile` — it outputs BOTH a `circuit` AND a `table`!', { route: 'flow' }),

  p('fl-debug', '8. Flow Canvas & Block Groups', 'Canvas Basics', 'Debugging, Caching, Preview & Stop',
    'If a flow trips on a pebble, red badges point straight to the exact block and tell you how to fix it in plain English!',
    '### Reading Status Badges\n- **Green checkmark**: succeeded (`ms` + row count shown!)\n- **Red X**: failed — click the block and read the **Log** tab.\n- **Yellow note**: warning (e.g., `"Nothing uses the result of this block"` — connect `show_table` or `end`!).\n### Safe Preview & Stop\n- **Preview (`Ctrl+Shift+Enter`)** skips writes/slow blocks.\n- **Stop** safely terminates the worker thread even inside infinite Python loops!',
    '1. Click any finished block and open the **Data** tab to inspect exact rows.\n2. Use **Peek** to load more rows of large tables without copying millions of rows at once.',
    'Handled by `src/flow/worker.js` using isolated `worker_threads`.', 'Connect an `end` block to any dangling node to clear yellow warnings!', { route: 'flow' }),

  p('fl-examples-ui', '8. Flow Canvas & Block Groups', 'Canvas Basics', 'Mastering the Examples (514) Browser',
    'A giant library shelf with 514 working inventions you can borrow, remix, and compile!',
    'The **Examples** button in Flow Canvas merges **14 Flagship Guides** + **500 pure-quantum 22–25 block use cases** into 21 filterable groups with search, page size (`25`/`50`/`100`/`Show all`), **Open in Canvas**, and **Compile & Rust**!',
    '1. Click **Examples** in `#/flow`.\n2. Pick a group or type a keyword.\n3. Click **Compile & Rust** to validate and download `.rs` + `Cargo.toml`!',
    'Served by `GET /api/v4/flow/examples` and `POST /api/v4/flow/example/:file/compile` in `src/server/flow_api.js`.', 'Pick `Show all` in Examples to browse the complete library!', { route: 'flow' }),

  ...[
    ['grp-sources', 'Sources Group (Loading Data)', 'The pantry shelf where raw ingredients enter your flow!', '`read_file`, `sample_data`, `inline_data`, `sequence`, `random_table`, `read_sqlite`, `http_request`, `list_files`. Supports CSV, TSV, XLSX, JSON, NDJSON, XML, Parquet, SQLite!'],
    ['grp-rows', 'Rows Group (Picking & Sorting Rows)', 'A sieve that keeps the blueberries you want and puts them in tallest-to-shortest order!', '`filter`, `filter_formula`, `sort`, `limit`, `top_per_group`, `sample_rows`, `dedupe`, `explode`, `row_number`.'],
    ['grp-cols', 'Columns Group (Shaping & Math)', 'Scissors and glue for adding new math columns, renaming labels, and tidying messy text!', '`select`, `rename`, `formula` (uses ternary `cond ? a : b`!), `cast`, `split_column`, `merge_columns`, `clean_text`, `replace_values`, `extract`, `date_parts`, `date_difference`, `bins`, `fill_missing`, `drop_missing`, `mask`, `parse_json`, `round`.'],
    ['grp-combine', 'Combine Group (Joining Tables)', 'Snapping two puzzle pieces together using a matching clue column!', '`join`, `union`, `cross_join`, `compare_tables`, and `sql` (run real `SELECT` queries right inside your flow!).'],
    ['grp-sum', 'Summarise Group (Big-Picture Numbers)', 'Counting a giant pile of candy into neat bowls by color!', '`group_by`, `pivot`, `unpivot`, `window`, `time_groups`, `describe`, `correlation`.'],
    ['grp-qual', 'Quality Group (Data Detectives)', 'Magnifying glasses that spot missing blanks, weird spikes, and broken rules!', '`profile`, `quality_rules`, `schema`, `outliers`, `assert`.'],
    ['grp-learn', 'Learn Group (Machine Learning)', 'Teaching computer helpers to predict future numbers or sort pictures into teams!', '`split`, `scale`, `encode`, `linear_regression`, `logistic_regression`, `decision_tree`, `random_forest`, `quantum_or_classical`, `apply_model`, `evaluate`, `clusters`, `components`, `forecast`, `compare_groups`, `related`.'],
    ['grp-plan', 'Plan Group (Optimization Solvers)', 'Smart planners that pack bags, drive trucks, pick stocks, and assign chores fairly!', '`choose_items`, `routes`, `portfolio`, `job_shop`, `assign`, `linear_program`.'],
    ['grp-algos', 'Algorithms Group (44 Quantum Circuits)', 'A vending machine of 44 famous quantum circuits ready to drop on the canvas!', 'Bell, GHZ, W, CHSH, Deutsch-Jozsa, Bernstein-Vazirani, Simon, Grover, QFT, IQFT, QPE, Iterative QPE, Shor-15, ModMul-15, Cuccaro/Draper adders, Teleportation, Superdense Coding, Entanglement Swapping, BB84, QAOA MaxCut, UCC-H2, Ising/Heisenberg Trotter, Steane/Repetition codes, HHL, QSP, Block Encoding, Quantum Volume, Mirror, Random Clifford, and more!'],
    ['grp-circ', 'Circuits Group (Building & Compiling)', 'Workbenches for painting gates, gluing circuits, flipping inverses, and exporting to 8 quantum languages!', '`new_circuit`, `circuit_text`, `circuit_file`, `gate`, `gates`, `measure`, `join_circuits`, `inverse`, `set_parameters`, `transpile`, `circuit_facts`, `same_circuit`, `export_circuit` (`qasm2`, `qasm3`, `qiskit`, `cirq`, `braket`, `pennylane`, `qsharp`, `quil`).'],
    ['grp-run', 'Run Group (Simulators, Noise & IBM)', 'Launching rockets onto ideal simulators, noisy chips, or IBM hardware with a parachute!', '`simulate`, `noisy_run`, `state`, `bloch`, `expectation`, `run_per_row`, `sweep`, `entanglement`, `zne`, `readout_fix`, `ibm_quantum_step`, `ibm_emulator_step`, `ibm_compile`, `ibm_run`, `random_bits`.'],
    ['grp-qstudies', 'Quantum Studies Group (Chemistry, QEC & QML)', 'Deep lab kits for molecules, spin magnets, error-correction thresholds, and quantum features!', '`spin_model`, `lowest_energy`, `vqe`, `qaoa_graph`, `molecule`, `bond_scan`, `resources`, `code_error`, `quantum_features`, `sansqrit_code`.'],
    ['grp-charts', 'Charts Group (Pictures That Tell Stories)', 'Paintbrushes turning boring number tables into bright bars, curves, dots, and circuit drawings!', '`bar_chart`, `line_chart`, `scatter_chart`, `histogram`, `box_chart`, `share_chart`, `heat_chart`, `number_tile`, `circuit_picture`. Zero `NaN` or `Infinity` ever allowed!'],
    ['grp-out', 'Outputs Group (Saving & Sharing)', 'Putting your finished invention into a neat frame, spreadsheet, database, or HTML report!', '`show_table`, `write_file` (CSV/JSON/NDJSON/Parquet), `write_database` (SQLite), `save_circuit` (`.sqc`), `report` (HTML web report!).'],
    ['grp-flow', 'Flow Control Group (Traffic & Code)', 'Forks, pause buttons, sub-flows, JSON parcels, and custom Python!', '`start`, `end`, `decision`, `route`, `merge`, `wait`, `flow_input`, `flow_output`, `run_flow`, `python`, `make_value`, `value_to_table`.'],
    ['grp-bpmn', 'BPMN Group (Process Engine Inside Flows!)', 'Drop entire business processes, DMN rule tables, gateways, and Rust exports straight into Flow Canvas!', '`bpmn_run_process`, `bpmn_service_task`, `bpmn_business_rules`, `bpmn_script_task`, `bpmn_gateway_route`, `bpmn_export_rust`, `bpmn_export_xml` (`src/flow/blocks/bpmn.js`).'],
  ].map(([id, title, analogy, deep]) => p(id, '8. Flow Canvas & Block Groups', 'All 16 Core Block Groups', title, analogy, deep,
    '1. Open **Flow Canvas** (`#/flow`).\n2. Click this group in the left block palette rail.\n3. Drag any block onto the canvas and check its input/output ports!',
    'Every single block in all 16 groups is covered by `tests/flow_blocks.js` (465/465 passing!).', 'Open Part 9 below for individual step-by-step guides on specific blocks!', { route: 'flow' })),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 11 — DEDICATED POST-QUANTUM CRYPTOGRAPHY (PQC) MASTER GUIDE
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'pqc-complete-guide',
    '11. Post-Quantum Cryptography (PQC)',
    'Complete PQC Guide',
    'Using Post-Quantum Cryptography (PQC) in Detail',
    'Today’s internet locks (RSA, ECC) are like hard puzzles that take classical computers millennia to solve — until a large fault-tolerant quantum computer applies Shor’s algorithm. PQC replaces them with lattice, hash, and code-based math problems that run on normal laptops today and resist quantum attacks.',
    `## 1. What Is PQC? (Plain-English Overview)
**Post-Quantum Cryptography (PQC)** is a family of **classical** math locks that run on **ordinary computers** (no qubits, no giant fridges, no lasers!) — designed specifically to resist attacks from future fault-tolerant quantum computers.

As noted directly in this repository (\`rust/src/network.rs\`):
> *"post_quantum_cryptography: a separate, classical family (lattice, hash and code based); it needs no quantum hardware and is not part of these quantum protocols."*

### Why Do Old Locks Break?
1. **Shor's Algorithm** (\`algo_shor_15\`, \`algo_modmul_15\`, \`algo_qft\`): Breaks public-key math based on factoring big numbers (**RSA-2048**) and elliptic curves (**ECDSA-P256**, **ECDH**).
2. **Grover's Algorithm** (\`algo_grover\`, \`algo_quantum_counting\`, \`algo_amplitude_amplification\`): Speeds up brute-force guessing quadratically (\`√N\`), cutting **AES-128**'s effective strength in half to ~64 bits. Fix: double symmetric key lengths to **AES-256** and use **SHA-384 / SHA-512**.
3. **Harvest Now, Decrypt Later (HNDL)**: Attackers can record encrypted traffic today and wait years to decrypt it once large fault-tolerant quantum machines exist. Secrets that must stay private for 10+ years need PQC *now*.

## 2. The Three Main NIST PQC Standards
### Key Exchange / Encryption (KEM)
- **ML-KEM** (FIPS 203, formerly Kyber — e.g. **\`ml-kem-768\`**): Lattice-based key encapsulation replacing RSA/ECDH key exchange in TLS, VPNs, and messaging.
### Digital Signatures (Proving "This Really Came From Me")
- **ML-DSA** (FIPS 204, formerly Dilithium — e.g. **\`ml-dsa-65\`**): Fast lattice-based signatures replacing RSA/ECDSA for certificates, software signing, and API auth.
- **SLH-DSA** (FIPS 205, formerly SPHINCS+): Stateless hash-based signatures for long-lived backup trust (larger signatures, super conservative math!).

## 3. PQC vs QKD — Don't Mix Them Up!
| Feature | Post-Quantum Cryptography (PQC) | Quantum Key Distribution (QKD) |
|---|---|---|
| **Hardware needed** | None! Normal CPUs & software updates | Quantum optical fiber, photons, detectors |
| **How it protects** | Hard classical math (lattices, hashes, codes) | Physics (measuring a qubit disturbs it — BB84!) |
| **Works over the internet?** | **Yes** — drop into TLS/SSH/HTTPS today | Only over specialized point-to-point/repeater links |
| **In Sansqrit Visual** | Inventory policy audit (\`policy_check\`, \`IND-099\`) + threat sizing | \`algo_bb84\`, \`algo_chsh\`, \`protocols\`, \`repeater_chain\` |

## 4. How to Use & Study PQC Inside Sansqrit Visual
### A. Audit Your Cryptographic Inventory with \`policy_check\` (\`IND-099\`)
In \`rust/src/platform.rs\` (\`policy_check__pqc_inventory_rule_scanner_coverage\`), Sansqrit Visual shows how to gate PQC inventory scanning and migration with least-privilege RBAC rules so a **scanner bot** can *audit* algorithms (\`rsa-2048\`, \`ecdsa-p256\`, \`ml-kem-768\`, \`ml-dsa-65\`) without having permission to *migrate* production keys:

\`\`\`json
{
  "roles": {
    "scanner": ["audit"],
    "admin": ["audit", "migrate"]
  },
  "user": { "name": "bot", "roles": ["scanner"] },
  "action": "audit",
  "dry_run": true
}
\`\`\`
Try changing \`"action"\` to \`"migrate"\` in **Native Engine** (\`#/engine\` → \`policy_check\`) — it **refuses** the bot (\`permitted: false\`)!

### B. Simulate the Quantum Threat Side in Flow Canvas (\`#/flow\`)
Open **Flow Canvas → Examples → Group 6: Cryptography, Security & QKD** (\`Q126\`–\`Q150\`):
1. **\`Q129\` — Shor N=15 Period-Finding Subcircuit**: Inspects quantum order-finding interference and FTQC qubit overhead.
2. **\`Q130\` — Modular Exponentiation (mod 15) Audit**: Measures transpiled gate depth of reversible arithmetic.
3. **\`Q132\` — Grover Symmetric-Key Exhaustive Search**: Shows quadratic amplification on toy keyspaces and noise decay.
4. **\`Q138\` / \`Q139\` — Cuccaro & Draper Reversible Adders**: Estimates fault-tolerant gate budgets for cryptographic oracles.
5. **\`Q126\` / \`Q127\` — BB84 & CHSH**: Compare physics-based QKD side by side with PQC!

### C. Classify Classical vs PQC Keys in Python (BPMN \`scriptTask\` or Notebook)
\`\`\`python
inventory = [
    ("tls-gateway", "rsa-2048"),
    ("api-signing", "ecdsa-p256"),
    ("vpn-tunnel", "ml-kem-768"),
    ("release-cert", "ml-dsa-65"),
]
quantum_safe = {"ml-kem-512", "ml-kem-768", "ml-kem-1024", "ml-dsa-44", "ml-dsa-65", "ml-dsa-87", "slh-dsa"}
vulnerable = [item for item in inventory if item[1] not in quantum_safe]
safe = [item for item in inventory if item[1] in quantum_safe]
result = {"vulnerable_count": len(vulnerable), "safe_count": len(safe), "vulnerable": vulnerable}
\`\`\`

### D. Call \`policy_check\` from Standalone Zero-Crate Rust
\`\`\`rust
let args = r#"{"roles":{"scanner":["audit"],"admin":["audit","migrate"]},"user":{"name":"bot","roles":["scanner"]},"action":"audit","dry_run":true}"#;
let out = call_sqv_engine("policy_check", args);
println!("PQC policy audit: {out}");
\`\`\`

### E. Step-by-Step PQC Migration Plan (Crypto-Agility!)
1. **Discover (Inventory)**: List every certificate, TLS endpoint, SSH key, API token signer, and stored archive.
2. **Rank by Lifetime (HNDL)**: Protect long-lived secrets first (healthcare, government, finance, backups).
3. **Turn On Hybrid Mode First**: Pair classical + PQC together (e.g., \`X25519 + ML-KEM-768\`) so you stay safe even if one algorithm hits a surprise bug!
4. **Upgrade Symmetric Crypto**: Move \`AES-128\` → **\`AES-256\`** and \`SHA-256\` → **\`SHA-384\` / \`SHA-512\`** where required.
5. **Test Sizes & Performance**: PQC public keys and signatures are bigger than ECC — test packet fragmentation, certificate chains, and latency.
6. **Keep Crypto-Agility**: Never hardcode one algorithm name forever; use audited standard libraries (OpenSSL, BoringSSL, libsodium/liboqs, OS TLS stacks) and gate migrations with \`policy_check\`.

## 5. Honest Safety Note
Sansqrit Visual does **not** implement raw production \`ML-KEM\` or \`ML-DSA\` encryption primitives — and **nobody should roll their own cryptography**! Use Sansqrit Visual for:
- **Education & Threat Modeling** (Shor, Grover, reversible adders, resource estimation)
- **PQC vs QKD Architecture Comparison** (\`protocols\`, \`bb84\`, \`chsh\`)
- **Inventory Governance & RBAC Policy Checks** (\`policy_check\`, \`IND-099\`)
For real encrypted apps, always import audited FIPS 203/204/205 libraries!`,
    {
      diagram: 'pqc_shield',
      route: 'engine',
      sourceDoc: 'rust/src/platform.rs',
      tryIt: 'Open Native Engine (#/engine) → run `policy_check` with `action: "audit"` (allowed) vs `"migrate"` (blocked!), then open Flow Canvas → Examples → Group 6 (`Q126`–`Q150`)!',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // PART 12 — DEDICATED QUANTUM HARDWARE EMULATOR MASTER GUIDE
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'emulator-complete-guide',
    '12. Quantum Hardware Emulator',
    'Complete Emulator Guide',
    'Using the Quantum Emulator Twin in Detail',
    'Before astronauts ever fly a real rocket, they practice inside a flight simulator with the exact same switches, alarms, and pretend bumpy weather — plus a giant sticker on the dash saying "SIMULATOR!" Sansqrit Visual’s Quantum Emulator works the exact same way for IBM Quantum workflows.',
    `## 1. What Is the Emulator Twin?
The **Emulator** (\`src/server/quantum_step.js\`) is a local, offline twin of the **IBM Quantum hardware step**. It takes the **exact same payload**, runs through the **exact same pre-flight checks**, routes your circuit through a real **device wiring & gate set**, answers in **IBM's own raw result shape**, passes through the **exact same cleaner** (\`src/core/quantum_result.js\`), and triggers the **exact same quality gate** (\`should_fallback\`).

Every emulated result clearly stamps itself with:
- **\`emulated: true\`**
- **\`source: "emulator"\`**
- A plain-language warning reminding you it ran on your computer, **not** on a real IBM machine!

## 2. Devices, Wiring & Noise Options
### Supported Device Topologies (\`EMULATOR_DEVICES\`)
The emulator compiles your circuit through a device's **gates and coupling wiring** (\`compileForBackend\`), *not* a live machine calibration:
- \`none\` (all qubits talk directly)
- \`line-5\` (5-qubit straight line)
- \`ring-12\` (12-qubit circle)
- \`grid-9\` (3×3 grid)
- \`heavy-hex-23\`, \`heavy-hex-65\`, \`heavy-hex-127\` (IBM-style heavy-hex layouts)

### Noise Models (\`EMULATOR_NOISE\`)
- **\`ideal\`**: zero noise (fastest exact baseline)
- **Built-in presets** from \`src/core/noise.js\` (e.g., \`light-depolarizing\`, \`superconducting-like\`, \`trapped-ion-like\`, \`neutral-atom-like\`)
- **\`custom\`**: dial in your own probabilities (all between \`0\` and \`1\`):
  - \`p1\`: single-qubit depolarizing error
  - \`p2\`: two-qubit depolarizing error
  - \`readout_error\`: symmetric \`p01\` / \`p10\` measurement flip chance

## 3. Exact Qubit Limits & Internal Backends
| Mode | Engine Inside Emulator | Qubit Limit |
|---|---|---|
| **Ideal + Clifford circuit** | \`sim_stabilizer.js\` (\`runStabilizer\`) | Any supported stabilizer size (exact!) |
| **Ideal + Non-Clifford circuit** | \`statevector.js\` (\`runStatevector\`) | Up to **22 qubits** (\`EMU_IDEAL_LIMIT\`) |
| **Noisy (preset or custom)** | \`sim_trajectory.js\` (\`runTrajectories\`) | Up to **20 qubits** (\`EMU_NOISY_LIMIT\`) |

If you exceed a cap, the emulator **refuses loudly** with an \`IbmError\` explaining why — it never silently swaps to a different method!

## 4. Four Ways to Use the Emulator Right Now
### A. Flow Canvas (\`#/flow\`) — \`IBM Quantum emulator\` Block
1. Open **Flow Canvas** (\`#/flow\`) → left rail **Run** → drag **\`IBM Quantum emulator\`** (\`ibm_emulator_step\`).
2. Connect any \`circuit\` wire (try \`algo_bell\` or \`algo_ghz\`).
3. Pick \`program\` (\`sampler\` or \`estimator\`), \`shots\`, \`device\` (e.g. \`line-5\`), and \`noise\` (\`superconducting-like\` or \`custom\`).
4. Wire **\`Results\`** for trusted outputs and **\`Fallback\`** for bad runs that fail the quality gate!

### B. Business Processes (\`#/process\`) — \`ibmTask\` with Boundary Error
Load **Examples → Real-Time: Cloud QPU Dispatch & Fallback** (\`rt_qpu_dispatch\`):
- Sets \`target: "emulator"\` and \`minTopProb: 0.25\`.
- Attaches a \`boundaryErrorEvent\` catching **\`QUANTUM_FALLBACK\`**, automatically routing noisy failures to a **Python classical fallback** task!

### C. Direct Node.js / Workflow Code
\`\`\`js
import { run_quantum_step } from './src/server/quantum_step.js';

const res = await run_quantum_step({
  target: 'emulator',
  program_id: 'sampler',
  circuit: {
    qubits: 2,
    clbits: 2,
    ops: [
      { gate: 'h', qubits: [0] },
      { gate: 'cx', qubits: [0, 1] },
      { gate: 'measure', qubits: [0], clbits: [0] },
      { gate: 'measure', qubits: [1], clbits: [1] },
    ],
  },
  shots: 1024,
  device: 'line-5',
  noise: 'custom',
  p1: 0.01,
  p2: 0.03,
  readout_error: 0.02,
  seed: 7,
});
console.log(res.emulated, res.source, res.should_fallback, res.counts);
\`\`\`

### D. Calibration Digital Twin (\`#/engine\` → \`calibration\`)
When you *do* export real calibration JSON from a machine, the native Rust **\`calibration\`** op (\`Emulation\` group — \`V2-053\`, \`V2-057\`, \`V2-059\`, \`CG-005\`, \`CMP-149\`) lets you:
- Store calibration snapshots
- Measure drift between two snapshots
- Run a circuit under those exported numbers
- Compare your digital twin against real measured counts!
Try its built-in example in **Native Engine** (\`#/engine\`):
\`\`\`json
{ "action": "fake", "shape": "line", "qubits": 5, "seed": 2 }
\`\`\`

## 5. How the Quality Gate (\`should_fallback\`) Protects Downstream Steps
The emulator runs the exact same cleaner & quality gate as real hardware (\`docs/IBM_QUANTUM_STEP.md\`). \`should_fallback\` flips to \`true\` if:
- The job failed, timed out, or returned **0 shots** / nothing after pruning
- More than **1%** invalid bitstrings or more than **50%** dropped (\`max_dropped_fraction\`)
- Total shots drift by more than **5%**, or below \`min_shots\`
- Top outcome falls below \`min_top_prob\`
- An expectation value is non-finite, out of range, or exceeds \`max_std_error\`

## 6. Honest Limits
- The emulator does **not** pretend to match a specific named IBM processor's daily calibration (use \`calibration\` with your own exported snapshot for drift checks).
- Nothing in this repository has been run against live IBM hardware yet — tests run against recorded transports (\`tests/quantum_step.js\`).
- Every answer carries \`emulated: true\` and \`source: "emulator"\` so no downstream report ever mistakes a simulated run for real hardware!`,
    {
      diagram: 'emulator_twin',
      route: 'flow',
      sourceDoc: 'docs/IBM_QUANTUM_STEP.md',
      tryIt: 'Open Business Processes (#/process) → Examples → Real-Time: Cloud QPU Dispatch & Fallback (`rt_qpu_dispatch`), or run `calibration` inside Native Engine (#/engine)!',
    },
  ),
  ...FRONTIER_ARTICLES,
  ...KIDS_PHYSICS_ARTICLES,
  ...KIDS_ALGO_ARTICLES,
  ...KIDS_PROJECTS_ARTICLES,
  ...QUANTUM3D_PLATFORM_ARTICLES,
  ...PHASE_UPGRADES_ARTICLES,
];
