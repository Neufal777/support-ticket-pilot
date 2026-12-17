import fs from "node:fs";
import path from "node:path";
import { isClosed, isWaiting, quantile, type StatRecord } from "@/lib/team-stats";
import { isClaudeWorking, STAGE_LABELS, type Ticket } from "@/lib/types";
import { jiraConfigured } from "./clients/jira";
import { costBasis, ticketEur } from "./cost";
import { runtime } from "./runtime";
import { getSettings } from "./settings";
import { teamStats } from "./team-stats";
import { project } from "./project";
import { componentOf } from "./prompts";

/**
 * The Clients page: every ticket of one client (or one bank / driver) — open now, resolved in a period, connections
 * that still fail, fixes shipped and what Claude spent — from the whole Jira history plus the dashboard's own tickets.
 */

export type AccountView = "client" | "bank";
export type AccountPeriod = "week" | "month" | "quarter" | "year";
export const ACCOUNT_PERIODS: { id: AccountPeriod; label: string; days: number }[] = [
  { id: "week", label: "7 days", days: 7 },
  { id: "month", label: "30 days", days: 30 },
  { id: "quarter", label: "90 days", days: 90 },
  { id: "year", label: "12 months", days: 365 },
];
export const NONE_ID = "(none)";

export type WaitKind = "customer" | "you" | "reviewer" | "claude" | "external" | "team";

export interface AccountSummary {
  id: string;
  label: string;
  open: number;
  /** Open and in Waiting for customer. */
  waiting: number;
  resolved: number;
  reopened: number;
  /** Tickets in the whole history (with the type filter). */
  total: number;
}

export interface OpenRow {
  key: string;
  summary: string;
  status: string;
  created: string;
  ageMs: number;
  waitingOn: string;
  waitKind: WaitKind;
  waitDetail?: string;
  /** The other dimension: the bank on the client view, the client on the bank view. */
  other?: string;
  owner?: string;
  dashboard?: string;
  reopens: number;
}

export interface ResolvedRow {
  key: string;
  summary: string;
  resolvedAt: string;
  ttrMs: number;
  reopens: number;
  other?: string;
  dashboard: boolean;
}

export interface ConnectionRow {
  ticket: string;
  token: string;
  bank?: string;
  alias?: string;
  platformUrl?: string;
  taskType?: string;
  status: string;
  resultStatus?: string;
  error?: string;
  at?: string;
  /** Where the task comes from: the context read before the triage, or the production check. */
  source: "context" | "verify";
}

export interface VerifyRow {
  ticket: string;
  summary: string;
  checkedAt?: string;
  note?: string;
}

export interface FixRow {
  ticket: string;
  summary: string;
  pass: number;
  prNumber?: number;
  prTitle?: string;
  prUrl?: string;
  mergedAt?: string;
  fix?: string;
  rootCause?: string;
  inPeriod: boolean;
}

export interface AccountDetail {
  id: string;
  label: string;
  view: AccountView;
  /** Bank view: the driver names grouped under this bank (acme + acmefiles). */
  aliases: string[];
  open: OpenRow[];
  resolved: { count: number; cancelled: number; ttrMedian?: number; reopened: number; list: ResolvedRow[] };
  connections: ConnectionRow[];
  verifyFailed: VerifyRow[];
  fixes: FixRow[];
  cost: { eur: number | null; activeMs: number; tickets: number };
  /** Open + resolved in the period, per bank (client view) or per client (bank view). */
  breakdown: { name: string; open: number; resolved: number }[];
  incidents: { name: string; n: number }[];
  report: string;
}

export interface AccountsResponse {
  sync: { configured: boolean; running: boolean; syncedAt?: string; records: number; error?: string };
  query: { view: AccountView; period: AccountPeriod; all: boolean; id?: string };
  window: { from: number; to: number; days: number };
  list: AccountSummary[];
  detail: AccountDetail | null;
  cost: { configured: boolean; missing: string[] };
}

