import { addWeeks, format, getISOWeek, startOfISOWeek, startOfMonth } from "date-fns";
import type { StatRecord } from "@/lib/team-stats";
import type { Interaction, Ticket, TriageItem } from "@/lib/types";
import { costBasis, ticketEur, usageUnits, type CostBasis } from "./cost";
import { myComments, type MyCommentsState } from "./my-comments";
import { runtime } from "./runtime";
import { teamStats } from "./team-stats";
import { project } from "./project";

/**
 * "Pilot report": what Ticket Pilot itself did and cost, to judge whether the tool is worth more investment.
 *
 * Attribution rules (Claude usage has no per-day split, so a ticket's whole usage goes to one place):
 * - Claude € / active time of a ticket count in the period the ticket was ADDED to the dashboard.
 * - "€ per resolved ticket" = lifetime € of the tickets resolved in the period ÷ how many.
 * - Every other event counts in the period it happened (PR opened / merged, comment posted, card answered…).
 */

export type PeriodId = "week" | "lastweek" | "month" | "all";
export const PERIOD_IDS: PeriodId[] = ["week", "lastweek", "month", "all"];

const DAY = 86_400_000;
const WEEKS = 12;

const ms = (iso?: string | null) => (iso ? Date.parse(iso) : NaN);
const within = (iso: string | undefined | null, from: number, to: number) => {
  const x = ms(iso);
  return x >= from && x < to;
};

function quantile(xs: number[], q: number): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const median = (xs: number[]) => quantile(xs, 0.5);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function periodRange(id: PeriodId, now = new Date()): { from: number; to: number; label: string } {
  const week = startOfISOWeek(now).getTime();
  switch (id) {
    case "week":
      return { from: week, to: now.getTime() + 1, label: `Week ${getISOWeek(now)} · since ${format(week, "EEE dd MMM")}` };
    case "lastweek": {
      const from = addWeeks(week, -1).getTime();
      return { from, to: week, label: `Week ${getISOWeek(from)} · ${format(from, "dd MMM")} – ${format(week - 1, "dd MMM")}` };
    }
    case "month": {
      const from = startOfMonth(now).getTime();
      return { from, to: now.getTime() + 1, label: `${format(from, "MMMM yyyy")} so far` };
    }
    case "all":
      return { from: -Infinity, to: now.getTime() + 1, label: "Since the first ticket" };
  }
}

// ------------------------------------------------------------------ stalls

/** Timestamps of the watchdog's "⏸ Looks stuck" lines in a ticket's log. */
function stallsOf(key: string): string[] {
  return runtime().store.logTimes(key, "⏸ Looks stuck");
}

// ------------------------------------------------------------------ human wait

/** Cards that made a ticket wait for you: resolved ones, plus the pending ones up to now. Cancelled cards were superseded. */
function waitIntervals(interactions: Interaction[], now: number) {
  const per = new Map<string, [number, number][]>();
  for (const i of interactions) {
    if (i.status === "cancelled") continue;
    const a = ms(i.createdAt);
    const b = i.status === "pending" ? now : ms(i.resolvedAt);
    if (!(b >= a)) continue;
    const list = per.get(i.ticketKey) ?? [];
    list.push([a, b]);
    per.set(i.ticketKey, list);
  }
  return per;
}

/** Union length of intervals, clipped to [from, to): two cards open at once are one wait. */
function unionMs(list: [number, number][] = [], from = -Infinity, to = Infinity) {
  const xs = list
    .map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0;
  let cur: [number, number] | undefined;
  for (const iv of xs) {
    if (!cur || iv[0] > cur[1]) {
      if (cur) total += cur[1] - cur[0];
      cur = [...iv];
    } else cur[1] = Math.max(cur[1], iv[1]);
  }
  if (cur) total += cur[1] - cur[0];
  return total;
}

// ------------------------------------------------------------------ per ticket

/** "[esp:acme:datafeed] …" → "esp:acme:datafeed". */
const bracket = (summary?: string) => summary?.match(/^\s*\[([^\]]+)\]/)?.[1]?.trim();
export const driverOf = (t: Ticket) => t.triage?.driver || bracket(t.jira?.summary) || "Unknown";
export const clientOf = (t: Ticket) => t.jira?.client?.trim() || "Not set";

