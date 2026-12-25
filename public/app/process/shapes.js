/**
 * public/app/process/shapes.js — how each BPMN element is drawn.
 *
 * The notation is BPMN 2.0's own: a circle with a thin ring for a start event and a thick one for an
 * end, a double ring for an intermediate event, a rounded rectangle for an activity with its kind in
 * the top-left corner, a diamond for a gateway, a page with a folded corner for data. The markers
 * are drawn as paths here so the canvas needs no images and prints cleanly.
 */
import { h } from '../ui.js';

/** Small marker paths, drawn in a 16×16 box and placed by the caller. */
export const MARKS = {
  message: 'M1 3.5h14v9H1zM1 3.5l7 5.5 7-5.5',
  timer: 'M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14zM8 4v4.2l2.8 1.8',
  error: 'M2 14l3.4-8.2 2.9 4.3L13.6 2l-3.3 8.3-3-4.2z',
  escalation: 'M8 1.5l5 12.5-5-5.2-5 5.2z',
  signal: 'M8 2l6.5 11.5h-13z',
  terminate: 'M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4z',
  cancel: 'M3 3l10 10M13 3L3 13',
  compensate: 'M7.5 3v10L1.5 8zM14.5 3v10L8.5 8z',
  condition: 'M2.5 2h11v12h-11zM5 5.2h6M5 8h6M5 10.8h4',
  link: 'M2 6.5h7V4l5 4-5 4v-2.5H2z',
  user: 'M8 7.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2zM2.6 14c.5-2.8 2.7-4 5.4-4s4.9 1.2 5.4 4',
  service: 'M8 10.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8zM8 1.4l1 2 2.2-.6.8 2.1 2 1-.6 2.2.6 2.2-2 1-.8 2.1-2.2-.6-1 2-1-2-2.2.6-.8-2.1-2-1 .6-2.2L1 7.9l2-1 .8-2.1 2.2.6z',
  script: 'M4.5 2h7l-1.2 2.4h-5zM3 5.6h10v8.4H3zM5.2 8h5.6M5.2 10.6h4',
  rule: 'M2 2.5h12v11H2zM2 6h12M6 6v7.5',
  send: 'M1.5 4h13v8h-13zM1.5 4l6.5 5 6.5-5',
  receive: 'M1.5 4h13v8h-13zM1.5 12l5-4M14.5 12l-5-4',
  manual: 'M3 8.5V5.8c0-.6.9-.7 1 0l.2 1.6V3.2c0-.8 1.2-.8 1.2 0v3.3V2.4c0-.8 1.2-.8 1.2 0v4.1V3.4c0-.8 1.2-.8 1.2 0v5.1c0 2.6-1 4.5-3 4.5-1.9 0-2.8-1.4-2.8-4.5z',
  quantum: 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 1.5c3.6 0 6.5 2.9 6.5 6.5S11.6 14.5 8 14.5 1.5 11.6 1.5 8 4.4 1.5 8 1.5zM2.2 5.4c2.8-1.6 8.8-1.6 11.6 0M2.2 10.6c2.8 1.6 8.8 1.6 11.6 0',
  cloud: 'M4.5 12.5h7a2.75 2.75 0 0 0 .4-5.47A4 4 0 0 0 4.3 6.6 2.95 2.95 0 0 0 4.5 12.5z',
  call: 'M2 3h12v10H2zM4.5 5.5h7v5h-7z',
  sub: 'M2 3h12v10H2zM8 6v4M6 8h4',
  store: 'M2 4c0-1.1 2.7-2 6-2s6 .9 6 2v8c0 1.1-2.7 2-6 2s-6-.9-6-2zM2 4c0 1.1 2.7 2 6 2s6-.9 6-2',
  in: 'M4 8h8M8 4l4 4-4 4', out: 'M12 8H4M8 4L4 8l4 4',
  x: 'M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8',
  plus: 'M8 3.4v9.2M3.4 8h9.2',
  circle: 'M8 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  event: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 11.8A3.8 3.8 0 1 0 8 4.2a3.8 3.8 0 0 0 0 7.6z',
  star: 'M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4',
};

const svg = (tag, attrs, ...kids) => h(tag, attrs, ...kids);

