import { query, type CanUseTool, type HookCallback, type PermissionResult, type SDKMessage, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { commentStyleProblems } from "@/lib/comment-style";
import { project } from "./project";
import type { AgentQuestion, StageId, Ticket } from "@/lib/types";
import type { Interactions } from "./interactions";
import { getSettings } from "./settings";
import { transcriptUsage } from "./usage";
import type { Store } from "./store";
import { systemAppend } from "./prompts";
import { isPaused, PausedError } from "./pause";

/** Pushable async iterable feeding the SDK's streaming-input mode. */
class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(text: string) {
    this.items.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      origin: { kind: "human" },
    } as SDKUserMessage);
    this.wake?.();
  }

  get pending() {
    return this.items.length;
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this.items.length) {
        yield this.items.shift()!;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

export interface AgentRunResult {
  text: string;
  json: Record<string, unknown> | null;
  sessionId?: string;
  costUsd: number;
  isError: boolean;
}

interface ActiveRun {
  queue: MessageQueue;
  abort: AbortController;
  stage: StageId | "chat";
  /** Cards this run opened (permissions, questions, Jira-comment gate): the only ones it closes when it ends. */
  cards: Set<string>;
}

const STRIPPED_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_SSE_PORT", "CLAUDE_AGENT_SDK_VERSION"];

function agentEnv(apiKey: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of STRIPPED_ENV) delete env[k];
  if (apiKey) env.ANTHROPIC_API_KEY = apiKey;
  return env;
}

export function extractJson(text: string): Record<string, unknown> | null {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(blocks[i][1]);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      /* try previous block */
    }
  }
  return null;
}

function describeToolInput(name: string, input: Record<string, unknown>): string {
  const pick = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : undefined);
  switch (name) {
    case "Bash":
      return pick("command") ?? "";
    case "Read":
    case "Write":
    case "Edit":
    case "NotebookEdit":
      return pick("file_path") ?? "";
    case "Grep":
      return `${pick("pattern") ?? ""}${pick("path") ? `  in ${pick("path")}` : ""}`;
    case "Glob":
      return pick("pattern") ?? "";
    case "Skill":
      return `${pick("skill") ?? ""} ${pick("args") ?? ""}`.trim();
    case "WebFetch":
      return pick("url") ?? "";
    case "Agent":
    case "Task":
      return pick("description") ?? pick("prompt")?.slice(0, 200) ?? "";
    default:
      return JSON.stringify(input).slice(0, 400);
  }
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === "object" && "text" in c ? String((c as { text: unknown }).text) : c?.type === "image" ? "[image]" : ""))
      .join("\n");
  }
  return JSON.stringify(content ?? "");
}

/**
 * A tool call that would publish a comment on Jira: the Atlassian connector's comment tool, or a shell
 * command that POSTs to an issue's /comment endpoint or runs a comment script.
 */
type AdfNode = { type?: string; text?: string; attrs?: Record<string, unknown>; content?: AdfNode[] };

/** An Atlassian Document Format body (object or JSON string), or undefined when it is not one. */
function asAdf(body: unknown): AdfNode | undefined {
  let v = body;
  if (typeof v === "string" && v.trimStart().startsWith("{")) {
    try {
      v = JSON.parse(v);
    } catch {
      return undefined;
    }
  }
  return v && typeof v === "object" && (v as AdfNode).type === "doc" ? (v as AdfNode) : undefined;
}

/** The text a person reads in an ADF comment: paragraphs, line breaks, list items and @mentions. */
export function adfToText(node: AdfNode): string {
  const inner = (n: AdfNode) => (n.content ?? []).map(adfToText).join("");
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "mention":
      return String(node.attrs?.text ?? `@${node.attrs?.id ?? "?"}`).replace(/^@?/, "@");
    case "emoji":
      return String(node.attrs?.text ?? node.attrs?.shortName ?? "");
    case "hardBreak":
      return "\n";
    case "doc":
      return (node.content ?? []).map(adfToText).join("\n\n").trim();
    case "bulletList":
    case "orderedList":
      return (node.content ?? []).map((li, n) => `${node.type === "orderedList" ? `${n + 1}.` : "-"} ${adfToText(li).trim()}`).join("\n");
    case "listItem":
      return (node.content ?? []).map(adfToText).join("\n");
    default:
      return inner(node);
  }
}