/** Every Jira comment the dashboard posted on a ticket (current notice + earlier passes), deduplicated. */
function postedComments(t: Ticket): string[] {
  const at = new Set<string>();
  if (t.customerNotice?.status === "posted" && t.customerNotice.postedAt) at.add(t.customerNotice.postedAt);
  for (const r of t.rounds ?? []) if (r.notice?.postedAt) at.add(r.notice.postedAt);
  return [...at];
}

export interface BreakdownRow {
  id: string;
  label: string;
  sub?: string;
  tickets: number;
  resolved: number;
  eur: number | null;
  units: number;
  activeMs: number;
  decisions: number;
  waitMs: number;
  /** Median added → resolved of the resolved ones (a ticket row: its own, or so far when open). */
  wallMs?: number;
  open?: boolean;
}

// ------------------------------------------------------------------ report

export interface Counts {
  tickets: { handled: number; resolved: number; stillOpen: number; reopenedTickets: number; reopenPasses: number; auto: number; openNow: number };
  code: { prsOpened: number; prsMerged: number; autoMerged: number; codexFixed: number; codexDeclined: number; deploys: number; verifiedOk: number; verifiedFailed: number };
  comments: { posted: number; mine: number; mineOnDashboard: number };
  human: {
    answered: number;
    answerMedianMs?: number;
    answerP90Ms?: number;
    waitMs: number;
    waitPerTicketMedianMs?: number;
    pendingNow: number;
    stalls: number;
    stalledTickets: number;
    notesSaved: number;
    notesProposed: number;
    reviews: { total: number; reply: number; rerun: number; ignore: number };
  };
  triage: { done: number; needsFields: number; failed: number };
  time: { addedToResolvedMedianMs?: number; addedToResolvedP90Ms?: number; resolvedN: number; claudeActiveMs: number; claudeActivePerTicketMedianMs?: number };
  money: { eur: number | null; eurResolved: number | null; perResolvedEur: number | null; units: number };
}

export interface WeekRow extends Pick<Counts["tickets"], "handled" | "resolved" | "reopenPasses"> {
  start: string;
  label: string;
  title: string;
  prsOpened: number;
  prsMerged: number;
  deploys: number;
  posted: number;
  mine: number;
  answered: number;
  triaged: number;
  eur: number | null;
  activeMs: number;
  /** Your support tickets moved to Done in Jira that week: through Ticket Pilot, and the rest. */
  jiraMinePilot: number;
  jiraMineOther: number;
  /** The rest of the team's support tickets Done that week. */
  jiraTeam: number;
}

export interface CompareGroup {
  id: "pilot" | "team" | "mine-by-hand" | "mine-before";
  label: string;
  note: string;
  n: number;
  perWeek?: number;
  createdToDoneMedianMs?: number;
  cycleMedianMs?: number;
  reopenRate?: number;
  /** Ticket Pilot only: added to the dashboard → Done. */
  addedToDoneMedianMs?: number;
}

export interface PilotReport {
  generatedAt: string;
  period: { id: PeriodId; label: string; from: string | null; to: string };
  firstTicketAt?: string;
  counts: Counts;
  weeks: WeekRow[];
  compare: { me?: string; groups: CompareGroup[]; syncedAt?: string; note: string };
  breakdown: { tickets: BreakdownRow[]; clients: BreakdownRow[]; drivers: BreakdownRow[] };
  basis: CostBasis;
  myComments: { state: MyCommentsState; total: number };
  summary: { title: string; text: string };
}

