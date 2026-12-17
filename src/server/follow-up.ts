import path from "node:path";
import type { FollowUpState, ReauthConnection, ReauthItem } from "@/lib/follow-up";
import type { Settings, TaskSummary } from "@/lib/types";
import { isJiraDone } from "@/lib/types";
import { adfToText, extractConnectionIds, jiraConfigured, jiraFetch } from "./clients/jira";
import { connectionUrl, isOkResult, needsAuth, platformConfigured, platformProfile, searchTasks } from "./clients/platform";
import { profileRegex, project } from "./project";
import { DATA_DIR, readJson, writeJsonAtomic } from "./fsutil";
import { runtime } from "./runtime";
import { getSettings } from "./settings";
import { teamStats } from "./team-stats";
import { isPaused } from "./pause";
import { F_CLIENT, F_CONNECTION } from "./jira-fields";

const FILE = path.join(DATA_DIR, "follow-up.json");
/** A re-authenticated item stays on the list this long after it left its source, so the mark is seen. */
const KEEP_DONE_MS = 3 * 86_400_000;

type Adf = { type?: string; text?: string; content?: Adf[]; attrs?: Record<string, unknown> };
type Comment = { id: string; created: string; author?: { accountId?: string; displayName?: string; accountType?: string }; body?: Adf };
type Issue = { key: string; fields: Record<string, unknown> };

const needsSca = (x: TaskSummary) => needsAuth(x);
const loggedIn = (x: TaskSummary) => !needsSca(x) && x.status === platformProfile()?.finishedStatus && (!x.resultStatus || isOkResult(x.resultStatus));
/** A Jira comment that asks the end user to re-authenticate. */
const asksReauth = (text: string) => profileRegex(project().jira.reauthCommentPattern).test(text);
const isToken = (x: string) => profileRegex(project().connections.idPattern, "").test(x);

