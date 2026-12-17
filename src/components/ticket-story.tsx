"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNow, parseISO } from "date-fns";
import {
  ArrowDownUp,
  ArrowRightLeft,
  Ban,
  Bot,
  CheckCheck,
  ExternalLink,
  FilePen,
  Flag,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Hand,
  Hourglass,
  MessageSquare,
  MessageSquareDashed,
  PartyPopper,
  PenLine,
  Play,
  RefreshCw,
  Rocket,
  SearchCheck,
  Send,
  Ship,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
  type LucideIcon,
} from "lucide-react";
import { api } from "@/lib/api";
import { passInfo, STAGES, STAGE_LABELS, type Interaction, type LogEntry, type StageId, type StageStatus, type Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useLive } from "./live-provider";
import { Sq, StageIcon } from "./status";

type Kind = "jira" | "stage" | "pr" | "production" | "approval" | "notice";
type Tone = "ok" | "alert" | "rust" | "ink" | "dim";

const KINDS: { id: Kind; label: string }[] = [
  { id: "jira", label: "Jira" },
  { id: "stage", label: "Stages" },
  { id: "pr", label: "PR" },
  { id: "production", label: "Production" },
  { id: "approval", label: "Approvals" },
  { id: "notice", label: "Notices" },
];

const TONE: Record<Tone, string> = {
  ok: "text-hr-success",
  alert: "text-hr-alert",
  rust: "text-hr-rust",
  ink: "text-hr-ink-strong",
  dim: "text-hr-ink-3",
};

type Link = { label: string; href?: string };

interface StoryEvent {
  id: string;
  ts: string;
  ms: number;
  kind: Kind;
  /** Small mono label above the title. */
  label: string;
  title: string;
  body?: string;
  /** One line of extra facts under the title. */
  meta?: string;
  links?: Link[];
  chips?: string[];
  icon?: LucideIcon;
  stageStatus?: StageStatus;
  tone?: Tone;
  tag?: { text: string; tone: Tone };
  compact?: boolean;
  dim?: boolean;
  highlight?: boolean;
}

/** Where a pass begins: always shown, whatever the filters. */
interface PassMark {
  id: string;
  ts: string;
  ms: number;
  n: number;
  title: string;
  sub?: string;
  note?: string;
  /** A finished pass: what it found and left behind. */
  outcome?: { body?: string; links: Link[]; endedAt: string };
}

type Item = ({ type: "event" } & StoryEvent) | ({ type: "pass" } & PassMark);

/** Jira writes "+0200" offsets; parseISO reads those and the dashboard's "Z" timestamps alike. */
function toMs(ts?: string): number {
  if (!ts) return NaN;
  const d = parseISO(ts);
  return Number.isNaN(d.getTime()) ? Date.parse(ts) : d.getTime();
}