function counts(
  tickets: Ticket[],
  interactions: Interaction[],
  waits: Map<string, [number, number][]>,
  triage: TriageItem[],
  mine: { created: string; issue: string }[],
  basis: CostBasis,
  from: number,
  to: number,
): Counts {
  const added = tickets.filter((t) => within(t.createdAt, from, to));
  const resolved = tickets.filter((t) => within(t.resolvedAt, from, to));
  const reopenEvents = tickets.flatMap((t) => (t.rounds ?? []).filter((r) => within(r.endedAt, from, to)).map(() => t.key));
  const prOpened = tickets.filter((t) => within(t.pr?.openedAt, from, to));
  const threads = prOpened.flatMap((t) => t.codex?.threads ?? []);
  const verified = tickets.filter((t) => t.verify?.ok !== undefined && within(t.verify.checkedAt, from, to));

  const answered = interactions.filter((i) => i.status === "resolved" && within(i.resolvedAt, from, to));
  const answerMs = answered.map((i) => ms(i.resolvedAt) - ms(i.createdAt)).filter((x) => x >= 0);
  const waitPer = [...waits.entries()].map(([, list]) => unionMs(list, from, to)).filter((x) => x > 0);

  const stallAt = tickets.map((t) => stallsOf(t.key).filter((s) => within(s, from, to)));
  const reviews = tickets.map((t) => t.commentReview).filter((r) => r && within(r.at, from, to));

  const dashboard = new Map(tickets.map((t) => [t.key, ms(t.createdAt)]));
  const mineIn = mine.filter((c) => within(c.created, from, to));

  const eurOf = (list: Ticket[]) => (basis.eurPerUnit === null ? null : sum(list.map((t) => ticketEur(t, basis) ?? 0)));
  const eurResolved = eurOf(resolved);
  const wall = resolved.map((t) => ms(t.resolvedAt) - ms(t.createdAt)).filter((x) => x >= 0);
  const active = added.map((t) => t.agent.usage?.activeMs ?? 0);

  return {
    tickets: {
      handled: added.length,
      resolved: resolved.length,
      stillOpen: added.filter((t) => !t.resolvedAt).length,
      reopenedTickets: new Set(reopenEvents).size,
      reopenPasses: reopenEvents.length,
      auto: tickets.filter((t) => t.origin?.kind === "related" && within(t.origin.at ?? t.createdAt, from, to)).length,
      openNow: tickets.filter((t) => !t.resolvedAt).length,
    },
    code: {
      prsOpened: prOpened.length,
      prsMerged: tickets.filter((t) => within(t.pr?.mergedAt, from, to)).length,
      autoMerged: tickets.filter((t) => within(t.pr?.autoMergedAt, from, to)).length,
      codexFixed: threads.filter((x) => x.action === "fixed").length,
      codexDeclined: threads.filter((x) => x.action === "declined").length,
      deploys: tickets.filter((t) => within(t.deploy?.deployedAt, from, to)).length,
      verifiedOk: verified.filter((t) => t.verify!.ok).length,
      verifiedFailed: verified.filter((t) => !t.verify!.ok).length,
    },
    comments: {
      posted: sum(tickets.map((t) => postedComments(t).filter((p) => within(p, from, to)).length)),
      mine: mineIn.length,
      mineOnDashboard: mineIn.filter((c) => dashboard.has(c.issue) && ms(c.created) >= dashboard.get(c.issue)!).length,
    },
    human: {
      answered: answered.length,
      answerMedianMs: median(answerMs),
      answerP90Ms: quantile(answerMs, 0.9),
      waitMs: sum(waitPer),
      waitPerTicketMedianMs: median(waitPer),
      pendingNow: interactions.filter((i) => i.status === "pending").length,
      stalls: sum(stallAt.map((s) => s.length)),
      stalledTickets: stallAt.filter((s) => s.length).length,
      notesSaved: tickets.filter((t) => t.learning?.status === "saved" && within(t.learning.at, from, to)).length,
      notesProposed: tickets.filter((t) => t.learning && ["proposed", "saved", "skipped"].includes(t.learning.status) && within(t.learning.at, from, to)).length,
      reviews: {
        total: reviews.length,
        reply: reviews.filter((r) => r!.recommendation === "reply").length,
        rerun: reviews.filter((r) => r!.recommendation === "rerun").length,
        ignore: reviews.filter((r) => r!.recommendation === "ignore").length,
      },
    },
    triage: {
      done: triage.filter((i) => i.step === "done" && within(i.finishedAt, from, to)).length,
      needsFields: triage.filter((i) => i.step === "needs-fields" && within(i.finishedAt ?? i.startedAt, from, to)).length,
      failed: triage.filter((i) => i.step === "failed" && within(i.finishedAt ?? i.startedAt, from, to)).length,
    },
    time: {
      addedToResolvedMedianMs: median(wall),
      addedToResolvedP90Ms: quantile(wall, 0.9),
      resolvedN: wall.length,
      claudeActiveMs: sum(active),
      claudeActivePerTicketMedianMs: median(active.filter((x) => x > 0)),
    },
    money: {
      eur: eurOf(added),
      eurResolved,
      perResolvedEur: eurResolved !== null && resolved.length ? eurResolved / resolved.length : null,
      units: sum(added.map((t) => usageUnits(t.agent.usage))),
    },
  };
}

