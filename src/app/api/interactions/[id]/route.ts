import { NextResponse } from "next/server";
import type { InteractionResolution } from "@/lib/types";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const resolution = (await req.json()) as InteractionResolution;
  try {
    return NextResponse.json({ interaction: runtime().interactions.resolve(id, resolution) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
