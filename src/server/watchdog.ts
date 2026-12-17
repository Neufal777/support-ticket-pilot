import type { LiveEvent, StageId, Ticket, TicketStall } from "@/lib/types";
import { isClaudeWorking, STAGE_LABELS, STAGES } from "@/lib/types";
import type { Runtime } from "./runtime";
import { costBasis, ticketEur } from "./cost";
import { getSettings } from "./settings";
import { isPaused } from "./pause";

/**
 * Watchdog, once a minute: a ticket that should be moving but is not gets a "stuck" mark on the dashboard. Most marks
 * clear on their own — Claude was only slow (long live runs, HAR replays) — so silent / slow only raise a card at
 * CARD_FACTOR times the threshold. A stopped loop is resumed on its own first; the card comes only if that did not
 * hold. Blocked waits (reauth, monitor, external) with no loop get theirs back. Three cases:
 * - silent: Claude is running but has produced nothing for `stallMinutes` (and is not waiting on a card of yours);
 * - slow: the current stage runs `stallFactor` times longer than that stage usually takes;
 * - stopped: the ticket says running / waiting but no pipeline loop and no Claude drive it.
 * State lives on globalThis so dev hot reloads keep it.
 */

type State = {
  lastLog: Map<string, number>;
  cards: Map<string, string>;
  snooze: Map<string, number>;
  /** First time a "stopped" ticket was seen, so a loop that is just restarting is not reported. */
  stoppedSeen: Map<string, number>;
  subscribed?: boolean;
  lastTickAt?: string;
  budgetCards?: Map<string, string>;
  /** When each stopped ticket was last resumed by the watchdog itself. */
  autoResumed?: Map<string, number>;
};

const g = globalThis as typeof globalThis & { __ticketPilotWatchdog?: State; __ticketPilotWatchdogTick?: (rt: Runtime) => void };
const state: State = (g.__ticketPilotWatchdog ??= { lastLog: new Map(), cards: new Map(), snooze: new Map(), stoppedSeen: new Map() } as State);

/** Remember when each ticket last logged anything (one listener per process). */
export function watchActivity(rt: Runtime) {
  if (state.subscribed) return;
  state.subscribed = true;
  rt.store.bus.on("event", (e: LiveEvent) => {
    if (e.type === "log") state.lastLog.set(e.entry.ticketKey, Date.parse(e.entry.ts));
  });
}

