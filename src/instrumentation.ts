export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Boot the orchestrator so waiting tickets (Codex, merge, deploy, verify) resume after a restart.
    const { runtime } = await import("./server/runtime");
    runtime();
  }
}
