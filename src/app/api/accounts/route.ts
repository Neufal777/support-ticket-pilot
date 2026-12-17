import { NextResponse } from "next/server";
import { ACCOUNT_PERIODS, accounts, type AccountPeriod, type AccountView } from "@/server/accounts";

export const dynamic = "force-dynamic";

/**
 * Everything per client or per bank / driver.
 * ?view=client|bank&id=<client or bank>&period=week|month|quarter|year&all=1 (every issue type, not only the profile's support issue type)
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const view: AccountView = url.searchParams.get("view") === "bank" ? "bank" : "client";
  const p = url.searchParams.get("period");
  const period = (ACCOUNT_PERIODS.some((x) => x.id === p) ? p : "month") as AccountPeriod;
  const all = url.searchParams.get("all") === "1";
  const id = url.searchParams.get("id") || undefined;
  try {
    return NextResponse.json(accounts({ view, period, all, id }));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
