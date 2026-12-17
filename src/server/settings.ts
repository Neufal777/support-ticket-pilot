import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Settings } from "@/lib/types";
import { SECRET_PATHS } from "@/lib/types";
import { DATA_DIR, writeJsonAtomic } from "./fsutil";
import { deepMerge, project } from "./project";

const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const HOME = os.homedir();

/** Generic defaults. The project profile (src/server/project.ts) adds its own on top; Settings saved by the user win. */
export const DEFAULT_SETTINGS: Settings = {
  repoPath: path.join(HOME, "code/repo"),
  worktreesDir: path.join(HOME, "code/ticket-pilot-worktrees"),
  memoryDir: "",
  claude: {
    apiKey: "",
    model: "claude-opus-5-5",
    effort: "high",
    permissionMode: "default",
    autoAllowTools: ["Read", "Glob", "Grep", "TodoWrite", "Skill", "ToolSearch", "LSP"],
    autoAllowAll: false,
  },
  jira: {
    baseUrl: "",
    email: "",
    apiToken: "",
    syncMinutes: 5,
    claudeSyncMinutes: 30,
    claudeSyncModel: "claude-haiku-5-5",
    webhookSecret: "",
    newPollMinutes: 2,
    newJql: "",
    triageConcurrency: 2,
    bankContact: "",
    bankContactReplaces: [],
    fallbackMention: "",
  },
  github: {
    token: "",
    owner: "",
    repo: "",
    baseBranch: "main",
    codexLogin: "chatgpt-codex-connector",
    codexTimeoutMin: 30,
    mergeMethod: "squash",
    reviewers: [],
    autoMerge: false,
  },
  slack: { token: "", reviewer: "" },
  proactive: { enabled: false, hour: 8 },
  billing: { seatEurPerMonth: 0, weeklyUsedPct: 0, weeklyUsedAt: "", resetWeekday: 1, resetHour: 10, ticketBudgetEur: 0 },
  platform: { baseUrl: "" },
  teamStats: { jql: "", syncMinutes: 30, defaultTypes: [] },
  followUp: { reauthJql: "", checkMinutes: 15 },
  deploy: {
    kubeContext: "",
    namespace: "",
    imageMap: {},
    timeoutMin: 90,
  },
  pipeline: {
    deployWaitMin: 5,
    refreshYears: 5,
    maxTestIterations: 3,
    verifyTimeoutMin: 120,
    pollSeconds: 60,
    maxProductionIterations: 2,
    recheckHours: 12,
    recheckDays: 14,
    reauthCheckMinutes: 30,
    stallMinutes: 15,
    stallFactor: 3,
    relatedCheck: true,
    relatedAutoStart: false,
    relatedMax: 3,
    commentReview: true,
    autoIgnoreComments: true,
    learnings: true,
    coverage: true,
    coverageModel: "claude-sonnet-5-5",
  },
};

/** Settings saved under older names. */
function migrate(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const o = { ...(raw as Record<string, unknown>) };
  const oldRepo = Object.keys(o).find((k) => /^[a-z]+RepoPath$/.test(k));
  if (oldRepo) {
    if (o.repoPath === undefined) o.repoPath = o[oldRepo];
    delete o[oldRepo];
  }
  for (const k of Object.keys(o)) {
    if (k in DEFAULT_SETTINGS) continue;
    // The platform used to be stored under its product name: { <name>: { baseUrl } }.
    const v = o[k] as { baseUrl?: unknown } | undefined;
    if (o.platform === undefined && v && typeof v === "object" && typeof v.baseUrl === "string" && Object.keys(v).length === 1) o.platform = { baseUrl: v.baseUrl };
    delete o[k];
  }
  return o;
}

