import { NextResponse } from "next/server";
import { forecast, setFlowNaming, HEAT_PERIODS, heatmap, heatTickets, WINDOW_WEEKS, type HeatPeriod, type HeatQuery, type HeatRows, type Scope, type Who } from "@/lib/flow";
import { typeCounts } from "@/lib/team-stats";
import { jiraConfigured } from "@/server/clients/jira";
import { myJiraName } from "@/server/flow";
import { getSettings } from "@/server/settings";
import { project } from "@/server/project";
import { teamStats } from "@/server/team-stats";

export const dynamic = "force-dynamic";

const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

/**
 * Backlog forecast (Monte Carlo) and where tickets come from, over the synced Jira history.
 * With `row` and `col` it returns only the tickets behind that heatmap cell.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const p = url.searchParams;
  const settings = getSettings();
  const pr = project();
  setFlowNaming({ noiseWords: pr.naming.noiseWords, stemSuffixes: pr.naming.stemSuffixes, waitingOnOthers: pr.jira.statuses.waitingOnOthers });
  const store = teamStats();
  store.ensureFresh();
  const all = store.all();

  const typesParam = p.get("types");
  const types = typesParam === null ? settings.teamStats.defaultTypes : typesParam.split(",").filter(Boolean);
  const who = pick<Who>(p.get("who"), ["team", "me"], "team");
  const me = await myJiraName();
  const scope = pick<Scope>(p.get("scope"), ["all", "actionable"], "all");
  const weeks = WINDOW_WEEKS.find((w) => String(w) === p.get("weeks")) ?? 8;
  const rows = pick<HeatRows>(p.get("rows"), ["bank", "client"], "bank");
  const period = pick<HeatPeriod>(
    p.get("period"),
    HEAT_PERIODS.map((x) => x.id),
    "quarter",
  );
  const heatQuery: HeatQuery = { types, who, me, rows, period };

  const row = p.get("row");
  const col = p.get("col");
  if (row !== null && col !== null) return NextResponse.json({ tickets: heatTickets(all, heatQuery, row, col) });

  return NextResponse.json({
    sync: { ...store.state, configured: jiraConfigured(settings), syncMinutes: settings.teamStats.syncMinutes },
    browseUrl: `${settings.jira.baseUrl.replace(/\/$/, "")}/browse/`,
    me: me ?? null,
    types: typeCounts(all),
    query: { types, who, scope, weeks, rows, period },
    forecast: all.length ? forecast(all, { types, who, me, scope, weeks }) : null,
    heatmap: all.length ? heatmap(all, heatQuery) : null,
  });
}
