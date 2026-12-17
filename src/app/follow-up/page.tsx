"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Page, RailCard, RailNote, RailStats, Section } from "@/components/page-shell";
import { Empty } from "@/components/stat-kit";
import { Pulse, Sq } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton";
import type { FollowUpState, ReauthConnection, ReauthItem } from "@/lib/follow-up";
import { cn } from "@/lib/utils";

type Response = FollowUpState & { checkMinutes: number; browseUrl: string; platform?: string };

const DAY = 86_400_000;
const days = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / DAY));
const ago = (iso: string) => formatDistanceToNowStrict(new Date(iso), { addSuffix: true });

const CONNECTION_STATE: Record<ReauthConnection["state"], { label: string; dot: string }> = {
  reauthenticated: { label: "Re-authenticated", dot: "bg-hr-success" },
  "still-sca": { label: "Still asks for SCA", dot: "bg-hr-alert" },
  waiting: { label: "No run since the request", dot: "bg-hr-stone" },
  unknown: { label: "Could not read the platform", dot: "bg-hr-stone" },
};

function ExtLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn("underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong", className)}>
      {children}
    </a>
  );
}

// ------------------------------------------------------------------ reauths

function ReauthRow({ r, browse }: { r: ReauthItem; browse: string }) {
  const waited = days(r.since);
  return (
    <li className={cn("grid gap-x-8 gap-y-4 border-t border-hr-line px-4 py-6 2xl:grid-cols-[minmax(0,1fr)_minmax(0,360px)]", r.reauthenticated && "bg-hr-highlight")}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ExtLink href={`${browse}${r.key}`} className="font-mono text-[12px] text-hr-ink-strong">
            {r.key}
          </ExtLink>
          {r.source === "pipeline" && (
            <Link href={`/tickets/${r.key}`} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 underline decoration-hr-line underline-offset-4 hover:text-hr-ink-strong">
              Ticket Pilot
            </Link>
          )}
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{r.status}</span>
          {r.client && <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">· {r.client}</span>}
        </div>
        <p className="mt-2 text-pretty text-[15px] leading-snug text-hr-ink-strong">{r.summary}</p>
        <p className="mt-2 text-[12px] text-hr-ink-3">
          {r.reauthenticated ? (
            <span className="inline-flex items-center gap-2 text-hr-ink-strong">
              <Sq className="bg-hr-success" /> The customer re-authenticated {ago(r.reauthAt!)}
              {r.source === "pipeline" ? " · Ticket Pilot is checking production" : " · tell the team on Jira"}
            </span>
          ) : (
            <>
              Asked {format(new Date(r.since), "dd MMM yyyy")}
              {r.askedBy ? ` by ${r.askedBy}` : ""} · <span className="text-hr-ink-strong tabular-nums">{waited === 0 ? "today" : `${waited} day${waited === 1 ? "" : "s"} waiting`}</span>
            </>
          )}
        </p>
      </div>
      <ul className="space-y-2">
        {r.connections.length ? (
          r.connections.map((c) => {
            const st = CONNECTION_STATE[c.state];
            return (
              <li key={c.token} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[12px]">
                {c.url ? (
                  <ExtLink href={c.url} className="font-mono text-hr-ink-strong">
                    {c.token}
                  </ExtLink>
                ) : (
                  <span className="font-mono text-hr-ink-strong">{c.token}</span>
                )}
                <span className="inline-flex items-center gap-1.5 text-hr-ink-2">
                  <Sq className={cn("self-center", st.dot)} /> {c.state === "reauthenticated" && c.reauthAt ? `${st.label} ${ago(c.reauthAt)}` : st.label}
                </span>
                {c.lastTask && (
                  <span className="w-full font-mono text-[10px] text-hr-ink-4">
                    last run {c.lastTask.startAt ? format(new Date(c.lastTask.startAt), "dd MMM HH:mm") : "?"} · {c.lastTask.resultStatus ?? c.lastTask.status}
                    {c.bank ? ` · ${c.bank}` : ""}
                  </span>
                )}
                {c.state === "reauthenticated" && c.reauthAt && c.lastTask?.startAt && c.lastTask.startAt > c.reauthAt && c.lastTask.ok === false && (
                  <span className="inline-flex w-full items-center gap-1.5 text-[11px] text-hr-alert">
                    <Sq className="bg-hr-alert" /> But the newest run failed again ({c.lastTask.resultStatus ?? c.lastTask.status}): it may need another reauth
                  </span>
                )}
                {c.error && <span className="w-full text-[11px] text-hr-alert">{c.error}</span>}
              </li>
            );
          })
        ) : (
          <li className="text-[12px] text-hr-ink-3">No connection id in the ticket: check it by hand.</li>
        )}
      </ul>
    </li>
  );
}

const HEADER = {
  eyebrow: "Waiting on the customer",
  title: "Follow-up",
  description: "Every connection waiting for the customer to re-authenticate, in one place, marked as soon as a run logs in again.",
};

export default function FollowUpPage() {
  const [data, setData] = useState<Response | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/follow-up", { cache: "no-store" });
      setData(await r.json());
    } catch {
      /* keep the last good data */
    }
  }, []);

  const checking = data?.checking;
  useEffect(() => {
    void load();
    const id = setInterval(load, checking ? 3000 : 60_000);
    return () => clearInterval(id);
  }, [load, checking]);

  const checkNow = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/follow-up", { method: "POST" });
      const d = await r.json();
      if (!d.ok) toast.error(d.message);
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <FollowUpSkeleton />;

  const waiting = data.reauths.filter((r) => !r.reauthenticated);
  const done = data.reauths.filter((r) => r.reauthenticated);
  const longest = waiting.length ? Math.max(...waiting.map((r) => days(r.since))) : undefined;
  const stillSca = waiting.filter((r) => r.connections.some((c) => c.state === "still-sca")).length;
  const noToken = waiting.filter((r) => !r.connections.length).length;

  return (
    <Page
      {...HEADER}
      actions={
        <>
          <span className="inline-flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            {data.checking ? (
              <>
                <Pulse /> Reading Jira and {data?.platform ?? "the platform"}
              </>
            ) : data.error ? (
              <span className="inline-flex items-center gap-2 text-hr-alert" title={data.error}>
                <Sq className="bg-hr-alert" /> Check failed
              </span>
            ) : data.checkedAt ? (
              <span>checked {ago(data.checkedAt)}</span>
            ) : null}
          </span>
          <Button variant="outline" size="sm" className="h-[30px] gap-2 px-2.5 font-mono text-[10px] uppercase" disabled={busy || data.checking} onClick={checkNow}>
            {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Check now
          </Button>
        </>
      }
      aside={
        <RailCard label="Follow-up" title="Reauths">
          <RailStats
            items={[
              { label: "Waiting for a reauth", value: waiting.length, note: longest !== undefined ? `longest ${longest} days` : "none" },
              { label: "Re-authenticated", value: done.length, note: done.length ? "the customer did it: act on these" : "none yet" },
              { label: "A run asked for SCA again", value: stillSca, note: "after the request, still not done" },
              { label: "No connection id", value: noToken, note: noToken ? "cannot be checked: look by hand" : "all can be checked" },
            ].map((m) => ({ ...m, title: `${m.label} · ${m.note}` }))}
          />
          <RailNote>Re-checked every {data.checkMinutes} min against the newest {data.platform ?? "platform"} runs</RailNote>
          <RailNote>
            From the tickets Ticket Pilot waits on, the 2FA status and Waiting for customer tickets whose comments ask for a reauth · re-authenticated = a run after the request
            logged in
          </RailNote>
        </RailCard>
      }
    >
      <Section id="reauths" n={1} title="Pending reauths" sub="Re-authenticated first, then the longest wait">
        {!data.checkedAt ? (
          <div className="space-y-6">
            <Empty>Reading Jira and the newest {data.platform ?? "platform"} runs for the first time…</Empty>
            <SkeletonLines lines={6} />
          </div>
        ) : data.reauths.length ? (
          <ol>
            {data.reauths.map((r) => (
              <ReauthRow key={r.key} r={r} browse={data.browseUrl} />
            ))}
          </ol>
        ) : (
          <Empty>No ticket is waiting for a customer reauth.</Empty>
        )}
      </Section>
    </Page>
  );
}

function FollowUpSkeleton() {
  return (
    <div aria-busy="true">
      <Page
        {...HEADER}
        actions={<Skeleton className="h-[30px] w-28" />}
        aside={
          <RailCard label="Follow-up" title="Reauths">
            <RailStats
              items={["Waiting for a reauth", "Re-authenticated", "A run asked for SCA again", "No connection id"].map((label) => ({ label, value: <Skeleton className="h-[22px] w-10" />, note: <Skeleton className="h-3 w-24" /> }))}
            />
            <RailNote>
              <Skeleton className="h-2.5 w-48" />
            </RailNote>
          </RailCard>
        }
      >
        <Section id="reauths" n={1} title="Pending reauths" sub="Re-authenticated first, then the longest wait">
          <div className="space-y-6">
            {Array.from({ length: 5 }, (_, i) => (
              <div key={i} className="grid gap-8 border-t border-hr-line pt-6 2xl:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
                <SkeletonLines lines={2} />
                <SkeletonLines lines={2} />
              </div>
            ))}
          </div>
        </Section>
      </Page>
    </div>
  );
}
