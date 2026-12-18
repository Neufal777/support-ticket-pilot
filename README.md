<p align="center">
  <img src="public/logo.svg" width="112" height="112" alt="Ticket Pilot logo: a döner spit, drawn in isometric view">
</p>

<h1 align="center">Ticket Pilot</h1>

<p align="center">
  <b>From a Jira ticket to a verified fix in production.</b><br>
  Claude does the investigating, fixing and checking. The dashboard does the busywork. You make the calls.
</p>

<p align="center">
  <img alt="Next.js 15" src="https://img.shields.io/badge/Next.js-15-1d232b?style=flat-square">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-2f5d8a?style=flat-square">
  <img alt="Claude Agent SDK" src="https://img.shields.io/badge/Claude-Agent%20SDK-c2541b?style=flat-square">
  <img alt="Node 22.5+" src="https://img.shields.io/badge/Node-22.5%2B-5b6470?style=flat-square">
  <img alt="Runs locally" src="https://img.shields.io/badge/runs-locally-5b6470?style=flat-square">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#project-profile">Project profile</a> ·
  <a href="#safeguards">Safeguards</a> ·
  <a href="#reference">Reference</a>
</p>

<br>

<p align="center"><img src="docs/img/pipeline.svg" alt="Isometric drawing of the twelve pipeline stages on a conveyor: a Jira ticket goes in, passes Jira, workspace, context, triage, fix, local test, pull request, Codex review, a merge gate, deploy, refresh and production check, and comes out verified in production." width="100%"></p>

## What it is

Ticket Pilot is a local dashboard for engineers who handle support tickets. You paste a Jira key; it takes the ticket all the way to a fix that is merged, deployed and checked in production, and drafts the reply for the customer.

- **Claude does the parts that need judgement:** triage, the fix, the local test, answering code review, checking production data. Each ticket gets its own git worktree and its own Claude Code session, with your `CLAUDE.md`, skills and permissions.
- **The dashboard does the mechanical parts:** branches, pushes, pull requests, reviewers, merge, waiting for the rollout, re-running the job in production.
- **You decide whatever reaches people.** Every Jira comment, status change and new ticket waits for your click. Tool calls Claude is not allowed to make on its own become approval cards.

It is a single-user tool: one person, one machine, that person's own Jira, GitHub and Slack tokens. It works for any team. Everything specific to yours lives in one [project profile](#project-profile) file that you keep outside this repository.

## Quick start

**You need:**

- macOS (the service script is macOS-specific).
- Node.js 22.5 or newer (`node:sqlite`). Developed on Node 26.
- Claude Code installed and logged in, or an Anthropic API key.
- A checkout of your repository with SSH access to GitHub.
- Optional: network access to your platform.
- Optional: `kubectl` with a context that can read the production namespace.

**Then:**

```bash
git clone https://github.com/Neufal777/support-ticket-pilot.git ticket-pilot && cd ticket-pilot
npm install

# 1. Describe your team: start from the commented example, keep it outside the repo
cp project.example.jsonc ~/my-team/ticket-pilot-profile.jsonc   # then edit it
export TICKET_PILOT_PROJECT=~/my-team/ticket-pilot-profile.jsonc

# 2. Run it
npm run dev            # development, http://localhost:3000
npm run build:serve    # or a production build on http://localhost:3100
```

3. Open **Settings**, enter your Jira email and API token, GitHub token and Slack token, and press **Test** on each service.
4. Paste a Jira key on the **Tickets** page.

Without a profile, Ticket Pilot still runs with generic defaults: no production platform, no folder scope, English comments.

## How it works

There are twelve stages, always in this order. A stage is `pending`, `running`, `waiting`, `done`, `failed` or `skipped`. The loop runs the first stage that is not `done` or `skipped`.

