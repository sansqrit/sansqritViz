/**
 * public/app/flow/route.js — the shape of a connection.
 *
 * Connections leave a block on the right and arrive on the left, and turn only at right angles with
 * a rounded corner, which is what makes a diagram readable at a glance. A connection the reader has
 * moved keeps its own corners; everything else is worked out from where the two blocks sit.
 */
import { box, portAt } from './model.js';

const STUB = 22;          // how far a connection leaves a block before it may turn
const CLEAR = 26;         // how far it stays away from a block it has to go around

/** The corner points of one connection, from the source port to the arrow head. */
export function waypoints(doc, link) {
  const a = doc.node(link.from), b = doc.node(link.to);
  if (!a || !b) return [];
  const ad = doc.def(a), bd = doc.def(b);
  if (!ad || !bd) return [];
  const from = portAt(a, ad, 'out', link.out), to = portAt(b, bd, 'in', link.in);
  const start = { x: from.x, y: from.y }, end = { x: to.x, y: to.y };
  if (link.bends?.length) return clean([start, ...link.bends.map((p) => ({ x: p.x, y: p.y })), end]);

  const s = { x: start.x + STUB, y: start.y }, e = { x: end.x - STUB, y: end.y };
  if (Math.abs(start.y - end.y) < 1 && end.x > start.x) return clean([start, end]);
  if (e.x >= s.x) return clean([start, s, { x: (s.x + e.x) / 2, y: s.y }, { x: (s.x + e.x) / 2, y: e.y }, e, end]);

  // The target sits left of the source, so the connection goes around both blocks.
  const ab = box(a, ad), bb = box(b, bd);
  const overUnder = (start.y <= end.y ? -1 : 1);
  const lane = overUnder < 0 ? Math.min(ab.y, bb.y) - CLEAR : Math.max(ab.y + ab.h, bb.y + bb.h) + CLEAR;
  return clean([start, s, { x: s.x, y: lane }, { x: e.x, y: lane }, e, end]);
}

/** Drops points that sit on top of each other or in the middle of a straight run. */
export function clean(points) {
  const out = [];
  for (const p of points) { const last = out[out.length - 1]; if (!last || Math.abs(last.x - p.x) > 0.5 || Math.abs(last.y - p.y) > 0.5) out.push({ x: p.x, y: p.y }); }
  for (let i = 1; i < out.length - 1;) {
    const a = out[i - 1], b = out[i], c = out[i + 1];
    const straight = (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5);
    if (straight) out.splice(i, 1); else i++;
  }
  return out;
}

/** An SVG path with rounded corners through those points. */
export function pathOf(points, radius = 8) {
  if (points.length < 2) return '';
  let d = `M ${r(points[0].x)} ${r(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], before = points[i - 1], after = points[i + 1];
    const inLen = Math.hypot(p.x - before.x, p.y - before.y), outLen = Math.hypot(after.x - p.x, after.y - p.y);
    const k = Math.max(0, Math.min(radius, inLen / 2, outLen / 2));
    if (k < 1) { d += ` L ${r(p.x)} ${r(p.y)}`; continue; }
    const a = towards(p, before, k), b = towards(p, after, k);
    d += ` L ${r(a.x)} ${r(a.y)} Q ${r(p.x)} ${r(p.y)} ${r(b.x)} ${r(b.y)}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${r(last.x)} ${r(last.y)}`;
}
const towards = (p, q, k) => { const len = Math.hypot(q.x - p.x, q.y - p.y) || 1; return { x: p.x + ((q.x - p.x) / len) * k, y: p.y + ((q.y - p.y) / len) * k }; };
const r = (v) => Math.round(v * 10) / 10;

/** The middle of the longest straight run, which is where a label reads best. */
export function labelAt(points) {
  if (points.length < 2) return { x: 0, y: 0, horizontal: true };
  let best = 0, len = -1;
  for (let i = 1; i < points.length; i++) { const d = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y); if (d > len) { len = d; best = i; } }
  const a = points[best - 1], b = points[best];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, horizontal: Math.abs(a.y - b.y) < 0.5 };
}

/** One handle per straight run, so a run can be dragged sideways. The two end stubs stay put. */
export function segments(points) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const vertical = Math.abs(a.x - b.x) < 0.5;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 14) continue;
    if (i === 1 || i === points.length - 1) continue;
    out.push({ index: i, vertical, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, a, b });
  }
  return out;
}

/** Moves one straight run sideways and gives back the corners to keep. */
export function dragSegment(points, index, dx, dy) {
  const next = points.map((p) => ({ ...p }));
  const a = next[index - 1], b = next[index], vertical = Math.abs(a.x - b.x) < 0.5;
  if (vertical) { a.x += dx; b.x += dx; } else { a.y += dy; b.y += dy; }
  return clean(next).slice(1, -1);
}

/** How far a point is from the connection, used for clicking and for dropping a block on it. */
export function distanceTo(points, p) {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) best = Math.min(best, toSegment(p, points[i - 1], points[i]));
  return best;
}
function toSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
