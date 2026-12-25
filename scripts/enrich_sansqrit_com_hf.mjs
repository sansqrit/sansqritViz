/**
 * scripts/enrich_sansqrit_com_hf.mjs — Adds rich quantum computing context to every
 * page & code-example SFT row in datasets/sansqrit_com_hf/, adds foundational quantum
 * primer Q&A rows, updates dataset_manifest.json & README.md.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'datasets', 'sansqrit_com_hf');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const SYS_PROMPT = `You are a quantum computing expert specializing in the Sansqrit quantum computing language, visual DSL (www.sansqrit.com), OpenQASM, Python SDK (sansqrit), and native Rust simulation. Explain quantum mechanics and algorithms clearly (qubits, superposition, entanglement, phase interference, gates, measurement, noise, QEC, VQE/QAOA/Grover/Shor/QFT/QPE, and PQC vs QKD), always paired with accurate runnable code and honest simulator limits.`;

const CONCEPT_RULES = [
  [/\b(h\b|hadamard|superposition|\|\+\>|\|-\>)/i, 'Superposition (Hadamard)', 'Places a qubit into an equal linear combination (|0⟩ + |1⟩)/√2 so both basis states carry non-zero amplitude before measurement.'],
  [/\b(cx\b|cnot|entangl|bell|ghz|w[_ -]?state)/i, 'Entanglement (CNOT / Bell / GHZ)', 'Links two or more qubits so their measurement outcomes are correlated beyond any classical probability distribution.'],
  [/\b(rx|ry|rz|u1|u2|u3|theta|phi|lambda|param)/i, 'Parameterized Rotations', 'Rotates a qubit state vector on the Bloch sphere by continuous angles — the building block for variational algorithms (VQE/QAOA/QML).'],
  [/\b(z\b|s\b|sdg|t\b|tdg|phase|kickback)/i, 'Phase & Interference', 'Modifies relative complex phases between amplitudes; invisible in a single Z-basis measurement until combined with H gates for interference.'],
  [/\b(measure|shots|counts|sample|histogram)/i, 'Measurement & Born Rule', 'Collapses the quantum state into classical bit strings; repeating over many shots estimates outcome probabilities |αᵢ|².'],
  [/\b(grover|oracle|diffus|amplitude.?amplif)/i, 'Grover Search & Amplitude Amplification', 'Uses phase oracles and diffusion reflections to quadratically boost the probability of marked target states (O(√N)).'],
  [/\b(qft|iqft|fourier)/i, 'Quantum Fourier Transform (QFT)', 'Transforms computational basis states into frequency-encoded phases; core subroutine of QPE, Shor, and spectral algorithms.'],
  [/\b(qpe|phase.?estimat|eigen)/i, 'Quantum Phase Estimation (QPE)', 'Extracts the eigenphase θ of a unitary operator U|ψ⟩ = e^(2πiθ)|ψ⟩ using controlled powers of U and inverse QFT.'],
  [/\b(shor|factor|modmul|period)/i, 'Shor’s Algorithm & Factoring', 'Reduces integer factoring to quantum period finding via modular exponentiation and QFT — threatening RSA/ECC at fault-tolerant scale.'],
  [/\b(vqe|uccsd|hamiltonian|pauli|molecule|h2|lih|energy|ground)/i, 'VQE & Quantum Chemistry', 'Hybrid quantum-classical loop minimizing ⟨ψ(θ)|H|ψ(θ)⟩ to estimate molecular ground-state energies.'],
  [/\b(qaoa|maxcut|qubo|ising|cost.?hamiltonian)/i, 'QAOA & Combinatorial Optimization', 'Alternates problem-cost and mixer Hamiltonians to search approximate solutions for NP-hard graph/scheduling problems.'],
  [/\b(noise|depolar|damping|decoher|readout|zne|pec|mitigat)/i, 'Noise Modeling & Error Mitigation', 'Simulates physical decoherence/readout errors and applies post-processing (e.g. ZNE, readout confusion inversion) to reduce bias.'],
  [/\b(qec|steane|surface|shor.?code|repetition|syndrome|stabilizer|logical)/i, 'Quantum Error Correction (QEC)', 'Encodes one logical qubit across multiple physical data + syndrome ancilla qubits to detect and correct errors without collapsing data.'],
  [/\b(bb84|chsh|qkd|eavesdrop|qrng|pqc|kyber|dilithium|ml-kem|ml-dsa)/i, 'Quantum Security, QKD & PQC', 'Covers physics-based key distribution (BB84/CHSH), quantum randomness (QRNG), and classical post-quantum cryptography (ML-KEM/ML-DSA).'],
  [/\b(mps|sparse|density|statevector|tensor|clifford|stabilizer)/i, 'Simulation Backends', 'Selects exact or structured simulators (dense statevector, stabilizer for Clifford circuits, sparse, density matrix, or MPS).'],
  [/\b(OPENQASM|qasm|qreg|creg|qelib1)/i, 'OpenQASM Interoperability', 'Standard assembly representation for portable quantum circuits across simulators and hardware backends.'],
];

function detectConcepts(text) {
  const hits = [];
  for (const [re, name, desc] of CONCEPT_RULES) {
    if (re.test(text)) hits.push({ name, desc });
  }
  return hits.slice(0, 6);
}

const PRIMER_QA = [
  ['What is a qubit and how does it differ from a classical bit?', 'A classical bit is strictly `0` or `1`. A **qubit** is a two-level quantum system described by a complex unit vector `|ψ⟩ = α|0⟩ + β|1⟩` where `|α|² + |β|² = 1`. Before measurement it can hold a **superposition** of both states with a relative **phase**, enabling constructive and destructive **interference** across computation paths.'],
  ['What is quantum entanglement (Bell and GHZ states)?', 'Entanglement creates non-classical correlations between qubits so the joint state cannot be factored into independent single-qubit states. Applying `H` on `q[0]` then `CX(q[0], q[1])` produces the Bell state `(|00⟩ + |11⟩)/√2`: measuring `q[0]` as `0` guarantees `q[1]` is `0`, and `1` guarantees `1` (50/50 each, never `01` or `10` in the ideal case).'],
  ['How do quantum gates work (X, Y, Z, H, S, T, CX, RX/RY/RZ)?', 'Quantum gates are **unitary** (reversible) matrices that rotate qubit states on the **Bloch sphere**. `X` flips `|0⟩ ↔ |1⟩`, `H` creates equal superposition, `Z` flips the phase of `|1⟩`, `RX/RY/RZ(θ)` rotate continuously around the X/Y/Z axes, and controlled gates like `CX` (CNOT) entangle two qubits.'],
  ['What happens when you measure a qubit (Born rule)?', 'Measurement projects a superposition onto a classical basis state (`0` or `1`). The probability of outcome `i` is `|αᵢ|²` (the **Born rule**). Running the same circuit for many **shots** (e.g., 1,024) builds an empirical histogram of bit strings.'],
  ['How does quantum interference power algorithms like Grover and QFT?', 'Because amplitudes are complex numbers, they can add (**constructive interference**) or cancel (**destructive interference**). **Grover’s algorithm** marks the solution with a phase flip and reflects amplitudes around the mean to boost the right answer in `O(√N)` steps. **QFT** encodes periodicity into phases so the right period peaks strongly on measurement.'],
  ['What is VQE and why is it used for quantum chemistry?', 'The **Variational Quantum Eigensolver (VQE)** pairs a quantum computer (preparing a parameterized ansatz `|ψ(θ)⟩` and measuring Hamiltonian expectations) with a classical optimizer updating `θ` to minimize energy `⟨ψ(θ)|H|ψ(θ)⟩`. It approximates molecular ground states (e.g., H₂, HeH⁺, LiH) using shallow circuits.'],
  ['What is QAOA and what real-world problems does it tackle?', 'The **Quantum Approximate Optimization Algorithm (QAOA)** alternates a problem **cost Hamiltonian** and a **mixer Hamiltonian** across `p` layers to find high-quality approximate solutions for combinatorial optimization problems such as MaxCut, portfolio selection, vehicle routing, and scheduling.'],
  ['Why do quantum computers need error correction (QEC)?', 'Physical qubits are fragile and suffer decoherence, gate errors, and readout flips. **Quantum Error Correction** (repetition, Steane `[[7,1,3]]`, Shor `[[9,1,3]]`, rotated surface code) spreads one **logical qubit** across many physical qubits and uses **syndrome ancillas** to detect/correct errors without collapsing the encoded information.'],
  ['What is the difference between PQC and QKD?', '**Post-Quantum Cryptography (PQC)** uses classical math problems (lattices, hashes, codes — e.g., **ML-KEM**, **ML-DSA**, **SLH-DSA**) that run on ordinary CPUs with no quantum hardware. **Quantum Key Distribution (QKD)** (e.g., **BB84**) uses quantum optics and physics so eavesdropping disturbs the transmitted qubits and becomes detectable.'],
  ['How do Sansqrit Visual and sqv-engine handle simulator limits honestly?', 'Every result carries an explicit provenance label (`exact`, `simulated`, `approximate`, `estimate`, `illustrative`). Dense state-vector simulation is exact up to 26 qubits; Clifford circuits scale via **stabilizer** simulation; low-entanglement circuits can opt into **MPS** with reported truncation error. Unsupported circuits fail with an explicit error instead of silently approximating.'],
];

function seededShuffle(arr, seed = 20261225) {
  const out = [...arr];
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const readJsonl = (name) => fs.readFileSync(path.join(OUT_DIR, name), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pages = readJsonl('pages.jsonl');
const codes = readJsonl('code_examples.jsonl');
const pageByUrl = new Map(pages.map((p) => [p.url, p]));

const sftAll = [];

// 1. Foundational Quantum Computing Primer Q&A
PRIMER_QA.forEach(([q, a], i) => {
  sftAll.push({
    id: `primer:${i + 1}`,
    source: 'quantum_primer',
    instruction: q,
    input: '',
    output: a,
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: q },
      { role: 'assistant', content: a },
    ],
  });
});

// 2. Context-enriched documentation pages
for (const p of pages) {
  if (p.text.length < 40) continue;
  const concepts = detectConcepts(`${p.title} ${p.meta_description} ${p.text.slice(0, 4000)}`);
  const hOutline = (p.headings || []).slice(0, 12).map((h) => `${'  '.repeat(Math.max(0, h.level - 1))}- ${h.text}`).join('\n');
  const conceptMd = concepts.length ? `\n\n### Quantum Computing Concepts Covered\n${concepts.map((c) => `- **${c.name}**: ${c.desc}`).join('\n')}` : '';
  const instr = `Explain the Sansqrit documentation page "${p.title}" (${p.path}) with its quantum computing context, structure, and key takeaways.`;
  const out = `${p.meta_description ? `**Overview:** ${p.meta_description}\n\n` : ''}${hOutline ? `### Page Structure\n${hOutline}\n\n` : ''}${conceptMd}\n\n### Content Summary\n${p.text.slice(0, 6500)}`.trim();
  sftAll.push({
    id: `page:${p.id}`,
    source: 'pages',
    instruction: instr,
    input: p.url,
    output: out,
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: instr },
      { role: 'assistant', content: out },
    ],
  });
}

// 3. Context-enriched code examples
for (const c of codes) {
  const pg = pageByUrl.get(c.source_url);
  const concepts = detectConcepts(`${c.page_title} ${c.code}`);
  const linesCount = c.code.split('\n').length;
  const conceptBlock = concepts.length
    ? concepts.map((k) => `- **${k.name}**: ${k.desc}`).join('\n')
    : '- **Sansqrit / Quantum Workflow**: Demonstrates syntax, circuit construction, or simulation tooling from the Sansqrit documentation.';
  const instr = `Explain and provide a ${c.language} quantum computing code example from "${c.page_title}" (${c.source_url}). Include what quantum concepts it demonstrates and how to read it.`;
  const out = [
    `### Context`,
    `- **Source**: ${c.page_title} (\`${c.source_url}\`)`,
    pg?.meta_description ? `- **Page Topic**: ${pg.meta_description}` : '',
    `- **Language**: \`${c.language}\` (${linesCount} line${linesCount === 1 ? '' : 's'})`,
    '',
    `### Quantum Computing Concepts`,
    conceptBlock,
    '',
    `### Code Example`,
    `\`\`\`${c.language}\n${c.code}\n\`\`\``,
    '',
    `### Usage Note`,
    `Run inside Sansqrit Visual (Notebooks, Circuit Composer, Terminal, or Flow Canvas) or with the corresponding \`${c.language}\` toolchain. Local simulator results are deterministic for a fixed \`seed\` and carry honest labels (\`exact\`, \`simulated\`, \`approximate\`).`,
  ].filter(Boolean).join('\n');

  sftAll.push({
    id: `code:${c.id}`,
    source: 'code_examples',
    instruction: instr,
    input: c.source_url,
    output: out,
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: instr },
      { role: 'assistant', content: out },
    ],
  });
}

const shuffled = seededShuffle(sftAll, 20261225);
const splitAt = Math.floor(shuffled.length * 0.9);
const sftTrain = shuffled.slice(0, splitAt);
const sftVal = shuffled.slice(splitAt);

const writeJsonl = (name, rows) => {
  const txt = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(OUT_DIR, name), txt, 'utf8');
  return { file: name, rows: rows.length, bytes: Buffer.byteLength(txt, 'utf8'), sha256: sha256(txt) };
};

const existingMeta = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'dataset_manifest.json'), 'utf8'));
const baseFiles = existingMeta.files.filter((f) => f.file === 'pages.jsonl' || f.file === 'code_examples.jsonl');
const filesMeta = [
  ...baseFiles,
  writeJsonl('sft_instruction_all.jsonl', sftAll),
  writeJsonl('sft_train.jsonl', sftTrain),
  writeJsonl('sft_val.jsonl', sftVal),
];

const manifest = {
  ...existingMeta,
  version: '1.1.0',
  enriched_with_quantum_context: true,
  primer_qa_count: PRIMER_QA.length,
  sft_total: sftAll.length,
  files: filesMeta,
};
fs.writeFileSync(path.join(OUT_DIR, 'dataset_manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const hfCard = `---
license: apache-2.0
language:
  - en
task_categories:
  - text-generation
  - question-answering
tags:
  - quantum-computing
  - sansqrit
  - dsl
  - openqasm
  - rust
  - qec
  - vqe
  - qaoa
  - grover
  - shor
  - pqc
  - education
  - code-examples
  - sft
size_categories:
  - 1K<n<10K
configs:
  - config_name: sft
    data_files:
      - split: train
        path: sft_train.jsonl
      - split: validation
        path: sft_val.jsonl
  - config_name: pages
    data_files: pages.jsonl
  - config_name: code_examples
    data_files: code_examples.jsonl
---

# Sansqrit.com Quantum Computing Corpus & Context-Enriched SFT Dataset (v1.1.0)

Extracted from **\`https://www.sansqrit.com/\`** and enriched with **deep quantum computing context** on every documentation page and code example, plus foundational quantum primer Q&A pairs.

## Quantum Computing Context Covered
- **Fundamentals**: Qubits (\`|ψ⟩ = α|0⟩ + β|1⟩\`), superposition, Bloch sphere rotations, phase & interference, entanglement (Bell/GHZ/W), measurement & the Born rule.
- **Core Algorithms**: Grover search, Quantum Fourier Transform (QFT/IQFT), Quantum Phase Estimation (QPE), Shor factoring, Deutsch-Jozsa, Bernstein-Vazirani, Simon, quantum walks.
- **Variational & Applied**: VQE (molecular chemistry H₂/HeH⁺/LiH), QAOA (MaxCut/QUBO optimization), HHL linear systems, QML feature maps.
- **Hardware, Noise & Fault Tolerance**: OpenQASM 2/3, transpilation/routing, depolarizing/readout noise, ZNE/PEC mitigation, Quantum Error Correction (repetition, Steane, Shor, surface code).
- **Security**: Quantum Key Distribution (BB84/CHSH), QRNG, and Post-Quantum Cryptography (ML-KEM, ML-DSA, SLH-DSA) distinction.

## Contents

| File | Rows | Description |
|---|---:|---|
${filesMeta.map((f) => `| \`${f.file}\` | ${f.rows} | ${(f.bytes / 1024).toFixed(1)} KiB · sha256 \`${f.sha256.slice(0, 12)}…\` |`).join('\n')}

## Quick Load

\`\`\`python
from datasets import load_dataset

# Context-enriched instruction/chat SFT split
ds = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "sft")
print(ds["train"][0]["messages"])

# Raw code examples (Sansqrit DSL, OpenQASM, Python, Rust, JSON)
codes = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "code_examples")
print(codes["train"][0]["code"])
\`\`\`

## Honest Limits
- Local simulation results do not claim quantum advantage or live quantum hardware execution.
- Post-quantum cryptography context is educational/governance-focused, not a production FIPS cryptographic implementation.
`;
fs.writeFileSync(path.join(OUT_DIR, 'README.md'), hfCard, 'utf8');

console.log('ENRICHED:', JSON.stringify(manifest, null, 2));
