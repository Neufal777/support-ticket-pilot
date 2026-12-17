import { NextResponse } from "next/server";
import { costBasis, ticketEur, usageUnits } from "@/server/cost";
import { runtime } from "@/server/runtime";
import { updateSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

/**
 * Estimated Claude cost in € per ticket on the subscription (see src/server/cost.ts for the model).
 * { basis, tickets: { [key]: { eur, units, activeMs } } }
 */
export async function GET() {
  const basis = costBasis();
  const tickets = Object.fromEntries(
    runtime()
      .store.listTickets()
      .map((t) => [t.key, { eur: ticketEur(t, basis), units: usageUnits(t.agent.usage), activeMs: t.agent.usage?.activeMs ?? 0 }]),
  );
  return NextResponse.json({ basis, tickets });
}

/** { weeklyUsedPct } — the number from claude.ai → Settings → Usage, typed in the dashboard. */
export async function POST(req: Request) {
  const body = (await req.json()) as { weeklyUsedPct?: number; seatEurPerMonth?: number };
  const pct = Number(body.weeklyUsedPct);
  const patch: Record<string, unknown> = {};
  if (Number.isFinite(pct) && pct >= 0 && pct <= 100) Object.assign(patch, { weeklyUsedPct: pct, weeklyUsedAt: new Date().toISOString() });
  if (Number.isFinite(Number(body.seatEurPerMonth)) && Number(body.seatEurPerMonth) >= 0) patch.seatEurPerMonth = Number(body.seatEurPerMonth);
  updateSettings({ billing: patch } as never);
  return NextResponse.json({ basis: costBasis() });
}
