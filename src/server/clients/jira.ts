import type { JiraInfo, JiraPerson, JiraUpdate, Settings } from "@/lib/types";
import { withRetry } from "./retry";
import { profileRegex, project } from "../project";
import { F_BANK, F_CLIENT, F_CONNECTION, F_INCIDENT } from "../jira-fields";


type Adf = { type?: string; text?: string; content?: Adf[]; attrs?: Record<string, unknown> };

/** Flatten Atlassian Document Format into readable plain text / light markdown. */
export function adfToText(node: Adf | null | undefined): string {
  if (!node) return "";
  const kids = (node.content ?? []).map(adfToText);
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "paragraph":
      return `${kids.join("")}\n\n`;
    case "heading":
      return `${"#".repeat(Number(node.attrs?.level ?? 2))} ${kids.join("")}\n\n`;
    case "bulletList":
      return `${kids.map((k) => `- ${k.trim()}`).join("\n")}\n\n`;
    case "orderedList":
      return `${kids.map((k, i) => `${i + 1}. ${k.trim()}`).join("\n")}\n\n`;
    case "listItem":
      return kids.join("").trim();
    case "codeBlock":
      return `\`\`\`\n${kids.join("")}\n\`\`\`\n\n`;
    case "inlineCard":
    case "blockCard":
      return String(node.attrs?.url ?? "");
    case "mention":
      return String(node.attrs?.text ?? "@user");
    case "table":
      return `${kids.join("\n")}\n\n`;
    case "tableRow":
      return `| ${kids.map((k) => k.trim()).join(" | ")} |`;
    default:
      return kids.join("");
  }
}

/** Connection ids mentioned in ticket text: the profile's patterns (group 1 = the id), each id also matching `connections.idPattern`. */
export function extractConnectionIds(...texts: string[]): string[] {
  const p = project();
  const valid = profileRegex(p.connections.idPattern, "");
  const mention = p.connections.mentionPattern ? profileRegex(p.connections.mentionPattern, "") : undefined;
  const patterns = p.jira.connectionPatterns.flatMap((src) => {
    try {
      return [new RegExp(src, "gi")];
    } catch {
      return [];
    }
  });
  const found = new Set<string>();
  for (const text of texts) {
    for (const re of patterns) {
      for (const m of text.matchAll(re)) {
        const tok = m[1];
        if (tok && valid.test(tok) && (!mention || mention.test(tok))) found.add(tok);
      }
    }
  }
  return [...found];
}

function optionValue(v: unknown): string | undefined {
  if (!v) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "object" && v && "value" in v) return String((v as { value: unknown }).value);
  return undefined;
}

export function jiraConfigured(s: Settings) {
  return Boolean(s.jira.baseUrl && s.jira.email && s.jira.apiToken);
}

export async function jiraFetch(s: Settings, pathname: string, init?: RequestInit) {
  const auth = Buffer.from(`${s.jira.email}:${s.jira.apiToken}`).toString("base64");
  const once = async () => {
    const res = await fetch(`${s.jira.baseUrl.replace(/\/$/, "")}${pathname}`, {
      ...init,
      headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "Content-Type": "application/json", ...init?.headers },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  };
  // Reads ride out network blips and 429/5xx; writes (comments, transitions) are sent once.
  const read = !init?.method || init.method.toUpperCase() === "GET";
  return read ? withRetry(once) : once();
}

export async function testJira(s: Settings) {
  const me = await jiraFetch(s, "/rest/api/3/myself");
  return `Authenticated as ${me.displayName}`;
}

export async function fetchJiraIssue(s: Settings, key: string): Promise<JiraInfo> {
  const fields = [
    "summary", "status", "priority", "reporter", "assignee", "created", "labels",
    "description", "attachment", F_CONNECTION, F_BANK, F_INCIDENT, F_CLIENT,
  ].filter(Boolean).join(",");
  const issue = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`);
  const f = issue.fields ?? {};

  const people = new Map<string, JiraPerson>();
  const addPerson = (u: { accountId?: string; displayName?: string; accountType?: string } | null | undefined, role: JiraPerson["roles"][number]) => {
    // Skip automation / app users: mentioning them notifies nobody.
    if (!u?.displayName || (u.accountType && u.accountType !== "atlassian")) return;
    const id = u.accountId ?? u.displayName;
    const p = people.get(id) ?? { accountId: u.accountId, name: u.displayName, roles: [] };
    if (!p.roles.includes(role)) p.roles.push(role);
    people.set(id, p);
  };
  addPerson(f.reporter, "reporter");
  addPerson(f.assignee, "assignee");

  const comments: JiraInfo["comments"] = [];
  let startAt = 0;
  for (;;) {
    const page = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100&orderBy=created`);
    for (const c of page.comments ?? []) {
      comments.push({ id: String(c.id), author: c.author?.displayName ?? "?", accountId: c.author?.accountId, created: c.created, body: adfToText(c.body).trim() });
      addPerson(c.author, "commenter");
    }
    startAt += page.comments?.length ?? 0;
    if (!page.comments?.length || startAt >= page.total) break;
  }

  const description = adfToText(f.description).trim();
  const connField = typeof f[F_CONNECTION] === "string" ? f[F_CONNECTION] : "";
  const connectionIds = [
    ...new Set([
      ...connField.split(/[\s,;]+/).filter((t: string) => t && profileRegex(project().connections.idPattern, "").test(t)),
      ...extractConnectionIds(description, ...comments.map((c) => c.body)),
    ]),
  ];

  return {
    url: `${s.jira.baseUrl.replace(/\/$/, "")}/browse/${key}`,
    summary: f.summary ?? key,
    status: f.status?.name,
    priority: f.priority?.name,
    reporter: f.reporter?.displayName,
    assignee: f.assignee?.displayName,
    created: f.created,
    labels: f.labels ?? [],
    incidentType: optionValue(f[F_INCIDENT]),
    bank: optionValue(f[F_BANK]),
    client: optionValue(f[F_CLIENT]),
    description,
    comments,
    attachments: (f.attachment ?? []).map((a: { filename: string; content: string }) => ({ filename: a.filename, url: a.content })),
    connectionIds,
    people: [...people.values()],
    source: "api",
  };
}

