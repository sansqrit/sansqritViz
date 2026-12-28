---
license: apache-2.0
language:
  - en
task_categories:
  - text-generation
  - question-answering
tags:
  - quantum-computing
  - openqasm
  - rust
  - bpmn
  - education
  - visual-programming
  - post-quantum-cryptography
  - instruction-tuning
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
  - config_name: quantum_use_cases
    data_files: quantum_use_cases.jsonl
  - config_name: tutorials_handbook
    data_files: tutorials_handbook.jsonl
  - config_name: engine_operations
    data_files: engine_operations.jsonl
  - config_name: bpmn_workflows
    data_files: bpmn_workflows.jsonl
  - config_name: interactive_lessons
    data_files: interactive_lessons.jsonl
---

# Sansqrit Visual 4.0.0 — Quantum Computing, Flows, BPMN & Rust Dataset

Structured, verified, Apache-2.0 dataset generated directly from the **Sansqrit Visual 4.0.0** repository for LLM fine-tuning, RAG retrieval, and educational AI assistants.

## Contents

| File | Rows | Description |
|---|---:|---|
| `quantum_use_cases.jsonl` | 1000 | 17838.1 KiB · sha256 `729567c5ff50…` |
| `tutorials_handbook.jsonl` | 471 | 1158.5 KiB · sha256 `99bc2dc39904…` |
| `engine_operations.jsonl` | 276 | 315.0 KiB · sha256 `2e2c9f7fe28c…` |
| `bpmn_workflows.jsonl` | 4 | 188.1 KiB · sha256 `f32d717274c4…` |
| `interactive_lessons.jsonl` | 10 | 9.2 KiB · sha256 `ff7337479eea…` |
| `sft_instruction_all.jsonl` | 1761 | 20785.7 KiB · sha256 `86df9aa13a83…` |
| `sft_train.jsonl` | 1584 | 18573.3 KiB · sha256 `a7555c9d23b9…` |
| `sft_val.jsonl` | 177 | 2212.4 KiB · sha256 `0a8bd2c46ea4…` |

## Quick Load with Hugging Face `datasets`

```python
from datasets import load_dataset

# Fine-tuning split (chat messages + instruction/output)
ds = load_dataset("YOUR_HF_USERNAME/sansqrit-visual-4-quantum-dataset", "sft")
print(ds["train"][0]["messages"])

# Load 500 verified 22–25 block pure quantum workflows (.sq JSON + Rust)
qc = load_dataset("YOUR_HF_USERNAME/sansqrit-visual-4-quantum-dataset", "quantum_use_cases")
print(qc["train"][0]["title"], qc["train"][0]["target_hardware"])
```

## Uploading to Your Own Hugging Face Repo

```bash
pip install huggingface_hub
huggingface-cli login
python datasets/huggingface/upload_to_hf.py --repo YOUR_HF_USERNAME/sansqrit-visual-4-quantum-dataset
```

## Honest Limits
- All circuits run on **local simulators / offline emulators** — no claim of quantum advantage or live IBM hardware measurement is made.
- Post-Quantum Cryptography (PQC) records cover education, Shor/Grover threat modeling, QKD comparison, and RBAC policy scanning (`policy_check`, `IND-099`), **not** production FIPS cryptographic primitives.
- Zero external npm packages or Rust crates were added to generate this dataset.
