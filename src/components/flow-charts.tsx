"use client";

import { format } from "date-fns";
import { Empty, useTip } from "@/components/stat-kit";
import { Sq } from "@/components/status";
import type { Heatmap, MonteCarlo, WeekFlow } from "@/lib/flow";
import { cn } from "@/lib/utils";

const pct = (x?: number) => (x === undefined ? "—" : `${Math.round(x * 100)}%`);
export const fmtDay = (day?: string, pattern = "EEE dd MMM") => (day ? format(new Date(`${day}T00:00:00`), pattern) : "—");
const HATCH = "repeating-linear-gradient(45deg, transparent 0 3px, color-mix(in srgb, var(--hr-surface) 60%, transparent) 3px 5px)";

/** Round axis maximum with 3–4 ticks. */
function niceTicks(max: number) {
  if (max <= 0) return { top: 1, ticks: [0, 1] };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) };
}

export function Legend({ items }: { items: { label: string; className: string; style?: React.CSSProperties }[] }) {
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2" aria-label="Legend">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-2 text-[12px] text-hr-ink-2">
          <span aria-hidden="true" className={cn("inline-block h-2.5 w-4", i.className)} style={i.style} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ finishing-day histogram

const MARKS = [
  { key: "p50", label: "p50" },
  { key: "p85", label: "p85" },
  { key: "p95", label: "p95" },
] as const;

/** How many runs empty the backlog on each day, binned, with the p50 / p85 / p95 days marked. */
export function FinishHistogram({ mc, today, height = 200 }: { mc: MonteCarlo; today: string; height?: number }) {
  const { box, show, hide, node } = useTip();
  if (mc.never === mc.runs) return <Empty>None of the {mc.runs.toLocaleString()} simulated runs empties the backlog within a year, so there is no finishing day to plot.</Empty>;
  let last = 0;
  mc.finish.forEach((n, d) => {
    if (n) last = d;
  });
  const span = last + 1;
  const width = Math.max(1, Math.ceil(span / 48));
  const nb = Math.ceil(span / width);
  const bins = Array.from({ length: nb }, (_, i) => mc.finish.slice(i * width, i * width + width).reduce((a, b) => a + b, 0));
  const max = Math.max(1, ...bins, mc.never);
  const cumulative: number[] = [];
  bins.reduce((acc, n, i) => (cumulative[i] = acc + n), 0);
  const ticks = [...new Set([0, Math.round(nb / 4), Math.round(nb / 2), Math.round((3 * nb) / 4), nb - 1])].filter((i) => i >= 0 && i < nb);
  const dayLabel = (i: number) => (width === 1 ? `day ${i * width}` : `days ${i * width}–${i * width + width - 1}`);
  const addDays = (d: number) => format(new Date(new Date(`${today}T00:00:00`).getTime() + d * 86_400_000), "dd MMM");

  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <div className="flex gap-3">
        <div className="relative min-w-0 flex-1" style={{ height: height + 48 }}>
          {/* Percentile markers: full-height rules, labels stacked so close ones never overlap */}
          {MARKS.map((m, k) => {
            const v = mc[m.key];
            if (v === undefined) return null;
            const left = ((Math.floor(v / width) + 0.5) / nb) * 100;
            return (
              <span key={m.key} aria-hidden="true" className="pointer-events-none absolute bottom-0 z-10 w-px bg-hr-rust" style={{ left: `${left}%`, top: k * 16 }}>
                <span className={cn("absolute top-0 whitespace-nowrap bg-hr-surface px-1 font-mono text-[10px] uppercase leading-[14px] tracking-[0.04em] text-hr-ink-strong", left > 75 ? "right-1" : "left-1")}>
                  {m.label} · {v}d
                </span>
              </span>
            );
          })}
          <ol className="absolute inset-x-0 bottom-0 flex items-end gap-[2px]" style={{ height }}>
            {bins.map((n, i) => {
              const body = (
                <>
                  <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                    {dayLabel(i)} · by {addDays(i * width + width - 1)}
                  </span>
                  <span className="mt-1 block text-[15px] tabular-nums">
                    {n.toLocaleString()} runs <span className="text-hr-ink-3">({pct(n / mc.runs)})</span>
                  </span>
                  <span className="mt-0.5 block text-[11px] tabular-nums text-hr-ink-3">{pct(cumulative[i] / mc.runs)} of runs empty by then</span>
                </>
              );
              return (
                <li
                  key={i}
                  tabIndex={0}
                  aria-label={`${dayLabel(i)}: ${n} runs, ${pct(cumulative[i] / mc.runs)} cumulative`}
                  onMouseMove={(e) => show(e, body)}
                  onFocus={(e) => show(e, body)}
                  onBlur={hide}
                  className="flex h-full min-w-0 flex-1 items-end outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
                >
                  <span className="w-full bg-viz-out transition-[height] duration-700 ease-hr-soft" style={{ height: n ? `max(2px, ${(n / max) * 100}%)` : 0 }} />
                </li>
              );
            })}
          </ol>
          <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-px bg-hr-line-strong" />
        </div>
        {mc.never > 0 && (
          <div
            tabIndex={0}
            aria-label={`${mc.never} runs never empty within a year`}
            onMouseMove={(e) => show(e, <span className="text-[13px] tabular-nums">{mc.never.toLocaleString()} runs ({pct(mc.never / mc.runs)}) still have tickets after a year</span>)}
            onFocus={(e) => show(e, <span className="text-[13px] tabular-nums">{mc.never.toLocaleString()} runs ({pct(mc.never / mc.runs)}) still have tickets after a year</span>)}
            onBlur={hide}
            className="relative flex w-10 shrink-0 items-end border-l border-dashed border-hr-line-strong pl-2 outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
            style={{ height: height + 48 }}
          >
            <span className="w-full bg-hr-ink-3" style={{ height: `max(2px, ${(mc.never / max) * height}px)`, backgroundImage: HATCH }} />
          </div>
        )}
      </div>
      <div className="mt-2 flex gap-3" aria-hidden="true">
        <div className="relative h-4 min-w-0 flex-1">
          {ticks.map((i) => (
            <span key={i} className="absolute -translate-x-1/2 whitespace-nowrap font-mono text-[10px] tabular-nums text-hr-ink-4" style={{ left: `${((i + 0.5) / nb) * 100}%` }}>
              {i * width}d
            </span>
          ))}
        </div>
        {mc.never > 0 && <span className="w-10 shrink-0 text-center font-mono text-[10px] text-hr-ink-4">&gt;1y</span>}
      </div>
      {node}
    </div>
  );
}

