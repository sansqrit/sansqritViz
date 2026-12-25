/**
 * Trying again, without making things worse.
 *
 * A retry is not free. Done carelessly it turns one slow provider into a flood: every client
 * retries at the same moment, the provider gets slower, everyone retries again. And a retry on a
 * request that creates something can create it twice, which is how one job becomes two bills.
 *
 * So the rules here are deliberate, and each one is testable:
 *
 *   only what is safe to repeat   a GET, a HEAD, or a request carrying an idempotency key the
 *                                 provider honours. A bare POST is never retried.
 *   only what might succeed next  429 and 5xx, and a connection that failed before an answer.
 *                                 A 400 or a 403 is the same next time, so it is raised at once.
 *   the provider decides first    a Retry-After header is obeyed as given, rather than overridden
 *                                 by our own backoff.
 *   wait longer each time, but    exponential backoff with full jitter, so a thousand clients do
 *   not in step                   not come back in the same millisecond.
 *   a budget, not just a count    a shared budget across calls, so a bad hour cannot multiply the
 *                                 load on a provider that is already struggling.
 *
 * Nothing here sleeps on its own: the clock and the sleep are injected, so a test can run a full
 * backoff schedule without waiting for it.
 */

export const RETRYABLE_STATUS = [408, 425, 429, 500, 502, 503, 504];

/** A policy, with the defaults written out so they can be argued with. */
export function retryPolicy(options = {}) {
  return {
    attempts: options.attempts ?? 4,              // the first try plus three more
    baseMs: options.baseMs ?? 500,
    maxMs: options.maxMs ?? 20000,
    jitter: options.jitter ?? 'full',             // 'full' | 'none'
    retryOnStatus: options.retryOnStatus ?? RETRYABLE_STATUS,
    retryOnNetworkError: options.retryOnNetworkError ?? true,
    respectRetryAfter: options.respectRetryAfter ?? true,
    maxRetryAfterMs: options.maxRetryAfterMs ?? 120000,
  };
}

/** A budget shared by every call that uses it: how many retries an hour is allowed to spend. */
export function retryBudget({ retries = 60, perMs = 3600000, now = () => Date.now() } = {}) {
  const spent = [];
  return {
    take() {
      const t = now();
      while (spent.length && t - spent[0] > perMs) spent.shift();
      if (spent.length >= retries) return false;
      spent.push(t);
      return true;
    },
    spent: () => spent.length,
    left: () => Math.max(0, retries - spent.length),
    reason: `at most ${retries} retries per ${Math.round(perMs / 60000)} minutes, shared by every call using this budget`,
  };
}

/** How long to wait before attempt number `attempt` (1 = the first retry). */
export function waitFor(attempt, policy, random = Math.random) {
  const ceiling = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
  return policy.jitter === 'none' ? ceiling : Math.round(random() * ceiling);
}

/** Retry-After, as seconds or as an HTTP date. */
export function retryAfterMs(headerValue, now = Date.now()) {
  if (!headerValue) return null;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const when = Date.parse(headerValue);
  return Number.isFinite(when) ? Math.max(0, when - now) : null;
}

/** Is this request one that may be sent twice at all? */
export function mayRepeat({ method = 'GET', idempotencyKey } = {}) {
  const m = String(method).toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'].includes(m)) return true;
  return Boolean(idempotencyKey);
}

/**
 * Run `attempt(n)` until it succeeds or the policy runs out.
 *
 * `attempt` returns { ok, status, retryAfter, value } or throws. A throw with `network: true`, or
 * any throw when `treatThrowAsNetworkError` is set, counts as a connection that failed before an
 * answer. The result carries the whole history, so a caller can log what it took.
 */
export async function withRetry(attempt, {
  policy = retryPolicy(),
  budget = null,
  method = 'GET',
  idempotencyKey = undefined,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  random = Math.random,
  now = () => Date.now(),
  onAttempt = null,
} = {}) {
  const repeatable = mayRepeat({ method, idempotencyKey });
  const history = [];
  let lastError = null;

  for (let n = 1; n <= policy.attempts; n += 1) {
    let outcome;
    try {
      const value = await attempt(n);
      outcome = value && typeof value === 'object' && 'ok' in value ? value : { ok: true, value };
    } catch (e) {
      lastError = e;
      outcome = { ok: false, threw: e, network: Boolean(e.network) || e.name === 'FetchError' || /network|ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed/i.test(String(e.message || '')) };
    }
    history.push({ attempt: n, status: outcome.status ?? null, ok: Boolean(outcome.ok), error: outcome.threw ? String(outcome.threw.message || outcome.threw).slice(0, 200) : null });
    if (onAttempt) onAttempt(history[history.length - 1]);

    if (outcome.ok) return { ok: true, value: outcome.value ?? outcome, attempts: n, history, retried: n - 1 };

    const status = outcome.status;
    const worthRetrying = outcome.network
      ? policy.retryOnNetworkError
      : status !== undefined && status !== null && policy.retryOnStatus.includes(status);

    if (!worthRetrying) {
      return { ok: false, attempts: n, history, retried: n - 1, why: outcome.threw ? 'the call failed in a way that will fail again' : `the provider answered ${status}, which will answer the same next time`, error: outcome.threw || null, status: status ?? null };
    }
    if (!repeatable) {
      return { ok: false, attempts: n, history, retried: n - 1, why: `a ${String(method).toUpperCase()} without an idempotency key is never sent twice: it could create the same thing again`, error: outcome.threw || null, status: status ?? null };
    }
    if (n === policy.attempts) {
      return { ok: false, attempts: n, history, retried: n - 1, why: `gave up after ${policy.attempts} attempts`, error: outcome.threw || null, status: status ?? null };
    }
    if (budget && !budget.take()) {
      return { ok: false, attempts: n, history, retried: n - 1, why: `the retry budget is spent (${budget.reason}), so this was not tried again`, error: outcome.threw || null, status: status ?? null, budget_spent: true };
    }

    const fromProvider = policy.respectRetryAfter ? retryAfterMs(outcome.retryAfter, now()) : null;
    const ms = fromProvider === null
      ? waitFor(n, policy, random)
      : Math.min(fromProvider, policy.maxRetryAfterMs);
    history[history.length - 1].waited_ms = ms;
    history[history.length - 1].wait_came_from = fromProvider === null ? 'our backoff' : 'the provider\'s Retry-After';
    await sleep(ms);
  }
  return { ok: false, attempts: policy.attempts, history, retried: policy.attempts - 1, why: 'ran out of attempts', error: lastError, status: null };
}

/** A line for a log or a support ticket: what was tried and what it cost. */
export function describeAttempts(result) {
  const waits = result.history.filter((h) => h.waited_ms !== undefined);
  const total = waits.reduce((a, h) => a + h.waited_ms, 0);
  if (result.ok) {
    return result.retried === 0
      ? 'succeeded first time'
      : `succeeded on attempt ${result.attempts} after waiting ${total} ms in total`;
  }
  return `failed after ${result.attempts} attempt${result.attempts === 1 ? '' : 's'} and ${total} ms of waiting: ${result.why}`;
}