// ------------------------------------------------------------------ bank / driver names

/** Words in "[country-bank:datafeed]" title tags and Bank field values that are not the bank (profile `naming`). */
const noise = () => new Set(project().naming.noiseWords.map((w) => w.toLowerCase()));
const datafeedWords = () => new Set(project().naming.datafeedWords.map((w) => w.toLowerCase()));

const g = globalThis as typeof globalThis & { __ticketPilotDrivers?: { at: number; root: string; names: Set<string> } };

/** Driver folder names in the checkout (<componentsRoot>/<group>/<Name>/), lowercased; cached 10 min. */
function knownDrivers(): Set<string> {
  const rel = project().scope.componentsRoot;
  if (!rel) return new Set();
  const root = path.join(getSettings().repoPath, rel);
  const hit = g.__ticketPilotDrivers;
  if (hit && hit.root === root && Date.now() - hit.at < 10 * 60_000) return hit.names;
  const names = new Set<string>();
  try {
    for (const country of fs.readdirSync(root, { withFileTypes: true })) {
      if (!country.isDirectory() || country.name.startsWith("_")) continue;
      for (const bank of fs.readdirSync(path.join(root, country.name), { withFileTypes: true }))
        if (bank.isDirectory() && /^[A-Z]/.test(bank.name)) names.add(bank.name.toLowerCase());
    }
  } catch {
    /* no checkout: names are taken as written */
  }
  g.__ticketPilotDrivers = { at: Date.now(), root, names };
  return names;
}

type Resolved = { name: string; known: boolean };

/** One bank label ("[esp:acme:advisory]", "spain-acme-e") → a driver id ("acmeadvisory", "acmee"). */
function resolveLabel(text: string, known: Set<string>, strict = false): Resolved | undefined {
  const NOISE = noise();
  const suffix = project().naming.datafeedSuffix;
  const all = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const datafeed = Boolean(suffix) && all.some((w) => datafeedWords().has(w));
  const words = all.filter((w) => !NOISE.has(w));
  if (!words.length) return undefined;
  const joined = words.join("");
  const cands: string[] = [];
  const add = (w: string) => {
    if (datafeed && !w.endsWith(suffix)) cands.push(`${w}${suffix}`);
    cands.push(w);
  };
  add(joined);
  for (const c of cands) if (known.has(c)) return { name: c, known: true };
  if (datafeed) {
    // "[multi:acme:datafeed]" → acmefilesinternational, before plain "acme" (the web driver).
    const feeds = [...known].filter((k) => k.startsWith(`${joined}${suffix}`));
    if (feeds.length === 1) return { name: feeds[0], known: true };
  }
  cands.length = 0;
  for (const w of words) add(w);
  for (const c of cands) if (known.has(c)) return { name: c, known: true };
  if (joined.length >= 5) {
    // "[gbr:acme:private]" → acmeprivatebankinguk; "[esp:acmebank:retail]" → acme.
    const longer = [...known].filter((k) => k.startsWith(joined));
    if (longer.length === 1) return { name: longer[0], known: true };
    const prefix = [...known].filter((k) => k.length >= 5 && joined.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    if (prefix) return { name: prefix, known: true };
  }
  const first = words[0];
  // An unknown name only counts when the text looks like a connector tag ("[esp:foo]", "spain-foo"), not "[SaaS Supervision]".
  if (first.length < 3 || (strict && words.length === all.length)) return undefined;
  return { name: words.length > 1 && joined.length > 18 ? first : joined, known: false };
}

/** The leading "[…]" groups of a summary ("[EASY][spain-acme] …" → two). */
const brackets = (summary: string) => {
  const out: string[] = [];
  const re = /^\s*\[([^\]]*)\]/;
  let s = summary;
  for (let m = s.match(re); m && out.length < 3; m = s.match(re)) {
    out.push(m[1]);
    s = s.slice(m[0].length);
  }
  return out;
};

