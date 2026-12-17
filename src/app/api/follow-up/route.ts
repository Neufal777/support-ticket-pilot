import { NextResponse } from "next/server";
import { getSettings } from "@/server/settings";
import { followUp } from "@/server/follow-up";
import { platformProfile } from "@/server/clients/platform";

export const dynamic = "force-dynamic";

/** Pending reauths. Starts a check when one is due. */
export async function GET(req: Request) {
  const desk = followUp();
  desk.ensureFresh();
  const s = getSettings();
  // The header badge only needs one number.
  if (new URL(req.url).searchParams.has("summary")) return NextResponse.json({ reauthenticated: desk.state.reauths.filter((r) => r.reauthenticated).length });
  return NextResponse.json({ ...desk.state, checkMinutes: s.followUp.checkMinutes, browseUrl: `${s.jira.baseUrl.replace(/\/$/, "")}/browse/`, platform: platformProfile()?.label });
}

/** Check now. */
export async function POST() {
  const desk = followUp();
  if (desk.state.checking) return NextResponse.json({ ok: false, message: "A check is already running" }, { status: 409 });
  void desk.check();
  return NextResponse.json({ ok: true });
}
