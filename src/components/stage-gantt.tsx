"use client";

import Link from "next/link";
import { useState } from "react";
import { addHours, format, startOfDay } from "date-fns";
import { TicketPhaseBadge } from "@/components/status";
import { fmtDuration } from "@/lib/metrics";
import { STAGES, STAGE_LABELS, type InteractionKind, type StageId, type StageStatus, type Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";

// ------------------------------------------------------------------ model

/** Who is doing the work, or who it is waiting on. "me" = a card waiting for you. */
export type Who = "claude" | "me" | "codex" | "merge" | "deploy" | "customer";

export const WHO: { id: Who; label: string; hint: string }[] = [
  { id: "claude", label: "Claude working", hint: "Jira, workspace, context, triage, fix, local test, PR, refresh, production check" },
  { id: "me", label: "Waiting for you", hint: "A permission, question or decision card waiting for your answer" },
  { id: "codex", label: "Codex", hint: "Waiting for the Codex review and applying its comments" },
  { id: "merge", label: "Reviewer / merge", hint: "Approval, merge queue and merge" },
  { id: "deploy", label: "Deploy", hint: "Waiting for the production rollout" },
  { id: "customer", label: "Customer / external", hint: "Blocked on someone else (customer reauth, the bank…)" },
];

/** A history row of /api/metrics, or a live interaction (which also carries an id and a title). */
export type WaitSource = {
  id?: string;
  ticketKey: string;
  kind: InteractionKind;
  stage?: StageId | "chat";
  status: "pending" | "resolved" | "cancelled";
  createdAt: string;
  resolvedAt?: string;
  title?: string;
};

export type Bar = {
  id: string;
  who: Exclude<Who, "me">;
  failed: boolean;
  stage: StageId;
  status: StageStatus;
  start: number;
  end: number;
  open: boolean;
  /** Shown in the tooltip: the stage summary, its error, or what the blocker waits for. */
  note?: string;
  waitingFor?: string;
};

export type Wait = {
  id: string;
  start: number;
  end: number;
  open: boolean;
  kind: InteractionKind;
  stage?: StageId | "chat";
  status: WaitSource["status"];
  title?: string;
  triage: boolean;
};

export type GanttRow = { t: Ticket; bars: Bar[]; waits: Wait[]; last: number };

const ts = (s?: string) => (s ? new Date(s).getTime() : NaN);

function whoOf(t: Ticket, s: StageId, status: StageStatus): Exclude<Who, "me"> {
  if (s === "codex") return "codex";
  if (s === "merge") return "merge";
  if (s === "deploy") return "deploy";
  if (s === "verify" && status === "waiting" && t.blocker) return "customer";
  return "claude";
}

/** Every ticket with a stage bar or a card waiting for you inside [from, now]. */
export function buildRows(tickets: Ticket[], waits: WaitSource[], now: number, from: number): GanttRow[] {
  const known = new Set(tickets.map((t) => t.key));
  const byKey = new Map<string, Wait[]>();
  for (const i of waits) {
    // Triage runs log under "triage-ABC-123": put them on ABC-123's row when that ticket is on the dashboard.
    const triage = i.ticketKey.startsWith("triage-");
    const key = triage ? i.ticketKey.slice("triage-".length) : i.ticketKey;
    if (!known.has(key)) continue;
    const start = ts(i.createdAt);
    const end = i.resolvedAt ? ts(i.resolvedAt) : i.status === "pending" ? now : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < from || start > now) continue;
    const list = byKey.get(key) ?? [];
    list.push({
      id: i.id ?? `${i.ticketKey}|${i.createdAt}`,
      start,
      end: Math.max(start, end),
      open: !i.resolvedAt && i.status === "pending",
      kind: i.kind,
      stage: i.stage,
      status: i.status,
      title: i.title,
      triage,
    });
    byKey.set(key, list);
  }

  const rows: GanttRow[] = [];
  for (const t of tickets) {
    const bars: Bar[] = [];
    for (const s of STAGES) {
      const st = t.stages[s];
      if (!st?.startedAt || st.status === "pending" || st.status === "skipped") continue;
      const start = ts(st.startedAt);
      if (!Number.isFinite(start)) continue;
      const active = st.status === "running" || st.status === "waiting";
      const ended = ts(st.endedAt);
      const end = Number.isFinite(ended) ? ended : active ? now : start;
      const who = whoOf(t, s, st.status);
      bars.push({
        id: `${t.key}:${s}`,
        who,
        failed: st.status === "failed",
        stage: s,
        status: st.status,
        start,
        end: Math.max(start, end),
        open: !Number.isFinite(ended) && active,
        note: st.error || st.summary,
        waitingFor: who === "customer" ? t.blocker?.waitingFor : undefined,
      });
    }
    // Blocked on someone else outside the production check (e.g. after the pipeline finished).
    const v = t.stages.verify;
    if (t.blocker && !(v?.status === "waiting")) {
      const start = ts(t.blocker.since);
      if (Number.isFinite(start))
        bars.push({
          id: `${t.key}:blocker`,
          who: "customer",
          failed: false,
          stage: "verify",
          status: "waiting",
          start,
          end: Math.max(start, now),
          open: true,
          note: t.blocker.howToDetect,
          waitingFor: t.blocker.waitingFor,
        });
    }
    const inWindow = bars.filter((b) => b.end >= from && b.start <= now);
    const w = byKey.get(t.key) ?? [];
    if (!inWindow.length && !w.length) continue;
    const last = Math.max(...inWindow.map((b) => b.end), ...w.map((x) => x.end));
    rows.push({ t, bars: inWindow, waits: w, last });
  }
  return rows.sort((a, b) => b.last - a.last || a.t.key.localeCompare(b.t.key));
}

