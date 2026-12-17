/**
 * The project profile: everything that ties Ticket Pilot to one company, team or code base.
 *
 * Ticket Pilot itself is generic. A profile is a JSON file kept outside the repository (see README, "Project
 * profile") that says which Jira fields to read, which internal platform to ask about production, which folders a fix
 * may touch, how comments are written, and the text of every prompt. Anything it leaves out falls back to the generic
 * defaults in `DEFAULT_PROJECT` and `src/server/default-prompts.ts`.
 *
 * This module is shared by the server and the browser: no Node imports.
 */
import type { TemplateText } from "./template";
import type { Settings, StageId } from "./types";

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends (infer U)[] ? U[] : T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** The Jira custom fields Ticket Pilot knows how to use. Each is optional: a missing field is not read. */
export type JiraFieldKey = "connection" | "bank" | "client" | "incidentType" | "techOwner" | "techSupport" | "bankSca";

export interface PhraseRule {
  /** A regular expression (JavaScript syntax). */
  pattern: string;
  flags?: string;
  /** Shown when a comment matches: what to write instead. */
  message: string;
}

/** An HTTP call to the platform: method, path (with `{placeholders}`) and a JSON body template. */
export interface PlatformCall {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /** JSON body. String values "{tokens}", "{token}", "{bank}", "{size}", "{start}" are replaced (arrays and numbers keep their type). */
  body?: unknown;
}

/**
 * An internal platform that knows the state of each "connection" (an account, tenant, job… whatever a ticket is about)
 * in production: its recent tasks / runs, and a way to re-run them. Optional: without it the Context, Refresh and
 * production-check stages only use what Claude finds with its own tools.
 */
export interface PlatformProfile {
  /** Name shown in the dashboard ("Platform"). */
  label: string;
  /** Default base URL; the user can change it in Settings → Platform. */
  baseUrl?: string;
  /** Extra headers on every call. */
  headers?: Record<string, string>;
  /** Links, with `{baseUrl}`, `{token}`, `{taskId}`, `{traceId}`, `{startTs}`, `{endTs}` (epoch seconds ± 5 min). */
  connectionUrl?: string;
  taskLogUrl?: string;
  traceUrl?: string;
  /** Label of the task-log link ("HAR", "Logs"). */
  taskLogLabel?: string;
  /** Label of the trace link ("Trace"). */
  traceLabel?: string;
  /** The newest tasks of one connection, newest first. */
  searchTasks: PlatformCall;
  /** The newest tasks of a whole driver / component (any connection). */
  searchTasksByBank?: PlatformCall;
  /** Re-run the connections in production. */
  refresh?: PlatformCall;
  /** Reachability check for Settings → Test (several calls, all must answer 2xx). */
  health?: PlatformCall[];
  /** Text shown when the health check passes. `{status0}` = the `status` field of the first health answer. */
  healthText?: string;
  /** Where the task list is in a search answer ("items"). */
  itemsPath: string;
  /** Where each field of a task is (dot paths). */
  task: {
    id: string;
    type: string;
    status: string;
    resultStatus?: string;
    driver?: string;
    startAt?: string;
    endAt?: string;
    errors?: string;
    sca?: string;
    traceId?: string;
    limits?: string;
    token?: string;
    bank?: string;
    companyId?: string;
    alias?: string;
  };
  /** Task statuses that mean "still running". */
  runningStatuses: string[];
  /** The status of a task that ended. */
  finishedStatus: string;
  /** Result statuses that mean the run went fine. */
  okResults: string[];
  /** Result status of a run still in progress. */
  runningResult?: string;
  /** Result statuses that mean "the end user must authenticate again" (SCA / 2FA / reauth). */
  needsAuthResults: string[];
  /** Regex tested on "resultStatus status errors" of a task: the end user must authenticate again. */
  needsAuthPattern: string;
  /** Regex: the latest run only waits for the end user (SCA / OTP), it is not a failure. */
  waitsForUserPattern: string;
}