export async function jiraMyself(s: Settings): Promise<{ accountId: string; displayName: string }> {
  return jiraFetch(s, "/rest/api/3/myself");
}

/**
 * Comment body as ADF, one paragraph per blank-line-separated block. The @mentions go where the
 * text says {mentions} ("Hi {mentions}, …"); without the token they lead on their own line.
 */
export function noticeAdf(text: string, mentions: { accountId: string; name: string }[]) {
  const TOKEN = "{mentions}";
  const mentionNodes = mentions.flatMap((m, i) => [
    ...(i ? [{ type: "text", text: " " }] : []),
    { type: "mention", attrs: { id: m.accountId, text: `@${m.name}`, accessLevel: "" } },
  ]);
  const inline = (line: string) =>
    line.split(TOKEN).flatMap((part, i) => [...(i ? mentionNodes : []), ...(part ? [{ type: "text", text: part }] : [])]);
  const body = text.includes(TOKEN) || !mentions.length ? text : `${TOKEN}\n\n${text}`;
  const content = body
    .split(/\n{2,}/)
    .map((p) => p.trim().replace(/ +,/g, ","))
    .filter(Boolean)
    .map((p) => ({
      type: "paragraph",
      content: p.split("\n").flatMap((line, i) => [...(i ? [{ type: "hardBreak" }] : []), ...inline(line)]),
    }))
    .filter((p) => p.content.length);
  return { type: "doc", version: 1, content };
}

/** Status, resolution date and every comment — what a sync compares against the stored ticket. */
export async function fetchJiraUpdate(s: Settings, key: string): Promise<JiraUpdate> {
  const issue = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status,resolutiondate`);
  const comments: JiraUpdate["comments"] = [];
  let startAt = 0;
  for (;;) {
    const page = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100&orderBy=created`);
    for (const c of page.comments ?? []) {
      comments.push({
        id: String(c.id),
        author: c.author?.displayName ?? "?",
        accountId: c.author?.accountId,
        accountType: c.author?.accountType,
        created: c.created,
        body: adfToText(c.body).trim(),
      });
    }
    startAt += page.comments?.length ?? 0;
    if (!page.comments?.length || startAt >= page.total) break;
  }
  return { status: issue.fields?.status?.name, resolvedAt: issue.fields?.resolutiondate ?? undefined, comments };
}

/** A Jira webhook body (jira:issue_updated, comment_created, …) as a partial update. */
export function webhookUpdate(body: {
  issue?: { key?: string; fields?: { status?: { name?: string }; resolutiondate?: string | null } };
  comment?: { id?: string; author?: { displayName?: string; accountId?: string; accountType?: string }; created?: string; body?: unknown };
}): { key?: string; update: JiraUpdate } {
  const c = body.comment;
  return {
    key: body.issue?.key,
    update: {
      status: body.issue?.fields?.status?.name,
      resolvedAt: body.issue?.fields?.resolutiondate ?? undefined,
      comments: c
        ? [{ id: c.id ? String(c.id) : undefined, author: c.author?.displayName ?? "?", accountId: c.author?.accountId, accountType: c.author?.accountType, created: c.created ?? new Date().toISOString(), body: typeof c.body === "string" ? c.body : adfToText(c.body as Adf).trim() }]
        : [],
      partial: true,
    },
  };
}