| # | Stage | Who does it | What happens |
|---|---|---|---|
| 1 | **Jira** (`intake`) | Dashboard | Reads summary, description, comments, fields, people and connection ids through the Jira API. With no API token, Claude reads the ticket instead. |
| 2 | **Workspace** | Dashboard | `git fetch`, then a worktree at `<worktreesDir>/<KEY>` on branch `<KEY>-<slug>` cut from `origin/<base>`. An existing worktree or branch for the ticket is reused. |
| 3 | **Context** | Dashboard | For each connection id: recent platform tasks, errors, SCA level, trace and log links. Skipped without a platform. |
| 4 | **Triage** | Claude | Finds the root cause and proposes a fix. No code changes. Returns the component, SCA level, whether code must change, whether it can be tested locally. |
| 5 | **Fix** | Claude | Implements and commits the fix in the worktree. The dashboard then enforces the folder scope. |
| 6 | **Local test** | Claude | A local run or an offline replay, depending on SCA. A failed test goes back to Fix, up to `maxTestIterations` (3), then asks you. |
| 7 | **Pull request** | Dashboard (+ Claude for coverage) | Updates the coverage document (if the profile names one), merges the base in if it conflicts, pushes, opens the PR, requests reviewers, sends the link on Slack. |
| 8 | **Codex review** | Dashboard + Claude | Polls for the Codex bot's review. Claude addresses open comments; the dashboard pushes, replies on each thread and resolves it. |
| 9 | **Merge** | Dashboard | Waits for a human approval on GitHub. With auto-merge on, merges (or joins the merge queue) once approved and CI is not failing. |
| 10 | **Deploy** | Dashboard | Reads production Deployments with `kubectl` (read-only) until every one runs an image that contains the merge commit. |
| 11 | **Refresh** | Dashboard | Platform refresh of the ticket's connections with a `refreshYears` window, subject to the SCA rules below. Skipped without a platform. |
| 12 | **Production check** (`verify`) | Dashboard + Claude | Waits for the refresh tasks, then Claude checks the stored data. Ends with a proposed Jira comment. |

Stages 1 and 2 touch the shared checkout, so tickets started together run them one at a time, in order. Everything else runs in parallel across tickets.

### Shortcuts the pipeline takes

- **Triage already in the description.** The triage prompt starts from an existing triage report instead of redoing it.
- **No code change needed.** You choose: reply on Jira from the triage, skip to the production refresh, fix anyway, or close.
- **Same fix as another ticket.** If the triage says another ticket or PR fixes this, the ticket waits for that PR to merge and reach production, then only refreshes and checks. If that PR is closed without merging, it carries on with its own fix.
- **Fix already on the base branch.** Before re-running Fix, Test or PR, the dashboard looks for a commit on `origin/<base>` that names the ticket inside the component folder. If there is one, it adopts it and goes on to the production stages.
- **PR already exists or is merged.** The PR stage looks first and syncs with GitHub instead of opening a duplicate.

### Related work

Before the triage, the dashboard looks for other open tickets of the same component and for PRs on the same folder. With `relatedAutoStart` on, it picks up to `relatedMax` (3) of those tickets and starts a pipeline on each. It skips tickets that are still new or in triage, tickets someone else is working, and tickets already on the dashboard. A ticket picked up this way never picks up others.

### Coverage document

When the profile sets `paths.coverageDocument`, every component change ships with that document (inside the component folder). Right before the branch is pushed (PR stage, and again after Codex fixes) a separate Claude session, on a lighter model, updates it and commits only that file. It reruns only when the component diff changed. A failure is logged and the PR goes ahead without it. Joint tickets skip coverage.

### Production check outcomes

Claude returns one of four verdicts when the first check fails or a blocked ticket is re-checked:

| Verdict | What happens |
|---|---|
| `resolved` | Proposes the "it works" comment. |
| `code_change` | A new branch `<branch>-r<n>` from the latest base, and back to Fix. |
| `retry_refresh` | Refreshes again. |
| `external` | The ticket becomes blocked on someone else (see below). |

After `maxProductionIterations` (2) rounds of `code_change` or `retry_refresh`, it asks you before going on.

### Blocked tickets

A ticket that cannot move until someone else acts gets a blocker and sleeps inside the Production check stage. There are three kinds:

| Kind | Waiting for | How it is checked |
|---|---|---|
| `reauth` | The end user to re-authenticate (SCA / 2FA) | Platform tasks every `reauthCheckMinutes` (30). No Claude. A task that logs in triggers the production check. |
| `monitor` | A task that logs in after the deploy (proactive login-error tickets) | Platform tasks every `reauthCheckMinutes`. No Claude. |
| external | Anyone outside the code (vendor, customer data, finance) | Claude re-investigates every `recheckHours` (12). |

All three stop after `recheckDays` (14) and ask whether to keep checking. Closing the ticket in Jira ends the wait.

### After the pipeline

