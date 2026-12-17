import path from "node:path";
import { renderTemplate } from "@/lib/template";
import type { CodexThread, ConnectionContext, JiraInfo, Settings, TaskSummary, Ticket } from "@/lib/types";
import { ticketKeys } from "@/lib/types";
import { fillPattern } from "@/lib/template";
import { platformBase, platformLabel } from "./clients/platform";
import { profileRegex, project, prompt } from "./project";

/**
 * Every prompt Ticket Pilot sends to Claude. The wording lives in templates: the project profile's (`prompts`), else
 * the generic ones in default-prompts.ts. This file only computes the variables each template can use.
 */

const q = (xs: string[]) => xs.map((x) => `"${x}"`).join(", ");

/** The Jira comment rules, as every session sees them. */
export const commentRules = () => renderTemplate(project().comments.rules);

/** How a drafted comment is written (rules included). */
const commentStyle = () => renderTemplate(project().comments.style, { rules: commentRules() });

/** Atlassian cloud id: the Jira site's host name. */
function cloudId(s: Settings) {
  try {
    return new URL(s.jira.baseUrl).host;
  } catch {
    return s.jira.baseUrl;
  }
}

export function systemAppend(s: Settings) {
  return prompt("system", {
    platformUrl: platformBase(s),
    platform: platformLabel(),
    repoPath: s.repoPath,
    repo: project().repoLabel,
    memoryDir: s.memoryDir,
    memoryIndex: s.memoryDir ? path.join(s.memoryDir, "MEMORY.md") : "",
    rules: commentRules(),
  });
}

const commentsText = (j: JiraInfo, isNew: (created: string) => boolean = () => false) =>
  j.comments.length
    ? j.comments.map((c) => `--- ${c.author} · ${c.created}${isNew(c.created) ? " · NEW since the last pass" : ""}\n${c.body}`).join("\n\n")
    : "(no comments)";

const jiraVars = (j: JiraInfo) => ({
  summary: j.summary,
  url: j.url,
  status: j.status ?? "?",
  priority: j.priority ?? "?",
  incidentType: j.incidentType ?? "?",
  bank: j.bank ?? "?",
  client: j.client ?? "?",
  connectionIds: j.connectionIds.join(", ") || "none",
  attachments: j.attachments.map((a) => a.filename).join(", ") || "none",
  description: j.description || "(empty)",
});

function jiraBlock(t: Ticket) {
  const j = t.jira;
  if (!j) return prompt("jiraBlock", { key: t.key, missing: true });
  // On a reopened ticket, what arrived after the previous pass ended is what this pass is about.
  const since = t.rounds?.at(-1)?.endedAt;
  const isNew = (created: string) => since !== undefined && new Date(created).getTime() > new Date(since).getTime();
  return prompt("jiraBlock", { key: t.key, missing: false, ...jiraVars(j), comments: commentsText(j, isNew), group: groupBlock(t) });
}

/** "ABC-1" or, for a joint ticket, "ABC-1, ABC-2, ABC-3": what commit messages and the PR title carry. */
export const keysLabel = (t: Ticket) => ticketKeys(t).join(", ");

function memberBlock(key: string, j: JiraInfo | undefined) {
  if (!j) return prompt("memberBlock", { key, missing: true });
  return prompt("memberBlock", { key, missing: false, ...jiraVars(j), comments: commentsText(j) });
}

/** A joint ticket: the other Jira tickets and, above all, the instructions it was started with. */
function groupBlock(t: Ticket) {
  const g = t.group;
  if (!g) return "";
  const others = g.keys.map((k) => memberBlock(k, g.members?.[k])).join("\n\n");
  const scope = g.keys.length
    ? `${t.key} (above) and the ticket${g.keys.length > 1 ? "s" : ""} below, together`
    : `${t.key}, with the instructions I gave for it`;
  return prompt("groupBlock", { keys: keysLabel(t), scope, instructions: g.instructions.trim(), others: others ? `\n${others}` : "" });
}

