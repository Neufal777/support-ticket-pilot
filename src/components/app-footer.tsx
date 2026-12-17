"use client";

import { isClaudeWorking } from "@/lib/types";
import { useProject } from "@/lib/use-project";
import { useLive } from "./live-provider";
import { Sq } from "./status";

/** One line under the content: live state and the systems the pipeline talks to (the page map lives in the sidebar). */
export function AppFooter() {
  const { connected, tickets, pending } = useLive();
  const working = tickets.filter(isClaudeWorking).length;
  const { ui } = useProject();
  return (
    <footer className="mt-auto border-t border-hr-line">
      <div className="mx-auto flex w-full max-w-[1600px] flex-col gap-3 px-4 py-4 md:flex-row md:items-center md:justify-between md:px-8 xl:px-10">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-3">
          <span className="inline-flex items-center gap-1.5">
            <Sq className={connected ? "bg-hr-success" : "bg-hr-alert motion-safe:animate-pulse"} />
            {connected ? "Live" : "Reconnecting"}
          </span>
          <span>{working ? `${working} Claude session${working > 1 ? "s" : ""} working` : "Claude idle"}</span>
          {pending.length > 0 && <span className="text-hr-ink-strong">{pending.length} waiting for you</span>}
          <span className="normal-case tracking-[0.02em]">{ui.owner ? `© ${new Date().getFullYear()} ${ui.owner} · ` : ""}runs on this Mac</span>
        </p>
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-label="Connected systems">
          {ui.stack.map((s) => (
            <li key={s} className="font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-4">
              {s}
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}
