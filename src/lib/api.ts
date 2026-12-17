import type { ConnectionContext, Interaction, InteractionResolution, LogEntry, Settings, StageId, Ticket, TriageItem } from "./types";

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  list: () => fetch("/api/tickets", { cache: "no-store" }).then((r) => json<{ tickets: Ticket[]; interactions: Interaction[] }>(r)),
  start: (keys: string) =>
    fetch("/api/tickets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keys }) }).then((r) =>
      json<{ tickets: Ticket[] }>(r),
    ),
  startGroup: (text: string) =>
    fetch("/api/tickets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ group: text }) }).then((r) =>
      json<{ tickets: Ticket[]; ignored: string[] }>(r),
    ),
  get: (key: string) =>
    fetch(`/api/tickets/${key}`, { cache: "no-store" }).then((r) => json<{ ticket: Ticket; interactions: Interaction[] }>(r)),
  context: (key: string) =>
    fetch(`/api/tickets/${key}/context`, { cache: "no-store" }).then((r) => json<{ context: ConnectionContext[]; contextAt?: string }>(r)),
  log: (key: string) => fetch(`/api/tickets/${key}/log`, { cache: "no-store" }).then((r) => json<{ log: LogEntry[] }>(r)),
  remove: (key: string) => fetch(`/api/tickets/${key}`, { method: "DELETE" }).then((r) => json<{ ok: true }>(r)),
  action: (
    key: string,
    body:
      | { action: "cancel" | "resume" | "merge" | "force-refresh" | "interrupt" | "sync" | "sync-jira" | "jira-read" | "triage-reply" | "discard-notice" | "hold" }
      | { action: "rerun" | "skip"; stage: StageId }
      | { action: "message"; text: string }
      | { action: "flags"; proactive?: boolean | null; loginError?: boolean | null }
      | { action: "reopen"; note?: string }
      | { action: "ship"; title?: string; body?: string; note?: string }
      | { action: "notify-customer"; text: string; mentions: string[]; transitionTo?: string; kind?: "verified" | "blocked" | "reauth" | "reply" | "monitoring" },
  ) =>
    fetch(`/api/tickets/${key}/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(
      (r) => json<Record<string, unknown>>(r),
    ),
  resolve: (id: string, resolution: InteractionResolution) =>
    fetch(`/api/interactions/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(resolution) }).then(
      (r) => json<{ interaction: Interaction }>(r),
    ),
  /** Deletes the cards for good: they are never shown again. */
  ignoreCards: (ids: string[]) =>
    fetch("/api/interactions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "ignore", ids }) }).then(
      (r) => json<{ deleted: number }>(r),
    ),
  settings: () => fetch("/api/settings", { cache: "no-store" }).then((r) => json<Settings & { secretsSet: Record<string, boolean> }>(r)),
  saveSettings: (s: Settings) =>
    fetch("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(s) }).then((r) =>
      json<Settings & { secretsSet: Record<string, boolean> }>(r),
    ),
  autoAllow: () => fetch("/api/auto-allow", { cache: "no-store" }).then((r) => json<{ enabled: boolean }>(r)),
  setAutoAllow: (enabled: boolean) =>
    fetch("/api/auto-allow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled }) }).then((r) =>
      json<{ enabled: boolean; approved: number }>(r),
    ),
  triage: () =>
    fetch("/api/triage", { cache: "no-store" }).then((r) => json<{ items: TriageItem[]; lastPolledAt?: string; jiraReady: boolean; everyMinutes: number }>(r)),
  triagePoll: () =>
    fetch("/api/triage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "poll" }) }).then((r) =>
      json<{ items: TriageItem[]; lastPolledAt?: string }>(r),
    ),
  triageStart: (keys: string[]) =>
    fetch("/api/triage", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start", keys }) }).then((r) =>
      json<{ started: string[] }>(r),
    ),
  triageAction: (key: string, body: { action: "retry" } | { action: "set-fields"; values: Record<string, string> }) =>
    fetch(`/api/triage/${key}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) =>
      json<{ ok: true }>(r),
    ),
  testService: (service: string) =>
    fetch("/api/settings/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ service }) }).then((r) =>
      json<{ ok: boolean; message: string }>(r),
    ),
};
