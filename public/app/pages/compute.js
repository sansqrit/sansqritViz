/** Compute: where things run. Built-in simulators, the Python kernel (Sansqrit SDK), and this machine. */
import { h, btn, tag, table, tabs, mount, field, alertBox, toast, spinner, fmtBytes, fmtMs } from '../ui.js';

const TABS = [['engines', 'Engines'], ['python', 'Python kernel'], ['system', 'This machine']];

export default {
  async mount(el, ctx, params) {
    let tab = TABS.some(t => t[0] === params.tab) ? params.tab : 'engines', alive = true, timer = 0;
    const body = h('div', { class: 'page-scroll' });
    el.append(h('div', { class: 'page-head' }, h('h1', 'Compute')),
      h('div', { style: 'padding:0 24px;border-bottom:1px solid var(--border)' }, tabs(TABS, tab, (t) => { tab = t; history.replaceState(null, '', '#/compute?tab=' + t); render(); })), body);
    const card = (title, ...kids) => h('div', { class: 'card', style: 'margin-bottom:16px' }, h('div', { class: 'card-head' }, title), h('div', { style: 'padding:14px 16px' }, kids));
    const kv = (pairs) => h('div', { class: 'kv' }, pairs.filter(p => p && p[1] !== undefined && p[1] !== null && p[1] !== '').flatMap(([k, v]) => [h('div', { class: 'muted' }, k), h('div', { style: 'overflow-wrap:anywhere' }, v instanceof Node ? v : String(v))]));

    async function engines() {
      let planner = null, sys = null;
      try { planner = await ctx.core('planner'); } catch { /* listed as unavailable */ }
      try { sys = await ctx.api.get('/api/v4/system'); } catch { /* optional */ }
      const mem = sys ? sys.freeMem : 0;
      const fit = sys ? Math.max(0, Math.floor(Math.log2(Math.max(16, mem * 0.5) / 16))) : null;
      const rows = planner ? planner.BACKENDS : [];
      mount(body,
        alertBox('', 'Circuits run in this browser on the built-in JavaScript engines below. The planner picks one per circuit and says why; nothing falls back silently. The Python kernel adds the Sansqrit SDK backends.'),
        h('div', { class: 'card', style: 'margin:14px 0' }, h('div', { class: 'card-head' }, 'Built-in simulators (browser)'), planner ? table([
          { label: 'Engine', render: (b) => h('span', { style: 'font-weight:500' }, b.name) },
          { label: 'Result', render: (b) => tag(b.exact ? 'exact' : 'approximate', b.exact ? 'green' : 'orange') },
          { label: 'Qubit limit', num: true, render: (b) => String(b.maxQubits) },
          { label: 'Noise', render: (b) => (b.supportsNoise ? 'yes' : 'no') },
          { label: 'Memory', render: (b) => h('span', { class: 'muted small' }, b.memory) },
          { label: 'Good for', render: (b) => h('span', { class: 'muted small' }, b.description) },
        ], rows) : h('div', { style: 'padding:14px' }, 'The planner module did not load.')),
        fit !== null ? h('div', { class: 'small muted', style: 'margin-bottom:14px' }, `With ${fmtBytes(mem)} of free memory, a dense state vector of about ${Math.min(fit, 26)} qubits fits comfortably (the engine limit is 26). Wider circuits need structure: Clifford, low entanglement, or few non-zero amplitudes.`) : null,
        h('div', { class: 'row gap4' }, btn('Open the planner', { icon: 'noise', kind: 'primary', onClick: () => ctx.nav('simulators') }), btn('Matrix Engine', { icon: 'matrix', onClick: () => ctx.nav('matrix') }), btn('Device targets', { icon: 'catalog', onClick: () => ctx.nav('catalog', { tab: 'devices' }) })),
        h('div', { class: 'card pad', style: 'margin-top:16px' }, h('div', { style: 'font-weight:600;margin-bottom:4px' }, 'Real quantum hardware'), h('div', { class: 'small muted' }, 'This app does not submit jobs to cloud quantum providers. Export a circuit from the Composer (OpenQASM, Qiskit, Cirq, Braket, IonQ and more) to run it with your own account.')));
    }

    async function python() {
      mount(body, h('div', { class: 'row gap4' }, spinner(), 'Reading kernel status…'));
      let st, cfg;
      try { st = await ctx.py.status(); cfg = (await ctx.py.config()).config; }
      catch (e) { return void mount(body, alertBox('warn', 'The Python bridge is not available on this server: ' + e.message)); }
      if (!alive || tab !== 'python') return;
      const hello = st.hello || {}, res = (cfg && cfg.resolved) || {};
      const running = st.state === 'ready' || st.state === 'busy';
      const act = async (name) => { try { await ctx.kernelAction(name); } catch (e) { toast(e.message, 'err'); } if (alive && tab === 'python') python(); };
      const pyIn = h('input', { class: 'input mono', style: 'width:100%', value: (cfg && cfg.python) || '', placeholder: res.pythonFound || 'python', 'aria-label': 'Python interpreter path' });
      const sdkIn = h('input', { class: 'input mono', style: 'width:100%', value: (cfg && cfg.sdkSrc) || '', placeholder: res.sdkSrc || '', 'aria-label': 'Sansqrit SDK source folder' });
      const save = async () => { try { await ctx.py.config({ python: pyIn.value.trim() || null, sdkSrc: sdkIn.value.trim() || null, restart: running }); toast('Saved', 'ok'); await ctx.refreshKernel(); python(); } catch (e) { toast((e.data && e.data.error) || e.message, 'err', 6000); } };
      const stateTag = tag(st.state, st.state === 'ready' ? 'green' : st.state === 'error' ? 'red' : st.state === 'stopped' ? '' : 'orange');
      const versions = hello.versions || {};
      mount(body,
        card(h('span', { class: 'row gap4' }, 'Kernel', stateTag),
          kv([['Interpreter', h('span', { class: 'mono small' }, st.python || res.pythonFound || 'not found')], ['Chosen by', st.pythonSource || res.pythonSource],
            ['Sansqrit SDK', hello.sdk ? `${hello.sdk.version}${hello.sdk.path_matches === false ? ' (loaded from a different location than configured)' : ''}` : (running ? 'not reported' : 'starts with the kernel')],
            ['SDK source', h('span', { class: 'mono small' }, st.sdkSrc || res.sdkSrc || '')],
            ['Libraries', Object.entries(versions).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ')],
            ['Start-up', st.startupMs ? fmtMs(st.startupMs) : ''], ['Calls served', st.calls], ['Restarts', st.restarts], ['Operations', hello.capabilities ? `${hello.capabilities.length} available` : '']]),
          st.lastError ? h('div', { style: 'margin-top:10px' }, alertBox('err', String(st.lastError))) : null,
          h('div', { class: 'row gap4', style: 'margin-top:14px' },
            !running && btn('Start', { icon: 'play', kind: 'primary', onClick: () => act('start') }),
            running && btn('Restart', { icon: 'refresh', onClick: () => act('restart') }),
            running && btn('Interrupt', { icon: 'stop', onClick: () => act('interrupt') }),
            running && btn('Stop', { icon: 'x', onClick: () => act('stop') }),
            btn('Refresh', { onClick: () => python() })),
          h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Restart and interrupt both clear the notebook variables: the kernel process is replaced.')),
        (hello.degraded || []).length ? card('Running with reduced features', h('ul', { class: 'small', style: 'margin:0 0 0 18px;line-height:1.7' }, hello.degraded.map(d => h('li', h('b', d.feature), d.impact ? `: ${d.impact}` : '', d.hint ? h('span', { class: 'muted' }, ` ${d.hint}`) : null)))) : null,
        Object.keys(hello.unavailable || {}).length ? card('Unavailable operations', h('div', { class: 'small' }, Object.entries(hello.unavailable).map(([op, why]) => h('div', h('span', { class: 'mono' }, op), h('span', { class: 'muted' }, ` ${why}`))))) : null,
        card('Configuration',
          field('Python interpreter', pyIn, 'Full path to python.exe. Leave empty to use the first of: SANSQRIT_PYTHON, a .venv folder in the app, python on PATH. It needs numpy; scipy enables the full SDK.'),
          h('div', { style: 'height:10px' }),
          field('Sansqrit SDK source folder', sdkIn, 'The folder that contains sansqrit/__init__.py. The kernel only reads it and never writes there.'),
          h('div', { class: 'row gap4', style: 'margin-top:12px' }, btn('Save', { kind: 'primary', onClick: save }))),
        st.stderr ? card('Kernel log', h('pre', { style: 'max-height:220px;overflow:auto;margin:0;font-size:11px' }, Array.isArray(st.stderr) ? st.stderr.join('\n') : String(st.stderr))) : null);
    }

    async function system() {
      let sys;
      try { sys = await ctx.api.get('/api/v4/system'); } catch (e) { return void mount(body, alertBox('warn', 'Could not read system information: ' + e.message)); }
      if (!alive || tab !== 'system') return;
      mount(body, h('div', { class: 'grid c2' },
        card('Server', kv([['App version', sys.version], ['Node.js', sys.node], ['Operating system', sys.platform], ['Architecture', sys.arch], ['Running for', fmtMs(sys.uptime * 1000)], ['Server memory in use', `${fmtBytes(sys.heapUsed)} of ${fmtBytes(sys.heapLimit)} limit`]])),
        card('Hardware', kv([['Processor', sys.cpuModel], ['Logical cores', sys.cpus], ['Memory', `${fmtBytes(sys.freeMem)} free of ${fmtBytes(sys.totalMem)}`], ['Browser threads', navigator.hardwareConcurrency || 'unknown'], ['Browser memory hint', navigator.deviceMemory ? `${navigator.deviceMemory} GB (rounded by the browser)` : 'not reported']]))),
        h('div', { class: 'small muted' }, 'Simulations run in a background thread of this browser tab, so the page stays responsive and Stop works at any time.'));
    }

    function render() { clearInterval(timer); if (tab === 'engines') engines(); else if (tab === 'python') { python(); } else system(); }
    render();
    return () => { alive = false; clearInterval(timer); };
  },
};