export interface ProjectProfile {
  /** Who this profile is for, shown in the dashboard ("Acme"). */
  name: string;
  /** The code repository, as people call it ("acme-api"). */
  repoLabel: string;
  /** Short line under the title on the Tickets page. */
  tagline: string;
  /** Defaults for Settings. What the user saves in Settings still wins. */
  settings: DeepPartial<Settings>;
  jira: {
    /** An example key for placeholders and errors ("ABC-123"). */
    keyExample: string;
    /** Project and issue type of the tickets the daily hunt opens, and of the support tickets the reports count. */
    projectKey: string;
    issueType: string;
    /** Custom field ids ("customfield_10001"). */
    fields: Partial<Record<JiraFieldKey, string>>;
    /** Regexes with one capture group that find connection ids in a ticket's text. */
    connectionPatterns: string[];
    /** Status names of your Jira workflow. */
    statuses: {
      waitingForCustomer: string;
      /** The status that hands a ticket to the finance (or other specialist) team; empty = none. */
      finance: string;
      /** Regexes, in order of preference, that find the finance status among the available transitions. */
      financePatterns: string[];
      done: string;
      /** Triage desk: where new tickets wait, where they go while triaged, and where they go after. */
      new: string;
      triage: string;
      backlog: string;
      /** Up next: the board column to pick from first (empty = Backlog only), and where a picked ticket goes. */
      ready: string;
      inProgress: string;
      /** Regex: statuses that mean "waiting on someone outside the team". */
      waitingOnOthers: string;
    };
    /** Regex on a comment author: automation, not a person. */
    botPattern: string;
    /** Regex: a Jira comment that asks the end user to re-authenticate (Follow-up page). */
    reauthCommentPattern: string;
  };
  connections: {
    /** Regex a connection id must match. */
    idPattern: string;
    /** What the id is, for prompts ("10-char tokens"). */
    idDescription: string;
    /** Extra regex an id found in free text must match (to skip plain words that look like ids). */
    mentionPattern?: string;
  };
  platform?: PlatformProfile;
  /** Where a fix may live. Without `folderPattern` a fix may change any file. */
  scope: {
    /** Regex on a repo path; group 1 = the folder a fix may change, group 2 = the driver / component name. */
    folderPattern?: string;
    /** That folder, described for people ("services/<name>/"). */
    folderHint: string;
    /** Folder holding every driver / component, two levels deep (<root>/<group>/<name>/), for "related work". */
    componentsRoot?: string;
    /** An example driver / component id ("billing-service"). */
    idExample: string;
  };
  /** How driver / bank names are read from ticket titles and fields ("[esp:acme:files] …"). */
  naming: {
    /** Words in title tags that are not the name (countries, channels, tags). */
    noiseWords: string[];
    /** Words that mean the file-based (datafeed) variant. */
    datafeedWords: string[];
    /** Suffix of the file-based variant's folder name ("files"); empty = none. */
    datafeedSuffix: string;
    /** Name endings dropped to group variants of one bank ("files", "sftp"). */
    stemSuffixes: string[];
  };
  deploy: {
    /** Top-level folder assumed when a ticket changed nothing ("services"). */
    defaultFolder: string;
    /** Image checked when none is known. */
    defaultImage: string;
  };
  paths: {
    /** Per-ticket artefact folder in the worktree, with {key}. Git-ignored in your repo. */
    artefacts: string;
    /** Working folder of the daily hunt, from the repo root, with {day}. */
    hunt: string;
    /** The coverage document inside a driver folder; empty = no coverage pass. */
    coverageDocument: string;
  };
  comments: {
    /** Rules every Jira comment follows; added to every Claude session. */
    rules: TemplateText;
    /** How a drafted comment is written (tone, language, shape). */
    style: TemplateText;
    /** Prefix added to a draft that does not start with it. {mentions} becomes the @mentions. */
    greeting: string;
    /** Regex: the draft already opens with a greeting. */
    greetingPattern: string;
    /** Characters stripped from every comment ("¿¡"). */
    stripChars: string;
    /** Reject drafts in the Spanish first person plural ("hemos", "nuestro"…). */
    singularFirstPersonEs: boolean;
    /** Phrases a comment must never contain. */
    forbiddenPhrases: PhraseRule[];
    /** Regex: the comment asks someone to talk to the bank / vendor (then `settings.jira.bankContact` is mentioned). */
    asksVendorPattern: string;
    /** Locale and time zone of dates written in comments. */
    locale: string;
    timeZone: string;
    /** Fixed texts, with {mentions}, {when}, {shipped}. */
    texts: {
      verifiedFallback: string;
      blockedFallback: string;
      monitoring: string;
      monitorOk: string;
      reauth: string;
      /** Inserted as {shipped} in `reauth` when the fix is merged. */
      reauthShipped: string;
      /** Note for the reply that replaces a reauth request posted by mistake. */
      wrongReauthNote: string;
      /** "{date} a las {time}" */
      dateTime: string;
      /** What Claude is told when a comment it tried to post breaks the rules. */
      rewriteHint: string;
    };
  };
  /** Prompt templates (see src/server/default-prompts.ts for the names and variables). */
  prompts: Record<string, TemplateText>;
  ui: {
    /** Small label above the Tickets page title. */
    eyebrow: string;
    /** Description under the Tickets page title. */
    description: string;
    /** Placeholder of the "add tickets" box. */
    keysPlaceholder: string;
    /** Placeholder of the joint-ticket instructions. */
    jointPlaceholder: string;
    /** Systems listed in the footer. */
    stack: string[];
    /** Footer owner ("© 2026 Acme"); empty = none. */
    owner: string;
    /** Hints of the pipeline stages, replacing the generic ones. */
    stageHints: Partial<Record<StageId, string>>;
    /** Placeholder of the deploy kube context. */
    kubeContextPlaceholder: string;
    /** Placeholder of the Jira email. */
    emailPlaceholder: string;
    /** Language of the client report on Clients & banks: "en" or "es". */
    reportLanguage: "en" | "es";
  };
}

