import fs from "node:fs";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { ConnectionContext, Interaction, LiveEvent, LogEntry, LogKind, StageId, StageState, Ticket } from "@/lib/types";
import { STAGES } from "@/lib/types";
import { db, q, tx } from "./db";
import { ensureDir, ticketDir } from "./fsutil";

const MAX_LOG_TEXT = 6000;
/** Closed cards kept in memory (the database keeps them all). */
const MEMORY_CLOSED_CARDS = 500;

// The context last written for each ticket: it is big (platform tasks), so it is only written when it changes.
// On globalThis so a dev hot reload of this file keeps it.
const g = globalThis as typeof globalThis & { __ticketPilotSavedContext?: Map<string, ConnectionContext[] | undefined> };
const savedContext = () => (g.__ticketPilotSavedContext ??= new Map());

/**
 * What the browser gets: the ticket without the platform task lists of its connections (the bulk of a ticket).
 * The Context tab loads them from /api/tickets/<key>/context when it opens.
 */
export function publicTicket(t: Ticket): Ticket {
  if (!t.context?.length) return t;
  return {
    ...t,
    context: t.context.map(({ tasks, ...c }) => ({
      ...c,
      tasks: [],
      taskCount: tasks.length,
      loginError: tasks.some((x) => x.resultStatus === "LoginError"),
    })),
  };
}

/**
 * In-memory state with write-through persistence to SQLite (data/ticket-pilot.db, see db.ts).
 * One instance per server process (kept on globalThis so dev hot reloads reuse it).
 */
export class Store {
  readonly bus = new EventEmitter();
  private tickets = new Map<string, Ticket>();
  private interactions = new Map<string, Interaction>();

  constructor() {
    this.bus.setMaxListeners(200);
    this.load();
  }

  private load() {
    db();
    const contexts = new Map(
      q("SELECT key, json FROM ticket_context")
        .all()
        .map((r) => [String(r.key), String(r.json)]),
    );
    for (const r of q("SELECT json FROM tickets").all()) {
      const t = JSON.parse(String(r.json)) as Ticket;
      const ctx = contexts.get(t.key);
      // Older rows kept the platform link under the platform's product name (<name>Url).
      if (ctx) t.context = (JSON.parse(ctx) as (ConnectionContext & Record<string, unknown>)[]).map(({ platformUrl, ...c }) => {
        const legacy = Object.keys(c).find((k) => /^[a-z]+Url$/.test(k) && k !== "platformUrl");
        const url = platformUrl ?? (legacy ? (c[legacy] as string) : undefined);
        if (legacy) delete c[legacy];
        return { ...c, platformUrl: url } as ConnectionContext;
      });
      savedContext().set(t.key, t.context);
      this.tickets.set(t.key, t);
    }
    // Ignored cards are deleted for good: drop any left from when "Ignore" only hid them.
    q("DELETE FROM interactions WHERE json_extract(json, '$.ignoredAt') IS NOT NULL").run();
    const rows = q(
      `SELECT json FROM interactions WHERE status = 'pending'
       UNION ALL
       SELECT json FROM (SELECT json FROM interactions WHERE status != 'pending' ORDER BY created_at DESC LIMIT ${MEMORY_CLOSED_CARDS})`,
    ).all();
    for (const r of rows) {
      const i = JSON.parse(String(r.json)) as Interaction;
      this.interactions.set(i.id, i);
    }
  }

  emit(event: LiveEvent) {
    this.bus.emit("event", event);
  }

  // ---------- tickets ----------