/** Fix, test and review steps resume the triage session; this keeps the instructions in view. */
function groupReminder(t: Ticket) {
  if (!t.group) return "";
  return `
Joint ticket ${keysLabel(t)}: keep following my instructions from the triage —
"""
${t.group.instructions.trim()}
"""
`;
}

function contextBlock(ctx: ConnectionContext[] | undefined) {
  if (!ctx?.length) return "No connection context was gathered automatically.";
  return ctx
    .map((c) => {
      const rows = c.tasks
        .slice(0, 12)
        .map(
          (t) =>
            `  ${t.startAt?.slice(0, 16) ?? "?"} ${t.type} ${t.status}/${t.resultStatus ?? "-"} sca=${t.sca ?? "-"} task=${t.id}${
              t.traceId ? ` trace=${t.traceId}` : ""
            }${t.errors.length ? `\n      errors: ${t.errors.slice(0, 2).join(" | ").slice(0, 400)}` : ""}`,
        )
        .join("\n");
      return prompt("contextConnection", {
        token: c.token,
        bank: c.bank ?? "?",
        companyId: c.companyId ?? "?",
        alias: c.alias ?? "?",
        sca: c.sca ?? "?",
        platform: platformLabel(),
        error: c.error ?? "",
        rows: rows || "  no recent tasks",
      });
    })
    .join("\n\n");
}

/** The ticket's artefact folder in its worktree ("tmp/tickets/ABC-1/"). */
export const artefactsRoot = (key: string) => fillPattern(project().paths.artefacts, { key });
const artefactsDir = (t: Ticket) => `${artefactsRoot(t.key)}data/`;

/** A reopened ticket: what each earlier pass found and did, and what is being asked now. */
function roundsBlock(t: Ticket) {
  if (!t.rounds?.length) return "";
  const passes = t.rounds
    .map((r) => {
      const lines = [`Pass ${r.n} (${r.startedAt.slice(0, 10)} → ${r.endedAt.slice(0, 10)}, ended ${r.status}, Jira ${r.jiraStatus ?? "?"})`];
      if (r.note) lines.push(`  Note from me when it started: ${r.note}`);
      if (r.triage) lines.push(`  Triage: ${r.triage.summary}`, `  Root cause: ${r.triage.rootCause}`, `  Fix: ${r.triage.proposedFix}${r.triage.needsCodeChange ? "" : " (no code change)"}`);
      if (r.pr) lines.push(`  PR: ${r.pr.url ?? r.pr.branch}${r.pr.merged ? " (merged / closed)" : " (still open)"}`);
      if (r.verify) lines.push(`  Production check: ${r.verify}`);
      if (r.notice) lines.push(`  Last comment I posted on Jira${r.notice.postedAt ? ` (${r.notice.postedAt.slice(0, 16)})` : ""}: ${r.notice.text}`);
      return lines.join("\n");
    })
    .join("\n\n");
  return `
## This ticket was reopened — pass ${t.rounds.length + 1}

The earlier passes are summarised below; their artefacts are still under \`${artefactsDir(t)}\` and the triage report
under \`${artefactsRoot(t.key)}triage/\`. Do not repeat that work: start from it, re-check only what may have
changed, and focus on what was asked after the last pass — the comments marked "NEW since the last pass"${
    t.reopenNote ? " and my note" : ""
  }. If the new ask is something different from the original problem, triage that.
${t.reopenNote ? `\nMy note for this pass: ${t.reopenNote}\n` : ""}
${passes}
`;
}

export function triagePrompt(t: Ticket) {
  return prompt("triage", {
    joint: Boolean(t.group?.keys.length),
    jira: jiraBlock(t),
    rounds: roundsBlock(t),
    related: relatedBlock(t),
    context: contextBlock(t.context),
    artefacts: artefactsDir(t),
    folderHint: project().scope.folderHint,
    idExample: project().scope.idExample,
    keyExample: project().jira.keyExample,
  });
}

