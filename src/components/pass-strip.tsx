"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { ExternalLink, GitMerge, GitPullRequest, Loader2, Rocket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { passInfo, type Ticket } from "@/lib/types";
import { Sq } from "./status";

type GitState = { branch: string | null; ahead: string[]; dirty: boolean; shippable: boolean };

/** The worktree's branch as git sees it, refreshed while the page is open. */
export function useGitState(key: string, ticket: Ticket | undefined) {
  const [git, setGit] = useState<GitState | null>(null);
  // Re-read when the pipeline or Claude may have moved the branch.
  const head = ticket ? `${ticket.status}|${ticket.pr?.number ?? ""}|${ticket.pr?.headSha ?? ""}|${ticket.agent.running}` : "";
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`/api/tickets/${key}/git`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d: GitState) => alive && !("error" in d) && setGit(d))
        .catch(() => {});
    load();
    const id = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [key, head]);
  return git;
}

function PrLink({ number, url, merged, state, label }: { number?: number; url?: string; merged?: boolean; state?: string; label: string }) {
  const Icon = merged ? GitMerge : GitPullRequest;
  const status = merged ? "merged" : /closed/i.test(state ?? "") ? "closed" : number ? "open" : "not opened yet";
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1.5 border border-hr-line bg-hr-panel px-2 py-1 font-mono text-[11px] text-hr-ink-2 no-underline hover:text-hr-ink-strong"
    >
      <span className="text-hr-ink-3">{label}</span>
      <Icon className="size-3" />
      {number ? `#${number}` : "PR"}
      <span className="text-hr-ink-3">{status}</span>
      {url && <ExternalLink className="size-3 text-hr-ink-3" />}
    </a>
  );
}

/**
 * Always on the ticket page once there is more than one pass: which pass this is, how it started (reopened /
 * shipped), the note, and every pass's PR — so a reopened ticket never looks like the old one.
 */
export function PassStrip({ ticket }: { ticket: Ticket }) {
  const pass = passInfo(ticket);
  if (pass.n === 1) return null;
  const rounds = ticket.rounds ?? [];
  return (
    <div className="mt-6 border-l-2 border-hr-rust bg-hr-rust/5 py-3 pl-4 pr-3">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong">
        <Sq className="bg-hr-rust" />
        Pass {pass.n}
        <span className="text-hr-ink-3">
          {pass.kind === "shipped" ? "shipped: commits on the branch went straight to a PR" : "reopened: the whole flow runs again"}
          {pass.startedAt ? ` · ${format(new Date(pass.startedAt), "dd MMM HH:mm")}` : ""}
        </span>
      </p>
      {ticket.reopenNote && <p className="mt-2 max-w-[90ch] text-[13px] leading-[1.55] text-hr-ink-2">{ticket.reopenNote}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <PrLink label={`Pass ${pass.n}`} number={ticket.pr?.number} url={ticket.pr?.url ?? ticket.pr?.compareUrl} merged={ticket.pr?.merged} state={ticket.pr?.state} />
        {[...rounds].reverse().map((r) =>
          r.pr ? (
            <PrLink key={r.n} label={`Pass ${r.n}`} number={r.pr.number} url={r.pr.url} merged={r.pr.merged} />
          ) : (
            <span key={r.n} className="border border-hr-line px-2 py-1 font-mono text-[11px] text-hr-ink-3">
              Pass {r.n} · no PR
            </span>
          ),
        )}
      </div>
    </div>
  );
}

/** Commits on the branch that no PR carries yet (made in chat or by hand): open the PR and run the rest of the flow. */
export function ShipButton({ ticket, git }: { ticket: Ticket; git: GitState | null }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const idle = !["running", "waiting"].includes(ticket.status) && !ticket.agent.running;
  if (!git?.shippable || !idle) return null;
  const n = git.ahead.length;
  const submit = async () => {
    setBusy(true);
    try {
      await api.action(ticket.key, { action: "ship", title: title.trim() || undefined, note: note.trim() || undefined });
      toast.success(`Opening the PR for ${n} commit${n > 1 ? "s" : ""} — pass ${passInfo(ticket).n + 1}`);
      setOpen(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="h-10 px-4" title={`${git.branch} has ${n} commit(s) that no PR carries yet`}>
          <Rocket className="size-4" /> Ship {n} commit{n > 1 ? "s" : ""}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Open a PR for these commits and continue the flow?</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            A new pass on {git.branch}: PR → Codex review → merge (you approve) → deploy → refresh → production check, with no new triage. Nothing is posted on Jira
            without your approval.
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-48 space-y-1 overflow-y-auto border border-hr-line bg-hr-panel p-3 font-mono text-[11px] leading-[1.5] text-hr-ink-2">
          {git.ahead.map((c) => (
            <li key={c} className="[overflow-wrap:anywhere]">
              {c}
            </li>
          ))}
        </ul>
        {git.dirty && <p className="text-[12px] text-hr-alert">The worktree also has uncommitted changes: commit or discard them first.</p>}
        <label className="grid gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">PR title (default: the first commit)</span>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={git.ahead[0]?.replace(/^\w+ /, "")} />
        </label>
        <label className="grid gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">What this pass changes / what to check in production</span>
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button onClick={submit} disabled={busy || git.dirty}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Rocket className="size-4" />} Ship
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
