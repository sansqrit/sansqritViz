/**
 * Packages — Rust & BPMN Flowable Engine Package Reference.
 *
 * Explains `sqv-engine`'s zero-crate standard-library core, lists recommended external
 * Rust crates for extending exported BPMN workflows into production Flowable-style services,
 * and includes an interactive `Cargo.toml` + `use` header builder.
 */
import { h, btn, tag, select, mount, copyText, toast, css } from '../ui.js';
import { ENGINE_WORKFLOW_SNIPPETS } from '../process/examples.js';

css('packages', `
.pkg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px;margin:12px 0 20px}
.pkg-card{border:1px solid var(--border);border-radius:var(--r2,8px);padding:12px 14px;background:var(--bg);display:flex;flex-direction:column;gap:6px}
.pkg-card:hover{border-color:var(--border2)}
.pkg-hdr{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pkg-code{font:12px/1.45 var(--mono);background:var(--bg2);border:1px solid var(--border);border-radius:6px;padding:8px 10px;overflow:auto;margin:0}
`);

const CRATES = [
  {
    name: 'tokio', version: '1', category: 'BPMN / Flowable Runtime',
    cargo: 'tokio = { version = "1", features = ["full"] }',
    useLine: 'use tokio::sync::{mpsc, RwLock};',
    role: 'Async task scheduler, timers (boundaryTimerEvent), parallel gateway fan-out/join, and message event channels.',
    builtin: 'sqv-engine std::thread::scope + src/bpmn/engine.js async queue',
  },
  {
    name: 'serde / serde_json', version: '1', category: 'BPMN / Flowable Runtime',
    cargo: 'serde = { version = "1", features = ["derive"] }\nserde_json = "1"',
    useLine: 'use serde::{Serialize, Deserialize};',
    role: 'Typed BPMN process variable serialization, job payloads, checkpoints, and REST API state.',
    builtin: 'rust/src/json.rs (zero-crate JSON parser/printer)',
  },
  {
    name: 'quick-xml', version: '0.37', category: 'BPMN / Flowable Runtime',
    cargo: 'quick-xml = { version = "0.37", features = ["serialize"] }',
    useLine: 'use quick_xml::Reader;',
    role: 'Streaming BPMN 2.0 XML (<bpmn:definitions>, <bpmn:laneSet>, <bpmndi:BPMNDiagram>) reader/writer.',
    builtin: 'src/bpmn/xml.js (entity-safe zero-dep BPMN XML parser)',
  },
  {
    name: 'uuid', version: '1', category: 'BPMN / Flowable Runtime',
    cargo: 'uuid = { version = "1", features = ["v4"] }',
    useLine: 'use uuid::Uuid;',
    role: 'Unique process instance IDs, token IDs, and idempotency keys.',
    builtin: 'rust/src/platform.rs SHA-256 request IDs & time-stamped run IDs',
  },
  {
    name: 'tracing', version: '0.1', category: 'BPMN / Flowable Runtime',
    cargo: 'tracing = "0.1"\ntracing-subscriber = "0.3"',
    useLine: 'use tracing::{info, warn, instrument};',
    role: 'Structured execution trace spans per BPMN task, gateway decision, and retry.',
    builtin: 'rust/src/platform.rs hash-chained audit ledger',
  },
  {
    name: 'rayon', version: '1.10', category: 'Quantum & Simulation',
    cargo: 'rayon = "1.10"',
    useLine: 'use rayon::prelude::*;',
    role: 'Data-parallel statevector gate application and batch parameter sweeps.',
    builtin: 'rust/src/sim.rs std::thread::scope chunked kernel',
  },
  {
    name: 'num-complex', version: '0.4', category: 'Linear Algebra & Sparse',
    cargo: 'num-complex = "0.4"',
    useLine: 'use num_complex::Complex64;',
    role: 'Complex double amplitudes, Pauli matrices, and unitary operators.',
    builtin: 'rust/src/num.rs C(re, im) + Mat + eig/svd/expm',
  },
  {
    name: 'faer / nalgebra', version: '0.20 / 0.33', category: 'Linear Algebra & Sparse',
    cargo: 'faer = "0.20"\nnalgebra = "0.33"',
    useLine: 'use faer::Mat;',
    role: 'High-performance dense/sparse eigensolvers, QR/SVD, and matrix exponentials.',
    builtin: 'rust/src/num.rs + rust/src/linalg.rs (eigh, svd, expm, lanczos)',
  },
  {
    name: 'sprs', version: '0.11', category: 'Linear Algebra & Sparse',
    cargo: 'sprs = "0.11"',
    useLine: 'use sprs::CsMat;',
    role: 'Compressed Sparse Row/Column (CSR/CSC) matrices and SpGEMM products.',
    builtin: 'rust/src/matrix.rs Sparse BTree + Plan::product + CSR/CSC export',
  },
  {
    name: 'good_lp', version: '1.8', category: 'Optimization',
    cargo: 'good_lp = { version = "1.8", default-features = false, features = ["highs"] }',
    useLine: 'use good_lp::{variables, Solution, SolverModel};',
    role: 'LP/MILP modeling with HiGHS/CBC backends for scheduling, VRP, and portfolio constraints.',
    builtin: 'rust/src/opt.rs simplex + branch-and-bound + QUBO/Ising',
  },
  {
    name: 'axum / reqwest', version: '0.7 / 0.12', category: 'Web / DB / Storage',
    cargo: 'axum = "0.7"\nreqwest = { version = "0.12", features = ["json"] }',
    useLine: 'use axum::{Router, routing::post};',
    role: 'HTTP service endpoints and outbound serviceTask / IBM Quantum REST calls.',
    builtin: 'src/server/api_v4.js + src/server/ibm.js (Node stdlib HTTP)',
  },
  {
    name: 'rusqlite / parquet', version: '0.32 / 53', category: 'Web / DB / Storage',
    cargo: 'rusqlite = { version = "0.32", features = ["bundled"] }\nparquet = "53"',
    useLine: 'use rusqlite::Connection;',
    role: 'Durable BPMN workflow checkpoints, tenant job stores, and Apache Arrow/Parquet I/O.',
    builtin: 'rust/src/columnar.rs + src/core/parquet.js + SQLite store',
  },
];

