// Shared between the server (orchestrator) and the browser.

export const STAGES = [
  "intake",
  "workspace",
  "context",
  "triage",
  "fix",
  "test",
  "pr",
  "codex",
  "merge",
  "deploy",
  "refresh",
  "verify",
] as const;

export type StageId = (typeof STAGES)[number];

export const STAGE_LABELS: Record<StageId, { title: string; hint: string }> = {
  intake: { title: "Jira", hint: "Read the ticket, comments and fields" },
  workspace: { title: "Workspace", hint: "Isolated git worktree + fix branch" },
  context: { title: "Context", hint: "Recent production activity of the affected connections" },
  triage: { title: "Triage", hint: "Claude investigates the root cause" },
  fix: { title: "Fix", hint: "Claude implements and commits the fix" },
  test: { title: "Local test", hint: "Claude verifies the fix locally" },
  pr: { title: "Pull request", hint: "Push the branch and open the PR" },
  codex: { title: "Codex review", hint: "Wait for Codex, apply its comments" },
  merge: { title: "Merge", hint: "Ready to merge — waiting for you" },
  deploy: { title: "Deploy", hint: "Wait for the production rollout" },
  refresh: { title: "Refresh", hint: "Re-run the affected connections in production" },
  verify: { title: "Production check", hint: "Refresh result and data checked" },
};

export type StageStatus = "pending" | "running" | "waiting" | "done" | "failed" | "skipped";

export interface StageState {
  id: StageId;
  status: StageStatus;
  startedAt?: string;
  endedAt?: string;
  summary?: string;
  error?: string;
}

/** "pending": the pipeline is finished but the Jira ticket is not Done yet (e.g. waiting for the customer). "done" = Jira is Done. */
export type TicketStatus = "running" | "waiting" | "pending" | "done" | "failed" | "cancelled";

/**
 * What the ticket is doing right now, for the list and the badge. The stored status only follows the pipeline;
 * this also counts Claude working on it outside the pipeline (a chat follow-up) and reopened passes.
 * - working: Claude is working on it right now, outside the pipeline (the pipeline itself had finished or stopped)
 * - reopened: the pipeline is running again (pass 2+)
 * - follow-up: the pipeline had finished, then Claude did more work on it in chat and Jira is not Done yet
 */
export type TicketPhase = TicketStatus | "working" | "reopened" | "follow-up";

/** Proactive / login-error, as you set them on the ticket page or as detected from the ticket. */
export function ticketFlags(t: Ticket): { proactive: boolean; loginError: boolean; detected: { proactive: boolean; loginError: boolean } } {
  const detected = {
    proactive: t.origin?.kind === "proactive" || (t.jira?.labels ?? []).some((l) => /proactiv/i.test(l)),
    loginError:
      /login ?error|invalid ?password|no (puede|consigue) (entrar|acceder)/i.test(t.jira?.summary ?? "") ||
      (t.context ?? []).some((c) => c.loginError || c.tasks.some((x) => x.resultStatus === "LoginError")),
  };
  return { proactive: t.flags?.proactive ?? detected.proactive, loginError: t.flags?.loginError ?? detected.loginError, detected };
}

/** Stages whose work is Claude's (triage, fix, local test, PR with its coverage, Codex fixes, production check). */
export const CLAUDE_STAGES: StageId[] = ["triage", "fix", "test", "pr", "codex", "verify"];

/**
 * Claude is working for this ticket: a live session (its own, or one under another key such as the triage), or the
 * pipeline is running one of Claude's stages — between two sessions of the same stage too (platform checks, asking
 * for the result block, waiting for a background command).
 */
export const isClaudeWorking = (t: Ticket) =>
  t.agent.running ||
  (t.agent.side?.length ?? 0) > 0 ||
  (t.status === "running" && CLAUDE_STAGES.includes(t.currentStage) && t.stages[t.currentStage]?.status === "running");

