import { NextResponse } from "next/server";
import { PERIOD_IDS, pilotReport, type PeriodId } from "@/server/pilot-report";

export const dynamic = "force-dynamic";

/** Ticket Pilot's own numbers for a period (?period=week|lastweek|month|all, default week). See src/server/pilot-report.ts. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams.get("period");
  const period = (PERIOD_IDS as string[]).includes(p ?? "") ? (p as PeriodId) : "week";
  return NextResponse.json(pilotReport(period));
}
