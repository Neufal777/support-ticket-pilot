"use client";

import { Badge } from "@/components/ui/badge";
import { passInfo, ticketPhase, type StageStatus, type Ticket, type TicketPhase, type TicketStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Solid square marker — the visual atom of the whole UI. */
export function Sq({ className, size = 6 }: { className?: string; size?: number }) {
  return <span aria-hidden="true" className={cn("inline-block shrink-0 bg-hr-rust", className)} style={{ width: size, height: size }} />;
}

/** Three squares pulsing in sequence: "work in progress". */
export function Pulse({ className, dotClassName }: { className?: string; dotClassName?: string }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex h-3 w-4 shrink-0 items-center justify-between", className)}>
      {[0, 0.2, 0.4].map((d) => (
        <span key={d} className={cn("block size-[3px] bg-hr-ink-strong motion-safe:animate-pulse", dotClassName)} style={{ animationDelay: `${d}s` }} />
      ))}
    </span>
  );
}

function Check({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className={cn("size-3.5", className)} fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3 6.2 2 2 4-4.4" />
    </svg>
  );
}

export function StageIcon({ status, className }: { status: StageStatus; className?: string }) {
  let mark: React.ReactNode;
  switch (status) {
    case "done":
      mark = <Check className="text-hr-success" />;
      break;
    case "running":
      mark = <Pulse />;
      break;
    case "waiting":
      mark = <Sq size={7} />;
      break;
    case "failed":
      mark = <Sq size={7} className="bg-hr-alert" />;
      break;
    case "skipped":
      mark = <span aria-hidden="true" className="size-[7px] border border-hr-stone" />;
      break;
    default:
      mark = <Sq className="bg-hr-stone/70" />;
  }
  return <span className={cn("inline-grid size-4 shrink-0 place-items-center", className)}>{mark}</span>;
}

export const STAGE_BAR: Record<StageStatus, string> = {
  done: "bg-hr-ink-strong",
  running: "bg-hr-ink-3 motion-safe:animate-pulse",
  waiting: "bg-hr-rust",
  failed: "bg-hr-alert",
  skipped: "bg-hr-stone/40",
  pending: "bg-hr-line/70",
};

const TICKET_STYLE: Record<TicketStatus, { label: string; mark: React.ReactNode }> = {
  running: { label: "Running", mark: <Pulse className="w-3" /> },
  waiting: { label: "Waiting", mark: <Sq /> },
  pending: { label: "Pending", mark: <Sq className="bg-hr-concrete" /> },
  done: { label: "Resolved", mark: <Sq className="bg-hr-success" /> },
  failed: { label: "Needs attention", mark: <Sq className="bg-hr-alert" /> },
  cancelled: { label: "Stopped", mark: <Sq className="bg-hr-stone" /> },
};

export function TicketStatusBadge({ status, className }: { status: TicketStatus; className?: string }) {
  const s = TICKET_STYLE[status];
  return (
    <Badge variant="outline" className={className}>
      {s.mark}
      {s.label}
    </Badge>
  );
}

const PHASE_STYLE: Record<Exclude<TicketPhase, TicketStatus>, { label: string; mark: React.ReactNode; title: string }> = {
  working: { label: "Working", mark: <Pulse className="w-3" />, title: "Claude is working on it right now, outside the pipeline" },
  reopened: { label: "Reopened", mark: <Pulse className="w-3" />, title: "Reopened: the whole flow is running again" },
  "follow-up": { label: "Reopened · chat", mark: <Sq className="bg-hr-rust" />, title: "The pipeline had finished; Claude did more work on it in chat and Jira is not Done yet" },
};

/** The badge for what the ticket is doing now, including work outside the pipeline, and its pass after a reopen. */
export function TicketPhaseBadge({ ticket, className }: { ticket: Ticket; className?: string }) {
  const phase = ticketPhase(ticket);
  const s = phase in PHASE_STYLE ? PHASE_STYLE[phase as keyof typeof PHASE_STYLE] : { ...TICKET_STYLE[phase as TicketStatus], title: undefined };
  const { n, kind } = passInfo(ticket);
  return (
    <Badge variant="outline" className={className} title={[s.title, n > 1 ? `Pass ${n}${kind ? ` (${kind})` : ""}` : ""].filter(Boolean).join(" · ") || undefined}>
      {s.mark}
      {s.label}
      {n > 1 && <span className="text-hr-ink-3">· pass {n}</span>}
    </Badge>
  );
}
