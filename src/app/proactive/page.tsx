"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { ArrowUpRight, ChevronDown, Loader2, Radar, Send, X } from "lucide-react";
import { Page, RailCard, RailNote, Section, ToolbarLabel } from "@/components/page-shell";
import { Empty } from "@/components/stat-kit";
import { Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { jiraBrowseUrl, useProject } from "@/lib/use-project";

type State = "proposed" | "duplicate" | "dismissed" | "opening" | "opened" | "failed" | "recovered";
type Latest = { checkedAt: string; checked: number; failing: number; recovered: number; pendingSca: number; unknown: number; failingCredentials: string[]; sca?: string };
type Item = {
  id: string;
  driver: string;
  status: string;
  stage?: string;
  taskType?: string;
  connections: number;
  tasks?: number;
  lastDayConnections?: number;
  failRate?: number;
  trend?: string;
  active?: boolean;
  firstSeen?: string;
  lastSeen?: string;
  credentials: string[];
  sca?: string;
  samples: { task?: string; credential?: string; error?: string }[];
  jira: { decision: "new" | "dup" | "reopen"; matches: { key: string; status?: string; summary?: string }[] };
  title: string;
  description: string;
  labels: string[];
  bank?: string;
  incidentType?: string;
  bankSca?: string;
  state: State;
  latest?: Latest;
  foundAt: string;
  seenAt: string;
  note?: string;
  ticketKey?: string;
  error?: string;
  steps?: string[];
};
type Data = {
  items: Item[];
  running?: boolean;
  startedAt?: string;
  lastRunAt?: string;
  lastSummary?: string;
  lastError?: string;
  configured: boolean;
  settings: { enabled: boolean; hour: number };
  progress?: { at: string; text: string }[];
};

const isDataError = (i: { status: string }) => /dataerror/i.test(i.status);
/** SCA of a proposal: what the latest runs showed, else what Claude said. */
const scaOf = (i: Item) => i.latest?.sca ?? (i.sca && i.sca !== "Unknown" ? i.sca : undefined);
const TABS: { id: string; label: string; match: (i: Item) => boolean }[] = [
  { id: "proposed", label: "To decide", match: (i) => ["proposed", "failed", "opening"].includes(i.state) && !isDataError(i) },
  { id: "data", label: "Data errors", match: (i) => ["proposed", "failed", "opening"].includes(i.state) && isDataError(i) },
  { id: "duplicate", label: "Already reported", match: (i) => i.state === "duplicate" },
  { id: "opened", label: "Opened", match: (i) => i.state === "opened" },
  { id: "recovered", label: "Recovered", match: (i) => i.state === "recovered" },
  { id: "dismissed", label: "Dismissed", match: (i) => i.state === "dismissed" },
];
const SCA_FILTERS = [
  { id: "all", label: "All", match: () => true },
  { id: "no", label: "Without SCA", match: (i: Item) => scaOf(i) === "No" },
  { id: "sca", label: "With SCA", match: (i: Item) => scaOf(i) === "Maybe" || scaOf(i) === "Always" },
  { id: "unknown", label: "SCA unknown", match: (i: Item) => !scaOf(i) },
] as const;
const ago = (ts?: string) => (ts && !Number.isNaN(Date.parse(ts)) ? formatDistanceToNowStrict(new Date(ts), { addSuffix: true }) : "—");

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/proactive", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json()) as { error?: string; item?: Item; message?: string; started?: boolean };
  if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
  return d;
}

function Metric({ label, value, strong, className }: { label: string; value: React.ReactNode; strong?: boolean; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{label}</dt>
      <dd className={cn("mt-0.5 whitespace-nowrap text-[15px] tabular-nums", strong ? "text-hr-ink-strong" : "text-hr-ink-2")}>{value ?? "—"}</dd>
    </div>
  );
}

