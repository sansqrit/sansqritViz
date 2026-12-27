/**
 * src/flow/quantum_domains_frontiers.js — Combines the 20 NEW deeply researched
 * 2025–2026 worldwide quantum domain groups (500 NEW examples: Q501–Q1000):
 *   - Biology & Life Sciences: 6 groups × 25 = 150 examples (Q501–Q650)
 *   - Astronomy & Astrophysics: 6 groups × 25 = 150 examples (Q651–Q800)
 *   - 2026 Worldwide Frontiers: 8 groups × 25 = 200 examples (Q801–Q1000)
 */
import { BIOLOGY_GROUPS } from './domains_biology.js';
import { ASTRONOMY_GROUPS } from './domains_astronomy.js';
import { FRONTIER_2026_GROUPS } from './domains_frontiers_2026.js';

export const QUANTUM_FRONTIER_GROUPS = [
  ...BIOLOGY_GROUPS,
  ...ASTRONOMY_GROUPS,
  ...FRONTIER_2026_GROUPS,
];
