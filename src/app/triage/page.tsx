"use client";

import { useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { Page, RailCard, RailNote, RailStats, Section } from "@/components/page-shell";
import { Pulse, Sq } from "@/components/status";
import { ArrowBox, Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { TRIAGE_STEPS, type LogEntry, type TriageItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useProject } from "@/lib/use-project";

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex max-w-[44rem] items-start gap-3 border-t border-hr-line pt-6">
      <Sq className="mt-[7px] bg-hr-stone" />
      <p className="max-w-[60ch] text-pretty text-[15px] leading-[1.6] text-hr-ink-2">{children}</p>
    </div>
  );
}

/** The five steps of the team's triage, as squares. */
function Steps({ item }: { item: TriageItem }) {
  const idx = TRIAGE_STEPS.findIndex((s) => s.id === item.step);
  const doneAll = item.step === "done";
  const stuckAt = item.step === "needs-fields" ? TRIAGE_STEPS.length - 1 : item.step === "failed" ? Math.max(0, idx) : -1;
  return (
    <ol className="flex flex-wrap items-center gap-x-4 gap-y-2">
      {TRIAGE_STEPS.map((s, i) => {
        const state = doneAll || (idx > i && stuckAt < 0) || (stuckAt >= 0 && i < stuckAt) ? "done" : i === idx || i === stuckAt ? "current" : "todo";
        return (
          <li key={s.id} className="flex items-center gap-2 text-[12px]">
            {state === "done" ? (
              <svg viewBox="0 0 12 12" aria-hidden="true" className="size-3.5 text-hr-success" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m3 6.2 2 2 4-4.4" />
              </svg>
            ) : state === "current" ? (
              item.step === "failed" ? <Sq className="bg-hr-alert" /> : item.step === "needs-fields" ? <Sq /> : <Pulse className="w-3" />
            ) : (
              <Sq className="bg-hr-stone/70" />
            )}
            <span className={cn(state === "todo" ? "text-hr-ink-3" : "text-hr-ink-strong")}>{s.label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Live Claude log of one triage. */
function TriageLog({ agentKey }: { agentKey: string }) {
  const { onLog } = useLive();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    api
      .log(agentKey)
      .then((r) => alive && setEntries(r.log))
      .catch(() => {})
      .finally(() => alive && setLoaded(true));
    const off = onLog((e) => {
      if (e.ticketKey === agentKey) setEntries((prev) => (prev.some((p) => p.id === e.id) ? prev : [...prev, e]));
    });
    return () => {
      alive = false;
      off();
    };
  }, [agentKey, onLog]);
  const shown = entries.filter((e) => e.kind !== "tool_result" && e.kind !== "user").slice(-80);
  return (
    <div className="max-h-80 overflow-y-auto border border-hr-line bg-hr-surface-2 p-3 font-mono text-[11px] leading-relaxed">
      {!loaded ? (
        <SkeletonLines lines={5} />
      ) : shown.length === 0 ? (
        <p className="text-hr-ink-3">Nothing yet.</p>
      ) : (
        shown.map((e) => (
          <p key={e.id} className={cn("whitespace-pre-wrap break-words", e.kind === "error" ? "text-hr-alert" : e.kind === "assistant" ? "text-hr-ink-strong" : "text-hr-ink-3")}>
            <span className="text-hr-ink-4">{format(new Date(e.ts), "HH:mm:ss")} </span>
            {e.tool ? `${e.tool} · ` : ""}
            {e.text.slice(0, 600)}
          </p>
        ))
      )}
    </div>
  );
}

/** Backlog refused the move: ask for the fields Jira demands, prefilled with Claude's proposal. */
function MissingFields({ item }: { item: TriageItem }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((item.missing ?? []).map((m) => [m.id, m.proposed ?? ""])));
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-4 border border-hr-line-strong p-4 shadow-[inset_2px_0_0_var(--hr-rust)]"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api.triageAction(item.key, { action: "set-fields", values });
          toast.success(`${item.key}: fields saved, moving to Backlog`);
        } catch (err) {
          toast.error((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-[13px] leading-snug text-hr-ink-strong">Backlog needs these fields:</p>
      {(item.missing ?? []).map((m) => (
        <label key={m.id} className="block">
          <span className="hr-eyebrow mb-1.5 block text-[10px]">{m.name}</span>
          <Input
            list={`opts-${item.key}-${m.id}`}
            value={values[m.id] ?? ""}
            placeholder={m.allowed?.length ? `Pick one of ${m.allowed.length} options` : "Value"}
            onChange={(e) => setValues((v) => ({ ...v, [m.id]: e.target.value }))}
            className="h-9"
          />
          {m.allowed?.length ? (
            <datalist id={`opts-${item.key}-${m.id}`}>
              {m.allowed.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
          ) : null}
          <span className="mt-1 block text-[11px] text-hr-ink-3">
            {m.proposed ? `Claude proposes "${m.proposed}" · ` : ""}
            {m.message}
          </span>
        </label>
      ))}
      <Button type="submit" className="h-10 gap-3 pl-4 pr-3" disabled={busy || Object.values(values).some((v) => !v)}>
        {busy && <Loader2 className="animate-spin" />}
        <span>Save & move to Backlog</span>
        <ArrowBox />
      </Button>
    </form>
  );
}

function ActiveRow({ item }: { item: TriageItem }) {
  const [open, setOpen] = useState(item.step !== "done");
  const [busy, setBusy] = useState(false);
  const stepLabel =
    item.step === "queued"
      ? "Queued"
      : item.step === "needs-fields"
        ? "Needs fields"
        : item.step === "failed"
          ? "Failed"
          : item.step === "done"
            ? `Done · ${item.jiraStatus}`
            : (TRIAGE_STEPS.find((s) => s.id === item.step)?.label ?? item.step);
  return (
    <li className={cn("border border-hr-line-strong/70 bg-hr-panel", (item.step === "needs-fields" || item.step === "failed") && "shadow-[inset_2px_0_0_var(--hr-rust)]")}>
      <div className="flex h-10 items-center justify-between gap-3 border-b border-hr-line px-4">
        <a href={item.url} target="_blank" rel="noreferrer" className="group inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong no-underline">
          <span className="hr-underline">{item.key}</span> <ExternalLink className="size-3 text-hr-ink-3" />
        </a>
        <span className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          {item.running ? <Pulse className="w-3" /> : null}
          {stepLabel}
          {item.startedAt && ` · ${formatDistanceToNow(new Date(item.startedAt), { addSuffix: true })}`}
        </span>
      </div>
      <div className="space-y-4 px-4 py-4">
        <p className="text-[15px] leading-[1.35] tracking-[-0.01em] text-hr-ink-strong">{item.summary}</p>
        {item.headline && <p className="text-[13px] leading-snug text-hr-ink-2">{item.headline}</p>}
        <Steps item={item} />
        {item.step === "failed" && (
          <div className="flex flex-wrap items-start gap-3">
            <p className="flex min-w-0 flex-1 items-start gap-2 text-[13px] leading-snug text-hr-alert">
              <Sq className="mt-[5px] bg-hr-alert" /> {item.error}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await api.triageAction(item.key, { action: "retry" });
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <RefreshCw className="size-3.5" /> Retry
            </Button>
          </div>
        )}
        {item.step === "needs-fields" && <MissingFields item={item} />}
        <button type="button" onClick={() => setOpen((v) => !v)} className="group font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
          <span className="hr-underline">{open ? "Hide" : "Show"} {item.report ? "report & log" : "log"}</span>
        </button>
        {open && (
          <div className="space-y-3">
            {item.report && (
              <div className="max-h-96 overflow-y-auto border border-hr-line p-4 text-[13px] leading-[1.6] whitespace-pre-wrap text-hr-ink-1">{item.report}</div>
            )}
            <TriageLog agentKey={item.agentKey} />
          </div>
        )}
      </div>
    </li>
  );
}

export default function TriagePage() {
  const project = useProject();
  const { triage, triageLoaded } = useLive();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<{ lastPolledAt?: string; jiraReady: boolean; everyMinutes: number } | null>(null);
  const [polling, setPolling] = useState(false);

  useEffect(() => {
    const load = () =>
      api
        .triage()
        .then((r) => setMeta({ lastPolledAt: r.lastPolledAt, jiraReady: r.jiraReady, everyMinutes: r.everyMinutes }))
        .catch(() => {});
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, []);

  const fresh = useMemo(() => triage.filter((i) => !i.step), [triage]);
  const active = triage.filter((i) => i.step && i.step !== "done");
  const done = triage.filter((i) => i.step === "done").sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));

  const start = async (keys: string[]) => {
    if (!keys.length) return;
    setBusy(true);
    try {
      const { started } = await api.triageStart(keys);
      setPicked([]);
      toast.success(`Triage started: ${started.join(", ")}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sections = [
    { id: "new", label: "New in Jira", count: fresh.length },
    { id: "in-progress", label: "In progress", count: active.length },
    { id: "triaged", label: "Triaged", count: done.length },
  ];

  return (
    <Page
      eyebrow="Jira · status NEW"
      title="Triage"
      description={`New tickets go to ${project.jira.statuses.triage} with you as Tech support. Claude triages them, the report goes into the description, the fields are filled, and the ticket moves to ${project.jira.statuses.backlog}. If ${project.jira.statuses.backlog} asks for a field, you pick it here.`}
      sections={sections}
      aside={
        <RailCard
          label="Triage"
          title="Jira"
          meta={
            <button
              type="button"
              disabled={polling || !meta?.jiraReady}
              onClick={async () => {
                setPolling(true);
                try {
                  const r = await api.triagePoll();
                  setMeta((m) => (m ? { ...m, lastPolledAt: r.lastPolledAt } : m));
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setPolling(false);
                }
              }}
              className="group inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong disabled:opacity-50"
            >
              {polling ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
              <span className="hr-underline">Check Jira now</span>
            </button>
          }
        >
          <RailStats
            items={[
              { label: "New", value: fresh.length, note: "waiting for triage" },
              { label: "In progress", value: active.filter((i) => i.step !== "needs-fields" && i.step !== "failed").length, note: "Claude is on it" },
              { label: "Needs you", value: active.filter((i) => i.step === "needs-fields" || i.step === "failed").length, note: "fields or retry" },
              { label: "Triaged", value: done.length, note: "last 7 days" },
            ].map((m) => ({ ...m, value: triageLoaded ? m.value : <Skeleton className="h-[22px] w-10" /> }))}
          />
          <RailNote>
            {!meta ? (
              <Skeleton className="h-2.5 w-48" />
            ) : !meta.jiraReady ? (
              "Add a Jira API token in Settings to watch NEW tickets"
            ) : (
              `Checks Jira every ${meta.everyMinutes} min${meta.lastPolledAt ? ` · last ${formatDistanceToNow(new Date(meta.lastPolledAt), { addSuffix: true })}` : ""}`
            )}
          </RailNote>
        </RailCard>
      }
    >
      <Section
        id="new"
        n={1}
        title="New in Jira"
        sub="Tickets in NEW, newest first"
        actions={
          fresh.length > 0 && (
            <>
              <Button variant="outline" disabled={busy || !picked.length} onClick={() => start(picked)}>
                Start selected ({picked.length})
              </Button>
              <Button size="lg" className="h-11 gap-3 pl-5 pr-3" disabled={busy} onClick={() => start(fresh.map((i) => i.key))}>
                {busy && <Loader2 className="animate-spin" />}
                <span>Triage all {fresh.length}</span>
                <ArrowBox />
              </Button>
            </>
          )
        }
      >
        {!triageLoaded ? (
          <ul className="border-t border-hr-line" aria-hidden="true">
            {Array.from({ length: 6 }, (_, i) => (
              <li key={i} className="grid grid-cols-[20px_96px_minmax(0,1fr)] items-center gap-3 border-b border-hr-line py-3.5 2xl:grid-cols-[20px_96px_minmax(0,1fr)_200px_120px]">
                <Skeleton className="size-4" />
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-3.5" style={{ width: `${85 - (i % 3) * 18}%` }} />
                <Skeleton className="hidden h-3 w-32 2xl:block" />
                <Skeleton className="ml-auto hidden h-2.5 w-16 2xl:block" />
              </li>
            ))}
          </ul>
        ) : fresh.length === 0 ? (
          <Empty>No ticket in NEW right now. New ones show up here on their own.</Empty>
        ) : (
          <ul className="border-t border-hr-line">
            {fresh.map((i) => {
              const on = picked.includes(i.key);
              const facts = [i.bank, i.client, i.reporter].filter(Boolean).join(" · ");
              const when = formatDistanceToNow(new Date(i.created), { addSuffix: true });
              return (
                <li key={i.key} className={cn("grid grid-cols-[20px_96px_minmax(0,1fr)] items-start gap-3 border-b border-hr-line py-3.5 2xl:grid-cols-[20px_96px_minmax(0,1fr)_200px_120px]", on && "bg-hr-highlight")}>
                  <Checkbox checked={on} onCheckedChange={() => setPicked((p) => (on ? p.filter((k) => k !== i.key) : [...p, i.key]))} className="mt-0.5" aria-label={`Select ${i.key}`} />
                  <a href={i.url} target="_blank" rel="noreferrer" className="group font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-strong no-underline">
                    <span className="hr-underline">{i.key}</span>
                  </a>
                  <span className="min-w-0 text-[14px] leading-snug text-hr-ink-strong">
                    {i.summary}
                    <span className="mt-1 block truncate font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 2xl:hidden">{[facts, when].filter(Boolean).join(" · ")}</span>
                  </span>
                  <span className="hidden truncate text-[12px] text-hr-ink-3 2xl:block">{facts}</span>
                  <span className="hidden text-right font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 2xl:block">{when}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section id="in-progress" n={2} title="In progress" sub={`${project.jira.statuses.triage} → report → fields → ${project.jira.statuses.backlog}`}>
        {!triageLoaded ? <Skeleton className="h-40 w-full max-w-[44rem]" /> : active.length === 0 ? <Empty>Nothing running. Start a triage above.</Empty> : <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 2xl:grid-cols-2">{active.map((i) => <ActiveRow key={i.key} item={i} />)}</ul>}
      </Section>

      <Section id="triaged" n={3} title="Triaged" sub="In Backlog with the report in the description · last 7 days">
        {!triageLoaded ? <Skeleton className="h-40 w-full max-w-[44rem]" /> : done.length === 0 ? <Empty>No triage finished yet.</Empty> : <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 2xl:grid-cols-2">{done.map((i) => <ActiveRow key={i.key} item={i} />)}</ul>}
      </Section>
    </Page>
  );
}
