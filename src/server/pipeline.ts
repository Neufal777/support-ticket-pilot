import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  CommentReview,
  RelatedWork,
  CodexThread,
  CoverageInfo,
  FixResult,
  JiraInfo,
  ScaLevel,
  StageId,
  TestResult,
  Ticket,
  TicketRound,
  TriageResult,
  VerifyInfo,
} from "@/lib/types";
import {
  MENTIONS_TOKEN,
  NOTICE_STYLE,
  STAGE_LABELS,
  STAGES,
  isJiraDone,
  ticketFlags,
  type Blocker,
  type JiraComment,
  type CustomerNotice,
  type JiraNoticeDraft,
  postedNoticeKind,
  type JiraUpdate,
  type ProductionReview,
  type TaskSummary,
} from "@/lib/types";
import { commentStyleProblems, stripForbiddenChars } from "@/lib/comment-style";
import { fillPattern } from "@/lib/template";
import type { AgentRunner } from "./agent";
import * as gh from "./clients/github";
import * as k8s from "./clients/k8s";
import { dmReviewer, slackConfigured } from "./clients/slack";
import {
  addJiraAttachment,
  addJiraComment,
  fetchJiraIssue,
  fetchJiraUpdate,
  jiraConfigured,
  jiraMyself,
  findJiraUser,
  jiraTransitionTargets,
  isDoneTarget,
  moveJiraIssue,
  noticeAdf,
} from "./clients/jira";
import {
  bankOfToken,
  bulkRefresh,
  connectionContext,
  isBadTask,
  isOkResult,
  isRunningTask,
  needsAuth,
  platformConfigured,
  platformProfile,
  scaFromTasks,
  searchTasks,
  searchTasksByBank,
} from "./clients/platform";
import { ticketDir } from "./fsutil";
import { findRelated, inProduction } from "./related";
import { defaultAttachments, listArtefacts, listedAttachments, resolveArtefact } from "./attachments";
import { branchName, changedFiles, commitsAhead, ensureWorktree, git, headSha, isDirty, keepInsideDir, pushBranch, serialQueue } from "./git";
import type { Interactions } from "./interactions";
import * as P from "./prompts";
import { getSettings } from "./settings";
import { profileRegex, project } from "./project";
import { transcriptUsage } from "./usage";
import type { Store } from "./store";
import { isPaused, PausedError, pauseState, savePauseState } from "./pause";

type Outcome =
  | { type: "done"; summary?: string }
  | { type: "skipped"; summary?: string }
  | { type: "goto"; stage: StageId; reset: StageId[]; summary?: string }
  | { type: "finish"; summary: string };

class CancelledError extends Error {}

const AGENT_STAGES: StageId[] = ["triage", "fix", "test"];
const EXTERNAL_STAGES: StageId[] = ["pr", "codex", "merge", "deploy"];
/** A connection id, as the project profile defines it. */
const isToken = (x: string) => profileRegex(project().connections.idPattern, "").test(x);

const ATTRIBUTION = "\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)";

/** Same Jira comment: same id, or (when one side has no id) same author and timestamp. */
function sameComment(a: JiraComment, b: JiraComment) {
  if (a.id && b.id) return a.id === b.id;
  return a.author === b.author && Date.parse(a.created) === Date.parse(b.created);
}

const norm = (x: string) => x.toLowerCase().replace(/[^a-z]/g, "");

/** The profile's fixed comment texts, with {mentions} kept as the placeholder. */
const commentText = (name: keyof ReturnType<typeof project>["comments"]["texts"], vars: Record<string, string> = {}) =>
  fillPattern(project().comments.texts[name], { mentions: MENTIONS_TOKEN, ...vars });

/** A draft keeps its greeting; one without it gets the profile's. */
function withGreeting(text: string) {
  const c = project().comments;
  return text.includes(MENTIONS_TOKEN) || profileRegex(c.greetingPattern).test(text) ? text : `${fillPattern(c.greeting, { mentions: MENTIONS_TOKEN })}${text}`;
}

/** Claude's draft, or a plain fallback in the agreed tone. */
function draftText(raw: unknown, kind: "verified" | "blocked") {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text) return withGreeting(text);
  return commentText(kind === "verified" ? "verifiedFallback" : "blockedFallback");
}

/**
 * Where a proposed comment moves the ticket: towards "waiting for customer" — the people on the ticket
 * have to act — unless it hands the ticket to finance, then the finance status first. Claude's pick is only used
 * when the workflow has neither.
 */
const pickStatus = (raw: unknown, targets: string[], needsFinance?: unknown) => {
  const st = project().jira.statuses;
  const pick = typeof raw === "string" ? raw.trim() : "";
  if (needsFinance === true || /financ/i.test(pick)) {
    const finance = [...st.financePatterns, "financ"].map((re) => targets.find((x) => profileRegex(re).test(x))).find(Boolean);
    if (finance) return finance;
    if (!targets.length && st.finance) return st.finance;
  }
  const waiting = st.waitingForCustomer.toLowerCase();
  return targets.find((x) => x.toLowerCase().includes(waiting)) ?? (pick && targets.includes(pick) ? pick : targets.length ? undefined : st.waitingForCustomer);
};

/** "2 h 13 min", "45 min", "3 d 4 h". */
export const humanDuration = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
};

/** An answer keeps the ticket where it is unless Claude asked to move it. */
const pickStatusIfAsked = (raw: unknown, targets: string[], needsFinance?: unknown) =>
  (typeof raw === "string" && raw.trim()) || needsFinance === true ? pickStatus(raw, targets, needsFinance) : undefined;

/** Characters a Jira comment never uses (the profile's `comments.stripChars`). */
const cleanComment = (text: string) => stripForbiddenChars(text, project().comments);

/** The comment checks of the project profile. */
const problemsOf = (text: string): string[] => commentStyleProblems(text, project().comments);

/** Start of the current cycle: the merge of this pass's PR, else the reopen, else when the ticket came in. */
const cycleStart = (t: Ticket) => [t.createdAt, t.roundStartedAt ?? "", t.pr?.merged && t.pr.mergedAt ? t.pr.mergedAt : ""].sort().pop()!;

/** Backup for when Claude did not say: the comment asks to talk to / consult the bank or vendor. */
const talksToBank = (text: string) => profileRegex(project().comments.asksVendorPattern).test(text);

function monitoringText() {
  return commentText("monitoring");
}

function monitorOkText(at: string) {
  const c = project().comments;
  const d = new Date(at);
  const date = d.toLocaleDateString(c.locale, { day: "2-digit", month: "2-digit", timeZone: c.timeZone });
  const time = d.toLocaleTimeString(c.locale, { hour: "2-digit", minute: "2-digit", timeZone: c.timeZone });
  return commentText("monitorOk", { when: fillPattern(c.texts.dateTime, { date, time }) });
}

/** The reauth request, in the agreed tone. */
function reauthText(t: Ticket) {
  return commentText("reauth", { shipped: t.pr?.merged ? project().comments.texts.reauthShipped : "" });
}

/** How the platform names a run that needs the end user to authenticate again ("LoginNeedSCA"). */
const needsAuthLabel = () => platformProfile()?.needsAuthResults.at(-1) ?? "needs authentication";

/** The run asked the end user to authenticate again: only they can unblock it. */
const needsSca = (x: TaskSummary) => needsAuth(x);

const isBot = (c: JiraComment) => (c.accountType !== undefined && c.accountType !== "atlassian") || profileRegex(project().jira.botPattern).test(c.author);

/** Stage summary when you chose "Leave it failed" on a recovery card: no new card until you act on the ticket. */
const LEFT_FAILED = "Left failed by you";

/** Stages that touch the shared checkout (Jira intake, then the worktree): one ticket at a time, FIFO. */
const SETUP_STAGES: StageId[] = ["intake", "workspace"];

export class Pipeline {
  private setupQueue = serialQueue();
  private setupWaiting = 0;
  private loops = new Map<string, Promise<void>>();
  private controllers = new Map<string, AbortController>();
  private wakers = new Map<string, () => void>();
  private forceRefresh = new Set<string>();

  constructor(private store: Store, private interactions: Interactions, private agent: AgentRunner) {}

  // ------------------------------------------------------------------ lifecycle

