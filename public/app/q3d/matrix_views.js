import { h, mount } from '../ui.js';

export function pureDensity(amplitudes) {
  const n = amplitudes.length / 2;
  const re = [], im = [];
  for (let i = 0; i < n; i++) {
    const real = [], imaginary = [];
    for (let j = 0; j < n; j++) {
      real.push(amplitudes[2 * i] * amplitudes[2 * j] + amplitudes[2 * i + 1] * amplitudes[2 * j + 1]);
      imaginary.push(amplitudes[2 * i + 1] * amplitudes[2 * j] - amplitudes[2 * i] * amplitudes[2 * j + 1]);
    }
    re.push(real);
    im.push(imaginary);
  }
  return { re, im };
}

export function numberText(value) {
  if (!Number.isFinite(value)) return '—';
  return Math.abs(value) < 1e-12 ? '0' : Number(value.toPrecision(6)).toString();
}

export function matrixInspector(matrix, { label = 'Matrix', basisQubits = null } = {}) {
  const { re, im } = matrix;
  const rows = re.length, cols = re[0]?.length;
  if (!cols || !rows) return h('p', 'No matrix data returned.');
  const pageSize = 8;
  let mode = 'real', rowStart = 0, colStart = 0;
  const caption = h('p');
  const table = h('div', { class: 'q3d-work-table', role: 'region', tabindex: '0', 'aria-label': label });
  const get = (r, c) => {
    const a = re[r][c], b = im?.[r]?.[c] ?? 0;
    if (mode === 'imaginary') return b;
    if (mode === 'magnitude') return Math.hypot(a, b);
    if (mode === 'phase') return a === 0 && b === 0 ? NaN : Math.atan2(b, a);
    return a;
  };
  const basis = index => basisQubits === null ? String(index) : index.toString(2).padStart(basisQubits, '0');
  const choices = [['real', 'Real'], ['imaginary', 'Imaginary'], ['magnitude', 'Magnitude'], ['phase', 'Phase (rad)']];
  function select(label, choices, apply) {
    return h('label', { class: 'q3d-work-field' }, label,
      h('select', { class: 'select', onchange: e => { apply(e.target.value); draw(); } },
        choices.map(([key, name]) => h('option', { value: key }, name))));
  }
  function draw() {
    const lastRow = Math.min(rows, rowStart + pageSize), lastCol = Math.min(cols, colStart + pageSize);
    const rowIds = Array.from({ length: lastRow - rowStart }, (_, i) => i + rowStart);
    const columnIds = Array.from({ length: lastCol - colStart }, (_, i) => i + colStart);
    const scale = mode === 'phase' ? Math.PI : Math.max(1e-12, ...re.map((row, r) =>
      row.reduce((max, _, c) => Math.max(max, Math.abs(get(r,c)) || 0), 0)));
    caption.textContent = `${rows} × ${cols} · Rows ${basis(rowStart)}–${basis(lastRow - 1)} · Columns ${basis(colStart)}–${basis(lastCol - 1)}`;
    mount(table, h('table', { 'aria-label': label },
      h('thead', h('tr', h('th', { scope: 'col' }, 'Row / column'), columnIds.map(c => h('th', { scope: 'col' }, basis(c))))),
      h('tbody', rowIds.map(r => h('tr', h('th', { scope: 'row' }, basis(r)), columnIds.map(c => {
        const value = get(r, c);
        const weight = Number.isFinite(value) ? Math.round(32 * Math.abs(value) / scale) : 0;
        const tint = value < 0 ? 'var(--warning)' : 'var(--primary)';
        return h('td', { style: { background: `color-mix(in srgb,${tint} ${weight}%,var(--bg))` } }, numberText(value));
      }))))));
  }
  function ranges(length) {
    return Array.from({ length: Math.ceil(length / pageSize) }, (_, i) => {
      const start = i * pageSize;
      return [start, basis(start) + '–' + basis(Math.min(start + pageSize, length) - 1)];
    });
  }
  draw();
  return h('section', { class: 'q3d-work-section' }, h('h3', label),
    h('div', { class: 'q3d-work-actions' },
      select('Component', choices, value => { mode = value; }),
      rows > pageSize && select('Row block', ranges(rows), value => { rowStart = Number(value); }),
      cols > pageSize && select('Column block', ranges(cols), value => { colStart = Number(value); })),
    caption, table);
}
