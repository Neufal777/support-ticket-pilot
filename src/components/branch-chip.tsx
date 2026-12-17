"use client";

import { CheckCircle2, ExternalLink, GitBranch, GitMerge, Hourglass, MessageSquareWarning } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Branch name + Codex verdict: the ✓ means "Codex is happy, you can merge". */
export function BranchChip({ ticket, className }: { ticket: Ticket; className?: string }) {
  const branch = ticket.workspace?.branch ?? ticket.pr?.branch;
  if (!branch) return null;
  const codex = ticket.codex;
  const merged = ticket.pr?.merged;
  const approved = codex && (codex.status === "approved" || codex.status === "timeout");
  const href = ticket.pr?.url ?? ticket.pr?.compareUrl;

  let icon = null;
  let tip = "Not pushed yet";
  if (merged) {
    icon = <GitMerge className="size-3.5 text-hr-ink-strong" />;
    tip = "Merged";
  } else if (approved) {
    icon = <CheckCircle2 className="size-3.5 text-hr-success" />;
    tip = `${codex.note ?? "Codex review passed"} — ready to merge`;
  } else if (codex?.status === "commented" || codex?.status === "fixing") {
    icon = <MessageSquareWarning className="size-3.5 text-hr-rust" />;
    tip = "Claude is addressing Codex comments";
  } else if (ticket.pr?.number) {
    icon = <Hourglass className="size-3.5 text-hr-rust" />;
    tip = codex?.status === "reviewing" ? "Codex is reviewing" : "Waiting for Codex";
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "hr-chip-draw inline-flex max-w-full items-center gap-1.5 border border-hr-line bg-hr-panel px-2 py-1 font-mono text-[11px] text-hr-ink-2 no-underline transition-colors hover:text-hr-ink-strong",
            approved && !merged && "border-hr-success/60 text-hr-ink-strong",
            className,
          )}
        >
          <GitBranch className="size-3 shrink-0 text-hr-ink-3" />
          <span className="truncate">{branch}</span>
          {ticket.pr?.number && <span className="text-hr-ink-3">#{ticket.pr.number}</span>}
          {icon}
          {href && <ExternalLink className="size-3 shrink-0 text-hr-ink-3" />}
        </a>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}
