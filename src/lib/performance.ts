import { addMonths, addQuarters, addWeeks, format, getISOWeek, startOfDay, startOfISOWeek, startOfMonth, startOfQuarter } from "date-fns";
import { isClosed, isWaiting, quantile, WAITING_STATUS, type StatRecord } from "./team-stats";

/**
 * Performance review: one person's Jira track record over the whole synced history (every ticket, not only the
 * ones Ticket Pilot worked), compared with the rest of the team.
 *
 * A ticket is credited to its tech owner; when the tech owner is empty, to its assignee. The same rule applies to
 * everyone, so the comparisons stay fair.
 */

export const RANGES = [
  { id: "7d", label: "1W", long: "Last 7 days", days: 7 },
  { id: "30d", label: "1M", long: "Last 30 days", days: 30 },
  { id: "90d", label: "1Q", long: "Last 90 days", days: 90 },
  { id: "180d", label: "6M", long: "Last 6 months", days: 180 },
  { id: "365d", label: "1Y", long: "Last 12 months", days: 365 },
  { id: "all", label: "All", long: "Whole history", days: 0 },
] as const;
export type RangeId = (typeof RANGES)[number]["id"];

export type Grain = "week" | "month" | "quarter";
export const GRAINS: { id: Grain; label: string; count: number }[] = [
  { id: "week", label: "Weekly", count: 26 },
  { id: "month", label: "Monthly", count: 18 },
  { id: "quarter", label: "Quarterly", count: 8 },
];

export type Outcome = "done" | "cancelled" | "waiting" | "open";

export interface PerfQuery {
  person: string;
  range: RangeId;
  grain: Grain;
  /** Issue types to count; empty = every type. */
  types: string[];
  /** Keys Ticket Pilot worked on (to tag them). */
  pilotKeys?: Set<string>;
  /** Manual corrections to who is on the technical team. */
  team?: TeamOverrides;
}

export interface TeamOverrides {
  /** Counted as technical even if the rule says no. */
  include: string[];
  /** Never counted as technical. */
  exclude: string[];
}

export interface TeamMember {
  name: string;
  /** Done tickets where they are the tech owner. */
  asOwner: number;
  /** Done tickets credited only through the assignee (no tech owner set). */
  asAssignee: number;
  tech: boolean;
  /** "rule" or a manual override. */
  why: "rule" | "include" | "exclude";
}

export interface PersonRow {
  name: string;
  done: number;
  cancelled: number;
  /** Done per week over the window. */
  perWeek: number;
  share: number;
  cycleMedian?: number;
  ttrMedian?: number;
  reopenRate?: number;
  highPriority: number;
  banks: number;
  rank: number;
  me: boolean;
}

export interface Headline {
  done: number;
  cancelled: number;
  waiting: number;
  openNow: number;
  perWeek: number;
  share?: number;
  rank?: number;
  /** Regular tech owners compared (me included). */
  of: number;
  /** Technical team members compared (me excluded) — the ones with a Done in the window. */
  teamSize: number;
  /** This person's bulk-closed tickets in the window, left out of every number. */
  bulkExcluded: number;
  percentile?: number;
  ttrMedian?: number;
  cycleMedian?: number;
  activeMedian?: number;
  within7d?: number;
  reopenRate?: number;
  firstTimeRight?: number;
  highPriority: number;
  banks: number;
  clients: number;
  pilot: number;
  teamMedianDone?: number;
  teamTopDone?: number;
  teamMedianCycle?: number;
  teamReopenRate?: number;
  prev: { done: number; cancelled: number; cycleMedian?: number; reopenRate?: number; share?: number; rank?: number };
}

export interface TrendBucket {
  start: number;
  end: number;
  label: string;
  title: string;
  done: number;
  cancelled: number;
  /** Median Done of the other technical team members with a Done in the bucket. */
  teamMedian?: number;
  teamTop?: number;
  rank?: number;
  of: number;
  share?: number;
  cycleMedian?: number;
  teamCycleMedian?: number;
  reopenRate?: number;
}

export interface CareerPoint {
  start: number;
  label: string;
  title: string;
  done: number;
  cumulative: number;
}

