# Market research and plan

Written in December 2026. "Read" means the page itself was read. "Search summary" means that only a
search result's summary was seen, so check the source before quoting it. Figures from vendors and
survey sponsors are their own claims.

## What buyers say

A survey of 300 enterprises by Zapata Quantum and Wakefield Research (October 2026, margin ±5.7 points)
is the best single source found. Its sponsor sells quantum software. Read:
[Quantum Computing Report](https://quantumcomputingreport.com/zapata-quantum-and-wakefield-research-survey-reports-54-enterprise-quantum-adoption-and-longer-timelines-to-competitive-advantage/).

| Finding | Figure | What it means here |
|---|---|---|
| Have adopted quantum computing in some form | 54%, was 32% in 2022 | There is demand for pilots |
| Mature pilots | 17% | Most users are still learning |
| Uncertain return | 45% | Show honest baselines and costs first |
| Hard to fit into existing IT | 43% | Standard files, REST and local use matter |
| Missing talent | 42% | Teaching and clear errors matter |
| Unclear use case | 34% | Industry templates need real comparisons |
| Need a vendor | 90% | A vendor-neutral tool can fill this role |
| Mature adopters worried about lock-in | 37% | Import and export must lose nothing silently |
| Expected wait for an advantage | 5.5 years, was 3.9 | Do not sell near-term advantage |

A second survey, from IQM and The Quantum Insider, reports many hands-on users but only about 3% with
scaled deployment (search summary).

## What competitors ship

| Product | Current direction | Source |
|---|---|---|
| Qiskit | Version 2.6 of 16 October 2026: pass managers through the C interface and a Pauli-based representation. Planned for 2.7: stable C interface, a middle-level representation, better Clifford+T | Read: [roadmap](https://github.com/Qiskit/qiskit/wiki/Roadmap), [release](https://www.ibm.com/quantum/blog/qiskit-2-6-release-summary) |
| IBM benchmarks | Open library of ten optimisation problem classes with more than 2,000 submitted results. IBM claims three experiments as first clear demonstrations of advantage | Read: [IBM](https://www.ibm.com/quantum/blog/qoblib); [paper](https://arxiv.org/abs/2504.03832) |
| CUDA-Q QEC 0.6 | Relay belief propagation for LDPC codes, a neural pre-decoder and real-time decoding on GPUs | Read: [NVIDIA](https://nvidia.github.io/cuda-quantum/blogs/blog/2026/04/14/cudaq-qec-0.6/) |
| Quantinuum | Guppy language, Selene emulator, QIR Adaptive Profile | Search summary: [Quantinuum](https://www.quantinuum.com/blog/built-for-all-introducing-our-new-software-stack) |
| Strangeworks | Enterprise plan from $35,000 a year | Search summary: [pricing](https://strangeworks.com/pricing) |
| qBraid | Credits, with a student discount | Search summary: [pricing](https://qbraid.com/pricing) |

## Where demand is growing

- **Post-quantum migration.** Organisations must find where they use old cryptography before they can
  replace it. One market report puts discovery and inventory tools at $0.25–0.40 billion in 2026 and
  $1.57–2.51 billion in 2033. Such forecasts are uncertain. Search summaries:
  [Meticulous Research](https://www.meticulousresearch.com/meticulous-next/cryptographic-bill-of-materials-outlook-2026-2033),
  [Dark Reading](https://darkreading.com/cybersecurity-operations/getting-past-post-quantum-cryptography-discovery).
- **Error correction tools.** Work has moved to LDPC codes, detector error models and fast decoders.
  Search summaries: [Relay-BP](https://arxiv.org/abs/2506.01779), [Tesseract](https://arxiv.org/abs/2503.10988).
- **Teaching.** Mathematics is a barrier, and shared teaching platforms are requested.
  Search summary: [workforce study](https://arxiv.org/abs/2604.06293).

## Position

Large vendors compete on hardware, GPUs and scale. This project cannot match those. Its realistic
strengths are that it runs offline without dependencies, combines a visual builder with a tested
engine, moves circuits between formats, and refuses or labels what it cannot compute exactly.

## Plan

| Order | Work | Why | State |
|---|---|---|---|
| 1 | Fair benchmarks, held-out comparisons, claim checks | Uncertain return is the top hurdle | In the engine: `industry_benchmark`, `ml_benchmark`, `claim_gate`, `evidence_passport` |
| 2 | Error correction: detector models, relay decoding, lattice surgery, Pauli-based compilation, cost estimates | Competitors' main direction | In the engine: `detector_model`, `decoder_study`, `lattice_surgery`, `pauli_compile`, `ft_estimate` |
| 3 | Cryptography inventory scanner and ML-KEM reference | Growing demand, useful without quantum hardware | Not built |
| 4 | QPY files, QIR Adaptive Profile, more SQL and table checks | IT integration, no lock-in | Partly built |
| 5 | Lessons and games based on engine results | Missing talent | `classroom` built; games not built |
| 6 | Importers for public optimisation benchmarks | Lets others check the claims | Partly built |
| 7 | Lattice models, DMRG, pulse calibration | Requested in the catalog, small audience | Not built |

[COVERAGE_SUMMARY.md](COVERAGE_SUMMARY.md) has the current counts, and `COVERAGE.csv` has the state of
every catalog row.

## Not planned here

GPU kernels, runs on paid hardware and vendor SDK checks need equipment, accounts or packages that this
project does not have. User studies, legal review and publishing a release need people. These rows stay
open in the sheet, with the reason.