/** Tickets of the same bank / connector and PRs on the same driver, found by the dashboard before the triage. */
function relatedBlock(t: Ticket) {
  const r = t.related;
  if (!r || (!r.tickets.length && !r.pulls.length)) return "";
  const tickets = r.tickets.map((x) => `- ${x.key} · ${x.status}${x.assignee ? ` · ${x.assignee}` : ""}: ${x.summary}${x.started ? " (picked up by the dashboard too)" : ""}`).join("\n");
  const pulls = r.pulls
    .map((p) => `- #${p.number} ${p.title} · ${p.merged ? `merged ${p.mergedAt?.slice(0, 10) ?? ""}${p.inProduction ? " · IN PRODUCTION" : p.inProduction === false ? " · not in production yet" : ""}` : p.state}${p.touchesDriver ? " · touches this driver" : ""} · ${p.url}`)
    .join("\n");
  return prompt("related", {
    driverDir: r.driverDir ?? "",
    tickets: tickets ? `Tickets:\n${tickets}\n` : "",
    pulls: pulls ? `Pull requests:\n${pulls}\n` : "",
  });
}

/** A new Jira comment (or a reopen) on a ticket whose pipeline had finished: what should happen now? */
export function commentReviewPrompt(t: Ticket, trigger: "comments" | "reopened", text: string, targets: string[]) {
  const last = t.customerNotice?.status === "posted" ? `${t.customerNotice.postedAt?.slice(0, 16) ?? ""}: ${t.customerNotice.text}` : "none";
  const pass = [
    t.triage && `Triage: ${t.triage.summary}\nRoot cause: ${t.triage.rootCause}\nFix: ${t.triage.proposedFix}${t.triage.needsCodeChange ? "" : " (no code change)"}`,
    t.pr && `PR: ${t.pr.url ?? t.pr.branch}${t.pr.merged ? " (merged)" : ` (${t.pr.state ?? "open"})`}`,
    t.verify?.summary && `Production check: ${t.verify.summary}`,
    t.blocker && `Waiting for: ${t.blocker.waitingFor} since ${t.blocker.since.slice(0, 10)}`,
  ]
    .filter(Boolean)
    .join("\n");
  return prompt("commentReview", {
    key: t.key,
    summary: t.jira?.summary ?? "",
    jiraStatus: t.jira?.status ?? "?",
    reopened: trigger === "reopened",
    pass: pass || "(nothing recorded)",
    last,
    text,
    platform: platformLabel(),
    commentStyle: commentStyle(),
    statusChoice: statusChoice(targets, "keeping the current status unless the answer hands it back to the customer"),
  });
}

/** The ticket is resolved: is there something worth keeping in the knowledge base the triage reads? */
export function learningPrompt(t: Ticket, memoryDir: string) {
  const facts = [
    `Ticket ${t.key}: ${t.jira?.summary ?? ""} (bank ${t.jira?.bank ?? "?"})`,
    t.triage && `Triage: ${t.triage.summary}\nRoot cause: ${t.triage.rootCause}\nFix: ${t.triage.proposedFix}`,
    t.fix && `Fix: ${t.fix.summary}${t.fix.filesChanged.length ? ` (${t.fix.filesChanged.join(", ")})` : ""}`,
    t.pr?.url && `PR: ${t.pr.url}`,
    t.verify?.summary && `Production: ${t.verify.summary}`,
    ...(t.prodReviews ?? []).map((r) => `Production review (${r.verdict}): ${r.summary}`),
    ...(t.rounds ?? []).map((r) => `Earlier pass ${r.n}: ${r.triage?.summary ?? ""} ${r.verify ?? ""}`),
  ]
    .filter(Boolean)
    .join("\n");
  return prompt("learning", { memoryDir, memoryIndex: path.join(memoryDir, "MEMORY.md"), facts });
}