/** Every tech owner's Done per month and running total on one shared month axis. */
export interface TeamCareer {
  months: { start: number; label: string; title: string }[];
  /** Most Done ever first. Values are undefined before the person's first Done month. */
  people: { name: string; me: boolean; total: number; done: (number | undefined)[]; cumulative: (number | undefined)[] }[];
}

export interface PerfTicket {
  key: string;
  summary: string;
  type: string;
  priority?: string;
  status: string;
  outcome: Outcome;
  created: string;
  /** Resolved / moved to Waiting for customer; missing while open. */
  at?: string;
  ttrMs?: number;
  cycleMs?: number;
  reopens: number;
  banks: string[];
  client?: string;
  incidents: string[];
  pilot: boolean;
  /** Credited through the assignee (no tech owner set). */
  viaAssignee: boolean;
}

export interface Breakdown {
  name: string;
  n: number;
}

export interface Performance {
  person: string;
  window: { from: number; to: number; range: RangeId; label: string };
  firstTicketAt?: string;
  headline: Headline;
  team: PersonRow[];
  trend: TrendBucket[];
  career: CareerPoint[];
  teamCareer: TeamCareer;
  growth: { last90PerMonth: number; prev90PerMonth: number; yearAgo90PerMonth: number; lifetimePerMonth: number; bestMonth?: { title: string; done: number }; bestWeek?: { title: string; done: number } };
  streak: { current: number; longest: number };
  /** Done per day over the last 53 weeks, oldest first (starts on a Monday). */
  calendar: { day: number; n: number }[];
  banks: Breakdown[];
  clients: Breakdown[];
  incidents: Breakdown[];
  types: Breakdown[];
  priorities: Breakdown[];
  backlogCleared: PerfTicket[];
  tickets: PerfTicket[];
  /** People to pick from (the technical team), most Done ever first. */
  people: string[];
  /** Everyone credited with a Done in the window, technical or not, and why. */
  members: TeamMember[];
}

// ------------------------------------------------------------------ helpers

const DAY = 86_400_000;
const t = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN);
const median = (v: number[]) => quantile(v, 0.5);
const finite = (v: number[]) => v.filter((x) => Number.isFinite(x) && x >= 0);
const inRange = (ms: number, from: number, to: number) => ms >= from && ms < to;
const HIGH_PRIORITY = /^(highest|high|blocker|critical|severity [1-3])$/i;
const CLOSED_NAME = /^(done|closed|resolved)$|cancel|won.?t do|not required/i;

const BOT = /^automation for jira$|\bbot\b|^jira\b/i;
export const credited = (r: StatRecord) => {
  const p = r.owner ?? r.assignee;
  return p && !BOT.test(p) ? p : undefined;
};

/**
 * The technical team: people who resolve tickets as tech owner. Non-technical people (account managers, ops, …)
 * show up only through the assignee fallback, so: TECH_SURE Done as tech owner, or at least TECH_MIN and more often
 * as tech owner than as assignee-only. Manual overrides win.
 */
const TECH_SURE = 20;
const TECH_MIN = 5;
export function technicalTeam(all: StatRecord[], overrides: TeamOverrides = { include: [], exclude: [] }): Map<string, TeamMember> {
  const m = new Map<string, TeamMember>();
  const get = (name: string) => {
    let v = m.get(name);
    if (!v) m.set(name, (v = { name, asOwner: 0, asAssignee: 0, tech: false, why: "rule" }));
    return v;
  };
  for (const r of all) {
    if (!isDone(r)) continue;
    if (r.owner) get(r.owner).asOwner++;
    else if (r.assignee) get(r.assignee).asAssignee++;
  }
  for (const v of m.values()) {
    if (overrides.exclude.includes(v.name)) Object.assign(v, { tech: false, why: "exclude" });
    else if (overrides.include.includes(v.name)) Object.assign(v, { tech: true, why: "include" });
    else v.tech = !BOT.test(v.name) && (v.asOwner >= TECH_SURE || (v.asOwner >= TECH_MIN && v.asOwner >= v.asAssignee));
  }
  return m;
}

