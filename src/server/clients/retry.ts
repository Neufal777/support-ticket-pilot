/**
 * Retries for read calls to Jira, the platform and GitHub. Most "Jira sync failed" / "fetch failed" errors in the logs were
 * one-off network blips or 429/5xx answers that a second try a moment later gets through: retry those, a few times
 * with a growing wait, and let everything else (4xx, bad JSON, auth) fail at once. Writes are never retried here —
 * a POST that timed out may have gone through.
 */

const NETWORK = /fetch failed|timed? ?out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|UND_ERR|other side closed|network/i;
const RETRY_STATUS = /\b(?:Jira|GitHub) (?:408|425|429|5\d\d)\b/;
const RETRY_CODES = /^(?:408|425|429|5\d\d)$/;

export function isTransientHttpError(e: unknown): boolean {
  const msg = (e as Error)?.message ?? String(e);
  const status = (e as { httpStatus?: number })?.httpStatus;
  return (status !== undefined && RETRY_CODES.test(String(status))) || RETRY_STATUS.test(msg) || NETWORK.test(msg) || (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `fn`, retrying transient failures (`tries` attempts in all, waits of ~1 s, 3 s, 9 s plus jitter). */
export async function withRetry<T>(fn: () => Promise<T>, tries = 3, baseMs = 1000): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries - 1 || !isTransientHttpError(e)) throw e;
      await sleep(baseMs * 3 ** i + Math.random() * 500);
    }
  }
}
