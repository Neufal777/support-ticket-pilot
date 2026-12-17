"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Loader2, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { Page, RailCard, RailNote, RailStats, Section } from "@/components/page-shell";
import { Empty, Tile, useTip, ViewToggle } from "@/components/stat-kit";
import { Pulse, Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtDays, NO_OWNER, PERIODS, type Breakdown, type Bucket, type Period, type PersonStats, type SameWindow, type TeamStats, type TicketLite } from "@/lib/team-stats";
import { cn } from "@/lib/utils";

type Sync = { running: boolean; kind?: string; fetched: number; total?: number; error?: string; syncedAt?: string; fullAt?: string; records: number; configured: boolean; syncMinutes: number };
type Response = { sync: Sync; browseUrl: string; types: { name: string; n: number }[]; query: { period: Period; types: string[]; owner?: string; compare: string[] }; stats: TeamStats | null };
type View = "chart" | "table";

const SECTIONS = [
  { id: "flow", label: "Flow" },
  { id: "same", label: "Started & finished" },
  { id: "team", label: "Team" },
  { id: "compare", label: "Compare" },
  { id: "speed", label: "Resolution time" },
  { id: "reopens", label: "Reopens" },
  { id: "incidents", label: "Incidents" },
  { id: "open", label: "Open now" },
  { id: "triage", label: "Triage" },
] as const;

const pct = (x?: number) => (x === undefined ? "—" : `${Math.round(x * 100)}%`);
const PERIOD_NOUN: Record<Period, string> = { week: "weeks", month: "months", quarter: "quarters", year: "years" };
const PERIOD_ONE: Record<Period, string> = { week: "week", month: "month", quarter: "quarter", year: "year" };

/** Change vs the previous window: green when it got better, red when worse (the arrow still says which way it moved). */
function Delta({ now, before, invert, kind = "count" }: { now?: number; before?: number; invert?: boolean; kind?: "count" | "time" | "rate" }) {
  if (now === undefined || before === undefined || !before) return null;
  const diff = kind === "rate" ? (now - before) * 100 : ((now - before) / before) * 100;
  if (Math.abs(diff) < 1) return <span className="font-mono text-[11px] tracking-normal text-hr-ink-3">=</span>;
  const better = invert ? diff < 0 : diff > 0;
  return (
    <span
      className={cn("font-mono text-[11px] tracking-normal", better ? "text-hr-success" : "text-hr-alert")}
      title={better ? "Better than the previous window" : "Worse than the previous window"}
    >
      {diff > 0 ? "▲" : "▼"} {Math.abs(Math.round(diff))}
      {kind === "rate" ? "pt" : "%"}
    </span>
  );
}

