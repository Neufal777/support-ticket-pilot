"use client";

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Page, RailCard, RailStats, Section, ToolbarLabel } from "@/components/page-shell";
import { useLive } from "@/components/live-provider";
import { CardSkeleton, groupTickets, TICKET_GRID, TicketCard } from "@/components/ticket-card";
import { Input } from "@/components/ui/input";
import type { Ticket } from "@/lib/types";

const DAY = 86_400_000;

/** Resolved tickets (Done in Jira), newest first. A ticket Claude works on again goes back to the dashboard meanwhile. */
export default function ArchivePage() {
  const { tickets, loaded } = useLive();
  const [q, setQ] = useState("");
  const done = useMemo(() => groupTickets(tickets).done.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [tickets]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? done.filter((t) => matches(t, needle)) : done;
  const since = (days: number) => done.filter((t) => Date.now() - new Date(t.updatedAt).getTime() < days * DAY).length;

  return (
    <Page
      eyebrow="Tickets"
      title="Archive"
      description="Every resolved ticket: done in Jira, nothing left to do. A ticket that is reopened or that Claude works on again goes back to the dashboard."
      toolbar={
        <div className="flex items-center gap-3">
          <ToolbarLabel>Search</ToolbarLabel>
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-hr-ink-3" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Key, summary, bank, branch…" className="h-[30px] pl-8 text-[12px]" aria-label="Search the archive" />
          </div>
        </div>
      }
      aside={
        <RailCard label="Archive" title="Resolved">
          <RailStats
            items={[
              { label: "All", value: done.length },
              { label: "Last 7 days", value: since(7) },
              { label: "Last 30 days", value: since(30) },
              { label: "Shown", value: shown.length },
            ]}
          />
        </RailCard>
      }
    >
      <Section title="Resolved" sub={needle ? `${shown.length} of ${done.length} match “${q.trim()}”` : "Done in Jira · newest first"}>
        {!loaded ? (
          <div className={TICKET_GRID}>
            {Array.from({ length: 6 }, (_, i) => (
              <CardSkeleton key={i} />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="border-t border-hr-line pt-6 text-[15px] text-hr-ink-2">{done.length ? "No resolved ticket matches the search." : "No resolved tickets yet."}</p>
        ) : (
          <div className={TICKET_GRID}>
            {shown.map((t) => (
              <TicketCard key={t.key} ticket={t} attention={0} />
            ))}
          </div>
        )}
      </Section>
    </Page>
  );
}

function matches(t: Ticket, needle: string) {
  return [t.key, ...(t.group?.keys ?? []), t.jira?.summary, t.jira?.status, t.workspace?.branch, ...(t.jira?.labels ?? [])]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase().includes(needle));
}
