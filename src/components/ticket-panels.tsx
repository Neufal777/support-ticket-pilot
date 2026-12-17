"use client";

import { useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { ExternalLink, FileDown, GitMerge, Loader2, MessageSquare, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ArrowBox, Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { commentStyleProblems } from "@/lib/comment-style";
import { fillPattern } from "@/lib/template";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import { MENTIONS_TOKEN, postedNoticeKind, type ConnectionContext, type TaskSummary, type Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CommentReviewCard, JointCard, LearningLine, RelatedCard, ReviewStrip } from "./automation-panels";
import { BranchChip } from "./branch-chip";
import { MentionPicker } from "./mention-picker";
import { Pulse, Sq } from "./status";
import { useProject } from "@/lib/use-project";

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-3 py-2 text-[14px] leading-[1.6] text-hr-ink-3">
      <Sq className="mt-[8px] bg-hr-stone" />
      {children}
    </p>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="hr-eyebrow text-[10px]">{label}</dt>
      <dd className="mt-1.5 truncate text-[14px] text-hr-ink-strong">{children || "—"}</dd>
    </div>
  );
}

function TaskStatus({ t }: { t: TaskSummary }) {
  const ok = t.status === "finished" && (!t.resultStatus || ["Finished", "Logged", "success"].includes(t.resultStatus));
  const running = ["started", "running", "pending"].includes(t.status);
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-hr-ink-strong">
      {running ? <Pulse className="w-3" /> : <Sq className={ok ? "bg-hr-success" : "bg-hr-alert"} />}
      {t.resultStatus ?? t.status}
    </span>
  );
}

