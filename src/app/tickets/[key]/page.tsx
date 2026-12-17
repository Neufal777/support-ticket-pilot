"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, ExternalLink, FolderGit2, Loader2, Pause, Play, RotateCcw, Square, Trash2 } from "lucide-react";
import { AgentLog } from "@/components/agent-log";
import { BranchChip } from "@/components/branch-chip";
import { StallBanner } from "@/components/automation-panels";
import { fmtEur, useTicketCosts } from "@/components/use-cost";
import { PassStrip, ShipButton, useGitState } from "@/components/pass-strip";
import { InteractionCard } from "@/components/interaction-card";
import { Page, RailCard } from "@/components/page-shell";
import { useLive } from "@/components/live-provider";
import { Sq, TicketPhaseBadge } from "@/components/status";
import { StageWorkflow } from "@/components/stage-workflow";
import { ContextPanel, PrPanel, ProductionPanel, SyncButton, WorkPanel } from "@/components/ticket-panels";
import { TicketStory } from "@/components/ticket-story";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { ticketFlags, ticketPhase, type StageId, type Ticket } from "@/lib/types";
import { usageLabel } from "@/lib/usage";

/** Reopen a finished or stopped ticket: run the whole flow again with the new Jira comments and what was done before. */
function ReopenButton({ ticket }: { ticket: Ticket }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!["pending", "done", "failed", "cancelled"].includes(ticket.status)) return null;
  const pass = (ticket.rounds?.length ?? 0) + 2;
  const submit = async () => {
    setBusy(true);
    try {
      await api.action(ticket.key, { action: "reopen", note: note.trim() });
      toast.success(`${ticket.key} reopened — pass ${pass} starts from Jira`);
      setOpen(false);
      setNote("");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-10 px-4" title="Run the whole flow again with the new Jira comments">
          <RotateCcw className="size-4" /> Reopen
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Reopen {ticket.key} and run it all again?</DialogTitle>
          <DialogDescription>
            Re-reads Jira and runs the whole flow again: context, triage, fix, PR, deploy and the production check. Claude starts a fresh session with the new
            comments marked, plus a summary of what was found, changed and posted before.
            {ticket.pr?.merged ? " The merged PR stays as it is; a new branch is cut from master if code changes." : ""} Nothing goes to Jira without your
            approval.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">What changed / what to look at (optional)</span>
          <Textarea
            rows={4}
            value={note}
            autoFocus
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy) void submit();
            }}
            placeholder="e.g. Jimena now asks why the ETH balance does not match the statement"
          />
        </label>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button onClick={submit} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />} Reopen · pass {pass}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const TAB_FOR_STAGE: Partial<Record<StageId, string>> = {
  intake: "context",
  context: "context",
  triage: "work",
  fix: "work",
  test: "work",
  pr: "pr",
  codex: "pr",
  merge: "pr",
  refresh: "production",
  verify: "production",
  deploy: "production",
};

