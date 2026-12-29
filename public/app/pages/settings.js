/** Settings: appearance, run defaults, your IBM Quantum account, and what is stored where. */
import { h, btn, field, seg, select, mount, spinner, tag, alertBox, toast, confirmDialog, promptDialog, modal, fmtBytes } from '../ui.js';

export default {
  async mount(el, ctx) {
    let sys = null;
    try { sys = await ctx.api.get('/api/v4/system'); } catch { /* shown as unavailable */ }
    const run = ctx.store.get('composer.run', { shots: 1024, seed: 1 });
    const shots = h('input', { class: 'input', type: 'number', min: 1, max: 1000000, value: run.shots, style: 'width:140px', onchange: () => saveRun() });
    const seed = h('input', { class: 'input', type: 'number', min: 0, value: run.seed, style: 'width:140px', onchange: () => saveRun() });
    const saveRun = () => { ctx.store.set('composer.run', { shots: Math.max(1, Math.min(1e6, +shots.value | 0)), seed: Math.max(0, +seed.value | 0) }); toast('Saved', 'ok', 1400); };
    const setTheme = (t) => { if (document.documentElement.dataset.theme !== t) document.querySelector('#topbar [data-tip^="Switch between"]').click(); };
    const card = (title, ...kids) => h('div', { class: 'card', style: 'margin-bottom:16px' }, h('div', { class: 'card-head' }, title), h('div', { style: 'padding:14px 16px' }, kids));

    // ── IBM Quantum: the user's own account, or nothing at all ────────────────
    const ibmState = h('div', { class: 'small muted' }, 'Checking…');
    const ibmList = h('div');
    const key = h('input', { class: 'input mono', type: 'password', placeholder: 'Paste your IBM Quantum API token / key', autocomplete: 'off', spellcheck: 'false', style: 'width:100%' });
    const crn = h('input', { class: 'input mono', type: 'text', placeholder: 'crn:v1:bluemix:public:quantum-computing:us-east:a/…', autocomplete: 'off', spellcheck: 'false', style: 'width:100%' });
    const region = select([['us-east', 'us-east (quantum.cloud.ibm.com)'], ['eu-de', 'eu-de (eu-de.quantum.cloud.ibm.com)']], 'us-east');
    const maxJobs = h('input', { class: 'input', type: 'number', min: 0, max: 1000, value: 10, style: 'width:110px' });
    const maxShots = h('input', { class: 'input', type: 'number', min: 1, max: 100000, value: 20000, style: 'width:130px' });
    const defaultBackend = h('input', { class: 'input mono', type: 'text', placeholder: 'least busy', spellcheck: 'false', style: 'width:220px' });
    const maxQubits = h('input', { class: 'input', type: 'number', min: 1, max: 1000, placeholder: '156', style: 'width:110px' });
    const max2qDepth = h('input', { class: 'input', type: 'number', min: 1, max: 100000, placeholder: '300', style: 'width:130px' });
    const plan = select([['open', 'Open Plan (job mode only)'], ['paid', 'Paid plan']], 'open');

    // ── keys for the public API ───────────────────────────────────────────────
    const apiKeyList = h('div', { class: 'small muted' }, 'Checking…');
    const apiLimits = h('div', { class: 'small muted', style: 'margin-top:10px' });
    // Filled in by refreshKeys, from the server, because only it knows where this project sits.
    const mcpBox = h('pre', { class: 'mono small', style: 'white-space:pre-wrap;word-break:break-all;margin:8px 0 12px' }, 'Checking…');
    const mcpToolList = h('div', { class: 'kv', style: 'margin-bottom:12px' });
    let mcpConfig = '', mcpScript = 'scripts/mcp_server.mjs';
    const TOOL_NOTES = {
      list_operations: 'what this engine can do, searchable',
      run_operation: 'run one and wait for the result',
      start_job: 'start a long one in the background',
      job_status: 'where a job got to',
      job_artifact: 'the result, with the engine version that made it',
      cancel_job: 'stop a job that has not finished',
      health: 'is the engine there (no key needed)',
    };
    async function refreshKeys() {
      try {
        const out = await ctx.api.get('/api/v4/apikeys');
        mount(apiKeyList, out.keys.length
          ? h('div', { class: 'kv' }, ...out.keys.flatMap((k) => [
            h('div', h('strong', k.name), h('div', { class: 'small muted' }, `made ${new Date(k.created).toLocaleString()}${k.lastUsed ? ` · last used ${new Date(k.lastUsed).toLocaleString()}` : ' · never used'}`)),
            h('div', btn('Withdraw', { icon: 'trash', sm: true, onClick: async () => {
              if (!(await confirmDialog('Withdraw this key', `Any program using "${k.name}" stops working at once. This cannot be undone.`, 'Withdraw', true))) return;
              await ctx.api.post('/api/v4/apikeys', { remove: k.id });
              toast('Withdrawn', 'ok', 1800);
              refreshKeys();
            } })),
          ]))
          : h('span', 'No keys yet, so nothing outside this browser can use the engine.'));
        if (out.mcp) {
          mcpConfig = out.mcp.config;
          mcpScript = out.mcp.script;
          mount(mcpBox, out.mcp.config);
          mount(mcpToolList, ...out.mcp.tools.flatMap((name) => [h('div', h('span', { class: 'mono' }, name)), h('div', { class: 'small muted' }, TOOL_NOTES[name] || '')]));
        }
        mount(apiLimits, `Version ${out.api} · refused before any work starts: bodies over ${Math.round(out.limits.bodyBytes / 1024 / 1024)} MB, more than ${out.limits.qubits} qubits, more than ${out.limits.shots.toLocaleString()} shots, more than ${out.limits.concurrentJobs} jobs at once.`);
      } catch (e) { mount(apiKeyList, h('span', { class: 'muted' }, e.message)); }
    }
    async function makeKey() {
      const name = await promptDialog('Make an API key', 'What is it for? The name is only a reminder for you.', 'my script', 'Make the key');
      if (!name) return;
      try {
        const made = await ctx.api.post('/api/v4/apikeys', { name });
        modal({
          title: 'Your new key',
          body: h('div',
            alertBox('warn', 'This is the only time the key is shown. Copy it now; the server keeps only a hash of it.'),
            h('pre', { class: 'mono', style: 'user-select:all;white-space:pre-wrap;word-break:break-all;margin:10px 0' }, made.key),
            h('div', { class: 'small muted' }, 'Use it as a bearer token:'),
            h('pre', { class: 'mono small', style: 'white-space:pre-wrap;word-break:break-all' }, `curl -H "Authorization: Bearer ${made.key}" http://localhost:3000/api/public/v1/operations`)),
          actions: [{ label: 'Copy', onClick: () => navigator.clipboard.writeText(made.key).then(() => toast('Copied', 'ok', 1500)) }, { label: 'Done', kind: 'primary' }],
        });
        refreshKeys();
      } catch (e) { toast(e.message, 'err', 6000); }
    }
    refreshKeys();

    function showIbm(info) {
      if (!info) { mount(ibmState, h('span', { class: 'muted' }, 'The server did not answer about IBM Quantum.')); return; }
      const bits = [];
      bits.push(info.ready ? tag('credentials saved', 'green') : tag('not set up', ''));
      if (info.source && info.source !== 'none') bits.push(tag(`from ${info.source}`, 'blue'));
      if (info.reachable) bits.push(tag(`${info.online} of ${info.backends} backends online`, 'green'));
      else if (info.ready) bits.push(tag('not reachable', 'orange'));
      mount(ibmState, h('div', { class: 'row gap4', style: 'flex-wrap:wrap;align-items:center' }, bits),
        info.apiKey ? h('div', { class: 'small muted', style: 'margin-top:6px' }, `Key ${info.apiKey} · instance ${info.instanceCrn || '—'} · region ${info.region}`) : null,
        info.why ? h('div', { class: 'small', style: 'margin-top:6px' }, info.why) : null);
      if (info.ready && info.region) region.value = info.region;
      if (info.budget) { maxJobs.value = info.budget.maxJobs; maxShots.value = info.budget.maxShots; }
      if (info.defaultBackend) defaultBackend.value = info.defaultBackend;
      if (info.guard) { maxQubits.value = info.guard.maxQubits ?? ''; max2qDepth.value = info.guard.max2qDepth ?? ''; plan.value = info.guard.plan || 'open'; }
    }
    const refreshIbm = async () => { try { showIbm(await ctx.api.get('/api/v4/ibm/health')); } catch (e) { mount(ibmState, h('span', { class: 'muted' }, e.message)); } };
    async function saveIbm() {
      // the caps can be changed on their own once a key is saved; the server keeps the saved key
      mount(ibmState, h('div', { class: 'row gap4' }, spinner(), 'Saving and checking with IBM…'));
      try {
        const out = await ctx.api.post('/api/v4/ibm/credentials', {
          apiKey: key.value.trim() || undefined, instanceCrn: crn.value.trim() || undefined, region: region.value,
          maxJobs: +maxJobs.value, maxShots: +maxShots.value, defaultBackend: defaultBackend.value.trim() || null,
          maxQubits: maxQubits.value, max2qDepth: max2qDepth.value, plan: plan.value,
        });
        key.value = '';
        showIbm(out);
        toast(out.reachable ? 'Saved; IBM Quantum answered' : 'Saved, but IBM Quantum did not answer', out.reachable ? 'ok' : 'warn', 3000);
      } catch (e) { mount(ibmState, alertBox('err', e.message)); }
    }
    async function listBackends() {
      mount(ibmList, h('div', { class: 'row gap4' }, spinner(), 'Asking IBM which machines you can use…'));
      try {
        const { backends } = await ctx.api.get('/api/v4/ibm/backends');
        if (!backends.length) { mount(ibmList, h('div', { class: 'small muted' }, 'This instance can see no hardware backends.')); return; }
        mount(ibmList, h('table', { class: 'table small' },
          h('thead', h('tr', ['Backend', 'Qubits', 'Status', 'Queue', 'Processor'].map((t) => h('th', t)))),
          h('tbody', backends.map((b) => h('tr', h('td', { class: 'mono' }, b.name), h('td', String(b.qubits ?? '—')),
            h('td', b.status === 'online' ? tag('online', 'green') : tag(b.reason ? `${b.status}: ${b.reason}` : b.status, 'orange')),
            h('td', b.queue === null ? '—' : `${b.queue} job${b.queue === 1 ? '' : 's'}`), h('td', { class: 'small muted' }, b.processor || '—'))))));
      } catch (e) { mount(ibmList, alertBox('err', e.message)); }
    }
    async function clearIbm() {
      if (!(await confirmDialog('Remove IBM credentials', 'The saved API key and instance CRN are deleted from this computer. Jobs already at IBM are not touched.', 'Remove', true))) return;
      try { showIbm(await ctx.api.post('/api/v4/ibm/credentials', { clear: true })); mount(ibmList, h('div')); toast('Removed', 'ok', 1600); }
      catch (e) { mount(ibmState, alertBox('err', e.message)); }
    }
    refreshIbm();

    // ── Multi-Cloud QPU Hub (IonQ, AWS Braket, Azure Quantum, QuEra) ──────────
    const cloudBox = h('div', { class: 'small muted' }, 'Checking…');
    let cloudPicked = 'ionq';
    async function refreshCloud() {
      try {
        const { providers } = await ctx.api.get('/api/v4/cloud/providers');
        const p = providers.find((x) => x.id === cloudPicked) || providers[0];
        cloudPicked = p.id;
        const pick = select(providers.map((x) => [x.id, `${x.name}${x.ready ? '  ✓' : ''}`]), p.id, (v) => { cloudPicked = v; refreshCloud(); });
        const keyIn = h('input', { class: 'input mono', type: 'password', placeholder: p.ready ? `Saved (${p.apiKey}). Leave blank to keep.` : `Paste your ${p.name} API key / token`, autocomplete: 'off', spellcheck: 'false', style: 'width:100%' });
        const epIn = h('input', { class: 'input mono', type: 'text', value: p.endpoint || '', style: 'width:100%' });
        const tgtIn = select(p.backends.map((b) => [b.name, `${b.name} (${b.qubits}q · ${b.modality})`]), p.defaultTarget);
        const saveCloud = async () => {
          try {
            await ctx.api.post('/api/v4/cloud/credentials', { provider: p.id, apiKey: keyIn.value.trim() || undefined, endpoint: epIn.value.trim() || undefined, defaultTarget: tgtIn.value });
            toast(`Saved ${p.name} credentials locally`, 'ok');
            refreshCloud();
          } catch (e) { toast(e.message, 'err'); }
        };
        const clearCloud = async () => {
          await ctx.api.post('/api/v4/cloud/credentials', { provider: p.id, clear: true });
          toast(`Removed ${p.name} credentials`, 'ok');
          refreshCloud();
        };
        mount(cloudBox,
          h('div', { class: 'row gap4', style: 'margin-bottom:8px;flex-wrap:wrap' },
            ...providers.map((x) => tag(`${x.name}: ${x.ready ? 'ready' : 'not set'}`, x.ready ? 'green' : ''))),
          h('div', { style: 'display:grid;gap:10px' },
            field('Cloud QPU Provider', pick, p.modality),
            field('API Key / Bearer Token', keyIn, 'Stored locally in data/settings.v4.json; always masked in UI.'),
            field('Default Target Backend', tgtIn),
            field('API Endpoint', epIn, 'Default official REST endpoint (or your private gateway).'),
            h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
              btn('Save Provider Credentials', { icon: 'save', kind: 'primary', onClick: saveCloud }),
              p.ready ? btn('Remove Credentials', { icon: 'trash', onClick: clearCloud }) : null)));
      } catch (e) { mount(cloudBox, alertBox('err', e.message)); }
    }
    refreshCloud();

    // ── models for the assistant, on the user's own keys ──────────────────────
    const aiBox = h('div', { class: 'small muted' }, 'Checking…');
    let aiInfo = null, aiPicked = null;
    function showAi(info, note) {
      aiInfo = info;
      if (!info.providers.some((p) => p.id === aiPicked)) aiPicked = info.active || 'anthropic';
      const p = info.providers.find((x) => x.id === aiPicked);
      const pick = select(info.providers.map((x) => [x.id, `${x.label}${x.ready ? '  ✓' : ''}`]), aiPicked, (v) => { aiPicked = v; showAi(aiInfo); });
      const apiKey = h('input', { class: 'input mono', type: 'password', placeholder: p.hasKey && p.source === 'saved' ? `Saved (${p.keyHint}). Leave blank to keep it.` : 'Paste the API key', autocomplete: 'off', spellcheck: 'false', style: 'width:100%' });
      const model = h('input', { class: 'input mono', type: 'text', value: p.model, list: 'ai-models', placeholder: 'Press “List models”, or type the name', spellcheck: 'false', style: 'width:100%' });
      const known = h('datalist', { id: 'ai-models' }, p.models.map((m) => h('option', { value: m })));
      const region = p.regions ? select(p.regions.map((r) => [r, r]), p.region) : null;
      const base = p.custom ? h('input', { class: 'input mono', type: 'text', value: p.baseUrl || '', placeholder: 'https://host/v1', spellcheck: 'false', style: 'width:100%' }) : null;
      const useEnv = p.envPresent ? h('input', { type: 'checkbox', checked: p.useEnv }) : null;
      const changes = () => ({ id: p.id, key: apiKey.value, model: model.value, ...(region ? { region: region.value } : {}), ...(base ? { baseUrl: base.value.trim() } : {}), ...(useEnv ? { useEnv: useEnv.checked } : {}) });
      const status = h('div', { class: 'small', style: 'margin-top:10px' }, note || '');
      const fail = (e) => mount(status, alertBox('err', e.message));
      const saveAi = async () => {
        try { showAi(await ctx.api.post('/api/v4/agent/providers', { ...changes(), active: true }), 'Saved. The assistant will use this provider.'); }
        catch (e) { fail(e); }
      };
      const fetchModels = async () => {
        mount(status, h('div', { class: 'row gap4' }, spinner(), `Asking ${p.label}…`));
        try {
          await ctx.api.post('/api/v4/agent/providers', changes());
          const { models } = await ctx.api.post('/api/v4/agent/models', { id: p.id });
          mount(known, models.map((m) => h('option', { value: m })));
          mount(status, models.length
            ? h('div', {}, `The key works. ${models.length} models; click one:`, h('div', { class: 'row gap4', style: 'flex-wrap:wrap;margin-top:6px;max-height:140px;overflow:auto' }, models.map((m) => h('button', { type: 'button', class: 'btn sm mono', onclick: () => { model.value = m; } }, m))))
            : 'The provider listed no models. Type the name yourself.');
          apiKey.value = '';
        } catch (e) { fail(e); }
      };
      const removeAi = async () => {
        if (!(await confirmDialog(`Remove ${p.label}`, 'The saved key and model for this provider are deleted from this computer.', 'Remove', true))) return;
        try { showAi(await ctx.api.post('/api/v4/agent/providers', { id: p.id, remove: true }), 'Removed.'); } catch (e) { fail(e); }
      };
      mount(aiBox, h('div', { style: 'display:grid;gap:10px', class: 'ai-form' },
        field('Provider', pick, p.checked ? p.address : `${p.address || 'your own address'} (not checked against the provider’s documents)`),
        base ? field('Address', base, 'Must be https, or http on this computer') : null,
        region ? field('Region', region, 'Your key only works in the region it was made in') : null,
        p.keyless && !p.custom ? null : field('API key', apiKey, p.custom ? 'Leave blank if your server needs none' : 'From your account with this provider'),
        useEnv ? h('label', { class: 'small' }, useEnv, ` Use the ${p.envName} environment variable when no key is saved`) : null,
        field('Model', model, 'The assistant needs a model that can call tools'), known,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
          btn('Save and use', { icon: 'save', kind: 'primary', onClick: saveAi }),
          btn('List models', { icon: 'refresh', onClick: fetchModels }),
          btn('Remove', { icon: 'trash', onClick: removeAi })),
        h('div', { class: 'small muted' }, info.active ? `In use now: ${info.providers.find((x) => x.id === info.active).label}` : 'No provider is set up yet.'),
        status));
    }
    ctx.api.get('/api/v4/agent/providers').then((i) => showAi(i)).catch((e) => mount(aiBox, alertBox('err', e.message)));

    el.append(h('div', { class: 'page-head' }, h('h1', 'Settings')), h('div', { class: 'page-scroll' }, h('div', { style: 'max-width:760px' },
      card('Appearance', field('Theme', seg([['light', 'Light'], ['dark', 'Dark']], document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', setTheme), 'Light is the default. Your choice is remembered in this browser.')),
      card('Run defaults', h('div', { class: 'row', style: 'gap:24px;flex-wrap:wrap' }, field('Shots', shots, 'Used by the Composer Run dialog'), field('Seed', seed, 'Same seed, same counts'))),
      card('Python kernel', h('div', { class: 'small muted', style: 'margin-bottom:10px' }, 'The interpreter and the Sansqrit SDK location are set on the Compute page.'), btn('Open Compute', { icon: 'compute', onClick: () => ctx.nav('compute', { tab: 'python' }) })),
      card('IBM Quantum (your own account)',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'Paste the API key and instance CRN from your IBM Quantum dashboard and this app can compile a circuit for one of your machines and send it there. ',
          'The key is kept on this computer in ', h('span', { class: 'mono' }, 'data/settings.v4.json'), ', is never shown again after you save it, and is never sent anywhere but IBM Cloud. ',
          'Until you save one, nothing in this app contacts any provider. IBM charges your account for hardware time.'),
        ibmState,
        h('div', { style: 'margin-top:12px;display:grid;gap:10px' },
          field('IBM API Token / Key', key, 'From your IBM Quantum Platform dashboard. Once saved, “Run on IBM” works directly in Circuit Composer and Flow Canvas. Leave blank to keep the saved token.'),
          field('Instance CRN', crn, 'The CRN of the Qiskit Runtime instance this key may use.'),
          h('div', { class: 'row', style: 'gap:18px;flex-wrap:wrap' },
            field('Region', region, 'Where your instance lives'),
            field('Default backend', defaultBackend, 'Blank means the least busy machine'),
            field('Most jobs', maxJobs, 'This app refuses to send more'),
            field('Most shots per job', maxShots, 'A job asking for more is refused'),
            field('Most qubits', maxQubits, 'Checked before anything is sent'),
            field('Most two-qubit depth', max2qDepth, 'Estimated before routing'),
            field('Plan', plan, 'The Open Plan cannot use sessions'))),
        h('div', { class: 'row gap4', style: 'margin-top:14px;flex-wrap:wrap' },
          btn('Save and check', { icon: 'save', kind: 'primary', onClick: saveIbm }),
          btn('List my backends', { icon: 'cpu', onClick: listBackends }),
          btn('Check again', { icon: 'refresh', onClick: refreshIbm }),
          btn('Remove credentials', { icon: 'trash', onClick: clearIbm })),
        h('div', { style: 'margin-top:12px' }, ibmList)),
      card('Multi-Cloud QPU Accounts (IonQ, AWS Braket, Azure Quantum, QuEra)',
        h('div', { class: 'small muted', style: 'margin-bottom:10px' },
          'Optionally save your own credentials for IonQ Cloud, AWS Braket, Azure Quantum, or QuEra so Cloud Comparator and hardware dispatch dialogs can target trapped-ion, neutral-atom, or multi-cloud QPUs alongside IBM Quantum.'),
        cloudBox),
      card('AI models (your own keys, for the assistant)',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'Add a key for Claude, OpenAI, Qwen, DeepSeek, Grok or another provider, then open the Assistant in the top bar (Ctrl+J). ',
          'Keys are kept in ', h('span', { class: 'mono' }, 'data/ai_keys.json'), ' on this computer, are never shown again after saving, and go only to the provider you chose. ',
          'The provider charges your account for what the assistant sends and receives.'),
        aiBox),
      card('API keys (for your own programs)',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'A key lets a program on this computer use the engine through ', h('span', { class: 'mono' }, '/api/public/v1'), '. ',
          'The whole API is written down at ', h('a', { href: '/api/public/v1/openapi.json', target: '_blank', rel: 'noreferrer' }, 'openapi.json'), '. ',
          'A key is shown once, when you make it; after that only a hash of it is kept, so a lost key is replaced, not recovered.'),
        apiKeyList,
        h('div', { class: 'row gap4', style: 'margin-top:12px;flex-wrap:wrap' },
          btn('Make a key', { icon: 'plus', kind: 'primary', onClick: makeKey }),
          btn('Refresh', { icon: 'refresh', onClick: refreshKeys }),
          btn('Open Swagger UI', { icon: 'external', onClick: () => window.open('/swagger', '_blank', 'noreferrer') }),
          btn('OAuth & MCP Console', { icon: 'lock', onClick: () => ctx.nav('apidocs') }),
          btn('OpenAPI JSON', { icon: 'code', onClick: () => window.open('/api/public/v1/openapi.json', '_blank', 'noreferrer') })),
        apiLimits),
      card('Use it from an assistant (MCP)',
        h('div', { class: 'small muted', style: 'margin-bottom:12px' },
          'An assistant that speaks the Model Context Protocol can run the engine itself, over the same seven routes as ',
          h('span', { class: 'mono' }, '/api/public/v1'), ' \u2014 the same schemas, the same key, the same limits. Nothing new is opened: it talks over the program\u2019s own input and output, with no port and no certificate.'),
        mcpToolList,
        h('div', { class: 'small muted' }, 'Put this in the assistant\u2019s configuration, with a key from above:'),
        mcpBox,
        h('div', { class: 'row gap4', style: 'flex-wrap:wrap' },
          btn('Copy the configuration', { icon: 'copy', onClick: () => navigator.clipboard.writeText(mcpConfig).then(() => toast('Copied', 'ok', 1500)) }),
          btn('Copy the command', { icon: 'terminal', onClick: () => navigator.clipboard.writeText(`node ${mcpScript} --key <your key>`).then(() => toast('Copied', 'ok', 1500)) })),
        h('div', { class: 'small muted', style: 'margin-top:10px' },
          'Without a key only ', h('span', { class: 'mono' }, 'health'), ' answers; every other tool refuses in the same words the HTTP route uses, rather than running unauthenticated.')),
      card('Storage', h('div', { class: 'kv' },
        h('div', { class: 'muted' }, 'Workspace files'), h('div', h('span', { class: 'mono' }, `${ctx.session.workspace || 'workspace'}/`), ' inside the app folder, with .history (earlier versions) and .trash (deleted items)'),
        h('div', { class: 'muted' }, 'Run records'), h('div', h('span', { class: 'mono' }, 'data/runs/'), ' one JSON file per run'),
        h('div', { class: 'muted' }, 'Preferences'), h('div', 'In this browser (theme, panel sizes, recents, favourites, composer draft)'),
        sys && h('div', { class: 'muted' }, 'Server memory'), sys && h('div', `${fmtBytes(sys.heapUsed)} used by the local server · ${fmtBytes(sys.freeMem)} free of ${fmtBytes(sys.totalMem)}`)),
        h('div', { class: 'row gap4', style: 'margin-top:14px' }, btn('Reset browser preferences', { icon: 'refresh', onClick: async () => { if (!(await confirmDialog('Reset preferences', 'This clears the theme choice, panel sizes, recents, favourites and the unsaved composer draft stored in this browser. Workspace files and run records are not touched.', 'Reset', true))) return; Object.keys(localStorage).filter(k => k.startsWith('sq.')).forEach(k => localStorage.removeItem(k)); location.reload(); } }))),
      card('Security', h('ul', { class: 'small', style: 'margin:0 0 0 18px;line-height:1.7' },
        h('li', 'The server listens on this computer only (127.0.0.1) and rejects requests from other websites.'),
        h('li', 'Actions that write files, run Python or use git need a session token that only this page receives.'),
        h('li', 'Nothing is sent to the internet unless you save IBM Quantum credentials above and ask for a hardware run; then the circuit and your bearer token go to IBM Cloud, and nowhere else.'),
        h('li', 'Your API key stays on this computer. Pages in this browser only ever see it masked.'))),
      h('div', { class: 'small muted' }, `Sansqrit ${ctx.session.version} · Node ${ctx.session.node || ''} · ${ctx.session.platform || ''}`))));
  },
};
