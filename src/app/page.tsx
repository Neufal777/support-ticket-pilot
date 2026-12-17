"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { EyeOff, Loader2 } from "lucide-react";
import { ActivityMap } from "@/components/activity-map";
import { Page, Section } from "@/components/page-shell";
import { InteractionCard } from "@/components/interaction-card";
import { CardSkeleton, groupTickets, TICKET_GRID, TicketCard } from "@/components/ticket-card";
import { PauseSwitch } from "@/components/pause-switch";
import { useLive } from "@/components/live-provider";
import { Pulse, Sq } from "@/components/status";
import { ArrowBox, Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { useProject } from "@/lib/use-project";
import { isClaudeWorking, ticketPhase, STAGE_LABELS, type StageId, type Ticket } from "@/lib/types";
import { billsPerToken, fmtMinutes, fmtTokens, totalTokens } from "@/lib/usage";

const PHASES: { title: string; stages: StageId[] }[] = [
  { title: "Context", stages: ["intake", "workspace", "context"] },
  { title: "Fix", stages: ["triage", "fix", "test"] },
  { title: "Review", stages: ["pr", "codex", "merge"] },
  { title: "Production", stages: ["deploy", "refresh", "verify"] },
];

const num = (n: number) => String(n).padStart(2, "0");




/** Right-hand "product screen" of the hero: live pipeline overview. */
function PipelineFrame({ tickets, pendingCount, loading }: { tickets: Ticket[]; pendingCount: number; loading?: boolean }) {
  const { active, onHold: waitingJira, done } = groupTickets(tickets);
  const billed = tickets.some((t) => billsPerToken(t.agent.auth));
  const spend = billed
    ? `Claude spend: $${tickets.filter((t) => billsPerToken(t.agent.auth)).reduce((a, t) => a + t.agent.costUsd, 0).toFixed(2)}`
    : `Claude: ${fmtMinutes(tickets.reduce((a, t) => a + (t.agent.usage?.activeMs ?? 0), 0))} · ${fmtTokens(tickets.reduce((a, t) => a + (totalTokens(t) ?? 0), 0))} tokens`;
  const metrics = [
    { label: "In progress", value: active.length, note: "Running, waiting, reopened or Claude working" },
    { label: "Needs you", value: pendingCount, note: "Approvals & questions" },
    { label: "Pending", value: waitingJira.length, note: "Customer / Jira not Done" },
    { label: "Resolved", value: done.length, note: "Done in Jira" },
  ];
  return (
    <div role="group" aria-label="Pipeline overview" className="flex w-full flex-col overflow-hidden border border-hr-line-strong/70 bg-hr-panel">
      <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-hr-line px-3 text-[11px]">
        <span className="truncate text-hr-ink-3">
          Pipeline<span className="px-1">/</span>
          <span className="text-hr-ink-strong">Overview</span>
        </span>
        {loading ? (
          <Skeleton className="h-3 w-40" />
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-hr-ink-3">
            <Sq className="bg-hr-ink-strong" /> {spend}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-px border-b border-hr-line bg-hr-line">
        {metrics.map((m) => (
          <div key={m.label} className="min-w-0 bg-hr-panel px-3 py-3" title={m.note}>
            <span className="block truncate text-[11px] leading-snug text-hr-ink-3">{m.label}</span>
            {loading ? <Skeleton className="mt-1 h-[22px] w-8" /> : <p className="mt-1 text-[22px] leading-tight tracking-[-0.02em] tabular-nums text-hr-ink-strong">{m.value}</p>}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-px bg-hr-line">
        {PHASES.map((p, i) => {
          const here = active.filter((t) => p.stages.includes(t.currentStage));
          const blocked = here.filter((t) => t.status === "failed" || t.stages[t.currentStage].status === "waiting").length;
          const share = active.length ? here.length / active.length : 0;
          return (
            <div key={p.title} className="min-w-0 bg-hr-panel px-3 py-2.5" title={p.stages.map((s) => STAGE_LABELS[s].title).join(" / ")}>
              <span className="flex items-baseline gap-1.5 truncate text-[11px] leading-tight text-hr-ink-strong">
                <span className="font-mono text-[9px] tabular-nums text-hr-ink-3">{num(i + 1)}</span>
                {p.title}
              </span>
              {loading ? (
                <Skeleton className="mt-1 h-3 w-14" />
              ) : (
                <span className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-hr-ink-3">
                  {blocked > 0 && <Sq size={5} />}
                  {here.length} · {blocked > 0 ? `${blocked} waiting` : "flowing"}
                </span>
              )}
              <span className="mt-1.5 block h-[2px] w-full bg-hr-line/60">
                <span className="block h-full bg-hr-ink-strong transition-[width] duration-700 ease-hr-soft" style={{ width: `${share * 100}%` }} />
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { tickets, pending, loaded } = useLive();
  const project = useProject();
  const [keys, setKeys] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const { active, onHold } = groupTickets(tickets);

  const sections = [
    { id: "needs-you", label: "Needs you", count: pending.length },
    { id: "in-progress", label: "In progress", count: active.length },
    { id: "pending", label: "Pending", count: onHold.length },
    { id: "activity", label: "Activity" },
  ];

  const start = async () => {
    setBusy(true);
    try {
      const { tickets: started } = await api.start(keys);
      setKeys("");
      toast.success(`Started ${started.map((t) => t.key).join(", ")}`);
      if (started.length === 1) router.push(`/tickets/${started[0].key}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const grid = TICKET_GRID;
  const skeletons = (n: number) => (
    <div className={grid}>
      {Array.from({ length: n }, (_, i) => (
        <CardSkeleton key={i} />
      ))}
    </div>
  );

  return (
    <Page
      eyebrow={project.ui.eyebrow}
      title="Tickets"
      description={project.ui.description}
      actions={
        <div className="flex w-full flex-col md:w-[440px]">
          <form
            id="start"
            noValidate
            className="scroll-mt-24"
            onSubmit={(e) => {
              e.preventDefault();
              if (keys.trim()) start();
            }}
          >
            <div className="flex items-stretch">
              <label htmlFor="ticket-keys" className="sr-only">
                Jira keys
              </label>
              <input
                id="ticket-keys"
                autoComplete="off"
                spellCheck={false}
                placeholder={project.ui.keysPlaceholder}
                value={keys}
                onChange={(e) => setKeys(e.target.value)}
                title="Comma or space separated · one run per ticket"
                className="hr-field min-w-0 flex-1 border border-r-0 border-hr-border-cta bg-hr-surface px-3 py-2 font-mono text-[13px] text-hr-ink-strong outline-none transition-colors placeholder:text-hr-ink-4 focus:border-hr-stone"
              />
              <Button type="submit" className="h-auto gap-2 py-2 pl-4 pr-2" disabled={busy || !keys.trim()}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                <span>Start</span>
                <ArrowBox />
              </Button>
            </div>
          </form>
          <JointStart />
        </div>
      }
      sections={sections}
      sectionsLabel="Dashboard"
      aside={
        <>
          <PipelineFrame tickets={tickets} pendingCount={pending.length} loading={!loaded} />
          <PauseSwitch />
        </>
      }
    >
      <NewInJiraBanner />

      <Section
        id="needs-you"
        n={1}
        title="Needs you"
        sub="Approvals, questions and decisions from Claude"
        actions={loaded && pending.length > 0 ? <IgnoreAllButton ids={pending.map((i) => i.id)} /> : undefined}
      >
        {!loaded ? (
          skeletons(2)
        ) : pending.length === 0 ? (
          <EmptyRow text="Nothing is waiting for you. Claude asks here before anything risky." />
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Waiting for you">
            {pending.map((i) => (
              <li key={i.id}>
                <InteractionCard interaction={i} showTicket collapsible />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="in-progress" n={2} title="In progress" sub="From Jira intake to the production check — plus reopened tickets and anything Claude is working on">
        {!loaded ? (
          skeletons(3)
        ) : active.length === 0 ? (
          <EmptyRow>
            No ticket in progress. Add one above. Before the first run, check the connections on the{" "}
            <Link href="/settings" className="text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
              Settings
            </Link>{" "}
            page (Jira token, GitHub token, repo path).
          </EmptyRow>
        ) : (
          <InProgressTabs tickets={active} attentionFor={(key) => pending.filter((i) => i.ticketKey === key).length} />
        )}
      </Section>

      <Section id="pending" n={3} title="Pending" sub="Fixed and in production · waiting for the customer or for Jira to be Done">
        {!loaded ? (
          skeletons(3)
        ) : onHold.length === 0 ? (
          <EmptyRow text="Nothing on hold. A ticket lands here when its pipeline is over but Jira is not Done yet." />
        ) : (
          <div className={grid}>
            {onHold.map((t) => (
              <TicketCard key={t.key} ticket={t} attention={pending.filter((i) => i.ticketKey === t.key).length} />
            ))}
          </div>
        )}
      </Section>


      <Section id="activity" n={4} title="Activity" sub="Pipeline events per day · last 12 months · click a day for details">
        <ActivityMap />
      </Section>
    </Page>
  );
}

/** In progress, one tab per state: Claude working first (whatever the pipeline status), then each phase on its own. */
const PROGRESS_TABS: { id: string; label: string; empty: string; test: (t: Ticket) => boolean }[] = [
  { id: "failed", label: "Needs attention", empty: "Nothing needs your attention.", test: (t) => ticketPhase(t) === "failed" },
  { id: "waiting", label: "Waiting", empty: "Nothing is waiting.", test: (t) => ticketPhase(t) === "waiting" },
  { id: "running", label: "Running", empty: "Nothing else is running.", test: (t) => ticketPhase(t) === "running" },
  { id: "reopened", label: "Reopened", empty: "No reopened ticket.", test: (t) => ticketPhase(t) === "reopened" },
  { id: "follow-up", label: "Reopened · chat", empty: "No chat follow-up.", test: (t) => ticketPhase(t) === "follow-up" },
  { id: "cancelled", label: "Stopped", empty: "No stopped ticket.", test: (t) => ticketPhase(t) === "cancelled" },
];

function InProgressTabs({ tickets, attentionFor }: { tickets: Ticket[]; attentionFor: (key: string) => number }) {
  const [tab, setTab] = useState("working");
  const working = tickets.filter(isClaudeWorking);
  const rest = tickets.filter((t) => !isClaudeWorking(t));
  const groups = PROGRESS_TABS.map((g) => ({ ...g, list: rest.filter(g.test) }));
  // Anything no tab claims (a new phase) still shows up somewhere.
  const unclaimed = rest.filter((t) => !PROGRESS_TABS.some((g) => g.test(t)));
  if (unclaimed.length) groups.push({ id: "other", label: "Other", empty: "", test: () => false, list: unclaimed });
  const shown = groups.filter((g) => g.list.length > 0);
  const current = tab === "working" || shown.some((g) => g.id === tab) ? tab : "working";
  const grid = (list: Ticket[]) => (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2 2xl:grid-cols-3">
      {list.map((t) => (
        <TicketCard key={t.key} ticket={t} attention={attentionFor(t.key)} />
      ))}
    </div>
  );
  return (
    <Tabs value={current} onValueChange={setTab}>
      <TabsList>
        <TabsTrigger value="working">
          {working.length > 0 && <Pulse />} Claude working <span className="tabular-nums text-hr-ink-3">{working.length}</span>
        </TabsTrigger>
        {shown.map((g) => (
          <TabsTrigger key={g.id} value={g.id}>
            {g.label} <span className="tabular-nums text-hr-ink-3">{g.list.length}</span>
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="working" className="mt-6">
        {working.length ? grid(working) : <EmptyRow text="Claude is not working on any ticket right now." />}
      </TabsContent>
      {shown.map((g) => (
        <TabsContent key={g.id} value={g.id} className="mt-6">
          {grid(g.list)}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** The Jira keys in free text, in the order written (what the server will look up). */
const keysIn = (text: string) => [...new Set([...text.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,9}-\d+)\b/g)].map((m) => m[1].toUpperCase()))];

/** Several tickets as one run: free text with the tickets and how to work them. */
function JointStart() {
  const project = useProject();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const keys = keysIn(text);
  const start = async () => {
    setBusy(true);
    try {
      const { tickets, ignored } = await api.startGroup(text);
      const t = tickets[0];
      toast.success(`Joint ticket ${[t.key, ...(t.group?.keys ?? [])].join(" + ")} started${ignored.length ? ` · left out (not in Jira): ${ignored.join(", ")}` : ""}`);
      setText("");
      setOpen(false);
      router.push(`/tickets/${t.key}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="group mt-2.5 self-start font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 transition-colors hover:text-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust"
      >
        <span className="hr-underline">Or work several tickets together →</span>
      </button>
    );
  return (
    <form
      noValidate
      className="mt-3 border border-hr-line-strong/70 bg-hr-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (keys.length && !busy) void start();
      }}
    >
      <div className="flex h-9 items-center justify-between gap-3 border-b border-hr-line px-3">
        <label htmlFor="joint-text" className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-strong">
          Joint ticket · one run, one PR
        </label>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="group font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust"
        >
          <span className="hr-underline">Close</span>
        </button>
      </div>
      <Textarea
        id="joint-text"
        rows={6}
        value={text}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && keys.length && !busy) void start();
        }}
        placeholder={project.ui.jointPlaceholder}
        className="min-h-32 border-0 text-[13px] leading-[1.55] focus-visible:ring-0"
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-hr-line px-3 py-2.5">
        <span className="min-w-0 flex-1 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          {keys.length ? (
            <>
              Main <span className="text-hr-ink-strong">{keys[0]}</span>
              {keys.length > 1 && (
                <>
                  {" "}
                  · with <span className="text-hr-ink-strong">{keys.slice(1).join(", ")}</span>
                </>
              )}
            </>
          ) : (
            "Write the Jira keys and how to work them — the first key is the main ticket"
          )}
        </span>
        <Button type="submit" className="h-9 gap-2 pl-4 pr-2" disabled={busy || !keys.length}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          <span>{keys.length > 1 ? `Start ${keys.length} together` : "Start"}</span>
          <ArrowBox />
        </Button>
      </div>
    </form>
  );
}

/** Deletes every card in "Needs you" for good, without answering it: they are never shown again. */
function IgnoreAllButton({ ids }: { ids: string[] }) {
  const [busy, setBusy] = useState(false);
  const ignore = async () => {
    if (!window.confirm(`Delete ${ids.length} card${ids.length === 1 ? "" : "s"} for good? They will not be shown again.`)) return;
    setBusy(true);
    try {
      const { deleted } = await api.ignoreCards(ids);
      toast.message(`${deleted} card${deleted === 1 ? "" : "s"} deleted`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="outline" size="sm" disabled={busy} onClick={() => void ignore()}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <EyeOff className="size-4" />} Ignore all ({ids.length})
    </Button>
  );
}

function EmptyRow({ text, children }: { text?: string; children?: React.ReactNode }) {
  return (
    <div className="flex max-w-[44rem] items-start gap-3 border-t border-hr-line pt-6">
      <Sq className="mt-[7px] bg-hr-stone" />
      <p className="max-w-[60ch] text-pretty text-[15px] leading-[1.6] text-hr-ink-2">{text ?? children}</p>
    </div>
  );
}

/** Only NEW tickets created this recently raise the dashboard banner (older ones stay on the Triage page). */
const BANNER_MAX_AGE_DAYS = 10;

/** Recent NEW tickets waiting in Jira: one click starts their triage. */
function NewInJiraBanner() {
  const { triage } = useLive();
  const [busy, setBusy] = useState(false);
  const since = Date.now() - BANNER_MAX_AGE_DAYS * 86_400_000;
  const fresh = triage.filter((i) => !i.step && new Date(i.created).getTime() >= since);
  const running = triage.filter((i) => i.step && !["done", "needs-fields", "failed"].includes(i.step)).length;
  const stuck = triage.filter((i) => i.step === "needs-fields" || i.step === "failed").length;
  if (!fresh.length) return null;
  return (
    <section className="flex flex-wrap items-center gap-x-5 gap-y-3 border border-hr-line-strong/70 bg-hr-panel px-4 py-2.5 shadow-[inset_2px_0_0_var(--hr-rust)]">
      <Sq className="motion-safe:animate-pulse" />
      <div className="min-w-[13rem] flex-1">
        <p className="text-[13px] leading-tight text-hr-ink-strong">
          {`${fresh.length} new ticket${fresh.length === 1 ? "" : "s"} in Jira waiting for triage · last ${BANNER_MAX_AGE_DAYS} days`}
        </p>
        <p className="mt-0.5 text-[11px] text-hr-ink-3">
          {[running && `${running} running`, stuck && `${stuck} need${stuck === 1 ? "s" : ""} you`, fresh.slice(0, 4).map((i) => i.key).join(", ")].filter(Boolean).join(" · ")}
          {fresh.length > 4 ? "…" : ""}
        </p>
      </div>
      <Link href="/triage" className="group font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 no-underline hover:text-hr-ink-strong">
        <span className="hr-underline">Open triage</span>
      </Link>
      {fresh.length > 0 && (
        <Button
          className="gap-2 pl-4 pr-2"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const { started } = await api.triageStart(fresh.map((i) => i.key));
              toast.success(`Triage started: ${started.join(", ")}`);
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy && <Loader2 className="animate-spin" />}
          <span>Start triage</span>
          <ArrowBox />
        </Button>
      )}
    </section>
  );
}

/** Same frame as a ticket card, while the tickets load. */
