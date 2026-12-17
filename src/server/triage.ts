import fs from "node:fs";
import path from "node:path";
import { triageAgentKey, type TriageItem, type TriageMissingField } from "@/lib/types";
import type { AgentRunner } from "./agent";
import {
  appendToDescription,
  editMeta,
  F_BANK_FIELD,
  F_BANK_SCA,
  F_CONNECTION_FIELD,
  F_INCIDENT_TYPE,
  F_TECH_SUPPORT,
  fieldValue,
  issueFields,
  jiraConfigured,
  jiraMyself,
  moveIssue,
  searchJql,
  setJiraFields,
  type EditMeta,
} from "./clients/jira";
import { DATA_DIR, writeJsonAtomic } from "./fsutil";
import * as P from "./prompts";
import { getSettings } from "./settings";
import type { Store } from "./store";
import { isPaused } from "./pause";
import { project } from "./project";

const FILE = path.join(DATA_DIR, "triage.json");
/** The triage and backlog statuses of the project profile. */
const triageStatus = () => project().jira.statuses.triage;
const backlogStatus = () => project().jira.statuses.backlog;
const KEEP_DONE_MS = 7 * 86_400_000;

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Jira triage desk: watches new tickets (Settings → Jira → new tickets JQL) and, when you start it, runs the triage
 * process — new → triage status with you as Tech support, Claude's triage report appended to the description, the
 * required fields filled, then triage → backlog status (asking you for any field Jira still demands).
 */
export class TriageDesk {
  private items = new Map<string, TriageItem>();
  private queue: string[] = [];
  private active = new Set<string>();
  private lastPoll = 0;
  private polling = false;
  private me?: string;

  constructor(
    private store: Store,
    private agent: AgentRunner,
  ) {
    try {
      for (const it of JSON.parse(fs.readFileSync(FILE, "utf8")) as TriageItem[]) {
        // A process restart interrupts a running triage; it can be retried from the page.
        if (it.step && !["done", "needs-fields", "failed"].includes(it.step)) {
          it.step = "failed";
          it.error = "Interrupted by a dashboard restart — retry";
        }
        it.running = false;
        if ((it.step as string) === "to-triaje") it.step = "to-triage";
        this.items.set(it.key, it);
      }
    } catch {
      /* first run */
    }
  }

  list(): TriageItem[] {
    return [...this.items.values()].sort((a, b) => b.created.localeCompare(a.created));
  }

  private save() {
    writeJsonAtomic(FILE, [...this.items.values()]);
  }

  private put(item: TriageItem) {
    this.items.set(item.key, item);
    this.save();
    this.store.emit({ type: "triage", item });
  }

  private patch(key: string, p: Partial<TriageItem>) {
    const cur = this.items.get(key);
    if (cur) this.put({ ...cur, ...p });
  }

  private log(key: string, text: string, kind: "info" | "error" = "info") {
    this.store.log(triageAgentKey(key), "triage", kind, text);
  }

  // ---------------------------------------------------------------- watching NEW

  boot() {
    setInterval(() => void this.poll(), 30_000).unref?.();
    setTimeout(() => void this.poll(true), 5_000).unref?.();
  }

