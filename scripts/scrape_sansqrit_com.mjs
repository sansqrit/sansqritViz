/**
 * scripts/scrape_sansqrit_com.mjs — Crawls https://www.sansqrit.com/ (via sitemap.xml + internal links),
 * extracts every page's structured text and code examples, and builds a Hugging Face uploadable
 * dataset under datasets/sansqrit_com_hf/.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'datasets', 'sansqrit_com_hf');
const BASE = 'https://www.sansqrit.com';
const MAX_PAGES = 250;
const SYS_PROMPT = 'You are an expert assistant on the Sansqrit quantum computing language and visual DSL (www.sansqrit.com). Explain concepts clearly, provide accurate Sansqrit/OpenQASM/Python/Rust code examples, and cite exact syntax from the extracted site corpus.';

fs.mkdirSync(OUT_DIR, { recursive: true });
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const decodeHtml = (s) => String(s || '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));

const stripTags = (html) => decodeHtml(
  String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim(),
);

function detectLang(attr, code) {
  const m = /lang(?:uage)?-([a-z0-9_+-]+)/i.exec(attr || '');
  if (m) return m[1].toLowerCase();
  if (/OPENQASM/i.test(code)) return 'qasm';
  if (/^\s*(fn |use |let mut |impl )/m.test(code)) return 'rust';
  if (/^\s*(def |import |from .+ import )/m.test(code)) return 'python';
  if (/^\s*\{[\s\S]*"[\w-]+"\s*:/m.test(code)) return 'json';
  if (/\b(qubit|circuit|hadamard|cnot|measure|qreg|sq|sansqrit)\b/i.test(code)) return 'sansqrit';
  return 'text';
}

function normalizeUrl(raw, fromUrl) {
  try {
    const u = new URL(raw, fromUrl);
    if (u.hostname === 'sansqrit-26c92.web.app' || u.hostname === 'sansqrit.com' || u.hostname === 'www.sansqrit.com') {
      u.protocol = 'https:';
      u.hostname = 'www.sansqrit.com';
      u.hash = '';
      u.search = '';
      return u.toString();
    }
  } catch { /* ignore */ }
  return null;
}

function seededShuffle(arr, seed = 20261225) {
  const out = [...arr];
  let s = seed >>> 0;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function fetchText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'SansqritDatasetBot/1.0' } });
  if (!r.ok) return { status: r.status, type: r.headers.get('content-type') || '', text: '' };
  return { status: r.status, type: r.headers.get('content-type') || '', text: await r.text() };
}

// 1. Seed queue from sitemap.xml + homepage
const queue = [`${BASE}/`];
const seen = new Set(queue);
try {
  const sm = await fetchText(`${BASE}/sitemap.xml`);
  if (sm.status === 200) {
    for (const m of sm.text.matchAll(/<loc>([^<]+)<\/loc>/gi)) {
      const nu = normalizeUrl(m[1].trim(), BASE);
      if (nu && !seen.has(nu)) { seen.add(nu); queue.push(nu); }
    }
  }
} catch { /* ignore */ }

console.log(`Seeded ${queue.length} URL(s) from sitemap.xml + homepage`);

const pages = [];
const codeRows = [];
let idx = 0;

while (idx < queue.length && pages.length < MAX_PAGES) {
  const url = queue[idx++];
  if (/\.(png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|css|map|zip|pdf|mp4|wasm)$/i.test(url)) continue;
  let res;
  try { res = await fetchText(url); } catch (e) { console.log(`  ERR ${url}: ${e.message}`); continue; }
  if (res.status !== 200 || !res.text) { console.log(`  SKIP [${res.status}] ${url}`); continue; }

  const isHtml = res.type.includes('html') || /^\s*<!doctype|<html/i.test(res.text);
  if (!isHtml) {
    // Capture JSON / JS / text data files if linked
    const pth = new URL(url).pathname;
    if (res.text.length > 0 && res.text.length < 2_000_000) {
      pages.push({
        id: `page_${pages.length + 1}`,
        url,
        path: pth,
        title: path.basename(pth),
        meta_description: '',
        headings: [],
        text: res.text.slice(0, 100000),
        code_count: 0,
      });
    }
    continue;
  }

  const html = res.text;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? decodeHtml(titleMatch[1]).trim() : url;
  const descMatch = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html);
  const metaDesc = descMatch ? decodeHtml(descMatch[1]).trim() : '';

  const headings = [];
  for (const m of html.matchAll(/<h([1-4])[^>]*>([\s\S]*?)<\/h\1>/gi)) {
    const t = stripTags(m[2]).replace(/\s+/g, ' ').trim();
    if (t) headings.push({ level: Number(m[1]), text: t });
  }

  // Extract <pre> blocks (and any standalone <code class="..."> blocks)
  const localSeen = new Set();
  let codeCount = 0;
  for (const m of html.matchAll(/<pre([^>]*)>([\s\S]*?)<\/pre>/gi)) {
    const inner = m[2];
    const cm = /<code([^>]*)>([\s\S]*?)<\/code>/i.exec(inner);
    const attr = (cm ? cm[1] : '') + ' ' + m[1];
    const code = decodeHtml(stripTags(cm ? cm[2] : inner)).trim();
    if (code.length < 12 || localSeen.has(code)) continue;
    localSeen.add(code);
    codeCount++;
    const lang = detectLang(attr, code);
    codeRows.push({
      id: `code_${codeRows.length + 1}`,
      source_url: url,
      page_title: title,
      language: lang,
      code,
    });
  }

  // Discover internal links
  for (const m of html.matchAll(/href=["']([^"'#]+)(?:#[^"']*)?["']/gi)) {
    const href = m[1].trim();
    if (/^(mailto:|javascript:|tel:)/i.test(href)) continue;
    const nu = normalizeUrl(href, url);
    if (nu && !seen.has(nu) && !/\.(png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|css|map|zip|pdf|mp4|wasm)$/i.test(nu)) {
      seen.add(nu);
      queue.push(nu);
    }
  }

  const text = stripTags(html);
  pages.push({
    id: `page_${pages.length + 1}`,
    url,
    path: new URL(url).pathname,
    title,
    meta_description: metaDesc,
    headings: headings.slice(0, 80),
    text: text.slice(0, 120000),
    code_count: codeCount,
  });
  console.log(`  OK  [${pages.length}] ${url} (codes=${codeCount}, chars=${text.length})`);
}

