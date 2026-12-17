"use client";

import { useRouter } from "next/navigation";
import { formatDistanceToNow } from "date-fns";
import { BranchChip } from "@/components/branch-chip";
import { StallChip } from "@/components/automation-panels";
import { Pulse, STAGE_BAR, Sq, StageIcon, TicketPhaseBadge } from "@/components/status";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { fmtEur, useTicketCosts } from "@/components/use-cost";
import { isClaudeWorking, isInProgress, STAGES, ticketPhase, STAGE_LABELS, type Ticket } from "@/lib/types";
import { usageLabel } from "@/lib/usage";
import { cn } from "@/lib/utils";

const num = (n: number) => String(n).padStart(2, "0");

/** Grid the ticket cards sit in (dashboard and archive). */
export const TICKET_GRID = "grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 2xl:grid-cols-3";

/**
 * Dashboard groups. A ticket Claude is working on is in progress whatever its pipeline status
 * (e.g. a message sent to a Pending or Resolved ticket), and leaves its usual group meanwhile.
 */
export function groupTickets(tickets: Ticket[]) {
  return {
    active: tickets.filter(isInProgress),
    onHold: tickets.filter((t) => !isInProgress(t) && t.status === "pending"),
    done: tickets.filter((t) => !isInProgress(t) && t.status === "done"),
  };
}

function StageBar({ ticket }: { ticket: Ticket }) {
  return (
    <div className="flex gap-[3px]">
      {STAGES.map((s) => (
        <Tooltip key={s}>
          <TooltipTrigger asChild>
            <span className={cn("h-[3px] flex-1", STAGE_BAR[ticket.stages[s].status])} />
          </TooltipTrigger>
          <TooltipContent>
            {STAGE_LABELS[s].title}: {ticket.stages[s].status}
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

export function TicketCard({ ticket, attention }: { ticket: Ticket; attention: number }) {
  const costs = useTicketCosts();
  const router = useRouter();
  const stage = ticket.stages[ticket.currentStage];
  const idx = STAGES.indexOf(ticket.currentStage) + 1;
  return (
    <div
      role="link"
      tabIndex={0}
      onClick={() => router.push(`/tickets/${ticket.key}`)}
      onKeyDown={(e) => e.key === "Enter" && router.push(`/tickets/${ticket.key}`)}
      className={cn(
        "group flex cursor-pointer flex-col border border-hr-line-strong/70 bg-hr-panel transition-[border-color] duration-500 ease-hr-soft hover:border-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
        attention > 0 && "shadow-[inset_2px_0_0_var(--hr-rust)]",
      )}
    >
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-hr-line px-4 py-2">
        <span className="flex min-w-0 items-center gap-2 font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong">
          {ticket.key}
          {ticket.group && ticket.group.keys.length > 0 && (
            <span title={`Joint ticket with ${ticket.group.keys.join(", ")}`} className="border border-hr-line-strong px-1 py-px text-[10px] text-hr-ink-3">
              +{ticket.group.keys.length} joint
            </span>
          )}
        </span>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {attention > 0 && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-strong">
              <Sq className="motion-safe:animate-pulse" /> {attention} waiting
            </span>
          )}
          {(ticket.jira?.unread ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-strong" title="New comments on the Jira ticket">
              <Sq className="bg-hr-ink-strong" /> {ticket.jira!.unread} in Jira
            </span>
          )}
          {isClaudeWorking(ticket) && ticketPhase(ticket) !== "working" && (
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-strong">
              <Pulse /> Claude working
            </span>
          )}
          <TicketPhaseBadge ticket={ticket} />
          <StallChip ticket={ticket} />
        </div>
      </div>

      <div className="flex-1 px-4 pb-4 pt-4">
        <p className="line-clamp-2 min-h-[2.7em] text-[15px] leading-[1.35] tracking-[-0.01em] text-hr-ink-strong">{ticket.jira?.summary ?? "Reading the Jira ticket…"}</p>
        <div className="mt-5">
          <StageBar ticket={ticket} />
        </div>
        {ticket.status === "pending" ? (
          <div className="mt-4 flex items-start gap-3">
            <Sq className="mt-[5px] bg-hr-concrete" />
            <div className="min-w-0">
              <p className="text-[13px] leading-tight text-hr-ink-strong">
                {ticket.blocker ? `Blocked · waiting for ${ticket.blocker.waitingFor}` : `Jira: ${ticket.jira?.status ?? "unknown"}`}
              </p>
              <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-hr-ink-3">
                {ticket.blocker
                  ? `Next check ${formatDistanceToNow(new Date(ticket.blocker.nextCheckAt), { addSuffix: true })} · ${ticket.blocker.checks} done · Jira: ${ticket.jira?.status ?? "?"}`
                  : ticket.customerNotice?.status === "posted"
                    ? "Asked the team to have the customer re-authenticate"
                    : "In production · resolves when Jira is Done"}
              </p>
            </div>
          </div>
        ) : (
        <div className="mt-4 flex items-start gap-3">
          <StageIcon status={stage.status} className="mt-px" />
          <div className="min-w-0">
            <p className="flex items-baseline gap-2 text-[13px] leading-tight text-hr-ink-strong">
              <span className="font-mono text-[10px] tabular-nums text-hr-ink-3">{num(idx)}</span>
              {STAGE_LABELS[ticket.currentStage].title}
            </p>
            <p className={cn("mt-1 line-clamp-2 text-[12px] leading-snug text-hr-ink-3", stage.error && "text-hr-alert")}>
              {stage.error ?? stage.summary ?? STAGE_LABELS[ticket.currentStage].hint}
            </p>
          </div>
        </div>
        )}
      </div>

      <div className="flex min-h-11 flex-wrap items-center gap-2 border-t border-hr-line px-4 py-2">
        <BranchChip ticket={ticket} />
        <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          {usageLabel(ticket).short}
          {fmtEur(costs[ticket.key]?.eur) ? ` · ${fmtEur(costs[ticket.key]?.eur)}` : ""} · {formatDistanceToNow(new Date(ticket.updatedAt), { addSuffix: true })}
        </span>
      </div>
    </div>
  );
}

export function CardSkeleton() {
  return (
    <div className="flex flex-col border border-hr-line-strong/70 bg-hr-panel" aria-hidden="true">
      <div className="flex h-10 items-center justify-between gap-3 border-b border-hr-line px-4">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-4 w-20" />
      </div>
      <div className="space-y-4 px-4 py-4">
        <SkeletonLines lines={2} />
        <Skeleton className="h-[3px] w-full" />
        <div className="flex gap-3">
          <Skeleton className="size-4" />
          <SkeletonLines lines={2} className="flex-1" />
        </div>
      </div>
      <div className="flex min-h-11 items-center gap-2 border-t border-hr-line px-4 py-2">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="ml-auto h-3 w-24" />
      </div>
    </div>
  );
}
