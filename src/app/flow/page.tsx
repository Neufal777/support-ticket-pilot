"use client";

import { useCallback, useEffect, useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ChevronDown, X } from "lucide-react";
import { FinishHistogram, fmtDay, HeatGrid, HeatKey, Legend, WeeklyBars, type Cell } from "@/components/flow-charts";
import { Page, RailCard, RailNote, Section, ToolbarLabel } from "@/components/page-shell";
import { Empty, Tile } from "@/components/stat-kit";
import { Pulse, Sq } from "@/components/status";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { HEAT_PERIODS, WINDOW_WEEKS, type FlowTicket, type Forecast, type HeatPeriod, type HeatRows, type Heatmap, type MonteCarlo, type Scope, type Who } from "@/lib/flow";
import { cn } from "@/lib/utils";

type Sync = { running: boolean; fetched: number; total?: number; error?: string; syncedAt?: string; records: number; configured: boolean };
type Query = { types: string[]; who: Who; scope: Scope; weeks: number; rows: HeatRows; period: HeatPeriod };
type Response = { sync: Sync; browseUrl: string; me: string | null; types: { name: string; n: number }[]; query: Query; forecast: Forecast | null; heatmap: Heatmap | null };

const REFRESH_MS = 5 * 60_000;
const TOP_ROWS = 25;
const CHIPS = 6;
const pct = (x?: number) => (x === undefined ? "—" : `${Math.round(x * 100)}%`);
const days = (d?: number) => (d === undefined ? "> 1 yr" : `${d}d`);
const one = (x: number) => (Math.abs(x) >= 10 ? Math.round(x) : Math.round(x * 10) / 10);

