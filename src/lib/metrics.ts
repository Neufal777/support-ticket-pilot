import { STAGES, type InteractionKind, type StageId, type Ticket } from "./types";
import { billsPerToken, totalTokens } from "./usage";

export type InteractionLite = {
  id?: string;
  title?: string;
  ticketKey: string;
  kind: InteractionKind;
  status: "pending" | "resolved" | "cancelled";
  createdAt: string;
  resolvedAt?: string;
};

/** The four ordered spans of a ticket's life. */
export const PHASES = [
  { id: "fix", label: "Fix", hint: "Jira → local test passed (Claude: context, triage, fix, test)" },
  { id: "review", label: "Review & merge", hint: "Test passed → merged (PR, Codex, approval, merge queue)" },
  { id: "rollout", label: "Rollout", hint: "Merged → running in production" },
  { id: "customer", label: "Customer & Jira", hint: "In production → Jira Done (refresh, reauth, closing)" },
] as const;
export type PhaseId = (typeof PHASES)[number]["id"];

export type Span = { phase: PhaseId; start: number; end: number; open: boolean };

const ts = (iso?: string) => (iso ? new Date(iso).getTime() : undefined);

/** Milestones of one ticket, as epoch ms. */
export function milestones(t: Ticket) {
  const st = t.stages;
  return {
    started: ts(t.createdAt)!,
    fixed: st.test.status === "done" || st.test.status === "skipped" ? ts(st.test.endedAt) : undefined,
    merged: ts(t.pr?.mergedAt),
    inProduction: ts(t.deploy?.deployedAt) ?? (st.deploy.status === "done" ? ts(st.deploy.endedAt) : undefined),
    resolved: ts(t.resolvedAt),
  };
}

/** Consecutive spans start → fixed → merged → in production → resolved; the running one is open-ended (now). */
export function spans(t: Ticket, now = Date.now()): Span[] {
  const m = milestones(t);
  const points: [PhaseId, number | undefined][] = [
    ["fix", m.fixed],
    ["review", m.merged],
    ["rollout", m.inProduction],
    ["customer", m.resolved],
  ];
  const out: Span[] = [];
  let from = m.started;
  for (const [phase, until] of points) {
    if (until !== undefined) {
      if (until > from) out.push({ phase, start: from, end: until, open: false });
      from = Math.max(from, until);
      continue;
    }
    // First missing milestone: the ticket is somewhere in this span right now (unless it stopped).
    const live = t.status === "running" || t.status === "waiting" || t.status === "pending";
    if (live && now > from) out.push({ phase, start: from, end: now, open: true });
    break;
  }
  return out;
}

export function median(xs: number[]) {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

export type Dist = { n: number; median?: number; mean?: number; max?: number };
const dist = (xs: number[]): Dist => ({ n: xs.length, median: median(xs), mean: mean(xs), max: xs.length ? Math.max(...xs) : undefined });

/** Stages that a later sync merely fast-forwarded (no real work) are not durations. */
const MIN_STAGE_MS = 2_000;

export function stageDurations(tickets: Ticket[]): Record<StageId, Dist> {
  const out = {} as Record<StageId, Dist>;
  for (const s of STAGES) {
    const xs: number[] = [];
    for (const t of tickets) {
      const st = t.stages[s];
      if (st.status !== "done" || !st.startedAt || !st.endedAt) continue;
      const d = ts(st.endedAt)! - ts(st.startedAt)!;
      if (d >= MIN_STAGE_MS) xs.push(d);
    }
    out[s] = dist(xs);
  }
  return out;
}

/** Time each ticket spent with a card waiting for you (approvals, questions, decisions). */
export function humanWait(tickets: Ticket[], interactions: InteractionLite[]) {
  const per = new Map<string, { ms: number; count: number }>();
  for (const i of interactions) {
    if (i.status !== "resolved" || !i.resolvedAt) continue;
    const cur = per.get(i.ticketKey) ?? { ms: 0, count: 0 };
    cur.ms += Math.max(0, ts(i.resolvedAt)! - ts(i.createdAt)!);
    cur.count += 1;
    per.set(i.ticketKey, cur);
  }
  const keys = new Set(tickets.map((t) => t.key));
  const rows = [...per.entries()].filter(([k]) => keys.has(k)).map(([, v]) => v);
  return { perTicket: dist(rows.map((r) => r.ms)), approvalsPerTicket: tickets.length ? rows.reduce((a, r) => a + r.count, 0) / tickets.length : undefined };
}

export function summarize(tickets: Ticket[], interactions: InteractionLite[]) {
  const ms = tickets.map((t) => ({ t, m: milestones(t) }));
  const between = (pick: (m: ReturnType<typeof milestones>) => [number | undefined, number | undefined]) =>
    dist(
      ms
        .map(({ m }) => pick(m))
        .filter((p): p is [number, number] => p[0] !== undefined && p[1] !== undefined && p[1] > p[0])
        .map(([a, b]) => b - a),
    );

  const tested = tickets.filter((t) => t.test);
  const firstPass = tested.filter((t) => t.test!.passed && t.testIterations <= 1).length;
  const reviewed = tickets.filter((t) => t.codex && (t.codex.status === "approved" || t.codex.status === "timeout"));
  const withComments = reviewed.filter((t) => t.codex!.threads.length > 0).length;
  const sca = tickets.filter((t) => t.refresh?.skippedReason?.includes("SCA") || (t.context ?? []).some((c) => c.sca === "Always"));
  const billed = tickets.filter((t) => billsPerToken(t.agent.auth));
  const cost = billed.map((t) => t.agent.costUsd);
  const used = tickets.filter((t) => t.agent.usage);

  return {
    count: {
      total: tickets.length,
      active: tickets.filter((t) => ["running", "waiting", "failed", "cancelled"].includes(t.status)).length,
      pending: tickets.filter((t) => t.status === "pending").length,
      resolved: tickets.filter((t) => t.status === "done").length,
      inProduction: ms.filter(({ m }) => m.inProduction).length,
    },
    timeToClose: between((m) => [m.started, m.resolved]),
    timeToProduction: between((m) => [m.started, m.inProduction]),
    timeToFix: between((m) => [m.started, m.fixed]),
    reviewToMerge: between((m) => [m.fixed, m.merged]),
    rollout: between((m) => [m.merged, m.inProduction]),
    customerToClose: between((m) => [m.inProduction, m.resolved]),
    stages: stageDurations(tickets),
    wait: humanWait(tickets, interactions),
    tests: { n: tested.length, firstPassRate: tested.length ? firstPass / tested.length : undefined, attempts: mean(tested.map((t) => Math.max(1, t.testIterations))) },
    codex: { n: reviewed.length, cleanRate: reviewed.length ? (reviewed.length - withComments) / reviewed.length : undefined },
    sca: { n: sca.length, share: tickets.length ? sca.length / tickets.length : undefined, notified: sca.filter((t) => t.customerNotice?.status === "posted").length },
    cost: { billedTickets: billed.length, total: cost.reduce((a, b) => a + b, 0), perTicket: mean(cost) },
    claude: {
      n: used.length,
      activeMs: dist(used.map((t) => t.agent.usage!.activeMs)),
      tokens: dist(used.map((t) => totalTokens(t) ?? 0)),
      output: dist(used.map((t) => t.agent.usage!.output)),
      calls: mean(used.map((t) => t.agent.usage!.calls)),
    },
  };
}

/** 45s · 12m · 3h 05m · 2d 4h */
export function fmtDuration(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export const fmtPct = (x?: number) => (x === undefined ? "—" : `${Math.round(x * 100)}%`);
