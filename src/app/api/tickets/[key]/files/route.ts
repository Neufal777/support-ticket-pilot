import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { listArtefacts, resolveArtefact } from "@/server/attachments";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

/** The ticket's artefact files (`?path=` downloads one; only inside the ticket's artefact folder of its worktree). */
export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const t = runtime().store.getTicket(key);
  if (!t) return NextResponse.json({ error: "Unknown ticket" }, { status: 404 });
  const rel = new URL(req.url).searchParams.get("path");
  if (!rel) return NextResponse.json({ files: listArtefacts(t, 200) });
  const abs = resolveArtefact(t, rel);
  if (!abs) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new Response(new Uint8Array(fs.readFileSync(abs)), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${path.basename(abs).replace(/"/g, "")}"`,
      "Cache-Control": "no-store",
    },
  });
}