function ProposalCard({ item, onChange }: { item: Item; onChange: (it: Item) => void }) {
  const project = useProject();
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(item.description);
  const [labels, setLabels] = useState(item.labels.join(", "));
  const [incidentType, setIncidentType] = useState(item.incidentType ?? "");
  const [bankSca, setBankSca] = useState(item.bankSca ?? "");
  const [bank, setBank] = useState(item.bank ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"open" | "dismiss" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const decided = ["opened", "opening", "dismissed"].includes(item.state);
  const dirty =
    title !== item.title || description !== item.description || labels !== item.labels.join(", ") || incidentType !== (item.incidentType ?? "") || bankSca !== (item.bankSca ?? "") || bank !== (item.bank ?? "");

  const saveEdits = async () => {
    if (!dirty) return;
    const { item: it } = await post({ action: "update", id: item.id, title, description, labels: labels.split(","), incidentType, bankSca, bank });
    if (it) onChange(it);
  };

  const open = async () => {
    setBusy("open");
    try {
      await saveEdits();
      const { item: it } = await post({ action: "open", id: item.id });
      if (it) {
        onChange(it);
        if (it.state === "opened") toast.success(`${it.ticketKey} opened — triage started`, { description: it.steps?.join(" · ") });
        if (it.error) toast.warning(it.error);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async () => {
    setBusy("dismiss");
    try {
      const { item: it } = await post({ action: "dismiss", id: item.id, note: note.trim() || undefined });
      if (it) onChange(it);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <li className="border border-hr-line-strong/70 bg-hr-panel">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="group block w-full cursor-pointer text-left transition-colors hover:bg-hr-surface-2/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-hr-rust"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-2.5 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          <Sq className={item.active === false ? "bg-hr-stone" : item.trend === "growing" || item.trend === "new" ? "bg-hr-alert motion-safe:animate-pulse" : "bg-hr-rust"} />
          <span className="text-hr-ink-strong">{item.driver}</span>
          <span>{item.status}</span>
          {item.stage && <span>· {item.stage}</span>}
          {item.taskType && <span>· {item.taskType}</span>}
          {item.trend && <span className={cn(item.trend === "growing" || item.trend === "new" ? "text-hr-alert" : "")}>· {item.trend}</span>}
          {item.sca && <span>· SCA {item.sca}</span>}
          {item.ticketKey && <span className="text-hr-ink-strong">· {item.ticketKey}</span>}
          <span className="ml-auto">
            found {ago(item.foundAt)} · seen {ago(item.seenAt)}
          </span>
        </div>
        <div className="flex flex-col gap-3 px-4 pb-3 pt-2">
          <p className={cn("min-w-0 flex-1 text-[14px] text-hr-ink-strong", expanded ? "[overflow-wrap:anywhere]" : "truncate")} title={item.title}>
            {item.title}
          </p>
          <div className="flex items-end gap-4">
            <dl className="flex flex-wrap gap-x-8 gap-y-2">
              <Metric
                label={item.latest ? "Still failing now" : "Connections"}
                value={item.latest ? `${item.latest.failing}/${item.latest.checked}` : item.connections}
                strong
                className={cn(item.latest && item.latest.failing === 0 && "[&_dd]:text-hr-success")}
              />
              <Metric label="Last day" value={item.lastDayConnections} />
              <Metric label="Fail rate" value={item.failRate !== undefined ? `${Math.round(item.failRate * (item.failRate <= 1 ? 100 : 1))}%` : undefined} />
              <Metric label="Tasks" value={item.tasks} />
              <Metric label="Since" value={item.firstSeen ? ago(item.firstSeen) : undefined} />
            </dl>
            <ChevronDown className={cn("mb-1 size-4 shrink-0 text-hr-ink-3 transition-transform group-hover:text-hr-ink-strong", expanded && "rotate-180")} aria-hidden="true" />
          </div>
        </div>
      </button>

      {expanded && (
        <div className="space-y-5 border-t border-hr-line p-4">
          {item.latest && (
            <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
              Latest run per credential · checked {ago(item.latest.checkedAt)}: <span className="text-hr-alert">{item.latest.failing} still failing</span> ·{" "}
              <span className="text-hr-success">{item.latest.recovered} OK again</span>
              {item.latest.pendingSca ? ` · ${item.latest.pendingSca} waiting for SCA` : ""}
              {item.latest.unknown ? ` · ${item.latest.unknown} unknown` : ""} · cluster had {item.connections}
            </p>
          )}
          {item.jira.matches.length > 0 && (
            <div className="text-[13px]">
              <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                {item.jira.decision === "dup" ? "Already reported in Jira" : item.jira.decision === "reopen" ? "Closed before — it is back" : "Related in Jira"}
              </p>
              <ul className="mt-1 space-y-0.5">
                {item.jira.matches.map((m) => (
                  <li key={m.key} className="flex flex-wrap gap-x-2">
                    <a href={jiraBrowseUrl(project.jiraBaseUrl, m.key)} target="_blank" rel="noreferrer" className="font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4">
                      {m.key}
                    </a>
                    {m.status && <span className="font-mono text-[10px] uppercase text-hr-ink-3">{m.status}</span>}
                    <span className="min-w-0 flex-1 text-hr-ink-2 [overflow-wrap:anywhere]">{m.summary}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {item.credentials.length > 0 && (
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Affected credentials ({item.credentials.length})</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {item.credentials.map((c) => (
                  <span key={c} className="border border-hr-line px-1.5 py-0.5 font-mono text-[11px] text-hr-ink-2">
                    {c}
                  </span>
                ))}
              </div>
            </div>
          )}

          {item.samples.length > 0 && (
            <ul className="space-y-1 border-l-2 border-hr-line pl-3 font-mono text-[11px] leading-[1.5] text-hr-ink-3">
              {item.samples.map((x, n) => (
                <li key={n} className="[overflow-wrap:anywhere]">
                  {x.credential && <span className="text-hr-ink-2">{x.credential}</span>} {x.task && <span>task {x.task}</span>} {x.error && <span>— {x.error}</span>}
                </li>
              ))}
            </ul>
          )}

          {item.state === "opened" || item.state === "opening" ? (
            <div className="space-y-2 border-l-2 border-hr-success pl-3 text-[13px]">
              <p className="flex flex-wrap items-center gap-3 text-hr-ink-strong">
                {item.state === "opening" ? <Loader2 className="size-3.5 animate-spin" /> : <Sq className="bg-hr-success" />}
                {item.ticketKey ? (
                  <>
                    <Link href={`/tickets/${item.ticketKey}`} className="font-mono underline decoration-hr-line underline-offset-4">
                      {item.ticketKey} on the dashboard
                    </Link>
                    <a href={jiraBrowseUrl(project.jiraBaseUrl, item.ticketKey)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-hr-ink-3 hover:text-hr-ink-strong">
                      Jira <ArrowUpRight className="size-3" />
                    </a>
                  </>
                ) : (
                  "Opening…"
                )}
              </p>
              {item.steps?.length ? <p className="text-hr-ink-3">{item.steps.join(" · ")}</p> : null}
              {item.error && <p className="text-hr-alert">⚠ {item.error}</p>}
              <p className="font-medium text-hr-ink-strong">{item.title}</p>
            </div>
          ) : (
            <div className="grid gap-3">
              <label className="grid gap-1.5">
                <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Ticket title</span>
                <Input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => void saveEdits().catch(() => {})} disabled={decided} />
              </label>
              <label className="grid gap-1.5">
                <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Description (no triage — Claude triages once it is opened)</span>
                <Textarea
                  rows={Math.min(14, Math.max(5, description.split("\n").length + 1))}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onBlur={() => void saveEdits().catch(() => {})}
                  disabled={decided}
                  className="text-[13px] leading-[1.6]"
                />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 sm:col-span-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Labels (credentials, SCA…) — comma separated</span>
                  <Input value={labels} onChange={(e) => setLabels(e.target.value)} onBlur={() => void saveEdits().catch(() => {})} disabled={decided} className="font-mono text-[12px]" />
                </label>
                <label className="grid gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Incident type</span>
                  <Input value={incidentType} onChange={(e) => setIncidentType(e.target.value)} onBlur={() => void saveEdits().catch(() => {})} disabled={decided} />
                </label>
                <label className="grid gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Bank SCA</span>
                  <Input value={bankSca} onChange={(e) => setBankSca(e.target.value)} onBlur={() => void saveEdits().catch(() => {})} disabled={decided} />
                </label>
                <label className="grid gap-1.5 sm:col-span-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Bank field</span>
                  <Input value={bank} onChange={(e) => setBank(e.target.value)} onBlur={() => void saveEdits().catch(() => {})} disabled={decided} />
                </label>
              </div>
              {item.note && <p className="text-[12px] text-hr-ink-3">{item.note}</p>}
              {item.state === "failed" && item.error && <p className="text-[12px] text-hr-alert">⚠ {item.error}</p>}
              {item.state !== "dismissed" && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Dialog>
                    <DialogTrigger asChild>
                      <Button disabled={busy !== null}>
                        {busy === "open" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Open ticket
                      </Button>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-xl [&>*]:min-w-0">
                      <DialogHeader>
                        <DialogTitle>Open this ticket in Jira and start working on it?</DialogTitle>
                        <DialogDescription className="[overflow-wrap:anywhere]">
                          Creates a {project.jira.issueType} ticket in {project.jira.projectKey} titled “{title}”, assigns it to you as assignee, tech support and tech owner,
                          fills the configured fields, adds the labels, moves it to {project.jira.statuses.triage} and starts the whole flow (triage → fix → PR → production). Nothing is commented on Jira without
                          your approval.
                        </DialogDescription>
                      </DialogHeader>
                      <DialogFooter>
                        <DialogClose asChild>
                          <Button variant="outline">Cancel</Button>
                        </DialogClose>
                        <DialogClose asChild>
                          <Button onClick={() => void open()}>
                            <Send className="size-4" /> Open it
                          </Button>
                        </DialogClose>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                  <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why not (optional)" className="h-9 w-full sm:w-56" />
                  <Button variant="outline" disabled={busy !== null} onClick={() => void dismiss()}>
                    {busy === "dismiss" ? <Loader2 className="size-4 animate-spin" /> : <X className="size-4" />} Not worth a ticket
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function ProactivePage() {
  const project = useProject();
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState("proposed");
  const [hunting, setHunting] = useState(false);
  const [sca, setSca] = useState<(typeof SCA_FILTERS)[number]["id"]>("all");

  const load = useCallback(async () => {
    try {
      setData((await (await fetch("/api/proactive", { cache: "no-store" })).json()) as Data);
    } catch {
      /* keep the last data */
    }
  }, []);

  const running = Boolean(data?.running);
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), running ? 10_000 : 60_000);
    return () => clearInterval(id);
  }, [load, running]);

  const hunt = async () => {
    setHunting(true);
    try {
      const d = await post({ action: "hunt" });
      toast.message(d.message ?? "Hunt started");
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setHunting(false);
    }
  };

  const replace = (it: Item) => setData((d) => (d ? { ...d, items: d.items.map((x) => (x.id === it.id ? it : x)) } : d));
  const items = data?.items ?? [];
  const current = TABS.find((t) => t.id === tab)!;
  const scaFilter = SCA_FILTERS.find((f) => f.id === sca)!;
  const shown = items
    .filter((i) => current.match(i) && (tab !== "data" || scaFilter.match(i)))
    .sort((a, b) => (b.latest?.failing ?? b.connections) - (a.latest?.failing ?? a.connections));

  return (
    <Page
      eyebrow="Fleet · drivers failing in mass · nobody reported yet"
      title="Proactive"
      description={
        <>
          {data?.settings.enabled ? `Every weekday after ${String(data.settings.hour).padStart(2, "0")}:00` : "On demand"} Claude clusters the failing tasks in{" "}
          {project.platform?.label ?? "the platform"}, checks Jira, and proposes a ticket for each new problem. Nothing reaches Jira until you open it — then it is created,
          assigned to you, moved to {project.jira.statuses.triage} and worked end to end.
        </>
      }
      actions={
        <Button className="h-10 gap-2 px-4" disabled={running || hunting || !data?.configured} onClick={() => void hunt()}>
          {running || hunting ? <Loader2 className="size-4 animate-spin" /> : <Radar className="size-4" />} {running ? "Hunting…" : "Hunt now"}
        </Button>
      }
      toolbar={
        data?.configured && (
          <>
            <div className="flex flex-wrap items-center gap-2" role="tablist">
              <ToolbarLabel>Show</ToolbarLabel>
              {TABS.map((t) => {
                const n = items.filter(t.match).length;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.id}
                    onClick={() => setTab(t.id)}
                    className={cn(
                      "border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
                      tab === t.id ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-3 hover:text-hr-ink-strong",
                    )}
                  >
                    {t.label} <span className="tabular-nums text-hr-ink-3">{n}</span>
                  </button>
                );
              })}
            </div>
            {tab === "data" && (
              <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by SCA">
                <ToolbarLabel>SCA</ToolbarLabel>
                {SCA_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={sca === f.id}
                    onClick={() => setSca(f.id)}
                    className={cn(
                      "px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
                      sca === f.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
                    )}
                  >
                    {f.label} <span className="tabular-nums opacity-70">{items.filter((i) => TABS[1].match(i) && f.match(i)).length}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )
      }
      aside={
        <>
          <RailCard
            label="Proactive"
            title="Hunt"
            meta={<span className="font-mono text-[10px] uppercase tracking-[0.04em]">{running ? `Started ${ago(data?.startedAt)}` : data?.lastRunAt ? `Last hunt ${ago(data.lastRunAt)}` : "No hunt yet"}</span>}
          >
            {data?.lastError ? (
              <p className="border-l-2 border-hr-alert px-3 py-3 text-[13px] leading-[1.55] text-hr-alert">Last hunt failed: {data.lastError}</p>
            ) : data?.lastSummary && !running ? (
              <p className="px-3 py-3 text-[13px] leading-[1.55] text-hr-ink-2">{data.lastSummary}</p>
            ) : !data ? (
              <SkeletonLines lines={3} className="px-3 py-3" />
            ) : (
              <p className="px-3 py-3 text-[13px] leading-[1.55] text-hr-ink-3">{running ? "Hunting now — proposals show up as Claude finishes them." : "No summary yet."}</p>
            )}
            <RailNote>
              <button
                type="button"
                onClick={() =>
                  void post({ action: "recheck-all" })
                    .then((d) => toast.message(d.message ?? "Checking"))
                    .catch((e) => toast.error((e as Error).message))
                }
                className="uppercase underline decoration-hr-line underline-offset-4 hover:text-hr-ink-strong"
              >
                Re-check latest runs
              </button>
            </RailNote>
          </RailCard>
          {running && data?.progress?.length ? (
            <RailCard label="Claude" title="What it is doing" meta={<Loader2 className="size-3 animate-spin" />}>
              <ol className="max-h-[45vh] space-y-1 overflow-y-auto px-3 py-3 font-mono text-[11px] leading-[1.6] text-hr-ink-2" aria-live="polite">
                {data.progress.map((p, n) => (
                  <li key={n} className={cn("flex gap-3", n === data.progress!.length - 1 ? "text-hr-ink-strong" : "text-hr-ink-3")}>
                    <span className="shrink-0 tabular-nums">{p.at.slice(11, 19)}</span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{p.text}</span>
                  </li>
                ))}
              </ol>
              <RailNote>
                <Link href="/console?q=proactive" className="underline decoration-hr-line underline-offset-4 hover:text-hr-ink-strong">
                  Full log in the console
                </Link>
              </RailNote>
            </RailCard>
          ) : null}
        </>
      }
    >
      {!data ? (
        <div className="space-y-6" aria-busy="true">
          <Skeleton className="h-8 w-80" />
          <SkeletonLines lines={6} className="max-w-3xl" />
        </div>
      ) : !data.configured ? (
        <Empty>Add the Jira API token in Settings: the hunt checks Jira and opens tickets with it.</Empty>
      ) : (
        <Section id="proposals" n={1} title={current.label} sub={`${shown.length} · most connections still failing first`}>
          {shown.length ? (
            <ul className="space-y-6">
              {shown.map((it) => (
                <ProposalCard key={`${it.id}:${it.state}`} item={it} onChange={replace} />
              ))}
            </ul>
          ) : (
            <Empty>{tab === "proposed" || tab === "data" ? (running ? "Hunting… each proposal shows up here as soon as Claude finishes it." : "Nothing to decide. Press “Hunt now” to look right away.") : "Nothing here."}</Empty>
          )}
        </Section>
      )}
    </Page>
  );
}