export function ticketPhase(t: Ticket): TicketPhase {
  const finished = t.status === "pending" || t.status === "done" || t.status === "failed" || t.status === "cancelled";
  if (isClaudeWorking(t) && finished) return "working";
  if ((t.status === "running" || t.status === "waiting") && t.rounds?.length) return "reopened";
  // Chat after the pipeline's last stage ended (or after "Put on hold"), while Jira is still open.
  const since = [t.finishedAt ?? "", t.heldAt ?? "", ...STAGES.map((s) => t.stages[s]?.endedAt ?? "")].sort().pop()!;
  if (t.status === "pending" && !isJiraDone(t.jira?.status) && t.agent.chatAt && t.agent.chatAt > since) return "follow-up";
  return t.status;
}

/**
 * The pass the ticket is on (1 = its first run through the pipeline) and how the current pass started:
 * "reopened" runs everything again from Jira, "shipped" took commits already on the branch straight to a PR.
 */
export function passInfo(t: Ticket): { n: number; kind?: "reopened" | "shipped"; startedAt?: string } {
  const n = (t.rounds?.length ?? 0) + 1;
  if (n === 1) return { n };
  const triage = t.stages.triage;
  const reran = triage.status !== "done" || (triage.endedAt ?? "") >= (t.roundStartedAt ?? "");
  return { n, kind: reran ? "reopened" : "shipped", startedAt: t.roundStartedAt };
}

/** Somebody (Claude or you) still has work on it: the "In progress" column. */
export const isInProgress = (t: Ticket) => !["pending", "done"].includes(ticketPhase(t));

export const MENTIONS_TOKEN = "{mentions}";

/** A Jira ticket in Done or Canceled counts as resolved (closed either way: nothing more to do on it). */
export const isJiraDone = (status?: string) => /^(done|cancell?ed|cancelado)$/.test((status ?? "").trim().toLowerCase());

export interface JiraComment {
  id?: string;
  author: string;
  accountId?: string;
  /** Jira accountType: "atlassian" = a person, "app" = automation / bots. */
  accountType?: string;
  created: string;
  body: string;
  /** Arrived after the ticket was added (via sync or webhook). */
  isNew?: boolean;
}

/** What a Jira sync (poll, webhook or Claude) brings back. */
export interface JiraUpdate {
  status?: string;
  resolvedAt?: string;
  comments: JiraComment[];
  /** Only some comments are included (a webhook carries one) — never treat missing ones as deleted. */
  partial?: boolean;
}

export interface JiraPerson {
  /** Needed for a real @mention; missing when only the display name is known. */
  accountId?: string;
  name: string;
  roles: ("reporter" | "assignee" | "commenter")[];
}

/** A Jira comment the dashboard proposes (written by Claude) — posted only when you say so. */
export interface JiraNoticeDraft {
  /** verified: it works in production · blocked: we need data / action from others · reauth: SCA connection · reply: an answer to a new Jira comment. */
  kind: "verified" | "blocked" | "reauth" | "reply" | "monitoring";
  text: string;
  transitionTo?: string;
  createdAt: string;
  /** Wording rules it was written with (see NOTICE_STYLE): older unposted drafts get rewritten. */
  style?: number;
  /** The comment asks someone to talk to / consult the bank: the bank contact is mentioned. */
  asksBank?: boolean;
  /** Who it @mentions by default (computed by the server). */
  mentions?: string[];
  /** Files Claude says the comment attaches (paths under the ticket's artefact folder); uploaded when it is posted. */
  attachments?: string[];
  /** You said "Not now": the card stays away (restarts included) until the Jira status changes or a new comment arrives. */
  skipped?: { at: string; jiraStatus?: string };
  /** The mentions you chose on the card (anyone in Jira): kept when the card comes back, e.g. after a revision. */
  pickedMentions?: string[];
}

/** 2 = first person singular ("he revisado", "lo dejo en espera"). */
export const NOTICE_STYLE = 2;

/** Kind of a posted comment; older ones without `kind` are recognised by their text. */
export function postedNoticeKind(n?: CustomerNotice): CustomerNotice["kind"] {
  if (!n || n.status !== "posted") return undefined;
  if (n.kind) return n.kind;
  if (/re-?auth|re-?authori[sz]|reautentic|reautoriz|doble autenticaci/i.test(n.text)) return "reauth";
  if (/ya funciona|lo cierro|cerramos|it works|works now|I will close/i.test(n.text)) return "verified";
  return "blocked";
}