  listTickets(): Ticket[] {
    return [...this.tickets.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getTicket(key: string): Ticket | undefined {
    return this.tickets.get(key);
  }

  createTicket(key: string): Ticket {
    const now = new Date().toISOString();
    const stages = Object.fromEntries(STAGES.map((id) => [id, { id, status: "pending" } satisfies StageState])) as Record<StageId, StageState>;
    const t: Ticket = {
      key,
      createdAt: now,
      updatedAt: now,
      status: "running",
      currentStage: "intake",
      stages,
      testIterations: 0,
      agent: { costUsd: 0, running: false },
    };
    // The ticket's folder still holds its files (PR body, attachments, triage report…).
    ensureDir(ticketDir(key));
    this.tickets.set(key, t);
    this.saveTicket(t);
    return t;
  }

  updateTicket(key: string, mutate: (t: Ticket) => void): Ticket {
    const t = this.tickets.get(key);
    if (!t) throw new Error(`Unknown ticket ${key}`);
    mutate(t);
    t.updatedAt = new Date().toISOString();
    this.saveTicket(t);
    return t;
  }

  setStage(key: string, stage: StageId, patch: Partial<StageState>): Ticket {
    return this.updateTicket(key, (t) => {
      const s = t.stages[stage];
      const now = new Date().toISOString();
      if (patch.status === "running" && s.status !== "running" && s.status !== "waiting") {
        s.startedAt = now;
        s.endedAt = undefined;
        s.error = undefined;
      }
      if (patch.status && ["done", "failed", "skipped"].includes(patch.status)) s.endedAt = now;
      Object.assign(s, patch);
      if (patch.status === "running" || patch.status === "waiting") t.currentStage = stage;
    });
  }

  deleteTicket(key: string) {
    this.tickets.delete(key);
    savedContext().delete(key);
    const d = db();
    tx(d, () => {
      for (const table of ["tickets", "ticket_context"]) q(`DELETE FROM ${table} WHERE key = ?`).run(key);
      q("DELETE FROM logs WHERE ticket_key = ?").run(key);
      q("DELETE FROM interactions WHERE ticket_key = ?").run(key);
    });
    fs.rmSync(ticketDir(key), { recursive: true, force: true });
    for (const i of this.interactions.values()) if (i.ticketKey === key) this.interactions.delete(i.id);
    this.emit({ type: "ticket-removed", key });
  }

  /** The ticket's connections with every platform task (the browser only gets them on demand). */
  getContext(key: string): ConnectionContext[] {
    return this.tickets.get(key)?.context ?? [];
  }

  private saveTicket(t: Ticket) {
    const saved = savedContext();
    // Pipeline code always assigns a new context array, so a different reference = a new context to write.
    if (t.context !== saved.get(t.key)) {
      if (t.context) {
        t.contextAt = t.updatedAt;
        q("INSERT OR REPLACE INTO ticket_context (key, json, updated_at) VALUES (?, ?, ?)").run(t.key, JSON.stringify(t.context), t.updatedAt);
      } else {
        t.contextAt = undefined;
        q("DELETE FROM ticket_context WHERE key = ?").run(t.key);
      }
      saved.set(t.key, t.context);
    }
    const rest: Omit<Ticket, "context"> & { context?: undefined } = { ...t, context: undefined };
    q("INSERT OR REPLACE INTO tickets (key, json, updated_at) VALUES (?, ?, ?)").run(t.key, JSON.stringify(rest), t.updatedAt);
    this.emit({ type: "ticket", ticket: publicTicket(t) });
  }

  // ---------- logs ----------

  log(ticketKey: string, stage: LogEntry["stage"], kind: LogKind, text: string, tool?: string): LogEntry {
    const entry: LogEntry = {
      id: randomUUID(),
      ts: new Date().toISOString(),
      ticketKey,
      stage,
      kind,
      tool,
      text: text.length > MAX_LOG_TEXT ? `${text.slice(0, MAX_LOG_TEXT)}\n… (${text.length - MAX_LOG_TEXT} more chars)` : text,
    };
    q("INSERT INTO logs (ticket_key, ts, json) VALUES (?, ?, ?)").run(ticketKey, entry.ts, JSON.stringify(entry));
    this.emit({ type: "log", entry });
    return entry;
  }

  /** The ticket's last `limit` log entries, oldest first. */
  readLog(ticketKey: string, limit = 1500): LogEntry[] {
    return parseLogs(q("SELECT json FROM logs WHERE ticket_key = ? ORDER BY seq DESC LIMIT ?").all(ticketKey, limit));
  }

  /** The latest entries across every ticket and triage run, oldest first (the console). */
  recentLogs(limit = 600): LogEntry[] {
    return parseLogs(q("SELECT json FROM logs ORDER BY ts DESC LIMIT ?").all(limit));
  }

  /** When the ticket logged a line containing `needle` (e.g. the watchdog's "Looks stuck"). */
  logTimes(ticketKey: string, needle: string): string[] {
    return q("SELECT ts FROM logs WHERE ticket_key = ? AND instr(json, ?) > 0 ORDER BY seq")
      .all(ticketKey, needle)
      .map((r) => String(r.ts));
  }

  // ---------- interactions ----------

  listInteractions(filter?: { ticketKey?: string; pendingOnly?: boolean }): Interaction[] {
    return [...this.interactions.values()]
      .filter((i) => !filter?.ticketKey || i.ticketKey === filter.ticketKey)
      .filter((i) => !filter?.pendingOnly || i.status === "pending")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getInteraction(id: string) {
    return this.interactions.get(id);
  }

  putInteraction(i: Interaction) {
    this.interactions.set(i.id, i);
    q("INSERT OR REPLACE INTO interactions (id, ticket_key, status, created_at, json) VALUES (?, ?, ?, ?, ?)").run(
      i.id,
      i.ticketKey,
      i.status,
      i.createdAt,
      JSON.stringify(i),
    );
    this.emit({ type: "interaction", interaction: i });
  }

  /** Removes cards for good (memory + SQLite): they never come back, on any page or after a restart. */
  deleteInteractions(ids: string[]) {
    if (!ids.length) return;
    tx(db(), () => {
      for (const id of ids) q("DELETE FROM interactions WHERE id = ?").run(id);
    });
    for (const id of ids) this.interactions.delete(id);
    this.emit({ type: "interaction-removed", ids });
  }
}

function parseLogs(rows: Record<string, unknown>[]): LogEntry[] {
  const out: LogEntry[] = [];
  for (let k = rows.length - 1; k >= 0; k--) {
    try {
      out.push(JSON.parse(String(rows[k].json)) as LogEntry);
    } catch {
      /* skip a damaged row */
    }
  }
  return out;
}
