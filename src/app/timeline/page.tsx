"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { useLive } from "@/components/live-provider";
import { buildRows, GanttStyles, ME_STRIPES, StageGantt, Swatch, totals, WHO, type Who, type WaitSource } from "@/components/stage-gantt";
import { Page, Section, ToolbarLabel } from "@/components/page-shell";
import { Empty } from "@/components/stat-kit";
import { Sq } from "@/components/status";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtDuration } from "@/lib/metrics";
import { isInProgress } from "@/lib/types";
import { cn } from "@/lib/utils";

const H = 3_600_000;
const WINDOWS = [
  { id: "6h", label: "6h", ms: 6 * H, words: "6 hours" },
  { id: "24h", label: "24h", ms: 24 * H, words: "24 hours" },
  { id: "3d", label: "3d", ms: 72 * H, words: "3 days" },
  { id: "7d", label: "7d", ms: 168 * H, words: "7 days" },
] as const;
type WindowId = (typeof WINDOWS)[number]["id"];

const DESCRIPTION =
  "Every ticket's pipeline stages on one clock: what runs in parallel, and who the work is waiting on — Claude, Codex, the reviewer, the deploy, the customer, or you.";

const SCOPES = [
  { id: "all", label: "All tickets" },
  { id: "active", label: "Only active" },
] as const;

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex border border-hr-line" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
            value === o.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function TotalTile({ who, label, hint, ms, n, open, share }: { who: Who; label: string; hint: string; ms: number; n: number; open: number; share: number }) {
  return (
    <div className="min-w-0 bg-hr-panel px-4 py-4 md:px-5 md:py-5" title={hint}>
      <span className="flex items-center gap-2 truncate text-[11px] leading-snug text-hr-ink-3">
        <Swatch who={who} />
        {label}
      </span>
      <p className="mt-3 text-[26px] leading-none tracking-[-0.02em] tabular-nums text-hr-ink-strong md:text-[30px]">{n ? fmtDuration(ms) : "—"}</p>
      <span className="mt-3 block truncate text-[11px] leading-snug text-hr-ink-3">
        {n ? `${Math.round(share * 100)}% · ${n} span${n === 1 ? "" : "s"}${open ? ` · ${open} open now` : ""}` : "nothing in the window"}
      </span>
    </div>
  );
}

function Legend() {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legend">
      {WHO.map((w) => (
        <span key={w.id} className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2" title={w.hint}>
          <Swatch who={w.id} />
          {w.label}
          {w.id === "me" && <span className="text-hr-ink-3">(lower lane)</span>}
        </span>
      ))}
      <span className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2">
        <Swatch who="failed" />
        Failed
      </span>
      <span className="inline-flex items-center gap-2 text-[12px] text-hr-ink-3">
        <span aria-hidden="true" className="relative inline-block h-2.5 w-4 bg-hr-stone/50">
          <span className="absolute inset-y-0 right-0 w-[3px] bg-hr-ink-strong" />
        </span>
        still open
      </span>
    </div>
  );
}

export default function TimelinePage() {
  const { tickets, interactions, loaded, connected } = useLive();
  const [windowId, setWindowId] = useState<WindowId>("24h");
  const [scope, setScope] = useState<(typeof SCOPES)[number]["id"]>("all");
  const [history, setHistory] = useState<WaitSource[]>([]);
  const [now, setNow] = useState(() => Date.now());

  // The live feed only carries this session's cards; the closed ones from before come from the history, once.
  useEffect(() => {
    fetch("/api/metrics", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { interactions?: WaitSource[] }) => setHistory(d.interactions ?? []))
      .catch(() => {});
  }, []);

  // The clock behind the now line and the open bars; ticket state itself arrives over SSE.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const win = WINDOWS.find((w) => w.id === windowId)!;
  const from = now - win.ms;

  const waits = useMemo(() => {
    const m = new Map<string, WaitSource>();
    for (const i of history) m.set(`${i.ticketKey}|${i.createdAt}`, i);
    // Live cards win: they carry the title and the latest status.
    for (const i of interactions) m.set(`${i.ticketKey}|${i.createdAt}`, i);
    return [...m.values()];
  }, [history, interactions]);

  const scoped = useMemo(() => (scope === "active" ? tickets.filter(isInProgress) : tickets), [tickets, scope]);
  const rows = useMemo(() => buildRows(scoped, waits, now, from), [scoped, waits, now, from]);
  const sums = useMemo(() => totals(rows, from, now), [rows, from, now]);
  const tracked = WHO.reduce((a, w) => a + sums[w.id].ms, 0);

  if (!loaded) return <TimelineSkeleton />;

  return (
    // hr-gantt: the chart's color slots, also used by the totals' and legend's swatches.
    <Page
      className="hr-gantt"
      eyebrow="Pipeline timeline"
      title="Timeline"
      description={DESCRIPTION}
      meta={
        <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          <Sq className={connected ? "bg-hr-success" : "bg-hr-stone"} />
          {connected ? `Live · ${format(now, "HH:mm")}` : "Reconnecting…"}
        </span>
      }
      toolbar={
        <>
          <ToolbarLabel>Last</ToolbarLabel>
          <Segmented label="Time window" value={windowId} options={WINDOWS} onChange={setWindowId} />
          <Segmented label="Tickets" value={scope} options={SCOPES} onChange={setScope} />
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 md:ml-auto">
            {rows.length} ticket{rows.length === 1 ? "" : "s"} · {format(from, "dd MMM HH:mm")} → now
          </span>
        </>
      }
    >
      <Section id="totals" n={1} title={`Time in the last ${win.words}`} sub="Totals are clipped to the window and add up across tickets">
        <div className="grid grid-cols-2 gap-px border border-hr-line bg-hr-line md:grid-cols-3 2xl:grid-cols-6" aria-label={`Time in the last ${win.words}`}>
          {WHO.map((w) => (
            <TotalTile key={w.id} who={w.id} label={w.label} hint={w.hint} {...sums[w.id]} share={tracked ? sums[w.id].ms / tracked : 0} />
          ))}
        </div>
      </Section>

      <Section id="stages" n={2} title="Stages" sub="Current pass only · one row per ticket">
        {rows.length ? (
          <>
            <Legend />
            <StageGantt rows={rows} from={from} now={now} windowMs={win.ms} />
            <p className="mt-4 font-mono text-[10px] uppercase leading-relaxed tracking-[0.04em] text-hr-ink-4">
              Current pass only · totals are clipped to the window and add up across tickets ·{" "}
              <span aria-hidden="true" className="inline-block h-2 w-4 align-middle" style={{ backgroundImage: ME_STRIPES }} /> = a card waiting for your answer
            </p>
          </>
        ) : (
          <Empty>
            {scope === "active" ? "No active ticket" : "No ticket"} had a stage or a card waiting for you in the last {win.words}. Try a wider window
            {scope === "active" ? " or all tickets" : ""}.
          </Empty>
        )}
      </Section>
      <GanttStyles />
    </Page>
  );
}

function TimelineSkeleton() {
  return (
    <Page eyebrow="Pipeline timeline" title="Timeline" description={DESCRIPTION}>
      <div className="space-y-3" aria-busy="true">
        <Skeleton className="mb-6 h-[104px] w-full" />
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="grid grid-cols-[172px_minmax(0,1fr)] items-center gap-3 md:grid-cols-[260px_minmax(0,1fr)]">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-[18px]" style={{ marginLeft: `${i * 9}%`, width: `${40 - i * 4}%` }} />
          </div>
        ))}
      </div>
    </Page>
  );
}