/** Time per "who" inside the window; overlapping bars on different tickets simply add up. */
export function totals(rows: GanttRow[], from: number, now: number) {
  const out = Object.fromEntries(WHO.map((w) => [w.id, { ms: 0, n: 0, open: 0 }])) as Record<Who, { ms: number; n: number; open: number }>;
  const add = (who: Who, start: number, end: number, open: boolean) => {
    const ms = Math.max(0, Math.min(end, now) - Math.max(start, from));
    out[who].ms += ms;
    out[who].n += 1;
    if (open) out[who].open += 1;
  };
  for (const r of rows) {
    for (const b of r.bars) add(b.who, b.start, b.end, b.open);
    for (const w of r.waits) add("me", w.start, w.end, w.open);
  }
  return out;
}

// ------------------------------------------------------------------ colors

/*
 * Categorical slots validated (dataviz validator) in both modes, in the order bars sit on a row:
 * deploy aqua · merge violet · customer yellow · codex blue are adjacent-safe; "you" (orange) is told apart
 * from every slot by its own lane and stripes. Claude is the neutral ink ramp, failed the status alert.
 */
const GANTT_CSS = `
.hr-gantt {
  --g-claude: #5a5652; --g-claude-on: #fff;
  --g-me: #eb6834;
  --g-codex: #2a78d6; --g-codex-on: #fff;
  --g-merge: #6250d6; --g-merge-on: #fff;
  --g-deploy: #1baf7a; --g-deploy-on: #062a1d;
  --g-customer: #eda100; --g-customer-on: #2b1d00;
  --g-failed: var(--hr-alert); --g-failed-on: #fff;
}
.dark .hr-gantt {
  --g-claude: #c7beb2; --g-claude-on: #12100e;
  --g-me: #d95926;
  --g-codex: #3987e5; --g-codex-on: #0b0f16;
  --g-merge: #9085e9; --g-merge-on: #0f0d1c;
  --g-deploy: #199e70; --g-deploy-on: #04170f;
  --g-customer: #c98500; --g-customer-on: #1a1200;
  --g-failed: var(--hr-alert); --g-failed-on: #12100e;
}
`;

export function GanttStyles() {
  return <style>{GANTT_CSS}</style>;
}

