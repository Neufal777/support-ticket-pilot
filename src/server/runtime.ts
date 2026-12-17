import { AgentRunner } from "./agent";
import { Interactions } from "./interactions";
import { Pipeline } from "./pipeline";
import { Store } from "./store";
import { TriageDesk } from "./triage";
import { watchActivity, watchdogTick } from "./watchdog";

export interface Runtime {
  store: Store;
  interactions: Interactions;
  agent: AgentRunner;
  pipeline: Pipeline;
  triage: TriageDesk;
}

const g = globalThis as typeof globalThis & {
  __ticketPilot?: Runtime;
  __ticketPilotEditableCards?: boolean;
  __ticketPilotAttachCards?: boolean;
  __ticketPilotMemberNotices?: boolean;
  __ticketPilotSkippedNotices?: boolean;
  __ticketPilotProactiveInstalled?: boolean;
  __ticketPilotFollowUpInstalled?: boolean;
  __ticketPilotChatAt?: boolean;
  __ticketPilotIgnoredPurged?: boolean;
  __ticketPilotBaseSync?: ReturnType<typeof setInterval>;
  __ticketPilotWatchdogTimer?: ReturnType<typeof setInterval>;
  __ticketPilotWatchdogTick?: (rt: Runtime) => void;
};

/** One orchestrator per server process; survives Next.js dev hot reloads. */
export function runtime(): Runtime {
  if (!g.__ticketPilot) {
    const store = new Store();
    const interactions = new Interactions(store);
    const agent = new AgentRunner(store, interactions);
    const pipeline = new Pipeline(store, interactions, agent);
    const triage = new TriageDesk(store, agent);
    g.__ticketPilot = { store, interactions, agent, pipeline, triage };
    pipeline.boot();
    triage.boot();
  }
  // Added after the process started (dev hot reload): attach the triage desk to the running
  // orchestrator with its own Claude runner, without interrupting sessions in progress.
  if (!g.__ticketPilot.triage) {
    const { store, interactions } = g.__ticketPilot;
    g.__ticketPilot.triage = new TriageDesk(store, new AgentRunner(store, interactions));
    g.__ticketPilot.triage.boot();
  }
  // Dev hot reload of pipeline.ts / triage.ts / prompts.ts: the running orchestrator keeps its state and
  // loops in progress, but its methods come from the edited code from now on.
  const { pipeline, triage, agent, store, interactions } = g.__ticketPilot;
  if (Object.getPrototypeOf(pipeline) !== Pipeline.prototype) Object.setPrototypeOf(pipeline, Pipeline.prototype);
  if (Object.getPrototypeOf(store) !== Store.prototype) Object.setPrototypeOf(store, Store.prototype);
  if (Object.getPrototypeOf(interactions) !== Interactions.prototype) Object.setPrototypeOf(interactions, Interactions.prototype);
  if (Object.getPrototypeOf(triage) !== TriageDesk.prototype) Object.setPrototypeOf(triage, TriageDesk.prototype);
  // Both Claude runners (pipeline + triage desk): new sessions start with the edited run() and its hooks.
  for (const a of [agent, (triage as unknown as { agent?: AgentRunner }).agent])
    if (a && Object.getPrototypeOf(a) !== AgentRunner.prototype) Object.setPrototypeOf(a, AgentRunner.prototype);
  // "Ignore" used to only hide cards (ignoredAt): delete the ones this running process still holds (the store's load()
  // purges them from SQLite on a restart).
  if (!g.__ticketPilotIgnoredPurged) {
    g.__ticketPilotIgnoredPurged = true;
    store.deleteInteractions(store.listInteractions().filter((i) => (i as { ignoredAt?: string }).ignoredAt).map((i) => i.id));
  }
  // Keep up with master: every 5 minutes fetch it, pull the main checkout and fix open PRs it conflicts with.
  if (!g.__ticketPilotBaseSync) {
    g.__ticketPilotBaseSync = setInterval(() => void g.__ticketPilot?.pipeline.syncBase(), 5 * 60_000);
    g.__ticketPilotBaseSync.unref?.();
    setTimeout(() => void g.__ticketPilot?.pipeline.syncBase(), 5_000).unref?.();
  }
  // Watchdog: every minute, flag tickets that should be moving but are not (always the latest tick code).
  watchActivity(g.__ticketPilot);
  g.__ticketPilotWatchdogTick = watchdogTick;
  if (!g.__ticketPilotWatchdogTimer) {
    g.__ticketPilotWatchdogTimer = setInterval(() => {
      const rt = g.__ticketPilot;
      if (rt) g.__ticketPilotWatchdogTick?.(rt);
    }, 60_000);
    g.__ticketPilotWatchdogTimer.unref?.();
  }
  // Reauth follow-up: re-reads Jira + the newest platform tasks every few minutes and wakes the tickets whose customer
  // re-authenticated. It used to start only once someone opened the Follow-up page (module loaded lazily: it imports
  // this file).
  if (!g.__ticketPilotFollowUpInstalled) {
    g.__ticketPilotFollowUpInstalled = true;
    void import("./follow-up").then((m) => m.followUp().ensureFresh());
  }
  // Proactive hunt: the weekday-morning check (module loaded lazily: it imports this file).
  if (!g.__ticketPilotProactiveInstalled) {
    g.__ticketPilotProactiveInstalled = true;
    void import("./proactive").then((m) => m.installProactive());
  }
  // Tickets already worked in chat show as a follow-up straight away.
  if (!g.__ticketPilotChatAt) {
    g.__ticketPilotChatAt = true;
    pipeline.backfillChatAt();
  }
  // "Not now" clicked before it was remembered: read it from the card history once.
  if (!g.__ticketPilotSkippedNotices) {
    g.__ticketPilotSkippedNotices = true;
    pipeline.backfillSkippedNotices();
  }
  // Comment cards already waiting get the editable format once.
  if (!g.__ticketPilotEditableCards) {
    g.__ticketPilotEditableCards = true;
    pipeline.refreshNoticeCards();
  }
  // …and once more to carry the files they can attach.
  if (!g.__ticketPilotAttachCards) {
    g.__ticketPilotAttachCards = true;
    pipeline.refreshNoticeCards();
  }
  // Joint-ticket comment cards closed when a Claude run on the main ticket ended: bring them back once.
  if (!g.__ticketPilotMemberNotices) {
    g.__ticketPilotMemberNotices = true;
    pipeline.restoreMemberNotices();
  }
  return g.__ticketPilot;
}
