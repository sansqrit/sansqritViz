# UI contract for pages (Sansqrit Visual 4)

Read this before writing a file under `public/app/pages/`. Working references:
`public/app/pages/composer.js` (large editor page) and `public/app/pages/home.js` (simple page).

## Page module

```js
// public/app/pages/<id>.js    (route: #/<id>?key=value)
import { h, btn, tabs, table, /* … */ } from '../ui.js';
export default {
  async mount(el, ctx, params) {   // el = empty <div class="page"> (flex column, fills the content area)
    // build DOM into el
    return () => { /* cleanup: listeners, timers, ctx.cancelCompute() if you started work */ };
  },
};
```

Standard skeleton: `el.append(h('div',{class:'page-head'}, h('h1','Title'), h('div',{class:'toolbar',style:'margin-left:auto'}, …)), h('div',{class:'page-scroll'}, …))`.
For editor-like pages use `splitter(a, b, {vertical, size, fixed:'a'|'b', min, key})`; note `.pane` is a flex **column** with `overflow:auto`.

## Hard rules

1. No dependencies, no CDN, no `innerHTML` with untrusted text (use `h()`; `markdown()` from ui.js is already safe).
2. Heavy work never runs on the UI thread: use `ctx.compute(module, fn, args, onProgress)` (Web Worker running `/core/<module>.js`).
   Small work (< ~20 ms) may import core modules directly: `import { … } from '/core/<module>.js'`.
   Progress callbacks: pass `ctx.CB` in place of the callback argument (top-level arg, or one level inside an options object); progress values arrive in `onProgress`.
   Functions, class instances and Maps do not survive the worker boundary: arguments and results must be plain JSON, typed arrays, or BigInt-free data.
3. Honesty on every result surface: show the backend that actually ran, a maturity label (`maturity('exact'|'simulated'|'approximate'|'research'|'toy'|'classical'|'hybrid'|'estimate'|'illustrative')`), seed and shots where relevant. Never show a number that was not computed. Typed errors from the core are shown to the user with their message; there is no silent fallback to another backend.
4. Every finished run that a user would want to find again is recorded: `ctx.recordRun({...})` with a passport from `ctx.passport({...})` (see below).
5. Light and dark theme both work: colours come from CSS variables only (`--bg --bg2 --bg3 --text --text2 --text3 --border --border2 --primary --brand --danger --success --warning`, gate families `--g-pauli|clifford|phase|rotation|controlled|entangling|multi|nonunitary|custom`, `--font`, `--mono`).
6. Sentence case, plain language, no jargon without a tooltip (`'data-tip': '…'` on any element). Buttons say what they do.
7. Keyboard: every control reachable by Tab; icon-only buttons need `title` (the `btn()` helper turns it into a tooltip and aria-label).
8. Page-local CSS goes through `css('<page-id>', '…')` from ui.js with a page-specific class prefix.
9. Files are UTF-8 without BOM. Do not rewrite files with PowerShell `Get-Content`/`Set-Content` (it corrupts non-ASCII characters); use your file edit tools.

## ctx

| Member | Purpose |
|---|---|
| `ctx.api.get(url)`, `.post(url, body)`, `.del(url)`, `.stream(url, body, onEvent, signal)` | JSON calls with the session token. Throws `{status, message, data}`. |
| `ctx.ws.list(path) / tree() / read(path) / write(path, content, {create}) / mkdir / move(from,to) / copy / remove / search(text) / history(path) / version(path,id) / restore(path,id)` | Workspace files. `read` returns `{path, content, kind, size, mtime}`. |
| `ctx.runs.list({kind, q, limit}) / get(id) / save(run) / remove(id)` | Run store. |
| `ctx.recordRun(run)` | Save a run, never throws. Fields: `name, kind ('circuit'|'transpile'|'noise'|'qec'|'matrix'|'experiment'|'function'|'notebook'|'estimate'), source (page id), path?, backend, exact (bool), status ('succeeded'|'failed'), startedAt (ISO), durationMs, shots?, seed?, qubits?, circuit?, result (small JSON), error?, passport`. |
| `ctx.passport({backend, engine:'js'|'python', exact, seed, shots, runtimeMs, baseline, gap, cost, verdict, notes:[…], versions})` | Evidence passport object for `recordRun`. |
| `ctx.compute(module, fn, args, onProgress)` / `ctx.cancelCompute()` / `ctx.CB` | Worker RPC (see rule 2). `cancelCompute` rejects in-flight calls with an error named `Cancelled`. |
| `ctx.core(name)` | `import('/core/<name>.js')` cached; resolves to the module namespace. |
| `ctx.py.status() / start() / stop() / restart() / interrupt() / call(op, args, timeoutMs) / execStream(body, onEvent, signal) / config(cfg?)` | Python kernel bridge. `ctx.ensureKernel()` starts it when needed and throws a readable error when it cannot. `ctx.kernel` is the last known status; a `sq-kernel` window event fires on change. |
| `ctx.nav(pageId, params)` / `ctx.openFile(path, kind?)` / `ctx.createFile(kind, dir?, name?)` | Navigation. |
| `ctx.store.get(key, fallback)` / `.set(key, value)` | Per-browser preferences (localStorage, JSON). |
| `ctx.recents`, `ctx.favourites` | Recent and starred files. |
| `ctx.setDirty(bool)` / `ctx.setTitle(text)` | Unsaved-changes guard and tab title. |
| `ctx.ui`, `ctx.charts` | The `ui.js` and `charts.js` namespaces. |

