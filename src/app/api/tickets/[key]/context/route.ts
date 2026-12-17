import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

/** The ticket's connections with every platform task (left out of the ticket the browser gets live). */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const { store } = runtime();
  const ticket = store.getTicket(key);
  if (!ticket) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ context: store.getContext(key), contextAt: ticket.contextAt });
}
