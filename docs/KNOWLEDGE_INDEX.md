# Sansqrit Visual 4.0.0 — Knowledge & LLM Crawl Index

Everything in this repository is structured for humans, kids learning quantum computing, search engines, LLMs (ChatGPT, Gemini, Claude, Perplexity), and Hugging Face fine-tuning pipelines.

- **LLM Index**: [`llms.txt`](../llms.txt) · [`llms-full.txt`](../llms-full.txt)
- **Examples Library**: [`examples/README.md`](../examples/README.md) (1000 pure quantum `.sq` + `.rs` workflows across 40 groups, 4 BPMN workflows, 14 flagship guides)
- **2026 Research & Block-Answer Catalog**: [`QUANTUM_2026_RESEARCH_AND_EXAMPLES.md`](QUANTUM_2026_RESEARCH_AND_EXAMPLES.md) (500 Biology, Astronomy & 2026 Frontier examples `Q501`–`Q1000`)
- **Hugging Face Datasets**: [`datasets/huggingface/README.md`](../datasets/huggingface/README.md) (1750 SFT rows)
- **Tutorials Portal**: `public/app/pages/learn.js` (460 chapters × 2,000+ words, 37 SVG diagrams, 10 interactive QASM labs, 3-Q self-check quizzes)
- **Core Docs**: [ARCHITECTURE.md](ARCHITECTURE.md) · [MATRIX_ENGINE.md](MATRIX_ENGINE.md) · [CORE_CONTRACT.md](CORE_CONTRACT.md) · [COMPILER_SDK.md](COMPILER_SDK.md) · [IBM_QUANTUM_STEP.md](IBM_QUANTUM_STEP.md) · [PYTHON.md](PYTHON.md) · [ENGINE_API.md](ENGINE_API.md)

## Dataset & Corpus Counts

| Asset | Count | Location |
|---|---:|---|
| Pure Quantum Workflows (`.sq` + `.rs`) | 1000 | `examples/quantum/` |
| Real-Time BPMN Workflows | 4 | `examples/bpmn/` |
| Tutorial Handbook Articles | 460 | `public/app/docs/` |
| Native Rust `sqv-engine` Ops | 276 | `rust/src/` |
| Interactive QASM Lessons | 10 | `public/app/lessons.js` |
| Unified SFT Training Rows | 1750 | `datasets/huggingface/sft_instruction_all.jsonl` |
