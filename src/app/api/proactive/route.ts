import { NextResponse } from "next/server";
import { dismissItem, installProactive, openTicket, proactiveState, runHunt, updateItem, verifyAll, verifyLatest } from "@/server/proactive";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function GET() {
  runtime();
  installProactive();
  return NextResponse.json(proactiveState());
}

/**
 * { action: "hunt" } · { action: "recheck-all" } · { action: "recheck", id } · { action: "open", id } · { action: "dismiss", id, note } ·
 * { action: "update", id, title?, description?, labels?, incidentType?, bankSca?, bank? }
 */
export async function POST(req: Request) {
  const b = (await req.json()) as { action: string; id?: string; note?: string } & Record<string, unknown>;
  try {
    if (b.action === "hunt") return NextResponse.json(await runHunt("manual"));
    if (b.action === "recheck-all") {
      void verifyAll();
      return NextResponse.json({ started: true, message: "Checking the latest run of every affected credential" });
    }
    if (b.action === "recheck" && b.id) return NextResponse.json({ item: await verifyLatest(b.id) });
    if (!b.id) throw new Error("Missing id");
    if (b.action === "open") return NextResponse.json({ item: await openTicket(b.id) });
    if (b.action === "dismiss") return NextResponse.json({ item: dismissItem(b.id, b.note) });
    if (b.action === "update") {
      const pick = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : undefined);
      const labels = Array.isArray(b.labels) ? (b.labels as unknown[]).map(String).map((x) => x.trim().replace(/\s+/g, "-")).filter(Boolean) : undefined;
      return NextResponse.json({
        item: updateItem(b.id, { title: pick("title"), description: pick("description"), incidentType: pick("incidentType"), bankSca: pick("bankSca"), bank: pick("bank"), ...(labels ? { labels } : {}) }),
      });
    }
    throw new Error("Unknown action");
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
