"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Check, CheckCheck, ChevronDown, ExternalLink, HelpCircle, ShieldAlert, Signpost, Sparkles, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { commentStyleProblems } from "@/lib/comment-style";
import { jiraBrowseUrl, useProject } from "@/lib/use-project";
import type { AgentQuestion, Interaction, InteractionResolution } from "@/lib/types";
import { STAGE_LABELS } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useLive } from "./live-provider";
import { MentionPicker } from "./mention-picker";
import { Sq } from "./status";

function Code({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <pre className={cn("max-h-72 overflow-auto border border-hr-line bg-hr-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all", className)}>
      {children}
    </pre>
  );
}

function ToolInput({ tool, input }: { tool?: string; input: unknown }) {
  const i = (input ?? {}) as Record<string, unknown>;
  if (tool === "Bash")
    return (
      <div className="space-y-2">
        {typeof i.description === "string" && <p className="text-sm text-hr-ink-3">{i.description}</p>}
        <Code className="border-hr-obsidian bg-hr-obsidian text-[#c7beb2]">$ {String(i.command ?? "")}</Code>
      </div>
    );
  if (tool === "Edit")
    return (
      <div className="space-y-2">
        <p className="font-mono text-xs">{String(i.file_path ?? "")}</p>
        <Code className="border-hr-alert/30 bg-hr-alert/5">{String(i.old_string ?? "").split("\n").map((l) => `- ${l}`).join("\n")}</Code>
        <Code className="border-hr-success/30 bg-hr-success/5">{String(i.new_string ?? "").split("\n").map((l) => `+ ${l}`).join("\n")}</Code>
      </div>
    );
  if (tool === "Write")
    return (
      <div className="space-y-2">
        <p className="font-mono text-xs">{String(i.file_path ?? "")}</p>
        <Code>{String(i.content ?? "").slice(0, 4000)}</Code>
      </div>
    );
  if (tool === "WebFetch")
    return (
      <div className="space-y-1 text-sm">
        <p className="font-mono text-xs break-all">{String(i.url ?? "")}</p>
        {typeof i.prompt === "string" && <p className="text-hr-ink-3">{i.prompt}</p>}
      </div>
    );
  return <Code>{JSON.stringify(input, null, 2)}</Code>;
}

function QuestionForm({ questions, onSubmit, busy }: { questions: AgentQuestion[]; onSubmit: (answers: Record<string, string>, notes?: string) => void; busy: boolean }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");

  const answerFor = (q: AgentQuestion) => {
    const sel = (picked[q.question] ?? []).filter((x) => x !== "__other");
    if ((picked[q.question] ?? []).includes("__other") && other[q.question]?.trim()) sel.push(other[q.question].trim());
    return sel.join(", ");
  };
  const complete = questions.every((q) => answerFor(q));

  return (
    <div className="space-y-6">
      {questions.map((q) => {
        const sel = picked[q.question] ?? [];
        const toggle = (label: string) =>
          setPicked((p) => ({
            ...p,
            [q.question]: q.multiSelect ? (sel.includes(label) ? sel.filter((x) => x !== label) : [...sel, label]) : [label],
          }));
        const options = [...q.options, { label: "__other", description: "Write your own answer" }];
        return (
          <div key={q.question} className="space-y-3">
            <div className="flex items-start gap-2">
              {q.header && <Badge variant="secondary">{q.header}</Badge>}
              <p className="text-sm font-medium">{q.question}</p>
            </div>
            {q.multiSelect ? (
              <div className="grid gap-2">
                {options.map((o) => (
                  <label key={o.label} className={cn("flex cursor-pointer items-start gap-3 border border-hr-line p-3 transition-colors duration-500 ease-hr-soft hover:bg-hr-highlight", sel.includes(o.label) && "border-hr-ink-strong bg-hr-highlight")}>
                    <Checkbox checked={sel.includes(o.label)} onCheckedChange={() => toggle(o.label)} className="mt-0.5" />
                    <OptionBody o={o} />
                  </label>
                ))}
              </div>
            ) : (
              <RadioGroup value={sel[0] ?? ""} onValueChange={toggle} className="grid gap-2">
                {options.map((o) => (
                  <label key={o.label} className={cn("flex cursor-pointer items-start gap-3 border border-hr-line p-3 transition-colors duration-500 ease-hr-soft hover:bg-hr-highlight", sel.includes(o.label) && "border-hr-ink-strong bg-hr-highlight")}>
                    <RadioGroupItem value={o.label} className="mt-0.5" />
                    <OptionBody o={o} />
                  </label>
                ))}
              </RadioGroup>
            )}
            {sel.includes("__other") && (
              <Input autoFocus placeholder="Your answer" value={other[q.question] ?? ""} onChange={(e) => setOther((p) => ({ ...p, [q.question]: e.target.value }))} />
            )}
          </div>
        );
      })}
      <div className="space-y-1.5">
        <Label className="text-xs text-hr-ink-3">Extra notes for Claude (optional)</Label>
        <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      <Button disabled={!complete || busy} onClick={() => onSubmit(Object.fromEntries(questions.map((q) => [q.question, answerFor(q)])), notes.trim() || undefined)}>
        <Check className="size-4" /> Send answer
      </Button>
    </div>
  );
}

