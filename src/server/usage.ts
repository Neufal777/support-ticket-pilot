import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentUsage } from "@/lib/types";

const projectsDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");


/**
 * Token usage of a set of Claude sessions, read from the Claude Code transcripts
 * (main thread + subagents). Each API response is counted once, even when a session
 * was resumed and the same message appears in several files.
 */
export function transcriptUsage(sessionIds: string[]): Omit<AgentUsage, "activeMs"> {
  const out = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
  if (!sessionIds.length) return out;
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(projectsDir()).map((d) => path.join(projectsDir(), d));
  } catch {
    return out;
  }
  const seen = new Set<string>();
  for (const sid of new Set(sessionIds)) {
    const files: string[] = [];
    for (const d of dirs) {
      const main = path.join(d, `${sid}.jsonl`);
      if (fs.existsSync(main)) files.push(main);
      const subs = path.join(d, sid, "subagents");
      if (fs.existsSync(subs)) for (const f of fs.readdirSync(subs)) if (f.endsWith(".jsonl")) files.push(path.join(subs, f));
    }
    for (const f of files) {
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        if (!line.includes('"usage"')) continue;
        let r: { type?: string; uuid?: string; message?: { id?: string; usage?: Record<string, number> } };
        try {
          r = JSON.parse(line);
        } catch {
          continue;
        }
        const u = r.type === "assistant" ? r.message?.usage : undefined;
        const id = r.message?.id ?? r.uuid;
        if (!u || !id || seen.has(id)) continue;
        seen.add(id);
        out.input += u.input_tokens ?? 0;
        out.output += u.output_tokens ?? 0;
        out.cacheRead += u.cache_read_input_tokens ?? 0;
        out.cacheWrite += u.cache_creation_input_tokens ?? 0;
        out.calls += 1;
      }
    }
  }
  return out;
}