const fill = (who: Who | "failed") => `var(--g-${who})`;
const onFill = (who: Who | "failed") => `var(--g-${who}-on)`;
/** "Waiting for you": orange stripes on a faint orange wash — its own lane, its own texture. */
export const ME_STRIPES = `repeating-linear-gradient(135deg, var(--g-me) 0 3px, color-mix(in srgb, var(--g-me) 22%, transparent) 3px 6px)`;

export function Swatch({ who, className }: { who: Who | "failed"; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block h-2.5 w-4 shrink-0", className)}
      style={who === "me" ? { backgroundImage: ME_STRIPES } : { background: fill(who) }}
    />
  );
}

// ------------------------------------------------------------------ axis

const H = 3_600_000;

type Tick = { at: number; midnight: boolean };

function makeTicks(from: number, to: number, stepH: number): Tick[] {
  const out: Tick[] = [];
  let t = startOfDay(from);
  while (t.getTime() < from) t = addHours(t, stepH);
  for (let i = 0; t.getTime() <= to && i < 400; i++, t = addHours(t, stepH)) out.push({ at: t.getTime(), midnight: t.getHours() === 0 && t.getMinutes() === 0 });
  return out;
}

function stepFor(windowMs: number) {
  if (windowMs <= 6 * H) return 1;
  if (windowMs <= 24 * H) return 3;
  if (windowMs <= 72 * H) return 6;
  return 24;
}

// ------------------------------------------------------------------ tooltip

type Tip = { x: number; y: number; body: React.ReactNode };

