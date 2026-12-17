"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { addDays, differenceInCalendarDays, format, startOfDay, startOfWeek, subWeeks } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { Sq, TicketPhaseBadge } from "@/components/status";
import { Tile, useTip } from "@/components/stat-kit";
import { fmtEur, useTicketCosts } from "@/components/use-cost";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtDuration, median, type InteractionLite } from "@/lib/metrics";
import type { Ticket } from "@/lib/types";
import { usageLabel } from "@/lib/usage";
import { cn } from "@/lib/utils";

/** What can happen to a ticket on a given day, in pipeline order. */
const KINDS = [
  { id: "started", label: "Started", plural: "started", mark: "bg-hr-stone" },
  { id: "fixed", label: "Fix tested", plural: "fixes tested", mark: "bg-hr-ink-3" },
  { id: "pr", label: "PR opened", plural: "PRs opened", mark: "bg-hr-carbon" },
  { id: "merged", label: "Merged", plural: "merged", mark: "bg-hr-ink-strong" },
  { id: "deployed", label: "In production", plural: "in production", mark: "bg-hr-rust-deep" },
  { id: "commented", label: "Jira comment", plural: "Jira comments", mark: "bg-hr-rust" },
  { id: "reopened", label: "Reopened", plural: "reopened", mark: "bg-hr-alert" },
  { id: "resolved", label: "Done", plural: "done", mark: "bg-hr-success" },
  { id: "decision", label: "Your decision", plural: "decisions answered", mark: "bg-hr-concrete" },
] as const;
type Kind = (typeof KINDS)[number]["id"];
const KIND = Object.fromEntries(KINDS.map((k) => [k.id, k])) as Record<Kind, (typeof KINDS)[number]>;

type Ev = { kind: Kind; at: Date; key: string; title?: string };

const dayKey = (d: Date) => format(d, "yyyy-MM-dd");
const WEEKS = 53;
const CELL = 10;
const GAP = 2;

function ticketEvents(t: Ticket): Ev[] {
  const out: Ev[] = [];
  const push = (kind: Kind, at?: string) => {
    if (!at) return;
    const d = new Date(at);
    if (!Number.isNaN(d.getTime())) out.push({ kind, at: d, key: t.key });
  };
  push("started", t.createdAt);
  if (t.stages.test.status === "done") push("fixed", t.stages.test.endedAt);
  push("pr", t.pr?.openedAt);
  push("merged", t.pr?.mergedAt);
  push("deployed", t.deploy?.deployedAt ?? (t.stages.deploy.status === "done" ? t.stages.deploy.endedAt : undefined));
  if (t.customerNotice?.status === "posted") push("commented", t.customerNotice.postedAt);
  for (const r of t.rounds ?? []) {
    // A round ends when the ticket is reopened; its last Jira comment is kept with it.
    push("reopened", r.endedAt);
    push("commented", r.notice?.postedAt);
  }
  push("resolved", t.resolvedAt);
  return out;
}

const DECISION_WORD: Record<string, string> = { permission: "approvals", question: "answers", decision: "choices" };

const interactionKey = (k: string) => (k.startsWith("triage-") ? k.slice(7) : k);

function useInteractionHistory(refreshOn: number) {
  const [items, setItems] = useState<InteractionLite[]>([]);
  useEffect(() => {
    let alive = true;
    fetch("/api/metrics", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { interactions?: InteractionLite[] }) => alive && setItems(d.interactions ?? []))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [refreshOn]);
  return items;
}

/** Shade of a cell: 0 = nothing, 1–4 = quartiles of the busiest day. */
function level(n: number, max: number) {
  if (!n) return 0;
  const r = n / Math.max(1, max);
  return r > 0.75 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1;
}
const SHADE = ["", "22%", "45%", "72%", "100%"];
const shadeStyle = (l: number) => (l ? { background: `color-mix(in srgb, var(--hr-rust) ${SHADE[l]}, transparent)` } : undefined);

function countBy(evs: Ev[]) {
  const c = {} as Record<Kind, number>;
  for (const e of evs) c[e.kind] = (c[e.kind] ?? 0) + 1;
  return c;
}