// ------------------------------------------------------------------ Jira comparison

const isDoneRec = (r: StatRecord) => r.outcome === "done" && Boolean(r.resolvedAt);

function group(records: StatRecord[], from: number, to: number) {
  const created = records.map((r) => ms(r.resolvedAt) - ms(r.created)).filter((x) => x >= 0);
  const cycle = records.map((r) => (r.startedAt ? ms(r.resolvedAt) - ms(r.startedAt) : NaN)).filter((x) => x >= 0);
  // A part-week counts as a whole week: never extrapolate two days into a weekly rate.
  const weeks = Number.isFinite(from) ? Math.max(1, Math.ceil((to - from) / (7 * DAY) - 0.05)) : undefined;
  return {
    n: records.length,
    perWeek: weeks ? records.length / weeks : undefined,
    createdToDoneMedianMs: median(created),
    cycleMedianMs: median(cycle),
    reopenRate: records.length ? records.filter((r) => r.reopens.length).length / records.length : undefined,
  };
}

function compare(all: StatRecord[], tickets: Ticket[], from: number, to: number, firstAt: number) {
  const dash = new Map(tickets.map((t) => [t.key, t]));
  const sup = all.filter((r) => (!project().jira.issueType || r.type === project().jira.issueType) && isDoneRec(r));
  // Resolved through Ticket Pilot = on the dashboard and moved to Done after it was added there.
  const throughPilot = (r: StatRecord) => dash.has(r.key) && ms(r.resolvedAt) >= ms(dash.get(r.key)!.createdAt);
  const pilotAll = sup.filter(throughPilot);
  const ownerCount = new Map<string, number>();
  for (const r of pilotAll) if (r.owner) ownerCount.set(r.owner, (ownerCount.get(r.owner) ?? 0) + 1);
  const me = [...ownerCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

  // "All" starts with the first dashboard ticket: the team comparison covers the same weeks.
  const lo = Number.isFinite(from) ? from : firstAt;
  const inPeriod = sup.filter((r) => within(r.resolvedAt, lo, to));
  const pilot = inPeriod.filter(throughPilot);
  const team = inPeriod.filter((r) => !dash.has(r.key) && r.owner !== me);
  // Baseline: your own support tickets resolved in the 12 weeks before Ticket Pilot.
  const beforeFrom = startOfISOWeek(firstAt).getTime() - WEEKS * 7 * DAY;
  const beforeTo = startOfISOWeek(firstAt).getTime();
  const before = me ? sup.filter((r) => r.owner === me && within(r.resolvedAt, beforeFrom, beforeTo)) : [];

  const pilotAdded = pilot.map((r) => ms(r.resolvedAt) - ms(dash.get(r.key)!.createdAt)).filter((x) => x >= 0);
  const groups: CompareGroup[] = [
    {
      id: "pilot",
      label: "Through Ticket Pilot",
      note: "support tickets on the dashboard moved to Done after they were added",
      ...group(pilot, lo, to),
      addedToDoneMedianMs: median(pilotAdded),
    },
    { id: "team", label: "Rest of the team", note: "Other support tickets moved to Done in the same period, by other tech owners", ...group(team, lo, to) },
  ];
  const mineByHand = me ? inPeriod.filter((r) => !throughPilot(r) && r.owner === me) : [];
  if (mineByHand.length)
    groups.push({ id: "mine-by-hand", label: "You, by hand", note: "Your other support tickets moved to Done in the same period, without the tool", ...group(mineByHand, lo, to) });
  if (me)
    groups.push({
      id: "mine-before",
      label: "You, before Ticket Pilot",
      note: `Your support tickets moved to Done in the ${WEEKS} weeks before ${format(beforeTo, "dd MMM")}`,
      ...group(before, beforeFrom, beforeTo),
    });

  // Per ISO week, for the trend chart.
  const weekly = (start: number, end: number) => {
    const w = sup.filter((r) => within(r.resolvedAt, start, end));
    return {
      jiraMinePilot: w.filter(throughPilot).length,
      jiraMineOther: w.filter((r) => !throughPilot(r) && me && r.owner === me).length,
      jiraTeam: w.filter((r) => !throughPilot(r) && r.owner !== me).length,
    };
  };
  return { me, groups, weekly };
}

// ------------------------------------------------------------------ breakdown

function breakdown(tickets: Ticket[], waits: Map<string, [number, number][]>, decisions: Map<string, number>, basis: CostBasis, now: number) {
  const row = (t: Ticket): BreakdownRow => {
    const end = t.resolvedAt ? ms(t.resolvedAt) : now;
    return {
      id: t.key,
      label: t.key,
      sub: t.jira?.summary,
      tickets: 1,
      resolved: t.resolvedAt ? 1 : 0,
      eur: ticketEur(t, basis),
      units: usageUnits(t.agent.usage),
      activeMs: t.agent.usage?.activeMs ?? 0,
      decisions: decisions.get(t.key) ?? 0,
      waitMs: unionMs(waits.get(t.key)),
      wallMs: Math.max(0, end - ms(t.createdAt)),
      open: !t.resolvedAt,
    };
  };
  const rows = tickets.map(row);
  const byKey = new Map(rows.map((r) => [r.id, r]));
  const roll = (keyOf: (t: Ticket) => string): BreakdownRow[] => {
    const map = new Map<string, Ticket[]>();
    for (const t of tickets) map.set(keyOf(t), [...(map.get(keyOf(t)) ?? []), t]);
    return [...map.entries()].map(([label, list]) => {
      const rs = list.map((t) => byKey.get(t.key)!);
      const done = rs.filter((r) => !r.open);
      return {
        id: label,
        label,
        sub: list.map((t) => t.key).join(" · "),
        tickets: rs.length,
        resolved: done.length,
        eur: basis.eurPerUnit === null ? null : sum(rs.map((r) => r.eur ?? 0)),
        units: sum(rs.map((r) => r.units)),
        activeMs: sum(rs.map((r) => r.activeMs)),
        decisions: sum(rs.map((r) => r.decisions)),
        waitMs: sum(rs.map((r) => r.waitMs)),
        wallMs: median(done.map((r) => r.wallMs!)),
      };
    });
  };
  return { tickets: rows, clients: roll(clientOf), drivers: roll(driverOf) };
}

// ------------------------------------------------------------------ Spanish summary

const es = (n: number, d = 0) => n.toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d });
const eurEs = (n: number) => `${es(n, n < 100 ? 2 : 0)} €`;
const plural = (n: number, one: string, many: string) => `${es(n)} ${n === 1 ? one : many}`;
function durEs(msv?: number) {
  if (msv === undefined) return "—";
  const m = Math.round(msv / 60_000);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = msv / 3_600_000;
  if (h < 48) return `${es(h, h < 10 ? 1 : 0)} h`;
  return `${es(h / 24, 1)} días`;
}

