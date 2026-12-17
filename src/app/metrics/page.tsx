"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { useLive } from "@/components/live-provider";
import { Empty, Tile as StatTile, useTip, ViewToggle } from "@/components/stat-kit";
import { Page, RailCard, RailStats, Section, ToolbarLabel } from "@/components/page-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtDuration, fmtPct, PHASES, spans, summarize, type Dist, type InteractionLite, type PhaseId } from "@/lib/metrics";
import { STAGES, STAGE_LABELS, type Ticket } from "@/lib/types";
import { fmtMinutes, fmtTokens } from "@/lib/usage";
import { cn } from "@/lib/utils";

const RANGES = [
  { id: "7d", label: "7 days", days: 7 },
  { id: "30d", label: "30 days", days: 30 },
  { id: "90d", label: "90 days", days: 90 },
  { id: "all", label: "All", days: Infinity },
] as const;

const PHASE_FILL: Record<PhaseId, string> = { fix: "bg-viz-1", review: "bg-viz-2", rollout: "bg-viz-3", customer: "bg-viz-4" };
const num = (n: number) => String(n).padStart(2, "0");

function Tile({ label, value, note, dist }: { label: string; value: string; note?: string; dist?: Dist }) {
  return <StatTile label={label} value={value} note={note ?? (dist && dist.n ? `median · mean ${fmtDuration(dist.mean)} · n=${dist.n}` : "no data yet")} />;
}


// ------------------------------------------------------------------ charts

/** One row per ticket: the four ordered phases of its life on a shared time scale. */
function LifecycleChart({ tickets }: { tickets: Ticket[] }) {
  const { box, show, hide, node } = useTip();
  const now = Date.now();
  const rows = tickets
    .map((t) => ({ t, sp: spans(t, now) }))
    .filter((r) => r.sp.length)
    .slice(0, 24);
  const max = Math.max(1, ...rows.map((r) => r.sp[r.sp.length - 1].end - r.sp[0].start));
  if (!rows.length) return <Empty>No ticket has started yet in this range.</Empty>;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legend">
        {PHASES.map((p) => (
          <span key={p.id} className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2" title={p.hint}>
            <span aria-hidden="true" className={cn("inline-block h-2.5 w-4", PHASE_FILL[p.id])} />
            {p.label}
          </span>
        ))}
        <span className="inline-flex items-center gap-2 text-[12px] text-hr-ink-3">
          <span aria-hidden="true" className="inline-block h-2.5 w-4 bg-viz-2" style={{ backgroundImage: HATCH }} />
          still running
        </span>
      </div>
      <div ref={box} className="relative" onMouseLeave={hide}>
        <ol className="space-y-2.5">
          {rows.map(({ t, sp }) => {
            const start = sp[0].start;
            const total = sp[sp.length - 1].end - start;
            return (
              <li key={t.key} className="grid grid-cols-[88px_minmax(0,1fr)_72px] items-center gap-3">
                <Link href={`/tickets/${t.key}`} className="group truncate font-mono text-[11px] text-hr-ink-2 no-underline hover:text-hr-ink-strong">
                  <span className="hr-underline">{t.key}</span>
                </Link>
                <div className="relative h-[14px]">
                  {sp.map((s) => {
                    const phase = PHASES.find((p) => p.id === s.phase)!;
                    const left = ((s.start - start) / max) * 100;
                    const width = ((s.end - s.start) / max) * 100;
                    const body = (
                      <>
                        <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                          <span aria-hidden="true" className={cn("inline-block size-2", PHASE_FILL[s.phase])} />
                          {t.key} · {phase.label}
                        </span>
                        <span className="mt-1 block text-[15px] tabular-nums">
                          {fmtDuration(s.end - s.start)}
                          {s.open && <span className="text-hr-ink-3"> so far</span>}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-hr-ink-3">
                          {format(s.start, "dd MMM HH:mm")} → {s.open ? "now" : format(s.end, "dd MMM HH:mm")}
                        </span>
                      </>
                    );
                    return (
                      <span
                        key={s.phase}
                        tabIndex={0}
                        aria-label={`${t.key} ${phase.label}: ${fmtDuration(s.end - s.start)}${s.open ? " so far" : ""}`}
                        onMouseMove={(e) => show(e, body)}
                        onFocus={(e) => show(e, body)}
                        onBlur={hide}
                        className={cn("absolute inset-y-0 outline-none transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-hr-rust", PHASE_FILL[s.phase])}
                        // 2px surface gap between adjacent segments; a hairline minimum keeps short phases visible.
                        style={{ left: `${left}%`, width: `max(2px, calc(${width}% - 2px))`, backgroundImage: s.open ? HATCH : undefined }}
                      />
                    );
                  })}
                </div>
                <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">
                  {fmtDuration(total)}
                  {sp[sp.length - 1].open ? "+" : ""}
                </span>
              </li>
            );
          })}
        </ol>
        {node}
      </div>
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">Shared time scale · longest = {fmtDuration(max)}</p>
    </div>
  );
}

