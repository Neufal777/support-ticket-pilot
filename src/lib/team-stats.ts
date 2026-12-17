import { addMonths, addQuarters, addWeeks, addYears, format, getISOWeek, startOfISOWeek, startOfMonth, startOfQuarter, startOfYear } from "date-fns";

/** One Jira ticket as the Team stats tab needs it: fields plus what its changelog says. */
export interface StatRecord {
  key: string;
  summary: string;
  type: string;
  status: string;
  /** Jira status category of the current status. */
  cat: "new" | "indeterminate" | "done";
  priority?: string;
  created: string;
  updated: string;
  /** When it entered the closed status it is in now (Done / Canceled / Won't do). */
  resolvedAt?: string;
  outcome?: "done" | "cancelled";
  /** Tech owner = the technician who resolved it. */
  owner?: string;
  /** Tech support = who triaged it. */
  support?: string;
  assignee?: string;
  reporter?: string;
  incidents: string[];
  banks: string[];
  client?: string;
  /** Each time it left a closed status (Done / Canceled / Won't do). */
  reopens: string[];
  /** Each time it came back from Waiting for customer to work. */
  customerReturns: string[];
  /** First status change: when someone first picked it up. */
  firstMoveAt?: string;
  /**
   * When work started: the first move out of the queue (new, triage, backlog, ready to do…) into a work
   * status or straight to Done. null = never started; missing = synced before this field existed.
   */
  startedAt?: string | null;
  /** Milliseconds spent in each status, finished stays only. */
  inStatus: Record<string, number>;
  /** Since when it is in its current status. */
  statusSince: string;
}

export const WAITING_STATUS = /^waiting for customer$/i;
export const CANCELLED_STATUS = /cancel|won.?t do|not required/i;
/** Statuses where a ticket sits closed (time there before a reopen is not work). */
const CLOSED_NAME = /^(done|closed|resolved)$|cancel|won.?t do|not required/i;

export type Period = "week" | "month" | "quarter" | "year";
export const PERIODS: { id: Period; label: string; count: number }[] = [
  { id: "week", label: "Weekly", count: 12 },
  { id: "month", label: "Monthly", count: 12 },
  { id: "quarter", label: "Quarterly", count: 8 },
  { id: "year", label: "Yearly", count: 6 },
];

export const NO_OWNER = "No tech owner";
export const NO_SUPPORT = "No tech support";

export interface StatsQuery {
  types: string[];
  period: Period;
  owner?: string;
  /** Tech owners to compare side by side. */
  compare?: string[];
}

/** Rolling windows for "started and finished inside the same window". */
export const SAME_WINDOWS = [
  { id: "7d", label: "Last 7 days", days: 7 },
  { id: "30d", label: "Last 30 days", days: 30 },
  { id: "90d", label: "Last 90 days", days: 90 },
  { id: "365d", label: "Last 12 months", days: 365 },
] as const;

export interface SameWindow {
  id: string;
  label: string;
  /** Work started in the window. */
  started: number;
  /** Started in the window and moved to Done in the same window. */
  finished: number;
  /** finished / started. */
  rate?: number;
  /** Median start → Done of the finished ones. */
  cycleMedian?: number;
}

export interface PersonStats {
  name: string;
  resolved: number;
  cancelled: number;
  share: number;
  ttrMedian?: number;
  activeMedian?: number;
  cycleMedian?: number;
  within7d?: number;
  reopened: number;
  reopenRate?: number;
  /** Times its resolved tickets came back from Waiting for customer, per ticket. */
  returnsPerTicket?: number;
  openNow: number;
  waitingNow: number;
  oldestOpenMs?: number;
  same: SameWindow[];
  perPeriod: { resolved: number; started: number; sameBucket: number; cycleMedian?: number }[];
  banks: Breakdown[];
  incidents: Breakdown[];
}

export interface Bucket {
  start: number;
  end: number;
  label: string;
  /** Long label for tooltips and tables. */
  title: string;
  created: number;
  resolved: number;
  cancelled: number;
  reopens: number;
  /** Tickets resolved in the bucket that were reopened at some point. */
  reopenedResolved: number;
  ttrMedian?: number;
  ttrP75?: number;
  within7d?: number;
  /** Not closed at the end of the bucket (Waiting for customer included). */
  openAtEnd: number;
  /** Work started in the bucket. */
  started: number;
  /** Started in the bucket and moved to Done in that same bucket. */
  sameBucket: number;
  /** Median start → Done of the tickets resolved in the bucket. */
  cycleMedian?: number;
}

