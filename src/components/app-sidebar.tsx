"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import {
  Archive,
  Award,
  BarChart3,
  Building2,
  Gauge,
  GanttChart,
  LayoutDashboard,
  ListOrdered,
  Menu,
  MessageSquareText,
  Moon,
  Radar,
  ScanSearch,
  Settings,
  Sun,
  Terminal,
  TrendingUp,
  UserCheck,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { ArrowBox, Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useLive } from "./live-provider";
import { NeedsYouNotifier } from "./needs-you-notifier";
import { Sq } from "./status";

/** Ticket Pilot mark: a döner spit in isometric view — the heating panel, the stacked meat cone, the knife. Same drawing as public/logo.svg. */
const MARK = "<defs><clipPath id=\"__ID__\"><path d=\"M18.5,18 Q17.70,20.90 20.10,23.80 Q19.30,26.70 21.70,29.60 Q20.90,32.50 23.30,35.40 Q22.50,38.30 24.90,41.20 Q24.10,44.10 26.50,47.00 A7.5,4.33 0 0 0 41.5,47 Q43.90,44.10 43.10,41.20 Q45.50,38.30 44.70,35.40 Q47.10,32.50 46.30,29.60 Q48.70,26.70 47.90,23.80 Q50.30,20.90 49.50,18.00 A15.5,8.95 0 0 1 18.5,18 Z\"/></clipPath></defs><path d=\"M17,9.5 L7,15.3 L7,47.3 L17,41.5 Z\" fill=\"#2a2f36\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/><path d=\"M15.6,15.5 L8.4,19.7\" stroke=\"#f08a3c\" stroke-width=\"2\" stroke-linecap=\"round\"/><path d=\"M15.6,21.5 L8.4,25.7\" stroke=\"#f08a3c\" stroke-width=\"2\" stroke-linecap=\"round\"/><path d=\"M15.6,27.5 L8.4,31.7\" stroke=\"#f08a3c\" stroke-width=\"2\" stroke-linecap=\"round\"/><path d=\"M15.6,33.5 L8.4,37.7\" stroke=\"#f08a3c\" stroke-width=\"2\" stroke-linecap=\"round\"/><path d=\"M15.6,39.5 L8.4,43.7\" stroke=\"#f08a3c\" stroke-width=\"2\" stroke-linecap=\"round\"/><path d=\"M34,52 L47,56.2 L34,60.4 L21,56.2 Z\" fill=\"currentColor\" fill-opacity=\"0.14\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/><line x1=\"34\" y1=\"5\" x2=\"34\" y2=\"57\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\"/><path d=\"M18.5,18 Q17.70,20.90 20.10,23.80 Q19.30,26.70 21.70,29.60 Q20.90,32.50 23.30,35.40 Q22.50,38.30 24.90,41.20 Q24.10,44.10 26.50,47.00 A7.5,4.33 0 0 0 41.5,47 Q43.90,44.10 43.10,41.20 Q45.50,38.30 44.70,35.40 Q47.10,32.50 46.30,29.60 Q48.70,26.70 47.90,23.80 Q50.30,20.90 49.50,18.00 A15.5,8.95 0 0 1 18.5,18 Z\" fill=\"#cf7440\"/><g clip-path=\"url(#__ID__)\"><rect x=\"36\" y=\"0\" width=\"30\" height=\"64\" fill=\"#a4501f\"/><rect x=\"15.5\" y=\"0\" width=\"7\" height=\"64\" fill=\"#eba673\"/><path d=\"M18.10,23.80 A15.90,9.18 0 0 0 49.90,23.80\" fill=\"none\" stroke=\"#8a3f17\" stroke-width=\"1.6\"/><path d=\"M19.70,29.60 A14.30,8.26 0 0 0 48.30,29.60\" fill=\"none\" stroke=\"#8a3f17\" stroke-width=\"1.6\"/><path d=\"M21.30,35.40 A12.70,7.33 0 0 0 46.70,35.40\" fill=\"none\" stroke=\"#8a3f17\" stroke-width=\"1.6\"/><path d=\"M22.90,41.20 A11.10,6.41 0 0 0 45.10,41.20\" fill=\"none\" stroke=\"#8a3f17\" stroke-width=\"1.6\"/></g><ellipse cx=\"34\" cy=\"18\" rx=\"15.5\" ry=\"8.95\" fill=\"#8a3f17\"/><ellipse cx=\"32.5\" cy=\"17.4\" rx=\"11.5\" ry=\"6.64\" fill=\"#cf7440\"/><path d=\"M18.5,18 Q17.70,20.90 20.10,23.80 Q19.30,26.70 21.70,29.60 Q20.90,32.50 23.30,35.40 Q22.50,38.30 24.90,41.20 Q24.10,44.10 26.50,47.00 A7.5,4.33 0 0 0 41.5,47 Q43.90,44.10 43.10,41.20 Q45.50,38.30 44.70,35.40 Q47.10,32.50 46.30,29.60 Q48.70,26.70 47.90,23.80 Q50.30,20.90 49.50,18.00 A15.5,8.95 0 0 1 18.5,18 Z\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linejoin=\"round\"/><line x1=\"34\" y1=\"5\" x2=\"34\" y2=\"18\" stroke=\"currentColor\" stroke-width=\"2.4\" stroke-linecap=\"round\"/><ellipse cx=\"34\" cy=\"6\" rx=\"3.8\" ry=\"2.19\" fill=\"currentColor\"/><g transform=\"translate(-6.5 -2.5) rotate(20 50.5 28)\"><path d=\"M48.5,20.5 L52.6,20.5 L52.6,36 Q50.6,38.5 48.5,36 Z\" fill=\"#ffffff\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linejoin=\"round\"/><rect x=\"48\" y=\"13\" width=\"5.1\" height=\"8\" rx=\"1.6\" fill=\"#c2541b\" stroke=\"currentColor\" stroke-width=\"1.5\"/></g>";

