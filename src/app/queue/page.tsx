"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { ArrowUpRight, Loader2, Play, RefreshCw } from "lucide-react";
import { Page, Section, ToolbarLabel } from "@/components/page-shell";
import { Empty } from "@/components/stat-kit";
import { Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import type { TicketStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { jiraBrowseUrl, useProject } from "@/lib/use-project";

type Item = {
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
  triaged: boolean;
};
type Column = { id: string; label: string; items: Item[] };
type Me = { accountId: string; displayName: string };
type Response = { configured: boolean; columns: Column[]; onDashboard: Record<string, TicketStatus>; me?: Me; error?: string };

type Owner = "free" | "mine" | "taken";
const ownerOf = (it: Item, me?: Me): Owner => (!it.assigneeId && !it.assignee ? "free" : me && it.assigneeId === me.accountId ? "mine" : "taken");
const FILTERS: { id: "all" | Owner; label: string }[] = [
  { id: "all", label: "All" },
  { id: "free", label: "Free" },
  { id: "mine", label: "Yours" },
  { id: "taken", label: "Someone else's" },
];

/** Who has the ticket, readable at a glance: free, yours, or someone else's. */
function OwnerBadge({ item, me }: { item: Item; me?: Me }) {
  const owner = ownerOf(item, me);
  const tech = item.techOwner && (me && item.techOwnerId === me.accountId ? "you" : item.techOwner);
  return (
    <div className="space-y-1">
      <span
        className={cn(
          "inline-flex items-center gap-1.5 border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.06em]",
          owner === "free" && "border-hr-success/60 bg-hr-success/[0.08] text-hr-ink-strong",
          owner === "mine" && "border-hr-rust/70 bg-hr-rust/10 text-hr-ink-strong",
          owner === "taken" && "border-hr-line-strong bg-hr-highlight text-hr-ink-2",
        )}
        title={owner === "taken" ? `Assigned to ${item.assignee} — Empezar reassigns it to you` : undefined}
      >
        <Sq className={owner === "free" ? "bg-hr-success" : owner === "mine" ? "bg-hr-rust" : "bg-hr-stone"} />
        {owner === "free" ? "Free" : owner === "mine" ? "Yours" : item.assignee}
      </span>
      {tech && <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Tech owner · {tech}</p>}
    </div>
  );
}

const SUB: Record<string, string> = {
  ready: "Support tickets · the first 10 of the column, in board order",
  backlog: "Support tickets when the ready column is empty · the first 10, in board order",
};

function Row({ item, me, status, busy, onStart }: { item: Item; me?: Me; status?: TicketStatus; busy: boolean; onStart: () => void }) {
  const project = useProject();
  const working = status && !["pending", "done"].includes(status);
  const owner = ownerOf(item, me);
  return (
    <li className={cn("grid gap-x-8 gap-y-3 border-t border-hr-line py-5 md:grid-cols-[190px_minmax(0,1fr)_auto] md:items-center", owner === "taken" && "opacity-75")}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2 md:flex-col">
        <a href={jiraBrowseUrl(project.jiraBaseUrl, item.key)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
          {item.key} <ArrowUpRight className="size-3" />
        </a>
        <OwnerBadge item={item} me={me} />
      </div>
      <div className="min-w-0">
        <p className="text-[15px] leading-[1.4] text-hr-ink-strong [overflow-wrap:anywhere]">{item.summary}</p>
        <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          {item.priority && <span>{item.priority}</span>}
          {item.type && <span>{item.type}</span>}
          {item.client && <span>{item.client}</span>}
          {item.bank && <span>{item.bank}</span>}
          <span>created {formatDistanceToNowStrict(new Date(item.created), { addSuffix: true })}</span>
          <span className={cn("inline-flex items-center gap-1", item.triaged ? "text-hr-ink-strong" : "text-hr-ink-4")}>
            <Sq className={item.triaged ? "bg-hr-success" : "bg-hr-stone/60"} />
            {item.triaged ? "Has a triage — it is reused" : "No triage — Claude triages from scratch"}
          </span>
        </p>
      </div>
      <div className="flex items-center gap-2 md:justify-end">
        {status && (
          <Link href={`/tickets/${item.key}`} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
            On the dashboard ({status})
          </Link>
        )}
        {!working && (
          <Button
            size="sm"
            variant={owner === "taken" ? "outline" : "default"}
            className="h-9 px-4"
            disabled={busy}
            onClick={onStart}
            title={
              owner === "taken"
                ? `Assigned to ${item.assignee}: Empezar reassigns it to you, makes you the tech owner and starts working on it`
                : "Assign it to me, make me the tech owner, move it to In Progress and start working on it"
            }
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} {owner === "taken" ? "Empezar · me lo asigno" : "Empezar"}
          </Button>
        )}
      </div>
    </li>
  );
}

export default function QueuePage() {
  const router = useRouter();
  const [data, setData] = useState<Response | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | Owner>("all");

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      setData((await (await fetch(`/api/queue${refresh ? "?refresh" : ""}`, { cache: "no-store" })).json()) as Response);
    } catch {
      /* keep the last good data */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 120_000);
    return () => clearInterval(id);
  }, [load]);

  const start = async (key: string) => {
    const it = data?.columns.flatMap((c) => c.items).find((x) => x.key === key);
    if (it && ownerOf(it, data?.me) === "taken" && !window.confirm(`${key} is assigned to ${it.assignee}. Reassign it to you and start?`)) return;
    setStarting(key);
    try {
      const r = await fetch("/api/queue", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
      const d = (await r.json()) as { ok?: boolean; error?: string; steps?: string[]; warnings?: string[] };
      if (!r.ok || !d.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      toast.success(`${key} started`, { description: (d.steps ?? []).join(" · ") });
      for (const w of d.warnings ?? []) toast.warning(w);
      router.push(`/tickets/${key}`);
    } catch (e) {
      toast.error((e as Error).message);
      setStarting(null);
    }
  };

  const ready = data?.configured && !data.error ? data : null;

  return (
    <Page
      eyebrow="Jira board · PD · support tickets"
      title="Up next"
      description={
        <>
          Pick the next ticket. <em>Empezar</em> assigns it to you, makes you the tech owner, moves it to In Progress and starts the pipeline — reusing the triage in the
          description when there is one.
        </>
      }
      actions={
        <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={loading} onClick={() => void load(true)}>
          {loading ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Refresh
        </Button>
      }
      toolbar={
        ready && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by owner">
            <ToolbarLabel>Owner</ToolbarLabel>
            {FILTERS.map((f) => {
              const count = ready.columns.flatMap((c) => c.items).filter((it) => f.id === "all" || ownerOf(it, ready.me) === f.id).length;
              return (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={filter === f.id}
                  onClick={() => setFilter(f.id)}
                  className={cn(
                    "border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
                    filter === f.id ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-3 hover:text-hr-ink-strong",
                  )}
                >
                  {f.label} <span className="tabular-nums text-hr-ink-3">{count}</span>
                </button>
              );
            })}
          </div>
        )
      }
    >
      {!data ? (
        <div className="space-y-6" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <SkeletonLines key={i} lines={2} className="max-w-3xl" />
          ))}
          <Skeleton className="h-10 w-40" />
        </div>
      ) : !data.configured ? (
        <Empty>Add the Jira email and API token in Settings to read the board.</Empty>
      ) : data.error ? (
        <Empty>Could not read Jira: {data.error}</Empty>
      ) : (
        data.columns.map((c, n) => {
          const items = c.items.filter((it) => filter === "all" || ownerOf(it, data.me) === filter);
          return (
            <Section
              key={c.id}
              id={c.id}
              n={n + 1}
              title={
                <>
                  {c.label}{" "}
                  <span className="font-mono text-[13px] text-hr-ink-3">
                    {items.length}
                    {items.length !== c.items.length ? ` of ${c.items.length}` : ""}
                  </span>
                </>
              }
              sub={SUB[c.id]}
            >
              {items.length ? (
                <ol>
                  {items.map((it) => (
                    <Row key={it.key} item={it} me={data.me} status={data.onDashboard[it.key]} busy={starting === it.key} onStart={() => void start(it.key)} />
                  ))}
                </ol>
              ) : (
                <Empty>{c.items.length ? `No ${FILTERS.find((f) => f.id === filter)!.label.toLowerCase()} tickets in ${c.label}.` : `Nothing in ${c.label}.`}</Empty>
              )}
            </Section>
          );
        })
      )}
    </Page>
  );
}