export interface OwnerRow {
  name: string;
  resolved: number;
  cancelled: number;
  share: number;
  ttrMedian?: number;
  activeMedian?: number;
  cycleMedian?: number;
  reopened: number;
  reopenRate?: number;
  openNow: number;
  waitingNow: number;
  perPeriod: number[];
  /** Started and finished inside each SAME_WINDOWS window. */
  same: number[];
}

export interface SupportRow {
  name: string;
  triaged: number;
  pickupMedian?: number;
  perPeriod: number[];
}

export interface Breakdown {
  name: string;
  created: number;
  resolved: number;
  open: number;
  ttrMedian?: number;
  reopenRate?: number;
}

export interface TicketLite {
  key: string;
  summary: string;
  status: string;
  owner?: string;
  type: string;
  created: string;
  resolvedAt?: string;
  reopens: number;
  lastReopenAt?: string;
  ageMs?: number;
  ttrMs?: number;
}

export interface TeamStats {
  window: { from: number; to: number; period: Period };
  headline: {
    created: number;
    resolved: number;
    cancelled: number;
    ttrMedian?: number;
    ttrP75?: number;
    reopenRate?: number;
    reopenedTickets: number;
    openNow: number;
    waitingNow: number;
    pickupMedian?: number;
    within7d?: number;
    cycleMedian?: number;
    /** Share of the tickets started in a period that were Done in that same period. */
    sameBucketRate?: number;
    prev: { created: number; resolved: number; ttrMedian?: number; reopenRate?: number; cycleMedian?: number };
  };
  buckets: Bucket[];
  owners: OwnerRow[];
  support: SupportRow[];
  incidents: Breakdown[];
  banks: Breakdown[];
  clients: Breakdown[];
  priorities: Breakdown[];
  statusTime: { status: string; median: number; share: number; n: number }[];
  aging: { label: string; working: number; waiting: number }[];
  openByStatus: { status: string; n: number }[];
  oldestOpen: TicketLite[];
  reopened: TicketLite[];
  slowest: TicketLite[];
  same: SameWindow[];
  /** False while some tickets were synced before the start date existed (a full re-read fills it). */
  startKnown: boolean;
  /** Tech owners to pick from in the comparison, most resolved first. */
  people: string[];
  compare: PersonStats[];
}

// ------------------------------------------------------------------ helpers

const DAY = 86_400_000;
const t = (iso?: string) => (iso ? new Date(iso).getTime() : NaN);

export function quantile(values: number[], q: number): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const median = (v: number[]) => quantile(v, 0.5);

const START: Record<Period, (d: number) => Date> = {
  week: (d) => startOfISOWeek(d),
  month: (d) => startOfMonth(d),
  quarter: (d) => startOfQuarter(d),
  year: (d) => startOfYear(d),
};
const ADD: Record<Period, (d: Date, n: number) => Date> = { week: addWeeks, month: addMonths, quarter: addQuarters, year: addYears };

function labels(period: Period, d: Date): { label: string; title: string } {
  switch (period) {
    case "week":
      return { label: format(d, "dd MMM"), title: `Week ${getISOWeek(d)} · ${format(d, "dd MMM yyyy")}` };
    case "month":
      return { label: format(d, "MMM yy"), title: format(d, "MMMM yyyy") };
    case "quarter":
      return { label: `Q${Math.floor(d.getMonth() / 3) + 1} ${format(d, "yy")}`, title: `Q${Math.floor(d.getMonth() / 3) + 1} ${format(d, "yyyy")}` };
    case "year":
      return { label: format(d, "yyyy"), title: format(d, "yyyy") };
  }
}

export const isClosed = (r: StatRecord) => r.cat === "done" && !WAITING_STATUS.test(r.status);
export const isWaiting = (r: StatRecord) => WAITING_STATUS.test(r.status);
const isDone = (r: StatRecord) => isClosed(r) && r.outcome === "done";
const ttr = (r: StatRecord) => t(r.resolvedAt) - t(r.created);
/** Resolution time minus the time spent waiting for the customer and sitting closed before a reopen. */
const activeTtr = (r: StatRecord) => ttr(r) - Object.entries(r.inStatus).reduce((s, [k, v]) => s + (WAITING_STATUS.test(k) || CLOSED_NAME.test(k) ? v : 0), 0);
/** Work time: from the first move into work to Done. */
const cycle = (r: StatRecord) => (r.startedAt ? t(r.resolvedAt) - t(r.startedAt) : NaN);
const finite = (v: number[]) => v.filter((x) => Number.isFinite(x) && x >= 0);
const inRange = (ms: number, from: number, to: number) => ms >= from && ms < to;

