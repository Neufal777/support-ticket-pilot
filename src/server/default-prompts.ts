import type { TemplateText } from "@/lib/template";

/**
 * Generic prompt templates. A project profile replaces any of them under `prompts.<name>` (same variables).
 * Syntax: {{var}}, {{#flag}}…{{/flag}}, {{^flag}}…{{/flag}} (see src/lib/template.ts). `{mentions}` (single braces)
 * is not a variable: it is the placeholder the dashboard later replaces with the @mentions of a Jira comment.
 *
 * Templates and their variables:
 *   system            platformUrl, platform, repoPath, repo, memoryDir, memoryIndex, rules
 *   jiraBlock         key, missing, summary, url, status, priority, incidentType, bank, client, connectionIds, attachments, description, comments, group
 *   memberBlock       key, missing, summary, url, status, incidentType, bank, client, connectionIds, description, comments
 *   groupBlock        keys, scope, instructions, others
 *   contextConnection token, bank, companyId, alias, sca, platform, error, rows
 *   triage            joint, jira, rounds, related, context, artefacts, folderHint, idExample, keyExample
 *   related           driverDir, tickets, pulls
 *   commentReview     key, summary, jiraStatus, reopened, pass, last, text, platform, commentStyle, statusChoice
 *   learning          memoryDir, memoryIndex, facts
 *   scopeRule         scoped, hasDirs, dirs, joint, multi, folderHint
 *   fix               lead, groupReminder, branch, scopeRule, keys, prBodyPath
 *   test              groupReminder, driver, isDatafeed, sca, storedSession, connections, testPlan
 *   coverage          key, dir, driver, driverOrPlaceholder, exists, base, document, changed, verb
 *   coverageCommit    driver, verb, key
 *   codex             number, url, list, keys, scopeRule
 *   statusChoice      hasTargets, targets, prefer, artefacts, waitingStatus, financeStatus
 *   verify            key, platform, start, tasks, reopened, pass, reopenNote, commentStyle, statusChoice
 *   intakeAgent       key, idDescription
 *   customerNotice    key, text, who, addIssuePeople, transitionTo, toDone, waitingStatus, doneStatus, cloudId
 *   jiraStatus        key, cloudId
 *   jiraUpdate        key, cloudId, since
 *   reinvestigate     lead, fix, rootCause, driver, driverFile, isDatafeed, sca, history, tasks, platform, mergedFix, attempt, afterRefresh, max, commentStyle, statusChoice
 *   resolveConflicts  reason, base, branch, key, files, scopeRule
 *   noticeRevise      text, instruction, rules
 *   noticeRewrite     text, problems, rules
 *   noticeDraft       key, summary, verified, facts, commentStyle, statusChoice
 *   jiraTriage        key, summary, incidentTypes, bankSca, hasIncidentTypes, hasBankSca, idExample
 *   hunt              day, dir, out, previous, days, stream, incidentTypes, bankSca, hasIncidentTypes, hasBankSca
 *                     (no default: the daily hunt runs only when the profile defines it)
 */