// Build SFT instruction rows
const sftAll = [];
for (const p of pages) {
  if (p.text.length < 40) continue;
  const instr = `Summarize the Sansqrit documentation page "${p.title}" (${p.path}) and explain what it teaches.`;
  const out = `${p.meta_description ? `${p.meta_description}\n\n` : ''}${p.text.slice(0, 6000)}`;
  sftAll.push({
    id: `page:${p.id}`,
    source: 'pages',
    instruction: instr,
    input: p.url,
    output: out,
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: instr },
      { role: 'assistant', content: out },
    ],
  });
}
for (const c of codeRows) {
  const instr = `Provide a ${c.language} code example from the Sansqrit page "${c.page_title}" (${c.source_url}).`;
  const out = `\`\`\`${c.language}\n${c.code}\n\`\`\``;
  sftAll.push({
    id: `code:${c.id}`,
    source: 'code_examples',
    instruction: instr,
    input: c.source_url,
    output: out,
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: instr },
      { role: 'assistant', content: out },
    ],
  });
}

const shuffled = seededShuffle(sftAll, 20261225);
const splitAt = Math.floor(shuffled.length * 0.9);
const sftTrain = shuffled.slice(0, splitAt);
const sftVal = shuffled.slice(splitAt);

const writeJsonl = (name, rows) => {
  const txt = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  fs.writeFileSync(path.join(OUT_DIR, name), txt, 'utf8');
  return { file: name, rows: rows.length, bytes: Buffer.byteLength(txt, 'utf8'), sha256: sha256(txt) };
};

const filesMeta = [
  writeJsonl('pages.jsonl', pages),
  writeJsonl('code_examples.jsonl', codeRows),
  writeJsonl('sft_instruction_all.jsonl', sftAll),
  writeJsonl('sft_train.jsonl', sftTrain),
  writeJsonl('sft_val.jsonl', sftVal),
];

const manifest = {
  name: 'sansqrit-com-quantum-corpus',
  source_site: BASE,
  version: '1.0.0',
  license: 'apache-2.0',
  pages_count: pages.length,
  code_examples_count: codeRows.length,
  sft_total: sftAll.length,
  files: filesMeta,
};
fs.writeFileSync(path.join(OUT_DIR, 'dataset_manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

const hfCard = `---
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

Extracted directly from \`https://www.sansqrit.com/\` (sitemap + internal pages), containing full readable documentation pages, extracted code snippets (Sansqrit DSL, OpenQASM, Python, Rust, JSON), and instruction-tuning SFT chat splits.

## Contents

| File | Rows | Description |
|---|---:|---|
${filesMeta.map((f) => `| \`${f.file}\` | ${f.rows} | ${(f.bytes / 1024).toFixed(1)} KiB · sha256 \`${f.sha256.slice(0, 12)}…\` |`).join('\n')}

## Quick Load

\`\`\`python
from datasets import load_dataset
ds = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "sft")
codes = load_dataset("sansqrit/sansqrit-com-quantum-corpus", "code_examples")
print(codes["train"][0]["code"])
\`\`\`
`;
fs.writeFileSync(path.join(OUT_DIR, 'README.md'), hfCard, 'utf8');

const uploadPy = `"""Upload datasets/sansqrit_com_hf/ to Hugging Face Hub."""
import argparse
from pathlib import Path

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--repo", default="sansqrit/sansqrit-com-quantum-corpus")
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
fs.writeFileSync(path.join(OUT_DIR, 'upload_to_hf.py'), uploadPy, 'utf8');

console.log('DONE:', JSON.stringify(manifest, null, 2));
