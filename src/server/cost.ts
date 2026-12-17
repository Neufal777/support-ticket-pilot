import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentUsage, Settings, Ticket } from "@/lib/types";
import { getSettings } from "./settings";

/**
 * What Claude costs in euros on the subscription. The seat is a fixed price with a weekly limit, so a ticket costs
 * the share of the week's capacity it used:
 *
 *   capacity (units/week) = units used on this Mac since the weekly reset ÷ "All models % used" (claude.ai → Usage)
 *   € per unit            = seat €/week ÷ capacity
 *   ticket €              = ticket units × € per unit
 *
 * Units weigh tokens like the API list price does (output 5, input 1, cache write 1.25, cache read 0.1) and the
 * model (Haiku / Sonnet cheaper than Opus). Usage on other devices (claude.ai chat) is not seen here, so the
 * capacity is underestimated and the € slightly high — on the safe side.
 */

const W = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 };
const modelWeight = (m?: string) => (/haiku/i.test(m ?? "") ? 0.2 : /sonnet/i.test(m ?? "") ? 0.6 : 1);

export const usageUnits = (u?: Pick<AgentUsage, "input" | "output" | "cacheRead" | "cacheWrite">, model?: string) =>
  u ? (u.input * W.input + u.output * W.output + u.cacheWrite * W.cacheWrite + u.cacheRead * W.cacheRead) * modelWeight(model) : 0;

/** The last weekly reset before `now` (local time). */
export function weekStart(s: Settings, now = new Date()): Date {
  const d = new Date(now);
  d.setHours(s.billing.resetHour, 0, 0, 0);
  const back = (d.getDay() - s.billing.resetWeekday + 7) % 7;
  d.setDate(d.getDate() - back);
  if (d > now) d.setDate(d.getDate() - 7);
  return d;
}

type FileState = { size: number; units: number };
type WeekState = { since: string; files: Map<string, FileState>; seen: Set<string>; total: number; at: number; busy?: boolean };
const g = globalThis as typeof globalThis & { __ticketPilotWeek?: WeekState };

/**
 * Units used by every Claude Code session on this Mac since the weekly reset. Returns the cached figure at once and
 * refreshes in the background (every 5 min): only the bytes appended to each transcript since the last pass are
 * read, asynchronously, so the server never stalls on the ~GBs of history.
 */
export function localWeekUnits(s = getSettings()): { units: number; since: string; at?: number; scanning: boolean } {
  const since = weekStart(s).toISOString();
  let st = g.__ticketPilotWeek;
  if (!st || st.since !== since) st = g.__ticketPilotWeek = { since, files: new Map(), seen: new Set(), total: 0, at: 0 };
  if (!st.busy && Date.now() - st.at > 5 * 60_000) void scan(st);
  return { units: st.total, since, at: st.at || undefined, scanning: Boolean(st.busy) };
}

async function scan(st: WeekState) {
  st.busy = true;
  try {
    const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
    const sinceMs = Date.parse(st.since);
    const files: string[] = [];
    const walk = async (dir: string, depth: number) => {
      for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory() && depth < 3) await walk(p, depth + 1);
        else if (e.isFile() && e.name.endsWith(".jsonl")) files.push(p);
      }
    };
    await walk(root, 0);
    for (const f of files) {
      const stat = await fs.promises.stat(f).catch(() => undefined);
      if (!stat || stat.mtimeMs < sinceMs) continue;
      const prev = st.files.get(f) ?? { size: 0, units: 0 };
      if (stat.size <= prev.size) continue;
      const fh = await fs.promises.open(f, "r");
      let chunk = "";
      try {
        const buf = Buffer.alloc(stat.size - prev.size);
        await fh.read(buf, 0, buf.length, prev.size);
        chunk = buf.toString("utf8");
      } finally {
        await fh.close();
      }
      // Only whole lines: a line still being written is read on the next pass.
      const end = chunk.lastIndexOf("\n");
      if (end < 0) continue;
      let units = 0;
      for (const line of chunk.slice(0, end).split("\n")) {
        if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
        try {
          const r = JSON.parse(line) as { type?: string; timestamp?: string; uuid?: string; message?: { id?: string; model?: string; usage?: Record<string, number> } };
          const u = r.type === "assistant" ? r.message?.usage : undefined;
          const id = r.message?.id ?? r.uuid;
          if (!u || !id || st.seen.has(id) || !r.timestamp || Date.parse(r.timestamp) < sinceMs) continue;
          st.seen.add(id);
          units += usageUnits(
            { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0 },
            r.message?.model,
          );
        } catch {
          /* not JSON */
        }
      }
      st.files.set(f, { size: prev.size + Buffer.byteLength(chunk.slice(0, end + 1)), units: prev.units + units });
      st.total += units;
      await new Promise((r) => setImmediate(r)); // let requests through between files
    }
    st.at = Date.now();
  } catch {
    /* keep the last figure */
  } finally {
    st.busy = false;
  }
}

export interface CostBasis {
  configured: boolean;
  /** Multiply a ticket's units to get euros. */
  eurPerUnit: number | null;
  seatEurPerMonth: number;
  weekEur: number;
  weeklyUsedPct: number;
  weeklyUsedAt: string;
  weekStart: string;
  localWeekUnits: number;
  capacityUnits: number | null;
  missing: string[];
  /** The first scan of this week's transcripts is still running. */
  scanning: boolean;
}

export function costBasis(s = getSettings()): CostBasis {
  const b = s.billing;
  const week = localWeekUnits(s);
  const weekEur = (b.seatEurPerMonth * 12) / 52;
  const missing = [!b.seatEurPerMonth && "the seat price (€/month)", !b.weeklyUsedPct && "the weekly % used"].filter(Boolean) as string[];
  if (!week.at) missing.push("this week's usage (still reading the transcripts)");
  const capacity = b.weeklyUsedPct > 0 && week.units > 0 ? week.units / (b.weeklyUsedPct / 100) : null;
  return {
    configured: !missing.length && capacity !== null,
    eurPerUnit: !missing.length && capacity ? weekEur / capacity : null,
    seatEurPerMonth: b.seatEurPerMonth,
    weekEur,
    weeklyUsedPct: b.weeklyUsedPct,
    weeklyUsedAt: b.weeklyUsedAt,
    weekStart: week.since,
    localWeekUnits: week.units,
    capacityUnits: capacity,
    missing,
    scanning: week.scanning,
  };
}

/** A ticket's estimated Claude cost in € (null until the basis is configured). */
export function ticketEur(t: Ticket, basis = costBasis()): number | null {
  return basis.eurPerUnit === null ? null : usageUnits(t.agent.usage) * basis.eurPerUnit;
}