export async function fetchJiraStatus(s: Settings, key: string): Promise<{ status?: string; resolvedAt?: string }> {
  const issue = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=status,resolutiondate`);
  return { status: issue.fields?.status?.name, resolvedAt: issue.fields?.resolutiondate ?? undefined };
}

export async function addJiraComment(s: Settings, key: string, body: unknown): Promise<{ id: string; url: string }> {
  const res = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { method: "POST", body: JSON.stringify({ body }) });
  return { id: res.id, url: `${s.jira.baseUrl.replace(/\/$/, "")}/browse/${key}?focusedCommentId=${res.id}` };
}

/** Create an issue; returns its key. Description in markdown (converted to ADF). */
export async function createJiraIssue(s: Settings, f: { project: string; issueType: string; summary: string; description: string; labels?: string[] }): Promise<string> {
  const auth = Buffer.from(`${s.jira.email}:${s.jira.apiToken}`).toString("base64");
  const res = await fetch(`${s.jira.baseUrl.replace(/\/$/, "")}/rest/api/3/issue`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        project: { key: f.project },
        issuetype: { name: f.issueType },
        summary: f.summary.slice(0, 250),
        description: { type: "doc", version: 1, content: markdownToAdf(f.description) },
        ...(f.labels?.length ? { labels: f.labels } : {}),
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Jira ${res.status} creating the issue: ${text.slice(0, 400)}`);
  return (JSON.parse(text) as { key: string }).key;
}

/** Upload a file to the issue (multipart; Jira needs the no-check header). */
export async function addJiraAttachment(s: Settings, key: string, file: string): Promise<{ id: string; filename: string; url?: string }> {
  const { readFile } = await import("node:fs/promises");
  const { basename } = await import("node:path");
  const auth = Buffer.from(`${s.jira.email}:${s.jira.apiToken}`).toString("base64");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(await readFile(file))]), basename(file));
  const res = await fetch(`${s.jira.baseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "X-Atlassian-Token": "no-check" },
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Jira ${res.status} uploading ${basename(file)}: ${(await res.text()).slice(0, 300)}`);
  const [a] = (await res.json()) as { id: string; filename: string; content?: string }[];
  return { id: a.id, filename: a.filename, url: a.content };
}

