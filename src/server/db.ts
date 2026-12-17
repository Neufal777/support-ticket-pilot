import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, ensureDir, readJson } from "./fsutil";

/**
 * The dashboard's own state in one SQLite file (data/ticket-pilot.db): tickets, their production context,
 * the approval cards and every log line. Node's built-in SQLite (no native dependency); WAL mode, so a write
 * is a single row instead of rewriting a whole JSON file.
 *
 * The first open imports the old JSON files (data/tickets/<key>/ticket.json + log.jsonl, data/interactions.json)
 * once; they are left on disk untouched as a backup.
 */

type Row = Record<string, unknown>;
interface Statement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Row | undefined;
  all(...params: unknown[]): Row[];
}
export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}
type SqliteModule = { DatabaseSync: new (file: string) => Db };

export const DB_FILE = path.join(DATA_DIR, "ticket-pilot.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS tickets (key TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ticket_context (key TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS interactions (
  id TEXT PRIMARY KEY, ticket_key TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS interactions_by_status ON interactions (status, created_at);
CREATE INDEX IF NOT EXISTS interactions_by_ticket ON interactions (ticket_key);
CREATE TABLE IF NOT EXISTS logs (seq INTEGER PRIMARY KEY AUTOINCREMENT, ticket_key TEXT NOT NULL, ts TEXT NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS logs_by_ticket ON logs (ticket_key, seq);
CREATE INDEX IF NOT EXISTS logs_by_ts ON logs (ts);
`;

// One connection per process, kept across dev hot reloads.
const g = globalThis as typeof globalThis & { __ticketPilotDb?: Db };

export function db(): Db {
  if (g.__ticketPilotDb) return g.__ticketPilotDb;
  ensureDir(DATA_DIR);
  // getBuiltinModule keeps the bundler out of it (node:sqlite is not in its list of Node built-ins).
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as SqliteModule;
  const d = new DatabaseSync(DB_FILE);
  d.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  d.exec(SCHEMA);
  importJsonOnce(d);
  g.__ticketPilotDb = d;
  return d;
}

const gs = globalThis as typeof globalThis & { __ticketPilotStatements?: Map<string, Statement> };

/** A prepared statement, compiled once per process. */
export function q(sql: string): Statement {
  const cache = (gs.__ticketPilotStatements ??= new Map());
  let st = cache.get(sql);
  if (!st) {
    st = db().prepare(sql);
    cache.set(sql, st);
  }
  return st;
}

export function tx<T>(d: Db, fn: () => T): T {
  d.exec("BEGIN");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

/** The JSON files the dashboard used before SQLite, read into the tables the first time. */
function importJsonOnce(d: Db) {
  if (d.prepare("SELECT v FROM meta WHERE k = 'imported-json'").get()) return;
  const started = Date.now();
  const dir = path.join(DATA_DIR, "tickets");
  let tickets = 0;
  let logs = 0;
  tx(d, () => {
    const putTicket = d.prepare("INSERT OR REPLACE INTO tickets (key, json, updated_at) VALUES (?, ?, ?)");
    const putContext = d.prepare("INSERT OR REPLACE INTO ticket_context (key, json, updated_at) VALUES (?, ?, ?)");
    const putLog = d.prepare("INSERT INTO logs (ticket_key, ts, json) VALUES (?, ?, ?)");
    const putInteraction = d.prepare("INSERT OR REPLACE INTO interactions (id, ticket_key, status, created_at, json) VALUES (?, ?, ?, ?, ?)");
    let keys: string[] = [];
    try {
      keys = fs.readdirSync(dir);
    } catch {
      /* fresh install */
    }
    for (const key of keys) {
      const t = readJson<({ key: string; updatedAt: string; context?: unknown } & Row) | null>(path.join(dir, key, "ticket.json"), null);
      if (t?.key) {
        const { context, ...rest } = t;
        if (context !== undefined) {
          rest.contextAt = t.updatedAt;
          putContext.run(t.key, JSON.stringify(context), t.updatedAt);
        }
        putTicket.run(t.key, JSON.stringify(rest), t.updatedAt);
        tickets++;
      }
      let text = "";
      try {
        text = fs.readFileSync(path.join(dir, key, "log.jsonl"), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line) as { ts?: string };
          putLog.run(key, e.ts ?? "", line);
          logs++;
        } catch {
          /* a half-written line */
        }
      }
    }
    for (const i of readJson<({ id: string; ticketKey: string; status: string; createdAt: string } & Row)[]>(path.join(DATA_DIR, "interactions.json"), []))
      putInteraction.run(i.id, i.ticketKey, i.status, i.createdAt, JSON.stringify(i));
    d.prepare("INSERT INTO meta (k, v) VALUES ('imported-json', ?)").run(new Date().toISOString());
  });
  console.log(`[ticket-pilot] Imported ${tickets} tickets and ${logs} log lines from the JSON files into SQLite in ${Date.now() - started} ms`);
}
