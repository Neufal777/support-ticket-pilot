"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sq } from "./status";

type Person = { name: string; roles?: string[] };
type Found = { name: string; email?: string; accountId?: string };

/**
 * Who a Jira comment @mentions: the people on the ticket as chips to tick, plus a search over every active Jira user
 * (empty box = the people seen on the dashboard's tickets), for when someone who is not on the ticket must be told.
 */
export function MentionPicker({ value, onChange, people = [], disabled }: { value: string[]; onChange: (names: string[]) => void; people?: Person[]; disabled?: boolean }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Found[]>([]);
  const [loading, setLoading] = useState(false);
  const [warning, setWarning] = useState<string>();
  const [active, setActive] = useState(0);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);

  // Chips: the ticket's people first, then whoever was added from elsewhere.
  const chips: Person[] = [...people, ...value.filter((n) => !people.some((p) => p.name === n)).map((name) => ({ name }))];
  const toggle = (name: string) => onChange(value.includes(name) ? value.filter((x) => x !== name) : [...value, name]);
  const add = (name: string) => {
    if (!value.includes(name)) onChange([...value, name]);
    setQuery("");
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const q = query.trim().replace(/^@/, "");
    let alive = true;
    const id = setTimeout(
      () => {
        setLoading(true);
        fetch(`/api/jira/users?q=${encodeURIComponent(q)}`, { cache: "no-store" })
          .then((r) => r.json() as Promise<{ users: Found[]; warning?: string }>)
          .then((r) => {
            if (!alive) return;
            setFound(r.users.filter((u) => !value.includes(u.name)));
            setWarning(r.warning);
            setActive(0);
          })
          .catch(() => alive && setWarning("Could not search Jira"))
          .finally(() => alive && setLoading(false));
      },
      q.length < 2 ? 0 : 250,
    );
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [query, open, value]);

  // Close the list on a click elsewhere.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const typed = query.trim().replace(/^@/, "");
  return (
    <div className="flex flex-wrap items-start gap-1.5">
      {chips.map((p) => {
        const on = value.includes(p.name);
        return (
          <button
            key={p.name}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => toggle(p.name)}
            title={p.roles?.length ? p.roles.join(", ") : "Not on the ticket — added by you"}
            className={cn(
              "inline-flex items-center gap-1.5 border px-2.5 py-1 text-[12px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust",
              on ? "border-hr-ink-strong bg-hr-highlight text-hr-ink-strong" : "border-hr-line text-hr-ink-3 hover:text-hr-ink-strong",
            )}
          >
            <Sq className={on ? "" : "bg-hr-stone"} />@{p.name}
            {p.roles?.[0] ? (
              <span className="font-mono text-[9px] uppercase tracking-[0.04em] text-hr-ink-4">{p.roles[0]}</span>
            ) : (
              <span className="font-mono text-[9px] uppercase tracking-[0.04em] text-hr-ink-4">added</span>
            )}
          </button>
        );
      })}
      <div ref={box} className="relative">
        <input
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label="Mention someone else"
          disabled={disabled}
          value={query}
          placeholder="+ anyone in Jira"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActive((a) => Math.min(a + 1, Math.max(found.length - 1, 0)));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (found[active]) add(found[active].name);
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          className="h-[28px] w-48 border border-hr-border-cta bg-hr-surface px-2 text-[12px] text-hr-ink-strong outline-none placeholder:text-hr-ink-4 focus:border-hr-stone"
        />
        {open && (
          <div className="absolute left-0 top-[calc(100%+4px)] z-30 w-72 border border-hr-line-strong bg-hr-panel shadow-lg">
            <div className="flex h-7 items-center justify-between border-b border-hr-line px-2.5 font-mono text-[9px] uppercase tracking-[0.06em] text-hr-ink-3">
              {typed.length < 2 ? "People on your tickets · type to search all of Jira" : `Jira users matching “${typed}”`}
              {loading && <Loader2 className="size-3 animate-spin" />}
            </div>
            <ul id={listId} role="listbox" className="max-h-64 overflow-y-auto py-1">
              {found.map((u, i) => (
                <li
                  key={u.accountId ?? u.name}
                  role="option"
                  aria-selected={i === active}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    add(u.name);
                  }}
                  onPointerEnter={() => setActive(i)}
                  className={cn("cursor-pointer px-2.5 py-1.5 text-[13px] text-hr-ink-strong", i === active && "bg-hr-highlight")}
                >
                  {u.name}
                  {u.email && <span className="block truncate font-mono text-[10px] text-hr-ink-3">{u.email}</span>}
                </li>
              ))}
              {!loading && !found.length && <li className="px-2.5 py-2 text-[12px] text-hr-ink-3">{typed.length < 2 ? "Type a name or an email" : "Nobody found"}</li>}
            </ul>
            {warning && <p className="border-t border-hr-line px-2.5 py-1.5 text-[11px] text-hr-alert">{warning}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