const PERIOD_ES: Record<PeriodId, string> = { week: "Esta semana", lastweek: "La semana pasada", month: "Este mes", all: "Desde que empecé con Ticket Pilot" };

function summary(id: PeriodId, c: Counts, configured: boolean): { title: string; text: string } {
  const lead = PERIOD_ES[id];
  const lines: string[] = [];
  if (!c.tickets.handled && !c.tickets.resolved && !c.code.prsOpened && !c.human.answered)
    return { title: id === "week" || id === "lastweek" ? "Weekly summary" : "Summary", text: `${lead} no he usado Ticket Pilot (${plural(c.comments.mine, "comentario", "comentarios")} en Jira con mi cuenta).` };
  const reopened = c.tickets.reopenedTickets ? `; ${plural(c.tickets.reopenedTickets, "se ha tenido que reabrir", "se han tenido que reabrir")}` : "";
  lines.push(
    `${lead} he resuelto ${plural(c.tickets.resolved, "ticket de soporte", "tickets de soporte")} con Ticket Pilot y he añadido ${es(c.tickets.handled)} (quedan ${es(c.tickets.stillOpen)} abiertos)${reopened}.`,
  );
  lines.push(
    `He abierto ${plural(c.code.prsOpened, "PR", "PRs")} y mergeado ${es(c.code.prsMerged)}; ${plural(c.code.verifiedOk, "fix está verificado", "fixes están verificados")} en producción.`,
  );
  lines.push(`He publicado ${plural(c.comments.posted, "comentario", "comentarios")} en Jira desde la herramienta (${es(c.comments.mine)} en total con mi cuenta).`);
  const hours = c.time.claudeActiveMs / 3_600_000;
  if (configured && c.money.eur !== null) {
    const per = c.money.perResolvedEur !== null ? `, unos ${eurEs(c.money.perResolvedEur)} por ticket resuelto` : "";
    lines.push(`Claude ha trabajado ${es(hours, 1)} h en estos tickets, con un coste estimado de ${eurEs(c.money.eur)}${per}.`);
  } else {
    lines.push(`Claude ha trabajado ${es(hours, 1)} h en estos tickets (el coste en € aún no está configurado).`);
  }
  if (c.human.answered) lines.push(`He respondido ${plural(c.human.answered, "decisión", "decisiones")} de Claude; la mitad en menos de ${durEs(c.human.answerMedianMs)}.`);
  return { title: id === "week" || id === "lastweek" ? "Weekly summary" : "Summary", text: lines.join("\n") };
}

