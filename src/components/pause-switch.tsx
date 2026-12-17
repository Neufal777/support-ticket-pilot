"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { Loader2, Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Sq } from "./status";

type PauseState = { paused: boolean; at?: string; stopped?: string[]; claude?: number };

const EVENT = "tp:pause";

/** The global stop switch, shared by every component on the page (one poll each, kept in sync by an event). */
function usePause() {
  const [state, setState] = useState<PauseState | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/pause", { cache: "no-store" });
      if (r.ok) setState((await r.json()) as PauseState);
    } catch {
      /* server busy: keep the last state */
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    const on = (e: Event) => setState((e as CustomEvent<PauseState>).detail);
    window.addEventListener(EVENT, on);
    return () => {
      clearInterval(t);
      window.removeEventListener(EVENT, on);
    };
  }, [load]);
  const set = async (paused: boolean) => {
    const r = await fetch("/api/pause", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paused }) });
    const d = (await r.json()) as PauseState & { error?: string };
    if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
    window.dispatchEvent(new CustomEvent(EVENT, { detail: d }));
    return d;
  };
  return { state, set };
}

const since = (ts?: string) => (ts && !Number.isNaN(Date.parse(ts)) ? formatDistanceToNowStrict(new Date(ts), { addSuffix: true }) : "");

/** Home page control: stop the whole back end (Claude, pipelines, timers) and keep the web app. */
export function PauseSwitch() {
  const { state, set } = usePause();
  const [busy, setBusy] = useState(false);
  const toggle = async (paused: boolean) => {
    setBusy(true);
    try {
      const d = await set(paused);
      if (d.paused) toast.success("Ticket Pilot paused", { description: `${d.stopped?.length ?? 0} pipeline(s) stopped · no Claude, no Jira polling, no timers` });
      else toast.success("Ticket Pilot back on", { description: d.stopped?.length ? undefined : "Polling Jira and master again" });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!state) return null;

  if (state.paused)
    return (
      <div className="flex flex-col gap-3 border border-hr-alert/50 bg-hr-alert/5 p-4">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.06em] text-hr-alert">
            <Sq className="bg-hr-alert" /> Paused {since(state.at)}
          </p>
          <p className="mt-1 text-[13px] leading-[1.5] text-hr-ink-2">
            Nothing runs: no Claude, no pipelines, no Jira or master polling.
            {state.stopped?.length ? ` ${state.stopped.length} ticket(s) resume where they stopped.` : ""}
          </p>
        </div>
        <Button onClick={() => void toggle(false)} disabled={busy} className="w-full shrink-0">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />} Switch back on
        </Button>
      </div>
    );

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={busy} className="w-full gap-2">
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Pause className="size-3.5" />} Pause everything
          {state.claude ? <span className="font-mono text-[10px] text-hr-ink-3">· {state.claude} Claude running</span> : null}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Pause the whole back end?</DialogTitle>
          <DialogDescription>
            Stops every Claude session and pipeline now{state.claude ? ` (${state.claude} running)` : ""}, and nothing new starts: no Jira polling, no
            master sync, no watchdog, follow-up, triage or proactive hunt. The web app stays up so you can keep reading. Switching back on resumes the
            stopped tickets where they were. It stays paused across server restarts.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button onClick={() => void toggle(true)}>
              <Pause className="size-4" /> Pause everything
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A thin bar on every page while paused, so it is never forgotten. */
export function PausedBanner() {
  const { state } = usePause();
  if (!state?.paused) return null;
  return (
    <div className="border-b border-hr-alert/40 bg-hr-alert/10 px-5 py-1.5 text-center font-mono text-[10px] uppercase tracking-[0.06em] text-hr-alert md:px-12">
      Ticket Pilot is paused {since(state.at)} — nothing runs until you switch it back on from the home page
    </div>
  );
}