export default {
  async mount(el, ctx) {
    let filterCat = 'All', query = '';
    const selected = new Set(['tokio', 'serde / serde_json', 'quick-xml', 'tracing']);

    const head = h('div', { class: 'page-head' },
      h('h1', 'Rust Packages & BPMN Flowable Guide'),
      h('span', { class: 'muted small' }, 'Zero-crate built-in engine vs external Cargo crates for exported BPMN workflows'));

    const searchIn = h('input', { class: 'input', type: 'search', placeholder: 'Search crate, BPMN feature, or built-in module…', style: 'width:280px', oninput: () => { query = searchIn.value.toLowerCase(); renderList(); } });
    const cats = ['All', ...new Set(CRATES.map((c) => c.category))];
    const catSel = select(cats.map((c) => [c, c]), filterCat, (v) => { filterCat = v; renderList(); });

    const listEl = h('div');
    const cargoOut = h('pre', { class: 'pkg-code' });
    const useOut = h('pre', { class: 'pkg-code' });

    function renderSnippet() {
      const picked = CRATES.filter((c) => selected.has(c.name));
      cargoOut.textContent = `[package]\nname = "sansqrit_flowable_worker"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n${picked.map((c) => c.cargo).join('\n') || '# (zero external dependencies — std only)'}`;
      useOut.textContent = `${picked.map((c) => c.useLine).join('\n')}\n\n// Stitch to native sqv-engine (276 zero-crate operations):\n// std::process::Command::new("rust/bin/sqv-engine.exe").args(["run", "run_circuit", "{...}"])`;
    }

    function renderList() {
      mount(listEl);
      const items = CRATES.filter((c) => (filterCat === 'All' || c.category === filterCat)
        && (!query || `${c.name} ${c.category} ${c.role} ${c.builtin}`.toLowerCase().includes(query)));
      if (!items.length) return void listEl.append(h('div', { class: 'muted small' }, 'No matching crates.'));
      listEl.append(h('div', { class: 'pkg-grid' }, ...items.map((c) => {
        const checked = selected.has(c.name);
        const toggle = h('input', { type: 'checkbox', checked, onchange: () => { if (toggle.checked) selected.add(c.name); else selected.delete(c.name); renderSnippet(); } });
        return h('div', { class: 'pkg-card' },
          h('div', { class: 'pkg-hdr' }, toggle, h('strong', c.name), tag(c.version, 'blue'), tag(c.category, '')),
          h('div', { class: 'small' }, c.role),
          h('pre', { class: 'pkg-code' }, c.cargo),
          h('div', { class: 'small muted' }, 'Built-in zero-crate equivalent: ', h('span', { class: 'mono' }, c.builtin)));
      })));
    }

    const body = h('div', { class: 'page-scroll' },
      h('div', { class: 'card pad', style: 'margin-bottom:14px' },
        h('div', { class: 'row gap8', style: 'flex-wrap:wrap;margin-bottom:6px' },
          h('strong', 'Built-in Engine Policy (rust/Cargo.toml)'),
          tag('0 external crates', 'green'),
          tag('276 native ops', 'blue')),
        h('div', { class: 'small muted' },
          'The core ', h('span', { class: 'mono' }, 'sqv-engine'), ' binary compiles offline with Rust stdlib only (no crates.io network fetch). ',
          'When you export a BPMN diagram from Business Processes as Rust (Flowable-style), it compiles standalone with ', h('span', { class: 'mono' }, 'rustc --edition 2021'),
          ' and invokes ', h('span', { class: 'mono' }, 'sqv-engine'), ' directly. Use the external crates below when extending an exported workflow into a standalone microservice.'),
        h('div', { class: 'row gap8', style: 'margin-top:8px' },
          btn('Open Business Processes', { icon: 'bpmn', sm: true, onClick: () => ctx.nav('process') }),
          btn('Inspect Native Engine Ops', { icon: 'bolt', sm: true, onClick: () => ctx.nav('engine') }))),
      h('div', { class: 'row gap8', style: 'margin-bottom:8px;flex-wrap:wrap' }, searchIn, catSel),
      listEl,
      h('div', { class: 'card pad' },
        h('div', { class: 'row gap8', style: 'margin-bottom:8px' },
          h('strong', 'Generated Cargo.toml & Rust Imports'),
          btn('Copy Cargo.toml', { icon: 'copy', sm: true, onClick: () => copyText(cargoOut.textContent).then(() => toast('Copied Cargo.toml', 'ok', 1400)) }),
          btn('Copy use imports', { icon: 'copy', sm: true, onClick: () => copyText(useOut.textContent).then(() => toast('Copied imports', 'ok', 1400)) })),
        cargoOut,
        h('div', { style: 'height:8px' }),
        useOut),
      h('div', { class: 'card pad', style: 'margin-top:14px' },
        h('div', { class: 'row gap8', style: 'margin-bottom:8px;flex-wrap:wrap' },
          h('strong', 'Real-Time BPMN & sqv-engine Workflow Code Samples'),
          tag('End-to-end runnable', 'green')),
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'Each real-time workflow combines BPMN 2.0 Pools/Lanes, native sqv-engine service tasks, Python script tasks, and Flowable-style Rust codegen. Click "Load Full BPMN in Studio" to open and run the complete diagram.'),
        h('div', { class: 'pkg-grid' }, ...ENGINE_WORKFLOW_SNIPPETS.map((s) => {
          const payloadText = JSON.stringify(s.payload, null, 2);
          return h('div', { class: 'pkg-card' },
            h('div', { class: 'pkg-hdr' },
              h('strong', s.title),
              tag(s.category, 'blue'),
              tag(s.operation, 'green')),
            h('div', { class: 'row gap8', style: 'margin:4px 0' },
              btn('Load Full BPMN in Studio', { icon: 'bpmn', sm: true, kind: 'primary', onClick: () => { sessionStorage.setItem('sqv.loadExample', s.id); ctx.nav('process'); } }),
              btn('Copy Python', { icon: 'copy', sm: true, onClick: () => copyText(s.pythonCode).then(() => toast('Copied Python snippet', 'ok', 1400)) }),
              btn('Copy Rust', { icon: 'copy', sm: true, onClick: () => copyText(s.rustCode).then(() => toast('Copied Rust snippet', 'ok', 1400)) })),
            h('div', { class: 'small muted' }, 'BPMN Service Task (sqv-engine JSON payload):'),
            h('pre', { class: 'pkg-code' }, payloadText),
            h('div', { class: 'small muted' }, 'BPMN Script Task (Python):'),
            h('pre', { class: 'pkg-code' }, s.pythonCode),
            h('div', { class: 'small muted' }, 'Flowable-Style Rust (call_sqv_engine):'),
            h('pre', { class: 'pkg-code' }, s.rustCode));
        }))));

    el.append(head, body);
    renderList();
    renderSnippet();
  },
};