/** The one folder a fix may change, from the profile's scope pattern (undefined without one). */
const folderOf = (f: string | undefined) => {
  const pattern = project().scope.folderPattern;
  if (!pattern || !f) return undefined;
  const m = profileRegex(pattern, "").exec(f);
  return m?.[1] ? `${m[1].replace(/\/$/, "")}/` : undefined;
};
const present = (d: string | undefined): d is string => Boolean(d);

/** The driver / component name in a repo path (group 2 of the scope pattern). */
export const componentOf = (f: string | undefined) => {
  const pattern = project().scope.folderPattern;
  if (!pattern || !f) return undefined;
  return profileRegex(pattern, "").exec(f)?.[2];
};

/** Is a path inside a scope folder (any driver / component). */
export const inScope = (f: string) => Boolean(folderOf(f));

/** The driver folders the fix may change: the triage's driver (plus every driver of a joint ticket). */
export function driverDirs(t: Ticket): string[] {
  const fromTriage = [t.triage?.driverFile, ...(t.group ? (t.triage?.driverFiles ?? []) : [])].map(folderOf).filter(present);
  if (fromTriage.length) return [...new Set(fromTriage)];
  const fromFix = (t.fix?.filesChanged ?? []).map(folderOf).filter(present);
  return t.group ? [...new Set(fromFix)] : fromFix.slice(0, 1);
}

export function driverDir(t: Ticket): string | undefined {
  return driverDirs(t)[0];
}

/** The scope rule: only the driver's own folder when the profile has a scope pattern. */
export function scopeRule(t: Ticket) {
  const dirs = driverDirs(t);
  return prompt("scopeRule", {
    scoped: Boolean(project().scope.folderPattern),
    hasDirs: dirs.length > 0,
    dirs: dirs.map((d) => `\`${d}\``).join(" and "),
    joint: Boolean(t.group),
    multi: dirs.length > 1 || Boolean(t.group),
    folderHint: project().scope.folderHint,
  });
}

export function fixPrompt(t: Ticket, prBodyPath: string, feedback?: string) {
  const prod = [...(t.prodReviews ?? [])].reverse().find((r) => r.verdict === "code_change");
  const lead = feedback
    ? `The local test did not pass:\n${feedback}\n\nRework the fix.`
    : prod
      ? `The problem was still there in production. Production review (${prod.at}):\n${prod.summary}\nRoot cause: ${prod.rootCause ?? "?"}\nChange needed: ${prod.proposedFix ?? "?"}\n\nImplement that change.`
      : "Implement the fix for the root cause you found.";
  return prompt("fix", {
    lead,
    groupReminder: groupReminder(t),
    branch: t.workspace?.branch ?? "",
    scopeRule: scopeRule(t),
    keys: keysLabel(t),
    prBodyPath,
  });
}

export function testPrompt(t: Ticket) {
  const tr = t.triage;
  return prompt("test", {
    groupReminder: groupReminder(t),
    driver: tr?.driver ?? "?",
    isDatafeed: tr?.isDatafeed ?? "?",
    sca: tr?.sca ?? "?",
    storedSession: tr?.hasStoredSession ?? "?",
    connections: (tr?.connectionIds ?? t.jira?.connectionIds ?? []).join(", ") || "?",
    testPlan: tr?.testPlan ?? "(none given)",
  });
}

/** The coverage document of a driver folder ("<dir>mapping/coverage.json"). */
export const coverageDocument = (dir: string) => `${dir}${project().paths.coverageDocument}`;

/** Every driver change ships with the driver's coverage document. */
export function coveragePrompt(t: Ticket, dir: string, base: string, exists: boolean) {
  return prompt("coverage", {
    key: t.key,
    dir,
    driver: t.triage?.driver ?? "(the driver id, <country>-<name>, of the class in that folder)",
    driverOrPlaceholder: t.triage?.driver ?? "<driver>",
    exists,
    base,
    document: coverageDocument(dir),
    changed: t.fix?.summary || t.triage?.proposedFix || "(see the diff)",
    verb: exists ? "Update" : "Add",
  });
}