export function jiraCommentCall(toolName: string, input: unknown): { issue?: string; text: string; field?: string; adf?: boolean } | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  if (/addCommentToJiraIssue|add_?comment|jira.*comment|comment.*jira/i.test(toolName)) {
    const field = ["commentBody", "body", "comment", "text"].find((k) => i[k] !== undefined);
    const body = field ? i[field] : undefined;
    const issue = String(i.issueIdOrKey ?? i.issueKey ?? i.key ?? "") || undefined;
    // An ADF body shows as the text it renders to; an edit is posted back as markdown.
    const adf = asAdf(body);
    if (adf && field && "contentFormat" in i) return { issue, text: adfToText(adf), field, adf: true };
    if (adf) return { issue, text: adfToText(adf) };
    return {
      issue,
      text: typeof body === "string" ? body : JSON.stringify(body ?? input, null, 2),
      // Only a plain-text body can be edited on the card.
      field: typeof body === "string" ? field : undefined,
    };
  }
  if (toolName === "Bash") {
    const cmd = String(i.command ?? "");
    const posts = /\/comment\b/.test(cmd) && /(-X\s*POST|--request\s+POST|\s-d\s|--data|requests\.post|method\s*[:=]\s*["']POST|\.post\()/i.test(cmd);
    const script = /\b(add|post|create)[_-]?(jira[_-]?)?comment|comment[_-]?(on[_-]?)?jira/i.test(cmd);
    if (posts || script) return { issue: cmd.match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0], text: cmd };
  }
  return undefined;
}

export class AgentRunner {
  private active = new Map<string, ActiveRun>();

  constructor(private store: Store, private interactions: Interactions) {}

  isRunning(key: string) {
    return this.active.has(key);
  }

  /** Every key with a live Claude session (tickets, triage, chats, the proactive hunt). */
  activeKeys() {
    return [...this.active.keys()];
  }

  /** Forward a chat message from the dashboard into the live session. Returns false if none is running. */
  sendMessage(key: string, text: string): boolean {
    const run = this.active.get(key);
    if (!run) return false;
    run.queue.push(text);
    this.store.log(key, run.stage, "user", text);
    return true;
  }

  async interrupt(key: string) {
    const run = this.active.get(key);
    if (!run) return;
    run.abort.abort();
    this.cancelOwnCards(run);
  }

  /**
   * Open a card for the run in progress on `key`, remembered so the run closes it when it ends. Cards the
   * orchestrator raises on the same ticket (Jira comment proposals, PR approval…) are not the run's.
   */
  private askForRun(key: string, data: Parameters<Interactions["ask"]>[0], signal?: AbortSignal) {
    const { id, done } = this.interactions.askWithId(data, signal);
    const run = this.active.get(key);
    if (id && run) run.cards.add(id);
    return done;
  }

  private cancelOwnCards(run: ActiveRun) {
    for (const id of run.cards) if (this.store.getInteraction(id)?.status === "pending") this.interactions.cancel(id);
    run.cards.clear();
  }

  /** Update the pipeline ticket if this run belongs to one (Jira triage runs have no ticket). */
  private touch(key: string, mutate: (t: Ticket) => void) {
    if (this.store.getTicket(key)) this.store.updateTicket(key, mutate);
  }

  /** The dashboard ticket a session under another key works for (`triage-ABC-1` → `ABC-1`), if it is on the dashboard. */
  private ownerOf(key: string): string | undefined {
    const m = /^triage-(.+)$/.exec(key);
    return m && this.store.getTicket(m[1]) ? m[1] : undefined;
  }

  private markSide(key: string, stage: string, on: boolean) {
    const owner = this.ownerOf(key);
    if (!owner) return;
    this.store.updateTicket(owner, (t) => {
      const rest = (t.agent.side ?? []).filter((x) => x !== stage);
      t.agent.side = on ? [...rest, stage] : rest;
    });
  }

