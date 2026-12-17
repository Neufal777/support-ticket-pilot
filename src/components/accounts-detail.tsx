"use client";

import Link from "next/link";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ArrowUpRight } from "lucide-react";
import { Section } from "@/components/page-shell";
import { Empty, Tile } from "@/components/stat-kit";
import { Sq } from "@/components/status";
import { fmtDays } from "@/lib/team-stats";
import { fmtMinutes } from "@/lib/usage";
import { cn } from "@/lib/utils";
import type { AccountDetail, AccountsResponse, OpenRow, WaitKind } from "@/server/accounts";
import { jiraBrowseUrl, useProject } from "@/lib/use-project";

const NONE_ID = "(none)";

const WAIT: Record<WaitKind, { label: string; dot: string; box: string }> = {
  customer: { label: "Customer", dot: "bg-hr-stone", box: "border-hr-line-strong bg-hr-highlight text-hr-ink-2" },
  you: { label: "You", dot: "bg-hr-rust", box: "border-hr-rust/70 bg-hr-rust/10 text-hr-ink-strong" },
  reviewer: { label: "Reviewer", dot: "bg-hr-rust", box: "border-hr-rust/50 text-hr-ink-strong" },
  claude: { label: "Claude", dot: "bg-hr-success", box: "border-hr-success/60 bg-hr-success/[0.08] text-hr-ink-strong" },
  external: { label: "Someone else", dot: "bg-hr-stone", box: "border-hr-line text-hr-ink-2" },
  team: { label: "Team", dot: "bg-hr-ink-4", box: "border-hr-line text-hr-ink-2" },
};

const otherName = (v: string | undefined, view: AccountDetail["view"]) => (!v || v === NONE_ID ? (view === "client" ? "No bank" : "No client") : v);
const meta = "font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3";

/** ABC-123 ↗ (Jira) and, when the dashboard has it, a link to its page. */
export function TicketKey({ k, dashboard }: { k: string; dashboard?: boolean }) {
  const project = useProject();
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <a href={jiraBrowseUrl(project.jiraBaseUrl, k)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
        {k} <ArrowUpRight className="size-3" />
      </a>
      {dashboard && (
        <Link href={`/tickets/${k}`} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 underline decoration-hr-line underline-offset-4 hover:text-hr-ink-strong">
          Dashboard
        </Link>
      )}
    </span>
  );
}

function WaitBadge({ row }: { row: OpenRow }) {
  const w = WAIT[row.waitKind];
  return (
    <span
      className={cn("inline-flex max-w-full items-center gap-1.5 border px-2 py-1 font-mono text-[10px] uppercase tracking-[0.06em]", w.box)}
      title={row.waitDetail ? `${w.label}: ${row.waitDetail}` : w.label}
    >
      <Sq className={w.dot} />
      <span className="truncate">{row.waitingOn}</span>
    </span>
  );
}