/**
 * Backlog clean-ups: someone moving a batch of tickets straight from the queue to closed, never worked. At least
 * BULK_MIN of them by the same person within BULK_SPAN. They are not work, so they count for nobody.
 */
const BULK_MIN = 5;
const BULK_SPAN = 15 * 60_000;
export function bulkClosed(records: StatRecord[]): Set<string> {
  const neverWorked = records.filter((r) => isClosed(r) && r.resolvedAt && (!r.startedAt || Math.abs(t(r.resolvedAt) - t(r.startedAt)) < 60_000));
  const groups = new Map<string, { key: string; at: number }[]>();
  for (const r of neverWorked) {
    const p = r.owner ?? r.assignee ?? "";
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p)!.push({ key: r.key, at: t(r.resolvedAt) });
  }
  const out = new Set<string>();
  for (const list of groups.values()) {
    list.sort((a, b) => a.at - b.at);
    let lo = 0;
    for (let hi = 0; hi < list.length; hi++) {
      while (list[hi].at - list[lo].at > BULK_SPAN) lo++;
      if (hi - lo + 1 >= BULK_MIN) for (let i = lo; i <= hi; i++) out.add(list[i].key);
    }
  }
  return out;
}
const isDone = (r: StatRecord) => isClosed(r) && r.outcome === "done";
const isCancelled = (r: StatRecord) => isClosed(r) && r.outcome === "cancelled";
const ttr = (r: StatRecord) => t(r.resolvedAt) - t(r.created);
const cycle = (r: StatRecord) => (r.startedAt ? t(r.resolvedAt) - t(r.startedAt) : NaN);
const activeTtr = (r: StatRecord) => ttr(r) - Object.entries(r.inStatus).reduce((s, [k, v]) => s + (WAITING_STATUS.test(k) || CLOSED_NAME.test(k) ? v : 0), 0);

const START: Record<Grain, (d: number | Date) => Date> = { week: startOfISOWeek, month: startOfMonth, quarter: startOfQuarter };
const ADD: Record<Grain, (d: Date, n: number) => Date> = { week: addWeeks, month: addMonths, quarter: addQuarters };

function labels(grain: Grain, d: Date) {
  switch (grain) {
    case "week":
      return { label: format(d, "dd MMM"), title: `Week ${getISOWeek(d)} · ${format(d, "dd MMM yyyy")}` };
    case "month":
      return { label: format(d, "MMM yy"), title: format(d, "MMMM yyyy") };
    case "quarter":
      return { label: `Q${Math.floor(d.getMonth() / 3) + 1} ${format(d, "yy")}`, title: `Q${Math.floor(d.getMonth() / 3) + 1} ${format(d, "yyyy")}` };
  }
}

/** Bucket starts from `first` up to now, plus the end of the last one. */
function bucketStarts(grain: Grain, first: Date, now: number) {
  const starts: number[] = [];
  for (let d = first; d.getTime() < now; d = ADD[grain](d, 1)) starts.push(d.getTime());
  starts.push(now);
  return starts;
}

function indexer(starts: number[]) {
  const from = starts[0];
  const to = starts[starts.length - 1];
  return (ms: number) => {
    if (!(ms >= from && ms < to)) return -1;
    let lo = 0;
    let hi = starts.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
}

function countBy(records: StatRecord[], keyOf: (r: StatRecord) => string[], limit: number): Breakdown[] {
  const m = new Map<string, number>();
  for (const r of records) for (const k of keyOf(r)) m.set(k, (m.get(k) ?? 0) + 1);
  return [...m.entries()]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n)
    .slice(0, limit);
}

function outcomeOf(r: StatRecord): Outcome {
  if (isDone(r)) return "done";
  if (isCancelled(r)) return "cancelled";
  if (isWaiting(r)) return "waiting";
  return "open";
}

