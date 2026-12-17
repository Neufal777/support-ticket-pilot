"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNowStrict, isToday, isYesterday } from "date-fns";
import { ArrowUpRight, Loader2, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { Page, RailCard, RailNote, RailStats, Section, ToolbarLabel } from "@/components/page-shell";
import { Empty } from "@/components/stat-kit";
import { Pulse, Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type Comment = { id: string; issue: string; summary: string; project: string; status: string; created: string; updated: string; text: string; url: string };
type Response = {
  state: { running: boolean; syncedAt?: string; since?: string; error?: string; issues: number };
  configured: boolean;
  onDashboard: string[];
  comments: Comment[];
};

const DAY = 86_400_000;
const RANGES = [
  { id: "7", label: "7 days", days: 7 },
  { id: "30", label: "30 days", days: 30 },
  { id: "90", label: "90 days", days: 90 },
  { id: "all", label: "All", days: Infinity },
] as const;

const dayLabel = (iso: string) => {
  const d = new Date(iso);
  return isToday(d) ? "Today" : isYesterday(d) ? "Yesterday" : format(d, "EEEE dd MMM yyyy");
};

function CommentRow({ c, local }: { c: Comment; local: boolean }) {
  const [open, setOpen] = useState(false);
  const long = c.text.length > 420 || c.text.split("\n").length > 6;
  return (
    <li className="grid gap-x-8 gap-y-3 border-t border-hr-line py-6 md:grid-cols-[180px_minmax(0,1fr)]">
      <div className="min-w-0 space-y-1.5">
        <span className="block font-mono text-[11px] tabular-nums text-hr-ink-3">{format(new Date(c.created), "HH:mm")}</span>
        <span className="flex items-center gap-2">
          <a href={c.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
            {c.issue} <ArrowUpRight className="size-3" />
          </a>
          {local && (
            <Link href={`/tickets/${c.issue}`} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
              Dashboard
            </Link>
          )}
        </span>
        <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">{c.status}</span>
      </div>
      <div className="min-w-0">
        <p className="truncate text-[13px] text-hr-ink-3" title={c.summary}>
          {c.summary}
        </p>
        <p className={cn("mt-2 text-[14px] leading-[1.6] whitespace-pre-wrap text-hr-ink-strong", !open && long && "line-clamp-6")}>{c.text}</p>
        {long && (
          <button type="button" onClick={() => setOpen(!open)} className="mt-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
            {open ? "Show less" : "Show all"}
          </button>
        )}
        {c.updated.slice(0, 16) !== c.created.slice(0, 16) && (
          <span className="mt-2 block font-mono text-[10px] text-hr-ink-4">edited {formatDistanceToNowStrict(new Date(c.updated), { addSuffix: true })}</span>
        )}
      </div>
    </li>
  );
}

const HEADER = {
  eyebrow: "Jira · posted by you",
  title: "My comments",
  description: "Every comment published on Jira with your account — from the dashboard, from a Claude session you approved, or by hand.",
};

export default function MyCommentsPage() {
  const [data, setData] = useState<Response | null>(null);
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/my-comments", { cache: "no-store" });
      setData((await r.json()) as Response);
    } catch {
      /* keep the last good data */
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const running = data?.state.running;
  useEffect(() => {
    const id = setInterval(load, running ? 3000 : 60_000);
    return () => clearInterval(id);
  }, [load, running]);

  const refresh = async () => {
    setBusy(true);
    try {
      const d = await (await fetch("/api/my-comments", { method: "POST" })).json();
      if (!d.ok) toast.error(d.message);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const all = useMemo(() => data?.comments ?? [], [data]);
  const shown = useMemo(() => {
    const days = RANGES.find((r) => r.id === range)!.days;
    const from = Date.now() - days * DAY;
    const q = query.trim().toLowerCase();
    return all.filter((c) => new Date(c.created).getTime() >= from && (!q || `${c.issue} ${c.summary} ${c.text}`.toLowerCase().includes(q)));
  }, [all, range, query]);
  const groups = useMemo(() => {
    const m = new Map<string, Comment[]>();
    for (const c of shown) {
      const k = c.created.slice(0, 10);
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(c);
    }
    return [...m.entries()];
  }, [shown]);
  const local = useMemo(() => new Set(data?.onDashboard ?? []), [data]);

  const count = (days: number) => all.filter((c) => Date.now() - new Date(c.created).getTime() < days * DAY).length;

  if (!data) return <PageSkeleton />;
  const st = data.state;

  const tickets = (from: number) => new Set(all.filter((c) => new Date(c.created).getTime() >= from).map((c) => c.issue)).size;
  const todays = all.filter((c) => isToday(new Date(c.created)));

  return (
    <Page
      {...HEADER}
      actions={
        <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={busy || st.running || !data.configured} onClick={refresh}>
          {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Refresh
        </Button>
      }
      toolbar={
        <>
          <div className="flex items-center gap-3">
            <ToolbarLabel>Period</ToolbarLabel>
            <div className="flex border border-hr-line" role="group" aria-label="Period">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={range === r.id}
                  onClick={() => setRange(r.id)}
                  className={cn(
                    "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
                    range === r.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <label className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-hr-ink-4" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ticket, title or text" className="h-[30px] w-64 pl-8 text-[12px]" aria-label="Search comments" />
          </label>
          <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.04em] tabular-nums text-hr-ink-3">{shown.length} shown</span>
        </>
      }
      aside={
        <RailCard label="Comments" title="Posted by you">
          <RailStats
            items={[
              { label: "Today", value: todays.length, note: `${new Set(todays.map((c) => c.issue)).size} tickets` },
              { label: "Last 7 days", value: count(7), note: `${tickets(Date.now() - 7 * DAY)} tickets` },
              { label: "Last 30 days", value: count(30), note: `${tickets(Date.now() - 30 * DAY)} tickets` },
              { label: "All", value: all.length, note: st.since ? `complete since ${format(new Date(st.since), "dd MMM yyyy")}` : "reading Jira…" },
            ]}
          />
          <RailNote>
            {st.running ? (
              <span className="inline-flex items-center gap-2">
                <Pulse /> Reading Jira{st.issues ? ` · ${st.issues} tickets` : ""}
              </span>
            ) : st.error ? (
              <span className="inline-flex items-center gap-2 text-hr-alert" title={st.error}>
                <Sq className="bg-hr-alert" /> Read failed
              </span>
            ) : st.syncedAt ? (
              <span>read {formatDistanceToNowStrict(new Date(st.syncedAt))} ago</span>
            ) : (
              <span>Not read yet</span>
            )}
          </RailNote>
        </RailCard>
      }
    >
      <Section id="comments" n={1} title="Comments" sub={`${range === "all" ? "All time" : `Last ${RANGES.find((r) => r.id === range)!.label}`} · newest first, by day`}>
        {!data.configured ? (
          <Empty>Add the Jira email and API token in Settings to read your comments.</Empty>
        ) : !all.length && st.running ? (
          <div className="space-y-6" aria-busy="true">
            <Empty>Reading your comments of the last year from Jira. They appear as soon as it finishes.</Empty>
            {[0, 1, 2].map((i) => (
              <SkeletonLines key={i} lines={3} className="max-w-3xl" />
            ))}
          </div>
        ) : !shown.length ? (
          <Empty>{query ? "No comment matches the search." : "No comments in this period."}</Empty>
        ) : (
          <div className="space-y-12">
            {groups.map(([day, list]) => (
              <div key={day}>
                <h3 className="hr-eyebrow mb-1 flex items-baseline gap-3 text-[12px]">
                  {dayLabel(list[0].created)} <span className="font-mono text-[10px] tabular-nums text-hr-ink-4">{list.length}</span>
                </h3>
                <ol>
                  {list.map((c) => (
                    <CommentRow key={c.id} c={c} local={local.has(c.issue)} />
                  ))}
                </ol>
              </div>
            ))}
          </div>
        )}
      </Section>
    </Page>
  );
}

function PageSkeleton() {
  return (
    <div aria-busy="true">
      <Page
        {...HEADER}
        actions={<Skeleton className="h-[30px] w-24" />}
        toolbar={<Skeleton className="h-[30px] w-80" />}
        aside={
          <RailCard label="Comments" title="Posted by you">
            <RailStats items={["Today", "Last 7 days", "Last 30 days", "All"].map((label) => ({ label, value: <Skeleton className="h-[22px] w-10" />, note: <Skeleton className="h-3 w-20" /> }))} />
            <RailNote>
              <Skeleton className="h-2.5 w-40" />
            </RailNote>
          </RailCard>
        }
      >
        <Section id="comments" n={1} title="Comments">
          <div className="space-y-6">
            {[0, 1, 2].map((i) => (
              <SkeletonLines key={i} lines={3} className="max-w-3xl" />
            ))}
          </div>
        </Section>
      </Page>
    </div>
  );
}