function lastActivity(rt: Runtime, key: string): number {
  const known = state.lastLog.get(key);
  if (known) return known;
  const last = rt.store.readLog(key, 1)[0];
  const at = last ? Date.parse(last.ts) : 0;
  state.lastLog.set(key, at);
  return at;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** How long each stage usually runs (finished stages of every ticket). */
function usualDurations(tickets: Ticket[]): Partial<Record<StageId, number>> {
  const out: Partial<Record<StageId, number>> = {};
  for (const st of STAGES) {
    const xs = tickets
      .map((t) => t.stages[st])
      .filter((x) => x?.status === "done" && x.startedAt && x.endedAt)
      .map((x) => Date.parse(x.endedAt!) - Date.parse(x.startedAt!))
      .filter((ms) => ms > 0);
    if (xs.length >= 3) out[st] = median(xs);
  }
  return out;
}

const mins = (ms: number) => `${Math.round(ms / 60_000)} min`;

/** A stall as detected, with the threshold it crossed (the card comes up at twice that, counted from `since`). */
type Detected = Omit<TicketStall, "detectedAt" | "cardAt"> & { threshold: number };

const STOPPED_AFTER = 2 * 60_000;
/** Silent / slow marks become a card at this many times their threshold (about 93% of the cards at 2× were noise). */
const CARD_FACTOR = 4;
/** A stopped ticket is resumed automatically at most this often before the card asks you. */
const AUTO_RESUME_EVERY = 30 * 60_000;

function detect(rt: Runtime, t: Ticket, usual: Partial<Record<StageId, number>>, now: number): Detected | undefined {
  const s = getSettings();
  const limit = Math.max(1, s.pipeline.stallMinutes) * 60_000;
  const { agent, pipeline, store } = rt;
  const claude = agent.isRunning(t.key);
  const waitingOnYou = store.listInteractions({ ticketKey: t.key, pendingOnly: true }).length > 0;
  const stage = t.currentStage;

  if ((t.status === "running" || t.status === "waiting") && !pipeline.isLooping(t.key) && !claude) {
    const seen = state.stoppedSeen.get(t.key) ?? now;
    state.stoppedSeen.set(t.key, seen);
    if (now - seen >= STOPPED_AFTER)
      return {
        kind: "stopped",
        threshold: STOPPED_AFTER,
        since: new Date(seen).toISOString(),
        stage,
        detail: `It says ${t.status} at ${STAGE_LABELS[stage].title}, but nothing is driving it (no pipeline loop, no Claude) for ${mins(now - seen)}.`,
      };
    return undefined;
  }
  state.stoppedSeen.delete(t.key);

  if (claude && !waitingOnYou) {
    const last = lastActivity(rt, t.key);
    if (last && now - last >= limit) {
      const tail = store.readLog(t.key, 1)[0];
      const what = tail ? `${tail.tool ?? tail.kind}: ${tail.text.split("\n")[0].slice(0, 140)}` : "nothing";
      return {
        kind: "silent",
        threshold: limit,
        since: new Date(last).toISOString(),
        stage: t.agent.stage && t.agent.stage !== "chat" ? t.agent.stage : stage,
        detail: `Claude has produced nothing for ${mins(now - last)}${t.agent.stage === "chat" ? " (chat)" : ""}. Last thing it did — ${what}`,
      };
    }
  }

  const st = t.stages[stage];
  const typical = usual[stage];
  if (st?.status === "running" && st.startedAt && typical && !waitingOnYou) {
    const ran = now - Date.parse(st.startedAt);
    const threshold = Math.max(typical * Math.max(1.5, s.pipeline.stallFactor), limit);
    if (ran >= threshold)
      return {
        kind: "slow",
        threshold,
        since: st.startedAt,
        stage,
        detail: `${STAGE_LABELS[stage].title} has been running for ${mins(ran)}; it usually takes ${mins(typical)}.`,
      };
  }
  return undefined;
}

const TITLE: Record<TicketStall["kind"], string> = {
  silent: "Claude went quiet",
  slow: "A stage is taking far longer than usual",
  stopped: "Nothing is driving the pipeline",
};

function raiseCard(rt: Runtime, key: string, stall: TicketStall) {
  const { interactions, pipeline, agent, store } = rt;
  const old = state.cards.get(key);
  if (old) interactions.cancel(old);
  const { id, done } = interactions.askWithId({
    ticketKey: key,
    stage: stall.stage,
    kind: "decision",
    title: `${key} looks stuck — ${TITLE[stall.kind]}`,
    description: stall.detail,
    options: [
      {
        id: "retry",
        label: stall.kind === "stopped" ? "Resume the pipeline" : `Retry ${STAGE_LABELS[stall.stage].title}`,
        description: stall.kind === "stopped" ? "Start the loop again from where it is" : "Stop Claude and run the stage again from the start",
      },
      { id: "chat", label: "Ask Claude what is going on", description: "A message in the ticket's chat (or a new chat session)", variant: "outline" },
      { id: "wait", label: "Keep waiting", description: "Do not warn again for a while", variant: "outline" },
    ],
    recommended: stall.kind === "stopped" ? "retry" : "chat",
  });
  if (!id) return;
  state.cards.set(key, id);
  void done.then(async (res) => {
    if (state.cards.get(key) === id) state.cards.delete(key);
    if (!res || res.kind !== "decision") return;
    const s = getSettings();
    store.log(key, stall.stage, "user", `Stall: ${res.optionId}${res.note ? ` — ${res.note}` : ""}`);
    try {
      if (res.optionId === "retry") {
        store.updateTicket(key, (x) => (x.stall = undefined));
        if (stall.kind === "stopped") pipeline.resume(key, { manual: true });
        else if (agent.isRunning(key) && store.getTicket(key)?.agent.stage === "chat") await agent.interrupt(key);
        else await pipeline.rerunFrom(key, stall.stage);
      } else if (res.optionId === "chat") {
        const ask = `You seem stuck (${stall.detail}). What are you doing right now, and what is blocking you? If something is hanging, stop it and continue.${res.note ? `\n\n${res.note}` : ""}`;
        if (agent.isRunning(key)) agent.sendMessage(key, ask);
        else await pipeline.sendMessage(key, ask);
        state.snooze.set(`${key}:${stall.kind}`, Date.now() + s.pipeline.stallMinutes * 60_000);
      } else {
        state.snooze.set(`${key}:${stall.kind}`, Date.now() + 2 * s.pipeline.stallMinutes * 60_000);
      }
    } catch (e) {
      store.log(key, stall.stage, "error", `Stall action failed: ${(e as Error).message}`);
    }
  });
}

/** When the watchdog last looked (shown on the console page). */
export const watchdogStatus = () => ({ lastTickAt: state.lastTickAt, flagged: [...state.cards.keys()] });

/** A ticket whose estimated Claude cost passed its budget: one card, "keep going" doubles that ticket's budget. */
function checkBudget(rt: Runtime, t: Ticket, eur: number, limit: number) {
  const cards = (state.budgetCards ??= new Map());
  if (eur <= limit || cards.has(t.key)) return;
  if (t.budget?.alertedEur !== undefined && t.budget.alertedEur >= limit) return;
  rt.store.updateTicket(t.key, (x) => (x.budget = { ...x.budget, alertedAt: new Date().toISOString(), alertedEur: limit }));
  rt.store.log(t.key, t.currentStage, "error", `💶 Over budget — Claude has cost about €${eur.toFixed(2)} on this ticket (budget €${limit.toFixed(2)})`);
  const { id, done } = rt.interactions.askWithId({
    ticketKey: t.key,
    stage: t.currentStage,
    kind: "decision",
    title: `${t.key} passed its Claude budget — about €${eur.toFixed(2)} of €${limit.toFixed(2)}`,
    description: `Estimated on the subscription (seat €/week × this ticket's share of the weekly limit). Now at ${STAGE_LABELS[t.currentStage].title}.`,
    options: [
      { id: "continue", label: `Keep going (budget €${(limit * 2).toFixed(0)})` },
      { id: "stop", label: "Stop the pipeline", variant: "outline" },
    ],
    recommended: "continue",
  });
  if (!id) return;
  cards.set(t.key, id);
  void done.then(async (res) => {
    cards.delete(t.key);
    if (!res || res.kind !== "decision") return;
    if (res.optionId === "continue") rt.store.updateTicket(t.key, (x) => (x.budget = { ...x.budget, limitEur: limit * 2 }));
    else await rt.pipeline.cancel(t.key).catch(() => {});
  });
}

export function watchdogTick(rt: Runtime) {
  if (isPaused()) return;
  const now = Date.now();
  state.lastTickAt = new Date(now).toISOString();
  const s = getSettings();
  // Blocked tickets whose loop died (restart, crash) would never be checked again.
  try {
    rt.pipeline.ensureBlockedLoops?.("watchdog");
  } catch {
    // never let one ticket stop the tick
  }
  if (s.billing?.ticketBudgetEur > 0) {
    const basis = costBasis(s);
    if (basis.eurPerUnit !== null)
      for (const t of rt.store.listTickets()) {
        if (!(isClaudeWorking(t) || t.status === "running" || t.status === "waiting")) continue;
        const eur = ticketEur(t, basis);
        if (eur !== null) checkBudget(rt, t, eur, t.budget?.limitEur ?? s.billing.ticketBudgetEur);
      }
  }
  const tickets = rt.store.listTickets();
  const usual = usualDurations(tickets);
  for (const t of tickets) {
    let found: Detected | undefined;
    try {
      found = detect(rt, t, usual, now);
    } catch {
      continue;
    }
    const snoozed = found && (state.snooze.get(`${t.key}:${found.kind}`) ?? 0) > now;
    // Nothing drives it: resume it on our own (at most every AUTO_RESUME_EVERY); the card only if that did not hold.
    if (found?.kind === "stopped" && !snoozed) {
      const autoResumed = state.autoResumed ?? (state.autoResumed = new Map());
      const last = autoResumed.get(t.key) ?? 0;
      if (now - last >= AUTO_RESUME_EVERY) {
        autoResumed.set(t.key, now);
        state.stoppedSeen.delete(t.key);
        rt.store.log(t.key, found.stage, "info", `▶ Nothing was driving it (${found.detail}) — resuming the pipeline on its own`);
        rt.pipeline.resume(t.key);
        continue;
      }
    }
    if (found && !snoozed) {
      const { threshold, ...f } = found;
      const cardAt = Date.parse(f.since) + (f.kind === "stopped" ? 2 : CARD_FACTOR) * threshold;
      const due = now >= cardAt;
      if (t.stall?.kind === f.kind) {
        // Keep the detail fresh (minutes keep counting); at twice the threshold the mark becomes a card.
        const raise = due && !state.cards.has(t.key);
        if (t.stall.detail !== f.detail || raise)
          rt.store.updateTicket(t.key, (x) => {
            if (!x.stall) return;
            x.stall.detail = f.detail;
            if (raise) x.stall.cardAt = undefined;
          });
        if (raise) {
          rt.store.log(t.key, f.stage, "error", `⏸ Still stuck — ${f.detail} · asking you what to do`);
          raiseCard(rt, t.key, { ...f, detectedAt: t.stall.detectedAt });
        }
        continue;
      }
      const stall: TicketStall = { ...f, detectedAt: new Date(now).toISOString(), cardAt: due ? undefined : new Date(cardAt).toISOString() };
      rt.store.updateTicket(t.key, (x) => (x.stall = stall));
      rt.store.log(
        t.key,
        stall.stage,
        "error",
        `⏸ Looks stuck — ${stall.detail}${due ? "" : ` · a card asks you at ${new Date(cardAt).toTimeString().slice(0, 5)} if it is still stuck`}`,
      );
      if (due) raiseCard(rt, t.key, stall);
    } else if (t.stall && !found) {
      // Read before clearing: the store may hand out the same object it updates.
      const stage = t.stall.stage;
      rt.store.updateTicket(t.key, (x) => (x.stall = undefined));
      const card = state.cards.get(t.key);
      if (card) rt.interactions.cancel(card);
      state.cards.delete(t.key);
      rt.store.log(t.key, stage, "info", "▶ Moving again — stall cleared");
    }
  }
}

// The interval installed once in runtime.ts calls whatever version of the tick the latest code defines.
g.__ticketPilotWatchdogTick = watchdogTick;
