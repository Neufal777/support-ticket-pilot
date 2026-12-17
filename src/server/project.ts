import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_PROJECT, type ProjectProfile, type PublicProject } from "@/lib/project";
import { renderTemplate, type TemplateVars } from "@/lib/template";
import { DATA_DIR } from "./fsutil";
import { DEFAULT_PROMPTS } from "./default-prompts";

/**
 * Where the project profile lives: $TICKET_PILOT_PROJECT, else data/project.jsonc or data/project.json (git-ignored).
 * Each person keeps their own copy, outside the repository.
 */
export function projectFile(): string {
  const env = process.env.TICKET_PILOT_PROJECT?.trim();
  if (env) return path.resolve(env.replace(/^~(?=$|\/)/, os.homedir()));
  const jsonc = path.join(DATA_DIR, "project.jsonc");
  return fs.existsSync(jsonc) ? jsonc : path.join(DATA_DIR, "project.json");
}

/** JSON with comments: `// …` and `/* … *\/` outside strings and trailing commas are allowed. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      // Copy a whole string, escapes included, so "//" inside a URL stays.
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      // A trailing comma before } or ] (strings were copied whole, so the tail of `out` is never inside one).
      if (ch === "}" || ch === "]") out = out.replace(/,(\s*)$/, "$1");
      out += ch;
    }
  }
  return JSON.parse(out);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** Objects merge key by key; arrays and scalars replace. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObject(patch)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k];
    if (isObject(cur) && isObject(v)) out[k] = deepMerge(cur, v);
    else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

type Cache = { file: string; mtimeMs: number; checkedAt: number; profile: ProjectProfile; loaded: boolean; error?: string };
const g = globalThis as typeof globalThis & { __ticketPilotProject?: Cache };

/** The project profile (generic defaults + the profile file). Re-read when the file changes. */
export function project(): ProjectProfile {
  const file = projectFile();
  const c = g.__ticketPilotProject;
  const now = Date.now();
  if (c && c.file === file && now - c.checkedAt < 2000) return c.profile;
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    mtimeMs = -1;
  }
  if (c && c.file === file && c.mtimeMs === mtimeMs) {
    c.checkedAt = now;
    return c.profile;
  }
  let profile = DEFAULT_PROJECT;
  let loaded = false;
  let error: string | undefined;
  if (mtimeMs >= 0) {
    try {
      profile = deepMerge(DEFAULT_PROJECT, parseJsonc(fs.readFileSync(file, "utf8")));
      loaded = true;
    } catch (e) {
      // Keep the last good profile rather than silently falling back to the generic one.
      error = `Could not read the project profile ${file}: ${(e as Error).message}`;
      console.error(error);
      if (c?.loaded && c.file === file) profile = c.profile;
    }
  }
  g.__ticketPilotProject = { file, mtimeMs, checkedAt: now, profile, loaded: loaded || Boolean(c?.loaded && error), error };
  return profile;
}

export function projectStatus(): { file: string; loaded: boolean; error?: string } {
  project();
  const c = g.__ticketPilotProject!;
  return { file: c.file, loaded: c.loaded, error: c.error };
}

/** A prompt template by name: the profile's, else the generic default. */
export function prompt(name: string, vars: TemplateVars): string {
  const p = project();
  const t = p.prompts[name] ?? DEFAULT_PROMPTS[name];
  if (t === undefined) throw new Error(`No prompt template named "${name}"`);
  return renderTemplate(t, vars);
}

/** Is a prompt defined by the profile (features that only make sense with one, like the daily hunt). */
export const hasPrompt = (name: string) => project().prompts[name] !== undefined;

export function publicProject(): PublicProject {
  const p = project();
  const st = projectStatus();
  return {
    name: p.name,
    repoLabel: p.repoLabel,
    tagline: p.tagline,
    ui: p.ui,
    jira: p.jira,
    scope: p.scope,
    file: st.loaded ? st.file : undefined,
    platform: p.platform ? { label: p.platform.label, taskLogLabel: p.platform.taskLogLabel, traceLabel: p.platform.traceLabel, enabled: true } : undefined,
    hunt: hasPrompt("hunt"),
    coverage: Boolean(p.paths.coverageDocument) && hasPrompt("coverage"),
    comments: {
      stripChars: p.comments.stripChars,
      singularFirstPersonEs: p.comments.singularFirstPersonEs,
      forbiddenPhrases: p.comments.forbiddenPhrases,
      texts: { reauth: p.comments.texts.reauth, reauthShipped: p.comments.texts.reauthShipped },
    },
  };
}

/** A regex from the profile; an invalid one never matches (and is logged once). */
const regexCache = new Map<string, RegExp>();
export function profileRegex(pattern: string | undefined, flags = "i"): RegExp {
  const key = `${flags}/${pattern ?? ""}`;
  let re = regexCache.get(key);
  if (!re) {
    try {
      re = pattern ? new RegExp(pattern, flags) : /(?!)/;
    } catch (e) {
      console.error(`Invalid regex in the project profile (${pattern}): ${(e as Error).message}`);
      re = /(?!)/;
    }
    regexCache.set(key, re);
  }
  return re;
}

/** JQL that limits a search to the profile's project and support issue type ("" when neither is set). */
export function issueScopeJql(): string {
  const { projectKey, issueType } = project().jira;
  const q = (v: string) => `"${v.replace(/"/g, "")}"`;
  return [projectKey && `project = ${q(projectKey)}`, issueType && `issuetype = ${q(issueType)}`].filter(Boolean).join(" AND ");
}
