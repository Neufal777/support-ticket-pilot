import type { Ticket } from "./types";

/** Auth sources that bill per token; anything else ("none", "oauth", "/login managed key") is the subscription. */
const API_BILLED = new Set(["ANTHROPIC_API_KEY", "apiKeyHelper", "user", "project", "org", "temporary"]);
export const billsPerToken = (auth?: string) => Boolean(auth && API_BILLED.has(auth));

/** 1.2k · 49k · 9.3M */
export function fmtTokens(n?: number) {
  if (n === undefined) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${n < 10_000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)}M`;
}

export function fmtMinutes(ms?: number) {
  if (!ms) return "0m";
  const m = Math.round(ms / 60_000);
  return m < 60 ? `${Math.max(1, m)}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

export const totalTokens = (t: Ticket) => {
  const u = t.agent.usage;
  return u ? u.input + u.output + u.cacheRead + u.cacheWrite : undefined;
};

/**
 * What Claude really cost this ticket. With an API key that is money (API-price estimate);
 * on the subscription it is Claude's time and tokens — no made-up dollars.
 */
export function usageLabel(t: Ticket): { short: string; long: string } {
  const u = t.agent.usage;
  if (billsPerToken(t.agent.auth)) {
    return { short: `$${t.agent.costUsd.toFixed(2)}`, long: `$${t.agent.costUsd.toFixed(2)} Claude (API key, list-price estimate)` };
  }
  if (!u) return { short: "—", long: "No Claude usage yet" };
  return {
    short: `${fmtMinutes(u.activeMs)} Claude`,
    long: `${fmtMinutes(u.activeMs)} Claude · ${fmtTokens(u.output)} out · ${fmtTokens(u.input + u.cacheRead + u.cacheWrite)} in (${Math.round(
      (u.cacheRead / Math.max(1, u.input + u.cacheRead + u.cacheWrite)) * 100,
    )}% cached) · ${u.calls} calls · subscription`,
  };
}
