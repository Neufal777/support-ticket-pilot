import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return NextResponse.json({ log: runtime().store.readLog(key) });
}
