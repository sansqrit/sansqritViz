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
  - tutorials
  - code-examples
  - sft
size_categories:
  - n<1K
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

# Sansqrit.com Quantum Computing Corpus & Code Examples

Extracted directly from `https://www.sansqrit.com/` (sitemap + internal pages), containing full readable documentation pages, extracted code snippets (Sansqrit DSL, OpenQASM, Python, Rust, JSON), and instruction-tuning SFT chat splits.

## Contents

| File | Rows | Description |
|---|---:|---|
| `pages.jsonl` | 51 | 955.2 KiB · sha256 `701948badcff…` |
| `code_examples.jsonl` | 1779 | 836.1 KiB · sha256 `5bc948055006…` |
| `sft_instruction_all.jsonl` | 1830 | 2967.1 KiB · sha256 `528a44acf8bb…` |
| `sft_train.jsonl` | 1647 | 2694.0 KiB · sha256 `f6878b2d9d41…` |
| `sft_val.jsonl` | 183 | 273.1 KiB · sha256 `14c3fcd717c3…` |

## Quick Load

```python
from datasets import load_dataset
ds = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "sft")
codes = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "code_examples")
print(codes["train"][0]["code"])
```