const bankCache = new Map<string, string | undefined>();

/**
 * The driver a ticket is about: the triage's driver folder, else the Jira Bank field when it names a known driver
 * (it is the exact platform id, more precise than the title), else the title's "[…]" prefix, else whatever the Bank
 * field says.
 */
export function driverOf(summary: string, banks: string[], driverFile?: string): string | undefined {
  const dir = componentOf(driverFile);
  if (dir) return dir.toLowerCase();
  const ck = `${summary}\u0000${banks.join(",")}`;
  if (bankCache.has(ck)) return bankCache.get(ck);
  const known = knownDrivers();
  const fromField = banks.map((b) => resolveLabel(b, known)).filter((x): x is Resolved => Boolean(x));
  const fromTitle = brackets(summary)
    .map((b) => resolveLabel(b, known, known.size > 0))
    .filter((x): x is Resolved => Boolean(x));
  const pick = fromField.find((x) => x.known) ?? fromTitle.find((x) => x.known) ?? fromTitle[0] ?? fromField[0];
  if (bankCache.size > 50_000) bankCache.clear();
  bankCache.set(ck, pick?.name);
  return pick?.name;
}

/** "arabbank" and "arabbankfiles" are the same bank. */
export const bankGroup = (driver: string) => {
  const suffix = project().naming.datafeedSuffix;
  return suffix && driver.endsWith(suffix) && driver.length > suffix.length + 3 ? driver.slice(0, -suffix.length) : driver;
};

// ------------------------------------------------------------------ rows

interface Row extends StatRecord {
  t?: Ticket;
  driver?: string;
  clientName?: string;
}

const ms = (iso?: string) => (iso ? new Date(iso).getTime() : NaN);
const inWin = (x: number, from: number, to: number) => x >= from && x < to;
const isDone = (r: StatRecord) => isClosed(r) && r.outcome !== "cancelled";

/** Jira history (type-filtered) + dashboard tickets the history does not have yet. */
function rows(all: boolean): Row[] {
  const records = teamStats().all();
  const tickets = runtime().store.listTickets();
  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const out: Row[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (!all && project().jira.issueType && r.type !== project().jira.issueType) continue;
    seen.add(r.key);
    out.push({ ...r, t: byKey.get(r.key) });
  }
  for (const t of tickets) {
    if (seen.has(t.key) || !t.jira) continue;
    const status = t.jira.status ?? "?";
    const done = /^(done|closed|resolved)$/i.test(status);
    const cancelled = /cancel|won.?t do|not required/i.test(status);
    out.push({
      key: t.key,
      summary: t.jira.summary,
      type: project().jira.issueType,
      status,
      cat: done || cancelled || /^waiting for customer$/i.test(status) ? "done" : "indeterminate",
      created: t.jira.created ?? t.createdAt,
      updated: t.updatedAt,
      resolvedAt: done || cancelled ? (t.resolvedAt ?? t.updatedAt) : undefined,
      outcome: done ? "done" : cancelled ? "cancelled" : undefined,
      assignee: t.jira.assignee,
      incidents: t.jira.incidentType ? [t.jira.incidentType] : [],
      banks: t.jira.bank ? [t.jira.bank] : [],
      client: t.jira.client,
      reopens: t.jira.reopenedAt ? [t.jira.reopenedAt] : [],
      customerReturns: [],
      inStatus: {},
      statusSince: t.updatedAt,
      t,
    });
  }
  for (const r of out) {
    r.clientName = r.client || r.t?.jira?.client || undefined;
    r.driver = driverOf(r.summary, r.banks.length ? r.banks : r.t?.jira?.bank ? [r.t.jira.bank] : [], r.t?.triage?.driverFile);
  }
  return out;
}

const groupId = (r: Row, view: AccountView) => (view === "client" ? r.clientName || NONE_ID : r.driver ? bankGroup(r.driver) : NONE_ID);