/** The outline of one node, as SVG, in its own coordinates (0,0 is its top-left corner). */
export function nodeShape(def, node) {
  const { w, h: hh } = node;
  switch (def.shape) {
    case 'event': return [svg('circle', { class: 'pc-shell', cx: w / 2, cy: hh / 2, r: w / 2 - 1 }),
      def.ring === 'double' ? svg('circle', { class: 'pc-inner', cx: w / 2, cy: hh / 2, r: w / 2 - 4.5 }) : null];
    case 'gateway': return [svg('path', { class: 'pc-shell', d: `M${w / 2} 1L${w - 1} ${hh / 2} ${w / 2} ${hh - 1} 1 ${hh / 2}Z` })];
    case 'data': return [svg('path', { class: 'pc-shell', d: `M1 1h${w - 12}l10 10v${hh - 12}H1Z` }), svg('path', { class: 'pc-mark', d: `M${w - 11} 1v10h10` })];
    case 'pool': return [
      svg('rect', { class: 'pc-pool-hdr', x: 1, y: 1, width: 31, height: hh - 2, rx: 2 }),
      svg('rect', { class: 'pc-shell', x: 1, y: 1, width: w - 2, height: hh - 2, rx: 3 }),
      svg('line', { class: 'pc-mark', x1: 32, y1: 1, x2: 32, y2: hh - 1 }),
    ];
    case 'lane': return [
      svg('rect', { class: 'pc-lane-hdr', x: 1, y: 1, width: 26, height: hh - 2 }),
      svg('rect', { class: 'pc-shell', x: 1, y: 1, width: w - 2, height: hh - 2 }),
      svg('line', { class: 'pc-mark', x1: 27, y1: 1, x2: 27, y2: hh - 1 }),
    ];
    case 'group': return [svg('rect', { class: 'pc-shell', x: 1, y: 1, width: w - 2, height: hh - 2, rx: 8 })];
    case 'annotation': return [svg('path', { class: 'pc-mark', d: `M12 1H1v${hh - 2}h11` })];
    default: return [svg('rect', { class: 'pc-shell', x: 1, y: 1, width: w - 2, height: hh - 2, rx: 9 })];
  }
}

/** Where a marker sits inside a node, and how big. */
export function markerPlacement(def, node) {
  if (def.shape === 'event') return { x: node.w / 2 - 8, y: node.h / 2 - 8, scale: 0.78 };
  if (def.shape === 'gateway') return { x: node.w / 2 - 8, y: node.h / 2 - 8, scale: 1 };
  if (def.shape === 'data') return { x: 6, y: node.h - 22, scale: 0.7 };
  return { x: 7, y: 7, scale: 0.85 };
}

/** The whole node, ready to put on the canvas. */
export function drawNode(def, node, state = {}) {
  const place = markerPlacement(def, node);
  const marker = def.marker && MARKS[def.marker] ? svg('g', { transform: `translate(${place.x} ${place.y}) scale(${place.scale})` }, svg('path', { class: 'pc-mark', d: MARKS[def.marker] })) : null;
  const label = node.name || def.name;
  const isContainer = def.shape === 'pool' || def.shape === 'lane';
  const lines = wrap(label, isContainer ? 26 : def.shape === 'task' ? 15 : 18, isContainer ? 1 : def.shape === 'task' ? 3 : 2);
  const below = def.shape === 'event' || def.shape === 'gateway' || def.shape === 'data';
  const text = isContainer
    ? svg('text', { class: 'pc-label pc-lane-label', 'text-anchor': 'middle', transform: `translate(${def.shape === 'pool' ? 19 : 16} ${node.h / 2}) rotate(-90)` }, lines[0])
    : def.shape === 'group'
      ? svg('text', { class: 'pc-label', 'text-anchor': 'start', x: 12, y: 18 }, lines[0])
      : svg('text', { class: 'pc-label', 'text-anchor': 'middle', x: node.w / 2, y: below ? node.h + 14 : node.h / 2 - (lines.length - 1) * 7 + 4 },
        ...lines.map((line, i) => svg('tspan', { x: node.w / 2, dy: i ? 14 : 0 }, line)));
  const resizable = def.shape === 'pool' || def.shape === 'lane' || def.shape === 'group';
  const ports = (def.shape === 'lane' || def.shape === 'group')
    ? []
    : [[node.w / 2, 0], [node.w, node.h / 2], [node.w / 2, node.h], [0, node.h / 2]].map(([x, y], i) => svg('circle', { class: 'pc-port', cx: x, cy: y, r: 4.5, 'data-port': i }));
  return svg('g', {
    class: ['pc-node', `shape-${def.shape}`, def.ring ? `ring-${def.ring}` : '', def.filled ? 'is-filled' : '', def.runs === 'draw' ? 'is-draw-only' : '',
      def.shape === 'group' ? 'is-group' : '', def.shape === 'pool' ? 'is-pool' : '',
      state.selected ? 'is-selected' : '', state.problem ? 'has-problem' : '', state.state ? `state-${state.state}` : ''].filter(Boolean).join(' '),
    transform: `translate(${node.x} ${node.y})`, 'data-id': node.id, tabindex: 0,
  },
  ...nodeShape(def, node).filter(Boolean), marker, text,
  state.visits > 1 ? svg('text', { class: 'pc-visits', x: node.w - 4, y: -4, 'text-anchor': 'end' }, `×${state.visits}`) : null,
  ...ports,
  state.selected && resizable ? svg('rect', { class: 'pc-resize', x: node.w - 9, y: node.h - 9, width: 9, height: 9, rx: 2, 'data-resize': 'se' }) : null);
}

