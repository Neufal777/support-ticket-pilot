"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { ClipboardCopy, Loader2, Search } from "lucide-react";
import { AccountDetailView } from "@/components/accounts-detail";
import { useLive } from "@/components/live-provider";
import { Page, ToolbarLabel } from "@/components/page-shell";
import { Empty, Tile } from "@/components/stat-kit";
import { Pulse, Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { fmtDays } from "@/lib/team-stats";
import { cn } from "@/lib/utils";
import type { AccountPeriod, AccountsResponse, AccountView } from "@/server/accounts";

const VIEWS: { id: AccountView; label: string }[] = [
  { id: "client", label: "By client" },
  { id: "bank", label: "By bank / driver" },
];
const PERIODS: { id: AccountPeriod; label: string; long: string }[] = [
  { id: "week", label: "Week", long: "7 days" },
  { id: "month", label: "Month", long: "30 days" },
  { id: "quarter", label: "Quarter", long: "90 days" },
  { id: "year", label: "Year", long: "12 months" },
];
const NONE_ID = "(none)";

const toggle = (on: boolean) =>
  cn(
    "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
    on ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
  );

/** Case- and accent-insensitive. */
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Plain http on a LAN address has no clipboard API: fall back to a hidden textarea.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("The browser blocked the clipboard");
  }
}

function AccountsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view: AccountView = params.get("view") === "bank" ? "bank" : "client";
  const period = (PERIODS.some((p) => p.id === params.get("period")) ? params.get("period") : "month") as AccountPeriod;
  const all = params.get("all") === "1";
  const id = params.get("id") ?? undefined;
  const periodLong = PERIODS.find((p) => p.id === period)!.long;

  const [data, setData] = useState<AccountsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState("");
  const seq = useRef(0);

  const qs = useMemo(() => {
    const p = new URLSearchParams({ view, period });
    if (all) p.set("all", "1");
    if (id) p.set("id", id);
    return p.toString();
  }, [view, period, all, id]);

  const load = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const r = await fetch(`/api/accounts?${qs}`, { cache: "no-store" });
      const d = (await r.json()) as AccountsResponse & { error?: string };
      if (n !== seq.current) return;
      if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
      setData(d);
      setError(null);
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [qs]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  // Dashboard ticket changes that move these numbers (Jira status, PR merged, production check, blocker) refetch at once.
  const { tickets } = useLive();
  const signature = useMemo(
    () => tickets.map((t) => `${t.key}:${t.status}:${t.jira?.status}:${t.pr?.merged}:${t.pr?.reviewDecision}:${t.verify?.ok}:${Boolean(t.blocker)}:${t.agent.running}`).join("|"),
    [tickets],
  );
  const lastSig = useRef<string | null>(null);
  useEffect(() => {
    if (lastSig.current === null || !signature) {
      lastSig.current = signature;
      return;
    }
    if (lastSig.current === signature) return;
    lastSig.current = signature;
    const t = setTimeout(() => void load(), 2_000);
    return () => clearTimeout(t);
  }, [signature, load]);

  const setQuery = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === "") p.delete(k);
      else p.set(k, v);
    }
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  };

  const stale = data && data.query.view !== view;
  const selected = stale ? undefined : data?.query.id;
  const d = stale ? null : data?.detail ?? null;
  const list = useMemo(() => {
    if (!data || stale) return [];
    const f = fold(q.trim());
    return f ? data.list.filter((x) => fold(x.label).includes(f) || fold(x.id).includes(f)) : data.list;
  }, [data, stale, q]);
  const noun = view === "client" ? "client" : "bank";

  const copyReport = async () => {
    if (!d) return;
    try {
      await copy(d.report);
      toast.success("Report copied", { description: `${d.label} · last ${periodLong}` });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const title = d ? (d.id === NONE_ID ? (view === "client" ? "No client" : "No bank") : d.label) : null;

  const openWaiting = d ? d.open.filter((o) => o.waitKind === "customer").length : 0;
  const summary = d
    ? [
        { label: "Open now", value: String(d.open.length), note: `${openWaiting} waiting for the customer` },
        { label: "Resolved", value: String(d.resolved.count), note: `${d.resolved.cancelled} cancelled` },
        { label: "Median time to resolve", value: fmtDays(d.resolved.ttrMedian), note: d.resolved.count ? "created → Done" : "nothing resolved" },
        { label: "Reopened", value: String(d.resolved.reopened), note: `${d.fixes.filter((f) => f.inPeriod).length} fix(es) shipped` },
      ]
    : null;

  return (
    <Page
      eyebrow="Jira · per client and bank"
      title="Clients"
      description="Everything about one client or one bank: what is open and who it waits on, what was resolved, connections that still fail, fixes shipped and what Claude spent — ready to copy for a meeting."
      actions={
        <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={!d} onClick={() => void copyReport()}>
          <ClipboardCopy className="size-3" /> Copy report
        </Button>
      }
      toolbar={
        <>
          <div className="flex border border-hr-line" role="group" aria-label="View">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={view === v.id}
                onClick={() => {
                  setQ("");
                  setQuery({ view: v.id, id: undefined });
                }}
                className={toggle(view === v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>
          <span className="flex items-center gap-3">
            <ToolbarLabel>Period</ToolbarLabel>
            <div className="flex border border-hr-line" role="group" aria-label="Period">
              {PERIODS.map((p) => (
                <button key={p.id} type="button" aria-pressed={period === p.id} title={`Last ${p.long}`} onClick={() => setQuery({ period: p.id === "month" ? undefined : p.id })} className={toggle(period === p.id)}>
                  {p.label}
                </button>
              ))}
            </div>
          </span>
          <button
            type="button"
            aria-pressed={all}
            onClick={() => setQuery({ all: all ? undefined : "1" })}
            title={all ? "Showing every issue type — click for support tickets only" : "Support tickets only — click to include every issue type"}
            className={cn(
              "inline-flex h-[30px] items-center gap-2 border px-3 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
              all ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-3 hover:text-hr-ink-strong",
            )}
          >
            <Sq className={all ? "bg-hr-rust" : "bg-hr-stone/60"} /> {all ? "All issue types" : "Support only"}
          </button>

          <span className="ml-auto inline-flex flex-wrap items-center gap-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            {data?.sync.running ? (
              <span className="inline-flex items-center gap-2">
                <Pulse /> Reading Jira
              </span>
            ) : data?.sync.error ? (
              <span className="inline-flex items-center gap-2 text-hr-alert" title={data.sync.error}>
                <Sq className="bg-hr-alert" /> Jira sync failed
              </span>
            ) : data?.sync.syncedAt ? (
              <span className="max-sm:hidden">
                {data.sync.records.toLocaleString()} tickets · synced {formatDistanceToNowStrict(new Date(data.sync.syncedAt))} ago
              </span>
            ) : null}
            {loading && <Loader2 className="size-3 animate-spin" aria-label="Loading" />}
          </span>
        </>
      }
    >
      {error && !data ? (
        <Empty>Could not load the clients: {error}</Empty>
      ) : !data || stale ? (
        <BodySkeleton />
      ) : !data.list.length ? (
        <Empty>
          {data.sync.configured
            ? "No ticket yet. The Jira history is still being read (Team stats) — this page fills in as soon as it finishes."
            : "Add the Jira email and API token in Settings to read the ticket history."}
        </Empty>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-10 md:grid-cols-[240px_minmax(0,1fr)] xl:gap-12 2xl:grid-cols-[260px_minmax(0,1fr)]">
            {/* The list */}
            <aside className="min-w-0 md:sticky md:top-[132px] md:self-start lg:top-[92px]" aria-label={view === "client" ? "Clients" : "Banks"}>
              <label className="relative block">
                <span className="sr-only">Search {noun}s</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-hr-ink-4" aria-hidden="true" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${data.list.length} ${noun}s`} className="pl-8" />
              </label>
              <div className="mt-3 grid grid-cols-[minmax(0,1fr)_28px_28px_28px] gap-2 px-2 font-mono text-[9px] uppercase tracking-[0.04em] text-hr-ink-4">
                <span>{noun}</span>
                <span className="text-right" title="Open now">Open</span>
                <span className="text-right" title={`Resolved in the last ${periodLong}`}>Res</span>
                <span className="text-right" title={`Reopened in the last ${periodLong}`}>Re</span>
              </div>
              <ol className="mt-1 max-h-[42vh] overflow-y-auto border-t border-hr-line md:max-h-[calc(100dvh-240px)]">
                {list.map((x) => {
                  const on = x.id === selected;
                  return (
                    <li key={x.id}>
                      <button
                        type="button"
                        aria-current={on ? "true" : undefined}
                        onClick={() => setQuery({ view, id: x.id })}
                        className={cn(
                          "grid w-full grid-cols-[minmax(0,1fr)_28px_28px_28px] items-baseline gap-2 border-b border-hr-line px-2 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hr-rust",
                          on ? "bg-hr-highlight shadow-[inset_2px_0_0_var(--hr-rust)]" : "hover:bg-hr-highlight",
                        )}
                        title={`${x.label} · ${x.open} open (${x.waiting} waiting for the customer) · ${x.resolved} resolved · ${x.reopened} reopened · ${x.total} in total`}
                      >
                        <span className={cn("truncate text-[13px]", on ? "text-hr-ink-strong" : x.id === NONE_ID ? "italic text-hr-ink-3" : "text-hr-ink-2")}>{x.label}</span>
                        <span className={cn("text-right font-mono text-[11px] tabular-nums", x.open ? "text-hr-ink-strong" : "text-hr-ink-4")}>{x.open}</span>
                        <span className={cn("text-right font-mono text-[11px] tabular-nums", x.resolved ? "text-hr-ink-2" : "text-hr-ink-4")}>{x.resolved}</span>
                        <span className={cn("text-right font-mono text-[11px] tabular-nums", x.reopened ? "text-hr-alert" : "text-hr-ink-4")}>{x.reopened}</span>
                      </button>
                    </li>
                  );
                })}
                {!list.length && <li className="px-2 py-4 text-[13px] text-hr-ink-3">No {noun} matches “{q}”.</li>}
              </ol>
            </aside>

            {/* The selected one */}
            <div className="min-w-0">
              {d ? (
                <>
                  <div className="mb-12 border-b border-hr-line pb-8">
                    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
                      <div className="min-w-0">
                        <span className="hr-eyebrow mb-3 flex items-center gap-2 text-[10px]">
                          <Sq className="bg-hr-ink-strong" /> {view === "client" ? "Client" : "Bank / driver"}
                        </span>
                        <h2 className="text-[24px] leading-[1.1] text-hr-ink-strong [overflow-wrap:anywhere] md:text-[28px]">{title}</h2>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Last {periodLong}</span>
                    </div>
                    {d.aliases.length > 1 && <p className="hr-eyebrow mt-3 text-[10px] [overflow-wrap:anywhere]">Drivers · {d.aliases.join(" · ")}</p>}
                    {summary && (
                      <div className="mt-6 grid grid-cols-2 gap-px border border-hr-line bg-hr-line 2xl:grid-cols-4">
                        {summary.map((m) => (
                          <Tile key={m.label} label={m.label} value={m.value} note={m.note} />
                        ))}
                      </div>
                    )}
                  </div>
                  <AccountDetailView d={d} cost={data.cost} periodLabel={periodLong} />
                </>
              ) : (
                <Empty>Pick a {noun} on the list.</Empty>
              )}
            </div>
        </div>
      )}
    </Page>
  );
}

function BodySkeleton() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-10 md:grid-cols-[240px_minmax(0,1fr)] xl:gap-12 2xl:grid-cols-[260px_minmax(0,1fr)]" aria-busy="true">
      <div className="space-y-3">
        <Skeleton className="h-9 w-full" />
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-4" style={{ width: `${92 - i * 6}%` }} />
        ))}
      </div>
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        {[0, 1, 2, 3].map((i) => (
          <SkeletonLines key={i} lines={2} className="max-w-3xl" />
        ))}
      </div>
    </div>
  );
}

export default function AccountsRoute() {
  return (
    <Suspense
      fallback={
        <Page eyebrow="Jira · per client and bank" title="Clients">
          <BodySkeleton />
        </Page>
      }
    >
      <AccountsPage />
    </Suspense>
  );
}
