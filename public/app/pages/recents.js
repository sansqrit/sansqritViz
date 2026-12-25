/** Recents: files opened on this browser, newest first, plus favourites. */
import { h, icon, btn, table, mount, empty, timeAgo, tabs } from '../ui.js';

export default {
  async mount(el, ctx) {
    let tab = 'recent';
    const body = h('div', { class: 'page-scroll' });
    el.append(h('div', { class: 'page-head' }, h('h1', 'Recents'), h('div', { class: 'toolbar', style: 'margin-left:auto' }, btn('Clear list', { icon: 'trash', onClick: () => { ctx.store.set('recents', []); render(); } }))),
      h('div', { style: 'padding:0 24px;border-bottom:1px solid var(--border)' }, tabs([['recent', 'Recently opened'], ['fav', 'Favourites']], tab, (t) => { tab = t; render(); })), body);
    function render() {
      const rows = tab === 'recent' ? ctx.recents.list() : ctx.favourites.list().map(p => ({ path: p, kind: null, at: null }));
      if (!rows.length) return void mount(body, tab === 'recent' ? empty('clock', 'Nothing opened yet', 'Files you open appear here.', btn('Open the workspace', { onClick: () => ctx.nav('workspace') })) : empty('star', 'No favourites yet', 'Star a file in the Workspace to pin it here.'));
      mount(body, h('div', { class: 'card' }, table([
        { label: 'Name', render: (r) => h('span', { class: 'row gap4' }, h('span', { style: 'color:var(--text2)' }, icon(ctx.KIND_ICON[r.kind] || 'file')), h('span', { style: 'font-weight:500' }, r.path.split('/').pop())) },
        { label: 'Location', render: (r) => h('span', { class: 'muted' }, r.path.split('/').slice(0, -1).join(' / ') || 'Workspace') },
        tab === 'recent' && { label: 'Opened', render: (r) => h('span', { class: 'muted' }, timeAgo(r.at)) },
        { label: '', width: '40px', render: (r) => h('button', { class: 'btn ghost icon sm', type: 'button', 'data-tip': 'Remove from this list', 'aria-label': 'Remove from this list', onclick: (e) => { e.stopPropagation(); if (tab === 'recent') ctx.recents.forget(r.path); else ctx.favourites.toggle(r.path); render(); } }, icon('x')) },
      ].filter(Boolean), rows, { onRow: (r) => ctx.openFile(r.path, r.kind || undefined) })));
    }
    render();
  },
};
