"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { ArrowDown, Pause, Play, Trash2 } from "lucide-react";
import { useLive } from "@/components/live-provider";
import { Page } from "@/components/page-shell";
import { Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isClaudeWorking, STAGE_LABELS, STAGES, type Interaction, type LogEntry, type StageId, type Ticket } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useProject } from "@/lib/use-project";

type Source = "pipeline" | "claude" | "tool" | "approval" | "error";
type Tone = "accent" | "error" | "warn" | "ok" | "dim";
type Row = { id: string; ts: string; ticket: string; source: Source; who: string; text: string; tag?: string; tone?: Tone };

const MAX_ROWS = 4000;
const SOURCES: { id: Source; label: string }[] = [
  { id: "pipeline", label: "Pipeline" },
  { id: "claude", label: "Claude" },
  { id: "tool", label: "Tools" },
  { id: "approval", label: "Approvals" },
  { id: "error", label: "Errors" },
];

/** A terminal look in both themes, after the event-log reference: dim body, bright actor, lime value. */
const TERM = {
  "--c-bg": "#101211",
  "--c-dim": "#888D86",
  "--c-ink": "#F4F3EE",
  "--c-accent": "#C5F36B",
  "--c-err": "#F2766B",
  "--c-warn": "#E8B46A",
  "--c-ok": "#7FD69A",
  "--c-line": "#ffffff14",
} as React.CSSProperties;
const TONE: Record<Tone, string> = { accent: "var(--c-accent)", error: "var(--c-err)", warn: "var(--c-warn)", ok: "var(--c-ok)", dim: "var(--c-dim)" };

const stageTitle = (s: StageId | "chat") => (s === "chat" ? "chat" : (STAGE_LABELS[s]?.title ?? s).toLowerCase());

function fromLog(e: LogEntry): Row {
  const base = { id: e.id, ts: e.ts, ticket: e.ticketKey, text: e.text, tag: stageTitle(e.stage) };
  switch (e.kind) {
    case "info":
      return { ...base, source: "pipeline", who: "Pipeline", tone: "accent" };
    case "system":
      return { ...base, source: "pipeline", who: "System", tone: "dim" };
    case "assistant":
      return { ...base, source: "claude", who: "Claude", tone: "accent" };
    case "result":
      return { ...base, source: "claude", who: "Result", tone: "ok" };
    case "user":
      return { ...base, source: "claude", who: "You", tone: "accent" };
    case "tool_use":
      return { ...base, source: "tool", who: e.tool ?? "Tool", tone: "dim" };
    case "tool_result":
      return { ...base, source: "tool", who: "↳", tone: "dim" };
    case "error":
      return { ...base, source: "error", who: "Error", tone: "error" };
  }
}

function resolutionTag(i: Interaction): { tag: string; tone: Tone } {
  if (i.status === "cancelled") return { tag: "cancelled", tone: "dim" };
  const r = i.resolution;
  if (r?.kind === "permission") return r.decision === "deny" ? { tag: r.revise ? "revise" : "denied", tone: "warn" } : { tag: "approved", tone: "ok" };
  if (r?.kind === "decision") return { tag: r.optionId, tone: "ok" };
  return { tag: "answered", tone: "ok" };
}

function fromInteraction(i: Interaction): Row[] {
  const who = i.kind === "permission" ? (i.jiraComment ? "Jira comment" : (i.toolName ?? "Permission")) : i.kind === "question" ? "Question" : "Decision";
  const rows: Row[] = [{ id: `i:${i.id}:c`, ts: i.createdAt, ticket: i.ticketKey, source: "approval", who, text: i.title, tag: "waiting", tone: "warn" }];
  if (i.resolvedAt) rows.push({ id: `i:${i.id}:r`, ts: i.resolvedAt, ticket: i.ticketKey, source: "approval", who, text: i.title, ...resolutionTag(i) });
  return rows;
}

/** Stage starts and ends of the ticket's current pass, from its state (so they also arrive live with every ticket update). */
function fromStages(t: Ticket): Row[] {
  const rows: Row[] = [];
  for (const id of STAGES) {
    const s = t.stages[id];
    if (!s) continue;
    const title = STAGE_LABELS[id].title;
    if (s.startedAt) rows.push({ id: `s:${t.key}:${id}:${s.startedAt}`, ts: s.startedAt, ticket: t.key, source: "pipeline", who: "Stage", text: `${title} started`, tag: "running", tone: "accent" });
    if (s.endedAt && ["done", "failed", "skipped"].includes(s.status))
      rows.push({
        id: `s:${t.key}:${id}:${s.endedAt}:end`,
        ts: s.endedAt,
        ticket: t.key,
        source: s.status === "failed" ? "error" : "pipeline",
        who: "Stage",
        text: `${title} ${s.status}${s.summary ? ` — ${s.summary}` : s.error ? ` — ${s.error}` : ""}`,
        tag: s.status,
        tone: s.status === "failed" ? "error" : s.status === "done" ? "ok" : "dim",
      });
  }
  return rows;
}