/** Move the issue to the status whose name matches `target` (e.g. the "waiting for customer" status). Returns the status reached. */
export async function transitionJiraIssue(s: Settings, key: string, target: string): Promise<string> {
  const { transitions } = (await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`)) as {
    transitions: { id: string; name: string; to: { name: string } }[];
  };
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z]/g, "");
  const t = transitions.find((x) => norm(x.to.name) === norm(target)) ?? transitions.find((x) => norm(x.name) === norm(target));
  if (!t) throw new Error(`No transition to "${target}" from the current status (available: ${transitions.map((x) => x.to.name).join(", ")})`);
  const auth = Buffer.from(`${s.jira.email}:${s.jira.apiToken}`).toString("base64");
  const res = await fetch(`${s.jira.baseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ transition: { id: t.id } }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Jira ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return t.to.name;
}

/** The way to close a ticket: through the "waiting for customer" status first, then the done one. */
const donePath = () => {
  const st = project().jira.statuses;
  return [st.waitingForCustomer, st.done];
};

export const isDoneTarget = (target: string | undefined) => Boolean(target && target.trim().toLowerCase() === project().jira.statuses.done.toLowerCase());

/**
 * Move the issue towards `target`. "Done" goes through `DONE_PATH`: a step the issue is already in (or that is not offered
 * from where it is) is skipped; the last one must succeed. Returns the status reached.
 */
export async function moveJiraIssue(s: Settings, key: string, target: string): Promise<string> {
  if (!isDoneTarget(target)) return transitionJiraIssue(s, key, target);
  let reached = "";
  for (const [i, step] of donePath().entries()) {
    try {
      reached = await transitionJiraIssue(s, key, step);
    } catch (e) {
      if (i === donePath().length - 1 || !/^No transition/.test((e as Error).message)) throw e;
    }
  }
  return reached;
}

/** Statuses the issue can move to from where it is now (for Claude to pick a real one). */
export async function jiraTransitionTargets(s: Settings, key: string): Promise<string[]> {
  const { transitions } = (await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`)) as { transitions: { to: { name: string } }[] };
  return [...new Set(transitions.map((t) => t.to.name))];
}

// ------------------------------------------------------------------ triage desk

export { F_TECH_SUPPORT, F_INCIDENT_TYPE, F_BANK_SCA, F_BANK_FIELD, F_CONNECTION_FIELD } from "../jira-fields";

export type NewTicket = { key: string; summary: string; created: string; reporter?: string; priority?: string; status: string; bank?: string; client?: string; subtask?: boolean };

export async function searchJql(s: Settings, jql: string, max = 50): Promise<NewTicket[]> {
  const fields = ["summary", "created", "reporter", "priority", "status", "issuetype", F_BANK, F_CLIENT].filter(Boolean).join(",");
  const res = await jiraFetch(s, `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=${max}&fields=${fields}`);
  return (res.issues ?? []).map((i: { key: string; fields: Record<string, unknown> }) => {
    const f = i.fields as Record<string, { displayName?: string; name?: string; value?: string }[] & { displayName?: string; name?: string; value?: string }>;
    const bank = Array.isArray(f[F_BANK]) ? (f[F_BANK] as { value?: string }[]).map((o) => o.value).join(", ") : undefined;
    return {
      key: i.key,
      summary: String(i.fields.summary ?? ""),
      created: String(i.fields.created ?? ""),
      reporter: f.reporter?.displayName,
      priority: f.priority?.name,
      status: f.status?.name ?? "?",
      bank: bank || undefined,
      client: optionValue(f[F_CLIENT]),
      subtask: (i.fields.issuetype as { subtask?: boolean } | undefined)?.subtask === true,
    };
  });
}

export type EditMeta = Record<string, { name: string; allowed?: string[]; type?: string; items?: string }>;

/** Editable fields of an issue with their allowed option values. */
export async function editMeta(s: Settings, key: string): Promise<EditMeta> {
  const res = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/editmeta`);
  const out: EditMeta = {};
  for (const [id, f] of Object.entries(res.fields ?? {}) as [string, { name: string; allowedValues?: { value?: string; name?: string }[]; schema?: { type?: string; items?: string } }][]) {
    out[id] = { name: f.name, allowed: f.allowedValues?.map((v) => v.value ?? v.name ?? "").filter(Boolean), type: f.schema?.type, items: f.schema?.items };
  }
  return out;
}

export async function issueFields(s: Settings, key: string, ids: string[]): Promise<Record<string, unknown>> {
  const res = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${ids.join(",")}`);
  return res.fields ?? {};
}

async function jiraWrite(s: Settings, pathname: string, method: string, body: unknown) {
  const auth = Buffer.from(`${s.jira.email}:${s.jira.apiToken}`).toString("base64");
  const res = await fetch(`${s.jira.baseUrl.replace(/\/$/, "")}${pathname}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const text = await res.text();
    let detail: { errorMessages?: string[]; errors?: Record<string, string> } = {};
    try {
      detail = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const err = new Error(`Jira ${res.status}: ${[...(detail.errorMessages ?? []), ...Object.entries(detail.errors ?? {}).map(([k, v]) => `${k}: ${v}`)].join("; ") || text.slice(0, 300)}`) as Error & {
      fieldErrors?: Record<string, string>;
      messages?: string[];
    };
    err.fieldErrors = detail.errors ?? {};
    err.messages = detail.errorMessages ?? [];
    throw err;
  }
}

/** Set fields by id with raw Jira values (e.g. {"customfield_10001": {"value": "No"}}). */
export async function setJiraFields(s: Settings, key: string, fields: Record<string, unknown>) {
  if (!Object.keys(fields).length) return;
  await jiraWrite(s, `/rest/api/3/issue/${encodeURIComponent(key)}`, "PUT", { fields });
}

/** Raw Jira value for a field given its schema (select, multiselect, user, text). */
export function fieldValue(meta: EditMeta[string] | undefined, value: string): unknown {
  if (meta?.type === "array") return meta.items === "user" ? [{ accountId: value }] : [{ value }];
  if (meta?.type === "option") return { value };
  if (meta?.type === "user") return { accountId: value };
  return value;
}

/**
 * Transition by target status name. On a validator failure (a required field is empty) the error carries
 * `fieldErrors` / `messages` so the caller can ask for the missing field.
 */
export async function moveIssue(s: Settings, key: string, target: string): Promise<string> {
  const { transitions } = (await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`)) as {
    transitions: { id: string; name: string; to: { name: string } }[];
  };
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z]/g, "");
  const t = transitions.find((x) => norm(x.to.name) === norm(target)) ?? transitions.find((x) => norm(x.name) === norm(target));
  if (!t) throw new Error(`No transition to "${target}" from here (available: ${transitions.map((x) => x.to.name).join(", ")})`);
  await jiraWrite(s, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, "POST", { transition: { id: t.id } });
  return t.to.name;
}

// ---- markdown → ADF (the subset triage reports use: headings, lists, paragraphs, bold, code, links)

type AdfNode = { type: string; attrs?: Record<string, unknown>; content?: AdfNode[]; text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[] };

function inline(text: string): AdfNode[] {
  const out: AdfNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ type: "text", text: text.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**")) out.push({ type: "text", text: tok.slice(2, -2), marks: [{ type: "strong" }] });
    else if (tok.startsWith("`")) out.push({ type: "text", text: tok.slice(1, -1), marks: [{ type: "code" }] });
    else {
      const [, label, href] = /\[([^\]]+)\]\(([^)]+)\)/.exec(tok)!;
      out.push({ type: "text", text: label, marks: [{ type: "link", attrs: { href } }] });
    }
    last = m.index! + tok.length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out.filter((n) => n.text);
}

