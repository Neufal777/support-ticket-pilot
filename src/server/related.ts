import fs from "node:fs";
import path from "node:path";
import type { RelatedPull, RelatedTicket, RelatedWork, Settings, Ticket } from "@/lib/types";
import * as gh from "./clients/github";
import { jiraConfigured, jiraFetch } from "./clients/jira";
import * as k8s from "./clients/k8s";
import { F_BANK } from "./jira-fields";
import { issueScopeJql, project } from "./project";
import * as P from "./prompts";

/**
 * Before the triage: other support tickets of the same bank / connector and PRs on the same driver, so a ticket
 * never gets a second fix for something already fixed (or being fixed) elsewhere.
 */

/** Words in "[country-bank:datafeed]" title tags that are not the bank (the profile's `naming.noiseWords`). */
const noise = () => new Set(project().naming.noiseWords.map((w) => w.toLowerCase()));

/** The bank words of a ticket: from the "[…]" prefix of the summary, the Bank field and the triage's driver. */
export function bankTerms(t: Ticket): string[] {
  const NOISE = noise();
  const suffix = project().naming.datafeedSuffix;
  const out = new Set<string>();
  const bracket = t.jira?.summary.match(/^\s*\[([^\]]+)\]/)?.[1] ?? "";
  for (const w of bracket.toLowerCase().split(/[-:\s/]+/)) if (w.length >= 4 && !NOISE.has(w)) out.add(w);
  for (const v of (t.jira?.bank ?? "").toLowerCase().split(/[,\s]+/)) {
    const w = v.split(/[-:]/).pop() ?? "";
    if (w.length >= 4 && !NOISE.has(w)) out.add(w);
  }
  const dir = P.componentOf(t.triage?.driverFile);
  if (dir) out.add(dir.toLowerCase());
  // "acmefiles" and "acme" are the same bank: keep the shorter stem too.
  if (suffix) for (const w of [...out]) if (w.endsWith(suffix) && w.length > suffix.length + 4) out.add(w.slice(0, -suffix.length));
  return [...out].slice(0, 4);
}

/** Driver folders whose name starts with one of the terms (<componentsRoot>/<group>/<name>/). */
export function driverDirs(s: Settings, t: Ticket, terms: string[]): string[] {
  const known = P.driverDir(t);
  if (known) return [known];
  const rel = project().scope.componentsRoot?.replace(/\/$/, "");
  if (!rel) return [];
  const suffix = project().naming.datafeedSuffix;
  const root = path.join(s.repoPath, rel);
  const out: string[] = [];
  try {
    for (const country of fs.readdirSync(root)) {
      const dir = path.join(root, country);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const bank of fs.readdirSync(dir)) {
        const b = bank.toLowerCase();
        if (terms.some((w) => b === w || (suffix && b === `${w}${suffix}`) || (w.length >= 6 && b.startsWith(w)))) out.push(`${rel}/${country}/${bank}/`);
      }
    }
  } catch {
    /* no checkout: title matches only */
  }
  return out.slice(0, 4);
}

type JiraIssue = { key: string; fields: { summary?: string; status?: { name?: string; statusCategory?: { key?: string } }; assignee?: { displayName?: string; accountId?: string } | null; [field: string]: unknown } };

async function relatedTickets(s: Settings, t: Ticket, terms: string[]): Promise<(RelatedTicket & { open: boolean; assigneeId?: string })[]> {
  if (!jiraConfigured(s) || !terms.length) return [];
  const text = terms.map((w) => `summary ~ "${w.replace(/"/g, "")}*"`).join(" OR ");
  const scope = issueScopeJql();
  const jql = `${scope ? `${scope} AND ` : ""}key != ${t.key} AND (${text}) AND (statusCategory != Done OR resolved >= -30d) ORDER BY updated DESC`;
  const res = (await jiraFetch(s, `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=15&fields=summary,status,assignee,${F_BANK}`)) as { issues?: JiraIssue[] };
  return (res.issues ?? []).map((i) => ({
    key: i.key,
    summary: i.fields.summary ?? "",
    status: i.fields.status?.name ?? "?",
    assignee: i.fields.assignee?.displayName,
    assigneeId: i.fields.assignee?.accountId,
    bank: (i.fields[F_BANK] as { value?: string }[] | undefined)?.map((o) => o.value).join(", ") || undefined,
    open: i.fields.status?.statusCategory?.key !== "done",
  }));
}

