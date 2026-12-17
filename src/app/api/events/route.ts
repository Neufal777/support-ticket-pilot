import type { LiveEvent } from "@/lib/types";
import { codeVersion } from "@/server/code-version";
import { runtime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { store } = runtime();
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (e: LiveEvent | { type: "ping"; v?: string }) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          cleanup();
        }
      };
      const onEvent = (e: LiveEvent) => send(e);
      store.bus.on("event", onEvent);
      // Every ping carries the code version, so a tab running older code notices and reloads.
      const ping = setInterval(() => send({ type: "ping", v: codeVersion() }), 15_000);
      cleanup = () => {
        clearInterval(ping);
        store.bus.off("event", onEvent);
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
      send({ type: "ping", v: codeVersion() });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" },
  });
}