/** The commit message of the coverage document. */
export function coverageCommitMessage(t: Ticket, key: string, exists: boolean) {
  return prompt("coverageCommit", { driver: t.triage?.driver ?? "driver", verb: exists ? "Update" : "Add", key });
}

export function codexPrompt(t: Ticket, threads: CodexThread[]) {
  const list = threads.map((th, i) => `#${i + 1} thread=${th.id} ${th.path ?? ""}${th.line ? `:${th.line}` : ""}\n${th.body}`).join("\n\n");
  return prompt("codex", { number: t.pr?.number ?? "", url: t.pr?.url ?? "", list, keys: keysLabel(t), scopeRule: scopeRule(t) });
}

function statusChoice(targets: string[], prefer: string) {
  const st = project().jira.statuses;
  return prompt("statusChoice", {
    hasTargets: targets.length > 0,
    targets: q(targets),
    prefer,
    artefacts: fillPattern(project().paths.artefacts, { key: "<ticket>" }),
    waitingStatus: st.waitingForCustomer,
    financeStatus: st.finance,
  });
}

export function verifyPrompt(t: Ticket, targets: string[] = []) {
  const tasks = (t.verify?.tasks ?? []).map((x) => `${x.token} ${x.type} ${x.status}/${x.resultStatus ?? "-"} task=${x.id} ${x.errors.join(" | ").slice(0, 300)}`).join("\n");
  return prompt("verify", {
    key: t.key,
    platform: platformLabel(),
    start: t.refresh?.start ?? "",
    tasks: tasks || "(none)",
    reopened: Boolean(t.rounds?.length),
    pass: (t.rounds?.length ?? 0) + 1,
    reopenNote: t.reopenNote ?? "",
    commentStyle: commentStyle(),
    statusChoice: statusChoice(targets, "the one meaning waiting for the customer"),
  });
}

export function intakeAgentPrompt(key: string) {
  return prompt("intakeAgent", { key, idDescription: project().connections.idDescription });
}

export function customerNoticePrompt(key: string, text: string, mentions: { name: string; accountId?: string }[], transitionTo?: string, addIssuePeople = false, s?: Settings) {
  const who = mentions.map((m) => `- ${m.name}${m.accountId ? ` (accountId ${m.accountId})` : ""}`).join("\n") || "- (nobody)";
  const st = project().jira.statuses;
  return prompt("customerNotice", {
    key,
    text,
    who,
    addIssuePeople,
    transitionTo: transitionTo ?? "",
    toDone: Boolean(transitionTo && transitionTo.trim().toLowerCase() === st.done.toLowerCase()),
    waitingStatus: st.waitingForCustomer,
    doneStatus: st.done,
    cloudId: s ? cloudId(s) : "",
  });
}

export function jiraStatusPrompt(key: string, s: Settings) {
  return prompt("jiraStatus", { key, cloudId: cloudId(s) });
}

export function jiraUpdatePrompt(key: string, s: Settings, since?: string) {
  return prompt("jiraUpdate", { key, cloudId: cloudId(s), since: since ?? "" });
}

