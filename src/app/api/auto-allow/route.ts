import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";
import { getSettings, updateSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ enabled: getSettings().claude.autoAllowAll });
}

/** Toggle "allow everything": persisted, broadcast to every open tab, and applied to cards already waiting. */
export async function POST(req: Request) {
  const { enabled } = (await req.json()) as { enabled: boolean };
  const s = getSettings();
  updateSettings({ claude: { ...s.claude, autoAllowAll: Boolean(enabled) } });
  const { store, interactions } = runtime();
  // Approve the tool-permission cards already waiting (questions, decisions and Jira comments stay).
  const waiting = enabled ? store.listInteractions({ pendingOnly: true }).filter((i) => i.kind === "permission" && !i.jiraComment) : [];
  for (const i of waiting) interactions.resolve(i.id, { kind: "permission", decision: "allow" });
  const approved = waiting.length;
  store.emit({ type: "auto-allow", enabled: Boolean(enabled) });
  return NextResponse.json({ enabled: Boolean(enabled), approved });
}