  /** Tickets from before usage accounting: recover their sessions and Claude time from the log. */
  private backfillUsage(key: string) {
    const t = this.mustTicket(key);
    if (t.agent.usage) return;
    const log = this.store.readLog(key, 100_000);
    const sessions = [...new Set(log.flatMap((e) => (e.kind === "system" ? [...e.text.matchAll(/Session ([0-9a-f-]{36})/g)].map((m) => m[1]) : [])))];
    const activeMs = log
      .filter((e) => e.kind === "result" || e.kind === "error")
      .reduce((a, e) => a + Number(/(?:Turn finished|Stopped \([^)]*\)) · (\d+)s/.exec(e.text)?.[1] ?? 0) * 1000, 0);
    this.store.updateTicket(key, (x) => {
      x.agent.sessions = [...new Set([...(x.agent.sessions ?? []), ...sessions])];
      x.agent.usage = { ...transcriptUsage(x.agent.sessions), activeMs };
      // The old figure summed running totals at API list prices; it was neither real nor correct.
      if (!x.agent.sessionCost) x.agent.costUsd = 0;
    });
  }

  /** Merge comments stored twice (once without an id) and recount what is really unread. */
  private tidyJiraComments(key: string) {
    this.store.updateTicket(key, (x) => {
      if (!x.jira) return;
      const out: JiraComment[] = [];
      for (const c of x.jira.comments) {
        const dup = out.find((e) => sameComment(e, c) || (e.author === c.author && Date.parse(e.created) === Date.parse(c.created)));
        if (dup) {
          dup.id ??= c.id;
          dup.isNew = Boolean(dup.isNew && c.isNew);
        } else out.push({ ...c });
      }
      for (const c of out) if (isBot(c)) c.isNew = false;
      x.jira.comments = out;
      x.jira.unread = out.filter((c) => c.isNew).length;
    });
  }

  boot() {
    for (const t of this.store.listTickets()) {
      this.backfillUsage(t.key);
      this.tidyJiraComments(t.key);
    }
    // Resolved means Done in Jira; a finished pipeline whose ticket is still open is "pending".
    for (const t of this.store.listTickets()) {
      if ((t.status === "done" && !isJiraDone(t.jira?.status)) || ((t.status === "done" || t.status === "pending") && !t.finishedAt)) this.settleFinished(t.key);
      // Done in Jira wins over whatever stage the pipeline stopped at.
      else if (t.status !== "done" && isJiraDone(t.jira?.status) && !t.workOnDone) this.closeAsResolved(t.key);
    }
    setInterval(() => void this.pollJira(), 60_000).unref?.();
    setTimeout(() => void this.pollJira(), 15_000).unref?.();
    setTimeout(() => void this.backfillNoticeDrafts(), 20_000).unref?.();
    // Cards live in memory: bring back the Jira comment proposals that are still unanswered.
    setTimeout(() => {
      this.restoreJiraCards();
      for (const t of this.store.listTickets()) {
        const d = t.noticeDraft;
        const posted = t.customerNotice?.postedAt && t.customerNotice.postedAt >= (d?.createdAt ?? "");
        const sameKindPosted = d && postedNoticeKind(t.customerNotice) === d.kind && (t.customerNotice?.postedAt ?? "") >= cycleStart(t);
        if (d && !posted && !sameKindPosted && t.status !== "done") void this.raiseNoticeCard(t.key);
      }
      this.restoreMemberNotices();
    }, 3_000).unref?.();

    for (const t of this.store.listTickets()) {
      // No Claude session survives a restart: clear every stale "working" flag (pending / done tickets too).
      if (t.agent.running || t.agent.side?.length)
        this.store.updateTicket(t.key, (x) => {
          x.agent.running = false;
          x.agent.side = [];
        });
      // External stages are idempotent now: a ticket that died on a GitHub/rollout error just resumes.
      const prodCheckFailed = t.currentStage === "verify" && t.stages.verify.error?.startsWith("Production check failed");
      if (t.status === "failed" && (EXTERNAL_STAGES.includes(t.currentStage) || prodCheckFailed) && t.stages[t.currentStage].status === "failed") {
        this.store.log(t.key, t.currentStage, "info", "Resuming after a restart — re-syncing with GitHub and production");
        this.resume(t.key);
        continue;
      }
      // Failed tickets get their recovery card back (no Claude runs until you pick an option).
      if (t.status === "failed" && STAGES.some((x) => t.stages[x].status === "failed" && t.stages[x].summary !== LEFT_FAILED) && !isJiraDone(t.jira?.status)) {
        this.kick(t.key);
        continue;
      }
      if (t.status !== "running" && t.status !== "waiting") {
        // Blocked waits (reauth / monitor / external) show "pending" while they sleep: their loop must come back too.
        if (t.blocker) this.ensureBlockedLoop(t.key, "dashboard restart");
        continue;
      }
      const st = t.stages[t.currentStage];
      if (AGENT_STAGES.includes(t.currentStage) && st.status === "running") {
        this.store.setStage(t.key, t.currentStage, { status: "failed", error: "Interrupted by a dashboard restart — retry the stage." });
        this.store.updateTicket(t.key, (x) => {
          x.status = "failed";
          x.agent.running = false;
        });
        this.kick(t.key); // raises the recovery card (recommends a retry)
        continue;
      }
      this.store.updateTicket(t.key, (x) => {
        x.agent.running = false;
        x.agent.side = [];
      });
      this.kick(t.key);
    }
  }

  start(key: string, opts: { claimed?: boolean } = {}) {
    const existing = this.store.getTicket(key);
    // Part of a joint ticket still in play: that run covers it.
    const owner = existing ? undefined : this.jointOwner(key);
    if (owner) {
      this.store.log(owner.key, "intake", "info", `${key} was asked to start on its own — it is part of this joint ticket, so this run covers it`);
      return owner;
    }
    if (existing) {
      if (existing.status === "cancelled" || existing.status === "failed") this.resume(key);
      return existing;
    }
    const t = this.store.createTicket(key);
    this.store.log(key, "intake", "info", `Ticket ${key} added to the dashboard`);
    // Starting a ticket claims it in Jira: assignee + tech owner = me, In Progress (Up next already did it).
    if (!opts.claimed && jiraConfigured(getSettings())) {
      void import("./queue")
        .then(({ claimTicket }) => claimTicket(key))
        .then(({ steps, warnings }) =>
          this.store.log(key, "intake", warnings.length ? "error" : "info", `Claimed in Jira — ${[...steps, ...warnings.map((w) => `⚠ ${w}`)].join(" · ") || "already yours and In Progress"}`),
        )
        .catch((e) => this.store.log(key, "intake", "error", `Could not claim it in Jira: ${(e as Error).message}`));
    }
    this.kick(key);
    return t;
  }

  /** The joint ticket (not finished yet) that has this key among its other tickets. */
  private jointOwner(key: string): Ticket | undefined {
    return this.store.listTickets().find((t) => t.group?.keys.includes(key) && t.status !== "done" && t.status !== "pending");
  }

  /**
   * A joint ticket: the Jira keys in what you wrote (the first one is the main ticket) worked as one run — one
   * worktree, branch and PR — following the text as instructions. Every ticket is claimed in Jira.
   */
  async startGroup(text: string): Promise<{ ticket: Ticket; ignored: string[] }> {
    const instructions = text.trim();
    if (!instructions) throw new Error("Write the tickets and how to work them");
    const found = [...new Set([...instructions.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,9}-\d+)\b/g)].map((m) => m[1].toUpperCase()))];
    const s = getSettings();
    // Things that look like keys but are not tickets (UTF-8, ISO-8601…) are dropped when Jira says they do not exist.
    let keys = found;
    let ignored: string[] = [];
    if (jiraConfigured(s) && found.length) {
      const exists = await Promise.all(found.map((k) => fetchJiraIssue(s, k).then(() => true, () => false)));
      keys = found.filter((_, i) => exists[i]);
      ignored = found.filter((_, i) => !exists[i]);
    }
    if (!keys.length) throw new Error(found.length ? `No Jira ticket found: ${found.join(", ")} do not exist in Jira` : `No Jira key in the text (e.g. ${project().jira.keyExample})`);
    const [main, ...others] = keys;
    if (this.store.getTicket(main)) throw new Error(`${main} is already on the dashboard — remove it first, or put another ticket first in the text`);
    const busy = others.filter((k) => {
      const t = this.store.getTicket(k);
      return (t && ["running", "waiting"].includes(t.status)) || this.jointOwner(k);
    });
    if (busy.length) throw new Error(`Already being worked on: ${busy.join(", ")} — stop them or leave them out`);

    this.store.createTicket(main);
    this.store.updateTicket(main, (x) => (x.group = { instructions, keys: others }));
    this.store.log(main, "intake", "info", `🧩 Joint ticket ${[main, ...others].join(" + ")} — one run, following your instructions:\n${instructions}`);
    if (ignored.length) this.store.log(main, "intake", "info", `Not Jira tickets, left out: ${ignored.join(", ")}`);
    if (jiraConfigured(s)) {
      void import("./queue").then(async ({ claimTicket }) => {
        for (const k of [main, ...others]) {
          await claimTicket(k)
            .then(({ steps, warnings }) =>
              this.store.log(main, "intake", warnings.length ? "error" : "info", `Claimed ${k} in Jira — ${[...steps, ...warnings.map((w) => `⚠ ${w}`)].join(" · ") || "already yours and In Progress"}`),
            )
            .catch((e) => this.store.log(main, "intake", "error", `Could not claim ${k} in Jira: ${(e as Error).message}`));
        }
      });
    }
    this.kick(main);
    return { ticket: this.mustTicket(main), ignored };
  }

  private kick(key: string) {
    if (this.loops.has(key)) return;
    if (isPaused()) {
      this.store.log(key, this.store.getTicket(key)?.currentStage ?? "intake", "info", "⏸ Ticket Pilot is paused — not starting; it resumes when it is switched back on");
      this.store.updateTicket(key, (x) => {
        if (x.status === "running" || x.status === "waiting") x.status = "cancelled";
      });
      const p = pauseState();
      if (!p.stopped?.includes(key)) savePauseState({ ...p, stopped: [...(p.stopped ?? []), key] });
      return;
    }
    const p = this.loop(key).finally(() => {
      this.loops.delete(key);
      this.controllers.delete(key);
    });
    this.loops.set(key, p);
  }

  private signal(key: string) {
    return this.controllers.get(key)?.signal;
  }

  private checkCancelled(key: string) {
    if (this.signal(key)?.aborted) throw new CancelledError();
  }

  private async sleep(key: string, ms: number) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakers.delete(key);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakers.set(key, done);
    });
    this.checkCancelled(key);
  }

  /** Wake a polling stage early (e.g. after the user pressed Merge). */
  poke(key: string) {
    this.wakers.get(key)?.();
  }

  /** A pipeline loop is driving this ticket right now (for the watchdog). */
  isLooping(key: string) {
    return this.loops.has(key);
  }

  /**
   * A ticket blocked on someone else (reauth, monitor, external) sleeps inside its pipeline loop with status
   * "pending". When that loop is gone (dashboard restart, crash) nothing would ever check it again: start a loop —
   * the verify stage goes straight back into the blocked wait. Returns true when it started one.
   */
  ensureBlockedLoop(key: string, why: string): boolean {
    const t = this.store.getTicket(key);
    if (!t?.blocker || this.loops.has(key) || isPaused() || isJiraDone(t.jira?.status)) return false;
    if (t.status !== "pending" && t.status !== "waiting" && t.status !== "running") return false;
    // The wait lives in the verify stage: it must still be open for the loop to get there.
    if (t.stages.verify.status === "done" || t.stages.verify.status === "skipped") return false;
    this.store.log(key, "verify", "info", `⏰ Blocked on ${t.blocker.waitingFor} but no loop was checking it — resuming the checks (${why})`);
    this.kick(key);
    return true;
  }

  /** Every blocked ticket with no loop gets one back (boot and the watchdog call this). */
  ensureBlockedLoops(why: string) {
    for (const t of this.store.listTickets()) if (t.blocker) this.ensureBlockedLoop(t.key, why);
  }

  /** Lazily created maps: fields added after the long-lived instance was built do not exist on it (hot reload). */
  private bag<T>(name: string): Map<string, T> {
    const self = this as unknown as Record<string, Map<string, T> | undefined>;
    return (self[`__${name}`] ??= new Map<string, T>());
  }

  private async loop(key: string) {
    const ctl = new AbortController();
    this.controllers.set(key, ctl);
    try {
      for (;;) {
        const t = this.store.getTicket(key);
        if (!t) return;
        // Closed in Jira while the pipeline was still going: resolved, nothing more to run.
        if (isJiraDone(t.jira?.status) && !t.workOnDone && STAGES.some((s) => t.stages[s].status !== "done" && t.stages[s].status !== "skipped")) {
          this.closeAsResolved(key);
          return;
        }
        const next = STAGES.find((s) => t.stages[s].status !== "done" && t.stages[s].status !== "skipped");
        if (!next) {
          const status = this.settleFinished(key);
          if (status === "done") {
            this.store.log(key, "verify", "result", `🎉 Ticket resolved end to end — Jira is ${t.jira?.status ?? "Done"}`);
            void this.proposeLearning(key);
          }
          else this.store.log(key, "verify", "info", `Pipeline finished — pending until the Jira ticket is Done (now: ${t.jira?.status ?? "unknown"})`);
          return;
        }
        if (t.stages[next].status === "failed") {
          // A stage that failed earlier (before a restart, or before recovery cards existed): propose the way out —
          // unless you already chose to leave it failed.
          if (t.stages[next].summary !== LEFT_FAILED && (await this.recover(key, next, t.stages[next].error ?? "The stage failed"))) continue;
          this.store.updateTicket(key, (x) => (x.status = "failed"));
          return;
        }
        this.store.setStage(key, next, { status: "running" });
        this.store.updateTicket(key, (x) => (x.status = "running"));
        let outcome: Outcome;
        try {
          // Tickets started together set up one after another, in the order they were added.
          if (SETUP_STAGES.includes(next)) {
            if (this.setupWaiting > 0) this.store.log(key, next, "info", `⏳ Queued behind ${this.setupWaiting} ticket(s) that are setting up — starting in order`);
            this.setupWaiting++;
            outcome = await this.setupQueue(async () => {
              this.setupWaiting--;
              this.checkCancelled(key);
              return this.runStage(key, next);
            });
          } else outcome = await this.runStage(key, next);
        } catch (e) {
          if (e instanceof CancelledError || ctl.signal.aborted) throw new CancelledError();
          const msg = (e as Error).message;
          this.store.setStage(key, next, { status: "failed", error: msg });
          this.store.updateTicket(key, (x) => (x.status = "failed"));
          this.store.log(key, next, "error", `Stage failed: ${msg}`);
          if (e instanceof PausedError) return;
          // Never just red: propose the best way out and wait for your OK.
          if (await this.recover(key, next, msg)) continue;
          return;
        }
        this.checkCancelled(key);
        if (outcome.type === "done" || outcome.type === "skipped") {
          this.store.setStage(key, next, { status: outcome.type, summary: outcome.summary ?? this.store.getTicket(key)!.stages[next].summary });
        } else if (outcome.type === "goto") {
          this.store.updateTicket(key, (x) => {
            if (outcome.summary) x.stages[next].summary = outcome.summary;
            for (const s of outcome.reset) x.stages[s] = { id: s, status: "pending", summary: x.stages[s].summary };
          });
        } else if (outcome.type === "finish") {
          this.store.setStage(key, next, { status: "done", summary: outcome.summary });
          this.store.updateTicket(key, (x) => {
            for (const s of STAGES) if (x.stages[s].status === "pending") x.stages[s] = { id: s, status: "skipped", summary: "Not needed" };
          });
        }
      }
    } catch (e) {
      if (!(e instanceof CancelledError)) throw e;
      this.store.updateTicket(key, (x) => {
        x.status = "cancelled";
        const st = x.stages[x.currentStage];
        if (st.status === "running" || st.status === "waiting") st.status = "pending";
      });
      this.store.log(key, this.store.getTicket(key)!.currentStage, "info", "Pipeline stopped from the dashboard");
    }
  }

  /** Global stop: every pipeline loop and Claude session ends. Returns the tickets to bring back on resume. */
  async pauseAll(): Promise<string[]> {
    const keys = [...this.loops.keys()];
    await Promise.all(
      keys.map(async (k) => {
        await this.stopLoop(k);
        this.store.log(k, this.store.getTicket(k)?.currentStage ?? "intake", "info", "⏸ Ticket Pilot paused — stopped here, it resumes when it is switched back on");
      }),
    );
    await Promise.all(this.agent.activeKeys().map((k) => this.agent.interrupt(k)));
    return keys.filter((k) => this.store.getTicket(k));
  }

  /** Back on: the tickets the pause stopped pick up where they were, and Jira / master catch up. */
  resumeAll(keys: string[]) {
    for (const k of keys) {
      const t = this.store.getTicket(k);
      if (!t || t.status !== "cancelled") continue;
      this.store.log(k, t.currentStage, "info", "▶ Ticket Pilot back on — resuming");
      this.resume(k);
      // The pause cancelled the ticket's cards: an unposted comment proposal comes back (unless you put it off).
      const d = t.noticeDraft;
      const posted = t.customerNotice?.postedAt && t.customerNotice.postedAt >= (d?.createdAt ?? "");
      if (d && !posted && !this.noticeCards.has(k)) void this.raiseNoticeCard(k);
    }
    void this.pollJira();
    void this.syncBase();
    this.restoreJiraCards();
  }

  private async stopLoop(key: string) {
    this.controllers.get(key)?.abort();
    this.poke(key);
    await this.agent.interrupt(key);
    this.interactions.cancelForTicket(key);
    await this.loops.get(key);
  }

  // ------------------------------------------------------------------ user actions

  /** Mark the ticket proactive / login error (null = back to what is detected). A ticket waiting in verify re-checks. */
  setFlags(key: string, f: { proactive?: boolean | null; loginError?: boolean | null }) {
    this.store.updateTicket(key, (x) => {
      const cur = { ...(x.flags ?? {}) };
      for (const k of ["proactive", "loginError"] as const) {
        if (f[k] === null) delete cur[k];
        else if (typeof f[k] === "boolean") cur[k] = f[k];
      }
      x.flags = cur;
    });
    const t = this.mustTicket(key);
    const flags = ticketFlags(t);
    this.store.log(key, t.currentStage, "info", `Flags: proactive ${flags.proactive ? "yes" : "no"} · login error ${flags.loginError ? "yes" : "no"}`);
    // Waiting on a reauth or an external party in verify: re-evaluate with the new flags (it may switch to watching tasks).
    if (t.currentStage === "verify" && t.blocker && t.blocker.kind !== "monitor" && flags.proactive && flags.loginError && t.pr?.merged) {
      this.store.updateTicket(key, (x) => (x.blocker = undefined));
      this.poke(key);
    }
  }

  async cancel(key: string) {
    await this.stopLoop(key);
    this.store.updateTicket(key, (x) => (x.status = "cancelled"));
  }

  /**
   * Bring a failed / stopped ticket back. Before re-running a code stage (fix, test, PR) it checks that the work
   * still makes sense: a fix already on the base branch is not rewritten, and a ticket that waits on the customer
   * with nothing new in Jira stays put unless you resume it by hand (`manual`).
   */
  resume(key: string, opts: { manual?: boolean } = {}) {
    void (async () => {
      let go = true;
      try {
        go = await this.guardResume(key, opts.manual === true);
      } catch (e) {
        this.store.log(key, this.mustTicket(key).currentStage, "error", `Resume check failed (resuming anyway): ${(e as Error).message}`);
      }
      if (!go) return;
      this.store.updateTicket(key, (x) => {
        if (isJiraDone(x.jira?.status)) x.workOnDone ??= new Date().toISOString();
        x.status = "running";
        for (const s of STAGES) if (x.stages[s].status === "failed") x.stages[s].status = "pending";
      });
      this.kick(key);
    })();
  }

  /**
   * A stage failed: pick the ways out that make sense for that stage and error, recommend the best one, and wait for
   * your choice on a card. Returns true when the loop should go on (the stage was reset, skipped or adopted), false
   * when the ticket stays failed.
   */
  private async recover(key: string, stage: StageId, error: string): Promise<boolean> {
    type Opt = { id: string; label: string; description?: string; variant?: "default" | "destructive" | "outline" };
    const opts: Opt[] = [];
    let best = "retry";
    let why = "";
    const transient = /fetch failed|timed? ?out|aborted due to timeout|ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up|5\d\d\b|overloaded|server_error|went to sleep|cannot lock ref|index\.lock|is not running|Interrupted by a dashboard restart|rate limit|GitHub (502|503|504)/i;
    const noResult = /did not return|structured result|no JSON|without a result/i;
    const codeStage = stage === "fix" || stage === "test" || stage === "pr";

    const merged = codeStage ? await this.mergedFix(key).catch(() => undefined) : undefined;
    // Transient errors (network, lock, restart, API hiccup) are what you always retried: do it on our own first —
    // three tries with a growing wait — and only then ask.
    if (!merged && transient.test(error)) {
      const tries = this.bag<{ stage: StageId; n: number; at: number }>("autoRetries");
      const prev = tries.get(key);
      const n = prev && prev.stage === stage && Date.now() - prev.at < 3 * 3_600_000 ? prev.n : 0;
      if (n < 3) {
        const waitS = [60, 180, 600][n];
        tries.set(key, { stage, n: n + 1, at: Date.now() });
        this.store.setStage(key, stage, { status: "waiting", error, summary: `Transient error — retrying on its own in ${Math.round(waitS / 60)} min (try ${n + 1}/3)` });
        this.store.updateTicket(key, (x) => (x.status = "waiting"));
        this.store.log(key, stage, "info", `🔁 ${STAGE_LABELS[stage].title} failed with a transient error — retrying on its own in ${Math.round(waitS / 60)} min (try ${n + 1}/3): ${error.slice(0, 200)}`);
        await this.sleep(key, waitS * 1000);
        this.store.updateTicket(key, (x) => {
          x.stages[stage] = { id: stage, status: "pending", summary: x.stages[stage].summary };
          x.status = "running";
        });
        return true;
      }
    }
    if (merged) {
      opts.push({ id: "merged", label: "Use the fix already on master", description: `${merged.line} — mark fix / test / PR done and go on with the production checks` });
      best = "merged";
      why = `The fix of ${key} is already on ${getSettings().github.baseBranch} (${merged.line}); redoing the code would only open a duplicate PR.`;
    }
    opts.push({ id: "retry", label: `Retry ${STAGE_LABELS[stage].title}`, description: AGENT_STAGES.includes(stage) ? "Same Claude session: it keeps what it already knows" : "Run the stage again" });
    if (AGENT_STAGES.includes(stage)) opts.push({ id: "fresh", label: `Retry ${STAGE_LABELS[stage].title} in a new session`, description: "A clean Claude session (the previous one may be stuck or out of context)" });
    if (stage === "test") {
      opts.push({ id: "back-fix", label: "Back to the fix", description: "Claude reworks the fix with this failure as feedback" });
      opts.push({ id: "skip", label: "Skip the local test and open the PR", description: "The review and the production check still verify it" });
    }
    if (stage === "fix") opts.push({ id: "back-triage", label: "Back to the triage", description: "Re-read the problem: the proposed fix may be the wrong one" });
    if (["refresh", "verify", "codex"].includes(stage)) opts.push({ id: "skip", label: `Skip ${STAGE_LABELS[stage].title}`, description: "Go on without it" });
    opts.push({ id: "stop", label: "Leave it failed", description: "Nothing runs until you act on the ticket", variant: "outline" });

    if (!merged) {
      if (transient.test(error)) {
        best = "retry";
        why = "The error looks transient (network, lock, restart or API hiccup): running the stage again is the cheapest fix.";
      } else if (noResult.test(error) && AGENT_STAGES.includes(stage)) {
        best = "fresh";
        why = "Claude finished without the result block even after being asked for it: its session is likely stuck or out of context, a new one usually answers.";
      } else if (/outside the driver/i.test(error)) {
        best = "back-triage";
        why = "The fix only touched files outside the driver: the approach needs rethinking, not another attempt at the same one.";
        if (!opts.some((o) => o.id === "back-triage")) opts.splice(opts.length - 1, 0, { id: "back-triage", label: "Back to the triage", description: "Re-read the problem: the proposed fix may be the wrong one" });
      } else if (/without committing anything/i.test(error)) {
        best = "fresh";
        why = "Claude ended without a commit: a clean session with the triage usually gets to the change.";
      } else if (stage === "test") {
        best = "back-fix";
        why = "The local test failed: the fix most likely needs another pass with this failure as feedback.";
      } else {
        best = AGENT_STAGES.includes(stage) ? "fresh" : "retry";
        why = "No known pattern for this error: retrying is the safest first step.";
      }
    }
    const recommended = opts.some((o) => o.id === best) ? best : "retry";
    opts.sort((a, z) => Number(z.id === recommended) - Number(a.id === recommended));

    this.store.setStage(key, stage, { status: "failed", error, summary: `Failed — proposed: ${opts.find((o) => o.id === recommended)?.label}` });
    // Needs attention (its own tab), with the recovery card as the way out.
    this.store.updateTicket(key, (x) => (x.status = "failed"));
    this.store.log(key, stage, "info", `🛟 ${STAGE_LABELS[stage].title} failed — proposing: ${opts.find((o) => o.id === recommended)?.label}. ${why}`);
    const res = await this.interactions.ask(
      {
        ticketKey: key,
        stage,
        kind: "decision",
        title: `${key}: ${STAGE_LABELS[stage].title} failed — how do we go on?`,
        description: `${error.slice(0, 600)}\n\nRecommended: ${opts.find((o) => o.id === recommended)?.label}. ${why}`,
        options: opts,
        recommended,
      },
      this.signal(key),
    );
    this.checkCancelled(key);
    if (!res || res.kind !== "decision") throw new CancelledError();
    const choice = res.optionId;
    this.store.log(key, stage, "user", `Recovery: ${opts.find((o) => o.id === choice)?.label ?? choice}${res.note ? ` — ${res.note}` : ""}`);
    const reset = (from: StageId) =>
      this.store.updateTicket(key, (x) => {
        for (const st of STAGES.slice(STAGES.indexOf(from))) x.stages[st] = { id: st, status: "pending", summary: x.stages[st].summary };
        x.status = "running";
      });
    switch (choice) {
      case "merged":
        if (merged) this.adoptMergedFix(key, merged);
        this.store.updateTicket(key, (x) => (x.status = "running"));
        return true;
      case "fresh":
        this.store.updateTicket(key, (x) => (x.agent.sessionId = undefined));
        reset(stage);
        return true;
      case "retry":
        reset(stage);
        return true;
      case "back-fix":
        this.store.updateTicket(key, (x) => (x.testIterations = 0));
        reset("fix");
        return true;
      case "back-triage":
        reset("triage");
        return true;
      case "skip":
        this.store.setStage(key, stage, { status: "skipped", error: undefined, summary: `Skipped by you after it failed: ${error.slice(0, 160)}` });
        this.store.updateTicket(key, (x) => (x.status = "running"));
        return true;
      default:
        this.store.setStage(key, stage, { status: "failed", error, summary: LEFT_FAILED });
        this.store.updateTicket(key, (x) => (x.status = "failed"));
        return false;
    }
  }

  /** A commit of this ticket already on the base branch (in the driver folder), when the ticket has no PR of its own. */
  private async mergedFix(key: string): Promise<{ line: string; pull?: gh.GhPull } | undefined> {
    const t = this.mustTicket(key);
    if (t.pr?.number || !t.workspace?.path) return undefined;
    const s = getSettings();
    const base = s.github.baseBranch;
    const dir = P.driverDir(t);
    const wt = t.workspace.path;
    await git(wt, ["fetch", "-q", "origin", base], 300_000).catch(() => undefined);
    // A reopened ticket: commits of earlier passes are the fix that did not work, not this pass's.
    const since = t.rounds?.length && t.roundStartedAt ? [`--since=${t.roundStartedAt}`] : [];
    const merged = (await git(wt, ["log", `origin/${base}`, "--format=%h %s", ...since, "--fixed-strings", `--grep=${key}`, ...(dir ? ["--", dir] : [])]).catch(() => ""))
      .split("\n")
      .filter(Boolean);
    if (!merged.length) return undefined;
    // The squash commit carries "(#123)"; the driver-folder commit may be an earlier, un-numbered one.
    const all = (await git(wt, ["log", `origin/${base}`, "--format=%s", ...since, "--fixed-strings", `--grep=${key}`]).catch(() => "")).split("\n");
    const n = [...merged, ...all].map((l) => /\(#(\d+)\)\s*$/.exec(l)?.[1]).find(Boolean);
    const pull = n ? await gh.getPull(s, Number(n)).catch(() => undefined) : undefined;
    return { line: merged[0], pull: pull?.merged ? pull : undefined };
  }

  /** Take a fix already merged on the base branch as this ticket's: code stages done, production checks next. */
  private adoptMergedFix(key: string, merged: { line: string; pull?: gh.GhPull }) {
    if (merged.pull) this.recordPull(key, merged.pull);
    const summary = `Already on ${getSettings().github.baseBranch}: ${merged.line}`;
    this.store.updateTicket(key, (x) => {
      for (const st of ["fix", "test", "pr", "codex", "merge"] as StageId[])
        if (x.stages[st].status !== "done" && x.stages[st].status !== "skipped") x.stages[st] = { id: st, status: "done", summary };
    });
  }

  private async guardResume(key: string, manual: boolean): Promise<boolean> {
    const CODE_STAGES: StageId[] = ["fix", "test", "pr"];
    const t = this.mustTicket(key);
    const next = STAGES.find((s) => t.stages[s].status !== "done" && t.stages[s].status !== "skipped");
    if (!next || !CODE_STAGES.includes(next)) return true;
    const s = getSettings();
    const base = s.github.baseBranch;

    // 1. The fix already reached the base branch (merged by hand, or by an earlier run): never write it again.
    const merged = await this.mergedFix(key);
    if (merged) {
      this.adoptMergedFix(key, merged);
      this.store.log(key, next, "info", `↷ The fix for ${key} is already on ${base} (${merged.line}): not re-running fix/test/PR; going on with the production checks`);
      return true;
    }

    // 2. Waiting on the customer (or finance) and nothing new since the stage stopped: there is nothing to act on.
    if (!manual && profileRegex(project().jira.statuses.waitingOnOthers).test(t.jira?.status ?? "")) {
      const st = t.stages[next];
      const since = Date.parse(st.endedAt ?? st.startedAt ?? t.updatedAt);
      const fresh = (t.jira?.comments ?? []).some((c) => c.accountType !== "app" && Date.parse(c.created) > since);
      if (!fresh) {
        this.store.log(key, next, "info", `⏸ Not resuming ${next}: Jira is "${t.jira?.status}" with no new comment since ${new Date(since).toISOString().slice(0, 16)}. It picks up when the ticket moves or someone comments; Resume on the card forces it.`);
        return false;
      }
    }
    return true;
  }

  async rerunFrom(key: string, stage: StageId) {
    await this.stopLoop(key);
    const idx = STAGES.indexOf(stage);
    this.store.updateTicket(key, (x) => {
      if (isJiraDone(x.jira?.status)) x.workOnDone ??= new Date().toISOString();
      x.status = "running";
      for (const s of STAGES.slice(idx)) x.stages[s] = { id: s, status: "pending" };
      if (idx <= STAGES.indexOf("test")) x.testIterations = 0;
      x.finishedAt = undefined;
      x.resolvedAt = undefined;
    });
    this.kick(key);
  }

  /**
   * Reopen a finished or stopped ticket: keep what this pass did as a round, then run the whole pipeline again from
   * Jira — new comments, fresh production context, and a fresh Claude session briefed on the previous passes.
   */
  /** What the current pass did, kept as a round when a new pass starts. */
  private snapshotRound(t: Ticket): TicketRound {
    const now = new Date().toISOString();
    const prClosed = Boolean(t.pr?.merged || /closed/i.test(t.pr?.state ?? ""));
    return {
      n: (t.rounds?.length ?? 0) + 1,
      startedAt: t.roundStartedAt ?? t.createdAt,
      endedAt: t.finishedAt || STAGES.map((s) => t.stages[s].endedAt ?? "").sort().pop() || now,
      status: t.status,
      jiraStatus: t.jira?.status,
      note: t.reopenNote,
      triage: t.triage && { summary: t.triage.summary, rootCause: t.triage.rootCause, proposedFix: t.triage.proposedFix, needsCodeChange: t.triage.needsCodeChange },
      pr: t.pr && (t.pr.number || prClosed) ? { number: t.pr.number, url: t.pr.url, branch: t.pr.branch, merged: prClosed } : undefined,
      verify: t.stages.verify.status === "done" ? t.stages.verify.summary : undefined,
      notice: t.customerNotice?.status === "posted" ? { text: t.customerNotice.text, postedAt: t.customerNotice.postedAt } : undefined,
    };
  }

  async reopen(key: string, note = "") {
    await this.stopLoop(key);
    const t = this.mustTicket(key);
    const now = new Date().toISOString();
    const prClosed = Boolean(t.pr?.merged || /closed/i.test(t.pr?.state ?? ""));
    const round = this.snapshotRound(t);
    if (!round.endedAt) round.endedAt = now;
    const card = this.noticeCards.get(key);
    if (card) {
      this.noticeCards.delete(key);
      this.interactions.cancel(card);
    }
    this.store.updateTicket(key, (x) => {
      x.rounds = [...(x.rounds ?? []), round];
      x.roundStartedAt = now;
      x.reopenNote = note.trim() || undefined;
      x.workOnDone = isJiraDone(x.jira?.status) ? now : undefined;
      x.status = "running";
      x.currentStage = "intake";
      for (const s of STAGES) x.stages[s] = { id: s, status: "pending" };
      x.testIterations = 0;
      x.finishedAt = undefined;
      x.resolvedAt = undefined;
      x.triage = undefined;
      x.fix = undefined;
      x.test = undefined;
      x.deploy = undefined;
      x.refresh = undefined;
      x.verify = undefined;
      x.prodReviews = undefined;
      x.blocker = undefined;
      x.noticeDraft = undefined;
      // A merged / closed PR belongs to the previous pass: the workspace stage cuts a new branch for this one.
      if (prClosed) {
        x.pr = undefined;
        x.codex = undefined;
      }
      if (x.jira) {
        x.jira.unread = 0;
        for (const c of x.jira.comments) c.isNew = false;
        x.jira.reopenedAt = now;
      }
      x.pendingNotes = undefined;
      // A fresh session: the previous passes reach Claude as a summary in the triage prompt, not as a huge transcript.
      x.agent.sessionId = undefined;
      x.agent.running = this.agent.isRunning(key);
    });
    this.store.log(key, "intake", "info", `🔁 Reopened — pass ${round.n + 1}. Re-reading Jira and running the whole flow again${note.trim() ? ` · note: ${note.trim()}` : ""}`);
    this.kick(key);
  }

  /**
   * Ship the commits already on the worktree's branch (made in chat or by hand): a new pass that opens a PR for them
   * and continues PR → Codex → merge → deploy → refresh → production check, without a new triage or fix.
   */
  async ship(key: string, opts: { title?: string; body?: string; note?: string } = {}) {
    const s = getSettings();
    const t = this.mustTicket(key);
    if (!t.workspace) throw new Error("No worktree for this ticket");
    const branch = await git(t.workspace.path, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const commits = await commitsAhead(t.workspace.path, s.github.baseBranch);
    if (!commits.length) throw new Error(`${branch} has no commits ahead of ${s.github.baseBranch}: nothing to ship`);
    if (await isDirty(t.workspace.path)) throw new Error("The worktree has uncommitted changes: commit or discard them first");
    const files = await changedFiles(t.workspace.path, s.github.baseBranch);
    await this.stopLoop(key);
    const now = new Date().toISOString();
    const round = this.snapshotRound(this.mustTicket(key));
    const card = this.noticeCards.get(key);
    if (card) {
      this.noticeCards.delete(key);
      this.interactions.cancel(card);
    }
    if (opts.body?.trim()) {
      fs.mkdirSync(ticketDir(key), { recursive: true });
      fs.writeFileSync(path.join(ticketDir(key), "pr-body.md"), opts.body.trim() + "\n");
    }
    const ships = ["pr", "codex", "merge", "deploy", "refresh", "verify"] as StageId[];
    this.store.updateTicket(key, (x) => {
      x.rounds = [...(x.rounds ?? []), round];
      x.roundStartedAt = now;
      x.reopenNote = opts.note?.trim() || undefined;
      x.status = "running";
      x.currentStage = "pr";
      for (const st of ships) x.stages[st] = { id: st, status: "pending" };
      x.stages.fix = { ...x.stages.fix, status: "done", summary: `${commits.length} commit(s) on ${branch}: ${commits[0]}` };
      x.workspace = { ...x.workspace!, branch };
      // The previous PR belongs to the previous pass; this branch gets its own.
      x.pr = { branch, compareUrl: `https://github.com/${s.github.owner}/${s.github.repo}/compare/${s.github.baseBranch}...${encodeURIComponent(branch)}?expand=1` };
      x.fix = { summary: commits.join("\n"), filesChanged: files, commits, prTitle: opts.title?.trim() || commits[0].replace(/^\w+ /, "") };
      x.codex = undefined;
      x.deploy = undefined;
      x.refresh = undefined;
      x.verify = undefined;
      x.prodReviews = undefined;
      x.blocker = undefined;
      x.noticeDraft = undefined;
      x.finishedAt = undefined;
      x.resolvedAt = undefined;
      x.agent.running = this.agent.isRunning(key);
    });
    this.store.log(key, "pr", "info", `🚢 Shipping ${commits.length} commit(s) on ${branch} — pass ${round.n + 1} continues from the PR`);
    this.kick(key);
  }

  // ------------------------------------------------------------------ keeping up with the base branch

  private baseSha?: string;
  private baseSyncing = false;

  /**
   * Run every few minutes and after each merge: fetch the base branch; when it moved (any merge, ours or a
   * teammate's) fast-forward the main checkout, and bring it into every open PR branch it now conflicts with.
   */
  async syncBase(reason = "") {
    if (this.baseSyncing || isPaused()) return;
    this.baseSyncing = true;
    try {
      const s = getSettings();
      const base = s.github.baseBranch;
      await git(s.repoPath, ["fetch", "-q", "origin", base], 300_000);
      const sha = await git(s.repoPath, ["rev-parse", `origin/${base}`]);
      const moved = sha !== this.baseSha;
      this.baseSha = sha;
      if (moved) await this.pullMainCheckout();
      for (const t of this.store.listTickets()) {
        if (t.workspace && t.pr?.number && !t.pr.merged && !/closed/i.test(t.pr.state ?? "")) {
          // GitHub decides, not the dashboard's copy: a PR closed or merged outside the pipeline is left alone.
          const pull = await gh.getPull(s, t.pr.number).catch(() => undefined);
          if (!pull) continue;
          if (pull.state !== "open" || pull.merged) {
            this.recordPull(t.key, pull);
            continue;
          }
          await this.updateBranch(t.key, reason || `${base} moved (${sha.slice(0, 8)})`).catch((e) =>
            this.store.log(t.key, "merge", "error", `Could not bring ${base} into the branch: ${(e as Error).message}`),
          );
        }
      }
    } catch (e) {
      console.warn(`[ticket-pilot] base sync failed: ${(e as Error).message}`);
    } finally {
      this.baseSyncing = false;
    }
  }

  /** `git pull` of the main checkout (the one the local Docker stack runs): fast-forward only, never over local work. */
  private async pullMainCheckout() {
    const s = getSettings();
    const repo = s.repoPath;
    const base = s.github.baseBranch;
    const branch = await git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branch !== base) return console.info(`[ticket-pilot] main checkout is on ${branch}, not ${base}: not pulled`);
    if (await isDirty(repo)) return console.info("[ticket-pilot] main checkout has uncommitted changes: not pulled");
    const before = await headSha(repo);
    await git(repo, ["merge", "--ff-only", "-q", `origin/${base}`]);
    const after = await headSha(repo);
    if (before !== after) console.info(`[ticket-pilot] main checkout pulled: ${before.slice(0, 8)} → ${after.slice(0, 8)}`);
  }

  /**
   * Bring the base into a ticket's branch when it no longer merges cleanly: `git merge`, Claude resolves what git
   * cannot, then push. A branch that still merges cleanly is left alone (the merge queue handles being behind).
   */
  private async updateBranch(key: string, reason: string): Promise<boolean> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const wt = t.workspace!.path;
    const base = `origin/${s.github.baseBranch}`;
    const branch = await git(wt, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (t.pr?.branch && branch !== t.pr.branch) return false;
    const upToDate = await git(wt, ["merge-base", "--is-ancestor", base, "HEAD"]).then(() => true, () => false);
    if (upToDate) return false;
    const clean = await git(wt, ["merge-tree", "--write-tree", "HEAD", base]).then(() => true, () => false);
    if (clean) return false;
    if (this.agent.isRunning(key)) return false; // Claude is on this worktree; the next sync retries
    if (await isDirty(wt)) {
      this.store.log(key, "merge", "error", `${s.github.baseBranch} now conflicts with ${branch}, but the worktree has uncommitted changes: not merging`);
      return false;
    }
    this.store.log(key, "merge", "info", `🔄 ${reason} — ${s.github.baseBranch} now conflicts with ${branch}: merging it in`);
    await git(wt, ["merge", "--no-edit", base]).catch(() => undefined);
    const conflicted = (await git(wt, ["diff", "--name-only", "--diff-filter=U"])).split("\n").filter(Boolean);
    if (conflicted.length) {
      const res = await this.agent.run({
        key,
        stage: "merge",
        prompt: P.resolveConflictsPrompt(this.mustTicket(key), s.github.baseBranch, conflicted, reason),
        cwd: wt,
        resume: this.mustTicket(key).agent.sessionId,
        requireJson: true,
      });
      const merging = await git(wt, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(() => true, () => false);
      const left = (await git(wt, ["diff", "--name-only", "--diff-filter=U"])).split("\n").filter(Boolean);
      if (merging || left.length || res.json?.resolved === false) {
        if (merging) await git(wt, ["merge", "--abort"]).catch(() => undefined);
        this.store.log(key, "merge", "error", `Conflicts with ${s.github.baseBranch} not resolved${res.json?.summary ? `: ${res.json.summary}` : ""} — the PR still needs them fixed`);
        return false;
      }
      this.store.log(key, "merge", "info", `Conflicts resolved by Claude: ${String(res.json?.summary ?? conflicted.join(", "))}`);
    }
    if (t.pr?.number) {
      await pushBranch(wt, branch);
      this.store.log(key, "merge", "info", `Pushed ${branch} with ${s.github.baseBranch} merged in — the PR has no conflicts now`);
      this.poke(key);
    }
    return true;
  }

  /** A follow-up worked in chat is finished for now: back to "on hold" until Jira moves or it is reopened. */
  hold(key: string) {
    this.store.updateTicket(key, (x) => (x.heldAt = new Date().toISOString()));
    this.store.log(key, "chat", "info", "Put back on hold from the dashboard");
  }

  /** Tickets worked in chat before `agent.chatAt` existed: take it from the last chat message in the log. */
  backfillChatAt() {
    for (const t of this.store.listTickets()) {
      if (t.agent.chatAt) continue;
      const last = this.store
        .readLog(t.key)
        .filter((e) => e.stage === "chat" && e.kind === "user")
        .pop();
      if (last) this.store.updateTicket(t.key, (x) => (x.agent.chatAt = last.ts));
    }
  }

  async skip(key: string, stage: StageId) {
    await this.stopLoop(key);
    this.store.updateTicket(key, (x) => {
      x.status = "running";
      x.stages[stage] = { ...x.stages[stage], status: "skipped", summary: "Skipped from the dashboard", endedAt: new Date().toISOString() };
    });
    this.kick(key);
  }

  async forceProductionRefresh(key: string) {
    await this.stopLoop(key);
    this.forceRefresh.add(key);
    this.store.updateTicket(key, (x) => {
      x.status = "running";
      x.stages.refresh = { id: "refresh", status: "pending" };
      x.stages.verify = { id: "verify", status: "pending" };
    });
    this.kick(key);
  }

  async merge(key: string) {
    const s = getSettings();
    const t = this.mustTicket(key);
    if (!t.pr?.number) throw new Error("There is no pull request to merge");
    const status = await gh.prStatus(s, t.pr.number);
    if (status.repoHasMergeQueue) {
      if (status.inQueue) return { merged: false, message: "Already in the merge queue" };
      const entry = await gh.enqueuePull(s, status.id);
      const message = `Added to the merge queue${entry?.position ? ` (position ${entry.position})` : ""}`;
      this.store.log(key, "merge", "info", message);
      this.poke(key);
      return { merged: false, message };
    }
    const res = await gh.mergePull(s, t.pr.number, t.pr.headSha);
    this.store.log(key, "merge", "info", `Merge requested: ${res.message}`);
    this.poke(key);
    return res;
  }

  /**
   * Re-run a ticket against what GitHub and production say now: failed or stopped
   * tickets resume (each stage fast-forwards when its work is already done), and
   * waiting ones re-check immediately.
   */
  sync(key: string) {
    const t = this.mustTicket(key);
    if (t.status !== "done" && isJiraDone(t.jira?.status) && !t.workOnDone) {
      void this.resolveFromJira(key);
      void this.syncJira(key);
    } else if (t.blocker) {
      this.store.updateTicket(key, (x) => x.blocker && (x.blocker.nextCheckAt = new Date().toISOString()));
      // No loop left to wake (restart, crash): start one — verify goes straight back to the blocked wait and checks now.
      if (!this.ensureBlockedLoop(key, "a re-check was asked for")) this.poke(key);
      void this.syncJira(key);
    } else if (t.status === "pending" || t.status === "done") void this.syncJira(key, { viaClaude: true });
    else if (t.status === "failed" || t.status === "cancelled") this.resume(key);
    else this.poke(key);
  }

  /** Pipeline over: Resolved only when Jira is Done, otherwise pending (waiting for the customer / for Jira to close). */
  private settleFinished(key: string): "done" | "pending" | undefined {
    const t = this.mustTicket(key);
    const finished = STAGES.every((s) => t.stages[s].status === "done" || t.stages[s].status === "skipped");
    if (!finished) return undefined;
    const status = isJiraDone(t.jira?.status) ? "done" : "pending";
    const lastEnd = STAGES.map((s) => t.stages[s].endedAt ?? "").sort().pop() || new Date().toISOString();
    if (t.status !== status || !t.finishedAt || (status === "done" && !t.resolvedAt)) {
      this.store.updateTicket(key, (x) => {
        x.status = status;
        x.finishedAt ??= lastEnd;
        if (status === "done") {
          x.resolvedAt ??= new Date(Math.max(Date.now() - 1, new Date(x.finishedAt).getTime())).toISOString();
          x.workOnDone = undefined;
        } else x.resolvedAt = undefined;
      });
    }
    return status;
  }

  /**
   * Jira is Done: the ticket is resolved whatever stage the pipeline is at. Every stage still open is closed as not
   * needed. Synchronous and idempotent; the caller stops the loop first (or is the loop).
   */
  private closeAsResolved(key: string) {
    const t = this.store.getTicket(key);
    if (!t || t.status === "done" || !isJiraDone(t.jira?.status) || t.workOnDone) return;
    const at = t.currentStage;
    const now = new Date().toISOString();
    this.store.updateTicket(key, (x) => {
      for (const s of STAGES) {
        const st = x.stages[s];
        if (st.status !== "done" && st.status !== "skipped") x.stages[s] = { id: s, status: "skipped", startedAt: st.startedAt, endedAt: st.startedAt ? now : undefined, summary: `Not needed — the ticket is ${t.jira?.status ?? "Done"} in Jira` };
      }
      x.status = "done";
      x.agent.running = this.agent.isRunning(key);
      x.blocker = undefined;
      x.stall = undefined;
      x.finishedAt ??= now;
      x.resolvedAt ??= now;
    });
    const card = this.noticeCards.get(key);
    if (card) {
      this.noticeCards.delete(key);
      this.interactions.cancel(card);
    }
    this.store.log(key, "verify", "result", `🎉 Jira is ${t.jira?.status ?? "Done"} — ticket resolved (the pipeline was at ${STAGE_LABELS[at]?.title ?? at})`);
    void this.proposeLearning(key);
  }

  /** Done in Jira while something may still be running: stop it, then resolve. */
  private async resolveFromJira(key: string) {
    const busy = this.bag<boolean>("resolvingFromJira");
    if (busy.get(key)) return;
    busy.set(key, true);
    try {
      if (this.loops.has(key) || this.agent.isRunning(key)) await this.stopLoop(key);
      this.closeAsResolved(key);
    } finally {
      busy.delete(key);
    }
  }

  // ------------------------------------------------------------------ Jira sync

  private jiraBusy = new Set<string>();
  /** accountId behind the Jira token: your own comments are not news. */
  private jiraMe?: string;
  private jiraCards = new Map<string, string>();
  private lastJiraSync = new Map<string, number>();

  /**
   * Bring a ticket in line with Jira: status, resolution and new comments. With an API token it is a
   * cheap REST call; without one Claude reads it through the Atlassian connector (light model), which
   * the scheduler only does every `claudeSyncMinutes` and the dashboard on demand.
   */
  async syncJira(key: string, opts: { viaClaude?: boolean } = {}) {
    if (this.jiraBusy.has(key) || !this.store.getTicket(key)) return;
    this.jiraBusy.add(key);
    try {
      const s = getSettings();
      let update: JiraUpdate | undefined;
      if (jiraConfigured(s)) {
        update = await fetchJiraUpdate(s, key);
        this.jiraMe ??= await jiraMyself(s).then((m) => m.accountId).catch(() => undefined);
      }
      else if (opts.viaClaude) {
        if (this.agent.isRunning(key)) return; // never interrupt real work for a status check
        const t = this.mustTicket(key);
        const since = t.jira?.comments.map((c) => c.created).sort().pop();
        const keepSession = t.agent.sessionId;
        const res = await this.agent.run({ key, stage: "chat", prompt: P.jiraUpdatePrompt(key, s, since), cwd: s.repoPath, requireJson: true, model: s.jira.claudeSyncModel || undefined });
        this.store.updateTicket(key, (x) => (x.agent.sessionId = keepSession));
        const j = res.json;
        if (!j) throw new Error("Claude did not return the Jira state");
        update = {
          status: j.status ? String(j.status) : undefined,
          resolvedAt: typeof j.resolvedAt === "string" && !Number.isNaN(Date.parse(j.resolvedAt)) ? j.resolvedAt : undefined,
          comments: Array.isArray(j.comments) ? (j.comments as JiraComment[]).filter((c) => c?.body) : [],
          partial: Boolean(since),
        };
      } else return;
      this.lastJiraSync.set(key, Date.now());
      this.applyJiraUpdate(key, update);
    } catch (e) {
      this.store.log(key, "intake", "error", `Jira sync failed: ${(e as Error).message}`);
    } finally {
      this.jiraBusy.delete(key);
    }
  }

  /** Merge a Jira update into the ticket and react: reopened, Done, new comments. */
  applyJiraUpdate(key: string, u: JiraUpdate) {
    const t = this.mustTicket(key);
    if (!t.jira) return;
    const before = t.jira.status;
    const wasDone = isJiraDone(before) || t.status === "done";
    const known = t.jira.comments;
    const isKnown = (c: JiraComment) => known.some((e) => sameComment(e, c));
    // The customer notice we posted ourselves is not news.
    const n = t.customerNotice;
    const ownId = n?.commentId ?? n?.commentUrl?.match(/focusedCommentId=(\d+)|comment-(\d+)/)?.slice(1).find(Boolean);
    const postedAt = n?.postedAt ? new Date(n.postedAt).getTime() : undefined;
    const isOwn = (c: JiraComment) =>
      (ownId && c.id === ownId) ||
      (postedAt !== undefined && Math.abs(new Date(c.created).getTime() - postedAt) < 10 * 60_000 && /reauth/i.test(c.body) && n?.status === "posted");
    const incoming = u.comments.filter((c) => !isKnown(c)).sort((a, b) => a.created.localeCompare(b.created));
    // Stored but not news: our own comments (the customer notice, anything posted with the token) and bots.
    const quiet = (c: JiraComment) => isOwn(c) || (this.jiraMe !== undefined && c.accountId === this.jiraMe) || isBot(c);
    const fresh = incoming.filter((c) => !quiet(c));
    const silent = incoming.filter(quiet);
    // Comments read earlier without an id (Claude intake) get their Jira id now, instead of a duplicate.
    this.store.updateTicket(key, (x) => {
      for (const e of x.jira!.comments) if (!e.id) e.id = u.comments.find((c) => c.id && sameComment(e, c))?.id;
      x.jira!.comments.push(...silent.map((c) => ({ ...c, isNew: false })));
    });
    const status = u.status ?? before;
    const reopened = wasDone && Boolean(u.status) && !isJiraDone(u.status);

    this.store.updateTicket(key, (x) => {
      x.jira!.status = status;
      x.jira!.comments.push(...fresh.map((c) => ({ ...c, isNew: true })));
      x.jira!.unread = (x.jira!.unread ?? 0) + fresh.length;
      x.jiraCheckedAt = new Date().toISOString();
      if (isJiraDone(status) && u.resolvedAt) x.resolvedAt = new Date(u.resolvedAt).toISOString();
      if (reopened) {
        x.jira!.reopenedAt = new Date().toISOString();
        x.resolvedAt = undefined;
      }
      if (!isJiraDone(status)) x.workOnDone = undefined;
    });
    for (const c of fresh) this.store.log(key, "intake", "info", `💬 New Jira comment by ${c.author}: ${c.body.slice(0, 400)}`);
    if (status !== before) this.store.log(key, "intake", "info", `Jira status: ${before ?? "?"} → ${status}${reopened ? " — reopened" : ""}`);
    // A comment proposal you put off: new comments raise their own card (Claude recommends reply / rerun / ignore) and
    // the old proposal stays put off; a status change brings it back as it was.
    const skipped = this.mustTicket(key).noticeDraft?.skipped;
    if (skipped && status !== skipped.jiraStatus && !fresh.length) {
      this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.skipped = undefined));
      const t1 = this.mustTicket(key);
      const posted = t1.customerNotice?.postedAt && t1.customerNotice.postedAt >= (t1.noticeDraft?.createdAt ?? "");
      if (!posted && !isJiraDone(status)) void this.raiseNoticeCard(key);
    } else if (skipped && fresh.length) {
      this.store.updateTicket(key, (x) => x.noticeDraft?.skipped && (x.noticeDraft.skipped = { at: new Date().toISOString(), jiraStatus: status }));
    }

    if (isJiraDone(status) && this.mustTicket(key).blocker) this.poke(key);
    const settled = this.settleFinished(key);
    if (settled === "done" && !wasDone) {
      this.store.log(key, "verify", "result", `🎉 Jira is ${status} — ticket resolved`);
      void this.proposeLearning(key);
    }
    // Done in Jira before the pipeline got to the end: resolved anyway, the rest of the stages are not needed.
    if (isJiraDone(status) && !settled && !this.mustTicket(key).workOnDone) void this.resolveFromJira(key);

    // React to what changed.
    const now = this.mustTicket(key);
    const text = fresh.map((c) => `${c.author} (${c.created}):\n${c.body}`).join("\n\n");
    if (fresh.length && this.agent.isRunning(key) && this.agent.sendMessage(key, `New comment(s) on the Jira ticket — take them into account:\n\n${text}`)) {
      this.store.log(key, "intake", "info", "Forwarded the new Jira comment(s) to Claude");
      return;
    }
    // Between Claude stages (Codex, merge, deploy, refresh, verify polling…): the next Claude stage reads them, and
    // the card below still lets you answer or rerun now. Before, these comments only bumped the unread count.
    const midPipeline = (now.status === "running" || now.status === "waiting") && !now.blocker;
    if (fresh.length && midPipeline) {
      this.store.updateTicket(key, (x) => (x.pendingNotes = [...(x.pendingNotes ?? []), text]));
      this.store.log(key, "intake", "info", `New Jira comment(s) while at ${STAGE_LABELS[now.currentStage].title} — the next Claude stage will take them into account`);
    }
    if (reopened || fresh.length) void this.raiseJiraCard(key, reopened, fresh, text);
  }

  /**
   * Comment / reopen cards live in memory: after a restart (or a pause), bring back one for every open ticket with
   * unread Jira comments from the last week. Comments a card already decided on (before read flags were cleared
   * properly) are just marked read; older unread ones keep their badge but get no card; tickets you stopped neither.
   */
  private restoreJiraCards() {
    if (isPaused()) return;
    const weekAgo = Date.now() - 7 * 86_400_000;
    for (const t of this.store.listTickets()) {
      const unread = (t.jira?.comments ?? []).filter((c) => c.isNew);
      if (!unread.length || this.jiraCards.has(t.key)) continue;
      if (t.status === "done" || isJiraDone(t.jira?.status)) {
        this.markJiraRead(t.key);
        continue;
      }
      // Jira mixes "+0100" and "Z" offsets: compare instants, not strings.
      const newest = Math.max(...unread.map((c) => Date.parse(c.created)));
      const r = t.commentReview;
      if (r?.decided && Date.parse(r.at) >= newest) {
        this.markJiraRead(t.key);
        continue;
      }
      if (t.status === "cancelled" || newest < weekAgo) continue;
      const text = unread.map((c) => `${c.author} (${c.created}):\n${c.body}`).join("\n\n");
      this.store.log(t.key, "intake", "info", `💬 ${unread.length} unread Jira comment(s) had no card after the restart — bringing it back`);
      void this.raiseJiraCard(t.key, false, unread, text);
    }
  }

  /**
   * One "something happened in Jira" card per ticket; a newer event replaces the older card. Claude reads the new
   * comments first and recommends: answer (draft ready), run the whole flow again, or ignore.
   */
  private async raiseJiraCard(key: string, reopened: boolean, fresh: JiraComment[], text: string) {
    const prev = this.jiraCards.get(key);
    if (prev) this.interactions.cancel(prev);
    const gens = this.bag<number>("jiraCardGen");
    const gen = (gens.get(key) ?? 0) + 1;
    gens.set(key, gen);
    // A review Claude already wrote for these same comments (restored after a restart) is reused, not paid again.
    const prevReview = this.mustTicket(key).commentReview;
    const newest = fresh.length ? Math.max(...fresh.map((c) => Date.parse(c.created))) : NaN;
    const reusable = prevReview && !prevReview.decided && !Number.isNaN(newest) && Date.parse(prevReview.at) >= newest ? prevReview : undefined;
    const review = reusable ?? (getSettings().pipeline.commentReview ? await this.reviewComments(key, reopened ? "reopened" : "comments", text) : undefined);
    // A newer event arrived while Claude was reading this one: that one raises the card.
    if (gens.get(key) !== gen) return;
    // Nothing to act on (you always chose "Ignore" when Claude said so): close it without a card. A reopen still asks.
    if (!reopened && review?.recommendation === "ignore" && getSettings().pipeline.autoIgnoreComments) {
      this.markJiraRead(key);
      this.store.updateTicket(key, (x) => {
        if (x.commentReview) {
          x.commentReview.decided = "dismiss";
          x.commentReview.auto = true;
        }
      });
      this.store.log(key, "intake", "info", `🔕 New Jira comment${fresh.length > 1 ? "s" : ""} closed without a card — Claude recommends ignoring: ${review.reason}`);
      return;
    }
    const options = [
      { id: "reply", label: "Answer on Jira", description: review?.reply ? "Opens the drafted answer for you to edit and approve" : "Claude drafts an answer for you to approve" },
      { id: "rerun", label: "Reopen & run it all again", description: "Re-read Jira and run the whole flow (triage → fix → PR → production) with the new comments and what was done before" },
      { id: "chat", label: "Send to Claude", description: "Resume Claude's session with the comments, without restarting the pipeline", variant: "outline" as const },
      { id: "dismiss", label: "Ignore", variant: "outline" as const },
    ];
    const rec = review?.recommendation === "ignore" ? "dismiss" : review?.recommendation;
    const ordered = rec ? [...options.filter((o) => o.id === rec), ...options.filter((o) => o.id !== rec)] : options;
    const verdict = review
      ? `\n\n— Claude recommends: ${rec === "reply" ? "answering" : rec === "rerun" ? "running the flow again" : "ignoring it"}. ${review.reason}${
          review.reply ? `\n\nDrafted answer:\n${review.reply}` : ""
        }${review.rerunNote ? `\n\nFor a new pass: ${review.rerunNote}` : ""}`
      : "";
    const { id, done } = this.interactions.askWithId({
      ticketKey: key,
      stage: "intake",
      kind: "decision",
      title: reopened ? `${key} was reopened in Jira` : `New comment${fresh.length > 1 ? "s" : ""} on ${key} in Jira`,
      description: `${text || "The ticket was moved out of Done."}${verdict}`,
      options: ordered.map((o) => ({ ...o, variant: o.id === rec ? ("default" as const) : o.id === "reply" || o.id === "rerun" ? ("outline" as const) : o.variant })),
      recommended: rec,
    });
    if (id) this.jiraCards.set(key, id);
    const res = await done;
    if (id && this.jiraCards.get(key) === id) this.jiraCards.delete(key);
    if (!res || res.kind !== "decision") return;
    this.markJiraRead(key);
    this.store.updateTicket(key, (x) => {
      if (x.commentReview) x.commentReview.decided = res.optionId;
    });
    if (res.optionId === "rerun") await this.reopen(key, [res.note, review?.rerunNote].filter(Boolean).join("\n\n"));
    else if (res.optionId === "reply") await this.replyToComment(key, text, review, res.note);
    else if (res.optionId === "chat") {
      const msg = `New activity on the Jira ticket:\n\n${text || "It was reopened."}${res.note ? `\n\nNote from me: ${res.note}` : ""}`;
      const t1 = this.mustTicket(key);
      // The pipeline is between Claude stages: a chat session now would collide with its next stage — hand it over.
      if (this.loops.has(key) && !this.agent.isRunning(key) && (t1.status === "running" || t1.status === "waiting")) {
        if (!(t1.pendingNotes ?? []).includes(text)) this.store.updateTicket(key, (x) => (x.pendingNotes = [...(x.pendingNotes ?? []), msg]));
        else if (res.note) this.store.updateTicket(key, (x) => (x.pendingNotes = [...(x.pendingNotes ?? []), `Note from me: ${res.note}`]));
        this.store.log(key, "intake", "info", "Handed to the next Claude stage of the running pipeline");
      } else await this.sendMessage(key, msg);
    } else if (res.optionId === "dismiss") {
      // Ignored: the next Claude stage does not need them either.
      this.store.updateTicket(key, (x) => (x.pendingNotes = x.pendingNotes?.filter((n) => n !== text)));
    }
  }

  /** Claude reads the new comments against what was done and recommends reply / rerun / ignore (with the answer drafted). */
  private async reviewComments(key: string, trigger: CommentReview["trigger"], text: string): Promise<CommentReview | undefined> {
    if (this.agent.isRunning(key)) return undefined;
    const s = getSettings();
    this.store.log(key, "intake", "info", "🧐 Claude is reading the new Jira activity to recommend what to do");
    try {
      const targets = await this.jiraTargets(key);
      const t = this.mustTicket(key);
      const keepSession = t.agent.sessionId;
      const res = await this.agent.run({ key, stage: "intake", prompt: P.commentReviewPrompt(t, trigger, text, targets), cwd: s.repoPath, requireJson: true });
      this.store.updateTicket(key, (x) => (x.agent.sessionId = keepSession));
      const j = res.json;
      const r = String(j?.recommendation ?? "");
      if (!j || !["reply", "rerun", "ignore"].includes(r)) throw new Error("no recommendation in Claude's answer");
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
      const reply = str(j.reply);
      const review: CommentReview = {
        at: new Date().toISOString(),
        trigger,
        recommendation: r as CommentReview["recommendation"],
        reason: str(j.reason) ?? "",
        reply: reply ? cleanComment(withGreeting(reply)) : undefined,
        jiraStatus: pickStatusIfAsked(j.jiraStatus, targets, j.needsFinance),
        rerunNote: str(j.rerunNote),
      };
      this.store.updateTicket(key, (x) => (x.commentReview = review));
      this.store.log(key, "intake", "info", `🧐 Recommendation: ${review.recommendation} — ${review.reason}`);
      return review;
    } catch (e) {
      this.store.log(key, "intake", "error", `Could not evaluate the new Jira activity: ${(e as Error).message}`);
      return undefined;
    }
  }

  /** "Answer on Jira": the drafted answer becomes the usual editable comment card — nothing is posted without your click. */
  private async replyToComment(key: string, text: string, review: CommentReview | undefined, note?: string) {
    let reply = review?.reply;
    let jiraStatus = review?.jiraStatus;
    if (!reply || note) {
      const r = await this.reviewComments(key, review?.trigger ?? "comments", `${text}${note ? `\n\nWhat I want the answer to say: ${note}` : ""}`);
      reply = r?.reply ?? reply;
      jiraStatus = r?.jiraStatus ?? jiraStatus;
    }
    if (!reply) {
      this.store.log(key, "intake", "error", "No answer was drafted — write it from the ticket's chat");
      return;
    }
    this.proposeNotice(key, { kind: "reply", text: reply, transitionTo: jiraStatus });
  }

  markJiraRead(key: string) {
    this.store.updateTicket(key, (x) => {
      if (!x.jira) return;
      x.jira.unread = 0;
      for (const c of x.jira.comments) c.isNew = false;
    });
  }

  /** Every minute: sync whatever is due — every open ticket via the API, finished ones via Claude when there is no token. */
  private polling = false;
  private async pollJira() {
    if (this.polling || isPaused()) return;
    this.polling = true;
    try {
      await this.pollJiraOnce();
    } finally {
      this.polling = false;
    }
  }

  private async pollJiraOnce() {
    const s = getSettings();
    const api = jiraConfigured(s);
    const everyMs = (api ? s.jira.syncMinutes : s.jira.claudeSyncMinutes) * 60_000;
    if (!everyMs) return;
    const recent = Date.now() - 30 * 86_400_000;
    for (const t of this.store.listTickets()) {
      const watch = api
        ? t.status !== "done" || new Date(t.resolvedAt ?? t.updatedAt).getTime() > recent
        : t.status === "pending" || (t.status === "done" && new Date(t.resolvedAt ?? t.updatedAt).getTime() > recent);
      if (!watch || Date.now() - (this.lastJiraSync.get(t.key) ?? 0) < everyMs) continue;
      if (!this.lastJiraSync.has(t.key) && !api) {
        // Without a token, start the clock instead of spending a Claude turn right at boot.
        this.lastJiraSync.set(t.key, Date.now());
        continue;
      }
      await this.syncJira(t.key, { viaClaude: !api });
    }
  }


  /** After Settings change: wake every waiting stage and resume tickets stopped by an external error. */
  syncAll() {
    for (const t of this.store.listTickets()) {
      if (t.status === "done" || t.status === "pending") continue;
      const st = t.stages[t.currentStage];
      if (t.status === "failed" && EXTERNAL_STAGES.includes(t.currentStage) && st.status === "failed") this.resume(t.key);
      else this.poke(t.key);
    }
  }

  /**
   * Comment on the Jira ticket @mentioning the people on it (e.g. ask them to have the
   * customer re-authenticate an SCA connection) and optionally move it to another status.
   * Uses the Jira API when a token is configured, otherwise Claude with the Atlassian connector.
   */
  notifyCustomer(key: string, opts: { text: string; mentions: string[]; transitionTo?: string; kind?: CustomerNotice["kind"]; files?: string[] }) {
    const t = this.mustTicket(key);
    // What goes with it: the files ticked on the card, else what the draft listed (or what the text promises).
    const files = (opts.files ?? defaultAttachments(t, opts.text, t.noticeDraft?.attachments)).map((p) => ({ rel: p, abs: resolveArtefact(t, p) }));
    const missing = files.filter((f) => !f.abs).map((f) => f.rel);
    if (missing.length) throw new Error(`Not posted — attachment not found: ${missing.join(", ")}`);
    if (t.customerNotice?.status === "posting") throw new Error("Already posting the comment");
    opts = { ...opts, text: cleanComment(opts.text) };
    if (!opts.text.trim()) throw new Error("The comment is empty");
    // Grabado a fuego: never a comment in the first person plural, whoever wrote it.
    const problems = problemsOf(opts.text);
    if (problems.length) throw new Error(`Not posted — the comment breaks the Jira rules: ${problems.join("; ")}. Edit it first.`);
    // Posting with everyone unticked still tags someone.
    const fallback = getSettings().jira.fallbackMention;
    if (!opts.mentions.length && fallback) opts = { ...opts, mentions: [fallback] };
    const people = (t.jira?.people ?? []).filter((p) => opts.mentions.includes(p.name));
    const mentions: { name: string; accountId?: string }[] = opts.mentions.map((name) => people.find((p) => p.name === name) ?? { name, accountId: undefined });
    const transitionTo = opts.transitionTo?.trim() || undefined;
    this.store.updateTicket(key, (x) => {
      x.customerNotice = { kind: opts.kind ?? x.noticeDraft?.kind, status: "posting", text: opts.text, mentions: opts.mentions, transitionTo };
    });
    // Posted from the Production tab: the "Needs you" proposal card is answered.
    const card = this.noticeCards.get(key);
    if (card) {
      this.noticeCards.delete(key);
      this.interactions.cancel(card);
    }

    const run = async () => {
      const s = getSettings();
      // Someone who is not on the ticket (e.g. the bank contact): look the accountId up in Jira.
      if (jiraConfigured(s)) {
        for (const m of mentions) if (!m.accountId) m.accountId = await findJiraUser(s, m.name).catch(() => undefined);
      }
      if (files.length && !jiraConfigured(s)) throw new Error("Attachments need the Jira API token (Settings → Jira)");
      if (jiraConfigured(s) && mentions.every((m) => m.accountId)) {
        // Files first: if one cannot be uploaded, the comment that mentions it is not posted either.
        const uploaded: { name: string; url?: string }[] = [];
        for (const f of files) {
          const a = await addJiraAttachment(s, key, f.abs!);
          uploaded.push({ name: a.filename, url: a.url });
          this.store.log(key, "refresh", "info", `📎 Attached ${a.filename} to ${key}`);
        }
        if (uploaded.length) this.store.updateTicket(key, (x) => x.customerNotice && (x.customerNotice.attachments = uploaded));
        const me = await jiraMyself(s).catch(() => undefined);
        const tagged = mentions.filter((m) => m.accountId !== me?.accountId) as { name: string; accountId: string }[];
        const comment = await addJiraComment(s, key, noticeAdf(opts.text, tagged));
        this.store.log(key, "refresh", "info", `Jira comment posted${tagged.length ? ` mentioning ${tagged.map((m) => m.name).join(", ")}` : ""}`);
        let reached: string | undefined;
        let error: string | undefined;
        if (transitionTo) {
          try {
            reached = await moveJiraIssue(s, key, transitionTo);
            this.store.log(key, "refresh", "info", `Jira ticket moved to ${reached}`);
          } catch (e) {
            error = (e as Error).message;
            this.store.log(key, "refresh", "error", `Could not move the ticket: ${error}`);
          }
        }
        this.store.updateTicket(key, (x) => {
          x.customerNotice = { ...x.customerNotice!, status: error ? "failed" : "posted", via: "api", commentUrl: comment.url, commentId: comment.id, postedAt: new Date().toISOString(), transitioned: Boolean(reached), error };
          if (reached && x.jira) x.jira.status = reached;
        });
        this.settleFinished(key);
        if (!error) this.proposeOnMembers(key, opts.text, transitionTo, opts.kind);
        return;
      }

      // No Jira token (or accountIds unknown): Claude posts it through the Atlassian connector.
      this.store.log(key, "refresh", "info", "Posting the Jira comment through Claude (Atlassian connector)");
      const keepSession = this.mustTicket(key).agent.sessionId;
      const addIssuePeople = !this.mustTicket(key).jira?.people?.length;
      const res = await this.runAgent(key, "refresh", P.customerNoticePrompt(key, opts.text, mentions, transitionTo, addIssuePeople, s), {
        requireJson: true,
        cwd: s.repoPath,
        fresh: true,
        // Posted from the dashboard: the user approved this exact text.
        jiraCommentApproved: true,
      });
      this.store.updateTicket(key, (x) => (x.agent.sessionId = keepSession));
      const j = res.json ?? {};
      const error = j.error ? String(j.error) : !j.commentUrl ? "Claude did not confirm the comment" : undefined;
      this.store.updateTicket(key, (x) => {
        x.customerNotice = {
          ...x.customerNotice!,
          status: error ? "failed" : "posted",
          via: "claude",
          mentions: Array.isArray(j.mentioned) && j.mentioned.length ? (j.mentioned as unknown[]).map(String) : x.customerNotice!.mentions,
          commentUrl: j.commentUrl ? String(j.commentUrl) : undefined,
          postedAt: new Date().toISOString(),
          transitioned: j.transitioned === true,
          error,
        };
        if (j.transitioned === true && x.jira && j.status) x.jira.status = String(j.status);
      });
      this.settleFinished(key);
      if (!error) this.proposeOnMembers(key, opts.text, transitionTo, opts.kind);
    };
    void run().catch((e) => {
      const error = (e as Error).message;
      this.store.log(key, "refresh", "error", `Jira comment failed: ${error}`);
      this.store.updateTicket(key, (x) => (x.customerNotice = { ...x.customerNotice!, status: "failed", error }));
    });
  }

  async sendMessage(key: string, text: string) {
    if (this.agent.sendMessage(key, text)) return "delivered";
    const t = this.mustTicket(key);
    const s = getSettings();
    void this.agent
      .run({ key, stage: "chat", prompt: text, cwd: t.workspace?.path ?? s.repoPath, resume: t.agent.sessionId })
      .catch((e) => this.store.log(key, "chat", "error", (e as Error).message));
    return "started";
  }

  async remove(key: string) {
    await this.stopLoop(key);
    this.store.deleteTicket(key);
  }

  // ------------------------------------------------------------------ helpers

  private mustTicket(key: string): Ticket {
    const t = this.store.getTicket(key);
    if (!t) throw new Error(`Unknown ticket ${key}`);
    return t;
  }

  private async decide(
    key: string,
    stage: StageId,
    title: string,
    description: string,
    options: { id: string; label: string; description?: string; variant?: "default" | "destructive" | "outline" }[],
  ): Promise<string> {
    this.store.setStage(key, stage, { status: "waiting" });
    this.store.updateTicket(key, (x) => (x.status = "waiting"));
    const res = await this.interactions.ask({ ticketKey: key, stage, kind: "decision", title, description, options }, this.signal(key));
    this.checkCancelled(key);
    if (!res || res.kind !== "decision") throw new CancelledError();
    this.store.setStage(key, stage, { status: "running" });
    this.store.updateTicket(key, (x) => (x.status = "running"));
    this.store.log(key, stage, "user", `Decision: ${options.find((o) => o.id === res.optionId)?.label ?? res.optionId}${res.note ? ` — ${res.note}` : ""}`);
    return res.optionId;
  }

  private async waitAgentIdle(key: string) {
    while (this.agent.isRunning(key)) await this.sleep(key, 1000);
  }

  private async runAgent(key: string, stage: StageId, prompt: string, opts: { requireJson?: boolean; cwd?: string; fresh?: boolean; jiraCommentApproved?: boolean } = {}) {
    await this.waitAgentIdle(key);
    const t = this.mustTicket(key);
    const s = getSettings();
    // Jira comments that arrived between Claude stages reach the first Claude stage after them.
    const notes = t.pendingNotes ?? [];
    if (notes.length) {
      this.store.updateTicket(key, (x) => (x.pendingNotes = undefined));
      this.store.log(key, stage, "info", `Passing ${notes.length} Jira comment batch(es) that arrived meanwhile to Claude`);
    }
    const res = await this.agent.run({
      key,
      stage,
      prompt: notes.length
        ? `New activity on the Jira ticket arrived while the pipeline was between steps — take it into account in this step (and say so in your result if it changes anything):\n\n${notes.join("\n\n---\n\n")}\n\n=====\n\n${prompt}`
        : prompt,
      cwd: opts.cwd ?? t.workspace?.path ?? s.repoPath,
      resume: opts.fresh ? undefined : t.agent.sessionId,
      requireJson: opts.requireJson,
      jiraCommentApproved: opts.jiraCommentApproved,
    });
    this.checkCancelled(key);
    return res;
  }

  private setSummary(key: string, stage: StageId, summary: string) {
    this.store.setStage(key, stage, { summary });
  }

  private connectionTokens(t: Ticket): string[] {
    const members = Object.values(t.group?.members ?? {}).flatMap((j) => j.connectionIds);
    return [...new Set([...(t.triage?.connectionIds ?? []), ...(t.jira?.connectionIds ?? []), ...members])].filter((x) => isToken(x));
  }

  // ------------------------------------------------------------------ stages

  private runStage(key: string, stage: StageId): Promise<Outcome> {
    switch (stage) {
      case "intake":
        return this.intake(key);
      case "workspace":
        return this.workspace(key);
      case "context":
        return this.context(key);
      case "triage":
        return this.triage(key);
      case "fix":
        return this.fix(key);
      case "test":
        return this.test(key);
      case "pr":
        return this.pullRequest(key);
      case "codex":
        return this.codex(key);
      case "merge":
        return this.waitMerge(key);
      case "deploy":
        return this.deploy(key);
      case "refresh":
        return this.refresh(key);
      case "verify":
        return this.verify(key);
    }
  }

  private async intake(key: string): Promise<Outcome> {
    const s = getSettings();
    let jira: JiraInfo;
    if (jiraConfigured(s)) {
      this.store.log(key, "intake", "info", "Reading the ticket from the Jira API");
      jira = await fetchJiraIssue(s, key);
    } else {
      this.store.log(key, "intake", "info", "No Jira API token configured — Claude will read the ticket with the jira skill (browser cookies)");
      const res = await this.runAgent(key, "intake", P.intakeAgentPrompt(key), { requireJson: true, cwd: s.repoPath, fresh: true });
      const j = res.json;
      if (!j) throw new Error("Claude could not read the Jira ticket. Configure a Jira API token in Settings and retry.");
      // The intake session ran in the main checkout; later stages start their own session in the worktree.
      this.store.updateTicket(key, (x) => (x.agent.sessionId = undefined));
      jira = {
        url: `${s.jira.baseUrl.replace(/\/$/, "")}/browse/${key}`,
        summary: String(j.summary ?? key),
        status: j.status as string | undefined,
        description: String(j.description ?? ""),
        comments: Array.isArray(j.comments) ? (j.comments as JiraInfo["comments"]) : [],
        connectionIds: Array.isArray(j.connectionIds) ? (j.connectionIds as string[]).filter((x) => isToken(x)) : [],
        bank: j.bank as string | undefined,
        incidentType: j.incidentType as string | undefined,
        client: j.client as string | undefined,
        labels: [],
        attachments: [],
        people: Array.isArray(j.people)
          ? (j.people as { name?: string; accountId?: string; roles?: string[] }[])
              .filter((p) => p?.name)
              .map((p) => ({
                name: String(p.name),
                accountId: p.accountId ? String(p.accountId) : undefined,
                roles: (p.roles ?? []).filter((r): r is "reporter" | "assignee" | "commenter" => ["reporter", "assignee", "commenter"].includes(r)),
              }))
          : undefined,
        source: "agent",
      };
    }
    // A re-read on reopen keeps the reopen mark.
    this.store.updateTicket(key, (x) => (x.jira = { ...jira, reopenedAt: x.jira?.reopenedAt }));
    const others = this.mustTicket(key).group?.keys ?? [];
    if (others.length && jiraConfigured(s)) {
      const members: Record<string, JiraInfo> = {};
      for (const k of others) {
        try {
          members[k] = await fetchJiraIssue(s, k);
          this.store.log(key, "intake", "info", `Read ${k}: ${members[k].summary}`);
        } catch (e) {
          this.store.log(key, "intake", "error", `Could not read ${k} from Jira (Claude reads it in the triage): ${(e as Error).message}`);
        }
      }
      this.store.updateTicket(key, (x) => x.group && (x.group.members = members));
    }
    const conns = this.connectionTokens(this.mustTicket(key)).length;
    return {
      type: "done",
      summary: `${jira.summary} · ${jira.comments.length} comments · ${conns} connection(s)${others.length ? ` · joint with ${others.join(", ")}` : ""}`,
    };
  }

  private async workspace(key: string): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const ws = await ensureWorktree({
      repo: s.repoPath,
      worktreesDir: s.worktreesDir,
      key,
      branch: branchName(key, t.jira?.summary ?? key),
      baseBranch: s.github.baseBranch,
    });
    this.store.updateTicket(key, (x) => {
      x.workspace = ws;
      x.pr = { ...(x.pr ?? {}), branch: ws.branch, compareUrl: `https://github.com/${s.github.owner}/${s.github.repo}/compare/${s.github.baseBranch}...${encodeURIComponent(ws.branch)}?expand=1` };
    });
    this.store.log(key, "workspace", "info", `Worktree ${ws.path} on branch ${ws.branch}`);
    const prev = t.rounds?.at(-1)?.pr;
    if (prev?.merged && !t.pr?.number && ws.branch === prev.branch) {
      const branch = await this.roundBranch(key, ws.path, ws.branch);
      return { type: "done", summary: `${branch} @ ${ws.baseSha.slice(0, 8)} · new branch, the previous PR is closed` };
    }
    return { type: "done", summary: `${ws.branch} @ ${ws.baseSha.slice(0, 8)}` };
  }

  private async context(key: string): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const tokens = this.connectionTokens(t);
    if (!tokens.length) return { type: "done", summary: "No connection id in the ticket — Claude will look for it during triage" };
    if (!platformConfigured(s)) return { type: "skipped", summary: "No platform in the project profile — Claude gathers the context during triage" };
    const ctx = await Promise.all(tokens.map((tok) => connectionContext(s, tok)));
    this.store.updateTicket(key, (x) => (x.context = ctx));
    const failing = ctx.reduce((n, c) => n + c.tasks.filter((x) => x.status === "failed").length, 0);
    return {
      type: "done",
      summary: ctx.map((c) => `${c.token} (${c.bank ?? "?"}, SCA ${c.sca ?? "?"})`).join(", ") + ` · ${failing} failed task(s) recently`,
    };
  }

  private async triage(key: string): Promise<Outcome> {
    const s = getSettings();
    await this.checkRelated(key);
    const res = await this.runAgent(key, "triage", P.triagePrompt(this.mustTicket(key)), { requireJson: true });
    const j = res.json;
    if (!j) throw new Error("Claude did not return a triage result");
    const sca = ["No", "Maybe", "Always"].includes(String(j.sca)) ? (j.sca as ScaLevel) : "Unknown";
    const triage: TriageResult = {
      summary: String(j.summary ?? ""),
      driver: j.driver as string | undefined,
      driverFile: j.driverFile as string | undefined,
      isDatafeed: Boolean(j.isDatafeed),
      connectionIds: Array.isArray(j.connectionIds) ? (j.connectionIds as string[]).filter((x) => isToken(x)) : [],
      sca,
      hasStoredSession: Boolean(j.hasStoredSession),
      rootCause: String(j.rootCause ?? ""),
      proposedFix: String(j.proposedFix ?? ""),
      needsCodeChange: j.needsCodeChange !== false,
      canTestLocally: j.canTestLocally !== false,
      testPlan: j.testPlan as string | undefined,
      driverFiles: Array.isArray(j.driverFiles) ? (j.driverFiles as unknown[]).filter((f): f is string => typeof f === "string" && (!project().scope.folderPattern || P.inScope(f))) : undefined,
    };
    this.store.updateTicket(key, (x) => (x.triage = triage));

    // Connections discovered during triage get the same production context as the Jira ones.
    const t = this.mustTicket(key);
    const known = new Set((t.context ?? []).map((c) => c.token));
    const extra = triage.connectionIds.filter((tok) => !known.has(tok));
    if (extra.length && platformConfigured(s)) {
      const ctx = await Promise.all(extra.map((tok) => connectionContext(s, tok)));
      this.store.updateTicket(key, (x) => (x.context = [...(x.context ?? []), ...ctx]));
    }

    // Same root cause as another ticket's fix: wait for that fix to reach production, then only refresh and check.
    const same = j.sameFixAs && typeof j.sameFixAs === "object" ? (j.sameFixAs as { ticket?: unknown; pr?: unknown; reason?: unknown }) : undefined;
    const sameRef = same && {
      ticket: typeof same.ticket === "string" && /^[A-Z]+-\d+$/.test(same.ticket) && same.ticket !== key ? same.ticket : undefined,
      pr: Number.isInteger(Number(same.pr)) && Number(same.pr) > 0 ? Number(same.pr) : undefined,
      reason: typeof same.reason === "string" ? same.reason : undefined,
    };
    if (sameRef && (sameRef.ticket || sameRef.pr)) {
      const followed = await this.followSiblingFix(key, sameRef);
      if (followed) return followed;
    }

    if (!triage.needsCodeChange) {
      const choice = await this.decide(
        key,
        "triage",
        "Claude thinks no code change is needed",
        `${triage.rootCause}\n\n${triage.proposedFix}`,
        [
          { id: "reply", label: "Reply on Jira from the triage", description: "Claude drafts the answer from what it found; no PR, no refresh" },
          ...(triage.sca === "Always"
            ? []
            : [{ id: "refresh", label: "Skip to the production refresh", description: "No PR: go straight to refresh + verification", variant: "outline" as const }]),
          { id: "fix", label: "Fix it anyway", description: "Continue with the fix stage", variant: "outline" },
          { id: "finish", label: "Close here", description: "Mark the ticket as resolved without further steps", variant: "outline" },
        ],
      );
      if (choice === "finish") return { type: "finish", summary: triage.summary };
      if (choice === "reply") {
        this.store.updateTicket(key, (x) => (x.triage = triage));
        await this.proposeTriageReply(key);
        return { type: "finish", summary: `${triage.summary} · answered on Jira from the triage` };
      }
      if (choice === "refresh") {
        this.store.updateTicket(key, (x) => {
          for (const st of ["fix", "test", "pr", "codex", "merge", "deploy"] as StageId[]) {
            x.stages[st] = { id: st, status: "skipped", summary: "No code change needed" };
          }
        });
      }
    }
    return { type: "done", summary: triage.summary };
  }

  private async fix(key: string): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const wt = t.workspace!.path;
    const prBodyPath = path.join(ticketDir(key), "pr-body.md");
    const feedback = t.test && !t.test.passed ? `${t.test.summary}\n${t.test.evidence ?? ""}` : undefined;
    const res = await this.runAgent(key, "fix", P.fixPrompt(t, prBodyPath, feedback), { requireJson: true });

    if (await isDirty(wt)) {
      this.store.log(key, "fix", "info", "Uncommitted changes left in the worktree — asking Claude to commit them");
      await this.runAgent(key, "fix", "There are uncommitted changes in the worktree. Commit the ones that belong to the fix (discard scratch files), then reply with the same JSON block as before.", { requireJson: true });
    }
    const reverted = await this.enforceDriverScope(key);
    const commits = await commitsAhead(wt, s.github.baseBranch);
    if (!commits.length) throw new Error("Claude finished without committing anything on the branch");
    if (!(await changedFiles(wt, s.github.baseBranch)).length) {
      throw new Error(`The fix only changed files outside the driver (${reverted.join(", ")}) — they were reverted. The real fix may need shared code: propose it separately.`);
    }
    const files = await changedFiles(wt, s.github.baseBranch);
    const j = res.json ?? {};
    const fix: FixResult = {
      summary: String(j.summary ?? ""),
      filesChanged: files,
      commits,
      prTitle: typeof j.prTitle === "string" ? j.prTitle : undefined,
      outOfScope: typeof j.outOfScope === "string" && j.outOfScope.trim() ? j.outOfScope.trim() : undefined,
      reverted: reverted.length ? reverted : undefined,
    };
    this.store.updateTicket(key, (x) => (x.fix = fix));
    return { type: "done", summary: `${commits.length} commit(s) · ${files.length} file(s): ${files.slice(0, 3).join(", ")}${files.length > 3 ? "…" : ""}` };
  }

  private async test(key: string): Promise<Outcome> {
    const s = getSettings();
    this.store.updateTicket(key, (x) => (x.testIterations += 1));
    const t = this.mustTicket(key);
    const res = await this.runAgent(key, "test", P.testPrompt(t), { requireJson: true });
    const j = res.json;
    if (!j) throw new Error("Claude did not return a test result");
    const result: TestResult = {
      passed: j.passed === true,
      method: String(j.method ?? "?"),
      summary: String(j.summary ?? ""),
      evidence: j.evidence ? String(j.evidence) : undefined,
    };
    this.store.updateTicket(key, (x) => (x.test = result));
    if (result.passed) return { type: "done", summary: `✔ ${result.method}: ${result.summary}` };

    const iterations = this.mustTicket(key).testIterations;
    if (iterations < s.pipeline.maxTestIterations) {
      this.store.log(key, "test", "info", `Test failed (attempt ${iterations}/${s.pipeline.maxTestIterations}) — back to the fix stage`);
      return { type: "goto", stage: "fix", reset: ["fix", "test"], summary: `✘ attempt ${iterations}: ${result.summary}` };
    }
    const choice = await this.decide(key, "test", `Local test still failing after ${iterations} attempts`, result.summary, [
      { id: "again", label: "Try another fix", description: "Send Claude back to the fix stage" },
      { id: "accept", label: "Continue to PR anyway", variant: "outline" },
      { id: "stop", label: "Stop", variant: "destructive" },
    ]);
    if (choice === "again") return { type: "goto", stage: "fix", reset: ["fix", "test"] };
    if (choice === "accept") return { type: "done", summary: `Accepted with failing test: ${result.summary}` };
    throw new Error("Stopped after failing local tests");
  }

  /**
   * Call GitHub / kubectl from a stage without letting a transient or auth failure
   * kill the ticket: the stage shows the error and retries until it works (a token
   * fixed in Settings pokes the loop, so it resumes on the next tick).
   */
  private async external<T>(key: string, stage: StageId, what: string, fn: () => Promise<T>): Promise<T> {
    let lastMsg = "";
    for (;;) {
      this.checkCancelled(key);
      try {
        const out = await fn();
        if (lastMsg) {
          this.store.setStage(key, stage, { error: undefined });
          this.store.log(key, stage, "info", `${what}: working again`);
        }
        return out;
      } catch (e) {
        if (e instanceof CancelledError) throw e;
        const msg = (e as Error).message;
        const hint = gh.isAuthError(e) ? " — fix the GitHub token in Settings; it resumes on its own" : "";
        if (msg !== lastMsg) this.store.log(key, stage, "error", `${what} failed: ${msg}${hint}`);
        lastMsg = msg;
        const wait = getSettings().pipeline.pollSeconds;
        this.store.setStage(key, stage, { status: "waiting", error: `${what}: ${msg.slice(0, 220)}${hint} · retrying every ${wait}s` });
        this.store.updateTicket(key, (x) => (x.status = "waiting"));
        await this.sleep(key, wait * 1000);
      }
    }
  }

  /** Copy what GitHub says about the PR into the ticket. */
  private recordPull(key: string, pull: gh.GhPull, status?: gh.PrStatus) {
    this.store.updateTicket(key, (x) => {
      x.pr = {
        ...x.pr!,
        number: pull.number,
        url: pull.html_url,
        title: pull.title,
        headSha: pull.head.sha,
        state: pull.state,
        merged: pull.merged,
        mergedAt: pull.merged_at ?? undefined,
        openedAt: pull.created_at ?? x.pr?.openedAt,
        mergeCommitSha: pull.merged ? (pull.merge_commit_sha ?? undefined) : undefined,
        ...(status ? { reviewDecision: status.reviewDecision, approvedBy: status.approvedBy, queue: status.queue, ci: status.ci } : {}),
      };
    });
  }

  private async pullRequest(key: string): Promise<Outcome> {
    const t = this.mustTicket(key);
    const ws = t.workspace!;

    while (!gh.githubConfigured(getSettings())) {
      const choice = await this.decide(
        key,
        "pr",
        "GitHub token needed to open the PR",
        `Add a GitHub token in Settings so the dashboard can open the PR and follow the Codex review, then press Continue.\nManual PR: ${t.pr?.compareUrl}`,
        [{ id: "retry", label: "Continue" }],
      );
      if (choice !== "retry") break;
    }

    // Look first: the PR may already exist (opened by hand, or by a previous run) or even be merged.
    let pull = await this.external(key, "pr", "Looking up the PR", () => gh.findPull(getSettings(), ws.branch));
    if (pull?.merged && pull.head.sha !== (await headSha(ws.path))) pull = undefined;
    if (pull?.merged) {
      this.recordPull(key, pull);
      this.store.log(key, "pr", "info", `PR #${pull.number} is already merged — syncing the pipeline with GitHub`);
      return { type: "done", summary: `#${pull.number} ${pull.title} · already merged` };
    }

    await this.enforceDriverScope(key);
    await this.ensureCoverage(key, "pr");
    // A branch cut days ago may no longer merge into the latest base: fix that before the PR shows conflicts.
    await this.external(key, "pr", "Fetching the base branch", () => git(ws.path, ["fetch", "-q", "origin", getSettings().github.baseBranch], 300_000));
    await this.updateBranch(key, "Before opening the PR");
    this.store.log(key, "pr", "info", `Pushing ${ws.branch}`);
    await pushBranch(ws.path, ws.branch);

    if (!pull || pull.state !== "open") {
      const bodyFile = path.join(ticketDir(key), "pr-body.md");
      const body = fs.existsSync(bodyFile)
        ? fs.readFileSync(bodyFile, "utf8")
        : `## Summary\n\n${t.fix?.summary ?? t.triage?.summary ?? ""}\n\nJira: ${t.jira?.url ?? key}`;
      const title0 = t.fix?.prTitle ?? `[${t.triage?.driver ?? (project().deploy.defaultFolder || "fix")}] ${t.jira?.summary ?? key} (${key})`;
      const title = title0.includes(key) ? title0 : `${title0} (${key})`;
      const fullBody = body.includes("Generated with [Claude Code]") ? body : body + ATTRIBUTION;
      pull = await this.external(key, "pr", "Opening the PR", () => gh.createPull(getSettings(), ws.branch, title, fullBody));
      this.store.log(key, "pr", "info", `Opened PR #${pull.number}: ${pull.html_url}`);
      this.store.updateTicket(key, (x) => (x.codex = undefined));
    }
    this.recordPull(key, pull);
    await this.requestReview(key);
    return { type: "done", summary: `#${pull.number} ${pull.title}` };
  }

  private async codex(key: string): Promise<Outcome> {
    const t = this.mustTicket(key);
    if (!t.pr?.number) throw new Error("No PR to watch");
    const n = t.pr.number;
    if (!t.codex) this.store.updateTicket(key, (x) => (x.codex = { status: "waiting", since: new Date().toISOString(), threads: [] }));
    this.store.setStage(key, "codex", { status: "waiting", summary: "Waiting for Codex to review the branch" });
    this.store.updateTicket(key, (x) => (x.status = "waiting"));

    const approve = (note: string, summary: string): Outcome => {
      this.store.updateTicket(key, (x) => {
        x.codex!.status = "approved";
        x.codex!.note = note;
      });
      return { type: "done", summary };
    };

    for (;;) {
      const settings = getSettings();
      const [pull, snap] = await this.external(key, "codex", "Reading the PR", () =>
        Promise.all([gh.getPull(getSettings(), n), gh.codexSnapshot(getSettings(), n)]),
      );
      this.recordPull(key, pull);
      const cx = this.mustTicket(key).codex!;
      const since = new Date(cx.since).getTime();
      // After "@codex review" the wait starts again from the nudge.
      const elapsedMin = (Date.now() - new Date(cx.nudgedAt ?? cx.since).getTime()) / 60_000;
      const threads: CodexThread[] = snap.threads.map((th) => ({ ...th }));
      this.store.updateTicket(key, (x) => {
        x.codex!.checkedAt = new Date().toISOString();
        const prev = new Map(x.codex!.threads.map((th) => [th.id, th]));
        x.codex!.threads = threads.map((th) => ({ ...prev.get(th.id), ...th }));
      });

      // Findings Codex posted as plain PR comments count as open comments until we answered them.
      const handled = new Set(this.mustTicket(key).codex?.handledFindings ?? []);
      const findings: CodexThread[] = snap.findings.map((f) => ({ id: f.id, path: f.path, line: null, body: f.body, url: f.url, resolved: handled.has(f.id) }));
      if (findings.length) {
        this.store.updateTicket(key, (x) => {
          const known = new Set(x.codex!.threads.map((th) => th.id));
          x.codex!.threads = [...x.codex!.threads.map((th) => findings.find((f) => f.id === th.id) ? { ...th, resolved: handled.has(th.id) || th.resolved } : th), ...findings.filter((f) => !known.has(f.id))];
        });
      }
      const open = [...threads.filter((th) => !th.resolved), ...findings.filter((f) => !f.resolved)];
      if (open.length && !pull.merged) {
        await this.handleCodexComments(key, open);
        return { type: "done", summary: `✔ ${open.length} Codex comment(s) addressed and resolved` };
      }
      // 1. Codex's own machine-readable state in its summary comment.
      const st = snap.state;
      const reviewedSha = st?.commitSha?.slice(0, 7);
      if (st?.status === "completed" && st.hasUnresolvedFindings && findings.length && findings.every((f) => f.resolved) && !threads.some((th) => !th.resolved)) {
        return approve("Codex findings answered", "✔ Codex findings answered");
      }
      if (st?.status === "completed" && !st.hasUnresolvedFindings) {
        return approve(
          st.hasAnyFindings ? "Codex findings are all resolved" : `Codex reviewed ${reviewedSha ?? "the PR"} — no findings`,
          st.hasAnyFindings ? "✔ Codex findings resolved" : `✔ Codex: no findings${reviewedSha ? ` on ${reviewedSha}` : ""}`,
        );
      }
      // 2. Reactions / review text (👍 = all reviews finished with no findings). Only a verdict written since this
      // review round started counts: an old "no major issues" on an earlier push says nothing about the current one.
      const freshText = snap.texts.filter((x) => new Date(x.at).getTime() >= since - 60_000).map((x) => x.body).join("\n");
      if (snap.reactions.includes("THUMBS_UP") || /didn[’']?t find any (major )?issues|no major issues|\blgtm\b/i.test(freshText)) {
        return approve("Codex found no issues", "✔ Codex: no comments");
      }
      if (threads.length && !open.length) return approve("All Codex threads are resolved", "✔ All Codex threads resolved");
      if (snap.reviewBodies.length > 0 && threads.length === 0 && st?.status !== "in_progress") {
        return approve("Codex reviewed without inline comments", "✔ Codex: no comments");
      }

      if (pull.merged) return approve("PR merged on GitHub", open.length ? `PR merged with ${open.length} open Codex thread(s)` : "✔ PR merged on GitHub");

      const reviewing = snap.reactions.includes("EYES") || (st?.status !== undefined && st.status !== "completed");
      const limit = settings.github.codexTimeoutMin * (reviewing ? 2 : 1);
      // Silent past the limit: ask Codex once more before going on without it.
      if (elapsedMin >= limit && !st?.hasUnresolvedFindings && !cx.nudgedAt && !reviewing) {
        try {
          await gh.commentOnPr(settings, n, "@codex review");
          this.store.updateTicket(key, (x) => (x.codex!.nudgedAt = new Date().toISOString()));
          this.store.log(key, "codex", "info", `Codex left no review in ${Math.round(elapsedMin)} min — asked it again with "@codex review" (waiting another ${settings.github.codexTimeoutMin} min)`);
          continue;
        } catch (e) {
          this.store.log(key, "codex", "error", `Could not ask Codex again: ${(e as Error).message}`);
        }
      }
      // Never wave a review through on time when Codex says it has findings we have not seen.
      if (elapsedMin >= limit && !st?.hasUnresolvedFindings) {
        this.store.updateTicket(key, (x) => {
          x.codex!.status = "timeout";
          x.codex!.note = `Codex left no comment in ${Math.round((Date.now() - since) / 60_000)} min${x.codex!.nudgedAt ? " (asked twice)" : ""}`;
        });
        return { type: "done", summary: `✔ No Codex comments after ${Math.round(elapsedMin)} min` };
      }
      this.store.updateTicket(key, (x) => (x.codex!.status = reviewing ? "reviewing" : "waiting"));
      this.setSummary(key, "codex", reviewing ? "Codex is reviewing (👀)…" : `Waiting for Codex · ${Math.round(elapsedMin)}/${limit} min`);
      await this.sleep(key, settings.pipeline.pollSeconds * 1000);
    }
  }

  private async handleCodexComments(key: string, open: CodexThread[]) {
    const s = getSettings();
    this.store.setStage(key, "codex", { status: "running", summary: `Claude is addressing ${open.length} Codex comment(s)` });
    this.store.updateTicket(key, (x) => {
      x.status = "running";
      x.codex!.status = "fixing";
    });
    const t = this.mustTicket(key);
    const res = await this.runAgent(key, "codex", P.codexPrompt(t, open), { requireJson: true });
    const ws = t.workspace!;
    if (await isDirty(ws.path)) {
      await this.runAgent(key, "codex", "Commit the pending changes for the Codex comments, then repeat the JSON block.", { requireJson: true });
    }
    await this.enforceDriverScope(key);
    await this.ensureCoverage(key, "codex");
    await pushBranch(ws.path, ws.branch);
    const sha = await headSha(ws.path);
    const answers = new Map(
      ((res.json?.threads as { id: string; action?: string; reply?: string }[] | undefined) ?? []).map((a) => [a.id, a]),
    );
    const commentFindings = open.filter((th) => th.id.startsWith("issuecomment-"));
    for (const th of open.filter((x) => !x.id.startsWith("issuecomment-"))) {
      const a = answers.get(th.id);
      const reply = a?.reply ?? `Addressed in ${sha.slice(0, 8)}.`;
      await this.external(key, "codex", "Replying to Codex", async () => {
        await gh.replyToThread(s, th.id, `${reply}\n\n_(${a?.action === "declined" ? "declined" : `fixed in ${sha.slice(0, 8)}`} by Ticket Pilot / Claude)_`);
        await gh.resolveThread(s, th.id);
      });
      this.store.log(key, "codex", "info", `Resolved Codex thread on ${th.path ?? "PR"}: ${a?.action ?? "fixed"}`);
    }
    if (commentFindings.length) {
      // These cannot be resolved like threads: answer them in one PR comment.
      const lines = commentFindings.map((th) => {
        const a = answers.get(th.id);
        return `- ${th.path ? `\`${th.path}\`` : "Finding"} — ${a?.action === "declined" ? "declined" : `fixed in ${sha.slice(0, 8)}`}: ${a?.reply ?? "addressed"}`;
      });
      await this.external(key, "codex", "Answering Codex", () => gh.commentOnPr(s, this.mustTicket(key).pr!.number!, `Codex findings:\n\n${lines.join("\n")}\n\n_(Ticket Pilot / Claude)_`));
      this.store.updateTicket(key, (x) => (x.codex!.handledFindings = [...new Set([...(x.codex!.handledFindings ?? []), ...commentFindings.map((th) => th.id)])]));
      this.store.log(key, "codex", "info", `Answered ${commentFindings.length} Codex finding(s) posted as PR comments`);
    }
    this.store.updateTicket(key, (x) => {
      x.pr!.headSha = sha;
      x.codex!.status = "approved";
      x.codex!.note = `${open.length} comment(s) addressed`;
      x.codex!.threads = x.codex!.threads.map((th) => {
        const a = answers.get(th.id);
        return open.some((o) => o.id === th.id) ? { ...th, resolved: true, action: a?.action === "declined" ? "declined" : "fixed", reply: a?.reply } : th;
      });
    });
  }

  private async waitMerge(key: string): Promise<Outcome> {
    const n = this.mustTicket(key).pr?.number;
    if (!n) throw new Error("No PR to merge");
    this.store.setStage(key, "merge", { status: "waiting", summary: "✔ Ready to merge" });
    this.store.updateTicket(key, (x) => (x.status = "waiting"));
    for (;;) {
      const [pull, status, snap] = await this.external(key, "merge", "Reading the PR", () =>
        Promise.all([gh.getPull(getSettings(), n), gh.prStatus(getSettings(), n), gh.codexSnapshot(getSettings(), n)]),
      );
      this.recordPull(key, pull, status);
      this.syncApprovalCard(key, pull, status);
      if (pull.merged) {
        // master moved: pull it locally and fix any open PR it now conflicts with.
        void this.syncBase(`${key} PR #${pull.number} merged`);
        const via = this.mustTicket(key).stages.merge.summary?.includes("merge queue") ? " via the merge queue" : "";
        return { type: "done", summary: `Merged${via} ${pull.merged_at ? new Date(pull.merged_at).toLocaleString() : ""} · ${pull.merge_commit_sha?.slice(0, 8) ?? ""}` };
      }
      if (pull.state === "closed") throw new Error("The PR was closed without merging");

      // Codex may review again after new pushes: bounce back if it opened new threads.
      const answered = new Set(this.mustTicket(key).codex?.handledFindings ?? []);
      if (snap.threads.some((th) => !th.resolved) || snap.findings.some((f) => !answered.has(f.id))) {
        this.store.log(key, "merge", "info", "Codex has new comments or findings — handling them before merge");
        return { type: "goto", stage: "codex", reset: ["codex", "merge"] };
      }

      const who = status.approvedBy.length ? ` · approved by ${status.approvedBy.join(", ")}` : "";
      const pr0 = this.mustTicket(key).pr;
      if (status.reviewDecision === "APPROVED" && !pr0?.approvedAt) this.store.updateTicket(key, (x) => x.pr && (x.pr.approvedAt = new Date().toISOString()));
      const askedAt = pr0?.reviewRequestedAt ?? pr0?.openedAt;
      const waited = askedAt ? ` · ${humanDuration(Date.now() - new Date(askedAt).getTime())} without approval${pr0?.reviewers?.length ? ` (${pr0.reviewers.join(", ")})` : ""}` : "";
      this.syncCiCard(key, pull, status.ci);
      // The Slack DM failed (e.g. a wrong token): try again every 30 min while the PR still waits for its approval,
      // so fixing the token in Settings reaches the PRs already open.
      const pr1 = this.mustTicket(key).pr;
      if (pr1 && !pr1.slackSentAt && pr1.slackError && status.reviewDecision !== "APPROVED") {
        const last = this.bag<number>("slackRetryAt");
        if (Date.now() - (last.get(key) ?? 0) > 30 * 60_000) {
          last.set(key, Date.now());
          void this.requestReview(key);
        }
      }
      const ci = status.ci.failing.length
        ? ` · ❌ CI failing: ${status.ci.failing.join(", ")}`
        : status.ci.pending.length
          ? ` · ⏳ CI running: ${status.ci.pending.slice(0, 3).join(", ")}${status.ci.pending.length > 3 ? "…" : ""}`
          : "";
      const summary = status.queue
        ? `In the merge queue · ${status.queue.state.toLowerCase().replace(/_/g, " ")}${status.queue.position ? ` · position ${status.queue.position}` : ""}${who}`
        : status.reviewDecision === "APPROVED"
          ? `✔ Ready to merge${who}${ci}`
          : status.reviewDecision === "CHANGES_REQUESTED"
            ? `Changes requested by a reviewer${ci}`
            : `✔ Codex done · waiting for the second approval${waited}${ci}`;
      this.setSummary(key, "merge", summary);
      if (status.reviewDecision === "APPROVED" && !status.queue && !status.inQueue) await this.autoMerge(key, pull, status);
      await this.sleep(key, getSettings().pipeline.pollSeconds * 1000);
    }
  }

  // ------------------------------------------------------------------ GitHub approval in "Needs you"

  private approvalCards = new Map<string, { id: string; state: "approve" | "merge"; head: string }>();
  private approvalDismissed = new Map<string, string>();

  /**
   * While the PR waits on a human: "needs an approval" (with the link), then "approved — merge it"
   * (one click adds it to the merge queue). Closes itself once GitHub moves on.
   */
  private syncApprovalCard(key: string, pull: gh.GhPull, status: gh.PrStatus) {
    const auto = getSettings().github.autoMerge && this.bag<string>("autoMergeFailed").get(key) !== pull.head.sha;
    const want: "approve" | "merge" | undefined =
      pull.merged || pull.state !== "open" || status.queue ? undefined : status.reviewDecision === "APPROVED" ? (auto ? undefined : "merge") : "approve";
    const cur = this.approvalCards.get(key);
    const head = pull.head.sha;
    if (cur && (cur.state !== want || cur.head !== head)) {
      this.approvalCards.delete(key);
      this.interactions.cancel(cur.id);
    }
    if (!want || this.approvalCards.has(key) || this.approvalDismissed.get(key) === `${want}:${head}`) return;
    const who = status.approvedBy.length ? ` Approved by ${status.approvedBy.join(", ")}.` : "";
    const codex = this.mustTicket(key).codex?.note ?? "Codex review done";
    const { id, done } = this.interactions.askWithId({
      ticketKey: key,
      stage: "merge",
      kind: "decision",
      title: want === "approve" ? `PR #${pull.number} is waiting for an approval on GitHub` : `PR #${pull.number} is approved — ready to merge`,
      description:
        want === "approve"
          ? `${codex}. master needs a second approval before it can merge.\n${pull.html_url}\nThis card closes by itself once someone approves.`
          : `${codex}.${who}\n${pull.html_url}`,
      options:
        want === "approve"
          ? [{ id: "ok", label: "Got it", variant: "outline" }]
          : [
              { id: "merge", label: "Merge (add to the merge queue)" },
              { id: "later", label: "Not now", variant: "outline" },
            ],
    });
    if (!id) return;
    this.approvalCards.set(key, { id, state: want, head });
    void done.then(async (res) => {
      if (this.approvalCards.get(key)?.id === id) this.approvalCards.delete(key);
      if (!res || res.kind !== "decision") return; // closed by the dashboard (GitHub moved on)
      if (res.optionId === "merge") {
        try {
          await this.merge(key);
        } catch (e) {
          this.store.log(key, "merge", "error", `Merge failed: ${(e as Error).message}`);
        }
      } else this.approvalDismissed.set(key, `${want}:${head}`);
    });
  }

  /** Second approval: ask the configured reviewers on GitHub and send them the PR link on Slack (once per PR). */
  private async requestReview(key: string) {
    const s = getSettings();
    const pr = this.mustTicket(key).pr;
    if (!pr?.number || pr.merged || pr.state === "closed") return;
    const reviewers = (s.github.reviewers ?? []).map((r) => r.trim()).filter(Boolean);
    if (reviewers.length && !pr.reviewRequestedAt) {
      try {
        await gh.requestReviewers(s, pr.number, reviewers);
        this.store.updateTicket(key, (x) => x.pr && Object.assign(x.pr, { reviewers, reviewRequestedAt: new Date().toISOString() }));
        this.store.log(key, "pr", "info", `👀 Review requested from ${reviewers.join(", ")} on #${pr.number}`);
      } catch (e) {
        this.store.log(key, "pr", "error", `Could not request the review from ${reviewers.join(", ")}: ${(e as Error).message}`);
      }
    }
    if (pr.slackSentAt || !pr.url) return;
    if (!slackConfigured(s)) {
      if (!pr.slackError) {
        this.store.updateTicket(key, (x) => x.pr && (x.pr.slackError = "Slack is not configured"));
        this.store.log(key, "pr", "info", "Slack is not configured (Settings → Slack) — the PR link was not sent to the reviewer");
      }
      return;
    }
    try {
      await dmReviewer(s, `<${pr.url}|#${pr.number} ${(pr.title ?? "").replace(/[<>|]/g, "")}>`);
      this.store.updateTicket(key, (x) => x.pr && Object.assign(x.pr, { slackSentAt: new Date().toISOString(), slackError: undefined }));
      this.store.log(key, "pr", "info", `💬 PR #${pr.number} sent to ${s.slack.reviewer} on Slack`);
    } catch (e) {
      const msg = (e as Error).message;
      const same = this.mustTicket(key).pr?.slackError === msg;
      this.store.updateTicket(key, (x) => x.pr && (x.pr.slackError = msg));
      // Retried while the PR waits: the same error is logged once, not on every try.
      if (!same) this.store.log(key, "pr", "error", `Could not send the PR on Slack: ${msg}`);
    }
  }

  /**
   * Approved and Codex is done: merge (or enter the merge queue) without asking. Waits for the required checks
   * (GitHub refuses the merge while they run); if the merge queue drops the PR, it is sent again — three tries per
   * head commit, then the "Merge" card takes over.
   */
  private async autoMerge(key: string, pull: gh.GhPull, status: gh.PrStatus) {
    if (!getSettings().github.autoMerge) return;
    if (pull.mergeable_state === "dirty") return; // conflicts: syncBase brings master in first
    const failed = this.bag<string>("autoMergeFailed");
    if (failed.get(key) === pull.head.sha) return;
    // Failing checks: never merge (the CI card says what is failing).
    if (status.ci.failing.length) return;
    // Checks still running: wait for them — unless they look stuck (an optional check that never reports), then let
    // GitHub decide whether the required ones are done.
    const pendingSince = this.bag<{ sha: string; at: number }>("ciPendingSince");
    if (status.ci.pending.length || status.ci.state === "PENDING" || status.ci.state === "EXPECTED") {
      const p = pendingSince.get(key);
      const from = p?.sha === pull.head.sha ? p.at : Date.now();
      if (p?.sha !== pull.head.sha) pendingSince.set(key, { sha: pull.head.sha, at: from });
      if (Date.now() - from < 45 * 60_000) return;
    } else pendingSince.delete(key);
    const tries = this.bag<{ sha: string; at: number; n: number }>("autoMergeTries");
    const prev = tries.get(key);
    const same = prev?.sha === pull.head.sha;
    if (same && Date.now() - prev.at < 10 * 60_000) return; // give the merge queue time
    if (same && prev.n >= 3) {
      failed.set(key, pull.head.sha);
      this.store.log(key, "merge", "error", `Sent #${pull.number} to merge ${prev.n} times and it is still not merged nor queued — merge it from the card`);
      return;
    }
    tries.set(key, { sha: pull.head.sha, at: Date.now(), n: same ? prev.n + 1 : 1 });
    this.store.log(key, "merge", "info", `🤖 Approved and CI green — merging #${pull.number} automatically${same ? ` (try ${prev.n + 1}: it left the merge queue without merging)` : ""}`);
    try {
      const res = await this.merge(key);
      this.store.updateTicket(key, (x) => x.pr && (x.pr.autoMergedAt = new Date().toISOString()));
      this.setSummary(key, "merge", `🤖 ${res.message}`);
    } catch (e) {
      if (gh.isChecksPendingError(e)) {
        // Checks GitHub requires but the rollup did not show yet: not a real try — again in ~2 min.
        tries.set(key, { sha: pull.head.sha, at: Date.now() - 8 * 60_000, n: same ? prev.n : 0 });
        this.store.log(key, "merge", "info", `Merge not possible yet — required checks still running: ${(e as Error).message.slice(0, 200)}`);
        return;
      }
      failed.set(key, pull.head.sha);
      this.store.log(key, "merge", "error", `Automatic merge failed: ${(e as Error).message} — merge it from the card`);
    }
  }

  /** One card per head commit while its checks fail; it closes by itself once they pass (or a new commit arrives). */
  private syncCiCard(key: string, pull: gh.GhPull, ci: gh.CiStatus) {
    const cards = this.bag<{ id: string; sig: string }>("ciCards");
    const cur = cards.get(key);
    const sig = ci.failing.length && !pull.merged && pull.state === "open" ? `${pull.head.sha}:${ci.failing.join(",")}` : "";
    if (cur && cur.sig !== sig) {
      cards.delete(key);
      this.interactions.cancel(cur.id);
      if (!sig) this.store.log(key, "merge", "info", "✔ CI is no longer failing");
    }
    if (!sig || cards.has(key) || this.bag<string>("ciDismissed").get(key) === sig) return;
    this.store.log(key, "merge", "error", `❌ CI is failing on #${pull.number}: ${ci.failing.join(", ")}`);
    const { id, done } = this.interactions.askWithId({
      ticketKey: key,
      stage: "merge",
      kind: "decision",
      title: `${key}: CI is failing on PR #${pull.number}`,
      description: `Failing checks: ${ci.failing.join(", ")}
${pull.html_url}/checks
Fix them or re-run them on GitHub: with auto-merge on, the PR merges by itself once they pass and it is approved. This card closes by itself when they pass.`,
      options: [{ id: "ok", label: "Got it", variant: "outline" }],
    });
    if (!id) return;
    cards.set(key, { id, sig });
    void done.then((res) => {
      if (cards.get(key)?.id === id) cards.delete(key);
      if (res?.kind === "decision") this.bag<string>("ciDismissed").set(key, sig);
    });
  }

  // ------------------------------------------------------------------ related work (before the triage)

  /** Same bank / connector tickets and PRs on the driver; open tickets are picked up too (unless this one was). */
  private async checkRelated(key: string) {
    const s = getSettings();
    if (!s.pipeline.relatedCheck) return;
    const t = this.mustTicket(key);
    let found: Awaited<ReturnType<typeof findRelated>>;
    try {
      found = await findRelated(s, t);
    } catch (e) {
      this.store.updateTicket(key, (x) => (x.related = { checkedAt: new Date().toISOString(), tickets: [], pulls: [], error: (e as Error).message }));
      this.store.log(key, "triage", "error", `Related work: ${(e as Error).message}`);
      return;
    }
    const { candidates, ...related } = found;
    const work: RelatedWork = { ...related, sameFixAs: t.related?.sameFixAs };
    // Picked up from here: assign to me, In Progress, start the pipeline. Never from a ticket that was itself picked up.
    if (s.pipeline.relatedAutoStart && !t.origin && candidates.length) {
      const me = jiraConfigured(s) ? await jiraMyself(s).catch(() => undefined) : undefined;
      let started = 0;
      for (const c of candidates) {
        const row = work.tickets.find((x) => x.key === c.key)!;
        if (!c.open) continue;
        if (t.group?.keys.includes(c.key)) {
          row.note = "part of this joint ticket";
          continue;
        }
        if (this.store.getTicket(c.key)) {
          row.note = "already on the dashboard";
          continue;
        }
        const st = project().jira.statuses;
        if ([st.new, st.triage, "new", "triage"].some((x) => x.toLowerCase() === c.status.toLowerCase())) {
          row.note = "still in triage — the triage desk takes it first";
          continue;
        }
        if (c.assigneeId && me && c.assigneeId !== me.accountId && !/ready to do|backlog/i.test(c.status)) {
          row.note = `${c.assignee} is working on it`;
          continue;
        }
        if (started >= s.pipeline.relatedMax) {
          row.note = `over the limit of ${s.pipeline.relatedMax} per ticket`;
          continue;
        }
        try {
          const { startTicket } = await import("./queue");
          await startTicket(c.key);
          this.store.updateTicket(c.key, (x) => (x.origin = { kind: "related", from: key, at: new Date().toISOString() }));
          this.store.log(c.key, "intake", "info", `🔗 Picked up because it looks related to ${key} (same bank / connector)`);
          row.started = true;
          started += 1;
        } catch (e) {
          row.note = `could not pick it up: ${(e as Error).message}`;
        }
      }
    }
    this.store.updateTicket(key, (x) => (x.related = work));
    const picked = work.tickets.filter((x) => x.started).map((x) => x.key);
    this.store.log(
      key,
      "triage",
      "info",
      `🔗 Related work (${work.connector ?? "?"}): ${work.tickets.length} ticket(s), ${work.pulls.length} PR(s)${work.pulls.length ? ` — ${work.pulls.map((p) => `#${p.number} ${p.merged ? (p.inProduction ? "in production" : "merged") : p.state}`).join(", ")}` : ""}${
        picked.length ? ` · picked up ${picked.join(", ")}` : ""
      }`,
    );
  }

  /**
   * The triage says another ticket's fix covers this one. Wait until that PR is merged and in production, then skip
   * straight to the refresh + production check of this ticket. If that fix goes away, carry on with a fix of our own.
   */
  private async followSiblingFix(key: string, ref: { ticket?: string; pr?: number; reason?: string }): Promise<Outcome | undefined> {
    const s = getSettings();
    const label = [ref.ticket, ref.pr ? `#${ref.pr}` : ""].filter(Boolean).join(" ");
    const setState = (state: NonNullable<RelatedWork["sameFixAs"]>["state"]) =>
      this.store.updateTicket(key, (x) => {
        x.related ??= { checkedAt: new Date().toISOString(), tickets: [], pulls: [] };
        x.related.sameFixAs = { ...ref, state };
      });
    this.store.log(key, "triage", "info", `🔗 Same fix as ${label}${ref.reason ? ` — ${ref.reason}` : ""}`);
    for (;;) {
      const sibling = ref.ticket ? this.store.getTicket(ref.ticket) : undefined;
      const n = ref.pr ?? sibling?.pr?.number;
      if (!n) {
        const active = sibling && !["failed", "cancelled"].includes(sibling.status) && !(sibling.status === "pending" || sibling.status === "done");
        if (!active) {
          setState("gone");
          this.store.log(key, "triage", "info", `${label} has no PR to follow — carrying on with this ticket's own fix`);
          return undefined;
        }
        setState("waiting");
        this.store.setStage(key, "triage", { status: "waiting", summary: `Waiting for ${label} to open its PR (same fix)` });
      } else {
        const pull = await this.external(key, "triage", "Reading the sibling PR", () => gh.getPull(s, n));
        if (pull.state === "closed" && !pull.merged) {
          setState("gone");
          this.store.log(key, "triage", "info", `#${n} was closed without merging — carrying on with this ticket's own fix`);
          return undefined;
        }
        let live = pull.merged && pull.merge_commit_sha ? await inProduction(s, pull.merge_commit_sha) : false;
        // The cluster cannot be read: like the deploy stage, trust the rollout timeout after the merge.
        if (live === undefined) live = Boolean(pull.merged_at && Date.now() - Date.parse(pull.merged_at) > s.deploy.timeoutMin * 60_000);
        if (live) {
          setState("in-production");
          this.store.updateTicket(key, (x) => {
            for (const st of ["fix", "test", "pr", "codex", "merge", "deploy"] as StageId[]) x.stages[st] = { id: st, status: "skipped", summary: `Fixed by #${n}${ref.ticket ? ` (${ref.ticket})` : ""} — already in production` };
          });
          this.store.log(key, "triage", "info", `✔ #${n} is in production — refreshing this ticket's connections to check it`);
          return { type: "done", summary: `Same fix as ${label} — already in production; refresh + check only` };
        }
        setState("waiting");
        this.store.setStage(key, "triage", {
          status: "waiting",
          summary: pull.merged ? `Waiting for #${n} (${ref.ticket ?? "same fix"}) to reach production` : `Waiting for #${n} (${ref.ticket ?? "same fix"}) to merge`,
        });
      }
      this.store.updateTicket(key, (x) => (x.status = "waiting"));
      await this.sleep(key, Math.max(s.pipeline.pollSeconds, 60) * 5_000);
      this.store.setStage(key, "triage", { status: "running" });
      this.store.updateTicket(key, (x) => (x.status = "running"));
    }
  }

  // ------------------------------------------------------------------ learnings (on resolve)

  /** Resolved: Claude proposes a note for the knowledge base the triage reads; it is written only when you approve it. */
  async proposeLearning(key: string) {
    const s = getSettings();
    const t = this.store.getTicket(key);
    if (!t || !s.pipeline.learnings) return;
    if (t.learning && t.learning.at >= cycleStart(t) && t.learning.status !== "failed") return;
    if (this.agent.isRunning(key)) return;
    this.store.updateTicket(key, (x) => (x.learning = { status: "drafting", at: new Date().toISOString() }));
    this.store.log(key, "verify", "info", "📝 Looking for something worth a memory note");
    let j: Record<string, unknown> | null = null;
    try {
      const keepSession = t.agent.sessionId;
      const res = await this.agent.run({ key, stage: "verify", prompt: P.learningPrompt(t, s.memoryDir), cwd: s.repoPath, requireJson: true });
      this.store.updateTicket(key, (x) => (x.agent.sessionId = keepSession));
      j = res.json;
      if (!j) throw new Error("no JSON in Claude's answer");
    } catch (e) {
      this.store.updateTicket(key, (x) => (x.learning = { status: "failed", at: new Date().toISOString(), summary: (e as Error).message }));
      this.store.log(key, "verify", "error", `Memory note: ${(e as Error).message}`);
      return;
    }
    const reason = typeof j.reason === "string" ? j.reason : "";
    const file = typeof j.file === "string" ? j.file.trim() : "";
    const content = typeof j.content === "string" ? j.content.trim() : "";
    if (j.save !== true || !/^[a-z0-9][a-z0-9-]*\.md$/.test(file) || file === "MEMORY.md" || !content.startsWith("---")) {
      this.store.updateTicket(key, (x) => (x.learning = { status: "none", at: new Date().toISOString(), summary: reason || "Nothing new to keep" }));
      this.store.log(key, "verify", "info", `📝 No memory note: ${reason || "nothing new to keep"}`);
      return;
    }
    const update = j.action === "update" && fs.existsSync(path.join(s.memoryDir, file));
    const indexLine = typeof j.indexLine === "string" && j.indexLine.trim().startsWith("- [") ? j.indexLine.trim() : `- [${file.replace(/\.md$/, "")}](${file}) — ${reason.slice(0, 100)}`;
    this.store.updateTicket(key, (x) => (x.learning = { status: "proposed", at: new Date().toISOString(), file, summary: reason }));
    const { done } = this.interactions.askWithId({
      ticketKey: key,
      stage: "verify",
      kind: "decision",
      title: `${update ? "Update" : "Save"} what ${key} taught · ${file}`,
      description: `${reason}\n\nIndex line: ${indexLine}\nIt goes to ${s.memoryDir} — every future triage reads it.`,
      options: [
        { id: "save", label: update ? "Update the note" : "Save the note" },
        { id: "skip", label: "Not worth keeping", variant: "outline" },
      ],
      editable: { label: `Memory note · ${file}`, text: content },
      recommended: "save",
    });
    const res = await done;
    if (!res || res.kind !== "decision") return;
    if (res.optionId !== "save") {
      this.store.updateTicket(key, (x) => x.learning && (x.learning.status = "skipped"));
      this.store.log(key, "verify", "user", "📝 Memory note skipped");
      return;
    }
    try {
      const body = (res.text ?? content).trim();
      fs.writeFileSync(path.join(s.memoryDir, file), `${body}\n`);
      const indexFile = path.join(s.memoryDir, "MEMORY.md");
      const lines = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, "utf8").replace(/\n+$/, "").split("\n") : [];
      const at = lines.findIndex((l) => l.includes(`](${file})`));
      if (at >= 0) lines[at] = indexLine;
      else lines.push(indexLine);
      fs.writeFileSync(indexFile, `${lines.join("\n")}\n`);
      this.store.updateTicket(key, (x) => x.learning && Object.assign(x.learning, { status: "saved", at: new Date().toISOString() }));
      this.store.log(key, "verify", "result", `📝 Memory note ${at >= 0 ? "updated" : "saved"}: ${file}`);
    } catch (e) {
      this.store.updateTicket(key, (x) => x.learning && (x.learning.status = "failed"));
      this.store.log(key, "verify", "error", `Could not write the memory note: ${(e as Error).message}`);
    }
  }

  /** HARD RULE: driver tickets change only the driver folder. Reverts (and commits) anything else; returns what was reverted. */
  private async enforceDriverScope(key: string): Promise<string[]> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const dirs = P.driverDirs(t);
    if (!t.workspace || !dirs.length) {
      if (t.workspace) this.store.log(key, "fix", "error", "Could not tell the driver folder — scope not enforced; check the PR files by hand");
      return [];
    }
    const reverted = await keepInsideDir(t.workspace.path, s.github.baseBranch, dirs, key);
    if (reverted.length) {
      this.store.log(key, "fix", "error", `Reverted changes outside ${dirs.join(", ")} (driver tickets stay inside the driver): ${reverted.join(", ")}`);
      this.store.updateTicket(key, (x) => x.fix && (x.fix.reverted = [...new Set([...(x.fix.reverted ?? []), ...reverted])]));
    }
    return reverted;
  }

  /**
   * Every driver change ships with the driver's mapping/coverage.json (document-driver-coverage skill): run it in a
   * separate, lighter session right before the branch is pushed, and commit the draft on the same branch. It reruns
   * only when the driver diff changed since the last coverage pass. Never blocks the fix: a failure is logged and kept
   * on the ticket.
   */
  private async ensureCoverage(key: string, stage: StageId) {
    const t = this.mustTicket(key);
    // A joint ticket (many Jira tickets in one PR) never ships coverage: one pass per driver would hold the PR for
    // hours and bloat the diff. The drivers' coverage is documented on their own single-ticket work.
    if (t.group?.keys?.length) {
      if (!t.coverageSkipped) {
        this.store.log(key, stage, "info", `Driver coverage skipped: joint ticket (${t.group.keys.length + 1} tickets)`);
        this.store.updateTicket(key, (x) => (x.coverageSkipped = true));
      }
      return;
    }
    const dirs = P.driverDirs(t);
    for (const [i, dir] of dirs.entries()) await this.ensureCoverageOf(key, stage, dir, i === 0);
  }

  /** The coverage pass of one driver folder (the first is the ticket's `coverage`, the others `coverageByDir`). */
  private async ensureCoverageOf(key: string, stage: StageId, dir: string, first: boolean) {
    const s = getSettings();
    const t = this.mustTicket(key);
    if (!s.pipeline.coverage || !project().paths.coverageDocument || !t.workspace || t.group?.keys?.length) return; // joint ticket: see ensureCoverage
    const wt = t.workspace.path;
    const draft = P.coverageDocument(dir);
    const fingerprintOf = async () =>
      createHash("sha1")
        .update(await git(wt, ["diff", `origin/${s.github.baseBranch}...HEAD`, "--", dir, `:(exclude)${draft}`]))
        .digest("hex");

    const fingerprint = await fingerprintOf();
    if (fingerprint === createHash("sha1").update("").digest("hex")) return; // nothing changed in the driver itself
    const prev = first ? t.coverage : t.coverageByDir?.[dir];
    if (prev?.status === "done" && prev.fingerprint === fingerprint) return;

    const exists = fs.existsSync(path.join(wt, draft));
    const prevSession = t.agent.sessionId;
    const record = (c: CoverageInfo) =>
      this.store.updateTicket(key, (x) => {
        if (first) x.coverage = c;
        else x.coverageByDir = { ...x.coverageByDir, [dir]: c };
      });
    this.store.log(key, stage, "info", `${exists ? "Updating" : "Creating"} the driver coverage (${draft}) with ${s.pipeline.coverageModel || s.claude.model}`);
    try {
      await this.waitAgentIdle(key);
      const res = await this.agent.run({
        key,
        stage,
        prompt: P.coveragePrompt(t, dir, s.github.baseBranch, exists),
        cwd: wt,
        requireJson: true,
        model: s.pipeline.coverageModel || undefined,
      });
      this.checkCancelled(key);
      // The draft is a new, untracked file on a first run: isDirty() would not see it.
      const pending = async () => (await git(wt, ["status", "--porcelain", "--", draft])).trim().length > 0;
      if (await pending()) {
        await git(wt, ["add", "--", draft]);
        await git(wt, ["commit", "-q", "-m", P.coverageCommitMessage(t, key, exists)]);
      }
      if (await isDirty(wt)) await git(wt, ["stash", "push", "-q", "-m", `${key} coverage leftovers`]);
      await this.enforceDriverScope(key);
      const j = res.json ?? {};
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
      const mode = j.mode === "created" || j.mode === "updated" || j.mode === "unchanged" ? j.mode : undefined;
      const STEPS = ["code", "sources", "dropped", "catalog", "stored", "compiled"];
      const raw = j.checks && typeof j.checks === "object" ? (j.checks as Record<string, unknown>) : {};
      const checks = Object.fromEntries(STEPS.map((k) => [k, raw[k] === true]));
      const missing = STEPS.filter((k) => !checks[k]);
      if (missing.length) this.store.log(key, stage, "error", `Coverage steps not completed: ${missing.join(", ")}`);
      record({
        checks,
        status: "done",
        at: new Date().toISOString(),
        fingerprint: await fingerprintOf(),
        mode,
        path: fs.existsSync(path.join(wt, draft)) ? draft : undefined,
        summary: str(j.summary),
        published: j.published === true,
        pending: str(j.pending),
      });
      this.store.log(key, stage, "info", `Coverage ${mode ?? "done"}${j.published === true ? " · published to the tracker" : ""}${str(j.pending) ? ` · pending: ${str(j.pending)}` : ""}`);
    } catch (e) {
      if (e instanceof CancelledError || e instanceof PausedError) throw e;
      const msg = (e as Error).message;
      record({ status: "failed", at: new Date().toISOString(), fingerprint, error: msg.slice(0, 500) });
      this.store.log(key, stage, "error", `Driver coverage failed (the PR goes ahead without it): ${msg}`);
    } finally {
      // The coverage ran in its own session: later stages (Codex, chat) resume the fix session.
      if (prevSession) this.store.updateTicket(key, (x) => (x.agent.sessionId = prevSession));
    }
  }

  /** Changed top-level folders → production image names (Settings → Deploy → image map). */
  private deployImages(t: Ticket): string[] {
    const s = getSettings();
    const dirs = new Set((t.fix?.filesChanged ?? []).map((f) => f.split("/")[0]).filter(Boolean));
    if (!dirs.size && t.triage?.driverFile) dirs.add(t.triage.driverFile.split("/")[0]);
    if (!dirs.size && project().deploy.defaultFolder) dirs.add(project().deploy.defaultFolder);
    return [...new Set([...dirs].map((d) => s.deploy.imageMap[d] ?? d))];
  }

  private async deploy(key: string): Promise<Outcome> {
    let t = this.mustTicket(key);
    this.store.setStage(key, "deploy", { status: "waiting", summary: "Waiting for the production rollout" });
    this.store.updateTicket(key, (x) => (x.status = "waiting"));

    // The merge commit is what production must be running (or a descendant of it).
    if (!t.pr?.mergeCommitSha && t.pr?.number) {
      const pull = await this.external(key, "deploy", "Reading the merge commit", () => gh.getPull(getSettings(), t.pr!.number!));
      this.recordPull(key, pull);
      t = this.mustTicket(key);
    }
    const mergeSha = t.pr?.mergeCommitSha;
    const images = this.deployImages(t);
    const mergedAt = t.pr?.mergedAt ? new Date(t.pr.mergedAt).getTime() : Date.now();
    this.store.updateTicket(key, (x) => (x.deploy = { method: "kubectl", mergeSha, images, targets: [] }));

    const contains = new Map<string, boolean>();
    let kubeFailures = 0;
    let deadline = mergedAt + getSettings().deploy.timeoutMin * 60_000;
    for (;;) {
      const s = getSettings();
      const elapsedMin = (Date.now() - mergedAt) / 60_000;

      if (!mergeSha) return this.deployByTimer(key, mergedAt, "GitHub did not report a merge commit");

      const targets: { name: string; image: string; tag: string; sha?: string; ready: boolean; includesFix: boolean }[] = [];
      try {
        for (const image of images) {
          for (const w of await k8s.workloadsForImage(s, image)) {
            let inc = false;
            if (w.sha) {
              if (!contains.has(w.sha)) {
                contains.set(w.sha, await this.external(key, "deploy", "Comparing commits", () => gh.commitContains(getSettings(), w.sha!, mergeSha)));
              }
              inc = contains.get(w.sha)!;
            }
            targets.push({ ...w, includesFix: inc });
          }
        }
      } catch (e) {
        if (e instanceof CancelledError) throw e;
        const msg = (e as Error).message;
        kubeFailures += 1;
        // No kubectl at all, or several failures in a row: stop verifying and use the timer.
        if (/not installed/.test(msg) || kubeFailures >= 5) {
          this.store.log(key, "deploy", "error", `Cannot read the production rollout (${msg}) — falling back to the ${s.pipeline.deployWaitMin}-minute timer`);
          return this.deployByTimer(key, mergedAt, msg);
        }
        this.store.setStage(key, "deploy", { error: `kubectl: ${msg.slice(0, 200)} · retry ${kubeFailures}/5` });
        await this.sleep(key, Math.min(s.pipeline.pollSeconds, 60) * 1000);
        continue;
      }
      if (kubeFailures) this.store.setStage(key, "deploy", { error: undefined });
      kubeFailures = 0;

      const missing = images.filter((im) => !targets.some((x) => x.image === im));
      const done = targets.filter((x) => x.includesFix && x.ready).length;
      const deployed = targets.length > 0 && !missing.length && done === targets.length;
      this.store.updateTicket(key, (x) => {
        x.deploy = { ...x.deploy!, targets, checkedAt: new Date().toISOString(), error: missing.length ? `No deployment runs ${missing.join(", ")}` : undefined };
        if (deployed && !x.deploy.deployedAt) x.deploy.deployedAt = new Date().toISOString();
      });

      if (deployed) {
        // Record when the rollout really happened (ReplicaSet creation), not when this poll noticed it.
        let rolledAt: string | undefined;
        try {
          const shas = [mergeSha, ...new Set(targets.map((x) => x.sha).filter((x): x is string => Boolean(x)))];
          for (const image of images) {
            const at = await k8s.rolloutTime(s, image, shas);
            if (at && (!rolledAt || at > rolledAt)) rolledAt = at;
          }
        } catch {
          rolledAt = undefined;
        }
        if (rolledAt) this.store.updateTicket(key, (x) => (x.deploy = { ...x.deploy!, deployedAt: new Date(rolledAt!).toISOString() }));
        const tag = targets[0]?.tag ?? "";
        this.store.log(key, "deploy", "info", `Production runs ${images.join(", ")}:${tag} — includes ${mergeSha.slice(0, 8)} on all ${targets.length} deployment(s)`);
        return { type: "done", summary: `✔ In production · ${images.join(", ")} ${tag.split("-").pop()?.slice(0, 8)} on ${targets.length}/${targets.length} deployment(s)` };
      }
      if (Date.now() > deadline) {
        const choice = await this.decide(
          key,
          "deploy",
          `Rollout not finished ${Math.round(elapsedMin)} min after merge`,
          `${done}/${targets.length} ${images.join(", ")} deployment(s) run ${mergeSha.slice(0, 8)} and are ready.${missing.length ? ` Not found: ${missing.join(", ")}.` : ""}`,
          [
            { id: "wait", label: "Keep waiting" },
            { id: "continue", label: "Continue to the refresh", variant: "outline" },
          ],
        );
        if (choice === "continue") return { type: "done", summary: `Continued by the user with ${done}/${targets.length} deployment(s) updated` };
        deadline = Date.now() + s.deploy.timeoutMin * 60_000;
        this.store.setStage(key, "deploy", { status: "waiting" });
        this.store.updateTicket(key, (x) => (x.status = "waiting"));
        continue;
      }
      const updated = targets.filter((x) => x.includesFix).length;
      this.setSummary(
        key,
        "deploy",
        missing.length
          ? `No production deployment found for ${missing.join(", ")}`
          : `Rolling out ${mergeSha.slice(0, 8)} · ${updated}/${targets.length} updated, ${done} ready · ${Math.round(elapsedMin)} min since merge`,
      );
      await this.sleep(key, Math.min(s.pipeline.pollSeconds, 60) * 1000);
    }
  }

  /** Without cluster access, fall back to a fixed wait after the merge. */
  private async deployByTimer(key: string, mergedAt: number, reason: string): Promise<Outcome> {
    this.store.updateTicket(key, (x) => (x.deploy = { ...(x.deploy ?? { images: [], targets: [] }), method: "timer", error: reason }));
    for (;;) {
      const s = getSettings();
      const readyAt = mergedAt + s.pipeline.deployWaitMin * 60_000;
      const left = readyAt - Date.now();
      if (left <= 0) return { type: "done", summary: `Deploy window over (${s.pipeline.deployWaitMin} min after merge — rollout not verified: ${reason})` };
      this.setSummary(key, "deploy", `Waiting for the deploy · ready at ${new Date(readyAt).toLocaleTimeString()} (not verified: ${reason})`);
      await this.sleep(key, Math.min(left, 30_000));
    }
  }

  private async refresh(key: string): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const tokens = this.connectionTokens(t);
    if (!tokens.length) {
      this.store.updateTicket(key, (x) => (x.refresh = { tokens: [], skippedReason: "No connection id to refresh" }));
      return { type: "skipped", summary: "No connection id to refresh" };
    }
    if (!platformConfigured(s) || !platformProfile()?.refresh) {
      const reason = "No platform refresh in the project profile";
      this.store.updateTicket(key, (x) => (x.refresh = { tokens, skippedReason: reason }));
      return { type: "skipped", summary: reason };
    }

    const levels: ScaLevel[] = [t.triage?.sca ?? "Unknown"];
    for (const tok of tokens) {
      try {
        levels.push(scaFromTasks((await searchTasks(s, tok, 10)).tasks));
      } catch {
        levels.push("Unknown");
      }
    }
    const sca: ScaLevel = levels.includes("Always")
      ? "Always"
      : levels.includes("Maybe")
        ? "Maybe"
        : levels.every((l) => l === "No" || l === "Unknown") && levels.includes("No")
          ? "No"
          : "Unknown";

    const forced = this.forceRefresh.delete(key);
    if (!forced && sca === "Always") {
      const reason = "The connection needs SCA — a refresh would ask the customer for a code";
      this.store.updateTicket(key, (x) => (x.refresh = { tokens, skippedReason: reason }));
      return { type: "skipped", summary: reason };
    }
    if (!forced && sca !== "No") {
      const choice = await this.decide(
        key,
        "refresh",
        `Refresh ${tokens.join(", ")} in production?`,
        `SCA for this connection is "${sca}". If the bank asks for SCA, the refresh fails (or pings the customer).`,
        [
          { id: "refresh", label: `Refresh with ${s.pipeline.refreshYears}-year limits` },
          { id: "skip", label: "Skip the production refresh", variant: "outline" },
        ],
      );
      if (choice === "skip") {
        this.store.updateTicket(key, (x) => (x.refresh = { tokens, skippedReason: "Skipped by the user (SCA)" }));
        return { type: "skipped", summary: "Skipped by the user (SCA)" };
      }
    }

    const startDate = new Date();
    startDate.setFullYear(startDate.getFullYear() - s.pipeline.refreshYears);
    const start = startDate.toISOString().slice(0, 10);
    await bulkRefresh(s, tokens, start);
    const triggeredAt = new Date().toISOString();
    this.store.updateTicket(key, (x) => (x.refresh = { tokens, start, triggeredAt }));
    this.store.log(key, "refresh", "info", `Refresh sent for ${tokens.join(", ")} with limits.dates.start=${start}`);
    return { type: "done", summary: `Refresh sent · dates.start=${start}` };
  }

  private async verify(key: string): Promise<Outcome> {
    const t0 = this.mustTicket(key);
    if (t0.blocker) return this.waitBlocked(key);
    // Proactive login-error fix in production: say it is being watched, then wait for a task that logs in.
    const flags = ticketFlags(t0);
    if (flags.proactive && flags.loginError && t0.pr?.merged && !t0.monitorDoneAt) return this.startMonitor(key);
    // Refresh skipped for SCA: a reauth only makes sense when a fix shipped and needs a run to be checked.
    // With no code change, the answer is whatever the triage found — never a blanket "reauth".
    if (!t0.refresh?.triggeredAt && t0.refresh?.skippedReason?.includes("SCA") && t0.refresh.tokens.length) {
      if (t0.pr?.merged) return this.awaitReauth(key, t0.refresh.tokens, "skipped");
      await this.proposeTriageReply(key);
      return { type: "skipped", summary: "No change shipped and the connection needs SCA — answered on Jira from the triage" };
    }
    if (!t0.refresh?.triggeredAt) return { type: "skipped", summary: t0.refresh?.skippedReason ?? "No refresh was run" };
    // Resumed after a failed check of this same refresh: go straight to the re-investigation.
    const v = t0.verify;
    const reviewedSince = (t0.prodReviews ?? []).some((r) => v?.checkedAt && r.at >= v.checkedAt);
    if (v && v.ok === false && v.summary && v.checkedAt && v.checkedAt >= t0.refresh.triggeredAt && !reviewedSince) {
      return this.reinvestigate(key, "after-refresh", v.summary);
    }
    const since = new Date(t0.refresh.triggeredAt).getTime() - 120_000;
    this.store.setStage(key, "verify", { status: "waiting", summary: "Waiting for the refresh tasks to finish" });
    this.store.updateTicket(key, (x) => (x.status = "waiting"));

    let settledPolls = 0;
    for (;;) {
      const s = getSettings();
      const tasks: VerifyInfo["tasks"] = [];
      for (const tok of t0.refresh.tokens) {
        // A platform blip during a long wait retries instead of failing the stage.
        const { tasks: ts } = await this.external(key, "verify", "Reading the refresh tasks", () => searchTasks(getSettings(), tok, 20));
        tasks.push(...ts.filter((x) => x.startAt && new Date(x.startAt).getTime() >= since).map((x) => ({ ...x, token: tok })));
      }
      this.store.updateTicket(key, (x) => (x.verify = { ...(x.verify ?? {}), tasks, checkedAt: new Date().toISOString() }));
      const running = tasks.filter(isRunningTask);
      settledPolls = tasks.length && !running.length ? settledPolls + 1 : 0;
      if (settledPolls >= 2) break;
      const elapsedMin = (Date.now() - since) / 60_000;
      if (elapsedMin > s.pipeline.verifyTimeoutMin) throw new Error(`Refresh tasks did not finish within ${s.pipeline.verifyTimeoutMin} min`);
      this.setSummary(key, "verify", tasks.length ? `${running.length} task(s) still running…` : "Waiting for the refresh task to start…");
      await this.sleep(key, Math.min(s.pipeline.pollSeconds, 30) * 1000);
    }

    const tasks = this.mustTicket(key).verify!.tasks;
    // The bank asked for SCA / 2FA: only the customer can unblock it by re-authenticating.
    if (tasks.some(needsSca) && this.mustTicket(key).pr?.merged) return this.awaitReauth(key, [...new Set(tasks.filter(needsSca).map((x) => x.token))], "refresh");
    const bad = tasks.filter(isBadTask);
    this.store.setStage(key, "verify", { status: "running", summary: "Claude is checking the data in production" });
    this.store.updateTicket(key, (x) => (x.status = "running"));
    const targets = await this.jiraTargets(key);
    const res = await this.runAgent(key, "verify", P.verifyPrompt(this.mustTicket(key), targets), { requireJson: true });
    const agentOk = res.json?.ok === true;
    const summary = String(res.json?.summary ?? res.text.slice(0, 500));
    const ok = !bad.length && agentOk;
    this.store.updateTicket(key, (x) => (x.verify = { ...x.verify!, ok, summary }));
    if (!ok) {
      const failure = bad.length ? `${bad.length} refresh task(s) did not finish cleanly: ${bad.map((b) => `${b.type} ${b.resultStatus}`).join(", ")}. ${summary}` : summary;
      this.store.log(key, "verify", "info", `Production check failed — looking again at the newest tasks and the driver: ${failure.slice(0, 300)}`);
      return this.reinvestigate(key, "after-refresh", failure);
    }
    this.proposeNotice(key, { kind: "verified", text: draftText(res.json?.jiraComment, "verified"), transitionTo: pickStatus(res.json?.jiraStatus, targets, res.json?.needsFinance), asksBank: res.json?.asksBank === true, attachments: listedAttachments(res.json?.attachments) });
    return { type: "done", summary: `✔ ${summary}` };
  }

  /** Newest tasks of the ticket's connections, scheduled runs included (newest first). */
  private async latestTasks(key: string): Promise<(TaskSummary & { token: string })[]> {
    const t = this.mustTicket(key);
    const tokens = platformConfigured(getSettings()) ? (t.refresh?.tokens?.length ? t.refresh.tokens : this.connectionTokens(t)) : [];
    const out: (TaskSummary & { token: string })[] = [];
    for (const tok of tokens) {
      const { tasks } = await this.external(key, "verify", "Reading the newest tasks", () => searchTasks(getSettings(), tok, 15));
      out.push(...tasks.map((x) => ({ ...x, token: tok })));
    }
    return out.sort((a, b) => (b.startAt ?? "").localeCompare(a.startAt ?? ""));
  }

  /**
   * The problem is still in production: Claude re-reads the newest tasks, the data and the driver, and
   * decides what happens next — fix again, refresh again, wait for someone else, or it is actually solved.
   */
  private async reinvestigate(key: string, trigger: "after-refresh" | "recheck", failure?: string): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const rounds = (t.prodReviews ?? []).filter((r) => r.verdict === "code_change" || r.verdict === "retry_refresh").length;
    const looks = (t.prodReviews ?? []).length + 1;
    this.store.setStage(key, "verify", { status: "running", error: undefined, summary: trigger === "recheck" ? "Re-checking production, the newest tasks and the driver" : "Production check failed — Claude is looking at why" });
    this.store.updateTicket(key, (x) => (x.status = "running"));
    const tasks = await this.latestTasks(key);
    // Newest run hit SCA / 2FA: that is the customer's move, not something to analyse or fix.
    if (tasks[0] && needsSca(tasks[0]) && t.pr?.merged) return this.awaitReauth(key, [tasks[0].token], "refresh");
    const targets = await this.jiraTargets(key);
    const res = await this.runAgent(key, "verify", P.reinvestigatePrompt(t, { trigger, failure, tasks, attempt: looks, max: s.pipeline.maxProductionIterations, targets }), {
      requireJson: true,
    });
    const j = res.json ?? {};
    const verdict = (["resolved", "code_change", "retry_refresh", "external"].includes(String(j.verdict)) ? j.verdict : "external") as ProductionReview["verdict"];
    const review: ProductionReview = {
      at: new Date().toISOString(),
      trigger,
      verdict,
      summary: String(j.summary ?? res.text.slice(0, 600)),
      rootCause: j.rootCause ? String(j.rootCause) : undefined,
      proposedFix: j.proposedFix ? String(j.proposedFix) : undefined,
      waitingFor: j.waitingFor ? String(j.waitingFor) : undefined,
      howToDetect: j.howToDetect ? String(j.howToDetect) : undefined,
    };
    this.store.updateTicket(key, (x) => (x.prodReviews = [...(x.prodReviews ?? []), review]));
    this.store.log(key, "verify", "info", `Production review #${looks}: ${verdict} — ${review.summary.slice(0, 400)}`);

    if (verdict === "resolved") {
      this.store.updateTicket(key, (x) => {
        x.blocker = undefined;
        x.verify = { ...(x.verify ?? { tasks: [] }), ok: true, summary: review.summary, checkedAt: new Date().toISOString() };
      });
      this.proposeNotice(key, { kind: "verified", text: draftText(j.jiraComment, "verified"), transitionTo: pickStatus(j.jiraStatus, targets, j.needsFinance), asksBank: j.asksBank === true, attachments: listedAttachments(j.attachments) });
      return { type: "done", summary: `✔ ${review.summary}` };
    }

    if (verdict === "external") {
      const now = Date.now();
      const prev = this.mustTicket(key).blocker;
      const blocker: Blocker = {
        waitingFor: review.waitingFor ?? prev?.waitingFor ?? "someone outside our code",
        howToDetect: review.howToDetect ?? prev?.howToDetect,
        since: prev?.since ?? new Date(now).toISOString(),
        until: prev?.until ?? new Date(now + s.pipeline.recheckDays * 86_400_000).toISOString(),
        nextCheckAt: new Date(now + s.pipeline.recheckHours * 3_600_000).toISOString(),
        checks: (prev?.checks ?? 0) + (trigger === "recheck" ? 1 : 0),
        lastCheckAt: trigger === "recheck" ? new Date(now).toISOString() : prev?.lastCheckAt,
      };
      this.store.updateTicket(key, (x) => (x.blocker = blocker));
      // Ask for what is missing once per blocker (re-checks refresh the draft but do not raise a new card).
      if (j.jiraComment)
        this.proposeNotice(key, { kind: "blocked", text: draftText(j.jiraComment, "blocked"), transitionTo: pickStatus(j.jiraStatus, targets, j.needsFinance), asksBank: j.asksBank === true, attachments: listedAttachments(j.attachments) }, { quiet: Boolean(prev) });
      if (!prev) this.store.log(key, "verify", "info", `Blocked: waiting for ${blocker.waitingFor}. Re-checking every ${s.pipeline.recheckHours} h until ${new Date(blocker.until).toLocaleDateString()}`);
      return this.waitBlocked(key);
    }

    // code_change / retry_refresh: another round, within the limit.
    if (rounds >= s.pipeline.maxProductionIterations) {
      const choice = await this.decide(
        key,
        "verify",
        `Still broken in production after ${rounds} round(s)`,
        `${review.summary}\n\nClaude now suggests: ${verdict === "code_change" ? `a code change — ${review.proposedFix ?? review.rootCause ?? ""}` : "another refresh"}.`,
        [
          { id: "go", label: verdict === "code_change" ? "Fix it again" : "Refresh again" },
          { id: "wait", label: "Wait and re-check later", description: `Every ${s.pipeline.recheckHours} h`, variant: "outline" },
          { id: "stop", label: "Stop here", variant: "destructive" },
        ],
      );
      if (choice === "stop") throw new Error(`Stopped after ${rounds} production round(s): ${review.summary.slice(0, 300)}`);
      if (choice === "wait") {
        this.store.updateTicket(key, (x) => {
          x.prodReviews![x.prodReviews!.length - 1].verdict = "external";
        });
        return this.reinvestigateAsBlocked(key, review);
      }
    }
    if (verdict === "retry_refresh") {
      this.forceRefresh.add(key);
      return { type: "goto", stage: "refresh", reset: ["refresh", "verify"], summary: `Refreshing again: ${review.summary.slice(0, 200)}` };
    }
    await this.prepareFollowUpBranch(key);
    this.store.updateTicket(key, (x) => {
      if (x.triage) {
        x.triage.needsCodeChange = true;
        if (review.rootCause) x.triage.rootCause = review.rootCause;
        if (review.proposedFix) x.triage.proposedFix = review.proposedFix;
      }
      x.testIterations = 0;
      x.blocker = undefined;
    });
    return {
      type: "goto",
      stage: "fix",
      reset: ["fix", "test", "pr", "codex", "merge", "deploy", "refresh", "verify"],
      summary: `Fixing again: ${review.summary.slice(0, 200)}`,
    };
  }

  // ------------------------------------------------------------------ Jira comment proposals

  private noticeCards = new Map<string, string>();

  /** Statuses this issue can move to now (empty without a Jira token). */
  private async jiraTargets(key: string): Promise<string[]> {
    const s = getSettings();
    if (!jiraConfigured(s)) return [];
    return jiraTransitionTargets(s, key).catch(() => []);
  }

  /** Everyone on the Jira ticket who should be @mentioned: reporter, assignee, commenters — not bots, not you. */
  private defaultMentions(key: string): string[] {
    return this.mentionsOf(this.mustTicket(key).jira);
  }

  /** The people on a Jira ticket with their role, offered first in a mention box (not you). */
  private peopleOf(j: JiraInfo | undefined): { name: string; roles?: string[] }[] {
    if (!j) return [];
    if (j.people?.length) return j.people.filter((p) => p.accountId !== this.jiraMe).map((p) => ({ name: p.name, roles: p.roles }));
    return this.mentionsOf(j).map((name) => ({ name }));
  }

  private mentionsOf(j: JiraInfo | undefined): string[] {
    if (!j) return [];
    const names = j.people?.length
      ? j.people.filter((p) => p.accountId !== this.jiraMe).map((p) => p.name)
      : [j.reporter, j.assignee, ...j.comments.filter((c) => !isBot(c) && (!this.jiraMe || c.accountId !== this.jiraMe)).map((c) => c.author)];
    const me = j.comments.find((c) => this.jiraMe && c.accountId === this.jiraMe)?.author;
    return [...new Set(names.filter((n): n is string => Boolean(n) && !/automation|\bbot\b/i.test(n!) && n !== me))];
  }

  // ------------------------------------------------------------------ joint tickets: the other Jira tickets

  /** The main ticket got its comment: propose the same one on each other ticket of the joint run (one card each). */
  private proposeOnMembers(key: string, text: string, transitionTo: string | undefined, kind: CustomerNotice["kind"] | undefined) {
    const t = this.mustTicket(key);
    // An answer to a comment on the main ticket is about that comment, not about the others.
    if (!t.group?.keys.length || kind === "reply") return;
    for (const member of t.group.keys) void this.raiseMemberNotice(key, member, text, transitionTo);
  }

  /**
   * Cards live in memory: bring back the comments still proposed on the other tickets of a joint run (after a restart,
   * or after they were closed by mistake). Same text, same move and the people last picked on their card.
   */
  restoreMemberNotices() {
    const pending = new Set(this.store.listInteractions({ pendingOnly: true }).map((i) => `${i.ticketKey} ${i.title}`));
    for (const t of this.store.listTickets()) {
      const notices = t.group?.notices;
      if (!notices || t.customerNotice?.status !== "posted") continue;
      const cards = this.store.listInteractions({ ticketKey: t.key });
      for (const [member, n] of Object.entries(notices)) {
        if (n.status !== "proposed" || !n.text) continue;
        const title = `Same comment on ${member} (joint ticket)`;
        if (pending.has(`${t.key} ${title}`)) continue;
        const last = cards.filter((c) => c.title === title).at(-1);
        void this.raiseMemberNotice(t.key, member, n.text, t.customerNotice.transitionTo, last?.jiraComment?.mentions);
      }
    }
  }

  private async raiseMemberNotice(key: string, member: string, text: string, transitionTo: string | undefined, picked?: string[]): Promise<void> {
    const s = getSettings();
    const j = this.mustTicket(key).group?.members?.[member];
    if (!this.jiraMe && jiraConfigured(s)) this.jiraMe = await jiraMyself(s).then((m) => m.accountId).catch(() => undefined);
    const found = this.mentionsOf(j);
    const mentions = picked ?? (found.length || !s.jira.fallbackMention ? found : [s.jira.fallbackMention]);
    const setNotice = (patch: NonNullable<NonNullable<Ticket["group"]>["notices"]>[string]) =>
      this.store.updateTicket(key, (x) => x.group && (x.group.notices = { ...x.group.notices, [member]: patch }));
    setNotice({ status: "proposed", at: new Date().toISOString(), text });
    const { done } = this.interactions.askWithId({
      ticketKey: key,
      stage: "verify",
      kind: "decision",
      title: `Same comment on ${member} (joint ticket)`,
      description: `${transitionTo ? `After posting, ${member} moves to ${transitionTo}` : `${member} stays in ${j?.status ?? "its status"}`}. ${MENTIONS_TOKEN} tags the people picked below.`,
      options: [
        { id: "post", label: transitionTo ? `Post on ${member} & move to ${transitionTo}` : `Post on ${member}` },
        ...(isDoneTarget(transitionTo) || isDoneTarget(j?.status) ? [] : [{ id: "post_done", label: `Post on ${member} & move to Done` }]),
        { id: "skip", label: "Not on this one", variant: "outline" as const },
      ],
      jiraComment: { issue: member, text, editable: true, mentions, people: this.peopleOf(j) },
    });
    const res = await done;
    if (res?.kind !== "decision") return;
    const edited = res.text?.trim() || text;
    if (res.optionId === "revise") {
      this.store.log(key, "verify", "user", `Revise the comment for ${member}: ${res.note ?? ""}`);
      let next = edited;
      try {
        const out = await this.runAgent(key, "verify", P.noticeRevisePrompt(edited, res.note ?? ""), { requireJson: true });
        if (typeof out.json?.jiraComment === "string" && out.json.jiraComment.trim()) next = cleanComment(out.json.jiraComment.trim());
      } catch (e) {
        this.store.log(key, "verify", "error", `Could not revise the comment for ${member}: ${(e as Error).message}`);
      }
      return this.raiseMemberNotice(key, member, next, transitionTo, res.mentions);
    }
    if (res.optionId !== "post" && res.optionId !== "post_done") {
      setNotice({ status: "skipped", at: new Date().toISOString(), text: edited });
      this.store.log(key, "verify", "info", `No comment on ${member}`);
      return;
    }
    setNotice({ status: "posting", at: new Date().toISOString(), text: edited });
    try {
      const url = await this.postOnMember(member, edited, res.mentions ?? mentions, j, res.optionId === "post_done" ? project().jira.statuses.done : transitionTo, key);
      setNotice({ status: "posted", at: new Date().toISOString(), text: edited, commentUrl: url });
    } catch (e) {
      const error = (e as Error).message;
      setNotice({ status: "failed", at: new Date().toISOString(), text: edited, error });
      this.store.log(key, "verify", "error", `Comment on ${member} not posted: ${error}`);
    }
  }

  /** Post an approved comment on another ticket of the joint run, then move it if asked. Returns the comment URL. */
  private async postOnMember(member: string, raw: string, names: string[], j: JiraInfo | undefined, transitionTo: string | undefined, key: string) {
    const s = getSettings();
    if (!jiraConfigured(s)) throw new Error("Posting on the other tickets needs the Jira API token (Settings → Jira)");
    const text = cleanComment(raw);
    if (!text.trim()) throw new Error("The comment is empty");
    const problems = problemsOf(text);
    if (problems.length) throw new Error(`the comment breaks the Jira rules: ${problems.join("; ")}`);
    const people = j?.people ?? [];
    const mentions: { name: string; accountId?: string }[] = names.map((name) => people.find((p) => p.name === name) ?? { name });
    for (const m of mentions) if (!m.accountId) m.accountId = await findJiraUser(s, m.name).catch(() => undefined);
    const unknown = mentions.filter((m) => !m.accountId).map((m) => m.name);
    if (unknown.length) throw new Error(`Jira user not found: ${unknown.join(", ")}`);
    const me = await jiraMyself(s).catch(() => undefined);
    const tagged = mentions.filter((m) => m.accountId !== me?.accountId) as { name: string; accountId: string }[];
    const comment = await addJiraComment(s, member, noticeAdf(text, tagged));
    this.store.log(key, "verify", "info", `Jira comment posted on ${member}${tagged.length ? ` mentioning ${tagged.map((m) => m.name).join(", ")}` : ""}`);
    if (transitionTo) {
      try {
        const reached = await moveJiraIssue(s, member, transitionTo);
        this.store.log(key, "verify", "info", `${member} moved to ${reached}`);
        this.store.updateTicket(key, (x) => {
          const m = x.group?.members?.[member];
          if (m) m.status = reached;
        });
      } catch (e) {
        this.store.log(key, "verify", "error", `Could not move ${member}: ${(e as Error).message}`);
      }
    }
    return comment.url;
  }

  /** Throw a proposal away: no card now, none after a restart. */
  discardNotice(key: string) {
    const card = this.noticeCards.get(key);
    if (card) {
      this.noticeCards.delete(key);
      this.interactions.cancel(card);
    }
    this.store.updateTicket(key, (x) => (x.noticeDraft = undefined));
    this.store.log(key, "verify", "info", "Proposed Jira comment discarded");
  }

  /** Default @mentions of a proposal: when it involves the bank, the bank contact replaces the usual people. */
  private mentionsFor(key: string, d: JiraNoticeDraft): string[] {
    if (d.pickedMentions) return d.pickedMentions;
    const s = getSettings();
    const list = this.mentionsWithBank(key, d);
    // Never a comment that tags nobody.
    return list.length || !s.jira.fallbackMention ? list : [s.jira.fallbackMention];
  }

  private mentionsWithBank(key: string, d: JiraNoticeDraft): string[] {
    const s = getSettings();
    const base = this.defaultMentions(key);
    if (!d.asksBank || !s.jira.bankContact) return base;
    const norm = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const out = new Set(s.jira.bankContactReplaces.map(norm));
    const kept = base.filter((n) => !out.has(norm(n)));
    return kept.some((n) => norm(n) === norm(s.jira.bankContact)) ? kept : [...kept, s.jira.bankContact];
  }

  /**
   * Store a Jira comment proposal and put a card in "Needs you" (one click posts it and moves the ticket).
   * It never posts by itself: the comment notifies real people.
   */
  proposeNotice(key: string, d: { kind: JiraNoticeDraft["kind"]; text: string; transitionTo?: string; asksBank?: boolean; attachments?: string[] }, opts: { quiet?: boolean } = {}) {
    // Already said on Jira in this cycle (since the merge, or since the ticket came in): do not ask twice.
    const t0 = this.mustTicket(key);
    const last = t0.customerNotice;
    if (d.kind !== "reply" && postedNoticeKind(last) === d.kind && (last?.postedAt ?? "") >= cycleStart(t0)) {
      this.store.log(key, "verify", "info", `A ${d.kind} comment was already posted on Jira (${last!.postedAt}) — not proposing it again`);
      return;
    }
    const draft: JiraNoticeDraft = {
      kind: d.kind,
      text: cleanComment(d.text),
      // A reauth is asked of the customer, even if the text says the bank asks for it.
      asksBank: d.kind === "reauth" ? false : Boolean(d.asksBank) || talksToBank(d.text),
      // Already in that status (or already waiting for the customer, unless it goes to finance): just comment.
      transitionTo:
        d.transitionTo &&
        norm(d.transitionTo) !== norm(this.mustTicket(key).jira?.status ?? "") &&
        (/financ/i.test(d.transitionTo) || !/waiting for customer/i.test(this.mustTicket(key).jira?.status ?? ""))
          ? d.transitionTo
          : undefined,
      createdAt: new Date().toISOString(),
      style: NOTICE_STYLE,
      attachments: d.attachments?.length ? d.attachments : undefined,
    };
    this.store.updateTicket(key, (x) => (x.noticeDraft = draft));
    this.store.log(key, "verify", "info", `Proposed Jira comment (${d.kind}): ${d.text.slice(0, 200)}`);
    if (!opts.quiet) void this.raiseNoticeCard(key);
  }

  /** Rewrite a draft that breaks the comment rules (light model, no tools); keeps it, flagged, if that fails. */
  private async rewriteNotice(key: string, text: string) {
    const s = getSettings();
    const problems = problemsOf(text);
    try {
      const keepSession = this.mustTicket(key).agent.sessionId;
      const res = await this.agent.run({ key, stage: "verify", prompt: P.noticeRewritePrompt(text, problems), cwd: s.repoPath, requireJson: true, model: s.jira.claudeSyncModel || undefined });
      this.store.updateTicket(key, (x) => (x.agent.sessionId = keepSession));
      const fixed = typeof res.json?.jiraComment === "string" ? cleanComment(res.json.jiraComment.trim()) : "";
      if (fixed && !problemsOf(fixed).length) {
        this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.text = fixed));
        this.store.log(key, "verify", "info", `Jira comment rewritten in the singular (${problems.join("; ")})`);
        return;
      }
    } catch (e) {
      this.store.log(key, "verify", "error", `Could not rewrite the Jira comment: ${(e as Error).message}`);
    }
    this.store.log(key, "verify", "error", `The proposed Jira comment still breaks the rules (${problemsOf(this.mustTicket(key).noticeDraft?.text ?? text).join("; ")}) — edit it before posting`);
  }

  private async raiseNoticeCard(key: string, opts: { force?: boolean } = {}) {
    // "Not now" holds until Jira moves (status / new comment): restarts and re-checks do not bring it back.
    if (!opts.force && this.store.getTicket(key)?.noticeDraft?.skipped) return;
    const prev = this.noticeCards.get(key);
    if (prev) this.interactions.cancel(prev);
    let t = this.mustTicket(key);
    let d = t.noticeDraft;
    if (!d) return;
    // A draft in the plural (or with ¿ ¡) is rewritten before you ever see it.
    if (problemsOf(d.text).length) {
      await this.rewriteNotice(key, d.text);
      t = this.mustTicket(key);
      d = t.noticeDraft;
      if (!d) return;
    }
    // Know who "you" are before choosing whom to mention.
    const s = getSettings();
    if (!this.jiraMe && jiraConfigured(s)) this.jiraMe = await jiraMyself(s).then((m) => m.accountId).catch(() => undefined);
    const mentions = this.mentionsFor(key, d);
    this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.mentions = mentions));
    const at = mentions.map((m) => `@${m}`).join(" ");
    const title =
      d.kind === "verified"
        ? "It works in production — tell the team on Jira"
        : d.kind === "blocked"
          ? /financ/i.test(d.transitionTo ?? "") ? "Hand it to finance on Jira" : "Ask on Jira for what is missing"
          : d.kind === "reply"
            ? "Answer the new comment on Jira"
            : "Ask on Jira for the customer to re-authenticate";
    const { id, done } = this.interactions.askWithId({
      ticketKey: key,
      stage: "verify",
      kind: "decision",
      title,
      description: `${d.transitionTo ? `After posting, the ticket moves to ${d.transitionTo}` : `The ticket stays in ${t.jira?.status ?? "its status"}`}. ${MENTIONS_TOKEN} tags the people picked below (proposed: ${at || "nobody"}).`,
      options: [
        { id: "post", label: d.transitionTo ? `Post & move to ${d.transitionTo}` : "Post on Jira" },
        ...(isDoneTarget(d.transitionTo) || isDoneTarget(t.jira?.status) ? [] : [{ id: "post_done", label: "Post & move to Done" }]),
        { id: "skip", label: "Not now", variant: "outline" as const },
      ],
      // Editable on the card, with a box to ask Claude for changes, and the files that can go with it.
      jiraComment: { issue: key, text: d.text, editable: true, files: this.cardFiles(key, d.text, d.attachments), mentions, people: this.peopleOf(t.jira) },
    });
    if (id) this.noticeCards.set(key, id);
    const res = await done;
    if (id && this.noticeCards.get(key) === id) this.noticeCards.delete(key);
    if (res?.kind !== "decision") return;
    const edited = res.text?.trim();
    if (edited && edited !== d.text.trim()) this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.text = edited));
    // The people you left ticked (or added from anywhere in Jira) are the ones tagged — also if the card comes back.
    if (res.mentions) this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.pickedMentions = res.mentions));
    if (res.optionId === "revise") {
      void this.reviseNotice(key, res.note ?? "");
      return;
    }
    if (res.optionId === "skip") {
      this.skipNotice(key);
      return;
    }
    if (res.optionId !== "post" && res.optionId !== "post_done") return;
    const current = this.mustTicket(key).noticeDraft ?? d;
    try {
      // "Post & move to Done": Waiting for customer, then Done (see moveJiraIssue).
      const transitionTo = res.optionId === "post_done" ? project().jira.statuses.done : current.transitionTo;
      this.notifyCustomer(key, { text: current.text, mentions: res.mentions ?? current.mentions ?? mentions, transitionTo, kind: current.kind, files: res.files });
    } catch (e) {
      // e.g. the edited text breaks the comment rules: say why and put the card back.
      this.store.log(key, "verify", "error", (e as Error).message);
      void this.raiseNoticeCard(key, { force: true });
    }
  }

  /** "Not now" on a comment proposal: keep the draft, hide the card until Jira changes status or gets a new comment. */
  private skipNotice(key: string, at = new Date().toISOString()) {
    const t = this.store.getTicket(key);
    if (!t?.noticeDraft || t.noticeDraft.skipped) return;
    this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.skipped = { at, jiraStatus: x.jira?.status }));
    this.store.log(key, "verify", "info", "Not now — the proposed Jira comment stays hidden until the Jira status changes or a new comment arrives");
  }

  /** Your earlier "Not now" clicks, read from the card history (once): drafts you already turned down stay down. */
  backfillSkippedNotices() {
    const cards = this.store.listInteractions().filter((i) => i.kind === "decision" && i.jiraComment && i.status === "resolved");
    for (const t of this.store.listTickets()) {
      const d = t.noticeDraft;
      if (!d || d.skipped) continue;
      const last = cards.filter((i) => i.ticketKey === t.key && i.createdAt >= d.createdAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).pop();
      const r = last?.resolution as { kind?: string; optionId?: string } | undefined;
      if (r?.kind === "decision" && r.optionId === "skip") {
        this.skipNotice(t.key, last!.resolvedAt ?? last!.createdAt);
        const open = this.noticeCards.get(t.key);
        if (open) {
          this.noticeCards.delete(t.key);
          this.interactions.cancel(open);
        }
      }
    }
  }

  /** Comment cards raised before they were editable: raise them again in the current format (once per process). */
  refreshNoticeCards() {
    for (const [key, id] of [...this.noticeCards.entries()]) {
      const card = this.store.getInteraction(id);
      if (card?.status === "pending" && (!card.jiraComment || !card.jiraComment.files) && this.store.getTicket(key)?.noticeDraft) void this.raiseNoticeCard(key);
    }
  }

  /** The ticket's artefact files for the comment card, with the ones the comment attaches ticked. */
  private cardFiles(key: string, text: string, listed?: string[]) {
    const t = this.mustTicket(key);
    const picked = new Set(defaultAttachments(t, text, listed));
    const all = listArtefacts(t);
    for (const p of picked) if (!all.some((f) => f.path === p)) all.unshift({ path: p, name: p.split("/").pop()!, size: 0, modified: "" });
    return all.map((f) => ({ path: f.path, name: f.name, size: f.size, selected: picked.has(f.path) }));
  }

  /** "Revise with Claude" on a comment card: the ticket's own session rewrites the draft, then a new card comes up. */
  private async reviseNotice(key: string, instruction: string) {
    const d = this.mustTicket(key).noticeDraft;
    if (!d) return;
    this.store.log(key, "verify", "user", `Revise the Jira comment: ${instruction}`);
    try {
      const res = await this.runAgent(key, "verify", P.noticeRevisePrompt(d.text, instruction), { requireJson: true });
      const text = typeof res.json?.jiraComment === "string" ? cleanComment(res.json.jiraComment.trim()) : "";
      if (!text) throw new Error("Claude did not return the revised comment");
      this.store.updateTicket(key, (x) => x.noticeDraft && (x.noticeDraft.text = text));
      this.store.log(key, "verify", "info", `Jira comment revised: ${text.slice(0, 200)}`);
    } catch (e) {
      this.store.log(key, "verify", "error", `Could not revise the Jira comment: ${(e as Error).message}`);
    }
    void this.raiseNoticeCard(key, { force: true });
  }

  /**
   * Answer from the triage instead of waiting: stop the ticket's wait (e.g. a wrong reauth wait),
   * close verification, and propose the reply. If a wrong comment already went out, the draft says so.
   */
  async replyFromTriage(key: string) {
    await this.stopLoop(key);
    const t = this.mustTicket(key);
    // What actually went out on Jira, not the last proposal.
    const wrongPosted = t.customerNotice?.status === "posted" && /reauth|reautentic/i.test(t.customerNotice.text);
    this.store.updateTicket(key, (x) => {
      x.blocker = undefined;
      for (const st of ["refresh", "verify"] as StageId[]) {
        if (x.stages[st].status !== "done") x.stages[st] = { ...x.stages[st], id: st, status: "skipped", summary: "Answered on Jira from the triage", error: undefined };
      }
      x.status = "running";
    });
    await this.proposeTriageReply(key, "", wrongPosted ? project().comments.texts.wrongReauthNote : "");
    this.settleFinished(key);
  }

  /** No code change: propose the Jira answer Claude writes from the triage (what is wrong, what the customer / team should do). */
  private async proposeTriageReply(key: string, extra = "", correction = "") {
    const s = getSettings();
    const t = this.mustTicket(key);
    const tr = t.triage;
    const facts = [`Triage: ${tr?.summary ?? ""}`, `Root cause: ${tr?.rootCause ?? ""}`, `What to do: ${tr?.proposedFix ?? ""}`, extra].filter(Boolean).join("\n");
    const targets = await this.jiraTargets(key);
    try {
      const keepSession = t.agent.sessionId;
      const res = await this.agent.run({ key, stage: "verify", prompt: P.noticeDraftPrompt(t, "blocked", facts, targets), cwd: s.repoPath, requireJson: true, model: s.jira.claudeSyncModel || undefined });
      this.store.updateTicket(key, (x) => (x.agent.sessionId = keepSession));
      let text = draftText(res.json?.jiraComment, "blocked");
      // A wrong comment already went out: say so first, whatever the model wrote.
      if (correction && !/ignor/i.test(text)) {
        text = text.replace(/^([^\n]*?\{mentions\},?)\s*(\S)/, (_m, hi: string, first: string) => `${hi} ${correction} ${first.toUpperCase()}`);
      }
      this.proposeNotice(key, { kind: "blocked", text, transitionTo: pickStatus(res.json?.jiraStatus, targets, res.json?.needsFinance), asksBank: res.json?.asksBank === true, attachments: listedAttachments(res.json?.attachments) });
    } catch (e) {
      this.store.log(key, "verify", "error", `Could not draft the Jira answer: ${(e as Error).message}`);
    }
  }

  /** Tickets checked before comment proposals existed: draft theirs from what is known (light model, no tools). */
  private async backfillNoticeDrafts() {
    if (isPaused()) return;
    const s = getSettings();
    for (const t of this.store.listTickets()) {
      const d = t.noticeDraft;
      const posted = Boolean(t.customerNotice?.postedAt && t.customerNotice.postedAt >= (d?.createdAt ?? ""));
      const outdated = d && !posted && !d.skipped && (d.style ?? 1) < NOTICE_STYLE;
      if ((d && !outdated) || (!d && t.customerNotice?.status === "posted") || this.agent.isRunning(t.key) || t.status === "done") continue;
      if (outdated && d.kind === "reauth") {
        this.proposeNotice(t.key, { kind: "reauth", text: reauthText(t), transitionTo: d.transitionTo });
        continue;
      }
      const kind = outdated ? (d.kind as "verified" | "blocked") : t.blocker ? "blocked" : t.verify?.ok ? "verified" : undefined;
      if (!kind) continue;
      const last = t.prodReviews?.[t.prodReviews.length - 1];
      const facts = kind === "blocked" ? `${last?.summary ?? ""}\nWe wait for: ${t.blocker!.waitingFor}` : (t.verify?.summary ?? "");
      try {
        const targets = await this.jiraTargets(t.key);
        const keepSession = t.agent.sessionId;
        const res = await this.agent.run({ key: t.key, stage: "verify", prompt: P.noticeDraftPrompt(t, kind, facts, targets), cwd: s.repoPath, requireJson: true, model: s.jira.claudeSyncModel || undefined });
        this.store.updateTicket(t.key, (x) => (x.agent.sessionId = keepSession));
        if (res.json?.jiraComment)
          this.proposeNotice(t.key, { kind, text: draftText(res.json.jiraComment, kind), transitionTo: pickStatus(res.json.jiraStatus, targets, res.json.needsFinance), asksBank: res.json.asksBank === true, attachments: listedAttachments(res.json.attachments) });
      } catch (e) {
        this.store.log(t.key, "verify", "error", `Could not draft the Jira comment: ${(e as Error).message}`);
      }
    }
  }

  /**
   * The refresh asked the customer to re-authenticate (SCA / 2FA). Propose the Jira comment
   * (move to Waiting for customer) and wait for a task that logs in again.
   */
  private async awaitReauth(key: string, tokens: string[], why: "refresh" | "skipped"): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const now = Date.now();
    this.store.updateTicket(key, (x) => {
      x.blocker = {
        kind: "reauth",
        waitingFor: `the customer to re-authenticate ${tokens.join(", ")} (the bank asks for SCA / 2FA)`,
        howToDetect: `a task on ${tokens.join(", ")} newer than the reauth request that logs in (not ${needsAuthLabel()})`,
        since: new Date(now).toISOString(),
        until: new Date(now + s.pipeline.recheckDays * 86_400_000).toISOString(),
        nextCheckAt: new Date(now + s.pipeline.reauthCheckMinutes * 60_000).toISOString(),
        checks: 0,
      };
      x.verify = {
        ...(x.verify ?? { tasks: [] }),
        ok: false,
        summary: `${why === "refresh" ? `Refresh ended ${needsAuthLabel()} on ${tokens.join(", ")}` : `No refresh sent: ${tokens.join(", ")} needs SCA`}: the customer has to re-authenticate`,
        checkedAt: new Date(now).toISOString(),
      };
    });
    this.store.log(
      key,
      "verify",
      "info",
      `${why === "refresh" ? `Refresh ended ${needsAuthLabel()} on ${tokens.join(", ")}` : `No refresh sent: ${tokens.join(", ")} needs SCA`} — the shipped fix can only be checked after the customer re-authenticates. Waiting for it (task check every ${s.pipeline.reauthCheckMinutes} min, no Claude)`,
    );
    this.proposeNotice(key, { kind: "reauth", text: reauthText(t), transitionTo: pickStatus(undefined, await this.jiraTargets(key)) });
    return this.waitBlocked(key);
  }

  /**
   * Proactive + login error, fix in production: propose the "being watched" comment and wait (no Claude) for a task
   * of the ticket's connections — or of the whole driver when the ticket names none — that logs in after the deploy.
   */
  private async startMonitor(key: string): Promise<Outcome> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const tokens = this.connectionTokens(t);
    const now = Date.now();
    const since = t.pr?.mergedAt && t.deploy ? (t.stages.deploy.endedAt ?? t.pr.mergedAt) : new Date(now).toISOString();
    const scope = tokens.length ? tokens.join(", ") : `every connection of ${t.triage?.driver ?? "the driver"}`;
    this.store.updateTicket(key, (x) => {
      x.blocker = {
        kind: "monitor",
        waitingFor: `a task on ${scope} that logs in with the fix in production`,
        howToDetect: `a task newer than ${since.slice(0, 16)} that finishes ${(platformProfile()?.okResults ?? []).join(" / ") || "OK"} (not ${needsAuthLabel()})`,
        since,
        until: new Date(now + s.pipeline.recheckDays * 86_400_000).toISOString(),
        nextCheckAt: new Date(now + 60_000).toISOString(),
        checks: 0,
      };
    });
    this.store.log(key, "verify", "info", `👀 Proactive login-error ticket: watching the next tasks on ${scope} (check every ${s.pipeline.reauthCheckMinutes} min, no Claude)`);
    if (postedNoticeKind(t.customerNotice) !== "monitoring")
      this.proposeNotice(key, { kind: "monitoring", text: monitoringText(), transitionTo: pickStatus(undefined, await this.jiraTargets(key)) });
    return this.waitBlocked(key);
  }

  /** Monitor blocker tick: the first task after the deploy that logs in closes the watch and proposes the Jira confirmation. */
  private async checkMonitor(key: string): Promise<Outcome | undefined> {
    const s = getSettings();
    const t = this.mustTicket(key);
    const b = t.blocker!;
    const since = new Date(b.since).getTime();
    const tokens = this.connectionTokens(t);
    let tasks: (TaskSummary & { token: string })[] = [];
    if (!platformConfigured(s)) return undefined;
    try {
      if (tokens.length) for (const tok of tokens) tasks.push(...(await searchTasks(s, tok, 15)).tasks.map((x) => ({ ...x, token: tok })));
      else {
        const bank =
          (await Promise.all((t.context ?? []).map((c) => bankOfToken(s, c.token).catch(() => undefined)))).find(Boolean) ??
          (t.triage?.driver ? t.triage.driver.split("-").slice(1).join("-") : undefined);
        if (bank) tasks = await searchTasksByBank(s, bank, 100);
      }
    } catch (e) {
      this.store.log(key, "verify", "error", `Monitor check failed (retrying later): ${(e as Error).message}`);
    }
    this.store.updateTicket(key, (x) => {
      x.blocker!.checks += 1;
      x.blocker!.lastCheckAt = new Date().toISOString();
      x.blocker!.nextCheckAt = new Date(Date.now() + s.pipeline.reauthCheckMinutes * 60_000).toISOString();
    });
    const after = tasks.filter((x) => x.startAt && new Date(x.startAt).getTime() > since);
    const ok = after.filter((x) => !needsSca(x) && x.status === platformProfile()?.finishedStatus && (!x.resultStatus || isOkResult(x.resultStatus)));
    if (!ok.length) {
      const bad = after.filter((x) => x.resultStatus && !isOkResult(x.resultStatus));
      if (bad.length) this.store.log(key, "verify", "info", `Monitor: ${bad.length} task(s) since the deploy, none logged in yet (${[...new Set(bad.map((x) => x.resultStatus))].join(", ")})`);
      return undefined;
    }
    const first = [...ok].sort((a, z) => (a.startAt ?? "").localeCompare(z.startAt ?? ""))[0];
    const summary = `${ok.length} task(s) logged in since the fix reached production — first ${first.id.slice(0, 8)} on ${first.token} (${first.resultStatus ?? first.status}) at ${first.startAt}`;
    this.store.log(key, "verify", "info", `✅ ${summary}`);
    this.store.updateTicket(key, (x) => {
      x.blocker = undefined;
      x.monitorDoneAt = new Date().toISOString();
      x.verify = { ...(x.verify ?? { tasks: [] }), ok: true, summary, checkedAt: new Date().toISOString(), tasks: ok.slice(0, 10) };
    });
    this.proposeNotice(key, { kind: "verified", text: monitorOkText(first.startAt!), transitionTo: pickStatus(undefined, await this.jiraTargets(key)) });
    return { type: "done", summary };
  }

  /** Reauth blocker tick: a newer task that logged in means the customer re-authenticated — verify with it. */
  private async checkReauth(key: string): Promise<Outcome | undefined> {
    const s = getSettings();
    const b = this.mustTicket(key).blocker!;
    const since = new Date(b.since).getTime();
    const tasks = (await this.latestTasks(key)).filter((x) => x.startAt && new Date(x.startAt).getTime() > since);
    const ok = tasks.filter((x) => !needsSca(x) && x.status === platformProfile()?.finishedStatus && (!x.resultStatus || isOkResult(x.resultStatus)));
    this.store.updateTicket(key, (x) => {
      x.blocker!.checks += 1;
      x.blocker!.lastCheckAt = new Date().toISOString();
      x.blocker!.nextCheckAt = new Date(Date.now() + s.pipeline.reauthCheckMinutes * 60_000).toISOString();
    });
    if (!ok.length) return undefined;
    const first = ok[ok.length - 1]; // oldest of the good ones (list is newest first)
    this.store.log(key, "verify", "info", `The customer re-authenticated: task ${first.id.slice(0, 8)} on ${first.token} logged in (${first.resultStatus ?? first.status}) — checking production with it`);
    this.store.updateTicket(key, (x) => {
      x.blocker = undefined;
      // Verify against the tasks from the reauth on, as if they were our refresh.
      x.refresh = { ...(x.refresh ?? { tokens: [first.token] }), triggeredAt: new Date(new Date(first.startAt!).getTime() + 120_000).toISOString() };
    });
    return this.verify(key);
  }

  /** "Wait and re-check later" chosen at the round limit: treat it as an external blocker. */
  private async reinvestigateAsBlocked(key: string, review: ProductionReview): Promise<Outcome> {
    const s = getSettings();
    const now = Date.now();
    this.store.updateTicket(key, (x) => {
      x.blocker = {
        waitingFor: review.waitingFor ?? "a later look (chosen by you)",
        howToDetect: review.howToDetect,
        since: new Date(now).toISOString(),
        until: new Date(now + s.pipeline.recheckDays * 86_400_000).toISOString(),
        nextCheckAt: new Date(now + s.pipeline.recheckHours * 3_600_000).toISOString(),
        checks: 0,
      };
    });
    return this.waitBlocked(key);
  }

  /**
   * Blocked on someone else: sleep until the next check (Sync wakes it), then look again at the newest
   * tasks, the data and the driver. Closing the ticket in Jira ends the wait.
   */
  private async waitBlocked(key: string): Promise<Outcome> {
    for (;;) {
      const t = this.mustTicket(key);
      const b = t.blocker;
      // Cleared from outside (flags changed, a check elsewhere): evaluate verify again.
      if (!b) return this.verify(key);
      if (isJiraDone(t.jira?.status)) {
        this.store.updateTicket(key, (x) => (x.blocker = undefined));
        return { type: "skipped", summary: `Closed in Jira while waiting for ${b.waitingFor}` };
      }
      if (Date.now() > new Date(b.until).getTime()) {
        const choice = await this.decide(
          key,
          "verify",
          `Still waiting for ${b.waitingFor} after ${Math.round((Date.now() - new Date(b.since).getTime()) / 86_400_000)} days`,
          `${b.checks} re-check(s) since ${new Date(b.since).toLocaleDateString()}.${b.howToDetect ? ` Looking for: ${b.howToDetect}.` : ""}`,
          [
            { id: "keep", label: "Keep checking", description: `Another ${getSettings().pipeline.recheckDays} days` },
            { id: "stop", label: "Stop checking", variant: "outline" },
          ],
        );
        if (choice === "stop") {
          this.store.updateTicket(key, (x) => (x.blocker = undefined));
          return { type: "skipped", summary: `Stopped waiting for ${b.waitingFor}` };
        }
        this.store.updateTicket(key, (x) => (x.blocker!.until = new Date(Date.now() + getSettings().pipeline.recheckDays * 86_400_000).toISOString()));
        continue;
      }
      const left = new Date(b.nextCheckAt).getTime() - Date.now();
      if (left <= 0 && b.kind === "reauth") {
        const next = await this.checkReauth(key);
        if (next) return next;
        continue;
      }
      if (left <= 0 && b.kind === "monitor") {
        const next = await this.checkMonitor(key);
        if (next) return next;
        continue;
      }
      if (left <= 0) return this.reinvestigate(key, "recheck");
      this.store.setStage(key, "verify", {
        status: "waiting",
        error: undefined,
        summary: `Blocked — waiting for ${b.waitingFor} · next check ${new Date(b.nextCheckAt).toLocaleString()}`,
      });
      this.store.updateTicket(key, (x) => (x.status = "pending"));
      await this.sleep(key, Math.min(left, 30 * 60_000));
    }
  }

  /** A fresh branch from the latest base for a reopened pass (`<branch>-r<n>`, the first suffix not taken yet). */
  private async roundBranch(key: string, wt: string, current: string) {
    const s = getSettings();
    const base = current.replace(/-r\d+$/, "");
    const taken = new Set(
      (await git(wt, ["branch", "-a", "--list", "--format=%(refname:short)", `${base}-r*`, `origin/${base}-r*`]))
        .split("\n")
        .map((b) => b.replace(/^origin\//, "").trim())
        .filter(Boolean),
    );
    let n = 2;
    while (taken.has(`${base}-r${n}`)) n++;
    const branch = `${base}-r${n}`;
    await git(wt, ["checkout", "-B", branch, `origin/${s.github.baseBranch}`]);
    this.store.updateTicket(key, (x) => {
      x.workspace = { ...x.workspace!, branch };
      x.pr = { branch, compareUrl: `https://github.com/${s.github.owner}/${s.github.repo}/compare/${s.github.baseBranch}...${encodeURIComponent(branch)}?expand=1` };
    });
    this.store.log(key, "workspace", "info", `New branch ${branch} from the latest ${s.github.baseBranch}: the previous pass's PR is closed`);
    return branch;
  }

  /**
   * A new code round after the first PR was merged: squash merges leave the old branch diverged from master,
   * so continue on a fresh branch cut from the latest master in the same worktree.
   */
  private async prepareFollowUpBranch(key: string) {
    const s = getSettings();
    const t = this.mustTicket(key);
    if (!t.workspace || !t.pr?.merged) return;
    const n = (t.prodReviews ?? []).filter((r) => r.verdict === "code_change").length;
    const base = t.workspace.branch.replace(/-r\d+$/, "");
    const branch = `${base}-r${n + 1}`;
    await git(t.workspace.path, ["fetch", "origin", s.github.baseBranch], 300_000);
    await git(t.workspace.path, ["checkout", "-B", branch, `origin/${s.github.baseBranch}`]);
    this.store.updateTicket(key, (x) => {
      x.workspace = { ...x.workspace!, branch };
      x.pr = { branch, compareUrl: `https://github.com/${s.github.owner}/${s.github.repo}/compare/${s.github.baseBranch}...${encodeURIComponent(branch)}?expand=1` };
      x.codex = undefined;
      x.deploy = undefined;
      x.fix = undefined;
      x.test = undefined;
    });
    this.store.log(key, "fix", "info", `New round on ${branch} (from the latest ${s.github.baseBranch}); the previous PR is already merged`);
  }
}