function Mark({ className }: { className?: string }) {
  const id = `tp-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={cn("size-[34px]", className)}
      dangerouslySetInnerHTML={{ __html: MARK.replaceAll("__ID__", id) }}
    />
  );
}

type NavLink = { href: string; label: string; hint: string; icon: LucideIcon; count?: number; match?: (p: string) => boolean };
type NavGroupDef = { id: string; label?: string; items: NavLink[] };

/** Newer dashboard code on the server: reload by itself when that interrupts nothing, otherwise a banner asks. */
function useStaleReload(stale: boolean) {
  useEffect(() => {
    if (!stale) return;
    let last = Date.now();
    const busy = () => {
      const el = document.activeElement;
      return Boolean(el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || (el as HTMLElement).isContentEditable)) || Boolean(document.querySelector("[role=dialog]"));
    };
    const touch = () => (last = Date.now());
    const tryReload = () => {
      if (document.hidden || (Date.now() - last > 60_000 && !busy())) window.location.reload();
    };
    const events = ["keydown", "pointerdown", "wheel"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    document.addEventListener("visibilitychange", tryReload);
    const id = setInterval(tryReload, 10_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch));
      document.removeEventListener("visibilitychange", tryReload);
      clearInterval(id);
    };
  }, [stale]);
}

/** Customers who re-authenticated: someone has to act on those. */
function useFollowUps() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const load = () =>
      fetch("/api/follow-up?summary", { cache: "no-store" })
        .then((r) => r.json())
        .then((d: { reauthenticated: number }) => setN(d.reauthenticated))
        .catch(() => {});
    load();
    const id = setInterval(load, 120_000);
    return () => clearInterval(id);
  }, []);
  return n;
}

function useNav(): NavGroupDef[] {
  const { triage, pending } = useLive();
  const followUps = useFollowUps();
  const newCount = triage.filter((i) => !i.step || i.step === "needs-fields" || i.step === "failed").length;
  return [
    {
      id: "tickets",
      items: [
        { href: "/", label: "Tickets", hint: "Every ticket in the pipeline and what needs you", icon: LayoutDashboard, count: pending.length, match: (p) => p === "/" || p.startsWith("/tickets") },
        { href: "/archive", label: "Archive", hint: "Resolved tickets: done in Jira", icon: Archive },
      ],
    },
    {
      id: "work",
      label: "Work",
      items: [
        { href: "/queue", label: "Up next", hint: "Pick the next support ticket from Ready to do / Backlog", icon: ListOrdered },
        { href: "/triage", label: "Triage", hint: "NEW tickets: Claude triages, fills the fields, moves them", icon: ScanSearch, count: newCount },
        { href: "/follow-up", label: "Follow-up", hint: "Customers who re-authenticated after a reauth request", icon: UserCheck, count: followUps },
        { href: "/proactive", label: "Proactive", hint: "Drivers failing in mass that nobody reported", icon: Radar },
        { href: "/comments", label: "My comments", hint: "Every comment published on Jira with my account", icon: MessageSquareText },
      ],
    },
    {
      id: "insights",
      label: "Insights",
      items: [
        { href: "/console", label: "Console", hint: "Everything happening right now, live", icon: Terminal },
        { href: "/timeline", label: "Timeline", hint: "Every stage along time: parallel work and who it waits on", icon: GanttChart },
        { href: "/accounts", label: "Clients & banks", hint: "Everything per client and per bank / driver", icon: Building2 },
        { href: "/flow", label: "Flow & forecast", hint: "When the backlog empties and where tickets come from", icon: TrendingUp },
        { href: "/pilot", label: "Pilot report", hint: "What Ticket Pilot resolved, sent and cost", icon: Gauge },
        { href: "/metrics", label: "Metrics", hint: "Time from added to Done, where it goes and what it costs", icon: BarChart3 },
      ],
    },
    {
      id: "team",
      label: "Team",
      items: [
        { href: "/team-stats", label: "Team stats", hint: "Every Jira ticket: in, resolved, who, reopens, time", icon: Users },
        { href: "/performance", label: "Performance review", hint: "Everything I resolved and how it compares with the team", icon: Award },
      ],
    },
  ];
}

function NavItem({ item, active, onNavigate }: { item: NavLink; active: boolean; onNavigate?: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          href={item.href}
          onClick={onNavigate}
          aria-current={active ? "page" : undefined}
          className={cn(
            "group relative flex h-8 items-center gap-2.5 px-3 text-[13px] no-underline outline-none transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-hr-rust",
            active ? "bg-hr-highlight text-hr-ink-strong" : "text-hr-ink-2 hover:bg-hr-highlight hover:text-hr-ink-strong",
          )}
        >
          {active && <span aria-hidden="true" className="absolute inset-y-1 left-0 w-[2px] bg-hr-rust" />}
          <item.icon className={cn("size-[15px] shrink-0", active ? "text-hr-rust" : "text-hr-ink-3 group-hover:text-hr-ink-strong")} />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {item.count ? (
            <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums text-hr-ink-strong">
              <Sq size={5} className="motion-safe:animate-pulse" />
              {item.count}
            </span>
          ) : null}
        </Link>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-56">
        {item.hint}
      </TooltipContent>
    </Tooltip>
  );
}

function AutoAllow() {
  const { autoAllowAll, setAutoAllowAll } = useLive();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          role="switch"
          aria-checked={autoAllowAll}
          onClick={() => setAutoAllowAll(!autoAllowAll)}
          className={cn(
            "flex h-8 w-full items-center gap-2.5 border px-3 font-mono text-[10px] uppercase tracking-[0.06em] transition-colors duration-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
            autoAllowAll ? "border-hr-ink-strong bg-hr-ink-strong text-hr-surface" : "border-hr-line-strong text-hr-ink-3 hover:border-hr-ink-strong hover:text-hr-ink-strong",
          )}
        >
          <span aria-hidden="true" className={cn("relative h-2.5 w-5 shrink-0 border", autoAllowAll ? "border-hr-surface" : "border-current")}>
            <span className={cn("absolute top-1/2 size-1.5 -translate-y-1/2 transition-[left] duration-300 ease-hr", autoAllowAll ? "left-[10px] bg-hr-rust" : "left-[1px] bg-current")} />
          </span>
          Auto-allow {autoAllowAll ? "on" : "off"}
        </button>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-64">
        {autoAllowAll
          ? "Claude runs every tool without asking. Its questions and pipeline decisions (merge, refresh) still show up here."
          : "Turn on to approve every tool call automatically and stop the approval cards."}
      </TooltipContent>
    </Tooltip>
  );
}

function NeedsYouButton({ onNavigate }: { onNavigate?: () => void }) {
  const { pending } = useLive();
  if (!pending.length) return null;
  const first = pending[0].ticketKey;
  const href = first.startsWith("triage-") ? "/triage" : first === "proactive" ? "/proactive" : `/tickets/${first}`;
  return (
    <Button asChild className="h-10 w-full justify-between gap-3 pl-3 pr-2">
      <Link href={href} onClick={onNavigate} aria-label={`Needs you · ${pending.length}`}>
        <span className="flex items-center gap-2.5">
          <Sq className="motion-safe:animate-pulse" />
          Needs you · {pending.length}
        </span>
        <ArrowBox />
      </Link>
    </Button>
  );
}

/** Everything inside the sidebar; shared by the fixed desktop column and the mobile drawer. */
function SidebarBody({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const groups = useNav();
  const { connected } = useLive();
  const { resolvedTheme, setTheme } = useTheme();
  const settingsActive = pathname.startsWith("/settings");
  const isActive = (i: NavLink) => (i.match ? i.match(pathname) : pathname.startsWith(i.href));
  return (
    <div className="flex h-full flex-col">
      <div className="px-3 pb-3">
        <NeedsYouButton onNavigate={onNavigate} />
      </div>

      <nav aria-label="Main" className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 pb-4 [scrollbar-width:none]">
        {groups.map((g) => (
          <div key={g.id}>
            {g.label && <p className="hr-eyebrow mb-1.5 px-3 text-[10px]">{g.label}</p>}
            <ul className="space-y-px">
              {g.items.map((i) => (
                <li key={i.href}>
                  <NavItem item={i} active={isActive(i)} onNavigate={onNavigate} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="space-y-3 border-t border-hr-line px-3 py-3">
        <AutoAllow />
        <div className="flex items-center justify-between gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex items-center gap-2 px-1 font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-3">
                <Sq className={connected ? "bg-hr-success" : "bg-hr-alert motion-safe:animate-pulse"} />
                {connected ? "Live" : "Offline"}
              </span>
            </TooltipTrigger>
            <TooltipContent>{connected ? "Live updates connected" : "Reconnecting to the server…"}</TooltipContent>
          </Tooltip>
          <div className="flex items-center gap-1">
            <NeedsYouNotifier />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild variant="ghost" size="icon-sm" aria-label="Settings" className={cn(settingsActive && "text-hr-rust")}>
                  <Link href="/settings" onClick={onNavigate}>
                    <Settings className="size-3.5" />
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Settings</TooltipContent>
            </Tooltip>
            <Button variant="ghost" size="icon-sm" aria-label="Toggle theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
              <Sun className="size-3.5 dark:hidden" />
              <Moon className="hidden size-3.5 dark:block" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Brand({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <Link href="/" onClick={onNavigate} className="flex items-center gap-2.5 text-hr-ink-strong no-underline">
      <Mark />
      <span className="font-body text-[16px] leading-none tracking-[-0.02em]">Ticket Pilot</span>
    </Link>
  );
}

/** Left column of the app: brand, "needs you", the page map and the global switches. Below lg: a top bar + drawer. */
export function AppSidebar() {
  const { stale } = useLive();
  useStaleReload(stale);
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]);
  return (
    <>
      {/* Desktop column */}
      <aside className="sticky top-0 hidden h-dvh w-[240px] shrink-0 flex-col border-r border-hr-line bg-hr-surface-2 lg:flex">
        <div className="flex h-16 shrink-0 items-center px-6">
          <Brand />
        </div>
        <div className="min-h-0 flex-1">
          <SidebarBody />
        </div>
      </aside>

      {/* Mobile top bar */}
      <div className="hr-frost sticky top-0 z-40 flex h-14 items-center justify-between border-b border-hr-line px-4 lg:hidden">
        <Brand />
        <Button variant="ghost" size="icon-sm" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
          <Menu className="size-4" />
        </Button>
      </div>
      {open && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-hr-obsidian/30" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[280px] max-w-[85vw] flex-col border-r border-hr-line bg-hr-surface-2">
            <div className="flex h-14 shrink-0 items-center justify-between px-4">
              <Brand onNavigate={() => setOpen(false)} />
              <Button variant="ghost" size="icon-sm" aria-label="Close menu" onClick={() => setOpen(false)}>
                <X className="size-4" />
              </Button>
            </div>
            <div className="min-h-0 flex-1">
              <SidebarBody onNavigate={() => setOpen(false)} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Banner over the content when this tab runs older dashboard code. */
export function StaleBanner() {
  const { stale } = useLive();
  if (!stale) return null;
  return (
    <div className="flex items-center justify-center gap-3 border-b border-hr-rust/40 bg-hr-rust/10 px-5 py-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-strong">
      <Sq className="bg-hr-rust" /> The dashboard was updated — this tab runs older code
      <button type="button" onClick={() => window.location.reload()} className="underline underline-offset-4 hover:text-hr-rust">
        Reload now
      </button>
    </div>
  );
}
