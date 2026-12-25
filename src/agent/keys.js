/**
 * src/agent/keys.js — the model keys, saved on this computer in a file of their own.
 * Nothing here returns a key to a screen: describe() gives the last four characters at most.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS, ModelError, checkBaseUrl } from './providers.js';

export function createKeys({ file, env = process.env }) {
  const read = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return { active: j.active || null, providers: j.providers || {} }; } catch { return { active: null, providers: {} }; } };
  const write = (j) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(j, null, 2), { mode: 0o600 }); };
  const defOf = (id) => { const d = Object.hasOwn(PROVIDERS, id) && PROVIDERS[id]; if (!d) throw new ModelError('config', `There is no provider called "${id}"`); return d; };

  const baseOf = (def, saved) => (def.custom ? saved.baseUrl || '' : def.regions ? def.regions[saved.region] || def.base : def.base);
  // an environment variable is used only after the user says so
  const keyOf = (def, saved) => (saved.key ? { key: saved.key, source: 'saved' } : saved.useEnv && def.env && env[def.env] ? { key: env[def.env], source: 'environment' } : { key: null, source: null });

  function describe() {
    const j = read();
    const providers = Object.entries(PROVIDERS).map(([id, def]) => {
      const saved = j.providers[id] || {}, { key, source } = keyOf(def, saved), base = baseOf(def, saved), model = saved.model || def.model || '';
      return {
        id, label: def.label, source, hasKey: Boolean(key), keyHint: key && key.length >= 12 ? `…${key.slice(-4)}` : key ? '…' : null,
        envName: def.env, envPresent: Boolean(def.env && env[def.env]), useEnv: Boolean(saved.useEnv),
        model, models: def.models || [], region: saved.region || (def.regions ? Object.keys(def.regions)[0] : null), regions: def.regions ? Object.keys(def.regions) : null,
        baseUrl: def.custom ? saved.baseUrl || '' : null, address: base, keyless: Boolean(def.keyless), custom: Boolean(def.custom), checked: Boolean(def.checked),
        ready: Boolean(model && base && (key || (def.keyless && (saved.model || saved.baseUrl)))),
      };
    });
    const active = providers.find((p) => p.id === j.active && p.ready) || providers.find((p) => p.ready);
    return { active: active?.id || null, providers };
  }

  /** Change one provider. An empty key means "keep the saved one". */
  function save(id, changes = {}) {
    const def = defOf(id), j = read(), next = { ...(j.providers[id] || {}) };
    if (changes.baseUrl !== undefined && def.custom) {
      const url = changes.baseUrl ? checkBaseUrl(changes.baseUrl) : '';
      // a saved key belongs to the address it was entered for
      if (next.baseUrl && url !== next.baseUrl) delete next.key;
      next.baseUrl = url;
    }
    if (typeof changes.key === 'string' && changes.key.trim()) {
      const key = changes.key.trim();
      if (/[\s•…]/.test(key) || key.length > 400) throw new ModelError('config', 'That does not look like an API key');
      next.key = key;
    }
    if (changes.model !== undefined) {
      const model = String(changes.model || '').trim();
      if (model && !/^[\w.:/@-]{1,120}$/.test(model)) throw new ModelError('config', 'That is not a model name');
      next.model = model || undefined;
    }
    if (changes.region !== undefined && def.regions) next.region = Object.hasOwn(def.regions, changes.region) ? changes.region : undefined;
    if (changes.useEnv !== undefined) next.useEnv = Boolean(changes.useEnv);
    j.providers[id] = next;
    if (changes.active) j.active = id;
    write(j);
    return describe();
  }

  function remove(id) {
    defOf(id);
    const j = read();
    delete j.providers[id];
    if (j.active === id) j.active = null;
    write(j);
    return describe();
  }

  /** What a request needs, key included. Server side only. */
  function resolve(id) {
    const chosen = id || describe().active;
    if (!chosen) throw new ModelError('config', 'No model is set up yet. Add a key in Settings → AI models.');
    const def = defOf(chosen), saved = read().providers[chosen] || {}, { key } = keyOf(def, saved), base = baseOf(def, saved);
    if (!base) throw new ModelError('config', `Give ${def.label} an address in Settings → AI models`);
    if (!key && !def.keyless) throw new ModelError('credentials', `No key is saved for ${def.label}. Add one in Settings → AI models.`);
    return { provider: chosen, label: def.label, key, base, model: saved.model || def.model || '' };
  }

  return { describe, save, remove, resolve };
}