export interface CustomerNotice {
  /** What it was about (reauth / verified / blocked / reply), so the same comment is never proposed twice. */
  kind?: "verified" | "blocked" | "reauth" | "reply" | "monitoring";
  status: "posting" | "posted" | "failed";
  text: string;
  mentions: string[]; // display names
  transitionTo?: string;
  transitioned?: boolean;
  via?: "api" | "claude";
  commentUrl?: string;
  /** Jira id of the comment we posted, so syncs don't report it as news. */
  commentId?: string;
  postedAt?: string;
  error?: string;
  /** Files uploaded to the Jira ticket with the comment. */
  attachments?: { name: string; url?: string }[];
}

/** A joint ticket: one pipeline run (one worktree, branch and PR) for several Jira tickets, following your instructions. */
export interface TicketGroup {
  /** What you wrote when you started it, as written. */
  instructions: string;
  /** The other Jira tickets, in the order you wrote them (the main one is the ticket's own key). */
  keys: string[];
  /** Each other ticket's Jira, read at intake. */
  members?: Record<string, JiraInfo>;
  /** Comments proposed / posted on the other tickets once the main one got its comment. */
  notices?: Record<string, { status: "proposed" | "posting" | "posted" | "failed" | "skipped"; at: string; text?: string; commentUrl?: string; error?: string }>;
}

/** Every Jira key of a ticket: its own, then the other tickets of a joint ticket. */
export const ticketKeys = (t: Pick<Ticket, "key" | "group">): string[] => [t.key, ...(t.group?.keys ?? [])];

export interface JiraInfo {
  url: string;
  summary: string;
  status?: string;
  priority?: string;
  reporter?: string;
  assignee?: string;
  created?: string;
  labels: string[];
  incidentType?: string;
  bank?: string;
  client?: string;
  description: string;
  comments: JiraComment[];
  attachments: { filename: string; url: string }[];
  connectionIds: string[];
  people?: JiraPerson[];
  /** New comments not looked at yet in the dashboard. */
  unread?: number;
  reopenedAt?: string;
  source: "api" | "agent";
}

export interface TaskSummary {
  id: string;
  type: string;
  status: string;
  resultStatus?: string;
  driver?: string;
  startAt?: string;
  endAt?: string;
  errors: string[];
  sca?: string;
  traceId?: string;
  traceUrl?: string;
  harUrl?: string;
  limits?: unknown;
}

export interface ConnectionContext {
  token: string;
  bank?: string;
  companyId?: string;
  alias?: string;
  sca?: string;
  platformUrl?: string;
  tasks: TaskSummary[];
  error?: string;
  /** Sent to the browser instead of the task list (which the Context tab loads on demand). */
  taskCount?: number;
  /** A task ended in LoginError (kept when the task list is left out). */
  loginError?: boolean;
}

export type ScaLevel = "No" | "Maybe" | "Always" | "Unknown";

export interface TriageResult {
  summary: string;
  driver?: string;
  driverFile?: string;
  isDatafeed: boolean;
  connectionIds: string[];
  sca: ScaLevel;
  hasStoredSession?: boolean;
  rootCause: string;
  proposedFix: string;
  needsCodeChange: boolean;
  canTestLocally: boolean;
  testPlan?: string;
  /** Joint ticket: every driver file the fix touches (the first one is `driverFile`). */
  driverFiles?: string[];
}

export interface FixResult {
  summary: string;
  filesChanged: string[];
  commits: string[];
  prTitle?: string;
  /** Part of the real fix that lives outside the driver (not done — propose it separately). */
  outOfScope?: string;
  /** Files the dashboard reverted because they were outside the driver folder. */
  reverted?: string[];
}

/** The driver's mapping/coverage.json (document-driver-coverage skill), kept in step with every driver change. */
export interface CoverageInfo {
  status: "done" | "failed";
  at: string;
  /** Hash of the driver diff (coverage.json excluded) the coverage was written for; a new diff reruns it. */
  fingerprint: string;
  mode?: "created" | "updated" | "unchanged";
  path?: string;
  summary?: string;
  /** Published to the shared coverage tracker artifact. */
  published?: boolean;
  /** What could not be done (stored-data step, tracker, …). */
  pending?: string;
  /** Tracker checklist steps the session completed (code, sources, dropped, catalog, stored, compiled). */
  checks?: Record<string, boolean>;
  error?: string;
}