// ------------------------------------------------------------------ who it waits on

const OK_RESULTS = /^(finished|logged)$/i;
const RUNNING = /^(started|running|pending|queued|created|waiting)$/i;

function waitingOn(r: Row, pendingCards: Set<string>): { who: string; kind: WaitKind; detail?: string } {
  const t = r.t;
  if (isWaiting(r)) return { who: "customer", kind: "customer", detail: t?.blocker?.waitingFor };
  if (t) {
    if (pendingCards.has(t.key)) return { who: "you", kind: "you", detail: "A card on the dashboard waits for your answer" };
    if (t.blocker) return { who: t.blocker.kind === "reauth" ? "customer" : "someone else", kind: t.blocker.kind === "reauth" ? "customer" : "external", detail: t.blocker.waitingFor };
    const pr = t.pr;
    if (pr?.number && !pr.merged && (pr.state ?? "open").toLowerCase() !== "closed") {
      if (pr.queue) return { who: "merge queue", kind: "external", detail: `PR #${pr.number} in the merge queue (${pr.queue.state.toLowerCase()})` };
      if (pr.reviewDecision === "APPROVED") return { who: "you", kind: "you", detail: `PR #${pr.number} approved — ready to merge` };
      return { who: pr.reviewers?.length ? pr.reviewers.join(", ") : "reviewer", kind: "reviewer", detail: `PR #${pr.number} waits for the second approval` };
    }
    if (isClaudeWorking(t)) return { who: "Claude", kind: "claude", detail: t.agent.running ? (t.agent.stage === "chat" ? "Chat follow-up" : STAGE_LABELS[t.agent.stage ?? t.currentStage]?.title) : t.agent.side?.length ? `Triage (${t.agent.side.join(", ")})` : STAGE_LABELS[t.currentStage]?.title };
    if (t.status === "running") return { who: "Claude", kind: "claude", detail: t.stall ? `Stalled: ${t.stall.detail}` : STAGE_LABELS[t.currentStage].title };
    if (t.status === "waiting") {
      const stage = t.currentStage;
      if (stage === "codex") return { who: "Codex", kind: "external", detail: "Codex review" };
      if (stage === "deploy") return { who: "deploy", kind: "external", detail: "Production rollout" };
      return { who: "you", kind: "you", detail: STAGE_LABELS[stage].title };
    }
    if (t.status === "failed") return { who: "you", kind: "you", detail: "The pipeline stopped with an error" };
  }
  if (r.cat === "new" || /backlog|ready|triaj|triage|^new$|to do/i.test(r.status)) return { who: "team queue", kind: "team", detail: r.status };
  return { who: r.assignee ?? r.owner ?? "team", kind: "team" };
}

// ------------------------------------------------------------------ report (Spanish, for a meeting)

const cleanSummary = (s: string) =>
  s
    .replace(/^(\s*\[[^\]]*\]\s*)+/, "")
    .replace(/^\s*(re|fw|fwd)\s*:\s*/i, "")
    .replace(/^[\s\-–:]+/, "")
    .trim() || s.trim();