  /** Look for NEW tickets every `newPollMinutes` (or now when forced). */
  async poll(force = false) {
    const s = getSettings();
    if (!jiraConfigured(s) || this.polling || isPaused()) return;
    if (!force && Date.now() - this.lastPoll < s.jira.newPollMinutes * 60_000) return;
    this.polling = true;
    try {
      // Sub-tasks (cleanups, driver deletions under a parent ticket) are not support tickets to triage.
      const found = !s.jira.newJql.trim() ? [] : (await searchJql(s, s.jira.newJql, 100)).filter((t) => !t.subtask);
      this.lastPoll = Date.now();
      const keys = new Set(found.map((t) => t.key));
      for (const t of found) {
        const cur = this.items.get(t.key);
        if (cur && cur.step && cur.step !== "failed") continue; // being / been triaged here
        this.put({
          ...(cur ?? { firstSeenAt: new Date().toISOString(), agentKey: triageAgentKey(t.key) }),
          key: t.key,
          url: `${s.jira.baseUrl.replace(/\/$/, "")}/browse/${t.key}`,
          summary: t.summary,
          created: t.created,
          reporter: t.reporter,
          priority: t.priority,
          jiraStatus: t.status,
          bank: t.bank,
          client: t.client,
        } as TriageItem);
      }
      // Left NEW without us (someone else triaged it): drop it. Keep our finished ones for a week.
      for (const it of this.items.values()) {
        const ours = it.step && it.step !== "failed";
        const stale = it.step === "done" && it.finishedAt && Date.now() - new Date(it.finishedAt).getTime() > KEEP_DONE_MS;
        if ((!keys.has(it.key) && !ours) || stale) {
          this.items.delete(it.key);
          this.store.emit({ type: "triage-removed", key: it.key });
        }
      }
      this.save();
    } catch (e) {
      console.error(`[triage] polling NEW tickets failed: ${(e as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  lastPolledAt() {
    return this.lastPoll ? new Date(this.lastPoll).toISOString() : undefined;
  }

  // ---------------------------------------------------------------- running

  start(keys: string[]) {
    const started: string[] = [];
    for (const key of keys) {
      const it = this.items.get(key);
      if (!it || this.active.has(key) || this.queue.includes(key) || it.step === "done") continue;
      this.patch(key, { step: "queued", error: undefined, startedAt: new Date().toISOString(), finishedAt: undefined });
      this.queue.push(key);
      started.push(key);
    }
    this.pump();
    return started;
  }

  private pump() {
    const max = Math.max(1, getSettings().jira.triageConcurrency);
    while (this.active.size < max && this.queue.length) {
      const key = this.queue.shift()!;
      this.active.add(key);
      void this.run(key).finally(() => {
        this.active.delete(key);
        this.pump();
      });
    }
  }

  private async run(key: string) {
    const s = getSettings();
    const it = () => this.items.get(key)!;
    try {
      this.me ??= (await jiraMyself(s)).accountId;
      const meta = await editMeta(s, key);

      // 1. New → triage status, Tech support = you.
      if (!it().report) {
        this.patch(key, { step: "to-triage" });
        if (it().jiraStatus.toLowerCase() !== triageStatus().toLowerCase()) {
          const now = await moveIssue(s, key, triageStatus());
          this.patch(key, { jiraStatus: now });
          this.log(key, `Moved to ${now}`);
        }
        await this.ensureTechSupport(key, meta);

        // 2. Claude triage.
        this.patch(key, { step: "triaging", running: true });
        const res = await this.agent.run({
          key: it().agentKey,
          stage: "triage",
          prompt: P.jiraTriagePrompt(key, it().summary, { incidentTypes: meta[F_INCIDENT_TYPE]?.allowed ?? [], bankSca: meta[F_BANK_SCA]?.allowed ?? [] }),
          cwd: s.repoPath,
          requireJson: true,
        });
        this.patch(key, { running: false });
        const j = res.json;
        if (!j?.report || typeof j.report !== "string") throw new Error("Claude did not return a triage report");
        this.patch(key, {
          report: j.report,
          headline: j.headline ? String(j.headline) : undefined,
          proposed: {
            incidentType: j.incidentType ? String(j.incidentType) : undefined,
            bankSca: j.bankSca ? String(j.bankSca) : undefined,
            bank: j.bank ? String(j.bank) : undefined,
            connectionId: typeof j.connectionId === "string" && /^[A-Za-z0-9]{10}$/.test(j.connectionId) ? j.connectionId : undefined,
          },
        });

        // 3. Report at the end of the description.
        this.patch(key, { step: "description" });
        const today = new Date().toISOString().slice(0, 10);
        await appendToDescription(s, key, `## Triage (${today})\n\n${j.report.trim()}`);
        this.log(key, "Triage report added to the description");
      }

      // 4. Fill the fields Backlog needs, only where Jira has nothing yet.
      this.patch(key, { step: "fields" });
      await this.fillFields(key, meta);

      // 5. Triage → backlog status, keeping you as Tech support.
      await this.toBacklog(key, meta);
    } catch (e) {
      const msg = (e as Error).message;
      this.log(key, `Triage failed: ${msg}`, "error");
      this.patch(key, { step: "failed", error: msg, running: false });
    }
  }

  private async ensureTechSupport(key: string, meta: EditMeta) {
    const s = getSettings();
    if (!this.me || !F_TECH_SUPPORT) return;
    const cur = (await issueFields(s, key, [F_TECH_SUPPORT]))[F_TECH_SUPPORT] as { accountId?: string } | null;
    if (cur?.accountId === this.me) return;
    await setJiraFields(s, key, { [F_TECH_SUPPORT]: fieldValue(meta[F_TECH_SUPPORT] ?? { name: "Tech support", type: "user" }, this.me) });
    this.log(key, "Tech support set to you");
  }