function wrap(text, width, maxLines) {
  const words = String(text).split(/\s+/), lines = [];
  let line = '';
  for (const word of words) {
    if (!line) line = word;
    else if ((line + ' ' + word).length <= width) line += ' ' + word;
    else { lines.push(line); line = word; }
    if (lines.length === maxLines) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines) { const last = lines[maxLines - 1]; if (words.join(' ').length > lines.join(' ').length) lines[maxLines - 1] = last.slice(0, width - 1) + '…'; }
  return lines.length ? lines : [''];
}

/** An orthogonal line from one node to another, BPMN style: out of the side, into the side. */
export function routeFlow(a, b, waypoints) {
  if (waypoints && waypoints.length >= 2) return waypoints;
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const sideways = Math.abs(bc.x - ac.x) >= Math.abs(bc.y - ac.y);
  if (sideways) {
    const from = { x: bc.x > ac.x ? a.x + a.w : a.x, y: ac.y };
    const to = { x: bc.x > ac.x ? b.x : b.x + b.w, y: bc.y };
    if (Math.abs(from.y - to.y) < 2) return [from, to];
    const mid = (from.x + to.x) / 2;
    return [from, { x: mid, y: from.y }, { x: mid, y: to.y }, to];
  }
  const from = { x: ac.x, y: bc.y > ac.y ? a.y + a.h : a.y };
  const to = { x: bc.x, y: bc.y > ac.y ? b.y : b.y + b.h };
  if (Math.abs(from.x - to.x) < 2) return [from, to];
  const mid = (from.y + to.y) / 2;
  return [from, { x: from.x, y: mid }, { x: to.x, y: mid }, to];
}

export const pathOf = (points) => points.map((p, i) => `${i ? 'L' : 'M'}${Math.round(p.x)} ${Math.round(p.y)}`).join(' ');

/** The arrow head at the end of a line, pointing the way the last segment goes. */
export function arrowHead(points, kind = 'sequenceFlow') {
  const end = points[points.length - 1], prev = points[points.length - 2] || end;
  const angle = Math.atan2(end.y - prev.y, end.x - prev.x), size = 9;
  const p = (a, r) => `${end.x - r * Math.cos(angle - a)} ${end.y - r * Math.sin(angle - a)}`;
  if (kind === 'association') return null;
  if (kind === 'messageFlow' || kind === 'dataAssociation') return h('path', { class: 'pc-arrow open', d: `M${p(0.42, size)}L${end.x} ${end.y}L${p(-0.42, size)}` });
  return h('path', { class: 'pc-arrow', d: `M${end.x} ${end.y}L${p(0.38, size)}L${p(-0.38, size)}Z` });
}

/** The little diamond BPMN puts at the start of a conditional flow, and the slash of a default one. */
export function flowDecoration(points, flow) {
  const a = points[0], b = points[1] || points[0];
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const at = (r) => ({ x: a.x + r * Math.cos(angle), y: a.y + r * Math.sin(angle) });
  if (flow.default) { const s = at(4), e = at(14); const n = { x: -Math.sin(angle) * 5, y: Math.cos(angle) * 5 }; return h('path', { class: 'pc-mark', d: `M${s.x - n.x} ${s.y + n.y}L${e.x + n.x} ${e.y - n.y}`, stroke: 'currentColor' }); }
  if (flow.condition || (flow.filter && (flow.filter.conditions || []).length)) {
    const c = at(8), half = 7, n = { x: -Math.sin(angle), y: Math.cos(angle) };
    const tip1 = { x: a.x, y: a.y }, tip2 = at(2 * half);
    const side1 = { x: c.x + n.x * 4.5, y: c.y + n.y * 4.5 }, side2 = { x: c.x - n.x * 4.5, y: c.y - n.y * 4.5 };
    return h('path', { class: 'pc-cond-mark', d: `M${tip1.x} ${tip1.y}L${side1.x} ${side1.y}L${tip2.x} ${tip2.y}L${side2.x} ${side2.y}Z` });
  }
  return null;
}
