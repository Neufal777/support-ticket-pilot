import fs from "node:fs";
import path from "node:path";
import type { Ticket } from "@/lib/types";
import { artefactsRoot } from "./prompts";

/**
 * Files a Jira comment can carry: whatever Claude left under the ticket's artefact folder in its worktree
 * (the profile's `paths.artefacts`). Paths are kept relative to that folder; nothing outside it is ever read.
 */

const MAX_BYTES = 20 * 1024 * 1024;
const DELIVERABLE = /\.(zip|csv|xlsx?|pdf|json|txt|tsv|xml|png|jpe?g)$/i;

export type ArtefactFile = { path: string; name: string; size: number; modified: string };

export function artefactRoot(t: Ticket): string | undefined {
  return t.workspace?.path ? path.join(t.workspace.path, artefactsRoot(t.key)) : undefined;
}

/** The comment says it attaches something. */
export const mentionsAttachments = (text: string) => /\badjunt|\battach|\bte paso el fichero|\bos paso (el|los) fichero/i.test(text);

/** Resolve a path (relative to the artefact folder, to the worktree, or absolute) to a file inside the artefact folder. */
export function resolveArtefact(t: Ticket, p: string): string | undefined {
  const root = artefactRoot(t);
  if (!root || !p) return undefined;
  const candidates = path.isAbsolute(p) ? [p] : [path.join(root, p), path.join(t.workspace!.path, p)];
  for (const c of candidates) {
    const abs = path.resolve(c);
    if (!abs.startsWith(root + path.sep)) continue;
    try {
      if (fs.statSync(abs).isFile()) return abs;
    } catch {
      /* missing */
    }
  }
  return undefined;
}

/** Every file under the artefact folder (newest first, deliverables from triage/claude first), capped. */
export function listArtefacts(t: Ticket, limit = 60): ArtefactFile[] {
  const root = artefactRoot(t);
  if (!root || !fs.existsSync(root)) return [];
  const out: ArtefactFile[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || out.length > 400) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (e.isFile()) {
        const st = fs.statSync(abs);
        if (st.size > MAX_BYTES) continue;
        out.push({ path: path.relative(root, abs), name: e.name, size: st.size, modified: st.mtime.toISOString() });
      }
    }
  };
  walk(root, 0);
  const rank = (f: ArtefactFile) => (f.path.startsWith("triage/claude/") ? 0 : DELIVERABLE.test(f.name) ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || b.modified.localeCompare(a.modified)).slice(0, limit);
}

/**
 * What a comment attaches by default: the files Claude listed; or, when the text says it attaches something and
 * Claude listed nothing, the deliverables it packed in triage/claude/ (not the evidence bundle or the report).
 */
export function defaultAttachments(t: Ticket, text: string, listed: string[] = []): string[] {
  const root = artefactRoot(t);
  const fromList = listed.map((p) => resolveArtefact(t, p)).filter((x): x is string => Boolean(x)).map((abs) => path.relative(root!, abs));
  if (fromList.length || !mentionsAttachments(text)) return [...new Set(fromList)];
  return listArtefacts(t)
    .filter((f) => f.path.startsWith("triage/claude/") && DELIVERABLE.test(f.name) && !/evidence|triage\.md$/i.test(f.name))
    .map((f) => f.path);
}

/** Paths Claude returned in a JSON result ("attachments": [...]). */
export const listedAttachments = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : []);