/** What differs from `base` (objects compared key by key, everything else by value). */
function diff(base: unknown, next: unknown): unknown {
  if (base && next && typeof base === "object" && typeof next === "object" && !Array.isArray(base) && !Array.isArray(next)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next as Record<string, unknown>)) {
      const d = diff((base as Record<string, unknown>)[k], v);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return JSON.stringify(base) === JSON.stringify(next) ? undefined : next;
}

/** Generic defaults + the project profile's settings. */
/** "~/x" → "<home>/x" in the folder settings (profiles are shared between people, so they use "~"). */
function expandHome(x: Settings): Settings {
  const home = (v: string) => (typeof v === "string" ? v.replace(/^~(?=$|\/)/, HOME) : v);
  return { ...x, repoPath: home(x.repoPath), worktreesDir: home(x.worktreesDir), memoryDir: home(x.memoryDir) };
}

function baseSettings(): Settings {
  return expandHome(deepMerge(DEFAULT_SETTINGS, project().settings));
}

// Shared on globalThis: Next.js may load this module once per route bundle, and the
// orchestrator must see a change saved from any API route immediately.
const g = globalThis as typeof globalThis & { __ticketPilotStored?: Record<string, unknown>; __ticketPilotSettings?: { profile: object; defaults: Settings; settings: Settings } };

function stored(): Record<string, unknown> {
  if (g.__ticketPilotStored) return g.__ticketPilotStored;
  let raw: unknown = {};
  try {
    raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
  } catch {
    raw = {};
  }
  g.__ticketPilotStored = migrate(raw);
  return g.__ticketPilotStored;
}

export function getSettings(): Settings {
  const profile = project();
  const c = g.__ticketPilotSettings;
  // Recomputed when the profile file (or a code reload with new defaults) changes the base.
  if (c && c.profile === profile && c.defaults === DEFAULT_SETTINGS) return c.settings;
  const settings = expandHome(deepMerge(baseSettings(), stored()));
  g.__ticketPilotSettings = { profile, defaults: DEFAULT_SETTINGS, settings };
  if (!settings.jira.webhookSecret) {
    // One random secret per install, so the webhook URL cannot be guessed.
    settings.jira.webhookSecret = randomBytes(18).toString("base64url");
    save(settings);
  }
  return settings;
}

/** Writes only what differs from the defaults and the project profile, so a profile change reaches every user. */
function save(next: Settings) {
  const base = baseSettings();
  const own = (diff(base, next) ?? {}) as Record<string, unknown>;
  writeJsonAtomic(SETTINGS_FILE, own);
  g.__ticketPilotStored = own;
  g.__ticketPilotSettings = { profile: project(), defaults: DEFAULT_SETTINGS, settings: next };
}

const MASK = "••••••••";

function getPath(obj: Record<string, unknown>, p: string): unknown {
  return p.split(".").reduce<unknown>((acc, k) => (acc as Record<string, unknown> | undefined)?.[k], obj);
}

function setPath(obj: Record<string, unknown>, p: string, value: unknown) {
  const keys = p.split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
  cur[keys[keys.length - 1]] = value;
}

/** Settings as sent to the browser: secrets replaced by a mask when set. */
export function getMaskedSettings(): Settings & { secretsSet: Record<string, boolean> } {
  const s = structuredClone(getSettings()) as unknown as Record<string, unknown>;
  const secretsSet: Record<string, boolean> = {};
  for (const p of SECRET_PATHS) {
    const v = getPath(s, p);
    secretsSet[p] = Boolean(v);
    setPath(s, p, v ? MASK : "");
  }
  return { ...(s as unknown as Settings), secretsSet };
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const current = getSettings();
  const incoming = structuredClone(patch) as Record<string, unknown>;
  // A masked secret coming back from the form means "unchanged".
  for (const p of SECRET_PATHS) {
    const v = getPath(incoming, p);
    if (v === MASK) setPath(incoming, p, getPath(current as unknown as Record<string, unknown>, p));
  }
  const next = deepMerge(current, incoming);
  save(next);
  return next;
}