  private async fillFields(key: string, meta: EditMeta) {
    const s = getSettings();
    const p = this.items.get(key)?.proposed ?? {};
    const current = await issueFields(s, key, [F_INCIDENT_TYPE, F_BANK_SCA, F_BANK_FIELD, F_CONNECTION_FIELD]);
    const set: Record<string, unknown> = {};
    const pick = (id: string, value?: string) => {
      if (!value || !isEmpty(current[id]) || !meta[id]) return;
      const allowed = meta[id].allowed;
      if (allowed?.length && !allowed.includes(value)) return; // not a valid option: leave it for you
      set[id] = fieldValue(meta[id], value);
    };
    pick(F_INCIDENT_TYPE, p.incidentType);
    pick(F_BANK_SCA, p.bankSca);
    pick(F_BANK_FIELD, p.bank);
    pick(F_CONNECTION_FIELD, p.connectionId);
    if (Object.keys(set).length) {
      await setJiraFields(s, key, set);
      this.log(key, `Fields set: ${Object.keys(set).map((id) => meta[id]?.name ?? id).join(", ")}`);
    }
  }

  private async toBacklog(key: string, meta: EditMeta) {
    const s = getSettings();
    this.patch(key, { step: "to-backlog" });
    try {
      const now = await moveIssue(s, key, backlogStatus());
      await this.ensureTechSupport(key, meta); // some transitions clear it
      this.patch(key, { step: "done", jiraStatus: now, missing: undefined, finishedAt: new Date().toISOString() });
      this.log(key, `Moved to ${now} — triage done`);
    } catch (e) {
      const err = e as Error & { fieldErrors?: Record<string, string>; messages?: string[] };
      const missing = this.missingFields(key, err, meta);
      if (!missing.length) throw e;
      this.log(key, `Backlog needs: ${missing.map((m) => m.name).join(", ")}`);
      this.patch(key, { step: "needs-fields", missing, error: err.message });
    }
  }

  /** Which fields Jira still demands, with their options and Claude's proposal. */
  private missingFields(key: string, err: { fieldErrors?: Record<string, string>; messages?: string[] }, meta: EditMeta): TriageMissingField[] {
    const out: TriageMissingField[] = [];
    for (const [id, message] of Object.entries(err.fieldErrors ?? {})) out.push({ id, name: meta[id]?.name ?? id, message, allowed: meta[id]?.allowed });
    // Validators often answer with a sentence only: match field names in it.
    for (const msg of err.messages ?? []) {
      for (const [id, m] of Object.entries(meta)) {
        if (out.some((o) => o.id === id)) continue;
        const name = m.name.toLowerCase().replace(/_/g, " ");
        if (msg.toLowerCase().replace(/_/g, " ").includes(name)) out.push({ id, name: m.name, message: msg, allowed: m.allowed });
      }
    }
    return out.map((f) => ({ ...f, proposed: this.proposalFor(key, f.id) }));
  }

  /** You filled the fields Backlog asked for: write them and try Backlog again. */
  async setFieldsAndContinue(key: string, values: Record<string, string>) {
    const s = getSettings();
    const it = this.items.get(key);
    if (!it) throw new Error("Unknown triage ticket");
    const meta = await editMeta(s, key);
    const fields = Object.fromEntries(Object.entries(values).filter(([, v]) => v).map(([id, v]) => [id, fieldValue(meta[id], v)]));
    await setJiraFields(s, key, fields);
    this.log(key, `Fields set by you: ${Object.keys(fields).map((id) => meta[id]?.name ?? id).join(", ")}`);
    await this.toBacklog(key, meta);
  }

  retry(key: string) {
    const it = this.items.get(key);
    if (!it) throw new Error("Unknown triage ticket");
    if (this.active.has(key)) return;
    this.patch(key, { step: "queued", error: undefined });
    this.queue.push(key);
    this.pump();
  }

  /** Proposal for each missing field, from Claude's triage. */
  proposalFor(key: string, fieldId: string) {
    const p = this.items.get(key)?.proposed ?? {};
    return fieldId === F_INCIDENT_TYPE ? p.incidentType : fieldId === F_BANK_SCA ? p.bankSca : fieldId === F_BANK_FIELD ? p.bank : fieldId === F_CONNECTION_FIELD ? p.connectionId : undefined;
  }
}
