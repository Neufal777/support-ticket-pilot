"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Bot, Copy, Download, Loader2, RefreshCw, UserMinus, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Page, RailCard, RailNote, RailStats, Section } from "@/components/page-shell";
import { Empty, Tile, useTip, ViewToggle } from "@/components/stat-kit";
import { Pulse, Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { GRAINS, RANGES, type Breakdown, type CareerPoint, type Grain, type Outcome, type Performance, type PerfTicket, type RangeId, type TeamCareer, type TeamMember, type TrendBucket } from "@/lib/performance";
import { fmtDays } from "@/lib/team-stats";
import { cn } from "@/lib/utils";

type Sync = { running: boolean; fetched: number; total?: number; error?: string; syncedAt?: string; fullAt?: string; records: number; configured: boolean; syncMinutes: number; jql: string };
type Response = {
  sync: Sync;
  browseUrl: string;
  me?: string;
  types: { name: string; n: number }[];
  query: { person: string; range: RangeId; grain: Grain; types: string[] };
  perf: Performance | null;
};

const SECTIONS = [
  { id: "case", label: "The case" },
  { id: "progress", label: "Progress" },
  { id: "career", label: "Career" },
  { id: "calendar", label: "Activity" },
  { id: "team", label: "Vs the team" },
  { id: "scope", label: "Scope" },
  { id: "backlog", label: "Backlog cleared" },
  { id: "tickets", label: "Tickets" },
] as const;

const pct = (x?: number) => (x === undefined || !Number.isFinite(x) ? "—" : `${Math.round(x * 100)}%`);
const one = (x?: number) => (x === undefined || !Number.isFinite(x) ? "—" : x >= 10 ? String(Math.round(x)) : x.toFixed(1));
const times = (a?: number, b?: number) => (a === undefined || !b ? undefined : a / b);
const growth = (a: number, b: number) => (b ? (a - b) / b : undefined);
const signed = (x?: number) => (x === undefined ? "—" : `${x > 0 ? "+" : ""}${Math.round(x * 100)}%`);

const OUTCOME: Record<Outcome, { label: string; className: string }> = {
  done: { label: "Done", className: "bg-viz-out" },
  cancelled: { label: "Cancelled", className: "bg-viz-4" },
  waiting: { label: "Waiting for customer", className: "bg-hr-rust" },
  open: { label: "Open", className: "bg-hr-ink-strong" },
};

/** Change vs the previous window of the same length. */
function Delta({ now, before, invert, kind = "count" }: { now?: number; before?: number; invert?: boolean; kind?: "count" | "time" | "rate" }) {
  if (now === undefined || before === undefined || (!before && kind !== "rate")) return null;
  const diff = kind === "rate" ? (now - before) * 100 : ((now - before) / before) * 100;
  if (Math.abs(diff) < 1) return <span className="font-mono text-[11px] tracking-normal text-hr-ink-3">=</span>;
  const better = invert ? diff < 0 : diff > 0;
  return (
    <span className={cn("font-mono text-[11px] tracking-normal", better ? "text-hr-success" : "text-hr-alert")} title={better ? "Better than the window before" : "Worse than the window before"}>
      {diff > 0 ? "▲" : "▼"} {Math.abs(Math.round(diff))}
      {kind === "rate" ? "pt" : "%"}
    </span>
  );
}

function niceTicks(max: number) {
  if (max <= 0) return { top: 1, ticks: [0, 1] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

function Legend({ items }: { items: { label: string; className: string; line?: boolean }[] }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legend">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2">
          <span aria-hidden="true" className={cn("inline-block w-4", i.line ? "h-[2px]" : "h-2.5", i.className)} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

function Axis({ ticks, top, height, fmt }: { ticks: number[]; top: number; height: number; fmt: (v: number) => string }) {
  return (
    <div className="relative" style={{ height }} aria-hidden="true">
      {ticks.map((t) => (
        <span key={t} className="absolute right-0 font-mono text-[10px] tabular-nums text-hr-ink-4" style={{ bottom: `${(t / top) * 100}%`, transform: "translateY(50%)" }}>
          {fmt(t)}
        </span>
      ))}
    </div>
  );
}

function Grid({ ticks, top }: { ticks: number[]; top: number }) {
  return (
    <>
      {ticks.map((t) => (
        <span key={t} aria-hidden="true" className={cn("absolute inset-x-0 h-px", t === 0 ? "bg-hr-line-strong" : "bg-hr-line/60")} style={{ bottom: `${(t / top) * 100}%` }} />
      ))}
    </>
  );
}

function XLabels({ labels }: { labels: string[] }) {
  const every = Math.ceil(labels.length / 9);
  return (
    <div className="ml-[48px] mt-2 flex gap-[6px]" aria-hidden="true">
      {labels.map((l, i) => (
        <span key={i} className="min-w-0 flex-1 truncate text-center font-mono text-[10px] text-hr-ink-4">
          {i % every === 0 || i === labels.length - 1 ? l : ""}
        </span>
      ))}
    </div>
  );
}

/** My Done (and cancelled) per bucket, with the team median and the top teammate marked on each column. */
function TrendColumns({ rows, height = 240 }: { rows: TrendBucket[]; height?: number }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(0, ...rows.map((b) => Math.max(b.done + b.cancelled, b.teamTop ?? 0)));
  const { top, ticks } = niceTicks(max);
  const last = rows.length - 1;
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-2">
        <Axis ticks={ticks} top={top} height={height} fmt={(v) => String(Math.round(v))} />
        <div className="relative" style={{ height }}>
          <Grid ticks={ticks} top={top} />
          <ol className="absolute inset-0 flex items-end gap-[6px]">
            {rows.map((b, i) => {
              const body = (
                <>
                  <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{b.title}</span>
                  <Row k="Done" v={String(b.done)} c="bg-viz-out" />
                  <Row k="Cancelled" v={String(b.cancelled)} c="bg-viz-4" />
                  <Row k="Team median" v={one(b.teamMedian)} c="bg-hr-rust" />
                  <Row k="Top teammate" v={b.teamTop === undefined ? "—" : String(b.teamTop)} c="bg-hr-ink-3" />
                  <span className="mt-1.5 block border-t border-hr-line pt-1.5 text-[11px] tabular-nums text-hr-ink-3">
                    {b.rank ? `#${b.rank} of ${b.of}` : "no Done"} · {pct(b.share)} of the team&apos;s Done
                  </span>
                </>
              );
              return (
                <li
                  key={b.start}
                  tabIndex={0}
                  aria-label={`${b.title}: ${b.done} done, team median ${one(b.teamMedian)}`}
                  onMouseMove={(e) => show(e, body)}
                  onFocus={(e) => show(e, body)}
                  onBlur={hide}
                  className="relative flex h-full min-w-0 flex-1 flex-col justify-end outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
                >
                  <span className="mx-auto flex w-full max-w-[34px] flex-col justify-end">
                    {b.cancelled > 0 && <span className="w-full bg-viz-4" style={{ height: `${(b.cancelled / top) * height}px` }} />}
                    <span className="relative w-full bg-viz-out transition-[height] duration-700 ease-hr-soft" style={{ height: b.done ? `max(2px, ${(b.done / top) * height}px)` : 0 }}>
                      {i === last && b.done > 0 && <span className="absolute -top-[18px] left-1/2 -translate-x-1/2 font-mono text-[10px] tabular-nums text-hr-ink-2">{b.done}</span>}
                    </span>
                  </span>
                  {b.teamMedian !== undefined && <span aria-hidden="true" className="absolute inset-x-0 h-[2px] bg-hr-rust" style={{ bottom: `${(b.teamMedian / top) * 100}%` }} />}
                  {b.teamTop !== undefined && <span aria-hidden="true" className="absolute inset-x-[30%] h-px border-t border-dashed border-hr-ink-3" style={{ bottom: `${(b.teamTop / top) * 100}%` }} />}
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <XLabels labels={rows.map((r) => r.label)} />
      {node}
    </div>
  );
}

function Row({ k, v, c }: { k: string; v: string; c: string }) {
  return (
    <span className="mt-1 flex items-center gap-2 text-[13px] tabular-nums">
      <span aria-hidden="true" className={cn("inline-block size-2", c)} />
      <span className="text-hr-ink-3">{k}</span>
      <span className="ml-auto pl-3">{v}</span>
    </span>
  );
}

type Line = { key: string; label: string; stroke: string; dashed?: boolean; values: (number | undefined)[] };

/** Lines on one axis; hover a column for the values. */
function LineChart({ labels, titles, lines, height = 180, fmt, area }: { labels: string[]; titles: string[]; lines: Line[]; height?: number; fmt: (v: number) => string; area?: boolean }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(0, ...lines.flatMap((l) => l.values.filter((v): v is number => v !== undefined && Number.isFinite(v))));
  const { top, ticks } = niceTicks(max);
  const n = labels.length;
  const x = (i: number) => (n === 1 ? 500 : (i / (n - 1)) * 1000);
  const y = (v: number) => height - (v / top) * height;
  const path = (vals: (number | undefined)[]) => {
    let d = "";
    let pen = false;
    vals.forEach((v, i) => {
      if (v === undefined || !Number.isFinite(v)) return void (pen = false);
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
      pen = true;
    });
    return d;
  };
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <div className="grid grid-cols-[40px_minmax(0,1fr)] gap-2">
        <Axis ticks={ticks} top={top} height={height} fmt={fmt} />
        <div className="relative" style={{ height }}>
          <Grid ticks={ticks} top={top} />
          <svg viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
            {area && lines[0] && (
              <path d={`${path(lines[0].values)} L${x(n - 1)},${height} L${x(0)},${height} Z`} fill="var(--viz-out)" opacity={0.12} />
            )}
            {lines.map((l) => (
              <path key={l.key} d={path(l.values)} fill="none" stroke={l.stroke} strokeWidth={2} strokeDasharray={l.dashed ? "5 4" : undefined} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            ))}
          </svg>
          <ol className="absolute inset-0 flex">
            {labels.map((_, i) => {
              const body = (
                <>
                  <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{titles[i]}</span>
                  {lines.map((l) => (
                    <span key={l.key} className="mt-1 flex items-center gap-2 text-[13px] tabular-nums">
                      <span aria-hidden="true" className="inline-block h-[2px] w-3" style={{ background: l.stroke }} />
                      <span className="text-hr-ink-3">{l.label}</span>
                      <span className="ml-auto pl-3">{l.values[i] === undefined ? "—" : fmt(l.values[i]!)}</span>
                    </span>
                  ))}
                </>
              );
              return (
                <li
                  key={i}
                  tabIndex={0}
                  aria-label={`${titles[i]}: ${lines.map((l) => `${l.label} ${l.values[i] === undefined ? "none" : fmt(l.values[i]!)}`).join(", ")}`}
                  onMouseMove={(e) => show(e, body)}
                  onFocus={(e) => show(e, body)}
                  onBlur={hide}
                  className="h-full min-w-0 flex-1 outline-none hover:bg-hr-highlight/60 focus-visible:bg-hr-highlight/60"
                />
              );
            })}
          </ol>
        </div>
      </div>
      <div className="ml-[48px] mt-2 flex" aria-hidden="true">
        {labels.map((l, i) => (
          <span key={i} className="min-w-0 flex-1 truncate text-center font-mono text-[10px] text-hr-ink-4">
            {i % Math.ceil(n / 9) === 0 || i === n - 1 ? l : ""}
          </span>
        ))}
      </div>
      {node}
    </div>
  );
}

function BarList({ rows, title, total }: { rows: Breakdown[]; title: string; total?: number }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <div>
      <h3 className="hr-eyebrow mb-4 text-[11px]">{title}</h3>
      {!rows.length ? (
        <p className="text-[13px] text-hr-ink-3">Nothing in this window.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_3rem] items-center gap-3 text-[13px]">
              <span className="truncate text-hr-ink-2" title={r.name}>
                {r.name}
              </span>
              <span className="h-2.5 bg-hr-line/50">
                <span className="block h-full bg-viz-out" style={{ width: `${(r.n / max) * 100}%` }} />
              </span>
              <span className="text-right font-mono text-[12px] tabular-nums text-hr-ink-strong" title={total ? pct(r.n / total) : undefined}>
                {r.n}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Done per day over the last year, a column per week. */
function Calendar({ days }: { days: Performance["calendar"] }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(1, ...days.map((d) => d.n));
  const weeks: Performance["calendar"][] = [];
  days.forEach((d, i) => {
    if (i % 7 === 0) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  });
  const level = (n: number) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  const MIX = ["", "28%", "50%", "75%", "100%"];
  return (
    <div ref={box} className="relative overflow-x-auto" onMouseLeave={hide}>
      <div className="flex min-w-[680px] gap-[3px]">
        <div className="mr-1 grid grid-rows-7 gap-[3px] font-mono text-[9px] text-hr-ink-4" aria-hidden="true">
          {["Mon", "", "Wed", "", "Fri", "", ""].map((d, i) => (
            <span key={i} className="flex h-[12px] items-center">
              {d}
            </span>
          ))}
        </div>
        {weeks.map((w, wi) => (
          <div key={wi} className="grid grid-rows-7 gap-[3px]">
            {w.map((d) => (
              <span
                key={d.day}
                tabIndex={-1}
                onMouseMove={(e) => show(e, <span className="tabular-nums">{format(d.day, "EEE dd MMM yyyy")} · {d.n} done</span>)}
                className="block size-[12px] border border-hr-line/50"
                style={{ background: d.n ? `color-mix(in srgb, var(--viz-out) ${MIX[level(d.n)]}, transparent)` : undefined }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2 font-mono text-[10px] text-hr-ink-4" aria-hidden="true">
        Less
        {MIX.map((m, i) => (
          <span key={i} className="size-[12px] border border-hr-line/50" style={{ background: m ? `color-mix(in srgb, var(--viz-out) ${m}, transparent)` : undefined }} />
        ))}
        More · max {max} in a day
      </div>
      {node}
    </div>
  );
}

function KeyLink({ k, browse }: { k: string; browse: string }) {
  return (
    <a href={`${browse}${k}`} target="_blank" rel="noreferrer" className="font-mono text-xs text-hr-ink-strong underline-offset-2 hover:underline">
      {k}
    </a>
  );
}

function OutcomeChip({ o }: { o: Outcome }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-hr-ink-2">
      <span aria-hidden="true" className={cn("inline-block size-2", OUTCOME[o].className)} />
      {OUTCOME[o].label}
    </span>
  );
}

function TicketRows({ rows, browse, limit }: { rows: PerfTicket[]; browse: string; limit?: number }) {
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Ticket</TableHead>
            <TableHead>Summary</TableHead>
            <TableHead>Outcome</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Priority</TableHead>
            <TableHead>Bank / client</TableHead>
            <TableHead className="text-right">Created</TableHead>
            <TableHead className="text-right">Closed</TableHead>
            <TableHead className="text-right">Work time</TableHead>
            <TableHead className="text-right">Reopens</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(limit ? rows.slice(0, limit) : rows).map((r) => (
            <TableRow key={r.key}>
              <TableCell className="whitespace-nowrap">
                <KeyLink k={r.key} browse={browse} />
                {r.pilot && (
                  <span title="Worked with Ticket Pilot" className="ml-1.5 inline-flex align-middle text-hr-rust">
                    <Bot className="size-3.5" />
                  </span>
                )}
              </TableCell>
              <TableCell className="max-w-[28rem] truncate text-xs" title={r.summary}>
                {r.summary}
                {r.viaAssignee && <span className="ml-1.5 font-mono text-[10px] uppercase text-hr-ink-4" title="No tech owner set: credited through the assignee">assignee</span>}
              </TableCell>
              <TableCell>
                <OutcomeChip o={r.outcome} />
              </TableCell>
              <TableCell className="text-xs">{r.type}</TableCell>
              <TableCell className="text-xs">{r.priority ?? "—"}</TableCell>
              <TableCell className="max-w-[14rem] truncate text-xs" title={[...r.banks, r.client].filter(Boolean).join(" · ")}>
                {[...r.banks, r.client].filter(Boolean).join(" · ") || "—"}
              </TableCell>
              <TableCell className="whitespace-nowrap text-right font-mono text-xs tabular-nums">{format(new Date(r.created), "dd MMM yy")}</TableCell>
              <TableCell className="whitespace-nowrap text-right font-mono text-xs tabular-nums">{r.at && r.outcome !== "waiting" ? format(new Date(r.at), "dd MMM yy") : "—"}</TableCell>
              <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(r.cycleMs)}</TableCell>
              <TableCell className="text-right font-mono text-xs tabular-nums">{r.reopens || ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ------------------------------------------------------------------ summary text

function summaryLines(p: Performance, lang: "en" | "es") {
  const h = p.headline;
  const g = p.growth;
  const es = lang === "es";
  const win = es ? { "7d": "los últimos 7 días", "30d": "los últimos 30 días", "90d": "los últimos 90 días", "180d": "los últimos 6 meses", "365d": "los últimos 12 meses", all: "todo el histórico" }[p.window.range] : p.window.label.toLowerCase();
  const vsMedian = times(h.done, h.teamMedianDone);
  const trend = growth(g.last90PerMonth, g.prev90PerMonth);
  const yoy = growth(g.last90PerMonth, g.yearAgo90PerMonth);
  const lines: string[] = [];
  lines.push(
    es
      ? `En ${win} he resuelto ${h.done} tickets en Done (${one(h.perWeek)} por semana)${h.cancelled ? ` y cerrado ${h.cancelled} como cancelados` : ""}.`
      : `In ${win} I resolved ${h.done} tickets to Done (${one(h.perWeek)} per week)${h.cancelled ? ` and closed ${h.cancelled} as cancelled` : ""}.`,
  );
  if (h.rank)
    lines.push(
      es
        ? `Soy el nº ${h.rank} de ${h.of} tech owners del equipo, con el ${pct(h.share)} de todos los tickets resueltos${vsMedian ? ` (${one(vsMedian)}× la mediana del equipo, ${one(h.teamMedianDone)})` : ""}.`
        : `I rank #${h.rank} of ${h.of} tech owners, with ${pct(h.share)} of everything the team resolved${vsMedian ? ` (${one(vsMedian)}× the team median of ${one(h.teamMedianDone)})` : ""}.`,
    );
  if (trend !== undefined)
    lines.push(
      es
        ? `Ritmo: ${one(g.last90PerMonth)} tickets/mes en los últimos 90 días frente a ${one(g.prev90PerMonth)} en los 90 anteriores (${signed(trend)})${yoy !== undefined ? ` y ${one(g.yearAgo90PerMonth)} hace un año (${signed(yoy)})` : ""}.`
        : `Pace: ${one(g.last90PerMonth)} tickets/month over the last 90 days vs ${one(g.prev90PerMonth)} in the 90 before (${signed(trend)})${yoy !== undefined ? ` and ${one(g.yearAgo90PerMonth)} a year ago (${signed(yoy)})` : ""}.`,
    );
  if (h.cycleMedian !== undefined)
    lines.push(
      es
        ? `Tiempo mediano de trabajo (de cogerlo a Done): ${fmtDays(h.cycleMedian)} frente a ${fmtDays(h.teamMedianCycle)} del resto del equipo.`
        : `Median work time (picked up → Done): ${fmtDays(h.cycleMedian)} vs ${fmtDays(h.teamMedianCycle)} for the rest of the team.`,
    );
  if (h.reopenRate !== undefined)
    lines.push(
      es
        ? `Calidad: ${pct(h.firstTimeRight)} resueltos a la primera (reapertura ${pct(h.reopenRate)} frente a ${pct(h.teamReopenRate)} del equipo).`
        : `Quality: ${pct(h.firstTimeRight)} resolved first time (reopen rate ${pct(h.reopenRate)} vs ${pct(h.teamReopenRate)} for the team).`,
    );
  lines.push(
    es
      ? `Alcance: ${h.highPriority} tickets de prioridad alta, ${h.banks} bancos distintos y ${h.clients} clientes.`
      : `Scope: ${h.highPriority} high-priority tickets across ${h.banks} banks and ${h.clients} clients.`,
  );
  if (p.backlogCleared.length) lines.push(es ? `He cerrado ${p.backlogCleared.length} tickets con más de 90 días de antigüedad.` : `I closed ${p.backlogCleared.length} tickets that were over 90 days old.`);
  if (g.bestMonth) lines.push(es ? `Mejor mes: ${g.bestMonth.title} con ${g.bestMonth.done} tickets. Racha actual: ${p.streak.current} semanas seguidas resolviendo (máxima ${p.streak.longest}).` : `Best month: ${g.bestMonth.title} with ${g.bestMonth.done} tickets. Current streak: ${p.streak.current} weeks in a row with a ticket resolved (longest ${p.streak.longest}).`);
  return lines;
}

function toCsv(rows: PerfTicket[], browse: string) {
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["key", "url", "summary", "outcome", "status", "type", "priority", "banks", "client", "incidents", "created", "closed", "work_time_days", "time_to_resolve_days", "reopens", "ticket_pilot", "credited_via"];
  const body = rows.map((r) =>
    [
      r.key,
      `${browse}${r.key}`,
      r.summary,
      r.outcome,
      r.status,
      r.type,
      r.priority,
      r.banks.join(" | "),
      r.client,
      r.incidents.join(" | "),
      r.created,
      r.outcome === "done" || r.outcome === "cancelled" ? r.at : "",
      r.cycleMs === undefined ? "" : (r.cycleMs / 86_400_000).toFixed(2),
      r.ttrMs === undefined ? "" : (r.ttrMs / 86_400_000).toFixed(2),
      r.reopens,
      r.pilot ? "yes" : "",
      r.viaAssignee ? "assignee" : "tech owner",
    ]
      .map(esc)
      .join(","),
  );
  return [head.join(","), ...body].join("\n");
}

// ------------------------------------------------------------------ page

export default function PerformancePage() {
  const [range, setRange] = useState<RangeId>("90d");
  const [grain, setGrain] = useState<Grain>("month");
  const [person, setPerson] = useState<string | undefined>();
  const [types, setTypes] = useState<string[] | null>(null);
  const [data, setData] = useState<Response | null>(null);
  const [outcome, setOutcome] = useState<Outcome | "all">("all");
  const [search, setSearch] = useState("");
  const [teamView, setTeamView] = useState<"chart" | "table">("table");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ range, grain });
    if (person) q.set("person", person);
    if (types) q.set("types", types.join(","));
    try {
      const r = await fetch(`/api/performance?${q}`, { cache: "no-store" });
      const d = (await r.json()) as Response;
      setData(d);
      if (!types && d.perf) setTypes(d.query.types);
    } catch {
      /* keep the last good data */
    }
  }, [range, grain, person, types]);

  useEffect(() => {
    void load();
  }, [load]);

  const syncing = data?.sync.running;
  useEffect(() => {
    const id = setInterval(load, syncing ? 3000 : 120_000);
    return () => clearInterval(id);
  }, [load, syncing]);

  const p = data?.perf;
  const browse = data?.browseUrl ?? "";
  const counts = useMemo(() => {
    const c: Record<Outcome | "all", number> = { all: 0, done: 0, cancelled: 0, waiting: 0, open: 0 };
    for (const t of p?.tickets ?? []) {
      c.all++;
      c[t.outcome]++;
    }
    return c;
  }, [p]);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (p?.tickets ?? []).filter(
      (t) => (outcome === "all" || t.outcome === outcome) && (!s || `${t.key} ${t.summary} ${t.banks.join(" ")} ${t.client ?? ""}`.toLowerCase().includes(s)),
    );
  }, [p, outcome, search]);

  const syncNow = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/team-stats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ full: false }) });
      const d = await r.json();
      if (!d.ok) toast.error(d.message);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const setTech = async (name: string, tech: boolean | null) => {
    const r = await fetch("/api/performance", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, tech }) });
    if (!r.ok) return void toast.error("Could not save the team change");
    toast.success(tech === false ? `${name} left out of the technical team` : tech ? `${name} counted as technical` : `${name} back to the automatic rule`);
    await load();
  };

  const copySummary = async (lang: "en" | "es") => {
    if (!p) return;
    const head = lang === "es" ? `Resumen de rendimiento · ${p.person} · ${format(p.window.from, "dd/MM/yyyy")} – ${format(p.window.to, "dd/MM/yyyy")}` : `Performance summary · ${p.person} · ${format(p.window.from, "dd MMM yyyy")} – ${format(p.window.to, "dd MMM yyyy")}`;
    const text = [head, "", ...summaryLines(p, lang).map((l) => `- ${l}`)].join("\n");
    await navigator.clipboard.writeText(text);
    toast.success(lang === "es" ? "Resumen copiado" : "Summary copied");
  };

  const downloadCsv = () => {
    if (!p) return;
    const blob = new Blob([toCsv(p.tickets, browse)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `performance-${p.person.replace(/\W+/g, "-").toLowerCase()}-${p.window.range}-${format(Date.now(), "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!data) return <PerfSkeleton />;

  const sync = data.sync;
  const h = p?.headline;
  const isMe = !person || person === data.me;
  const who = data.query.person;
  const typeLabel = !types?.length ? "All types" : types.length <= 2 ? types.join(", ") : `${types.length} types`;
  const rangeDef = RANGES.find((r) => r.id === range)!;

  return (
    <Page
      eyebrow={
        <>
          Jira · {who || "—"}
          {p?.firstTicketAt && <span className="text-hr-ink-4">· since {format(new Date(p.firstTicketAt), "MMM yyyy")}</span>}
        </>
      }
      title="Performance review"
      description={
        <>
          {isMe ? "Every Jira ticket you resolved" : `Every Jira ticket ${who} resolved`} as tech owner — not only the ones Ticket Pilot worked — how the pace grew, and how it compares with the rest of the team.
        </>
      }
      toolbar={
        <>
          <div className="flex border border-hr-line" role="group" aria-label="Window">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                title={r.long}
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

          {p && (
            <Select
              value={who}
              onValueChange={(v) => {
                setPerson(v);
                setTypes(null);
              }}
            >
              <SelectTrigger size="sm" className="h-[30px] w-52 rounded-none font-mono text-[10px] uppercase tracking-[0.04em]" aria-label="Person">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-[60vh]">
                {p.people.map((n) => (
                  <SelectItem key={n} value={n}>
                    {n}
                    {n === data.me ? " (me)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="inline-flex h-[30px] items-center gap-2 border border-hr-line px-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-2 hover:text-hr-ink-strong">
                <span className="text-hr-ink-4">Type</span> {typeLabel}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-[60vh] w-64 overflow-y-auto">
              <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Issue types · default: the ones {isMe ? "you work" : "they work"} on</DropdownMenuLabel>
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

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={!p}>
                <Copy className="size-3" /> Copy summary
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => copySummary("es")}>Español</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => copySummary("en")}>English</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={!p} onClick={downloadCsv}>
            <Download className="size-3" /> CSV
          </Button>
        </>
      }
      aside={
        <RailCard label="Performance" title={rangeDef.long} meta={<span className="font-mono text-[10px] uppercase tracking-[0.04em]">{p ? `${format(p.window.from, "dd MMM yy")} – today` : ""}</span>}>
          {h ? (
            <RailStats
              items={[
                { label: "Resolved (Done)", value: <>{h.done} <Delta now={h.done} before={h.prev.done} /></>, note: `${h.prev.done} the window before · ${one(h.perWeek)} / week` },
                { label: "Cancelled · waiting", title: "Cancelled · waiting for customer", value: `${h.cancelled} · ${h.waiting}`, note: `${h.openNow} open now` },
                {
                  label: "Rank among tech owners",
                  value: (
                    <>
                      {h.rank ? `#${h.rank} / ${h.of}` : "—"}
                      {h.prev.rank && h.rank && h.prev.rank !== h.rank ? (
                        <span className={cn("ml-2 font-mono text-[11px] tracking-normal", h.rank < h.prev.rank ? "text-hr-success" : "text-hr-alert")} title={`#${h.prev.rank} the window before`}>
                          {h.rank < h.prev.rank ? "▲" : "▼"} {Math.abs(h.prev.rank - h.rank)}
                        </span>
                      ) : null}
                    </>
                  ),
                  note: `${pct(h.share)} of the team's Done${h.prev.rank ? ` · #${h.prev.rank} before` : ""}`,
                },
                {
                  label: "Vs the team median",
                  value: times(h.done, h.teamMedianDone) === undefined ? "—" : `${one(times(h.done, h.teamMedianDone))}×`,
                  note: `median ${one(h.teamMedianDone)} · top ${h.teamTopDone ?? "—"} · ${h.teamSize} technicians`,
                  title: `median ${one(h.teamMedianDone)} · top teammate ${h.teamTopDone ?? "—"} · ${h.teamSize} technicians`,
                },
                {
                  label: "Median work time",
                  value: <>{fmtDays(h.cycleMedian)} <Delta now={h.cycleMedian} before={h.prev.cycleMedian} invert kind="time" /></>,
                  note: `team ${fmtDays(h.teamMedianCycle)} · picked up → Done`,
                },
                {
                  label: "Resolved first time",
                  value: <>{pct(h.firstTimeRight)} <Delta now={h.reopenRate} before={h.prev.reopenRate} invert kind="rate" /></>,
                  note: `reopen rate ${pct(h.reopenRate)} · team ${pct(h.teamReopenRate)}`,
                },
              ]}
            />
          ) : (
            <RailStatsSkeleton />
          )}
          <RailNote>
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
              <span title={`Jira query: ${sync.jql} · refreshes every ${sync.syncMinutes} min`}>
                {sync.records.toLocaleString()} tickets · synced {formatDistanceToNowStrict(new Date(sync.syncedAt))} ago
              </span>
            ) : null}
            <Button variant="outline" size="sm" className="ml-auto h-[26px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={busy || sync.running || !sync.configured} onClick={syncNow}>
              {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Sync
            </Button>
          </RailNote>
        </RailCard>
      }
      sections={p ? SECTIONS.map((x) => ({ id: x.id, label: x.label, count: x.id === "tickets" ? counts.all : undefined })) : undefined}
      sectionsLabel="Performance sections"
    >
      {!sync.configured ? (
        <Empty>Add the Jira email and API token in Settings to read your history.</Empty>
      ) : !p ? (
        <Empty>
          Reading the whole Jira history for the first time ({sync.fetched.toLocaleString()}
          {sync.total ? ` of ${sync.total.toLocaleString()}` : ""} tickets). The review appears as soon as it finishes.
        </Empty>
      ) : (
        <>
          {/* 01 The case */}
          <Section id="case" n={1} title="The case in numbers" sub={`${rangeDef.long} · ${typeLabel} · ready to paste with “Copy summary”`}>
            <ol className="max-w-[72ch] space-y-3">
              {summaryLines(p, "en").map((l, i) => (
                <li key={i} className="flex items-start gap-3 text-[15px] leading-[1.6] text-hr-ink-2">
                  <Sq className="mt-[8px] shrink-0 bg-hr-rust" />
                  {l}
                </li>
              ))}
            </ol>
            <div className="mt-8 grid grid-cols-2 gap-px border border-hr-line bg-hr-line 2xl:grid-cols-4">
              <Tile label="High-priority Done" value={String(h!.highPriority)} note="Highest / High / Severity 1–3" />
              <Tile label="Banks touched" value={String(h!.banks)} note={`${h!.clients} clients`} />
              <Tile label="Within 7 days" value={pct(h!.within7d)} note={`median created → Done ${fmtDays(h!.ttrMedian)}`} />
              <Tile label="With Ticket Pilot" value={String(h!.pilot)} note={`${pct(h!.done ? h!.pilot / h!.done : undefined)} of the Done · the rest by hand`} />
            </div>
          </Section>

          {/* 02 Progress */}
          <Section
            id="progress"
            n={2}
            title="Progress"
            sub="Done per period vs the team · same horizon whatever window is picked above"
            actions={
                <div className="flex border border-hr-line" role="group" aria-label="Grain">
                  {GRAINS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={grain === g.id}
                      onClick={() => setGrain(g.id)}
                      className={cn("px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300", grain === g.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong")}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
            }
          >
            <Legend
              items={[
                { label: `${who} · Done`, className: "bg-viz-out" },
                { label: "Cancelled", className: "bg-viz-4" },
                { label: "Technical team median", className: "bg-hr-rust", line: true },
                { label: "Top teammate", className: "border-t border-dashed border-hr-ink-3", line: true },
              ]}
            />
            <TrendColumns rows={p.trend} />

            <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-10 2xl:grid-cols-2">
              <div>
                <h3 className="hr-eyebrow mb-4 text-[11px]">Share of the team&apos;s Done</h3>
                <LineChart labels={p.trend.map((b) => b.label)} titles={p.trend.map((b) => b.title)} area fmt={(v) => `${Math.round(v * 100)}%`} lines={[{ key: "share", label: "Share", stroke: "var(--viz-out)", values: p.trend.map((b) => b.share) }]} />
              </div>
              <div>
                <h3 className="hr-eyebrow mb-4 text-[11px]">Median work time · picked up → Done</h3>
                <LineChart
                  labels={p.trend.map((b) => b.label)}
                  titles={p.trend.map((b) => b.title)}
                  fmt={(v) => fmtDays(v)}
                  lines={[
                    { key: "me", label: who, stroke: "var(--viz-out)", values: p.trend.map((b) => b.cycleMedian) },
                    { key: "team", label: "Rest of the team", stroke: "var(--hr-rust)", dashed: true, values: p.trend.map((b) => b.teamCycleMedian) },
                  ]}
                />
              </div>
            </div>

            <h3 className="hr-eyebrow mb-4 mt-10 text-[11px]">Rank per period</h3>
            <div className="flex gap-[6px] pl-[48px]">
              {p.trend.map((b) => (
                <span
                  key={b.start}
                  title={`${b.title}: ${b.rank ? `#${b.rank} of ${b.of}` : "no Done"}`}
                  className={cn(
                    "flex h-9 min-w-0 flex-1 items-center justify-center border font-mono text-[11px] tabular-nums",
                    b.rank === 1 ? "border-hr-rust bg-hr-rust text-hr-surface" : b.rank && b.rank <= 3 ? "border-hr-line-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-4",
                  )}
                >
                  {b.rank ? `#${b.rank}` : "–"}
                </span>
              ))}
            </div>
          </Section>

          {/* 03 Career */}
          <Section id="career" n={3} title="Career" sub={`Every Done since ${p.firstTicketAt ? format(new Date(p.firstTicketAt), "MMMM yyyy") : "the first ticket"} · running total and per month`}>
            <div className="mb-10 grid grid-cols-2 gap-px border border-hr-line bg-hr-line md:grid-cols-3">
              <Tile label="Last 90 days" value={`${one(p.growth.last90PerMonth)} / mo`} delta={<Delta now={p.growth.last90PerMonth} before={p.growth.prev90PerMonth} />} note={`${one(p.growth.prev90PerMonth)} / mo the 90 days before`} />
              <Tile label="Vs a year ago" value={signed(growth(p.growth.last90PerMonth, p.growth.yearAgo90PerMonth))} note={`${one(p.growth.yearAgo90PerMonth)} / mo then`} />
              <Tile label="Lifetime average" value={`${one(p.growth.lifetimePerMonth)} / mo`} note={`${p.career.at(-1)?.cumulative ?? 0} Done in total`} />
              <Tile label="Best month" value={String(p.growth.bestMonth?.done ?? "—")} note={p.growth.bestMonth?.title} />
              <Tile label="Best week" value={String(p.growth.bestWeek?.done ?? "—")} note={p.growth.bestWeek?.title} />
              <Tile label="Weekly streak" value={`${p.streak.current} wk`} note={`weeks in a row with a Done · longest ${p.streak.longest}`} />
            </div>
            <h3 className="hr-eyebrow mb-4 text-[11px]">Running total</h3>
            <CareerChart rows={p.career} who={who} />
            <TeamCareerChart data={p.teamCareer} />
          </Section>

          {/* 04 Calendar */}
          <Section id="calendar" n={4} title="Activity" sub="Done per day over the last 12 months">
            <Calendar days={p.calendar} />
          </Section>

          {/* 05 Team */}
          <Section id="team" n={5} title="Vs the team" sub={`${rangeDef.long} · technical team only (tech owners) · ${typeLabel}`} actions={<ViewToggle view={teamView} onView={setTeamView} />}>
            {teamView === "table" ? (
              <div className="overflow-x-auto border border-hr-line">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-12">#</TableHead>
                      <TableHead>Tech owner</TableHead>
                      <TableHead className="text-right">Done</TableHead>
                      <TableHead className="text-right">Cancelled</TableHead>
                      <TableHead className="text-right">/ week</TableHead>
                      <TableHead className="text-right">Share</TableHead>
                      <TableHead className="text-right">Work time</TableHead>
                      <TableHead className="text-right">Created → Done</TableHead>
                      <TableHead className="text-right">Reopen rate</TableHead>
                      <TableHead className="text-right">High prio</TableHead>
                      <TableHead className="text-right">Banks</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {p.team.map((r) => (
                      <TableRow key={r.name} className={cn("group", r.me && "bg-hr-highlight")}>
                        <TableCell className="font-mono text-xs tabular-nums">{r.done ? r.rank : "—"}</TableCell>
                        <TableCell className={cn("text-xs", r.me && "font-medium text-hr-ink-strong")}>
                          <button type="button" className="text-left hover:underline" onClick={() => (setPerson(r.name), setTypes(null))} title="Open their review">
                            {r.name}
                          </button>
                          {r.me && <Sq className="ml-2 bg-hr-rust" />}
                          {!r.me && (
                            <button
                              type="button"
                              onClick={() => setTech(r.name, false)}
                              title="Not technical: leave them out of the team comparison"
                              aria-label={`Leave ${r.name} out of the technical team`}
                              className="ml-2 inline-flex align-middle text-hr-ink-4 opacity-0 transition-opacity hover:text-hr-alert focus-visible:opacity-100 group-hover:opacity-100"
                            >
                              <UserMinus className="size-3.5" />
                            </button>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{r.done}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{r.cancelled}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{one(r.perWeek)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{pct(r.share)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(r.cycleMedian)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDays(r.ttrMedian)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{pct(r.reopenRate)}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{r.highPriority}</TableCell>
                        <TableCell className="text-right font-mono text-xs tabular-nums">{r.banks}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <TeamBars rows={p.team} median={h!.teamMedianDone} />
            )}
            <NotCounted members={p.members} onSet={setTech} />
            <p className="mt-4 text-[12px] leading-[1.6] text-hr-ink-3">
              Technical team = people who resolve tickets as tech owner: 20+ Done as tech owner, or 5+ and more often as tech owner than only as assignee. Hover a row to take someone out; the list below
              puts them back. A ticket counts for its tech owner, or for its assignee when no tech owner is set. Backlog clean-ups — 5+ tickets moved straight to closed by one person within 15 minutes — count for nobody
              {h!.bulkExcluded ? ` (${h!.bulkExcluded} of ${who}'s in this window)` : ""}. Work time = from the first move into a work status to Done.
            </p>
          </Section>

          {/* 06 Scope */}
          <Section id="scope" n={6} title="Scope" sub={`What the Done tickets were about · ${rangeDef.long}`}>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-10 2xl:grid-cols-2">
              <BarList title="Banks" rows={p.banks} total={h!.done} />
              <BarList title="Clients" rows={p.clients} total={h!.done} />
              <BarList title="Incident type" rows={p.incidents} total={h!.done} />
              <BarList title="Priority" rows={p.priorities} total={h!.done} />
              <BarList title="Issue type (Done + cancelled)" rows={p.types} />
            </div>
          </Section>

          {/* 07 Backlog */}
          <Section id="backlog" n={7} title="Backlog cleared" sub="Done in the window, created more than 90 days before · oldest first">
            {p.backlogCleared.length ? <TicketRows rows={p.backlogCleared} browse={browse} /> : <Empty>No ticket older than 90 days was closed in this window.</Empty>}
          </Section>

          {/* 08 Tickets */}
          <Section id="tickets" n={8} title="Tickets" sub={`Closed in the window (${rangeDef.long.toLowerCase()}) plus everything still open or waiting for the customer`}>
            <div className="mb-5 flex flex-wrap items-center gap-3">
              <div className="flex border border-hr-line" role="group" aria-label="Outcome">
                {(["all", "done", "cancelled", "waiting", "open"] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    aria-pressed={outcome === o}
                    onClick={() => setOutcome(o)}
                    className={cn("px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300", outcome === o ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong")}
                  >
                    {o === "all" ? "All" : OUTCOME[o].label} <span className="tabular-nums opacity-70">{counts[o]}</span>
                  </button>
                ))}
              </div>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search key, summary, bank, client"
                className="h-[30px] w-72 border border-hr-line bg-transparent px-3 text-[12px] text-hr-ink-strong outline-none placeholder:text-hr-ink-4 focus:border-hr-ink-3"
              />
              <span className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-hr-ink-3">
                <Bot className="size-3.5 text-hr-rust" /> worked with Ticket Pilot
              </span>
            </div>
            {shown.length ? <TicketRows rows={shown} browse={browse} /> : <Empty>No tickets match.</Empty>}
          </Section>
        </>
      )}
    </Page>
  );
}

function CareerChart({ rows, who }: { rows: CareerPoint[]; who: string }) {
  if (!rows.length) return <Empty>No Done tickets yet.</Empty>;
  return (
    <>
      <LineChart labels={rows.map((r) => r.label)} titles={rows.map((r) => r.title)} area height={200} fmt={(v) => String(Math.round(v))} lines={[{ key: "cum", label: `${who} · total Done`, stroke: "var(--viz-out)", values: rows.map((r) => r.cumulative) }]} />
      <h3 className="hr-eyebrow mb-4 mt-12 text-[11px]">Done per month</h3>
      <LineChart labels={rows.map((r) => r.label)} titles={rows.map((r) => r.title)} height={140} fmt={(v) => String(Math.round(v))} lines={[{ key: "m", label: "Done", stroke: "var(--hr-rust)", values: rows.map((r) => r.done) }]} />
    </>
  );
}

/** Distinct hues, mid lightness so they read on the light and the dark theme. */
const PERSON_COLORS = ["#3a6ea5", "#c4743a", "#4f9a5b", "#b8455a", "#8a5cb8", "#c9a227", "#2f9c9c", "#d0679b", "#6b8e23", "#a0522d", "#5f7fd6", "#7a7a7a"];
const personColor = (i: number) => PERSON_COLORS[i] ?? `hsl(${(i * 137.5) % 360} 55% 52%)`;
const HIDDEN_KEY = "perf.teamCareer.hidden";

/** Every tech owner on one chart: Done per month or the running total, with people toggled on and off. */
function TeamCareerChart({ data }: { data: TeamCareer }) {
  const [mode, setMode] = useState<"cumulative" | "month">("cumulative");
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const save = (next: Set<string>) => {
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
    } catch {
      /* per-viewer convenience only */
    }
  };
  const toggle = (name: string) => {
    const next = new Set(hidden);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    save(next);
  };
  if (!data.people.length) return null;
  const colored = data.people.map((x, i) => ({ ...x, stroke: personColor(i) }));
  const shownPeople = colored.filter((x) => !hidden.has(x.name));
  const btn = (on: boolean) => cn("px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300", on ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong");
  return (
    <div className="mt-12">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h3 className="hr-eyebrow text-[11px]">Tech owners · {mode === "cumulative" ? "running total" : "Done per month"}</h3>
        <div className="ml-auto flex border border-hr-line" role="group" aria-label="Measure">
          <button type="button" aria-pressed={mode === "cumulative"} onClick={() => setMode("cumulative")} className={btn(mode === "cumulative")}>
            Cumulative
          </button>
          <button type="button" aria-pressed={mode === "month"} onClick={() => setMode("month")} className={btn(mode === "month")}>
            Per month
          </button>
        </div>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-1.5">
        {colored.map((x) => {
          const on = !hidden.has(x.name);
          return (
            <button
              key={x.name}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(x.name)}
              title={on ? `Hide ${x.name}` : `Show ${x.name}`}
              className={cn("inline-flex items-center gap-1.5 border px-2 py-1 text-[12px] transition-colors", on ? "border-hr-ink-3 text-hr-ink-strong" : "border-hr-line text-hr-ink-4 line-through")}
            >
              <span aria-hidden="true" className="inline-block size-2.5 rounded-full" style={{ background: on ? x.stroke : "transparent", border: `1.5px solid ${x.stroke}` }} />
              {x.name}
              {x.me && <Sq className="bg-hr-rust" />}
              <span className="font-mono text-[10px] tabular-nums text-hr-ink-4">{x.total}</span>
            </button>
          );
        })}
        <span className="mx-1 h-4 w-px bg-hr-line" aria-hidden="true" />
        <button type="button" onClick={() => save(new Set())} className="px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
          All
        </button>
        <button type="button" onClick={() => save(new Set(colored.map((x) => x.name)))} className="px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
          None
        </button>
        <button type="button" onClick={() => save(new Set(colored.slice(5).filter((x) => !x.me).map((x) => x.name)))} className="px-2 py-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
          Top 5
        </button>
      </div>
      {shownPeople.length ? (
        <LineChart
          labels={data.months.map((m) => m.label)}
          titles={data.months.map((m) => m.title)}
          height={260}
          fmt={(v) => String(Math.round(v))}
          lines={shownPeople.map((x) => ({ key: x.name, label: x.name, stroke: x.stroke, values: mode === "cumulative" ? x.cumulative : x.done }))}
        />
      ) : (
        <Empty>Pick someone above to draw their line.</Empty>
      )}
    </div>
  );
}

/** Who closed tickets in the window but is not compared: not technical (by the rule or by hand). Manual changes can be undone. */
function NotCounted({ members, onSet }: { members: TeamMember[]; onSet: (name: string, tech: boolean | null) => void }) {
  const out = members.filter((m) => !m.tech);
  const forced = members.filter((m) => m.tech && m.why === "include");
  if (!out.length && !forced.length) return null;
  return (
    <div className="mt-8">
      <h3 className="hr-eyebrow mb-3 text-[11px]">Not counted as technical team · closed tickets in this window</h3>
      <ul className="flex flex-wrap gap-2">
        {out.map((m) => (
          <li key={m.name} className="inline-flex items-center gap-2 border border-hr-line px-2.5 py-1 text-[12px] text-hr-ink-3">
            <span title={`${m.asOwner} Done as tech owner · ${m.asAssignee} only as assignee`}>
              {m.name}
              <span className="ml-1.5 font-mono text-[10px] text-hr-ink-4">
                {m.asOwner}/{m.asAssignee}
                {m.why === "exclude" ? " · by hand" : ""}
              </span>
            </span>
            <button
              type="button"
              onClick={() => onSet(m.name, m.why === "exclude" ? null : true)}
              title={m.why === "exclude" ? "Undo: back to the automatic rule" : "Count as technical"}
              aria-label={`Count ${m.name} as technical`}
              className="text-hr-ink-4 hover:text-hr-success"
            >
              <UserPlus className="size-3.5" />
            </button>
          </li>
        ))}
        {forced.map((m) => (
          <li key={m.name} className="inline-flex items-center gap-2 border border-dashed border-hr-line px-2.5 py-1 text-[12px] text-hr-ink-3">
            {m.name} <span className="font-mono text-[10px] text-hr-ink-4">technical by hand</span>
            <button type="button" onClick={() => onSet(m.name, null)} title="Undo: back to the automatic rule" aria-label={`Undo the change for ${m.name}`} className="text-hr-ink-4 hover:text-hr-alert">
              <UserMinus className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2 font-mono text-[10px] text-hr-ink-4">numbers = all-time Done as tech owner / only as assignee</p>
    </div>
  );
}

function TeamBars({ rows, median }: { rows: Performance["team"]; median?: number }) {
  const max = Math.max(1, ...rows.map((r) => r.done + r.cancelled));
  return (
    <div className="relative">
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.name} className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)_4rem] items-center gap-3 text-[13px]">
            <span className={cn("truncate", r.me ? "font-medium text-hr-ink-strong" : "text-hr-ink-2")}>{r.name}</span>
            <span className="relative flex h-3 bg-hr-line/40">
              <span className={cn("h-full", r.me ? "bg-viz-out" : "bg-viz-3")} style={{ width: `${(r.done / max) * 100}%` }} />
              <span className="h-full bg-viz-4" style={{ width: `${(r.cancelled / max) * 100}%` }} />
              {median !== undefined && <span aria-hidden="true" className="absolute inset-y-[-3px] w-[2px] bg-hr-rust" style={{ left: `${(median / max) * 100}%` }} />}
            </span>
            <span className="text-right font-mono text-[12px] tabular-nums text-hr-ink-strong">{r.done}</span>
          </li>
        ))}
      </ul>
      <Legend
        items={[
          { label: "Done", className: "bg-viz-out" },
          { label: "Cancelled", className: "bg-viz-4" },
          { label: `Team median (${one(median)})`, className: "bg-hr-rust", line: true },
        ]}
      />
    </div>
  );
}

/** Six placeholder figures for the rail while the review loads. */
function RailStatsSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-px bg-hr-line">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="bg-hr-panel px-3 py-3">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="mt-2 h-6 w-14" />
          <Skeleton className="mt-2 h-3 w-24" />
        </div>
      ))}
    </div>
  );
}

function PerfSkeleton() {
  return (
    <div aria-busy="true">
      <Page
        eyebrow="Jira"
        title="Performance review"
        toolbar={<Skeleton className="h-[30px] w-80" />}
        aside={
          <RailCard label="Performance" title="Loading">
            <RailStatsSkeleton />
          </RailCard>
        }
      >
        <div className="space-y-6">
          <Skeleton className="h-6 w-64" />
          <SkeletonLines lines={4} />
          <Skeleton className="h-64 w-full" />
        </div>
      </Page>
    </div>
  );
}
