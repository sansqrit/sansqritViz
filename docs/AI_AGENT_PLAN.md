# The AI agent: plan and working prompts

Written 2026-12-24, before building it.

## Goal

With your own model key, say what you want (or paste code) and get a working flow on the canvas,
with each step visible while it happens and every block explained. Ask for an explanation of
anything on screen.

## Design

| Part | File | Job |
|---|---|---|
| Providers | `src/agent/providers.js` | One chat interface over two API shapes: Anthropic Messages, and OpenAI chat completions |
| Keys | `src/agent/keys.js` | Saved in `data/ai_keys.json`; the browser only ever sees the last four characters |
| Prompts | `src/agent/prompts.js` | The instructions the model works under (below) |
| Tools | `src/agent/tools.js` | What the model may do: find blocks, read their settings, check a flow, try it, hand it in |
| Loop | `src/agent/agent.js` | Runs the model and its tool calls, and reports each step |
| Trial runs | `src/agent/try_worker.js` | Runs a draft flow in its own thread with a time limit |
| Server | `src/server/agent_api.js` | `/api/v4/agent/*`, behind the session token |
| Panel | `public/app/agent_panel.js` | Opens from the top bar on any page; puts flows on the canvas |

## Providers

| Provider | Address | Checked on 2026-12-24 against |
|---|---|---|
| Claude | `https://api.anthropic.com` | [Anthropic models overview](https://platform.claude.com/docs/en/models/overview) |
| OpenAI | `https://api.openai.com/v1` | [Chat reference](https://developers.openai.com/api/reference/resources/chat.md) |
| DeepSeek | `https://api.deepseek.com` | [First API call](https://api-docs.deepseek.com/) |
| Qwen | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` (also US, Beijing) | [Base addresses](https://www.alibabacloud.com/help/en/model-studio/base-url) |
| Grok | `https://api.x.ai/v1` | [Function calling](https://docs.x.ai/docs/guides/function-calling), third-party notes |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | [OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai) |
| Mistral, OpenRouter, Groq, Ollama | their usual addresses | not checked |
| Custom | yours: https, or http on this computer | — |

Model names change often, so only Claude has a default. For the others, **List models** asks the
provider with your key and you pick one.

## Safety rules

1. Nothing is sent until you press a button. No background or automatic calls.
2. Keys are never returned to the browser, never logged, never put in an error message, and only
   sent to the provider's own address. Redirects are refused.
3. The agent has no tool that writes files, sends requests or runs code. A trial run skips every
   block that writes, sends, runs code or spends money.
4. Rows of your data are not sent unless you tick **Share sample rows**. Without it the model sees
   column names, row counts and errors.
5. A flow from the agent is a proposal. You see it on the canvas, can undo it, and press Run yourself.
6. A limit of 14 model turns per request, and token counts shown.

## Phases and the prompt for each

1. **Providers and keys.** "Write one session interface over the two API shapes that keeps the
   provider's own message objects, so thinking blocks and tool-call extras go back unchanged.
   Store keys apart from the settings the browser can read. Test with a fake `fetch`; make no real call."
2. **Tools and loop.** "Give the model only read, check and try tools. Validate what it hands in with
   the canvas's own checker and send problems back until there are none or the turn limit is reached."
3. **Panel and settings.** "One panel, four jobs: build, from code, fix, explain. Show each step as
   it happens. Say plainly what will be sent to the provider before the button is pressed."
4. **Proof.** "Drive it end to end in the browser with a local stand-in model. Say clearly that no
   real provider has been called."

## The in-app prompts

The system prompts are in `src/agent/prompts.js`. In short:

- **Build**: find blocks before using them; never invent a block, setting or port; check, then try,
  then hand in; say what was not tried and why; say when no block does the job.
- **From code**: map each part of the code to a block; use a code block only where no block fits,
  and say that it runs code.
- **Fix**: change as little as possible and name each change.
- **Explain**: plain language, in order of the data; say what is emulated, approximate or not run.

## Not in this version

Text streaming word by word (steps stream; each model reply arrives whole), building BPMN diagrams,
and remembering earlier conversations.
