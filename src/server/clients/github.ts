import type { Settings } from "@/lib/types";
import { withRetry } from "./retry";

const API = "https://api.github.com";

export function githubConfigured(s: Settings) {
  return Boolean(s.github.token);
}

async function gh<T>(s: Settings, pathname: string, init?: RequestInit, opts: { read?: boolean } = {}): Promise<T> {
  // Reads ride out network blips and 429/5xx; writes (merge, comments, PR creation) are sent once.
  const read = opts.read ?? (!init?.method || init.method.toUpperCase() === "GET");
  return read ? withRetry(() => ghOnce<T>(s, pathname, init)) : ghOnce<T>(s, pathname, init);
}

async function ghOnce<T>(s: Settings, pathname: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${pathname}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${s.github.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...init?.headers,
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${pathname}: ${(await res.text()).slice(0, 400)}`);
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

async function graphql<T>(s: Settings, query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await gh<{ data: T; errors?: { message: string }[] }>(
    s,
    "/graphql",
    { method: "POST", body: JSON.stringify({ query, variables }) },
    // Queries are reads; mutations (enqueue, reply, resolve) are sent once.
    { read: !/^\s*mutation\b/.test(query) },
  );
  if (res.errors?.length) throw new Error(`GitHub GraphQL: ${res.errors.map((e) => e.message).join("; ")}`);
  return res.data;
}

const repoPath = (s: Settings) => `/repos/${s.github.owner}/${s.github.repo}`;

export type GhPull = {
  number: number;
  html_url: string;
  title: string;
  state: string;
  merged: boolean;
  merged_at: string | null;
  created_at?: string;
  merge_commit_sha?: string | null;
  mergeable_state?: string;
  head: { sha: string; ref: string };
};

export async function testGithub(s: Settings) {
  const me = await gh<{ login: string }>(s, "/user");
  const repo = await gh<{ full_name: string; permissions?: { push?: boolean } }>(s, repoPath(s));
  return `Authenticated as ${me.login}; ${repo.full_name} push=${repo.permissions?.push ?? "?"}`;
}

/** The PR for a branch: the open one if any, else the merged one, else the latest closed. */
export async function findPull(s: Settings, branch: string): Promise<GhPull | undefined> {
  const pulls = await gh<GhPull[]>(s, `${repoPath(s)}/pulls?state=all&head=${s.github.owner}:${encodeURIComponent(branch)}`);
  if (!pulls.length) return undefined;
  // The list endpoint does not carry `merged`; read the candidate in full.
  const pick = pulls.find((p) => p.state === "open") ?? pulls.find((p) => p.merged_at) ?? pulls[0];
  return getPull(s, pick.number);
}

/** Auth / permission failures that only a token change in Settings can fix. */
export function isAuthError(e: unknown) {
  return /GitHub (401|403)\b/.test((e as Error)?.message ?? "");
}

export type CiStatus = {
  /** statusCheckRollup state of the head commit: SUCCESS | PENDING | FAILURE | ERROR | EXPECTED, or NONE without checks. */
  state: string;
  failing: string[];
  pending: string[];
};

export type PrStatus = {
  id: string;
  reviewDecision?: string;
  approvedBy: string[];
  inQueue: boolean;
  queue?: { state: string; position?: number };
  repoHasMergeQueue: boolean;
  ci: CiStatus;
};

type RollupContext =
  | { __typename: "CheckRun"; name: string; status: string; conclusion: string | null }
  | { __typename: "StatusContext"; context: string; state: string };

const FAILED_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"]);

function ciFromRollup(rollup: { state: string; contexts: { nodes: RollupContext[] } } | null | undefined): CiStatus {
  if (!rollup) return { state: "NONE", failing: [], pending: [] };
  const failing: string[] = [];
  const pending: string[] = [];
  for (const c of rollup.contexts.nodes) {
    if (c.__typename === "CheckRun") {
      if (c.status !== "COMPLETED") pending.push(c.name);
      else if (c.conclusion && FAILED_CONCLUSIONS.has(c.conclusion)) failing.push(c.name);
    } else if (c.__typename === "StatusContext") {
      if (c.state === "PENDING" || c.state === "EXPECTED") pending.push(c.context);
      else if (c.state === "FAILURE" || c.state === "ERROR") failing.push(c.context);
    }
  }
  return { state: rollup.state, failing: [...new Set(failing)], pending: [...new Set(pending)] };
}

/** Review decision, approvals, merge-queue position and the head commit's checks — none of which REST exposes in one call. */
export async function prStatus(s: Settings, n: number): Promise<PrStatus> {
  const data = await graphql<{
    repository: {
      mergeQueue: { id: string } | null;
      pullRequest: {
        id: string;
        reviewDecision: string | null;
        isInMergeQueue: boolean;
        mergeQueueEntry: { state: string; position: number } | null;
        latestReviews: { nodes: { state: string; author: { login: string } | null }[] };
        commits: { nodes: { commit: { statusCheckRollup: { state: string; contexts: { nodes: RollupContext[] } } | null } }[] };
      };
    };
  }>(
    s,
    `query($owner:String!,$repo:String!,$n:Int!,$base:String!){
      repository(owner:$owner,name:$repo){
        mergeQueue(branch:$base){id}
        pullRequest(number:$n){
          id reviewDecision isInMergeQueue
          mergeQueueEntry{state position}
          latestReviews(first:20){nodes{state author{login}}}
          commits(last:1){nodes{commit{statusCheckRollup{
            state
            contexts(first:100){nodes{
              __typename
              ... on CheckRun{name status conclusion}
              ... on StatusContext{context state}
            }}
          }}}}
        }
      }
    }`,
    { owner: s.github.owner, repo: s.github.repo, n, base: s.github.baseBranch },
  );
  const pr = data.repository.pullRequest;
  return {
    id: pr.id,
    reviewDecision: pr.reviewDecision ?? undefined,
    approvedBy: pr.latestReviews.nodes.filter((r) => r.state === "APPROVED").map((r) => r.author?.login ?? "?"),
    inQueue: pr.isInMergeQueue,
    queue: pr.mergeQueueEntry ? { state: pr.mergeQueueEntry.state, position: pr.mergeQueueEntry.position } : undefined,
    repoHasMergeQueue: Boolean(data.repository.mergeQueue),
    ci: ciFromRollup(pr.commits.nodes[0]?.commit.statusCheckRollup),
  };
}

/** GitHub refused the merge only because required checks have not finished (or not started) yet: try again later. */
export const isChecksPendingError = (e: unknown) => /Required status checks? "[^"]+" (is|are) (in progress|expected|pending)|status checks? (are|is) expected/i.test((e as Error)?.message ?? "");

export async function enqueuePull(s: Settings, pullRequestId: string) {
  const data = await graphql<{ enqueuePullRequest: { mergeQueueEntry: { position: number; state: string } | null } }>(
    s,
    `mutation($id:ID!){enqueuePullRequest(input:{pullRequestId:$id}){mergeQueueEntry{position state}}}`,
    { id: pullRequestId },
  );
  return data.enqueuePullRequest.mergeQueueEntry;
}

/** True when `head` contains `base` (same commit or a descendant of it). */
export async function commitContains(s: Settings, head: string, base: string): Promise<boolean> {
  if (head === base || head.startsWith(base) || base.startsWith(head)) return true;
  const cmp = await gh<{ status: string }>(s, `${repoPath(s)}/compare/${base}...${head}`);
  return cmp.status === "ahead" || cmp.status === "identical";
}

export async function createPull(s: Settings, branch: string, title: string, body: string): Promise<GhPull> {
  return gh<GhPull>(s, `${repoPath(s)}/pulls`, {
    method: "POST",
    body: JSON.stringify({ title, body, head: branch, base: s.github.baseBranch }),
  });
}

export async function getPull(s: Settings, n: number): Promise<GhPull> {
  return gh<GhPull>(s, `${repoPath(s)}/pulls/${n}`);
}

export async function mergePull(s: Settings, n: number, sha?: string) {
  return gh<{ merged: boolean; message: string }>(s, `${repoPath(s)}/pulls/${n}/merge`, {
    method: "PUT",
    body: JSON.stringify({ merge_method: s.github.mergeMethod, sha }),
  });
}

const sameLogin = (a: string | undefined, b: string) =>
  (a ?? "").toLowerCase().replace(/\[bot\]$/, "") === b.toLowerCase().replace(/\[bot\]$/, "");

export type CodexReviewState = {
  status?: string; // "completed" | "in_progress" | "queued" | …
  commitSha?: string;
  hasAnyFindings?: boolean;
  hasUnresolvedFindings?: boolean;
};

export type CodexSnapshot = {
  threads: { id: string; resolved: boolean; path?: string; line?: number | null; body: string; url?: string }[];
  reviewBodies: string[];
  commentBodies: string[];
  /** Codex's reviews and comments with their dates, newest last (to tell a fresh verdict from one on an older push). */
  texts: { body: string; at: string }[];
  reactions: string[];
  /** Machine-readable state Codex keeps in its "Codex Review Summary" comment. */
  state?: CodexReviewState;
  /** Findings Codex posts as plain PR comments ("codex-code-review-finding"), not as review threads. */
  findings: { id: string; body: string; url?: string; path?: string }[];
};

const STATE_RE = /<!--\s*codex-review-state:v1\s*(\{[\s\S]*?\})\s*-->/;

function parseCodexState(bodies: string[]): CodexReviewState | undefined {
  for (const b of [...bodies].reverse()) {
    const m = STATE_RE.exec(b);
    if (!m) continue;
    try {
      const cr = (JSON.parse(m[1]) as { code_review?: Record<string, unknown> }).code_review ?? {};
      return {
        status: typeof cr.status === "string" ? cr.status : undefined,
        commitSha: typeof cr.commit_sha === "string" ? cr.commit_sha : undefined,
        hasAnyFindings: typeof cr.has_any_findings === "boolean" ? cr.has_any_findings : undefined,
        hasUnresolvedFindings: typeof cr.has_unresolved_findings === "boolean" ? cr.has_unresolved_findings : undefined,
      };
    } catch {
      // Fall back to the table: "✅ **Completed**" in the Code Review row.
      return /Code Review[^\n]*Completed/i.test(b) ? { status: "completed" } : undefined;
    }
  }
  const table = bodies.find((b) => /Codex Review Summary/i.test(b));
  if (table) return /Code Review[^\n]*Completed/i.test(table) ? { status: "completed" } : { status: "in_progress" };
  return undefined;
}

/** Everything the Codex bot has said on the PR: review threads, reviews, comments, reactions. */
export async function codexSnapshot(s: Settings, n: number): Promise<CodexSnapshot> {
  const login = s.github.codexLogin;
  const data = await graphql<{
    repository: {
      pullRequest: {
        reviewThreads: {
          nodes: {
            id: string;
            isResolved: boolean;
            path: string;
            line: number | null;
            comments: { nodes: { author: { login: string } | null; body: string; url: string }[] };
          }[];
        };
        reviews: { nodes: { author: { login: string } | null; body: string; submittedAt: string | null; createdAt: string }[] };
        comments: { nodes: { author: { login: string } | null; body: string; databaseId: number; url: string; createdAt: string }[] };
        reactions: { nodes: { content: string; user: { login: string } | null }[] };
      };
    };
  }>(
    s,
    `query($owner:String!,$repo:String!,$n:Int!){
      repository(owner:$owner,name:$repo){
        pullRequest(number:$n){
          reviewThreads(first:100){nodes{id isResolved path line comments(first:20){nodes{author{login} body url}}}}
          reviews(first:50){nodes{author{login} body submittedAt createdAt}}
          comments(first:100){nodes{author{login} body databaseId url createdAt}}
          reactions(first:50){nodes{content user{login}}}
        }
      }
    }`,
    { owner: s.github.owner, repo: s.github.repo, n },
  );
  const pr = data.repository.pullRequest;
  const codexComments = pr.comments.nodes.filter((c) => sameLogin(c.author?.login, login));
  const commentBodies = codexComments.map((c) => c.body);
  return {
    state: parseCodexState(commentBodies),
    findings: codexComments
      .filter((c) => /codex-code-review-finding/.test(c.body))
      .map((c) => ({
        id: `issuecomment-${c.databaseId}`,
        body: c.body.replace(/<!--[\s\S]*?-->/g, "").replace(/<details>[\s\S]*?<\/details>/g, "").trim(),
        url: c.url,
        path: /\/blob\/[0-9a-f]+\/([^#\s)]+)/.exec(c.body)?.[1],
      })),
    threads: pr.reviewThreads.nodes
      .filter((t) => sameLogin(t.comments.nodes[0]?.author?.login, login))
      .map((t) => ({
        id: t.id,
        resolved: t.isResolved,
        path: t.path,
        line: t.line,
        body: t.comments.nodes.map((c) => c.body).join("\n\n---\n\n"),
        url: t.comments.nodes[0]?.url,
      })),
    reviewBodies: pr.reviews.nodes.filter((r) => sameLogin(r.author?.login, login)).map((r) => r.body),
    commentBodies,
    texts: [
      ...pr.reviews.nodes.filter((r) => sameLogin(r.author?.login, login)).map((r) => ({ body: r.body, at: r.submittedAt ?? r.createdAt })),
      ...codexComments.map((c) => ({ body: c.body, at: c.createdAt })),
    ].sort((a, b) => a.at.localeCompare(b.at)),
    reactions: pr.reactions.nodes.filter((r) => sameLogin(r.user?.login, login)).map((r) => r.content),
  };
}

export async function replyToThread(s: Settings, threadId: string, body: string) {
  await graphql(s, `mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{id}}}`, {
    id: threadId,
    body,
  });
}

export async function resolveThread(s: Settings, threadId: string) {
  await graphql(s, `mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}}`, { id: threadId });
}

/** Plain PR comment (answering a Codex finding that was posted as a comment, not a thread). */
export async function commentOnPr(s: Settings, n: number, body: string) {
  return gh<{ html_url: string }>(s, `${repoPath(s)}/issues/${n}/comments`, { method: "POST", body: JSON.stringify({ body }) });
}

/** Ask for reviews; a login that cannot review (author, not a collaborator) makes GitHub reject the whole call. */
export async function requestReviewers(s: Settings, n: number, reviewers: string[]) {
  return gh<{ requested_reviewers?: { login: string }[] }>(s, `${repoPath(s)}/pulls/${n}/requested_reviewers`, {
    method: "POST",
    body: JSON.stringify({ reviewers }),
  });
}

export type GhSearchPull = { number: number; title: string; html_url: string; state: string; pull_request?: { merged_at: string | null } };

/** PRs whose title mentions `term` (the repo titles them "[country-bank] …"), open and recently merged. */
export async function searchPulls(s: Settings, term: string, opts: { mergedSince?: string } = {}): Promise<GhSearchPull[]> {
  const q = (extra: string) => encodeURIComponent(`repo:${s.github.owner}/${s.github.repo} is:pr ${term} in:title ${extra}`);
  const [open, merged] = await Promise.all([
    gh<{ items: GhSearchPull[] }>(s, `/search/issues?per_page=20&q=${q("is:open")}`),
    opts.mergedSince ? gh<{ items: GhSearchPull[] }>(s, `/search/issues?per_page=20&q=${q(`is:merged merged:>=${opts.mergedSince}`)}`) : Promise.resolve({ items: [] }),
  ]);
  return [...open.items, ...merged.items];
}

export async function pullFiles(s: Settings, n: number): Promise<string[]> {
  const files = await gh<{ filename: string }[]>(s, `${repoPath(s)}/pulls/${n}/files?per_page=100`);
  return files.map((f) => f.filename);
}