// ------------------------------------------------------------------ weekly in / out

export function WeeklyBars({ weeks, height = 180 }: { weeks: WeekFlow[]; height?: number }) {
  const { box, show, hide, node } = useTip();
  const { top, ticks } = niceTicks(Math.max(0, ...weeks.flatMap((w) => [w.created, w.resolved])));
  return (
    <div ref={box} className="relative" onMouseLeave={hide}>
      <div className="grid grid-cols-[32px_minmax(0,1fr)] gap-2">
        <div className="relative" style={{ height }} aria-hidden="true">
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 font-mono text-[10px] tabular-nums text-hr-ink-4" style={{ bottom: `${(t / top) * 100}%`, transform: "translateY(50%)" }}>
              {t}
            </span>
          ))}
        </div>
        <div className="relative" style={{ height }}>
          {ticks.map((t) => (
            <span key={t} aria-hidden="true" className={cn("absolute inset-x-0 h-px", t === 0 ? "bg-hr-line-strong" : "bg-hr-line/60")} style={{ bottom: `${(t / top) * 100}%` }} />
          ))}
          <ol className="absolute inset-0 flex items-end gap-[6px]">
            {weeks.map((w) => {
              const net = w.created - w.resolved;
              const body = (
                <>
                  <span className="block font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                    {fmtDay(w.from, "dd MMM")} – {fmtDay(w.to, "dd MMM")}
                  </span>
                  <span className="mt-1 flex items-center gap-2 text-[13px] tabular-nums">
                    <span aria-hidden="true" className="inline-block size-2 bg-viz-in" />
                    <span className="text-hr-ink-3">Came in</span>
                    <span className="ml-auto pl-3">{w.created}</span>
                  </span>
                  <span className="mt-1 flex items-center gap-2 text-[13px] tabular-nums">
                    <span aria-hidden="true" className="inline-block size-2 bg-viz-out" />
                    <span className="text-hr-ink-3">Went out</span>
                    <span className="ml-auto pl-3">{w.resolved}</span>
                  </span>
                  <span className="mt-1.5 block border-t border-hr-line pt-1.5 text-[11px] tabular-nums text-hr-ink-3">
                    backlog {net > 0 ? `+${net}` : net === 0 ? "unchanged" : net}
                  </span>
                </>
              );
              return (
                <li
                  key={w.from}
                  tabIndex={0}
                  aria-label={`Week of ${w.from}: ${w.created} in, ${w.resolved} out`}
                  onMouseMove={(e) => show(e, body)}
                  onFocus={(e) => show(e, body)}
                  onBlur={hide}
                  className="flex h-full min-w-0 flex-1 items-end justify-center gap-[2px] outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight"
                >
                  <span className="w-full max-w-[22px] bg-viz-in transition-[height] duration-700 ease-hr-soft" style={{ height: w.created ? `max(2px, ${(w.created / top) * 100}%)` : 0 }} />
                  <span className="w-full max-w-[22px] bg-viz-out transition-[height] duration-700 ease-hr-soft" style={{ height: w.resolved ? `max(2px, ${(w.resolved / top) * 100}%)` : 0 }} />
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <div className="ml-[40px] mt-2 flex gap-[6px]" aria-hidden="true">
        {weeks.map((w, i) => (
          <span key={w.from} className={cn("min-w-0 flex-1 whitespace-nowrap text-center font-mono text-[10px] tabular-nums text-hr-ink-4", weeks.length > 6 && i % 2 === 1 && "max-sm:invisible")}>
            {fmtDay(w.from, "dd MMM")}
          </span>
        ))}
      </div>
      {node}
    </div>
  );
}

// ------------------------------------------------------------------ heatmap

export type Cell = { row: string; col: string };

/** Square-root scale (a few banks dominate), capped so the count stays readable on the strongest cells in both themes. */
const heat = (v: number, max: number) => (v ? `color-mix(in srgb, var(--viz-in) ${Math.round(8 + 67 * Math.sqrt(v / Math.max(1, max)))}%, var(--hr-panel))` : undefined);
/** Reopened share worth a look (driver refactor candidate). */
const HOT_REOPEN = 0.25;

export function HeatGrid({ heat: h, limit, selected, onSelect, rowLabel }: { heat: Heatmap; limit?: number; selected?: Cell; onSelect: (c: Cell) => void; rowLabel: string }) {
  const rows = limit ? h.rows.slice(0, limit) : h.rows;
  const template = `minmax(132px, 200px) repeat(${h.cols.length}, 40px) 52px 64px`;
  const isSel = (row: string, col: string) => selected?.row === row && selected?.col === col;
  const cellCls = "flex h-8 items-center justify-center font-mono text-[11px] tabular-nums text-hr-ink-strong outline-none transition-[outline-color] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hr-rust";
  const selCls = "outline-2 -outline-offset-2 outline-hr-ink-strong";

  return (
    <div className="max-h-[70vh] overflow-auto overscroll-x-contain border border-hr-line bg-hr-panel">
      <div className="grid w-max gap-[2px] p-[2px]" style={{ gridTemplateColumns: template }} role="group" aria-label={`${rowLabel} by incident type`}>
        {/* header */}
        <div className="sticky left-0 top-0 z-20 flex items-end bg-hr-panel px-2 pb-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{rowLabel}</div>
        {h.cols.map((c) => (
          <button
            key={c.name}
            type="button"
            title={`${c.name} · ${c.total} tickets`}
            onClick={() => onSelect({ row: "*", col: c.name })}
            className={cn("sticky top-0 z-10 flex h-[156px] items-end justify-center bg-hr-panel pb-2 outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight", isSel("*", c.name) && selCls)}
          >
            <span className="max-h-[146px] truncate text-[11px] leading-none text-hr-ink-2 [writing-mode:vertical-rl] rotate-180">{c.name}</span>
          </button>
        ))}
        <div className="sticky top-0 z-10 flex items-end justify-end bg-hr-panel px-1 pb-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Total</div>
        <div className="sticky top-0 z-10 flex items-end justify-end bg-hr-panel px-1 pb-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3" title="Tickets reopened at least once / tickets in the row">
          Reopen
        </div>

        {rows.map((r) => {
          const rate = r.total ? r.reopened / r.total : 0;
          const hot = rate >= HOT_REOPEN && r.total >= 4;
          return (
            <div key={r.name} className="contents">
              <button
                type="button"
                onClick={() => onSelect({ row: r.name, col: "*" })}
                title={`${r.name} · ${r.total} tickets · ${r.open} open now`}
                className={cn("group sticky left-0 z-10 flex h-8 min-w-0 items-center bg-hr-panel px-2 text-left text-[12px] text-hr-ink-strong outline-none hover:bg-hr-highlight focus-visible:bg-hr-highlight", isSel(r.name, "*") && selCls)}
              >
                <span className="hr-underline truncate">{r.name}</span>
              </button>
              {h.cols.map((c) => {
                const v = r.cells[c.name] ?? 0;
                return (
                  <button
                    key={c.name}
                    type="button"
                    disabled={!v}
                    aria-label={`${r.name} × ${c.name}: ${v}`}
                    title={`${r.name} × ${c.name}: ${v}`}
                    onClick={() => onSelect({ row: r.name, col: c.name })}
                    className={cn(cellCls, v ? "cursor-pointer hover:outline-1 hover:-outline-offset-1 hover:outline-hr-ink-3" : "bg-hr-line/25", isSel(r.name, c.name) && selCls)}
                    style={{ background: heat(v, h.max) }}
                  >
                    {v || ""}
                  </button>
                );
              })}
              <span className="flex h-8 items-center justify-end px-1 font-mono text-[11px] tabular-nums text-hr-ink-strong">{r.total}</span>
              <span className={cn("flex h-8 items-center justify-end gap-1.5 px-1 font-mono text-[11px] tabular-nums", hot ? "text-hr-ink-strong" : "text-hr-ink-3")} title={`${r.reopened} of ${r.total} reopened`}>
                {hot && <Sq className="bg-hr-alert" />}
                {r.reopened ? pct(rate) : "—"}
              </span>
            </div>
          );
        })}

        {/* column totals */}
        <span className="sticky bottom-0 left-0 z-20 flex h-8 items-center bg-hr-panel px-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Total</span>
        {h.cols.map((c) => (
          <span key={c.name} className="sticky bottom-0 z-10 flex h-8 items-center justify-center bg-hr-panel font-mono text-[11px] tabular-nums text-hr-ink-2">
            {c.total}
          </span>
        ))}
        <span className="sticky bottom-0 z-10 flex h-8 items-center justify-end bg-hr-panel px-1 font-mono text-[11px] tabular-nums text-hr-ink-strong">{h.total}</span>
        <span className="sticky bottom-0 z-10 bg-hr-panel" />
      </div>
    </div>
  );
}

/** Colour key for the heatmap: a few counts on the same scale as the cells. */
export function HeatKey({ max }: { max: number }) {
  const stops = [...new Set([1, Math.round(max / 4), Math.round(max / 2), max].filter((v) => v >= 1))];
  return (
    <span className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
      fewer
      {stops.map((v) => (
        <span key={v} className="inline-flex h-5 min-w-7 items-center justify-center px-1 text-[10px] tabular-nums text-hr-ink-strong" style={{ background: heat(v, max) }}>
          {v}
        </span>
      ))}
      more
    </span>
  );
}
