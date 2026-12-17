import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

/**
 * { action: "ignore", ids }
 * Deletes pending cards for good without answering them: they are never shown again.
 */
export async function POST(req: Request) {
  const b = (await req.json()) as { action?: string; ids?: unknown };
  if (b.action !== "ignore" || !Array.isArray(b.ids)) {
    return NextResponse.json({ error: "Expected { action: 'ignore', ids: string[] }" }, { status: 400 });
  }
  const ids = b.ids.filter((x): x is string => typeof x === "string");
  return NextResponse.json({ deleted: runtime().interactions.ignore(ids) });
}
