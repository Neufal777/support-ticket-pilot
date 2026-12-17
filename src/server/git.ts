import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** FIFO lock: callers run one at a time, in the order they asked. */
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => undefined);
    return run;
  };
}

/**
 * Every worktree shares the main checkout's .git: two fetches / worktree adds / pushes at once fight over
 * refs/remotes/* and packed-refs ("cannot lock ref"). Those commands go through one queue.
 */
const SHARED_REF_COMMANDS = new Set(["fetch", "pull", "push", "worktree", "branch", "gc", "prune", "remote"]);
const refQueue = serialQueue();
const LOCK_ERROR = /cannot lock ref|index\.lock|packed-refs\.lock|Unable to create .*\.lock/i;

async function runGit(cwd: string, args: string[], timeoutMs: number): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 });
  return stdout.trim();
}

export async function git(cwd: string, args: string[], timeoutMs = 120_000): Promise<string> {
  const sub = args.find((a) => !a.startsWith("-"));
  const shared = sub !== undefined && SHARED_REF_COMMANDS.has(sub);
  const once = () => (shared ? refQueue(() => runGit(cwd, args, timeoutMs)) : runGit(cwd, args, timeoutMs));
  try {
    try {
      return await once();
    } catch (e) {
      // A lock left by another process (VS Code's git watcher, a manual command): wait and try once more.
      if (!LOCK_ERROR.test((e as { stderr?: string }).stderr ?? "")) throw e;
      await new Promise((r) => setTimeout(r, 3_000));
      return await once();
    }
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`git ${args.join(" ")} failed: ${(err.stderr || err.message).trim().slice(0, 600)}`);
  }
}

export function branchName(key: string, summary: string) {
  const slug = summary
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 6)
    .join("-")
    .slice(0, 45)
    .replace(/-+$/, "");
  return slug ? `${key}-${slug}` : key;
}

async function branchExists(repo: string, ref: string) {
  try {
    await git(repo, ["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

/** Create (or reuse) an isolated worktree for the ticket, branched off the up-to-date base branch. */
export async function ensureWorktree(opts: {
  repo: string;
  worktreesDir: string;
  key: string;
  branch: string;
  baseBranch: string;
}): Promise<{ path: string; branch: string; baseSha: string }> {
  const { repo, worktreesDir, key, baseBranch } = opts;
  let { branch } = opts;
  const wtPath = path.join(worktreesDir, key);
  fs.mkdirSync(worktreesDir, { recursive: true });

  await git(repo, ["fetch", "origin", baseBranch], 300_000);
  const baseSha = await git(repo, ["rev-parse", `origin/${baseBranch}`]);

  if (fs.existsSync(path.join(wtPath, ".git"))) {
    branch = await git(wtPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    return { path: wtPath, branch, baseSha };
  }

  // Reuse an existing local or remote branch for the same ticket if there is one.
  const existing = (await git(repo, ["branch", "--list", "--format=%(refname:short)", `${key}-*`, key]))
    .split("\n")
    .filter(Boolean);
  if (existing.length) {
    branch = existing[0];
    await git(repo, ["worktree", "add", wtPath, branch]);
  } else if (await branchExists(repo, `refs/remotes/origin/${branch}`)) {
    await git(repo, ["worktree", "add", "-b", branch, wtPath, `origin/${branch}`]);
  } else {
    await git(repo, ["worktree", "add", "--no-track", "-b", branch, wtPath, `origin/${baseBranch}`]);
  }
  return { path: wtPath, branch, baseSha };
}

export async function commitsAhead(wt: string, baseBranch: string): Promise<string[]> {
  const out = await git(wt, ["log", "--format=%h %s", `origin/${baseBranch}..HEAD`]);
  return out.split("\n").filter(Boolean);
}

export async function changedFiles(wt: string, baseBranch: string): Promise<string[]> {
  const out = await git(wt, ["diff", "--name-only", `origin/${baseBranch}...HEAD`]);
  return out.split("\n").filter(Boolean);
}

export async function isDirty(wt: string): Promise<boolean> {
  return (await git(wt, ["status", "--porcelain", "--untracked-files=no"])).length > 0;
}

export async function headSha(wt: string) {
  return git(wt, ["rev-parse", "HEAD"]);
}

/**
 * HARD RULE for driver tickets: put every file changed outside `allowedDir` back to its state at the
 * branch's merge base (deleting files the branch added), and commit that. Returns the files reverted.
 */
export async function keepInsideDir(wt: string, baseBranch: string, allowed: string | string[], key: string): Promise<string[]> {
  const dirs = Array.isArray(allowed) ? allowed : [allowed];
  const base = await git(wt, ["merge-base", `origin/${baseBranch}`, "HEAD"]);
  const changed = (await git(wt, ["diff", "--name-only", `${base}...HEAD`])).split("\n").filter(Boolean);
  const outside = changed.filter((f) => !dirs.some((d) => f.startsWith(d)));
  if (!outside.length) return [];
  for (const f of outside) {
    const existed = await git(wt, ["cat-file", "-e", `${base}:${f}`]).then(() => true, () => false);
    if (existed) await git(wt, ["checkout", base, "--", f]);
    else await git(wt, ["rm", "-q", "-f", "--", f]);
  }
  await git(wt, ["commit", "-q", "-m", `Keep ${key} inside the driver\n\nRevert changes outside ${dirs.join(", ")}: ${outside.join(", ")}\n\nCo-Authored-By: Claude <noreply@anthropic.com>`]);
  return outside;
}

export async function pushBranch(wt: string, branch: string) {
  return git(wt, ["push", "-u", "origin", `${branch}:${branch}`], 300_000);
}
