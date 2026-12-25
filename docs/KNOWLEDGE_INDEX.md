# Sansqrit Visual 4.0.0 — Knowledge & LLM Crawl Index

Everything in this repository is structured for humans, kids learning quantum computing, search engines, LLMs (ChatGPT, Gemini, Claude, Perplexity), and Hugging Face fine-tuning pipelines.

- **LLM Index**: [`llms.txt`](../llms.txt) · [`llms-full.txt`](../llms-full.txt)
- **Examples Library**: [`examples/README.md`](../examples/README.md) (500 pure quantum `.sq` + `.rs` workflows across 20 groups, 4 BPMN workflows, 14 flagship guides)
- **Hugging Face Datasets**: [`datasets/huggingface/README.md`](../datasets/huggingface/README.md) (1158 SFT rows)
- **Tutorials Portal**: `public/app/pages/learn.js` (368 articles, 16 SVG diagrams, 10 interactive QASM labs)
- **Core Docs**: [ARCHITECTURE.md](ARCHITECTURE.md) · [MATRIX_ENGINE.md](MATRIX_ENGINE.md) · [CORE_CONTRACT.md](CORE_CONTRACT.md) · [COMPILER_SDK.md](COMPILER_SDK.md) · [IBM_QUANTUM_STEP.md](IBM_QUANTUM_STEP.md) · [PYTHON.md](PYTHON.md) · [ENGINE_API.md](ENGINE_API.md)

## Dataset & Corpus Counts

| Asset | Count | Location |
|---|---:|---|
| Pure Quantum Workflows (`.sq` + `.rs`) | 500 | `examples/quantum/` |
| Real-Time BPMN Workflows | 4 | `examples/bpmn/` |
| Tutorial Handbook Articles | 368 | `public/app/docs/` |
| Native Rust `sqv-engine` Ops | 276 | `rust/src/` |
| Interactive QASM Lessons | 10 | `public/app/lessons.js` |
| Unified SFT Training Rows | 1158 | `datasets/huggingface/sft_instruction_all.jsonl` |