  private canUseTool(key: string, stage: StageId | "chat"): CanUseTool {
    return async (toolName, input, opts): Promise<PermissionResult> => {
      const s = getSettings();

      if (toolName === "AskUserQuestion") {
        const questions = ((input as { questions?: AgentQuestion[] }).questions ?? []).map((q) => ({
          question: q.question,
          header: q.header,
          multiSelect: q.multiSelect,
          options: q.options ?? [],
        }));
        const res = await this.askForRun(
          key,
          { ticketKey: key, stage, kind: "question", title: questions[0]?.header || "Claude has a question", questions },
          opts.signal,
        );
        if (!res || res.kind !== "question") return { behavior: "deny", message: "The user dismissed the question." };
        this.store.log(key, stage, "user", Object.entries(res.answers).map(([q, a]) => `${q}\n→ ${a}`).join("\n\n"));
        return {
          behavior: "allow",
          updatedInput: { ...input, answers: res.answers, ...(res.notes ? { annotations: Object.fromEntries(Object.keys(res.answers).map((q) => [q, { notes: res.notes }])) } : {}) },
        };
      }

      if (s.claude.autoAllowAll || s.claude.autoAllowTools.includes(toolName)) return { behavior: "allow", updatedInput: input };

      const res = await this.askForRun(
        key,
        {
          ticketKey: key,
          stage,
          kind: "permission",
          title: opts.title ?? `Claude wants to use ${opts.displayName ?? toolName}`,
          description: [opts.description, opts.decisionReason, opts.blockedPath ? `Path: ${opts.blockedPath}` : undefined]
            .filter(Boolean)
            .join("\n"),
          toolName,
          input,
          canAlwaysAllow: Boolean(opts.suggestions?.length) && !opts.suppressAlwaysAllowRule,
          defaultToNo: opts.defaultToNo,
        },
        opts.signal,
      );
      if (!res || res.kind !== "permission" || res.decision === "deny") {
        const message = res && res.kind === "permission" && res.message ? res.message : "The user denied this action from the dashboard.";
        this.store.log(key, stage, "info", `✋ Denied ${toolName}${message ? `: ${message}` : ""}`);
        return { behavior: "deny", message };
      }
      if (res.decision === "allow_always" && opts.suggestions?.length) {
        return { behavior: "allow", updatedInput: input, updatedPermissions: opts.suggestions };
      }
      return { behavior: "allow", updatedInput: input };
    };
  }

