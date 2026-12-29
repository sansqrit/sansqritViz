/**
 * src/core/repro_bundle.js — Zero-dependency pure JS utilities for:
 *   1. Standards-compliant PKZIP archive builder (STORE + IEEE 802.3 CRC-32)
 *   2. Exact LCS line-by-line diff engine for Workspace version history
 *   3. Multi-run statistical comparison (TVD, Hellinger fidelity, Bhattacharyya)
 *   4. Reproducible Paper Bundle (.zip) generator for Jobs, Campaigns & 3D Lab
 */

// ── 1. Pure JS CRC-32 & PKZIP Builder (zero dependencies, Browser + Node) ───
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function toBytes(content) {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  return new TextEncoder().encode(String(content ?? ''));
}

function dosTimeDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = Math.max(1980, d.getUTCFullYear()) - 1980;
  const dosDate = ((year & 0x7F) << 9) | (((d.getUTCMonth() + 1) & 0x0F) << 5) | (d.getUTCDate() & 0x1F);
  const dosTime = ((d.getUTCHours() & 0x1F) << 11) | ((d.getUTCMinutes() & 0x3F) << 5) | ((d.getUTCSeconds() >> 1) & 0x1F);
  return { dosTime, dosDate };
}

/**
 * Build a valid standard PKZIP archive (STORE method 0, UTF-8 names) as Uint8Array.
 * @param {Array<{name: string, content: string|Uint8Array, date?: Date}>} entries
 * @returns {Uint8Array}
 */
export function buildZip(entries = []) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const enc = new TextEncoder();

  for (const entry of entries) {
    const cleanName = String(entry.name || 'file.txt').replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = enc.encode(cleanName);
    const data = toBytes(entry.content);
    const crc = crc32(data);
    const { dosTime, dosDate } = dosTimeDate(entry.date);

    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034B50, true); // Local file header signature
    lv.setUint16(4, 20, true);         // Version needed (2.0)
    lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
    lv.setUint16(8, 0, true);          // Compression method: STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014B50, true); // Central directory signature
    cv.setUint16(4, 20, true);         // Version made by
    cv.setUint16(6, 20, true);         // Version needed
    cv.setUint16(8, 0x0800, true);     // UTF-8 flag
    cv.setUint16(10, 0, true);         // Method: STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);    // Relative offset of local header
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054B50, true);   // EOCD signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.length; }
  for (const p of centralParts) { out.set(p, pos); pos += p.length; }
  out.set(eocd, pos);
  return out;
}