export interface TestResult {
  passed: boolean;
  method: string;
  summary: string;
  evidence?: string;
}

export interface WorkspaceInfo {
  path: string;
  branch: string;
  baseSha?: string;
}

export interface PullRequestInfo {
  number?: number;
  url?: string;
  compareUrl: string;
  branch: string;
  title?: string;
  headSha?: string;
  state?: string;
  merged?: boolean;
  mergedAt?: string;
  openedAt?: string;
  mergeCommitSha?: string;
  /** GitHub reviewDecision: APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED */
  reviewDecision?: string;
  approvedBy?: string[];
  /** Merge-queue entry while queued (state: QUEUED | AWAITING_CHECKS | MERGEABLE | UNMERGEABLE | LOCKED). */
  queue?: { state: string; position?: number };
  /** Second approver asked on GitHub (Settings → reviewers) and when. */
  reviewers?: string[];
  reviewRequestedAt?: string;
  /** The PR link went to the reviewer on Slack. */
  slackSentAt?: string;
  slackError?: string;
  /** When GitHub first reported the approval. */
  approvedAt?: string;
  /** Merged by the dashboard on its own (Settings → auto-merge) once approved. */
  autoMergedAt?: string;
  /** Checks on the head commit (GitHub statusCheckRollup): SUCCESS | PENDING | FAILURE | ERROR | EXPECTED; failing = check names. */
  ci?: { state: string; failing: string[]; pending: string[] };
}

export interface AgentUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Model calls (API responses). */
  calls: number;
  /** Wall-clock time Claude was working on the ticket. */
  activeMs: number;
}

export type ProductionVerdict = "code_change" | "retry_refresh" | "external" | "resolved";

/** One look at why production still shows the problem after a refresh. */
export interface ProductionReview {
  at: string;
  /** "after-refresh": the check right after our refresh failed; "recheck": a scheduled look while blocked. */
  trigger: "after-refresh" | "recheck";
  verdict: ProductionVerdict;
  summary: string;
  rootCause?: string;
  proposedFix?: string;
  waitingFor?: string;
  howToDetect?: string;
}

/** The problem depends on someone else (bank, customer…): wait and re-check periodically. */
export interface Blocker {
  /** "reauth": the bank asks the customer for SCA / 2FA — no Claude until a task logs in again.
   *  "monitor": a proactive login-error fix is in production — watch the next tasks until one logs in. */
  kind?: "external" | "reauth" | "monitor";
  waitingFor: string;
  howToDetect?: string;
  since: string;
  nextCheckAt: string;
  /** Stop re-checking after this and ask you. */
  until: string;
  checks: number;
  lastCheckAt?: string;
}

export interface DeployTarget {
  name: string;
  image: string;
  tag: string;
  sha?: string;
  includesFix: boolean;
  ready: boolean;
}

export interface DeployInfo {
  method: "kubectl" | "timer";
  mergeSha?: string;
  images: string[];
  targets: DeployTarget[];
  checkedAt?: string;
  deployedAt?: string;
  error?: string;
}

export interface CodexThread {
  id: string;
  path?: string;
  line?: number | null;
  body: string;
  url?: string;
  resolved: boolean;
  action?: "fixed" | "declined";
  reply?: string;
}

export type CodexStatus = "waiting" | "reviewing" | "commented" | "fixing" | "approved" | "timeout";

export interface CodexInfo {
  status: CodexStatus;
  since: string;
  checkedAt?: string;
  threads: CodexThread[];
  note?: string;
  /** Codex findings posted as plain PR comments that we already answered. */
  handledFindings?: string[];
  /** When we asked Codex again ("@codex review") after it stayed silent past the timeout. */
  nudgedAt?: string;
}

export interface RefreshInfo {
  triggeredAt?: string;
  start?: string;
  tokens: string[];
  skippedReason?: string;
}