const HATCH = "repeating-linear-gradient(45deg, transparent 0 3px, color-mix(in srgb, var(--hr-surface) 55%, transparent) 3px 5px)";

function LifecycleTable({ tickets }: { tickets: Ticket[] }) {
  const now = Date.now();
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Ticket</TableHead>
            <TableHead>Status</TableHead>
            {PHASES.map((p) => (
              <TableHead key={p.id} className="text-right">
                {p.label}
              </TableHead>
            ))}
            <TableHead className="text-right">Total</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tickets.map((t) => {
            const sp = spans(t, now);
            const by = Object.fromEntries(sp.map((s) => [s.phase, s]));
            const total = sp.length ? sp[sp.length - 1].end - sp[0].start : undefined;
            return (
              <TableRow key={t.key}>
                <TableCell className="font-mono text-xs">
                  <Link href={`/tickets/${t.key}`} className="underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                    {t.key}
                  </Link>
                </TableCell>
                <TableCell className="text-xs">{t.status}</TableCell>
                {PHASES.map((p) => (
                  <TableCell key={p.id} className="text-right font-mono text-xs tabular-nums">
                    {by[p.id] ? `${fmtDuration(by[p.id].end - by[p.id].start)}${by[p.id].open ? "+" : ""}` : "—"}
                  </TableCell>
                ))}
                <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDuration(total)}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/** Median duration of each pipeline stage, one bar per stage. */
function StageChart({ stages }: { stages: ReturnType<typeof summarize>["stages"] }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(1, ...STAGES.map((s) => stages[s].median ?? 0));
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <ol className="space-y-1">
        {STAGES.map((s, i) => {
          const d = stages[s];
          const w = d.median ? (d.median / max) * 100 : 0;
          const body = (
            <>
              <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                {num(i + 1)} · {STAGE_LABELS[s].title}
              </span>
              {d.n ? (
                <>
                  <span className="mt-1 block text-[15px] tabular-nums">{fmtDuration(d.median)} median</span>
                  <span className="mt-0.5 block text-[11px] text-hr-ink-3">
                    mean {fmtDuration(d.mean)} · max {fmtDuration(d.max)} · {d.n} run{d.n === 1 ? "" : "s"}
                  </span>
                </>
              ) : (
                <span className="mt-1 block text-[12px] text-hr-ink-3">No completed run yet</span>
              )}
              <span className="mt-1 block text-[11px] text-hr-ink-3">{STAGE_LABELS[s].hint}</span>
            </>
          );
          return (
            <li
              key={s}
              tabIndex={0}
              onMouseMove={(e) => show(e, body)}
              onFocus={(e) => show(e, body)}
              onBlur={hide}
              className="grid grid-cols-[24px_128px_minmax(0,1fr)_96px] items-center gap-3 py-1.5 outline-none transition-colors hover:bg-hr-highlight focus-visible:bg-hr-highlight"
            >
              <span className="font-mono text-[10px] tabular-nums text-hr-ink-3">{num(i + 1)}</span>
              <span className="truncate text-[13px] text-hr-ink-strong">{STAGE_LABELS[s].title}</span>
              <span className="relative h-[10px]">
                <span className="absolute inset-y-0 left-0 w-full bg-hr-line/40" aria-hidden="true" />
                {d.n > 0 && <span className="absolute inset-y-0 left-0 bg-hr-ink-strong transition-[width] duration-700 ease-hr-soft" style={{ width: `max(2px, ${w}%)` }} />}
              </span>
              <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">
                {d.n ? fmtDuration(d.median) : "—"}
                <span className="ml-1.5 text-hr-ink-4">n={d.n}</span>
              </span>
            </li>
          );
        })}
      </ol>
      {node}
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">
        Median of completed runs · waiting stages (Codex, merge, deploy) include the wait · syncs that only fast-forwarded a stage are left out
      </p>
    </div>
  );
}

function StageTable({ stages }: { stages: ReturnType<typeof summarize>["stages"] }) {
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Stage</TableHead>
            <TableHead className="text-right">Median</TableHead>
            <TableHead className="text-right">Mean</TableHead>
            <TableHead className="text-right">Max</TableHead>
            <TableHead className="text-right">Runs</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {STAGES.map((s, i) => (
            <TableRow key={s}>
              <TableCell className="text-xs">
                <span className="mr-2 font-mono text-hr-ink-3">{num(i + 1)}</span>
                {STAGE_LABELS[s].title}
              </TableCell>
              <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDuration(stages[s].median)}</TableCell>
              <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDuration(stages[s].mean)}</TableCell>
              <TableCell className="text-right font-mono text-xs tabular-nums">{fmtDuration(stages[s].max)}</TableCell>
              <TableCell className="text-right font-mono text-xs tabular-nums">{stages[s].n}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ------------------------------------------------------------------ page

export default function MetricsPage() {
  const { tickets, loaded } = useLive();
  const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("30d");
  const [interactions, setInteractions] = useState<InteractionLite[]>([]);
  const [lifeView, setLifeView] = useState<"chart" | "table">("chart");
  const [stageView, setStageView] = useState<"chart" | "table">("chart");
  const [, tick] = useState(0);

  useEffect(() => {
    const load = () =>
      fetch("/api/metrics", { cache: "no-store" })
        .then((r) => r.json())
        .then((d: { interactions: InteractionLite[] }) => setInteractions(d.interactions))
        .catch(() => {});
    load();
    // Open spans grow with time; refresh the "so far" numbers and the approval history every minute.
    const id = setInterval(() => {
      load();
      tick((x) => x + 1);
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const days = RANGES.find((r) => r.id === range)!.days;
  const inRange = useMemo(() => {
    const since = Number.isFinite(days) ? Date.now() - days * 86_400_000 : -Infinity;
    return tickets.filter((t) => new Date(t.createdAt).getTime() >= since);
  }, [tickets, days]);
  const m = useMemo(() => summarize(inRange, interactions), [inRange, interactions]);

  if (!loaded) return <MetricsSkeleton />;

  const headline: { label: string; dist: Dist }[] = [
    { label: "Time to close", dist: m.timeToClose },
    { label: "Time to production", dist: m.timeToProduction },
    { label: "Time to a tested fix", dist: m.timeToFix },
    { label: "Waiting for you, per ticket", dist: m.wait.perTicket },
  ];

  return (
    <MetricsFrame
      toolbar={
        <>
          <ToolbarLabel>Tickets added in the last</ToolbarLabel>
          <div className="flex border border-hr-line" role="group" aria-label="Time range">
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
          <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            {m.count.active} in progress · {m.count.pending} pending · {m.count.resolved} resolved
          </span>
        </>
      }
      aside={
        <RailCard label="Metrics" title="Headline" meta={<span className="font-mono text-[10px] uppercase tracking-[0.04em]">{m.count.total} tickets</span>}>
          <RailStats
            items={headline.map(({ label, dist }) => {
              const note = dist.n ? `median · mean ${fmtDuration(dist.mean)} · n=${dist.n}` : "no data yet";
              return { label, value: fmtDuration(dist.median), note, title: note };
            })}
          />
        </RailCard>
      }
    >
      {/* Same frame as <Section>; SectionHead brings the chart / table toggle. */}
      <Section id="time" n={1} title="Where the time goes" sub="Each ticket's life, phase by phase" actions={<ViewToggle view={lifeView} onView={setLifeView} />}>
        <div className="mb-10 grid grid-cols-2 gap-px border border-hr-line bg-hr-line 2xl:grid-cols-4">
          <Tile label="Fix" value={fmtDuration(m.timeToFix.median)} dist={m.timeToFix} />
          <Tile label="Review & merge" value={fmtDuration(m.reviewToMerge.median)} dist={m.reviewToMerge} />
          <Tile label="Rollout" value={fmtDuration(m.rollout.median)} dist={m.rollout} />
          <Tile label="Customer & Jira" value={fmtDuration(m.customerToClose.median)} dist={m.customerToClose} />
        </div>
        {lifeView === "chart" ? <LifecycleChart tickets={inRange} /> : <LifecycleTable tickets={inRange} />}
      </Section>

      <Section id="stages" n={2} title="Time per stage" sub="Median duration of each pipeline stage" actions={<ViewToggle view={stageView} onView={setStageView} />}>
        {stageView === "chart" ? <StageChart stages={m.stages} /> : <StageTable stages={m.stages} />}
      </Section>

      <Section id="quality" n={3} title="Quality & cost" sub="How often things go right the first time, and what Claude costs">
        <div className="grid grid-cols-2 gap-px border border-hr-line bg-hr-line md:grid-cols-3">
          <Tile label="Local test passes first time" value={fmtPct(m.tests.firstPassRate)} note={m.tests.n ? `${m.tests.attempts?.toFixed(1)} attempts on average · n=${m.tests.n}` : "no data yet"} />
          <Tile label="Codex: no comments" value={fmtPct(m.codex.cleanRate)} note={m.codex.n ? `of ${m.codex.n} reviewed PR(s)` : "no data yet"} />
          <Tile
            label="Approvals per ticket"
            value={m.wait.approvalsPerTicket === undefined ? "—" : m.wait.approvalsPerTicket.toFixed(1)}
            note={m.wait.perTicket.n ? `${fmtDuration(m.wait.perTicket.median)} median wait` : "cards you answered"}
          />
          <Tile label="Need customer reauth (SCA)" value={fmtPct(m.sca.share)} note={m.sca.n ? `${m.sca.n} ticket(s) · ${m.sca.notified} notified` : "no data yet"} />
          {m.cost.billedTickets > 0 ? (
            <Tile label="Claude cost per ticket" value={`$${m.cost.perTicket!.toFixed(2)}`} note={`API key · $${m.cost.total.toFixed(2)} in total (list-price estimate)`} />
          ) : (
            <Tile
              label="Claude time per ticket"
              value={fmtMinutes(m.claude.activeMs.median)}
              note={m.claude.n ? `${fmtTokens(m.claude.tokens.median)} tokens · ${fmtTokens(m.claude.output.median)} out · subscription` : "no data yet"}
            />
          )}
          <Tile label="Reached production" value={`${m.count.inProduction}/${m.count.total}`} note={`${m.count.resolved} closed in Jira`} />
        </div>
      </Section>
    </MetricsFrame>
  );
}

const SECTIONS = [
  { id: "time", label: "Where the time goes" },
  { id: "stages", label: "Time per stage" },
  { id: "quality", label: "Quality & cost" },
];

/** Page header shared by the metrics and their loading skeleton. */
function MetricsFrame({ toolbar, aside, children }: { toolbar?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Page
      eyebrow="Pipeline metrics"
      title="Metrics"
      description="How long a support ticket takes from the moment it is added until Jira is Done, where that time goes, and what it costs."
      toolbar={toolbar}
      aside={aside}
      sections={SECTIONS}
      sectionsLabel="Metrics"
    >
      {children}
    </Page>
  );
}

function MetricsSkeleton() {
  return (
    <div aria-busy="true">
      <MetricsFrame
        aside={
          <div className="grid grid-cols-2 gap-px border border-hr-line-strong/70 bg-hr-line">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="bg-hr-panel px-3 py-3">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="mt-2 h-[22px] w-14" />
                <Skeleton className="mt-2 h-3 w-24" />
              </div>
            ))}
          </div>
        }
      >
        <div className="space-y-3">
          <Skeleton className="mb-6 h-7 w-72" />
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="grid grid-cols-[88px_minmax(0,1fr)_72px] items-center gap-3">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-[14px]" style={{ width: `${90 - i * 12}%` }} />
              <Skeleton className="ml-auto h-3 w-12" />
            </div>
          ))}
        </div>
      </MetricsFrame>
    </div>
  );
}