export function reinvestigatePrompt(
  t: Ticket,
  opts: { trigger: "after-refresh" | "recheck"; failure?: string; tasks: (TaskSummary & { token: string })[]; attempt: number; max: number; targets?: string[] },
) {
  const tasks =
    opts.tasks.map((x) => `${x.token} ${x.startAt ?? "?"} ${x.type} ${x.status}/${x.resultStatus ?? "-"} task=${x.id} ${x.errors.join(" | ").slice(0, 300)}`).join("\n") || "(none)";
  const history = (t.prodReviews ?? []).map((r, i) => `#${i + 1} ${r.at} ${r.verdict}: ${r.summary}`).join("\n");
  const fix = t.fix?.commits.length ? `The fix merged for this ticket: ${t.fix.commits.join("; ")} (files: ${t.fix.filesChanged.join(", ")}).` : "No code change was merged for this ticket.";
  const b = t.blocker;
  const lead =
    opts.trigger === "recheck" && b
      ? `Scheduled re-check of ${t.key}. We were waiting for: ${b.waitingFor}.${b.howToDetect ? ` Signal that it arrived: ${b.howToDetect}.` : ""}`
      : `The production check for ${t.key} failed — the problem is still there after the refresh:\n${opts.failure ?? ""}`;
  return prompt("reinvestigate", {
    lead,
    fix,
    rootCause: t.triage?.rootCause ?? "?",
    driver: t.triage?.driver ?? "?",
    driverFile: t.triage?.driverFile ?? "",
    isDatafeed: t.triage?.isDatafeed ?? "?",
    sca: t.triage?.sca ?? "?",
    history: history ? `Earlier production reviews:\n${history}\n` : "",
    tasks,
    platform: platformLabel(),
    mergedFix: Boolean(t.fix?.commits.length),
    attempt: opts.attempt,
    afterRefresh: opts.trigger === "after-refresh",
    max: opts.max,
    commentStyle: commentStyle(),
    statusChoice: statusChoice(opts.targets ?? [], "the one meaning waiting for the customer"),
  });
}

/** The base branch moved under an open PR and `git merge` stopped on conflicts: resolve them keeping both sides. */
export function resolveConflictsPrompt(t: Ticket, base: string, files: string[], reason: string) {
  return prompt("resolveConflicts", {
    reason,
    base,
    branch: t.workspace?.branch ?? t.key,
    key: t.key,
    files: files.map((f) => `- ${f}`).join("\n"),
    scopeRule: scopeRule(t),
  });
}

/** "Revise with Claude" on a comment card: apply the user's change to the draft. */
export function noticeRevisePrompt(text: string, instruction: string) {
  return prompt("noticeRevise", { text, instruction: instruction || "(nothing specific: re-read it and make it clearer and shorter)", rules: commentRules() });
}

/** Fix a drafted comment that breaks the writing rules, changing nothing else. */
export function noticeRewritePrompt(text: string, problems: string[]) {
  return prompt("noticeRewrite", { text, problems: problems.join("; "), rules: commentRules() });
}

/** Draft the Jira comment from what is already known (no tools needed). */
export function noticeDraftPrompt(t: Ticket, kind: "verified" | "blocked", facts: string, targets: string[]) {
  return prompt("noticeDraft", {
    key: t.key,
    summary: t.jira?.summary ?? "",
    verified: kind === "verified",
    facts,
    commentStyle: commentStyle(),
    statusChoice: statusChoice(targets, "the one meaning waiting for the customer"),
  });
}

export function jiraTriagePrompt(key: string, summary: string, opts: { incidentTypes: string[]; bankSca: string[] }) {
  return prompt("jiraTriage", {
    key,
    summary,
    incidentTypes: q(opts.incidentTypes),
    bankSca: q(opts.bankSca),
    hasIncidentTypes: opts.incidentTypes.length > 0,
    hasBankSca: opts.bankSca.length > 0,
    idExample: project().scope.idExample,
  });
}

/** The working folder of the daily hunt ("tmp/hunt/2026-01-31/"). */
export const huntDir = (day: string) => fillPattern(project().paths.hunt, { day });

/** The morning hunt: fleet-wide failure clusters, deduped against Jira — proposals only, nothing filed. */
export function huntPrompt(day: string, previous: string | undefined, opts: { incidentTypes: string[]; bankSca: string[]; days: number; stream: string }) {
  return prompt("hunt", {
    day,
    dir: huntDir(day),
    out: `${huntDir(day)}data/hunt_result.json`,
    previous: previous ?? "",
    days: opts.days,
    stream: opts.stream,
    incidentTypes: q(opts.incidentTypes),
    bankSca: q(opts.bankSca),
    hasIncidentTypes: opts.incidentTypes.length > 0,
    hasBankSca: opts.bankSca.length > 0,
  });
}