export function markdownToAdf(md: string): AdfNode[] {
  const nodes: AdfNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length) nodes.push({ type: "paragraph", content: para.flatMap((l, i) => [...(i ? [{ type: "hardBreak" }] : []), ...inline(l)]) });
    para = [];
  };
  const flushList = () => {
    if (list) {
      nodes.push({
        type: list.ordered ? "orderedList" : "bulletList",
        content: list.items.map((it) => ({ type: "listItem", content: [{ type: "paragraph", content: inline(it) }] })),
      });
    }
    list = null;
  };
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      flushList();
      nodes.push({ type: "heading", attrs: { level: h[1].length }, content: inline(h[2]) });
    } else if (ul || ol) {
      flushPara();
      const ordered = Boolean(ol);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push((ul ?? ol)![1]);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return nodes;
}

/** Append markdown at the end of the issue description (keeps everything already there). */
export async function appendToDescription(s: Settings, key: string, md: string) {
  const issue = await jiraFetch(s, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=description`);
  const doc = (issue.fields?.description as { type: string; version: number; content: AdfNode[] } | null) ?? { type: "doc", version: 1, content: [] };
  doc.content = [...(doc.content ?? []), ...markdownToAdf(md)];
  await jiraWrite(s, `/rest/api/3/issue/${encodeURIComponent(key)}`, "PUT", { fields: { description: doc } });
}

/** accountId of a person by display name (for @mentioning someone who is not on the ticket). */
export interface JiraUser {
  accountId: string;
  name: string;
  email?: string;
}

// Everyone picked in a mention box: their accountId, so posting never has to guess from the name.
const gu = globalThis as typeof globalThis & { __ticketPilotJiraUsers?: Map<string, string> };
const knownUsers = () => (gu.__ticketPilotJiraUsers ??= new Map());
const normName = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Remember who a name is (people already on tickets, search results). */
export function rememberJiraUsers(users: { name: string; accountId?: string }[]) {
  for (const u of users) if (u.accountId) knownUsers().set(normName(u.name), u.accountId);
}

/** Every active person in the Jira site whose name or email matches — not only the people on a ticket. */
export async function searchJiraUsers(s: Settings, query: string): Promise<JiraUser[]> {
  const users = (await jiraFetch(s, `/rest/api/3/user/search?query=${encodeURIComponent(query)}&maxResults=20`)) as {
    accountId: string;
    displayName: string;
    emailAddress?: string;
    accountType: string;
    active: boolean;
  }[];
  const out = users.filter((u) => u.accountType === "atlassian" && u.active).map((u) => ({ accountId: u.accountId, name: u.displayName, email: u.emailAddress }));
  rememberJiraUsers(out);
  return out;
}

export async function findJiraUser(s: Settings, name: string): Promise<string | undefined> {
  const known = knownUsers().get(normName(name));
  if (known) return known;
  const users = (await jiraFetch(s, `/rest/api/3/user/search?query=${encodeURIComponent(name)}&maxResults=10`)) as { accountId: string; displayName: string; accountType: string; active: boolean }[];
  const norm = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const people = users.filter((u) => u.accountType === "atlassian" && u.active);
  return (people.find((u) => norm(u.displayName) === norm(name)) ?? (people.length === 1 ? people[0] : undefined))?.accountId;
}

/** Assign the issue (the assignee endpoint works even when the field is not on the edit screen). */
export async function assignJiraIssue(s: Settings, key: string, accountId: string) {
  await jiraWrite(s, `/rest/api/3/issue/${encodeURIComponent(key)}/assignee`, "PUT", { accountId });
}
