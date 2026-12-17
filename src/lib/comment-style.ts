/**
 * Checks on every Jira comment before it can be posted, driven by the project profile (`comments`): the same
 * function runs in the browser (approval cards) and on the server (drafts, the comment hook).
 */
import type { ProjectProfile } from "./project";

export type CommentChecks = Pick<ProjectProfile["comments"], "stripChars" | "singularFirstPersonEs" | "forbiddenPhrases">;

/** Words ending like a first-person-plural verb that are not one. */
const NOT_VERBS = new Set(
  [
    "últimos", "ultimos", "mínimos", "minimos", "máximos", "maximos", "próximos", "proximos", "primos", "ánimos", "animos",
    "íntimos", "intimos", "legítimos", "legitimos", "anónimos", "anonimos", "sinónimos", "sinonimos", "mimos", "timos",
    "racimos", "ramos", "gramos", "kilogramos", "tramos", "reclamos", "préstamos", "prestamos", "extremos", "supremos",
    "memos", "remos", "escamos",
  ].map((w) => w.normalize("NFC")),
);
const PLURAL_PRONOUNS = /^(nos|nosotros|nosotras|nuestro|nuestra|nuestros|nuestras)$/;

/** First-person-plural words in a comment ("hemos", "nos", "nuestro"…); empty when it reads as singular. */
export function pluralFirstPerson(text: string): string[] {
  // @mentions and the {mentions} placeholder are names, not words of the comment.
  const clean = text.replace(/\{mentions\}/g, " ").replace(/@[\p{L}.'-]+(?:\s+[\p{Lu}][\p{L}.'-]+){0,2}/gu, " ");
  const hits = new Set<string>();
  for (const raw of clean.normalize("NFC").split(/[^\p{L}]+/u)) {
    const w = raw.toLowerCase();
    if (!w) continue;
    if (PLURAL_PRONOUNS.test(w) || w === "somos" || (w.length >= 5 && /(amos|emos|imos)$/.test(w) && !NOT_VERBS.has(w))) hits.add(w);
  }
  return [...hits];
}

/** Every rule a comment breaks, as short readable reasons; empty when it can be posted. */
export function commentStyleProblems(text: string, rules: CommentChecks): string[] {
  const out: string[] = [];
  if (rules.singularFirstPersonEs) {
    const plural = pluralFirstPerson(text);
    if (plural.length) out.push(`first person plural (${plural.join(", ")}) — write it in the singular`);
  }
  const chars = [...(rules.stripChars ?? "")].filter((c) => text.includes(c));
  if (chars.length) out.push(`uses ${chars.join(" or ")}`);
  for (const r of rules.forbiddenPhrases ?? []) {
    let re: RegExp;
    try {
      re = new RegExp(r.pattern, (r.flags ?? "i").replace("g", "") + "g");
    } catch {
      continue;
    }
    const hits = [...new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase()))];
    if (hits.length) out.push(`says "${hits.join('", "')}" — ${r.message}`);
  }
  return out;
}

/** Removes the characters a comment never uses. */
export function stripForbiddenChars(text: string, rules: Pick<CommentChecks, "stripChars">): string {
  return rules.stripChars ? text.replace(new RegExp(`[${rules.stripChars.replace(/[\\\]^-]/g, "\\$&")}]`, "g"), "") : text;
}
