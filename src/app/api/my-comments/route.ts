import { NextResponse } from "next/server";
import { jiraConfigured } from "@/server/clients/jira";
import { myComments } from "@/server/my-comments";
import { runtime } from "@/server/runtime";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

/** Every comment you posted on Jira, newest first. Starts a refresh when one is due. */
export async function GET() {
  const store = myComments();
  store.ensureFresh();
  // Tickets the dashboard follows: link the comment to its page there.
  const onDashboard = runtime()
    .store.listTickets()
    .map((t) => t.key);
  return NextResponse.json({ state: store.state, configured: jiraConfigured(getSettings()), onDashboard, comments: store.list() });
}

/** Re-read Jira now. */
export async function POST() {
  const store = myComments();
  if (store.state.running) return NextResponse.json({ ok: false, message: "Already reading Jira" }, { status: 409 });
  void store.sync();
  return NextResponse.json({ ok: true });
}
