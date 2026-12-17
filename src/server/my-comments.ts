import path from "node:path";
import type { Settings } from "@/lib/types";
import { adfToText, jiraConfigured, jiraFetch } from "./clients/jira";
import { DATA_DIR, readJson, writeJsonAtomic } from "./fsutil";
import { getSettings } from "./settings";

const FILE = path.join(DATA_DIR, "my-comments.json");
/** How far back the first read goes. */
const FIRST_DAYS = 365;
/** Re-read what changed at most this often. */
const REFRESH_MS = 5 * 60_000;

export interface MyComment {
  id: string;
  issue: string;
  summary: string;
  project: string;
  status: string;
  created: string;
  updated: string;
  text: string;
  url: string;
}

export interface MyCommentsState {
  running: boolean;
  syncedAt?: string;
  /** Oldest date the store covers. */
  since?: string;
  error?: string;
  /** Issues read in the current / last sync. */
  issues: number;
}

type Issue = { key: string; fields: { summary?: string; status?: { name?: string }; project?: { key?: string } } };
type Comment = { id: string; created: string; updated: string; author?: { accountId?: string }; body?: unknown };

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/** Every comment you posted on Jira, read from Jira itself (whatever posted it: the dashboard, Claude or you by hand). */
export class MyCommentsStore {
  comments = new Map<string, MyComment>();
  state: MyCommentsState = { running: false, issues: 0 };
  private me?: string;

  constructor() {
    const saved = readJson<{ syncedAt?: string; since?: string; comments?: MyComment[] }>(FILE, {});
    for (const c of saved.comments ?? []) this.comments.set(c.id, c);
    this.state.syncedAt = saved.syncedAt;
    this.state.since = saved.since;
  }

  list() {
    return [...this.comments.values()].sort((a, b) => b.created.localeCompare(a.created));
  }

  ensureFresh() {
    const s = getSettings();
    if (this.state.running || !jiraConfigured(s)) return;
    if (!this.state.syncedAt || Date.now() - new Date(this.state.syncedAt).getTime() > REFRESH_MS) void this.sync();
  }

  async sync() {
    if (this.state.running) return;
    const s = getSettings();
    const startedAt = new Date();
    this.state = { ...this.state, running: true, error: undefined, issues: 0 };
    try {
      this.me ??= ((await jiraFetch(s, "/rest/api/3/myself")) as { accountId: string }).accountId;
      // Issues you touched (a comment counts) since the last read, with a margin; the whole year the first time.
      const sinceMs = this.state.syncedAt ? new Date(this.state.syncedAt).getTime() - 30 * 60_000 : startedAt.getTime() - FIRST_DAYS * 86_400_000;
      const minutes = Math.ceil((startedAt.getTime() - sinceMs) / 60_000);
      const issues = await this.issuesTouched(s, `issue in updatedBy("${this.me}", "-${minutes}m") ORDER BY updated DESC`);
      this.state.issues = issues.length;
      await pool(issues, 4, async (issue) => {
        for (const c of await this.commentsOf(s, issue.key)) {
          if (c.author?.accountId !== this.me) continue;
          this.comments.set(c.id, {
            id: c.id,
            issue: issue.key,
            summary: issue.fields.summary ?? "",
            project: issue.fields.project?.key ?? issue.key.split("-")[0],
            status: issue.fields.status?.name ?? "?",
            created: c.created,
            updated: c.updated,
            text: adfToText(c.body as Parameters<typeof adfToText>[0]).trim(),
            url: `${s.jira.baseUrl.replace(/\/$/, "")}/browse/${issue.key}?focusedCommentId=${c.id}`,
          });
        }
        // Keep the issue's title / status current on comments read earlier.
        for (const c of this.comments.values()) {
          if (c.issue === issue.key) {
            c.summary = issue.fields.summary ?? c.summary;
            c.status = issue.fields.status?.name ?? c.status;
          }
        }
      });
      this.state.since ??= new Date(sinceMs).toISOString();
      this.state.syncedAt = startedAt.toISOString();
      writeJsonAtomic(FILE, { syncedAt: this.state.syncedAt, since: this.state.since, comments: this.list() });
    } catch (e) {
      this.state.error = (e as Error).message;
    } finally {
      this.state.running = false;
    }
  }

  private async issuesTouched(s: Settings, jql: string): Promise<Issue[]> {
    const out: Issue[] = [];
    let token: string | undefined;
    do {
      const q = new URLSearchParams({ jql, maxResults: "100", fields: "summary,status,project" });
      if (token) q.set("nextPageToken", token);
      const page = (await jiraFetch(s, `/rest/api/3/search/jql?${q}`)) as { issues?: Issue[]; nextPageToken?: string; isLast?: boolean };
      out.push(...(page.issues ?? []));
      token = page.isLast ? undefined : page.nextPageToken;
    } while (token);
    return out;
  }

  private async commentsOf(s: Settings, key: string): Promise<Comment[]> {
    const out: Comment[] = [];
    for (let startAt = 0; ; ) {
      const page = (await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100&orderBy=created`)) as { comments?: Comment[]; total?: number };
      const got = page.comments ?? [];
      out.push(...got);
      startAt += got.length;
      if (!got.length || startAt >= (page.total ?? 0)) return out;
    }
  }
}

const g = globalThis as typeof globalThis & { __ticketPilotMyComments?: MyCommentsStore };

/** One store per server process; survives dev hot reloads (methods follow the edited code). */
export function myComments(): MyCommentsStore {
  g.__ticketPilotMyComments ??= new MyCommentsStore();
  const store = g.__ticketPilotMyComments;
  if (Object.getPrototypeOf(store) !== MyCommentsStore.prototype) Object.setPrototypeOf(store, MyCommentsStore.prototype);
  return store;
}