/** Parse filenames & uncompressed entries back out of a STORE ZIP archive (for round-trip tests & import). */
export function readZipEntries(bytes) {
  const u8 = toBytes(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const dec = new TextDecoder();
  const out = [];
  let pos = 0;
  while (pos + 30 <= u8.length && dv.getUint32(pos, true) === 0x04034B50) {
    const method = dv.getUint16(pos + 8, true);
    const crc = dv.getUint32(pos + 14, true);
    const compSize = dv.getUint32(pos + 18, true);
    const nameLen = dv.getUint16(pos + 26, true);
    const extraLen = dv.getUint16(pos + 28, true);
    const name = dec.decode(u8.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = u8.subarray(dataStart, dataStart + compSize);
    out.push({ name, method, crc, size: compSize, data, text: method === 0 ? dec.decode(data) : null });
    pos = dataStart + compSize;
  }
  return out;
}

// ── 2. Exact LCS Line Diff Engine ───────────────────────────────────────────
/**
 * Compute line-level diff between two strings. Falls back gracefully for huge files (>800 lines).
 * @returns {{ ops: Array<{kind:'same'|'add'|'del', lineA:number|null, lineB:number|null, text:string}>, added: number, removed: number, unchanged: number }}
 */
export function lineDiff(oldText, newText) {
  const a = String(oldText ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = String(newText ?? '').replace(/\r\n/g, '\n').split('\n');
  const m = a.length, n = b.length;

  // Trim identical prefix & suffix for speed
  let pre = 0;
  while (pre < m && pre < n && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < m - pre && suf < n - pre && a[m - 1 - suf] === b[n - 1 - suf]) suf++;

  const aMid = a.slice(pre, m - suf);
  const bMid = b.slice(pre, n - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ kind: 'same', lineA: i + 1, lineB: i + 1, text: a[i] });

  if (aMid.length * bMid.length <= 250000) {
    const M = aMid.length, N = bMid.length;
    const dp = Array.from({ length: M + 1 }, () => new Uint32Array(N + 1));
    for (let i = M - 1; i >= 0; i--) {
      for (let j = N - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < M && j < N) {
      if (aMid[i] === bMid[j]) { ops.push({ kind: 'same', lineA: pre + i + 1, lineB: pre + j + 1, text: aMid[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ kind: 'del', lineA: pre + i + 1, lineB: null, text: aMid[i] }); i++; }
      else { ops.push({ kind: 'add', lineA: null, lineB: pre + j + 1, text: bMid[j] }); j++; }
    }
    while (i < M) { ops.push({ kind: 'del', lineA: pre + i + 1, lineB: null, text: aMid[i] }); i++; }
    while (j < N) { ops.push({ kind: 'add', lineA: null, lineB: pre + j + 1, text: bMid[j] }); j++; }
  } else {
    for (let i = 0; i < aMid.length; i++) ops.push({ kind: 'del', lineA: pre + i + 1, lineB: null, text: aMid[i] });
    for (let j = 0; j < bMid.length; j++) ops.push({ kind: 'add', lineA: null, lineB: pre + j + 1, text: bMid[j] });
  }

  for (let k = 0; k < suf; k++) {
    const ai = m - suf + k, bi = n - suf + k;
    ops.push({ kind: 'same', lineA: ai + 1, lineB: bi + 1, text: a[ai] });
  }

  let added = 0, removed = 0, unchanged = 0;
  for (const op of ops) {
    if (op.kind === 'add') added++;
    else if (op.kind === 'del') removed++;
    else unchanged++;
  }
  return { ops, added, removed, unchanged };
}

// ── 3. Multi-Run Statistical Comparison ─────────────────────────────────────
function normalizeCounts(counts) {
  if (!counts || typeof counts !== 'object') return null;
  const entries = Object.entries(counts).filter(([, v]) => Number.isFinite(Number(v)) && Number(v) > 0);
  const total = entries.reduce((s, [, v]) => s + Number(v), 0);
  if (!total) return null;
  const probs = {};
  for (const [k, v] of entries) probs[k] = Number(v) / total;
  return { probs, total };
}

export function distributionDistance(countsA, countsB) {
  const a = normalizeCounts(countsA), b = normalizeCounts(countsB);
  if (!a || !b) return null;
  const keys = new Set([...Object.keys(a.probs), ...Object.keys(b.probs)]);
  let tvd = 0, bc = 0;
  for (const k of keys) {
    const pa = a.probs[k] || 0, pb = b.probs[k] || 0;
    tvd += Math.abs(pa - pb);
    bc += Math.sqrt(pa * pb);
  }
  tvd *= 0.5;
  const hellingerFidelity = Math.min(1, bc * bc);
  const hellingerDistance = Math.sqrt(Math.max(0, 1 - Math.min(1, bc)));
  return { tvd, hellingerFidelity, hellingerDistance, sharedOutcomes: keys.size };
}

/** Compare 2..N run records (summary or full detail) side by side. */
export function compareRuns(runs = []) {
  const rows = runs.map((r) => {
    const counts = r?.result?.counts || r?.counts || null;
    const norm = normalizeCounts(counts);
    const top = norm ? Object.entries(norm.probs).sort((a, b) => b[1] - a[1])[0] : null;
    return {
      id: r.id,
      name: r.name || r.id,
      kind: r.kind || 'run',
      backend: r.backend || r.passport?.backend || 'unknown',
      exact: r.exact ?? r.passport?.exact ?? null,
      status: r.status || 'unknown',
      qubits: r.qubits ?? r.circuit?.qubits ?? null,
      shots: r.shots ?? norm?.total ?? r.passport?.shots ?? null,
      durationMs: r.durationMs ?? r.passport?.runtimeMs ?? null,
      topOutcome: top ? `${top[0]} (${(top[1] * 100).toFixed(1)}%)` : '—',
      counts,
    };
  });
  const pairwise = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const dist = distributionDistance(rows[i].counts, rows[j].counts);
      if (dist) pairwise.push({ a: rows[i].name, b: rows[j].name, idA: rows[i].id, idB: rows[j].id, ...dist });
    }
  }
  return { rows, pairwise };
}

// ── 4. Reproducible Paper Bundle (.zip) Builder ─────────────────────────────
export function buildPaperReproBundle(run, opts = {}) {
  const id = run?.id || `run_${Date.now().toString(36)}`;
  const title = run?.name || id;
  const passport = run?.passport || {};
  const counts = run?.result?.counts || null;
  const qasm = opts.qasm || (run?.circuit ? circuitJsonToQasmFallback(run.circuit) : null);
  const year = new Date(run?.startedAt || Date.now()).getUTCFullYear();
  const citeKey = `sansqrit_${String(id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}_${year}`;

  const entries = [];
  entries.push({
    name: 'README.md',
    content: [
      `# Reproducibility Bundle — ${title}`,
      '',
      `- **Run ID**: \`${id}\``,
      `- **Started**: ${run?.startedAt || new Date().toISOString()}`,
      `- **Backend**: ${passport.backend || run?.backend || 'local'}`,
      `- **Exactness**: ${passport.exact === true || run?.exact === true ? 'Exact' : 'Approximate / Hardware'}`,
      `- **Shots**: ${passport.shots ?? run?.shots ?? 'N/A'}`,
      `- **Seed**: ${passport.seed ?? run?.seed ?? 'N/A'}`,
      '',
      '## Contents',
      '- `run_record.json` — Complete Sansqrit Visual run record',
      '- `passport.json` — Evidence passport & provenance metadata',
      qasm ? '- `circuit.qasm` — OpenQASM 3.0 circuit representation' : null,
      counts ? '- `counts.csv` — Measurement counts & probabilities' : null,
      '- `citation.bib` — BibTeX software/experiment citation',
      '- `reproduce.py` — Standalone Python reproduction script',
    ].filter(Boolean).join('\n') + '\n',
  });
  entries.push({ name: 'run_record.json', content: JSON.stringify(run, null, 2) + '\n' });
  entries.push({ name: 'passport.json', content: JSON.stringify(passport, null, 2) + '\n' });
  if (qasm) entries.push({ name: 'circuit.qasm', content: qasm + '\n' });
  if (counts) {
    const total = Object.values(counts).reduce((s, n) => s + Number(n || 0), 0) || 1;
    const csv = ['bitstring,count,probability', ...Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k},${v},${(Number(v) / total).toFixed(8)}`)].join('\n');
    entries.push({ name: 'counts.csv', content: csv + '\n' });
  }
  entries.push({
    name: 'citation.bib',
    content: `@misc{${citeKey},\n  title        = {${title} (Sansqrit Visual Reproducibility Bundle)},\n  author       = {Sansqrit Visual User},\n  year         = {${year}},\n  howpublished = {Generated locally with Sansqrit Visual v${passport?.versions?.app || '4.0.0'}},\n  note         = {Run ID: ${id}, Backend: ${passport.backend || run?.backend || 'local'}}\n}\n`,
  });
  entries.push({
    name: 'reproduce.py',
    content: [
      '"""Auto-generated reproduction script for Sansqrit Visual run."""',
      'import json, pathlib',
      'rec = json.loads(pathlib.Path("run_record.json").read_text(encoding="utf-8"))',
      'print("Run ID:", rec.get("id"))',
      'print("Backend:", rec.get("backend"))',
      'print("Shots:", rec.get("shots"), "Seed:", rec.get("seed"))',
      'counts = (rec.get("result") or {}).get("counts")',
      'if counts:',
      '    top = sorted(counts.items(), key=lambda kv: -kv[1])[:8]',
      '    print("Top outcomes:", top)',
    ].join('\n') + '\n',
  });
  return { filename: `repro-bundle-${id}.zip`, bytes: buildZip(entries), entries: entries.map((e) => e.name) };
}

function circuitJsonToQasmFallback(c) {
  if (!c || !Array.isArray(c.ops)) return null;
  const lines = ['OPENQASM 3.0;', 'include "stdgates.inc";', `qubit[${c.qubits || 1}] q;`];
  if (c.clbits) lines.push(`bit[${c.clbits}] c;`);
  for (const op of c.ops) {
    const g = String(op.gate || '').toLowerCase();
    if (g === 'measure') {
      const q = op.qubits?.[0] ?? 0, b = op.clbits?.[0] ?? q;
      lines.push(`c[${b}] = measure q[${q}];`);
    } else if (g === 'barrier') {
      lines.push(`barrier ${(op.qubits || []).map((q) => `q[${q}]`).join(', ')};`);
    } else {
      const p = op.params?.length ? `(${op.params.join(', ')})` : '';
      lines.push(`${g}${p} ${(op.qubits || []).map((q) => `q[${q}]`).join(', ')};`);
    }
  }
  return lines.join('\n');
}