function Toggle<T extends string | number>({ value, options, onChange, label }: { value: T; options: { id: T; label: string; disabled?: boolean; title?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex border border-hr-line" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          aria-pressed={value === o.id}
          disabled={o.disabled}
          title={o.title}
          onClick={() => onChange(o.id)}
          className={cn(
            "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust disabled:opacity-40",
            value === o.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const chipCls = (on: boolean) =>
  cn(
    "inline-flex h-[30px] items-center gap-2 border px-3 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
    on ? "border-hr-ink-strong bg-hr-ink-strong text-hr-surface" : "border-hr-line text-hr-ink-3 hover:text-hr-ink-strong",
  );

/** The forecast in one plain sentence. */
function Verdict({ f }: { f: Forecast }) {
  const net = f.perWeek.net;
  if (!f.backlog) return <>The backlog is empty.</>;
  if (net >= 0)
    return (
      <>
        At this pace it does not empty: on average {net > 0 ? <>{one(net)} more come in than go out per week</> : <>as many come in as go out each week</>}.
      </>
    );
  if (f.mc.p50 === undefined) return <>At the current pace it takes more than a year to empty.</>;
  return (
    <>
      At the current pace the backlog empties in about {f.mc.p50} days <span className="text-hr-ink-3">({fmtDay(f.dates.p50)}; 85% of runs by {fmtDay(f.dates.p85)})</span>.
    </>
  );
}

function within(mc: MonteCarlo, d: 30 | 60 | 90) {
  return mc.within[`d${d}`];
}

export default function FlowPage() {
  const [types, setTypes] = useState<string[] | null>(null);
  const [who, setWho] = useState<Who>("team");
  const [scope, setScope] = useState<Scope>("all");
  const [weeks, setWeeks] = useState<number>(8);
  const [rows, setRows] = useState<HeatRows>("bank");
  const [period, setPeriod] = useState<HeatPeriod>("quarter");
  const [showAll, setShowAll] = useState(false);
  const [cell, setCell] = useState<Cell | undefined>();
  const [cellTickets, setCellTickets] = useState<FlowTicket[] | null>(null);
  const [data, setData] = useState<Response | null>(null);

  const params = useCallback(() => {
    const q = new URLSearchParams({ who, scope, weeks: String(weeks), rows, period });
    if (types) q.set("types", types.join(","));
    return q;
  }, [types, who, scope, weeks, rows, period]);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/flow?${params()}`, { cache: "no-store" });
      const d = (await r.json()) as Response;
      setData(d);
      if (!types) setTypes(d.query.types);
    } catch {
      /* keep the last good data */
    }
  }, [params, types]);

  useEffect(() => {
    void load();
  }, [load]);

  const firstRead = Boolean(data?.sync.running && !data.forecast);
  useEffect(() => {
    // Every 5 minutes; faster only while the very first Jira read is filling the history.
    const id = setInterval(load, firstRead ? 5000 : REFRESH_MS);
    return () => clearInterval(id);
  }, [load, firstRead]);

  // The heatmap changed shape: forget the selected cell.
  useEffect(() => {
    setCell(undefined);
    setShowAll(false);
  }, [types, who, rows, period]);

  useEffect(() => {
    if (!cell) return setCellTickets(null);
    let live = true;
    setCellTickets(null);
    const q = params();
    q.set("row", cell.row);
    q.set("col", cell.col);
    fetch(`/api/flow?${q}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { tickets: FlowTicket[] }) => live && setCellTickets(d.tickets))
      .catch(() => live && setCellTickets([]));
    return () => {
      live = false;
    };
  }, [cell, params]);

  if (!data) return <FlowSkeleton />;

  const { sync, forecast: f, heatmap: h, me } = data;
  const browse = data.browseUrl;
  const typeLabel = !types?.length ? "All types" : types.length <= 2 ? types.join(", ") : `${types.length} types`;
  const toggleType = (name: string) => setTypes((cur) => (cur?.includes(name) ? cur.filter((x) => x !== name) : [...(cur ?? []), name]));
  const chips = data.types.slice(0, CHIPS);
  const more = data.types.slice(CHIPS);
  const moreOn = more.filter((t) => types?.includes(t.name)).length;
  const whoLabel = who === "me" ? (me ?? "Only me") : "Team";
  const rowLabel = rows === "bank" ? "Bank" : "Client";
  const periodLabel = HEAT_PERIODS.find((p) => p.id === period)!.label.toLowerCase();
  const cellLabel = cell && [cell.row === "*" ? `Every ${rows}` : cell.row, cell.col === "*" ? "every incident type" : cell.col].join(" × ");

  return (
    <Page
      eyebrow="Jira · backlog flow"
      title="Flow"
      description="When the open tickets run out at the pace of the last weeks, and which banks and clients they keep coming from."
      aside={
        <RailCard
          label="Flow"
          title={
            <>
              {typeLabel} · {whoLabel}
            </>
          }
          meta={<span className="font-mono text-[10px] uppercase tracking-[0.04em]">last {weeks} weeks</span>}
        >
          {f ? (
            <div className="grid grid-cols-2 gap-px bg-hr-line">
              <Tile label={scope === "actionable" ? "Actionable backlog" : "Open now"} value={String(f.backlog)} note={scope === "actionable" ? `${f.waitingOnOthers} more wait on others` : `${f.byStatus.find((s) => /waiting for customer/i.test(s.status))?.n ?? 0} waiting for customer`} />
              <Tile label="Empty by, 85% sure" value={days(f.mc.p85)} note={f.mc.p85 === undefined ? `${pct(f.mc.never / f.mc.runs)} of runs never empty in a year` : fmtDay(f.dates.p85)} />
              <Tile label="In / out per week" value={`${one(f.perWeek.created)} / ${one(f.perWeek.resolved)}`} note={`net ${f.perWeek.net > 0 ? "+" : ""}${one(f.perWeek.net)} per week`} />
              <Tile label="Empty within 90 days" value={pct(f.mc.within.d90)} note={`${pct(f.mc.within.d30)} within 30 · ${pct(f.mc.within.d60)} within 60`} />
            </div>
          ) : (
            <RailTileSkeletons />
          )}
          <RailNote>
            {sync.running ? (
              <span className="inline-flex items-center gap-2">
                <Pulse /> Reading Jira {sync.fetched.toLocaleString()}
                {sync.total ? ` / ${sync.total.toLocaleString()}` : ""}
              </span>
            ) : sync.error ? (
              <span className="inline-flex items-center gap-2 text-hr-alert" title={sync.error}>
                <Sq className="bg-hr-alert" /> Sync failed
              </span>
            ) : sync.syncedAt ? (
              <span title="Same history as Team stats · this page refreshes every 5 minutes">
                {sync.records.toLocaleString()} tickets · synced {formatDistanceToNowStrict(new Date(sync.syncedAt))} ago
              </span>
            ) : (
              <span>Same history as Team stats</span>
            )}
          </RailNote>
        </RailCard>
      }
      toolbar={
        <>
          <ToolbarLabel>Type</ToolbarLabel>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Issue types">
            <button type="button" aria-pressed={!types?.length} onClick={() => setTypes([])} className={chipCls(!types?.length)}>
              All
            </button>
            {chips.map((t) => (
              <button key={t.name} type="button" aria-pressed={Boolean(types?.includes(t.name))} onClick={() => toggleType(t.name)} className={chipCls(Boolean(types?.includes(t.name)))}>
                {t.name}
                <span className="tabular-nums opacity-60">{t.n.toLocaleString()}</span>
              </button>
            ))}
            {more.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={chipCls(moreOn > 0)}>
                    More{moreOn ? ` · ${moreOn}` : ""} <ChevronDown className="size-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-h-[60vh] w-64 overflow-y-auto">
                  {more.map((t) => (
                    <DropdownMenuCheckboxItem key={t.name} checked={Boolean(types?.includes(t.name))} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggleType(t.name)}>
                      <span className="flex-1 truncate">{t.name}</span>
                      <span className="font-mono text-[10px] tabular-nums text-hr-ink-4">{t.n}</span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>

          <span className="flex items-center gap-3">
            <ToolbarLabel>Whose</ToolbarLabel>
            <Toggle
              label="Whose tickets"
              value={who}
              onChange={setWho}
              options={[
                { id: "team", label: "Team" },
                { id: "me", label: "Only me", disabled: !me, title: me ? `Tech owner or assignee is ${me}` : "Jira user unknown (check the Jira settings)" },
              ]}
            />
          </span>
        </>
      }
    >
      {!sync.configured ? (
        <Empty>Add the Jira email and API token in Settings to read the team history.</Empty>
      ) : !f || !h ? (
        <Empty>
            Reading the whole Jira history for the first time ({sync.fetched.toLocaleString()}
            {sync.total ? ` of ${sync.total.toLocaleString()}` : ""} tickets). The forecast appears as soon as it finishes.
        </Empty>
      ) : (
        <>
          <Section id="forecast" n={1} title="When the backlog empties" sub={`Monte Carlo · ${f.mc.runs.toLocaleString()} runs replaying the days of the last ${weeks} weeks · ${typeLabel} · ${whoLabel}`}>
            <div className="mb-8 flex flex-wrap items-center gap-3">
              <Toggle
                label="Backlog scope"
                value={scope}
                onChange={setScope}
                options={[
                  { id: "all", label: "All open", title: "Every ticket not Done / Canceled (Waiting for customer included)" },
                  { id: "actionable", label: "Actionable", title: "Leaves out Waiting for customer, Waiting for Finance, 2FA and INFO REQUEST" },
                ]}
              />
              <Toggle label="History window" value={weeks} onChange={setWeeks} options={WINDOW_WEEKS.map((w) => ({ id: w, label: `${w} weeks` }))} />
            </div>

            <p className="mb-10 max-w-[40ch] text-balance text-[24px] leading-[1.25] text-hr-ink-strong md:text-[30px]">
              <Verdict f={f} />
            </p>

            <div className="mb-14 grid grid-cols-2 gap-px border border-hr-line bg-hr-line 2xl:grid-cols-4">
              <Tile label="Half of the runs (p50)" value={days(f.mc.p50)} note={f.dates.p50 ? fmtDay(f.dates.p50) : "not within a year"} />
              <Tile label="85% of the runs (p85)" value={days(f.mc.p85)} note={f.dates.p85 ? fmtDay(f.dates.p85) : "not within a year"} />
              <Tile label="95% of the runs (p95)" value={days(f.mc.p95)} note={f.dates.p95 ? fmtDay(f.dates.p95) : "not within a year"} />
              <Tile label="Never empty within a year" value={pct(f.mc.never / f.mc.runs)} note={`${f.mc.never.toLocaleString()} of ${f.mc.runs.toLocaleString()} runs`} />
              {([30, 60, 90] as const).map((d) => (
                <Tile key={d} label={`Empty within ${d} days`} value={pct(within(f.mc, d))} note={`by ${fmtDay(format(new Date(new Date(`${f.today}T00:00:00`).getTime() + d * 86_400_000), "yyyy-MM-dd"), "dd MMM")}`} />
              ))}
              <Tile label="Lower bound · no new tickets" value={days(f.throughput.p50)} note={`throughput only · p85 ${days(f.throughput.p85)} · p95 ${days(f.throughput.p95)}`} />
            </div>

            <h3 className="hr-eyebrow mb-4 text-[11px]">Day the backlog reaches zero · share of runs</h3>
            <Legend
              items={[
                { label: "Runs that empty on that day", className: "bg-viz-out" },
                { label: "p50 / p85 / p95", className: "h-2.5 w-px bg-hr-rust" },
                ...(f.mc.never ? [{ label: "Still open after a year", className: "bg-hr-ink-3" }] : []),
              ]}
            />
            <FinishHistogram mc={f.mc} today={f.today} />
            <p className="mt-4 max-w-[90ch] font-mono text-[10px] uppercase leading-[1.6] tracking-[0.04em] text-hr-ink-4">
              Each simulated day replays one random day of {fmtDay(f.window.from, "dd MMM")} – {fmtDay(f.window.to, "dd MMM")} (tickets created and closed that day together, weekends included) until the backlog of {f.backlog} reaches zero or a year
              passes · closed = Done or Canceled · the lower bound replays only the closures
            </p>

            <h3 className="hr-eyebrow mb-4 mt-14 text-[11px]">In and out per week · the history the simulation draws from</h3>
            <Legend
              items={[
                { label: `Came in · ${one(f.perWeek.created)} a week`, className: "bg-viz-in" },
                { label: `Went out (Done or Canceled) · ${one(f.perWeek.resolved)} a week`, className: "bg-viz-out" },
              ]}
            />
            <WeeklyBars weeks={f.weeks} />

            {f.byStatus.length > 0 && (
              <>
                <h3 className="hr-eyebrow mb-4 mt-14 text-[11px]">What is in the backlog now</h3>
                <ul className="flex flex-wrap gap-px border border-hr-line bg-hr-line">
                  {f.byStatus.map((s) => (
                    <li key={s.status} className="flex min-w-[180px] flex-1 items-baseline justify-between gap-3 bg-hr-panel px-4 py-3">
                      <span className="truncate text-[12px] text-hr-ink-2">{s.status}</span>
                      <span className="font-mono text-[15px] tabular-nums text-hr-ink-strong">{s.n}</span>
                    </li>
                  ))}
                </ul>
                {scope === "actionable" && f.waitingOnOthers > 0 && (
                  <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">
                    {f.waitingOnOthers} open tickets waiting on others are left out · the in/out history is the same for both scopes
                  </p>
                )}
              </>
            )}
          </Section>

          <Section id="sources" n={2} title="Where tickets come from" sub={`Tickets created in the last ${periodLabel === "all" ? "whole history" : periodLabel} · ${rowLabel.toLowerCase()} × incident type · click a cell for its tickets`}>
            <div className="mb-6 flex flex-wrap items-center gap-3">
              <Toggle
                label="Rows"
                value={rows}
                onChange={setRows}
                options={[
                  { id: "bank", label: "Bank" },
                  { id: "client", label: "Client" },
                ]}
              />
              <Toggle label="Period" value={period} onChange={setPeriod} options={HEAT_PERIODS.map((p) => ({ id: p.id, label: p.label }))} />
              {h.max > 0 && (
                <span className="ml-auto">
                  <HeatKey max={h.max} />
                </span>
              )}
            </div>

            {!h.rows.length ? (
              <Empty>No tickets created in this period.</Empty>
            ) : (
              <>
                <HeatGrid heat={h} limit={showAll ? undefined : TOP_ROWS} selected={cell} onSelect={(c) => setCell((cur) => (cur?.row === c.row && cur?.col === c.col ? undefined : c))} rowLabel={rowLabel} />
                <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
                  {h.rows.length > TOP_ROWS && (
                    <button type="button" onClick={() => setShowAll((x) => !x)} className="group font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-2 hover:text-hr-ink-strong">
                      <span className="hr-underline">{showAll ? `Top ${TOP_ROWS} only` : `Show all ${h.rows.length} ${rows === "bank" ? "banks" : "clients"}`}</span>
                    </button>
                  )}
                  <span className="font-mono text-[10px] uppercase leading-[1.6] tracking-[0.04em] text-hr-ink-4">
                    {h.total.toLocaleString()} tickets{h.since ? ` since ${fmtDay(h.since, "dd MMM yyyy")}` : ""} · a ticket with two incident types counts in both columns, once in the total · reopen = share reopened at least once,{" "}
                    <Sq className="mx-0.5 bg-hr-alert align-middle" /> ≥ 25% (4+ tickets): worth a driver refactor
                    {rows === "bank" ? " · bank = the summary's [bracket], else the Bank field" : ""}
                  </span>
                </div>

                {cell && (
                  <div className="mt-10">
                    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                      <h3 className="text-[20px] leading-tight text-hr-ink-strong">
                        {cellLabel}
                        <span className="ml-3 font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-3">{cellTickets ? `${cellTickets.length} tickets` : "loading"}</span>
                      </h3>
                      <button type="button" onClick={() => setCell(undefined)} className="inline-flex h-[30px] items-center gap-2 border border-hr-line px-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
                        Close <X className="size-3" />
                      </button>
                    </div>
                    {!cellTickets ? (
                      <SkeletonLines lines={4} />
                    ) : !cellTickets.length ? (
                      <Empty>No tickets.</Empty>
                    ) : (
                      <div className="max-h-[60vh] overflow-auto border border-hr-line">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Ticket</TableHead>
                              <TableHead>Summary</TableHead>
                              <TableHead>Status</TableHead>
                              <TableHead className="text-right">Reopened</TableHead>
                              <TableHead className="text-right">Created</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {cellTickets.map((t) => (
                              <TableRow key={t.key}>
                                <TableCell>
                                  <a href={`${browse}${t.key}`} target="_blank" rel="noreferrer" className="font-mono text-xs underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                                    {t.key}
                                  </a>
                                </TableCell>
                                <TableCell className="max-w-[420px] truncate text-xs" title={t.summary}>
                                  {t.summary}
                                </TableCell>
                                <TableCell className={cn("whitespace-nowrap text-xs", !t.open && "text-hr-ink-3")}>{t.status}</TableCell>
                                <TableCell className="text-right font-mono text-xs tabular-nums">{t.reopens ? `${t.reopens}×` : "—"}</TableCell>
                                <TableCell className="whitespace-nowrap text-right font-mono text-xs tabular-nums">{format(new Date(t.created), "dd MMM yy")}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </Section>
        </>
      )}
    </Page>
  );
}

function RailTileSkeletons() {
  return (
    <div className="grid grid-cols-2 gap-px bg-hr-line">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="bg-hr-panel px-5 py-5">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-3 h-8 w-16" />
          <Skeleton className="mt-3 h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

function FlowSkeleton() {
  return (
    <Page
      eyebrow="Jira · backlog flow"
      title="Flow"
      description="When the open tickets run out at the pace of the last weeks, and which banks and clients they keep coming from."
      aside={
        <RailCard label="Flow" title="—">
          <RailTileSkeletons />
        </RailCard>
      }
    >
      <div aria-busy="true">
        <Skeleton className="h-7 w-72" />
        <div className="mt-10 flex h-[200px] items-end gap-[2px]">
          {Array.from({ length: 40 }, (_, i) => (
            <Skeleton key={i} className="flex-1" style={{ height: `${10 + Math.round(80 * Math.exp(-(((i - 14) / 8) ** 2)))}%` }} />
          ))}
        </div>
      </div>
    </Page>
  );
}