// ------------------------------------------------------------------ entry point

export function pilotReport(id: PeriodId, now = new Date()): PilotReport {
  const rt = runtime();
  const nowMs = now.getTime();
  const tickets = rt.store.listTickets();
  const interactions = rt.store.listInteractions();
  const triage = rt.triage?.list() ?? [];
  const basis = costBasis();
  const comments = myComments();
  comments.ensureFresh();
  const stats = teamStats();
  stats.ensureFresh();
  const mine = comments.list();

  const { from, to, label } = periodRange(id, now);
  const firstAt = Math.min(...tickets.map((t) => ms(t.createdAt)).filter(Number.isFinite), nowMs);
  const waits = waitIntervals(interactions, nowMs);
  const decisions = new Map<string, number>();
  for (const i of interactions) if (i.status === "resolved") decisions.set(i.ticketKey, (decisions.get(i.ticketKey) ?? 0) + 1);

  const c = counts(tickets, interactions, waits, triage, mine, basis, from, to);
  const cmp = compare(stats.all(), tickets, from, to, firstAt);

  const thisWeek = startOfISOWeek(now).getTime();
  const weeks: WeekRow[] = Array.from({ length: WEEKS }, (_, i) => {
    const start = addWeeks(thisWeek, i - (WEEKS - 1)).getTime();
    const end = Math.min(addWeeks(start, 1).getTime(), nowMs + 1);
    const w = counts(tickets, interactions, waits, triage, mine, basis, start, end);
    return {
      start: new Date(start).toISOString(),
      label: format(start, "dd MMM"),
      title: `Week ${getISOWeek(start)} · ${format(start, "dd MMM yyyy")}`,
      handled: w.tickets.handled,
      resolved: w.tickets.resolved,
      reopenPasses: w.tickets.reopenPasses,
      prsOpened: w.code.prsOpened,
      prsMerged: w.code.prsMerged,
      deploys: w.code.deploys,
      posted: w.comments.posted,
      mine: w.comments.mine,
      answered: w.human.answered,
      triaged: w.triage.done,
      eur: w.money.eur,
      activeMs: w.time.claudeActiveMs,
      ...cmp.weekly(start, end),
    };
  });

  const inPeriod = tickets.filter((t) => within(t.createdAt, from, to));

  return {
    generatedAt: now.toISOString(),
    period: { id, label, from: Number.isFinite(from) ? new Date(from).toISOString() : null, to: new Date(Math.min(to, nowMs)).toISOString() },
    firstTicketAt: tickets.length ? new Date(firstAt).toISOString() : undefined,
    counts: c,
    weeks,
    compare: {
      me: cmp.me,
      groups: cmp.groups,
      syncedAt: stats.state.syncedAt,
      note:
        "Jira times run from the Jira dates, so a backlog ticket added to Ticket Pilot carries the weeks it waited before. Reopen rates of tickets closed in the last days are provisional: they have had little time to come back.",
    },
    breakdown: breakdown(inPeriod, waits, decisions, basis, nowMs),
    basis,
    myComments: { state: comments.state, total: mine.length },
    summary: summary(id, c, basis.configured),
  };
}
