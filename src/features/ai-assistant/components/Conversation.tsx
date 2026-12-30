"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { AlertTriangle, ArrowDown, ArrowUp, Check, Copy, Download, Loader2, Pencil, RotateCcw, Sparkles, Square, SquareSlash, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { MAX_STEPS } from "@/lib/ai/chatTypes";
import { runTitle, runTyped, skillRun, skillsTyped, type Skill, type SkillRun } from "@/lib/ai/skills/skill";
import { hasRoomFor, type StatementFile } from "@/lib/ai/statement";
import { toast } from "sonner";
import Link from "next/link";
import { mayPrepareChanges, SKILLS_HREF, useAssistantStore } from "../store";
import { answerText, downloadText, fileName } from "../lib/exports";
import { followUps } from "../lib/followUps";
import { visualText, visualsOf, withoutDrawnRows } from "../lib/visuals";
import { PREPARE_TOOL } from "@/lib/ai/changes/tools";
import { changeOf, checkFigures, filesOf, isLookup, lookupName, lookupsOf, skillOf, stepFollows, textOf, type AssistantMessage, type AssistantSession } from "../lib/session";
import { Answer } from "./Answer";
import { AttachButton, FileChip, takeFile } from "./AttachedFile";
import { Visual } from "./ResultView";
import { SKILL_MENU, SkillMenu, skillOptionId, SkillQuestion } from "./SkillMenu";
import { Source } from "./Sources";

/** Sources that open beside the conversation: which one is open, and what opens or closes it. */
export type SourceView = { openId: string | null; onOpen: (toolCallId: string) => void };

/** A failure to show: the route answers with JSON, a stream with plain text. */
function errorText(error: Error): string {
  try { return (JSON.parse(error.message) as { error?: string }).error ?? "The question could not be sent."; } catch { /* plain text */ }
  return /fetch|network/i.test(error.message) ? "Bench could not be reached. Check your connection and try again." : error.message;
}

function usageText({ metadata }: AssistantMessage): string | null {
  if (!metadata?.model) return null;
  const tokens = metadata.inputTokens + metadata.outputTokens;
  return [metadata.model.split("/").at(-1), tokens ? `${tokens.toLocaleString("en-US")} tokens${metadata.cachedTokens ? ` (${metadata.cachedTokens.toLocaleString("en-US")} at a lower price)` : ""}` : null, typeof metadata.cost === "number" ? `$${metadata.cost.toFixed(metadata.cost < 0.01 ? 4 : 2)}` : null].filter(Boolean).join(" · ");
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(timer); }, [copied]);
  return <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {}); }}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? "Copied" : "Copy"}</Button>;
}