/** Closed at a given instant: it is closed now and was already closed then (approximation for older reopens). */
function openAt(r: StatRecord, at: number) {
  if (t(r.created) >= at) return false;
  if (!isClosed(r)) return true;
  return t(r.resolvedAt) > at;
}

function lite(r: StatRecord, now: number): TicketLite {
  return {
    key: r.key,
    summary: r.summary,
    status: r.status,
    owner: r.owner,
    type: r.type,
    created: r.created,
    resolvedAt: isClosed(r) ? r.resolvedAt : undefined,
    reopens: r.reopens.length,
    lastReopenAt: r.reopens[r.reopens.length - 1],
    ageMs: isClosed(r) ? undefined : now - t(r.created),
    ttrMs: isClosed(r) && r.resolvedAt ? ttr(r) : undefined,
  };
}

function breakdown(records: StatRecord[], keyOf: (r: StatRecord) => string[], from: number, to: number, limit: number): Breakdown[] {
  const map = new Map<string, { created: number; resolved: number; open: number; ttr: number[]; reopened: number }>();
  const get = (k: string) => {
    let v = map.get(k);
    if (!v) map.set(k, (v = { created: 0, resolved: 0, open: 0, ttr: [], reopened: 0 }));
    return v;
  };
  for (const r of records) {
    const keys = keyOf(r);
    const created = inRange(t(r.created), from, to);
    const resolved = isDone(r) && inRange(t(r.resolvedAt), from, to);
    const open = !isClosed(r);
    if (!created && !resolved && !open) continue;
    for (const k of keys.length ? keys : ["Not set"]) {
      const v = get(k);
      if (created) v.created++;
      if (open) v.open++;
      if (resolved) {
        v.resolved++;
        v.ttr.push(ttr(r));
        if (r.reopens.length) v.reopened++;
      }
    }
  }
  return [...map.entries()]
    .map(([name, v]) => ({ name, created: v.created, resolved: v.resolved, open: v.open, ttrMedian: median(v.ttr), reopenRate: v.resolved ? v.reopened / v.resolved : undefined }))
    .filter((b) => b.created || b.resolved)
    .sort((a, b) => b.created - a.created || b.resolved - a.resolved)
    .slice(0, limit);
}

/** Started inside each rolling window, and how many of those were Done inside the same window. */
function sameWindows(records: StatRecord[], now: number): SameWindow[] {
  return SAME_WINDOWS.map((w) => {
    const from = now - w.days * DAY;
    const started = records.filter((r) => r.startedAt && inRange(t(r.startedAt), from, now + 1));
    const finished = started.filter((r) => isDone(r) && inRange(t(r.resolvedAt), from, now + 1));
    return {
      id: w.id,
      label: w.label,
      started: started.length,
      finished: finished.length,
      rate: started.length ? finished.length / started.length : undefined,
      cycleMedian: median(finite(finished.map(cycle))),
    };
  });
}

