/**
 * public/app/docs/block_guides.js — Builds detailed, nested block-by-block
 * reference articles (Part 9) and native Rust Engine group guides (Part 10) directly from
 * the live `/api/v4/flow/catalog` payload so ports and settings never drift from the code.
 */

const ANALOGY_BY_GROUP = {
  Sources: 'Think of this block like opening a supply pantry to pull raw data into your pipeline.',
  Rows: 'Like sorting and filtering index cards to keep only the records you need.',
  Columns: 'Like trimming, renaming, or adding computed columns to a spreadsheet table.',
  Combine: 'Like matching two tables side by side on a shared key column.',
  Summarise: 'Like grouping records into buckets to compute totals, counts, and averages.',
  Quality: 'Like an inspection checklist scanning a dataset for missing or out-of-range values.',
  Learn: 'Like fitting a model on labeled examples so it can predict unseen cases.',
  Plan: 'Like an operations planner finding the lowest-cost, shortest, or best-balanced schedule.',
  Algorithms: 'A packaged quantum subroutine ready to drop directly onto your circuit wires.',
  Circuits: 'A workbench for building, compiling, measuring, and translating quantum circuits.',
  Run: 'The execution stage that runs your quantum circuit ideally or under realistic hardware noise.',
  'Quantum studies': 'A dedicated physics toolkit for chemistry, spin models, error correction, and QML.',
  Charts: 'A plotting stage that turns result tables into readable offline SVG charts.',
  Outputs: 'The final step that displays a table, writes a file, or exports a report.',
  Flow: 'Control-flow blocks, checkpoints, and script nodes that coordinate pipeline execution.',
  BPMN: 'Process-engine blocks that bring BPMN rules, gateways, and Rust export into Flows.',
};

function fmtPorts(list) {
  if (!list || !list.length) return '- *(none — this is a starter or end block)*';
  return list.map((p) => `- **\`${p.id}\`** (*${p.type}*${p.optional ? ', optional' : ''}${p.many ? ', many wires' : ''}) — ${p.label}`).join('\n');
}

function fmtParams(list) {
  if (!list || !list.length) return '- *(no settings needed — works right out of the box!)*';
  return list.slice(0, 12).map((p) => `- **${p.label}** (\`${p.id}\`, *${p.type}*${p.required ? ', required' : ''}${p.default !== undefined && p.default !== '' ? `, default: \`${String(p.default).slice(0, 40)}\`` : ''})`).join('\n');
}

/**
 * Turn `/api/v4/flow/catalog` into ~210+ nested articles:
 *   - Part 9: one guide for EVERY non-engine block (core + BPMN, ~188 blocks)
 *   - Part 10: one guide for EVERY `Engine: <Group>` suite (all 276 Rust ops!)
 */
export function buildDynamicBlockArticles(catalog) {
  const blocks = catalog?.blocks || [];
  const out = [];

  // Part 9 — Every core & BPMN block individually
  const nonEngine = blocks.filter((b) => !b.native && !b.retired);
  for (const b of nonEngine) {
    const analogy = ANALOGY_BY_GROUP[b.group] || 'A helpful building block you can snap into any Flow Canvas pipeline!';
    const body = [
      `## 1. What Does **${b.name}** Do?`,
      b.about || 'A composable block in the Flow Canvas visual studio.',
      '',
      `## 2. Plugs (Inputs & Outputs)`,
      `### Input Ports (Left Side)`,
      fmtPorts(b.in),
      `### Output Ports (Right Side)`,
      fmtPorts(b.out),
      '',
      `## 3. Settings You Can Tune`,
      fmtParams(b.params),
      '',
      `## 4. How to Use It in 3 Easy Steps`,
      `1. Open **Flow Canvas** (\`#/flow\`) and click **${b.group}** in the left rail.`,
      `2. Drag **${b.name}** (\`${b.id}\`) onto the canvas${b.in?.length ? ` and connect a matching *${b.in[0].type}* wire into \`${b.in[0].id}\`` : ''}.`,
      `3. Press **Run** (or **Preview**) and click **${b.name}** → **Data** tab to inspect results!`,
    ].join('\n');

    out.push({
      id: `blk-${b.id}`,
      section: '9. Every Flow Block Guide',
      sub: b.group,
      title: `${b.name} (\`${b.id}\`)`,
      kidAnalogy: analogy,
      body,
      diagram: b.group === 'BPMN' ? 'bpmn_pool_lane' : (b.group === 'Algorithms' || b.group === 'Circuits' || b.group === 'Run' ? 'bell_circuit' : 'flow_pipeline'),
      route: 'flow',
      tryIt: `Search \`${b.name}\` in the Flow Canvas palette and snap it onto a blank canvas!`,
      sourceDoc: null,
    });
  }

  // Part 10 — Every native Rust `Engine: <Group>` family (all 276 ops!)
  const engGroups = new Map();
  for (const b of blocks) {
    if (!b.native) continue;
    const g = b.group || 'Engine: Other';
    if (!engGroups.has(g)) engGroups.set(g, []);
    engGroups.get(g).push(b);
  }
  for (const [grp, ops] of [...engGroups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const clean = grp.replace(/^Engine:\s*/, '');
    const listMd = ops.map((o) => `### ${o.name} (\`${o.native}\`)\n${o.about || 'Native zero-crate Rust operation.'}`).join('\n\n');
    out.push({
      id: `eng-${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      section: '10. Native Rust Engine Groups',
      sub: 'All 276 Zero-Crate Ops',
      title: `${clean} (${ops.length} ops)`,
      kidAnalogy: `A turbo-charged shelf of ${ops.length} offline Rust math tools built straight into sqv-engine.exe!`,
      body: `## 1. Overview\nThis native Rust engine group contains **${ops.length}** zero-crate operation(s) accessible from **Native Engine** (\`#/engine\`), **Flow Canvas** (\`#/flow\` → \`${grp}\`), **Business Processes** (\`serviceTask\`), **CLI**, **Python**, and **REST** (\`POST /api/v4/engine/<op>\`).\n\n## 2. Operations in ${clean}\n${listMd}`,
      diagram: 'matrix_engine',
      route: 'engine',
      tryIt: `Open **Native Engine** (\`#/engine\`) and run \`${ops[0].native}\` with its built-in example JSON!`,
      sourceDoc: 'docs/ENGINE_API.md',
    });
  }

  return out;
}
