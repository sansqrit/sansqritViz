---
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

Extracted from **`https://www.sansqrit.com/`** and enriched with **deep quantum computing context** on every documentation page and code example, plus foundational quantum primer Q&A pairs.

## Quantum Computing Context Covered
- **Fundamentals**: Qubits (`|ψ⟩ = α|0⟩ + β|1⟩`), superposition, Bloch sphere rotations, phase & interference, entanglement (Bell/GHZ/W), measurement & the Born rule.
- **Core Algorithms**: Grover search, Quantum Fourier Transform (QFT/IQFT), Quantum Phase Estimation (QPE), Shor factoring, Deutsch-Jozsa, Bernstein-Vazirani, Simon, quantum walks.
- **Variational & Applied**: VQE (molecular chemistry H₂/HeH⁺/LiH), QAOA (MaxCut/QUBO optimization), HHL linear systems, QML feature maps.
- **Hardware, Noise & Fault Tolerance**: OpenQASM 2/3, transpilation/routing, depolarizing/readout noise, ZNE/PEC mitigation, Quantum Error Correction (repetition, Steane, Shor, surface code).
- **Security**: Quantum Key Distribution (BB84/CHSH), QRNG, and Post-Quantum Cryptography (ML-KEM, ML-DSA, SLH-DSA) distinction.

## Contents

| File | Rows | Description |
|---|---:|---|
| `pages.jsonl` | 51 | 955.2 KiB · sha256 `701948badcff…` |
| `code_examples.jsonl` | 1779 | 836.1 KiB · sha256 `5bc948055006…` |
| `sft_instruction_all.jsonl` | 1840 | 8049.3 KiB · sha256 `b08e7656331c…` |
| `sft_train.jsonl` | 1656 | 7259.4 KiB · sha256 `52c7d4e25e48…` |
| `sft_val.jsonl` | 184 | 789.9 KiB · sha256 `00c549343f48…` |

## Quick Load

```python
from datasets import load_dataset

# Context-enriched instruction/chat SFT split
ds = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "sft")
print(ds["train"][0]["messages"])

# Raw code examples (Sansqrit DSL, OpenQASM, Python, Rust, JSON)
codes = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "code_examples")
print(codes["train"][0]["code"])
```

## Honest Limits
- Local simulation results do not claim quantum advantage or live quantum hardware execution.
- Post-quantum cryptography context is educational/governance-focused, not a production FIPS cryptographic implementation.