export default function TicketPage() {
  const { key } = useParams<{ key: string }>();
  const router = useRouter();
  const { tickets, interactions, upsertTicket, upsertInteraction } = useLive();
  const ticket = tickets.find((t) => t.key === key);
  const [tab, setTab] = useState("story");
  const [missing, setMissing] = useState(false);
  const unread = ticket?.jira?.unread ?? 0;
  const git = useGitState(key, ticket);
  const costs = useTicketCosts();

  // Looking at the Context tab reads the new Jira comments (they stay highlighted until the next visit).
  useEffect(() => {
    if (tab !== "context" || !unread) return;
    const id = setTimeout(() => void api.action(key, { action: "jira-read" }).catch(() => {}), 4000);
    return () => clearTimeout(id);
  }, [tab, unread, key]);

  useEffect(() => {
    api
      .get(key)
      .then((r) => {
        upsertTicket(r.ticket);
        r.interactions.forEach(upsertInteraction);
      })
      .catch(() => setMissing(true));
  }, [key, upsertTicket, upsertInteraction]);

  if (!ticket) {
    return missing ? (
      <div className="py-20 text-center">
        <p className="text-[15px] text-hr-ink-3">Ticket {key} is not on the dashboard.</p>
        <Button asChild variant="link">
          <Link href="/">Back to tickets</Link>
        </Button>
      </div>
    ) : (
      <TicketSkeleton />
    );
  }

  const mine = interactions.filter((i) => i.ticketKey === key);
  const pending = mine.filter((i) => i.status === "pending");
  const history = mine
    .filter((i) => i.status !== "pending")
    .slice(-30)
    .reverse();
  const stopped = ticket.status === "cancelled" || ticket.status === "failed";

  const act = async (body: Parameters<typeof api.action>[1], ok: string) => {
    try {
      await api.action(key, body);
      toast.success(ok);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const usage = usageLabel(ticket).long;
  const eur = fmtEur(costs[ticket.key]?.eur);

  return (
    <Page
      eyebrow={
        <span className="flex flex-wrap items-center gap-2">
          <Link href="/" className="group inline-flex items-center gap-1.5 text-hr-ink-3 no-underline hover:text-hr-ink-strong">
            <ArrowLeft className="size-3" />
            <span className="hr-underline">Tickets</span>
          </Link>
          <span className="text-hr-ink-4">/</span>
          <span className="text-hr-ink-strong">{ticket.key}</span>
          {ticket.group && ticket.group.keys.length > 0 && (
            <span title={`Joint ticket: one run for ${[ticket.key, ...ticket.group.keys].join(", ")} — see the Context tab`} className="text-hr-ink-3">
              + {ticket.group.keys.join(" + ")}
            </span>
          )}
        </span>
      }
      title={<span className="block max-w-[34ch]">{ticket.jira?.summary ?? "Reading the Jira ticket…"}</span>}
      meta={
        <>
          <TicketPhaseBadge ticket={ticket} />
          <FlagToggles ticket={ticket} />
          {ticket.jira && (
            <a
              href={ticket.jira.url}
              target="_blank"
              rel="noreferrer"
              className="group inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 no-underline hover:text-hr-ink-strong"
            >
              <span className="hr-underline">Open in Jira</span> <ExternalLink className="size-3" />
            </a>
          )}
        </>
      }
      actions={
        <>
          <SyncButton ticket={ticket} className="ml-0 h-10 px-4" />
          {ticketPhase(ticket) === "follow-up" && (
            <Button
              variant="ghost"
              className="h-10 px-4"
              title="Claude's chat work on it is finished for now: move it back to On hold"
              onClick={() => act({ action: "hold" }, "Back on hold")}
            >
              <Pause className="size-4" /> Put on hold
            </Button>
          )}
          <ShipButton ticket={ticket} git={git} />
          <ReopenButton ticket={ticket} />
          {stopped ? (
            <Button onClick={() => act({ action: "resume" }, "Pipeline resumed")}>
              <Play className="size-4" /> {ticket.status === "failed" ? "Retry" : "Resume"}
            </Button>
          ) : (
            ticket.status !== "done" &&
            ticket.status !== "pending" && (
              <Button variant="outline" onClick={() => act({ action: "cancel" }, "Pipeline stopped")}>
                <Square className="size-4" /> Stop
              </Button>
            )
          )}
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Remove">
                <Trash2 className="size-4" />
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Remove {ticket.key} from the dashboard?</DialogTitle>
                <DialogDescription>Stops Claude and deletes the dashboard history. The git worktree, branch and PR are left untouched.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">Cancel</Button>
                </DialogClose>
                <Button
                  variant="destructive"
                  onClick={async () => {
                    await api.remove(key);
                    router.push("/");
                  }}
                >
                  Remove
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      }
      aside={
        <RailCard label="Ticket" title="Facts" meta={<span className="font-mono text-[10px] uppercase tracking-[0.04em]">{ticket.key}</span>}>
          <dl className="divide-y divide-hr-line">
            <div className="px-3 py-3">
              <dt className="text-[11px] text-hr-ink-3">Branch</dt>
              <dd className="mt-1.5">
                {ticket.workspace?.branch || ticket.pr?.branch ? <BranchChip ticket={ticket} /> : <span className="text-[13px] text-hr-ink-3">No branch yet</span>}
              </dd>
            </div>
            {ticket.workspace && (
              <div className="px-3 py-3">
                <dt className="text-[11px] text-hr-ink-3">Worktree</dt>
                <dd className="mt-1.5 flex items-start gap-1.5 font-mono text-[11px] leading-[1.5] text-hr-ink-2 [overflow-wrap:anywhere]">
                  <FolderGit2 className="mt-[3px] size-3 shrink-0 text-hr-ink-3" /> {ticket.workspace.path}
                </dd>
              </div>
            )}
            <div className="px-3 py-3" title={usage}>
              <dt className="text-[11px] text-hr-ink-3">Usage</dt>
              <dd className="mt-1.5 font-mono text-[11px] uppercase leading-[1.5] tracking-[0.04em] text-hr-ink-2">
                {usage}
                {eur ? ` · ${eur} estimated` : ""}
              </dd>
            </div>
          </dl>
        </RailCard>
      }
    >
      <div className="mb-8 empty:hidden [&>*:first-child]:mt-0">
        <PassStrip ticket={ticket} />
        <StallBanner ticket={ticket} />
      </div>

      <StageWorkflow ticket={ticket} onSelect={(s) => setTab(TAB_FOR_STAGE[s] ?? "activity")} />

      <div className="mt-10 space-y-6">
        {pending.length > 0 && (
          <section className="space-y-3">
            <h2 className="hr-eyebrow flex items-center gap-2 text-[12px] text-hr-ink-strong">
              <Sq className="motion-safe:animate-pulse" /> Claude is waiting for you
            </h2>
            {pending.map((i) => (
              <InteractionCard key={i.id} interaction={i} />
            ))}
          </section>
        )}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="story">Story</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="context">
              Context
              {(ticket.jira?.unread ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1 text-hr-ink-strong">
                  <Sq className="motion-safe:animate-pulse" /> {ticket.jira!.unread} new
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="work">Triage &amp; fix</TabsTrigger>
            <TabsTrigger value="pr">PR &amp; Codex</TabsTrigger>
            <TabsTrigger value="production">Production</TabsTrigger>
            <TabsTrigger value="approvals">Approvals ({history.length})</TabsTrigger>
          </TabsList>
          <TabsContent value="story" className="mt-6">
            <TicketStory ticket={ticket} />
          </TabsContent>
          <TabsContent value="activity" className="mt-6">
            <AgentLog ticket={ticket} />
          </TabsContent>
          <TabsContent value="context" className="mt-6">
            <ContextPanel ticket={ticket} />
          </TabsContent>
          <TabsContent value="work" className="mt-6">
            <WorkPanel ticket={ticket} />
          </TabsContent>
          <TabsContent value="pr" className="mt-6">
            <PrPanel ticket={ticket} />
          </TabsContent>
          <TabsContent value="production" className="mt-6">
            <ProductionPanel ticket={ticket} />
          </TabsContent>
          <TabsContent value="approvals" className="mt-6 space-y-3">
            {history.length === 0 ? (
              <p className="border-t border-hr-line pt-6 text-[15px] text-hr-ink-3">No answered approvals yet.</p>
            ) : (
              history.map((i) => <InteractionCard key={i.id} interaction={i} />)
            )}
          </TabsContent>
        </Tabs>
      </div>
    </Page>
  );
}

/** The ticket layout (header, pipeline workflow, tabs) while it loads. */
function TicketSkeleton() {
  return (
    <div aria-busy="true">
      <Page
        eyebrow={<Skeleton className="h-3 w-32" />}
        title={
          <span className="block">
            <Skeleton className="h-8 w-full max-w-[30ch]" />
            <Skeleton className="mt-2 h-8 w-2/3 max-w-[22ch]" />
          </span>
        }
        meta={
          <>
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-5 w-40" />
          </>
        }
        aside={
          <RailCard label="Ticket" title="Facts">
            <div className="space-y-4 p-3">
              <Skeleton className="h-6 w-56" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-40" />
            </div>
          </RailCard>
        }
      >
        <div className="border border-hr-line-strong/70 bg-hr-panel">
          <div className="flex h-10 items-center justify-between border-b border-hr-line px-4">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-3 w-10" />
          </div>
          <div className="hr-dots grid grid-cols-1 items-start gap-4 p-4 md:grid-cols-2 md:p-6">
            {Array.from({ length: 4 }, (_, g) => (
              <div key={g} className="min-w-0 border border-hr-line-strong/70 bg-hr-surface-2 p-1">
                <div className="flex h-9 items-center gap-2 px-2.5">
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-4 w-12" />
                </div>
                <div className="divide-y divide-hr-line border border-hr-line bg-hr-panel">
                  {Array.from({ length: 3 }, (_, i) => (
                    <div key={i} className="flex gap-3 p-3">
                      <Skeleton className="size-8" />
                      <div className="flex-1 space-y-2">
                        <Skeleton className="h-3 w-24" />
                        <Skeleton className="h-3 w-full" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-10">
          <div className="flex h-10 gap-6 border-b border-hr-line">
            {[64, 64, 88, 88, 80, 96].map((w, i) => (
              <Skeleton key={i} className="mt-3.5 h-3" style={{ width: w }} />
            ))}
          </div>
          <div className="mt-6 border border-hr-line-strong/70 bg-hr-panel p-4">
            <SkeletonLines lines={6} />
          </div>
        </div>
      </Page>
    </div>
  );
}

/**
 * Proactive / login error: click to flip, right-click (or the "auto" mark) to go back to what is detected.
 * Both on: once the fix is in production the ticket proposes a "being watched" comment and waits for a task that logs in.
 */
function FlagToggles({ ticket }: { ticket: Ticket }) {
  const f = ticketFlags(ticket);
  const set = async (k: "proactive" | "loginError", v: boolean | null) => {
    try {
      await api.action(ticket.key, { action: "flags", [k]: v });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const chip = (k: "proactive" | "loginError", label: string) => {
    const on = f[k];
    const manual = ticket.flags?.[k] !== undefined;
    return (
      <button
        key={k}
        type="button"
        onClick={() => set(k, !on)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (manual) void set(k, null);
        }}
        title={`${label}: ${on ? "yes" : "no"} (${manual ? "set by you — right-click to go back to auto" : `detected: ${f.detected[k] ? "yes" : "no"}`}). Proactive + login error: after the deploy, watch the next tasks and confirm on Jira when one logs in.`}
        className={`inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] ${
          on ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-4 line-through"
        }`}
      >
        {label}
        {!manual && <span className="text-hr-ink-4 no-underline">· auto</span>}
      </button>
    );
  };
  return (
    <span className="inline-flex items-center gap-1.5">
      {chip("proactive", "Proactive")}
      {chip("loginError", "Login error")}
    </span>
  );
}
