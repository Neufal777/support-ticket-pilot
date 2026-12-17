import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { format } from "date-fns";
import type { Settings, TaskSummary } from "@/lib/types";
import { isOkResult, isRunningTask, platformConfigured, platformProfile, scaFromTasks, searchTasks } from "./clients/platform";
import { profileRegex, project } from "./project";
import {
  createJiraIssue,
  editMeta,
  F_BANK_FIELD,
  F_BANK_SCA,
  F_CONNECTION_FIELD,
  F_INCIDENT_TYPE,
  F_TECH_SUPPORT,
  fieldValue,
  jiraConfigured,
  jiraMyself,
  moveIssue,
  setJiraFields,
  assignJiraIssue,
  type EditMeta,
} from "./clients/jira";
import { DATA_DIR, readJson, writeJsonAtomic } from "./fsutil";
import * as P from "./prompts";
import { runtime } from "./runtime";
import { getSettings } from "./settings";
import { isPaused, PausedError } from "./pause";
import { F_TECH_OWNER } from "./jira-fields";

/**
 * Proactive: every weekday morning Claude clusters the fleet's failing tasks (the profile's `hunt` prompt) and proposes
 * a ticket for each driver failing in mass that nobody reported. Nothing reaches Jira until you press "Open ticket":
 * then it is created with you as assignee, tech support and tech owner, its fields filled, moved to the triage status,
 * and the whole pipeline starts on it. Lives on its own page — no cards, no notifications. Off without a `hunt` prompt.
 */

const FILE = path.join(DATA_DIR, "proactive.json");
const AGENT_KEY = "proactive";

export type ProactiveState = "proposed" | "duplicate" | "dismissed" | "opening" | "opened" | "failed" | "recovered";

/** What the latest run of each affected credential says now (checked by the dashboard on the platform, not by Claude). */
export interface LatestCheck {
  checkedAt: string;
  checked: number;
  /** Latest finished run still fails. */
  failing: number;
  /** Latest finished run is OK: the problem went away for that credential. */
  recovered: number;
  /** Latest run is waiting for the customer's SCA / 2FA. */
  pendingSca: number;
  unknown: number;
  failingCredentials: string[];
  /** SCA level seen on those runs. */
  sca?: string;
}

export interface ProactiveItem {
  id: string;
  driver: string;
  status: string;
  stage?: string;
  taskType?: string;
  connections: number;
  tasks?: number;
  lastDayConnections?: number;
  failRate?: number;
  trend?: string;
  active?: boolean;
  firstSeen?: string;
  lastSeen?: string;
  credentials: string[];
  sca?: string;
  samples: { task?: string; credential?: string; error?: string }[];
  jira: { decision: "new" | "dup" | "reopen"; matches: { key: string; status?: string; summary?: string }[] };
  title: string;
  description: string;
  labels: string[];
  bank?: string;
  incidentType?: string;
  bankSca?: string;
  state: ProactiveState;
  latest?: LatestCheck;
  foundAt: string;
  seenAt: string;
  decidedAt?: string;
  note?: string;
  ticketKey?: string;
  error?: string;
  steps?: string[];
}

interface Data {
  lastRunAt?: string;
  lastRunDay?: string;
  lastSummary?: string;
  lastError?: string;
  running?: boolean;
  startedAt?: string;
  items: ProactiveItem[];
}

const g = globalThis as typeof globalThis & { __ticketPilotProactive?: Data; __ticketPilotProactiveTimer?: ReturnType<typeof setInterval> };

function data(): Data {
  if (!g.__ticketPilotProactive) {
    const first = !fs.existsSync(FILE);
    g.__ticketPilotProactive = readJson<Data>(FILE, { items: [] });
    g.__ticketPilotProactive.running = false; // a hunt never survives a restart
    // Installed today: the first automatic hunt is tomorrow morning ("Hunt now" runs one right away).
    if (first) g.__ticketPilotProactive.lastRunDay = format(new Date(), "yyyy-MM-dd");
  }
  return g.__ticketPilotProactive;
}

