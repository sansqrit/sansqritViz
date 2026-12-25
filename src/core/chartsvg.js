/**
 * src/core/chartsvg.js — charts as plain SVG text, so that the same picture is shown in the
 * browser, saved to a file and put into a report. Colours are CSS variables with light-theme
 * defaults; both sets were checked for colour-blind separation and contrast.
 */
export const SERIES = ['#0369A1', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300'];
export const SERIES_DARK = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300'];
const C = (i) => `var(--fc${i + 1},${SERIES[i]})`, INK = 'var(--text,#161616)', INK2 = 'var(--text2,#5F6B7A)', GRID = 'var(--border,#E1EAF1)', BACK = 'var(--bg,#fff)';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r = (x) => +x.toFixed(2), W = 720, FONT = 'font-family="Inter,Segoe UI,Arial,sans-serif"';
export function short(v) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'number') return String(v);
  const a = Math.abs(v);
  if (a >= 1e4) for (const [s, n] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (a >= s) return `${+(v / s).toPrecision(3)}${n}`;
  return a && a < 1e-3 ? v.toExponential(1) : (+v.toPrecision(4)).toLocaleString('en-US', { maximumFractionDigits: 4 });
}
const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
const text = (x, y, s, o = {}) => `<text x="${r(x)}" y="${r(y)}" font-size="${o.size || 12}" fill="${o.ink || INK2}" text-anchor="${o.at || 'start'}"${o.bold ? ' font-weight="600"' : ''}${o.turn ? ` transform="rotate(${o.turn} ${r(x)} ${r(y)})"` : ''}>${esc(s)}</text>`;
const tip = (s) => `<title>${esc(s)}</title>`;
/** Round tick marks that cover [a, b]. */
export function ticks(a, b, n = 5) {
  if (a === b) { a -= 1; b += 1; }
  const raw = (b - a) / n, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw * 0.999), out = [];
  for (let v = Math.floor(a / step + 1e-9) * step; ; v += step) { out.push(+v.toPrecision(12)); if (v >= b - step * 1e-9) break; }
  return out;
}
const wrap = (title, h, body, label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${r(h)}" ${FONT} role="img" aria-label="${esc(label || title || 'Chart')}">${title ? text(16, 24, cut(title, 90), { size: 15, ink: INK, bold: true }) : ''}${body}</svg>`;
const legend = (list, y) => { let x = 16; return list.map((n, i) => { const s = `<rect x="${r(x)}" y="${y - 9}" width="10" height="10" rx="2" fill="${C(i)}"/>${text(x + 15, y, cut(n, 24))}`; x += 34 + Math.min(24, String(n).length) * 6.6; return s; }).join(''); };
const top = (title, many) => (title ? 38 : 12) + (many ? 24 : 0);
const column = (x, y, w, h, up) => { const k = Math.min(4, w / 2, h); return h < 0.5 ? `M${r(x)} ${r(y)}h${r(w)}v1h${r(-w)}z` : up ? `M${r(x)} ${r(y + h)}V${r(y + k)}q0 ${-r(k)} ${r(k)} ${-r(k)}h${r(w - 2 * k)}q${r(k)} 0 ${r(k)} ${r(k)}V${r(y + h)}z` : `M${r(x)} ${r(y)}V${r(y + h - k)}q0 ${r(k)} ${r(k)} ${r(k)}h${r(w - 2 * k)}q${r(k)} 0 ${r(k)} ${-r(k)}V${r(y)}z`; };
function yAxis(t, y, x0, x1, name, y0) { return t.map((v) => `<line x1="${x0}" x2="${x1}" y1="${r(y(v))}" y2="${r(y(v))}" stroke="${GRID}"/>${text(x0 - 8, y(v) + 4, short(v), { at: 'end', size: 11 })}`).join('') + (name ? text(16, y0 - 8, cut(name, 60), { size: 11 }) : ''); }
/** Labels under the x axis: as many as fit, tilted when they are long. */
function xLabels(labels, x, y, gap) {
  const long = Math.max(...labels.map((l) => String(l).length)), tilt = long * 6.4 > gap, every = Math.max(1, Math.ceil((tilt ? 15 : long * 6.4 + 8) / gap));
  return { h: tilt ? Math.min(90, 16 + long * 4.6) : 24, svg: labels.map((l, i) => (i % every ? '' : tilt ? text(x(i) + 3, y + 14, cut(l, 18), { at: 'end', size: 11, turn: -40 }) : text(x(i), y + 17, l, { at: 'middle', size: 11 }))).join('') };
}

/** labels: [text]; series: [{name, values}] */
export function bars({ title, labels, series, stacked, yName, horizontal }) {
  if (horizontal) return rowsChart({ title, labels, values: series[0].values });
  const many = series.length > 1, y0 = top(title, many) + (yName ? 16 : 0), H = 240, x0 = 64, x1 = W - 16, gap = (x1 - x0) / labels.length;
  const sums = stacked ? labels.map((_, i) => [series.reduce((a, s) => a + Math.max(0, s.values[i] ?? 0), 0), series.reduce((a, s) => a + Math.min(0, s.values[i] ?? 0), 0)]) : [], all = stacked ? sums.flat() : series.flatMap((s) => s.values.map((v) => v ?? 0));
  const t = ticks(Math.min(0, ...all), Math.max(0, ...all)), y = (v) => y0 + H - ((v - t[0]) / (t[t.length - 1] - t[0])) * H, k = stacked ? 1 : series.length, w = Math.max(1, Math.min(24, (gap * 0.72 - 2 * (k - 1)) / k)), x = (i) => x0 + gap * (i + 0.5);
  let b = yAxis(t, y, x0, x1, yName, y0);
  labels.forEach((l, i) => { let up = 0, down = 0; series.forEach((s, j) => { const v = s.values[i]; if (v === null || v === undefined) return; const from = stacked ? (v >= 0 ? up : down) : 0, to = from + v; if (stacked) { if (v >= 0) up = to; else down = to; } const a = Math.min(y(from), y(to)), h = Math.abs(y(to) - y(from)) - (stacked && from ? 2 : 0), px = stacked ? x(i) - w / 2 : x(i) - (k * w + 2 * (k - 1)) / 2 + j * (w + 2); b += `<path class="mark" d="${column(px, a, w, Math.max(0, h), v >= 0)}" fill="${C(j)}">${tip(`${l}${many ? ` · ${s.name}` : ''}: ${short(v)}`)}</path>`; if (!many && labels.length <= 12) b += text(x(i), v >= 0 ? a - 5 : a + h + 13, short(v), { at: 'middle', size: 11, ink: INK }); }); });
  const xl = xLabels(labels, x, y0 + H, gap); b += `<line x1="${x0}" x2="${x1}" y1="${r(y(0))}" y2="${r(y(0))}" stroke="${INK2}"/>${xl.svg}`;
  return wrap(title, y0 + H + xl.h + 8, (many ? legend(series.map((s) => s.name), title ? 48 : 22) : '') + b);
}
function rowsChart({ title, labels, values }) {
  const y0 = top(title), h = 26, long = Math.min(200, Math.max(...labels.map((l) => String(l).length)) * 6.8 + 24), lo = Math.min(0, ...values), hi = Math.max(0, ...values), span = hi - lo || 1, x = (v) => long + ((v - lo) / span) * (W - long - 76);
  return wrap(title, y0 + labels.length * h + 10, labels.map((l, i) => { const y = y0 + i * h + 4, a = Math.min(x(0), x(values[i] ?? 0)), w = Math.abs(x(values[i] ?? 0) - x(0)); return `${text(long - 8, y + 13, cut(l, 28), { at: 'end' })}<rect class="mark" x="${r(a)}" y="${y}" width="${r(Math.max(1, w))}" height="18" rx="4" fill="${C(0)}">${tip(`${l}: ${short(values[i])}`)}</rect>${text(a + w + 6, y + 13, short(values[i]), { ink: INK })}`; }).join('') + `<line x1="${r(x(0))}" x2="${r(x(0))}" y1="${y0}" y2="${y0 + labels.length * h}" stroke="${INK2}"/>`);
}
/** Lines over equally spaced labels, or over numbers when every x is a number. */
export function lines({ title, x: xs, series, area, yName, points }) {
  const many = series.length > 1, y0 = top(title, many) + (yName ? 16 : 0), H = 240, x0 = 64, x1 = W - 24, num = xs.every((v) => typeof v === 'number'), all = series.flatMap((s) => s.values.filter((v) => v !== null && v !== undefined));
  const t = ticks(Math.min(...all, ...(area ? [0] : [])), Math.max(...all, ...(area ? [0] : []))), y = (v) => y0 + H - ((v - t[0]) / (t[t.length - 1] - t[0])) * H, tx = num ? ticks(Math.min(...xs), Math.max(...xs), 7) : null;
  const x = num ? (i) => x0 + ((xs[i] - tx[0]) / (tx[tx.length - 1] - tx[0])) * (x1 - x0) : (i) => x0 + ((x1 - x0) * (i + 0.5)) / xs.length;
  let b = yAxis(t, y, x0, x1, yName, y0);
  series.forEach((s, j) => { let d = '', pen = false, first = null, last = null, dots = ''; s.values.forEach((v, i) => { if (v === null || v === undefined) { pen = false; return; } d += `${pen ? 'L' : 'M'}${r(x(i))} ${r(y(v))}`; if (!pen) first = x(i); last = x(i); pen = true; dots += `<circle class="hit" cx="${r(x(i))}" cy="${r(y(v))}" r="${points || xs.length <= 24 ? 4 : 3}" fill="${C(j)}" stroke="${BACK}" stroke-width="2"${points || xs.length <= 24 ? '' : ' opacity="0"'}>${tip(`${short(xs[i])}${many ? ` · ${s.name}` : ''}: ${short(v)}`)}</circle>`; }); if (area && !many && first !== null) b += `<path d="${d}L${r(last)} ${r(y(Math.max(0, t[0])))}L${r(first)} ${r(y(Math.max(0, t[0])))}z" fill="${C(j)}" opacity=".12"/>`; b += `<path d="${d}" fill="none" stroke="${C(j)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${dots}`; });
  let foot = 24; if (num) b += tx.map((v) => text(x0 + ((v - tx[0]) / (tx[tx.length - 1] - tx[0])) * (x1 - x0), y0 + H + 17, short(v), { at: 'middle', size: 11 })).join(''); else { const xl = xLabels(xs, x, y0 + H, (x1 - x0) / xs.length); b += xl.svg; foot = xl.h; }
  return wrap(title, y0 + H + foot + 8, (many ? legend(series.map((s) => s.name), title ? 48 : 22) : '') + b);
}
export function scatter({ title, groups, xName, yName }) {
  const many = groups.length > 1, y0 = top(title, many) + 16, H = 280, x0 = 64, x1 = W - 24, px = groups.flatMap((g) => g.points.map((p) => p[0])), py = groups.flatMap((g) => g.points.map((p) => p[1])), tx = ticks(px.reduce((a, b) => Math.min(a, b), Infinity), px.reduce((a, b) => Math.max(a, b), -Infinity), 7), ty = ticks(py.reduce((a, b) => Math.min(a, b), Infinity), py.reduce((a, b) => Math.max(a, b), -Infinity));
  const x = (v) => x0 + ((v - tx[0]) / (tx[tx.length - 1] - tx[0])) * (x1 - x0), y = (v) => y0 + H - ((v - ty[0]) / (ty[ty.length - 1] - ty[0])) * H, shape = [(a, b) => `<circle class="mark" cx="${a}" cy="${b}" r="4.5"`, (a, b) => `<rect class="mark" x="${r(a - 4)}" y="${r(b - 4)}" width="8" height="8"`, (a, b) => `<path class="mark" d="M${a} ${r(b - 5)}L${r(a + 5)} ${r(b + 4)}H${r(a - 5)}z"`];
  return wrap(title, y0 + H + 44, (many ? legend(groups.map((g) => g.name), title ? 48 : 22) : '') + yAxis(ty, y, x0, x1, yName, y0) + tx.map((v) => text(x(v), y0 + H + 17, short(v), { at: 'middle', size: 11 })).join('') + text((x0 + x1) / 2, y0 + H + 36, cut(xName, 60), { at: 'middle', size: 11 }) + groups.map((g, i) => g.points.map((p) => `${shape[i % 3](r(x(p[0])), r(y(p[1])))} fill="${C(i)}" stroke="${BACK}" stroke-width="1.5">${tip(`${many ? `${g.name}: ` : ''}${xName} ${short(p[0])}, ${yName} ${short(p[1])}`)}${['</circle>', '</rect>', '</path>'][i % 3]}`).join('')).join(''));
}
export function histogram({ title, values, bins, xName }) {
  const lo = values.reduce((a, b) => Math.min(a, b), Infinity), hi = values.reduce((a, b) => Math.max(a, b), -Infinity), t = ticks(lo, hi, bins || Math.min(30, Math.max(5, Math.ceil(Math.log2(values.length) + 1)))), n = t.length - 1, count = new Array(n).fill(0);
  for (const v of values) count[Math.min(n - 1, Math.max(0, Math.floor(((v - t[0]) / (t[n] - t[0])) * n)))]++;
  const y0 = top(title) + 16, H = 240, x0 = 64, x1 = W - 16, ty = ticks(0, Math.max(...count)), y = (v) => y0 + H - (v / ty[ty.length - 1]) * H, w = (x1 - x0) / n, every = Math.ceil(46 / w);
  return { counts: count, edges: t, svg: wrap(title, y0 + H + 44, yAxis(ty, y, x0, x1, 'Rows', y0) + count.map((c, i) => `<path class="mark" d="${column(x0 + i * w + 1, y(c), Math.max(1, w - 2), y0 + H - y(c), true)}" fill="${C(0)}">${tip(`${short(t[i])} to ${short(t[i + 1])}: ${c}`)}</path>`).join('') + t.map((v, i) => (i % every ? '' : text(x0 + i * w, y0 + H + 17, short(v), { at: 'middle', size: 11 }))).join('') + text((x0 + x1) / 2, y0 + H + 36, cut(xName, 60), { at: 'middle', size: 11 })) };
}
export function donut({ title, labels, values }) {
  const total = values.reduce((a, b) => a + b, 0), y0 = top(title), cx = 140, cy = y0 + 118, R = 104, q = 62; let a0 = -Math.PI / 2, b = '';
  labels.forEach((l, i) => { const a1 = a0 + (values[i] / total) * 2 * Math.PI, big = a1 - a0 > Math.PI ? 1 : 0, p = (k, a) => `${r(cx + k * Math.cos(a))} ${r(cy + k * Math.sin(a))}`; const d = values[i] === total ? `M${cx} ${cy - R}a${R} ${R} 0 1 1 -.01 0zM${cx} ${cy - q}a${q} ${q} 0 1 0 .01 0z` : `M${p(R, a0)}A${R} ${R} 0 ${big} 1 ${p(R, a1)}L${p(q, a1)}A${q} ${q} 0 ${big} 0 ${p(q, a0)}z`; b += `<path class="mark" d="${d}" fill="${C(i)}" fill-rule="evenodd" stroke="${BACK}" stroke-width="2">${tip(`${l}: ${short(values[i])} (${((100 * values[i]) / total).toFixed(1)}%)`)}</path>`; const y = cy - labels.length * 13 + i * 26 + 16; b += `<rect x="290" y="${r(y - 10)}" width="11" height="11" rx="2" fill="${C(i)}"/>${text(309, y, cut(l, 30), { ink: INK })}${text(620, y, `${short(values[i])}`, { at: 'end', ink: INK })}${text(690, y, `${((100 * values[i]) / total).toFixed(1)}%`, { at: 'end' })}`; a0 = a1; });
  return wrap(title, y0 + 240, b + text(cx, cy + 6, short(total), { at: 'middle', size: 20, ink: INK, bold: true }));
}
export function heat({ title, rows, columns, values }) {
  const flat = values.flat().filter((v) => v !== null), lo = Math.min(...flat), hi = Math.max(...flat), two = lo < 0 && hi > 0, m = Math.max(Math.abs(lo), Math.abs(hi)) || 1, y0 = top(title), left = Math.min(170, Math.max(...rows.map((x) => String(x).length)) * 6.8 + 24), w = (W - left - 16) / columns.length, h = Math.min(38, Math.max(18, w)), xl = xLabels(columns, (i) => left + (i + 0.5) * w, y0 + rows.length * h, w);
  const mix = (v) => { const s = two ? Math.abs(v) / m : hi === lo ? 1 : (v - lo) / (hi - lo); return [two && v < 0 ? C(1) : C(0), r(0.08 + 0.92 * s)]; };
  return wrap(title, y0 + rows.length * h + xl.h + 8, values.map((row, i) => text(left - 8, y0 + (i + 0.5) * h + 4, cut(rows[i], 24), { at: 'end', size: 11 }) + row.map((v, j) => { if (v === null) return ''; const [c, o] = mix(v); return `<rect class="mark" x="${r(left + j * w + 1)}" y="${r(y0 + i * h + 1)}" width="${r(w - 2)}" height="${r(h - 2)}" rx="2" fill="${c}" fill-opacity="${o}">${tip(`${rows[i]} · ${columns[j]}: ${short(v)}`)}</rect>${w > 42 && rows.length <= 20 ? `<text x="${r(left + (j + 0.5) * w)}" y="${r(y0 + (i + 0.5) * h + 4)}" font-size="11" text-anchor="middle" fill="${o > 0.62 ? '#fff' : INK}" pointer-events="none">${esc(short(v))}</text>` : ''}`; }).join('')).join('') + xl.svg);
}
export function boxes({ title, groups, yName }) {
  const all = groups.flatMap((g) => [g.lo, g.hi, ...g.out]), t = ticks(Math.min(...all), Math.max(...all)), y0 = top(title) + 16, H = 250, x0 = 64, x1 = W - 16, gap = (x1 - x0) / groups.length, y = (v) => y0 + H - ((v - t[0]) / (t[t.length - 1] - t[0])) * H, w = Math.min(48, gap * 0.6), xl = xLabels(groups.map((g) => g.name), (i) => x0 + gap * (i + 0.5), y0 + H, gap);
  return wrap(title, y0 + H + xl.h + 8, yAxis(t, y, x0, x1, yName, y0) + groups.map((g, i) => { const c = x0 + gap * (i + 0.5); return `<g class="mark">${tip(`${g.name}: median ${short(g.median)}, half of the rows from ${short(g.q1)} to ${short(g.q3)}`)}<path d="M${r(c)} ${r(y(g.lo))}V${r(y(g.q1))}M${r(c)} ${r(y(g.q3))}V${r(y(g.hi))}" stroke="${C(0)}" stroke-width="2"/><rect x="${r(c - w / 2)}" y="${r(y(g.q3))}" width="${r(w)}" height="${r(Math.max(1, y(g.q1) - y(g.q3)))}" rx="3" fill="${C(0)}" fill-opacity=".25" stroke="${C(0)}" stroke-width="1.5"/><path d="M${r(c - w / 2)} ${r(y(g.median))}h${r(w)}" stroke="${C(0)}" stroke-width="3"/></g>${g.out.slice(0, 200).map((v) => `<circle class="mark" cx="${r(c)}" cy="${r(y(v))}" r="4" fill="${C(1)}" stroke="${BACK}" stroke-width="2">${tip(`${g.name}: ${short(v)}`)}</circle>`).join('')}`; }).join('') + xl.svg);
}
export function tile({ title, value, note, goal }) {
  const share = goal ? Math.max(0, Math.min(1, value / goal)) : null;
  return wrap('', share === null ? 128 : 152, `${text(20, 32, cut(title, 70), { size: 14 })}${text(20, 84, typeof value === 'number' ? short(value) : cut(value, 26), { size: 46, ink: INK, bold: true })}${share === null ? '' : `<rect x="20" y="102" width="420" height="10" rx="5" fill="${C(0)}" fill-opacity=".18"/><rect x="20" y="102" width="${r(Math.max(10, 420 * share))}" height="10" rx="5" fill="${C(0)}"/>${text(450, 112, `${Math.round((100 * value) / goal)}% of ${short(goal)}`, { ink: INK })}`}${note ? text(20, share === null ? 112 : 138, cut(note, 90)) : ''}`, `${title}: ${short(value)}`);
}
