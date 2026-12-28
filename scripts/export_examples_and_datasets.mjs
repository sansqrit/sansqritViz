/**
 * scripts/export_examples_and_datasets.mjs — Generates:
 *   1. Materialized example folders in Git:
 *        examples/quantum/<groupSlug>/<ID>_<slug>.sq   (500 JSON visual diagrams)
 *        examples/quantum/<groupSlug>/<ID>_<slug>.rs   (500 zero-crate Rust pipelines)
 *        examples/quantum/<groupSlug>/README.md        (20 group indexes)
 *        examples/bpmn/<id>/                           (4 real-time BPMN + XML + Rust workflows)
 *        examples/README.md
 *   2. LLM-crawlable knowledge files:
 *        llms.txt, llms-full.txt, public/llms.txt, public/robots.txt, public/sitemap.xml,
 *        docs/KNOWLEDGE_INDEX.md
 *   3. Hugging Face uploadable datasets:
 *        datasets/huggingface/*.jsonl, sft_train.jsonl, sft_val.jsonl,
 *        dataset_manifest.json, README.md (HF Dataset Card), upload_to_hf.py
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { catalog, describe } from '../src/flow/catalog.js';
import { getQuantumExamples, QUANTUM_GROUP_META } from '../src/flow/quantum_examples_500.js';
import { REALTIME_EXAMPLES } from '../public/app/process/examples.js';
import { toBpmnXml } from '../src/bpmn/xml.js';
import { generateRustWorkflow } from '../src/bpmn/rust_codegen.js';
import { STATIC_ARTICLES } from '../public/app/docs/articles.js';
import { buildDynamicBlockArticles } from '../public/app/docs/block_guides.js';
import { LESSONS } from '../public/app/lessons.js';
import { stopEngine } from '../src/server/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const slug = (s) => String(s || 'item').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'item';
const ensureDir = (d) => fs.mkdirSync(d, { recursive: true });
const write = (rel, content) => {
  const full = path.join(ROOT, rel);
  ensureDir(path.dirname(full));
  fs.writeFileSync(full, content, 'utf8');
  return full;
};
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const SYS_PROMPT = 'You are an expert assistant for Sansqrit Visual 4.0.0 — an offline-first local quantum workspace (Node.js UI/server with zero npm packages + native zero-crate Rust sqv-engine with 276 operations + .sq JSON visual flows + BPMN 2.0 + Matrix Engine + Python client). Always explain concepts in clear, direct plain English with helpful everyday analogies, cite exact block/operation names, and report honest truth labels and simulator limits.';

function seededShuffle(arr, seed = 42) {
  const out = [...arr];
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const catMap = await catalog();
const catDesc = { blocks: [...catMap.values()].map(describe) };
const quantumExamples = getQuantumExamples();
const allArticles = [...STATIC_ARTICLES, ...buildDynamicBlockArticles(catDesc)];
const engineBin = process.env.SQV_ENGINE || path.join(ROOT, 'rust', 'bin', 'sqv-engine.exe');
const engineOps = JSON.parse(execFileSync(engineBin, ['list'], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }));
stopEngine();

// ═══════════════════════════════════════════════════════════════════════════
// 1. MATERIALIZE EXAMPLES INTO ORGANIZED FOLDERS
// ═══════════════════════════════════════════════════════════════════════════
const qRows = [];
for (const g of QUANTUM_GROUP_META) {
  const groupItems = quantumExamples.filter((e) => e.groupSlug === g.slug);
  const lines = [
    `# ${g.group} (${groupItems.length} Quantum Workflows)`,
    '',
    `> ${g.summary}`,
    '',
    'Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**), an explicit **Answer (using blocks)**, and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.',
    '',
    '| ID | Title | Blocks | Problem | Answer (Using Blocks) | Files |',
    '|---|---|---:|---|---|---|',
  ];
  for (const ex of groupItems) {
    const base = `${ex.id}_${slug(ex.title)}`;
    const sqRel = `examples/quantum/${g.slug}/${base}.sq`;
    const rsRel = `examples/quantum/${g.slug}/${base}.rs`;
    const flowJson = JSON.stringify(ex.flow, null, 2);
    const { rust } = ex.compileRust();
    write(sqRel, flowJson + '\n');
    write(rsRel, rust);
    const escCell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push(`| \`${ex.id}\` | ${escCell(ex.title)} | ${ex.blocks} | ${escCell(ex.statement)} | ${escCell(ex.answer)} | [diagram](${base}.sq) · [rust](${base}.rs) |`);
    const instruction = `Design a production-grade ${ex.blocks}-block Sansqrit Visual quantum workflow (.sq JSON + zero-crate Rust) for "${ex.title}" (${ex.group}). Problem: ${ex.statement}`;
    const assistant = `### ${ex.id}: ${ex.title}\n- **Field**: ${ex.category || 'Core Industry & Science'}\n- **Group**: ${ex.group}\n- **Architecture**: ${ex.arch} (${ex.blocks} connected blocks, zero BPMN)\n- **Target**: \`${ex.target}\` | **Noise**: \`${ex.noise}\` | **SDK Export**: \`${ex.format}\`\n- **Answer (Using Blocks)**: ${ex.answer}\n\n#### Visual Flow Diagram (\`.sq\` JSON)\n\`\`\`json\n${JSON.stringify(ex.flow)}\n\`\`\`\n\n#### Standalone Zero-Crate Rust (\`sqv-engine\`)\n\`\`\`rust\n${rust}\`\`\``;
    qRows.push({
      id: ex.id,
      category: ex.category || 'Core Industry & Science',
      group: ex.group,
      group_slug: ex.groupSlug,
      arch: ex.arch,
      title: ex.title,
      problem_statement: ex.statement,
      block_answer: ex.answer,
      target_hardware: ex.target,
      noise_model: ex.noise,
      sdk_format: ex.format,
      algo: ex.algo,
      blocks: ex.blocks,
      sq_file: sqRel,
      rust_file: rsRel,
      flow_sq_json: JSON.stringify(ex.flow),
      rust_code: rust,
      instruction,
      output: assistant,
    });
  }
  write(`examples/quantum/${g.slug}/README.md`, lines.join('\n') + '\n');
}

// Generate comprehensive research & block-answer catalog doc for Q501–Q1000
const frontierRows = qRows.filter((r) => r.category !== 'Core Industry & Science');
const frontierDoc = [
  '# 2026 Worldwide Quantum Computing Research & 500 Practical Block Examples (Q501–Q1000)',
  '',
  '> Grounded in the 2025–2026 global transition from noisy NISQ hardware into **below-threshold logical qubits** (Google Willow, IBM Nighthawk, Quantinuum, IonQ, neutral-atom erasure codes) and **hybrid QPU + HPC quantum-centric supercomputing** (SQD, KQD, ZNE, circuit cutting).',
  '',
  '## Worldwide Scenario Snapshot (2026)',
  '',
  '1. **Below-Threshold Quantum Error Correction**: Increasing surface-code distance now suppresses logical errors exponentially, paired with microsecond FPGA/cryo-CMOS real-time syndrome decoding.',
  '2. **Biology & Life Sciences (`Q501`–`Q650`, 150 examples)**: 3D polypeptide & mRNA pseudoknot folding beyond AlphaFold static snapshots, quantum biology (FMO photosynthesis, PSII Mn4CaO5, soybean lipoxygenase KIE≈80 proton tunneling, avian cryptochrome, biological protein qubits), Wellcome Leap Q4Bio genomics & CRISPR, neuroscience ion channels & connectomics, KRAS/LNP/CAR-T oncology, and PETase/RuBisCO synthetic biology.',
  '3. **Astronomy & Astrophysics (`Q651`–`Q800`, 150 examples)**: LIGO/Virgo/KAGRA Grover matched filtering, LISA QNN low-latency detectors, NANOGrav pulsar timing arrays, SKA & Event Horizon Telescope sparse VLBI imaging, JWST atmospheric biosignatures & primordial HeH+/H2/LiH chemistry, SYK holographic black-hole scrambling, superconducting-qubit axion dark-matter sensors, supernova collective neutrino flavor oscillations, and planetary-defense / Artemis astrodynamics.',
  '4. **2026 Global Industrial Frontiers (`Q801`–`Q1000`, 200 examples)**: Below-threshold QEC & qLDPC fleets, hybrid QPU+HPC supercomputing, nuclear fusion plasma & lattice gauge theory, solid-state batteries & direct air capture, climate & Earth observation, NIST FIPS 203/204/205 PQC, 2nm semiconductor/quantum hardware EDA, and autonomous robotics & 6G networks.',
  '',
  '## Complete Catalog of 500 New Problems & Block-Based Answers (`Q501`–`Q1000`)',
  '',
];
for (const g of QUANTUM_GROUP_META.filter((x) => x.category !== 'Core Industry & Science')) {
  const items = frontierRows.filter((r) => r.group_slug === g.slug);
  frontierDoc.push(`### ${g.group} (${items.length} examples — \`${items[0]?.id}\`–\`${items[items.length - 1]?.id}\`)`);
  frontierDoc.push('');
  frontierDoc.push(`> **Field**: ${g.category} · ${g.summary}`);
  frontierDoc.push('');
  frontierDoc.push('| ID | Title | Practical Problem | Answer Using Blocks | Files |');
  frontierDoc.push('|---|---|---|---|---|');
  for (const r of items) {
    const escCell = (s) => String(s || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    frontierDoc.push(`| \`${r.id}\` | ${escCell(r.title)} | ${escCell(r.problem_statement)} | ${escCell(r.block_answer)} | [\`.sq\`](../${r.sq_file}) · [\`.rs\`](../${r.rust_file}) |`);
  }
  frontierDoc.push('');
}
write('docs/QUANTUM_2026_RESEARCH_AND_EXAMPLES.md', frontierDoc.join('\n') + '\n');

const bpmnRows = [];
const bpmnIndex = ['# Real-Time BPMN 2.0 Workflows (`examples/bpmn/`)', '', 'Each folder holds the `.bpmn.json` diagram, standard `.bpmn` XML (`<bpmn:laneSet>`), Flowable-style `.rs` Rust code, and `Cargo.toml`.', '', '| Workflow | Badge | Files |', '|---|---|---|'];
for (const ex of REALTIME_EXAMPLES) {
  const proc = ex.make();
  const jsonText = JSON.stringify(proc, null, 2);
  const xml = toBpmnXml(proc);
  const { rust, cargoToml } = generateRustWorkflow(proc);
  const dir = `examples/bpmn/${ex.id}`;
  write(`${dir}/${ex.id}.bpmn.json`, jsonText + '\n');
  write(`${dir}/${ex.id}.bpmn`, xml);
  write(`${dir}/${ex.id}.rs`, rust);
  write(`${dir}/Cargo.toml`, cargoToml);
  write(`${dir}/README.md`, `# ${ex.name}\n\n- **Badge**: ${ex.badge}\n- **Description**: ${ex.about}\n- **Files**: \`${ex.id}.bpmn.json\`, \`${ex.id}.bpmn\`, \`${ex.id}.rs\`, \`Cargo.toml\`\n`);
  bpmnIndex.push(`| ${ex.name} | ${ex.badge} | [json](${ex.id}/${ex.id}.bpmn.json) · [xml](${ex.id}/${ex.id}.bpmn) · [rust](${ex.id}/${ex.id}.rs) |`);
  bpmnRows.push({
    id: ex.id,
    name: ex.name,
    badge: ex.badge,
    about: ex.about,
    bpmn_json: JSON.stringify(proc),
    bpmn_xml: xml,
    rust_code: rust,
    cargo_toml: cargoToml,
    instruction: `Create a real-time BPMN 2.0 workflow with embedded Pool/Lanes and Flowable-style Rust code for: ${ex.name}. ${ex.about}`,
    output: `### ${ex.name}\n#### BPMN 2.0 XML\n\`\`\`xml\n${xml}\n\`\`\`\n\n#### Flowable-Style Rust\n\`\`\`rust\n${rust}\`\`\``,
  });
}
write('examples/bpmn/README.md', bpmnIndex.join('\n') + '\n');

const exMaster = [
  '# Sansqrit Visual 4.0.0 — Complete Examples Library',
  '',
  `- **${qRows.length} Pure Quantum Use Cases (\`examples/quantum/\`)**: ${QUANTUM_GROUP_META.length} domain groups × 25 workflows each (500 Core Industry & Science + 150 Biology & Life Sciences + 150 Astronomy & Astrophysics + 200 2026 Worldwide Frontiers). Every workflow saves as **\`.sq\` JSON** (22–25 blocks, zero BPMN), carries an explicit **Answer (using blocks)**, and compiles to **\`.rs\` zero-crate Rust** invoking \`sqv-engine\`.`,
  '- **4 Real-Time BPMN 2.0 Workflows (`examples/bpmn/`)**: Pools + embedded Lanes, standard `.bpmn` XML, and Flowable-style Rust.',
  '- **14 Flagship Flow Guides (`examples/flows/`)**: Starter ETL, ML, forecasting, optimization, QEC, and hardware fallback flows.',
  '- **2026 Research & 500 New Examples Guide**: See [`docs/QUANTUM_2026_RESEARCH_AND_EXAMPLES.md`](../docs/QUANTUM_2026_RESEARCH_AND_EXAMPLES.md).',
  '',
  `## ${QUANTUM_GROUP_META.length} Quantum Domain Folders`,
  '',
  '| Field | Group | Count | Folder | Summary |',
  '|---|---|---:|---|---|',
  ...QUANTUM_GROUP_META.map((g) => `| ${g.category || 'Core Industry & Science'} | ${g.group} | ${g.count} | [\`quantum/${g.slug}/\`](quantum/${g.slug}/README.md) | ${g.summary} |`),
  '',
  '## Real-Time BPMN Workflows',
  '',
  '- See [\`examples/bpmn/README.md\`](bpmn/README.md)',
];
write('examples/README.md', exMaster.join('\n') + '\n');

// ═══════════════════════════════════════════════════════════════════════════
// 2. LLM-CRAWLABLE FILES (llms.txt, llms-full.txt, robots.txt, sitemap.xml)
// ═══════════════════════════════════════════════════════════════════════════
const totalSftCount = qRows.length + allArticles.length + engineOps.length + bpmnRows.length + LESSONS.length;
const llmsTxt = `# Sansqrit Visual 4.0.0

> Offline-first local quantum computing, data engineering, Matrix Engine, and BPMN 2.0 workspace built with zero npm packages (Node.js + ES modules) and zero external Rust crates (\`rust/bin/sqv-engine.exe\`, 276 native operations).

## Core Architecture & Docs
- [Architecture (4 Honest Layers)](docs/ARCHITECTURE.md): Node.js UI/server, zero-crate Rust \`sqv-engine\`, local vs service mode, and 5 spec corrections.
- [Matrix Engine Guide](docs/MATRIX_ENGINE.md): \`routeRun\`, \`SparseMatrix\`, \`compileProduct\`, \`numericSession\`, \`SQR1\`/\`SQCSR1\`, and 16 standalone checks.
- [Core Module Contract](docs/CORE_CONTRACT.md): Pure browser/Node ES modules in \`src/core/\` (Qiskit little-endian conventions).
- [Compiler SDK](docs/COMPILER_SDK.md): Circuit JSON, OpenQASM 2/3, \`.sq\` DSL, CLI, HTTP REST, and Python client.
- [IBM Quantum Step & Emulator](docs/IBM_QUANTUM_STEP.md): 6-stage safety gate and offline emulator twin (\`emulated: true\`).
- [Python Client](docs/PYTHON.md): Standard-library Python wrapper calling \`sqv-engine\`.
- [2026 Worldwide Research & 500 Biology/Astronomy/Frontier Examples](docs/QUANTUM_2026_RESEARCH_AND_EXAMPLES.md): Practical problems and block-based answers for \`Q501\`–\`Q1000\`.
- [10-Phase Handover Summary](docs/handoff/TEN_PHASE_SUMMARY.md): Verified bug fixes and 424/424 Rust test summary.
- [Knowledge Index](docs/KNOWLEDGE_INDEX.md): Complete sitemap of docs, ${qRows.length} quantum workflows, ${allArticles.length} tutorial articles, and Hugging Face datasets.
- [Full LLM Knowledge Bundle](llms-full.txt): Single-file complete Markdown corpus for LLM ingestion.

## File Formats
- **\`.sq\` (JSON diagram)**: New default format for Flow Canvas visual diagrams (auto-detected JSON with \`nodes\` array; legacy \`.flow\` and \`.sanskrit\` still open cleanly).
- **\`.sq\` (DSL text)**: Sandboxed Sansqrit quantum DSL program (zero \`eval\`).
- **\`.bpmn.json\` / \`.bpmn\`**: BPMN 2.0 process graphs with embedded Pool/Lane \`<bpmn:laneSet>\` XML export.
- **\`.rs\`**: Standalone zero-crate Rust workflows invoking \`sqv-engine\`.

## Examples & Datasets
- [${qRows.length} Pure Quantum Use Cases](examples/README.md): ${QUANTUM_GROUP_META.length} domain folders × 25 workflows (22–25 blocks each, explicit block-based answers, \`.sq\` JSON + \`.rs\` Rust).
- [4 Real-Time BPMN Workflows](examples/bpmn/README.md): Portfolio, Vehicle Routing, Drug Screening, and QPU Dispatch with fallback.
- [Hugging Face Datasets](datasets/huggingface/README.md): Ready-to-upload JSONL datasets (${totalSftCount} SFT instruction-tuning rows, ${qRows.length} quantum flows, ${allArticles.length} tutorials, 276 engine ops, 10 live lessons, 4 BPMN workflows).

## Optional Topics Included in Tutorials (#/learn)
- **${allArticles.length} nested, plain-English chapters (2,000+ words each)** (Parts 1–20) with **47 animated & interactive offline SVG diagrams**, self-check quizzes, and **10 live QASM circuit challenges**.
- Dedicated guides on **Post-Quantum Cryptography (PQC)**, the **Quantum Hardware Emulator Twin**, **2026 Worldwide Quantum Computing Landscape**, **Biology & Life Sciences (\`Q501\`–\`Q650\`)**, **Astronomy & Astrophysics (\`Q651\`–\`Q800\`)**, and **2026 Frontiers (\`Q801\`–\`Q1000\`)**.
`;
write('llms.txt', llmsTxt);
write('public/llms.txt', llmsTxt);

const robotsTxt = `User-agent: *
Allow: /
Sitemap: /sitemap.xml
# LLM Knowledge Index: /llms.txt
`;
write('public/robots.txt', robotsTxt);

const sitemapUrls = [
  '/', '/llms.txt', '/#/learn', '/#/flow', '/#/process', '/#/packages',
  '/#/composer', '/#/algorithms', '/#/transpiler', '/#/simulators', '/#/qec',
  '/#/estimator', '/#/matrix', '/#/matrixlab', '/#/qinfo', '/#/optimize',
  '/#/qml', '/#/chemistry', '/#/dynamics', '/#/engine', '/#/notebook',
  '/#/connectors', '/#/terminal', '/#/settings', '/#/help',
];
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map((u) => `  <url><loc>https://sansqrit.github.io/sansqritViz${u}</loc></url>`).join('\n')}
</urlset>\n`;
write('public/sitemap.xml', sitemapXml);

const knowledgeIndex = [
  '# Sansqrit Visual 4.0.0 — Knowledge & LLM Crawl Index',
  '',
  'Everything in this repository is structured for learners, engineers, search engines, LLMs (ChatGPT, Gemini, Claude, Perplexity), and Hugging Face fine-tuning pipelines.',
  '',
  `- **LLM Index**: [\`llms.txt\`](../llms.txt) · [\`llms-full.txt\`](../llms-full.txt)`,
  `- **Examples Library**: [\`examples/README.md\`](../examples/README.md) (${qRows.length} pure quantum \`.sq\` + \`.rs\` workflows across ${QUANTUM_GROUP_META.length} groups, 4 BPMN workflows, 14 flagship guides)`,
  `- **2026 Research & Block-Answer Catalog**: [\`QUANTUM_2026_RESEARCH_AND_EXAMPLES.md\`](QUANTUM_2026_RESEARCH_AND_EXAMPLES.md) (500 Biology, Astronomy & 2026 Frontier examples \`Q501\`–\`Q1000\`)`,
  `- **Hugging Face Datasets**: [\`datasets/huggingface/README.md\`](../datasets/huggingface/README.md) (${totalSftCount} SFT rows)`,
  `- **Tutorials Portal**: \`public/app/pages/learn.js\` (${allArticles.length} chapters × 2,000+ words, 47 animated/interactive SVG diagrams, 10 interactive QASM labs, 3-Q self-check quizzes)`,
  `- **Core Docs**: [ARCHITECTURE.md](ARCHITECTURE.md) · [MATRIX_ENGINE.md](MATRIX_ENGINE.md) · [CORE_CONTRACT.md](CORE_CONTRACT.md) · [COMPILER_SDK.md](COMPILER_SDK.md) · [IBM_QUANTUM_STEP.md](IBM_QUANTUM_STEP.md) · [PYTHON.md](PYTHON.md) · [ENGINE_API.md](ENGINE_API.md)`,
  '',
  '## Dataset & Corpus Counts',
  '',
  '| Asset | Count | Location |',
  '|---|---:|---|',
  `| Pure Quantum Workflows (\`.sq\` + \`.rs\`) | ${qRows.length} | \`examples/quantum/\` |`,
  `| Real-Time BPMN Workflows | ${bpmnRows.length} | \`examples/bpmn/\` |`,
  `| Tutorial Handbook Articles | ${allArticles.length} | \`public/app/docs/\` |`,
  `| Native Rust \`sqv-engine\` Ops | ${engineOps.length} | \`rust/src/\` |`,
  `| Interactive QASM Lessons | ${LESSONS.length} | \`public/app/lessons.js\` |`,
  `| Unified SFT Training Rows | ${qRows.length + allArticles.length + engineOps.length + bpmnRows.length + LESSONS.length} | \`datasets/huggingface/sft_instruction_all.jsonl\` |`,
];
write('docs/KNOWLEDGE_INDEX.md', knowledgeIndex.join('\n') + '\n');

// Build llms-full.txt
const readDoc = (rel) => { try { return fs.readFileSync(path.join(ROOT, rel), 'utf8').trim(); } catch { return ''; } };
const llmsFull = [
  llmsTxt,
  '\n---\n# Architecture\n' + readDoc('docs/ARCHITECTURE.md'),
  '\n---\n# Matrix Engine\n' + readDoc('docs/MATRIX_ENGINE.md'),
  '\n---\n# Core Contract\n' + readDoc('docs/CORE_CONTRACT.md'),
  '\n---\n# Compiler SDK\n' + readDoc('docs/COMPILER_SDK.md'),
  '\n---\n# IBM Quantum Step & Emulator\n' + readDoc('docs/IBM_QUANTUM_STEP.md'),
  '\n---\n# Python Client\n' + readDoc('docs/PYTHON.md'),
  '\n---\n# 10-Phase Handover Summary\n' + readDoc('docs/handoff/TEN_PHASE_SUMMARY.md'),
  '\n---\n# Complete Tutorials Handbook (' + allArticles.length + ' Articles)\n' +
    allArticles.map((a) => `\n## [${a.section} › ${a.sub}] ${a.title}\n> Analogy: ${a.kidAnalogy}\n\n${a.body}`).join('\n'),
  '\n---\n# All 276 Native Rust sqv-engine Operations\n' +
    engineOps.map((o) => `- **\`${o.name}\`** (${o.group}): ${o.summary}`).join('\n'),
  `\n---\n# All ${qRows.length} Pure Quantum Use Cases Index (Problems & Block-Based Answers)\n` +
    qRows.map((q) => `- **${q.id}** (${q.group}) — **${q.title}** [${q.blocks} blocks, \`${q.target_hardware}\`, \`${q.sdk_format}\`]: ${q.problem_statement} | Answer: ${q.block_answer}`).join('\n'),
].join('\n');
write('llms-full.txt', llmsFull + '\n');
write('public/llms-full.txt', llmsFull + '\n');

// ═══════════════════════════════════════════════════════════════════════════
// 3. HUGGING FACE UPLOADABLE DATASETS (datasets/huggingface/)
// ═══════════════════════════════════════════════════════════════════════════
const tutRows = allArticles.map((a) => ({
  id: a.id,
  section: a.section,
  subsection: a.sub,
  title: a.title,
  kid_analogy: a.kidAnalogy,
  content_markdown: a.body,
  diagram: a.diagram || '',
  source_doc: a.sourceDoc || '',
  route: a.route || '',
  instruction: `Explain "${a.title}" (${a.section} › ${a.sub}) in Sansqrit Visual in clear plain English for both beginners and engineers.`,
  output: `> **Analogy:** ${a.kidAnalogy}\n\n${a.body}${a.tryIt ? `\n\n**Try It Yourself:** ${a.tryIt}` : ''}`,
}));

const opRows = engineOps.map((o) => ({
  name: o.name,
  group: o.group,
  summary: o.summary,
  ids: o.ids || [],
  partial: o.partial || [],
  example_json: JSON.stringify(o.example || {}),
  instruction: `How do I call the native Rust sqv-engine operation "${o.name}" (${o.group}) and what does it do?`,
  output: `**\`${o.name}\`** (*${o.group}*): ${o.summary}\n\n**CLI:** \`node bin/sqv.js engine ${o.name} --args '${JSON.stringify(o.example || {})}'\`\n**REST:** \`POST /api/v4/engine/${o.name}\`\n**Example JSON:**\n\`\`\`json\n${JSON.stringify(o.example || {}, null, 2)}\n\`\`\``,
}));

const lessonRows = LESSONS.map((l) => ({
  id: l.id,
  title: l.title,
  qubits: l.qubits,
  text: l.text,
  task: l.task,
  starter_qasm: l.starter,
  solution_qasm: l.solution,
  instruction: `Teach the quantum lesson "${l.title}" (${l.qubits} qubit(s)) and give a working OpenQASM 2.0 solution for: ${l.task}`,
  output: `${l.text}\n\n**Task:** ${l.task}\n\n\`\`\`qasm\n${l.solution}\`\`\``,
}));

const toSft = (source, id, instruction, output) => ({
  id: `${source}:${id}`,
  source,
  instruction,
  input: '',
  output,
  messages: [
    { role: 'system', content: SYS_PROMPT },
    { role: 'user', content: instruction },
    { role: 'assistant', content: output },
  ],
});

const sftAll = [
  ...qRows.map((r) => toSft('quantum_use_cases', r.id, r.instruction, r.output)),
  ...tutRows.map((r) => toSft('tutorials_handbook', r.id, r.instruction, r.output)),
  ...opRows.map((r) => toSft('engine_operations', r.name, r.instruction, r.output)),
  ...bpmnRows.map((r) => toSft('bpmn_workflows', r.id, r.instruction, r.output)),
  ...lessonRows.map((r) => toSft('interactive_lessons', r.id, r.instruction, r.output)),
];

const shuffled = seededShuffle(sftAll, 20261225);
const splitIdx = Math.floor(shuffled.length * 0.9);
const sftTrain = shuffled.slice(0, splitIdx);
const sftVal = shuffled.slice(splitIdx);

const writeJsonl = (rel, rows) => {
  const txt = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  write(rel, txt);
  return { file: path.basename(rel), rows: rows.length, bytes: Buffer.byteLength(txt, 'utf8'), sha256: sha256(txt) };
};

const filesMeta = [
  writeJsonl('datasets/huggingface/quantum_use_cases.jsonl', qRows),
  writeJsonl('datasets/huggingface/tutorials_handbook.jsonl', tutRows),
  writeJsonl('datasets/huggingface/engine_operations.jsonl', opRows),
  writeJsonl('datasets/huggingface/bpmn_workflows.jsonl', bpmnRows),
  writeJsonl('datasets/huggingface/interactive_lessons.jsonl', lessonRows),
  writeJsonl('datasets/huggingface/sft_instruction_all.jsonl', sftAll),
  writeJsonl('datasets/huggingface/sft_train.jsonl', sftTrain),
  writeJsonl('datasets/huggingface/sft_val.jsonl', sftVal),
];

const manifest = {
  name: 'sansqrit-visual-4-quantum-dataset',
  version: '4.0.0',
  license: 'apache-2.0',
  generated_from: 'scripts/export_examples_and_datasets.mjs',
  split_seed: 20261225,
  total_sft_rows: sftAll.length,
  files: filesMeta,
};
write('datasets/huggingface/dataset_manifest.json', JSON.stringify(manifest, null, 2) + '\n');

const hfCard = `---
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
${filesMeta.map((f) => `| \`${f.file}\` | ${f.rows} | ${(f.bytes / 1024).toFixed(1)} KiB · sha256 \`${f.sha256.slice(0, 12)}…\` |`).join('\n')}

## Quick Load with Hugging Face \`datasets\`

\`\`\`python
from datasets import load_dataset

# Fine-tuning split (chat messages + instruction/output)
ds = load_dataset("YOUR_HF_USERNAME/sansqrit-visual-4-quantum-dataset", "sft")
print(ds["train"][0]["messages"])

# Load 500 verified 22–25 block pure quantum workflows (.sq JSON + Rust)
qc = load_dataset("YOUR_HF_USERNAME/sansqrit-visual-4-quantum-dataset", "quantum_use_cases")
print(qc["train"][0]["title"], qc["train"][0]["target_hardware"])
\`\`\`

## Uploading to Your Own Hugging Face Repo

\`\`\`bash
pip install huggingface_hub
huggingface-cli login
python datasets/huggingface/upload_to_hf.py --repo YOUR_HF_USERNAME/sansqrit-visual-4-quantum-dataset
\`\`\`

## Honest Limits
- All circuits run on **local simulators / offline emulators** — no claim of quantum advantage or live IBM hardware measurement is made.
- Post-Quantum Cryptography (PQC) records cover education, Shor/Grover threat modeling, QKD comparison, and RBAC policy scanning (\`policy_check\`, \`IND-099\`), **not** production FIPS cryptographic primitives.
- Zero external npm packages or Rust crates were added to generate this dataset.
`;
write('datasets/huggingface/README.md', hfCard);

const uploadPy = `"""Upload datasets/huggingface/ to your own Hugging Face dataset repository."""
import argparse
from pathlib import Path

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--repo", required=True, help="e.g. your-username/sansqrit-visual-4-quantum-dataset")
    p.add_argument("--private", action="store_true")
    args = p.parse_args()
    from huggingface_hub import HfApi
    api = HfApi()
    api.create_repo(repo_id=args.repo, repo_type="dataset", private=args.private, exist_ok=True)
    folder = Path(__file__).resolve().parent
    api.upload_folder(folder_path=str(folder), repo_id=args.repo, repo_type="dataset")
    print(f"Uploaded {folder} to https://huggingface.co/datasets/{args.repo}")

if __name__ == "__main__":
    main()
`;
write('datasets/huggingface/upload_to_hf.py', uploadPy);

console.log(JSON.stringify({
  quantum_examples_exported: qRows.length,
  bpmn_examples_exported: bpmnRows.length,
  tutorials_articles: tutRows.length,
  engine_ops: opRows.length,
  lessons: lessonRows.length,
  sft_total: sftAll.length,
  sft_train: sftTrain.length,
  sft_val: sftVal.length,
  llms_full_bytes: Buffer.byteLength(llmsFull, 'utf8'),
}, null, 2));