export interface VerifyInfo {
  tasks: (TaskSummary & { token: string })[];
  ok?: boolean;
  summary?: string;
  checkedAt?: string;
}

/** One finished pass through the pipeline, kept when the ticket is reopened. */
export interface TicketRound {
  n: number;
  startedAt: string;
  endedAt: string;
  /** Dashboard status when it was reopened (pending / done / failed / cancelled). */
  status: TicketStatus;
  jiraStatus?: string;
  note?: string;
  triage?: { summary: string; rootCause: string; proposedFix: string; needsCodeChange: boolean };
  pr?: { number?: number; url?: string; branch: string; merged?: boolean };
  verify?: string;
  /** The last comment posted on Jira in that pass. */
  notice?: { text: string; postedAt?: string };
}

export interface Ticket {
  key: string;
  createdAt: string;
  updatedAt: string;
  status: TicketStatus;
  currentStage: StageId;
  stages: Record<StageId, StageState>;
  jira?: JiraInfo;
  workspace?: WorkspaceInfo;
  context?: ConnectionContext[];
  /** When the context was last written (the Context tab reloads the task lists when it changes). */
  contextAt?: string;
  triage?: TriageResult;
  fix?: FixResult;
  test?: TestResult;
  coverage?: CoverageInfo;
  /** Joint ticket with several drivers: the coverage of each driver folder after the first (which is `coverage`). */
  coverageByDir?: Record<string, CoverageInfo>;
  /** Joint ticket: the driver coverage pass is skipped (logged once). */
  coverageSkipped?: boolean;
  /** Several Jira tickets worked as one, the way you described it (this ticket's key is the main one). */
  group?: TicketGroup;
  testIterations: number;
  pr?: PullRequestInfo;
  codex?: CodexInfo;
  deploy?: DeployInfo;
  customerNotice?: CustomerNotice;
  noticeDraft?: JiraNoticeDraft;
  prodReviews?: ProductionReview[];
  blocker?: Blocker;
  /** Set by you on the ticket page; undefined = detected (see `ticketFlags`). */
  flags?: { proactive?: boolean; loginError?: boolean };
  /** A monitored login-error fix saw its first good task after the deploy. */
  monitorDoneAt?: string;
  jiraCheckedAt?: string;
  /** When the pipeline last reached its end (fix in production). */
  finishedAt?: string;
  /** When the ticket became resolved (Jira Done). */
  resolvedAt?: string;
  /** You reopened / retried it from the dashboard while Jira was already Done: keep working instead of resolving it. */
  workOnDone?: string;
  refresh?: RefreshInfo;
  verify?: VerifyInfo;
  /** Earlier passes through the pipeline, oldest first; a reopened ticket keeps what each one did. */
  rounds?: TicketRound[];
  /** When the current pass started (set on reopen); comments after it are what the new pass is about. */
  roundStartedAt?: string;
  /** What you told Claude when reopening the ticket. */
  reopenNote?: string;
  /** "Put back on hold": chat work before this no longer counts as an open follow-up. */
  heldAt?: string;
  /** The watchdog sees no progress (Claude silent, a stage far over its usual time, or the loop stopped). */
  stall?: TicketStall;
  /** Other tickets of the same bank / connector and PRs on the same driver, found before the triage. */
  related?: RelatedWork;
  /** How the ticket came in when the dashboard picked it up on its own. */
  origin?: { kind: "related" | "proactive"; from: string; at: string };
  /** Claude's read of the latest new Jira comments (or the reopen) and what it recommends. */
  commentReview?: CommentReview;
  /** Jira comments that arrived while the pipeline was between Claude stages: handed to the next Claude stage. */
  pendingNotes?: string[];
  /** Budget card raised at this estimated cost (€); "continue" doubles the ticket's own budget. */
  budget?: { limitEur?: number; alertedAt?: string; alertedEur?: number };
  /** The memory note proposed when the ticket was resolved. */
  learning?: { status: "drafting" | "proposed" | "saved" | "skipped" | "none" | "failed"; at: string; file?: string; summary?: string };
  agent: {
    sessionId?: string;
    /** API-list-price estimate; only meaningful when `auth` bills per token (see `billsPerToken`). */
    costUsd: number;
    running: boolean;
    stage?: StageId | "chat";
    /** Claude sessions working for this ticket under another key (e.g. the Up next triage, `triage-<KEY>`). */
    side?: string[];
    /** When a chat session (a message from the dashboard, outside the pipeline) last started. */
    chatAt?: string;
    /** Every Claude session this ticket used, for usage accounting. */
    sessions?: string[];
    /** How Claude authenticated (SDK apiKeySource): "none" = the Claude subscription login. */
    auth?: string;
    /** Latest cumulative cost reported per session (results are running totals; never sum them). */
    sessionCost?: Record<string, number>;
    usage?: AgentUsage;
  };
}

