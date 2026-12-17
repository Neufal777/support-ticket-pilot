import { NextResponse } from "next/server";
import { commitsAhead, git, headSha, isDirty } from "@/server/git";
import { runtime } from "@/server/runtime";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

/**
 * The worktree's branch as git sees it: commits ahead of the base, uncommitted changes, and whether those commits
 * still need a PR (made in chat or by hand, outside the pipeline) — what the "Ship" button offers.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const t = runtime().store.getTicket(key);
  if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!t.workspace) return NextResponse.json({ branch: null, ahead: [], dirty: false, shippable: false });
  try {
    const wt = t.workspace.path;
    const [branch, ahead, dirty, head] = await Promise.all([
      git(wt, ["rev-parse", "--abbrev-ref", "HEAD"]),
      commitsAhead(wt, getSettings().github.baseBranch),
      isDirty(wt),
      headSha(wt),
    ]);
    const pr = t.pr?.number && t.pr.branch === branch ? t.pr : undefined;
    // Already covered: an open PR for this branch, or the merged PR of exactly this head.
    const covered = Boolean(pr && (pr.state === "open" || (!pr.merged && !/closed/i.test(pr.state ?? "")) || pr.headSha === head));
    return NextResponse.json({ branch, ahead, dirty, head, shippable: ahead.length > 0 && !covered });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
