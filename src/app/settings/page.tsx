"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { Page } from "@/components/page-shell";
import { Pulse, Sq } from "@/components/status";
import { ArrowBox, Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import type { Settings } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useProject } from "@/lib/use-project";

type Loaded = Settings & { secretsSet: Record<string, boolean> };
type TestState = { status: "idle" | "running" | "ok" | "error"; message?: string };

const SECTIONS = [
  { id: "claude", label: "Claude", sub: "Model and permissions for the agent", test: "claude" },
  { id: "jira", label: "Jira", sub: "Reads tickets, comments and attachments", test: "jira" },
  { id: "github", label: "GitHub", sub: "Pull requests, Codex review and merge", test: "github" },
  { id: "slack", label: "Slack", sub: "Sends the PR link to the reviewer", test: "slack" },
  { id: "platform", label: "Platform", sub: "Connections, tasks and the production refresh (project profile)", test: "platform" },
  { id: "repo", label: "Repository", sub: "The code checkout, worktrees and memory", test: "repo" },
  { id: "deploy", label: "Deploy", sub: "How the dashboard knows the fix is in production", test: "kube" },
  { id: "pipeline", label: "Pipeline", sub: "Waits, retries and the refresh window" },
  { id: "automation", label: "Automation", sub: "Watchdog, related tickets, comment review and memory notes" },
  { id: "teamStats", label: "Team stats", sub: "Which Jira tickets the Team stats tab reads" },
  { id: "followUp", label: "Follow-up", sub: "Tickets waiting for a customer reauth" },
] as const;

const num = (n: number) => String(n).padStart(2, "0");

/** One settings group in the center: title + test button on the left, the form on the right once there is room (2xl), stacked below that. */
const ROW =
  "mt-12 grid scroll-mt-24 grid-cols-[minmax(0,1fr)] gap-6 border-t border-hr-line pt-6 first:mt-0 first:border-t-0 first:pt-0 2xl:grid-cols-[minmax(0,260px)_minmax(0,1fr)] 2xl:gap-10";

function Field({ label, hint, children, wide }: { label: string; hint?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <label className={cn("block min-w-0", wide && "md:col-span-2")}>
      <span className="hr-eyebrow mb-2 block text-[10px]">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] leading-snug text-hr-ink-3">{hint}</span>}
    </label>
  );
}

function Secret({ value, set, onChange, placeholder }: { value: string; set: boolean; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <Input type="password" autoComplete="off" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="h-10 pr-24 font-mono" />
      <span className="pointer-events-none absolute right-3 top-1/2 inline-flex -translate-y-1/2 items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
        <Sq className={set ? "bg-hr-success" : "bg-hr-stone"} /> {set ? "Stored" : "Not set"}
      </span>
    </div>
  );
}

