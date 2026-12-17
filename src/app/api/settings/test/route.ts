import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { testGithub } from "@/server/clients/github";
import { testJira } from "@/server/clients/jira";
import { testKube } from "@/server/clients/k8s";
import { testSlack } from "@/server/clients/slack";
import { testPlatform } from "@/server/clients/platform";
import { git } from "@/server/git";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

async function testClaude() {
  const s = getSettings();
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_SSE_PORT"]) delete env[k];
  if (s.claude.apiKey) env.ANTHROPIC_API_KEY = s.claude.apiKey;
  const q = query({
    prompt: "Reply with the single word: ready",
    options: { model: s.claude.model, env, settingSources: [], maxTurns: 1, permissionMode: "dontAsk", cwd: s.repoPath },
  });
  let out = "";
  let source = "";
  for await (const m of q) {
    if (m.type === "system" && m.subtype === "init") source = String(m.apiKeySource);
    if (m.type === "result") out = m.subtype === "success" ? m.result : m.subtype;
  }
  return `${s.claude.model} answered "${out.trim().slice(0, 40)}" (auth: ${source})`;
}

async function testRepo() {
  const s = getSettings();
  if (!fs.existsSync(path.join(s.repoPath, ".git"))) throw new Error(`${s.repoPath} is not a git checkout`);
  const remote = await git(s.repoPath, ["remote", "get-url", "origin"]);
  await git(s.repoPath, ["ls-remote", "--heads", "origin", s.github.baseBranch], 60_000);
  fs.mkdirSync(s.worktreesDir, { recursive: true });
  const dir = path.join(s.repoPath, "plugins");
  const plugins = fs.existsSync(dir) ? fs.readdirSync(dir).filter((p) => fs.statSync(path.join(dir, p)).isDirectory()) : [];
  const memory = !s.memoryDir ? "not set" : fs.existsSync(s.memoryDir) ? "found" : "missing";
  return `${remote} reachable over SSH${plugins.length ? ` · plugins: ${plugins.join(", ")}` : ""} · memory: ${memory}`;
}

export async function POST(req: Request) {
  const { service } = (await req.json()) as { service: string };
  const s = getSettings();
  try {
    const message =
      service === "jira" ? await testJira(s)
      : service === "github" ? await testGithub(s)
      : service === "platform" ? await testPlatform(s)
      : service === "claude" ? await testClaude()
      : service === "repo" ? await testRepo()
      : service === "kube" ? await testKube(s)
      : service === "slack" ? await testSlack(s)
      : (() => { throw new Error("Unknown service"); })();
    return NextResponse.json({ ok: true, message });
  } catch (e) {
    return NextResponse.json({ ok: false, message: (e as Error).message });
  }
}
