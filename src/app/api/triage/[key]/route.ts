import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

/** { action: "retry" } · { action: "set-fields", values: { fieldId: value } } then retries Backlog. */
export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const { triage } = runtime();
  const body = (await req.json()) as { action: "retry" | "set-fields"; values?: Record<string, string> };
  try {
    if (body.action === "retry") triage.retry(key);
    else if (body.action === "set-fields") await triage.setFieldsAndContinue(key, body.values ?? {});
    else throw new Error("Unknown action");
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 400 });
  }
}
