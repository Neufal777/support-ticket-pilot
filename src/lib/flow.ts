import { addDays, format, startOfDay } from "date-fns";
import { isClosed, type StatRecord } from "@/lib/team-stats";

/**
 * Flow page: when does the backlog empty at the current pace (Monte Carlo over past days), and where do
 * tickets come from (bank or client × incident type). Pure functions over the synced Jira history.
 */

export type Scope = "all" | "actionable";
export type Who = "team" | "me";
export type HeatRows = "bank" | "client";
export type HeatPeriod = "month" | "quarter" | "year" | "all";

export const WINDOW_WEEKS = [4, 8, 12] as const;
export const HEAT_PERIODS: { id: HeatPeriod; label: string; days: number }[] = [
  { id: "month", label: "Month", days: 30 },
  { id: "quarter", label: "Quarter", days: 91 },
  { id: "year", label: "Year", days: 365 },
  { id: "all", label: "All", days: Infinity },
];
export const HORIZON = 365;
export const RUNS = 10_000;
export const NO_INCIDENT = "None";
export const UNKNOWN = "Unknown";
export const MULTI_BANK = "Several banks";

/** How bank / driver names are read from ticket titles, and which statuses wait on others: set from the project profile. */
const naming = { noise: new Set<string>(), stem: undefined as RegExp | undefined, waitingOnOthers: /waiting for customer|info request/i };

export function setFlowNaming(n: { noiseWords: string[]; stemSuffixes: string[]; waitingOnOthers: string }) {
  naming.noise = new Set(n.noiseWords.map((w) => w.toLowerCase()));
  const esc = n.stemSuffixes.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((x, y) => y.length - x.length);
  naming.stem = esc.length ? new RegExp(`(${esc.join("|")})$`) : undefined;
  try {
    naming.waitingOnOthers = new RegExp(n.waitingOnOthers, "i");
  } catch {
    /* keep the default */
  }
}

const DAY = 86_400_000;
const dayKey = (d: Date | number | string) => format(new Date(d), "yyyy-MM-dd");

// ------------------------------------------------------------------ Monte Carlo

/** Small, fast, seedable PRNG: same seed → same sequence. */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a over integers: the seed follows the inputs, so the same inputs always give the same forecast. */
export function seedOf(values: number[]) {
  let h = 2166136261;
  for (const v of values) {
    for (const byte of [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]) {
      h ^= byte;
      h = Math.imul(h, 16777619);
    }
  }
  return h >>> 0;
}

export interface DayPair {
  created: number;
  resolved: number;
}

export interface MonteCarlo {
  runs: number;
  horizon: number;
  backlog: number;
  /** finish[d] = runs that reached 0 after exactly d simulated days (d = 0 when the backlog is already empty). */
  finish: number[];
  /** Runs still above 0 after `horizon` days. */
  never: number;
  /** Days until empty at 50 / 85 / 95 % of the runs; undefined = not within the horizon. */
  p50?: number;
  p85?: number;
  p95?: number;
  /** Share of runs empty within 30 / 60 / 90 days. */
  within: { d30: number; d60: number; d90: number };
}

/**
 * Each simulated day draws one past day at random and applies its (created, resolved) pair together, which
 * keeps their correlation (busy days in, busy days out) and the weekend pattern as it happened.
 * `arrivals: false` = throughput only (nothing new comes in): a lower bound.
 */
export function monteCarlo(backlog: number, days: DayPair[], opts: { runs?: number; horizon?: number; arrivals?: boolean; seed?: number } = {}): MonteCarlo {
  const runs = opts.runs ?? RUNS;
  const horizon = opts.horizon ?? HORIZON;
  const arrivals = opts.arrivals ?? true;
  const n = days.length;
  const cin = Int32Array.from(days, (d) => (arrivals ? d.created : 0));
  const cout = Int32Array.from(days, (d) => d.resolved);
  const rand = mulberry32(opts.seed ?? seedOf([backlog, arrivals ? 1 : 0, runs, horizon, n, ...days.flatMap((d) => [d.created, d.resolved])]));
  const finish = new Array<number>(horizon + 1).fill(0);
  let never = 0;
  for (let r = 0; r < runs; r++) {
    let b = backlog;
    let d = 0;
    while (b > 0 && d < horizon && n) {
      const i = Math.floor(rand() * n);
      b = Math.max(0, b + cin[i] - cout[i]);
      d++;
    }
    if (b <= 0) finish[d]++;
    else never++;
  }
  const at = (q: number) => {
    const need = Math.ceil(q * runs);
    let acc = 0;
    for (let d = 0; d <= horizon; d++) {
      acc += finish[d];
      if (acc >= need) return d;
    }
    return undefined;
  };
  const share = (limit: number) => finish.slice(0, limit + 1).reduce((a, b) => a + b, 0) / runs;
  return { runs, horizon, backlog, finish, never, p50: at(0.5), p85: at(0.85), p95: at(0.95), within: { d30: share(30), d60: share(60), d90: share(90) } };
}

