import { NextResponse } from "next/server";
import { jiraConfigured, rememberJiraUsers, searchJiraUsers, type JiraUser } from "@/server/clients/jira";
import { queueMe } from "@/server/queue";
import { runtime } from "@/server/runtime";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";

const norm = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** People seen on the dashboard's tickets (and the configured contacts), most frequent first. */
function knownPeople(): (Omit<JiraUser, "accountId"> & { accountId?: string; seen: number })[] {
  const s = getSettings();
  const by = new Map<string, { name: string; accountId?: string; seen: number }>();
  const add = (name: string | undefined, accountId?: string) => {
    if (!name || /automation|\bbot\b/i.test(name)) return;
    const cur = by.get(name) ?? { name, seen: 0 };
    by.set(name, { ...cur, accountId: cur.accountId ?? accountId, seen: cur.seen + 1 });
  };
  for (const t of runtime().store.listTickets()) {
    for (const j of [t.jira, ...Object.values(t.group?.members ?? {})]) for (const p of j?.people ?? []) add(p.name, p.accountId);
    for (const n of t.customerNotice?.mentions ?? []) add(n);
  }
  for (const n of [s.jira.bankContact, s.jira.fallbackMention]) add(n);
  const list = [...by.values()].sort((a, b) => b.seen - a.seen);
  rememberJiraUsers(list);
  return list;
}

/** Who can be @mentioned: `?q=` searches every active Jira user; without it, the people seen on the tickets. */
export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().replace(/^@/, "");
  // You never need to mention yourself.
  const me = jiraConfigured(getSettings()) ? await queueMe() : undefined;
  const notMe = <T extends { name: string; accountId?: string }>(u: T) => !me || (u.accountId ? u.accountId !== me.accountId : u.name !== me.displayName);
  const known = knownPeople().filter(notMe);
  if (q.length < 2) return NextResponse.json({ users: known.slice(0, 15), source: "tickets" });
  const local = known.filter((p) => norm(p.name).includes(norm(q)));
  const s = getSettings();
  if (!jiraConfigured(s)) return NextResponse.json({ users: local, source: "tickets", warning: "No Jira API token: only people seen on the tickets" });
  try {
    const remote = await searchJiraUsers(s, q);
    const seen = new Set(local.map((p) => p.name));
    return NextResponse.json({ users: [...local, ...remote.filter((u) => !seen.has(u.name) && notMe(u))], source: "jira" });
  } catch (e) {
    return NextResponse.json({ users: local, source: "tickets", warning: `Jira search failed: ${(e as Error).message}` });
  }
}