function OpenList({ d }: { d: AccountDetail }) {
  if (!d.open.length) return <Empty>Nothing open right now.</Empty>;
  return (
    <ol>
      {d.open.map((o) => (
        <li key={o.key} className="grid gap-x-8 gap-y-3 border-t border-hr-line py-5 md:grid-cols-[130px_minmax(0,1fr)_minmax(0,180px)] 2xl:grid-cols-[150px_minmax(0,1fr)_minmax(0,220px)] md:items-start">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 md:flex-col md:items-start">
            <TicketKey k={o.key} dashboard={Boolean(o.dashboard)} />
            <span className={meta}>{fmtDays(o.ageMs)} old</span>
          </div>
          <div className="min-w-0">
            <p className="text-[15px] leading-[1.4] text-hr-ink-strong [overflow-wrap:anywhere]">{o.summary}</p>
            <p className={cn("mt-1.5 flex flex-wrap gap-x-3 gap-y-1", meta)}>
              <span className="text-hr-ink-2">{o.status}</span>
              <span>{otherName(o.other, d.view)}</span>
              {o.owner && <span>{o.owner}</span>}
              {o.reopens > 0 && <span className="text-hr-alert">reopened ×{o.reopens}</span>}
              {o.dashboard && <span>pilot · {o.dashboard}</span>}
            </p>
          </div>
          <div className="min-w-0 space-y-1.5 md:text-right">
            <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">Waiting on</span>
            <WaitBadge row={o} />
            {o.waitDetail && <p className="text-[12px] leading-snug text-hr-ink-3 [overflow-wrap:anywhere]">{o.waitDetail}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Resolved({ d, periodLabel }: { d: AccountDetail; periodLabel: string }) {
  const r = d.resolved;
  return (
    <>
      <div className="mb-10 grid grid-cols-2 gap-px border border-hr-line bg-hr-line 2xl:grid-cols-4">
        <Tile label="Resolved (Done)" value={String(r.count)} note={`${r.cancelled} cancelled · last ${periodLabel}`} />
        <Tile label="Median time to resolve" value={fmtDays(r.ttrMedian)} note={r.count ? `created → Done · n=${r.count}` : "nothing resolved"} />
        <Tile label="Reopened" value={String(r.reopened)} note={`tickets reopened in the last ${periodLabel}`} />
        <Tile label="Open now" value={String(d.open.length)} note={`${d.open.filter((o) => o.waitKind === "customer").length} waiting for the customer`} />
      </div>
      {r.list.length ? (
        <ol>
          {r.list.map((x) => (
            <li key={x.key} className="grid gap-x-8 gap-y-2 border-t border-hr-line py-4 md:grid-cols-[150px_minmax(0,1fr)_auto] md:items-baseline">
              <TicketKey k={x.key} dashboard={x.dashboard} />
              <div className="min-w-0">
                <p className="text-[14px] leading-[1.4] text-hr-ink-strong [overflow-wrap:anywhere]">{x.summary}</p>
                <p className={cn("mt-1 flex flex-wrap gap-x-3", meta)}>
                  <span>{otherName(x.other, d.view)}</span>
                  {x.reopens > 0 && <span className="text-hr-alert">reopened ×{x.reopens}</span>}
                </p>
              </div>
              <span className={cn(meta, "tabular-nums md:text-right")}>
                {format(new Date(x.resolvedAt), "dd MMM")} · {fmtDays(x.ttrMs)}
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <Empty>Nothing resolved in the last {periodLabel}.</Empty>
      )}
    </>
  );
}

function Connections({ d }: { d: AccountDetail }) {
  if (!d.connections.length && !d.verifyFailed.length)
    return <Empty>No failing connection on the tickets the pilot worked on (open, or resolved in the period). Tickets outside the dashboard have no connection data.</Empty>;
  return (
    <div className="space-y-10">
      {d.connections.length > 0 && (
        <ol>
          {d.connections.map((c) => (
            <li key={c.token} className="grid gap-x-8 gap-y-2 border-t border-hr-line py-4 md:grid-cols-[150px_minmax(0,1fr)_auto] md:items-baseline">
              <span className="min-w-0">
                {c.platformUrl ? (
                  <a href={c.platformUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12px] text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                    {c.token} <ArrowUpRight className="size-3" />
                  </a>
                ) : (
                  <span className="font-mono text-[12px] text-hr-ink-strong">{c.token}</span>
                )}
              </span>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-[14px] text-hr-ink-strong">
                  <Sq className="bg-hr-alert" />
                  <span className="[overflow-wrap:anywhere]">
                    {c.resultStatus ?? c.status}
                    {c.taskType ? ` · ${c.taskType}` : ""}
                  </span>
                </p>
                {c.error && <p className="mt-1 text-[12px] leading-snug text-hr-ink-3 [overflow-wrap:anywhere]">{c.error}</p>}
                <p className={cn("mt-1 flex flex-wrap gap-x-3", meta)}>
                  {c.bank && <span>{c.bank}</span>}
                  {c.alias && <span>{c.alias}</span>}
                  <span>{c.source === "verify" ? "production check" : "before triage"}</span>
                  <Link href={`/tickets/${c.ticket}`} className="underline decoration-hr-line underline-offset-4 hover:text-hr-ink-strong">
                    {c.ticket}
                  </Link>
                </p>
              </div>
              <span className={cn(meta, "md:text-right")}>{c.at ? formatDistanceToNowStrict(new Date(c.at), { addSuffix: true }) : "—"}</span>
            </li>
          ))}
        </ol>
      )}
      {d.verifyFailed.length > 0 && (
        <div>
          <p className="hr-eyebrow mb-3 text-[10px]">Production check not OK</p>
          <ol>
            {d.verifyFailed.map((v) => (
              <li key={v.ticket} className="grid gap-x-8 gap-y-2 border-t border-hr-line py-4 md:grid-cols-[150px_minmax(0,1fr)_auto] md:items-baseline">
                <TicketKey k={v.ticket} dashboard />
                <div className="min-w-0">
                  <p className="text-[14px] leading-[1.4] text-hr-ink-strong [overflow-wrap:anywhere]">{v.summary}</p>
                  {v.note && <p className="mt-1 text-[12px] leading-snug text-hr-ink-3 [overflow-wrap:anywhere]">{v.note}</p>}
                </div>
                <span className={cn(meta, "md:text-right")}>{v.checkedAt ? formatDistanceToNowStrict(new Date(v.checkedAt), { addSuffix: true }) : "—"}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

function Fixes({ d }: { d: AccountDetail }) {
  if (!d.fixes.length) return <Empty>No merged fix from the pilot for this {d.view === "client" ? "client" : "bank"} yet.</Empty>;
  return (
    <ol>
      {d.fixes.map((f) => (
        <li key={`${f.ticket}:${f.pass}:${f.prNumber}`} className="grid gap-x-8 gap-y-2 border-t border-hr-line py-5 md:grid-cols-[150px_minmax(0,1fr)_auto] md:items-baseline">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 md:flex-col md:items-start">
            <TicketKey k={f.ticket} dashboard />
            {f.pass > 1 && <span className={meta}>pass {f.pass}</span>}
          </div>
          <div className="min-w-0">
            <p className="text-[15px] leading-[1.4] text-hr-ink-strong [overflow-wrap:anywhere]">
              {f.prUrl ? (
                <a href={f.prUrl} target="_blank" rel="noreferrer" className="underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                  {f.prTitle ?? `PR #${f.prNumber}`}
                </a>
              ) : (
                (f.prTitle ?? `PR #${f.prNumber ?? "?"}`)
              )}
              {f.prNumber && f.prTitle && <span className="ml-2 font-mono text-[11px] text-hr-ink-3">#{f.prNumber}</span>}
            </p>
            {f.fix && <p className="mt-1.5 text-[13px] leading-[1.55] text-hr-ink-2 [overflow-wrap:anywhere]">{f.fix}</p>}
            {f.rootCause && (
              <p className="mt-1.5 text-[12px] leading-[1.55] text-hr-ink-3 [overflow-wrap:anywhere]">
                <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">Root cause · </span>
                {f.rootCause}
              </p>
            )}
          </div>
          <span className={cn(meta, "inline-flex items-center gap-1.5 md:justify-end")}>
            {f.inPeriod && <Sq className="bg-hr-success" />}
            {f.mergedAt ? format(new Date(f.mergedAt), "dd MMM yyyy") : "merged"}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Problems({ d }: { d: AccountDetail }) {
  if (!d.breakdown.length && !d.incidents.length) return <Empty>No ticket open or resolved in the period.</Empty>;
  const max = Math.max(1, ...d.breakdown.map((b) => b.open + b.resolved));
  return (
    <div className="grid gap-12 2xl:grid-cols-2">
      <div>
        <p className="hr-eyebrow mb-4 text-[10px]">{d.view === "client" ? "Per bank / driver" : "Per client"} · open + resolved</p>
        <ol className="space-y-1">
          {d.breakdown.map((b) => (
            <li key={b.name} className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)_64px] items-center gap-3 py-1">
              <span className="truncate text-[13px] text-hr-ink-strong" title={otherName(b.name, d.view)}>
                {otherName(b.name, d.view)}
              </span>
              <span className="relative flex h-[10px]" aria-hidden="true">
                <span className="bg-hr-ink-strong" style={{ width: `${(b.open / max) * 100}%` }} />
                <span className="bg-hr-stone/70" style={{ width: `${(b.resolved / max) * 100}%` }} />
              </span>
              <span className="text-right font-mono text-[11px] tabular-nums text-hr-ink-2">
                {b.open} · {b.resolved}
              </span>
            </li>
          ))}
        </ol>
        <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-hr-ink-3">
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="inline-block h-2.5 w-4 bg-hr-ink-strong" /> open
          </span>
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="inline-block h-2.5 w-4 bg-hr-stone/70" /> resolved in the period
          </span>
        </p>
      </div>
      <div>
        <p className="hr-eyebrow mb-4 text-[10px]">Incident type (Jira)</p>
        {d.incidents.length ? (
          <ul className="flex flex-wrap gap-2">
            {d.incidents.map((i) => (
              <li key={i.name} className="border border-hr-line px-2.5 py-1 text-[12px] text-hr-ink-2">
                {i.name} <span className="font-mono tabular-nums text-hr-ink-3">{i.n}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-hr-ink-3">Not set on these tickets.</p>
        )}
      </div>
    </div>
  );
}

function Cost({ d, cost }: { d: AccountDetail; cost: AccountsResponse["cost"] }) {
  const c = d.cost;
  return (
    <>
      <div className="grid grid-cols-2 gap-px border border-hr-line bg-hr-line md:grid-cols-3">
        <Tile label="Claude cost (estimate)" value={c.eur === null ? "—" : `€${c.eur.toFixed(2)}`} note={c.eur === null ? "billing not set up" : "subscription share, all passes"} />
        <Tile label="Claude time" value={fmtMinutes(c.activeMs)} note={c.tickets ? `${fmtMinutes(c.tickets ? c.activeMs / c.tickets : 0)} per ticket` : "no ticket on the dashboard"} />
        <Tile label="Tickets on the pilot" value={String(c.tickets)} note="every ticket the dashboard worked on" />
      </div>
      {!cost.configured && (
        <p className="mt-4 max-w-[64ch] text-[13px] leading-[1.6] text-hr-ink-3">
          The € estimate needs {cost.missing.join(" and ") || "the billing basis"}.{" "}
          <Link href="/pilot" className="text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
            Set it up in Pilot
          </Link>
          .
        </p>
      )}
    </>
  );
}

export function AccountDetailView({ d, cost, periodLabel }: { d: AccountDetail; cost: AccountsResponse["cost"]; periodLabel: string }) {
  const project = useProject();
  return (
    <div>
      <Section id="open" n={1} title="Open now" sub="Status, age and who each ticket is waiting on">
        <OpenList d={d} />
      </Section>
      <Section id="resolved" n={2} title="Resolved" sub={`Done in the last ${periodLabel}`}>
        <Resolved d={d} periodLabel={periodLabel} />
      </Section>
      <Section id="problems" n={3} title="Main problems" sub={`Open now and resolved in the last ${periodLabel}`}>
        <Problems d={d} />
      </Section>
      <Section id="connections" n={4} title="Connections with problems" sub={`Latest ${project.platform?.label ?? "platform"} task not OK, and failed production checks`}>
        <Connections d={d} />
      </Section>
      <Section id="fixes" n={5} title="What was fixed" sub="Merged pull requests from the pilot, every pass · green = in the period">
        <Fixes d={d} />
      </Section>
      <Section id="cost" n={6} title="Claude cost & time" sub="Summed over the dashboard tickets">
        <Cost d={d} cost={cost} />
      </Section>
      <Section id="report" n={7} title="Report" sub="What “Copy report” puts on the clipboard (Spanish, markdown)">
        <pre className="max-w-[80ch] whitespace-pre-wrap border border-hr-line bg-hr-panel px-5 py-4 font-mono text-[12px] leading-[1.6] text-hr-ink-2 [overflow-wrap:anywhere]">{d.report}</pre>
      </Section>
    </div>
  );
}