// ------------------------------------------------------------------ forecast

export interface FlowFilter {
  types: string[];
  who: Who;
  /** Display name of the current Jira user ("Only me"). */
  me?: string;
}

export interface ForecastQuery extends FlowFilter {
  scope: Scope;
  weeks: number;
}

export interface DayFlow extends DayPair {
  day: string;
}

export interface WeekFlow extends DayPair {
  from: string;
  to: string;
}

export interface Forecast {
  today: string;
  backlog: number;
  /** Open tickets left out of the backlog because they wait on others (Actionable scope). */
  waitingOnOthers: number;
  byStatus: { status: string; n: number }[];
  window: { from: string; to: string; weeks: number; days: number };
  days: DayFlow[];
  weeks: WeekFlow[];
  perWeek: { created: number; resolved: number; net: number };
  mc: MonteCarlo;
  /** Lower bound: only what goes out, nothing new comes in. */
  throughput: MonteCarlo;
  /** Calendar date of each percentile (today + days). */
  dates: { p50?: string; p85?: string; p95?: string };
}

const matches = (r: StatRecord, f: FlowFilter) =>
  (!f.types.length || f.types.includes(r.type)) && (f.who === "team" || Boolean(f.me && (r.owner === f.me || r.assignee === f.me)));

/** Open = not closed (Waiting for customer counts as open, like on Team stats). */
export const isOpen = (r: StatRecord) => !isClosed(r);

export function forecast(all: StatRecord[], q: ForecastQuery, now = Date.now()): Forecast {
  const rows = all.filter((r) => matches(r, q));
  const open = rows.filter(isOpen);
  const backlogRows = q.scope === "actionable" ? open.filter((r) => !naming.waitingOnOthers.test(r.status)) : open;
  const statusCount = new Map<string, number>();
  for (const r of backlogRows) statusCount.set(r.status, (statusCount.get(r.status) ?? 0) + 1);

  // Complete days only: the window ends yesterday (today is still filling up).
  const today = startOfDay(now);
  const n = q.weeks * 7;
  const first = addDays(today, -n);
  const days: DayFlow[] = Array.from({ length: n }, (_, i) => ({ day: dayKey(addDays(first, i)), created: 0, resolved: 0 }));
  const index = new Map(days.map((d, i) => [d.day, i]));
  const lo = first.getTime() - DAY;
  const hi = today.getTime() + DAY;
  for (const r of rows) {
    const c = new Date(r.created).getTime();
    if (c >= lo && c < hi) {
      const i = index.get(dayKey(c));
      if (i !== undefined) days[i].created++;
    }
    if (r.outcome && r.resolvedAt) {
      const t = new Date(r.resolvedAt).getTime();
      if (t >= lo && t < hi) {
        const i = index.get(dayKey(t));
        if (i !== undefined) days[i].resolved++;
      }
    }
  }
  const weeks: WeekFlow[] = Array.from({ length: q.weeks }, (_, w) => {
    const slice = days.slice(w * 7, w * 7 + 7);
    return { from: slice[0].day, to: slice[slice.length - 1].day, created: slice.reduce((a, d) => a + d.created, 0), resolved: slice.reduce((a, d) => a + d.resolved, 0) };
  });
  const totalIn = days.reduce((a, d) => a + d.created, 0);
  const totalOut = days.reduce((a, d) => a + d.resolved, 0);
  const backlog = backlogRows.length;
  const mc = monteCarlo(backlog, days);
  const throughput = monteCarlo(backlog, days, { arrivals: false });
  const date = (d?: number) => (d === undefined ? undefined : dayKey(addDays(today, d)));
  return {
    today: dayKey(today),
    backlog,
    waitingOnOthers: open.length - backlog,
    byStatus: [...statusCount.entries()].map(([status, k]) => ({ status, n: k })).sort((a, b) => b.n - a.n),
    window: { from: days[0].day, to: days[days.length - 1].day, weeks: q.weeks, days: n },
    days,
    weeks,
    perWeek: { created: totalIn / q.weeks, resolved: totalOut / q.weeks, net: (totalIn - totalOut) / q.weeks },
    mc,
    throughput,
    dates: { p50: date(mc.p50), p85: date(mc.p85), p95: date(mc.p95) },
  };
}

// ------------------------------------------------------------------ where tickets come from

/** "acmefiles", "acmesftp" and "acme" are the same bank (the profile's `naming.stemSuffixes`). */
const stem = (w: string) => (naming.stem ? w.replace(naming.stem, "") || w : w);

