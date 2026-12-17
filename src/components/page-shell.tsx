"use client";

import { SectionNav, type SectionNavItem } from "@/components/section-nav";
import { Sq } from "@/components/status";
import { cn } from "@/lib/utils";

/*
 * Page structure shared by every screen. The app shell (layout.tsx) owns the left column — the navigation
 * sidebar. Each page renders a <Page>:
 *
 *   ┌──────────── header: eyebrow · title · description ─────────── actions ┐
 *   ├──────────── toolbar (filters, period pickers) — optional ──────────────┤
 *   │ center: the page's sections                    │ right rail (sticky)   │
 *   │                                                │  · aside (summary)    │
 *   │                                                │  · "On this page" nav │
 *   └────────────────────────────────────────────────┴───────────────────────┘
 *
 * Header and toolbar span both columns so the center and the rail start on the same line. Without an aside
 * and without sections the center takes the whole width. Below xl the rail moves above the content and the
 * section index hides (it only helps when it can stay in view).
 */

export const RAIL_W = 320;

export function Page({
  eyebrow,
  eyebrowDot,
  title,
  description,
  actions,
  meta,
  toolbar,
  aside,
  sections,
  sectionsLabel = "On this page",
  children,
  className,
}: {
  eyebrow?: React.ReactNode;
  /** Classes for the eyebrow's square (e.g. "bg-hr-success" for a live state). */
  eyebrowDot?: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Buttons on the right of the title. */
  actions?: React.ReactNode;
  /** A line under the description (chips, branch, small mono facts). */
  meta?: React.ReactNode;
  /** Filters / period pickers: one row under the header, across both columns. */
  toolbar?: React.ReactNode;
  /** Right rail content (summary frame, facts). Stays in view while the center scrolls. */
  aside?: React.ReactNode;
  /** Section index shown in the rail; ids must match <Section id>. */
  sections?: SectionNavItem[];
  sectionsLabel?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const hasRail = Boolean(aside) || Boolean(sections?.length);
  return (
    <div className={cn("min-w-0", className)}>
      <header className="flex flex-col gap-x-10 gap-y-4 border-b border-hr-line pb-6 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0 max-w-[78ch]">
          {eyebrow && (
            <span className="hr-eyebrow mb-3 flex items-center gap-2">
              <Sq className={eyebrowDot} /> {eyebrow}
            </span>
          )}
          <h1 className="text-balance text-[28px] leading-[1.05] text-hr-ink-strong [overflow-wrap:anywhere] md:text-[34px]">{title}</h1>
          {description && <div className="mt-3 max-w-[72ch] text-pretty text-[14px] leading-[1.6] text-hr-ink-3">{description}</div>}
          {meta && <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">{meta}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 md:justify-end">{actions}</div>}
      </header>

      {toolbar && (
        <div className="hr-frost sticky top-14 z-30 -mx-4 flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-hr-line px-4 py-3 md:-mx-8 md:px-8 lg:top-0 xl:-mx-10 xl:px-10">{toolbar}</div>
      )}

      <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-x-10 gap-y-8 pt-8", hasRail && "xl:grid-cols-[minmax(0,1fr)_320px]")}>
        <div className="min-w-0 xl:order-none">{children}</div>
        {hasRail && (
          <aside className={cn("order-first min-w-0 space-y-6 xl:sticky xl:order-none xl:self-start", toolbar ? "xl:top-[84px] xl:max-h-[calc(100dvh-108px)]" : "xl:top-8 xl:max-h-[calc(100dvh-4rem)]", " xl:overflow-y-auto xl:[scrollbar-width:none]")}>
            {aside}
            {sections && sections.length > 0 && (
              <div className="hidden xl:block">
                <p className="hr-eyebrow mb-2 text-[10px]">{sectionsLabel}</p>
                <SectionNav items={sections} label={sectionsLabel} compact />
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

const num = (n: number) => String(n).padStart(2, "0");

/** One block of the center column: hairline on top, numbered title, one-line subtitle and optional controls. */
export function Section({
  id,
  n,
  title,
  sub,
  actions,
  children,
  className,
}: {
  id?: string;
  n?: number;
  title: React.ReactNode;
  sub?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={cn("mt-12 scroll-mt-24 border-t border-hr-line pt-6 first:mt-0 first:border-t-0 first:pt-0", className)}>
      <SectionTitle n={n} title={title} sub={sub} actions={actions} />
      {children}
    </section>
  );
}

export function SectionTitle({ n, title, sub, actions }: { n?: number; title: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h2 className="flex items-baseline gap-3 text-[22px] leading-[1.15] text-hr-ink-strong md:text-[24px]">
          {n !== undefined && <span className="font-mono text-[11px] tracking-[0.04em] tabular-nums text-hr-ink-3">{num(n)}</span>}
          {title}
        </h2>
        {sub && <p className="hr-eyebrow mt-2 text-[11px]">{sub}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A framed panel for the rail: "Label / Strong" header row, then its body. */
export function RailCard({ label, title, meta, children, className }: { label?: string; title: React.ReactNode; meta?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("overflow-hidden border border-hr-line-strong/70 bg-hr-panel", className)}>
      <div className="flex h-9 items-center justify-between gap-3 border-b border-hr-line px-3 text-[11px]">
        <span className="min-w-0 truncate text-hr-ink-3">
          {label && (
            <>
              {label}
              <span className="px-1">/</span>
            </>
          )}
          <span className="text-hr-ink-strong">{title}</span>
        </span>
        {meta && <span className="flex shrink-0 items-center gap-1.5 text-hr-ink-3">{meta}</span>}
      </div>
      {children}
    </div>
  );
}

export type RailStat = { label: string; value: React.ReactNode; note?: React.ReactNode; title?: string };

/** Two-column grid of figures for a RailCard (or any 320px column). */
export function RailStats({ items, cols = 2 }: { items: RailStat[]; cols?: 1 | 2 | 3 }) {
  return (
    <div className={cn("grid gap-px bg-hr-line", cols === 1 ? "grid-cols-1" : cols === 3 ? "grid-cols-3" : "grid-cols-2")}>
      {items.map((m) => (
        <div key={m.label} className="min-w-0 bg-hr-panel px-3 py-3" title={m.title}>
          <span className="block truncate text-[11px] leading-snug text-hr-ink-3">{m.label}</span>
          <div className="mt-1 truncate text-[22px] leading-tight tracking-[-0.02em] tabular-nums text-hr-ink-strong">{m.value}</div>
          {m.note && <span className="mt-1 block truncate text-[11px] leading-snug text-hr-ink-3">{m.note}</span>}
        </div>
      ))}
    </div>
  );
}

/** A footer row inside a RailCard (small mono note or a link). */
export function RailNote({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hr-line px-3 py-2.5 font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-3">{children}</div>;
}

/** Label for a toolbar control group ("Period", "Type"…). */
export function ToolbarLabel({ children }: { children: React.ReactNode }) {
  return <span className="hr-eyebrow text-[10px]">{children}</span>;
}