/** Fixed-position tooltip: it escapes the horizontally scrolling chart box, flips below near the top edge. */
function TipLayer({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  const below = tip.y < 170;
  const vw = typeof window === "undefined" ? 1200 : window.innerWidth;
  const x = Math.max(144, Math.min(tip.x, vw - 144));
  return (
    <div
      role="tooltip"
      className={cn(
        "pointer-events-none fixed z-50 w-max max-w-[272px] -translate-x-1/2 border border-hr-line-strong bg-hr-panel px-3 py-2 text-[12px] leading-snug text-hr-ink-strong shadow-lg",
        below ? "translate-y-4" : "-translate-y-[calc(100%+14px)]",
      )}
      style={{ left: x, top: tip.y }}
    >
      {tip.body}
    </div>
  );
}

const span = (start: number, end: number, open: boolean) =>
  `${format(start, "dd MMM HH:mm")} → ${open ? "now" : format(end, format(start, "yyyyMMdd") === format(end, "yyyyMMdd") ? "HH:mm" : "dd MMM HH:mm")}`;
const clip = (s?: string, n = 200) => (s && s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const KIND_LABEL: Record<InteractionKind, string> = { permission: "Approval", question: "Question", decision: "Decision" };
const WHO_LABEL = Object.fromEntries(WHO.map((w) => [w.id, w.label])) as Record<Who, string>;

function BarTip({ t, b }: { t: Ticket; b: Bar }) {
  return (
    <>
      <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
        <Swatch who={b.failed ? "failed" : b.who} className="w-2" />
        {t.key} · {b.id.endsWith(":blocker") ? "Blocked" : STAGE_LABELS[b.stage].title}
      </span>
      <span className="mt-1 block text-[15px] tabular-nums">
        {fmtDuration(b.end - b.start)}
        {b.open && <span className="text-hr-ink-3"> so far</span>}
      </span>
      <span className="mt-0.5 block text-[11px] tabular-nums text-hr-ink-3">{span(b.start, b.end, b.open)}</span>
      <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-2">
        {b.who === "customer" && b.waitingFor ? `Waiting for ${b.waitingFor}` : WHO_LABEL[b.who]} · {b.status}
      </span>
      {b.note && <span className={cn("mt-1.5 block text-[11px] [overflow-wrap:anywhere]", b.failed ? "text-hr-alert" : "text-hr-ink-2")}>{clip(b.note)}</span>}
    </>
  );
}

function WaitTip({ t, w }: { t: Ticket; w: Wait }) {
  const stage = w.stage === "chat" ? "Chat" : w.stage ? STAGE_LABELS[w.stage].title : undefined;
  return (
    <>
      <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
        <Swatch who="me" className="w-2" />
        {t.key} · Waiting for you
      </span>
      <span className="mt-1 block text-[15px] tabular-nums">
        {fmtDuration(w.end - w.start)}
        {w.open && <span className="text-hr-ink-3"> so far</span>}
      </span>
      <span className="mt-0.5 block text-[11px] tabular-nums text-hr-ink-3">{span(w.start, w.end, w.open)}</span>
      <span className="mt-1 block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-2">
        {[KIND_LABEL[w.kind], stage, w.triage ? "Jira triage" : undefined, w.status].filter(Boolean).join(" · ")}
      </span>
      {w.title && <span className="mt-1.5 block text-[11px] text-hr-ink-2 [overflow-wrap:anywhere]">{clip(w.title)}</span>}
    </>
  );
}

function Axis({ ticks, pos, now, bottom }: { ticks: Tick[]; pos: (t: number) => number; now: number; bottom?: boolean }) {
  const nowAt = pos(now);
  return (
    <div className={cn("grid grid-cols-[var(--gl)_minmax(0,1fr)]", bottom ? "border-t border-hr-line" : "border-b border-hr-line")}>
      <div className="sticky left-0 z-20 flex items-center border-r border-hr-line bg-hr-surface px-3">
        {!bottom && <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Ticket</span>}
      </div>
      <div className="relative h-9 overflow-hidden">
        {ticks.map((k) => {
          const at = pos(k.at);
          // Leave room for the "Now" label.
          if (at > nowAt - 4.5) return null;
          return (
            <span
              key={k.at}
              className={cn(
                "absolute top-1/2 -translate-y-1/2 whitespace-nowrap pl-1 font-mono text-[10px] uppercase tracking-[0.04em] tabular-nums",
                k.midnight ? "text-hr-ink-strong" : "text-hr-ink-3",
              )}
              style={{ left: `${at}%` }}
            >
              {k.midnight ? format(k.at, "EEE d MMM") : format(k.at, "HH:mm")}
            </span>
          );
        })}
        <span className="absolute top-1/2 -translate-x-full -translate-y-1/2 pr-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-strong" style={{ left: `${nowAt}%` }}>
          Now
        </span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ chart

/** Bars per pipeline stage on one clock for every ticket, plus a striped lane for the time each one waited for you. */
export function StageGantt({ rows, from, now, windowMs }: { rows: GanttRow[]; from: number; now: number; windowMs: number }) {
  const [tip, setTip] = useState<Tip | null>(null);
  // A little air after "now" so open bars and the now line are not glued to the edge.
  const to = now + windowMs * 0.015;
  const pos = (t: number) => ((t - from) / (to - from)) * 100;
  const ticks = makeTicks(from, to, stepFor(windowMs));

  const show = (e: React.MouseEvent | React.FocusEvent, body: React.ReactNode) => {
    if ("clientX" in e) setTip({ x: e.clientX, y: e.clientY, body });
    else {
      const r = (e.target as HTMLElement).getBoundingClientRect();
      setTip({ x: r.left + r.width / 2, y: r.top, body });
    }
  };
  const hide = () => setTip(null);

  /** Clipped to the window; a 2px surface gap between neighbours and a hairline minimum keep short stages visible. */
  const place = (start: number, end: number) => {
    const l = pos(Math.max(start, from));
    const w = Math.max(0, pos(Math.min(end, to)) - l);
    return { w, style: { left: `${l}%`, width: `max(2px, calc(${w}% - 2px))` } as React.CSSProperties };
  };

  return (
    <div className="hr-gantt">
      <GanttStyles />
      <div className="overflow-x-auto overscroll-x-contain border border-hr-line bg-hr-surface" onScroll={hide}>
        <div className="relative min-w-[900px] [--gl:172px] md:[--gl:260px]" onMouseLeave={hide}>
          {/* Grid lines, day boundaries and the now line, under the bars. */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 left-[var(--gl)]">
            {ticks.map((k) => (
              <span key={k.at} className={cn("absolute inset-y-0 w-px", k.midnight ? "bg-hr-line-strong" : "bg-hr-line/60")} style={{ left: `${pos(k.at)}%` }} />
            ))}
          </div>

          <Axis ticks={ticks} pos={pos} now={now} />
          <ol>
            {rows.map(({ t, bars, waits }) => (
              <li key={t.key} className="grid grid-cols-[var(--gl)_minmax(0,1fr)] border-b border-hr-line last:border-b-0">
                <div className="sticky left-0 z-20 min-w-0 border-r border-hr-line bg-hr-surface px-3 py-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Link href={`/tickets/${t.key}`} className="group font-mono text-[12px] text-hr-ink-strong no-underline">
                      <span className="hr-underline">{t.key}</span>
                    </Link>
                    <TicketPhaseBadge ticket={t} className="max-w-full" />
                  </div>
                  {t.jira?.summary && (
                    <p className="mt-1 truncate text-[11px] leading-snug text-hr-ink-3" title={t.jira.summary}>
                      {t.jira.summary}
                    </p>
                  )}
                </div>
                <div className="relative min-h-[52px]">
                  {bars.map((b) => {
                    const c = b.failed ? "failed" : b.who;
                    const { w, style } = place(b.start, b.end);
                    const title = b.id.endsWith(":blocker") ? `Waiting for ${b.waitingFor ?? "someone else"}` : STAGE_LABELS[b.stage].title;
                    const body = <BarTip t={t} b={b} />;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        aria-label={`${t.key} ${title}: ${b.status}, ${fmtDuration(b.end - b.start)}${b.open ? " so far" : ""}`}
                        onMouseMove={(e) => show(e, body)}
                        onFocus={(e) => show(e, body)}
                        onBlur={hide}
                        className="absolute top-[10px] flex h-[18px] items-center overflow-hidden outline-none transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-hr-rust"
                        style={{ ...style, background: fill(c), color: onFill(c) }}
                      >
                        {/* Direct label when the bar has room; the tooltip carries the rest. */}
                        {w > 7 && (
                          <span className="truncate px-1.5 font-mono text-[9px] uppercase leading-none tracking-[0.04em]">
                            {b.failed ? "✕ " : ""}
                            {b.who === "customer" && b.waitingFor ? b.waitingFor : STAGE_LABELS[b.stage].title}
                          </span>
                        )}
                        {b.open && <span aria-hidden="true" className="absolute inset-y-0 right-0 w-[3px] bg-hr-ink-strong motion-safe:animate-pulse" />}
                      </button>
                    );
                  })}
                  {waits.map((w) => {
                    const body = <WaitTip t={t} w={w} />;
                    return (
                      <button
                        key={w.id}
                        type="button"
                        aria-label={`${t.key} waiting for you: ${fmtDuration(w.end - w.start)}${w.open ? " so far" : ""}`}
                        onMouseMove={(e) => show(e, body)}
                        onFocus={(e) => show(e, body)}
                        onBlur={hide}
                        className="absolute top-[32px] h-[9px] outline-none transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-hr-rust"
                        style={{ ...place(w.start, w.end).style, backgroundImage: ME_STRIPES, boxShadow: "inset 0 1px 0 var(--g-me), inset 0 -1px 0 var(--g-me)" }}
                      >
                        {w.open && <span aria-hidden="true" className="absolute inset-y-0 right-0 w-[3px] bg-hr-ink-strong motion-safe:animate-pulse" />}
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ol>
          {rows.length > 8 && <Axis ticks={ticks} pos={pos} now={now} bottom />}

          {/* The now line, above the bars but under the sticky ticket column. */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 left-[var(--gl)] z-10">
            <span className="absolute inset-y-0 w-px bg-hr-ink-strong" style={{ left: `${pos(now)}%` }} />
          </div>
        </div>
      </div>
      <TipLayer tip={tip} />
    </div>
  );
}
