import { NextResponse } from "next/server";
import { jiraConfigured } from "@/server/clients/jira";
import { queueMe, readQueue, startTicket } from "@/server/queue";
import { runtime } from "@/server/runtime";
import { getSettings } from "@/server/settings";
import { ticketKeys } from "@/lib/types";

export const dynamic = "force-dynamic";

/** The first tickets of Ready to do and Backlog (board order). `?refresh` skips the one-minute cache. */
export async function GET(req: Request) {
  if (!jiraConfigured(getSettings())) return NextResponse.json({ configured: false, columns: [], onDashboard: {} });
  // The other tickets of a joint ticket count as on the dashboard: that run covers them.
  const onDashboard = Object.fromEntries(runtime().store.listTickets().flatMap((t) => ticketKeys(t).map((k) => [k, t.status])));
  try {
    const [columns, me] = await Promise.all([readQueue({ force: new URL(req.url).searchParams.has("refresh") }), queueMe()]);
    return NextResponse.json({ configured: true, columns, onDashboard, me });
  } catch (e) {
    return NextResponse.json({ configured: true, columns: [], onDashboard, error: (e as Error).message }, { status: 502 });
  }
}

/** "Empezar": assign it to me, tech owner me, In Progress, and start working on it. */
export async function POST(req: Request) {
  const { key } = (await req.json()) as { key?: string };
  if (!key || !/^[A-Z][A-Z0-9]+-\d+$/.test(key)) return NextResponse.json({ error: "Bad ticket key" }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...(await startTicket(key)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
