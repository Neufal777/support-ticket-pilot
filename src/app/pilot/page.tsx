"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { Check, Copy } from "lucide-react";
import { CostBasisPanel, CostBreakdown, fmtEur } from "@/components/pilot-cost";
import { Empty, Tile, useTip, ViewToggle } from "@/components/stat-kit";
import { Page, RailCard, RailStats, Section, ToolbarLabel } from "@/components/page-shell";
import { Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtDuration, fmtPct } from "@/lib/metrics";
import { fmtMinutes } from "@/lib/usage";
import { cn } from "@/lib/utils";
import type { CompareGroup, PeriodId, PilotReport, WeekRow } from "@/server/pilot-report";

const PERIODS: { id: PeriodId; label: string }[] = [
  { id: "week", label: "This week" },
  { id: "lastweek", label: "Last week" },
  { id: "month", label: "This month" },
  { id: "all", label: "All time" },
];

const n0 = (n?: number) => (n === undefined ? "—" : n.toLocaleString("en"));
const hours = (msv: number) => `${(msv / 3_600_000).toFixed(msv < 36_000_000 ? 1 : 0)}h`;

// ------------------------------------------------------------------ summary card

function SummaryCard({ title, text, period }: { title: string; text: string; period: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error("Could not copy — select the text instead");
    }
  };
  return (
    <div className="border border-hr-line-strong/70 bg-hr-panel">
      <div className="flex h-10 items-center justify-between gap-3 border-b border-hr-line px-4 text-[11px]">
        <span className="truncate text-hr-ink-3">
          {title}
          <span className="px-1">/</span>
          <span className="text-hr-ink-strong">{period}</span>
        </span>
        <Button size="xs" variant="outline" onClick={copy} aria-label="Copy the summary">
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <div className="space-y-2 px-5 py-5">
        {text.split("\n").map((l, i) => (
          <p key={i} lang="es" className="max-w-[90ch] text-pretty text-[15px] leading-[1.65] text-hr-ink-strong">
            {l}
          </p>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ tile grid

function Grid({ children, cols = "md:grid-cols-4" }: { children: React.ReactNode; cols?: string }) {
  return <div className={cn("grid grid-cols-2 gap-px border border-hr-line bg-hr-line", cols)}>{children}</div>;
}

function SubHead({ children }: { children: React.ReactNode }) {
  return <h3 className="hr-eyebrow mb-3 mt-10 flex items-center gap-2 text-[10px] first:mt-0">{children}</h3>;
}

// ------------------------------------------------------------------ comparison

function CompareTable({ groups }: { groups: CompareGroup[] }) {
  const rows: { label: string; hint: string; get: (g: CompareGroup) => string }[] = [
    { label: "Support tickets Done", hint: "Moved to Done in Jira (cancelled ones left out)", get: (g) => n0(g.n) },
    { label: "Per week", hint: "A part-week counts as a whole week", get: (g) => (g.perWeek === undefined ? "—" : g.perWeek.toFixed(1)) },
    { label: "Created → Done", hint: "Median, from the Jira creation date", get: (g) => fmtDuration(g.createdToDoneMedianMs) },
    { label: "Work started → Done", hint: "Median, from the first move into a work status (Jira cycle time)", get: (g) => fmtDuration(g.cycleMedianMs) },
    { label: "Added to Ticket Pilot → Done", hint: "Median, only for tickets handled by the tool", get: (g) => fmtDuration(g.addedToDoneMedianMs) },
    { label: "Reopened at least once", hint: "Share of the Done tickets that left Done at some point", get: (g) => fmtPct(g.reopenRate) },
  ];
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Metric</TableHead>
            {groups.map((g) => (
              <TableHead key={g.id} className="text-right" title={g.note}>
                <span className={cn("inline-flex items-center gap-1.5", g.id === "pilot" && "text-hr-ink-strong")}>
                  {g.id === "pilot" && <Sq />}
                  {g.label}
                </span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.label}>
              <TableCell className="text-xs">
                {r.label}
                <span className="mt-0.5 block text-[11px] text-hr-ink-3">{r.hint}</span>
              </TableCell>
              {groups.map((g) => (
                <TableCell key={g.id} className={cn("text-right font-mono text-xs tabular-nums", g.id === "pilot" && "text-hr-ink-strong")}>
                  {r.get(g)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ------------------------------------------------------------------ weekly trend

const SERIES = [
  { id: "jiraMinePilot", label: "Your support tickets Done · through Ticket Pilot", fill: "bg-viz-in" },
  { id: "jiraMineOther", label: "Your support tickets Done · by hand", fill: "bg-viz-3" },
] as const;

function WeekChart({ weeks }: { weeks: WeekRow[] }) {
  const { box, show, hide, node } = useTip();
  const max = Math.max(1, ...weeks.map((w) => w.jiraMinePilot + w.jiraMineOther));
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legend">
        {SERIES.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2">
            <span aria-hidden="true" className={cn("inline-block h-2.5 w-4", s.fill)} />
            {s.label}
          </span>
        ))}
      </div>
      <div ref={box} className="relative" onMouseLeave={hide}>
        <ol className="grid h-[200px] items-end gap-1 sm:gap-2" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }}>
          {weeks.map((w) => {
            const total = w.jiraMinePilot + w.jiraMineOther;
            const body = (
              <>
                <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{w.title}</span>
                <span className="mt-1 block text-[15px] tabular-nums">
                  {total} support tickets Done · {w.jiraMinePilot} via Ticket Pilot
                </span>
                <span className="mt-0.5 block text-[11px] text-hr-ink-3">
                  {w.handled} added · {w.prsMerged} PRs merged · {w.posted} comments · {w.answered} decisions
                </span>
                <span className="mt-0.5 block text-[11px] text-hr-ink-3">
                  Claude {fmtMinutes(w.activeMs)} · {fmtEur(w.eur)} · team {w.jiraTeam} Done
                </span>
              </>
            );
            return (
              <li
                key={w.start}
                tabIndex={0}
                aria-label={`${w.title}: ${total} done, ${w.jiraMinePilot} through Ticket Pilot`}
                onMouseMove={(e) => show(e, body)}
                onFocus={(e) => show(e, body)}
                onBlur={hide}
                className="flex h-full flex-col justify-end outline-none transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust"
              >
                <span className="mb-1 text-center font-mono text-[10px] tabular-nums text-hr-ink-3">{total || ""}</span>
                {/* 2px surface gap between stacked segments */}
                <span className={cn("block w-full", SERIES[1].fill)} style={{ height: `${(w.jiraMineOther / max) * 100}%` }} />
                {w.jiraMineOther > 0 && w.jiraMinePilot > 0 && <span className="block h-[2px] w-full" />}
                <span className={cn("block w-full", SERIES[0].fill)} style={{ height: `${(w.jiraMinePilot / max) * 100}%` }} />
                {total === 0 && <span className="block h-px w-full bg-hr-line" />}
              </li>
            );
          })}
        </ol>
        <ol className="mt-2 grid gap-1 sm:gap-2" style={{ gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))` }} aria-hidden="true">
          {weeks.map((w, i) => (
            <li key={w.start} className={cn("truncate text-center font-mono text-[9px] uppercase tracking-[0.02em] text-hr-ink-3 sm:text-[10px]", i % 2 === 1 && "max-sm:invisible")}>
              {w.label}
            </li>
          ))}
        </ol>
        {node}
      </div>
      <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">From the Jira history · ISO weeks · the current week is still running</p>
    </div>
  );
}

function WeekTable({ weeks }: { weeks: WeekRow[] }) {
  const cols: { label: string; get: (w: WeekRow) => string }[] = [
    { label: "Added", get: (w) => n0(w.handled) },
    { label: "Resolved", get: (w) => n0(w.resolved) },
    { label: "Reopens", get: (w) => n0(w.reopenPasses) },
    { label: "PRs open / merged", get: (w) => `${w.prsOpened} / ${w.prsMerged}` },
    { label: "Deploys", get: (w) => n0(w.deploys) },
    { label: "Comments TP / all", get: (w) => `${w.posted} / ${w.mine}` },
    { label: "Decisions", get: (w) => n0(w.answered) },
    { label: "Triaged", get: (w) => n0(w.triaged) },
    { label: "Claude", get: (w) => (w.activeMs ? fmtMinutes(w.activeMs) : "—") },
    { label: "€ est.", get: (w) => fmtEur(w.eur) },
    { label: "Your support tickets Done", get: (w) => `${w.jiraMinePilot + w.jiraMineOther} (${w.jiraMinePilot} TP)` },
    { label: "Team support tickets Done", get: (w) => n0(w.jiraTeam) },
  ];
  return (
    <div className="overflow-x-auto border border-hr-line">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Week</TableHead>
            {cols.map((c) => (
              <TableHead key={c.label} className="whitespace-nowrap text-right">
                {c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {[...weeks].reverse().map((w) => (
            <TableRow key={w.start}>
              <TableCell className="whitespace-nowrap text-xs">{w.title}</TableCell>
              {cols.map((c) => (
                <TableCell key={c.label} className="whitespace-nowrap text-right font-mono text-xs tabular-nums">
                  {c.get(w)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

// ------------------------------------------------------------------ page

export default function PilotPage() {
  const [period, setPeriod] = useState<PeriodId>("week");
  const [data, setData] = useState<PilotReport | null>(null);
  const [error, setError] = useState<string>();
  const [weekView, setWeekView] = useState<"chart" | "table">("chart");

  const load = useCallback(
    () =>
      fetch(`/api/pilot?period=${period}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d: PilotReport) => {
          setData(d);
          setError(undefined);
        })
        .catch((e: Error) => setError(e.message)),
    [period],
  );

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => clearInterval(id);
  }, [load]);

  if (!data)
    return error ? (
      <PilotFrame>
        <Empty>Could not load the report: {error}</Empty>
      </PilotFrame>
    ) : (
      <PilotSkeleton />
    );
  // A period switch keeps the previous numbers until the new ones arrive.
  const stale = data.period.id !== period;
  const c = data.counts;
  const configured = data.basis.configured;
  const comments = data.myComments.state;

  const periodToggle = (
    <>
      <ToolbarLabel>Period</ToolbarLabel>
      <div className="flex flex-wrap border border-hr-line" role="group" aria-label="Period">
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
      <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
        {stale ? "Loading…" : `${data.period.label} · updated ${format(new Date(data.generatedAt), "HH:mm")}`}
      </span>
    </>
  );

  return (
    <PilotFrame
      toolbar={periodToggle}
      aside={
        <RailCard label="Pilot" title={data.period.label} meta={<span className="font-mono text-[10px] uppercase tracking-[0.04em]">{c.tickets.handled} added</span>}>
          <RailStats
            items={[
              {
                label: "Resolved (Jira Done)",
                value: n0(c.tickets.resolved),
                note: `${c.tickets.reopenPasses} reopen${c.tickets.reopenPasses === 1 ? "" : "s"} · ${c.tickets.openNow} open on the dashboard`,
              },
              {
                label: "€ per resolved ticket",
                value: configured ? fmtEur(c.money.perResolvedEur) : "—",
                note: configured ? `${fmtEur(c.money.eur)} Claude on tickets added` : "set the cost basis below",
              },
              { label: "Claude working", value: hours(c.time.claudeActiveMs), note: `median ${fmtMinutes(c.time.claudeActivePerTicketMedianMs)} per ticket` },
              { label: "Decisions you answered", value: n0(c.human.answered), note: `median ${fmtDuration(c.human.answerMedianMs)} to answer` },
            ].map((m) => ({ ...m, title: m.note }))}
          />
        </RailCard>
      }
    >
      <div className={cn("transition-opacity", stale && "opacity-60")}>
        <Section id="summary" n={1} title={data.summary.title} sub="For a manager · in Spanish · ready to paste">
          <SummaryCard title={data.summary.title} text={data.summary.text} period={data.period.label} />
        </Section>

        <Section id="did" n={2} title="What it did" sub="Tickets, code and Jira comments in the period">
          <SubHead>Tickets</SubHead>
          <Grid cols="md:grid-cols-3">
            <Tile label="Added to the dashboard" value={n0(c.tickets.handled)} note={`${c.tickets.stillOpen} of them still open`} />
            <Tile label="Resolved (Jira Done)" value={n0(c.tickets.resolved)} note={`median ${fmtDuration(c.time.addedToResolvedMedianMs)} added → Done`} />
            <Tile label="Reopened" value={n0(c.tickets.reopenedTickets)} note={`${c.tickets.reopenPasses} extra pass${c.tickets.reopenPasses === 1 ? "" : "es"}`} />
            <Tile label="Picked up on its own" value={n0(c.tickets.auto)} note="related tickets it started" />
            <Tile label="NEW tickets triaged" value={n0(c.triage.done)} note={`${c.triage.needsFields} need fields · ${c.triage.failed} failed`} />
            <Tile label="Added → Done, p90" value={fmtDuration(c.time.addedToResolvedP90Ms)} note={`n=${c.time.resolvedN} resolved`} />
          </Grid>
          <SubHead>Code</SubHead>
          <Grid cols="md:grid-cols-3">
            <Tile label="PRs opened" value={n0(c.code.prsOpened)} note={`${c.code.codexFixed + c.code.codexDeclined} Codex threads on them`} />
            <Tile label="PRs merged" value={n0(c.code.prsMerged)} note={`${c.code.autoMerged} merged on its own`} />
            <Tile label="Codex threads handled" value={n0(c.code.codexFixed + c.code.codexDeclined)} note={`${c.code.codexFixed} fixed · ${c.code.codexDeclined} declined`} />
            <Tile label="Deploys verified" value={n0(c.code.deploys)} note="fix seen running in production" />
            <Tile label="Production checks passed" value={n0(c.code.verifiedOk)} note={`${c.code.verifiedFailed} not passed (yet)`} />
            <Tile label="Open on the dashboard" value={n0(c.tickets.openNow)} note="right now, any period" />
          </Grid>
          <SubHead>Jira comments</SubHead>
          <Grid cols="md:grid-cols-3">
            <Tile label="Posted from Ticket Pilot" value={n0(c.comments.posted)} note="comment cards you approved" />
            <Tile label="On dashboard tickets, with your account" value={n0(c.comments.mineOnDashboard)} note="after they were added · incl. Claude in chat" />
            <Tile
              label="All your Jira comments"
              value={n0(c.comments.mine)}
              note={comments.error ? `Jira: ${comments.error}` : comments.running ? "reading Jira…" : comments.syncedAt ? `read ${format(new Date(comments.syncedAt), "dd MMM HH:mm")}` : "not read yet"}
            />
          </Grid>
        </Section>

        <Section id="you" n={3} title="How much of you it needed" sub="Cards you answered, time it waited for you, and when it got stuck">
          <Grid cols="md:grid-cols-3">
            <Tile label="Decisions answered" value={n0(c.human.answered)} note={`${c.human.pendingNow} waiting now`} />
            <Tile label="Time to answer, median" value={fmtDuration(c.human.answerMedianMs)} note={`p90 ${fmtDuration(c.human.answerP90Ms)}`} />
            <Tile label="Tickets waiting for you" value={fmtDuration(c.human.waitMs)} note={`ticket-time · median ${fmtDuration(c.human.waitPerTicketMedianMs)} per ticket`} />
            <Tile label="Stalls detected" value={n0(c.human.stalls)} note={`watchdog · ${c.human.stalledTickets} ticket${c.human.stalledTickets === 1 ? "" : "s"}`} />
            <Tile label="Memory notes saved" value={n0(c.human.notesSaved)} note={`${c.human.notesProposed} proposed`} />
            <Tile
              label="Comment recommendations"
              value={n0(c.human.reviews.total)}
              note={`${c.human.reviews.reply} reply · ${c.human.reviews.rerun} rerun · ${c.human.reviews.ignore} ignore`}
            />
          </Grid>
          <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">
            The history keeps the latest ~500 closed cards · overlapping cards on one ticket count once · comment recommendations keep only the latest per ticket
          </p>
        </Section>

        <Section id="money" n={4} title="Time & money" sub="Claude on the subscription, in euros">
          <Grid cols="2xl:grid-cols-4">
            <Tile label="Claude cost, tickets added" value={configured ? fmtEur(c.money.eur) : "—"} note={configured ? `${c.tickets.handled} tickets · whole lifetime` : "cost basis not set"} />
            <Tile label="€ per resolved ticket" value={configured ? fmtEur(c.money.perResolvedEur) : "—"} note={configured ? `${fmtEur(c.money.eurResolved)} over ${c.tickets.resolved} resolved` : "cost basis not set"} />
            <Tile label="Claude active time" value={fmtMinutes(c.time.claudeActiveMs)} note="on tickets added in the period" />
            <Tile label="Added → resolved, median" value={fmtDuration(c.time.addedToResolvedMedianMs)} note={`wall time · n=${c.time.resolvedN}`} />
          </Grid>
          <div className="mt-6">
            <CostBasisPanel basis={data.basis} onSaved={() => void load()} />
          </div>
          <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">
            Claude usage is not split by day: a ticket&apos;s whole cost and time count in the period it was added · NEW-ticket triages are not included
          </p>
        </Section>

        <Section id="team" n={5} title="Versus the team" sub="Support tickets moved to Done in Jira, same period">
          {data.compare.groups.length ? <CompareTable groups={data.compare.groups} /> : <Empty>The Jira history has not been read yet (Team stats).</Empty>}
          <p className="mt-4 max-w-[90ch] text-[12px] leading-[1.6] text-hr-ink-3">
            Compared: support tickets only, Done (not cancelled), by the date they moved to Done.{" "}
            {data.compare.me ? `"Rest of the team" leaves out ${data.compare.me}'s tickets; "You, by hand" and "You, before" are the same person and ticket type without the tool. ` : ""}
            {data.compare.note}
            {data.compare.syncedAt && ` Jira history read ${format(new Date(data.compare.syncedAt), "dd MMM HH:mm")}.`}
          </p>
        </Section>

        {/* Same frame as <Section>; SectionHead brings the chart / table toggle. */}
        <Section id="weeks" n={6} title="Week by week" sub={`Last ${data.weeks.length} ISO weeks`} actions={<ViewToggle view={weekView} onView={setWeekView} />}>
          {weekView === "chart" ? <WeekChart weeks={data.weeks} /> : <WeekTable weeks={data.weeks} />}
        </Section>

        <Section id="breakdown" n={7} title="Cost & time breakdown" sub="Where the euros and the hours went · click a column to sort">
          <CostBreakdown data={data.breakdown} costKnown={configured} />
        </Section>
      </div>
    </PilotFrame>
  );
}

const SECTIONS = [
  { id: "summary", label: "Summary" },
  { id: "did", label: "What it did" },
  { id: "you", label: "How much of you" },
  { id: "money", label: "Time & money" },
  { id: "team", label: "Versus the team" },
  { id: "weeks", label: "Week by week" },
  { id: "breakdown", label: "Cost breakdown" },
];

/** Page header shared by the report, its loading skeleton and its error state. */
function PilotFrame({ toolbar, aside, children }: { toolbar?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Page
      eyebrow="Ticket Pilot itself"
      title="Pilot report"
      description="What the tool did, what it cost and how much of you it needed — to judge whether it is worth investing more in it."
      toolbar={toolbar}
      aside={aside}
      sections={SECTIONS}
      sectionsLabel="Pilot report"
    >
      {children}
    </Page>
  );
}

function PilotSkeleton() {
  return (
    <div aria-busy="true">
      <PilotFrame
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
          <SkeletonLines lines={5} className="max-w-[80ch]" />
        </div>
      </PilotFrame>
    </div>
  );
}