/** One tech owner's numbers, for the side-by-side comparison. */
function personStats(typed: StatRecord[], name: string, ctx: { from: number; to: number; now: number; buckets: Bucket[]; bucketOf: (ms: number) => number; doneTotal: number }): PersonStats {
  const { from, to, now, buckets, bucketOf } = ctx;
  const mine = typed.filter((r) => (r.owner ?? NO_OWNER) === name);
  const done = mine.filter((r) => isDone(r) && inRange(t(r.resolvedAt), from, to));
  const cancelled = mine.filter((r) => isClosed(r) && r.outcome === "cancelled" && inRange(t(r.resolvedAt), from, to)).length;
  const open = mine.filter((r) => !isClosed(r));
  const ttrs = done.map(ttr);
  const reopened = done.filter((r) => r.reopens.length).length;
  const per = buckets.map(() => ({ resolved: 0, started: 0, sameBucket: 0, cycles: [] as number[] }));
  for (const r of mine) {
    const rb = isDone(r) ? bucketOf(t(r.resolvedAt)) : -1;
    if (rb >= 0) {
      per[rb].resolved++;
      per[rb].cycles.push(cycle(r));
    }
    const sb = r.startedAt ? bucketOf(t(r.startedAt)) : -1;
    if (sb >= 0) {
      per[sb].started++;
      if (rb === sb) per[sb].sameBucket++;
    }
  }
  return {
    name,
    resolved: done.length,
    cancelled,
    share: ctx.doneTotal ? done.length / ctx.doneTotal : 0,
    ttrMedian: median(ttrs),
    activeMedian: median(finite(done.map(activeTtr))),
    cycleMedian: median(finite(done.map(cycle))),
    within7d: ttrs.length ? ttrs.filter((x) => x <= 7 * DAY).length / ttrs.length : undefined,
    reopened,
    reopenRate: done.length ? reopened / done.length : undefined,
    returnsPerTicket: done.length ? done.reduce((n, r) => n + r.customerReturns.length, 0) / done.length : undefined,
    openNow: open.length,
    waitingNow: open.filter(isWaiting).length,
    oldestOpenMs: open.length ? now - Math.min(...open.map((r) => t(r.created))) : undefined,
    same: sameWindows(mine, now),
    perPeriod: per.map((p) => ({ resolved: p.resolved, started: p.started, sameBucket: p.sameBucket, cycleMedian: median(finite(p.cycles)) })),
    banks: breakdown(mine, (r) => r.banks, from, to, 5),
    incidents: breakdown(mine, (r) => r.incidents, from, to, 5),
  };
}

// ------------------------------------------------------------------ main

