/**
 * src/agent/providers.js — talk to a model with the user's own key.
 *
 * Two API shapes cover every provider here: Anthropic Messages, and OpenAI chat completions.
 * A chat session keeps the provider's own message objects, so whatever a model needs sent back
 * (thinking blocks, reasoning text, tool-call signatures) goes back unchanged.
 */

export class ModelError extends Error {
  constructor(kind, message, status) { super(message); this.kind = kind; this.status = status; }
}

const openai = (label, base, env, extra = {}) => ({ label, style: 'openai', base, env, ...extra });

/** `checked` says whether the address was looked up when this was written. */
export const PROVIDERS = {
  anthropic: { label: 'Claude (Anthropic)', style: 'anthropic', base: 'https://api.anthropic.com', env: 'ANTHROPIC_API_KEY', checked: true, model: 'claude-opus-5-6', models: ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2'] },
  openai: openai('OpenAI', 'https://api.openai.com/v1', 'OPENAI_API_KEY', { checked: true, limit: 'max_completion_tokens' }),
  qwen: openai('Qwen (Alibaba Model Studio)', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'DASHSCOPE_API_KEY', { checked: true, regions: { singapore: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', virginia: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', beijing: 'https://dashscope.aliyuncs.com/compatible-mode/v1' } }),
  deepseek: openai('DeepSeek', 'https://api.deepseek.com', 'DEEPSEEK_API_KEY', { checked: true }),
  grok: openai('Grok (xAI)', 'https://api.x.ai/v1', 'XAI_API_KEY', { checked: true }),
  gemini: openai('Gemini (Google)', 'https://generativelanguage.googleapis.com/v1beta/openai', 'GEMINI_API_KEY', { checked: true }),
  mistral: openai('Mistral', 'https://api.mistral.ai/v1', 'MISTRAL_API_KEY'),
  openrouter: openai('OpenRouter', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY'),
  groq: openai('Groq', 'https://api.groq.com/openai/v1', 'GROQ_API_KEY'),
  ollama: openai('Ollama (a model on this computer)', 'http://localhost:11434/v1', null, { keyless: true }),
  custom: openai('Custom (OpenAI-compatible)', '', null, { custom: true, keyless: true }),
};

/** A custom address must be encrypted, or stay on this computer. */
export function checkBaseUrl(text) {
  let u;
  try { u = new URL(String(text || '').trim()); } catch { throw new ModelError('config', 'Give a full address, such as https://host/v1'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new ModelError('config', 'Use https. Plain http is accepted only for this computer.');
  if (u.username || u.password) throw new ModelError('config', 'Do not put a user name or password in the address');
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

const RETRY = new Set([429, 500, 502, 503, 529]);

function scrub(text, key) { const s = String(text ?? ''); return key ? s.split(key).join('[key]') : s; }

async function call({ label, key, url, headers, body, fetch: f = globalThis.fetch, signal, timeoutMs = 600000, sleep }) {
  const wait = sleep || ((ms) => new Promise((ok) => { setTimeout(ok, ms); }));
  for (let attempt = 1; ; attempt++) {
    const limit = AbortSignal.timeout(timeoutMs);
    let res, text;
    try {
      res = await f(url, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit });
      text = await res.text();
    } catch (e) {
      if (signal?.aborted) throw new ModelError('stopped', 'Stopped');
      if (limit.aborted) throw new ModelError('network', `${label} did not answer within ${Math.round(timeoutMs / 1000)} seconds`);
      throw new ModelError('network', scrub(`${label} could not be reached: ${e.cause?.code || e.message}`, key));
    }
    let data = null;
    try { data = JSON.parse(text); } catch { /* reported below */ }
    if (res.ok && data) return data;
    if (RETRY.has(res.status) && attempt < 4) {
      const after = Number(res.headers?.get?.('retry-after'));
      await wait(Math.min(30000, Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** (attempt - 1)));
      if (signal?.aborted) throw new ModelError('stopped', 'Stopped');
      continue;
    }
    const said = scrub(data?.error?.message || data?.message || data?.error || String(text).slice(0, 200), key);
    if (res.status === 401 || res.status === 403) throw new ModelError('credentials', `${label} refused the key (${res.status}). ${said}`, res.status);
    if (res.status === 429) throw new ModelError('rate', `${label} says there have been too many requests, or the quota is used up. ${said}`, 429);
    if (res.ok) throw new ModelError('provider', `${label} did not answer with JSON`, res.status);
    throw new ModelError('provider', `${label} answered ${res.status}. ${said}`, res.status);
  }
}

const authHeaders = (def, key) => (def.style === 'anthropic'
  ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }
  : { ...(key ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' });

/** Ask the provider which models this key may use. It costs nothing and proves the key works. */
export async function listModels({ provider, key, base, fetch, signal, sleep }) {
  const def = PROVIDERS[provider];
  if (!def) throw new ModelError('config', `There is no provider called "${provider}"`);
  const url = def.style === 'anthropic' ? `${base || def.base}/v1/models?limit=100` : `${base || def.base}/models`;
  const data = await call({ label: def.label, key, url, headers: authHeaders(def, key), fetch, signal, timeoutMs: 30000, sleep });
  const list = data.data || data.models || [];
  return list.map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean).sort();
}

/**
 * One conversation with tools. `user(text)` or `results([...])`, then `step()`.
 * step() → { text, calls: [{ id, name, input, error? }], usage: { input, output } }
 */
export function openChat({ provider, key, model, base, system, tools = [], fetch, signal, maxTokens = 16000, sleep }) {
  const def = PROVIDERS[provider];
  if (!def) throw new ModelError('config', `There is no provider called "${provider}"`);
  if (!model) throw new ModelError('config', `Choose a model for ${def.label} in Settings`);
  const root = base || def.base, headers = authHeaders(def, key), label = def.label;
  const history = [];
  const ask = (url, body) => call({ label, key, url, headers, body, fetch, signal, sleep });

  if (def.style === 'anthropic') {
    return {
      history,
      user: (text) => { history.push({ role: 'user', content: text }); },
      results: (list) => { history.push({ role: 'user', content: list.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })) }); },
      async step() {
        // the instructions and the block list are the same on every turn, so ask for them to be cached
        const data = await ask(`${root}/v1/messages`, {
          model, max_tokens: maxTokens, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages: history,
          ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
        });
        const content = Array.isArray(data.content) ? data.content : [];
        if (data.stop_reason === 'refusal') throw new ModelError('refused', `${label} declined this request`);
        history.push({ role: 'assistant', content });
        const calls = content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input || {} }));
        if (data.stop_reason === 'max_tokens' || data.stop_reason === 'model_context_window_exceeded') throw new ModelError('provider', `${label} ran out of room before finishing. Ask for something smaller.`);
        return { text: content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), calls, usage: { input: (data.usage?.input_tokens || 0) + (data.usage?.cache_read_input_tokens || 0) + (data.usage?.cache_creation_input_tokens || 0), output: data.usage?.output_tokens || 0 } };
      },
    };
  }

  history.push({ role: 'system', content: system });
  return {
    history,
    user: (text) => { history.push({ role: 'user', content: text }); },
    results: (list) => { for (const r of list) history.push({ role: 'tool', tool_call_id: r.id, content: r.content }); },
    async step() {
      const data = await ask(`${root}/chat/completions`, {
        model, messages: history, [def.limit || 'max_tokens']: def.limit ? maxTokens : Math.min(maxTokens, 8192),
        ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
      });
      const choice = data.choices?.[0];
      if (!choice?.message) throw new ModelError('provider', `${label} gave no answer`);
      if (choice.finish_reason === 'content_filter') throw new ModelError('refused', `${label} declined this request`);
      if (choice.finish_reason === 'length') throw new ModelError('provider', `${label} ran out of room before finishing. Ask for something smaller.`);
      // empty fields some providers return but do not accept back
      const message = Object.fromEntries(Object.entries(choice.message).filter(([k, v]) => v !== null && !(k === 'annotations' || (Array.isArray(v) && !v.length))));
      history.push({ role: 'assistant', content: '', ...message });
      const calls = (choice.message.tool_calls || []).map((c) => {
        const raw = c.function?.arguments;
        try { return { id: c.id, name: c.function?.name, input: typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {} }; } catch { return { id: c.id, name: c.function?.name, input: {}, error: 'The arguments were not valid JSON' }; }
      });
      const text = Array.isArray(choice.message.content) ? choice.message.content.map((p) => p.text || '').join('') : choice.message.content || '';
      return { text: text.trim(), calls, usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0 } };
    },
  };
}