function duration(from?: string, to?: string): string {
  const ms = toMs(to) - toMs(from);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const near = (a: number, b: number, ms = 5 * 60_000) => Math.abs(a - b) <= ms;

/** Formats a timestamp, or "" when it is missing or unreadable (format() throws on an invalid date). */
function fmt(ts: string | undefined, pattern: string): string {
  const ms = toMs(ts);
  return Number.isFinite(ms) ? format(new Date(ms), pattern) : "";
}

/** The pipeline lines from the ticket log that belong in the story (Jira comments come from the ticket itself). */
const STORY_LOG = /^(Jira status:|🚢|▶ Picked up|🔄|🎉|🔗|👀|💬 PR|🤖|📝|🧐 Recommendation|⏸|▶ Moving|✔ #)/u;
const isStoryLog = (e: LogEntry) => (e.kind === "info" || e.kind === "result" || e.kind === "error") && STORY_LOG.test(e.text);

function fromLog(e: LogEntry): StoryEvent {
  const base = { id: `log:${e.id}`, ts: e.ts, ms: toMs(e.ts), compact: true };
  const text = e.text.replace(/^(🚢|▶|🔄|🎉|🔗|👀|💬|🤖|📝|🧐|⏸|✔)\s*/u, "");
  if (e.text.startsWith("Jira status:")) {
    const reopened = /reopened/i.test(e.text);
    return { ...base, kind: "jira", label: "Jira status", title: text.replace(/^Jira status:\s*/, ""), icon: ArrowRightLeft, tone: reopened ? "rust" : "ink" };
  }
  if (e.text.startsWith("🚢")) return { ...base, kind: "pr", label: "Ship", title: text, icon: Ship, tone: "ink" };
  if (e.text.startsWith("🔄")) return { ...base, kind: "pr", label: "Branch", title: text, icon: GitBranch, tone: "rust" };
  if (e.text.startsWith("🎉")) return { ...base, kind: "jira", label: "Resolved", title: text, icon: PartyPopper, tone: "ok", compact: false };
  if (e.text.startsWith("🔗")) return { ...base, kind: "stage", label: "Related", title: text, icon: GitBranch, tone: "ink", compact: false };
  if (e.text.startsWith("✔ #")) return { ...base, kind: "production", label: "Same fix", title: text, icon: PartyPopper, tone: "ok" };
  if (e.text.startsWith("👀") || e.text.startsWith("💬 PR")) return { ...base, kind: "pr", label: "Review", title: text, icon: GitBranch, tone: "ink" };
  if (e.text.startsWith("🤖")) return { ...base, kind: "pr", label: "Auto-merge", title: text, icon: Ship, tone: "ok" };
  if (e.text.startsWith("🧐")) return { ...base, kind: "jira", label: "Claude read it", title: text.replace(/^Recommendation:\s*/, "Recommends "), icon: ArrowRightLeft, tone: "rust", compact: false };
  if (e.text.startsWith("📝")) return { ...base, kind: "notice", label: "Memory", title: text, icon: PartyPopper, tone: e.kind === "error" ? "rust" : "ink" };
  if (e.text.startsWith("⏸")) return { ...base, kind: "stage", label: "Stalled", title: text, icon: Play, tone: "rust", compact: false };
  if (e.text.startsWith("▶ Moving")) return { ...base, kind: "stage", label: "Moving", title: text, icon: Play, tone: "ok" };
  return { ...base, kind: "stage", label: "Queue", title: text, icon: Play, tone: "dim" };
}

function interactionEvents(i: Interaction): StoryEvent[] {
  const what = i.kind === "permission" ? (i.jiraComment ? "Jira comment" : (i.toolName ?? "Permission")) : i.kind === "question" ? "Question" : "Decision";
  const icon = i.kind === "permission" ? ShieldQuestion : i.kind === "question" ? MessageSquareDashed : Hand;
  const pending = i.status === "pending";
  const stage = i.stage === "chat" ? "chat" : STAGE_LABELS[i.stage]?.title;
  const out: StoryEvent[] = [
    {
      id: `i:${i.id}:asked`,
      ts: i.createdAt,
      ms: toMs(i.createdAt),
      kind: "approval",
      label: `Asked · ${what}`,
      title: i.title,
      body: i.jiraComment?.text ?? i.description,
      meta: stage ? `During ${stage}` : undefined,
      icon,
      tone: pending ? "rust" : "dim",
      tag: pending ? { text: "waiting for you", tone: "rust" } : undefined,
      highlight: pending,
      compact: !pending && !i.jiraComment,
    },
  ];
  if (!i.resolvedAt) return out;
  const r = i.resolution;
  let title = "Answered";
  let tone: Tone = "ok";
  let ico: LucideIcon = CheckCheck;
  let body: string | undefined;
  if (i.status === "cancelled") {
    title = "Cancelled";
    tone = "dim";
    ico = Ban;
  } else if (r?.kind === "permission") {
    if (r.decision === "deny") {
      title = r.revise ? "Asked to revise" : "Denied";
      tone = r.revise ? "rust" : "alert";
      ico = r.revise ? PenLine : Ban;
    } else title = r.decision === "allow_always" ? "Always allowed" : "Approved";
    body = [r.message, r.text && r.text !== i.jiraComment?.text ? r.text : undefined].filter(Boolean).join("\n\n") || undefined;
  } else if (r?.kind === "decision") {
    const option = i.options?.find((o) => o.id === r.optionId);
    title = `Chose “${option?.label ?? r.optionId}”`;
    if (r.optionId === "revise") {
      tone = "rust";
      ico = PenLine;
    }
    body = [r.note, r.text].filter(Boolean).join("\n\n") || undefined;
  } else if (r?.kind === "question") {
    body = [...Object.entries(r.answers ?? {}).map(([q, a]) => `${q}\n→ ${a}`), r.notes].filter(Boolean).join("\n\n") || undefined;
  }
  out.push({
    id: `i:${i.id}:done`,
    ts: i.resolvedAt,
    ms: toMs(i.resolvedAt),
    kind: "approval",
    label: `You · ${what}`,
    title: `${title} — ${i.title}`,
    body,
    icon: ico,
    tone,
    dim: i.status === "cancelled",
    compact: !body,
  });
  return out;
}

const TRIVIAL = new Set<StageId>(["intake", "workspace", "context"]);
const STATUS_WORD: Partial<Record<StageStatus, string>> = { done: "done", failed: "failed", skipped: "skipped", running: "running", waiting: "waiting" };

function stageEvents(t: Ticket): StoryEvent[] {
  const out: StoryEvent[] = [];
  for (const id of STAGES) {
    const s = t.stages?.[id];
    if (!s || (!s.startedAt && !s.endedAt)) continue;
    const title = STAGE_LABELS[id].title;
    const finished = !!s.endedAt && ["done", "failed", "skipped"].includes(s.status);
    if (TRIVIAL.has(id)) {
      const ts = (finished ? s.endedAt : s.startedAt) ?? s.startedAt!;
      out.push({
        id: `s:${id}:${ts}`,
        ts,
        ms: toMs(ts),
        kind: "stage",
        label: "Stage",
        title: `${title}${s.status !== "done" ? ` ${STATUS_WORD[s.status] ?? ""}` : ""}${finished ? ` · ${duration(s.startedAt, s.endedAt)}` : ""}`,
        meta: s.error ?? s.summary,
        stageStatus: s.status,
        compact: true,
      });
      continue;
    }
    if (s.startedAt)
      out.push({
        id: `s:${id}:${s.startedAt}:start`,
        ts: s.startedAt,
        ms: toMs(s.startedAt),
        kind: "stage",
        label: "Stage",
        title: `${title} started`,
        meta: finished ? undefined : STAGE_LABELS[id].hint,
        stageStatus: finished ? "pending" : s.status,
        tag: !finished && (s.status === "running" || s.status === "waiting") ? { text: s.status, tone: s.status === "waiting" ? "rust" : "ink" } : undefined,
        highlight: !finished && s.status === "waiting",
        compact: true,
      });
    if (finished && s.endedAt)
      out.push({
        id: `s:${id}:${s.endedAt}:end`,
        ts: s.endedAt,
        ms: toMs(s.endedAt),
        kind: "stage",
        label: "Stage",
        title: `${title} ${STATUS_WORD[s.status]}${s.startedAt ? ` · ${duration(s.startedAt, s.endedAt)}` : ""}`,
        body: s.status === "failed" ? (s.error ?? s.summary) : s.summary,
        stageStatus: s.status,
        tag: s.status === "failed" ? { text: "failed", tone: "alert" } : undefined,
        compact: s.status === "skipped" || (!s.summary && !s.error),
      });
  }
  return out;
}

function buildStory(t: Ticket, mine: Interaction[], log: LogEntry[]): { events: StoryEvent[]; passes: PassMark[] } {
  const ev: StoryEvent[] = [];
  const push = (e: Omit<StoryEvent, "ms">) => ev.push({ ...e, ms: toMs(e.ts) });
  const jira = t.jira;
  const logEvents = log.map(fromLog);

  // Jira
  if (jira?.created)
    push({ id: "jira:created", ts: jira.created, kind: "jira", label: "Jira", title: `Ticket created${jira.reporter ? ` by ${jira.reporter}` : ""}`, body: jira.description || undefined, icon: Flag, tone: "ink" });
  for (const c of jira?.comments ?? []) {
    if (c.id && c.id === t.customerNotice?.commentId) continue; // shown as the notice we posted
    const bot = c.accountType === "app";
    push({
      id: `jira:c:${c.id ?? c.created}`,
      ts: c.created,
      kind: "jira",
      label: bot ? "Jira comment · bot" : "Jira comment",
      title: c.author,
      body: c.body,
      icon: bot ? Bot : MessageSquare,
      tone: c.isNew ? "rust" : "ink",
      tag: c.isNew ? { text: "new", tone: "rust" } : undefined,
      dim: bot,
    });
  }
  if (jira?.reopenedAt) {
    const ms = toMs(jira.reopenedAt);
    if (!logEvents.some((e) => e.label === "Jira status" && /reopened/i.test(e.title) && near(e.ms, ms)))
      push({ id: "jira:reopened", ts: jira.reopenedAt, kind: "jira", label: "Jira", title: "Reopened in Jira", icon: ArrowRightLeft, tone: "rust", compact: true });
  }

  // Current pass stages
  ev.push(...stageEvents(t));

  // PR & Codex
  const pr = t.pr;
  const prName = pr?.number ? `PR #${pr.number}` : "PR";
  const prLink = pr?.url ?? pr?.compareUrl;
  if (pr?.openedAt)
    push({ id: `pr:open:${pr.openedAt}`, ts: pr.openedAt, kind: "pr", label: "Pull request", title: `${prName} opened`, meta: pr.title, links: prLink ? [{ label: prName, href: prLink }] : undefined, icon: GitPullRequest, tone: "ink" });
  if (pr?.mergedAt)
    push({
      id: `pr:merged:${pr.mergedAt}`,
      ts: pr.mergedAt,
      kind: "pr",
      label: "Pull request",
      title: `${prName} merged`,
      meta: pr.approvedBy?.length ? `Approved by ${pr.approvedBy.join(", ")}` : undefined,
      links: prLink ? [{ label: prName, href: prLink }] : undefined,
      icon: GitMerge,
      tone: "ok",
    });
  if (t.codex?.since) {
    const c = t.codex;
    const threads = c.threads ?? [];
    const open = threads.filter((th) => !th.resolved).length;
    push({
      id: `codex:${c.since}`,
      ts: c.since,
      kind: "pr",
      label: "Codex review",
      title: `Codex ${c.status}`,
      meta: threads.length ? `${threads.length} thread${threads.length > 1 ? "s" : ""}${open ? ` · ${open} open` : ""}` : undefined,
      body: c.note,
      icon: Bot,
      tone: c.status === "approved" ? "ok" : c.status === "timeout" ? "alert" : c.status === "commented" || c.status === "fixing" ? "rust" : "ink",
      compact: !c.note,
    });
  }

  // Production
  const d = t.deploy;
  if (d?.deployedAt)
    push({
      id: `deploy:${d.deployedAt}`,
      ts: d.deployedAt,
      kind: "production",
      label: "Deploy",
      title: "Deployed to production",
      chips: d.targets?.length ? d.targets.map((x) => `${x.includesFix ? "✓" : "·"} ${x.name} ${x.image}:${x.tag}`) : d.images,
      icon: Rocket,
      tone: "ok",
    });
  else if (d?.error && d.checkedAt)
    push({ id: `deploy:err:${d.checkedAt}`, ts: d.checkedAt, kind: "production", label: "Deploy", title: "Deploy check failed", body: d.error, icon: Rocket, tone: "alert" });
  const rf = t.refresh;
  const refreshAt = rf?.triggeredAt ?? (rf?.skippedReason ? t.stages?.refresh?.endedAt : undefined);
  if (rf && refreshAt)
    push({
      id: `refresh:${refreshAt}`,
      ts: refreshAt,
      kind: "production",
      label: "Refresh",
      title: rf.triggeredAt ? "Refresh triggered" : "Refresh skipped",
      meta: rf.triggeredAt ? `${rf.tokens?.length ?? 0} connection${rf.tokens?.length === 1 ? "" : "s"}${rf.start ? ` · from ${rf.start.slice(0, 10)}` : ""}` : undefined,
      body: rf.skippedReason,
      icon: RefreshCw,
      tone: rf.triggeredAt ? "ink" : "dim",
      compact: !rf.skippedReason,
    });
  const v = t.verify;
  if (v?.checkedAt)
    push({
      id: `verify:${v.checkedAt}`,
      ts: v.checkedAt,
      kind: "production",
      label: "Production check",
      title: v.ok === true ? "Production check passed" : v.ok === false ? "Production check failed" : "Production checked",
      body: v.summary,
      meta: v.tasks?.length ? `${v.tasks.length} task${v.tasks.length === 1 ? "" : "s"} looked at` : undefined,
      icon: v.ok === false ? ShieldAlert : ShieldCheck,
      tone: v.ok === true ? "ok" : v.ok === false ? "alert" : "ink",
    });
  for (const r of t.prodReviews ?? [])
    push({
      id: `review:${r.at}`,
      ts: r.at,
      kind: "production",
      label: r.trigger === "recheck" ? "Re-check" : "Production review",
      title: `Verdict: ${r.verdict.replace(/_/g, " ")}`,
      body: [r.summary, r.waitingFor ? `Waiting for: ${r.waitingFor}` : ""].filter(Boolean).join("\n\n"),
      icon: SearchCheck,
      tone: r.verdict === "resolved" ? "ok" : r.verdict === "code_change" ? "alert" : "rust",
    });
  const b = t.blocker;
  if (b?.since)
    push({
      id: `blocker:${b.since}`,
      ts: b.since,
      kind: "production",
      label: b.kind === "reauth" ? "Waiting for reauth" : "Blocked",
      title: `Waiting for ${b.waitingFor}`,
      body: b.howToDetect,
      meta: [`${b.checks ?? 0} check${b.checks === 1 ? "" : "s"}`, fmt(b.nextCheckAt, "dd MMM HH:mm") && `next ${fmt(b.nextCheckAt, "dd MMM HH:mm")}`, fmt(b.until, "dd MMM") && `until ${fmt(b.until, "dd MMM")}`]
        .filter(Boolean)
        .join(" · "),
      icon: Hourglass,
      tone: "rust",
      highlight: true,
    });

  // Approvals
  for (const i of mine) ev.push(...interactionEvents(i));

  // Customer notices
  const n = t.customerNotice;
  if (n?.postedAt)
    push({
      id: `notice:${n.postedAt}`,
      ts: n.postedAt,
      kind: "notice",
      label: n.status === "failed" ? "Jira comment · failed" : "Posted on Jira",
      title: n.status === "failed" ? "Posting the comment failed" : `Comment posted${n.mentions?.length ? ` to ${n.mentions.join(", ")}` : ""}`,
      body: n.status === "failed" ? [n.error, n.text].filter(Boolean).join("\n\n") : n.text,
      meta: n.transitionTo ? `→ ${n.transitionTo}${n.transitioned === false ? " (not moved)" : ""}` : undefined,
      links: n.commentUrl ? [{ label: "Comment", href: n.commentUrl }] : undefined,
      icon: n.status === "failed" ? ShieldAlert : Send,
      tone: n.status === "failed" ? "alert" : "ok",
    });
  const draft = t.noticeDraft;
  if (draft?.createdAt)
    push({
      id: `draft:${draft.createdAt}`,
      ts: draft.createdAt,
      kind: "notice",
      label: `Draft · ${draft.kind}`,
      title: "Jira comment drafted — waiting for you",
      body: draft.text,
      meta: draft.transitionTo ? `Would move it to ${draft.transitionTo}` : undefined,
      icon: FilePen,
      tone: "rust",
      tag: { text: "open draft", tone: "rust" },
      highlight: true,
    });

  // Resolution
  if (t.finishedAt) push({ id: `finished:${t.finishedAt}`, ts: t.finishedAt, kind: "production", label: "Pipeline", title: "Pipeline finished — fix in production", icon: CheckCheck, tone: "ok", compact: true });
  if (t.resolvedAt) {
    const ms = toMs(t.resolvedAt);
    if (!logEvents.some((e) => e.label === "Resolved" && near(e.ms, ms)))
      push({ id: `resolved:${t.resolvedAt}`, ts: t.resolvedAt, kind: "jira", label: "Resolved", title: `Resolved — Jira is ${t.jira?.status ?? "Done"}`, icon: PartyPopper, tone: "ok" });
  }

  ev.push(...logEvents);

  // Passes
  const passes: PassMark[] = [];
  for (const r of t.rounds ?? []) {
    const links: Link[] = [];
    if (r.pr) links.push({ label: `${r.pr.number ? `PR #${r.pr.number}` : r.pr.branch}${r.pr.merged ? " · merged" : ""}`, href: r.pr.url });
    const body = [r.triage?.summary, r.verify ? `Production: ${r.verify}` : "", r.notice ? `Last comment on Jira: ${r.notice.text}` : ""].filter(Boolean).join("\n\n");
    passes.push({
      id: `pass:${r.n}`,
      ts: r.startedAt,
      ms: toMs(r.startedAt),
      n: r.n,
      title: `Pass ${r.n}`,
      sub: `${fmt(r.startedAt, "dd MMM HH:mm")} → ${fmt(r.endedAt, "dd MMM HH:mm")} · ${r.status} · Jira ${r.jiraStatus ?? "?"}`,
      note: r.note,
      outcome: { body: body || undefined, links, endedAt: r.endedAt },
    });
  }
  const cur = passInfo(t);
  const curStart = cur.n === 1 ? t.createdAt : (t.roundStartedAt ?? t.createdAt);
  if (curStart)
    passes.push({
      id: `pass:${cur.n}`,
      ts: curStart,
      ms: toMs(curStart),
      n: cur.n,
      title: `Pass ${cur.n}`,
      sub: cur.n === 1 ? "Added to the dashboard" : cur.kind === "shipped" ? "Shipped: commits on the branch went straight to a PR" : "Reopened: the whole flow runs again",
      note: cur.n > 1 ? t.reopenNote : undefined,
    });

  return { events: ev.filter((e) => Number.isFinite(e.ms)), passes: passes.filter((p) => Number.isFinite(p.ms)) };
}

function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.split("\n").length > 3 || text.length > 280;
  return (
    <div className="mt-1.5">
      <p className={cn("whitespace-pre-wrap text-[13px] leading-[1.55] text-hr-ink-2 [overflow-wrap:anywhere]", long && !open && "line-clamp-3")}>{text}</p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="group mt-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust"
        >
          <span className="hr-underline">{open ? "Collapse" : "Show all"}</span>
        </button>
      )}
    </div>
  );
}

function When({ ts, ms, className }: { ts: string; ms: number; className?: string }) {
  const d = new Date(ms);
  return (
    <time dateTime={ts} title={`${format(d, "EEE dd MMM yyyy HH:mm:ss")} · ${formatDistanceToNow(d, { addSuffix: true })}`} className={cn("shrink-0 tabular-nums", className)}>
      {format(d, "dd MMM HH:mm")}
    </time>
  );
}

function Links({ links }: { links: Link[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {links.map((l) =>
        l.href ? (
          <a
            key={l.label}
            href={l.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex max-w-full items-center gap-1.5 border border-hr-line bg-hr-panel px-2 py-1 font-mono text-[11px] text-hr-ink-2 no-underline [overflow-wrap:anywhere] hover:text-hr-ink-strong"
          >
            {l.label} <ExternalLink className="size-3 shrink-0 text-hr-ink-3" />
          </a>
        ) : (
          <span key={l.label} className="border border-hr-line px-2 py-1 font-mono text-[11px] text-hr-ink-3 [overflow-wrap:anywhere]">
            {l.label}
          </span>
        ),
      )}
    </div>
  );
}

function Marker({ e }: { e: StoryEvent }) {
  if (e.stageStatus) return <StageIcon status={e.stageStatus} className="absolute left-1 top-0 bg-hr-panel" />;
  const Icon = e.icon ?? MessageSquare;
  if (e.compact)
    return (
      <span className="absolute left-1 top-0 grid size-4 place-items-center bg-hr-panel">
        <Icon className={cn("size-3", TONE[e.tone ?? "dim"])} />
      </span>
    );
  return (
    <span className={cn("absolute -top-0.5 left-0 grid size-6 place-items-center border bg-hr-panel", e.highlight ? "border-hr-rust" : "border-hr-line-strong")}>
      <Icon className={cn("size-3.5", TONE[e.tone ?? "ink"])} />
    </span>
  );
}

function EventRow({ e }: { e: StoryEvent }) {
  const tag = e.tag && <span className={cn("font-mono text-[10px] uppercase tracking-[0.04em]", TONE[e.tag.tone])}>{e.tag.text}</span>;
  if (e.compact)
    return (
      <li className={cn("relative pb-3 pl-9", e.dim && "opacity-60")}>
        <Marker e={e} />
        <div className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5", e.highlight && "border-l-2 border-hr-rust bg-hr-rust/5 py-1 pl-2 pr-2")}>
          <When ts={e.ts} ms={e.ms} className="font-mono text-[10px] text-hr-ink-3" />
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{e.label}</span>
          <span className="min-w-0 text-[13px] leading-[1.5] text-hr-ink-strong [overflow-wrap:anywhere]">{e.title}</span>
          {tag}
          {e.meta && <span className="line-clamp-2 min-w-0 basis-full text-[12px] leading-[1.5] text-hr-ink-3 [overflow-wrap:anywhere]">{e.meta}</span>}
          {e.links && <Links links={e.links} />}
        </div>
      </li>
    );
  return (
    <li className={cn("relative pb-5 pl-9", e.dim && "opacity-60")}>
      <Marker e={e} />
      <div className={cn("min-w-0", e.highlight && "border-l-2 border-hr-rust bg-hr-rust/5 py-2 pl-3 pr-2")}>
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          <When ts={e.ts} ms={e.ms} />
          <span>{e.label}</span>
          {tag}
        </div>
        <p className="mt-1 text-[14px] leading-[1.45] text-hr-ink-strong [overflow-wrap:anywhere]">{e.title}</p>
        {e.meta && <p className="mt-0.5 text-[12px] leading-[1.5] text-hr-ink-3 [overflow-wrap:anywhere]">{e.meta}</p>}
        {e.body && <Clamp text={e.body} />}
        {e.chips && e.chips.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {e.chips.map((c) => (
              <li key={c} className="max-w-full border border-hr-line px-2 py-0.5 font-mono text-[11px] text-hr-ink-2 [overflow-wrap:anywhere]">
                {c}
              </li>
            ))}
          </ul>
        )}
        {e.links && <Links links={e.links} />}
      </div>
    </li>
  );
}

function PassRow({ p }: { p: PassMark }) {
  return (
    <li className="relative pb-5">
      <div className="relative border-l-2 border-hr-rust bg-hr-panel">
        <div className="bg-hr-rust/5 py-3 pl-4 pr-3">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong">
            <Sq className="bg-hr-rust" />
            {p.title}
            <span className="text-hr-ink-3 [overflow-wrap:anywhere]">{p.sub}</span>
          </p>
          {p.note && <p className="mt-2 text-[13px] leading-[1.55] text-hr-ink-2 [overflow-wrap:anywhere]">{p.note}</p>}
          {p.outcome && (p.outcome.body || p.outcome.links.length > 0) && (
            <div className="mt-2 border-t border-hr-line pt-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">What this pass did</p>
              {p.outcome.body && <Clamp text={p.outcome.body} />}
              {p.outcome.links.length > 0 && <Links links={p.outcome.links} />}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Everything that happened on the ticket, in one chronological story: Jira, passes, stages, PR and Codex, production,
 * approvals and the comments posted. Live from the ticket, the session's interactions and the ticket log.
 */
export function TicketStory({ ticket }: { ticket: Ticket }) {
  const { interactions, onLog } = useLive();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [enabled, setEnabled] = useState<Record<Kind, boolean>>({ jira: true, stage: true, pr: true, production: true, approval: true, notice: true });
  const [newestFirst, setNewestFirst] = useState(false);
  const key = ticket.key;

  // The log is read once per ticket for the lines only it has (Jira status changes, ship, queue…); live lines are appended.
  useEffect(() => {
    let alive = true;
    api
      .log(key)
      .then(
        (r) =>
          alive &&
          setLog((live) => {
            const ids = new Set(r.log.map((e) => e.id));
            return [...r.log.filter(isStoryLog), ...live.filter((e) => e.ticketKey === key && !ids.has(e.id))];
          }),
      )
      .catch(() => {});
    return () => {
      alive = false;
      setLog([]);
    };
  }, [key]);

  useEffect(
    () =>
      onLog((e) => {
        if (e.ticketKey === key && isStoryLog(e)) setLog((prev) => (prev.some((p) => p.id === e.id) ? prev : [...prev, e]));
      }),
    [key, onLog],
  );

  const mine = useMemo(() => interactions.filter((i) => i.ticketKey === key), [interactions, key]);
  const { events, passes } = useMemo(() => buildStory(ticket, mine, log), [ticket, mine, log]);

  const counts = useMemo(() => {
    const c: Record<Kind, number> = { jira: 0, stage: 0, pr: 0, production: 0, approval: 0, notice: 0 };
    for (const e of events) c[e.kind]++;
    return c;
  }, [events]);

  const items = useMemo(() => {
    const all: Item[] = [...passes.map((p) => ({ type: "pass" as const, ...p })), ...events.filter((e) => enabled[e.kind]).map((e) => ({ type: "event" as const, ...e }))];
    // A pass header comes before what happened at the same moment.
    all.sort((a, b) => a.ms - b.ms || (a.type === b.type ? 0 : a.type === "pass" ? -1 : 1));
    return newestFirst ? all.reverse() : all;
  }, [events, passes, enabled, newestFirst]);

  const shown = items.filter((i) => i.type === "event").length;
  let lastDay = "";

  return (
    <div className="border border-hr-line-strong/70 bg-hr-panel">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b border-hr-line px-4 py-2 text-[11px]">
        <span className="text-hr-ink-3">
          Story<span className="px-1">/</span>
          <span className="tabular-nums text-hr-ink-strong">
            {shown} event{shown === 1 ? "" : "s"}
          </span>
          {passes.length > 1 && <span className="pl-2 text-hr-rust">· {passes.length} passes</span>}
        </span>
        <button
          type="button"
          onClick={() => setNewestFirst((v) => !v)}
          aria-pressed={newestFirst}
          className={cn(
            "ml-auto inline-flex items-center gap-1.5 border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
            newestFirst ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-3 hover:text-hr-ink-strong",
          )}
        >
          <ArrowDownUp className="size-3" /> Newest first
        </button>
      </div>
      <div className="flex flex-wrap gap-2 border-b border-hr-line px-4 py-3">
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            onClick={() => setEnabled((e) => ({ ...e, [k.id]: !e[k.id] }))}
            aria-pressed={enabled[k.id]}
            className={cn(
              "border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
              enabled[k.id] ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-4 line-through",
            )}
          >
            {k.label} <span className="tabular-nums text-hr-ink-3">{counts[k.id]}</span>
          </button>
        ))}
      </div>
      <div className="px-4 py-5">
        {items.length === 0 ? (
          <p className="py-10 text-center font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-3">Nothing yet</p>
        ) : (
          <ol className="relative">
            <span aria-hidden="true" className="absolute bottom-2 left-3 top-2 w-px -translate-x-1/2 bg-hr-line-strong/70" />
            {items.map((it) => {
              const day = format(new Date(it.ms), "EEE dd MMM yyyy");
              const sep = day !== lastDay;
              lastDay = day;
              return (
                <Fragment key={it.id}>
                  {sep && (
                    <li className="relative flex items-center gap-3 pb-4 pt-1" aria-label={day}>
                      <span className="grid w-6 shrink-0 place-items-center">
                        <Sq size={7} className="bg-hr-ink-strong" />
                      </span>
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-strong">{day}</span>
                      <span aria-hidden="true" className="h-px flex-1 bg-hr-line" />
                    </li>
                  )}
                  {it.type === "pass" ? <PassRow p={it} /> : <EventRow e={it} />}
                </Fragment>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
