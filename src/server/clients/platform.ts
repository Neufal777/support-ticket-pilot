import type { ConnectionContext, ScaLevel, Settings, TaskSummary } from "@/lib/types";
import type { PlatformCall, PlatformProfile } from "@/lib/project";
import { fillPattern } from "@/lib/template";
import { profileRegex, project } from "../project";
import { withRetry } from "./retry";

/**
 * The project's internal platform (see PlatformProfile): recent tasks of a connection, and a production re-run.
 * Endpoints, answer shapes, statuses and links all come from the project profile.
 */

export const platformProfile = (): PlatformProfile | undefined => project().platform;
export const platformLabel = () => platformProfile()?.label ?? "Platform";

function need(): PlatformProfile {
  const p = platformProfile();
  if (!p) throw new Error("No platform in the project profile");
  return p;
}

export function platformBase(s: Settings): string {
  return (s.platform.baseUrl || platformProfile()?.baseUrl || "").replace(/\/$/, "");
}

export const platformConfigured = (s: Settings) => Boolean(platformProfile() && platformBase(s));

/** `read`: a call with no side effect (GETs, and searches sent as POST) — retried on network blips and 429/5xx. */
async function call<T>(s: Settings, c: PlatformCall, vars: Record<string, unknown>, opts: { read?: boolean } = {}): Promise<T> {
  const p = need();
  const base = platformBase(s);
  if (!base) throw new Error(`${p.label}: no base URL (Settings → Platform)`);
  const pathname = fillPattern(c.path, vars as Record<string, string>);
  const method = c.method ?? (c.body === undefined ? "GET" : "POST");
  const once = async () => {
    const res = await fetch(`${base}${pathname}`, {
      method,
      body: c.body === undefined ? undefined : JSON.stringify(fillBody(c.body, vars)),
      headers: { "content-type": "application/json", accept: "application/json", ...p.headers },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw Object.assign(new Error(`${p.label} ${res.status} on ${pathname}: ${(await res.text()).slice(0, 300)}`), { httpStatus: res.status });
    return res.json() as Promise<T>;
  };
  const read = opts.read ?? method === "GET";
  return read ? withRetry(once) : once();
}

/** "{name}" as a whole string value takes the variable's own type (array, number); inside text it is replaced. */
function fillBody(body: unknown, vars: Record<string, unknown>): unknown {
  if (typeof body === "string") {
    const whole = /^\{(\w+)\}$/.exec(body);
    if (whole) return vars[whole[1]];
    return fillPattern(body, vars as Record<string, string>);
  }
  if (Array.isArray(body)) return body.map((x) => fillBody(x, vars));
  if (body && typeof body === "object") return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, fillBody(v, vars)]));
  return body;
}

type RawTask = Record<string, unknown>;

const at = (o: unknown, p: string | undefined): unknown =>
  p ? p.split(".").reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), o) : undefined;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function errorText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    return String(o.message ?? o.detail ?? o.error ?? JSON.stringify(o)).slice(0, 500);
  }
  return String(e);
}

const epoch = (iso: string | undefined, shift: number) => (iso ? String(Math.floor(new Date(iso).getTime() / 1000) + shift) : "");

function links(s: Settings, vars: Record<string, string | undefined>) {
  const p = need();
  const all = { baseUrl: platformBase(s), ...vars };
  return {
    traceUrl: p.traceUrl && vars.traceId ? fillPattern(p.traceUrl, all) : undefined,
    harUrl: p.taskLogUrl && vars.taskId ? fillPattern(p.taskLogUrl, all) : undefined,
  };
}

export const connectionUrl = (s: Settings, token: string) => {
  const p = platformProfile();
  return p?.connectionUrl ? fillPattern(p.connectionUrl, { baseUrl: platformBase(s), token }) : undefined;
};

function summarize(s: Settings, t: RawTask): TaskSummary {
  const f = need().task;
  const startAt = str(at(t, f.startAt));
  const endAt = str(at(t, f.endAt));
  const traceId = str(at(t, f.traceId));
  const id = String(at(t, f.id) ?? "");
  const errors = at(t, f.errors);
  const l = links(s, { taskId: id, traceId, startTs: epoch(startAt, -300), endTs: epoch(endAt ?? startAt, 300) });
  return {
    id,
    type: String(at(t, f.type) ?? ""),
    status: String(at(t, f.status) ?? ""),
    resultStatus: str(at(t, f.resultStatus)),
    driver: str(at(t, f.driver)),
    startAt,
    endAt,
    errors: (Array.isArray(errors) ? errors : []).map(errorText),
    sca: str(at(t, f.sca)),
    traceId,
    traceUrl: l.traceUrl,
    harUrl: l.harUrl ?? "",
    limits: at(t, f.limits),
  };
}