### Passing a circuit between pages

Sender: `ctx.store.set('handoff', { circuit, params, from: '<page>', at: Date.now() }); ctx.nav('<target>', { from: '<page>' })`.
Receiver: when `params.from` is set, read `ctx.store.get('handoff')` and use `handoff.circuit` (plain circuit JSON, see `src/core/circuit.js`).
Every page that produces a circuit offers "Open in Composer" this way (`ctx.nav('composer', { from: '<page>' })`).
A page that opens a workspace file gets `params.path`.

## ui.js

`h(tag, attrs, ...children)` (HTML and SVG; `class` may be a string or array with falsy entries; `on*` attrs are listeners; children may be nodes, strings, arrays, null),
`mount(el, ...children)` (replace content), `append`, `clear`, `$`, `$$`, `esc`,
`icon(name, size)`, `btn(label, {icon, onClick, kind:'primary'|'ghost'|'danger', sm, title, disabled})`, `tag(text, 'blue'|'green'|'red'|'orange'|'purple')`,
`field(label, control, hint)`, `select([[value,label]…], value, onChange)`, `seg([[value,label]…], value, onChange)`, `toggle(value, onChange)`,
`tabs([[id,label,badge?]…], active, onChange, tight)` (returns element with `.setActive(id)`), `table(cols, rows, {onRow, compact, empty})` with cols `{label, key|render(row), num, mono, width}`,
`spinner()`, `empty(icon, title, sub, action)`, `alertBox(''|'warn'|'err'|'ok', ...content)`, `maturity(kind)`,
`toast(msg, ''|'ok'|'err', ms)`, `menu(anchorElOr{x,y}, items, {alignRight, width})`, `modal({title, body, actions:[{label, kind, onClick(close)}], wide})`, `confirmDialog(title, text, okLabel, danger)`, `promptDialog(title, label, value, okLabel)`,
`splitter(...)`, `debounce(fn, ms)`, `download(filename, text, mime)`, `copyText(text)`, `fmtNum(x, digits)`, `fmtInt`, `fmtMs`, `fmtBytes`, `timeAgo(ts)`, `uid(prefix)`, `css(id, text)`, `markdown(src)` (returns an element).

Number inputs: `h('input', {class:'input', type:'number', …})`. Layout helpers (CSS classes): `row`, `col`, `gap4`, `grow`, `right`, `grid c2|c3|c4|auto`, `card` (+ `pad`, `hover`), `card-head`, `stat`, `kv`, `small`, `muted`, `mono`, `section-title`, `toolbar`, `vsep`, `ellipsis`, `status-ok|status-err|status-run`.

Icons: plus search folder folder-open clock catalog jobs compute circuit notebook matrix transpile noise shield algo flask estimate flow data settings play stop play-all trash copy download upload undo redo chev-down chev-right chev-left chev-up x check more more-v menu sun moon info warn help code file save star link eye python table chart sphere layers cpu book wand panel panel-r panel-b refresh filter history branch home zoom bolt grid step step-back sliders text lock gauge edit box collapse image user terminal expand external dot passport.

## charts.js

`barChart(items[{label,value,color?,tip?}], {height, yLabel, max, percent, onClick})`, `countsChart(counts, {height, top, asCounts})`, `probabilityChart(Float64Array, nQubits, {height})`, `statevectorChart(state, nQubits, {height})`,
`blochSphere({x,y,z}, {size, label})`, `qsphere(nodes, {size})`, `phaseDisk(bloch, size)`, `phaseWheel(size)`,
`lineChart(series[{name, color?, points:[{x,y}], dash?, band?:[{x,lo,hi}]}], {width, height, xLabel, yLabel, xLog, yLog, yMin, yMax, markers, legend, hlines:[{y,label}]})`,
`heatmap({rows, cols, get(r,c) → number | [re,im]}, {mode:'complex'|'real'|'mag', cell, maxSize, labels, vmax})`, `sparkline(values, {width,height,color})`, `shareBar(parts[{label,value,color}], {height})`,
`graphView(nodes[{id,label,x?,y?,color?}], edges[[a,b], …], {size, edgeColor(e), edgeWidth(e)})`, `phaseColor(phase)`, `fmtPhase`, `fmtC(re, im, digits)`.

## Other shared pieces

- `public/app/editor.js`: `createEditor({value, language:'python'|'qasm'|'dsl'|'json'|'markdown'|'text', onChange, readOnly, minLines, maxLines, fill, onRun, placeholder})` → `{el, getValue, setValue, setLanguage, setMarkers([{line,message}]), focus}`.
- `public/app/circuit_canvas.js`: `circuitPreview(circuitJSON, opts)` → read-only scrollable diagram element; `renderCircuit(model, opts)`, `layoutColumns(circuit)`. Call `css('canvas', CANVAS_CSS)` once (import `CANVAS_CSS`) if your page does not import the composer.
