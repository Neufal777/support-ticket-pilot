import type { Settings } from "@/lib/types";

/** Slack Web API with the token from Settings (bot xoxb or user xoxp). */
async function slack<T>(s: Settings, method: string, body: Record<string, unknown>): Promise<T> {
  // The "configuration token" on api.slack.com/apps only manages app manifests; it cannot send messages.
  if (/^xoxe/.test(s.slack.token))
    throw new Error("That is an app configuration token (xoxe…): it cannot send messages. Use the User OAuth Token (xoxp-…) from your app's OAuth & Permissions page");
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${s.slack.token}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json()) as T & { ok: boolean; error?: string };
  if (!data.ok) throw new Error(`Slack ${method}: ${data.error ?? res.status}`);
  return data;
}

export const slackConfigured = (s: Settings) => Boolean(s.slack?.token && s.slack.reviewer);

const g = globalThis as typeof globalThis & { __ticketPilotSlackUser?: { ref: string; id: string } };

/** The reviewer's member id from Settings: an id as is, an email by lookup, otherwise a name match in the workspace. */
async function reviewerId(s: Settings): Promise<string> {
  const ref = s.slack.reviewer.trim();
  if (/^[UW][A-Z0-9]{6,}$/.test(ref)) return ref;
  if (g.__ticketPilotSlackUser?.ref === ref) return g.__ticketPilotSlackUser.id;
  let id: string | undefined;
  if (ref.includes("@")) {
    id = (await slack<{ user: { id: string } }>(s, "users.lookupByEmail", { email: ref })).user.id;
  } else {
    const want = ref.toLowerCase();
    let cursor: string | undefined;
    do {
      const page = await slack<{ members: { id: string; deleted?: boolean; is_bot?: boolean; name: string; real_name?: string; profile?: { display_name?: string } }[]; response_metadata?: { next_cursor?: string } }>(
        s,
        "users.list",
        { limit: 200, cursor },
      );
      const hit = page.members.find(
        (m) => !m.deleted && !m.is_bot && [m.name, m.real_name, m.profile?.display_name].some((n) => (n ?? "").toLowerCase().includes(want)),
      );
      id = hit?.id;
      cursor = page.response_metadata?.next_cursor || undefined;
    } while (!id && cursor);
  }
  if (!id) throw new Error(`No Slack user matches "${ref}"`);
  g.__ticketPilotSlackUser = { ref, id };
  return id;
}

/** A direct message to the configured reviewer. */
export async function dmReviewer(s: Settings, text: string) {
  const user = await reviewerId(s);
  const im = await slack<{ channel: { id: string } }>(s, "conversations.open", { users: user });
  await slack(s, "chat.postMessage", { channel: im.channel.id, text, unfurl_links: false });
  return user;
}

export async function testSlack(s: Settings) {
  const me = await slack<{ user: string; team: string }>(s, "auth.test", {});
  const user = s.slack.reviewer ? await reviewerId(s) : undefined;
  return `Authenticated as ${me.user} on ${me.team}${user ? `; reviewer ${s.slack.reviewer} = ${user}` : ""}`;
}
