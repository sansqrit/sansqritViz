/** Workspace: file browser with folders, import, rename, move, duplicate, trash, version history and text preview. */
import { h, icon, btn, table, menu, modal, toast, mount, empty, fmtBytes, timeAgo, download, promptDialog, confirmDialog, markdown, debounce, tag } from '../ui.js';
import { createEditor } from '../editor.js';

const KIND_LABEL = { notebook: 'Notebook', circuit: 'Circuit', qasm: 'OpenQASM', flow: 'Flow', dsl: 'DSL program', python: 'Python', markdown: 'Markdown', json: 'JSON', data: 'Data', text: 'Text', stim: 'Stim circuit', file: 'File' };
const EDIT_LANG = { markdown: 'markdown', json: 'json', python: 'python', dsl: 'dsl', qasm: 'qasm', text: 'text', data: 'text', stim: 'text', file: 'text' };
const fmtVersion = (id) => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)/.exec(id); return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} UTC` : id; };

export default {
  async mount(el, ctx, params) {
    let dir = (params.path || '').replace(/^\/+|\/+$/g, ''), entries = [], filter = '';
    const crumbs = h('div', { class: 'crumbs', style: 'font-size:14px' });
    const body = h('div', { class: 'page-scroll' });
    const fileInput = h('input', { type: 'file', multiple: true, style: 'display:none', accept: '.sqnb,.sqc,.sq,.flow,.qasm,.py,.md,.json,.csv,.txt,.stim,.sanskrit', onchange: () => importFiles([...fileInput.files]) });
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter this folder', style: 'width:200px', 'aria-label': 'Filter files', oninput: debounce(() => { filter = search.value.toLowerCase(); render(); }, 120) });
    el.append(h('div', { class: 'page-head' }, h('div', { class: 'col', style: 'gap:2px' }, h('h1', 'Workspace'), crumbs),
      h('div', { class: 'toolbar', style: 'margin-left:auto' }, search, fileInput,
        btn('Import', { icon: 'upload', title: 'Import files from your computer', onClick: () => fileInput.click() }),
        btn('New folder', { icon: 'folder', onClick: newFolder }),
        btn('New', { icon: 'plus', kind: 'primary', onClick: (e) => menu(e.currentTarget, Object.entries(ctx.TEMPLATES).map(([k, t]) => ({ label: t.label, icon: ctx.KIND_ICON[k] || 'file', onClick: () => ctx.createFile(k, dir) })), { alignRight: true }) }))), body);

    async function load() {
      try { const r = await ctx.ws.list(dir); entries = r.entries; }
      catch (e) { if (e.status === 404 && dir) { dir = ''; return load(); } mount(body, empty('warn', 'Could not read the workspace', e.message)); return; }
      render();
    }
    function go(path) { dir = path; history.replaceState(null, '', '#/workspace' + (dir ? '?path=' + encodeURIComponent(dir) : '')); search.value = ''; filter = ''; load(); }
    function render() {
      const parts = dir ? dir.split('/') : [];
      mount(crumbs, h('a', { href: '#/workspace', onclick: (e) => { e.preventDefault(); go(''); } }, 'Workspace'), parts.flatMap((p, i) => [' / ', i === parts.length - 1 ? h('span', p) : h('a', { href: '#', onclick: (e) => { e.preventDefault(); go(parts.slice(0, i + 1).join('/')); } }, p)]));
      const rows = entries.filter(e => !filter || e.name.toLowerCase().includes(filter));
      if (!entries.length) return void mount(body, empty('folder-open', 'This folder is empty', 'Create a notebook or a circuit, or import files from your computer.', btn('New notebook', { kind: 'primary', icon: 'plus', onClick: () => ctx.createFile('notebook', dir) })));
      mount(body, h('div', { class: 'card' }, table([
        { label: '', width: '34px', render: (e) => e.type === 'file' ? h('button', { class: 'btn ghost icon sm', type: 'button', 'data-tip': ctx.favourites.has(e.path) ? 'Remove from favourites' : 'Add to favourites', 'aria-label': 'Toggle favourite', style: ctx.favourites.has(e.path) ? 'color:var(--warning,#BE501E)' : 'color:var(--text3)', onclick: (ev) => { ev.stopPropagation(); ctx.favourites.toggle(e.path); render(); } }, icon('star', 14)) : '' },
        { label: 'Name', render: (e) => h('span', { class: 'row gap4' }, h('span', { style: 'color:var(--text2)' }, icon(e.type === 'dir' ? 'folder' : ctx.KIND_ICON[e.kind] || 'file')), h('span', { style: 'font-weight:500' }, e.name)) },
        { label: 'Type', render: (e) => h('span', { class: 'muted' }, e.type === 'dir' ? 'Folder' : KIND_LABEL[e.kind] || 'File') },
        { label: 'Size', num: true, render: (e) => (e.type === 'dir' ? '' : fmtBytes(e.size)) },
        { label: 'Modified', render: (e) => h('span', { class: 'muted', 'data-tip': new Date(e.mtime).toLocaleString() }, timeAgo(e.mtime)) },
        { label: '', width: '40px', render: (e) => h('button', { class: 'btn ghost icon sm', type: 'button', 'aria-label': `Actions for ${e.name}`, onclick: (ev) => { ev.stopPropagation(); rowMenu(e, ev.currentTarget); } }, icon('more-v')) },
      ], rows, { onRow: open, empty: 'No files match the filter.' })),
      h('div', { class: 'small muted', style: 'margin-top:10px' }, 'Deleted items go to a .trash folder inside the workspace on disk. Each save keeps the previous version (up to 30).'));
    }
    async function open(e) {
      if (e.type === 'dir') return go(e.path);
      if (/\.sq$/i.test(e.name)) {
        try {
          const f = await ctx.ws.read(e.path);
          const j = JSON.parse(f.content);
          if (j && Array.isArray(j.nodes)) return ctx.openFile(e.path, 'flow');
        } catch { /* plain-text .sq DSL file */ }
      }
      if (['markdown', 'json', 'data', 'text', 'file'].includes(e.kind)) return preview(e.path);
      ctx.openFile(e.path, e.kind);
    }
    function rowMenu(e, anchor) {
      menu(anchor, [
        { label: 'Open', icon: 'external', onClick: () => open(e) },
        e.type === 'file' && { label: 'View or edit as text', icon: 'code', onClick: () => preview(e.path) },
        { label: 'Rename…', icon: 'edit', onClick: () => rename(e) },
        { label: 'Duplicate', icon: 'copy', onClick: async () => { try { await ctx.ws.copy(e.path, e.path); load(); } catch (err) { toast(err.message, 'err'); } } },
        { label: 'Move to…', icon: 'folder', onClick: () => move(e) },
        e.type === 'file' && { label: 'Download', icon: 'download', onClick: async () => { try { const f = await ctx.ws.read(e.path); download(e.name, f.content); } catch (err) { toast(err.message, 'err'); } } },
        e.type === 'file' && { label: 'Version history', icon: 'history', onClick: () => versions(e) },
        '-',
        { label: 'Move to trash', icon: 'trash', danger: true, onClick: async () => { if (!(await confirmDialog('Move to trash', `Move “${e.name}”${e.type === 'dir' ? ' and everything in it' : ''} to the workspace trash?`, 'Move to trash', true))) return; try { await ctx.ws.remove(e.path); ctx.recents.forget(e.path); toast('Moved to trash'); load(); } catch (err) { toast(err.message, 'err'); } } },
      ], { alignRight: true });
    }
    async function newFolder() { const n = await promptDialog('New folder', 'Folder name', 'New folder', 'Create'); if (!n) return; try { await ctx.ws.mkdir((dir ? dir + '/' : '') + n.replace(/[\\/:*?"<>|]+/g, ' ').trim()); load(); } catch (e) { toast(e.message, 'err'); } }
    async function rename(e) {
      const n = await promptDialog('Rename', 'New name', e.name, 'Rename'); if (!n || n === e.name) return;
      const to = (dir ? dir + '/' : '') + n.replace(/[\\/:*?"<>|]+/g, ' ').trim();
      try { await ctx.ws.move(e.path, to); if (ctx.favourites.has(e.path)) { ctx.favourites.toggle(e.path); ctx.favourites.toggle(to); } ctx.recents.forget(e.path); load(); } catch (err) { toast(err.message, 'err'); }
    }
    async function move(e) {
      let folders = [];
      try { folders = (await ctx.ws.tree()).entries.filter(x => x.type === 'dir' && x.path !== e.path && !x.path.startsWith(e.path + '/')).map(x => x.path); } catch { /* fall back to root only */ }
      menu({ x: innerWidth / 2 - 120, y: 160 }, [{ header: `Move “${e.name}” to` }, ...['', ...folders].filter(f => f !== dir).map(f => ({ label: f || 'Workspace (top level)', icon: 'folder', onClick: async () => { try { await ctx.ws.move(e.path, (f ? f + '/' : '') + e.name); ctx.recents.forget(e.path); load(); } catch (err) { toast(err.message, 'err'); } } }))], { width: 260 });
    }
    async function importFiles(files) {
      let ok = 0;
      for (const f of files) {
        if (f.size > 8 * 1024 * 1024) { toast(`${f.name} is larger than 8 MB and was skipped`, 'err'); continue; }
        try { await ctx.ws.write((dir ? dir + '/' : '') + f.name, await f.text(), { create: true }); ok++; }
        catch (e) { toast(e.status === 409 ? `${f.name} already exists here and was skipped` : `${f.name}: ${e.message}`, 'err', 5000); }
      }
      fileInput.value = ''; if (ok) toast(`Imported ${ok} file${ok > 1 ? 's' : ''}`, 'ok'); load();
    }
    async function versions(e) {
      let list = [];
      try { list = (await ctx.ws.history(e.path)).versions; } catch (err) { toast(err.message, 'err'); return; }
      const view = h('div');
      const m = modal({ title: `Version history: ${e.name}`, wide: true, body: list.length ? h('div', { class: 'row', style: 'align-items:flex-start;gap:16px' },
        h('div', { style: 'width:230px;flex:none;max-height:420px;overflow:auto' }, list.map(v => h('button', { class: 'menu-item', type: 'button', onclick: async () => { try { const r = await ctx.ws.version(e.path, v.id); const ed = createEditor({ value: r.content, language: EDIT_LANG[e.kind] || 'json', readOnly: true, maxLines: 20, minLines: 8 }); mount(view, h('div', { class: 'row gap4', style: 'margin-bottom:8px' }, tag(fmtVersion(v.id)), btn('Restore this version', { sm: true, kind: 'primary', onClick: async () => { try { await ctx.ws.restore(e.path, v.id); toast('Version restored', 'ok'); m.close(); load(); } catch (err) { toast(err.message, 'err'); } } })), ed.el); } catch (err) { toast(err.message, 'err'); } } }, icon('history'), h('span', fmtVersion(v.id)), h('span', { class: 'hint' }, fmtBytes(v.size))))),
        h('div', { class: 'grow', style: 'min-width:0' }, view, h('div', { class: 'small muted' }, 'Pick a version to see its content. Restoring keeps the current content as a new version.'))) : empty('history', 'No earlier versions', 'A version is kept each time the file is saved.'), actions: [{ label: 'Close' }] });
    }
    async function preview(path) {
      let f; try { f = await ctx.ws.read(path); } catch (e) { toast(e.message, 'err'); return; }
      ctx.recents.touch(path, f.kind);
      const isMd = f.kind === 'markdown';
      let mode = isMd ? 'view' : 'edit', dirty = false;
      const ed = createEditor({ value: f.content, language: EDIT_LANG[f.kind] || 'text', minLines: 14, maxLines: 24, onChange: () => { dirty = true; } });
      const pane = h('div');
      const show = () => mount(pane, mode === 'view' ? h('div', { class: 'prose', style: 'max-height:480px;overflow:auto' }, markdown(ed.getValue())) : ed.el);
      show();
      modal({ title: f.name, wide: true, body: pane, actions: [
        isMd && { label: 'Toggle preview', onClick: () => { mode = mode === 'view' ? 'edit' : 'view'; show(); } },
        { label: 'Close' },
        { label: 'Save', kind: 'primary', onClick: async (close) => { if (!dirty) return close(); if (f.kind === 'json') { try { JSON.parse(ed.getValue()); } catch (e) { toast('Not valid JSON: ' + e.message, 'err', 5000); return; } } try { await ctx.ws.write(path, ed.getValue()); toast('Saved', 'ok'); close(); load(); } catch (e) { toast(e.message, 'err'); } } }].filter(Boolean) });
    }

    await load();
    if (params.preview) preview(params.preview);
    if (params.import) fileInput.click();
  },
};
