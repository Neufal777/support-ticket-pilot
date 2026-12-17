import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";
import { publicTicket } from "@/server/store";
import { project } from "@/server/project";

export const dynamic = "force-dynamic";

export async function GET() {
  const { store } = runtime();
  return NextResponse.json({
    tickets: store.listTickets().map(publicTicket),
    interactions: store.listInteractions({ pendingOnly: true }),
  });
}

export async function POST(req: Request) {
  const { pipeline } = runtime();
  const body = (await req.json()) as { keys?: string; group?: string };
  // A joint ticket: free text with the tickets and how to work them, one run for all of them.
  if (typeof body.group === "string") {
    try {
      const { ticket, ignored } = await pipeline.startGroup(body.group);
      return NextResponse.json({ tickets: [publicTicket(ticket)], ignored });
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 400 });
    }
  }
  const keys = [...new Set((body.keys ?? "").toUpperCase().match(/[A-Z][A-Z0-9]+-\d+/g) ?? [])];
  if (!keys.length) return NextResponse.json({ error: `No ticket keys found (expected e.g. ${project().jira.keyExample})` }, { status: 400 });
  const tickets = keys.map((k) => publicTicket(pipeline.start(k)));
  return NextResponse.json({ tickets });
}
