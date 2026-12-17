"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { format, formatDistanceToNow } from "date-fns";
import { ExternalLink } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { STAGE_LABELS, type Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Sq } from "./status";
import { jiraBrowseUrl, useProject } from "@/lib/use-project";

const ago = (ts?: string) => (ts && !Number.isNaN(Date.parse(ts)) ? formatDistanceToNow(new Date(ts), { addSuffix: true }) : "");

/** "2 h 13 min", "45 min", "3 d 4 h" — ticking. */
function useElapsed(since?: string) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [since]);
  if (!since) return "";
  const m = Math.max(0, Math.round((now - Date.parse(since)) / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}

const STALL_LABEL = { silent: "Claude went quiet", slow: "Stage far over its usual time", stopped: "Nothing is driving it" } as const;

/** The watchdog flagged the ticket: shown under the title until it moves again. */
export function StallBanner({ ticket }: { ticket: Ticket }) {
  const s = ticket.stall;
  const elapsed = useElapsed(s?.since);
  if (!s) return null;
  return (
    <div
      role="status"
      className={cn("mt-6 flex flex-wrap items-start gap-3 border-l-2 py-3 pl-4 pr-3", s.cardAt ? "border-hr-rust bg-hr-rust/[0.06]" : "border-hr-alert bg-hr-alert/[0.06]")}
    >
      <Sq className={cn("mt-[5px] motion-safe:animate-pulse", s.cardAt ? "bg-hr-rust" : "bg-hr-alert")} />
      <div className="min-w-0 flex-1">
        <p className="font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong">
          Looks stuck · {STALL_LABEL[s.kind]} · {STAGE_LABELS[s.stage]?.title ?? s.stage} · {elapsed}
        </p>
        <p className="mt-1 text-[13px] leading-[1.55] text-hr-ink-2 [overflow-wrap:anywhere]">{s.detail}</p>
        <p className="mt-1 text-[12px] text-hr-ink-3">
          {s.cardAt
            ? `Usually it sorts itself out (Claude is just slow). If it is still stuck at ${format(new Date(s.cardAt), "HH:mm")}, a card asks you what to do.`
            : "The card above lets you retry the stage, ask Claude what is going on, or keep waiting."}
        </p>
      </div>
    </div>
  );
}

/** Small chip for the ticket list. */
export function StallChip({ ticket }: { ticket: Ticket }) {
  if (!ticket.stall) return null;
  return (
    <span
      title={ticket.stall.detail}
      className={cn(
        "inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.06em]",
        ticket.stall.cardAt ? "border-hr-rust/70 text-hr-rust-deep dark:text-hr-rust" : "border-hr-alert/60 text-hr-alert",
      )}
    >
      <Sq className={cn("motion-safe:animate-pulse", ticket.stall.cardAt ? "bg-hr-rust" : "bg-hr-alert")} /> stuck
    </span>
  );
}

/** Same bank / connector tickets and PRs on the driver, found before the triage. */
export function RelatedCard({ ticket }: { ticket: Ticket }) {
  const project = useProject();
  const r = ticket.related;
  const o = ticket.origin;
  if (!r && !o) return null;
  const same = r?.sameFixAs;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[18px]">Related work</CardTitle>
        <CardDescription>
          {r ? (
            <>
              Same bank / connector{r.connector ? ` (${r.connector})` : ""}
              {r.driverDir ? <> · driver <span className="font-mono text-[12px]">{r.driverDir}</span></> : null} · checked {ago(r.checkedAt)}
            </>
          ) : (
            "Not checked yet — it runs right before the triage."
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-[13px] leading-[1.6]">
        {o && (
          <p className="border-l-2 border-hr-rust pl-3 text-hr-ink-strong">
            Picked up by the dashboard because it looks related to{" "}
            <Link href={`/tickets/${o.from}`} className="underline decoration-hr-line underline-offset-4">
              {o.from}
            </Link>{" "}
            · {ago(o.at)}
          </p>
        )}
        {same && (
          <p className={cn("border-l-2 pl-3", same.state === "in-production" ? "border-hr-success" : same.state === "gone" ? "border-hr-line" : "border-hr-rust")}>
            <span className="mr-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Same fix as</span>
            {same.ticket && (
              <Link href={`/tickets/${same.ticket}`} className="underline decoration-hr-line underline-offset-4">
                {same.ticket}
              </Link>
            )}{" "}
            {same.pr ? `#${same.pr}` : ""} ·{" "}
            {same.state === "in-production"
              ? "already in production — only a refresh and a check here"
              : same.state === "gone"
                ? "that fix went away — this ticket gets its own"
                : "waiting for it to reach production"}
            {same.reason && <span className="block text-hr-ink-3">{same.reason}</span>}
          </p>
        )}
        {r?.error && <p className="text-hr-alert">{r.error}</p>}
        {r && r.tickets.length > 0 && (
          <ul className="space-y-1.5">
            {r.tickets.map((x) => (
              <li key={x.key} className="flex flex-wrap items-baseline gap-x-2">
                <a href={jiraBrowseUrl(project.jiraBaseUrl, x.key)} target="_blank" rel="noreferrer" className="font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4">
                  {x.key}
                </a>
                <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{x.status}</span>
                <span className="min-w-0 flex-1 text-hr-ink-2 [overflow-wrap:anywhere]">{x.summary}</span>
                {x.started ? (
                  <Link href={`/tickets/${x.key}`} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-success">
                    picked up →
                  </Link>
                ) : x.note ? (
                  <span className="font-mono text-[10px] text-hr-ink-3">{x.note}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {r && r.pulls.length > 0 && (
          <ul className="space-y-1.5 border-t border-hr-line pt-3">
            {r.pulls.map((p) => (
              <li key={p.number} className="flex flex-wrap items-baseline gap-x-2">
                <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4">
                  #{p.number} <ExternalLink className="size-3" />
                </a>
                <span className={cn("font-mono text-[10px] uppercase tracking-[0.04em]", p.inProduction ? "text-hr-success" : "text-hr-ink-3")}>
                  {p.merged ? (p.inProduction ? "in production" : p.inProduction === false ? "merged · not deployed" : "merged") : p.state}
                </span>
                <span className="min-w-0 flex-1 text-hr-ink-2 [overflow-wrap:anywhere]">{p.title}</span>
              </li>
            ))}
          </ul>
        )}
        {r && !r.tickets.length && !r.pulls.length && !r.error && <p className="text-hr-ink-3">Nothing else on this bank or driver.</p>}
      </CardContent>
    </Card>
  );
}

const REC = { reply: "answer it", rerun: "run the flow again", ignore: "ignore it" } as const;

/** Claude's read of the latest Jira activity on a finished ticket. */
const NOTICE_WORD = { proposed: "comment waiting for you", posting: "posting the comment…", posted: "comment posted", failed: "comment failed", skipped: "no comment" } as const;

/** A joint ticket: the instructions it was started with and every Jira ticket it covers. */
export function JointCard({ ticket }: { ticket: Ticket }) {
  const g = ticket.group;
  if (!g) return null;
  const jiraUrl = (k: string) => g.members?.[k]?.url ?? ticket.jira?.url.replace(/[^/]+$/, k);
  const rows = [
    { key: ticket.key, summary: ticket.jira?.summary, status: ticket.jira?.status, main: true, notice: undefined },
    ...g.keys.map((k) => ({ key: k, summary: g.members?.[k]?.summary, status: g.members?.[k]?.status, main: false, notice: g.notices?.[k] })),
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[18px]">{g.keys.length ? `Joint ticket · ${rows.length} tickets, one run` : "Your instructions"}</CardTitle>
        <CardDescription>One worktree, one branch and one PR. Claude follows these instructions in every step.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-[13px] leading-[1.6]">
        <p className="whitespace-pre-wrap border-l-2 border-hr-rust pl-3 text-hr-ink-strong [overflow-wrap:anywhere]">{g.instructions}</p>
        {g.keys.length > 0 && (
          <ul className="divide-y divide-hr-line border-y border-hr-line">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
                <a href={jiraUrl(r.key)} target="_blank" rel="noreferrer" className="group inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong no-underline">
                  <span className="hr-underline">{r.key}</span> <ExternalLink className="size-3" />
                </a>
                {r.main && <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-rust-deep dark:text-hr-rust">main</span>}
                <span className="min-w-0 flex-1 text-hr-ink-2">{r.summary ?? "not read yet"}</span>
                <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                  {r.status ?? "?"}
                  {r.notice && (
                    <>
                      {" · "}
                      {r.notice.commentUrl ? (
                        <a href={r.notice.commentUrl} target="_blank" rel="noreferrer" className="text-hr-ink-strong">
                          {NOTICE_WORD[r.notice.status]}
                        </a>
                      ) : (
                        <span className={cn(r.notice.status === "failed" && "text-hr-alert")} title={r.notice.error}>
                          {NOTICE_WORD[r.notice.status]}
                        </span>
                      )}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function CommentReviewCard({ ticket }: { ticket: Ticket }) {
  const c = ticket.commentReview;
  if (!c) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[18px]">Claude read the new Jira activity</CardTitle>
        <CardDescription>
          {c.trigger === "reopened" ? "Reopened in Jira" : "New comment"} · {ago(c.at)} · recommends <span className="text-hr-ink-strong">{REC[c.recommendation]}</span>
          {c.auto ? " · closed automatically, no card" : c.decided ? ` · you chose ${c.decided === "dismiss" ? "ignore" : c.decided}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-[13px] leading-[1.6]">
        <p className="text-hr-ink-strong">{c.reason}</p>
        {c.reply && <p className="whitespace-pre-wrap border-l-2 border-hr-rust pl-3 text-hr-ink-2 [overflow-wrap:anywhere]">{c.reply}</p>}
        {c.rerunNote && <p className="text-hr-ink-3">For a new pass: {c.rerunNote}</p>}
      </CardContent>
    </Card>
  );
}

/** Second approval: who was asked, Slack, time without approval, auto-merge. */
export function ReviewStrip({ ticket }: { ticket: Ticket }) {
  const pr = ticket.pr;
  const waiting = Boolean(pr?.number && !pr.merged && pr.reviewDecision !== "APPROVED" && pr.state !== "closed");
  const elapsed = useElapsed(waiting ? (pr?.reviewRequestedAt ?? pr?.openedAt) : undefined);
  if (!pr?.number) return null;
  const rows = [
    pr.reviewers?.length ? `Review asked from ${pr.reviewers.join(", ")} ${ago(pr.reviewRequestedAt)}` : "No reviewer asked automatically (Settings → GitHub → Second approver)",
    pr.slackSentAt ? `Sent on Slack ${ago(pr.slackSentAt)}` : pr.slackError ? `Slack: ${pr.slackError}` : undefined,
    pr.approvedAt ? `Approved ${ago(pr.approvedAt)}` : undefined,
    pr.autoMergedAt ? `Merged by the dashboard ${ago(pr.autoMergedAt)}` : undefined,
  ].filter(Boolean);
  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 border-l-2 py-2 pl-3 text-[12px] text-hr-ink-3", waiting ? "border-hr-rust" : "border-hr-line")}>
      {waiting && elapsed && (
        <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong">
          <Sq className="mr-1.5 inline-block bg-hr-rust" />
          {elapsed} without approval
        </span>
      )}
      {rows.map((x) => (
        <span key={x}>{x}</span>
      ))}
    </div>
  );
}

/** The memory note proposed on resolve. */
export function LearningLine({ ticket }: { ticket: Ticket }) {
  const l = ticket.learning;
  if (!l) return null;
  const text =
    l.status === "drafting"
      ? "Claude is looking for something worth a memory note…"
      : l.status === "proposed"
        ? `Memory note proposed (${l.file}) — approve it in the card`
        : l.status === "saved"
          ? `Memory note saved: ${l.file}`
          : l.status === "skipped"
            ? "Memory note skipped"
            : l.status === "none"
              ? `No memory note: ${l.summary ?? "nothing new"}`
              : `Memory note failed: ${l.summary ?? ""}`;
  return <p className="font-mono text-[11px] leading-[1.6] text-hr-ink-3 [overflow-wrap:anywhere]">📝 {text}</p>;
}