/** Connection tokens from the connection field plus any token written in the description or comments. */
function tokensOf(f: Record<string, unknown>, texts: string[]) {
  const raw = f[F_CONNECTION];
  const fieldText = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((o) => (typeof o === "string" ? o : (o as { value?: string }).value ?? "")).join(" ") : ((raw as { value?: string })?.value ?? "");
  const fromField = fieldText.split(/[\s,;/|]+/).filter((x) => isToken(x) && (!project().connections.mentionPattern || profileRegex(project().connections.mentionPattern, "").test(x)));
  return [...new Set([...fromField, ...extractConnectionIds(...texts)])];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function jget(s: Settings, pathname: string, tries = 4): Promise<Record<string, unknown>> {
  for (let i = 0; ; i++) {
    try {
      return await jiraFetch(s, pathname);
    } catch (e) {
      if (!/Jira (429|5\d\d)|timeout|aborted|fetch failed/i.test((e as Error).message) || i >= tries - 1) throw e;
      await sleep(1500 * 2 ** i);
    }
  }
}

async function searchAll(s: Settings, jql: string, fields: string): Promise<Issue[]> {
  const out: Issue[] = [];
  let token: string | undefined;
  do {
    const q = new URLSearchParams({ jql, maxResults: "100", fields });
    if (token) q.set("nextPageToken", token);
    const page = (await jget(s, `/rest/api/3/search/jql?${q}`)) as { issues?: Issue[]; nextPageToken?: string; isLast?: boolean };
    out.push(...(page.issues ?? []));
    token = page.isLast ? undefined : page.nextPageToken;
  } while (token);
  return out;
}

/** Every comment of an issue, oldest first (search may embed only part of them). */
async function commentsOf(s: Settings, issue: Issue): Promise<Comment[]> {
  const c = issue.fields.comment as { comments?: Comment[]; total?: number } | undefined;
  let list = c?.comments ?? [];
  if ((c?.total ?? 0) > list.length) {
    list = [];
    for (let startAt = 0; ; ) {
      const page = (await jget(s, `/rest/api/3/issue/${encodeURIComponent(issue.key)}/comment?startAt=${startAt}&maxResults=100&orderBy=created`)) as { comments?: Comment[]; total?: number };
      const got = page.comments ?? [];
      list.push(...got);
      startAt += got.length;
      if (!got.length || startAt >= (page.total ?? 0)) break;
    }
  }
  return [...list].sort((a, b) => new Date(a.created).getTime() - new Date(b.created).getTime());
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

export class FollowUpDesk {
  state: FollowUpState;

  constructor() {
    const saved = readJson<Partial<FollowUpState>>(FILE, {});
    this.state = { checking: false, reauths: saved.reauths ?? [], checkedAt: saved.checkedAt };
  }

  /** Starts a check when one is due; returns immediately. */
  ensureFresh() {
    if (isPaused()) return;
    const s = getSettings();
    if (this.state.checking || !jiraConfigured(s)) return;
    const age = this.state.checkedAt ? Date.now() - new Date(this.state.checkedAt).getTime() : Infinity;
    if (age > s.followUp.checkMinutes * 60_000) void this.check();
  }

  async check() {
    if (this.state.checking) return;
    this.state.checking = true;
    this.state.error = undefined;
    const s = getSettings();
    try {
      // Without a platform there is no way to see a connection log in again.
      this.state.reauths = platformConfigured(s) ? await this.readReauths(s) : [];
      this.state.checkedAt = new Date().toISOString();
      const { checking, ...rest } = this.state;
      void checking;
      writeJsonAtomic(FILE, rest);
    } catch (e) {
      this.state.error = (e as Error).message;
    } finally {
      this.state.checking = false;
    }
  }

  // ------------------------------------------------------------------ reauths

  private async readReauths(s: Settings): Promise<ReauthItem[]> {
    const { store, pipeline } = runtime();
    const items = new Map<string, Omit<ReauthItem, "connections" | "reauthenticated" | "reauthAt"> & { tokens: string[] }>();

    // 1. Tickets the pipeline itself is waiting on.
    for (const t of store.listTickets()) {
      if (t.blocker?.kind !== "reauth" || isJiraDone(t.jira?.status)) continue;
      const tokens = t.refresh?.tokens?.length ? t.refresh.tokens : [...new Set([...(t.triage?.connectionIds ?? []), ...(t.jira?.connectionIds ?? [])])].filter((x) => isToken(x));
      items.set(t.key, {
        key: t.key,
        summary: t.jira?.summary ?? t.key,
        status: t.jira?.status ?? "?",
        client: t.jira?.client,
        source: "pipeline",
        since: t.blocker.since,
        askedBy: t.customerNotice?.status === "posted" ? "Ticket Pilot" : undefined,
        tokens,
      });
    }

    // 2. Reauths asked for in Jira (or tickets sitting in the 2FA status).
    const issues = !s.followUp.reauthJql.trim() ? [] : await searchAll(s, s.followUp.reauthJql, ["summary", "status", "comment", "description", F_CONNECTION, F_CLIENT].filter(Boolean).join(","));
    await pool(issues, 4, async (issue) => {
      if (items.has(issue.key)) return;
      const f = issue.fields;
      const comments = await commentsOf(s, issue);
      const ask = [...comments].reverse().find((c) => asksReauth(adfToText(c.body)));
      const status = (f.status as { name?: string })?.name ?? "?";
      const since = ask?.created ?? teamStats().records.get(issue.key)?.statusSince ?? String(f.updated ?? new Date().toISOString());
      items.set(issue.key, {
        key: issue.key,
        summary: String(f.summary ?? ""),
        status,
        client: (f[F_CLIENT] as { value?: string } | undefined)?.value,
        source: "jira",
        since,
        askedBy: ask?.author?.displayName,
        tokens: tokensOf(f, [adfToText(f.description as Adf), ...comments.map((c) => adfToText(c.body))]),
      });
    });

    // 3. The newest platform tasks of every connection: did a run log in after the request?
    const out: ReauthItem[] = [];
    await pool([...items.values()], 4, async ({ tokens, ...item }) => {
      const connections: ReauthConnection[] = [];
      for (const token of tokens) connections.push(await this.connectionState(s, token, item.since));
      const reauthenticated = connections.length > 0 && connections.every((c) => c.state === "reauthenticated");
      const reauthAt = reauthenticated ? connections.map((c) => c.reauthAt!).sort().pop() : undefined;
      out.push({ ...item, connections, reauthenticated, reauthAt });
    });

    // The pipeline sleeps between checks: wake it the moment its customer re-authenticated.
    const before = new Map(this.state.reauths.map((r) => [r.key, r]));
    for (const r of out) {
      if (!r.reauthenticated || before.get(r.key)?.reauthenticated) continue;
      if (r.source === "pipeline") {
        store.log(r.key, "verify", "info", `Follow-up: ${r.connections.map((c) => c.token).join(", ")} logged in again after the reauth request — checking production now`);
        pipeline.sync(r.key);
      }
    }
    // Keep freshly re-authenticated tickets visible for a while after they leave their source.
    const now = Date.now();
    const fresh = new Set(out.map((r) => r.key));
    for (const r of this.state.reauths) {
      if (!fresh.has(r.key) && r.reauthenticated && r.reauthAt && now - new Date(r.reauthAt).getTime() < KEEP_DONE_MS) out.push(r);
    }
    return out.sort((a, b) => Number(b.reauthenticated) - Number(a.reauthenticated) || new Date(a.since).getTime() - new Date(b.since).getTime());
  }

  private async connectionState(s: Settings, token: string, since: string): Promise<ReauthConnection> {
    try {
      const { tasks } = await searchTasks(s, token, 15);
      const after = tasks.filter((x) => x.startAt && new Date(x.startAt).getTime() > new Date(since).getTime());
      const good = after.filter(loggedIn);
      const last = tasks[0];
      return {
        token,
        url: connectionUrl(s, token),
        bank: last?.driver,
        state: good.length ? "reauthenticated" : after.some(needsSca) ? "still-sca" : "waiting",
        reauthAt: good.length ? good[good.length - 1].startAt : undefined,
        lastTask: last ? { id: last.id, startAt: last.startAt, status: last.status, resultStatus: last.resultStatus, harUrl: last.harUrl, ok: !last.resultStatus || isOkResult(last.resultStatus) } : undefined,
      };
    } catch (e) {
      return { token, url: connectionUrl(s, token), state: "unknown", error: (e as Error).message };
    }
  }
}

const g = globalThis as typeof globalThis & { __ticketPilotFollowUp?: FollowUpDesk; __ticketPilotFollowUpTimer?: NodeJS.Timeout };

/** One desk per server process; a timer keeps the list fresh even with the page closed. */
export function followUp(): FollowUpDesk {
  // A code reload brings a new class: swap the idle desk for one running the new code (its state is on disk).
  const cur = g.__ticketPilotFollowUp as { state?: { checking?: boolean } } | undefined;
  if (!(cur instanceof FollowUpDesk) && !cur?.state?.checking) g.__ticketPilotFollowUp = new FollowUpDesk();
  if (!g.__ticketPilotFollowUpTimer) {
    g.__ticketPilotFollowUpTimer = setInterval(() => g.__ticketPilotFollowUp?.ensureFresh(), 60_000);
    g.__ticketPilotFollowUpTimer.unref?.();
  }
  return g.__ticketPilotFollowUp!;
}