const g = globalThis as typeof globalThis & {
  __ticketPilotProd?: { workloads: Map<string, { at: number; list: Promise<k8s.ImageWorkload[]> }>; contains: Map<string, Promise<boolean>> };
};
const prodCache = (g.__ticketPilotProd ??= { workloads: new Map(), contains: new Map() });

/** One `kubectl get deploy` per image every 2 minutes, however many PRs ask. */
function workloads(s: Settings, image: string) {
  const hit = prodCache.workloads.get(image);
  if (hit && Date.now() - hit.at < 120_000) return hit.list;
  const list = k8s.workloadsForImage(s, image);
  prodCache.workloads.set(image, { at: Date.now(), list });
  list.catch(() => prodCache.workloads.delete(image));
  return list;
}

/** Ancestry never changes: one compare per (deployed sha, merge sha). */
function contains(s: Settings, head: string, base: string) {
  const k = `${head}:${base}`;
  let p = prodCache.contains.get(k);
  if (!p) {
    p = gh.commitContains(s, head, base);
    prodCache.contains.set(k, p);
    p.catch(() => prodCache.contains.delete(k));
  }
  return p;
}

/** Production (every deployment of the image) runs a build containing `sha`. undefined = cannot tell. */
export async function inProduction(s: Settings, sha: string, image = project().deploy.defaultImage): Promise<boolean | undefined> {
  try {
    const list = await workloads(s, image);
    if (!list.length) return undefined;
    const shas = [...new Set((list as k8s.ImageWorkload[]).map((w) => (w.ready ? w.sha : undefined)))];
    if (shas.some((x) => !x)) return false;
    const all = await Promise.all(shas.map((x) => contains(s, x as string, sha)));
    return all.every(Boolean);
  } catch {
    return undefined;
  }
}

async function relatedPulls(s: Settings, t: Ticket, terms: string[], dirs: string[]): Promise<RelatedPull[]> {
  if (!gh.githubConfigured(s) || !terms.length) return [];
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const own = new Set([t.pr?.number, ...(t.rounds ?? []).map((r) => r.pr?.number)].filter(Boolean));
  const found = new Map<number, gh.GhSearchPull>();
  for (const w of terms.slice(0, 2)) for (const p of await gh.searchPulls(s, w, { mergedSince: since })) if (!own.has(p.number)) found.set(p.number, p);
  const rows = await Promise.all(
    [...found.values()].slice(0, 8).map(async (p): Promise<RelatedPull | undefined> => {
      const files = await gh.pullFiles(s, p.number).catch(() => [] as string[]);
      const touches = dirs.length ? files.some((f) => dirs.some((d) => f.startsWith(d))) : undefined;
      if (dirs.length && !touches) return undefined;
      const merged = Boolean(p.pull_request?.merged_at);
      let mergeSha: string | undefined;
      let prod: boolean | undefined;
      if (merged) {
        mergeSha = (await gh.getPull(s, p.number).catch(() => undefined))?.merge_commit_sha ?? undefined;
        if (mergeSha) prod = await inProduction(s, mergeSha);
      }
      return {
        number: p.number,
        title: p.title,
        url: p.html_url,
        state: merged ? "merged" : p.state,
        merged,
        mergedAt: p.pull_request?.merged_at ?? undefined,
        mergeSha,
        inProduction: prod,
        touchesDriver: touches,
      };
    }),
  );
  const out = rows.filter((x): x is RelatedPull => Boolean(x));
  return out;
}

export async function findRelated(s: Settings, t: Ticket): Promise<RelatedWork & { candidates: (RelatedTicket & { open: boolean; assigneeId?: string })[] }> {
  const terms = bankTerms(t);
  const dirs = driverDirs(s, t, terms);
  const [tickets, pulls] = await Promise.all([relatedTickets(s, t, terms), relatedPulls(s, t, terms, dirs)]);
  return {
    checkedAt: new Date().toISOString(),
    connector: terms.join(", ") || undefined,
    driverDir: dirs.join(", ") || undefined,
    tickets: tickets.map((x) => ({ key: x.key, summary: x.summary, status: x.status, assignee: x.assignee, bank: x.bank })),
    pulls,
    candidates: tickets,
  };
}