function toTicket(r: StatRecord, pilot: Set<string>): PerfTicket {
  const outcome = outcomeOf(r);
  const closed = outcome === "done" || outcome === "cancelled";
  return {
    key: r.key,
    summary: r.summary,
    type: r.type,
    priority: r.priority,
    status: r.status,
    outcome,
    created: r.created,
    at: closed ? r.resolvedAt : outcome === "waiting" ? r.statusSince : undefined,
    ttrMs: closed ? ttr(r) : undefined,
    cycleMs: outcome === "done" && Number.isFinite(cycle(r)) ? cycle(r) : undefined,
    reopens: r.reopens.length,
    banks: r.banks,
    client: r.client,
    incidents: r.incidents,
    pilot: pilot.has(r.key),
    viaAssignee: !r.owner,
  };
}

/** One person's numbers over [from, to). */
function windowStats(mine: StatRecord[], from: number, to: number) {
  const done = mine.filter((r) => isDone(r) && inRange(t(r.resolvedAt), from, to));
  const cancelled = mine.filter((r) => isCancelled(r) && inRange(t(r.resolvedAt), from, to));
  const reopened = done.filter((r) => r.reopens.length).length;
  const ttrs = done.map(ttr);
  return {
    done,
    cancelled,
    cycleMedian: median(finite(done.map(cycle))),
    ttrMedian: median(ttrs),
    activeMedian: median(finite(done.map(activeTtr))),
    within7d: ttrs.length ? ttrs.filter((x) => x <= 7 * DAY).length / ttrs.length : undefined,
    reopenRate: done.length ? reopened / done.length : undefined,
    highPriority: done.filter((r) => r.priority && HIGH_PRIORITY.test(r.priority)).length,
    banks: new Set(done.flatMap((r) => r.banks)).size,
    clients: new Set(done.map((r) => r.client).filter(Boolean)).size,
  };
}

/** Everyone who closed a ticket in [from, to), ranked by Done. */
function teamTable(byPerson: Map<string, StatRecord[]>, person: string, from: number, to: number): PersonRow[] {
  const weeks = Math.max(1, (to - from) / (7 * DAY));
  const rows = [...byPerson.entries()]
    .map(([name, rs]) => ({ name, w: windowStats(rs, from, to) }))
    .filter((x) => x.w.done.length || x.w.cancelled.length || x.name === person);
  const total = rows.reduce((n, x) => n + x.w.done.length, 0);
  return rows
    .sort((a, b) => b.w.done.length - a.w.done.length || a.name.localeCompare(b.name))
    .map((x, i, all) => ({
      name: x.name,
      done: x.w.done.length,
      cancelled: x.w.cancelled.length,
      perWeek: x.w.done.length / weeks,
      share: total ? x.w.done.length / total : 0,
      cycleMedian: x.w.cycleMedian,
      ttrMedian: x.w.ttrMedian,
      reopenRate: x.w.reopenRate,
      highPriority: x.w.highPriority,
      banks: x.w.banks,
      // Ties share the better rank.
      rank: all.findIndex((y) => y.w.done.length === x.w.done.length) + 1,
      me: x.name === person,
    }));
}

// ------------------------------------------------------------------ main

