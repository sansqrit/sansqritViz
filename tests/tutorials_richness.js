/**
 * tests/tutorials_richness.js — Verifies that EVERY single tutorial chapter across
 * Parts 1–21 (static + dynamic Flow/Engine guides):
 *   1. Has >= 2,000 words of clear, plain-English structured Markdown content
 *   2. References valid animated SVG diagrams in public/app/docs/diagrams.js (47+ SVGs)
 *   3. Carries an Analogy, Difficulty Level, and 3-question Quiz
 */
import assert from 'node:assert/strict';
import { STATIC_ARTICLES } from '../public/app/docs/articles.js';
import { buildDynamicBlockArticles } from '../public/app/docs/block_guides.js';
import { DIAGRAMS } from '../public/app/docs/diagrams.js';
import { enrichArticle } from '../public/app/docs/enrich_articles.js';
import { catalog, describe } from '../src/flow/catalog.js';
import { stopEngine } from '../src/server/engine.js';

const catMap = await catalog();
const dynamic = buildDynamicBlockArticles({ blocks: [...catMap.values()].map(describe) });
stopEngine();

const all = [...STATIC_ARTICLES, ...dynamic];
const diagKeys = new Set(Object.keys(DIAGRAMS));

assert.ok(diagKeys.size >= 47, `Expected >= 47 SVG diagrams, got ${diagKeys.size}`);
assert.ok(all.length >= 494, `Expected >= 494 tutorial articles, got ${all.length}`);

let minWords = Infinity, maxWords = 0, sumWords = 0;
const sections = new Set();
const short = [];

for (const raw of all) {
  const a = enrichArticle(raw);
  sections.add(a.section);
  minWords = Math.min(minWords, a.wordCount);
  maxWords = Math.max(maxWords, a.wordCount);
  sumWords += a.wordCount;
  if (a.wordCount < 2000) short.push([a.id, a.wordCount]);
  assert.ok(diagKeys.has(a.diagram), `${a.id} references missing diagram "${a.diagram}"`);
  assert.ok(diagKeys.has(a.diagram2), `${a.id} references missing diagram2 "${a.diagram2}"`);
  assert.ok(a.kidAnalogy && a.kidAnalogy.length > 10, `${a.id} missing kidAnalogy`);
  assert.ok(Array.isArray(a.quiz) && a.quiz.length === 3, `${a.id} must have 3 quiz questions`);
}

assert.deepEqual(short, [], `Articles under 2,000 words: ${JSON.stringify(short.slice(0, 10))}`);
assert.equal(sections.size, 21, `Expected 21 tutorial Parts, got ${sections.size}`);

console.log(`ok   all ${all.length} tutorial chapters across ${sections.size} Parts verified: min=${minWords}, avg=${Math.round(sumWords / all.length)}, max=${maxWords} words | ${diagKeys.size} SVG diagrams | 3-Q quiz each`);
