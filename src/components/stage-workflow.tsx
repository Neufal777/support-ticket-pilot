"use client";

import { useState } from "react";
import { formatDistanceStrict } from "date-fns";
import { toast } from "sonner";
import {
  Bot,
  ChevronDown,
  FlaskConical,
  FolderGit2,
  GitMerge,
  GitPullRequest,
  MoreHorizontal,
  Radar,
  RefreshCw,
  Rocket,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  SkipForward,
  Ticket as TicketIcon,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api";
import { passInfo, STAGES, STAGE_LABELS, type StageId, type StageStatus, type Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";
import { StageIcon } from "./status";

export const isFinished = (status: StageStatus) => status === "done" || status === "skipped";

const STAGE_ICON: Record<StageId, LucideIcon> = {
  intake: TicketIcon,
  workspace: FolderGit2,
  context: Radar,
  triage: ScanSearch,
  fix: Wrench,
  test: FlaskConical,
  pr: GitPullRequest,
  codex: Bot,
  merge: GitMerge,
  deploy: Rocket,
  refresh: RefreshCw,
  verify: ShieldCheck,
};

const BASE_GROUPS: { id: string; title: string; stages: StageId[] }[] = [
  { id: "intake", title: "Intake", stages: ["intake", "workspace", "context"] },
  { id: "claude", title: "Claude", stages: ["triage", "fix", "test"] },
  { id: "review", title: "Review", stages: ["pr", "codex", "merge"] },
  {
    id: "production",
    title: "Production",
    stages: ["deploy", "refresh", "verify"],
  },
];
// A stage added to STAGES later still shows up, in its own column, until it is placed in a group.
const leftover = STAGES.filter((s) => !BASE_GROUPS.some((g) => g.stages.includes(s)));
const GROUPS = leftover.length ? [...BASE_GROUPS, { id: "other", title: "Other", stages: leftover }] : BASE_GROUPS;

const STATUS_WORD: Record<StageStatus, string> = {
  done: "Done",
  running: "Running",
  waiting: "Waiting for you",
  failed: "Failed",
  skipped: "Skipped",
  pending: "Not started",
};

type Tone = "alert" | "rust" | "ink" | "success" | "muted";
const TONE: Record<Tone, string> = {
  alert: "border-hr-alert/60 text-hr-alert",
  rust: "border-hr-rust/70 text-hr-rust-deep dark:text-hr-rust",
  ink: "border-hr-ink-3/60 text-hr-ink-strong",
  success: "border-hr-success/60 text-hr-success",
  muted: "border-hr-line text-hr-ink-3",
};

function groupBadge(statuses: StageStatus[], live: boolean): { label: string; tone: Tone } {
  if (statuses.includes("failed")) return { label: "Failed", tone: "alert" };
  if (statuses.includes("waiting")) return { label: "Waiting", tone: "rust" };
  if (live && statuses.includes("running")) return { label: "Running", tone: "ink" };
  if (statuses.every((st) => st === "skipped")) return { label: "Skipped", tone: "muted" };
  if (statuses.every(isFinished)) return { label: "Done", tone: "success" };
  if (statuses.some(isFinished)) return { label: "In progress", tone: "ink" };
  return { label: "Next", tone: "muted" };
}

/** Arrow between two columns: solid once the column on its left is finished, dashed while it is still ahead. */
function Connector({ passed }: { passed: boolean }) {
  const line = passed ? "border-hr-ink-3" : "border-dashed border-hr-line-strong";
  const head = passed ? "text-hr-ink-3" : "text-hr-line-strong";
  return (
    <div aria-hidden="true" className="relative shrink-0 md:hidden @5xl:block @5xl:w-12">
      {/* vertical, when the columns stack */}
      <div className="flex h-8 flex-col items-center @5xl:hidden">
        <span className={cn("flex-1 border-l", line)} />
        <svg viewBox="0 0 8 6" className={cn("size-2", head)} fill="currentColor">
          <path d="M0 0h8L4 6z" />
        </svg>
      </div>
      {/* horizontal, lined up with the card headers */}
      <div className="absolute inset-x-0 top-[22px] hidden items-center @5xl:flex">
        <span className={cn("flex-1 border-t", line)} />
        <svg viewBox="0 0 6 8" className={cn("h-2 w-1.5", head)} fill="currentColor">
          <path d="M0 0v8l6-4z" />
        </svg>
      </div>
    </div>
  );
}

export function StageWorkflow({ ticket, onSelect }: { ticket: Ticket; onSelect?: (s: StageId) => void }) {
  const [expandAll, setExpandAll] = useState(false);
  const [expanded, setExpanded] = useState<Partial<Record<StageId, boolean>>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<StageId | null>(null);

  const live = ticket.status !== "done" && ticket.status !== "pending";
  const total = STAGES.length;
  const finished = STAGES.filter((s) => isFinished(ticket.stages[s].status)).length;
  const current = live ? ticket.currentStage : null;
  const pass = passInfo(ticket).n;

  const act = async (body: Parameters<typeof api.action>[1], label: string) => {
    try {
      await api.action(ticket.key, body);
      toast.success(label);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  let n = 0;
  return (
    <section aria-label="Pipeline" className="border border-hr-line-strong/70 bg-hr-panel">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-hr-line px-4 py-2 text-[11px]">
        <span className="text-hr-ink-3">
          Pipeline<span className="px-1">/</span>
          <span className="text-hr-ink-strong">{ticket.key}</span>
          {pass > 1 && <span className="pl-2 text-hr-rust">· pass {pass}</span>}
          {current && (
            <span className="pl-2">
              · now <span className="text-hr-ink-strong">{STAGE_LABELS[current].title}</span>
              <span className="pl-1">({STATUS_WORD[ticket.stages[current].status].toLowerCase()})</span>
            </span>
          )}
        </span>
        <span className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          <button
            type="button"
            onClick={() => {
              setExpandAll((v) => !v);
              setExpanded({});
            }}
            className="group uppercase text-hr-ink-3 transition-colors hover:text-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust"
          >
            <span className="hr-underline">{expandAll ? "Shorten details" : "Full details"}</span>
          </button>
          <span className="tabular-nums">
            {finished}/{total}
          </span>
        </span>
      </div>

      <div className="hr-dots @container overflow-x-auto p-4 md:p-6">
        <div className="grid grid-cols-1 items-start md:grid-cols-2 md:gap-4 @5xl:flex @5xl:gap-0">
          {GROUPS.map((g, gi) => {
            const statuses = g.stages.map((s) => ticket.stages[s].status);
            const badge = groupBadge(statuses, live);
            const doneHere = statuses.filter(isFinished).length;
            const hasCurrent = current !== null && g.stages.includes(current);
            const open = !collapsed[g.id];
            const first = n;
            n += g.stages.length;
            return (
              <div key={g.id} className="contents">
                {gi > 0 && <Connector passed={GROUPS[gi - 1].stages.every((s) => isFinished(ticket.stages[s].status))} />}
                <section
                  aria-label={g.title}
                  className={cn(
                    "min-w-0 border bg-hr-surface-2 p-1 @5xl:flex-1",
                    hasCurrent ? "border-hr-ink-3/70" : "border-hr-line-strong/70",
                  )}
                >
                  <header className="flex h-9 items-center gap-2 pl-1 pr-2.5">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={open ? `Collapse ${g.title}` : `Expand ${g.title}`}
                      onClick={() => setCollapsed((c) => ({ ...c, [g.id]: open }))}
                      className="grid size-7 place-items-center text-hr-ink-3 transition-colors hover:text-hr-ink-strong focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hr-rust"
                    >
                      <ChevronDown
                        className={cn("size-4 transition-transform duration-300 ease-hr-soft motion-reduce:transition-none", !open && "-rotate-90")}
                      />
                    </button>
                    <h3 className="text-[15px] leading-none tracking-[-0.01em] text-hr-ink-strong">{g.title}</h3>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] uppercase leading-none tracking-[0.04em]",
                        TONE[badge.tone],
                      )}
                    >
                      {badge.label}
                    </span>
                    <span className="ml-auto font-mono text-[10px] tabular-nums text-hr-ink-3">
                      {doneHere}/{g.stages.length}
                    </span>
                  </header>

                  <div
                    className={cn(
                      "grid transition-[grid-template-rows,opacity] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                      open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                    )}
                  >
                    <div className="overflow-hidden" inert={!open}>
                      <ol className="divide-y divide-hr-line border border-hr-line bg-hr-panel">
                        {g.stages.map((id, si) => {
                          const s = ticket.stages[id];
                          const Icon = STAGE_ICON[id];
                          const isCurrent = current === id;
                          const full = expandAll || !!expanded[id];
                          const duration =
                            s.startedAt && s.status !== "skipped" ? formatDistanceStrict(new Date(s.endedAt ?? Date.now()), new Date(s.startedAt)) : null;
                          const detail = s.error ?? s.summary ?? STAGE_LABELS[id].hint;
                          return (
                            <li key={id} className="group relative">
                              <div
                                role="button"
                                tabIndex={0}
                                aria-current={isCurrent ? "step" : undefined}
                                title={full ? undefined : detail}
                                onClick={() => {
                                  setSelected(id);
                                  onSelect?.(id);
                                  if (!expandAll)
                                    setExpanded((e) => ({
                                      ...e,
                                      [id]: !e[id],
                                    }));
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    setSelected(id);
                                    onSelect?.(id);
                                  }
                                }}
                                className={cn(
                                  "flex items-start gap-3 px-3 py-3 text-left outline-none transition-colors hover:bg-hr-highlight focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hr-rust",
                                  selected === id && "bg-hr-highlight",
                                  isCurrent && "bg-hr-highlight shadow-[inset_2px_0_0_var(--hr-rust)]",
                                )}
                              >
                                <span
                                  className={cn(
                                    "grid size-8 shrink-0 place-items-center border bg-hr-panel",
                                    isCurrent ? "border-hr-rust text-hr-ink-strong" : "border-hr-line text-hr-ink-2",
                                    s.status === "failed" && "border-hr-alert/60 text-hr-alert",
                                    (s.status === "pending" || s.status === "skipped") && "text-hr-ink-4",
                                  )}
                                >
                                  <Icon className="size-4" strokeWidth={1.6} />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-baseline gap-1.5">
                                    <span className="font-mono text-[11px] tabular-nums text-hr-ink-3">{first + si + 1}.</span>
                                    <span
                                      className={cn(
                                        "truncate text-[14px] leading-[1.2] tracking-[-0.002em] text-hr-ink-strong",
                                        (s.status === "pending" || s.status === "skipped") && "text-hr-ink-3",
                                        isCurrent && "font-medium",
                                      )}
                                    >
                                      {STAGE_LABELS[id].title}
                                    </span>
                                  </div>
                                  <p
                                    className={cn(
                                      "mt-1 text-[12px] leading-snug text-hr-ink-3 [overflow-wrap:anywhere]",
                                      !full && "line-clamp-2",
                                      s.status === "failed" && "text-hr-alert",
                                    )}
                                  >
                                    {detail}
                                  </p>
                                  <div className="mt-2 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                                    <StageIcon status={s.status} className="-ml-0.5" />
                                    <span
                                      className={cn(s.status === "waiting" && "text-hr-rust-deep dark:text-hr-rust", s.status === "failed" && "text-hr-alert")}
                                    >
                                      {STATUS_WORD[s.status]}
                                    </span>
                                    {duration && <span className="normal-case tracking-normal text-hr-ink-4">· {duration}</span>}
                                  </div>
                                </div>
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={`${STAGE_LABELS[id].title} actions`}
                                      className="-my-1 -mr-1 size-7 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                                    >
                                      <MoreHorizontal className="size-4" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                                    <DropdownMenuItem onClick={() => act({ action: "rerun", stage: id }, `Re-running from ${STAGE_LABELS[id].title}`)}>
                                      <RotateCcw className="size-4" /> {s.status === "failed" ? "Retry" : "Re-run"} from here
                                    </DropdownMenuItem>
                                    {!isFinished(s.status) && (
                                      <DropdownMenuItem onClick={() => act({ action: "skip", stage: id }, `${STAGE_LABELS[id].title} skipped`)}>
                                        <SkipForward className="size-4" /> Skip this stage
                                      </DropdownMenuItem>
                                    )}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  </div>
                </section>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