export function TasksTable({ tasks, showToken }: { tasks: (TaskSummary & { token?: string })[]; showToken?: boolean }) {
  const project = useProject();
  if (!tasks.length) return <Empty>No tasks.</Empty>;
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Started</TableHead>
            {showToken && <TableHead>Connection</TableHead>}
            <TableHead>Type</TableHead>
            <TableHead>Result</TableHead>
            <TableHead>SCA</TableHead>
            <TableHead>Errors</TableHead>
            <TableHead className="text-right">Links</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tasks.map((t) => (
            <TableRow key={t.id}>
              <TableCell className="font-mono text-xs whitespace-nowrap">{t.startAt ? format(new Date(t.startAt), "dd MMM HH:mm") : "—"}</TableCell>
              {showToken && <TableCell className="font-mono text-xs">{t.token}</TableCell>}
              <TableCell className="text-xs">{t.type}</TableCell>
              <TableCell>
                <TaskStatus t={t} />
              </TableCell>
              <TableCell className="text-xs">{t.sca ?? "—"}</TableCell>
              <TableCell className="max-w-[340px] truncate text-xs text-hr-ink-3" title={t.errors.join("\n")}>
                {t.errors[0] ?? ""}
              </TableCell>
              <TableCell className="text-right whitespace-nowrap">
                {t.traceUrl && (
                  <a href={t.traceUrl} target="_blank" rel="noreferrer" className="mr-3 font-mono text-[10px] uppercase tracking-[0.04em] underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                    {project.platform?.traceLabel ?? "Trace"}
                  </a>
                )}
                {t.harUrl && (
                  <a href={t.harUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.04em] underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                    <FileDown className="size-3" /> {project.platform?.taskLogLabel ?? "Log"}
                  </a>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** What the earlier passes of a reopened ticket found, changed and posted. */
function RoundsCard({ ticket }: { ticket: Ticket }) {
  const rounds = ticket.rounds ?? [];
  if (!rounds.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[18px]">Pass {rounds.length + 1} · earlier passes</CardTitle>
        <CardDescription>
          Reopened {ticket.roundStartedAt ? formatDistanceToNow(new Date(ticket.roundStartedAt), { addSuffix: true }) : ""}. Claude got this summary and the comments
          after the last pass marked as new.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {ticket.reopenNote && (
          <p className="border-l-2 border-hr-rust pl-3 text-[13px] leading-[1.6] text-hr-ink-strong">
            <span className="mr-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Your note</span>
            {ticket.reopenNote}
          </p>
        )}
        {[...rounds].reverse().map((r) => (
          <div key={r.n} className="space-y-1.5 border-t border-hr-line pt-4 text-[13px] leading-[1.6]">
            <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
              Pass {r.n} · {format(new Date(r.startedAt), "dd MMM")} → {format(new Date(r.endedAt), "dd MMM HH:mm")} · {r.status} · Jira {r.jiraStatus ?? "?"}
            </p>
            {r.note && <p className="text-hr-ink-3">Note: {r.note}</p>}
            {r.triage && <p className="text-hr-ink-strong">{r.triage.summary}</p>}
            {r.pr && (
              <p className="text-hr-ink-3">
                PR{" "}
                {r.pr.url ? (
                  <a href={r.pr.url} target="_blank" rel="noreferrer" className="underline decoration-hr-line underline-offset-4 hover:text-hr-ink-strong">
                    #{r.pr.number ?? r.pr.branch}
                  </a>
                ) : (
                  r.pr.branch
                )}
                {r.pr.merged ? " · merged / closed" : " · open"}
              </p>
            )}
            {r.verify && <p className="text-hr-ink-3">Production: {r.verify}</p>}
            {r.notice && <p className="whitespace-pre-wrap text-hr-ink-3">Posted on Jira: {r.notice.text}</p>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** The connections' platform tasks: the live ticket leaves them out, so they load when the tab opens and again when the context changes. */
function useTaskLists(ticket: Ticket) {
  const [lists, setLists] = useState<Map<string, TaskSummary[]> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!ticket.context?.length) return;
    let alive = true;
    api
      .context(ticket.key)
      .then((r) => {
        if (!alive) return;
        setLists(new Map(r.context.map((c: ConnectionContext) => [c.token, c.tasks])));
        setFailed(false);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [ticket.key, ticket.contextAt, ticket.context?.length]);
  return { lists, failed };
}

export function ContextPanel({ ticket }: { ticket: Ticket }) {
  const project = useProject();
  const j = ticket.jira;
  const { lists, failed } = useTaskLists(ticket);
  return (
    <div className="space-y-4">
      <JointCard ticket={ticket} />
      <CommentReviewCard ticket={ticket} />
      <RoundsCard ticket={ticket} />
      <RelatedCard ticket={ticket} />
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle className="text-[18px]">Jira</CardTitle>
            {j && (
              <a href={j.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-hr-ink-3 hover:text-hr-ink-strong">
                open <ExternalLink className="size-3" />
              </a>
            )}
            {j?.source === "agent" && <Badge variant="secondary">read by Claude</Badge>}
            {j?.reopenedAt && (
              <Badge variant="outline">
                <Sq /> reopened {formatDistanceToNow(new Date(j.reopenedAt), { addSuffix: true })}
              </Badge>
            )}
            {j && <JiraCheckButton ticket={ticket} />}
          </div>
          {ticket.jiraCheckedAt && (
            <CardDescription>Synced with Jira {formatDistanceToNow(new Date(ticket.jiraCheckedAt), { addSuffix: true })}</CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {!j ? (
            <Empty>Not read yet.</Empty>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Status">{j.status}</Field>
                <Field label="Priority">{j.priority}</Field>
                <Field label="Incident type">{j.incidentType}</Field>
                <Field label="Bank">{j.bank}</Field>
                <Field label="Client">{j.client}</Field>
                <Field label="Reporter">{j.reporter}</Field>
                <Field label="Assignee">{j.assignee}</Field>
                <Field label="Connections">{j.connectionIds.join(", ")}</Field>
              </dl>
              <div>
                <p className="hr-eyebrow mb-2 text-[10px]">Description</p>
                <div className="max-h-80 overflow-y-auto border border-hr-line bg-hr-surface-2 p-4 text-[14px] leading-[1.6] whitespace-pre-wrap text-hr-ink-1">{j.description || "(empty)"}</div>
              </div>
              {j.attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {j.attachments.map((a) => (
                    <Badge key={a.url} variant="outline">
                      {a.filename}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <p className="hr-eyebrow flex items-center gap-1.5 text-[10px]">
                  <MessageSquare className="size-3.5" /> {j.comments.length} comment(s)
                </p>
                {j.comments.map((c, i) => (
                  <div key={c.id ?? i} className={cn("border-t border-hr-line pt-3", c.isNew && "-mx-3 bg-hr-highlight px-3 pb-3 shadow-[inset_2px_0_0_var(--hr-rust)]")}>
                    <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                      {c.isNew && <span className="mr-2 text-hr-ink-strong">New ·</span>}
                      <span className="text-hr-ink-strong">{c.author}</span> · {c.created ? format(new Date(c.created), "dd MMM yyyy HH:mm") : ""}
                    </p>
                    <p className="text-[14px] leading-[1.6] whitespace-pre-wrap text-hr-ink-1">{c.body}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {(ticket.context ?? []).map((c) => (
        <Card key={c.token}>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="font-mono text-[15px] tracking-normal">{c.token}</CardTitle>
              {c.bank && <Badge variant="secondary">{c.bank}</Badge>}
              {c.sca && (
                <Badge variant="outline" className={cn(c.sca === "No" ? "border-hr-success/50" : c.sca === "Always" ? "border-hr-alert/50" : "border-hr-rust/50")}>
                  SCA {c.sca}
                </Badge>
              )}
              {c.platformUrl && (
                <a href={c.platformUrl} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs text-hr-ink-3 hover:text-hr-ink-strong">
                  {project.platform?.label ?? "Platform"} <ExternalLink className="size-3" />
                </a>
              )}
            </div>
            <CardDescription>
              company {c.companyId ?? "?"} · alias {c.alias ?? "?"} {c.error && <span className="text-hr-alert">· {c.error}</span>}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {lists?.has(c.token) || c.tasks.length || !c.taskCount ? (
              <TasksTable tasks={lists?.get(c.token) ?? c.tasks} />
            ) : (
              <Empty>{failed ? `Could not load the ${c.taskCount} task(s) — reopen the tab to retry.` : `Loading ${c.taskCount} task(s)…`}</Empty>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function WorkPanel({ ticket }: { ticket: Ticket }) {
  const { triage, fix, test } = ticket;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-[18px]">Triage</CardTitle>
          {triage && <CardDescription>{triage.summary}</CardDescription>}
        </CardHeader>
        <CardContent>
          {!triage ? (
            <Empty>Claude has not finished the triage yet.</Empty>
          ) : (
            <div className="space-y-4">
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Field label="Driver">{triage.driver}</Field>
                <Field label="Datafeed">{triage.isDatafeed ? "yes" : "no"}</Field>
                <Field label="SCA">{triage.sca}</Field>
                <Field label="Stored session">{triage.hasStoredSession ? "yes" : "no"}</Field>
              </dl>
              {triage.driverFile && <p className="font-mono text-xs text-hr-ink-3">{triage.driverFile}</p>}
              <div className="grid gap-3 md:grid-cols-2">
                <div className="border border-hr-line p-4">
                  <p className="hr-eyebrow mb-2 text-[10px]">Root cause</p>
                  <p className="text-sm whitespace-pre-wrap">{triage.rootCause}</p>
                </div>
                <div className="border border-hr-line p-4">
                  <p className="hr-eyebrow mb-2 text-[10px]">Proposed fix</p>
                  <p className="text-sm whitespace-pre-wrap">{triage.proposedFix}</p>
                </div>
              </div>
              {triage.testPlan && <p className="text-sm text-hr-ink-3">Test plan: {triage.testPlan}</p>}
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-[18px]">Fix</CardTitle>
          {fix && <CardDescription>{fix.summary}</CardDescription>}
        </CardHeader>
        <CardContent>
          {!fix ? (
            <Empty>No fix yet.</Empty>
          ) : (
            <div className="space-y-3">
              <BranchChip ticket={ticket} />
              {fix.outOfScope && (
                <p className="flex items-start gap-2 border-l-2 border-hr-rust bg-hr-surface-2 px-3 py-2 text-[13px] leading-snug text-hr-ink-1">
                  <Sq className="mt-[6px]" /> Outside the driver, not done here (propose it separately): {fix.outOfScope}
                </p>
              )}
              {fix.reverted?.length ? (
                <p className="font-mono text-[11px] text-hr-alert">Reverted, outside the driver: {fix.reverted.join(", ")}</p>
              ) : null}
              <div>
                <p className="hr-eyebrow mb-2 text-[10px]">Commits</p>
                <ul className="space-y-0.5 font-mono text-xs">
                  {fix.commits.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="hr-eyebrow mb-2 text-[10px]">Files</p>
                <ul className="space-y-0.5 font-mono text-xs">
                  {fix.filesChanged.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle className="text-[18px]">Local test</CardTitle>
            {test && (
              <Badge variant="outline">
                <Sq className={test.passed ? "bg-hr-success" : "bg-hr-alert"} />
                {test.passed ? "passed" : "failed"} · {test.method}
              </Badge>
            )}
            {ticket.testIterations > 0 && <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">attempt {ticket.testIterations}</span>}
          </div>
        </CardHeader>
        <CardContent>
          {!test ? (
            <Empty>Not tested yet.</Empty>
          ) : (
            <div className="space-y-2 text-sm">
              <p className="whitespace-pre-wrap">{test.summary}</p>
              {test.evidence && <pre className="border border-hr-line bg-hr-surface-2 p-3 font-mono text-xs whitespace-pre-wrap">{test.evidence}</pre>}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function PrPanel({ ticket }: { ticket: Ticket }) {
  const [merging, setMerging] = useState(false);
  const pr = ticket.pr;
  const codex = ticket.codex;
  const ready = ticket.stages.merge.status === "waiting" && !pr?.merged;

  const merge = async () => {
    setMerging(true);
    try {
      const r = await api.action(ticket.key, { action: "merge" });
      toast.success(String(r.message ?? "Merged"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setMerging(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle className="text-[18px]">Pull request</CardTitle>
            <SyncButton ticket={ticket} />
          </div>
          {pr?.title && <CardDescription>{pr.title}</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-4">
          {!pr ? (
            <Empty>No branch yet.</Empty>
          ) : (
            <>
              {pr.number && (
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="State">{pr.merged ? "merged" : pr.queue ? "in merge queue" : pr.state}</Field>
                  <Field label="Review">{pr.reviewDecision?.toLowerCase().replace(/_/g, " ")}</Field>
                  <Field label="Approved by">{pr.approvedBy?.join(", ")}</Field>
                  <Field label={pr.merged ? "Merge commit" : "Head"}>
                    <span className="font-mono text-[13px]">{(pr.merged ? pr.mergeCommitSha : pr.headSha)?.slice(0, 8)}</span>
                  </Field>
                </dl>
              )}
              <ReviewStrip ticket={ticket} />
              <div className="flex flex-wrap items-center gap-3">
                <BranchChip ticket={ticket} className="text-sm" />
                {pr.merged && <Badge variant="outline"><Sq className="bg-hr-ink-strong" />merged {pr.mergedAt && formatDistanceToNow(new Date(pr.mergedAt), { addSuffix: true })}</Badge>}
              </div>
              {ready && (
                <div className="flex flex-wrap items-center gap-4 border border-hr-success/50 bg-hr-success/[0.06] p-5">
                  <Sq size={10} className="bg-hr-success" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[18px] leading-[1.3] tracking-[-0.01em] text-hr-ink-strong">Ready to merge</p>
                    <p className="text-sm text-hr-ink-3">
                      {codex?.note ?? "Codex review passed"}. {ticket.stages.merge.summary ?? "Merging needs the second approval required on master."}
                    </p>
                  </div>
                  <Button asChild variant="outline">
                    <a href={pr.url} target="_blank" rel="noreferrer">
                      Open on GitHub <ExternalLink className="size-4" />
                    </a>
                  </Button>
                  <Dialog>
                    <DialogTrigger asChild>
                      <Button>
                        <GitMerge className="size-4" /> Merge
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Merge PR #{pr.number}?</DialogTitle>
                        <DialogDescription>
                          {pr.branch} goes into master (through the merge queue when the branch has one). Once production runs the merge commit, the
                          dashboard refreshes the connection.
                        </DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <DialogClose asChild>
                          <Button variant="outline">Cancel</Button>
                        </DialogClose>
                        <DialogClose asChild>
                          <Button onClick={merge} disabled={merging}>
                            {merging ? <Loader2 className="size-4 animate-spin" /> : <GitMerge className="size-4" />} Merge
                          </Button>
                        </DialogClose>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle className="text-[18px]">Codex review</CardTitle>
            {codex && <Badge variant="outline">{codex.status}</Badge>}
            {codex?.checkedAt && <span className="text-xs text-hr-ink-3">checked {formatDistanceToNow(new Date(codex.checkedAt), { addSuffix: true })}</span>}
          </div>
          {codex?.note && <CardDescription>{codex.note}</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-3">
          {!codex ? (
            <Empty>Waiting for the PR.</Empty>
          ) : codex.threads.length === 0 ? (
            <Empty>No Codex comments.</Empty>
          ) : (
            codex.threads.map((th) => (
              <div key={th.id} className="border border-hr-line p-4">
                <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono">
                    {th.path}
                    {th.line ? `:${th.line}` : ""}
                  </span>
                  <Badge variant={th.resolved ? "secondary" : "outline"}>{th.resolved ? "resolved" : "open"}</Badge>
                  {th.action && <Badge variant="outline">{th.action}</Badge>}
                  {th.url && (
                    <a href={th.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-hr-ink-3 hover:text-hr-ink-strong">
                      GitHub <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
                <p className="text-sm whitespace-pre-wrap">{th.body}</p>
                {th.reply && <p className="mt-3 border-l-2 border-hr-rust bg-hr-surface-2 px-3 py-2 text-sm whitespace-pre-wrap">↪ {th.reply}</p>}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export function ProductionPanel({ ticket }: { ticket: Ticket }) {
  const project = useProject();
  const { refresh, verify } = ticket;
  const [busy, setBusy] = useState(false);
  const canForce = ["skipped", "failed", "done"].includes(ticket.stages.refresh.status) && ticket.status !== "running";
  return (
    <div className="space-y-4">
      <LearningLine ticket={ticket} />
      {verify?.ok && (
        <div className="flex items-center gap-4 border border-hr-success/50 bg-hr-success/[0.06] p-5">
          <Sq size={10} className="bg-hr-success" />
          <div>
            <p className="text-[18px] leading-[1.3] tracking-[-0.01em] text-hr-ink-strong">Verified in production</p>
            <p className="text-sm text-hr-ink-3">{verify.summary}</p>
          </div>
        </div>
      )}
      <ProductionReviewsCard ticket={ticket} />
      <CustomerNoticeCard ticket={ticket} />
      <DeployCard ticket={ticket} />
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle className="text-[18px]">{project.platform?.label ?? "Production"} refresh</CardTitle>
            {canForce && (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api.action(ticket.key, { action: "force-refresh" });
                    toast.success("Refresh scheduled");
                  } catch (e) {
                    toast.error((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <RefreshCw className="size-4" /> Refresh now
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {!refresh ? (
            <Empty>Runs after merge + deploy.</Empty>
          ) : refresh.skippedReason ? (
            <p className="text-sm text-hr-ink-3">Skipped: {refresh.skippedReason}</p>
          ) : (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label="Connections">{refresh.tokens.join(", ")}</Field>
              <Field label="limits.dates.start">{refresh.start}</Field>
              <Field label="Sent">{refresh.triggeredAt && format(new Date(refresh.triggeredAt), "dd MMM HH:mm:ss")}</Field>
            </dl>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-[18px]">Resulting tasks</CardTitle>
          {verify?.checkedAt && <CardDescription>checked {formatDistanceToNow(new Date(verify.checkedAt), { addSuffix: true })}</CardDescription>}
        </CardHeader>
        <CardContent>{verify ? <TasksTable tasks={verify.tasks} showToken /> : <Empty>No refresh tasks yet.</Empty>}</CardContent>
      </Card>
    </div>
  );
}

export function SyncButton({ ticket, className }: { ticket: Ticket; className?: string }) {
  const [busy, setBusy] = useState(false);
  if (ticket.status === "done") return null;
  const jiraCheck = ticket.status === "pending";
  return (
    <Button
      size="sm"
      variant="outline"
      className={cn("ml-auto", className)}
      disabled={busy}
      title={jiraCheck ? "Re-read the Jira status: the ticket is resolved once Jira is Done" : "Re-check GitHub and production now; a stopped ticket resumes from where it is"}
      onClick={async () => {
        setBusy(true);
        try {
          await api.action(ticket.key, { action: "sync" });
          toast.success(jiraCheck ? "Checking the Jira status" : "Syncing with GitHub and production");
        } catch (e) {
          toast.error((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} {jiraCheck ? "Check Jira" : "Sync"}
    </Button>
  );
}

function DeployCard({ ticket }: { ticket: Ticket }) {
  const d = ticket.deploy;
  const stage = ticket.stages.deploy;
  const ready = d?.targets.filter((x) => x.includesFix && x.ready).length ?? 0;
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-[18px]">Production rollout</CardTitle>
          {d && (
            <Badge variant="outline">
              <Sq className={d.deployedAt ? "bg-hr-success" : d.method === "timer" ? "bg-hr-stone" : ""} />
              {d.deployedAt ? "deployed" : d.method === "timer" ? "timer (not verified)" : "rolling out"}
            </Badge>
          )}
          {d?.checkedAt && <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">checked {formatDistanceToNow(new Date(d.checkedAt), { addSuffix: true })}</span>}
        </div>
        <CardDescription>{stage.error ?? stage.summary ?? "Runs once the PR is merged: waits until production runs the merge commit."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!d ? (
          <Empty>Not merged yet.</Empty>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Field label="Merge commit">
                <span className="font-mono text-[13px]">{d.mergeSha?.slice(0, 8)}</span>
              </Field>
              <Field label="Images">{d.images.join(", ")}</Field>
              <Field label="Deployments">{d.targets.length ? `${ready}/${d.targets.length} on the fix` : "—"}</Field>
              <Field label="Seen in production">{d.deployedAt && format(new Date(d.deployedAt), "dd MMM HH:mm")}</Field>
            </dl>
            {d.targets.length > 0 && (
              <div className="max-h-72 overflow-y-auto border border-hr-line">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Deployment</TableHead>
                      <TableHead>Commit</TableHead>
                      <TableHead>Rollout</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.targets.map((x) => (
                      <TableRow key={x.name}>
                        <TableCell className="font-mono text-xs">{x.name}</TableCell>
                        <TableCell className="font-mono text-xs">
                          <span className="inline-flex items-center gap-1.5">
                            <Sq className={x.includesFix ? "bg-hr-success" : "bg-hr-stone"} />
                            {x.sha?.slice(0, 8) ?? x.tag}
                          </span>
                        </TableCell>
                        <TableCell className="font-mono text-[11px] text-hr-ink-3">{x.ready ? "ready" : "rolling"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Does this ticket's connection need SCA, so production can only be refreshed by the customer? */
export function needsCustomerReauth(t: Ticket) {
  const levels = [t.triage?.sca, ...(t.context ?? []).map((c) => c.sca)];
  return Boolean(t.refresh?.skippedReason?.includes("SCA")) || levels.some((l) => l === "Always" || l === "Maybe");
}

/** The reauth request of the project profile, for a ticket whose fix is in production. */
function draftNotice(p: ReturnType<typeof useProject>) {
  return fillPattern(p.comments.texts.reauth, { mentions: MENTIONS_TOKEN, shipped: p.comments.texts.reauthShipped });
}

/** What the comment will read like in Jira: {mentions} → @names. */
const renderNotice = (text: string, names: string[]) => {
  const at = names.map((n) => `@${n}`).join(" ");
  if (text.includes(MENTIONS_TOKEN)) return text.split(MENTIONS_TOKEN).join(at).replace(/ +,/g, ",");
  return at ? `${at}\n\n${text}` : text;
};

/** Everyone on the Jira ticket: reporter, assignee and human commenters. */
function ticketPeople(t: Ticket): { name: string; roles: string[]; mentionable: boolean }[] {
  if (t.jira?.people?.length) return t.jira.people.map((p) => ({ name: p.name, roles: p.roles, mentionable: true }));
  const out = new Map<string, string[]>();
  const add = (name: string | undefined, role: string) => {
    if (!name || /automation|\bbot\b|jira|system/i.test(name)) return;
    out.set(name, [...new Set([...(out.get(name) ?? []), role])]);
  };
  add(t.jira?.reporter, "reporter");
  add(t.jira?.assignee, "assignee");
  for (const c of t.jira?.comments ?? []) add(c.author, "commenter");
  return [...out.entries()].map(([name, roles]) => ({ name, roles, mentionable: true }));
}

const NOTICE_COPY = {
  reauth: {
    title: "Customer re-authentication",
    body: "The connection needs SCA, so production can only be refreshed by the customer. Ask the people on the Jira ticket to have the customer re-authenticate",
  },
  verified: {
    title: "Tell the team it works",
    body: "The production check passed. Let the people on the Jira ticket know, so they confirm with the customer",
  },
  blocked: {
    title: "Ask for what is missing",
    body: "The fix depends on someone else. Ask the people on the Jira ticket for the data or action we need",
  },
  monitoring: {
    title: "Say the fix is live and being watched",
    body: "The login-error fix is in production. Tell the people on the Jira ticket that the next tasks are being watched; the confirmation comes when one logs in",
  },
  reply: {
    title: "Answer the new comment",
    body: "Claude read the latest comment on Jira and drafted the answer",
  },
} as const;

/** The proposal shown when the ticket was rendered; a newer proposal remounts the card (see key below). */
function CustomerNoticeCard({ ticket }: { ticket: Ticket }) {
  return <NoticeCardInner key={ticket.noticeDraft?.createdAt ?? "none"} ticket={ticket} />;
}

function NoticeCardInner({ ticket }: { ticket: Ticket }) {
  const project = useProject();
  const draft = ticket.noticeDraft;
  // A proposal newer than the last posted comment is what we show; otherwise the posted one.
  // A proposal newer than the last posted comment is shown — unless that same kind of comment already went out.
  const sameKindPosted = Boolean(draft && postedNoticeKind(ticket.customerNotice) === draft.kind);
  const notice =
    ticket.customerNotice && (!draft || sameKindPosted || (ticket.customerNotice.postedAt ?? "") >= draft.createdAt || ticket.customerNotice.status === "posting")
      ? ticket.customerNotice
      : undefined;
  const kind = draft?.kind ?? "reauth";
  const people = useMemo(() => ticketPeople(ticket), [ticket]);
  const [text, setText] = useState(() => notice?.text ?? draft?.text ?? draftNotice(project));
  const [picked, setPicked] = useState<string[]>(() => notice?.mentions ?? draft?.mentions ?? people.map((p) => p.name));
  // A proposal without a target means the ticket already is where it should be.
  const [move, setMove] = useState(!draft || Boolean(draft.transitionTo));
  const [status, setStatus] = useState(draft?.transitionTo ?? project.jira.statuses.waitingForCustomer);
  const [editing, setEditing] = useState(!notice || notice.status === "failed");
  const [viaApi, setViaApi] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .settings()
      .then((st) => setViaApi(Boolean(st.secretsSet["jira.apiToken"] && st.jira.email)))
      .catch(() => setViaApi(false));
  }, []);
  useEffect(() => {
    if (notice?.status === "posted") setEditing(false);
    if (notice?.status === "failed") setEditing(true);
  }, [notice?.status]);

  if (!needsCustomerReauth(ticket) && !notice && !draft) return null;


  const post = async () => {
    setBusy(true);
    try {
      await api.action(ticket.key, { action: "notify-customer", text, mentions: picked, transitionTo: move ? status : undefined, kind });
      toast.success(viaApi ? "Posting the comment on Jira" : "Claude is posting the comment on Jira");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="shadow-[inset_2px_0_0_var(--hr-rust)]">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Sq />
          <CardTitle className="text-[18px]">{NOTICE_COPY[kind].title}</CardTitle>
          {notice && (
            <Badge variant="outline">
              {notice.status === "posting" ? <Pulse className="w-3" /> : <Sq className={notice.status === "posted" ? "bg-hr-success" : "bg-hr-alert"} />}
              {notice.status === "posting" ? "posting" : notice.status === "posted" ? `posted${notice.transitioned ? ` · ${ticket.jira?.status ?? status}` : ""}` : "failed"}
            </Badge>
          )}
        </div>
        <CardDescription>
          {NOTICE_COPY[kind].body}
          {move ? `, and move the ticket to ${status}` : ""}. Claude drafted the comment; edit it freely.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {notice?.status === "posted" && !editing ? (
          <div className="space-y-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
              {notice.postedAt && format(new Date(notice.postedAt), "dd MMM HH:mm")} · {notice.via === "claude" ? "via Claude (Atlassian connector)" : "via the Jira API"}
              {notice.mentions.length > 0 && ` · @${notice.mentions.join(", @")}`}
            </p>
            <div className="border border-hr-line bg-hr-surface-2 p-4 text-[14px] leading-[1.6] whitespace-pre-wrap text-hr-ink-1">{renderNotice(notice.text, notice.mentions)}</div>
            <div className="flex flex-wrap items-center gap-3">
              {notice.commentUrl && (
                <Button asChild variant="outline" size="sm">
                  <a href={notice.commentUrl} target="_blank" rel="noreferrer">
                    Open the comment <ExternalLink className="size-3.5" />
                  </a>
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                Write another
              </Button>
            </div>
          </div>
        ) : (
          <>
            {notice?.status === "failed" && notice.error && (
              <p className="flex items-start gap-2 text-[13px] leading-snug text-hr-alert">
                <Sq className="mt-[6px] bg-hr-alert" /> {notice.error}
              </p>
            )}
            <div>
              <span className="hr-eyebrow mb-2 block text-[10px]">Mention</span>
              <MentionPicker value={picked} onChange={setPicked} people={people} disabled={busy} />
              {!ticket.jira?.people?.length && (
                <p className="mt-2 text-[12px] text-hr-ink-3">Reporter and assignee are not known yet: Claude looks them up on Jira and mentions them too.</p>
              )}
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="hr-eyebrow text-[10px]">Comment</span>
                <button type="button" onClick={() => setText(draft?.text ?? draftNotice(project))} className="group font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
                  <span className="hr-underline">Reset draft</span>
                </button>
              </div>
              <Textarea rows={4} value={text} onChange={(e) => setText(e.target.value)} className="text-[14px] leading-[1.6]" />
              {commentStyleProblems(text, project.comments).length > 0 && (
                <p className="mt-1.5 text-[12px] text-hr-alert" role="alert">
                  Cannot be posted: {commentStyleProblems(text, project.comments).join("; ")}.
                </p>
              )}
              <p className="mt-1.5 text-[12px] text-hr-ink-3">
                <span className="font-mono">{MENTIONS_TOKEN}</span> becomes the @mentions; without it they go on the first line.
              </p>
            </div>
            <label className="flex flex-wrap items-center gap-3 text-[14px] text-hr-ink-strong">
              <Checkbox checked={move} onCheckedChange={(v) => setMove(v === true)} />
              Move the ticket to
              <Input value={status} onChange={(e) => setStatus(e.target.value)} disabled={!move} className="h-8 w-52 text-[13px]" />
            </label>
            <div className="flex flex-wrap items-center gap-4">
              <Dialog>
                <DialogTrigger asChild>
                  <Button size="lg" className="h-11 gap-3 pl-5 pr-3" disabled={busy || notice?.status === "posting" || !text.trim()}>
                    {notice?.status === "posting" ? <Loader2 className="animate-spin" /> : null}
                    <span>{move ? "Comment & move ticket" : "Post comment"}</span>
                    <ArrowBox />
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Post on {ticket.key}?</DialogTitle>
                    <DialogDescription>
                      {picked.length ? `@${picked.join(", @")} will be notified. ` : "Nobody is mentioned. "}
                      {move ? `The ticket moves to ${status}.` : "The ticket status stays as it is."}
                    </DialogDescription>
                  </DialogHeader>
                  <div className="max-h-60 overflow-y-auto border border-hr-line bg-hr-surface-2 p-3 text-[13px] leading-[1.55] whitespace-pre-wrap text-hr-ink-1">{renderNotice(text, picked)}</div>
                  <DialogFooter>
                    <DialogClose asChild>
                      <Button variant="outline">Cancel</Button>
                    </DialogClose>
                    <DialogClose asChild>
                      <Button onClick={post}>Post on Jira</Button>
                    </DialogClose>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              {draft && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={async () => {
                    try {
                      await api.action(ticket.key, { action: "discard-notice" });
                      toast.message("Proposal discarded");
                    } catch (e) {
                      toast.error((e as Error).message);
                    }
                  }}
                >
                  Discard
                </Button>
              )}
              <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                {viaApi === null ? "" : viaApi ? "Posted with your Jira API token" : "No Jira token · Claude posts it with the Atlassian connector"}
              </span>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function JiraCheckButton({ ticket }: { ticket: Ticket }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      className="ml-auto"
      disabled={busy}
      title="Re-read status and comments from Jira now"
      onClick={async () => {
        setBusy(true);
        try {
          await api.action(ticket.key, { action: "sync-jira" });
          toast.success("Checking Jira");
        } catch (e) {
          toast.error((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} Check Jira now
    </Button>
  );
}

const VERDICT: Record<string, { label: string; cls: string }> = {
  resolved: { label: "resolved", cls: "bg-hr-success" },
  code_change: { label: "code change", cls: "bg-hr-rust" },
  retry_refresh: { label: "refresh again", cls: "bg-hr-concrete" },
  external: { label: "waiting on others", cls: "bg-hr-stone" },
};

/** What happened after a failed production check: each look at tasks + data + driver, and the current blocker. */
function ProductionReviewsCard({ ticket }: { ticket: Ticket }) {
  const reviews = ticket.prodReviews ?? [];
  const b = ticket.blocker;
  const [busy, setBusy] = useState(false);
  if (!reviews.length && !b) return null;
  return (
    <Card className={cn(b && "shadow-[inset_2px_0_0_var(--hr-rust)]")}>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-[18px]">Production follow-up</CardTitle>
          {b && (
            <Badge variant="outline">
              <Sq /> {b.kind === "reauth" ? "waiting for the customer's reauth" : "blocked"}
            </Badge>
          )}
          {b && (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.action(ticket.key, { action: "sync" });
                  toast.success("Re-checking production now");
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} Check now
            </Button>
          )}
          {b && ticket.triage && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              title="Stop waiting and answer on Jira with what the triage found"
              onClick={async () => {
                setBusy(true);
                try {
                  await api.action(ticket.key, { action: "triage-reply" });
                  toast.success("Drafting the answer from the triage");
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Answer from the triage
            </Button>
          )}
        </div>
        <CardDescription>
          When the production check fails, Claude looks again at the newest tasks, the data and the driver, and decides: fix again, refresh again, or wait
          for someone else and re-check periodically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {b && (
          <dl className="grid grid-cols-2 gap-3 border border-hr-line bg-hr-surface-2 p-4 sm:grid-cols-4">
            <div className="col-span-2 min-w-0 sm:col-span-4">
              <dt className="hr-eyebrow text-[10px]">Waiting for</dt>
              <dd className="mt-1.5 text-[14px] text-hr-ink-strong">{b.waitingFor}</dd>
              {b.howToDetect && <dd className="mt-1 text-[12px] leading-snug text-hr-ink-3">Signal: {b.howToDetect}</dd>}
            </div>
            <Field label="Since">{format(new Date(b.since), "dd MMM HH:mm")}</Field>
            <Field label="Next check">{formatDistanceToNow(new Date(b.nextCheckAt), { addSuffix: true })}</Field>
            <Field label="Checks done">{String(b.checks)}</Field>
            <Field label="Gives up">{format(new Date(b.until), "dd MMM")}</Field>
          </dl>
        )}
        <ol className="space-y-3">
          {[...reviews].reverse().map((r, i) => (
            <li key={r.at} className="border-t border-hr-line pt-3">
              <p className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                <span className="text-hr-ink-strong">#{reviews.length - i}</span>
                <Sq className={VERDICT[r.verdict]?.cls} />
                <span className="text-hr-ink-strong">{VERDICT[r.verdict]?.label ?? r.verdict}</span>· {r.trigger === "recheck" ? "scheduled re-check" : "after the refresh"} ·{" "}
                {format(new Date(r.at), "dd MMM HH:mm")}
              </p>
              <p className="mt-1.5 text-[14px] leading-[1.6] whitespace-pre-wrap text-hr-ink-1">{r.summary}</p>
              {r.proposedFix && <p className="mt-1 text-[13px] leading-snug text-hr-ink-3">Change: {r.proposedFix}</p>}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
