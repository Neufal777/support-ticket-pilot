import { jiraConfigured, jiraMyself } from "./clients/jira";
import { getSettings } from "./settings";

const g = globalThis as typeof globalThis & { __ticketPilotFlowMe?: { name?: string; at: number } };

/** Display name of the Jira user the dashboard runs as ("Only me"). Cached an hour, a failure 5 minutes. */
export async function myJiraName(): Promise<string | undefined> {
  const hit = g.__ticketPilotFlowMe;
  if (hit && Date.now() - hit.at < (hit.name ? 3_600_000 : 300_000)) return hit.name;
  const s = getSettings();
  if (!jiraConfigured(s)) return undefined;
  const name = await jiraMyself(s)
    .then((m) => m.displayName)
    .catch(() => undefined);
  g.__ticketPilotFlowMe = { name, at: Date.now() };
  return name;
}
