/**
 * public/app/docs/block_guides.js — Builds detailed, nested, kid-friendly block-by-block
 * reference articles (Part 9) and native Rust Engine group guides (Part 10) directly from
 * the live `/api/v4/flow/catalog` payload so ports and settings never drift from the code!
 */

const ANALOGY_BY_GROUP = {
  Sources: 'Think of this block like opening the kitchen pantry to grab fresh ingredients!',
  Rows: 'Like sorting LEGO pieces or baseball cards to keep just the ones you need!',
  Columns: 'Like trimming, renaming, or adding brand-new columns to your notebook table!',
  Combine: 'Like snapping two halves of a puzzle together using a matching clue!',
  Summarise: 'Like pouring a giant bowl of marbles into neat piles so you can count them fast!',
  Quality: 'Like a detective’s magnifying glass hunting for missing or weird values!',
  Learn: 'Like training a tiny robot helper to spot patterns and guess what comes next!',
  Plan: 'Like a super-smart trip planner finding the cheapest, fastest, or fairest choice!',
  Algorithms: 'Like a famous magic trick ready to drop onto your quantum wire!',
  Circuits: 'Like a workbench for building, twisting, measuring, and translating circuits!',
  Run: 'Like pressing LAUNCH to watch your quantum circuit run with or without noise!',
  'Quantum studies': 'Like a real science kit for molecules, magnets, error correction, and QML!',
  Charts: 'Like a box of bright crayons turning numbers into pictures you can read at a glance!',
  Outputs: 'Like putting your finished project in a shiny frame or saving it to disk!',
  Flow: 'Like traffic lights, pause buttons, and helper code steering your flow!',
  BPMN: 'Like a team-playbook block bringing BPMN rules, gateways, and Rust export into Flows!',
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
