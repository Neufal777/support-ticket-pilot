import { randomUUID } from "node:crypto";
import type { Interaction, InteractionResolution } from "@/lib/types";
import type { Store } from "./store";

type Waiter = (r: InteractionResolution | null) => void;

/**
 * Everything Claude (or the pipeline) needs the human for becomes an Interaction:
 * it is persisted, pushed to the browser over SSE, and the caller awaits its resolution.
 */
export class Interactions {
  private waiters = new Map<string, Waiter>();

  constructor(private store: Store) {
    // Promises do not survive a restart: anything still pending from a previous
    // process can never be answered, so close it.
    for (const i of store.listInteractions({ pendingOnly: true })) {
      store.putInteraction({ ...i, status: "cancelled", resolvedAt: new Date().toISOString() });
    }
  }

  /** Like `ask`, but also hands back the new interaction's id (to replace or cancel the card later). */
  askWithId(data: Omit<Interaction, "id" | "status" | "createdAt">, signal?: AbortSignal) {
    const before = new Set(this.store.listInteractions({ pendingOnly: true }).map((i) => i.id));
    const done = this.ask(data, signal);
    const id = this.store.listInteractions({ pendingOnly: true }).find((i) => !before.has(i.id))?.id;
    return { id, done };
  }

  ask(
    data: Omit<Interaction, "id" | "status" | "createdAt">,
    signal?: AbortSignal,
  ): Promise<InteractionResolution | null> {
    const interaction: Interaction = {
      ...data,
      id: randomUUID(),
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.store.putInteraction(interaction);
    return new Promise((resolve) => {
      this.waiters.set(interaction.id, resolve);
      signal?.addEventListener("abort", () => this.cancel(interaction.id), { once: true });
    });
  }

  resolve(id: string, resolution: InteractionResolution): Interaction {
    const i = this.store.getInteraction(id);
    if (!i) throw new Error("Interaction not found");
    if (i.status !== "pending") throw new Error("Interaction already closed");
    const updated: Interaction = { ...i, status: "resolved", resolution, resolvedAt: new Date().toISOString() };
    this.store.putInteraction(updated);
    const w = this.waiters.get(id);
    this.waiters.delete(id);
    w?.(resolution);
    return updated;
  }

  cancel(id: string) {
    const i = this.store.getInteraction(id);
    if (!i || i.status !== "pending") return;
    this.store.putInteraction({ ...i, status: "cancelled", resolvedAt: new Date().toISOString() });
    const w = this.waiters.get(id);
    this.waiters.delete(id);
    w?.(null);
  }

  /**
   * "Ignore" deletes pending cards for good: gone from "Needs you", the ticket page and the database, never shown again.
   * Nothing is answered (an answer or a cancel can stop a pipeline or skip a stage), so whatever waited on the card
   * stays where it is; the ticket log records it.
   */
  ignore(ids: string[]): number {
    const gone = ids.map((id) => this.store.getInteraction(id)).filter((i): i is Interaction => i?.status === "pending");
    for (const i of gone) {
      this.waiters.delete(i.id);
      this.store.log(i.ticketKey, i.stage, "info", `🗑️ Card ignored and deleted: ${i.title}`);
    }
    this.store.deleteInteractions(gone.map((i) => i.id));
    return gone.length;
  }

  cancelForTicket(ticketKey: string) {
    for (const i of this.store.listInteractions({ ticketKey, pendingOnly: true })) this.cancel(i.id);
  }
}
