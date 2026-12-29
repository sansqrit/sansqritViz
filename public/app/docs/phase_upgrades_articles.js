/**
 * public/app/docs/phase_upgrades_articles.js — Part 22 of the Tutorials & Complete Handbook:
 *   18 detailed, example-driven chapters covering all 8 student-to-scientist platform upgrades
 *   and direct IBM Quantum hardware execution across Composer, Flow, Notebooks, Transpiler,
 *   Simulators, QEC (qLDPC/BP+OSD/DEM), Estimator, Chemistry (SQD/FCIDUMP), Dynamics (2Q/Rydberg),
 *   QML, PQC (ML-DSA/SLH-DSA), Multi-Cloud QPUs, DFT .cube Volumetrics, Oracle DSL, DMN 1.3 & MCP.
 */

const art = (id, sub, title, analogy, body, opts = {}) => ({
  id,
  section: '22. Platform Upgrades: IBM Hardware, qLDPC, SQD & Multi-Cloud',
  sub,
  title,
  kidAnalogy: analogy,
  body,
  diagram: opts.diagram || 'arch_overview',
  route: opts.route || 'home',
  lessonId: null,
  tryIt: opts.tryIt || null,
  sourceDoc: opts.sourceDoc || 'README.md',
});

export const PHASE_UPGRADES_ARTICLES = [
  // ═══════════════════════════════════════════════════════════════════════════
  // A. WORKSPACE, PERSONAS & REPRODUCIBILITY (3 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-01-personas-home',
    'Workspace, Personas & Reproducibility',
    'Persona Modes (Scientist, Engineer, Student) & Guided Home Onboarding',
    'Imagine an observatory whose control desk adapts to who sits down: a Student sees the main telescope and star atlas, an Engineer sees the automation racks and APIs, and a Research Scientist unlocks every spectrograph and calibration dial.',
    `## 1. Why Sansqrit Visual Has Three Persona Modes
Sansqrit Visual ships with **40 specialized studios** covering everything from introductory Bloch-sphere playgrounds to Bivariate Bicycle qLDPC decoders and Gaussian \`.cube\` DFT volumetric orbitals. Showing all 40 navigation entries at once is ideal for principal investigators, but overwhelming for first-year students or backend workflow engineers.

The **top-bar Persona Switcher** (\`Scientist | Engineer | Student\`) adapts both the left sidebar navigation and the **Home** (\`#/home\`) onboarding workspace instantaneously without hiding or locking any URL—you can still jump to any route via \`Ctrl+K\` or switch personas in one click.

## 2. What Each Mode Surfaces
| Mode | Sidebar Scope | Home Onboarding Shortcuts | Ideal Audience |
|---|---|---|---|
| **Student** | 11 core learning & circuit studios | Circuit Composer, Tutorials, Quantum Arcade, 3D Lab, Notebooks | High-school & undergraduate courses, self-learners |
| **Engineer** | 24 developer, workflow, API & cloud studios | Flow Canvas, Business Processes (BPMN/DMN), Transpiler, Cloud Comparator, API/MCP | Quantum software engineers, DevOps, PQC architects |
| **Scientist** | All 40 studios across every research group | 3D Research Studio & Campaigns, QEC (qLDPC/DEM), Chemistry (SQD), Dynamics/Pulses, Jobs & Repro Bundles | PhD researchers, physicists, hardware & algorithm scientists |

## 3. Live IBM Quantum Status Badge on Home
Next to the Home greeting, a live status pill reports whether your workspace is running in **Local Simulator Mode** (default, 100% offline) or connected to an **IBM Quantum** account configured in **Settings** (\`#/settings\`), with a one-click **Connect IBM Token** shortcut whenever you decide to dispatch jobs to hardware.

## 4. Step-by-Step: Switching Modes & Customizing Your Start
1. Look at the centered pill switcher in the top header bar: **\`Scientist\`**, **\`Engineer\`**, **\`Student\`**.
2. Click **\`Student\`** — observe the left sidebar streamline cleanly from 37 links down to the 11 core learning rooms, while the Home banner updates to the guided learning path.
3. Click **\`Engineer\`** to focus on Flow Canvas, BPMN/DMN, Transpiler, Multi-Cloud Comparator, and Swagger/OAuth/MCP.
4. Click **\`Scientist\`** anytime to reveal all 40 studios. Your preference persists locally in browser storage via \`ctx.mode\` and dispatches a \`sq-mode\` event so pages update live.`,
    {
      diagram: 'arch_overview',
      route: 'home',
      tryIt: 'Click Student, Engineer, and Scientist in the top bar while watching the sidebar and Home onboarding banner adapt live.',
    },
  ),

  art(
    'upg-02-workspace-git-zip',
    'Workspace, Personas & Reproducibility',
    'Workspace Power Tools: Drag-and-Drop, Starter Templates, Version Diff, Local Git & ZIP Export',
    'Think of your Workspace as a research lab bench equipped with ready-to-assemble experiment kits, a redline magnifying glass that compares drafts line by line, a local Git logbook, and a shipping crate that zips an entire folder in one click.',
    `## 1. Five Production Workspace Capabilities
Inside **Workspace** (\`#/workspace\`), five zero-dependency tools turn local files into a complete scientific project manager:

| Tool | What It Does | Backed By |
|---|---|---|
| **OS Drag-and-Drop Upload** | Drop \`.qasm\`, \`.sq\`, \`.sqnb\`, \`.ipynb\`, \`.py\`, \`.csv\`, \`.json\`, \`.cube\`, \`.fcidump\`, or \`.bpmn\` directly from Explorer/Finder into the active folder | \`api_v4.js\` \`FILE_KINDS\` + safe path validator |
| **Starter Project Templates** | Scaffold complete multi-file starter projects (Bell & Noise Study, VQE H₂ Chemistry, QAOA MaxCut, qLDPC QEC Benchmark, Jupyter Notebook) in one click | \`public/app/pages/workspace.js\` |
| **Line-by-Line Version Diff** | Compare any two workspace text/code files (or revisions) with an exact longest-common-subsequence (LCS) unified diff viewer | \`lineDiff()\` in \`src/core/repro_bundle.js\` |
| **Local Git Status & Diff** | Inspect modified, staged, and untracked repository files and raw diffs directly inside a read-only modal | \`GET /api/v4/git/status\` & \`GET /api/v4/git/diff\` |
| **Export Folder (.zip)** | Package an entire workspace directory into a valid PKZIP archive with IEEE 802.3 CRC-32 checksums—entirely offline | \`buildZip()\` in \`src/core/repro_bundle.js\` |

## 2. Step-by-Step: Scaffolding, Diffing & Archiving a Project
1. Open **Workspace** (\`#/workspace\`) from the left sidebar.
2. Click **Templates** in the top toolbar and choose a starter kit (for example, **VQE Chemistry Starter** or **Bell + Noise Notebook**). All files appear immediately in your local tree.
3. Drag any external \`.ipynb\`, \`.qasm\`, \`.fcidump\`, or \`.cube\` file from your desktop onto the file list to import it cleanly.
4. Select any two versions of a circuit or script and click **Diff** to view color-coded \`+\` additions and \`-\` deletions computed by exact LCS alignment.
5. Click **Git** to inspect read-only \`git status\` and \`git diff\` without leaving the browser, or click **Export ZIP** to download a standards-compliant \`.zip\` archive verifiable by Python's \`zipfile.ZipFile.testzip()\`.

## 3. Security & Offline Guarantees
- The \`/api/v4/git/*\` endpoints are strictly **read-only** (\`status\` and \`diff\` only) and require your per-session \`X-Sansqrit-Token\`.
- The ZIP builder implements pure-JavaScript PKZIP Store entries with verified IEEE 802.3 CRC-32 headers—zero external libraries required.`,
    {
      diagram: 'settings_map',
      route: 'workspace',
      tryIt: 'Open Workspace (#/workspace), click Templates to scaffold a starter project, then click Export ZIP to download the archive.',
    },
  ),

  art(
    'upg-03-jobs-compare-repro',
    'Workspace, Personas & Reproducibility',
    'Multi-Run Comparison (TVD & Hellinger Fidelity) and Paper Repro Bundles (.zip)',
    'Comparing two quantum runs by eye is like guessing whether two orchestras are in tune; Total Variation Distance and Hellinger fidelity give you an exact mathematical tuner, and a Repro Bundle seals the sheet music, recording, and checksums in one time capsule.',
    `## 1. Quantitative Multi-Run Comparison in Jobs & Runs
Whenever you run an experiment across multiple backends—for instance **Ideal Statevector** vs. **Noisy Emulator** vs. **IBM Heron QPU**—you need rigorous statistical distance metrics rather than eyeballing bar charts.

In **Jobs & Runs** (\`#/jobs\`), every saved run row includes a selection checkbox. Select **2 or more runs** and click **Compare selected** to compute exact pairwise distributions via \`compareRuns()\` in \`src/core/repro_bundle.js\`:

- **Total Variation Distance (TVD)**:
$$\\mathrm{TVD}(P, Q) = \\frac{1}{2} \\sum_{x} \\lvert P(x) - Q(x) \\rvert \\in [0, 1]$$
  \`0.000\` means identical distributions; \`1.000\` means disjoint support.
- **Classical Hellinger Fidelity** (Bhattacharyya coefficient squared):
$$F_H(P, Q) = \\left( \\sum_{x} \\sqrt{P(x)\\,Q(x)} \\right)^2 \\in [0, 1]$$
  \`1.000\` indicates perfect probability overlap.
- **Side-by-Side Histogram Table**: Displays per-bitstring probabilities across all selected runs so systematic readout bias or bit-flip drift jumps out immediately.

## 2. One-Click Paper Repro Bundle (\`.zip\`)
Publishing reproducible quantum experiments requires shipping the circuit, raw shot counts, runtime metadata, BibTeX citation, and a standalone verification script together. Open any run in **Jobs & Runs** and click **Export Repro Bundle (.zip)** to download a self-contained archive containing:

| File Inside Archive | Purpose |
|---|---|
| \`manifest.json\` | Run ID, timestamp, backend, shots, seed, SHA-256 checksums, and platform version |
| \`circuit.qasm\` | Canonical OpenQASM source of the executed circuit |
| \`results.json\` | Full counts, probabilities, expectation values, and truth labels |
| \`reproduce.py\` | Standalone Python 3 verification script that reloads counts and re-checks normalization & hashes |
| \`CITATION.bib\` | Ready-to-paste BibTeX entry referencing the exact run ID and engine version |
| \`README.txt\` | Plain-English instructions for journal reviewers and collaborators |

## 3. Step-by-Step Workflow
1. Run the same Bell or GHZ circuit twice in **Composer** or **Simulators & Noise** (once ideal, once with noise or a different shot count).
2. Open **Jobs & Runs** (\`#/jobs\`), check both runs, and click **Compare selected**.
3. Inspect the pairwise TVD and Hellinger fidelity table.
4. Click into either run's detail drawer and click **Export Repro Bundle (.zip)** to archive a reviewer-ready reproducibility packet.`,
    {
      diagram: 'density_matrix_purity',
      route: 'jobs',
      tryIt: 'Open Jobs & Runs (#/jobs), check two completed runs, click Compare selected to inspect TVD and Hellinger fidelity, then export a Repro Bundle (.zip).',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // B. COMPOSER DYNAMICS & DIRECT IBM HARDWARE (3 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-04-ibm-direct-run',
    'Composer Dynamics & Direct IBM Hardware',
    'Running Directly on IBM Quantum Hardware from Composer, Flow, Notebooks & Mitigation Lab',
    'Think of your IBM API Token as a lab keycard stored safely in Settings: once you swipe it in once, every bench in the building—Composer, Flow Canvas, Notebooks, Comparator, and 3D Lab—can dispatch verified jobs straight to real IBM processors.',
    `## 1. Where You Can Dispatch to IBM Quantum Hardware
You no longer need to copy-paste QASM into an external browser portal or write boilerplate Python to run on IBM Quantum. A unified **\`Run on IBM\`** action is wired directly into six studios:

| Studio | Button / Trigger | What It Sends & Displays |
|---|---|---|
| **Circuit Composer** (\`#/composer\`) | Top toolbar **\`Run on IBM\`** | Compiles your canvas circuit (auto-adding measurements if omitted), runs IBM pre-flight checks, submits via \`/api/v4/ibm/run\`, and renders live hardware counts & histograms inline |
| **Flow Canvas** (\`#/flow\`) | Top toolbar **\`Run on IBM\`** + IBM Quantum blocks | Extracts the active circuit from your visual pipeline, dispatches to IBM, and shows raw vs. cleaned counts |
| **Notebooks** (\`#/notebook\`) | Cell magic **\`%ibm\`** on line 1 of any cell | Dispatches the cell's OpenQASM circuit via the exact same pre-flight dialog and stores hardware results inside the cell output |
| **Cloud Comparator** (\`#/compare\`) | **\`Run on IBM Hardware\`** | After comparing SWAP overhead & fidelity across 7 backends, dispatches directly to IBM |
| **Experiments / Mitigation Lab** (\`#/experiments\`) | **\`Run on IBM\`** | Runs your target circuit on hardware alongside readout/ZNE error mitigation comparisons |
| **3D Quantum Lab** (\`#/quantum3d\`) | **\`Run Calibration Sequence on IBM QPU\`** | Dispatches Ramsey / Hahn spin-echo calibration circuits to probe live hardware coherence |

## 2. Step-by-Step: Adding Your IBM Token in Settings
1. Open **Settings** (\`#/settings\`) and scroll to **IBM Quantum**.
2. Paste your **IBM API Token / Key** (IBM Cloud IAM API key) and optional **Service CRN** (instance identifier). Click **Save**.
3. Your token is saved locally inside \`data/\` (git-ignored), never printed in logs, and exchanged in RAM for short-lived IAM bearer tokens.
4. Click **Test Connection** to list available IBM backends (e.g., Heron/Eagle processors) and queue depths.

## 3. Pre-Flight Safety & Mandatory Output Cleaning
Every hardware dispatch routes through \`src/server/quantum_step.js\` (documented in \`docs/IBM_QUANTUM_STEP.md\`):
- **Pre-flight**: Validates qubit count, gate support, shot limits, and measurement presence before spending QPU seconds.
- **Idempotency & Polling**: Tracks IBM job IDs cleanly so network hiccups never submit duplicate jobs.
- **Output Cleaning & Normalization**: Validates bitstring widths, drops corrupted bitstrings, checks shot drift, and sets \`should_fallback\` if quality gates fail.
- **Offline Safe Fallback**: If no IBM key is entered, clicking \`Run on IBM\` clearly prompts you to add your token in Settings or run on the local noise-calibrated emulator instead.`,
    {
      diagram: 'ibm_pipeline',
      route: 'composer',
      sourceDoc: 'docs/IBM_QUANTUM_STEP.md',
      tryIt: 'Open Settings (#/settings) to view the IBM API Token panel, then open Circuit Composer (#/composer) and click Run on IBM in the top toolbar.',
    },
  ),

  art(
    'upg-05-composer-qasm3-loops',
    'Composer Dynamics & Direct IBM Hardware',
    'Dynamic Circuits in Composer: OpenQASM 3 for-Loops, Inline Wire P(|1⟩) & Dirac Ket Readout',
    'Instead of hand-copying the same gate pattern 16 times across a sheet of music, OpenQASM 3 for-loops act like a musical repeat bar—while inline wire P(|1⟩) meters show the exact brightness of every wire right on the score.',
    `## 1. OpenQASM 3 \`for\` Loop Unrolling & Register Arithmetic
Real-world algorithms (QFT, QAOA layers, Trotter steps, GHZ ladders, and ripple adders) rely on structured loops. Sansqrit Visual's OpenQASM parser (\`src/core/qasm.js\`) natively parses and unrolls **OpenQASM 3 \`for\` loops** with integer ranges, custom strides, explicit index sets, and arithmetic qubit expressions such as \`q[i + 1]\` or \`q[2*i]\`:

\`\`\`qasm
OPENQASM 3.0;
include "stdgates.inc";
qubit[5] q;
h q[0];
for int i in [0:3] {
  cx q[i], q[i + 1];
}
for int k in [0:2:4] {
  rz(pi / 4) q[k];
}
\`\`\`

### Supported Loop Syntax
| Pattern | Example | Unrolled Indices |
|---|---|---|
| Inclusive range \`[a:b]\` | \`for int i in [0:3]\` | \`0, 1, 2, 3\` |
| Stepped range \`[a:step:b]\` | \`for int k in [0:2:6]\` | \`0, 2, 4, 6\` |
| Explicit set \`{...}\` | \`for int j in {0, 2, 3}\` | \`0, 2, 3\` |
| Index arithmetic | \`cx q[i], q[i + 1]\` | Evaluates \`+ - * /\` safely at parse time |

## 2. Quirk-Style Inline Wire \`P(|1⟩)\` Chance Bars
Toggle **\`Wire P(1)\`** in the **Circuit Composer** (\`#/composer\`) toolbar to render compact live probability meters directly along the right end of every qubit wire on the SVG canvas (\`public/app/circuit_canvas.js\`):
- **\`0%\`**: Pure \`|0⟩\` (dark/empty bar).
- **\`50%\`**: Equal superposition or maximally entangled Bell/GHZ qubit (half-filled bar).
- **\`100%\`**: Deterministic \`|1⟩\` (full bright bar).

## 3. Quick Textbook Presets & Live Dirac Ket Algebra
- **Quick Textbook Presets** (\`Load preset…\` dropdown): Instantly load canonical circuits (**Bell Pair \`|Φ+⟩\`**, **GHZ-3**, **W-3**, **Deutsch–Jozsa**, **Grover 2q**, **QFT-3**, **Teleportation**, **3-Qubit Bit-Flip QEC**) without leaving Composer.
- **Dirac Ket Algebra Readout**: In the **Inspect** panel, Composer prints the normalized algebraic state directly in bra-ket notation, for example:
$$|\\psi\\rangle = 0.7071\\,|000\\rangle + 0.7071\\,|111\\rangle$$
  suppressing near-zero terms (\`|α| < 10⁻⁶\`) so phase signs (\`+\`, \`-\`, \`i\`) remain effortless to read during step-through debugging.`,
    {
      diagram: 'gates_gallery',
      route: 'composer',
      tryIt: 'Open Circuit Composer (#/composer), choose "GHZ-3" from Load preset…, toggle Wire P(1) on, and open the Code tab to test an OpenQASM 3 for-loop.',
    },
  ),

  art(
    'upg-06-composer-noise-zx',
    'Composer Dynamics & Direct IBM Hardware',
    'Live Noisy Density-Matrix Preview, Parametric Sliders & ZX-Calculus Simplification',
    'Live noisy preview lets you see hardware decoherence as you drag each gate—just like previewing a photograph under real stage lighting—while ZX-calculus acts like an algebraic origami tool that folds redundant gates away without changing the math.',
    `## 1. Live Noisy Density-Matrix Preview in Composer
Textbook simulators hide hardware imperfections until you switch to a separate noise studio. In **Circuit Composer** (\`#/composer\`), the toolbar selector **\`Live: Ideal\`** lets you switch live simulation immediately to realistic Kraus noise channels backed by \`src/core/sim_density.js\`:

| Preview Mode | Physical Noise Channel | Live Metrics Reported |
|---|---|---|
| **\`Live: Ideal\`** | Exact pure statevector \`|\\psi\\rangle\` | Exact probabilities, Dirac ket, purity \`1.000\` |
| **\`Live Noise: Light\`** | Low depolarizing + \`T₁/T₂\` damping (2026 flagship QPU scale) | Noisy \`diag(ρ)\`, state purity \`\\mathrm{Tr}(ρ²)\`, mixed Bloch radii |
| **\`Live Noise: Medium\`** | Typical NISQ 1Q/2Q depolarizing + thermal relaxation | Visual drop in Bell/GHZ fidelity & purity |
| **\`Live Noise: Heavy\`** | High-decoherence stress test | Rapid Bloch shrinking toward maximally mixed center \`I/2\` |

For any noisy run, Composer computes \`diagonalProbabilities(ρ)\`, exact purity \`\\mathrm{Tr}(ρ²)\`, and per-qubit reduced Bloch vectors \`(⟨X⟩, ⟨Y⟩, ⟨Z⟩)\` live as you add or move gates.

## 2. Inline Parametric Angle Sliders
Whenever your circuit includes parameterized rotation gates (\`RX(θ)\`, \`RY(φ)\`, \`RZ(λ)\`, \`CP(θ)\`, \`RZZ(γ)\`), Composer renders **live inline sliders** directly alongside the circuit so you can sweep angles continuously from \`0\` to \`2π\` and watch Bloch vectors, wire \`P(|1⟩)\` bars, and ket amplitudes rotate in real time.

## 3. One-Click ZX-Calculus Circuit Simplification
Deep hand-built circuits often contain hidden gate cancellations—such as \`H·Z·H = X\`, redundant \`T·T† = I\`, or phase gadgets that merge cleanly.
1. Build or load a circuit with redundant Clifford+T gates in **Circuit Composer**.
2. Click **\`More → Simplify with ZX-calculus…\`**.
3. Sansqrit Visual invokes \`zx.simplify()\` (\`src/core/zx.js\`), converts the circuit to a ZX-diagram, applies spider-fusion, color-change, and identity-removal rewrite rules, extracts the reduced circuit, and verifies unitary equivalence (\`verification.equal === true\`).
4. Review the before/after gate-count and T-count summary and apply the simplified circuit directly to your canvas.`,
    {
      diagram: 'noise_zne',
      route: 'composer',
      tryIt: 'Open Circuit Composer (#/composer), load Bell Pair |Φ+⟩, switch Live: Ideal to Live Noise: Light to inspect purity Tr(ρ²), then try More → Simplify with ZX-calculus….',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // C. NOTEBOOKS & OFFLINE MATH (2 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-07-jupyter-ipynb-widgets',
    'Notebooks & Offline Math',
    'Two-Way Jupyter (.ipynb) Interop, %ibm Magic, Interactive Widgets & Stale-Cell Tracking',
    'Your notebooks now speak native Jupyter fluently—you can open any collaborator’s .ipynb file directly, attach interactive slider knobs with a single comment line, dispatch cells straight to IBM hardware with %ibm, and immediately spot stale downstream cells whenever you edit an earlier step.',
    `## 1. Two-Way Jupyter \`.ipynb\` (nbformat 4.5) Support
Sansqrit Visual's native notebook converter (\`src/core/ipynb.js\`) provides lossless two-way conversion between standard **Jupyter Notebook (\`.ipynb\`, nbformat 4.5)** files and Sansqrit notebooks (\`.sqnb\`):
- **Direct Open & Save**: Click any \`.ipynb\` file in **Workspace** (\`#/workspace\`) or use **Import \`.ipynb\`** inside **Notebooks** (\`#/notebook\`) to edit and run cells immediately. Saving writes valid nbformat 4.5 JSON back to disk.
- **Export as Jupyter (\`.ipynb\`)**: Open **More actions → Export as Jupyter (\`.ipynb\`)** in any \`.sqnb\` notebook to share with colleagues running JupyterLab, VS Code, or Google Colab.
- **Multi-Language Preservation**: Markdown cells, Python cells, OpenQASM cells (\`%%qasm\`), stream outputs, execution counts, and embedded charts/tables map cleanly in both directions.

## 2. \`%ibm\` Hardware Cell Magic
Start any code cell with \`%ibm\` followed by an OpenQASM circuit to dispatch that cell straight to IBM Quantum hardware using the exact same pre-flight verification dialog as Composer:

\`\`\`qasm
%ibm
OPENQASM 3.0;
include "stdgates.inc";
qubit[2] q;
bit[2] c;
h q[0];
cx q[0], q[1];
c = measure q;
\`\`\`

## 3. Interactive \`# @param\` Sliders (Zero External Libraries)
Declare interactive notebook widgets using simple comment annotations—no \`ipywidgets\` installation needed:

\`\`\`python
# @param theta 0 6.283 1.571
# @param shots 128 4096 1024
import math
print(f"P(|1>) = {math.sin(theta / 2)**2:.4f} over {int(shots)} shots")
\`\`\`

As soon as Sansqrit detects \`# @param name min max default\`, a live slider toolbar renders above the cell editor. Dragging any slider substitutes the updated value and re-executes the cell automatically.

## 4. Reactive Downstream \`Stale\` Tracking
Classic notebooks suffer from hidden out-of-order execution bugs when you edit Cell 1 without re-running Cells 2–5. Whenever you edit a previously executed code cell in Sansqrit Visual:
1. All downstream executed code cells automatically receive an amber **\`Stale\`** badge.
2. A **\`Run stale (N)\`** button appears in the notebook toolbar.
3. Click **\`Run stale\`** to re-execute only the out-of-date downstream chain in exact top-to-bottom order.`,
    {
      diagram: 'flow_pipeline',
      route: 'notebook',
      tryIt: 'Open Notebooks (#/notebook), open Welcome.sqnb, add a cell with "# @param theta 0 6.28 1.57", drag the slider, and try More actions → Export as Jupyter (.ipynb).',
    },
  ),

  art(
    'upg-08-offline-latex-math',
    'Notebooks & Offline Math',
    'Zero-Dependency Offline LaTeX Math Rendering in Notebooks and Tutorials',
    'Think of the offline math engine as a built-in typesetter living right inside your browser—turning raw TeX formulas into crisp fractions, matrices, integrals, and Dirac kets even on an airplane with Wi-Fi switched off.',
    `## 1. Pure-JS Offline LaTeX Typesetting (\`src/core/math_render.js\`)
Quantum physics and chemistry notes are full of equations—Hamiltonians, Bloch vectors, density matrices, and error thresholds. Because Sansqrit Visual guarantees **zero npm packages and zero external CDNs**, loading remote MathJax or KaTeX scripts would violate offline privacy.

Instead, \`src/core/math_render.js\` implements a fast, HTML-escaped, zero-dependency LaTeX math engine wired directly into \`markdown()\` in \`public/app/ui.js\`. Every Markdown cell in **Notebooks** (\`#/notebook\`) and every article in **Tutorials** (\`#/learn\`) automatically renders both inline \`$...$\` and display \`$$...$$\` equations.

## 2. Supported LaTeX Constructs & Live Examples
| LaTeX Input | Rendered Output | Common Quantum Use |
|---|---|---|
| \`$\\alpha\|0\\rangle + \\beta\|1\\rangle$\` | $\\alpha|0\\rangle + \\beta|1\\rangle$ | Superposition statevector |
| \`$\\frac{1}{\\sqrt{2}}(\|00\\rangle + \|11\\rangle)$\` | $\\frac{1}{\\sqrt{2}}(|00\\rangle + |11\\rangle)$ | Normalized Bell state |
| \`$\\langle \\psi \| H \| \\psi \\rangle \\ge E_0$\` | $\\langle \\psi | H | \\psi \\rangle \\ge E_0$ | Variational principle (VQE) |
| \`$\\sum_{k} E_k \\rho E_k^\\dagger$\` | $\\sum_{k} E_k \\rho E_k^\\dagger$ | Kraus noisy quantum channel |
| \`$\\mathrm{Tr}(\\rho^2) \\le 1$\` | $\\mathrm{Tr}(\\rho^2) \\le 1$ | State purity bound |

Display equations using \`$$...$$\` support multi-row matrices (\`\\begin{pmatrix} ... \\end{pmatrix}\`), superscripts/subscripts, Greek symbols (\`\\alpha\`–\`\\Omega\`), Dirac notation (\`\\ket\`, \`\\bra\`, \`\\braket\`), square roots (\`\\sqrt{...}\`), and stacked fractions:

$$H = \\frac{1}{\\sqrt{2}} \\begin{pmatrix} 1 & 1 \\\\ 1 & -1 \\end{pmatrix}, \\qquad U(t) = e^{-i H t / \\hbar}$$

## 3. Code Spans & Literal Dollar Safety
The parser respects Markdown safety boundaries strictly:
- Text inside backticks (\`code\`) or fenced code blocks is **never** misinterpreted as math, so shell variables like \`$HOME\` or \`$LASTEXITCODE\` render literally.
- Escaped currency signs (\`\\$100\`) render as a plain dollar symbol \`$100\` without opening math mode.
- Every symbol is HTML-escaped before layout markup is emitted, preventing XSS injection.`,
    {
      diagram: 'schrodinger_evolution',
      route: 'notebook',
      tryIt: 'Open any Notebook (#/notebook), insert a Markdown cell containing "$$|\\Phi^+\\rangle = \\frac{1}{\\sqrt{2}}(|00\\rangle + |11\\rangle)$$", and press Shift+Enter to see it typeset offline.',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // D. CALIBRATION, DYNAMICAL DECOUPLING & MULTI-THREAD RUST (2 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-09-ibm-calib-dd',
    'Calibration, Dynamical Decoupling & Native Multi-Threading',
    'Live IBM Calibration Import, Reference QPU Snapshots & Exact XY4/CPMG Dynamical Decoupling',
    'Dynamical decoupling works like periodically flipping a spinning ice skater 180 degrees while a steady crosswind blows: the drift from the first half cancels the drift from the second half, while your intended quantum gate remains mathematically untouched.',
    `## 1. Live Hardware Calibration Parser & Reference Snapshots
Real quantum processors drift daily in \`T₁\`, \`T₂\`, readout assignment error, and two-qubit (\`ECR\`/\`CZ\`) error rates. \`src/core/calibration_dd.js\` and \`GET /api/v4/ibm/backend/:name/properties\` convert live IBM Quantum backend property payloads directly into physically grounded simulator noise models:
- **Live IBM Calibration Import**: When an IBM token is saved in Settings, pull the current median \`T₁ (µs)\`, \`T₂ (µs)\`, 1Q/2Q gate errors, and readout error for any chosen backend directly inside **Transpiler** (\`#/transpiler\`) or **Simulators & Noise** (\`#/simulators\`).
- **Built-In Offline Reference Snapshots**: Compare circuits offline against four benchmark hardware regimes without needing a cloud account:
  - \`IBM Heron r2\` (156q heavy-hex tunable coupler, median \`CZ ~ 0.28%\`)
  - \`IBM Eagle r3\` (127q heavy-hex fixed coupler, median \`ECR ~ 0.78%\`)
  - \`Quantinuum H2-1\` (56q all-to-all trapped ion, \`2Q ~ 0.14%\`)
  - \`QuEra Neutral-Atom\` (256q reconfigurable Rydberg array)

## 2. Exact-Identity Dynamical Decoupling (XY4, CPMG, YY)
While one pair of qubits executes a long two-qubit entangling gate, spectator qubits sit idle and accumulate low-frequency \`Z\` dephasing noise. Inserting a **Dynamical Decoupling (DD)** sequence on idle wires refocuses that drift while evaluating to the exact identity unitary \`I\` (up to global phase):

| Sequence | Pulse Pattern on Idle Slots | Identity Check | Best Noise Suppressed |
|---|---|---|---|
| **\`CPMG\`** | \`X — X\` | $X^2 = I$ | Pure \`Z\` frequency drift |
| **\`YY\`** | \`Y — Y\` | $Y^2 = I$ | Orthogonal axis drift |
| **\`XY4\`** | \`X — Y — X — Y\` | $XYXY = -I \\equiv I$ | Arbitrary-axis 1Q dephasing + pulse-angle errors |

## 3. Step-by-Step in Transpiler & Simulators
1. Open **Transpiler** (\`#/transpiler\`) and load or import a multi-qubit circuit.
2. Scroll to the **Live IBM Calibration & Dynamical Decoupling** card.
3. Choose **\`XY4\`** (or **\`CPMG\`**), click **Apply DD Pass**, and inspect the added decoupling gates on idle slots alongside the unitary-equivalence verification badge.
4. Open **Simulators & Noise → Noise** (\`#/simulators\`), load a reference QPU snapshot or click **Import Live IBM Calibration**, and compare noisy fidelities before vs. after DD.`,
    {
      diagram: 'decoherence_t1t2',
      route: 'transpiler',
      tryIt: 'Open Transpiler (#/transpiler) to apply an XY4 Dynamical Decoupling pass, then open Simulators & Noise (#/simulators) → Noise tab to load the IBM Heron r2 snapshot.',
    },
  ),

  art(
    'upg-10-qir-multithread-rust',
    'Calibration, Dynamical Decoupling & Native Multi-Threading',
    'Exporting LLVM QIR (.ll) and Running on the Multi-Thread Native Rust Engine',
    'QIR (.ll) is the universal LLVM blueprint that compilers from Microsoft, Quantinuum, and Rigetti understand—while the Multi-Thread Rust button hands your circuit to all CPU cores at once for near-instant exact simulation.',
    `## 1. Downloading Verified Quantum Intermediate Representation (QIR \`.ll\`)
Quantum Intermediate Representation (**QIR**) lowers quantum circuits into standard **LLVM IR** (\`.ll\`) so classical control flow, arithmetic, and hardware-specific target profiles (Base Profile / Adaptive Profile) compile through the LLVM toolchain.

In **Transpiler** (\`#/transpiler\`):
1. Click **\`Lower to QIR\`** to translate your routed circuit into valid QIR LLVM IR declarations (\`%Qubit*\`, \`%Result*\`, \`__quantum__qis__*\`, \`__quantum__rt__*\`).
2. Inspect the generated IR directly in the viewer.
3. Click **\`Download QIR (.ll)\`** to save a ready-to-compile \`.ll\` file for downstream LLVM/QIR tooling or Azure Quantum submission.

## 2. Multi-Thread Native Rust Engine Execution
Inside **Simulators & Noise** (\`#/simulators\`), browser JavaScript runs single-threaded for fast interactive previews up to ~16–18 qubits. For wider or deeper exact circuits, click **\`Run on Multi-Thread Rust Engine\`** in the **Run** tab.

### How \`sqv-engine\` Scales Across CPU Cores (Zero Crates)
\`rust/src/sim.rs\` uses Rust's standard library \`std::thread::scope\` (up to 16 worker threads, zero external crates like \`rayon\`) to partition the $2^n$ complex amplitude vector across physical CPU cores:
- **Zero-copy slice splitting**: Single- and two-qubit gate butterflies run in parallel chunks across threads.
- **Bit-for-bit parity**: Uses the same IEEE-754 \`f64\` arithmetic and Qiskit little-endian qubit ordering as browser JS.
- **Exact wall-clock timing**: Returns exact probabilities, statevector summary, thread-backed execution milliseconds, and an explicit \`exact\` truth label.

## 3. When to Pick Each Simulator Engine
| Circuit Profile | Recommended Engine | Why |
|---|---|---|
| 1–16 qubits, quick live edits | Browser JS Statevector | Instant sub-millisecond updates inside Composer |
| 17–26 qubits, general non-Clifford | **Multi-Thread Rust Engine** | Parallel \`std::thread::scope\` across CPU cores |
| Up to 4,096 qubits, Clifford (\`H, S, CX\`) | Stabilizer (Chp / Tableau) | Polynomial $O(n^2)$ time & memory |
| 20–100 qubits, shallow 1D entanglement | Matrix Product State (MPS) | Bounded bond dimension $\\chi$ with truncation error reported |`,
    {
      diagram: 'matrix_engine',
      route: 'simulators',
      tryIt: 'Open Transpiler (#/transpiler) → Lower to QIR → Download QIR (.ll), then open Simulators & Noise (#/simulators) and click Run on Multi-Thread Rust Engine.',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // E. FAULT-TOLERANT QEC & RESOURCE ESTIMATION (2 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-11-qldpc-bposd-dem',
    'Fault-Tolerant QEC & Resource Estimation',
    'IBM Bivariate Bicycle qLDPC (Gross [[144,12,12]]), Min-Sum BP+OSD-0 & 2D+t Spacetime DEM',
    'Surface codes guard 1 logical qubit with a large square grid of helpers; Bivariate Bicycle qLDPC codes weave sparse long-range checks like a woven basket so 144 physical qubits can protect 12 logical qubits at once with 10× less overhead.',
    `## 1. Exact IBM Bivariate Bicycle (BB) qLDPC Codes
Traditional rotated surface codes encode only $k = 1$ logical qubit per patch. Breakthrough **Bivariate Bicycle (BB) quantum LDPC codes** (Bravyi et al., *Nature* 2024) define CSS parity-check matrices from bivariate group-algebra polynomials $A(x, y)$ and $B(x, y)$ over $\\mathbb{Z}_\\ell \\times \\mathbb{Z}_m$:

$$H_X = [A \\mid B], \\qquad H_Z = [B^T \\mid A^T], \\qquad H_X H_Z^T = AB + BA = 0 \\pmod{2}$$

In **Error Correction (QEC)** (\`#/qec\`) → **\`qLDPC · BP+OSD · Spacetime DEM\`** (\`src/core/qec_advanced.js\`), Sansqrit Visual constructs all four canonical BB codes from exact polynomials and verifies $H_X H_Z^T = 0 \\pmod 2$ plus exact GF(2) rank $k = n - \\mathrm{rank}(H_X) - \\mathrm{rank}(H_Z)$ live:

| Code Name | Parameters \`[[n, k, d]]\` | Torus \`(\\ell, m)\` | Check Weight | Encoding Rate \`k/n\` |
|---|---|---|---|---|
| **BB-72** | \`[[72, 12, 6]]\` | \`(6, 6)\` | 6 | \`16.7%\` |
| **BB-90** | \`[[90, 8, 10]]\` | \`(15, 3)\` | 6 | \`8.9%\` |
| **BB-108** | \`[[108, 8, 10]]\` | \`(9, 6)\` | 6 | \`7.4%\` |
| **IBM Gross Code** | \`[[144, 12, 12]]\` | \`(12, 6)\` | 6 | \`8.3%\` (~10× better than d=12 surface code) |

## 2. Min-Sum Belief Propagation + OSD-0 Decoder
Standard Minimum-Weight Perfect Matching (MWPM) cannot decode weight-6 qLDPC hypergraphs because a single physical error triggers up to 3 checks simultaneously. Sansqrit Visual implements a real two-stage **Min-Sum BP + Ordered Statistics Decoding (OSD-0)** solver:
1. **Normalized Min-Sum Belief Propagation**: Passes log-likelihood ratio (LLR) messages iteratively between variable (qubit) and check (stabilizer) nodes to estimate posterior error probabilities.
2. **OSD-0 Post-Processing**: Whenever BP stalls on degenerate trapped syndromes, columns of $H$ are sorted from highest to lowest BP error likelihood, Gaussian elimination over GF(2) selects an independent basis of reliable bits, and exact back-substitution guarantees a valid syndrome-satisfying correction $\\hat{e}$ ($H \\hat{e} = s \\pmod 2$).

## 3. Interactive 2D+t Spacetime Detector Error Model (DEM)
In real fault-tolerant circuits, measurement ancillas fail too, so detectors are XOR differences across consecutive syndrome rounds: $D_{i,t} = m_{i,t} \\oplus m_{i,t-1}$. Switch to the **Spacetime DEM** panel to visualize space-like data edges, time-like measurement edges, and diagonal hook errors across rounds $t = 1 \\dots d$, and download standard **Stim-compatible \`.dem\`** text for external decoders.`,
    {
      diagram: 'qec_surface_patch',
      route: 'qec',
      tryIt: 'Open Error Correction (#/qec), click the "qLDPC · BP+OSD · Spacetime DEM" tab, select IBM Gross [[144,12,12]] to inspect exact CSS verification, and test the BP+OSD-0 decoder.',
    },
  ),

  art(
    'upg-12-estimator-milestones',
    'Fault-Tolerant QEC & Resource Estimation',
    'Fault-Tolerant Milestones (RSA-2048, FeMoCo, Hubbard, AES-128), qLDPC/Cat Schemes & Magic State Cultivation',
    'Think of the Resource Estimator as a civil engineer’s bridge calculator: enter the algorithm you want to cross, pick your concrete (surface code, qLDPC, or cat qubits) and steel beams (magic state cultivation), and read off the exact qubit count and runtime.',
    `## 1. Famous Industry Fault-Tolerant Milestones
Students and executives frequently ask: *"How many physical qubits and how many hours does a real fault-tolerant application actually take?"* In **Resource Estimator** (\`#/estimator\`), one-click **Milestone Presets** load published benchmark T-counts and logical widths directly:

| Milestone Preset | Logical Qubits | Non-Clifford T / Toffoli Scale | Scientific / Security Significance |
|---|---:|---:|---|
| **Shor RSA-2048 Factoring** | ~4,098 | $\\sim 2.7 \\times 10^9$ Toffolis | Benchmark driving NIST Post-Quantum Cryptography migration |
| **FeMoCo Nitrogenase** | ~152 | $\\sim 10^{10}$ T-equivalent | Biological nitrogen fixation & green fertilizer catalysis |
| **2D Fermi–Hubbard 10×10** | ~200 | $\\sim 10^8$ T-gates | High-temperature superconductivity condensed-matter phase diagram |
| **Grover AES-128 Key Search** | ~2,953 | $\\sim 10^{20}+$ depth-bounded | Symmetric key-size resilience vs. quadratic quantum search |

## 2. Comparing Four Hardware QEC Architectures
\`src/core/resource.js\` models four distinct fault-tolerant architectures side by side:
- **Rotated Surface Code** (\`surface\`): Nearest-neighbor 2D superconducting grid ($2d^2$ physical qubits per logical qubit).
- **Color Code** (\`color\`): Transversal Clifford gates with compact lattice footprint.
- **Bivariate Bicycle qLDPC** (\`qldpc_bb\`): High-rate 12-logical-per-144-physical block encoding (~8–10× memory reduction).
- **Dissipative Cat Qubits** (\`cat_qubit\`): Biased-noise bosonic qubits suppressing bit-flips exponentially so 1D repetition + thin outer code suffices.

## 3. Magic State Cultivation (2024–2026) Toggle
Classical 15-to-1 magic state distillation factories historically consumed **50–80%** of total physical qubits in FTQC blueprints. Toggle **\`Compare vs Gidney Magic State Cultivation\`** in **Resource Estimator** to quantify how post-selected direct state cultivation at physical error rates $p \\le 10^{-3}$ shrinks T-factory footprint by roughly **~10×** and displays the resulting physical-qubit savings immediately.`,
    {
      diagram: 'fault_tolerant_stack',
      route: 'estimator',
      tryIt: 'Open Resource Estimator (#/estimator), click "FeMoCo Nitrogenase" or "Shor RSA-2048", switch between Surface Code and qLDPC, and toggle Magic State Cultivation.',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // F. RESEARCH CHEMISTRY, PULSES, RYDBERG, QML & PQC (3 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-13-chemistry-sqd-fcidump',
    'Research Chemistry, Pulses, Rydberg, QML & PQC',
    'Research Quantum Chemistry: IBM SQD Configuration Recovery, FCIDUMP I/O & Z₂ Tapering',
    'Sample-Based Quantum Diagonalization (SQD) uses the quantum computer as a scout to spot the most important electron configurations—then a classical diagonalizer cleans away noise-corrupted bitstrings and solves the exact Schrödinger energy inside that compact subspace.',
    `## 1. Why SQD Matters in Modern Quantum Chemistry (2024–2026)
Pure VQE struggles on noisy hardware because measuring thousands of Pauli terms repeatedly demands millions of shots and high-precision ansatz optimization. **Sample-Based Quantum Diagonalization (SQD)**—pioneered for chemistry on utility-scale processors—flips the workflow:
1. Sample computational-basis bitstrings $|\\mathbf{x}\\rangle$ (representing Slater determinants of spin-up $\\alpha$ and spin-down $\\beta$ electron occupations) from a quantum ansatz circuit.
2. **Self-Consistent Configuration Recovery**: Real hardware bit-flips break electron particle-number conservation ($N_\\alpha, N_\\beta$). SQD compares each noisy bitstring against average orbital occupancies $n_i$, probabilistically flips mismatched bits back to the exact $(N_\\alpha, N_\\beta)$ particle sector, and iterates until occupancies converge!
3. **Subspace Exact Projection**: Build the exact Hamiltonian matrix $H_{IJ} = \\langle D_I | \\hat{H} | D_J \\rangle$ via the **Slater–Condon rules** over the recovered determinant subspace and diagonalize via exact Jacobi eigensolution.

## 2. Standard \`FCIDUMP\` Import/Export & $Z_2$ Symmetry Tapering
Inside **Chemistry** (\`#/chemistry\`) → **\`SQD & FCIDUMP (Research)\`** (\`src/core/chemistry_advanced.js\`):
- **Paste or Load \`FCIDUMP\`**: Reads standard Molpro / PySCF / Psi4 \`&FCI NORB=..., NELEC=..., MS2=... / &END\` one-electron ($h_{pq}$), two-electron ($(pq|rs)$), and nuclear repulsion ($E_{\\text{nuc}}$) integrals.
- **Built-In Verified Benchmarks**:
  - \`H₂ (STO-3G, 2 orbitals / 4 qubits)\` — Exact FCI \`-1.13727 Ha\`
  - \`H₂ (6-31G, 4 spatial orbitals / 8 qubits)\` — Exact FCI \`-1.17108 Ha\`
  - \`LiH active space (4 spatial orbitals / 8 qubits)\`
- **$Z_2$ Parity Tapering**: Exploits $\\alpha$- and $\\beta$-electron parity conservation to automatically reduce required qubit count by 2 qubits (e.g., \`8q → 6q\`) with zero accuracy loss.

## 3. Step-by-Step: Recovering Chemical Accuracy Under 8% Noise
1. Open **Chemistry** (\`#/chemistry\`) and click the **\`SQD & FCIDUMP (Research)\`** tab.
2. Choose **\`H₂ (6-31G, 4 spatial orbitals / 8 qubits)\`**, keep simulated hardware bit-flip noise at \`8%\`, and click **Run SQD Configuration Recovery & Diagonalize**.
3. Observe how only ~58% of raw noisy bitstrings originally conserve electron count—yet self-consistent recovery reconstructs the dominant Slater determinants and converges within a few milli-Hartree of exact FCI!`,
    {
      diagram: 'vqe_valley',
      route: 'chemistry',
      tryIt: 'Open Chemistry (#/chemistry) → SQD & FCIDUMP (Research), run H₂ (6-31G) with 8% bit-flip noise, and compare HF, SQD recovered energy, and Exact FCI.',
    },
  ),

  art(
    'upg-14-pulses-rydberg-chevron',
    'Research Chemistry, Pulses, Rydberg, QML & PQC',
    'Two-Qubit Entangling Pulses (9-Level CR/CZ), 2D Rb-87 Rydberg Arrays & Rabi Chevrons',
    'Zooming past abstract gate boxes reveals real microwave fields nudging three-level superconducting transmons and laser beams locking neighboring rubidium atoms in a Rydberg blockade dance.',
    `## 1. 9-Level Two-Transmon Entangling Pulses (\`CR\` & \`CZ\`)
Real superconducting transmons are not ideal two-level qubits—they are weakly anharmonic oscillators with a leakage level \`|2⟩\` lying roughly \`α / 2π ≈ -300 MHz\` below the \`|0⟩ ↔ |1⟩\` transition. A two-transmon pair therefore lives in a **$3 \\times 3 = 9$-dimensional Hilbert space** \`{|00⟩, |01⟩, |02⟩, |10⟩, |11⟩, |12⟩, |20⟩, |21⟩, |22⟩}\`.

In **Dynamics & Pulse** (\`#/dynamics\`) → **\`2Q Entangling Pulses (CR/CZ)\`** (\`src/core/dynamics_advanced.js\`):
- Simulate **Cross-Resonance (\`CR\`)** echoed microwave drives or **Flux-Tunable \`CZ\`** adiabatic pulses with configurable coupling $J$, anharmonicity $\\alpha_1, \\alpha_2$, static $ZZ$ crosstalk $\\zeta_{ZZ}$, and DRAG leakage suppression.
- Track exact **computational population**, **leakage to \`|02⟩/|20⟩/|12⟩/|21⟩/|22⟩\`**, entangling Bell fidelity, and export an **OpenQASM 3 \`defcal\`** pulse calibration snippet.

## 2. 2D Neutral-Atom Rb-87 Rydberg Array Simulator
Neutral-atom processors (QuEra, Pasqal, Atom Computing) trap individual Rubidium-87 atoms in programmable 2D optical tweezers governed by the analog Rydberg Hamiltonian:

$$\\frac{H}{\\hbar} = \\frac{\\Omega}{2} \\sum_i \\sigma_x^{(i)} - \\Delta \\sum_i n_i + \\sum_{i < j} \\frac{C_6}{\\lVert \\mathbf{r}_i - \\mathbf{r}_j \\rVert^6}\\, n_i n_j$$

Inside **Dynamics & Pulse** → **\`2D Rydberg Atom Array\`**:
- Uses an **unconditionally stable, exact-unitary 2nd-order Strang split-operator** propagator (remaining strictly norm-preserving even at tight $4\\,\\mu\\text{m}$ spacing where $V_{ij} > 200\\,\\text{MHz}$!).
- Computes the exact **Rydberg Blockade Radius** $R_b = (C_6 / \\Omega)^{1/6}$, maps every blockaded atom pair ($\\lVert \\mathbf{r}_i - \\mathbf{r}_j \\rVert < R_b$) on a live 2D lattice plot, and verifies suppression of double-excited \`|rr⟩\` states (used for Maximum Independent Set & native multi-qubit \`CCZ\` gates).

## 3. 2D Rabi Chevron Spectroscopy Heatmap
In the single-qubit pulse lab, click **\`Compute 2D Rabi Chevron\`** to sweep both laser/microwave detuning $\\Delta$ and pulse duration $t$, producing the classic hardware calibration chevron pattern whose central symmetry axis pinpoints exact qubit resonance frequency $\\omega_{01}$.`,
    {
      diagram: 'rabi_oscillation',
      route: 'dynamics',
      tryIt: 'Open Dynamics & Pulse (#/dynamics), test "2Q Entangling Pulses (CR/CZ)" to inspect |2⟩ leakage, then switch to "2D Rydberg Atom Array" and run the 5-atom Rb-87 blockade evolution.',
    },
  ),

  art(
    'upg-15-qml-barren-pqc-dsa',
    'Research Chemistry, Pulses, Rydberg, QML & PQC',
    'QML Barren Plateau Variance Scaling and NIST Post-Quantum Signatures (ML-DSA & SLH-DSA)',
    'A barren plateau is like trying to walk downhill across a flat salt desert in pitch darkness—your compass needle barely twitches as qubits grow; meanwhile ML-DSA and SLH-DSA are the newly standardized quantum-safe wax seals proving digital messages and software updates are authentic.',
    `## 1. Diagnosing Barren Plateaus in Quantum Machine Learning (\`#/qml\`)
One of the most important scientific results in Quantum Machine Learning is the **Barren Plateau theorem**: for deep hardware-efficient variational circuits with global cost functions, the variance of parameter gradients shrinks exponentially with qubit count $n$:

$$\\mathrm{Var}\\!\\left[ \\frac{\\partial C(\\boldsymbol{\\theta})}{\\partial \\theta_k} \\right] \\propto 2^{-\\alpha n}$$

Inside **Machine Learning** (\`#/qml\`), the **Barren Plateau Variance Scaling Analyzer** uses exact parameter-shift gradients across random parameter samples for $n = 2, 3, 4, \\dots$ qubits to compare:
- **Global Cost Function** ($O = |0\\cdots 0\\rangle\\langle 0\\cdots 0|$): Exhibits rapid exponential gradient collapse as depth and width grow.
- **Local Cost Function** ($O = \\frac{1}{n}\\sum_i Z_i$): Preserves trainable gradient variance in shallow circuits, demonstrating concretely why ansatz expressibility and locality govern trainability.

## 2. NIST Post-Quantum Digital Signatures: ML-DSA (FIPS 204) & SLH-DSA (FIPS 205)
Key exchange (**ML-KEM / FIPS 203**) protects confidentiality, while **digital signatures** protect software releases, TLS certificates, code commits, and financial transactions against Shor's algorithm forging RSA/ECDSA signatures.

In **PQC & CBOM Lab** (\`#/pqc\`) → **\`ML-DSA & SLH-DSA Signatures\`**, inspect and benchmark both NIST-standardized signature families side by side:

| Standard | Algorithm Family | Security Basis | Public Key | Signature Size | Best Use Case |
|---|---|---|---|---|---|
| **ML-DSA-44 / 65 / 87** | Lattice (Module-LWE / Dilithium, FIPS 204) | Structured lattice hardness | 1.3–2.6 KB | 2.4–4.6 KB | Fast general-purpose TLS, APIs, JWTs, code signing |
| **SLH-DSA-128s / 128f / 256s** | Stateless Hash-Based (SPHINCS+, FIPS 205) | Pure cryptographic hash preimage/collision (SHA-2 / SHAKE) | 32–64 B | 7.9–29.8 KB | Ultra-conservative root CAs & firmware signing (zero lattice assumptions) |

Test key generation, signing, verification, and tamper-rejection simulations directly in the tab, and cross-reference findings with your repository's **CBOM** inventory.`,
    {
      diagram: 'pqc_shield',
      route: 'pqc',
      tryIt: 'Open Machine Learning (#/qml) to run the Barren Plateau scaling sweep, then open PQC & CBOM Lab (#/pqc) → ML-DSA & SLH-DSA Signatures.',
    },
  ),

  // ═══════════════════════════════════════════════════════════════════════════
  // G. MULTI-CLOUD QPUS, DFT VOLUMETRICS & AUTOMATION (3 articles)
  // ═══════════════════════════════════════════════════════════════════════════
  art(
    'upg-16-multicloud-qpu-hub',
    'Multi-Cloud QPUs, DFT Volumetrics & Automation',
    'Multi-Cloud QPU Hub: Connecting IonQ, AWS Braket, Azure Quantum & QuEra Safely',
    'Think of the Multi-Cloud QPU Hub as a universal power adapter for quantum hardware: design your circuit once in Sansqrit Visual, compare its SWAP overhead and cost across topologies, and translate it cleanly into IonQ JSON or OpenQASM 3 for any cloud backend you configure.',
    `## 1. Unified Opt-In Multi-Cloud QPU Adapters
Beyond IBM Quantum, research teams routinely benchmark across trapped ions, neutral atoms, and cloud brokers. \`src/server/cloud_providers.js\` exposes a clean, opt-in REST layer mounted at \`/api/v4/cloud/*\` supporting four additional ecosystems:

| Provider | Target Hardware Families | Native Circuit Translation | Auth Pattern |
|---|---|---|---|
| **IonQ (API v0.3)** | IonQ Aria, Forte, Harmony (all-to-all trapped ions) | Direct IonQ JSON gate array (\`h, x, y, z, rx, ry, rz, cnot, swap\`) + decimal-key bitstring decoding | Opt-in IonQ API Key |
| **AWS Braket** | IonQ, IQM, Rigetti, QuEra via Amazon Braket | Canonical OpenQASM 3.0 submission envelope | Opt-in Braket Region + Credentials / ARN |
| **Azure Quantum** | Quantinuum H-Series, IonQ, PASQAL, Rigetti | OpenQASM 3.0 & QIR LLVM IR target profiles | Opt-in Workspace URI + Bearer / SAS |
| **QuEra** | Aquila 256-qubit neutral-atom Rydberg array | Analog AHS / Rydberg geometry & pulse schedule | Opt-in QuEra / Braket Credentials |

## 2. Managing Credentials Safely in Settings
1. Open **Settings** (\`#/settings\`) and scroll to **Multi-Cloud QPU Accounts**.
2. Enter keys only for providers you actively own (all fields are optional—nothing transmits without your explicit action).
3. Saved keys are **masked** immediately in API responses (showing only prefix/suffix hints, never raw secrets) and stored strictly in local git-ignored \`data/\`.
4. Open **Cloud Comparator** (\`#/compare\`) to benchmark estimated SWAP count, depth, fidelity, and cost across 7 hardware profiles, then click **\`Run on IBM Hardware\`** or **\`Configure Multi-Cloud QPU\`** directly from the comparison header.`,
    {
      diagram: 'cloud_compare_map',
      route: 'settings',
      tryIt: 'Open Settings (#/settings) to inspect the Multi-Cloud QPU Accounts card, then open Cloud Comparator (#/compare) to compare 7 hardware architectures side by side.',
    },
  ),

  art(
    'upg-17-dft-cube-3d-calib',
    'Multi-Cloud QPUs, DFT Volumetrics & Automation',
    'Gaussian .cube DFT Volumetric Orbitals in WebGL2 3D and Hardware Calibration Dispatch',
    'A Gaussian .cube file is like a 3D MRI scan of an electron cloud computed by real quantum chemistry software; dropping it onto Sansqrit’s WebGL2 stage turns thousands of voxel numbers into a rotatable two-phase molecular orbital in milliseconds.',
    `## 1. Importing Real DFT & Ab-Initio Volumetric Orbitals (\`.cube\`)
Standard quantum chemistry packages (**Gaussian**, **PySCF**, **ORCA**, **Quantum ESPRESSO**, **Psi4**, **CP2K**) export 3D molecular orbitals and electron densities in the **Gaussian \`.cube\`** volumetric grid format:
- Atomic coordinates in Bohr ($a_0 = 0.529177\\,\\text{\\AA}$)
- 3D grid origin and voxel basis vectors $(\\mathbf{v}_x, \\mathbf{v}_y, \\mathbf{v}_z)$
- Signed scalar field values $\\psi(x, y, z)$ across $N_x \\times N_y \\times N_z$ grid points

In **3D Quantum & Atomic Lab** (\`#/quantum3d\`) → **\`Atoms & Orbitals\`**, \`src/core/cube_parser.js\` parses any local \`.cube\` file (or the built-in sample **H₂ $\\sigma_g$ bonding orbital \`.cube\`**), extracts signed positive ($+\\psi$, blue) and negative ($-\\psi$, rose/amber) isosurface point clouds at your chosen threshold $\\lvert \\psi \\rvert \\ge \\tau$, and renders them directly onto the interactive **WebGL2 3D stage** with atomic nuclei overlaid!

## 2. Live Hardware Calibration Dispatch from 3D Lab
Inside **3D Quantum Lab → Calibration & TDSE**, you can study **Hahn Spin-Echo**, **Ramsey $T_2^*$ fringes**, **CPMG**, and **XY-4** numerically via the RK4 Lindblad solver—and then click **\`Run Calibration Sequence on IBM QPU\`** to dispatch matching delay/echo calibration circuits directly to an IBM processor when your IBM token is configured, bridging simulated textbook decoherence with live cryostat measurements.

## 3. Step-by-Step: Visualizing a \`.cube\` Orbital
1. Open **3D Quantum Lab** (\`#/quantum3d\`) and select **\`Atoms & Orbitals\`**.
2. Click **\`Load Sample H₂ σ_g .cube\`** or upload your own \`.cube\` file exported from PySCF/ORCA/Gaussian.
3. Orbit, zoom, and adjust the isosurface threshold to inspect bonding lobes, nodal planes, and nuclear geometry at 60 FPS.`,
    {
      diagram: 'quantum_fridge',
      route: 'quantum3d',
      tryIt: 'Open 3D Quantum Lab (#/quantum3d) → Atoms & Orbitals to load the sample H₂ .cube DFT orbital onto the WebGL2 3D stage.',
    },
  ),

  art(
    'upg-18-oracle-dsl-dmn-subflows',
    'Multi-Cloud QPUs, DFT Volumetrics & Automation',
    'Functional Oracle DSL, Exact State-Prep, DMN 1.3 FEEL Tables, Flow Sub-Flows & MCP curl',
    'Declare what you want instead of wiring every CNOT by hand: write a boolean formula to compile an exact Grover oracle, type target amplitudes to synthesize Mottonen rotations, govern QPU routing with DMN 1.3 decision tables, and bundle repeatable Flow blocks into reusable Sub-Flows.',
    `## 1. Custom Functional Oracle DSL & Exact Mottonen State-Prep (\`#/synthesize\`)
In **Functional Circuit Synthesizer** (\`#/synthesize\`), \`src/core/synth_dsl.js\` adds two exact synthesis compilers:

- **Boolean & Arithmetic Phase Oracle DSL** (1–5 variables): Type a clean expression such as:
  \`(x0 & x1) ^ x2\` or \`(x0 + x1 + x2) == 2\`
  The safe AST evaluator enumerates all $2^n$ truth-table rows and compiles an exact diagonal phase oracle marking every satisfying assignment with phase $-1$ (multi-controlled-$Z$ decomposition)—ready for one-click handoff into Grover search or Composer.
- **Exact Mottonen $R_Y$/$R_Z$ Arbitrary State Preparation**: Paste any 2, 4, 8, or 16 target amplitudes (real or complex, auto-normalized). The synthesizer computes exact uniformly controlled rotation trees achieving state fidelity $F = |\\langle \\psi_{\\text{target}} | \\psi_{\\text{prep}} \\rangle|^2 > 0.999999$.

## 2. DMN 1.3 FEEL Decision Tables in Business Processes (\`#/process\`)
Enterprise quantum workflows require transparent, auditable routing rules—for example: *"Route to IBM Heron only when qubits $\\in [20..127]$, estimated fidelity $\\ge 0.90$, and cost $\\le \\$5$; otherwise fall back to local Rust simulator."*

Inside **Business Processes** (\`#/process\`), click **\`DMN Table\`** in the top toolbar (\`src/core/dmn.js\`) to inspect and test **DMN 1.3 FEEL** decision tables supporting \`FIRST\`, \`UNIQUE\`, and \`COLLECT\` hit policies, range intervals (\`[20..127]\`, \`(0.8..1.0]\`), comparisons (\`>= 0.90\`), wildcards (\`-\`), and live matched-rule highlighting.

## 3. Reusable Sub-Flows & Batch Parameter Sweeps in Flow Canvas (\`#/flow\`)
- **Save Selection as Reusable Sub-Flow (\`.sq\`)**: Select any group of connected blocks on the Flow Canvas and export them as a portable \`.sq\` sub-flow you can reload across projects.
- **Batch Variable Sweep**: Sweep a named workflow variable across a range of values (e.g., \`theta = 0, 0.5, 1.0, ..., 3.14\` or \`noise_p = 0.001, 0.005, 0.01\`) and collect every run's output metrics in a structured sweep table automatically.

## 4. One-Click \`Copy curl\` in the Live MCP Tester (\`#/apidocs\`)
In **API Docs, Swagger & MCP** (\`#/apidocs\`), the **Live Streamable HTTP MCP Tester** now includes a **\`Copy curl\`** button next to every JSON-RPC tool call—generating a ready-to-run shell command with your \`/mcp\` endpoint, session/OAuth headers, and exact JSON-RPC payload for terminal debugging or CI automation.`,
    {
      diagram: 'synth_pareto',
      route: 'synthesize',
      tryIt: 'Open Functional Synthesizer (#/synthesize) to synthesize "(x0 & x1) ^ x2", then open Business Processes (#/process) and click DMN Table to test FEEL routing rules.',
    },
  ),
];
