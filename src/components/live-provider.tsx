"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { Interaction, LiveEvent, LogEntry, Ticket, TriageItem } from "@/lib/types";

type LogListener = (e: LogEntry) => void;

interface LiveState {
  tickets: Ticket[];
  interactions: Interaction[]; // every interaction seen this session (pending + recently closed)
  pending: Interaction[];
  connected: boolean;
  loaded: boolean;
  upsertTicket: (t: Ticket) => void;
  upsertInteraction: (i: Interaction) => void;
  onLog: (fn: LogListener) => () => void;
  refresh: () => Promise<void>;
  autoAllowAll: boolean;
  setAutoAllowAll: (enabled: boolean) => Promise<void>;
  /** Jira tickets in NEW and the triages run from the dashboard. */
  triage: TriageItem[];
  triageLoaded: boolean;
  /** The server runs newer dashboard code than this tab loaded: reload to see it. */
  stale: boolean;
}

const LiveContext = createContext<LiveState | null>(null);

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const [tickets, setTickets] = useState<Map<string, Ticket>>(new Map());
  const [interactions, setInteractions] = useState<Map<string, Interaction>>(new Map());
  const [connected, setConnected] = useState(false);
  const [stale, setStale] = useState(false);
  const loadedVersion = useRef<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [autoAllowAll, setAutoAllowState] = useState(false);
  const [triage, setTriage] = useState<Map<string, TriageItem>>(new Map());
  const [triageLoaded, setTriageLoaded] = useState(false);
  const logListeners = useRef(new Set<LogListener>());
  // Stable across renders: a new function on every ticket update made the chat re-subscribe and reload its log.
  const onLog = useCallback((fn: LogListener) => {
    logListeners.current.add(fn);
    return () => {
      logListeners.current.delete(fn);
    };
  }, []);

  const upsertTicket = useCallback((t: Ticket) => setTickets((m) => new Map(m).set(t.key, t)), []);
  const upsertInteraction = useCallback((i: Interaction) => setInteractions((m) => new Map(m).set(i.id, i)), []);

  const refresh = useCallback(async () => {
    const data = await api.list();
    setTickets(new Map(data.tickets.map((t) => [t.key, t])));
    setInteractions((m) => {
      const next = new Map([...m].filter(([, i]) => i.status !== "pending"));
      for (const i of data.interactions) next.set(i.id, i);
      return next;
    });
    setLoaded(true);
  }, []);

  const setAutoAllowAll = useCallback(async (enabled: boolean) => {
    try {
      const r = await api.setAutoAllow(enabled);
      setAutoAllowState(r.enabled);
      if (r.enabled) toast.success(r.approved ? `Auto-allow on · ${r.approved} waiting approval(s) accepted` : "Auto-allow on · Claude will not ask for permissions");
      else toast.message("Auto-allow off · Claude asks again before edits and commands");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, []);

  useEffect(() => {
    refresh().catch(() => setLoaded(true));
    api.autoAllow().then((r) => setAutoAllowState(r.enabled)).catch(() => {});
    api
      .triage()
      .then((r) => setTriage(new Map(r.items.map((i) => [i.key, i]))))
      .catch(() => {})
      .finally(() => setTriageLoaded(true));
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      es = new EventSource("/api/events");
      es.onopen = () => {
        setConnected(true);
        refresh().catch(() => {});
      };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        retry = setTimeout(connect, 2000);
      };
      es.onmessage = (msg) => {
        const e = JSON.parse(msg.data) as LiveEvent | { type: "ping"; v?: string };
        if (e.type === "ping" && e.v) {
          // The first version seen is the code this tab runs; a later, different one means the code changed since.
          loadedVersion.current ??= e.v;
          if (e.v !== loadedVersion.current) setStale(true);
        }
        if (e.type === "ticket") upsertTicket(e.ticket);
        else if (e.type === "ticket-removed")
          setTickets((m) => {
            const n = new Map(m);
            n.delete(e.key);
            return n;
          });
        else if (e.type === "interaction") upsertInteraction(e.interaction);
        else if (e.type === "interaction-removed")
          setInteractions((m) => {
            const n = new Map(m);
            for (const id of e.ids) n.delete(id);
            return n;
          });
        else if (e.type === "log") logListeners.current.forEach((fn) => fn(e.entry));
        else if (e.type === "auto-allow") setAutoAllowState(e.enabled);
        else if (e.type === "triage") setTriage((m) => new Map(m).set(e.item.key, e.item));
        else if (e.type === "triage-removed")
          setTriage((m) => {
            const n = new Map(m);
            n.delete(e.key);
            return n;
          });
      };
    };
    connect();
    return () => {
      clearTimeout(retry);
      es?.close();
    };
  }, [refresh, upsertTicket, upsertInteraction]);

  const value = useMemo<LiveState>(() => {
    const all = [...interactions.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      tickets: [...tickets.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      interactions: all,
      pending: all.filter((i) => i.status === "pending"),
      connected,
      loaded,
      upsertTicket,
      upsertInteraction,
      refresh,
      autoAllowAll,
      setAutoAllowAll,
      triage: [...triage.values()].sort((a, b) => b.created.localeCompare(a.created)),
      triageLoaded,
      stale,
      onLog,
    };
  }, [tickets, interactions, connected, loaded, upsertTicket, upsertInteraction, refresh, autoAllowAll, setAutoAllowAll, triage, triageLoaded, stale, onLog]);

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive() {
  const ctx = useContext(LiveContext);
  if (!ctx) throw new Error("useLive outside LiveProvider");
  return ctx;
}