export interface TicketStall {
  /** silent: Claude produced nothing for a while · slow: a stage far over its usual time · stopped: no loop drives a running ticket. */
  kind: "silent" | "slow" | "stopped";
  since: string;
  detectedAt: string;
  detail: string;
  stage: StageId;
  /** When the card asking what to do comes up if it is still stuck (twice the threshold); unset once it is up. */
  cardAt?: string;
}

export interface RelatedTicket {
  key: string;
  summary: string;
  status: string;
  assignee?: string;
  bank?: string;
  /** Picked up by the dashboard because of this ticket. */
  started?: boolean;
  /** Why it was not picked up (someone else works on it, still in NEW…). */
  note?: string;
}

export interface RelatedPull {
  number: number;
  title: string;
  url: string;
  state: string;
  merged: boolean;
  mergedAt?: string;
  mergeSha?: string;
  /** Production runs a build that contains the merge. */
  inProduction?: boolean;
  touchesDriver?: boolean;
}

export interface RelatedWork {
  checkedAt: string;
  connector?: string;
  driverDir?: string;
  tickets: RelatedTicket[];
  pulls: RelatedPull[];
  /** Same root cause as another ticket's fix: this ticket waits for it and then only checks production. */
  sameFixAs?: { ticket?: string; pr?: number; reason?: string; state?: "waiting" | "in-production" | "gone" };
  error?: string;
}

export interface CommentReview {
  at: string;
  /** What triggered it: new comments, or the ticket was reopened in Jira. */
  trigger: "comments" | "reopened";
  recommendation: "reply" | "rerun" | "ignore";
  reason: string;
  /** Ready-to-post answer when the recommendation is to reply. */
  reply?: string;
  jiraStatus?: string;
  /** What the new pass should look at, when it recommends running the flow again. */
  rerunNote?: string;
  decided?: string;
  /** Closed by Ticket Pilot without a card (Claude recommended ignoring it). */
  auto?: boolean;
}

export type LogKind =
  | "assistant"
  | "tool_use"
  | "tool_result"
  | "user"
  | "system"
  | "result"
  | "error"
  | "info";

export interface LogEntry {
  id: string;
  ts: string;
  ticketKey: string;
  stage: StageId | "chat";
  kind: LogKind;
  text: string;
  tool?: string;
}

export interface QuestionOption {
  label: string;
  description?: string;
  preview?: string;
}

export interface AgentQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: QuestionOption[];
}

export type InteractionKind = "permission" | "question" | "decision";

export interface Interaction {
  id: string;
  ticketKey: string;
  stage: StageId | "chat";
  kind: InteractionKind;
  status: "pending" | "resolved" | "cancelled";
  createdAt: string;
  resolvedAt?: string;
  title: string;
  description?: string;
  // permission
  toolName?: string;
  input?: unknown;
  canAlwaysAllow?: boolean;
  defaultToNo?: boolean;
  /** Publishes a comment on Jira: only an explicit click approves it, never "allow all". */
  jiraComment?: {
    issue?: string;
    text: string;
    editable?: boolean;
    /** Files that can go with the comment (artefact folder of the ticket); `selected` ones are uploaded on post. */
    files?: { path: string; name: string; size: number; selected: boolean }[];
    /** Who {mentions} tags: the card lets you change it (anyone in Jira, not only the people on the ticket). */
    mentions?: string[];
    /** The people on the Jira ticket, offered first in the mention box. */
    people?: { name: string; roles?: string[] }[];
  };
  /** A decision with a text you can edit before choosing (e.g. a memory note); sent back as resolution.text. */
  editable?: { label: string; text: string; recommended?: string };
  /** The option Claude recommends: shown first and highlighted. */
  recommended?: string;
  // question (AskUserQuestion)
  questions?: AgentQuestion[];
  // decision (orchestrator-level choice)
  options?: { id: string; label: string; description?: string; variant?: "default" | "destructive" | "outline" }[];
  resolution?: InteractionResolution;
}