/** The client report's wording, in the profile's `ui.reportLanguage`. */
const REPORT_TEXT = {
  en: {
    locale: "en-GB",
    decimal: ".",
    days: "days",
    period: { week: "last 7 days", month: "last 30 days", quarter: "last 90 days", year: "last 12 months" } as Record<AccountPeriod, string>,
    noClient: "No client",
    noBank: "No bank",
    title: "support summary",
    waitingYou: "waiting for your answer",
    waitingCustomer: "waiting for the customer",
    openNow: "Open now",
    resolved: "Resolved in the period",
    ttr: "median time to resolution",
    reopened: "Reopened in the period",
    topBanks: "Banks with the most incidents",
    topClients: "Most affected clients",
    incidentTypes: "Incident types",
    problems: "Main problems",
    fixPublished: "fix released",
    on: "on",
    resolvedOn: "resolved on",
    fixes: "Fixes and resolutions",
    more: (n: number) => `…and ${n} more`,
    pending: "Pending",
    thirdParties: "waiting for third parties",
    ours: "in progress on our side",
  },
  es: {
    locale: "es-ES",
    decimal: ",",
    days: "días",
    period: { week: "últimos 7 días", month: "últimos 30 días", quarter: "últimos 90 días", year: "últimos 12 meses" } as Record<AccountPeriod, string>,
    noClient: "Sin cliente",
    noBank: "Sin banco",
    title: "resumen de soporte",
    waitingYou: "a la espera de vuestra respuesta",
    waitingCustomer: "a la espera del cliente",
    openNow: "Abiertos ahora",
    resolved: "Resueltos en el periodo",
    ttr: "tiempo mediano de resolución",
    reopened: "Reabiertos en el periodo",
    topBanks: "Bancos con más incidencias",
    topClients: "Clientes más afectados",
    incidentTypes: "Tipos de incidencia",
    problems: "Principales problemas",
    fixPublished: "corrección publicada",
    on: "el",
    resolvedOn: "resuelto el",
    fixes: "Correcciones y resoluciones",
    more: (n: number) => `…y ${n} más`,
    pending: "Pendientes",
    thirdParties: "a la espera de terceros",
    ours: "en curso por nuestra parte",
  },
};
const reportText = () => REPORT_TEXT[project().ui.reportLanguage === "es" ? "es" : "en"];

function fmtDays(v?: number) {
  if (v === undefined || !Number.isFinite(v)) return "—";
  const T = reportText();
  const h = v / 3_600_000;
  if (h < 48) return `${Math.max(1, Math.round(h))} h`;
  const d = h / 24;
  return `${(d < 10 ? d.toFixed(1) : String(Math.round(d))).replace(".", T.decimal)} ${T.days}`;
}
const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(reportText().locale, { day: "2-digit", month: "2-digit", year: "numeric" }) : "");

function report(d: Omit<AccountDetail, "report">, period: AccountPeriod, from: number, to: number) {
  const T = reportText();
  const L: string[] = [];
  const name = d.id === NONE_ID ? (d.view === "client" ? T.noClient : T.noBank) : d.label;
  L.push(`**${name}** — ${T.title}, ${T.period[period]} (${fmtDate(new Date(from).toISOString())} – ${fmtDate(new Date(to).toISOString())})`);
  L.push("");
  const waitingCustomer = d.open.filter((o) => o.waitKind === "customer").length;
  const theirs = d.view === "client" ? T.waitingYou : T.waitingCustomer;
  L.push(`- ${T.openNow}: ${d.open.length}${waitingCustomer ? ` (${waitingCustomer} ${theirs})` : ""}`);
  L.push(`- ${T.resolved}: ${d.resolved.count}${d.resolved.count ? ` · ${T.ttr}: ${fmtDays(d.resolved.ttrMedian)}` : ""}`);
  if (d.resolved.reopened) L.push(`- ${T.reopened}: ${d.resolved.reopened}`);
  const problems: string[] = [];
  const top = d.breakdown.filter((b) => b.name !== NONE_ID).slice(0, 4);
  if (top.length) problems.push(`${d.view === "client" ? T.topBanks : T.topClients}: ${top.map((b) => `${b.name} (${b.open + b.resolved})`).join(", ")}`);
  if (d.incidents.length) problems.push(`${T.incidentTypes}: ${d.incidents.slice(0, 4).map((i) => `${i.name} (${i.n})`).join(", ")}`);
  if (problems.length) {
    L.push("", `**${T.problems}**`, ...problems.map((p) => `- ${p}`));
  }
  const fixes = d.fixes.filter((f) => f.inPeriod);
  const fixedTickets = new Map<string, FixRow>();
  for (const f of fixes) if (!fixedTickets.has(f.ticket)) fixedTickets.set(f.ticket, f);
  const solved = d.resolved.list.filter((r) => !fixedTickets.has(r.key));
  const done = [
    ...[...fixedTickets.values()].map((f) => `- ${cleanSummary(f.summary)} (${f.ticket}) — ${T.fixPublished}${f.mergedAt ? ` ${T.on} ${fmtDate(f.mergedAt)}` : ""}`),
    ...solved.map((r) => `- ${cleanSummary(r.summary)} (${r.key}) — ${T.resolvedOn} ${fmtDate(r.resolvedAt)}`),
  ];
  if (done.length) {
    L.push("", `**${T.fixes}**`, ...done.slice(0, 10));
    if (done.length > 10) L.push(`- ${T.more(done.length - 10)}`);
  }
  if (d.open.length) {
    L.push("", `**${T.pending}**`);
    for (const o of d.open.slice(0, 10)) {
      const state = o.waitKind === "customer" ? theirs : o.waitKind === "external" && o.waitingOn !== "Codex" && o.waitingOn !== "deploy" && o.waitingOn !== "merge queue" ? T.thirdParties : T.ours;
      L.push(`- ${cleanSummary(o.summary)} (${o.key}) — ${state}`);
    }
    if (d.open.length > 10) L.push(`- ${T.more(d.open.length - 10)}`);
  }
  return L.join("\n");
}