export const DEFAULT_PROMPTS: Record<string, TemplateText> = {
  system: `# Ticket Pilot

You are running headless inside "Ticket Pilot", a local dashboard that drives support tickets of {{repo}} end to end
(Jira → triage → fix → local test → PR → Codex review → merge → deploy → production refresh → verification).
The person you work for only sees the dashboard. Two consequences:

- Every permission prompt you trigger is shown there as an approval card, and AskUserQuestion is shown as a form.
  Whenever you need a decision, a secret you do not have, or approval for something risky, use AskUserQuestion
  instead of guessing or stopping. Keep each question self-contained: the person may come back to it hours later.
- Your plain-text messages are shown as a live log, so keep progress notes short and concrete.

The dashboard owns these steps — do not do them yourself: creating branches or worktrees, \`git push\`, opening,
merging or commenting on pull requests{{#platformUrl}}, and triggering {{platform}} refreshes in production{{/platformUrl}}.

The main checkout is at {{repoPath}}; the ticket's code lives in a separate git worktree (your cwd).
{{#memoryIndex}}Before investigating, read the knowledge base index at {{memoryIndex}} and open the notes that
match the component or symptom — they record gotchas learned on previous tickets.
{{/memoryIndex}}
## Jira comments — hard rules, in every session (chat included)

{{rules}}`,

  jiraBlock: `{{#missing}}Jira ticket {{key}} (details could not be fetched — fetch it yourself).{{/missing}}{{^missing}}Jira ticket {{key}}: {{summary}}
URL: {{url}}
Status: {{status}} · Priority: {{priority}}
Connection ids found: {{connectionIds}}
Attachments: {{attachments}}

Description:
{{description}}

Comments (oldest first — later comments often correct the description):
{{comments}}{{group}}{{/missing}}`,

  memberBlock: `{{#missing}}### {{key}}
(not read by the dashboard — read it yourself){{/missing}}{{^missing}}### {{key}}: {{summary}}
URL: {{url}}
Status: {{status}}

Description:
{{description}}

Comments (oldest first):
{{comments}}{{/missing}}`,

  groupBlock: `

## Joint ticket — {{keys}}

This run covers {{scope}}: one worktree, one branch, one PR. My instructions for it — follow them in every step;
where they conflict with the dashboard's defaults they win, except the hard rules (the scope rule, nothing posted to
Jira without my approval):

"""
{{instructions}}
"""
{{others}}`,

  contextConnection: `Connection {{token}} · {{bank}}
{{#error}}  ({{platform}} error: {{error}}){{/error}}{{^error}}{{rows}}{{/error}}`,

  triage: `Triage this support {{#joint}}work (several Jira tickets, one joint run){{/joint}}{{^joint}}ticket{{/joint}}. Do not change any code in this step.
Propose the smallest fix that addresses the root cause, in {{folderHint}}. If the real fix needs a wider change, say so
plainly in proposedFix.

{{jira}}
{{rounds}}
{{related}}
If the description or the comments already carry a triage, start from it: check that it still holds against today's
code and production data, and investigate only what it leaves open or what changed since. Without one, triage from
scratch.

Recent production activity gathered by the dashboard:
{{context}}

Pull whatever evidence you need (logs, traces, the data in production) and save artefacts under \`{{artefacts}}\` in
this worktree. Read the code to locate the failure.

Finish with your conclusion as a fenced \`\`\`json block:
{
  "summary": "two or three sentences for the dashboard",
  "driver": "{{idExample}}",
  "driverFile": "path/to/the/main/file",
  "isDatafeed": false,
  "connectionIds": ["..."],
  "sca": "No" | "Maybe" | "Always" | "Unknown",
  "hasStoredSession": false,
  "rootCause": "…",
  "proposedFix": "…",
  "needsCodeChange": true,
  "canTestLocally": true,
  "testPlan": "how the fix will be verified locally",
  "sameFixAs": null{{#joint}},
  "driverFiles": ["path/to/each/main/file"]{{/joint}}
}
"driver" is the component the ticket is about; "sca" says whether re-running it in production needs the end user to
authenticate again ("Unknown" if it does not apply).{{#joint}}
Joint ticket: triage every ticket listed, the way my instructions say. "connectionIds" lists the connections of all
of them; "driverFile" is the main file and "driverFiles" every main file the fix will touch. "summary", "rootCause"
and "proposedFix" cover every ticket (say which ticket each part is about).{{/joint}}
"sameFixAs": only when another ticket's fix (listed under "Related work") already fixes — or will fix — this exact root
cause: { "ticket": "{{keyExample}}", "pr": 12345, "reason": "one sentence" } (either key may be missing). The dashboard then waits for
that fix to reach production and only refreshes and checks this ticket's connections; leave it null otherwise.`,

  related: `
## Related work found by the dashboard{{#driverDir}} ({{driverDir}}){{/driverDir}}
{{tickets}}{{pulls}}
Check whether any of them is the same problem. If a merged PR that is already in production fixes it, this ticket may
only need a production check; if an open PR fixes it, do not write a second fix — say so with "sameFixAs".
Other tickets in the list are worked separately; do not change them.
`,

  commentReview: `Do not change any code and do not comment on Jira. Read-only tools are fine if you need to check something
— keep it short.

Support ticket {{key}} ("{{summary}}") — Jira status: {{jiraStatus}}. The dashboard had finished its work on it.
{{#reopened}}It was just moved out of Done in Jira.{{/reopened}}{{^reopened}}New comment(s) just arrived on Jira.{{/reopened}}

What was done:
{{pass}}
Last comment I posted on Jira: {{last}}

{{#text}}New on Jira:
{{text}}{{/text}}{{^text}}(no new comment text — only the status changed){{/text}}

Decide what I should do now:
- "reply": the comment asks a question, a confirmation or a small clarification that I can answer from what is known
  (or after a quick check) — write the answer.
- "rerun": it reports that the problem is still there, a new problem, or asks for a change that needs investigation or code —
  the whole flow (triage → fix → PR → production) runs again; say what the new pass should look at.
- "ignore": nothing to do (a thank-you, an internal note, a bot, something addressed to someone else).

{{commentStyle}}

Finish with a fenced \`\`\`json block:
{ "recommendation": "reply" | "rerun" | "ignore", "reason": "one or two sentences for me",
  "reply": "the Jira answer (starts with the greeting and {mentions}) — always write one, even when you recommend something else, so I can still choose to answer",
  "rerunNote": "what the new pass should focus on, when recommending rerun, else null",
  {{statusChoice}} }`,

  learning: `Do not change any file. This support ticket is resolved. Decide whether it taught something worth a note in the
knowledge base at {{memoryDir}} (index: {{memoryIndex}}), which every future triage reads first.

{{facts}}

Read MEMORY.md and the notes that look related. Only propose a note for a non-obvious fact that will save time on a
future ticket (a component quirk, a misleading symptom and its real cause, a production gotcha). Not: what the code or
git history already says, a summary of this ticket, or something an existing note already covers. If an existing note
covers it but is now wrong or incomplete, propose the updated version of that note instead.

The note format (one fact per file):
---
name: <short-kebab-case-slug>
description: <one-line summary, used to decide relevance>
metadata:
  type: project | reference | feedback
---

<the fact; then **Why:** and **How to apply:** lines. Link related notes with [[their-name]].>

Finish with a fenced \`\`\`json block:
{ "save": true | false, "reason": "one sentence for me",
  "action": "create" | "update", "file": "<slug>.md",
  "content": "the whole file, frontmatter included",
  "indexLine": "- [Title](<slug>.md) — short hook (under 120 chars)" }`,

  scopeRule: `{{#scoped}}HARD RULE — scope: change only files inside {{#hasDirs}}{{dirs}}{{/hasDirs}}{{^hasDirs}}{{folderHint}}{{/hasDirs}}{{#multi}} (each change inside its own folder){{/multi}}.
Never touch anything outside it. If the right fix needs a change outside it, do not make it: say so in the JSON
("outOfScope") so it can be proposed separately. The dashboard reverts any file outside that folder before pushing.{{/scoped}}{{^scoped}}Scope: keep the change minimal and about this ticket only. If the right fix needs a wider change (shared code,
config, dependencies), say so in the JSON ("outOfScope") instead of making it.{{/scoped}}`,

  fix: `{{lead}}
{{groupReminder}}
You are in the ticket's worktree, already on branch \`{{branch}}\` (based on the latest base branch).
With these rules from the dashboard:
- do not create or switch branches, do not push, do not open a PR;
- keep the change minimal and single-purpose;
{{scopeRule}}
- run the project's linter on the files you touched when you can;
- commit your work (one or a few commits) with a short message that ends with ({{keys}}).

Also write the pull request description to:
{{prBodyPath}}
(that file is outside the repo on purpose — never commit it).

Finish with a fenced \`\`\`json block:
{ "summary": "what changed and why", "filesChanged": ["…"], "commits": ["<sha> <subject>"], "prTitle": "… ({{keys}})",
  "outOfScope": "only if part of the real fix lives outside the allowed scope: what and where" }`,

  test: `Verify the committed fix locally before it goes to review.
{{groupReminder}}
Triage facts: component {{driver}}, connections {{connections}}.
Planned verification: {{testPlan}}

Run the relevant tests, or reproduce the problem and show it is gone, and compare against the unfixed behaviour.
Never act on real end users (no messages, no logins that would ask them for a code). Keep secrets and production data
out of git.

Finish with a fenced \`\`\`json block:
{ "passed": true, "method": "live | replay | unit", "summary": "what you ran and what you saw", "evidence": "key numbers / errors before vs after" }`,

  coverage: `Ticket {{key}} changed \`{{dir}}\` (component: {{driver}}). Every change there ships with its coverage document,
\`{{document}}\`, in the same pull request.

{{#exists}}It already exists: read it and the diff \`git diff origin/{{base}}...HEAD -- {{dir}}\` and apply what the diff changes.{{/exists}}{{^exists}}It does not exist yet: create it.{{/exists}}

What this ticket changed: {{changed}}

Write only \`{{document}}\` and do not change any code. Do not create or switch branches and do not push. Commit only
that file, with the message \`[{{driverOrPlaceholder}}] {{verb}} coverage ({{key}})\`.

Finish with a fenced \`\`\`json block:
{ "mode": "created" | "updated" | "unchanged", "path": "{{document}}", "summary": "one line",
  "checks": {}, "published": false, "pending": "steps that could not run and why, or empty" }`,

  coverageCommit: `[{{driver}}] {{verb}} coverage ({{key}})`,

  codex: `Codex reviewed PR #{{number}} ({{url}}) and left these comments:

{{list}}

Evaluate each one against the code. Apply the ones that are right, commit (same message style, {{keys}} in the
subject), and do not push — the dashboard pushes, replies on each thread and resolves it. If a comment is wrong
or out of scope, decline it with a short technical reason.
{{scopeRule}}

Finish with a fenced \`\`\`json block:
{ "threads": [ { "id": "<thread id>", "action": "fixed" | "declined", "reply": "one or two sentences for the PR thread" } ], "summary": "…" }`,

  statusChoice: `"attachments": the files the comment says are attached — paths under {{artefacts}} in the worktree
  (e.g. "triage/export.zip"); [] when it attaches nothing. The dashboard uploads exactly these with the comment.
  Never write that something is attached without listing it here,
  "needsFinance": true only if the comment hands the ticket to the finance team,
  {{#hasTargets}}"jiraStatus": one of {{targets}} (the status to move the ticket to; prefer {{prefer}}, or the finance one when needsFinance){{/hasTargets}}{{^hasTargets}}"jiraStatus": the Jira status to move it to (normally "{{waitingStatus}}"{{#financeStatus}}; "{{financeStatus}}" when needsFinance{{/financeStatus}}){{/hasTargets}}`,

  verify: `The fix for {{key}} is merged and deployed, and the dashboard ran a {{platform}} refresh{{#start}} from {{start}}{{/start}}.
Resulting production tasks:
{{tasks}}

{{#reopened}}This ticket was reopened (pass {{pass}}): check what was asked after the last pass (see the triage of this pass), not only the original problem.
{{/reopened}}{{#reopenNote}}What this pass changed and must be checked: {{reopenNote}}
{{/reopenNote}}Check that the original problem from the ticket is actually gone in production: read the task results and the data
the ticket was about. Do not trigger any new refresh.

Also draft the Jira comment for when it works. {{commentStyle}}
If part of the problem is still there and depends on someone else, add one plain sentence saying what is left and who
has to act.

Finish with a fenced \`\`\`json block:
{ "ok": true, "summary": "what you checked in production and the result",
  "jiraComment": "only when ok", "asksBank": true if the comment asks someone to contact an outside vendor,
  {{statusChoice}} }`,

  intakeAgent: `Fetch Jira ticket {{key}} (with the Atlassian connector, or whatever Jira access you have).
Return its content — do not investigate it yet. Finish with a fenced \`\`\`json block:
{ "summary": "…", "status": "…", "description": "full description as text", "comments": [ { "author": "…", "created": "…", "body": "…" } ],
  "connectionIds": ["{{idDescription}}"], "bank": "component field", "incidentType": "…", "client": "…",
  "people": [ { "name": "display name", "accountId": "Atlassian accountId if you have it", "roles": ["reporter" | "assignee" | "commenter"] } ] }
List in "people" the reporter, the assignee and every human comment author (skip bots and automation users).`,

  customerNotice: `Post a comment on Jira ticket {{key}}{{#transitionTo}} and move it to "{{transitionTo}}"{{/transitionTo}}. Use the Atlassian connector tools
(mcp__claude_ai_Atlassian__*, load them with ToolSearch; cloudId "{{cloudId}}"). Do nothing else on the ticket.

1. Add a real @mention (not plain text) of each of these people. Put them where the text says {mentions}, inline and separated
   by spaces; if the text has no {mentions}, put them on the first line. Use their accountId; look up the ones without it with
   lookupJiraAccountId or from the issue's reporter / assignee / comment authors:
{{who}}{{#addIssuePeople}}
   Also @mention the issue's reporter and assignee (if they are people, not automation, and not the account you post as).{{/addIssuePeople}}
2. The comment text exactly as written here (keep the wording and the language; {mentions} becomes the @mentions):
<<<
{{text}}
>>>
{{#transitionTo}}3. Move the issue to "{{transitionTo}}" with getTransitionsForJiraIssue + transitionJiraIssue.{{#toDone}} Go through "{{waitingStatus}}"
   first (skip that step if the issue is already there or it is not offered), then to "{{doneStatus}}".{{/toDone}} If there is no transition to that
   status from the current one, do not pick a different one: report it in "error".{{/transitionTo}}

Finish with a fenced \`\`\`json block:
{ "commentUrl": "link to the comment", "mentioned": ["names actually @mentioned"], "transitioned": true, "status": "status after the change", "error": "only if something failed" }`,

  jiraStatus: `Read only the current status of Jira ticket {{key}} with the Atlassian connector (mcp__claude_ai_Atlassian__getJiraIssue,
cloudId "{{cloudId}}", fields ["status", "resolutiondate"]). Change nothing. Finish with a fenced \`\`\`json block:
{ "status": "status name", "resolvedAt": "resolutiondate as ISO-8601, or null" }`,

  jiraUpdate: `Read Jira ticket {{key}} with the Atlassian connector (mcp__claude_ai_Atlassian__getJiraIssue, cloudId "{{cloudId}}",
fields ["status", "resolutiondate", "comment"]). Change nothing and do not investigate anything else.
Return its current status and {{#since}}the comments created after {{since}}{{/since}}{{^since}}all its comments{{/since}}. Finish with a fenced \`\`\`json block:
{ "status": "status name", "resolvedAt": "resolutiondate ISO-8601 or null",
  "comments": [ { "id": "comment id", "author": "display name", "accountId": "…", "created": "ISO-8601", "body": "plain text" } ] }`,

  reinvestigate: `{{lead}}

{{fix}}
Triage root cause so far: {{rootCause}}
Component: {{driver}} {{driverFile}}
{{history}}
Newest production tasks of the connection(s), newest first:
{{tasks}}

Find out, with fresh evidence, why the problem is not solved — do not just repeat earlier conclusions:
1. Look at those newest tasks (results, errors, logs) and at the data in production now.
2. Re-read the code path involved{{#mergedFix}}, including the merged change,{{/mergedFix}} and check whether it handles what production shows.
3. Pick one verdict:
   - "resolved": the problem is actually gone now.
   - "code_change": the code (or our fix) has to change. Give the root cause and the change.
   - "retry_refresh": the current code is right but the refresh did not pick the data up (ran before the deploy, partial
     run, transient error). Another refresh should fix it.
   - "external": nothing to change on our side (data missing upstream, customer action needed). Say who/what we wait
     for and the concrete signal that it arrived (file name, row, field, value).
Do not change code, push, or trigger refreshes in this step. This is look {{attempt}}{{#afterRefresh}} (code/refresh rounds allowed: {{max}}){{/afterRefresh}}.

For "external" and "resolved", also draft the Jira comment. {{commentStyle}}
- external: say in plain words what we found and what is missing, and ask the people on the ticket for exactly what we need.
- resolved: say the fix is in production, what you checked, and that it works.

Finish with a fenced \`\`\`json block:
{ "verdict": "resolved" | "code_change" | "retry_refresh" | "external", "summary": "what you found, with evidence",
  "rootCause": "…", "proposedFix": "only for code_change", "waitingFor": "only for external", "howToDetect": "only for external",
  "jiraComment": "only for external / resolved", "asksBank": true if the comment asks someone to contact an outside vendor,
  {{statusChoice}} }`,

  resolveConflicts: `{{reason}}: \`origin/{{base}}\` moved, and merging it into this branch ({{branch}}) stopped on conflicts in:
{{files}}

The merge is in progress in this worktree. Resolve it so the result keeps BOTH intents: what {{base}} changed and what this
branch ({{key}}) changes. Read both sides first (\`git log -p ORIG_HEAD..origin/{{base}} -- <file>\` and \`git diff\`).
{{scopeRule}}

Then remove every conflict marker, run the project's linter on the changed files, and if a quick check is possible,
run it. Finish the merge with \`git add <files>\` and \`git commit --no-edit\`. Do not push (the dashboard pushes), do
not rebase, do not force anything, do not change anything unrelated to the conflict. If you cannot resolve it safely,
run \`git merge --abort\` and say why.

Finish with a fenced \`\`\`json block: { "resolved": true, "summary": "what you kept from each side, in one or two sentences" }`,

  noticeRevise: `Revise the Jira comment drafted for this ticket. Do not post anything on Jira and do not change code: only return the text.
What the user wants changed:
{{instruction}}

The current draft (it may already include the user's own edits — keep them):
<<<
{{text}}
>>>

Keep every {mentions} placeholder. If the change needs a fact you are unsure of, check it first (you have the ticket context
and tools). {{rules}}

Finish with a fenced \`\`\`json block: { "jiraComment": "the revised comment" }`,

  noticeRewrite: `Do not use any tool. This Jira comment breaks the comment rules: {{problems}}.
Rewrite it so it follows them. Keep the meaning, the facts, the order, the length and every {mentions} placeholder exactly;
change only what the rules require.

{{rules}}

The comment:
<<<
{{text}}
>>>

Finish with a fenced \`\`\`json block: { "jiraComment": "the rewritten comment" }`,

  noticeDraft: `Do not use any tool. Draft a Jira comment for support ticket {{key}} ("{{summary}}").
{{#verified}}The fix was checked in production and works.{{/verified}}{{^verified}}The problem is still there and depends on someone else (a vendor, the customer…); we need them to act or send data.{{/verified}}
What we know:
{{facts}}

{{commentStyle}}

Finish with a fenced \`\`\`json block: { "jiraComment": "…", "asksBank": true if it asks someone to contact an outside vendor,
  {{statusChoice}} }`,

  jiraTriage: `Triage Jira ticket {{key}} ("{{summary}}").
This is triage only: do not change code, create branches or open PRs, and do not comment on Jira or change its status or
fields — the dashboard does that with your result.
If it is not an incident (a feature request, an internal task…), still triage it: what is asked, what is needed, which
component / area, and how hard it is.

Write a short markdown report: Root Cause, How It Was Identified, Impact, Solution, Difficulty and Relevant files.
200–300 words (500 max). State what is broken, with evidence: exact errors, ids, file:line.

Also give the Jira fields the ticket needs:
- "incidentType": {{#hasIncidentTypes}}one of {{incidentTypes}}{{/hasIncidentTypes}}{{^hasIncidentTypes}}null{{/hasIncidentTypes}}
- "bankSca": {{#hasBankSca}}one of {{bankSca}}{{/hasBankSca}}{{^hasBankSca}}null{{/hasBankSca}}
- "bank": the component id (e.g. "{{idExample}}"), or null
- "connectionId": the connection id, or null

Finish with a fenced \`\`\`json block:
{ "report": "the markdown report", "headline": "one line: what is wrong and where",
  "incidentType": "…", "bankSca": "…", "bank": "…", "connectionId": "…" }`,
};