function OptionBody({ o }: { o: { label: string; description?: string; preview?: string } }) {
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <p className="text-sm font-medium">{o.label === "__other" ? "Other…" : o.label}</p>
      {o.description && <p className="text-xs text-hr-ink-3">{o.description}</p>}
      {o.preview && <Code className="mt-2 max-h-48">{o.preview}</Code>}
    </div>
  );
}

const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

const KIND_META = {
  permission: { icon: ShieldAlert, label: "Approval", cls: "shadow-[inset_2px_0_0_var(--hr-rust)]" },
  question: { icon: HelpCircle, label: "Question from Claude", cls: "shadow-[inset_2px_0_0_var(--hr-ink-strong)]" },
  decision: { icon: Signpost, label: "Decision", cls: "shadow-[inset_2px_0_0_var(--hr-concrete)]" },
} as const;

/** `collapsible`: starts as a one-line row (kind, ticket, title); click it to open the full card. */
export function InteractionCard({ interaction: i, showTicket, collapsible }: { interaction: Interaction; showTicket?: boolean; collapsible?: boolean }) {
  const { upsertInteraction, setAutoAllowAll, tickets, triage } = useLive();
  const project = useProject();
  const [open, setOpen] = useState(!collapsible);
  const [busy, setBusy] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  // Jira comment cards: the comment as edited here, and what to ask Claude to change.
  const [comment, setComment] = useState(i.jiraComment?.text ?? "");
  // Who the comment tags: proposed by the server, changeable here (anyone in Jira).
  const [mentions, setMentions] = useState<string[] | undefined>(i.jiraComment?.mentions);
  // Decision cards with an editable text (e.g. a memory note): sent back with the choice.
  const [draft, setDraft] = useState(i.editable?.text ?? "");
  const [instruction, setInstruction] = useState("");
  // Files that go with the comment (uploaded to Jira when it is posted).
  const [files, setFiles] = useState<Set<string>>(() => new Set(i.jiraComment?.files?.filter((f) => f.selected).map((f) => f.path)));
  const promisesFiles = /\badjunt|\battach/i.test(comment);
  const problems = i.jiraComment ? commentStyleProblems(comment, project.comments) : [];
  const fileProblem =
    i.jiraComment?.files && promisesFiles && files.size === 0 ? "the comment says files are attached, but none is ticked below — tick them or edit the text" : undefined;
  const editable = i.jiraComment?.editable !== false;
  const meta = KIND_META[i.kind];
  const pending = i.status === "pending";
  const expanded = pending && open;
  const triageKey = i.ticketKey.startsWith("triage-") ? i.ticketKey.slice(7) : undefined;
  const jiraTitle = showTicket
    ? triageKey
      ? triage.find((x) => x.key === triageKey)?.summary
      : tickets.find((x) => x.key === i.ticketKey)?.jira?.summary
    : undefined;

  // The Jira issue this card is about: the one the comment goes to, else the ticket itself.
  const jiraIssue = i.jiraComment?.issue ?? i.ticketKey;
  const jiraUrl = JIRA_KEY.test(jiraIssue) ? jiraBrowseUrl(project.jiraBaseUrl, jiraIssue) : undefined;
  // "Post" options of a comment card ("post", "post_done"…): one button each.
  const postOptions = i.kind === "decision" ? (i.options ?? []).filter((o) => o.id === "post" || o.id.startsWith("post_")) : [];

  const postComment = (optionId = "post") => {
    const text = editable ? comment.trim() : undefined;
    void send(i.kind === "decision" ? { kind: "decision", optionId, text, files: i.jiraComment?.files ? [...files] : undefined, mentions } : { kind: "permission", decision: "allow", text });
  };
  const reviseComment = () => {
    const text = editable ? comment.trim() : undefined;
    const ask = instruction.trim();
    void send(i.kind === "decision" ? { kind: "decision", optionId: "revise", note: ask, text, mentions } : { kind: "permission", decision: "deny", revise: true, message: ask, text });
    toast.message("Claude is revising the comment — it comes back here for approval");
  };

  const send = async (r: InteractionResolution) => {
    setBusy(true);
    try {
      const { interaction } = await api.resolve(i.id, r);
      upsertInteraction(interaction);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={cn("gap-5", pending ? cn(meta.cls, "border-hr-line-strong") : "opacity-70", collapsible && !open && "gap-0 py-3.5")}>
      <CardHeader className="gap-1.5">
        {/* Only this top row toggles the card; the title and description below stay selectable text. */}
        <div
          className={cn("flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3", collapsible && "cursor-pointer select-none")}
          onClick={
            collapsible
              ? (e) => {
                  // Links and buttons inside the header keep their own click.
                  if ((e.target as HTMLElement).closest("a, button")) return;
                  setOpen((o) => !o);
                }
              : undefined
          }
        >
          {pending ? <Sq className={i.kind === "permission" ? "" : i.kind === "question" ? "bg-hr-ink-strong" : "bg-hr-concrete"} /> : <meta.icon className="size-3" />}
          <span className="text-hr-ink-strong">{meta.label}</span>
          {showTicket && (
            <Link
              href={i.ticketKey.startsWith("triage-") ? "/triage" : i.ticketKey === "proactive" ? "/proactive" : `/tickets/${i.ticketKey}`}
              className="text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong"
            >
              {i.ticketKey.startsWith("triage-") ? `Triage · ${i.ticketKey.slice(7)}` : i.ticketKey}
            </Link>
          )}
          {jiraUrl && (
            <a
              href={jiraUrl}
              target="_blank"
              rel="noreferrer"
              title={`Open ${jiraIssue} in Jira`}
              className="inline-flex items-center gap-0.5 text-hr-ink-strong underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong"
            >
              {showTicket && jiraIssue === i.ticketKey ? "Jira" : jiraIssue}
              <ExternalLink className="size-3" />
            </a>
          )}
          <span>· {i.stage === "chat" ? "Chat" : STAGE_LABELS[i.stage].title}</span>
          <span>· {formatDistanceToNow(new Date(i.createdAt), { addSuffix: true })}</span>
          {i.toolName && <Badge variant="outline" className="font-mono">{i.toolName}</Badge>}
          {!pending && <Badge variant="secondary">{i.status === "resolved" ? describeResolution(i) : "Closed"}</Badge>}
          {collapsible && (
            <button
              type="button"
              aria-expanded={open}
              aria-label={open ? "Collapse" : "Expand"}
              onClick={() => setOpen((o) => !o)}
              className="ml-auto inline-flex items-center gap-1 text-hr-ink-3 hover:text-hr-ink-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hr-rust"
            >
              {open ? "Hide" : "Open"}
              <ChevronDown className={cn("size-3.5 transition-transform duration-300", open && "rotate-180")} />
            </button>
          )}
        </div>
        {jiraTitle && <p className="truncate text-xs text-hr-ink-3" title={jiraTitle}>{jiraTitle}</p>}
        <CardTitle className={cn("text-[18px] leading-[1.3]", collapsible && !open && "truncate text-[15px]")}>{i.title}</CardTitle>
        {i.description && open && <CardDescription className="whitespace-pre-wrap">{i.description}</CardDescription>}
      </CardHeader>

      {expanded && (
        <CardContent className="space-y-3">
          {i.jiraComment && (
            <div className="space-y-4">
              {mentions && (
                <div className="space-y-1.5">
                  <Label className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                    Mention · {mentions.length ? `@${mentions.join(", @")}` : "nobody ticked (the fallback contact is tagged)"}
                  </Label>
                  <MentionPicker value={mentions} onChange={setMentions} people={i.jiraComment.people} disabled={!pending || busy} />
                </div>
              )}
              <div className="space-y-1.5">
                <Label className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                  Comment{i.jiraComment.issue ? ` on ${i.jiraComment.issue}` : ""}
                  {editable ? " · edit it before posting" : ""}
                </Label>
                {editable ? (
                  <Textarea rows={Math.min(14, Math.max(5, comment.split("\n").length + 2))} value={comment} onChange={(e) => setComment(e.target.value)} className="border-l-2 border-l-hr-rust text-[14px] leading-[1.6]" />
                ) : (
                  <Code>{comment}</Code>
                )}
                {(problems.length > 0 || fileProblem) && (
                  <p className="text-[12px] text-hr-alert" role="alert">
                    Cannot be posted: {[...problems, fileProblem].filter(Boolean).join("; ")}.
                  </p>
                )}
                {comment !== i.jiraComment.text && editable && (
                  <button type="button" onClick={() => setComment(i.jiraComment!.text)} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
                    Undo my edits
                  </button>
                )}
              </div>
              {i.jiraComment.files && i.jiraComment.files.length > 0 && (
                <div className="space-y-1.5">
                  <Label className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">
                    Attach to {i.jiraComment.issue ?? "the ticket"} · {files.size} selected · uploaded to Jira when you post
                  </Label>
                  <ul className="max-h-56 space-y-1 overflow-y-auto border border-hr-line bg-hr-panel p-2">
                    {i.jiraComment.files.map((f) => (
                      <li key={f.path} className="flex items-center gap-2 text-[12px]">
                        <input
                          type="checkbox"
                          className="size-3.5 accent-[var(--hr-rust)]"
                          checked={files.has(f.path)}
                          onChange={(e) =>
                            setFiles((cur) => {
                              const n = new Set(cur);
                              if (e.target.checked) n.add(f.path);
                              else n.delete(f.path);
                              return n;
                            })
                          }
                          aria-label={`Attach ${f.name}`}
                        />
                        <a
                          href={`/api/tickets/${i.ticketKey}/files?path=${encodeURIComponent(f.path)}`}
                          className={cn("min-w-0 flex-1 truncate font-mono underline decoration-hr-line underline-offset-4 hover:decoration-hr-ink-strong", files.has(f.path) ? "text-hr-ink-strong" : "text-hr-ink-3")}
                          title={`Download ${f.path}`}
                        >
                          {f.path}
                        </a>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-hr-ink-3">{f.size ? `${Math.max(1, Math.round(f.size / 1024))} KB` : "?"}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="space-y-1.5">
                <Label className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">Ask Claude to change it</Label>
                <Textarea
                  rows={2}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && instruction.trim()) reviseComment();
                  }}
                  placeholder="e.g. más corto, quita la parte del banco, menciona que ya está desplegado… (⌘↵)"
                />
              </div>
            </div>
          )}
          {i.kind === "permission" && !i.jiraComment && <ToolInput tool={i.toolName} input={i.input} />}
          {i.kind === "question" && i.questions && <QuestionForm questions={i.questions} busy={busy} onSubmit={(answers, notes) => send({ kind: "question", answers, notes })} />}
          {i.kind === "decision" && !i.jiraComment && i.editable && (
            <div className="space-y-1.5">
              <Label className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3">{i.editable.label} · edit it before choosing</Label>
              <Textarea
                rows={Math.min(18, Math.max(6, draft.split("\n").length + 1))}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="border-l-2 border-l-hr-rust font-mono text-[12px] leading-[1.6]"
              />
              {draft !== i.editable.text && (
                <button type="button" onClick={() => setDraft(i.editable!.text)} className="font-mono text-[10px] uppercase tracking-[0.04em] text-hr-ink-3 hover:text-hr-ink-strong">
                  Undo my edits
                </button>
              )}
            </div>
          )}
          {i.kind === "decision" && !i.jiraComment && (
            <Textarea rows={2} placeholder="Optional note (logged with the decision)" value={note} onChange={(e) => setNote(e.target.value)} />
          )}
          {denyOpen && (
            <Textarea autoFocus rows={2} placeholder={i.jiraComment ? "What to change in the comment (optional) — Claude gets it" : "Tell Claude why, or what to do instead (optional)"} value={reason} onChange={(e) => setReason(e.target.value)} />
          )}
        </CardContent>
      )}

      {expanded && i.jiraComment && (
        <CardFooter className="flex flex-wrap gap-2">
          {(postOptions.length ? postOptions : [{ id: "post", label: i.kind === "decision" ? "Post on Jira" : "Approve & post on Jira" }]).map((o, n) => (
            <Button
              key={o.id}
              variant={n === 0 ? "default" : "outline"}
              disabled={busy || problems.length > 0 || Boolean(fileProblem) || !comment.trim()}
              onClick={() => postComment(o.id)}
            >
              <Check className="size-4" /> {o.label}
              {files.size > 0 && i.jiraComment?.files ? ` + ${files.size} file${files.size > 1 ? "s" : ""}` : ""}
            </Button>
          ))}
          <Button variant="secondary" disabled={busy || !instruction.trim()} onClick={reviseComment} title="Claude rewrites it with your instruction and brings it back here">
            <Sparkles className="size-4" /> Revise with Claude
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => (i.kind === "decision" ? send({ kind: "decision", optionId: "skip" }) : send({ kind: "permission", decision: "deny", message: instruction.trim() || undefined }))}
          >
            <X className="size-4" /> {i.kind === "decision" ? "Not now" : "Don't post"}
          </Button>
        </CardFooter>
      )}

      {expanded && i.kind === "permission" && !i.jiraComment && (
        <CardFooter className="flex flex-wrap gap-2">
          {denyOpen ? (
            <>
              <Button variant="destructive" disabled={busy} onClick={() => send({ kind: "permission", decision: "deny", message: reason.trim() || undefined })}>
                <X className="size-4" /> Deny
              </Button>
              <Button variant="ghost" onClick={() => setDenyOpen(false)}>
                Back
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} autoFocus={!i.defaultToNo} onClick={() => send({ kind: "permission", decision: "allow" })}>
                <Check className="size-4" /> {i.jiraComment ? "Approve & post on Jira" : "Allow"}
              </Button>
              {i.canAlwaysAllow && !i.jiraComment && (
                <Button variant="secondary" disabled={busy} onClick={() => send({ kind: "permission", decision: "allow_always" })}>
                  <CheckCheck className="size-4" /> Allow for this session
                </Button>
              )}
              {!i.jiraComment && (
                <Button variant="outline" disabled={busy} onClick={() => setAutoAllowAll(true)} title="Approve this and every future tool call; never ask again">
                  <CheckCheck className="size-4" /> Allow all · never ask
                </Button>
              )}
              <Button variant="ghost" disabled={busy} onClick={() => setDenyOpen(true)}>
                <X className="size-4" /> {i.jiraComment ? "Don't post…" : "Deny…"}
              </Button>
            </>
          )}
        </CardFooter>
      )}

      {expanded && i.kind === "decision" && !i.jiraComment && (
        <CardFooter className="flex flex-wrap gap-2">
          {i.options?.map((o) => (
            <Button
              key={o.id}
              variant={i.recommended ? (o.id === i.recommended ? "default" : "outline") : (o.variant ?? "default")}
              disabled={busy}
              title={o.description}
              onClick={() => send({ kind: "decision", optionId: o.id, note: note.trim() || undefined, text: i.editable ? draft.trim() : undefined })}
            >
              {o.id === i.recommended && <Sparkles className="size-4" />}
              {o.label}
              {o.id === i.recommended && <span className="font-mono text-[9px] uppercase tracking-[0.06em] opacity-70">recommended</span>}
            </Button>
          ))}
        </CardFooter>
      )}
    </Card>
  );
}

function describeResolution(i: Interaction) {
  const r = i.resolution;
  if (!r) return "Resolved";
  if (r.kind === "permission") return r.revise ? "Sent back to Claude" : r.decision === "deny" ? "Denied" : r.decision === "allow_always" ? "Allowed (session)" : "Allowed";
  if (r.kind === "question") return "Answered";
  if (r.optionId === "revise") return "Sent back to Claude";
  return `Chose: ${i.options?.find((o) => o.id === r.optionId)?.label ?? r.optionId}`;
}