/**
 * Bank id of a "[spain-acmefiles]" / "che:acme:datafeed" / "Acme Bank - SPA" string: the first segment
 * (split on - : /) that is not a country or a tag (the profile's `naming.noiseWords`), with its words joined.
 */
export function bankWord(text: string): string | undefined {
  for (const segment of text.toLowerCase().split(/[-:/|_]+/)) {
    const words = segment.split(/[^a-z0-9]+/).filter(Boolean);
    // "spain acme": a leading country word is not part of the name.
    while (words.length > 1 && naming.noise.has(words[0])) words.shift();
    const w = words.join("");
    if (w.length < 3 || naming.noise.has(w) || /^\d+$/.test(w)) continue;
    return stem(w);
  }
  return undefined;
}

/** Normalized driver id: the summary's leading "[…]" brackets ("[EASY][spain-acme]"), else the Jira Bank field, else Unknown. */
export function bankKey(summary: string, banks: string[]): string {
  const lead = summary.match(/^\s*(?:\[[^\]]*\]\s*)+/)?.[0] ?? "";
  for (const m of lead.matchAll(/\[([^\]]*)\]/g)) {
    const w = bankWord(m[1]);
    if (w) return w;
  }
  const fromField = [...new Set(banks.map(bankWord).filter((w): w is string => Boolean(w)))];
  if (fromField.length === 1) return fromField[0];
  if (fromField.length > 1) return MULTI_BANK;
  return UNKNOWN;
}

export interface HeatQuery extends FlowFilter {
  rows: HeatRows;
  period: HeatPeriod;
}

export interface HeatRow {
  name: string;
  /** Tickets in the row (each once, even with several incident types). */
  total: number;
  /** Tickets that were reopened at least once. */
  reopened: number;
  open: number;
  cells: Record<string, number>;
}

export interface Heatmap {
  since?: string;
  total: number;
  /** Largest cell, for the colour scale. */
  max: number;
  cols: { name: string; total: number }[];
  rows: HeatRow[];
}

export interface FlowTicket {
  key: string;
  summary: string;
  status: string;
  created: string;
  owner?: string;
  reopens: number;
  open: boolean;
}

const rowName = (r: StatRecord, rows: HeatRows) => (rows === "bank" ? bankKey(r.summary, r.banks) : r.client?.trim() || UNKNOWN);
const cols = (r: StatRecord) => (r.incidents.length ? [...new Set(r.incidents)] : [NO_INCIDENT]);

function heatRecords(all: StatRecord[], q: HeatQuery, now: number) {
  const days = HEAT_PERIODS.find((p) => p.id === q.period)?.days ?? Infinity;
  const since = Number.isFinite(days) ? now - days * DAY : -Infinity;
  return { since, rows: all.filter((r) => matches(r, q) && new Date(r.created).getTime() >= since) };
}

/** Tickets created in the period: rows = bank or client, columns = incident type. */
export function heatmap(all: StatRecord[], q: HeatQuery, now = Date.now()): Heatmap {
  const { since, rows: records } = heatRecords(all, q, now);
  const rows = new Map<string, HeatRow>();
  const colTotals = new Map<string, number>();
  let max = 0;
  for (const r of records) {
    const name = rowName(r, q.rows);
    let row = rows.get(name);
    if (!row) rows.set(name, (row = { name, total: 0, reopened: 0, open: 0, cells: {} }));
    row.total++;
    if (r.reopens.length) row.reopened++;
    if (isOpen(r)) row.open++;
    for (const c of cols(r)) {
      row.cells[c] = (row.cells[c] ?? 0) + 1;
      max = Math.max(max, row.cells[c]);
      colTotals.set(c, (colTotals.get(c) ?? 0) + 1);
    }
  }
  return {
    since: Number.isFinite(since) ? dayKey(since) : undefined,
    total: records.length,
    max,
    // Most frequent incident types first; "None" (no type set) last.
    cols: [...colTotals.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => Number(a.name === NO_INCIDENT) - Number(b.name === NO_INCIDENT) || b.total - a.total),
    rows: [...rows.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
  };
}

/** The tickets behind one cell; "*" = the whole row or column. Newest first. */
export function heatTickets(all: StatRecord[], q: HeatQuery, row: string, col: string, now = Date.now()): FlowTicket[] {
  return heatRecords(all, q, now)
    .rows.filter((r) => (row === "*" || rowName(r, q.rows) === row) && (col === "*" || cols(r).includes(col)))
    .sort((a, b) => b.created.localeCompare(a.created))
    .map((r) => ({ key: r.key, summary: r.summary, status: r.status, created: r.created, owner: r.owner, reopens: r.reopens.length, open: isOpen(r) }));
}

