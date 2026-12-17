import fs from "node:fs";
import path from "node:path";

/**
 * The global stop switch: while paused, no Claude session starts, no pipeline loop runs and the background timers
 * (Jira polling, master sync, watchdog, follow-up, triage, proactive hunt) skip their turn. The web app keeps working,
 * so everything can still be read. Kept on disk so a server restart stays paused.
 */

export type PauseState = {
  paused: boolean;
  /** When it was paused / resumed. */
  at?: string;
  /** Tickets whose pipeline was running or waiting when it was paused: they resume when it is switched back on. */
  stopped?: string[];
};

const FILE = path.join(process.cwd(), "data", "pause.json");
const g = globalThis as typeof globalThis & { __ticketPilotPause?: PauseState };

export function pauseState(): PauseState {
  if (!g.__ticketPilotPause) {
    try {
      g.__ticketPilotPause = JSON.parse(fs.readFileSync(FILE, "utf8")) as PauseState;
    } catch {
      g.__ticketPilotPause = { paused: false };
    }
  }
  return g.__ticketPilotPause;
}

export const isPaused = () => pauseState().paused;

export function savePauseState(p: PauseState) {
  g.__ticketPilotPause = p;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(p, null, 2));
}

export class PausedError extends Error {
  constructor() {
    super("Ticket Pilot is paused — switch it back on from the home page");
  }
}
