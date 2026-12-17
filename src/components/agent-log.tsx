"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle, Bot, ChevronDown, ChevronRight, Info, Square, Terminal, User, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ArrowBox, Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import type { LogEntry, Ticket } from "@/lib/types";
import { STAGES, STAGE_LABELS } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useLive } from "./live-provider";
import { Pulse, Sq } from "./status";

function ToolResult({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > 4 || text.length > 400;
  return (
    <div className="ml-7">
      <pre className={cn("overflow-hidden border-l border-hr-line bg-hr-surface-2 px-3 py-1.5 font-mono text-[11px] leading-relaxed text-hr-ink-3 whitespace-pre-wrap break-all", !open && long && "max-h-[4.5rem]")}>
        {text || "(empty)"}
      </pre>
      {long && (
        <button className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-hr-ink-3 hover:text-hr-ink-strong" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} {open ? "Collapse" : `Show all (${lines.length} lines)`}
        </button>
      )}
    </div>
  );
}

function Entry({ e }: { e: LogEntry }) {
  const time = <span className="w-14 shrink-0 pt-0.5 font-mono text-[10px] text-hr-ink-3">{format(new Date(e.ts), "HH:mm:ss")}</span>;
  switch (e.kind) {
    case "assistant":
      return (
        <div className="flex gap-2">
          {time}
          <Bot className="mt-0.5 size-4 shrink-0 text-hr-rust" />
          <p className="min-w-0 flex-1 text-[14px] leading-[1.6] whitespace-pre-wrap text-hr-ink-strong">{e.text}</p>
        </div>
      );
    case "tool_use":
      return (
        <div className="flex gap-2">
          {time}
          <Wrench className="mt-0.5 size-4 shrink-0 text-hr-ink-3" />
          <div className="min-w-0 flex-1">
            <Badge variant="outline" className="mr-2 font-mono text-[10px]">
              {e.tool}
            </Badge>
            <span className="font-mono text-xs break-all">{e.text}</span>
          </div>
        </div>
      );
    case "tool_result":
      return <ToolResult text={e.text} />;
    case "user":
      return (
        <div className="flex gap-2">
          {time}
          <User className="mt-0.5 size-4 shrink-0 text-hr-ink-strong" />
          <p className="min-w-0 flex-1 bg-hr-signal/70 px-3 py-2.5 text-[13px] leading-[1.5] whitespace-pre-wrap">{e.text.length > 1500 ? `${e.text.slice(0, 1500)}…` : e.text}</p>
        </div>
      );
    case "error":
      return (
        <div className="flex gap-2">
          {time}
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-hr-alert" />
          <p className="min-w-0 flex-1 text-sm text-hr-alert whitespace-pre-wrap">{e.text}</p>
        </div>
      );
    case "system":
    case "result":
      return (
        <div className="flex gap-2">
          {time}
          <Terminal className="mt-0.5 size-4 shrink-0 text-hr-ink-3" />
          <p className="text-xs text-hr-ink-3">{e.text}</p>
        </div>
      );
    default:
      return (
        <div className="flex gap-2">
          {time}
          <Info className="mt-0.5 size-4 shrink-0 text-hr-ink-3" />
          <p className="text-sm text-hr-ink-3 whitespace-pre-wrap">{e.text}</p>
        </div>
      );
  }
}

export function AgentLog({ ticket }: { ticket: Ticket }) {
  const { onLog } = useLive();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [logLoaded, setLogLoaded] = useState(false);
  const [stage, setStage] = useState<string>("all");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Follow the newest entry unless the user scrolled up to read something.
  const stick = useRef(true);

  // The history is read once per ticket; live entries are appended as they arrive. Keeping these apart means a
  // re-subscription never blanks the chat and reloads it.
  useEffect(() => {
    let alive = true;
    setLogLoaded(false);
    api
      .log(ticket.key)
      .then((r) =>
        alive &&
        setEntries((live) => {
          // Entries that arrived live while the history was loading are kept.
          const ids = new Set(r.log.map((e) => e.id));
          return [...r.log, ...live.filter((e) => e.ticketKey === ticket.key && !ids.has(e.id))];
        }),
      )
      .finally(() => alive && setLogLoaded(true));
    return () => {
      alive = false;
    };
  }, [ticket.key]);

  useEffect(
    () =>
      onLog((e) => {
        if (e.ticketKey === ticket.key) setEntries((prev) => (prev.some((p) => p.id === e.id) ? prev : [...prev, e]));
      }),
    [ticket.key, onLog],
  );

  const shown = useMemo(() => (stage === "all" ? entries : entries.filter((e) => e.stage === stage)), [entries, stage]);

  // Opening the tab, loading the log or changing the stage filter starts at the bottom again.
  useEffect(() => {
    stick.current = true;
  }, [ticket.key, stage, logLoaded]);

  // Keep the bottom in view whenever the content grows: new entries, the log replacing the
  // skeleton, an output block expanding.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    const toBottom = () => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    };
    toBottom();
    const ro = new ResizeObserver(toBottom);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [shown, logLoaded]);

  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    try {
      const r = await api.action(ticket.key, { action: "message", text });
      setText("");
      if (r.status === "started") toast.message("Claude resumed the ticket session with your message");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-[70vh] min-h-[480px] flex-col border border-hr-line-strong/70 bg-hr-panel">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-hr-line px-4 text-[11px]">
        {ticket.agent.running ? (
          <span className="inline-flex items-center gap-2 bg-hr-signal px-2 py-1 text-hr-ink-strong">
            <Pulse /> Claude is working
            {ticket.agent.stage && <span className="text-hr-ink-3">/ {ticket.agent.stage === "chat" ? "chat" : STAGE_LABELS[ticket.agent.stage].title}</span>}
          </span>
        ) : (
          <span className="inline-flex items-center gap-2 text-hr-ink-3">
            <Sq className="bg-hr-stone" /> Claude is idle
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {ticket.agent.running && (
            <Button size="sm" variant="outline" onClick={() => api.action(ticket.key, { action: "interrupt" })}>
              <Square className="size-3.5" /> Interrupt
            </Button>
          )}
          <Select value={stage} onValueChange={setStage}>
            <SelectTrigger size="sm" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All stages</SelectItem>
              {STAGES.map((s) => (
                <SelectItem key={s} value={s}>
                  {STAGE_LABELS[s].title}
                </SelectItem>
              ))}
              <SelectItem value="chat">Chat</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="flex-1 overflow-y-auto px-4 py-4"
      >
        <div ref={content} className="space-y-3">
          {!logLoaded ? (
            <div className="space-y-4" aria-hidden="true">
              {Array.from({ length: 7 }, (_, i) => (
                <div key={i} className="flex gap-2">
                  <Skeleton className="h-2.5 w-14" />
                  <Skeleton className="size-4" />
                  <SkeletonLines lines={i % 3 === 0 ? 2 : 1} className="flex-1" />
                </div>
              ))}
            </div>
          ) : shown.length === 0 ? <p className="py-10 text-center font-mono text-[11px] uppercase tracking-[0.04em] text-hr-ink-3">Nothing yet</p> : shown.map((e) => <Entry key={e.id} e={e} />)}
        </div>
      </div>
      <form
        className="m-4 mt-0 flex items-stretch border border-hr-line-strong"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <Textarea
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
          }}
          placeholder={ticket.agent.running ? "Message Claude while it works (⌘↵)" : "Ask Claude something about this ticket — resumes its session (⌘↵)"}
          className="min-h-[52px] resize-none border-0 bg-transparent focus-visible:shadow-[inset_2px_0_0_var(--hr-rust)]"
        />
        <Button type="submit" className="h-auto gap-3 pl-4 pr-3" disabled={sending || !text.trim()}>
          <span>Send</span>
          <ArrowBox diagonal />
        </Button>
      </form>
    </div>
  );
}