/** As tall as what is typed in it, from one line up to about ten. */
function GrowingField({ value, className, ...props }: React.ComponentProps<typeof Textarea> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { const el = ref.current; if (!el) return; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 200)}px`; }, [value]);
  return <Textarea ref={ref} rows={1} maxLength={4000} value={value} className={cn("resize-none border-0 bg-transparent px-3 pt-2.5 pb-1 text-[13px] focus-visible:ring-0", className)} {...props} />;
}
/** As wide as a chart or a table can use. What is written stays narrower, so its lines are easy to read. */
const COLUMN = "max-w-[60rem]";
/** What a row of a new conversation holds, above it. */
const StartLabel = ({ children }: { children: string }) => <h2 className="w-full pb-0.5 text-center text-xs font-medium text-muted-foreground">{children}</h2>;

/** Of Bench's skills, those a new conversation offers. */
const FIRST_SKILLS = ["monthly-review", "can-i-afford", "subscription-audit", "plan-next-month", "tidy-up"];
/** Asked when a file is sent without words. */
const FILE_QUESTION = "What is missing in Actual from this statement?";
/** What can be done with a message comes up when the mouse is over it or a key reaches it, and stays where there is no mouse. `shown` for the newest answer. */
const actionsClass = (shown: boolean) => cn("transition-opacity motion-reduce:transition-none", !shown && "opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 pointer-coarse:opacity-100");
const FIELD_BOX = "rounded-2xl border border-input bg-background transition-colors focus-within:border-blue-300 focus-within:ring-2 focus-within:ring-blue-500/15 dark:focus-within:border-blue-400/70 dark:focus-within:ring-blue-400/20";
const sends = (e: React.KeyboardEvent) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing;

/** What was asked. The last question can be put in other words, in its own place. */
function Question({ text, files, large, onEdit, save, skill }: { text: string; /** The skill it ran. */ skill?: SkillRun; large?: boolean; files: StatementFile[]; onEdit?: (text: string) => void; /** Keeps it among the questions to start with, or takes it out. */ save?: { on: boolean; toggle: () => void } }) {
  const [draft, setDraft] = useState<string | null>(null);
  const send = () => { const next = draft?.trim(); if (!next || !onEdit) return; setDraft(null); onEdit(next); };
  if (draft !== null && onEdit) return (
    <form className={FIELD_BOX} onSubmit={(e) => { e.preventDefault(); send(); }}>
      <GrowingField autoFocus aria-label="Edit your question" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (sends(e)) { e.preventDefault(); send(); } else if (e.key === "Escape") { e.stopPropagation(); setDraft(null); } }} />
      <div className="flex items-center justify-end gap-2 p-2">
        <p className="mr-auto pl-1 text-[11px] text-muted-foreground">The answer below is replaced.</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!draft.trim()}>Ask</Button>
      </div>
    </form>
  );
  return (
    <div className="group/message flex flex-col items-end gap-1">
      {files.map((f) => <FileChip key={f.name} file={f} />)}
      {skill ? <SkillQuestion text={text} skill={skill} large={large} /> : <div className={cn("w-fit max-w-[85%] rounded-2xl bg-muted px-3.5 py-2 break-words whitespace-pre-wrap", large ? "text-sm" : "text-[13px]")}>{text}</div>}
      {(save || onEdit) && <div className={cn("flex gap-1", actionsClass(false))}>
      {save && <Button variant="ghost" size="xs" className="text-muted-foreground" aria-pressed={save.on} title={save.on ? "Take it out of your saved questions" : "Keep it among the questions a new conversation starts with"} onClick={save.toggle}><Star aria-hidden className={cn(save.on && "fill-current")} />{save.on ? "Saved" : "Save"}</Button>}
      {onEdit && <Button variant="ghost" size="xs" className="text-muted-foreground" title="Change this question and ask it again" onClick={() => setDraft(text)}><Pencil aria-hidden />Edit</Button>}
      </div>}
    </div>
  );
}

type RenderChange = (id: string) => React.ReactNode;

function AssistantTurn({ message, active, newest, large, unmatched, sources, onAgain, onSave, onKeep, renderChange }: { /** Makes a skill of what was just done. */ onKeep?: () => void; /** Saves this answer and its question as a file. */ onSave?: () => void; renderChange?: RenderChange; sources?: SourceView; message: AssistantMessage; active: boolean; /** Its actions are always shown. */ newest: boolean; /** On the full page. */ large?: boolean; unmatched: string[] | undefined; /** Asks the same question again; only for the last one. */ onAgain?: () => void }) {
  const all = lookupsOf(message), changes = all.flatMap((p) => changeOf(p) ?? []);
  // A prepared change is shown as itself, and reading how to prepare one is nobody's source.
  const lookups = all.filter((p) => !changeOf(p) && !(lookupName(p) === PREPARE_TOOL && p.state === "output-available"));
  const written = textOf(message);
  const usage = usageText(message);
  // Drawn once there is something to read above it, so the page does not jump while the answer is still being looked up.
  const visuals = !active || written ? visualsOf(message) : [];
  const text = withoutDrawnRows(written, visuals, active);
  const steps = message.parts.filter((p) => p.type === "step-start").length;
  return (
    <div className="group/message space-y-3">
      {text && <Answer text={text} large={large} />}
      {visuals.map((v) => <Visual key={v.id} result={v.result} withTotals={v.withTotals} withKept={v.withKept} />)}
      {(!active || written) && renderChange && changes.map((id) => <div key={id}>{renderChange(id)}</div>)}
      {!active && unmatched && (
        <p role="note" className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-xs">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
          <span><span className="font-medium tabular-nums">{unmatched.join(", ")}</span> {unmatched.length === 1 ? "was" : "were"} not found in the data that was looked up. Check before relying on {unmatched.length === 1 ? "it" : "them"}.</span>
        </p>
      )}
      {!active && !all.length && text && <p className="text-xs text-muted-foreground">Nothing was looked up in your budget for this answer.</p>}
      {!active && message.metadata?.cutShort && <p role="note" className="text-xs text-muted-foreground">The model reached its limit on length, so this answer is not complete. Ask again, or ask for less at once.</p>}
      {!active && steps >= MAX_STEPS && <p className="text-xs text-muted-foreground">This answer reached the limit of {MAX_STEPS} steps, so it may be incomplete.</p>}
      {lookups.length > 0 && (
        <div className="flex flex-wrap items-start gap-1.5">
          {!active && lookups.some((p) => p.state === "output-available") && <p className="py-1.5 text-[11px] text-muted-foreground">Sources</p>}
          {lookups.map((part, i) => <Source key={part.toolCallId} part={part} view={sources} active={active} corrected={part.state === "output-error" && lookups.slice(i + 1).some((l) => l.state === "output-available" && lookupName(l) === lookupName(part))} />)}
        </div>
      )}
      {!active && (text || onAgain) && (
        <div className={cn("-ml-1.5 flex flex-wrap items-center gap-x-1 gap-y-0.5", actionsClass(newest))}>
          {text && <CopyButton text={[text, ...visuals.map(visualText)].join("\n\n")} />}
          {text && onSave && <Button variant="ghost" size="xs" className="text-muted-foreground" title="Save this question and answer as a Markdown file" onClick={onSave}><Download aria-hidden />Export answer</Button>}
          {onAgain && <Button variant="ghost" size="xs" className="text-muted-foreground" title="Ask this again, with the model chosen below" onClick={onAgain}><RotateCcw aria-hidden />Ask again</Button>}
          {text && onKeep && <Button variant="ghost" size="xs" className="text-muted-foreground" title="The assistant writes a skill that does this again. You check it before it is kept." onClick={onKeep}><Sparkles aria-hidden />Make a skill</Button>}
          {usage && <p className="ml-auto pl-1.5 text-[11px] text-muted-foreground tabular-nums">{usage}</p>}
        </div>
      )}
    </div>
  );
}

export function Conversation({ session, blocked, notice, ideas, saved, skills = [], connection, picker, sources, onPage = false, onAsked, renderChange }: { /** Draws a change the assistant prepared, with the buttons to decide on it. */ renderChange?: RenderChange; /** On the full page: a new conversation starts in the middle, ready to type. */ onPage?: boolean; /** A question was sent. */ onAsked?: () => void; /** Picks the model, beside the question. */ picker?: React.ReactNode; sources?: SourceView; /** The open budget. */ connection?: ConnectionInstance | null; /** Whether a question is saved, and what changes that; nothing when it cannot be. */ saved?: (question: string) => { on: boolean; toggle: () => void } | undefined; /** Questions to start with. */ ideas: string[]; /** What can be run with / in the question box. */ skills?: readonly Skill[]; session: AssistantSession; /** Why a question cannot be asked yet; the composer is off while set. */ blocked: React.ReactNode | null; notice?: string | null }) {
  const { messages, status, error } = useChat({ chat: session.chat });
  const { draft, setDraft, toRun, setToRun, file, setFile } = useAssistantStore();
  const [stopped, setStopped] = useState(session.wasStopped);
  /** Goes up with every file picked, sent or taken away. */
  const reading = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  /** When somebody last touched the list: only then is a scroll away from the newest their own. */
  const touchedRef = useRef(0);
  /** A button is held down on it, such as on the bar beside it. Its release is not always told, so a move without a button ends it too. */
  const heldRef = useRef(false);
  const fieldRef = useRef<HTMLDivElement>(null);
  /** The newest is well out of sight. */
  const [behind, setBehind] = useState(false);
  const last = messages[messages.length - 1];
  // Between two steps the chat reports "ready" while a lookup is still running.
  const busy = !stopped && !error && (status === "submitted" || status === "streaming" || (last?.role === "assistant" && stepFollows(last) && session.isRunning(last.id)));
  const unmatched = useMemo(() => (busy ? new Map<string, string[]>() : checkFigures(messages)), [busy, messages]);

  // While a command is typed, the skills it can mean. Escape puts the list away until something else is typed.
  const [at, setAt] = useState(0), [putAway, setPutAway] = useState<string | null>(null);
  const offered = blocked || putAway === draft ? null : skillsTyped(skills, draft), active = Math.min(at, (offered?.length ?? 1) - 1);
  const typed = runTyped(skills, draft);

  const next = useMemo(() => (busy || error || blocked || stopped ? [] : followUps(messages)), [busy, error, blocked, stopped, messages]);

  const follow = useCallback(() => {
    const list = listRef.current;
    if (!list || !followRef.current) return;
    // To the newest, but never past the question: a tall chart must not push the start of its answer out of sight.
    const question = [...list.querySelectorAll<HTMLElement>("[data-question]")].at(-1);
    const top = question ? question.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - 12 : Infinity;
    list.scrollTop = Math.min(list.scrollHeight, top);
  }, []);
  useEffect(follow, [follow, messages, busy, error, next]);
  // A chart or a prepared change takes its height a moment after the text, also after the last word.
  useEffect(() => {
    if (!busy || !contentRef.current) return;
    const sizes = new ResizeObserver(follow);
    sizes.observe(contentRef.current);
    return () => { setTimeout(() => sizes.disconnect(), 1500); };
  }, [busy, follow]);

  // Ready to type, where there is a keyboard: on a phone this would cover half of the page.
  const ready = onPage && !blocked;
  useEffect(() => { if (ready && window.matchMedia("(pointer: fine)").matches) fieldRef.current?.querySelector("textarea")?.focus({ preventScroll: true }); }, [ready]);

  const touched = () => { touchedRef.current = performance.now(); };
  const released = () => { if (heldRef.current) touched(); heldRef.current = false; };
  const toLatest = () => { const list = listRef.current; if (!list) return; followRef.current = true; list.scrollTo({ top: list.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); };
  /** A command that needs something more is not sent: true when that was said. */
  const lacks = (run: ReturnType<typeof runTyped>) => { if (!run?.skill.input?.needed || run.input) return false; toast.info(`${run.skill.title} Add after the command: ${run.skill.input.label}`); return true; };
  function change(messageId: string, text: string) {
    const run = runTyped(skills, text);
    if (busy || blocked || lacks(run)) return;
    setStopped(false); followRef.current = true;
    void session.edit(messageId, run ? runTitle(run.skill, run.input) : text, run ? skillRun(run.skill, run.input) : undefined);
  }
  function again() { if (busy || blocked) return; setStopped(false); followRef.current = true; void session.retry(); }
  async function attach(picked: File) {
    const openBudget = () => useAssistantStore.getState().connectionId, budget = openBudget(), mine = (reading.current += 1), read = await takeFile(picked);
    // Another file may have been picked meanwhile, the question sent, or another budget opened: then it does not belong there.
    if (read && mine === reading.current && openBudget() === budget) setFile(read);
  }
  function type(text: string) { setDraft(text); setAt(0); setPutAway(null); }
  /** Runs a skill at once, or waits for what it asks for. */
  function pick(skill: Skill) { if (skill.input || busy) { type(`/${skill.name} `); fieldRef.current?.querySelector("textarea")?.focus(); } else ask(`/${skill.name}`); }
  /** Keys that belong to the list of skills while it is open. */
  function choose(e: React.KeyboardEvent): boolean {
    if (!offered?.length || e.nativeEvent.isComposing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((active + (e.key === "ArrowDown" ? 1 : offered.length - 1)) % offered.length);
    else if (e.key === "Tab" && !e.shiftKey) type(`/${offered[active].name} `);
    else if (e.key === "Escape") { e.stopPropagation(); setPutAway(draft); }
    else if (e.key === "Enter" && !e.shiftKey) pick(offered[active]);
    else return false;
    e.preventDefault();
    return true;
  }
  function ask(text: string) {
    const run = runTyped(skills, text), question = run ? runTitle(run.skill, run.input) : text.trim() || (file ? FILE_QUESTION : "");
    if (!question || busy || blocked) return;
    if (lacks(run)) return;
    if (file && !hasRoomFor(messages, file)) { toast.error("This conversation is too long to keep another file. Start a new one and attach it there."); return; }
    reading.current += 1; type(""); setFile(null); setStopped(false); followRef.current = true;
    void session.ask(question, file, run ? skillRun(run.skill, run.input) : undefined);
    onAsked?.();
  }

  // Chosen on the page of skills. It waits for the new conversation, and where nothing can be asked yet it is left in the box.
  const runNow = useEffectEvent((typed: string) => {
    if (!onPage || messages.length || !runTyped(skills, typed)) return;
    setToRun("");
    if (blocked) type(typed); else ask(typed);
  });
  useEffect(() => { if (!toRun) return; const soon = setTimeout(() => runNow(toRun)); return () => clearTimeout(soon); }, [toRun, skills, session]);

  const empty = messages.length === 0, centred = empty && onPage && !blocked;
  const lastQuestion = messages.findLast((m) => m.role === "user")?.id;
  const caution = <p className="text-center text-[11px] text-muted-foreground">AI can make mistakes. Check the sources before you act.</p>;
  /** Skills to begin with: the user's own first. */
  const first = skills.filter((s) => s.on && !s.builtIn).concat(skills.filter((s) => s.on && s.builtIn && FIRST_SKILLS.includes(s.name))).slice(0, 5);
  const skillStarters = first.length > 0 && <div role="group" aria-label="Skills" className="flex flex-wrap items-center justify-center gap-1.5"><StartLabel>Skills</StartLabel>{first.map((s) => <Button key={s.name} variant="secondary" size="sm" className="h-auto min-h-7 max-w-full rounded-full px-3 py-1 text-xs font-normal" title={s.description} onClick={() => pick(s)}><SquareSlash className="text-muted-foreground" aria-hidden />{s.title}</Button>)}<Link href={SKILLS_HREF} className="px-2 text-xs text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">All skills</Link></div>;
  const starters = <div role="group" aria-label="Questions" className={cn("flex flex-wrap gap-1.5", centred ? "items-center justify-center" : "flex-col items-start")}>{centred && ideas.length > 0 && <StartLabel>Questions</StartLabel>}{ideas.map((idea) => <Button key={idea} variant="outline" size="sm" className="h-auto min-h-7 max-w-full rounded-full px-3 py-1 text-left text-xs font-normal whitespace-normal" onClick={() => ask(idea)}>{idea}</Button>)}</div>;

  return (
    <div className={cn("relative flex min-h-0 flex-1 flex-col", centred && "overflow-y-auto [justify-content:safe_center] py-6")}>
      <div className={cn("relative flex min-h-0 flex-col", centred ? "shrink-0" : "flex-1")}>
      <div ref={listRef} className={cn("min-h-0 flex-1 px-3 pt-4", centred ? "pb-4" : "overflow-y-auto pb-8 [scrollbar-gutter:stable_both-edges]")} onWheel={touched} onTouchMove={touched} onKeyDown={touched} onPointerDown={() => { heldRef.current = true; touched(); }} onPointerUp={released} onPointerCancel={released} onPointerMove={(e) => { if (!e.buttons) released(); }} onScroll={(e) => { const el = e.currentTarget, left = el.scrollHeight - el.scrollTop - el.clientHeight; if (left < 60) followRef.current = true; else if (heldRef.current || performance.now() - touchedRef.current < 1000) followRef.current = false; setBehind(left > 240); }}>
        <div ref={contentRef} className={cn("mx-auto space-y-3", COLUMN)}>
        {blocked}
        {!blocked && empty && (
          <div className={cn("space-y-3", centred && "text-center")}>
            {centred && <h2 className="text-xl font-semibold">What would you like to know?</h2>}
            <p className={cn("text-[13px]", centred && "text-balance text-muted-foreground")}>Ask about the budget that is open. The assistant looks things up, shows what each answer is based on, and can prepare changes for you to apply.</p>
            {!centred && starters}
          </div>
        )}
        {messages.map((m) => m.role === "user"
          ? <div key={m.id} data-question className="not-first:pt-4"><Question large={onPage} files={filesOf(m)} text={textOf(m)} skill={skillOf(m)} onEdit={m.id === lastQuestion && !skillOf(m) && !busy && !blocked ? (text) => change(m.id, text) : undefined} save={skillOf(m) ? undefined : saved?.(textOf(m))} /></div>
          : <AssistantTurn key={m.id} message={m} active={busy && m === last} newest={m === last} large={onPage} unmatched={unmatched.get(m.id)} sources={sources} renderChange={renderChange} onSave={connection ? () => { const today = localToday(), asked = messages.slice(0, messages.indexOf(m)).findLast((q) => q.role === "user"); downloadText(fileName(asked ? textOf(asked) : "answer", today, "md"), answerText(connection.label, today, messages, m.id)); } : undefined} onKeep={m === last && !busy && skillOf(messages.findLast((q) => q.role === "user") ?? m)?.name !== "skill-creator" && !blocked && !error && skills.some((s) => s.on && s.name === "skill-creator") && mayPrepareChanges() ? () => ask("/skill-creator one that does what you just did") : undefined} onAgain={m === last && !busy && !blocked && !error ? again : undefined} />)}
        {next.length > 0 && <div role="group" aria-label="Next questions" className="flex flex-wrap gap-1.5">{next.map((q) => <Button key={q} variant="outline" size="sm" className="h-auto min-h-7 max-w-full rounded-full px-3 py-1 text-left text-xs font-normal whitespace-normal" onClick={() => ask(q)}>{q}</Button>)}</div>}
        {busy && !(last?.role === "assistant" && last.parts.some((p) => isLookup(p) || p.type === "text")) && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Thinking…</p>}
        {stopped && !busy && <p className="text-xs text-muted-foreground">Stopped. The answer above may be incomplete.</p>}
        {!busy && !stopped && !error && !blocked && last?.role === "user" && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <p>This question was not answered: the page was closed too early, or another tab is still at it.</p>
            <Button variant="outline" size="xs" onClick={again}>Ask it again</Button>
          </div>
        )}
        {error && !stopped && (
          <div role="alert" className="space-y-2 rounded-md bg-destructive/10 px-3 py-2 text-xs">
            <p>{errorText(error)}</p>
            {!blocked && <Button variant="outline" size="xs" onClick={again}>Try again</Button>}
          </div>
        )}
        </div>
      </div>
      {/* What is scrolled fades out above the question box instead of being cut off by it. */}
      {!centred && <div aria-hidden className="pointer-events-none absolute inset-x-3 bottom-0 mx-auto h-6 max-w-[60rem] bg-linear-to-t from-background to-transparent" />}
      {behind && !empty && <Button variant="outline" size="sm" className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-background shadow-md" onClick={toLatest}><ArrowDown aria-hidden />Jump to latest</Button>}
      </div>
      <p className="sr-only" role="status">{busy ? "The assistant is working" : messages.length && last?.role === "assistant" ? "The answer is ready" : ""}</p>
      <form className={cn("shrink-0 px-3 pt-1 pb-3", /* The same room at both sides as the list above, so the two line up. */ !centred && "overflow-hidden [scrollbar-gutter:stable_both-edges]")} onSubmit={(e) => { e.preventDefault(); ask(draft); }} onDragOver={(e) => { if (!blocked && e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={(e) => { const dropped = e.dataTransfer.files[0]; if (!dropped || blocked) return; e.preventDefault(); void attach(dropped); }}>
        <div className={cn("mx-auto space-y-1.5", COLUMN)}>
          {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
          {offered && <SkillMenu skills={offered} active={active} onPick={pick} onPoint={setAt} />}
          <div ref={fieldRef} className={FIELD_BOX}>
          {file && <div className="px-2 pt-2"><FileChip file={file} onRemove={() => { reading.current += 1; setFile(null); }} /></div>}
          <GrowingField aria-label="Your question" placeholder={file ? FILE_QUESTION : `${empty ? "Ask about your budget" : "Ask another question"}${skills.some((s) => s.on) ? ", or type / for a skill" : ""}`} aria-autocomplete="list" aria-controls={offered?.length ? SKILL_MENU : undefined} aria-activedescendant={offered?.length ? skillOptionId(offered[active].name) : undefined} value={draft} disabled={!!blocked} onChange={(e) => type(e.target.value)} onKeyDown={(e) => { if (choose(e)) return; if (sends(e)) { e.preventDefault(); ask(draft); } }} />
          {typed && !offered && <p className="px-3 pb-1 text-left text-xs text-muted-foreground"><span className="font-medium text-foreground">{typed.skill.title}</span>{typed.skill.input ? ` ${typed.skill.input.label}${typed.skill.input.needed ? "" : " (optional)"}` : " Add anything it should know, or just send it."}</p>}
          <div className="flex items-center justify-between gap-2 p-2 pt-1">
            <div className="flex min-w-0 flex-1 items-center gap-1"><AttachButton disabled={!!blocked} onPick={(picked) => void attach(picked)} />{skills.some((s) => s.on) && <Button type="button" variant="ghost" size="icon" className="shrink-0 rounded-full text-muted-foreground" aria-label="Skills" title="Skills" disabled={!!blocked || (!!draft && !offered)} onClick={() => { type(offered ? "" : "/"); fieldRef.current?.querySelector("textarea")?.focus(); }}><SquareSlash className="h-4 w-4" aria-hidden /></Button>}{picker}</div>
            {busy
              ? <Button type="button" size="icon" variant="outline" className="rounded-full" aria-label="Stop" title="Stop" onClick={() => { setStopped(true); session.stop(); }}><Square className="h-3.5 w-3.5" /></Button>
              : <Button type="submit" size="icon" className="rounded-full" aria-label="Ask" title="Ask" disabled={!(draft.trim() || file) || !!blocked}><ArrowUp className="h-4 w-4" /></Button>}
          </div>
          </div>
          {!centred && caution}
        </div>
      </form>
      {centred && <div className="shrink-0 px-3"><div className={cn("mx-auto space-y-4", COLUMN)}>{skillStarters}{starters}{caution}</div></div>}
    </div>
  );
}
