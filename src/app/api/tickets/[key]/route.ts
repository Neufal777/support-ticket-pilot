import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";
import { publicTicket } from "@/server/store";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const { store } = runtime();
  const ticket = store.getTicket(key);
  if (!ticket) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ticket: publicTicket(ticket), interactions: store.listInteractions({ ticketKey: key }).slice(-200) });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  await runtime().pipeline.remove(key);
  return NextResponse.json({ ok: true });
}
