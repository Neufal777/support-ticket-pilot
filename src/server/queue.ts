import { adfToText, assignJiraIssue, jiraFetch, jiraMyself, moveIssue, setJiraFields } from "./clients/jira";
import { runtime } from "./runtime";
import { getSettings } from "./settings";
import { F_BANK, F_CLIENT, F_TECH_OWNER } from "./jira-fields";
import { issueScopeJql, project } from "./project";

/**
 * "Up next": the top support tickets of the Jira board's ready and backlog columns (statuses from the project profile), and picking one up —
 * assign it to me, make me the tech owner, move it to in progress and start the pipeline on it.
 */


export type QueueItem = {
  key: string;
  summary: string;
  status: string;
  type?: string;
  priority?: string;
  created: string;
  updated: string;
  assignee?: string;
  assigneeId?: string;
  techOwner?: string;
  techOwnerId?: string;
  bank?: string;
  client?: string;
  /** The description already carries a triage (the triage desk's report, or one written by hand). */
  triaged: boolean;
};

export function queueColumns(): { id: "ready" | "backlog"; label: string; status: string }[] {
  const { ready, backlog } = project().jira.statuses;
  return [
    ...(ready ? [{ id: "ready" as const, label: ready, status: ready }] : []),
    { id: "backlog" as const, label: backlog, status: backlog },
  ];
}

const TRIAGE_RE = /(^|\n)\s*#{1,4}\s*triage\b|tech support by claude code|root cause|causa ra[ií]z/i;

type Column = { id: string; label: string; items: QueueItem[] };
let cache: { at: number; columns: Column[] } | undefined;
let me: { accountId: string; displayName: string } | undefined;

/** Who the Jira token is (to tell "yours" from "someone else's"). */
export async function queueMe() {
  me ??= await jiraMyself(getSettings()).catch(() => undefined);
  return me;
}

export async function readQueue(opts: { limit?: number; force?: boolean } = {}): Promise<Column[]> {
  const limit = opts.limit ?? 10;
  if (!opts.force && cache && Date.now() - cache.at < 60_000) return cache.columns;
  const s = getSettings();
  const fields = ["summary", "status", "issuetype", "priority", "created", "updated", "assignee", "description", F_TECH_OWNER, F_BANK, F_CLIENT].filter(Boolean).join(",");
  const columns = await Promise.all(
    queueColumns().map(async (c) => {
      // Support tickets only (the profile's project and issue type), in board order (Rank): the first ones are the ones to pick.
      const scope = issueScopeJql();
      const jql = `${scope ? `${scope} AND ` : ""}status = "${c.status}" ORDER BY Rank ASC`;
      const res = (await jiraFetch(s, `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=${limit}&fields=${fields}`)) as {
        issues?: { key: string; fields: Record<string, unknown> }[];
      };
      const items = (res.issues ?? []).map((i): QueueItem => {
        const f = i.fields as Record<string, { displayName?: string; accountId?: string; name?: string; value?: string } | undefined>;
        const bank = Array.isArray(i.fields[F_BANK]) ? (i.fields[F_BANK] as { value?: string }[]).map((o) => o.value).join(", ") : undefined;
        const description = adfToText(i.fields.description as Parameters<typeof adfToText>[0]);
        return {
          key: i.key,
          summary: String(i.fields.summary ?? ""),
          status: f.status?.name ?? c.status,
          type: f.issuetype?.name,
          priority: f.priority?.name,
          created: String(i.fields.created ?? ""),
          updated: String(i.fields.updated ?? ""),
          assignee: f.assignee?.displayName,
          assigneeId: f.assignee?.accountId,
          techOwner: f[F_TECH_OWNER]?.displayName,
          techOwnerId: f[F_TECH_OWNER]?.accountId,
          bank: bank || undefined,
          client: f[F_CLIENT]?.value,
          triaged: TRIAGE_RE.test(description),
        };
      });
      return { id: c.id, label: c.label, items };
    }),
  );
  cache = { at: Date.now(), columns };
  return columns;
}

/**
 * Claim a ticket in Jira: assignee and tech owner = me, status In Progress. Idempotent — only what is not set yet
 * changes, and a Done ticket is never moved. Failures are reported, not fatal: the work still starts.
 */
export async function claimTicket(key: string): Promise<{ steps: string[]; warnings: string[] }> {
  const s = getSettings();
  const steps: string[] = [];
  const warnings: string[] = [];
  const me = await jiraMyself(s);
  const cur = (await jiraFetch(s, `/rest/api/3/issue/${key}?fields=assignee,status,${F_TECH_OWNER}`).catch(() => undefined)) as
    | { fields?: { assignee?: { accountId?: string } | null; status?: { name?: string; statusCategory?: { key?: string } } } & Record<string, unknown> }
    | undefined;
  const f = cur?.fields;

  if (f?.assignee?.accountId !== me.accountId)
    await assignJiraIssue(s, key, me.accountId).then(
      () => steps.push(`Assigned to ${me.displayName}`),
      (e) => warnings.push(`Assignee: ${(e as Error).message}`),
    );
  if (F_TECH_OWNER && (f?.[F_TECH_OWNER] as { accountId?: string } | null | undefined)?.accountId !== me.accountId)
    await setJiraFields(s, key, { [F_TECH_OWNER]: { accountId: me.accountId } }).then(
      () => steps.push(`Tech owner: ${me.displayName}`),
      (e) => warnings.push(`Tech owner: ${(e as Error).message}`),
    );
  const status = f?.status?.name ?? "";
  const { inProgress, ready } = project().jira.statuses;
  if (f?.status?.statusCategory?.key === "done") warnings.push(`Status: ${status} — a closed ticket is not moved`);
  else if (status.toLowerCase() !== inProgress.toLowerCase()) {
    try {
      steps.push(`Moved to ${await moveIssue(s, key, inProgress)}`);
    } catch (first) {
      // From Backlog the board may only allow the ready column first.
      try {
        if (!ready) throw first;
        await moveIssue(s, key, ready);
        steps.push(`Moved to ${await moveIssue(s, key, inProgress)} (via ${ready})`);
      } catch {
        warnings.push(`Status: ${(first as Error).message}`);
      }
    }
  }
  cache = undefined;
  return { steps, warnings };
}

/** Pick a ticket up from Up next: claim it in Jira, then the pipeline (which reuses the triage in the description). */
export async function startTicket(key: string): Promise<{ steps: string[]; warnings: string[] }> {
  const { pipeline, store } = runtime();
  const { steps, warnings } = await claimTicket(key);

  const existing = store.getTicket(key);
  if (existing && ["pending", "done"].includes(existing.status)) {
    await pipeline.reopen(key, "Picked up again from the Jira board (Up next).");
    steps.push("Reopened on the dashboard: the whole flow runs again");
  } else {
    pipeline.start(key, { claimed: true });
    steps.push(existing ? "Already on the dashboard: resumed" : "Added to the dashboard: the pipeline starts with the Jira intake");
  }
  store.log(key, "intake", "info", `▶ Picked up from Up next — ${[...steps, ...warnings.map((w) => `⚠ ${w}`)].join(" · ")}`);
  return { steps, warnings };
}
