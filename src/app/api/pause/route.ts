import { NextResponse } from "next/server";
import { runtime } from "@/server/runtime";
import { pauseState, savePauseState } from "@/server/pause";

export const dynamic = "force-dynamic";

/** The global stop switch (see server/pause.ts). */
export async function GET() {
  const rt = runtime();
  return NextResponse.json({ ...pauseState(), claude: rt.agent.activeKeys().length });
}

export async function POST(req: Request) {
  const { paused } = (await req.json()) as { paused?: boolean };
  const { pipeline, agent } = runtime();
  const cur = pauseState();
  if (paused && !cur.paused) {
    // Flag first: nothing new starts while the running work is being stopped.
    savePauseState({ paused: true, at: new Date().toISOString(), stopped: [] });
    const stopped = await pipeline.pauseAll();
    const p = pauseState();
    savePauseState({ ...p, stopped: [...new Set([...(p.stopped ?? []), ...stopped])] });
  } else if (paused === false && cur.paused) {
    const keys = cur.stopped ?? [];
    savePauseState({ paused: false, at: new Date().toISOString() });
    pipeline.resumeAll(keys);
  }
  return NextResponse.json({ ...pauseState(), claude: agent.activeKeys().length });
}
