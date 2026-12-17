import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

/** Interaction history for the metrics page (the live feed only carries pending ones). */
export async function GET() {
  const { store } = runtime();
  return NextResponse.json({
    interactions: store.listInteractions().map((i) => ({
      id: i.id,
      title: i.title,
      ticketKey: i.ticketKey,
      kind: i.kind,
      stage: i.stage,
      status: i.status,
      createdAt: i.createdAt,
      resolvedAt: i.resolvedAt,
    })),
  });
}