function TicketLink({ ticket }: { ticket: string }) {
  const triage = ticket.startsWith("triage-");
  const key = triage ? ticket.slice("triage-".length) : ticket;
  if (ticket === "proactive")
    return (
      <Link href="/proactive" className="no-underline hover:underline" style={{ color: "var(--c-ink)" }} title="Proactive hunt">
        ◎hunt
      </Link>
    );
  return (
    <Link href={triage ? "/triage" : `/tickets/${key}`} className="no-underline hover:underline" style={{ color: "var(--c-ink)" }} title={triage ? "Triage run" : "Open the ticket"}>
      {triage ? `▲${key}` : key}
    </Link>
  );
}

export default function ConsolePage() {
  const project = useProject();
  const { onLog, interactions, tickets, connected } = useLive();
  const [logs, setLogs] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [clearedAt, setClearedAt] = useState("");
  const [enabled, setEnabled] = useState<Record<Source, boolean>>({ pipeline: true, claude: true, tool: true, approval: true, error: true });
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  const [paused, setPaused] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => new Date());
  const box = useRef<HTMLDivElement>(null);
  const held = useRef<Row[]>([]);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // Backfill: the recent history of every ticket, then live lines on top (deduped by id).
  useEffect(() => {
    let alive = true;
    fetch("/api/console?limit=1500", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { entries: LogEntry[] }) => {
        if (!alive) return;
        setLogs((live) => {
          const seen = new Set(live.map((r) => r.id));
          return [...d.entries.map(fromLog).filter((r) => !seen.has(r.id)), ...live].slice(-MAX_ROWS);
        });
      })
      .catch(() => {})
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(
    () =>
      onLog((e) => {
        const row = fromLog(e);
        if (pausedRef.current) held.current.push(row);
        else setLogs((l) => [...l, row].slice(-MAX_ROWS));
      }),
    [onLog],
  );

  const resume = () => {
    setLogs((l) => [...l, ...held.current].slice(-MAX_ROWS));
    held.current = [];
    setPaused(false);
    setFollow(true);
  };

  // ?q= pre-fills the filter (e.g. links from the Proactive page).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q");
    if (q) setQuery(q);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const rows = useMemo(() => {
    const oldest = logs[0]?.ts ?? "";
    const derived = [...interactions.flatMap(fromInteraction), ...tickets.flatMap(fromStages)].filter((r) => r.ts >= oldest);
    const all = [...logs, ...derived].filter((r) => r.ts > clearedAt).sort((a, b) => a.ts.localeCompare(b.ts));
    return all.slice(-MAX_ROWS);
  }, [logs, interactions, tickets, clearedAt]);

  const counts = useMemo(() => {
    const c: Record<Source, number> = { pipeline: 0, claude: 0, tool: 0, approval: 0, error: 0 };
    for (const r of rows) c[r.source]++;
    return c;
  }, [rows]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => enabled[r.source] && (!q || `${r.ticket} ${r.who} ${r.tag ?? ""} ${r.text}`.toLowerCase().includes(q)));
  }, [rows, enabled, query]);

  // Follow the tail like a terminal; scrolling up stops following, back to the bottom resumes.
  useLayoutEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [visible, follow]);
  const onScroll = useCallback(() => {
    const el = box.current;
    if (!el) return;
    setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  }, []);

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const running = tickets.filter(isClaudeWorking).map((t) => t.key);
  let lastDay = "";

  const sourceTone: Record<Source, string> = { pipeline: "bg-hr-ink-strong", claude: "bg-hr-success", tool: "bg-hr-stone", approval: "bg-hr-rust", error: "bg-hr-alert" };

  return (
    <Page
      eyebrow={`${connected ? "Live" : "Reconnecting…"} · every ticket, triage and approval`}
      eyebrowDot={connected ? "bg-hr-success" : "bg-hr-alert motion-safe:animate-pulse"}
      title="Console"
      description="Everything happening right now: pipeline steps, what Claude says and runs, approvals and errors. Click a line to read it whole."
      meta={
        <span className="font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-3">
          {running.length ? (
            <>
              Claude working on{" "}
              {running.map((k, n) => (
                <Fragment key={k}>
                  {n > 0 && ", "}
                  <Link href={k.startsWith("triage-") ? "/triage" : `/tickets/${k}`} className="text-hr-ink-strong">
                    {k.replace(/^triage-/, "")}
                  </Link>
                </Fragment>
              ))}
            </>
          ) : (
            "Claude is idle"
          )}
        </span>
      }
      toolbar={
        <>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Sources">
            {SOURCES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setEnabled((e) => ({ ...e, [s.id]: !e[s.id] }))}
                aria-pressed={enabled[s.id]}
                className={cn(
                  "inline-flex items-center gap-2 border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors",
                  enabled[s.id] ? "border-hr-ink-strong text-hr-ink-strong" : "border-hr-line text-hr-ink-4 line-through",
                )}
              >
                <Sq className={enabled[s.id] ? sourceTone[s.id] : "bg-hr-line-strong"} />
                {s.label} <span className="tabular-nums text-hr-ink-3">{counts[s.id].toLocaleString()}</span>
              </button>
            ))}
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Filter: ${project.jira.keyExample}, Bash, codex…`} className="h-8 w-full font-mono text-[12px] sm:w-44 2xl:w-64" />
            <Button variant="outline" size="sm" className="h-8 gap-1.5 px-2.5 font-mono text-[10px] uppercase" onClick={() => (paused ? resume() : setPaused(true))}>
              {paused ? <Play className="size-3" /> : <Pause className="size-3" />}
              {paused ? `Resume${held.current.length ? ` (${held.current.length})` : ""}` : "Pause"}
            </Button>
            <Button variant="outline" size="sm" className="h-8 gap-1.5 px-2.5 font-mono text-[10px] uppercase" onClick={() => setClearedAt(new Date().toISOString())} title="Hide what is on screen; new lines keep coming">
              <Trash2 className="size-3" /> Clear
            </Button>
          </div>
        </>
      }
    >
      <div className="relative border border-hr-line" style={{ ...TERM, background: "var(--c-bg)" }}>
        <div className="flex justify-between px-4 pb-2 pt-3 font-mono text-[10.5px] uppercase tracking-[0.06em]" style={{ color: "var(--c-dim)", borderBottom: "1px solid var(--c-line)" }}>
          <span>
            Event log · {visible.length} line{visible.length === 1 ? "" : "s"}
            {paused && <span style={{ color: "var(--c-warn)" }}> · paused</span>}
          </span>
          <span className="tabular-nums">{format(now, "HH:mm:ss")}</span>
        </div>
        <div ref={box} onScroll={onScroll} className="term-scroll h-[68vh] overflow-y-auto md:h-[calc(100dvh-440px)] md:min-h-[420px] py-2 pl-4 pr-2 font-mono text-[11.5px] leading-[1.7]" style={{ color: "var(--c-dim)" }}>
          {!loaded && !visible.length ? (
            <p>Loading the recent activity…</p>
          ) : !visible.length ? (
            <p>Nothing yet. New lines show up here as they happen.</p>
          ) : (
            visible.map((r) => {
              const d = new Date(r.ts);
              const day = format(d, "EEE dd MMM");
              const sep = day !== lastDay;
              lastDay = day;
              const expanded = open.has(r.id);
              const first = r.text.split("\n", 1)[0];
              const more = first.length < r.text.length;
              return (
                <Fragment key={r.id}>
                  {sep && (
                    <div className="mt-2 pb-1 pt-2 text-[10px] uppercase tracking-[0.06em]" style={{ color: "var(--c-dim)", borderTop: "1px solid var(--c-line)" }}>
                      {day}
                    </div>
                  )}
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => toggle(r.id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && toggle(r.id)}
                    className="flex cursor-pointer gap-2.5 hover:bg-white/[0.03] sm:gap-3"
                  >
                    <span className="shrink-0 tabular-nums">{format(d, "HH:mm:ss")}</span>
                    <span className="w-[76px] shrink-0 truncate" onClick={(e) => e.stopPropagation()}>
                      <TicketLink ticket={r.ticket} />
                    </span>
                    <b className="w-[92px] shrink-0 truncate font-normal" style={{ color: r.source === "error" ? "var(--c-err)" : "var(--c-ink)" }} title={r.who}>
                      {r.who}
                    </b>
                    <span className={cn("min-w-0 flex-1", expanded ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate")} style={r.source === "claude" ? { color: "#C9CCC4" } : undefined}>
                      {expanded ? r.text : first}
                      {!expanded && more && " …"}
                    </span>
                    {r.tag && (
                      <em className="hidden shrink-0 not-italic sm:inline" style={{ color: TONE[r.tone ?? "accent"] }}>
                        {r.tag}
                      </em>
                    )}
                  </div>
                </Fragment>
              );
            })
          )}
        </div>
        {!follow && (
          <button
            type="button"
            onClick={() => setFollow(true)}
            className="absolute bottom-4 right-4 inline-flex items-center gap-1.5 border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.04em]"
            style={{ background: "var(--c-bg)", color: "var(--c-accent)", borderColor: "var(--c-accent)" }}
          >
            <ArrowDown className="size-3" /> Latest
          </button>
        )}
      </div>
    </Page>
  );
}
