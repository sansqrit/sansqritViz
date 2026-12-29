/** Workspace: file browser with drag-and-drop import, starter projects, version diff, Git panel, ZIP export & preview. */
import { h, icon, btn, table, menu, modal, toast, mount, empty, fmtBytes, timeAgo, download, promptDialog, confirmDialog, markdown, debounce, tag, alertBox, css } from '../ui.js';
import { createEditor } from '../editor.js';
import { buildZip, lineDiff } from '/core/repro_bundle.js';

css('workspace', `
.ws-drop{outline:2px dashed var(--primary);outline-offset:-8px;background:color-mix(in srgb,var(--primary) 6%,transparent)}
.ws-diff{font:12px/1.45 var(--mono);border:1px solid var(--border);border-radius:6px;overflow:auto;max-height:360px;background:var(--bg)}
.ws-diff-row{display:grid;grid-template-columns:42px 42px 18px minmax(0,1fr);padding:1px 8px;white-space:pre}
.ws-diff-row.add{background:color-mix(in srgb,#16a34a 15%,transparent)}
.ws-diff-row.del{background:color-mix(in srgb,#dc2626 15%,transparent)}
.ws-diff-ln{color:var(--text3);user-select:none;text-align:right;padding-right:8px}
`);

const STARTER_PROJECTS = [
  {
    id: 'school_lab',
    name: 'School Quantum Lab',
    level: 'Student',
    desc: 'Bell pair, Grover 2-qubit search, and an interactive classroom notebook.',
    files: [
      { path: 'README.md', content: '# School Quantum Lab\n\nOpen `bell_pair.sqc` in Circuit Composer, then run `lab_worksheet.sqnb` in Notebooks!\n' },
      { path: 'bell_pair.sqc', content: JSON.stringify({ name: 'Bell Pair Lab', qubits: 2, clbits: 2, phase: 0, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }], gates: {}, meta: {} }, null, 2) },
      { path: 'grover_2q.qasm', content: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0]; h q[1];\ncz q[0], q[1];\nh q[0]; h q[1];\nx q[0]; x q[1];\ncz q[0], q[1];\nx q[0]; x q[1];\nh q[0]; h q[1];\nc = measure q;\n' },
      { path: 'lab_worksheet.sqnb', content: JSON.stringify({ format: 'sansqrit.notebook/1', title: 'Quantum Lab Worksheet', defaultLanguage: 'qasm', cells: [{ id: 's1', type: 'markdown', source: '# Exercise 1: Entanglement\nRun the cell below and verify only `00` and `11` appear.' }, { id: 's2', type: 'code', language: 'qasm', source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;' }] }, null, 2) },
    ],
  },
  {
    id: 'vqe_paper',
    name: 'VQE Chemistry Research Starter',
    level: 'Scientist',
    desc: 'H2 ansatz circuit, XYZ geometry, and a multi-cell QASM/Python experiment notebook.',
    files: [
      { path: 'README.md', content: '# VQE Chemistry Research Starter\n\nIncludes `h2_equilibrium.xyz`, `h2_uccsd.sqc`, and `vqe_study.sqnb`.\n' },
      { path: 'h2_equilibrium.xyz', content: 'H 0.0 0.0 0.0\nH 0.0 0.0 0.735\n' },
      { path: 'h2_uccsd.sqc', content: JSON.stringify({ name: 'H2 UCCSD 2q', qubits: 2, clbits: 2, phase: 0, ops: [{ gate: 'x', qubits: [0] }, { gate: 'ry', qubits: [1], params: ['theta'] }, { gate: 'cx', qubits: [1, 0] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }], gates: {}, meta: { paramValues: { theta: -0.22 } } }, null, 2) },
      { path: 'vqe_study.sqnb', content: JSON.stringify({ format: 'sansqrit.notebook/1', title: 'H2 VQE Study', defaultLanguage: 'qasm', cells: [{ id: 'v1', type: 'markdown', source: '# H₂ Ground-State Energy Study\nCompare Hartree-Fock vs UCCSD in `#/chemistry` and run the ansatz below.' }, { id: 'v2', type: 'code', language: 'qasm', source: 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nx q[0];\nry(-0.22) q[1];\ncx q[1], q[0];\nc = measure q;' }] }, null, 2) },
    ],
  },
  {
    id: 'qec_study',
    name: 'QEC Syndrome & Stim Starter',
    level: 'Scientist',
    desc: 'Distance-3 bit-flip repetition Stim circuit and study notes for `#/qec`.',
    files: [
      { path: 'README.md', content: '# QEC Threshold Study\n\nOpen `rep3_memory.stim` in Error Correction (`#/qec`) to inspect detectors and run threshold scans.\n' },
      { path: 'rep3_memory.stim', content: 'R 0 1 2 3 4\nTICK\nDEPOLARIZE1(0.01) 0 1 2\nCX 0 3 2 4\nTICK\nCX 1 3 1 4\nTICK\nMR 3 4\nDETECTOR(1, 0) rec[-2]\nDETECTOR(2, 0) rec[-1]\nM 0 1 2\nOBSERVABLE_INCLUDE(0) rec[-1]\n' },
    ],
  },
];

const KIND_LABEL = { notebook: 'Notebook', circuit: 'Circuit', qasm: 'OpenQASM', flow: 'Flow', dsl: 'DSL program', python: 'Python', markdown: 'Markdown', json: 'JSON', data: 'Data', text: 'Text', stim: 'Stim circuit', bpmn: 'BPMN Process', file: 'File' };
const EDIT_LANG = { markdown: 'markdown', json: 'json', python: 'python', dsl: 'dsl', qasm: 'qasm', text: 'text', data: 'text', stim: 'text', bpmn: 'xml', file: 'text' };
const fmtVersion = (id) => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)/.exec(id); return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} UTC` : id; };

export default {
  async mount(el, ctx, params) {
    let dir = (params.path || '').replace(/^\/+|\/+$/g, ''), entries = [], filter = '';
    const crumbs = h('div', { class: 'crumbs', style: 'font-size:14px' });
    const body = h('div', { class: 'page-scroll' });
    const fileInput = h('input', { type: 'file', multiple: true, style: 'display:none', accept: '.sqnb,.ipynb,.sqc,.sq,.flow,.qasm,.py,.md,.json,.csv,.txt,.stim,.sanskrit,.cube,.fcidump,.bpmn', onchange: () => importFiles([...fileInput.files]) });
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter this folder', style: 'width:180px', 'aria-label': 'Filter files', oninput: debounce(() => { filter = search.value.toLowerCase(); render(); }, 120) });
    el.append(h('div', { class: 'page-head' }, h('div', { class: 'col', style: 'gap:2px' }, h('h1', 'Workspace'), crumbs),
      h('div', { class: 'toolbar', style: 'margin-left:auto' }, search, fileInput,
        btn('Templates', { icon: 'book', title: 'Create a starter project folder', onClick: templatesDialog }),
        btn('Git', { icon: 'branch', title: 'View local Git branch, status and diff', onClick: gitDialog }),
        btn('Export ZIP', { icon: 'download', title: 'Download this folder as a .zip archive', onClick: exportZip }),
        btn('Import', { icon: 'upload', title: 'Import files (or drag & drop anywhere here)', onClick: () => fileInput.click() }),
        btn('New folder', { icon: 'folder', onClick: newFolder }),
        btn('New', { icon: 'plus', kind: 'primary', onClick: (e) => menu(e.currentTarget, Object.entries(ctx.TEMPLATES).map(([k, t]) => ({ label: t.label, icon: ctx.KIND_ICON[k] || 'file', onClick: () => ctx.createFile(k, dir) })), { alignRight: true }) }))), body);

    // Drag-and-drop file upload from OS directly onto Workspace
    const onDragOver = (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); body.classList.add('ws-drop'); } };
    const onDragLeave = () => body.classList.remove('ws-drop');
    const onDrop = (e) => {
      body.classList.remove('ws-drop');
      if (e.dataTransfer?.files?.length) { e.preventDefault(); importFiles([...e.dataTransfer.files]); }
    };
    body.addEventListener('dragover', onDragOver);
    body.addEventListener('dragleave', onDragLeave);
    body.addEventListener('drop', onDrop);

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
    async function templatesDialog() {
      const m = modal({
        title: 'Starter Project Templates',
        wide: true,
        body: h('div', { class: 'col', style: 'gap:10px' },
          h('div', { class: 'small muted' }, 'Creates a ready-to-run folder in your workspace with circuits, notebooks, and data.'),
          ...STARTER_PROJECTS.map((p) => h('div', { class: 'card pad row', style: 'gap:12px;align-items:center' },
            h('div', { class: 'grow' },
              h('div', { class: 'row gap4' }, h('strong', p.name), tag(p.level, p.level === 'Student' ? 'green' : 'blue'), tag(`${p.files.length} files`)),
              h('div', { class: 'small muted', style: 'margin-top:4px' }, p.desc)),
            btn('Create Project', { kind: 'primary', sm: true, onClick: async () => {
              const base = (dir ? dir + '/' : '') + p.name;
              let created = 0;
              for (const f of p.files) {
                try { await ctx.ws.write(`${base}/${f.path}`, f.content); created++; } catch { /* ignore */ }
              }
              toast(`Created "${p.name}" (${created} files)`, 'ok');
              m.close();
              go(base);
            } })))),
        actions: [{ label: 'Close' }],
      });
    }
    async function gitDialog() {
      const box = h('div', { class: 'small muted' }, 'Checking local Git status…');
      modal({ title: 'Local Git Status & Diff', wide: true, body: box, actions: [{ label: 'Close' }] });
      try {
        const st = await ctx.api.get('/api/v4/git/status');
        if (!st.available) return void mount(box, alertBox('warn', `Git unavailable: ${st.reason || 'not a git repository'}`));
        const diffPre = h('pre', { class: 'mono small', style: 'max-height:240px;overflow:auto;background:var(--bg2);padding:8px;border-radius:6px;margin-top:10px' }, 'Click any modified file above to view its diff.');
        const showDiff = async (p) => {
          diffPre.textContent = 'Loading diff…';
          try { const d = await ctx.api.get('/api/v4/git/diff' + (p ? '?path=' + encodeURIComponent(p) : '')); diffPre.textContent = d.diff || '(no unstaged diff)'; }
          catch (e) { diffPre.textContent = e.message; }
        };
        mount(box,
          h('div', { class: 'row gap4', style: 'margin-bottom:10px;flex-wrap:wrap' }, tag(`branch: ${st.branch}`, 'blue'), tag(st.clean ? 'working tree clean' : `${st.files.length} changed`, st.clean ? 'green' : 'orange'), btn('Show full diff stat', { sm: true, onClick: () => showDiff('') })),
          st.files.length ? table([{ label: 'Status', render: (f) => tag(f.code || 'M', 'orange') }, { label: 'File', render: (f) => h('span', { class: 'mono small' }, f.path) }], st.files.slice(0, 60), { compact: true, onRow: (f) => showDiff(f.path) }) : null,
          diffPre,
          st.commits.length ? [h('h4', { style: 'margin:12px 0 6px' }, 'Recent Commits'), table([{ label: 'SHA', render: (c) => h('code', c.sha) }, { label: 'Date', key: 'date' }, { label: 'Message', key: 'subject' }], st.commits, { compact: true })] : null);
      } catch (e) { mount(box, alertBox('err', e.message)); }
    }
    async function exportZip() {
      try {
        const tree = await ctx.ws.tree();
        const prefix = dir ? dir + '/' : '';
        const files = (tree.entries || []).filter((e) => e.type === 'file' && (!prefix || e.path.startsWith(prefix))).slice(0, 120);
        if (!files.length) return toast('No files to export in this folder', 'warn');
        const zipItems = [];
        for (const f of files) {
          try { const r = await ctx.ws.read(f.path); zipItems.push({ name: prefix ? f.path.slice(prefix.length) : f.path, content: r.content }); } catch { /* skip unreadable */ }
        }
        const bytes = buildZip(zipItems);
        download(`${(dir || 'workspace').replace(/[\\/]+/g, '_')}.zip`, bytes, 'application/zip');
        toast(`Exported ${zipItems.length} file(s) to .zip`, 'ok');
      } catch (e) { toast(e.message, 'err'); }
    }
    async function versions(e) {
      let list = [], currentText = '';
      try {
        const [hist, cur] = await Promise.all([ctx.ws.history(e.path), ctx.ws.read(e.path)]);
        list = hist.versions; currentText = cur.content || '';
      } catch (err) { toast(err.message, 'err'); return; }
      const view = h('div');
      const m = modal({ title: `Version history & diff: ${e.name}`, wide: true, body: list.length ? h('div', { class: 'row', style: 'align-items:flex-start;gap:16px' },
        h('div', { style: 'width:230px;flex:none;max-height:420px;overflow:auto' }, list.map(v => h('button', { class: 'menu-item', type: 'button', onclick: async () => {
          try {
            const r = await ctx.ws.version(e.path, v.id);
            const diff = lineDiff(r.content, currentText);
            let showDiffMode = true;
            const box = h('div');
            const paint = () => {
              if (showDiffMode) {
                mount(box,
                  h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `Comparing snapshot → current: +${diff.added} added, −${diff.removed} removed (${diff.unchanged} unchanged)`),
                  h('div', { class: 'ws-diff' }, diff.ops.slice(0, 400).map((op) => h('div', { class: `ws-diff-row ${op.kind}` },
                    h('span', { class: 'ws-diff-ln' }, op.lineA ?? ''),
                    h('span', { class: 'ws-diff-ln' }, op.lineB ?? ''),
                    h('span', op.kind === 'add' ? '+' : op.kind === 'del' ? '−' : ' '),
                    h('span', op.text)))));
              } else {
                const ed = createEditor({ value: r.content, language: EDIT_LANG[e.kind] || 'json', readOnly: true, maxLines: 20, minLines: 8 });
                mount(box, ed.el);
              }
            };
            paint();
            mount(view, h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
              tag(fmtVersion(v.id)),
              btn('Diff vs Current', { sm: true, onClick: () => { showDiffMode = !showDiffMode; paint(); } }),
              btn('Restore this version', { sm: true, kind: 'primary', onClick: async () => { try { await ctx.ws.restore(e.path, v.id); toast('Version restored', 'ok'); m.close(); load(); } catch (err) { toast(err.message, 'err'); } } })), box);
          } catch (err) { toast(err.message, 'err'); }
        } }, icon('history'), h('span', fmtVersion(v.id)), h('span', { class: 'hint' }, fmtBytes(v.size))))),
        h('div', { class: 'grow', style: 'min-width:0' }, view, h('div', { class: 'small muted', style: 'margin-top:6px' }, 'Pick any snapshot to inspect its line-by-line diff against the current file or restore it.'))) : empty('history', 'No earlier versions', 'A version is kept each time the file is saved.'), actions: [{ label: 'Close' }] });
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
    return () => { body.removeEventListener('dragover', onDragOver); body.removeEventListener('dragleave', onDragLeave); body.removeEventListener('drop', onDrop); };
  },
};
