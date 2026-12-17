"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, BellOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Interaction } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useLive } from "./live-provider";

type Prefs = { desktop: boolean; sound: boolean };
const KEY = "tp.notify";
const PREFIX = /^\(\d+\)\s+/;

function readPrefs(): Prefs {
  try {
    return { desktop: true, sound: true, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return { desktop: true, sound: true };
  }
}

/** A short two-note chime (no audio file). Browsers allow it once the page had any click. */
function chime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [880, 1320].forEach((f, n) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      const t0 = ctx.currentTime + n * 0.16;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.18, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.32);
      o.connect(g).connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + 0.34);
    });
    setTimeout(() => void ctx.close(), 900);
  } catch {
    /* no audio */
  }
}

const href = (i: Interaction) => (i.ticketKey.startsWith("triage-") ? "/triage" : i.ticketKey === "proactive" ? "/proactive" : `/tickets/${i.ticketKey}`);

/**
 * Everything that needs a decision: the count in the tab title ("(3) Ticket Pilot"), a desktop notification when the
 * tab is not in front, and a chime. Preferences live in this browser.
 */
export function NeedsYouNotifier() {
  const { pending, loaded } = useLive();
  const router = useRouter();
  const [prefs, setPrefs] = useState<Prefs>({ desktop: true, sound: true });
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    setPrefs(readPrefs());
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  const save = (p: Prefs) => {
    setPrefs(p);
    try {
      localStorage.setItem(KEY, JSON.stringify(p));
    } catch {
      /* private mode */
    }
  };

  // "(n) " in front of whatever title the page has, kept when Next.js changes the title on navigation.
  const n = pending.length;
  useEffect(() => {
    const apply = () => {
      const base = document.title.replace(PREFIX, "");
      const want = n ? `(${n}) ${base}` : base;
      if (document.title !== want) document.title = want;
    };
    apply();
    const el = document.querySelector("title");
    if (!el) return;
    const mo = new MutationObserver(apply);
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    return () => mo.disconnect();
  }, [n]);

  const notify = useCallback(
    (fresh: Interaction[], p: Prefs) => {
      if (p.sound) chime();
      if (!p.desktop || typeof Notification === "undefined" || Notification.permission !== "granted" || document.hasFocus()) return;
      for (const i of fresh.slice(0, 3)) {
        const key = i.ticketKey.replace(/^triage-/, "");
        const note = new Notification(`${key} needs you`, { body: `${i.title}${i.description ? `\n${i.description.split("\n")[0].slice(0, 140)}` : ""}`, tag: i.id });
        note.onclick = () => {
          window.focus();
          router.push(href(i));
          note.close();
        };
      }
      if (fresh.length > 3) new Notification(`${fresh.length - 3} more decisions waiting`, { tag: "tp-more" });
    },
    [router],
  );

  useEffect(() => {
    if (!loaded) return;
    // The first list after loading is what was already waiting: not news.
    if (!seen.current) {
      seen.current = new Set(pending.map((i) => i.id));
      return;
    }
    const fresh = pending.filter((i) => !seen.current!.has(i.id));
    for (const i of pending) seen.current.add(i.id);
    if (fresh.length) notify(fresh, readPrefs());
  }, [pending, loaded, notify]);

  const toggleDesktop = async () => {
    if (prefs.desktop) return save({ ...prefs, desktop: false });
    if (typeof Notification !== "undefined" && Notification.permission === "default") setPermission(await Notification.requestPermission());
    save({ ...prefs, desktop: true });
  };

  const on = prefs.sound || (prefs.desktop && permission === "granted");
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Notifications" className={cn(n > 0 && "text-hr-rust")}>
          {on ? <Bell className="size-3.5" /> : <BellOff className="size-3.5" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-72 rounded-none border-hr-line bg-hr-panel">
        <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-[0.06em] text-hr-ink-3">When something needs you</DropdownMenuLabel>
        <DropdownMenuCheckboxItem checked={prefs.desktop} onSelect={(e) => e.preventDefault()} onCheckedChange={() => void toggleDesktop()}>
          <span className="flex flex-col">
            Desktop notification
            <span className="text-[11px] text-hr-ink-3">
              {permission === "denied" ? "Blocked by the browser — allow it in the site settings" : permission === "unsupported" ? "Not supported here" : "Only while this tab is not in front"}
            </span>
          </span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={prefs.sound} onSelect={(e) => e.preventDefault()} onCheckedChange={(v) => save({ ...prefs, sound: v })}>
          Sound
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            chime();
            if (typeof Notification !== "undefined" && Notification.permission === "granted") new Notification("Ticket Pilot", { body: "Notifications work", tag: "tp-test" });
            else toast.message("Sound played · desktop notifications are not allowed yet");
          }}
        >
          Test it
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