export default function SettingsPage() {
  const project = useProject();
  const [s, setS] = useState<Loaded | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const { autoAllowAll, setAutoAllowAll } = useLive();

  useEffect(() => {
    api.settings().then(setS).catch((e) => toast.error((e as Error).message));
  }, []);

  if (!s) return <SettingsSkeleton />;

  /** Immutable update of a nested key, e.g. patch("jira", "email", v). */
  const patch = <K extends keyof Settings>(group: K, key: string | null, value: unknown) => {
    setDirty(true);
    setS((cur) => {
      if (!cur) return cur;
      if (key === null) return { ...cur, [group]: value };
      return { ...cur, [group]: { ...(cur[group] as object), [key]: value } };
    });
  };

  const save = async (quiet = false) => {
    setSaving(true);
    try {
      const { secretsSet, ...body } = s;
      void secretsSet;
      // Auto-allow is toggled live (header / approval cards); never overwrite it from a stale form.
      const next = await api.saveSettings({ ...body, claude: { ...body.claude, autoAllowAll } });
      setS(next);
      setDirty(false);
      if (!quiet) toast.success("Settings saved");
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const test = async (service: string) => {
    setTests((t) => ({ ...t, [service]: { status: "running" } }));
    if (dirty && !(await save(true))) {
      setTests((t) => ({ ...t, [service]: { status: "error", message: "Could not save settings before testing" } }));
      return;
    }
    try {
      const r = await api.testService(service);
      setTests((t) => ({ ...t, [service]: { status: r.ok ? "ok" : "error", message: r.message } }));
    } catch (e) {
      setTests((t) => ({ ...t, [service]: { status: "error", message: (e as Error).message } }));
    }
  };

  const numInput = (group: "github" | "pipeline" | "teamStats" | "followUp", key: string, value: number, min = 0) => (
    <Input type="number" min={min} value={value} onChange={(e) => patch(group, key, Number(e.target.value))} className="h-10 font-mono tabular-nums" />
  );

  const toggle = (group: "github" | "pipeline" | "proactive", key: string, value: boolean, label: string, hint: string) => (
    <div className="flex items-start justify-between gap-4 md:col-span-2">
      <span className="min-w-0">
        <span className="hr-eyebrow block text-[10px]">{label}</span>
        <span className="mt-1.5 block text-[12px] leading-snug text-hr-ink-3">{hint}</span>
      </span>
      <Switch checked={value} onCheckedChange={(v) => patch(group, key, v)} aria-label={label} />
    </div>
  );

  const body: Record<string, React.ReactNode> = {
    claude: (
      <>
        <Field label="Anthropic API key" hint="Leave empty to use the Claude Code login already on this Mac." wide>
          <Secret value={s.claude.apiKey} set={s.secretsSet["claude.apiKey"]} placeholder="sk-ant-…" onChange={(v) => patch("claude", "apiKey", v)} />
        </Field>
        <Field label="Model">
          <Input value={s.claude.model} onChange={(e) => patch("claude", "model", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Effort">
          <Select value={s.claude.effort} onValueChange={(v) => patch("claude", "effort", v)}>
            <SelectTrigger className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["low", "medium", "high", "xhigh", "max"].map((e) => (
                <SelectItem key={e} value={e}>
                  {e}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="md:col-span-2">
          <span className="hr-eyebrow mb-2 block text-[10px]">Auto-allow everything</span>
          <button
            type="button"
            role="switch"
            aria-checked={autoAllowAll}
            onClick={() => setAutoAllowAll(!autoAllowAll)}
            className={cn(
              "flex w-full items-center gap-4 border p-4 text-left transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
              autoAllowAll ? "border-hr-ink-strong bg-hr-highlight shadow-[inset_2px_0_0_var(--hr-rust)]" : "border-hr-border-cta hover:border-hr-ink-strong",
            )}
          >
            <span aria-hidden="true" className="relative h-4 w-8 shrink-0 border border-hr-ink-strong">
              <span className={cn("absolute top-1/2 size-2.5 -translate-y-1/2 transition-[left] duration-300 ease-hr", autoAllowAll ? "left-[17px] bg-hr-rust" : "left-[2px] bg-hr-stone")} />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] text-hr-ink-strong">{autoAllowAll ? "On — Claude never asks for permission" : "Off — approval card before each edit or command"}</span>
              <span className="mt-1 block text-[12px] leading-snug text-hr-ink-3">
                Applies instantly, also to cards already waiting. Claude&apos;s questions and pipeline decisions (merge, refresh) still reach you.
              </span>
            </span>
          </button>
        </div>
        <Field label="Permission mode" hint="Only used while auto-allow is off.">
          <Select value={s.claude.permissionMode} onValueChange={(v) => patch("claude", "permissionMode", v)}>
            <SelectTrigger className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Ask for everything (default)</SelectItem>
              <SelectItem value="acceptEdits">Auto-accept file edits</SelectItem>
              <SelectItem value="auto">Auto (classifier decides)</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Always-allowed tools" hint="Comma separated. These never show an approval card." wide>
          <Textarea
            rows={2}
            value={s.claude.autoAllowTools.join(", ")}
            onChange={(e) =>
              patch(
                "claude",
                "autoAllowTools",
                e.target.value
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              )
            }
            className="font-mono text-[13px]"
          />
        </Field>
      </>
    ),
    jira: (
      <>
        <Field label="Base URL">
          <Input value={s.jira.baseUrl} onChange={(e) => patch("jira", "baseUrl", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Account email">
          <Input type="email" value={s.jira.email} placeholder={project.ui.emailPlaceholder} onChange={(e) => patch("jira", "email", e.target.value)} className="h-10" />
        </Field>
        <Field label="API token" hint="id.atlassian.com → Security → API tokens. With it, syncs are cheap REST calls." wide>
          <Secret value={s.jira.apiToken} set={s.secretsSet["jira.apiToken"]} placeholder="ATATT…" onChange={(v) => patch("jira", "apiToken", v)} />
        </Field>
        <Field label="Sync every (min) · with token" hint="Status, reopen and new comments of every open ticket.">
          <Input type="number" min={1} value={s.jira.syncMinutes} onChange={(e) => patch("jira", "syncMinutes", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="Sync every (min) · without token" hint="Claude reads Jira with the Atlassian connector, only for pending / recently resolved tickets. 0 = only on demand.">
          <Input type="number" min={0} value={s.jira.claudeSyncMinutes} onChange={(e) => patch("jira", "claudeSyncMinutes", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="Model for those checks" hint="A light model keeps them cheap on the subscription.">
          <Input value={s.jira.claudeSyncModel} onChange={(e) => patch("jira", "claudeSyncModel", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Look for NEW tickets every (min)" hint="Feeds the Triage page and the dashboard banner. Needs the API token.">
          <Input type="number" min={1} value={s.jira.newPollMinutes} onChange={(e) => patch("jira", "newPollMinutes", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="Triages at the same time" hint="Each one is a Claude session.">
          <Input type="number" min={1} max={5} value={s.jira.triageConcurrency} onChange={(e) => patch("jira", "triageConcurrency", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="JQL for tickets to triage" wide>
          <Input value={s.jira.newJql} onChange={(e) => patch("jira", "newJql", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Mention when nobody else" hint="Tagged on a comment that would otherwise mention nobody.">
          <Input value={s.jira.fallbackMention} onChange={(e) => patch("jira", "fallbackMention", e.target.value)} className="h-10" />
        </Field>
        <Field label="Bank contact" hint="Mentioned instead of the people below whenever a comment asks to talk to or consult the bank.">
          <Input value={s.jira.bankContact} onChange={(e) => patch("jira", "bankContact", e.target.value)} className="h-10" />
        </Field>
        <Field label="Replaces" hint="Comma separated display names.">
          <Input
            defaultValue={s.jira.bankContactReplaces.join(", ")}
            onBlur={(e) =>
              patch(
                "jira",
                "bankContactReplaces",
                e.target.value
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              )
            }
            className="h-10"
          />
        </Field>
        <WebhookBox secret={s.jira.webhookSecret} />
      </>
    ),
    github: (
      <>
        <Field label="Token" hint="Fine-grained token with contents, pull requests and checks on the repo." wide>
          <Secret value={s.github.token} set={s.secretsSet["github.token"]} placeholder="github_pat_…" onChange={(v) => patch("github", "token", v)} />
        </Field>
        <Field label="Owner">
          <Input value={s.github.owner} onChange={(e) => patch("github", "owner", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Repository">
          <Input value={s.github.repo} onChange={(e) => patch("github", "repo", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Base branch">
          <Input value={s.github.baseBranch} onChange={(e) => patch("github", "baseBranch", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Merge method">
          <Select value={s.github.mergeMethod} onValueChange={(v) => patch("github", "mergeMethod", v)}>
            <SelectTrigger className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="squash">Squash</SelectItem>
              <SelectItem value="merge">Merge commit</SelectItem>
              <SelectItem value="rebase">Rebase</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="Codex reviewer login">
          <Input value={s.github.codexLogin} onChange={(e) => patch("github", "codexLogin", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Codex timeout (min)" hint="With no review after this long, the branch gets its ✓.">
          {numInput("github", "codexTimeoutMin", s.github.codexTimeoutMin, 1)}
        </Field>
        <Field label="Second approver" hint="GitHub logins asked for a review as soon as the PR opens. Comma separated." wide>
          <Input
            value={(s.github.reviewers ?? []).join(", ")}
            onChange={(e) =>
              patch(
                "github",
                "reviewers",
                e.target.value
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              )
            }
            placeholder="github-login"
            className="h-10 font-mono"
          />
        </Field>
        {toggle("github", "autoMerge", s.github.autoMerge, "Merge automatically", "Once the PR is approved and Codex is done, merge it (or add it to the merge queue) without asking. Off: a card asks you.")}
      </>
    ),
    platform: (
      <>
        <Field
          label="Project profile"
          hint="Everything specific to your project (Jira fields, the platform, prompts, comment rules) lives in this JSON file, outside the repository. Set TICKET_PILOT_PROJECT to use another path."
          wide
        >
          <span className="block font-mono text-[13px] text-hr-ink-strong">{project.file ?? "none loaded — generic defaults (data/project.json)"}</span>
        </Field>
        {project.platform ? (
          <Field label={`${project.platform.label} base URL`} hint="Empty uses the project profile's default." wide>
            <Input value={s.platform.baseUrl} onChange={(e) => patch("platform", "baseUrl", e.target.value)} className="h-10 font-mono" />
          </Field>
        ) : (
          <Field label="Platform" hint="The project profile defines no platform: the Context and Refresh stages are skipped." wide>
            <span className="block text-[13px] text-hr-ink-3">Not configured</span>
          </Field>
        )}
      </>
    ),
    repo: (
      <>
        <Field label="Repository checkout" wide>
          <Input value={s.repoPath} onChange={(e) => patch("repoPath", null, e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Worktrees directory" hint="One isolated git worktree per ticket." wide>
          <Input value={s.worktreesDir} onChange={(e) => patch("worktreesDir", null, e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Claude memory directory" hint="Shared with your Claude Code sessions in the repository. Empty = no knowledge base." wide>
          <Input value={s.memoryDir} onChange={(e) => patch("memoryDir", null, e.target.value)} className="h-10 font-mono" />
        </Field>
      </>
    ),
    deploy: (
      <>
        <Field label="kubectl context" hint="Production cluster. Empty uses the current context. Read-only: only `get deploy` is run." wide>
          <Input value={s.deploy.kubeContext} placeholder={project.ui.kubeContextPlaceholder} onChange={(e) => patch("deploy", "kubeContext", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Namespace">
          <Input value={s.deploy.namespace} onChange={(e) => patch("deploy", "namespace", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Rollout timeout (min)" hint="After this, you choose: keep waiting or continue.">
          <Input type="number" min={5} value={s.deploy.timeoutMin} onChange={(e) => patch("deploy", "timeoutMin", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="Folder → image" hint="Production image of each top-level folder of the repo when the names differ. Others use the folder name." wide>
          <Input
            defaultValue={Object.entries(s.deploy.imageMap)
              .map(([k, v]) => `${k}=${v}`)
              .join(", ")}
            onBlur={(e) =>
              patch(
                "deploy",
                "imageMap",
                Object.fromEntries(
                  e.target.value
                    .split(",")
                    .map((x) => x.split("=").map((y) => y.trim()))
                    .filter((kv) => kv.length === 2 && kv[0] && kv[1]),
                ),
              )
            }
            className="h-10 font-mono"
          />
        </Field>
      </>
    ),
    slack: (
      <>
        <Field label="Token" hint="Bot (xoxb-) or user (xoxp-) token with chat:write, im:write and users:read (users:read.email to look up by email)." wide>
          <Secret value={s.slack?.token ?? ""} set={s.secretsSet["slack.token"]} placeholder="xoxb-…" onChange={(v) => patch("slack", "token", v)} />
        </Field>
        <Field label="Reviewer" hint="Who gets the PR link by direct message: Slack member id (U…), email or name." wide>
          <Input value={s.slack?.reviewer ?? ""} onChange={(e) => patch("slack", "reviewer", e.target.value)} placeholder="Name or email" className="h-10" />
        </Field>
      </>
    ),
    automation: (
      <>
        <Field label="Stall after (min)" hint="Claude silent this long marks the ticket stuck; a card asks you only if it is still stuck at twice that.">
          {numInput("pipeline", "stallMinutes", s.pipeline.stallMinutes, 1)}
        </Field>
        <Field label="Slow stage factor" hint="A stage running this many times its usual (median) duration is marked stuck; a card comes at twice that.">
          {numInput("pipeline", "stallFactor", s.pipeline.stallFactor, 1)}
        </Field>
        {toggle("pipeline", "relatedCheck", s.pipeline.relatedCheck, "Look for related work before the triage", "Tickets of the same bank / connector and PRs on the same driver. A fix already in production means only a refresh and a check.")}
        {toggle("pipeline", "relatedAutoStart", s.pipeline.relatedAutoStart, "Pick up related tickets", "Open related support tickets are assigned to you, moved to In Progress and started. Never from a ticket that was itself picked up.")}
        <Field label="Related tickets picked up per ticket">{numInput("pipeline", "relatedMax", s.pipeline.relatedMax, 0)}</Field>
        <div className="max-md:hidden" />
        {toggle("pipeline", "commentReview", s.pipeline.commentReview, "Claude reviews new Jira comments", "On a finished ticket, Claude reads the new comment (or the reopen) and recommends answering, running the flow again or ignoring it.")}
        {toggle("pipeline", "autoIgnoreComments", s.pipeline.autoIgnoreComments, "Close comments Claude says to ignore", "No card when Claude's review recommends ignoring the new comments: they are marked read and logged. A reopened ticket always asks.")}
        {toggle("pipeline", "learnings", s.pipeline.learnings, "Memory notes on resolve", "When a ticket is Done, Claude proposes a note for the knowledge base the triage reads; it is written only when you approve it.")}
        {toggle("pipeline", "coverage", s.pipeline.coverage, "Driver coverage on every driver change", "Before each push, a separate Claude session creates or updates the driver's mapping/coverage.json (document-driver-coverage skill) in the same PR and publishes it to the coverage tracker.")}
        <Field label="Coverage model" hint="A lighter model keeps the coverage pass cheap.">
          <Input value={s.pipeline.coverageModel} onChange={(e) => patch("pipeline", "coverageModel", e.target.value)} className="h-10 font-mono" />
        </Field>
        {toggle("proactive", "enabled", s.proactive?.enabled ?? true, "Proactive hunt every weekday morning", "Claude clusters the fleet's failing tasks and proposes tickets on the Proactive page. Nothing is opened without you.")}
        <Field label="Hunt after (hour)" hint="Local time, weekdays.">
          <Input type="number" min={0} max={23} value={s.proactive?.hour ?? 8} onChange={(e) => patch("proactive", "hour", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="Seat price (€ / month)" hint="Your Claude subscription seat. Used to estimate what each ticket costs.">
          <Input type="number" min={0} value={s.billing?.seatEurPerMonth ?? 0} onChange={(e) => patch("billing", "seatEurPerMonth", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
        <Field label="Weekly limit used (%)" hint="claude.ai → Settings → Usage → All models. Update it now and then; the € per ticket follows it.">
          <Input
            type="number"
            min={0}
            max={100}
            value={s.billing?.weeklyUsedPct ?? 0}
            onChange={(e) => {
              patch("billing", "weeklyUsedPct", Number(e.target.value));
              patch("billing", "weeklyUsedAt", new Date().toISOString());
            }}
            className="h-10 font-mono tabular-nums"
          />
        </Field>
        <Field label="Weekly reset" hint="Day (1 = Monday) and hour the weekly limit resets.">
          <div className="flex gap-2">
            <Input type="number" min={0} max={6} value={s.billing?.resetWeekday ?? 1} onChange={(e) => patch("billing", "resetWeekday", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
            <Input type="number" min={0} max={23} value={s.billing?.resetHour ?? 10} onChange={(e) => patch("billing", "resetHour", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
          </div>
        </Field>
        <Field label="Budget per ticket (€)" hint="A card warns when a ticket's estimated Claude cost passes it. 0 = off.">
          <Input type="number" min={0} value={s.billing?.ticketBudgetEur ?? 0} onChange={(e) => patch("billing", "ticketBudgetEur", Number(e.target.value))} className="h-10 font-mono tabular-nums" />
        </Field>
      </>
    ),
    pipeline: (
      <>
        <Field label="Deploy wait (min)" hint="Only when the cluster cannot be read: fixed wait after the merge.">
          {numInput("pipeline", "deployWaitMin", s.pipeline.deployWaitMin)}
        </Field>
        <Field label="Refresh window (years)" hint="How far back the production refresh re-reads data.">
          {numInput("pipeline", "refreshYears", s.pipeline.refreshYears, 1)}
        </Field>
        <Field label="Max local test attempts">{numInput("pipeline", "maxTestIterations", s.pipeline.maxTestIterations, 1)}</Field>
        <Field label="Production check timeout (min)">{numInput("pipeline", "verifyTimeoutMin", s.pipeline.verifyTimeoutMin, 1)}</Field>
        <Field label="Production fix rounds" hint="Fix / refresh again after a failed production check, before asking you.">
          {numInput("pipeline", "maxProductionIterations", s.pipeline.maxProductionIterations, 0)}
        </Field>
        <Field label="Re-check every (h) while blocked" hint="Waiting on a bank / customer: newest tasks, data and driver are reviewed again.">
          {numInput("pipeline", "recheckHours", s.pipeline.recheckHours, 1)}
        </Field>
        <Field label="Reauth check every (min)" hint="After a refresh that needs the customer to authenticate again: looks for a task that logs in. No Claude.">
          {numInput("pipeline", "reauthCheckMinutes", s.pipeline.reauthCheckMinutes, 5)}
        </Field>
        <Field label="Stop re-checking after (days)" hint="Then the dashboard asks whether to keep waiting.">
          {numInput("pipeline", "recheckDays", s.pipeline.recheckDays, 1)}
        </Field>
        <Field label="Poll interval (s)" hint="Codex, merge and refresh status checks.">
          {numInput("pipeline", "pollSeconds", s.pipeline.pollSeconds, 10)}
        </Field>
      </>
    ),
    followUp: (
      <>
        <Field label="Reauth JQL" hint="Tickets waiting for a customer reauth, besides the ones Ticket Pilot itself waits on." wide>
          <Input value={s.followUp.reauthJql} onChange={(e) => patch("followUp", "reauthJql", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Check every (min)" hint="Jira and the newest platform runs. A re-authenticated customer wakes the pipeline right away.">
          {numInput("followUp", "checkMinutes", s.followUp.checkMinutes, 5)}
        </Field>
      </>
    ),
    teamStats: (
      <>
        <Field label="JQL" hint="The whole history of these tickets is read once with its changelog, then only what changed." wide>
          <Input value={s.teamStats.jql} onChange={(e) => patch("teamStats", "jql", e.target.value)} className="h-10 font-mono" />
        </Field>
        <Field label="Refresh every (min)" hint="Incremental sync while the tab is open.">
          {numInput("teamStats", "syncMinutes", s.teamStats.syncMinutes, 5)}
        </Field>
        <Field label="Issue types shown first" hint="Comma separated, e.g. Support, Bug. Empty = all types.">
          <Input
            value={s.teamStats.defaultTypes.join(", ")}
            onChange={(e) => patch("teamStats", "defaultTypes", e.target.value.split(",").map((x) => x.trim()).filter(Boolean))}
            className="h-10 font-mono"
          />
        </Field>
      </>
    ),
  };

  return (
    <Page
      eyebrow="Configuration"
      title="Settings"
      description={
        <>
          Tokens and paths the pipeline uses. Secrets stay on this machine in <span className="font-mono text-[13px]">data/settings.json</span> and are never sent
          back to the browser.
        </>
      }
      actions={
        <>
          {dirty && (
            <span className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
              <Sq /> Unsaved changes
            </span>
          )}
          <Button size="lg" className="h-11 gap-3 pl-5 pr-3" disabled={saving || !dirty} onClick={() => save()}>
            {saving && <Loader2 className="animate-spin" />}
            <span>Save settings</span>
            <ArrowBox />
          </Button>
        </>
      }
      sectionsLabel="Settings sections"
      sections={SECTIONS.map((x) => {
        const t = "test" in x ? tests[x.test] : undefined;
        return {
          id: x.id,
          label: x.label,
          trailing: t?.status === "ok" ? <Sq className="self-center bg-hr-success" /> : t?.status === "error" ? <Sq className="self-center bg-hr-alert" /> : undefined,
        };
      })}
    >
      {SECTIONS.map((x, i) => {
        const service = "test" in x ? x.test : null;
        const t = service ? (tests[service] ?? { status: "idle" }) : null;
        return (
          <section key={x.id} id={x.id} className={ROW}>
            <div>
              <h2 className="flex items-baseline gap-3 text-[22px] leading-[1.15] text-hr-ink-strong md:text-[24px]">
                <span className="font-mono text-[11px] tracking-[0.04em] tabular-nums text-hr-ink-3">{num(i + 1)}</span>
                {x.label}
              </h2>
              <p className="hr-eyebrow mt-2 text-[11px] leading-[1.4]">{x.sub}</p>
              {t && service && (
                <div className="mt-5 space-y-3">
                  <Button variant="signal" className="h-auto gap-[22px] py-2 pl-[11px] pr-[10px]" disabled={t.status === "running"} onClick={() => test(service)}>
                    <span>Test connection</span>
                    {t.status === "running" ? (
                      <span className="grid size-[27px] place-items-center border border-hr-concrete">
                        <Pulse />
                      </span>
                    ) : (
                      <ArrowBox large className="border-hr-concrete" />
                    )}
                  </Button>
                  {t.message && (
                    <p className={cn("flex max-w-[44ch] items-start gap-2 text-[12px] leading-snug break-words", t.status === "error" ? "text-hr-alert" : "text-hr-ink-2")}>
                      <Sq className={cn("mt-[5px]", t.status === "ok" ? "bg-hr-success" : "bg-hr-alert")} />
                      <span className="min-w-0">{t.message}</span>
                    </p>
                  )}
                </div>
              )}
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)] content-start gap-6 md:grid-cols-2">{body[x.id]}</div>
          </section>
        );
      })}
    </Page>
  );
}

/** The webhook URL to register in Jira, and whether one has arrived. */
function WebhookBox({ secret }: { secret: string }) {
  const project = useProject();
  const [last, setLast] = useState<{ at: string; event?: string; key?: string } | null>(null);
  const [lastLoaded, setLastLoaded] = useState(false);
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    const load = () =>
      fetch("/api/jira/webhook", { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => setLast(d.last))
        .catch(() => {})
        .finally(() => setLastLoaded(true));
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, []);
  const url = `${origin || "https://<public-host>"}/api/jira/webhook?secret=${secret}`;
  return (
    <div className="md:col-span-2">
      <span className="hr-eyebrow mb-2 block text-[10px]">Webhook (instant updates)</span>
      <div className="space-y-3 border border-hr-line p-4">
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate bg-hr-surface-2 px-2 py-1.5 font-mono text-[12px] text-hr-ink-1">{url}</code>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              void navigator.clipboard?.writeText(url);
              toast.success("Webhook URL copied");
            }}
          >
            Copy
          </Button>
        </div>
        {!lastLoaded ? (
          <Skeleton className="h-2.5 w-64" />
        ) : (
        <p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          <Sq className={last ? "bg-hr-success" : "bg-hr-stone"} />
          {last ? `Last received ${new Date(last.at).toLocaleString()} · ${last.event ?? "event"}${last.key ? ` · ${last.key}` : ""}` : "No webhook received yet — polling covers it meanwhile"}
        </p>
        )}
        <ol className="list-decimal space-y-1 pl-4 text-[12px] leading-snug text-hr-ink-3">
          <li>Jira Cloud must reach this URL over public HTTPS — localhost is not reachable. Expose it, e.g. <span className="font-mono">tailscale funnel 3000</span>, and use that hostname.</li>
          <li>Jira → Settings → System → WebHooks (needs a Jira admin) → Create: paste the URL, JQL <span className="font-mono">project = {project.jira.projectKey || "KEY"}</span>, events Issue updated, Comment created, Comment updated.</li>
          <li>Each event triggers a sync of that ticket right away; the periodic sync keeps running as a safety net.</li>
        </ol>
      </div>
    </div>
  );
}

function SettingsSkeleton() {
  return (
    <div aria-busy="true">
      <Page eyebrow="Configuration" title="Settings" description={<SkeletonLines lines={2} className="w-[46ch] max-w-full" />}>
        {[0, 1].map((i) => (
          <div key={i} className={ROW}>
            <div>
              <Skeleton className="h-7 w-40" />
              <Skeleton className="mt-3 h-3 w-56" />
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-2">
              {[0, 1, 2, 3].map((j) => (
                <div key={j}>
                  <Skeleton className="mb-2 h-2.5 w-24" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </Page>
    </div>
  );
}