// ------------------------------------------------------------------ main

export function accounts(q: { view: AccountView; period: AccountPeriod; all: boolean; id?: string }, now = Date.now()): AccountsResponse {
  const settings = getSettings();
  const store = teamStats();
  store.ensureFresh();
  const days = ACCOUNT_PERIODS.find((p) => p.id === q.period)!.days;
  const from = now - days * 86_400_000;
  const to = now + 1;
  const list = rows(q.all);

  // ---- the list
  const sums = new Map<string, AccountSummary>();
  const bankNames = new Map<string, Set<string>>();
  for (const r of list) {
    const id = groupId(r, q.view);
    let s = sums.get(id);
    if (!s) sums.set(id, (s = { id, label: id, open: 0, waiting: 0, resolved: 0, reopened: 0, total: 0 }));
    s.total++;
    if (!isClosed(r)) {
      s.open++;
      if (isWaiting(r)) s.waiting++;
    }
    if (isDone(r) && inWin(ms(r.resolvedAt), from, to)) s.resolved++;
    if (r.reopens.some((at) => inWin(ms(at), from, to))) s.reopened++;
    if (r.driver) {
      const b = bankGroup(r.driver);
      if (!bankNames.has(b)) bankNames.set(b, new Set());
      bankNames.get(b)!.add(r.driver);
    }
  }
  // A bank shows under its longest driver name ("acmefiles" for acme + acmefiles).
  const bankLabel = (group: string) => [...(bankNames.get(group) ?? [group])].sort((a, b) => b.length - a.length || a.localeCompare(b))[0];
  if (q.view === "bank") for (const s of sums.values()) if (s.id !== NONE_ID) s.label = bankLabel(s.id);
  const noneLabel = q.view === "client" ? "No client" : "No bank";
  const none = sums.get(NONE_ID);
  if (none) none.label = noneLabel;
  const summaries = [...sums.values()].sort(
    (a, b) => (a.id === NONE_ID ? 1 : b.id === NONE_ID ? -1 : 0) || b.open - a.open || b.resolved - a.resolved || b.total - a.total || a.label.localeCompare(b.label),
  );

  // ---- the selected one
  const selected = q.id && sums.has(q.id) ? q.id : summaries.find((s) => s.id !== NONE_ID)?.id;
  let detail: AccountDetail | null = null;
  const basis = costBasis(settings);
  if (selected) {
    const mine = list.filter((r) => groupId(r, q.view) === selected);
    const pendingCards = new Set(
      runtime()
        .store.listInteractions({ pendingOnly: true })
        .map((i) => i.ticketKey),
    );
    const otherOf = (r: Row) => (q.view === "client" ? (r.driver ? bankLabel(bankGroup(r.driver)) : undefined) : r.clientName);

    const open: OpenRow[] = mine
      .filter((r) => !isClosed(r))
      .map((r) => {
        const w = waitingOn(r, pendingCards);
        return {
          key: r.key,
          summary: r.summary,
          status: r.status,
          created: r.created,
          ageMs: now - ms(r.created),
          waitingOn: w.who,
          waitKind: w.kind,
          waitDetail: w.detail,
          other: otherOf(r),
          owner: r.owner ?? r.assignee,
          dashboard: r.t?.status,
          reopens: r.reopens.length,
        };
      })
      .sort((a, b) => b.ageMs - a.ageMs);

    const doneIn = mine.filter((r) => isDone(r) && inWin(ms(r.resolvedAt), from, to));
    const cancelled = mine.filter((r) => isClosed(r) && r.outcome === "cancelled" && inWin(ms(r.resolvedAt), from, to)).length;
    const ttrs = doneIn.map((r) => ms(r.resolvedAt) - ms(r.created)).filter((x) => Number.isFinite(x) && x >= 0);
    const resolvedList: ResolvedRow[] = doneIn
      .map((r) => ({ key: r.key, summary: r.summary, resolvedAt: r.resolvedAt!, ttrMs: ms(r.resolvedAt) - ms(r.created), reopens: r.reopens.length, other: otherOf(r), dashboard: Boolean(r.t) }))
      .sort((a, b) => ms(b.resolvedAt) - ms(a.resolvedAt));

    // ---- connections that still fail (dashboard tickets open now or resolved in the period)
    const live = mine.filter((r) => r.t && (!isClosed(r) || inWin(ms(r.resolvedAt), from, to)));
    const latest = new Map<string, ConnectionRow>();
    const verifyFailed: VerifyRow[] = [];
    for (const r of live) {
      const t = r.t!;
      const consider = (row: ConnectionRow) => {
        const prev = latest.get(row.token);
        if (!prev || ms(row.at) >= ms(prev.at) || !Number.isFinite(ms(prev.at))) latest.set(row.token, row);
      };
      for (const c of t.context ?? []) {
        const last = [...c.tasks].sort((a, b) => ms(b.endAt ?? b.startAt) - ms(a.endAt ?? a.startAt))[0];
        if (!last) continue;
        consider({
          ticket: t.key,
          token: c.token,
          bank: c.bank,
          alias: c.alias,
          platformUrl: c.platformUrl,
          taskType: last.type,
          status: last.status,
          resultStatus: last.resultStatus,
          error: last.errors[0],
          at: last.endAt ?? last.startAt,
          source: "context",
        });
      }
      for (const k of t.verify?.tasks ?? []) {
        const ctx = t.context?.find((c) => c.token === k.token);
        consider({
          ticket: t.key,
          token: k.token,
          bank: ctx?.bank,
          alias: ctx?.alias,
          platformUrl: ctx?.platformUrl,
          taskType: k.type,
          status: k.status,
          resultStatus: k.resultStatus,
          error: k.errors[0],
          at: k.endAt ?? k.startAt ?? t.verify?.checkedAt,
          source: "verify",
        });
      }
      if (t.verify?.ok === false) verifyFailed.push({ ticket: t.key, summary: r.summary, checkedAt: t.verify.checkedAt, note: t.verify.summary });
    }
    const connections = [...latest.values()]
      .filter((c) => !RUNNING.test(c.status) && (/fail|error/i.test(c.status) || (c.resultStatus !== undefined && !OK_RESULTS.test(c.resultStatus) && !RUNNING.test(c.resultStatus))))
      .sort((a, b) => ms(b.at) - ms(a.at));

    // ---- fixes shipped
    const fixes: FixRow[] = [];
    for (const r of mine) {
      const t = r.t;
      if (!t) continue;
      if (t.pr?.merged)
        fixes.push({
          ticket: t.key,
          summary: r.summary,
          pass: (t.rounds?.length ?? 0) + 1,
          prNumber: t.pr.number,
          prTitle: t.pr.title ?? t.fix?.prTitle,
          prUrl: t.pr.url,
          mergedAt: t.pr.mergedAt,
          fix: t.fix?.summary,
          rootCause: t.triage?.rootCause,
          inPeriod: inWin(ms(t.pr.mergedAt), from, to),
        });
      for (const round of t.rounds ?? []) {
        if (!round.pr?.merged || round.pr.number === t.pr?.number) continue;
        fixes.push({
          ticket: t.key,
          summary: r.summary,
          pass: round.n,
          prNumber: round.pr.number,
          prUrl: round.pr.url,
          mergedAt: round.endedAt,
          fix: round.triage?.summary,
          rootCause: round.triage?.rootCause,
          inPeriod: inWin(ms(round.endedAt), from, to),
        });
      }
    }
    fixes.sort((a, b) => (ms(b.mergedAt) || 0) - (ms(a.mergedAt) || 0));

    // ---- Claude cost and time (every dashboard ticket of this client / bank)
    let eur: number | null = basis.eurPerUnit === null ? null : 0;
    let activeMs = 0;
    let costTickets = 0;
    for (const r of mine) {
      if (!r.t) continue;
      costTickets++;
      activeMs += r.t.agent.usage?.activeMs ?? 0;
      if (eur !== null) eur += ticketEur(r.t, basis) ?? 0;
    }

    // ---- main problems
    const recent = mine.filter((r) => !isClosed(r) || (isDone(r) && inWin(ms(r.resolvedAt), from, to)));
    const bd = new Map<string, { open: number; resolved: number }>();
    const inc = new Map<string, number>();
    for (const r of recent) {
      const label = (q.view === "client" ? (r.driver ? bankLabel(bankGroup(r.driver)) : undefined) : r.clientName) ?? NONE_ID;
      const v = bd.get(label) ?? { open: 0, resolved: 0 };
      if (isClosed(r)) v.resolved++;
      else v.open++;
      bd.set(label, v);
      for (const i of r.incidents) inc.set(i, (inc.get(i) ?? 0) + 1);
    }
    const breakdown = [...bd.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => (a.name === NONE_ID ? 1 : b.name === NONE_ID ? -1 : b.open + b.resolved - (a.open + a.resolved)))
      .slice(0, 12);
    const incidents = [...inc.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n).slice(0, 8);

    const s = sums.get(selected)!;
    const base: Omit<AccountDetail, "report"> = {
      id: selected,
      label: s.label,
      view: q.view,
      aliases: q.view === "bank" ? [...(bankNames.get(selected) ?? [])].sort() : [],
      open,
      resolved: {
        count: doneIn.length,
        cancelled,
        ttrMedian: quantile(ttrs, 0.5),
        reopened: mine.filter((r) => r.reopens.some((at) => inWin(ms(at), from, to))).length,
        list: resolvedList,
      },
      connections,
      verifyFailed,
      fixes,
      cost: { eur, activeMs, tickets: costTickets },
      breakdown,
      incidents,
    };
    detail = { ...base, report: report(base, q.period, from, now) };
  }

  return {
    sync: { configured: jiraConfigured(settings), running: store.state.running, syncedAt: store.state.syncedAt, records: store.state.records, error: store.state.error },
    query: { view: q.view, period: q.period, all: q.all, id: selected },
    window: { from, to: now, days },
    list: summaries,
    detail,
    cost: { configured: basis.eurPerUnit !== null, missing: basis.missing },
  };
}