export type InteractionResolution =
  | {
      kind: "permission";
      decision: "allow" | "allow_always" | "deny";
      message?: string;
      /** Jira comment cards: the comment as the user edited it before approving. */
      text?: string;
      /** Jira comment cards: not a refusal — `message` tells Claude what to change, and it asks again. */
      revise?: boolean;
    }
  | { kind: "question"; answers: Record<string, string>; notes?: string }
  /** Jira comment cards: `text` is the edited comment; optionId "revise" sends `note` to Claude as the change to make. */
  | { kind: "decision"; optionId: string; note?: string; text?: string; files?: string[]; mentions?: string[] };

/** Jira triage of a new ticket: → triage status (tech support = you) → report in the description → backlog status. */
export type TriageStep = "queued" | "to-triage" | "triaging" | "description" | "fields" | "to-backlog" | "done" | "needs-fields" | "failed";

export const TRIAGE_STEPS: { id: TriageStep; label: string }[] = [
  { id: "to-triage", label: "Move to triage" },
  { id: "triaging", label: "Claude triage" },
  { id: "description", label: "Report in description" },
  { id: "fields", label: "Fill fields" },
  { id: "to-backlog", label: "Move to Backlog" },
];

export interface TriageMissingField {
  id: string;
  name: string;
  message: string;
  allowed?: string[];
  proposed?: string;
}

export interface TriageItem {
  key: string;
  url: string;
  summary: string;
  created: string;
  reporter?: string;
  priority?: string;
  jiraStatus: string;
  bank?: string;
  client?: string;
  firstSeenAt: string;
  step?: TriageStep;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  /** One line from the triage. */
  headline?: string;
  /** The markdown report added to the description. */
  report?: string;
  proposed?: { incidentType?: string; bankSca?: string; bank?: string; connectionId?: string };
  missing?: TriageMissingField[];
  /** Claude runs log under this key (so they never mix with a pipeline ticket of the same Jira key). */
  agentKey: string;
  running?: boolean;
}

export const triageAgentKey = (key: string) => `triage-${key}`;

export type LiveEvent =
  | { type: "ticket"; ticket: Ticket }
  | { type: "ticket-removed"; key: string }
  | { type: "log"; entry: LogEntry }
  | { type: "interaction"; interaction: Interaction }
  | { type: "interaction-removed"; ids: string[] }
  | { type: "auto-allow"; enabled: boolean }
  | { type: "triage"; item: TriageItem }
  | { type: "triage-removed"; key: string };

export type PermissionModeSetting = "default" | "acceptEdits" | "auto";

