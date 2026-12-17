"use client";

import { useEffect, useState } from "react";
import { DEFAULT_PROJECT, type PublicProject } from "./project";
import { STAGE_LABELS, type StageId } from "./types";

const FALLBACK: PublicProject = {
  name: DEFAULT_PROJECT.name,
  repoLabel: DEFAULT_PROJECT.repoLabel,
  tagline: DEFAULT_PROJECT.tagline,
  ui: DEFAULT_PROJECT.ui,
  jira: DEFAULT_PROJECT.jira,
  scope: DEFAULT_PROJECT.scope,
  hunt: false,
  coverage: false,
  comments: {
    stripChars: DEFAULT_PROJECT.comments.stripChars,
    singularFirstPersonEs: DEFAULT_PROJECT.comments.singularFirstPersonEs,
    forbiddenPhrases: DEFAULT_PROJECT.comments.forbiddenPhrases,
    texts: { reauth: DEFAULT_PROJECT.comments.texts.reauth, reauthShipped: DEFAULT_PROJECT.comments.texts.reauthShipped },
  },
};

let cached: PublicProject | undefined;
let pending: Promise<PublicProject> | undefined;
const listeners = new Set<(p: PublicProject) => void>();

function load(): Promise<PublicProject> {
  pending ??= fetch("/api/project", { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<PublicProject>) : FALLBACK))
    .catch(() => FALLBACK)
    .then((p) => {
      cached = p;
      // The profile's stage hints replace the generic ones everywhere a stage is described.
      for (const [id, hint] of Object.entries(p.ui?.stageHints ?? {})) if (hint && STAGE_LABELS[id as StageId]) STAGE_LABELS[id as StageId].hint = hint;
      for (const l of listeners) l(p);
      return p;
    })
    .finally(() => (pending = undefined));
  return pending;
}

/** The project profile as the browser sees it (generic defaults until it loads). */
export function useProject(): PublicProject {
  const [p, setP] = useState<PublicProject>(cached ?? FALLBACK);
  useEffect(() => {
    listeners.add(setP);
    if (cached) setP(cached);
    else void load();
    return () => void listeners.delete(setP);
  }, []);
  return p;
}

/** Jira link of an issue key. */
export const jiraBrowseUrl = (baseUrl: string | undefined, key: string) => `${(baseUrl ?? "").replace(/\/$/, "")}/browse/${key}`;