**Finished is not resolved.** When every stage is done the ticket is `pending`. It becomes `done` only when Jira says done (the profile's `jira.statuses.done`) or cancelled. If Jira is closed while the pipeline is still running, the pipeline stops and the remaining stages are marked not needed.

**New Jira activity.** New comments from other people are forwarded to Claude if a session is running. If the pipeline is between Claude stages, they are handed to the next one. Otherwise Claude reads them and recommends one of: answer (with a draft), run the whole flow again, or ignore. With `autoIgnoreComments` on, an "ignore" recommendation closes without a card. Your own comments and bot comments are never treated as news.

**Reopen.** Reopening keeps what the last pass did as a "round" (triage, PR, verdict, comment posted) and runs all twelve stages again with a fresh Claude session. The previous rounds reach Claude as a short summary. If the previous PR was merged, the new pass gets a new branch `<branch>-r<n>`.

**Ship.** If you committed on the ticket's branch yourself (in chat or by hand), "Ship" starts a new pass at the PR stage with those commits. It refuses if the worktree has uncommitted changes.

**Chat.** Every ticket has a chat. A message goes to the running session, or resumes the ticket's last session in its worktree.

**Joint tickets.** Paste several Jira keys with instructions. The first key is the main ticket; all of them share one worktree, branch and PR. Your instructions are repeated to Claude at every stage. They override the dashboard's defaults but never the hard rules. Once the main ticket's comment is posted, the same comment is proposed on each other ticket, one card each.

**Learnings.** When a ticket is resolved, Claude proposes a note for the knowledge base that every future triage reads. It is written only if you approve it, and you can edit it first.

### Cards: where a human decides

Anything that needs you becomes a card. It is stored, pushed to the browser over server-sent events, and the caller waits for the answer.

| Kind | Raised when |
|---|---|
| **Permission** | Claude wants to use a tool that is not auto-allowed. Allow, allow always, or deny with a message. |
| **Question** | Claude calls `AskUserQuestion`. Shown as a form. |
| **Decision** | The pipeline needs a choice: a stage failed, no code change needed, refresh with unknown SCA, PR approved, rollout late, budget exceeded, ticket stuck, Jira comment proposal, memory note. |

Auto-allowed tools by default: `Read`, `Glob`, `Grep`, `TodoWrite`, `Skill`, `ToolSearch`, `LSP`. The "allow everything" switch on the home page sets `claude.autoAllowAll`; it also approves the tool cards already waiting. It never approves questions, decisions or Jira comments.

"Ignore" on a card deletes it for good. Nothing is answered, so whatever was waiting on it keeps waiting. The ticket log records it.

Cards live in memory as promises. After a restart every pending card is cancelled, and the ones that still matter are raised again: recovery cards for failed stages, Jira comment proposals, unread-comment cards from the last week, and joint-ticket comment cards.

### The other desks

| Page | What it does |
|---|---|
| **Tickets** / **Archive** | Every ticket in the pipeline and every card waiting for you; resolved tickets. |
| **Up next** | The top support tickets of the board's ready and backlog columns (`jira.statuses.ready`, `backlog`). Picking one claims it and starts the pipeline. |
| **Triage** | Watches NEW tickets (`newJql`). When you start one: new → triage with you as tech support, Claude's triage report appended to the description, empty fields filled, then triage → backlog. If Jira demands a field, it asks you. |
| **Follow-up** | Tickets waiting on a customer reauth (the pipeline's own plus `reauthJql`), checked against the newest platform tasks. |
| **Proactive** | Every weekday morning Claude clusters the failing tasks and proposes a ticket per component failing in mass that nobody reported. Only when the profile defines the `hunt` prompt. Nothing reaches Jira until you press "Open ticket". |
| **My comments** | Every comment posted on Jira with your account, read from Jira. |
| **Console**, **Timeline** | Live log of everything; every stage along time. |
| **Clients**, **Flow & forecast**, **Metrics**, **Pilot report**, **Team stats**, **Performance review** | Read-only reporting from Jira history and the dashboard's own tickets. |
| **Settings** | Tokens, paths, models and thresholds, with a "test" button per service. |

## Architecture

<p align="center"><img src="docs/img/architecture.svg" alt="Isometric drawing of the architecture: a Next.js server on your machine holds the pipeline, cards, timers and the comment hook; it drives Claude Code through the Agent SDK, talks REST to Jira, GitHub and Slack, HTTP to your platform, runs kubectl get against Kubernetes, stores everything in SQLite and serves the dashboard to your browser. A project profile file feeds the server." width="100%"></p>

### How Claude is run

Each Claude stage is one `query()` call of `@anthropic-ai/claude-agent-sdk`, which spawns the Claude Code binary on this machine.

- **Working directory:** the ticket's worktree. Stages with no worktree yet (Jira reading, comment review, drafts) run in the main checkout. The main checkout and the memory folder are added as extra directories.
- **Settings loaded:** user, project and local (`settingSources`). Sessions get your repository's `CLAUDE.md`, plugins, skills and your Claude Code permission rules, exactly as an interactive session would.
- **System prompt:** the Claude Code preset plus a Ticket Pilot section. It tells Claude it runs headless, that the dashboard owns branches, pushes, PRs and production refreshes, where the knowledge base is, and the Jira comment rules. The profile can replace it.
- **Model and effort:** `claude.model` and `claude.effort` from Settings. Status checks and comment drafts use `jira.claudeSyncModel`; coverage uses `pipeline.coverageModel`.
- **Authentication:** the Claude Code login on the machine, or `claude.apiKey` if set (passed as `ANTHROPIC_API_KEY`). The `CLAUDECODE*` variables of the parent process are stripped so the child does not think it is nested.
- **Sessions:** Triage, Fix, Test, Codex and the production check resume the same session, so Claude keeps what it learned. Side tasks (comment review, drafts, coverage, learning) run in their own session and the ticket's session id is restored afterwards.
- **Results:** each stage must end with a fenced ` ```json ` block. If it is missing, Claude is asked once to repeat its conclusion in that form. Triage and Test fail without it.
- **One session per ticket** at a time. Triage-desk runs use the key `triage-<KEY>`; the proactive hunt uses `proactive`.

## Project profile

<p align="center"><img src="docs/img/profile.svg" alt="Exploded isometric view of three stacked plates: the code defaults at the bottom, the project profile in the middle, your own settings on top. Each layer wins over the one below." width="100%"></p>

A profile is one JSON file with everything that ties Ticket Pilot to your team. Keep it **outside this repository** (it usually names internal hosts, people and Jira fields) and tell Ticket Pilot where it is:

```bash
export TICKET_PILOT_PROJECT=~/my-team/ticket-pilot-profile.jsonc  # read first
# or copy it to data/project.jsonc (git-ignored)                  # read otherwise
```

Without a profile Ticket Pilot runs with generic defaults: no platform (Context and Refresh are skipped), no folder scope, English comments, generic prompts. The file is re-read when it changes; a file that does not parse is reported in Settings → Platform and the last good one is kept.

Start from [`project.example.jsonc`](project.example.jsonc): every field, with made-up data and a comment on each. Comments (`//`, `/* */`) and trailing commas are allowed. Every key is optional and is merged over the defaults in [`src/lib/project.ts`](src/lib/project.ts):

| Key | What it holds |
|---|---|
| `name`, `repoLabel`, `tagline` | How the dashboard names your team and repository. |
| `settings` | Defaults for anything in Settings: paths, Jira URL and JQL, GitHub repo and reviewers, platform URL, deploy namespace and image map. What a person saves in Settings still wins, and only that difference is stored. |
| `jira` | `keyExample`, `projectKey` and `issueType` of support tickets, custom field ids (`fields.connection`, `bank`, `client`, `incidentType`, `techOwner`, `techSupport`, `bankSca`), regexes that find connection ids in ticket text, the names of your workflow's statuses, and which comments are bots or reauth requests. |
| `connections` | What a connection id looks like. |
| `platform` | The internal service that knows production: base URL, headers, the task search and refresh calls (method, path, JSON body with `{tokens}`, `{size}`, `{start}`), where each task field is in its answers, which results mean OK / running / needs re-authentication, and link templates for a connection, a task log and a trace. Leave it out if you have none. |
| `scope` | The folder a fix may change (`folderPattern`, group 1 = folder, group 2 = component name) and how to describe it. |
| `naming` | Words to ignore when reading a component name from ticket titles. |
| `deploy` | Default folder and image for the deploy check. |
| `paths` | Artefact folder per ticket, hunt folder, and the coverage document (empty = no coverage pass). |
| `comments` | The comment rules every Claude session gets, the drafting style, greeting, forbidden phrases and characters, locale and time zone, and the fixed comment texts (verified, blocked, monitoring, reauth request…). |
| `prompts` | Replacements for any prompt template, by name. The names and their variables are listed at the top of [`src/server/default-prompts.ts`](src/server/default-prompts.ts); the syntax is `{{var}}`, `{{#flag}}…{{/flag}}`, `{{^flag}}…{{/flag}}`. A template is a string or an array of lines. The daily hunt (Proactive page) runs only when the profile defines `prompts.hunt`. |
| `ui` | Page texts and placeholders, the systems listed in the footer, the owner shown there, stage hints, and the language of the client report. |

## Safeguards

<p align="center"><img src="docs/img/comment-gate.svg" alt="Isometric drawing of the comment gate: a Claude session drafts a comment, a PreToolUse hook stops it at a barrier, the comment rules check it, an approval card shows the exact text with approve, edit and deny, and only then it is posted to Jira." width="100%"></p>

### Jira comments

Nothing is posted on Jira without your approval of the exact text.

- **A hook, not a permission.** Every Claude session runs a `PreToolUse` hook that catches any tool call that would post a Jira comment: the Atlassian connector's comment tool, or a shell command that POSTs to an issue's `/comment` endpoint or runs a comment script. The hook runs whatever the permission settings say, including "allow everything" and your own Claude Code allow rules. It waits up to a day for your answer.
- **Style rules enforced in code.** `commentStyleProblems` rejects the phrases the profile forbids (`comments.forbiddenPhrases`), the characters in `comments.stripChars`, and, with `comments.singularFirstPersonEs`, Spanish first person plural. A comment that breaks a rule is sent back to Claude before you see it. The same check runs again on your own edits and at the moment of posting.
- **Edit, revise or deny.** You can edit the text on the card, ask Claude to revise it, or deny it. A denied comment tells Claude not to post it another way.
- **Mentions.** A comment always tags someone: the people on the ticket, minus you and bots, or `fallbackMention`. When the comment asks to talk to the vendor (`comments.asksVendorPattern`), `bankContact` is added and the names in `bankContactReplaces` are removed. A reauth request is never treated as a vendor question.
- **Never twice.** A comment of the same kind already posted in the current cycle is not proposed again.
- **"Not now" sticks.** The card stays away, restarts included, until the Jira status changes or a new comment arrives.
- **Attachments.** Only files inside the ticket's artefact folder (`paths.artefacts` in its worktree) can be attached, each under 20 MB. Files are uploaded first; if one fails, the comment is not posted.
- **Status moves** happen only together with an approved comment, and only to a status Jira offers from the current one. Done goes through the waiting-for-customer status first.

The one path without the hook: when there is no Jira API token, an approved dashboard comment is posted by a Claude session through the Atlassian connector. That session runs with the hook off, because you already approved that exact text.

### SCA: never ping the customer

- Local tests: with SCA and no stored session, Claude must verify offline (replays, files) and never trigger an SMS or push.
- Refresh: SCA `Always` skips the production refresh. SCA `Maybe` or `Unknown` asks you first. Only SCA `No` refreshes without asking. The level combines the triage's verdict with what each connection's last tasks show, and the strictest one wins.
- "Force refresh" on the ticket page is the only way past this, and it is your click.
- If a shipped fix's refresh ends in one of the platform's `needsAuthResults`, the ticket becomes a `reauth` blocker and a reauth request is proposed. Claude does not analyse or retry it.
- If no fix shipped and the connection needs SCA, the answer comes from the triage. A blanket "please reauth" is never proposed.

### Folder scope

With `scope.folderPattern` in the profile, a ticket changes only its component's own folder (for example `services/<name>/`). Without it, a fix may change any file.

- The Fix prompt states it as a hard rule: no shared code, other components or tests.
- After Fix, before the PR, after Codex fixes and after coverage, the dashboard diffs the branch against its merge base. Every file outside the component folder is put back to its base state (or removed if the branch added it), and that revert is committed.
- If nothing is left inside the component, the stage fails and recommends going back to the triage.
- If the component folder cannot be determined, the scope is not enforced. The log says so and asks you to check the PR files by hand.

### Git and GitHub

- All ticket work happens in worktrees. The main checkout is only ever fast-forwarded, and only when it is on the base branch with no uncommitted changes.
- No force push, no rebase. The branch is pushed with a plain `git push -u origin <branch>:<branch>`. When the base no longer merges cleanly, it is merged in (Claude resolves conflicts; if it cannot, the merge is aborted).
- Claude is told not to create branches, push, or open, merge or comment on PRs. The dashboard does those.
- Git commands that touch shared refs (`fetch`, `pull`, `push`, `worktree`, `branch`) run through one queue, since every worktree shares one `.git`. A lock error is retried once after 3 seconds.
- The merge needs a human approval on GitHub (`reviewDecision = APPROVED`). Auto-merge never merges with failing checks, waits for running checks up to 45 minutes, and after three tries on the same commit hands over to a "Merge" card.
- A Codex review is never waved through on time when Codex says it has unresolved findings. If Codex stays silent past `codexTimeoutMin` (30), it is asked once more with `@codex review`, and only then does the stage go on.
- A PR closed or merged outside the pipeline is left alone: GitHub decides, not the dashboard's copy.

### Production

- `kubectl` is used read-only (`get` on Deployments and ReplicaSets) to see what production runs. Ticket Pilot never deploys.
- If the cluster cannot be read, the Deploy stage falls back to a fixed wait of `deployWaitMin` (5) minutes after the merge and says the rollout was not verified.
- The only write to production is the platform refresh.

### Runaway work

- **Pause switch.** One switch on the home page stops every pipeline loop and Claude session and makes every background job skip its turn. It is saved to disk, so a restart stays paused. Switching back on resumes exactly the tickets it stopped.
- **Watchdog.** Once a minute it flags tickets that should be moving but are not: Claude silent for `stallMinutes` (15), a stage running `stallFactor` (3) times longer than its median, or a ticket marked running with no loop. A stopped loop is resumed automatically, at most every 30 minutes. Silent and slow only raise a card at four times the threshold.
- **Budget.** With `billing.ticketBudgetEur` set, a ticket whose estimated Claude cost passes it gets one card: keep going (doubles that ticket's budget) or stop.
- **Bounded retries.** Test iterations, production rounds, transient-error retries (3, with waits of 1, 3 and 10 minutes), auto-merge tries and Codex nudges all have a limit, after which a card asks you.
- **Never just red.** A failed stage raises a recovery card with the options that fit the stage and error, and one recommended.

### Secrets

- The four secrets (Claude API key, Jira token, GitHub token, Slack token) are kept in `data/settings.json`. The browser only ever gets a mask; a mask sent back means "unchanged".
- The Jira webhook checks a random per-install secret with a constant-time comparison.
- `data/` and common client-data file types (`*.har`, `*.csv`, `*.xlsx`, `*.pdf`, `*.zip`, `*.log`, `*.jsonl`) are in `.gitignore`.

### What it does without asking

These happen automatically. Know them before you add a ticket.

| Action | When |
|---|---|
| Jira: assign to you, set you as tech owner, move to in progress | When a ticket is added. A Done ticket is never moved. |
| Jira: the same claim on related tickets | When `relatedAutoStart` picks them up. |
| Jira: move, set tech support, append the triage to the description, fill empty fields | When you start a ticket on the Triage page. No card per step. |
| Git: create the worktree and branch, commit, push | Workspace, Fix and PR stages. |
| GitHub: open the PR, request reviewers, reply to and resolve Codex threads, comment `@codex review` | PR and Codex stages. |
| Slack: DM the PR link to the reviewer | Once per PR. |
| GitHub: merge or join the merge queue | After a human approval, with `autoMerge` on. |
| Platform: refresh the connections in production | Only when SCA is `No`. |
| Git: fast-forward the main checkout, merge the base into conflicting PR branches | Every 5 minutes and after each merge. |

Everything else that reaches other people (Jira comments, status moves, new tickets, memory notes) waits for a click.

## Reference

<details>
<summary><b>Settings</b></summary>

Defaults are in `src/server/settings.ts`; the profile's `settings` replace them; what you save in Settings replaces both and is stored in `data/settings.json` (only what differs).

| Group | Keys |
|---|---|
| Paths | `repoPath`, `worktreesDir`, `memoryDir` (`~` is your home folder) |
| `claude` | `apiKey`, `model`, `effort`, `permissionMode`, `autoAllowTools`, `autoAllowAll` |
| `jira` | `baseUrl`, `email`, `apiToken`, `syncMinutes`, `claudeSyncMinutes`, `claudeSyncModel`, `webhookSecret`, `newPollMinutes`, `newJql`, `triageConcurrency`, `bankContact`, `bankContactReplaces`, `fallbackMention` |
| `github` | `token`, `owner`, `repo`, `baseBranch`, `codexLogin`, `codexTimeoutMin`, `mergeMethod`, `reviewers`, `autoMerge` |
| `slack` | `token`, `reviewer` |
| `platform` | `baseUrl` |
| `deploy` | `kubeContext`, `namespace`, `imageMap`, `timeoutMin` |
| `pipeline` | `deployWaitMin`, `refreshYears`, `maxTestIterations`, `verifyTimeoutMin`, `pollSeconds`, `maxProductionIterations`, `recheckHours`, `recheckDays`, `reauthCheckMinutes`, `stallMinutes`, `stallFactor`, `relatedCheck`, `relatedAutoStart`, `relatedMax`, `commentReview`, `autoIgnoreComments`, `learnings`, `coverage`, `coverageModel` |
| `proactive` | `enabled`, `hour` |
| `followUp` | `reauthJql`, `checkMinutes` |
| `billing` | `seatEurPerMonth`, `weeklyUsedPct`, `weeklyUsedAt`, `resetWeekday`, `resetHour`, `ticketBudgetEur` |
| `teamStats` | `jql`, `syncMinutes`, `defaultTypes` |

Without a Jira API token the dashboard still works, in a reduced mode: Claude reads and posts through the Atlassian connector and sync runs every `claudeSyncMinutes`. Attachments, Up next, the Triage desk, Follow-up, the Proactive page and joint-ticket comments need the token.

#### Cost estimate

The cost shown per ticket is an estimate on a fixed-price seat, not a bill. Tokens are read from the Claude Code transcripts and weighted like the API price list. A ticket's cost is its share of the week's capacity, where capacity is this Mac's usage since the weekly reset divided by the "% used" figure you copy from claude.ai into Settings. Usage on other devices is not seen, so the figure runs slightly high.

</details>

<details>
<summary><b>Where data is stored</b></summary>

All of Ticket Pilot's own state lives in `data/` inside this repo's folder. It is git-ignored and never leaves the machine.

| Path | Contents |
|---|---|
| `data/ticket-pilot.db` (+ `-wal`, `-shm`) | SQLite, the main store. See the tables below. |
| `data/settings.json` | Your own settings (what differs from the defaults and the profile), **including the four secrets in plain text**. |
| `data/project.jsonc` or `data/project.json` | The project profile, if you keep it here instead of `TICKET_PILOT_PROJECT`. |
| `data/pause.json` | The pause switch and the tickets it stopped. |
| `data/triage.json` | The Triage desk's items and reports. |
| `data/proactive.json` | Proactive proposals and their state. |
| `data/follow-up.json` | The reauth follow-up list. |
| `data/my-comments.json` | Your Jira comments, as read from Jira. |
| `data/jira-stats.json` | Jira history for Team stats, Flow and Clients. |
| `data/performance-team.json` | The team picked on the Performance review page. |
| `data/tickets/<KEY>/` | Per-ticket files, e.g. `pr-body.md` written by the Fix stage. |
| `data/tickets/<KEY>/ticket.json`, `log.jsonl`, `data/interactions.json` | The pre-SQLite format. Imported once on first open and left as a backup. |
| `data/server.log` | Server output when run as a service. |

#### SQLite tables

Node's built-in `node:sqlite`, WAL mode. State is held in memory and written through on every change.

| Table | Row | Notes |
|---|---|---|
| `tickets` | One JSON document per ticket | Stages, Jira snapshot, triage, fix, test, PR, Codex, deploy, refresh, verify, blocker, rounds, drafts, usage. |
| `ticket_context` | The ticket's platform task lists | Kept apart because it is large; written only when it changes; sent to the browser on demand. |
| `interactions` | One per card | Every closed card is kept. Only pending ones and the last 500 closed are held in memory. |
| `logs` | One per log line | Claude's messages, tool calls, tool results and pipeline events. Text is capped at 6,000 characters, tool results at 2,500. |
| `meta` | Key/value | Marks the one-time JSON import. |

#### Data outside this folder

| Path | Contents |
|---|---|
| `<worktreesDir>/<KEY>/` | The ticket's git worktree of your repository. |
| `<worktree>/<paths.artefacts>` | Artefacts Claude produces: triage evidence, test output, files to attach. The only folder the dashboard serves files from. |
| `<repoPath>/<paths.hunt>` | The proactive hunt's working files. |
| `<memoryDir>/` | The knowledge base. Claude reads it; approved notes are written here and indexed in `MEMORY.md`. |
| `~/.claude/projects/` | Claude Code's own session transcripts. Ticket Pilot reads them to count tokens; it does not write them. |
| `~/Library/LaunchAgents/io.ticket-pilot.plist` | The service definition, if installed (`TICKET_PILOT_LABEL` changes the name). |

#### What the data contains

The database and the JSON files hold client data: Jira ticket text, customer names, connection ids, task errors and whatever Claude's tools printed. Treat `data/` as confidential. Back it up and delete it accordingly.

#### Deleting

Removing a ticket from the dashboard deletes its rows in the database and its `data/tickets/<KEY>/` folder. It does **not** remove the git worktree, the branch, the PR or anything in Jira.

</details>

<details>
<summary><b>What leaves the machine</b></summary>

| Service | How | What is sent |
|---|---|---|
| Anthropic | Claude Code, with its login or your API key | Prompts with Jira ticket text and platform context, plus whatever Claude reads with its tools. |
| Jira | REST, basic auth (email + API token) | Reads; claims, field updates, comments, attachments, transitions, new tickets. |
| GitHub | API, bearer token | Branch pushes over SSH; PRs, reviews, comments, merges. |
| Slack | Web API, token | One DM with the PR link per PR. |
| Your platform | HTTP, with the profile's `platform.headers` | Task searches; refresh. |
| Kubernetes | Local `kubectl`, your context | Read-only queries. |

Read calls to Jira, the platform and GitHub are retried on network errors and 429/5xx (three attempts). Writes are never retried automatically: a POST that timed out may have gone through.

</details>

<details>
<summary><b>Background jobs</b></summary>

All of them live in the server process and all of them skip their turn while paused.

| Job | Interval | What it does |
|---|---|---|
| Jira poll | 1 min tick; each ticket every `syncMinutes` (5) | Status and new comments of open tickets and of tickets resolved in the last 30 days. |
| Base sync | 5 min, and after each merge | Fetches the base, fast-forwards the main checkout, fixes PR branches that now conflict. |
| Watchdog | 1 min | Stalls, budget, and loops missing for blocked tickets. |
| Triage desk | 30 s tick; polls every `newPollMinutes` (2) | Looks for NEW tickets. |
| Follow-up | 1 min tick; checks every `checkMinutes` (15) | Reauth list against the platform. |
| Proactive | 10 min tick; runs once per weekday after `hour` (8) | The fleet hunt. |
| Stage polling | `pollSeconds` (60) | Codex, merge, deploy and refresh waits. |
| Live stream | 15 s ping | Server-sent events to every open tab, with the code version so a stale tab reloads. |

</details>

<details>
<summary><b>Failures, restarts and the pause switch</b></summary>

**A stage fails.** Transient errors (network, git lock, API 5xx, rate limit, restart) are retried three times on their own. After that, or for any other error, a recovery card offers what fits: retry in the same session, retry in a new session, back to Fix, back to Triage, skip, use the fix already on the base branch, or leave it failed. "Leave it failed" raises no new card until you act.

**GitHub, the platform or kubectl is down during a wait.** The stage shows the error and retries every `pollSeconds` until it works. A wrong GitHub token says so; fixing it in Settings wakes the stage.

**The server restarts.** No Claude session survives.

- A ticket that was in Triage, Fix or Local test is marked failed with "Interrupted by a dashboard restart" and gets a recovery card.
- A ticket in a polling stage (PR, Codex, merge, deploy) resumes and re-syncs with GitHub and production.
- A blocked ticket gets its loop back.
- Pending cards are cancelled and the relevant ones are raised again.
- A running triage-desk item is marked failed and can be retried from its page.

**Resuming a stopped ticket.** A ticket is not resumed into Fix, Test or PR when Jira says it waits on the customer or someone else (`jira.statuses.waitingOnOthers`) and nothing new arrived, unless you resume it by hand.

**Paused.** See "Runaway work" under Safeguards.

</details>

<details>
<summary><b>Run as a service, Jira webhook</b></summary>

#### Run as a service

`next dev` dies with the terminal or when the Mac sleeps, and every wait dies with it. `scripts/launchd.sh` runs the production build as a LaunchAgent under `caffeinate -i`, started at login and restarted if it crashes.

```bash
scripts/launchd.sh install     # build, install and start on localhost:3100
scripts/launchd.sh restart     # rebuild after a code change and restart
scripts/launchd.sh status
scripts/launchd.sh uninstall
```

Stop any dev server on port 3100 first. Logs go to `data/server.log`.

#### Jira webhook (optional)

Polling is enough. For instant updates, add a Jira webhook (Issue updated, Comment created/updated) pointing at `/api/jira/webhook?secret=<webhookSecret>`. The secret is generated on first run and shown in Settings. Jira Cloud needs to reach the URL over public HTTPS.

</details>

<details>
<summary><b>Code layout</b></summary>

```
src/
  app/                 Next.js pages and API routes (app router)
    api/               REST endpoints + /api/events (server-sent events)
  components/          UI (shadcn/ui, Tailwind)
  lib/                 Types and logic shared by server and browser
    types.ts           Stages, ticket shape, cards
    comment-style.ts   The Jira comment checker (rules from the profile)
    project.ts         The project profile: type and generic defaults
    template.ts        The prompt template engine
  server/
    runtime.ts         One orchestrator per process; installs the timers
    pipeline.ts        The twelve stages and everything around them
    agent.ts           Claude sessions, permissions, the Jira comment hook
    prompts.ts         Builds every prompt's variables
    default-prompts.ts The generic prompt templates
    project.ts         Loads the project profile
    interactions.ts    Cards
    store.ts, db.ts    In-memory state with write-through to SQLite
    settings.ts        Settings and secret masking
    pause.ts           The pause switch
    watchdog.ts        Stalls and budget
    git.ts             Worktrees, scope enforcement, the shared-ref queue
    attachments.ts     Artefact files a comment can carry
    triage.ts          Triage desk
    proactive.ts       Proactive hunt
    follow-up.ts       Reauth follow-up
    related.ts         Related tickets and PRs
    queue.ts           Up next, claiming a ticket
    cost.ts, usage.ts  Token usage and the cost estimate
    clients/           Jira, GitHub, Slack, platform, kubectl, retry
scripts/launchd.sh     macOS service
data/                  Runtime state (git-ignored)
```

Stack: Next.js 15 (app router), React 19, TypeScript, Tailwind 4, SWR, `@anthropic-ai/claude-agent-sdk`, Node's built-in SQLite.

</details>

## Known limits

- **No login on the web app.** Anyone who can reach the port can read everything and act as you. Next.js listens on all interfaces by default; keep it behind the firewall or start it with `-H 127.0.0.1`.
- **Secrets are in plain text** in `data/settings.json`.
- **Single user, single process.** State is in memory with one SQLite connection. Do not run two servers on the same `data/` folder.
- **Cards do not survive a restart** as such. They are rebuilt from ticket state, and a permission or question card from a Claude session is lost with the session.
- **Comment detection is pattern-based.** The hook recognises the Atlassian comment tool and the usual shell forms. An unusual way of calling the Jira API from a shell would only be stopped by the normal tool permission card, which "allow everything" turns off.
- **One platform shape.** The platform client expects JSON over HTTP: a task search and a refresh call, described in the profile. Anything else needs code.
- **Worktrees accumulate.** Nothing removes them.
