import { NextResponse } from "next/server";
import { computeTeamStats, PERIODS, typeCounts, type Period } from "@/lib/team-stats";
import { jiraConfigured } from "@/server/clients/jira";
import { getSettings } from "@/server/settings";
import { teamStats } from "@/server/team-stats";

export const dynamic = "force-dynamic";

/** Team stats over the synced Jira history. Starts a sync when one is due. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const settings = getSettings();
  const store = teamStats();
  store.ensureFresh();
  const all = store.all();
  const period = (PERIODS.some((p) => p.id === url.searchParams.get("period")) ? url.searchParams.get("period") : "month") as Period;
  const typesParam = url.searchParams.get("types");
  const types = typesParam === null ? settings.teamStats.defaultTypes : typesParam.split(",").filter(Boolean);
  const owner = url.searchParams.get("owner") || undefined;
  const compare = url.searchParams.getAll("compare").filter(Boolean).slice(0, 2);
  return NextResponse.json({
    sync: { ...store.state, configured: jiraConfigured(settings), syncMinutes: settings.teamStats.syncMinutes },
    browseUrl: `${settings.jira.baseUrl.replace(/\/$/, "")}/browse/`,
    types: typeCounts(all),
    query: { period, types, owner, compare },
    stats: all.length ? computeTeamStats(all, { period, types, owner, compare }) : null,
  });
}

/** Sync now: `{ full: true }` re-reads the whole history, otherwise only what changed. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { full?: boolean };
  const store = teamStats();
  if (store.state.running) return NextResponse.json({ ok: false, message: "A sync is already running" }, { status: 409 });
  void store.sync(body.full || !store.state.fullAt ? "full" : "incremental");
  return NextResponse.json({ ok: true });
}
