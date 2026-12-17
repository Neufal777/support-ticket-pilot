import { NextResponse } from "next/server";
import { recentActivity } from "@/server/console";
import { runtime } from "@/server/runtime";
import { watchdogStatus } from "@/server/watchdog";

export const dynamic = "force-dynamic";

/** The recent activity of every ticket, for the console's backfill; the live part comes from /api/events. */
export async function GET(req: Request) {
  const limit = Math.min(Number(new URL(req.url).searchParams.get("limit")) || 600, 3000);
  runtime();
  return NextResponse.json({ entries: recentActivity(limit), watchdog: watchdogStatus() });
}
