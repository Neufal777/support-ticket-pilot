import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { webhookUpdate, jiraConfigured } from "@/server/clients/jira";
import { runtime } from "@/server/runtime";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

const g = globalThis as typeof globalThis & { __ticketPilotWebhook?: { at: string; event?: string; key?: string } };

const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** When the last webhook arrived — shown in Settings so you can tell it is wired up. */
export async function GET() {
  return NextResponse.json({ last: g.__ticketPilotWebhook ?? null });
}

/**
 * Jira webhook (Issue updated, Comment created/updated). Configure it in Jira → System → Webhooks
 * with this URL including ?secret=…; Jira Cloud must reach it over public HTTPS.
 */
export async function POST(req: Request) {
  const s = getSettings();
  const secret = new URL(req.url).searchParams.get("secret") ?? "";
  if (!s.jira.webhookSecret || !sameSecret(secret, s.jira.webhookSecret)) return NextResponse.json({ error: "Bad secret" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as Parameters<typeof webhookUpdate>[0] & { webhookEvent?: string };
  const { key, update } = webhookUpdate(body);
  g.__ticketPilotWebhook = { at: new Date().toISOString(), event: body.webhookEvent, key };
  const { store, pipeline } = runtime();
  if (!key || !store.getTicket(key)) return NextResponse.json({ ok: true, ignored: true });

  // With a token, re-read the whole ticket (the payload is only a hint); otherwise use what the webhook carries.
  if (jiraConfigured(s)) void pipeline.syncJira(key);
  else pipeline.applyJiraUpdate(key, update);
  return NextResponse.json({ ok: true });
}
