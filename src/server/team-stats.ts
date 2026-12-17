import fs from "node:fs";
import path from "node:path";
import { CANCELLED_STATUS, WAITING_STATUS, type StatRecord } from "@/lib/team-stats";
import type { Settings } from "@/lib/types";
import { jiraConfigured, jiraFetch } from "./clients/jira";
import { DATA_DIR, ensureDir, readJson } from "./fsutil";
import { getSettings } from "./settings";
import { F_BANK, F_CLIENT, F_INCIDENT, F_TECH_OWNER, F_TECH_SUPPORT } from "./jira-fields";

const FILE = path.join(DATA_DIR, "jira-stats.json");
const VERSION = 1;
const FIELDS = ["summary", "issuetype", "status", "priority", "created", "updated", "resolutiondate", "assignee", "reporter", F_TECH_OWNER, F_TECH_SUPPORT, F_INCIDENT, F_BANK, F_CLIENT].filter(Boolean).join(",");

export interface SyncState {
  running: boolean;
  kind?: "full" | "incremental";
  startedAt?: string;
  fetched: number;
  /** Approximate number of tickets the sync has to read. */
  total?: number;
  error?: string;
  syncedAt?: string;
  fullAt?: string;
  records: number;
}

type Category = StatRecord["cat"];
type History = { created: string; items: { field: string; fieldId?: string; from?: string; fromString?: string; to?: string; toString?: string }[] };
type Issue = { key: string; fields: Record<string, unknown>; changelog?: { total?: number; histories?: History[] } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Jira GET with backoff on rate limits and transient errors. */
async function jget(s: Settings, pathname: string, tries = 5): Promise<Record<string, unknown>> {
  for (let i = 0; ; i++) {
    try {
      return await jiraFetch(s, pathname);
    } catch (e) {
      const msg = (e as Error).message;
      const transient = /Jira (429|5\d\d)|timeout|aborted|fetch failed|ECONNRESET/i.test(msg);
      if (!transient || i >= tries - 1) throw e;
      await sleep(2000 * 2 ** i);
    }
  }
}

const person = (v: unknown): string | undefined => {
  if (!v) return undefined;
  if (Array.isArray(v)) return person(v[0]);
  if (typeof v === "string") return v;
  const o = v as { displayName?: string; name?: string; value?: string };
  return o.displayName ?? o.name ?? o.value;
};
const options = (v: unknown): string[] => (Array.isArray(v) ? v.map((o) => person(o)).filter((x): x is string => Boolean(x)) : person(v) ? [person(v)!] : []);

/** Runs `fn` over `items` with at most `n` at a time. */
async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

export class TeamStatsStore {
  records = new Map<string, StatRecord>();
  state: SyncState = { running: false, fetched: 0, records: 0 };
  /** Status id → category, from /rest/api/3/status. */
  private categories = new Map<string, Category>();
  /** Last automatic full re-read to fill a field older records lack (at most once per sync interval). */
  private backfillAt?: number;

  constructor() {
    const saved = readJson<{ version?: number; syncedAt?: string; fullAt?: string; records?: StatRecord[] }>(FILE, {});
    if (saved.version === VERSION && saved.records) {
      for (const r of saved.records) this.records.set(r.key, r);
      this.state.syncedAt = saved.syncedAt;
      this.state.fullAt = saved.fullAt;
    }
    this.state.records = this.records.size;
  }

  all() {
    return [...this.records.values()];
  }

  private missingStart() {
    for (const r of this.records.values()) if (r.startedAt === undefined) return true;
    return false;
  }

  private save() {
    ensureDir(DATA_DIR);
    const tmp = `${FILE}.${process.pid}.tmp`;
    // Compact on purpose: one line per ticket keeps a 14k-ticket history in a few MB.
    const body = `{"version":${VERSION},"syncedAt":${JSON.stringify(this.state.syncedAt ?? null)},"fullAt":${JSON.stringify(this.state.fullAt ?? null)},"records":[\n${this.all()
      .map((r) => JSON.stringify(r))
      .join(",\n")}\n]}`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, FILE);
  }

  /** Kicks off whatever sync is due; returns immediately. */
  ensureFresh() {
    const s = getSettings();
    if (this.state.running || !jiraConfigured(s)) return;
    const every = s.teamStats.syncMinutes * 60_000;
    if (!this.state.fullAt) void this.sync("full");
    else if (this.missingStart() && (!this.backfillAt || Date.now() - this.backfillAt > every)) {
      // Records read before the work-start date existed: one full re-read fills it in.
      this.backfillAt = Date.now();
      void this.sync("full");
    } else if (!this.state.syncedAt || Date.now() - new Date(this.state.syncedAt).getTime() > s.teamStats.syncMinutes * 60_000) void this.sync("incremental");
  }

  async sync(kind: "full" | "incremental") {
    if (this.state.running) return;
    const s = getSettings();
    const startedAt = new Date();
    this.state = { ...this.state, running: true, kind, startedAt: startedAt.toISOString(), fetched: 0, total: undefined, error: undefined };
    try {
      await this.loadCategories(s);
      const base = `(${s.teamStats.jql})`;
      if (kind === "full") {
        // Year windows read in parallel: Jira's page token is sequential within one query.
        const firstPage = (await jget(s, `/rest/api/3/search/jql?${new URLSearchParams({ jql: `${base} ORDER BY created ASC`, maxResults: "1", fields: "created" })}`)) as { issues?: Issue[] };
        const firstYear = firstPage.issues?.[0] ? new Date(String(firstPage.issues[0].fields.created)).getFullYear() : startedAt.getFullYear();
        this.state.total = await this.approxCount(s, base);
        const windows: string[] = [];
        for (let y = firstYear; y <= startedAt.getFullYear(); y++) {
          for (const half of [0, 1]) windows.push(`${base} AND created >= "${y}-${half ? "07" : "01"}-01" AND created < "${half ? y + 1 : y}-${half ? "01" : "07"}-01"`);
        }
        const seen = new Set<string>();
        await pool(windows, 3, async (jql) => {
          for (const k of await this.read(s, `${jql} ORDER BY created ASC`)) seen.add(k);
        });
        // Tickets that left the query (moved project, deleted) drop out of the stats.
        for (const k of [...this.records.keys()]) if (!seen.has(k)) this.records.delete(k);
        this.state.fullAt = startedAt.toISOString();
      } else {
        const since = this.state.syncedAt ? new Date(this.state.syncedAt).getTime() : startedAt.getTime() - 86_400_000;
        const minutes = Math.ceil((startedAt.getTime() - since) / 60_000) + 10;
        const jql = `${base} AND updated >= -${minutes}m`;
        this.state.total = await this.approxCount(s, jql);
        await this.read(s, `${jql} ORDER BY updated ASC`);
      }
      this.state.syncedAt = startedAt.toISOString();
      this.save();
    } catch (e) {
      this.state.error = (e as Error).message;
      if (this.records.size) this.save();
    } finally {
      this.state.running = false;
      this.state.records = this.records.size;
    }
  }

  private async approxCount(s: Settings, jql: string) {
    try {
      const res = await jiraFetch(s, "/rest/api/3/search/approximate-count", { method: "POST", body: JSON.stringify({ jql }) });
      return Number((res as { count?: number }).count) || undefined;
    } catch {
      return undefined;
    }
  }

  private async loadCategories(s: Settings) {
    if (this.categories.size) return;
    const list = (await jiraFetch(s, "/rest/api/3/status")) as unknown as { id: string; statusCategory?: { key?: string } }[];
    for (const st of list) this.categories.set(st.id, (st.statusCategory?.key as Category) ?? "indeterminate");
  }

  /** Reads every page of a query into the store; returns the keys it saw. */
  private async read(s: Settings, jql: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const q = new URLSearchParams({ jql, maxResults: "100", fields: FIELDS, expand: "changelog" });
      if (token) q.set("nextPageToken", token);
      const page = (await jget(s, `/rest/api/3/search/jql?${q}`)) as { issues?: Issue[]; nextPageToken?: string; isLast?: boolean };
      const issues = page.issues ?? [];
      await pool(issues, 4, async (issue) => {
        let histories = issue.changelog?.histories ?? [];
        // Search only embeds the newest 40 histories; long-lived tickets need the full changelog.
        if ((issue.changelog?.total ?? 0) > histories.length) histories = await this.fullChangelog(s, issue.key);
        this.records.set(issue.key, this.toRecord(issue, histories));
        keys.push(issue.key);
      });
      this.state.fetched += issues.length;
      token = page.isLast ? undefined : page.nextPageToken;
    } while (token);
    return keys;
  }

  private async fullChangelog(s: Settings, key: string): Promise<History[]> {
    const out: History[] = [];
    for (let startAt = 0; ; ) {
      const page = (await jget(s, `/rest/api/3/issue/${encodeURIComponent(key)}/changelog?startAt=${startAt}&maxResults=100`)) as { values?: History[]; isLast?: boolean; total?: number };
      const values = page.values ?? [];
      out.push(...values);
      startAt += values.length;
      if (!values.length || page.isLast || startAt >= (page.total ?? 0)) return out;
    }
  }

  private toRecord(issue: Issue, histories: History[]): StatRecord {
    const f = issue.fields;
    const status = f.status as { id?: string; name?: string; statusCategory?: { key?: string } } | undefined;
    const statusName = status?.name ?? "?";
    const cat = (status?.statusCategory?.key as Category) ?? "indeterminate";
    const created = String(f.created);
    const closedId = (id?: string, name?: string) => (id ? this.categories.get(id) === "done" : false) && !WAITING_STATUS.test(name ?? "");
    // Work starts on the first move out of the queue into a work status (not triage), or straight to Done.
    const startsWork = (id?: string, name?: string) =>
      (id ? this.categories.get(id) === "indeterminate" : false) ? !/triaj|triage/i.test(name ?? "") : closedId(id, name) && !CANCELLED_STATUS.test(name ?? "");

    const moves = histories
      .flatMap((h) => h.items.filter((i) => i.fieldId === "status" || i.field === "status").map((i) => ({ at: h.created, ...i })))
      .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

    const inStatus: Record<string, number> = {};
    const reopens: string[] = [];
    const customerReturns: string[] = [];
    let since = created;
    let lastClosedAt: string | undefined;
    let startedAt: string | null = null;
    for (const m of moves) {
      if (!startedAt && startsWork(m.to, m.toString)) startedAt = m.at;
      const from = m.fromString ?? "?";
      inStatus[from] = (inStatus[from] ?? 0) + Math.max(0, new Date(m.at).getTime() - new Date(since).getTime());
      since = m.at;
      const wasClosed = closedId(m.from, m.fromString);
      const nowClosed = closedId(m.to, m.toString);
      if (wasClosed && !nowClosed) reopens.push(m.at);
      if (WAITING_STATUS.test(from) && !nowClosed && !WAITING_STATUS.test(m.toString ?? "")) customerReturns.push(m.at);
      if (nowClosed && !wasClosed) lastClosedAt = m.at;
    }
    const closed = cat === "done" && !WAITING_STATUS.test(statusName);
    const resolvedAt = closed ? (lastClosedAt ?? (f.resolutiondate ? String(f.resolutiondate) : String(f.updated))) : undefined;
    return {
      key: issue.key,
      summary: String(f.summary ?? ""),
      type: person(f.issuetype) ?? "?",
      status: statusName,
      cat,
      priority: person(f.priority),
      created,
      updated: String(f.updated ?? created),
      resolvedAt,
      outcome: closed ? (CANCELLED_STATUS.test(statusName) ? "cancelled" : "done") : undefined,
      owner: person(f[F_TECH_OWNER]),
      support: person(f[F_TECH_SUPPORT]),
      assignee: person(f.assignee),
      reporter: person(f.reporter),
      incidents: options(f[F_INCIDENT]),
      banks: options(f[F_BANK]),
      client: person(f[F_CLIENT]),
      reopens,
      customerReturns,
      firstMoveAt: moves[0]?.at,
      startedAt,
      inStatus,
      statusSince: since,
    };
  }
}

const g = globalThis as typeof globalThis & { __ticketPilotTeamStats?: TeamStatsStore };

/** One store per server process, independent of the ticket orchestrator (attaching it never restarts anything). */
export function teamStats(): TeamStatsStore {
  if (!g.__ticketPilotTeamStats) g.__ticketPilotTeamStats = new TeamStatsStore();
  // Dev hot reload: keep the loaded records and a sync in progress, use the edited methods from now on.
  const store = g.__ticketPilotTeamStats;
  if (Object.getPrototypeOf(store) !== TeamStatsStore.prototype) Object.setPrototypeOf(store, TeamStatsStore.prototype);
  return store;
}