/** Round axis maximum with 3–4 ticks. */
function niceTicks(max: number) {
  if (max <= 0) return { top: 1, ticks: [0, 1] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

function Legend({ items }: { items: { label: string; className: string; style?: React.CSSProperties }[] }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legend">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2">
          <span aria-hidden="true" className={cn("inline-block h-2.5 w-4", i.className)} style={i.style} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

const HATCH = "repeating-linear-gradient(45deg, transparent 0 3px, color-mix(in srgb, var(--hr-surface) 60%, transparent) 3px 5px)";

type Series = { key: string; label: string; className: string; value: (b: Bucket) => number | undefined; fmt?: (v: number) => string };

/** Columns per period, one bar per series, on a single axis. */
function ColumnChart({ buckets, series, height = 220, fmt = (v: number) => String(Math.round(v)), extra }: { buckets: Bucket[]; series: Series[]; height?: number; fmt?: (v: number) => string; extra?: (b: Bucket) => React.ReactNode }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(0, ...buckets.flatMap((b) => series.map((s) => s.value(b) ?? 0)));
  const { top, ticks } = niceTicks(max);
  const last = buckets.length - 1;
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-2">
        <div className="relative" style={{ height }} aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 font-mono text-[10px] tabular-nums text-hr-ink-4" style={{ bottom: `${(t / top) * 100}%`, transform: "translateY(50%)" }}>
              {fmt(t)}
            </span>
          ))}
        </div>
        <div className="relative" style={{ height }}>
          {ticks.map((t) => (
            <span key={t} aria-hidden="true" className={cn("absolute inset-x-0 h-px", t === 0 ? "bg-hr-line-strong" : "bg-hr-line/60")} style={{ bottom: `${(t / top) * 100}%` }} />
          ))}
          <ol className="absolute inset-0 flex items-end gap-[6px]">
            {buckets.map((b, i) => {
              const body = (
                <>
                  <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{b.title}</span>
                  {series.map((s) => {
                    const v = s.value(b);
                    return (
                      <span key={s.key} className="mt-1 flex items-center gap-2 text-[13px] tabular-nums">
                        <span aria-hidden="true" className={cn("inline-block size-2", s.className)} />
                        <span className="text-hr-ink-3">{s.label}</span>
                        <span className="ml-auto pl-3">{v === undefined ? "—" : (s.fmt ?? fmt)(v)}</span>
                      </span>
                    );
                  })}
                  {extra?.(b)}
                </>
              );
              return (
                <li
                  key={b.start}
                  tabIndex={0}
                  aria-label={`${b.title}: ${series.map((s) => `${s.label} ${s.value(b) ?? "none"}`).join(", ")}`}
                  onMouseMove={(e) => show(e, body)}
                  onFocus={(e) => show(e, body)}
                  onBlur={hide}
                  className="group relative flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
                >
                  {series.map((s) => {
                    const v = s.value(b) ?? 0;
                    return (
                      <span key={s.key} className={cn("relative w-full max-w-[22px] transition-[height] duration-700 ease-hr-soft", s.className)} style={{ height: v ? `max(2px, ${(v / top) * 100}%)` : 0 }}>
                        {/* Direct label on the newest period only */}
                        {i === last && v > 0 && (
                          <span className="absolute -top-[18px] left-1/2 -translate-x-1/2 whitespace-nowrap font-mono text-[10px] tabular-nums text-hr-ink-2">{(s.fmt ?? fmt)(v)}</span>
                        )}
                      </span>
                    );
                  })}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <div className="ml-[48px] mt-2 flex gap-[6px]" aria-hidden="true">
        {buckets.map((b, i) => (
          <span key={b.start} className={cn("min-w-0 flex-1 whitespace-nowrap text-center font-mono text-[10px] tabular-nums text-hr-ink-4", buckets.length > 6 && i % 2 === 1 && "max-sm:invisible")}>
            {b.label}
          </span>
        ))}
      </div>
      {node}
    </div>
  );
}

/** Horizontal bars for a ranked list (incident types, banks…). */
function BarList({ rows, title }: { rows: Breakdown[]; title: string }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(1, ...rows.map((r) => r.created));
  if (!rows.length) return <Empty>No {title.toLowerCase()} in this window.</Empty>;
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <h3 className="hr-eyebrow mb-4 text-[11px]">{title}</h3>
      <ol className="space-y-0.5">
        {rows.map((r) => {
          const body = (
            <>
              <span className="block text-[13px]">{r.name}</span>
              <span className="mt-1 block text-[12px] tabular-nums text-hr-ink-3">
                {r.created} created · {r.resolved} resolved · {r.open} open now
              </span>
              <span className="mt-0.5 block text-[12px] tabular-nums text-hr-ink-3">
                median {fmtDays(r.ttrMedian)} to resolve · {pct(r.reopenRate)} reopened
              </span>
            </>
          );
          return (
            <li
              key={r.name}
              tabIndex={0}
              onMouseMove={(e) => show(e, body)}
              onFocus={(e) => show(e, body)}
              onBlur={hide}
              className="grid grid-cols-[minmax(0,180px)_minmax(0,1fr)_88px] items-center gap-3 py-1.5 outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
            >
              <span className="truncate text-[13px] text-hr-ink-strong" title={r.name}>
                {r.name}
              </span>
              <span className="relative h-[10px]">
                <span className="absolute inset-y-0 left-0 bg-viz-in transition-[width] duration-700 ease-hr-soft" style={{ width: `max(2px, ${(r.created / max) * 100}%)` }} />
              </span>
              <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">
                {r.created}
                <span className="ml-1.5 text-hr-ink-4">{fmtDays(r.ttrMedian)}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {node}
    </div>
  );
}

function KeyLink({ k, browse }: { k: string; browse: string }) {
  return (
    <a href={`${browse}${k}`} target="_blank" rel="noreferrer" className="font-mono text-xs underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
      {k}
    </a>
  );
}

function TicketTable({ rows, browse, cols }: { rows: TicketLite[]; browse: string; cols: ("owner" | "reopens" | "age" | "ttr" | "status" | "last")[] }) {
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Ticket</TableHead>
            <TableHead>Summary</TableHead>
            {cols.includes("status") && <TableHead>Status</TableHead>}
            {cols.includes("owner") && <TableHead>Tech owner</TableHead>}
            {cols.includes("reopens") && <TableHead className="text-right">Reopened</TableHead>}
            {cols.includes("last") && <TableHead className="text-right">Last reopen</TableHead>}
            {cols.includes("age") && <TableHead className="text-right">Age</TableHead>}
            {cols.includes("ttr") && <TableHead className="text-right">Time to resolve</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key}>
              <TableCell>
                <KeyLink k={r.key} browse={browse} />
              </TableCell>
              <TableCell className="max-w-[420px] truncate text-xs" title={r.summary}>
                {r.summary}
              </TableCell>
              {cols.includes("status") && <TableCell className="whitespace-nowrap text-xs">{r.status}</TableCell>}
              {cols.includes("owner") && <TableCell className="whitespace-nowrap text-xs">{r.owner ?? <span className="text-hr-ink-4">—</span>}</TableCell>}
              {cols.includes("reopens") && <TableCell className="text-right font-mono text-xs tabular-nums">{r.reopens}×</TableCell>}
              {cols.includes("last") && <TableCell className="whitespace-nowrap text-right font-mono text-xs tabular-nums">{r.lastReopenAt ? format(new Date(r.lastReopenAt), "dd MMM yy") : "—"}</TableCell>}
              {cols.includes("age") && <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(r.ageMs)}</TableCell>}
              {cols.includes("ttr") && <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(r.ttrMs)}</TableCell>}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Per-period counts as a row of shaded cells (one hue, darker = more). */
function HeatCells({ values, max, buckets }: { values: number[]; max: number; buckets: Bucket[] }) {
  return (
    <span className="flex gap-[2px]">
      {values.map((v, i) => (
        <span
          key={i}
          title={`${buckets[i]?.title}: ${v}`}
          className="relative h-[18px] min-w-[10px] flex-1 bg-hr-line/40"
        >
          {v > 0 && <span className="absolute inset-0 bg-hr-ink-strong" style={{ opacity: 0.15 + 0.85 * (v / Math.max(1, max)) }} />}
        </span>
      ))}
    </span>
  );
}

// ------------------------------------------------------------------ page

export default function TeamStatsPage() {
  const [period, setPeriod] = useState<Period>("month");
  const [types, setTypes] = useState<string[] | null>(null);
  const [owner, setOwner] = useState<string | undefined>();
  const [compare, setCompare] = useState<string[] | null>(null);
  const [data, setData] = useState<Response | null>(null);
  const [flowView, setFlowView] = useState<View>("chart");
  const [teamView, setTeamView] = useState<View>("table");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ period });
    if (types) q.set("types", types.join(","));
    if (owner) q.set("owner", owner);
    if (compare?.length === 2 && compare.every(Boolean)) for (const c of compare) q.append("compare", c);
    try {
      const r = await fetch(`/api/team-stats?${q}`, { cache: "no-store" });
      const d = (await r.json()) as Response;
      setData(d);
      if (!types) setTypes(d.query.types);
      // Compare the two people who resolved the most until someone picks.
      if (!compare && d.stats?.people.length) setCompare(d.stats.people.slice(0, 2));
    } catch {
      /* keep the last good data */
    }
  }, [period, types, owner, compare]);

  useEffect(() => {
    void load();
  }, [load]);

  const syncing = data?.sync.running;
  useEffect(() => {
    // Fast while a sync is reading Jira, then once a minute.
    const id = setInterval(load, syncing ? 3000 : 60_000);
    return () => clearInterval(id);
  }, [load, syncing]);

  const syncNow = async (full: boolean) => {
    setBusy(true);
    try {
      const r = await fetch("/api/team-stats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ full }) });
      const d = await r.json();
      if (!d.ok) toast.error(d.message);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const s = data?.stats;
  const browse = data?.browseUrl ?? "";
  const periodCount = PERIODS.find((p) => p.id === period)!.count;
  const ownerMax = useMemo(() => Math.max(1, ...(s?.owners ?? []).flatMap((o) => o.perPeriod)), [s]);
  const supportMax = useMemo(() => Math.max(1, ...(s?.support ?? []).flatMap((o) => o.perPeriod)), [s]);

  if (!data) return <TeamStatsSkeleton />;

  const sync = data.sync;
  const h = s?.headline;
  const typeLabel = !types?.length ? "All types" : types.length <= 2 ? types.join(", ") : `${types.length} types`;
  const windowLabel = s ? `${format(s.window.from, "dd MMM yyyy")} – today` : "";

  const tile = (label: string, value: string, note: string, delta?: React.ReactNode) => ({
    label,
    value: delta ? (
      <span className="flex items-baseline gap-2">
        {value}
        {delta}
      </span>
    ) : (
      value
    ),
    note,
    title: note,
  });

  return (
    <TeamStatsFrame
      sections={s ? SECTIONS.map((x) => ({ id: x.id, label: x.label })) : undefined}
      toolbar={
        <>
          <div className="flex border border-hr-line" role="group" aria-label="Period">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={period === p.id}
                onClick={() => setPeriod(p.id)}
                className={cn(
                  "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
                  period === p.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="inline-flex h-[30px] items-center gap-2 border border-hr-line px-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-2 hover:text-hr-ink-strong">
                <span className="text-hr-ink-4">Type</span> {typeLabel}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-[60vh] w-64 overflow-y-auto">
              <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Issue types</DropdownMenuLabel>
              <DropdownMenuCheckboxItem checked={!types?.length} onSelect={(e) => e.preventDefault()} onCheckedChange={() => setTypes([])}>
                All types
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator />
              {data.types.map((t) => (
                <DropdownMenuCheckboxItem
                  key={t.name}
                  checked={Boolean(types?.includes(t.name))}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(on) => setTypes((cur) => (on ? [...(cur ?? []), t.name] : (cur ?? []).filter((x) => x !== t.name)))}
                >
                  <span className="flex-1 truncate">{t.name}</span>
                  <span className="font-mono text-[10px] tabular-nums text-hr-ink-4">{t.n}</span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {owner && (
            <button
              type="button"
              onClick={() => setOwner(undefined)}
              className="inline-flex h-[30px] items-center gap-2 border border-hr-ink-strong bg-hr-ink-strong px-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-surface"
              aria-label={`Remove the ${owner} filter`}
            >
              {owner} <X className="size-3" />
            </button>
          )}

          <span className="ml-auto inline-flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            {sync.running ? (
              <>
                <Pulse /> Reading Jira {sync.fetched.toLocaleString()}
                {sync.total ? ` / ${sync.total.toLocaleString()}` : ""}
              </>
            ) : sync.error ? (
              <span className="inline-flex items-center gap-2 text-hr-alert" title={sync.error}>
                <Sq className="bg-hr-alert" /> Sync failed
              </span>
            ) : sync.syncedAt ? (
              <span title={`Full read ${sync.fullAt ? format(new Date(sync.fullAt), "dd MMM HH:mm") : "never"} · refreshes every ${sync.syncMinutes} min`}>
                {sync.records.toLocaleString()} tickets · synced {formatDistanceToNowStrict(new Date(sync.syncedAt))} ago
              </span>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={busy || sync.running || !sync.configured}>
                  {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Sync
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem checked={false} onCheckedChange={() => syncNow(false)}>
                  What changed since the last sync
                </DropdownMenuCheckboxItem>
                <DropdownMenuCheckboxItem checked={false} onCheckedChange={() => syncNow(true)}>
                  Re-read the whole history
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </>
      }
      aside={
        <RailCard
          label="Team stats"
          title={
            <>
              Last {periodCount} {PERIOD_NOUN[period]}
              {owner ? ` · ${owner}` : ""}
            </>
          }
        >
          {h ? (
            <RailStats
              items={[
                tile("Created", String(h.created), `${h.prev.created} the window before`, <Delta now={h.created} before={h.prev.created} invert />),
                tile("Resolved (Done)", String(h.resolved), `${h.cancelled} cancelled · ${h.prev.resolved} the window before`, <Delta now={h.resolved} before={h.prev.resolved} />),
                tile("Median time to resolve", fmtDays(h.ttrMedian), `p75 ${fmtDays(h.ttrP75)} · ${pct(h.within7d)} within 7 days`, <Delta now={h.ttrMedian} before={h.prev.ttrMedian} invert kind="time" />),
                tile("Reopen rate", pct(h.reopenRate), `${h.reopenedTickets} resolved tickets were reopened`, <Delta now={h.reopenRate} before={h.prev.reopenRate} invert kind="rate" />),
                tile("Median work time", fmtDays(h.cycleMedian), "from picked up to Done", <Delta now={h.cycleMedian} before={h.prev.cycleMedian} invert kind="time" />),
                tile(`Done in the same ${PERIOD_ONE[period]}`, pct(h.sameBucketRate), `of the tickets picked up in each ${PERIOD_ONE[period]}`),
              ]}
            />
          ) : (
            <RailStatsSkeleton n={6} />
          )}
          {windowLabel && <RailNote>{windowLabel}</RailNote>}
        </RailCard>
      }
    >
      {!sync.configured ? (
        <Empty>Add the Jira email and API token in Settings to read the team history.</Empty>
      ) : !s ? (
        <>
          <Empty>
            Reading the whole Jira history for the first time ({sync.fetched.toLocaleString()}
            {sync.total ? ` of ${sync.total.toLocaleString()}` : ""} tickets). The charts appear as soon as it finishes.
          </Empty>
          <BodySkeleton />
        </>
      ) : (
        <>
          <Section id="flow" n={1} title="Created vs resolved" sub={`Tickets in and out, ${PERIODS.find((p) => p.id === period)!.label.toLowerCase()} · ${typeLabel}`} actions={<ViewToggle view={flowView} onView={setFlowView} />}>
            {flowView === "chart" ? (
              <>
                <Legend
                  items={[
                    { label: "Created", className: "bg-viz-in" },
                    { label: "Resolved (Done)", className: "bg-viz-out" },
                  ]}
                />
                <ColumnChart
                  buckets={s.buckets}
                  series={[
                    { key: "in", label: "Created", className: "bg-viz-in", value: (b) => b.created },
                    { key: "out", label: "Resolved", className: "bg-viz-out", value: (b) => b.resolved },
                  ]}
                  extra={(b) => (
                    <span className="mt-1.5 block border-t border-hr-line pt-1.5 text-[11px] tabular-nums text-hr-ink-3">
                      {b.cancelled} cancelled · net {b.created - b.resolved - b.cancelled > 0 ? "+" : ""}
                      {b.created - b.resolved - b.cancelled} · {b.openAtEnd} open at the end
                    </span>
                  )}
                />
                <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Open at the end of each period</h3>
                <ColumnChart buckets={s.buckets} height={120} series={[{ key: "open", label: "Open", className: "bg-hr-ink-strong", value: (b) => b.openAtEnd }]} />
              </>
            ) : (
              <div className="overflow-x-auto border border-hr-line">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Period</TableHead>
                      <TableHead className="text-right">Created</TableHead>
                      <TableHead className="text-right">Resolved</TableHead>
                      <TableHead className="text-right">Cancelled</TableHead>
                      <TableHead className="text-right">Net</TableHead>
                      <TableHead className="text-right">Open at end</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {s.buckets.map((b) => (
                      <TableRow key={b.start}>
                        <TableCell className="text-xs">{b.title}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{b.created}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{b.resolved}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{b.cancelled}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{b.created - b.resolved - b.cancelled}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{b.openAtEnd}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Section>

          <Section id="same" n={2} title="Started & finished" sub="Picked up and moved to Done inside the same window · picked up = first move into a work status (or straight to Done)">
            {!s.startKnown && (
              <p className="mb-6 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                {sync.running ? "Re-reading the Jira history to learn when each ticket was picked up — numbers fill in as it goes" : "Some tickets have no pick-up date yet: the next sync fills it in"}
              </p>
            )}
            <SameTiles rows={s.same} />
            <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Per {PERIOD_ONE[period]} · picked up vs done in that same {PERIOD_ONE[period]}</h3>
            <Legend
              items={[
                { label: "Picked up", className: "bg-viz-3" },
                { label: `Done in the same ${PERIOD_ONE[period]}`, className: "bg-viz-out" },
              ]}
            />
            <ColumnChart
              buckets={s.buckets}
              series={[
                { key: "st", label: "Picked up", className: "bg-viz-3", value: (b) => b.started },
                { key: "sb", label: "Done same period", className: "bg-viz-out", value: (b) => b.sameBucket },
              ]}
              extra={(b) => (
                <span className="mt-1.5 block border-t border-hr-line pt-1.5 text-[11px] tabular-nums text-hr-ink-3">
                  {pct(b.started ? b.sameBucket / b.started : undefined)} done in the same {PERIOD_ONE[period]} · median work {fmtDays(b.cycleMedian)}
                </span>
              )}
            />
            <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Per tech owner · picked up and done inside the window</h3>
            <SameByOwner owners={s.owners} />
          </Section>

          <Section id="team" n={3} title="Team" sub="Resolved per tech owner · click a name to filter every chart" actions={<ViewToggle view={teamView} onView={setTeamView} />}>
            {!s.owners.length ? (
              <Empty>No resolved tickets in this window.</Empty>
            ) : teamView === "table" ? (
              <div className="overflow-x-auto border border-hr-line">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Tech owner</TableHead>
                      <TableHead className="text-right">Resolved</TableHead>
                      <TableHead className="min-w-[120px]">Share</TableHead>
                      <TableHead className="text-right">Median</TableHead>
                      <TableHead className="text-right" title="Time to resolve minus the time in Waiting for customer (and closed before a reopen)">Without waiting</TableHead>
                      <TableHead className="text-right" title="From picked up (first move into work) to Done">Work time</TableHead>
                      <TableHead className="text-right">Reopened</TableHead>
                      <TableHead className="text-right">Open now</TableHead>
                      <TableHead className="text-right">Waiting</TableHead>
                      <TableHead className="min-w-[180px]">Per {period}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {s.owners.map((o) => (
                      <TableRow key={o.name} className={cn(owner === o.name && "bg-hr-highlight")}>
                        <TableCell className="whitespace-nowrap text-xs">
                          <button type="button" onClick={() => setOwner(owner === o.name ? undefined : o.name)} className={cn("group text-left", o.name === NO_OWNER && "text-hr-ink-3")}>
                            <span className="hr-underline" data-active={owner === o.name}>
                              {o.name}
                            </span>
                          </button>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">
                          {o.resolved}
                          {o.cancelled ? <span className="ml-1 text-hr-ink-4">+{o.cancelled}</span> : null}
                        </TableCell>
                        <TableCell>
                          <span className="flex items-center gap-2">
                            <span className="relative h-[8px] flex-1">
                              <span className="absolute inset-y-0 left-0 bg-viz-out" style={{ width: `${o.share * 100}%` }} />
                            </span>
                            <span className="w-9 text-right font-mono text-[11px] tabular-nums text-hr-ink-2">{pct(o.share)}</span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(o.ttrMedian)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(o.activeMedian)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(o.cycleMedian)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">
                          {o.reopened} <span className="text-hr-ink-4">{pct(o.reopenRate)}</span>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{o.openNow}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{o.waitingNow}</TableCell>
                        <TableCell>
                          <HeatCells values={o.perPeriod} max={ownerMax} buckets={s.buckets} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <OwnerBars owners={s.owners} onPick={(n) => setOwner(owner === n ? undefined : n)} selected={owner} />
            )}
            <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">
              Resolved = moved to Done in the window (+cancelled) · median from creation to Done · work time = picked up to Done · reopened = left Done / Cancelled again later · waiting = in Waiting for customer now
            </p>
          </Section>

          <Section id="compare" n={4} title="Compare" sub={`Two tech owners side by side · last ${periodCount} ${PERIOD_NOUN[period]} · ${typeLabel}`}>
            <div className="mb-8 flex flex-wrap items-center gap-3">
              {[0, 1].map((i) => (
                <div key={i} className="flex items-center gap-2">
                  <span aria-hidden="true" className={cn("inline-block size-2.5", i ? "bg-viz-out" : "bg-viz-in")} />
                  <Select value={compare?.[i] ?? ""} onValueChange={(v) => setCompare((cur) => (i ? [cur?.[0] ?? "", v] : [v, cur?.[1] ?? ""]))}>
                    <SelectTrigger size="sm" className="w-56" aria-label={i ? "Second person" : "First person"}>
                      <SelectValue placeholder="Pick a tech owner" />
                    </SelectTrigger>
                    <SelectContent>
                      {s.people.map((p) => (
                        <SelectItem key={p} value={p}>
                          {p}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {i === 0 && <span className="px-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">vs</span>}
                </div>
              ))}
            </div>
            {s.compare.length === 2 && s.compare[0].name && s.compare[1].name ? (
              <Compare a={s.compare[0]} b={s.compare[1]} buckets={s.buckets} period={period} />
            ) : (
              <Empty>Pick two tech owners to compare them.</Empty>
            )}
          </Section>

          <Section id="speed" n={5} title="Resolution time" sub="Median days from creation to Done, per period">
            <ColumnChart
              buckets={s.buckets}
              fmt={(v) => `${Math.round(v)}d`}
              series={[{ key: "ttr", label: "Median", className: "bg-hr-ink-strong", value: (b) => (b.ttrMedian === undefined ? undefined : b.ttrMedian / 86_400_000), fmt: (v) => fmtDays(v * 86_400_000) }]}
              extra={(b) => (
                <span className="mt-1 block text-[11px] tabular-nums text-hr-ink-3">
                  p75 {fmtDays(b.ttrP75)} · {pct(b.within7d)} within 7 days · {b.resolved} resolved
                </span>
              )}
            />
            <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Where the time goes in Jira · share of all time before Done</h3>
            <StatusBars rows={s.statusTime} />
            {s.slowest.length > 0 && (
              <>
                <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Slowest resolved in the window</h3>
                <TicketTable rows={s.slowest} browse={browse} cols={["owner", "reopens", "ttr"]} />
              </>
            )}
          </Section>

          <Section id="reopens" n={6} title="Reopens" sub="Tickets that left Done / Cancelled and came back to work">
            <ColumnChart
              buckets={s.buckets}
              height={160}
              series={[{ key: "re", label: "Reopen events", className: "bg-viz-in", value: (b) => b.reopens }]}
              extra={(b) => (
                <span className="mt-1 block text-[11px] tabular-nums text-hr-ink-3">
                  {b.reopenedResolved} of {b.resolved} resolved were reopened at some point ({pct(b.resolved ? b.reopenedResolved / b.resolved : undefined)})
                </span>
              )}
            />
            <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Reopened in the window · most reopens first</h3>
            {s.reopened.length ? <TicketTable rows={s.reopened} browse={browse} cols={["status", "owner", "reopens", "last"]} /> : <Empty>Nothing was reopened in this window.</Empty>}
          </Section>

          <Section id="incidents" n={7} title="Incidents" sub="What comes in · bar = created in the window · number on the right = median time to resolve">
            <div className="grid gap-x-14 gap-y-10 2xl:grid-cols-2">
              <BarList title="Incident type" rows={s.incidents} />
              <BarList title="Bank" rows={s.banks} />
              <BarList title="Client" rows={s.clients} />
              <BarList title="Priority" rows={s.priorities} />
            </div>
          </Section>

          <Section id="open" n={8} title="Open now" sub={`${h!.openNow} open · ${h!.waitingNow} waiting for the customer · by age`}>
            <AgingBars rows={s.aging} />
            <div className="mt-10 grid gap-x-14 gap-y-10 2xl:grid-cols-[minmax(0,280px)_minmax(0,1fr)]">
              <div>
                <h3 className="hr-eyebrow mb-4 text-[11px]">By status</h3>
                <ol className="divide-y divide-hr-line border-y border-hr-line">
                  {s.openByStatus.map((x) => (
                    <li key={x.status} className="flex items-center justify-between py-2 text-[13px]">
                      <span className="truncate text-hr-ink-strong">{x.status}</span>
                      <span className="font-mono text-[11px] tabular-nums text-hr-ink-2">{x.n}</span>
                    </li>
                  ))}
                </ol>
              </div>
              <div className="min-w-0">
                <h3 className="hr-eyebrow mb-4 text-[11px]">Oldest open (not waiting for the customer)</h3>
                {s.oldestOpen.length ? <TicketTable rows={s.oldestOpen} browse={browse} cols={["status", "owner", "age"]} /> : <Empty>No open tickets.</Empty>}
              </div>
            </div>
          </Section>

          <Section id="triage" n={9} title="Triage" sub="Tech support on the tickets created in the window · pickup = creation to first status change">
            {s.support.length ? (
              <div className="overflow-x-auto border border-hr-line">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Tech support</TableHead>
                      <TableHead className="text-right">Tickets</TableHead>
                      <TableHead className="text-right">Median pickup</TableHead>
                      <TableHead className="min-w-[180px]">Per {period}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {s.support.map((o) => (
                      <TableRow key={o.name}>
                        <TableCell className={cn("whitespace-nowrap text-xs", o.name.startsWith("No ") && "text-hr-ink-3")}>{o.name}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{o.triaged}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(o.pickupMedian)}</TableCell>
                        <TableCell>
                          <HeatCells values={o.perPeriod} max={supportMax} buckets={s.buckets} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <Empty>No tickets created in this window.</Empty>
            )}
            <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">Median pickup for the whole window: {fmtDays(h!.pickupMedian)}</p>
          </Section>
        </>
      )}
    </TeamStatsFrame>
  );
}

function OwnerBars({ owners, onPick, selected }: { owners: TeamStats["owners"]; onPick: (name: string) => void; selected?: string }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(1, ...owners.map((o) => o.resolved));
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <ol className="space-y-0.5">
        {owners.map((o) => {
          const body = (
            <>
              <span className="block text-[13px]">{o.name}</span>
              <span className="mt-1 block text-[12px] tabular-nums text-hr-ink-3">
                {o.resolved} resolved ({pct(o.share)}) · {o.cancelled} cancelled
              </span>
              <span className="mt-0.5 block text-[12px] tabular-nums text-hr-ink-3">
                median {fmtDays(o.ttrMedian)} · {o.reopened} reopened · {o.openNow} open now
              </span>
            </>
          );
          return (
            <li key={o.name}>
              <button
                type="button"
                onClick={() => onPick(o.name)}
                onMouseMove={(e) => show(e, body)}
                onFocus={(e) => show(e, body)}
                onBlur={hide}
                aria-pressed={selected === o.name}
                className={cn("grid w-full grid-cols-[minmax(0,180px)_minmax(0,1fr)_72px] items-center gap-3 py-1.5 text-left outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight", selected === o.name && "bg-hr-highlight")}
              >
                <span className={cn("truncate text-[13px] text-hr-ink-strong", o.name === NO_OWNER && "text-hr-ink-3")}>{o.name}</span>
                <span className="relative h-[10px]">
                  <span className="absolute inset-y-0 left-0 bg-viz-out transition-[width] duration-700 ease-hr-soft" style={{ width: o.resolved ? `max(2px, ${(o.resolved / max) * 100}%)` : 0 }} />
                </span>
                <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">{o.resolved}</span>
              </button>
            </li>
          );
        })}
      </ol>
      {node}
    </div>
  );
}

function StatusBars({ rows }: { rows: TeamStats["statusTime"] }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(0.0001, ...rows.map((r) => r.share));
  if (!rows.length) return <Empty>No resolved ticket with a status history in this window.</Empty>;
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <ol className="space-y-0.5">
        {rows.map((r) => {
          const body = (
            <>
              <span className="block text-[13px]">{r.status}</span>
              <span className="mt-1 block text-[12px] tabular-nums text-hr-ink-3">
                {pct(r.share)} of all the time · median stay {fmtDays(r.median)} · {r.n} tickets went through it
              </span>
            </>
          );
          return (
            <li
              key={r.status}
              tabIndex={0}
              onMouseMove={(e) => show(e, body)}
              onFocus={(e) => show(e, body)}
              onBlur={hide}
              className="grid grid-cols-[minmax(0,180px)_minmax(0,1fr)_96px] items-center gap-3 py-1.5 outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
            >
              <span className="truncate text-[13px] text-hr-ink-strong">{r.status}</span>
              <span className="relative h-[10px]">
                <span className="absolute inset-y-0 left-0 bg-hr-ink-strong transition-[width] duration-700 ease-hr-soft" style={{ width: `max(2px, ${(r.share / max) * 100}%)` }} />
              </span>
              <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">
                {pct(r.share)}
                <span className="ml-1.5 text-hr-ink-4">{fmtDays(r.median)}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {node}
    </div>
  );
}

/** Open tickets by age: solid = in work, hatched = waiting for the customer. */
function AgingBars({ rows }: { rows: TeamStats["aging"] }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(1, ...rows.map((r) => r.working + r.waiting));
  return (
    <div>
      <Legend
        items={[
          { label: "In work", className: "bg-hr-ink-strong" },
          { label: "Waiting for customer", className: "bg-hr-ink-strong", style: { backgroundImage: HATCH } },
        ]}
      />
      <div ref={box} className="relative" onMouseLeave={hide}>
        <ol className="space-y-1">
          {rows.map((r) => {
            const body = (
              <>
                <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Open for {r.label}</span>
                <span className="mt-1 block text-[13px] tabular-nums">
                  {r.working} in work · {r.waiting} waiting for the customer
                </span>
              </>
            );
            return (
              <li
                key={r.label}
                tabIndex={0}
                onMouseMove={(e) => show(e, body)}
                onFocus={(e) => show(e, body)}
                onBlur={hide}
                className="grid grid-cols-[110px_minmax(0,1fr)_72px] items-center gap-3 py-1.5 outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
              >
                <span className="text-[13px] text-hr-ink-strong">{r.label}</span>
                <span className="flex h-[14px] gap-[2px]">
                  {r.working > 0 && <span className="bg-hr-ink-strong" style={{ width: `${(r.working / max) * 100}%` }} />}
                  {r.waiting > 0 && <span className="bg-hr-ink-strong" style={{ width: `${(r.waiting / max) * 100}%`, backgroundImage: HATCH }} />}
                </span>
                <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">{r.working + r.waiting}</span>
              </li>
            );
          })}
        </ol>
        {node}
      </div>
    </div>
  );
}

/** Rolling windows: picked up and done inside the same window. */
function SameTiles({ rows }: { rows: SameWindow[] }) {
  return (
    <div className="grid grid-cols-2 gap-px border border-hr-line bg-hr-line md:grid-cols-4">
      {rows.map((w) => (
        <Tile key={w.id} label={w.label} value={String(w.finished)} note={`of ${w.started} picked up · ${pct(w.rate)} · work ${fmtDays(w.cycleMedian)}`} />
      ))}
    </div>
  );
}

const SAME_LABELS = ["7 days", "30 days", "90 days", "12 months"];

function SameByOwner({ owners }: { owners: TeamStats["owners"] }) {
  const rows = owners.filter((o) => o.same.some(Boolean)).sort((a, b) => b.same[1] - a.same[1] || b.same[3] - a.same[3]);
  if (!rows.length) return <Empty>Nobody picked up and finished a ticket inside these windows.</Empty>;
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Tech owner</TableHead>
            {SAME_LABELS.map((l) => (
              <TableHead key={l} className="text-right">
                {l}
              </TableHead>
            ))}
            <TableHead className="text-right" title="From picked up to Done, tickets resolved in the window">
              Work time
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((o) => (
            <TableRow key={o.name}>
              <TableCell className={cn("whitespace-nowrap text-xs", o.name === NO_OWNER && "text-hr-ink-3")}>{o.name}</TableCell>
              {o.same.map((n, i) => (
                <TableCell key={i} className="text-right font-mono text-xs tabular-nums">
                  {n || <span className="text-hr-ink-4">0</span>}
                </TableCell>
              ))}
              <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(o.cycleMedian)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

type Metric = { label: string; a?: number; b?: number; fmt: (v?: number) => string; better?: "high" | "low"; title?: string };

/** Two tech owners side by side: one row per metric, the better value in strong ink. */
function Compare({ a, b, buckets, period }: { a: PersonStats; b: PersonStats; buckets: Bucket[]; period: Period }) {
  const n = (v?: number) => (v === undefined ? "—" : String(v));
  const metrics: Metric[] = [
    { label: "Resolved (Done)", a: a.resolved, b: b.resolved, fmt: n, better: "high" },
    { label: "Share of the team's Done", a: a.share, b: b.share, fmt: pct, better: "high" },
    { label: "Cancelled", a: a.cancelled, b: b.cancelled, fmt: n },
    { label: "Median time to resolve", a: a.ttrMedian, b: b.ttrMedian, fmt: fmtDays, better: "low", title: "Created → Done" },
    { label: "Without waiting", a: a.activeMedian, b: b.activeMedian, fmt: fmtDays, better: "low", title: "Time to resolve minus Waiting for customer" },
    { label: "Median work time", a: a.cycleMedian, b: b.cycleMedian, fmt: fmtDays, better: "low", title: "Picked up → Done" },
    { label: "Resolved within 7 days", a: a.within7d, b: b.within7d, fmt: pct, better: "high" },
    { label: "Reopen rate", a: a.reopenRate, b: b.reopenRate, fmt: pct, better: "low" },
    { label: "Back from the customer, per ticket", a: a.returnsPerTicket, b: b.returnsPerTicket, fmt: (v) => (v === undefined ? "—" : v.toFixed(1)) },
    ...a.same.map((w, i) => ({
      label: `Picked up & done · ${w.label.toLowerCase()}`,
      a: w.finished,
      b: b.same[i]?.finished,
      fmt: n,
      better: "high" as const,
      title: `${a.name}: ${w.finished} of ${w.started} · ${b.name}: ${b.same[i]?.finished} of ${b.same[i]?.started}`,
    })),
    { label: "Open now", a: a.openNow, b: b.openNow, fmt: n },
    { label: "Waiting for the customer now", a: a.waitingNow, b: b.waitingNow, fmt: n },
    { label: "Oldest open", a: a.oldestOpenMs, b: b.oldestOpenMs, fmt: fmtDays },
  ];
  const wins = (m: Metric, side: "a" | "b") => {
    if (!m.better || m.a === undefined || m.b === undefined || m.a === m.b) return false;
    const mine = side === "a" ? m.a : m.b;
    const other = side === "a" ? m.b : m.a;
    return m.better === "high" ? mine > other : mine < other;
  };
  const per = (p: PersonStats, bk: Bucket) => p.perPeriod[buckets.indexOf(bk)];
  return (
    <div>
      <div className="overflow-x-auto border border-hr-line">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Metric</TableHead>
              {[a, b].map((p, i) => (
                <TableHead key={i} className="text-right">
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden="true" className={cn("inline-block size-2", i ? "bg-viz-out" : "bg-viz-in")} />
                    {p.name}
                  </span>
                </TableHead>
              ))}
              <TableHead className="min-w-[160px]" aria-label="Relative size" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {metrics.map((m) => {
              const max = Math.max(m.a ?? 0, m.b ?? 0);
              return (
                <TableRow key={m.label}>
                  <TableCell className="whitespace-nowrap text-xs" title={m.title}>
                    {m.label}
                  </TableCell>
                  {(["a", "b"] as const).map((side) => (
                    <TableCell key={side} className={cn("text-right font-mono text-xs tabular-nums", wins(m, side) ? "font-medium text-hr-ink-strong" : "text-hr-ink-3")}>
                      {m.fmt(m[side])}
                      {wins(m, side) && <span className="sr-only"> (better)</span>}
                    </TableCell>
                  ))}
                  <TableCell>
                    <span className="flex flex-col gap-[2px]" aria-hidden="true">
                      {(["a", "b"] as const).map((side) => (
                        <span key={side} className="relative h-[5px]">
                          <span className={cn("absolute inset-y-0 left-0", side === "a" ? "bg-viz-in" : "bg-viz-out")} style={{ width: max && m[side] ? `max(2px, ${((m[side] ?? 0) / max) * 100}%)` : 0 }} />
                        </span>
                      ))}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">Stronger ink = better of the two where there is a better (more done, less time, fewer reopens)</p>

      <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Resolved per {PERIOD_ONE[period]}</h3>
      <Legend
        items={[
          { label: a.name, className: "bg-viz-in" },
          { label: b.name, className: "bg-viz-out" },
        ]}
      />
      <ColumnChart
        buckets={buckets}
        series={[
          { key: "a", label: a.name, className: "bg-viz-in", value: (bk) => per(a, bk)?.resolved },
          { key: "b", label: b.name, className: "bg-viz-out", value: (bk) => per(b, bk)?.resolved },
        ]}
        extra={(bk) => (
          <span className="mt-1.5 block border-t border-hr-line pt-1.5 text-[11px] tabular-nums text-hr-ink-3">
            median work {fmtDays(per(a, bk)?.cycleMedian)} vs {fmtDays(per(b, bk)?.cycleMedian)}
          </span>
        )}
      />

      <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Picked up and done in the same {PERIOD_ONE[period]}</h3>
      <ColumnChart
        buckets={buckets}
        height={160}
        series={[
          { key: "a", label: a.name, className: "bg-viz-in", value: (bk) => per(a, bk)?.sameBucket },
          { key: "b", label: b.name, className: "bg-viz-out", value: (bk) => per(b, bk)?.sameBucket },
        ]}
        extra={(bk) => (
          <span className="mt-1.5 block border-t border-hr-line pt-1.5 text-[11px] tabular-nums text-hr-ink-3">
            picked up {per(a, bk)?.started ?? 0} vs {per(b, bk)?.started ?? 0}
          </span>
        )}
      />

      <div className="mt-10 grid gap-x-14 gap-y-10 2xl:grid-cols-2">
        <BarList title={`${a.name} · banks`} rows={a.banks} />
        <BarList title={`${b.name} · banks`} rows={b.banks} />
        <BarList title={`${a.name} · incident type`} rows={a.incidents} />
        <BarList title={`${b.name} · incident type`} rows={b.incidents} />
      </div>
    </div>
  );
}

function BodySkeleton() {
  return (
    <div className="mt-12 space-y-3" aria-busy="true">
      <Skeleton className="mb-8 h-10 w-72" />
      <div className="flex h-[220px] items-end gap-[6px]">
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="flex-1" style={{ height: `${30 + ((i * 37) % 60)}%` }} />
        ))}
      </div>
    </div>
  );
}

function RailStatsSkeleton({ n }: { n: number }) {
  return (
    <div className="grid grid-cols-2 gap-px bg-hr-line">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="bg-hr-panel px-3 py-3">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-2 h-[22px] w-14" />
          <Skeleton className="mt-2 h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

/** Page header shared by the stats and their loading skeleton. */
function TeamStatsFrame({ toolbar, aside, sections, children }: { toolbar?: React.ReactNode; aside?: React.ReactNode; sections?: { id: string; label: string }[]; children: React.ReactNode }) {
  return (
    <Page
      eyebrow="Jira · whole team"
      title="Team stats"
      description="Every ticket in Jira: how many come in and get resolved, who resolves them (tech owner), how often they are reopened and where the time goes."
      toolbar={toolbar}
      aside={aside}
      sections={sections}
      sectionsLabel="Team stats"
    >
      {children}
    </Page>
  );
}

function TeamStatsSkeleton() {
  return (
    <div aria-busy="true">
      <TeamStatsFrame
        toolbar={<Skeleton className="h-[30px] w-80" />}
        aside={
          <div className="border border-hr-line-strong/70">
            <RailStatsSkeleton n={6} />
          </div>
        }
      >
        <BodySkeleton />
      </TeamStatsFrame>
    </div>
  );
}