export function computeTeamStats(all: StatRecord[], q: StatsQuery, now = Date.now()): TeamStats {
  const types = new Set(q.types);
  const typed = types.size ? all.filter((r) => types.has(r.type)) : all;
  const scoped = q.owner ? typed.filter((r) => (r.owner ?? NO_OWNER) === q.owner) : typed;

  const count = PERIODS.find((p) => p.id === q.period)!.count;
  const first = ADD[q.period](START[q.period](now), -(count - 1));
  const starts = Array.from({ length: count + 1 }, (_, i) => ADD[q.period](first, i).getTime());
  const from = starts[0];
  const to = now;
  // The window ends today, part-way through its last period: compare with a window of the same length.
  const prevFrom = from - (to - from);
  const bucketOf = (ms: number) => {
    if (!(ms >= from && ms < to)) return -1;
    let i = starts.length - 2;
    while (i > 0 && ms < starts[i]) i--;
    return i;
  };

  // ---- buckets
  const buckets: Bucket[] = starts.slice(0, -1).map((s, i) => ({
    start: s,
    end: Math.min(starts[i + 1], now),
    ...labels(q.period, new Date(s)),
    created: 0,
    resolved: 0,
    cancelled: 0,
    reopens: 0,
    reopenedResolved: 0,
    openAtEnd: 0,
    started: 0,
    sameBucket: 0,
  }));
  const ttrs: number[][] = buckets.map(() => []);
  const cycles: number[][] = buckets.map(() => []);
  for (const r of scoped) {
    const c = bucketOf(t(r.created));
    if (c >= 0) buckets[c].created++;
    if (isClosed(r)) {
      const b = bucketOf(t(r.resolvedAt));
      if (b >= 0) {
        if (r.outcome === "cancelled") buckets[b].cancelled++;
        else {
          buckets[b].resolved++;
          ttrs[b].push(ttr(r));
          cycles[b].push(cycle(r));
          if (r.reopens.length) buckets[b].reopenedResolved++;
        }
      }
    }
    const sb = r.startedAt ? bucketOf(t(r.startedAt)) : -1;
    if (sb >= 0) {
      buckets[sb].started++;
      if (isDone(r) && bucketOf(t(r.resolvedAt)) === sb) buckets[sb].sameBucket++;
    }
    for (const at of r.reopens) {
      const b = bucketOf(t(at));
      if (b >= 0) buckets[b].reopens++;
    }
  }
  buckets.forEach((b, i) => {
    b.ttrMedian = median(ttrs[i]);
    b.ttrP75 = quantile(ttrs[i], 0.75);
    b.within7d = ttrs[i].length ? ttrs[i].filter((x) => x <= 7 * DAY).length / ttrs[i].length : undefined;
    b.cycleMedian = median(finite(cycles[i]));
    b.openAtEnd = scoped.reduce((n, r) => n + (openAt(r, b.end) ? 1 : 0), 0);
  });

  // ---- headline (this window vs the one before)
  const windowStats = (a: number, z: number) => {
    const done = scoped.filter((r) => isDone(r) && inRange(t(r.resolvedAt), a, z));
    const d = done.map(ttr);
    return {
      created: scoped.filter((r) => inRange(t(r.created), a, z)).length,
      resolved: done.length,
      cancelled: scoped.filter((r) => isClosed(r) && r.outcome === "cancelled" && inRange(t(r.resolvedAt), a, z)).length,
      ttr: d,
      cycle: finite(done.map(cycle)),
      reopened: done.filter((r) => r.reopens.length).length,
    };
  };
  const cur = windowStats(from, to);
  const prev = windowStats(prevFrom, from);
  const createdNow = scoped.filter((r) => inRange(t(r.created), from, to));
  const pickups = createdNow.filter((r) => r.firstMoveAt).map((r) => t(r.firstMoveAt) - t(r.created));
  const open = scoped.filter((r) => !isClosed(r));

  // ---- owners (from the type-scoped set so the team table stays whole when one owner is picked)
  const resolvedInWindow = typed.filter((r) => isClosed(r) && inRange(t(r.resolvedAt), from, to));
  const doneInWindow = resolvedInWindow.filter((r) => r.outcome === "done");
  const ownerNames = new Set<string>([...resolvedInWindow.map((r) => r.owner ?? NO_OWNER), ...typed.filter((r) => !isClosed(r) && r.owner).map((r) => r.owner!)]);
  const owners: OwnerRow[] = [...ownerNames]
    .map((name) => {
      const mine = doneInWindow.filter((r) => (r.owner ?? NO_OWNER) === name);
      const cancelled = resolvedInWindow.filter((r) => (r.owner ?? NO_OWNER) === name && r.outcome === "cancelled").length;
      const openMine = typed.filter((r) => !isClosed(r) && (r.owner ?? NO_OWNER) === name);
      const per = buckets.map(() => 0);
      for (const r of mine) {
        const b = bucketOf(t(r.resolvedAt));
        if (b >= 0) per[b]++;
      }
      const reopened = mine.filter((r) => r.reopens.length).length;
      const typedMine = typed.filter((r) => (r.owner ?? NO_OWNER) === name);
      return {
        name,
        resolved: mine.length,
        cancelled,
        share: doneInWindow.length ? mine.length / doneInWindow.length : 0,
        ttrMedian: median(mine.map(ttr)),
        activeMedian: median(finite(mine.map(activeTtr))),
        cycleMedian: median(finite(mine.map(cycle))),
        same: sameWindows(typedMine, now).map((w) => w.finished),
        reopened,
        reopenRate: mine.length ? reopened / mine.length : undefined,
        openNow: name === NO_OWNER ? typed.filter((r) => !isClosed(r) && !r.owner).length : openMine.length,
        waitingNow: openMine.filter(isWaiting).length,
        perPeriod: per,
      };
    })
    .filter((o) => o.resolved || o.cancelled || o.openNow)
    .sort((a, b) => (a.name === NO_OWNER ? 1 : b.name === NO_OWNER ? -1 : b.resolved - a.resolved || b.openNow - a.openNow));

  // ---- tech support (triage)
  const supportMap = new Map<string, StatRecord[]>();
  for (const r of typed) {
    if (!inRange(t(r.created), from, to)) continue;
    const k = r.support ?? NO_SUPPORT;
    if (!supportMap.has(k)) supportMap.set(k, []);
    supportMap.get(k)!.push(r);
  }
  const support: SupportRow[] = [...supportMap.entries()]
    .map(([name, rs]) => {
      const per = buckets.map(() => 0);
      for (const r of rs) {
        const b = bucketOf(t(r.created));
        if (b >= 0) per[b]++;
      }
      return { name, triaged: rs.length, pickupMedian: median(rs.filter((r) => r.firstMoveAt).map((r) => t(r.firstMoveAt) - t(r.created))), perPeriod: per };
    })
    .sort((a, b) => (a.name === NO_SUPPORT ? 1 : b.name === NO_SUPPORT ? -1 : b.triaged - a.triaged));

  // ---- where the time goes in Jira (tickets resolved in the window)
  const doneScoped = scoped.filter((r) => isDone(r) && inRange(t(r.resolvedAt), from, to));
  const statusAcc = new Map<string, number[]>();
  let totalMs = 0;
  for (const r of doneScoped) {
    for (const [k, v] of Object.entries(r.inStatus)) {
      if (v <= 0) continue;
      if (!statusAcc.has(k)) statusAcc.set(k, []);
      statusAcc.get(k)!.push(v);
      totalMs += v;
    }
  }
  const statusTime = [...statusAcc.entries()]
    .map(([status, v]) => ({ status, median: median(v)!, share: totalMs ? v.reduce((a, b) => a + b, 0) / totalMs : 0, n: v.length }))
    .sort((a, b) => b.share - a.share)
    .slice(0, 12);

  // ---- open now
  const AGE = [
    { label: "< 7 days", max: 7 * DAY },
    { label: "7–30 days", max: 30 * DAY },
    { label: "1–3 months", max: 90 * DAY },
    { label: "3–12 months", max: 365 * DAY },
    { label: "> 1 year", max: Infinity },
  ];
  const aging = AGE.map((a) => ({ label: a.label, working: 0, waiting: 0 }));
  for (const r of open) {
    const age = now - t(r.created);
    const i = AGE.findIndex((a) => age < a.max);
    if (isWaiting(r)) aging[i].waiting++;
    else aging[i].working++;
  }
  const byStatus = new Map<string, number>();
  for (const r of open) byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + 1);

  const reopenedList = scoped
    .filter((r) => r.reopens.some((at) => inRange(t(at), from, to)))
    .sort((a, b) => b.reopens.length - a.reopens.length || t(b.reopens[b.reopens.length - 1]) - t(a.reopens[a.reopens.length - 1]))
    .slice(0, 30)
    .map((r) => lite(r, now));

  const startedTotal = buckets.reduce((n, b) => n + b.started, 0);
  const people = owners.filter((o) => o.name !== NO_OWNER && o.resolved).map((o) => o.name);
  const ctx = { from, to, now, buckets, bucketOf, doneTotal: doneInWindow.length };

  return {
    window: { from, to, period: q.period },
    headline: {
      created: cur.created,
      resolved: cur.resolved,
      cancelled: cur.cancelled,
      ttrMedian: median(cur.ttr),
      ttrP75: quantile(cur.ttr, 0.75),
      reopenRate: cur.resolved ? cur.reopened / cur.resolved : undefined,
      reopenedTickets: cur.reopened,
      openNow: open.length,
      waitingNow: open.filter(isWaiting).length,
      pickupMedian: median(pickups),
      within7d: cur.ttr.length ? cur.ttr.filter((x) => x <= 7 * DAY).length / cur.ttr.length : undefined,
      cycleMedian: median(cur.cycle),
      sameBucketRate: startedTotal ? buckets.reduce((n, b) => n + b.sameBucket, 0) / startedTotal : undefined,
      prev: {
        created: prev.created,
        resolved: prev.resolved,
        ttrMedian: median(prev.ttr),
        reopenRate: prev.resolved ? prev.reopened / prev.resolved : undefined,
        cycleMedian: median(prev.cycle),
      },
    },
    buckets,
    owners,
    support,
    incidents: breakdown(scoped, (r) => r.incidents, from, to, 14),
    banks: breakdown(scoped, (r) => r.banks, from, to, 14),
    clients: breakdown(scoped, (r) => (r.client ? [r.client] : []), from, to, 14),
    priorities: breakdown(scoped, (r) => (r.priority ? [r.priority] : []), from, to, 8),
    statusTime,
    aging,
    openByStatus: [...byStatus.entries()].map(([status, n]) => ({ status, n })).sort((a, b) => b.n - a.n),
    oldestOpen: open
      .filter((r) => !isWaiting(r))
      .sort((a, b) => t(a.created) - t(b.created))
      .slice(0, 12)
      .map((r) => lite(r, now)),
    reopened: reopenedList,
    slowest: [...doneScoped]
      .sort((a, b) => ttr(b) - ttr(a))
      .slice(0, 10)
      .map((r) => lite(r, now)),
    same: sameWindows(scoped, now),
    startKnown: !typed.some((r) => r.startedAt === undefined),
    people,
    compare: (q.compare ?? []).filter(Boolean).map((name) => personStats(typed, name, ctx)),
  };
}

/** Issue types with how many tickets each has, most first. */
export function typeCounts(all: StatRecord[]) {
  const m = new Map<string, number>();
  for (const r of all) m.set(r.type, (m.get(r.type) ?? 0) + 1);
  return [...m.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
}

export function fmtDays(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const h = ms / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))}m`;
  if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)}h`;
  const d = h / 24;
  return `${d < 10 ? d.toFixed(1) : Math.round(d)}d`;
}
