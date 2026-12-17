import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { computePerformance, GRAINS, personTypes, RANGES, type Grain, type RangeId, type TeamOverrides } from "@/lib/performance";
import { typeCounts } from "@/lib/team-stats";
import { jiraConfigured, jiraMyself } from "@/server/clients/jira";
import { DATA_DIR, readJson, writeJsonAtomic } from "@/server/fsutil";
import { getSettings } from "@/server/settings";
import { teamStats } from "@/server/team-stats";

export const dynamic = "force-dynamic";

/** Manual corrections to who counts as the technical team. */
const TEAM_FILE = path.join(DATA_DIR, "performance-team.json");
const overrides = () => {
  const o = readJson<Partial<TeamOverrides>>(TEAM_FILE, {});
  return { include: o.include ?? [], exclude: o.exclude ?? [] };
};

const g = globalThis as typeof globalThis & { __ticketPilotMe?: { email: string; name: string } };

/** Display name of the Jira account in Settings (the tech owner name on the tickets), read once per process. */
async function me(): Promise<string | undefined> {
  const s = getSettings();
  if (!jiraConfigured(s)) return undefined;
  if (g.__ticketPilotMe?.email === s.jira.email) return g.__ticketPilotMe.name;
  try {
    const u = await jiraMyself(s);
    g.__ticketPilotMe = { email: s.jira.email, name: u.displayName };
    return u.displayName;
  } catch {
    return undefined;
  }
}

/** Tickets Ticket Pilot worked on: one folder per Jira key under data/tickets. */
function pilotKeys() {
  try {
    return new Set(fs.readdirSync(path.join(DATA_DIR, "tickets")).filter((k) => /^[A-Z]+-\d+$/.test(k)));
  } catch {
    return new Set<string>();
  }
}

/** One person's track record over the synced Jira history (the Team stats store), with the team alongside. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const settings = getSettings();
  const store = teamStats();
  store.ensureFresh();
  const all = store.all();
  const self = await me();
  const person = url.searchParams.get("person") || self || "";
  const range = (RANGES.some((r) => r.id === url.searchParams.get("range")) ? url.searchParams.get("range") : "90d") as RangeId;
  const grain = (GRAINS.some((x) => x.id === url.searchParams.get("grain")) ? url.searchParams.get("grain") : "month") as Grain;
  const typesParam = url.searchParams.get("types");
  // Default scope: the issue types this person works on, so everyone is compared on the same kind of work.
  const types = typesParam === null ? personTypes(all, person) : typesParam.split(",").filter(Boolean);
  return NextResponse.json({
    sync: { ...store.state, configured: jiraConfigured(settings), syncMinutes: settings.teamStats.syncMinutes, jql: settings.teamStats.jql },
    browseUrl: `${settings.jira.baseUrl.replace(/\/$/, "")}/browse/`,
    me: self,
    types: typeCounts(all),
    query: { person, range, grain, types },
    perf: all.length && person ? computePerformance(all, { person, range, grain, types, pilotKeys: pilotKeys(), team: overrides() }) : null,
  });
}

/** `{ name, tech }`: true = always technical, false = never, null = back to the rule. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { name?: string; tech?: boolean | null };
  if (!body.name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  const o = overrides();
  o.include = o.include.filter((n) => n !== body.name);
  o.exclude = o.exclude.filter((n) => n !== body.name);
  if (body.tech === true) o.include.push(body.name);
  if (body.tech === false) o.exclude.push(body.name);
  writeJsonAtomic(TEAM_FILE, o);
  return NextResponse.json({ ok: true, overrides: o });
}