export interface Settings {
  /** The code base the tickets are fixed in (a git checkout). */
  repoPath: string;
  worktreesDir: string;
  memoryDir: string;
  claude: {
    apiKey: string;
    model: string;
    effort: "low" | "medium" | "high" | "xhigh" | "max";
    permissionMode: PermissionModeSetting;
    autoAllowTools: string[];
    /** Approve every tool call without asking. Claude's questions still reach the dashboard. */
    autoAllowAll: boolean;
  };
  jira: {
    baseUrl: string;
    email: string;
    apiToken: string;
    /** Poll interval with an API token (cheap REST call). */
    syncMinutes: number;
    /** Without a token Claude checks via the Atlassian connector; 0 = only on demand. */
    claudeSyncMinutes: number;
    /** Light model for those checks. */
    claudeSyncModel: string;
    /** Shared secret in the webhook URL. */
    webhookSecret: string;
    /** How often to look for NEW tickets to triage. */
    newPollMinutes: number;
    /** JQL for the tickets waiting for triage. */
    newJql: string;
    /** How many triages run at the same time. */
    triageConcurrency: number;
    /** Who talks to the banks: mentioned whenever a comment asks to consult the bank… */
    bankContact: string;
    /** …instead of these people. */
    bankContactReplaces: string[];
    /** Mentioned when a comment would otherwise tag nobody. */
    fallbackMention: string;
  };
  github: {
    token: string;
    owner: string;
    repo: string;
    baseBranch: string;
    codexLogin: string;
    codexTimeoutMin: number;
    mergeMethod: "squash" | "merge" | "rebase";
    /** GitHub logins asked for the second approval when a PR opens. */
    reviewers: string[];
    /** Merge (or enqueue) by itself once the PR is approved and Codex is done. */
    autoMerge: boolean;
  };
  billing: {
    /** What your Claude seat costs per month (€). */
    seatEurPerMonth: number;
    /** "All models" weekly limit used, as claude.ai → Settings → Usage shows it (0–100), and when you read it. */
    weeklyUsedPct: number;
    weeklyUsedAt: string;
    /** When the weekly limit resets (local time): 1 = Monday. */
    resetWeekday: number;
    resetHour: number;
    /** Warn when a ticket's estimated Claude cost passes this (€); 0 = off. */
    ticketBudgetEur: number;
  };
  proactive: {
    /** Hunt for drivers failing in mass every morning (weekdays). */
    enabled: boolean;
    /** Local hour after which the daily hunt runs. */
    hour: number;
  };
  slack: {
    /** Bot (xoxb) or user (xoxp) token with chat:write, im:write and users:read(.email). */
    token: string;
    /** Who gets the PR link: Slack member id (U…), email or display name. */
    reviewer: string;
  };
  /** The internal platform of the project profile (empty = the profile's default). */
  platform: { baseUrl: string };
  teamStats: {
    /** Which Jira tickets the Team stats tab reads (whole history, with changelog). */
    jql: string;
    /** Incremental refresh interval. */
    syncMinutes: number;
    /** Issue types selected when the tab opens. */
    defaultTypes: string[];
  };
  followUp: {
    /** Tickets that wait for a customer reauth (besides the ones the pipeline itself is waiting on). */
    reauthJql: string;
    /** How often the list is re-read (Jira + the newest platform tasks). */
    checkMinutes: number;
  };
  deploy: {
    /** kubectl context of the production cluster; empty = current context. */
    kubeContext: string;
    namespace: string;
    /** Top-level folder of the repo → production image name, when they differ. */
    imageMap: Record<string, string>;
    timeoutMin: number;
  };
  pipeline: {
    deployWaitMin: number;
    refreshYears: number;
    maxTestIterations: number;
    verifyTimeoutMin: number;
    pollSeconds: number;
    /** Code-change / re-refresh rounds after a failed production check before asking you. */
    maxProductionIterations: number;
    /** While blocked on someone else: hours between re-checks, and days before giving up. */
    recheckHours: number;
    recheckDays: number;
    /** While waiting for a customer re-authentication: minutes between task checks (no Claude). */
    reauthCheckMinutes: number;
    /** Watchdog: minutes without any output from Claude (or a stopped loop) before it warns. */
    stallMinutes: number;
    /** Watchdog: a running stage is slow after this many times its usual (median) duration. */
    stallFactor: number;
    /** Before the triage: look for tickets of the same bank / connector and PRs on the same driver. */
    relatedCheck: boolean;
    /** …and pick the open ones up (assign to me, In Progress, start the pipeline). */
    relatedAutoStart: boolean;
    relatedMax: number;
    /** Claude evaluates new Jira comments / reopens and recommends reply, rerun or ignore. */
    commentReview: boolean;
    /** Claude's "ignore" recommendation on new Jira comments closes them without a card. */
    autoIgnoreComments: boolean;
    /** Propose a memory note when a ticket is resolved. */
    learnings: boolean;
    /** Before every push of a driver change: create / update the driver's mapping/coverage.json in the same PR. */
    coverage: boolean;
    /** Model for the coverage pass (a lighter model keeps it cheap). */
    coverageModel: string;
  };
}

export const SECRET_PATHS = ["claude.apiKey", "jira.apiToken", "github.token", "slack.token"] as const;
