"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Empty } from "@/components/stat-kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtDuration } from "@/lib/metrics";
import { fmtMinutes } from "@/lib/usage";
import { cn } from "@/lib/utils";
import type { CostBasis } from "@/server/cost";
import type { BreakdownRow } from "@/server/pilot-report";

export const fmtEur = (n?: number | null) => (n === null || n === undefined ? "—" : `€${n < 100 ? n.toFixed(2) : Math.round(n).toLocaleString("en")}`);

const FORMULA =
  "A ticket costs its share of the week: seat €/week × the ticket's Claude usage ÷ the week's capacity, where the capacity is the usage seen on this Mac since the weekly reset ÷ the “All models” % used on claude.ai.";

/** Seat price + weekly % used, posted to /api/cost. Only filled fields are sent. */
function CostForm({ basis, onSaved, onCancel }: { basis: CostBasis; onSaved: () => void; onCancel?: () => void }) {
  const [seat, setSeat] = useState(basis.seatEurPerMonth ? String(basis.seatEurPerMonth) : "");
  const [pct, setPct] = useState(basis.weeklyUsedPct ? String(basis.weeklyUsedPct) : "");
  const [busy, setBusy] = useState(false);
  const seatN = Number(seat.replace(",", "."));
  const pctN = Number(pct.replace(",", "."));
  const seatOk = seat.trim() !== "" && Number.isFinite(seatN) && seatN >= 0;
  const pctOk = pct.trim() !== "" && Number.isFinite(pctN) && pctN >= 0 && pctN <= 100;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!seatOk && !pctOk) return;
    setBusy(true);
    try {
      const body: Record<string, number> = {};
      if (seatOk) body.seatEurPerMonth = seatN;
      if (pctOk) body.weeklyUsedPct = pctN;
      const r = await fetch("/api/cost", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast.success("Cost inputs saved");
      onSaved();
    } catch (err) {
      toast.error(`Could not save: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={save} className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1.5">
        <span className="hr-eyebrow text-[10px]">Seat €/month</span>
        <Input inputMode="decimal" value={seat} onChange={(e) => setSeat(e.target.value)} placeholder="e.g. 180" className="h-8 w-28 font-mono text-[12px]" aria-invalid={seat !== "" && !seatOk} />
      </label>
      <label className="grid gap-1.5">
        <span className="hr-eyebrow text-[10px]">All models % used this week</span>
        <Input inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="claude.ai → Settings → Usage" className="h-8 w-56 font-mono text-[12px]" aria-invalid={pct !== "" && !pctOk} />
      </label>
      <Button type="submit" size="sm" disabled={busy || (!seatOk && !pctOk)}>
        {busy && <Loader2 className="animate-spin" />}
        Save
      </Button>
      {onCancel && (
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </form>
  );
}

/** What the € figures stand on, and the inputs to set or refresh them. */
export function CostBasisPanel({ basis, onSaved }: { basis: CostBasis; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const read = basis.weeklyUsedAt ? formatDistanceToNowStrict(new Date(basis.weeklyUsedAt), { addSuffix: true }) : undefined;
  return (
    <div className="border border-hr-line bg-hr-panel px-5 py-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <span className="hr-eyebrow text-[10px]">Cost basis · subscription estimate</span>
        {basis.configured && (
          <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
            Week from {new Date(basis.weekStart).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short" })}
          </span>
        )}
      </div>
      {basis.configured ? (
        <>
          <p className="mt-3 text-[14px] leading-[1.6] text-hr-ink-2">
            Seat <span className="tabular-nums text-hr-ink-strong">{fmtEur(basis.seatEurPerMonth)}</span>/month ({fmtEur(basis.weekEur)}/week) · this week{" "}
            <span className="tabular-nums text-hr-ink-strong">{basis.weeklyUsedPct}%</span> used{read ? `, read ${read}` : ""}.
            {basis.scanning && <span className="text-hr-ink-3"> Reading this week&apos;s transcripts…</span>}
          </p>
          <p className="mt-2 max-w-[80ch] text-[12px] leading-[1.6] text-hr-ink-3">{FORMULA} The rate of the current week is applied to every ticket.</p>
          <div className="mt-4">
            {editing ? (
              <CostForm
                basis={basis}
                onCancel={() => setEditing(false)}
                onSaved={() => {
                  setEditing(false);
                  onSaved();
                }}
              />
            ) : (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                Update weekly %
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="mt-3 text-[14px] leading-[1.6] text-hr-ink-2">
            The € figures need {basis.missing.length ? basis.missing.join(", ") : "this week's usage"}.
          </p>
          <p className="mt-2 max-w-[80ch] text-[12px] leading-[1.6] text-hr-ink-3">{FORMULA}</p>
          <div className="mt-4">
            <CostForm basis={basis} onSaved={onSaved} />
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ breakdown table

type Col = { id: keyof BreakdownRow; label: string; title: string; fmt: (r: BreakdownRow) => string };
const COLS: Col[] = [
  { id: "eur", label: "€ est.", title: "Estimated Claude cost on the subscription", fmt: (r) => fmtEur(r.eur) },
  { id: "activeMs", label: "Claude", title: "Time Claude was working", fmt: (r) => fmtMinutes(r.activeMs) },
  { id: "decisions", label: "Decisions", title: "Cards you answered", fmt: (r) => String(r.decisions) },
  { id: "waitMs", label: "Waiting for you", title: "Time a card was waiting for you (overlapping cards count once)", fmt: (r) => (r.waitMs ? fmtDuration(r.waitMs) : "—") },
  {
    id: "wallMs",
    label: "Added → resolved",
    title: "Wall time from added to the dashboard to Jira Done (groups: median of the resolved ones)",
    fmt: (r) => (r.wallMs === undefined ? "—" : `${fmtDuration(r.wallMs)}${r.open ? "+" : ""}`),
  },
];

const VIEWS = [
  { id: "tickets", label: "By ticket" },
  { id: "clients", label: "By client" },
  { id: "drivers", label: "By driver" },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];

export function CostBreakdown({ data, costKnown }: { data: Record<ViewId, BreakdownRow[]>; costKnown: boolean }) {
  const [view, setView] = useState<ViewId>("tickets");
  const [sort, setSort] = useState<{ col: keyof BreakdownRow | "label" | "tickets"; desc: boolean }>({ col: costKnown ? "eur" : "activeMs", desc: true });
  const rows = useMemo(() => {
    const val = (r: BreakdownRow) => {
      const v = r[sort.col as keyof BreakdownRow];
      // Without a cost basis € is null everywhere: sort by the units it would be computed from.
      if (sort.col === "eur") return r.eur ?? r.units;
      return v;
    };
    return [...data[view]].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === "string" || typeof y === "string" ? String(x ?? "").localeCompare(String(y ?? "")) : (Number(x ?? -1) || 0) - (Number(y ?? -1) || 0);
      return sort.desc ? -c : c;
    });
  }, [data, view, sort]);

  const head = (col: typeof sort.col, label: string, title: string, right = true) => {
    const active = sort.col === col;
    return (
      <TableHead key={col} className={cn(right && "text-right")} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}>
        <button
          type="button"
          title={title}
          onClick={() => setSort((s) => ({ col, desc: s.col === col ? !s.desc : col !== "label" }))}
          className={cn(
            "inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
            active ? "text-hr-ink-strong" : "text-hr-ink-3 hover:text-hr-ink-strong",
          )}
        >
          {label}
          <span aria-hidden="true" className="w-2 text-[9px]">
            {active ? (sort.desc ? "↓" : "↑") : ""}
          </span>
        </button>
      </TableHead>
    );
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex border border-hr-line" role="group" aria-label="Group by">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view === v.id}
              onClick={() => setView(v.id)}
              className={cn(
                "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
                view === v.id ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
          {rows.length} row{rows.length === 1 ? "" : "s"} · tickets added in the period
        </span>
      </div>
      {rows.length === 0 ? (
        <Empty>No ticket was added to the dashboard in this period.</Empty>
      ) : (
        <div className="max-h-[560px] overflow-auto border border-hr-line">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-hr-panel">
              <TableRow>
                {head("label", view === "tickets" ? "Ticket" : view === "clients" ? "Client" : "Driver", "Sort by name", false)}
                {view !== "tickets" && head("tickets", "Tickets", "Tickets added (resolved)")}
                {COLS.map((c) => head(c.id, c.label, c.title))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="max-w-[340px] text-xs">
                    {view === "tickets" ? (
                      <Link href={`/tickets/${r.id}`} className="font-mono underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong">
                        {r.label}
                      </Link>
                    ) : (
                      <span className="text-hr-ink-strong">{r.label}</span>
                    )}
                    {r.sub && <span className="mt-0.5 block truncate text-[11px] text-hr-ink-3" title={r.sub}>{r.sub}</span>}
                  </TableCell>
                  {view !== "tickets" && (
                    <TableCell className="text-right font-mono text-xs tabular-nums">
                      {r.tickets}
                      <span className="ml-1 text-hr-ink-4">({r.resolved})</span>
                    </TableCell>
                  )}
                  {COLS.map((c) => (
                    <TableCell key={c.id} className="text-right font-mono text-xs tabular-nums">
                      {c.fmt(r)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {!costKnown && <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-4">€ is empty until the cost basis is set · sorting by € uses Claude usage meanwhile</p>}
    </div>
  );
}
