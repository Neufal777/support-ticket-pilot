import { NextResponse } from "next/server";
import { STAGES, type StageId } from "@/lib/types";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

type Body =
  | { action: "cancel" | "resume" | "merge" | "force-refresh" | "interrupt" | "sync" | "sync-jira" | "jira-read" | "triage-reply" | "discard-notice" | "hold" }
  | { action: "rerun" | "skip"; stage: StageId }
  | { action: "message"; text: string }
  | { action: "flags"; proactive?: boolean | null; loginError?: boolean | null }
  | { action: "reopen"; note?: string }
  | { action: "ship"; title?: string; body?: string; note?: string }
  | { action: "notify-customer"; text: string; mentions: string[]; transitionTo?: string; kind?: "verified" | "blocked" | "reauth" | "reply" | "monitoring" };

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const { pipeline, agent, store } = runtime();
  if (!store.getTicket(key)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await req.json()) as Body;
  try {
    switch (body.action) {
      case "cancel":
        await pipeline.cancel(key);
        break;
      case "resume":
        pipeline.resume(key, { manual: true });
        break;
      case "sync":
        pipeline.sync(key);
        break;
      case "sync-jira":
        void pipeline.syncJira(key, { viaClaude: true });
        break;
      case "jira-read":
        pipeline.markJiraRead(key);
        break;
      case "triage-reply":
        await pipeline.replyFromTriage(key);
        break;
      case "discard-notice":
        pipeline.discardNotice(key);
        break;
      case "flags":
        pipeline.setFlags(key, { proactive: body.proactive, loginError: body.loginError });
        break;
      case "interrupt":
        await agent.interrupt(key);
        break;
      case "merge":
        return NextResponse.json(await pipeline.merge(key));
      case "force-refresh":
        await pipeline.forceProductionRefresh(key);
        break;
      case "rerun":
        if (!STAGES.includes(body.stage)) throw new Error("Unknown stage");
        await pipeline.rerunFrom(key, body.stage);
        break;
      case "skip":
        if (!STAGES.includes(body.stage)) throw new Error("Unknown stage");
        await pipeline.skip(key, body.stage);
        break;
      case "notify-customer":
        pipeline.notifyCustomer(key, { text: body.text ?? "", mentions: body.mentions ?? [], transitionTo: body.transitionTo, kind: body.kind });
        break;
      case "hold":
        pipeline.hold(key);
        break;
      case "ship":
        await pipeline.ship(key, { title: body.title, body: body.body, note: body.note });
        break;
      case "reopen":
        await pipeline.reopen(key, body.note ?? "");
        break;
      case "message":
        if (!body.text?.trim()) throw new Error("Empty message");
        return NextResponse.json({ status: await pipeline.sendMessage(key, body.text.trim()) });
      default:
        throw new Error("Unknown action");
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