const tokenOf = (t: RawTask) => str(at(t, need().task.token));
const items = (data: unknown) => {
  const list = at(data, need().itemsPath);
  return (Array.isArray(list) ? list : []) as RawTask[];
};

export async function searchTasks(s: Settings, token: string, size = 30): Promise<{ raw: RawTask[]; tasks: TaskSummary[] }> {
  const data = await call<unknown>(s, need().searchTasks, { token, tokens: [token], size }, { read: true });
  const raw = items(data).filter((t) => !tokenOf(t) || tokenOf(t) === token);
  return { raw, tasks: raw.map((t) => summarize(s, t)) };
}

/** Newest tasks of a whole driver / component, any connection. */
export async function searchTasksByBank(s: Settings, bank: string, size = 50): Promise<(TaskSummary & { token: string })[]> {
  const c = need().searchTasksByBank;
  if (!c) return [];
  const data = await call<unknown>(s, c, { bank, banks: [bank], size }, { read: true });
  return items(data).map((t) => ({ ...summarize(s, t), token: tokenOf(t) ?? "?" }));
}

/** The driver / component of a connection, read from its newest task. */
export async function bankOfToken(s: Settings, token: string): Promise<string | undefined> {
  return str(at((await searchTasks(s, token, 1)).raw[0], need().task.bank));
}

/** The run asked the end user to authenticate again (SCA / 2FA / reauth). */
export function needsAuth(x: TaskSummary): boolean {
  const p = platformProfile();
  if (!p) return false;
  return profileRegex(p.needsAuthPattern).test(`${x.resultStatus ?? ""} ${x.status} ${x.errors.join(" ")}`);
}

export function scaFromTasks(tasks: TaskSummary[]): ScaLevel {
  const p = platformProfile();
  const levels = tasks.map((t) => t.sca).filter(Boolean) as string[];
  if (p && tasks.some((t) => t.resultStatus && p.needsAuthResults.includes(t.resultStatus))) return "Always";
  if (levels.includes("Always")) return "Always";
  if (levels.includes("Maybe")) return "Maybe";
  if (levels.includes("No")) return "No";
  return "Unknown";
}

export const isRunningTask = (x: TaskSummary) => {
  const p = platformProfile();
  return Boolean(p && (p.runningStatuses.includes(x.status) || (p.runningResult !== undefined && x.resultStatus === p.runningResult)));
};

/** A task that ended badly: not finished, a result outside the OK ones, or errors. */
export const isBadTask = (x: TaskSummary) => {
  const p = need();
  return x.status !== p.finishedStatus || (x.resultStatus !== undefined && !p.okResults.includes(x.resultStatus)) || x.errors.length > 0;
};

export const isOkResult = (resultStatus: string | undefined) => Boolean(resultStatus && platformProfile()?.okResults.includes(resultStatus));

export async function connectionContext(s: Settings, token: string): Promise<ConnectionContext> {
  const base: ConnectionContext = { token, platformUrl: connectionUrl(s, token), tasks: [] };
  try {
    const f = need().task;
    const { raw, tasks } = await searchTasks(s, token, 30);
    const first = raw[0];
    return {
      ...base,
      tasks,
      bank: str(at(first, f.driver)) ?? str(at(first, f.bank)),
      companyId: str(at(first, f.companyId)),
      alias: str(at(first, f.alias)),
      sca: scaFromTasks(tasks.slice(0, 10)),
    };
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}

export async function bulkRefresh(s: Settings, tokens: string[], start: string) {
  const c = need().refresh;
  if (!c) throw new Error("The project profile has no platform refresh call");
  return call<unknown>(s, c, { tokens, start });
}

export async function testPlatform(s: Settings) {
  const p = need();
  const answers: unknown[] = [];
  for (const c of p.health ?? [p.searchTasks]) answers.push(await call(s, c, { tokens: [], size: 1 }, { read: true }));
  const status0 = String(at(answers[0], "status") ?? "OK");
  return fillPattern(p.healthText ?? `${p.label} OK`, { status0 });
}