  /**
   * Every Jira comment needs the user's explicit approval, whatever the permission settings say
   * (auto-allow, settings allow rules): a PreToolUse hook runs before any of them.
   */
  private jiraCommentGate(key: string, stage: StageId | "chat"): HookCallback {
    return async (input, _toolUseId, { signal }) => {
      if (input.hook_event_name !== "PreToolUse") return { continue: true };
      const call = jiraCommentCall(input.tool_name, input.tool_input);
      if (!call) return { continue: true };
      // A comment that breaks the writing rules never reaches the user: Claude rewrites it first.
      const problems = commentStyleProblems(call.text, project().comments);
      if (problems.length) {
        this.store.log(key, stage, "info", `✋ Jira comment sent back to Claude: ${problems.join("; ")}`);
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: `Not posted: the comment breaks the Jira comment rules — ${problems.join("; ")}. ${project().comments.texts.rewriteHint}`,
          },
        };
      }
      const res = await this.askForRun(
        key,
        {
          ticketKey: key,
          stage,
          kind: "permission",
          title: `Claude wants to post a comment on Jira${call.issue ? ` ${call.issue}` : ""}`,
          description: "Nothing is posted on Jira without your approval. Deny it and tell Claude what to change if the text is not right.",
          toolName: input.tool_name,
          input: input.tool_input,
          canAlwaysAllow: false,
          defaultToNo: true,
          jiraComment: { issue: call.issue, text: call.text, editable: Boolean(call.field) },
        },
        signal,
      );
      const r = res?.kind === "permission" ? res : undefined;
      const message = r?.message?.trim() || undefined;
      const deny = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "deny" as const, permissionDecisionReason: reason } });

      if (r?.revise) {
        this.store.log(key, stage, "user", `Revise the Jira comment before posting: ${message ?? ""}`);
        return deny(
          `Not posted yet: the user wants changes before this comment goes to Jira — ${message ?? "(no details)"}.\n` +
            `Their current version of the comment:\n<<<\n${r.text?.trim() || call.text}\n>>>\nRewrite it with that change, following the Jira comment rules, and post it again with the same tool: it comes back to them for approval.`,
        );
      }
      if (!r || r.decision === "deny") {
        this.store.log(key, stage, "info", `✋ Jira comment denied${message ? `: ${message}` : ""}`);
        return deny(`The user did not approve this Jira comment.${message ? ` ${message}` : ""} Do not post it another way.`);
      }
      // Approved, possibly after editing the text on the card.
      const edited = r.text?.trim();
      if (edited && call.field && edited !== call.text.trim()) {
        const problems = commentStyleProblems(edited, project().comments);
        if (problems.length) return deny(`Not posted: the edited comment breaks the Jira comment rules — ${problems.join("; ")}. Fix only that and post it again.`);
        this.store.log(key, stage, "info", `✔ Jira comment approved with your edits${call.issue ? ` (${call.issue})` : ""}`);
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "allow",
            permissionDecisionReason: "Approved by the user on the dashboard, with their edits",
            // An edited ADF body goes out as the markdown text that was approved.
            updatedInput: { ...(input.tool_input as Record<string, unknown>), [call.field]: edited, ...(call.adf ? { contentFormat: "markdown" } : {}) },
          },
        };
      }
      this.store.log(key, stage, "info", `✔ Jira comment approved${call.issue ? ` (${call.issue})` : ""}`);
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "Approved by the user on the dashboard" } };
    };
  }

  /**
   * Run one Claude session turn-set for a pipeline stage. The session stays open while
   * the dashboard user keeps chatting; it ends after a result with nothing queued.
   */
  async run(opts: {
    key: string;
    stage: StageId | "chat";
    prompt: string;
    cwd: string;
    resume?: string;
    requireJson?: boolean;
    /** Override the configured model (e.g. a light model for status checks). */
    model?: string;
    /** The user already approved this exact comment (posting a dashboard draft through the connector). */
    jiraCommentApproved?: boolean;
  }): Promise<AgentRunResult> {
    const { key, stage, cwd } = opts;
    if (isPaused()) throw new PausedError();
    if (this.active.has(key)) throw new Error("Claude is already running for this ticket");
    const s = getSettings();
    const queue = new MessageQueue();
    const abort = new AbortController();
    const run: ActiveRun = { queue, abort, stage, cards: new Set() };
    this.active.set(key, run);
    this.touch(key, (t) => {
      t.agent.running = true;
      t.agent.stage = stage;
      if (stage === "chat") t.agent.chatAt = new Date().toISOString();
    });
    this.markSide(key, stage, true);
    queue.push(opts.prompt);
    this.store.log(key, stage, "user", opts.prompt);

    let lastText = "";
    let sessionId = opts.resume;
    let cost = 0;
    let isError = false;
    let askedForJson = false;
    const runStarted = Date.now();

    try {
      const q = query({
        prompt: queue,
        options: {
          cwd,
          resume: opts.resume,
          model: opts.model ?? s.claude.model,
          effort: s.claude.effort,
          permissionMode: s.claude.permissionMode,
          canUseTool: this.canUseTool(key, stage),
          // A day: the approval card waits for the user.
          hooks: opts.jiraCommentApproved ? undefined : { PreToolUse: [{ hooks: [this.jiraCommentGate(key, stage)], timeout: 86_400 }] },
          settingSources: ["user", "project", "local"],
          systemPrompt: { type: "preset", preset: "claude_code", append: systemAppend(s) },
          additionalDirectories: [s.repoPath, s.memoryDir].filter(Boolean),
          env: agentEnv(s.claude.apiKey),
          abortController: abort,
          stderr: (d: string) => {
            const line = d.trim();
            if (line) console.error(`[claude ${key}] ${line.slice(0, 500)}`);
          },
        },
      });

      for await (const msg of q as AsyncIterable<SDKMessage>) {
        this.handleMessage(key, stage, msg);
        if (msg.type === "system" && msg.subtype === "init") {
          sessionId = msg.session_id;
          this.touch(key, (t) => {
            t.agent.sessionId = msg.session_id;
            t.agent.auth = String(msg.apiKeySource);
            t.agent.sessions = [...new Set([...(t.agent.sessions ?? []), msg.session_id])];
          });
        }
        if (msg.type === "result") {
          sessionId = msg.session_id;
          cost += msg.total_cost_usd ?? 0;
          if (msg.subtype === "success") {
            lastText = msg.result;
            isError = Boolean(msg.is_error);
          } else {
            isError = true;
            lastText = `Agent stopped: ${msg.subtype}`;
          }
          this.touch(key, (t) => {
            // total_cost_usd is the session's running total: keep the latest per session.
            t.agent.sessionCost = { ...(t.agent.sessionCost ?? {}), [msg.session_id]: msg.total_cost_usd ?? 0 };
            t.agent.costUsd = Object.values(t.agent.sessionCost).reduce((a, b) => a + b, 0);
            t.agent.sessionId = msg.session_id;
          });
          if (queue.pending > 0) continue;
          if (opts.requireJson && !isError && !extractJson(lastText) && !askedForJson) {
            askedForJson = true;
            queue.push("Please finish by repeating your conclusion as the fenced ```json block described in the instructions, with no other text after it.");
            this.store.log(key, stage, "info", "Asked Claude for the structured result block");
            continue;
          }
          queue.close();
        }
      }
    } catch (e) {
      if (abort.signal.aborted) {
        this.store.log(key, stage, "error", "Claude was interrupted from the dashboard");
        throw new Error("Interrupted");
      }
      this.store.log(key, stage, "error", `Claude crashed: ${(e as Error).message}`);
      throw e;
    } finally {
      queue.close();
      this.active.delete(key);
      this.markSide(key, stage, false);
      // Only the cards this run opened: the orchestrator's (Jira comment proposals, joint-ticket comments, PR approval…) stay.
      this.cancelOwnCards(run);
      const elapsed = Date.now() - runStarted;
      this.touch(key, (t) => {
        t.agent.running = false;
        t.agent.stage = undefined;
        t.agent.usage = { ...transcriptUsage(t.agent.sessions ?? []), activeMs: (t.agent.usage?.activeMs ?? 0) + elapsed };
      });
    }

    return { text: lastText, json: extractJson(lastText), sessionId, costUsd: cost, isError };
  }

  private handleMessage(key: string, stage: StageId | "chat", msg: SDKMessage) {
    const sub = "parent_tool_use_id" in msg && msg.parent_tool_use_id ? "↳ " : "";
    switch (msg.type) {
      case "assistant": {
        for (const block of msg.message.content) {
          if (block.type === "text" && block.text.trim()) {
            this.store.log(key, stage, "assistant", `${sub}${block.text}`);
          } else if (block.type === "tool_use") {
            const input = (block.input ?? {}) as Record<string, unknown>;
            this.store.log(key, stage, "tool_use", `${sub}${describeToolInput(block.name, input)}`, block.name);
          }
        }
        if (msg.error) this.store.log(key, stage, "error", `API error: ${msg.error}`);
        break;
      }
      case "user": {
        const content = msg.message.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === "tool_result") {
              const text = toolResultText(block.content);
              this.store.log(key, stage, block.is_error ? "error" : "tool_result", `${sub}${text.slice(0, 2500)}`);
            }
          }
        }
        break;
      }
      case "system":
        if (msg.subtype === "init") {
          this.store.log(key, stage, "system", `Session ${msg.session_id} · ${msg.model} · ${msg.cwd}`);
        }
        break;
      case "result":
        this.store.log(
          key,
          stage,
          msg.subtype === "success" && !msg.is_error ? "result" : "error",
          `${msg.subtype === "success" ? "Turn finished" : `Stopped (${msg.subtype})`} · ${(msg.duration_ms / 1000).toFixed(0)}s · ${msg.num_turns} turn(s)`,
        );
        break;
      default:
        break;
    }
  }
}