function save() {
  const d = data();
  writeJsonAtomic(FILE, { ...d, items: d.items.slice(-300) });
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
const isToken = (x: string) => profileRegex(project().connections.idPattern, "").test(x);

/** Jira labels: no spaces; affected credentials, SCA level and where it came from. */
function labelsFor(c: { credentials: string[]; sca?: string; driver: string }) {
  const sca = c.sca && c.sca !== "Unknown" ? [`sca-${c.sca.toLowerCase()}`] : [];
  return [...new Set(["proactive", c.driver.replace(/[^A-Za-z0-9_-]/g, "-"), ...sca, ...c.credentials.slice(0, 15)])];
}

export function proactiveState() {
  const d = data();
  // While hunting: what Claude said last and what it is running, so the wait is not a black box.
  let progress: { at: string; text: string }[] | undefined;
  if (d.running && d.startedAt) {
    progress = runtime()
      .store.readLog(AGENT_KEY, 200)
      .filter((e) => e.ts >= d.startedAt! && (e.kind === "assistant" || e.kind === "info" || e.kind === "tool_use"))
      .slice(-6)
      .map((e) => ({ at: e.ts, text: e.kind === "tool_use" ? `${e.tool ?? "tool"}: ${e.text.split("\n")[0].slice(0, 140)}` : e.text.split("\n")[0].slice(0, 220) }));
  }
  return { ...d, progress, configured: jiraConfigured(getSettings()), settings: getSettings().proactive };
}

/** Allowed values of the fields a new ticket gets, read from a recent PD ticket (createmeta needs more scopes). */
async function fieldOptions(s: Settings): Promise<{ meta: EditMeta | null; incidentTypes: string[]; bankSca: string[] }> {
  const sample = runtime().store.listTickets()[0]?.key;
  if (!sample) return { meta: null, incidentTypes: [], bankSca: [] };
  const meta = await editMeta(s, sample).catch(() => null);
  return { meta, incidentTypes: meta?.[F_INCIDENT_TYPE]?.allowed ?? [], bankSca: meta?.[F_BANK_SCA]?.allowed ?? [] };
}

/** One candidate from Claude (a line of the stream or the final file) into the list; keeps your decisions and edits. */
function upsertCandidate(d: Data, raw: Record<string, unknown>, now: string): ProactiveItem | undefined {
  const driver = str(raw.driver);
  const status = str(raw.status);
  if (!driver || !status) return undefined;
  const stage = str(raw.stage);
  const id = createHash("sha1").update(`${driver}|${status}|${stage ?? ""}`).digest("hex").slice(0, 12);
  const credentials = [...new Set((Array.isArray(raw.credentials) ? raw.credentials : []).map(String).filter((x) => isToken(x)))].slice(0, 50);
  const jira = (raw.jira ?? {}) as { decision?: string; matches?: { key?: string; status?: string; summary?: string }[] };
  const decision = jira.decision === "dup" || jira.decision === "reopen" ? jira.decision : "new";
  const fresh: ProactiveItem = {
    id,
    driver,
    status,
    stage,
    taskType: str(raw.taskType),
    connections: num(raw.connections) ?? credentials.length,
    tasks: num(raw.tasks),
    lastDayConnections: num(raw.lastDayConnections),
    failRate: num(raw.failRate),
    trend: str(raw.trend),
    active: raw.active !== false,
    firstSeen: str(raw.firstSeen),
    lastSeen: str(raw.lastSeen),
    credentials,
    sca: str(raw.sca),
    samples: (Array.isArray(raw.samples) ? raw.samples : []).slice(0, 5).map((x) => {
      const o = x as Record<string, unknown>;
      return { task: str(o.task), credential: str(o.credential), error: str(o.error)?.slice(0, 300) };
    }),
    jira: { decision, matches: (jira.matches ?? []).filter((m) => m?.key).map((m) => ({ key: String(m.key), status: m.status, summary: m.summary })) },
    title: str(raw.title) ?? `[${driver}] ${status}${stage ? ` en ${stage}` : ""}`,
    description: str(raw.description) ?? "",
    labels: [],
    bank: str(raw.bank),
    incidentType: str(raw.incidentType),
    bankSca: str(raw.bankSca),
    state: decision === "dup" ? "duplicate" : "proposed",
    foundAt: now,
    seenAt: now,
  };
  fresh.labels = labelsFor(fresh);
  const prev = d.items.find((x) => x.id === id);
  if (!prev) {
    d.items.push(fresh);
    return fresh;
  }
  // Keep what you decided (and your edits) unless a dismissed one came back much bigger.
  const grew = prev.state === "dismissed" && fresh.connections >= Math.max(3, prev.connections * 1.5);
  const keep = ["opened", "opening", "dismissed"].includes(prev.state) && !grew;
  Object.assign(prev, {
    ...fresh,
    foundAt: prev.foundAt,
    latest: prev.latest,
    title: keep || prev.decidedAt ? prev.title : fresh.title,
    description: keep || prev.decidedAt ? prev.description : fresh.description,
    state: keep ? prev.state : fresh.state,
    ticketKey: prev.ticketKey,
    decidedAt: keep ? prev.decidedAt : undefined,
    note: grew ? `Came back bigger (${prev.connections} → ${fresh.connections} connections) after you dismissed it` : prev.note,
  });
  return prev;
}


/** The latest finished run of a credential: ok, waiting for SCA, failing or unknown. */
function latestOutcome(tasks: TaskSummary[]): "ok" | "sca" | "failing" | "unknown" {
  const done = tasks.filter((t) => !isRunningTask({ ...t, resultStatus: undefined, status: (t.status ?? "").toLowerCase() })).sort((a, b) => (b.startAt ?? "").localeCompare(a.startAt ?? ""));
  const last = done[0];
  if (!last) return "unknown";
  const st = `${last.resultStatus ?? ""} ${last.status}`;
  if (profileRegex(platformProfile()?.waitsForUserPattern).test(st)) return "sca";
  if (isOkResult(last.resultStatus)) return "ok";
  if (!last.resultStatus && last.status === platformProfile()?.finishedStatus && !last.errors.length) return "ok";
  return "failing";
}

/**
 * Only what still fails: read the latest runs of every affected credential on the platform. A credential whose latest run
 * is OK (or only waits for SCA) is not a problem any more; a candidate with nothing still failing moves to Recovered.
 */
export async function verifyLatest(id: string): Promise<ProactiveItem | undefined> {
  const s = getSettings();
  const d = data();
  const it = d.items.find((x) => x.id === id);
  if (!it || !it.credentials.length || !platformConfigured(s)) return it;
  const out = { checked: 0, failing: 0, recovered: 0, pendingSca: 0, unknown: 0 };
  const failingCredentials: string[] = [];
  const seen: TaskSummary[] = [];
  const queue = [...it.credentials];
  const worker = async () => {
    for (let tok = queue.shift(); tok; tok = queue.shift()) {
      try {
        const { tasks } = await searchTasks(s, tok, 5);
        seen.push(...tasks);
        const o = latestOutcome(tasks);
        out.checked += 1;
        if (o === "ok") out.recovered += 1;
        else if (o === "sca") out.pendingSca += 1;
        else if (o === "failing") {
          out.failing += 1;
          failingCredentials.push(tok);
        } else out.unknown += 1;
      } catch {
        out.unknown += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const scaSeen = seen.length ? scaFromTasks(seen) : undefined;
  it.latest = { ...out, checkedAt: new Date().toISOString(), failingCredentials, sca: scaSeen && scaSeen !== "Unknown" ? scaSeen : undefined };
  if (!it.sca || it.sca === "Unknown") it.sca = it.latest.sca ?? it.sca;
  // Nothing still failing: it solved itself. Something fails again: back to deciding.
  if (out.checked > 0 && out.failing === 0 && ["proposed", "duplicate", "failed"].includes(it.state)) {
    it.state = "recovered";
    it.note = `Recovered: the latest run of ${out.recovered} of ${out.checked} checked credentials is OK${out.pendingSca ? `, ${out.pendingSca} wait for SCA` : ""}`;
  } else if (out.failing > 0 && it.state === "recovered") {
    it.state = it.jira.decision === "dup" ? "duplicate" : "proposed";
    it.note = `Failing again on ${out.failing} credential(s)`;
  }
  it.labels = labelsFor({ ...it, credentials: failingCredentials.length ? failingCredentials : it.credentials });
  save();
  return it;
}

/** Re-check every open proposal against the latest runs (also after each hunt). */
export async function verifyAll() {
  for (const it of data().items.filter((x) => ["proposed", "duplicate", "failed", "recovered"].includes(x.state))) await verifyLatest(it.id);
}

/** Read the lines Claude appended to the stream file since the last read; each one shows up right away. */
function drainStream(d: Data, file: string, state: { offset: number }) {
  let text = "";
  try {
    const size = fs.statSync(file).size;
    if (size <= state.offset) return 0;
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(size - state.offset);
      fs.readSync(fd, buf, 0, buf.length, state.offset);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 0;
  }
  const end = text.lastIndexOf("\n");
  if (end < 0) return 0;
  state.offset += Buffer.byteLength(text.slice(0, end + 1));
  let n = 0;
  const now = new Date().toISOString();
  for (const line of text.slice(0, end).split("\n")) {
    if (!line.trim()) continue;
    try {
      const it = upsertCandidate(d, JSON.parse(line) as Record<string, unknown>, now);
      if (it) {
        n += 1;
        void verifyLatest(it.id);
      }
    } catch {
      /* a line that is not JSON */
    }
  }
  if (n) save();
  return n;
}

/** Run the hunt now (or skip if one is running). */
export async function runHunt(reason = "manual") {
  if (isPaused()) throw new PausedError();
  const d = data();
  if (d.running) return { started: false, message: "A hunt is already running" };
  const s = getSettings();
  const { agent, store } = runtime();
  if (agent.isRunning(AGENT_KEY)) return { started: false, message: "Claude is already hunting" };
  d.running = true;
  d.startedAt = new Date().toISOString();
  d.lastError = undefined;
  save();
  const day = format(new Date(), "yyyy-MM-dd");
  const streamRel = `${P.huntDir(day)}data/candidates.jsonl`;
  const streamFile = path.join(s.repoPath, streamRel);
  // A new hunt starts a new stream (an earlier hunt today may have left one).
  try {
    fs.rmSync(streamFile, { force: true });
  } catch {
    /* none */
  }
  const stream = { offset: 0 };
  const poll = setInterval(() => drainStream(d, streamFile, stream), 10_000);
  void (async () => {
    try {
      store.log(AGENT_KEY, "triage", "info", `🔎 Proactive hunt started (${reason})`);
      const { incidentTypes, bankSca } = await fieldOptions(s);
      const previous = d.lastRunAt && !d.lastRunAt.startsWith(day) ? `${P.huntDir(d.lastRunAt.slice(0, 10))}data/` : undefined;
      // Daily hunts look at the last 3 days (trends come from the previous hunt); Mondays and the first hunt, two weeks.
      const sinceLast = d.lastRunAt ? (Date.now() - Date.parse(d.lastRunAt)) / 86_400_000 : Infinity;
      const days = new Date().getDay() === 1 || sinceLast > 4 ? 14 : 3;
      store.log(AGENT_KEY, "triage", "info", `🔎 Window: last ${days} days${previous ? ` · trends against ${previous}` : ""}`);
      const res = await agent.run({
        key: AGENT_KEY,
        stage: "triage",
        prompt: P.huntPrompt(day, previous, { incidentTypes, bankSca, days, stream: streamRel }),
        cwd: s.repoPath,
        requireJson: true,
      });
      drainStream(d, streamFile, stream);
      let j = res.json;
      // The full list lives in the file Claude wrote (only inside the hunt folder of the checkout).
      if (j && !Array.isArray(j.candidates) && typeof j.resultFile === "string") {
        const root = path.resolve(s.repoPath, P.huntDir("x"), "..");
        const file = path.resolve(s.repoPath, j.resultFile);
        if (!file.startsWith(root + path.sep)) throw new Error(`Result file outside the hunt folder: ${j.resultFile}`);
        if (fs.existsSync(file)) j = { ...(JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>), summary: j.summary };
      }
      const list = Array.isArray(j?.candidates) ? (j!.candidates as Record<string, unknown>[]) : [];
      const now = new Date().toISOString();
      const fresh = list.map((raw) => upsertCandidate(d, raw, now)).filter((x): x is ProactiveItem => Boolean(x));
      if (!list.length && !stream.offset) throw new Error("Claude did not return the candidates");
      d.lastSummary = str(j?.summary);
      d.lastRunAt = now;
      d.lastRunDay = day;
      save();
      store.log(AGENT_KEY, "triage", "result", `🔎 Hunt done: ${fresh.length || "streamed"} cluster(s) — ${d.lastSummary ?? ""}`);
      // Only what still fails right now: every proposal against its credentials' latest runs.
      await verifyAll();
    } catch (e) {
      d.lastError = (e as Error).message;
      store.log(AGENT_KEY, "triage", "error", `Hunt failed: ${d.lastError}`);
    } finally {
      clearInterval(poll);
      d.running = false;
      save();
    }
  })();
  return { started: true, message: "Hunt started" };
}

/** Weekday mornings after the configured hour, once a day. */
export function proactiveTick() {
  if (isPaused()) return;
  const s = getSettings();
  const d = data();
  if (!s.proactive.enabled || d.running || !jiraConfigured(s) || !project().prompts.hunt) return;
  const now = new Date();
  const day = format(now, "yyyy-MM-dd");
  if (d.lastRunDay === day || now.getDay() === 0 || now.getDay() === 6 || now.getHours() < s.proactive.hour) return;
  // Mark the day first so a failing hunt is not retried every ten minutes.
  d.lastRunDay = day;
  void runHunt("daily");
}

export function updateItem(id: string, patch: Partial<Pick<ProactiveItem, "title" | "description" | "labels" | "incidentType" | "bankSca" | "bank">>) {
  const it = data().items.find((x) => x.id === id);
  if (!it) throw new Error("Unknown proposal");
  // Only what was sent: an absent field never wipes the draft.
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) (it as unknown as Record<string, unknown>)[k] = v;
  save();
  return it;
}

export function dismissItem(id: string, note?: string) {
  const it = data().items.find((x) => x.id === id);
  if (!it) throw new Error("Unknown proposal");
  Object.assign(it, { state: "dismissed", decidedAt: new Date().toISOString(), note });
  save();
  return it;
}

/**
 * "Open ticket": create it, you as assignee + tech support + tech owner, fill the fields, move it to the triage status,
 * and start the whole pipeline on it. Each Jira step that fails is reported but does not stop the next ones.
 */
export async function openTicket(id: string) {
  const s = getSettings();
  const it = data().items.find((x) => x.id === id);
  if (!it) throw new Error("Unknown proposal");
  if (it.state === "opened" || it.state === "opening") throw new Error(`Already ${it.state}${it.ticketKey ? ` as ${it.ticketKey}` : ""}`);
  if (!jiraConfigured(s)) throw new Error("Add the Jira API token in Settings first");
  it.state = "opening";
  it.steps = [];
  it.error = undefined;
  save();
  const warn: string[] = [];
  try {
    const me = await jiraMyself(s);
    const pj = project().jira;
    if (!pj.projectKey || !pj.issueType) throw new Error("The project profile has no jira.projectKey / jira.issueType for new tickets");
    const key = await createJiraIssue(s, { project: pj.projectKey, issueType: pj.issueType, summary: it.title, description: it.description, labels: it.labels });
    it.ticketKey = key;
    it.steps.push(`Created ${key}`);
    save();

    await assignJiraIssue(s, key, me.accountId).then(
      () => it.steps!.push(`Assigned to ${me.displayName}`),
      (e) => warn.push(`Assignee: ${(e as Error).message}`),
    );
    const meta = await editMeta(s, key).catch(() => ({}) as EditMeta);
    const fields: Record<string, unknown> = {
      [F_TECH_SUPPORT]: fieldValue(meta[F_TECH_SUPPORT] ?? { name: "Tech support", type: "user" }, me.accountId),
      [F_TECH_OWNER]: { accountId: me.accountId },
    };
    const pick = (fid: string, value?: string) => {
      if (!value || !meta[fid]) return;
      const allowed = meta[fid].allowed;
      if (allowed?.length && !allowed.includes(value)) {
        warn.push(`${meta[fid].name}: "${value}" is not an allowed value — set it by hand`);
        return;
      }
      fields[fid] = fieldValue(meta[fid], value);
    };
    pick(F_INCIDENT_TYPE, it.incidentType);
    pick(F_BANK_SCA, it.bankSca);
    pick(F_BANK_FIELD, it.bank);
    pick(F_CONNECTION_FIELD, it.credentials[0]);
    // One field at a time: a field Jira rejects must not take the others down with it.
    for (const [fid, value] of Object.entries(fields)) {
      if (!fid) continue; // a field the project profile does not use
      await setJiraFields(s, key, { [fid]: value }).then(
        () => it.steps!.push(`${meta[fid]?.name ?? (fid === F_TECH_OWNER ? "Tech owner" : fid)} set`),
        (e) => warn.push(`${meta[fid]?.name ?? fid}: ${(e as Error).message}`),
      );
    }
    await moveIssue(s, key, project().jira.statuses.triage).then(
      (now) => it.steps!.push(`Moved to ${now}`),
      (e) => warn.push(`Status: ${(e as Error).message}`),
    );

    const { pipeline, store } = runtime();
    pipeline.start(key, { claimed: true });
    store.updateTicket(key, (x) => (x.origin = { kind: "proactive", from: it.driver, at: new Date().toISOString() }));
    store.log(key, "intake", "info", `🔎 Opened from the proactive hunt (${it.driver} · ${it.status}${it.stage ? ` · ${it.stage}` : ""} · ${it.connections} connections) — ${[...it.steps, ...warn.map((w) => `⚠ ${w}`)].join(" · ")}`);
    it.steps.push("Pipeline started: triage → fix → PR → production");
    Object.assign(it, { state: "opened", decidedAt: new Date().toISOString(), error: warn.length ? warn.join(" · ") : undefined });
  } catch (e) {
    Object.assign(it, { state: it.ticketKey ? "opened" : "failed", error: [(e as Error).message, ...warn].join(" · ") });
  } finally {
    save();
  }
  return it;
}

/** Install the morning check once per process; the latest tick code runs every time. */
export function installProactive() {
  const gg = globalThis as typeof globalThis & { __ticketPilotProactiveTick?: () => void };
  gg.__ticketPilotProactiveTick = proactiveTick;
  if (!g.__ticketPilotProactiveTimer) {
    g.__ticketPilotProactiveTimer = setInterval(() => gg.__ticketPilotProactiveTick?.(), 10 * 60_000);
    g.__ticketPilotProactiveTimer.unref?.();
  }
}
