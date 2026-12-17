"use client";

import { useRef, useState } from "react";
import { SectionTitle } from "@/components/page-shell";
import { Sq } from "@/components/status";
import { cn } from "@/lib/utils";

export function SectionHead({ n, title, sub, view, onView, actions }: { n?: number; title: React.ReactNode; sub?: React.ReactNode; view?: "chart" | "table"; onView?: (v: "chart" | "table") => void; actions?: React.ReactNode }) {
  const toggle = view && onView && <ViewToggle view={view} onView={onView} />;
  return (
    <SectionTitle
      n={n}
      title={title}
      sub={sub}
      actions={
        toggle || actions ? (
          <>
            {actions}
            {toggle}
          </>
        ) : undefined
      }
    />
  );
}

/** Chart / table switch for a section's actions. */
export function ViewToggle({ view, onView }: { view: "chart" | "table"; onView: (v: "chart" | "table") => void }) {
  return (
    <div className="flex border border-hr-line" role="group" aria-label="View">
      {(["chart", "table"] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          onClick={() => onView(v)}
          className={cn(
            "px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.04em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
            view === v ? "bg-hr-ink-strong text-hr-surface" : "text-hr-ink-3 hover:text-hr-ink-strong",
          )}
        >
          {v}
        </button>
      ))}
    </div>
  );
}

export function Tile({ label, value, note, delta }: { label: string; value: string; note?: string; delta?: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-hr-panel px-5 py-5">
      <span className="block truncate text-[11px] leading-snug text-hr-ink-3">{label}</span>
      <p className="mt-3 flex items-baseline gap-2 text-[30px] leading-none tracking-[-0.02em] tabular-nums text-hr-ink-strong md:text-[34px]">
        {value}
        {delta}
      </p>
      <span className="mt-3 block truncate text-[11px] leading-snug text-hr-ink-3">
        {note ?? "no data yet"}
      </span>
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex max-w-[44rem] items-start gap-3 border-t border-hr-line pt-6">
      <Sq className="mt-[7px] bg-hr-stone" />
      <p className="max-w-[60ch] text-pretty text-[15px] leading-[1.6] text-hr-ink-2">{children}</p>
    </div>
  );
}

/** Tooltip that follows the pointer inside a relatively-positioned chart. */
export function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; body: React.ReactNode } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const show = (e: React.MouseEvent | React.FocusEvent, body: React.ReactNode) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const target = (e.target as HTMLElement).getBoundingClientRect();
    const x = "clientX" in e ? e.clientX - r.left : target.left + target.width / 2 - r.left;
    const y = "clientY" in e ? e.clientY - r.top : target.top - r.top;
    setTip({ x, y, body });
  };
  const node = tip && (
    <div
      role="tooltip"
      className="pointer-events-none absolute z-20 w-max max-w-64 -translate-x-1/2 -translate-y-[calc(100%+12px)] border border-hr-line-strong bg-hr-panel px-3 py-2 text-[12px] leading-snug text-hr-ink-strong shadow-lg"
      style={{ left: Math.max(90, Math.min(tip.x, (box.current?.clientWidth ?? 0) - 90)), top: tip.y }}
    >
      {tip.body}
    </div>
  );
  return { box, show, hide: () => setTip(null), node };
}