export function ActivityMap() {
  const { tickets, pending, loaded } = useLive();
  const history = useInteractionHistory(pending.length);
  const [open, setOpen] = useState<string | null>(null);
  const { box, show, hide, node } = useTip();

  const today = startOfDay(new Date());
  const first = startOfWeek(subWeeks(today, WEEKS - 1), { weekStartsOn: 1 });

  const byDay = useMemo(() => {
    const m = new Map<string, Ev[]>();
    const add = (e: Ev) => {
      const k = dayKey(e.at);
      const list = m.get(k);
      if (list) list.push(e);
      else m.set(k, [e]);
    };
    for (const t of tickets) ticketEvents(t).forEach(add);
    for (const i of history) {
      if (i.status !== "resolved" || !i.resolvedAt) continue;
      add({ kind: "decision", at: new Date(i.resolvedAt), key: interactionKey(i.ticketKey), title: i.title });
    }
    for (const list of m.values()) list.sort((a, b) => a.at.getTime() - b.at.getTime());
    return m;
  }, [tickets, history]);

  const days = useMemo(() => {
    const out: Date[] = [];
    for (let d = first; d <= today; d = addDays(d, 1)) out.push(d);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKey(today)]);

  const inRange = days.map((d) => byDay.get(dayKey(d)) ?? []);
  const max = Math.max(0, ...inRange.map((l) => l.length));
  const total = inRange.reduce((a, l) => a + l.length, 0);
  const activeDays = inRange.filter((l) => l.length).length;
  const busiest = days[inRange.findIndex((l) => l.length === max && max > 0)];
  let streak = 0;
  for (let i = inRange.length - 1; i >= 0 && inRange[i].length; i--) streak++;

  // Month labels: the first column whose week holds the 1st…7th of a month.
  const months: { col: number; label: string }[] = [];
  for (let col = 0; col < WEEKS; col++) {
    const d = addDays(first, col * 7);
    const firstOfMonthInWeek = Array.from({ length: 7 }, (_, i) => addDays(d, i)).find((x) => x.getDate() === 1);
    if (firstOfMonthInWeek && (col > 0 || d.getDate() === 1)) months.push({ col, label: format(firstOfMonthInWeek, "MMM") });
  }

  const tipBody = (d: Date, evs: Ev[]) => {
    const c = countBy(evs);
    const keys = [...new Set(evs.map((e) => e.key))];
    return (
      <div className="space-y-1">
        <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{format(d, "EEE d MMM yyyy")}</p>
        {evs.length === 0 ? (
          <p>No activity</p>
        ) : (
          <>
            <p>
              {keys.length} ticket{keys.length === 1 ? "" : "s"} · {evs.length} event{evs.length === 1 ? "" : "s"}
            </p>
            <ul className="space-y-0.5 text-hr-ink-2">
              {KINDS.filter((k) => c[k.id]).map((k) => (
                <li key={k.id} className="flex items-center gap-1.5">
                  <Sq className={k.mark} /> {c[k.id]} {k.plural}
                </li>
              ))}
            </ul>
            <p className="font-mono text-[10px] text-hr-ink-3">
              {keys.slice(0, 4).join(", ")}
              {keys.length > 4 ? ` +${keys.length - 4}` : ""} · click for details
            </p>
          </>
        )}
      </div>
    );
  };

  const week = countBy(inRange.slice(-7).flat());
  const stats: [string, string][] = [
    ["Events", String(total)],
    ["Active days", String(activeDays)],
    ["Busiest", busiest ? `${format(busiest, "d MMM")} · ${max}` : "—"],
    ["Streak", `${streak} day${streak === 1 ? "" : "s"}`],
  ];

  return (
    <section aria-labelledby="activity-title">
      <div ref={box} className="relative flex flex-col gap-4 border border-hr-line-strong/70 bg-hr-panel px-4 py-3 2xl:flex-row 2xl:items-start 2xl:gap-6" onMouseLeave={hide}>
        <div className="min-w-0 overflow-x-auto" onScroll={hide}>
          {!loaded ? (
            <Skeleton className="h-[96px] w-[640px] max-w-full" />
          ) : (
            <div className="inline-grid" style={{ gridTemplateColumns: `22px repeat(${WEEKS}, ${CELL}px)`, columnGap: GAP }}>
              {/* Month row */}
              <span />
              {Array.from({ length: WEEKS }, (_, col) => {
                const m = months.find((x) => x.col === col);
                return (
                  <span key={col} className="h-3 overflow-visible whitespace-nowrap font-mono text-[9px] leading-none text-hr-ink-3">
                    {m?.label ?? ""}
                  </span>
                );
              })}
              {/* Weekday labels + cells, column-major like GitHub */}
              <div className="grid font-mono text-[8px] leading-none text-hr-ink-3" style={{ gridTemplateRows: `repeat(7, ${CELL}px)`, rowGap: GAP }}>
                {["Mon", "", "Wed", "", "Fri", "", ""].map((l, i) => (
                  <span key={i} className="flex items-center">
                    {l}
                  </span>
                ))}
              </div>
              {Array.from({ length: WEEKS }, (_, col) => (
                <div key={col} className="grid" style={{ gridTemplateRows: `repeat(7, ${CELL}px)`, rowGap: GAP }}>
                  {Array.from({ length: 7 }, (_, row) => {
                    const idx = col * 7 + row;
                    const d = days[idx];
                    if (!d) return <span key={row} />;
                    const evs = inRange[idx];
                    const l = level(evs.length, max);
                    const isToday = idx === days.length - 1;
                    return (
                      <button
                        key={row}
                        type="button"
                        aria-label={`${format(d, "EEEE d MMMM yyyy")}: ${evs.length} events`}
                        onMouseEnter={(e) => show(e, tipBody(d, evs))}
                        onMouseMove={(e) => show(e, tipBody(d, evs))}
                        onFocus={(e) => show(e, tipBody(d, evs))}
                        onBlur={hide}
                        onClick={() => setOpen(dayKey(d))}
                        className={cn(
                          "block size-full outline-none hover:outline hover:outline-1 hover:outline-offset-1 hover:outline-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-hr-ink-strong",
                          !l && "bg-hr-line/45",
                          isToday && "ring-1 ring-hr-ink-strong/60",
                        )}
                        style={shadeStyle(l)}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2.5 border-t border-hr-line pt-3 2xl:border-l 2xl:border-t-0 2xl:pl-6 2xl:pt-0">
          <h2 id="activity-title" className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            <Sq /> Activity · last 12 months
          </h2>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4">
            {stats.map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="truncate text-[10px] text-hr-ink-3">{k}</dt>
                <dd className="truncate text-[15px] leading-tight tabular-nums text-hr-ink-strong">{loaded ? v : "—"}</dd>
              </div>
            ))}
          </dl>
          <div>
            <p className="mb-1 text-[10px] text-hr-ink-3">Last 7 days</p>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-hr-ink-2">
              {KINDS.filter((k) => week[k.id]).map((k) => (
                <li key={k.id} className="flex items-center gap-1">
                  <Sq className={k.mark} size={5} /> {week[k.id]} {k.plural}
                </li>
              ))}
              {!Object.keys(week).length && <li className="text-hr-ink-3">Nothing yet</li>}
            </ul>
          </div>
          <div className="flex items-center justify-between gap-3 font-mono text-[9px] uppercase tracking-[0.04em] text-hr-ink-3">
            <span>Click a day for details</span>
            <span className="flex items-center gap-1">
              Less
              {[0, 1, 2, 3, 4].map((l) => (
                <span key={l} className={cn("inline-block size-[8px]", !l && "bg-hr-line/45")} style={shadeStyle(l)} />
              ))}
              More
            </span>
          </div>
        </div>
        {node}
      </div>

      <DayDialog
        day={open}
        onDay={setOpen}
        events={open ? (byDay.get(open) ?? []) : []}
        tickets={tickets}
        decisions={open ? history.filter((i) => i.status === "resolved" && i.resolvedAt && dayKey(new Date(i.resolvedAt)) === open) : []}
        minDay={dayKey(first)}
        maxDay={dayKey(today)}
      />
    </section>
  );
}

function DayDialog({
  day,
  onDay,
  events,
  tickets,
  decisions,
  minDay,
  maxDay,
}: {
  day: string | null;
  onDay: (d: string | null) => void;
  events: Ev[];
  tickets: Ticket[];
  decisions: InteractionLite[];
  minDay: string;
  maxDay: string;
}) {
  const costs = useTicketCosts();
  const date = day ? new Date(`${day}T00:00:00`) : undefined;
  const c = countBy(events);
  const byTicket = new Map<string, Ev[]>();
  for (const e of events) if (e.kind !== "decision") byTicket.set(e.key, [...(byTicket.get(e.key) ?? []), e]);
  const touched = [...new Set(events.map((e) => e.key))];
  const ticketMap = new Map(tickets.map((t) => [t.key, t]));
  const resolvedToday = tickets.filter((t) => t.resolvedAt && day && dayKey(new Date(t.resolvedAt)) === day);
  const timeToDone = median(resolvedToday.map((t) => new Date(t.resolvedAt!).getTime() - new Date(t.createdAt).getTime()));
  const eur = touched.reduce((a, k) => a + (costs[k]?.eur ?? 0), 0);
  const hours = Array.from({ length: 24 }, (_, h) => events.filter((e) => e.at.getHours() === h).length);
  const peak = Math.max(1, ...hours);
  const decisionKinds = decisions.reduce<Record<string, number>>((a, i) => ((a[i.kind] = (a[i.kind] ?? 0) + 1), a), {});

  const step = (n: number) => {
    if (!date) return;
    const next = dayKey(addDays(date, n));
    if (next >= minDay && next <= maxDay) onDay(next);
  };

  return (
    <Dialog open={day !== null} onOpenChange={(o) => !o && onDay(null)}>
      <DialogContent
        className="max-h-[88vh] gap-0 overflow-y-auto rounded-none border-hr-line-strong bg-hr-surface p-0 sm:max-w-3xl"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") step(-1);
          if (e.key === "ArrowRight") step(1);
        }}
      >
        <DialogHeader className="border-b border-hr-line px-6 pb-5 pt-6 text-left">
          <div className="flex items-center gap-2 pr-8 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            <button type="button" aria-label="Previous day" disabled={!day || day <= minDay} onClick={() => step(-1)} className="grid size-6 place-items-center border border-hr-line hover:border-hr-ink-strong disabled:opacity-40">
              <ChevronLeft className="size-3.5" />
            </button>
            <button type="button" aria-label="Next day" disabled={!day || day >= maxDay} onClick={() => step(1)} className="grid size-6 place-items-center border border-hr-line hover:border-hr-ink-strong disabled:opacity-40">
              <ChevronRight className="size-3.5" />
            </button>
            <span className="ml-1">{date && differenceInCalendarDays(new Date(), date) === 0 ? "Today" : date ? format(date, "EEEE") : ""} · ← → to move</span>
          </div>
          <DialogTitle className="mt-2 text-[28px]">{date ? format(date, "d MMMM yyyy") : ""}</DialogTitle>
          <DialogDescription>
            {events.length
              ? `${touched.length} ticket${touched.length === 1 ? "" : "s"} touched · ${events.length} event${events.length === 1 ? "" : "s"}`
              : "Nothing happened on this day."}
          </DialogDescription>
        </DialogHeader>

        {events.length > 0 && (
          <div className="space-y-8 px-6 py-6">
            <div className="grid grid-cols-2 gap-px border border-hr-line bg-hr-line sm:grid-cols-3">
              <Tile label="Started" value={String(c.started ?? 0)} note={`${c.fixed ?? 0} fixes tested · ${c.pr ?? 0} PRs opened`} />
              <Tile label="Merged / in production" value={`${c.merged ?? 0} / ${c.deployed ?? 0}`} note={`${c.reopened ?? 0} reopened`} />
              <Tile label="Done in Jira" value={String(c.resolved ?? 0)} note={timeToDone !== undefined ? `median ${fmtDuration(timeToDone)} from start` : "none closed"} />
              <Tile label="Your decisions" value={String(decisions.length)} note={Object.entries(decisionKinds).map(([k, n]) => `${n} ${DECISION_WORD[k] ?? k}`).join(" · ") || "none answered"} />
              <Tile label="Jira comments" value={String(c.commented ?? 0)} note="posted by the dashboard" />
              <Tile label="Claude on these tickets" value={fmtEur(eur) ?? "—"} note="whole-ticket estimate, all days" />
            </div>

            <div>
              <h3 className="mb-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Breakdown</h3>
              <div className="flex h-2.5 w-full overflow-hidden bg-hr-line/40">
                {KINDS.filter((k) => c[k.id]).map((k) => (
                  <span key={k.id} className={cn("h-full", k.mark)} style={{ width: `${(c[k.id] / events.length) * 100}%` }} title={`${k.label}: ${c[k.id]}`} />
                ))}
              </div>
              <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-hr-ink-2">
                {KINDS.filter((k) => c[k.id]).map((k) => (
                  <li key={k.id} className="flex items-center gap-1.5">
                    <Sq className={k.mark} /> {k.label} <span className="tabular-nums text-hr-ink-3">{c[k.id]}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h3 className="mb-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">By hour</h3>
              <div className="flex h-14 items-end gap-[2px]">
                {hours.map((n, h) => (
                  <span key={h} className="flex-1 bg-hr-ink-strong/80" style={{ height: n ? `${Math.max(8, (n / peak) * 100)}%` : 1, opacity: n ? 1 : 0.25 }} title={`${String(h).padStart(2, "0")}:00 · ${n}`} />
                ))}
              </div>
              <div className="mt-1 flex justify-between font-mono text-[9px] text-hr-ink-3">
                <span>00</span>
                <span>06</span>
                <span>12</span>
                <span>18</span>
                <span>23</span>
              </div>
            </div>

            {byTicket.size > 0 && (
              <div>
                <h3 className="mb-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Tickets · {byTicket.size}</h3>
                <ul className="divide-y divide-hr-line border-y border-hr-line">
                  {[...byTicket.entries()].map(([key, evs]) => {
                    const t = ticketMap.get(key);
                    return (
                      <li key={key} className="py-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Link href={`/tickets/${key}`} className="font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                            {key}
                          </Link>
                          {t && <TicketPhaseBadge ticket={t} />}
                          {t && (
                            <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                              {usageLabel(t).short}
                              {fmtEur(costs[key]?.eur) ? ` · ${fmtEur(costs[key]?.eur)}` : ""}
                            </span>
                          )}
                        </div>
                        {t?.jira?.summary && <p className="mt-1 line-clamp-1 text-[13px] text-hr-ink-2">{t.jira.summary}</p>}
                        {(t?.jira?.bank || t?.triage?.driver) && (
                          <p className="mt-0.5 text-[11px] text-hr-ink-3">{[t.jira?.bank, t.triage?.driver, t.pr?.number && `PR #${t.pr.number}`].filter(Boolean).join(" · ")}</p>
                        )}
                        <ul className="mt-2 flex flex-wrap gap-1.5">
                          {evs.map((e, n) => (
                            <li key={n} className="inline-flex items-center gap-1.5 border border-hr-line px-1.5 py-0.5 text-[11px] text-hr-ink-2">
                              <Sq className={KIND[e.kind].mark} />
                              {KIND[e.kind].label}
                              <span className="font-mono text-[10px] tabular-nums text-hr-ink-3">{format(e.at, "HH:mm")}</span>
                            </li>
                          ))}
                        </ul>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {decisions.length > 0 && (
              <div>
                <h3 className="mb-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Your decisions · {decisions.length}</h3>
                <ul className="divide-y divide-hr-line border-y border-hr-line">
                  {decisions.map((i, n) => (
                    <li key={i.id ?? n} className="flex items-baseline gap-3 py-2 text-[12px]">
                      <span className="w-10 shrink-0 font-mono text-[10px] tabular-nums text-hr-ink-3">{format(new Date(i.resolvedAt!), "HH:mm")}</span>
                      <span className="w-20 shrink-0 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{i.kind}</span>
                      <span className="min-w-0 flex-1 truncate text-hr-ink-strong" title={i.title}>
                        {i.title ?? "—"}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-hr-ink-3">{interactionKey(i.ticketKey)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
