"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export type SectionNavItem = { id: string; label: string; count?: number; trailing?: React.ReactNode };

const MARK = 10; // marker size
const EASE_IN = "cubic-bezier(0.88,0,0,1)"; // the site's move-to easing
const num = (n: number) => String(n).padStart(2, "0");

/** Which section owns the viewport: the last one whose top passed 30% of the screen. */
function currentSection(ids: string[]) {
  const line = window.innerHeight * 0.3;
  let current = ids[0];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && el.getBoundingClientRect().top <= line) current = id;
  }
  // Scrolled to the very bottom: the last section, even if it is short.
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) current = ids[ids.length - 1];
  return current;
}

/**
 * Numbered section nav (01, 02…) on a dashed rail. One rust marker slides to the active row and a solid
 * line fills the rail up to it; clicking scrolls smoothly and holds the target until the scroll settles.
 */
export function SectionNav({ items, label, className, compact }: { items: SectionNavItem[]; label: string; className?: string; compact?: boolean }) {
  const ROW = compact ? 34 : 45; // px per row
  const ids = items.map((i) => i.id).join("|");
  const [active, setActive] = useState(items[0]?.id);
  const lockUntil = useRef(0);
  const frame = useRef(0);

  const sync = useCallback(() => {
    if (Date.now() < lockUntil.current) return;
    setActive(currentSection(ids.split("|")));
  }, [ids]);

  useEffect(() => {
    const onScroll = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(sync);
    };
    const onEnd = () => {
      lockUntil.current = 0;
      sync();
    };
    sync();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    window.addEventListener("scrollend", onEnd);
    return () => {
      cancelAnimationFrame(frame.current);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scrollend", onEnd);
    };
  }, [sync]);

  const go = (e: React.MouseEvent, id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    e.preventDefault();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setActive(id);
    // Hold the clicked item while the smooth scroll passes the sections in between.
    lockUntil.current = Date.now() + (reduce ? 0 : 1200);
    el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
    history.replaceState(null, "", `#${id}`);
  };

  const idx = Math.max(0, items.findIndex((i) => i.id === active));
  const y = idx * ROW + ROW / 2;

  return (
    <nav aria-label={label} className={className}>
      <ol className="relative border-l border-dashed border-hr-line-strong">
        {/* Solid rail up to the active row */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -left-px top-0 w-px bg-hr-ink-strong/60 transition-[height] duration-[667ms] motion-reduce:transition-none"
          style={{ height: y, transitionTimingFunction: EASE_IN }}
        />
        {/* The marker */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 bg-hr-rust transition-transform duration-[667ms] motion-reduce:transition-none"
          style={{ width: MARK, height: MARK, transform: `translate(${-MARK / 2 - 0.5}px, ${y - MARK / 2}px)`, transitionTimingFunction: EASE_IN }}
        />
        {items.map((s, i) => {
          const on = i === idx;
          return (
            <li key={s.id} className="relative flex items-center" style={{ height: ROW }}>
              <a
                href={`#${s.id}`}
                onClick={(e) => go(e, s.id)}
                aria-current={on ? "true" : undefined}
                className={cn(
                  "group flex items-baseline gap-[6px] pl-[19px] pr-2 no-underline outline-none transition-[color,transform] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust motion-reduce:transition-none",
                  on ? (compact ? "translate-x-[6px]" : "translate-x-[12px]") + " text-hr-ink-strong duration-[667ms]" : "translate-x-0 text-hr-concrete/70 duration-500 hover:translate-x-[4px] hover:text-hr-concrete",
                )}
                style={{ transitionTimingFunction: on ? EASE_IN : "cubic-bezier(0.56,0,0.1,1)" }}
              >
                <span className="w-[14px] font-mono text-[10px] leading-none tracking-[0.02em] tabular-nums">{num(i + 1)}</span>
                <span className={cn("font-body leading-[1.15] tracking-[-0.002em]", compact ? "text-[13px]" : "text-[15px]")}>{s.label}</span>
                {s.count !== undefined && <span className="font-mono text-[10px] tabular-nums">({s.count})</span>}
                {s.trailing}
              </a>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