export function computePerformance(all: StatRecord[], q: PerfQuery, now = Date.now()): Performance {
  const pilot = q.pilotKeys ?? new Set<string>();
  const types = new Set(q.types);
  const bulk = bulkClosed(all);
  const scopedTypes = types.size ? all.filter((r) => types.has(r.type)) : all;
  const typed = scopedTypes.filter((r) => !bulk.has(r.key));
  const bulkMine = scopedTypes.filter((r) => bulk.has(r.key) && credited(r) === q.person);

  const byPerson = new Map<string, StatRecord[]>();
  for (const r of typed) {
    const p = credited(r);
    if (!p) continue;
    if (!byPerson.has(p)) byPerson.set(p, []);
    byPerson.get(p)!.push(r);
  }
  const members = technicalTeam(all, q.team);
  // Only the technical team (and the person reviewed) is compared.
  const teamPeople = new Map([...byPerson].filter(([n]) => n === q.person || members.get(n)?.tech));
  const mine = byPerson.get(q.person) ?? [];
  const firstMs = Math.min(...mine.map((r) => t(r.created)).filter(Number.isFinite));
  const firstTicketAt = Number.isFinite(firstMs) ? new Date(firstMs).toISOString() : undefined;

  // ---- window
  const range = RANGES.find((r) => r.id === q.range) ?? RANGES[2];
  const from = range.days ? now - range.days * DAY : Number.isFinite(firstMs) ? startOfDay(firstMs).getTime() : now - 365 * DAY;
  const to = now;
  const prevFrom = from - (to - from);
  const weeks = Math.max(1, (to - from) / (7 * DAY));

  const cur = windowStats(mine, from, to);
  const prev = windowStats(mine, prevFrom, from);
  const team = teamTable(teamPeople, q.person, from, to);
  const prevTeam = teamTable(teamPeople, q.person, prevFrom, from);
  const meRow = team.find((r) => r.me);
  const prevMe = prevTeam.find((r) => r.me);
  const others = team.filter((r) => !r.me && r.done > 0);
  const othersDone = others.map((r) => r.done);
  const beaten = meRow ? others.filter((r) => r.done < meRow.done).length : 0;

  // Team cycle / reopen pooled over the other people's tickets (one long ticket does not weigh a whole person).
  const otherDone = [...teamPeople.entries()].filter(([n]) => n !== q.person).flatMap(([, rs]) => rs.filter((r) => isDone(r) && inRange(t(r.resolvedAt), from, to)));

  const waitingNow = mine.filter(isWaiting);
  const openNow = mine.filter((r) => !isClosed(r) && !isWaiting(r));

  const headline: Headline = {
    done: cur.done.length,
    cancelled: cur.cancelled.length,
    waiting: waitingNow.length,
    openNow: openNow.length,
    perWeek: cur.done.length / weeks,
    share: meRow?.share,
    rank: meRow && meRow.done ? meRow.rank : undefined,
    of: Math.max(meRow?.rank ?? 0, others.length + 1),
    teamSize: others.length,
    bulkExcluded: bulkMine.filter((r) => inRange(t(r.resolvedAt), from, to)).length,
    percentile: others.length && meRow ? beaten / others.length : undefined,
    ttrMedian: cur.ttrMedian,
    cycleMedian: cur.cycleMedian,
    activeMedian: cur.activeMedian,
    within7d: cur.within7d,
    reopenRate: cur.reopenRate,
    firstTimeRight: cur.reopenRate === undefined ? undefined : 1 - cur.reopenRate,
    highPriority: cur.highPriority,
    banks: cur.banks,
    clients: cur.clients,
    pilot: cur.done.filter((r) => pilot.has(r.key)).length,
    teamMedianDone: median(othersDone),
    teamTopDone: othersDone.length ? Math.max(...othersDone) : undefined,
    teamMedianCycle: median(finite(otherDone.map(cycle))),
    teamReopenRate: otherDone.length ? otherDone.filter((r) => r.reopens.length).length / otherDone.length : undefined,
    prev: {
      done: prev.done.length,
      cancelled: prev.cancelled.length,
      cycleMedian: prev.cycleMedian,
      reopenRate: prev.reopenRate,
      share: prevMe?.share,
      rank: prevMe && prevMe.done ? prevMe.rank : undefined,
    },
  };

  // ---- trend (fixed horizon per grain, ends now)
  const grain = GRAINS.find((g) => g.id === q.grain) ?? GRAINS[1];
  const trendStarts = bucketStarts(grain.id, ADD[grain.id](START[grain.id](now), -(grain.count - 1)), now);
  const trendIdx = indexer(trendStarts);
  const n = trendStarts.length - 1;
  const perPerson = new Map<string, { done: number[]; cancelled: number[] }>();
  const cycles = Array.from({ length: n }, () => ({ me: [] as number[], team: [] as number[] }));
  const reopenedMine = Array(n).fill(0);
  for (const [name, rs] of teamPeople) {
    const acc = { done: Array(n).fill(0), cancelled: Array(n).fill(0) };
    for (const r of rs) {
      if (!isClosed(r)) continue;
      const b = trendIdx(t(r.resolvedAt));
      if (b < 0) continue;
      if (r.outcome === "cancelled") acc.cancelled[b]++;
      else {
        acc.done[b]++;
        const c = cycle(r);
        if (Number.isFinite(c) && c >= 0) (name === q.person ? cycles[b].me : cycles[b].team).push(c);
        if (name === q.person && r.reopens.length) reopenedMine[b]++;
      }
    }
    perPerson.set(name, acc);
  }
  const meAcc = perPerson.get(q.person) ?? { done: Array(n).fill(0), cancelled: Array(n).fill(0) };
  const trend: TrendBucket[] = trendStarts.slice(0, -1).map((s, i) => {
    const allOthers = [...perPerson.entries()].filter(([name, a]) => name !== q.person && a.done[i] > 0).map(([, a]) => a.done[i]);
    const otherCounts = allOthers;
    const total = allOthers.reduce((x, y) => x + y, 0) + meAcc.done[i];
    const done = meAcc.done[i];
    const rank = done ? allOthers.filter((c) => c > done).length + 1 : undefined;
    return {
      start: s,
      end: trendStarts[i + 1],
      ...labels(grain.id, new Date(s)),
      done,
      cancelled: meAcc.cancelled[i],
      teamMedian: median(otherCounts),
      teamTop: allOthers.length ? Math.max(...allOthers) : undefined,
      rank,
      of: Math.max(rank ?? 0, otherCounts.length + 1),
      share: total ? done / total : undefined,
      cycleMedian: median(cycles[i].me),
      teamCycleMedian: median(cycles[i].team),
      reopenRate: done ? reopenedMine[i] / done : undefined,
    };
  });

  // ---- career: done per month since the first ticket, and the running total
  const doneMine = mine.filter(isDone);
  const career: CareerPoint[] = [];
  if (Number.isFinite(firstMs)) {
    const starts = bucketStarts("month", startOfMonth(firstMs), now);
    const idx = indexer(starts);
    const counts = Array(starts.length - 1).fill(0);
    for (const r of doneMine) {
      const b = idx(t(r.resolvedAt));
      if (b >= 0) counts[b]++;
    }
    let cum = 0;
    starts.slice(0, -1).forEach((s, i) => {
      cum += counts[i];
      career.push({ start: s, ...labels("month", new Date(s)), done: counts[i], cumulative: cum });
    });
  }

  // ---- team career: the same month axis for every tech owner, from the team's first Done
  const teamDone = [...teamPeople].map(([name, rs]) => ({ name, done: rs.filter(isDone).map((r) => t(r.resolvedAt)).filter(Number.isFinite) })).filter((x) => x.done.length);
  const teamFirst = teamDone.reduce((m, x) => x.done.reduce((a, b) => Math.min(a, b), m), Infinity);
  const teamCareer: TeamCareer = { months: [], people: [] };
  if (Number.isFinite(teamFirst)) {
    const starts = bucketStarts("month", startOfMonth(teamFirst), now);
    const idx = indexer(starts);
    teamCareer.months = starts.slice(0, -1).map((s) => ({ start: s, ...labels("month", new Date(s)) }));
    teamCareer.people = teamDone
      .map(({ name, done }) => {
        const counts = Array(starts.length - 1).fill(0) as number[];
        for (const ms of done) {
          const b = idx(ms);
          if (b >= 0) counts[b]++;
        }
        const firstBucket = counts.findIndex((c) => c > 0);
        let cum = 0;
        const cumulative = counts.map((c, i) => (i < firstBucket ? undefined : (cum += c)));
        return { name, me: name === q.person, total: done.length, done: counts.map((c, i) => (i < firstBucket ? undefined : c)), cumulative };
      })
      .sort((a, b) => b.total - a.total);
  }

  // ---- growth
  const doneIn = (a: number, z: number) => doneMine.filter((r) => inRange(t(r.resolvedAt), a, z)).length;
  const months = Number.isFinite(firstMs) ? Math.max(1, (now - firstMs) / (30.44 * DAY)) : 1;
  const best = (grainId: Grain) => {
    const starts = bucketStarts(grainId, START[grainId](Number.isFinite(firstMs) ? firstMs : now), now);
    const idx = indexer(starts);
    const counts = Array(starts.length - 1).fill(0);
    for (const r of doneMine) {
      const b = idx(t(r.resolvedAt));
      if (b >= 0) counts[b]++;
    }
    let bi = -1;
    counts.forEach((c, i) => (bi < 0 || c > counts[bi] ? (bi = i) : null));
    return bi >= 0 && counts[bi] ? { title: labels(grainId, new Date(starts[bi])).title, done: counts[bi], counts } : undefined;
  };
  const bestMonth = best("month");
  const bestWeek = best("week");

  // ---- streaks (ISO weeks with at least one Done; the current week does not break the streak while it is young)
  let current = 0;
  let longest = 0;
  if (bestWeek) {
    const c = bestWeek.counts;
    let run = 0;
    for (const x of c) {
      run = x ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    let i = c.length - 1;
    if (!c[i]) i--;
    while (i >= 0 && c[i]) {
      current++;
      i--;
    }
  }

  // ---- calendar: last 53 weeks, Monday first
  const calStart = startOfISOWeek(now - 52 * 7 * DAY).getTime();
  const calendar: { day: number; n: number }[] = [];
  const perDay = new Map<number, number>();
  for (const r of doneMine) {
    const ms = t(r.resolvedAt);
    if (ms < calStart) continue;
    const d = startOfDay(ms).getTime();
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  for (let d = new Date(calStart); d.getTime() <= now; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    calendar.push({ day: d.getTime(), n: perDay.get(d.getTime()) ?? 0 });
  }

  // ---- what the window was made of
  const closedInWindow = [...cur.done, ...cur.cancelled];
  const backlogCleared = cur.done
    .filter((r) => ttr(r) > 90 * DAY)
    .sort((a, b) => ttr(b) - ttr(a))
    .slice(0, 8)
    .map((r) => toTicket(r, pilot));

  // Closed in the window, plus whatever is still on the person's plate (open or waiting for the customer).
  const listed = mine.filter((r) => !isClosed(r) || inRange(t(r.resolvedAt), from, to));
  const tickets = listed.map((r) => toTicket(r, pilot)).sort((a, b) => t(b.at ?? b.created) - t(a.at ?? a.created));

  return {
    person: q.person,
    window: { from, to, range: range.id, label: range.long },
    firstTicketAt,
    headline,
    team,
    trend,
    career,
    teamCareer,
    growth: {
      last90PerMonth: doneIn(now - 90 * DAY, now) / 3,
      prev90PerMonth: doneIn(now - 180 * DAY, now - 90 * DAY) / 3,
      yearAgo90PerMonth: doneIn(now - 455 * DAY, now - 365 * DAY) / 3,
      lifetimePerMonth: doneMine.length / months,
      bestMonth: bestMonth && { title: bestMonth.title, done: bestMonth.done },
      bestWeek: bestWeek && { title: bestWeek.title, done: bestWeek.done },
    },
    streak: { current, longest },
    calendar,
    banks: countBy(cur.done, (r) => r.banks, 12),
    clients: countBy(cur.done, (r) => (r.client ? [r.client] : []), 12),
    incidents: countBy(cur.done, (r) => r.incidents, 10),
    types: countBy(closedInWindow, (r) => [r.type], 10),
    priorities: countBy(cur.done, (r) => (r.priority ? [r.priority] : []), 10),
    backlogCleared,
    tickets,
    members: [...byPerson.entries()]
      .filter(([name, rs]) => name !== q.person && rs.some((r) => isDone(r) && inRange(t(r.resolvedAt), from, to)))
      .map(([name]) => members.get(name) ?? { name, asOwner: 0, asAssignee: 0, tech: false, why: "rule" as const })
      .sort((a, b) => Number(b.tech) - Number(a.tech) || b.asOwner + b.asAssignee - (a.asOwner + a.asAssignee)),
    people: [...teamPeople.entries()]
      .map(([name, rs]) => ({ name, n: rs.filter(isDone).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)
      .map((x) => x.name),
  };
}

/** The issue types a person has tickets in, most first — the default scope, so the team is compared on the same work. */
export function personTypes(all: StatRecord[], person: string) {
  const m = new Map<string, number>();
  for (const r of all) if (credited(r) === person) m.set(r.type, (m.get(r.type) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}
