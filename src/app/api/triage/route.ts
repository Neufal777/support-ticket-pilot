import { NextResponse } from "next/server";
import { jiraConfigured } from "@/server/clients/jira";
import { runtime } from "@/server/runtime";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  const { triage } = runtime();
  const s = getSettings();
  return NextResponse.json({ items: triage.list(), lastPolledAt: triage.lastPolledAt(), jiraReady: jiraConfigured(s), everyMinutes: s.jira.newPollMinutes });
}

/** { action: "start", keys } starts triages · { action: "poll" } looks for NEW tickets now. */
export async function POST(req: Request) {
  const { triage } = runtime();
  const body = (await req.json()) as { action: "start" | "poll"; keys?: string[] };
  if (body.action === "poll") {
    await triage.poll(true);
    return NextResponse.json({ items: triage.list(), lastPolledAt: triage.lastPolledAt() });
  }
  if (body.action === "start") return NextResponse.json({ started: triage.start(body.keys ?? []) });
  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