/** Generic defaults: a project with no profile file. */
export const DEFAULT_PROJECT: ProjectProfile = {
  name: "",
  repoLabel: "the repository",
  tagline: "From Jira ticket to verified fix in production",
  settings: {},
  jira: {
    keyExample: "ABC-123",
    projectKey: "",
    issueType: "",
    fields: {},
    connectionPatterns: [],
    statuses: {
      waitingForCustomer: "Waiting for Customer",
      finance: "",
      financePatterns: [],
      done: "Done",
      new: "To Do",
      triage: "Triage",
      backlog: "Backlog",
      ready: "Ready to do",
      inProgress: "In Progress",
      waitingOnOthers: "waiting for customer|info request",
    },
    botPattern: "automation for jira|\\bbot\\b",
    reauthCommentPattern: "re-?auth",
  },
  connections: { idPattern: "^[A-Za-z0-9_-]{4,64}$", idDescription: "connection ids" },
  scope: { folderHint: "the folder of the component the ticket is about", idExample: "my-component" },
  naming: { noiseWords: [], datafeedWords: [], datafeedSuffix: "", stemSuffixes: [] },
  deploy: { defaultFolder: "", defaultImage: "" },
  paths: { artefacts: "tmp/tickets/{key}/", hunt: "tmp/hunt/{day}/", coverageDocument: "" },
  comments: {
    rules: [
      "- Every Jira comment is written in the first person, in the name of the person who runs this dashboard.",
      "- Short, plain and friendly; no file names, field names, task ids, commits or code.",
      "- Nothing is posted without that person's explicit approval of the exact text: the dashboard shows an approval card",
      "  for every comment.",
    ],
    style: [
      "{{rules}}",
      "",
      "Write it the way a teammate writes on a support ticket: natural, friendly and short (2–4 sentences), no technical",
      "jargon. Write in the first person singular.",
      'Start with "Hi {mentions},"',
      "({mentions} is replaced by the @mentions of the people on the ticket).",
      "If what is left needs the finance team, say in one or two plain sentences what they have to look at, and set",
      '"needsFinance": true.',
    ],
    greeting: "Hi {mentions}, ",
    greetingPattern: "^(hi|hello)\\b",
    stripChars: "",
    singularFirstPersonEs: false,
    forbiddenPhrases: [],
    asksVendorPattern: "",
    locale: "en-GB",
    timeZone: "UTC",
    texts: {
      verifiedFallback: "Hi {mentions}, the fix is in production and I checked it: it works now. I will close this once you confirm.",
      blockedFallback: "Hi {mentions}, I looked into it and what is left cannot be fixed on our side. Could you send more information? I will keep it on hold until then.",
      monitoring: "Hi {mentions}, the fix is in production. I am watching the next runs and will confirm here as soon as one goes through.",
      monitorOk: "Hi {mentions}, since the fix went out I have seen runs going through (the first one on {when}). I consider it solved; tell me if you see anything else.",
      reauth: "Hi {mentions}, {shipped}the connection needs to be authorised again. Could you ask the customer to re-authorise it? I will check again once they do.",
      reauthShipped: "the fix is in production, but ",
      wrongReauthNote: "please ignore my previous comment asking for a re-authorisation, it was a mistake.",
      dateTime: "{date} at {time}",
      rewriteHint: "Rewrite the whole comment so it follows the rules, then try again.",
    },
  },
  prompts: {},
  ui: {
    eyebrow: "Support",
    description:
      "Paste Jira keys: Claude gathers the ticket's context, fixes and tests the change, opens the PR, handles Codex and, once deployed, checks production.",
    keysPlaceholder: "ABC-123, ABC-124 …",
    jointPlaceholder: "ABC-1, ABC-2 and ABC-3 are the same failure.\nOne joint triage, one fix, test all three and answer on each ticket.",
    stack: ["Jira", "GitHub", "Codex", "Slack", "Claude"],
    owner: "",
    stageHints: {},
    kubeContextPlaceholder: "my-cluster",
    emailPlaceholder: "you@example.com",
    reportLanguage: "en",
  },
};

/** What the browser needs to know about the project (no secrets live in a profile, but keep it lean). */
export type PublicProject = Pick<ProjectProfile, "name" | "repoLabel" | "tagline" | "ui" | "jira" | "scope"> & {
  /** Is a profile file loaded, and from where. */
  file?: string;
  /** Settings → Jira base URL, for issue links. */
  jiraBaseUrl?: string;
  platform?: Pick<PlatformProfile, "label" | "taskLogLabel" | "traceLabel"> & { enabled: true };
  hunt: boolean;
  coverage: boolean;
  comments: Pick<ProjectProfile["comments"], "stripChars" | "singularFirstPersonEs" | "forbiddenPhrases"> & {
    texts: Pick<ProjectProfile["comments"]["texts"], "reauth" | "reauthShipped">;
  };
};
