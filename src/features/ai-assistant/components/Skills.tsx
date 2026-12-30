"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, Download, FolderDown, Loader2, Pencil, Play, Plus, Sparkles, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { skillFile } from "@/lib/ai/skills/file";
import { SKILL_GROUPS } from "@/lib/ai/skills/builtIn";
import { PREPARE_TOOL } from "@/lib/ai/changes/tools";
import { isAiToolName } from "@/lib/ai/tools/definitions";
import { TOOL_TITLES } from "@/lib/ai/tools/titles";
import { commandFrom, INPUT_MARK, inputOfSkill, MAX_SKILL_GROUP, MAX_SKILL_INPUT, MAX_SKILL_TEXT, MAX_SKILLS, type Skill, type SkillInput } from "@/lib/ai/skills/skill";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { useAiSkills, useChangeAiSkills } from "../api";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { download, downloadText } from "../lib/exports";
import { readSkillFiles, skillArchive, type ReadSkill } from "../lib/skillFiles";
import type { CatalogueEntry } from "../lib/toolCatalogue";
import { ASSISTANT_HREF, useAssistantStore } from "../store";
import { Answer } from "./Answer";
import { changeTime } from "./ChangeCard";
import { LookupList } from "./LookupList";
import { SkillImport } from "./SkillImport";
import { SplitHandle, useSplit } from "./SplitHandle";

/** What is open in the drawer: a skill to change, or one that is not saved yet, such as a copy or what a file says. */
type Open = { skill: SkillInput; was?: string; from?: "file" };

/** Where a skill without a group stands. */
const OWN = "Your own";
const EMPTY: SkillInput = { name: "", title: "", description: "", text: "", changes: false, auto: true };

/** A name for a copy that is still free. A copy of one of Bench's stands under "Your own" until it is given a group. */
function copyOf(skill: Skill, all: readonly Skill[]): SkillInput {
  for (let n = 1; ; n += 1) {
    const end = n === 1 ? "" : ` ${n}`, name = commandFrom(`my-${skill.name}`.slice(0, 60) + end);
    if (!all.some((s) => s.name === name)) return { ...inputOfSkill(skill), ...(skill.builtIn ? { group: undefined } : {}), name, title: `${skill.title} (my version${end})` };
  }
}

function SkillEditor({ open, groups, pending, error, onSave, onClose }: { open: Open; /** Those there are, to pick from. */ groups: readonly string[]; pending: boolean; error: string | null; onSave: (skill: SkillInput, was?: string) => void; onClose: () => void }) {
  const [draft, setDraft] = useState(open.skill);
  // The command follows the name until one is there.
  const [ownCommand, setOwnCommand] = useState(!!open.skill.name);
  const [leaving, setLeaving] = useState<ConfirmState | null>(null);
  const { was } = open;
  const [adding, setAdding] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null), caret = useRef<number | null>(null), placed = useRef(false);
  // The cursor goes behind the name that was put in, not to the end of the text.
  useLayoutEffect(() => { if (placed.current && caret.current !== null) field.current?.setSelectionRange(caret.current, caret.current); placed.current = false; }, [draft.text]);
  /** Puts the name of a lookup where the cursor was. */
  const add = ({ named }: CatalogueEntry) => {
    const at = caret.current ?? draft.text.length, before = draft.text.slice(0, at), after = draft.text.slice(at);
    const put = `${before && !/\s$/.test(before) ? " " : ""}${named}${after && !/^[\s.,;:!?)]/.test(after) ? " " : ""}`;
    caret.current = before.length + put.length; placed.current = true;
    change({ text: before + put + after }); setAdding(false);
  };
  const change = (patch: Partial<SkillInput>) => setDraft((now) => ({ ...now, ...patch }));
  const setInput = (label: string, needed: boolean) => setDraft((now) => ({ ...now, input: label ? { label, needed } : undefined }));
  const changed = JSON.stringify(inputOfSkill(draft)) !== JSON.stringify(inputOfSkill(open.skill));
  const ready = !!(draft.title.trim() && draft.name.trim() && draft.description.trim() && draft.text.trim()) && draft.text.trim().length <= MAX_SKILL_TEXT;
  const close = () => {
    // It closes by itself once it is saved.
    if (pending) return;
    if (!changed && open.from !== "file") { onClose(); return; }
    setLeaving({ title: "Close without saving?", message: "What you wrote here is lost.", destructiveLabel: "Close without saving", cancelLabel: "Go on editing", onConfirm: onClose });
  };
  return (
    <Sheet open onOpenChange={(next) => { if (!next) close(); }}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b border-border">
          <SheetTitle>{was ? "Edit skill" : open.from === "file" ? "Check this skill" : "New skill"}</SheetTitle>
          <SheetDescription className="text-xs">{open.from === "file" ? "Read the instructions before you save: the assistant follows them. Only this text is used. Scripts and other files that came with it are never run." : "A request the assistant and connected apps can run again."}</SheetDescription>
        </SheetHeader>
        <form id="skill" inert={pending} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); if (ready && !pending) onSave(draft, was); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Name" htmlFor="skill-title" required><Input id="skill-title" value={draft.title} maxLength={80} placeholder="Check my groceries" onChange={(e) => change({ title: e.target.value, ...(ownCommand ? {} : { name: commandFrom(e.target.value) }) })} /></FormField>
            <FormField label="Command" htmlFor="skill-name" required help="Typed after / in the question box. Connected apps list the skill by this name. Small letters a to z, digits and hyphens.">
              <div className="flex items-center gap-1.5"><span className="text-muted-foreground" aria-hidden>/</span><Input id="skill-name" value={draft.name} maxLength={64} placeholder="check-my-groceries" onChange={(e) => { setOwnCommand(!!e.target.value); change({ name: e.target.value.toLowerCase().replace(/[\s_]+/g, "-") }); }} /></div>
            </FormField>
          </div>
          <FormField label="What it does" htmlFor="skill-about" required help="Shown in the list of skills, and what the assistant goes by when it chooses one itself."><Input id="skill-about" value={draft.description} maxLength={1024} placeholder="Groceries of the last month beside a usual month, by shop" onChange={(e) => change({ description: e.target.value })} /></FormField>
          <FormField label="Instructions" htmlFor="skill-text" required className="min-h-64 flex-1" help="What to look up, what to compare and how to answer, as you would ask it yourself." note={`${draft.text.trim().length.toLocaleString("en-US")} of ${MAX_SKILL_TEXT.toLocaleString("en-US")} characters. They are sent each time the skill runs, so a short text costs less.`}>
            <Textarea id="skill-text" className="min-h-56 flex-1 resize-none text-[13px]" value={draft.text} placeholder="Compare what I spent on groceries last month with a usual month. Name the three shops that changed most, and say whether it was more visits or larger ones." ref={field} onBlur={(e) => { caret.current = e.target.selectionStart; }} onChange={(e) => change({ text: e.target.value })} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1"><Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}><Plus />Add a lookup</Button><span className="text-xs text-muted-foreground">Optional. The assistant chooses what it needs when you name none.</span></div>
          </FormField>
          <FormField label="Group" htmlFor="skill-group" help="The heading it stands under in the list. Pick one that is there or type a new one. Without a group it is under Your own.">
            <Input id="skill-group" list="skill-groups" value={draft.group ?? ""} maxLength={MAX_SKILL_GROUP} placeholder={OWN} onChange={(e) => change({ group: e.target.value || undefined })} />
            <datalist id="skill-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </FormField>
          <FormField label="Ask for something first" htmlFor="skill-input" help={`Shown in the question box when the skill is chosen, such as "Which month". What is typed goes where ${INPUT_MARK} stands in the instructions, or at their end.`}>
            <div className="flex flex-wrap items-center gap-3">
              <Input id="skill-input" className="min-w-0 flex-1" value={draft.input?.label ?? ""} maxLength={120} placeholder="Leave empty to ask for nothing" onChange={(e) => setInput(e.target.value, draft.input?.needed ?? false)} />
              <label className="flex items-center gap-2 text-xs"><Switch checked={!!draft.input?.needed} disabled={!draft.input} onCheckedChange={(needed) => setInput(draft.input?.label ?? "", needed)} />Needed to run it</label>
            </div>
          </FormField>
          <label className="flex items-start gap-3 text-xs">
            <Switch checked={draft.changes} onCheckedChange={(changes) => change({ changes })} />
            <span><span className="block text-[13px] font-medium">May prepare changes</span><span className="text-muted-foreground">Nothing is written until you press Apply. Off, the assistant prepares no change when you run this skill, and a connected app is asked not to. When the assistant uses it by itself, it prepares only what your question asks for.</span></span>
          </label>
          <label className="flex items-start gap-3 text-xs">
            <Switch checked={draft.auto} onCheckedChange={(auto) => change({ auto })} />
            <span><span className="block text-[13px] font-medium">The assistant may use it by itself</span><span className="text-muted-foreground">When your question asks for what it does. Its name and what it does go with every question, so the assistant knows of it. Off, it runs only when you choose it.</span></span>
          </label>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </form>
        <SheetFooter className="flex-row justify-end border-t border-border">
          <Button type="button" variant="outline" disabled={pending} onClick={close}>Cancel</Button>
          <Button type="submit" form="skill" disabled={!ready || pending}>{pending && <Loader2 className="animate-spin" />}Save</Button>
        </SheetFooter>
        {adding && <Dialog open onOpenChange={(next) => { if (!next) setAdding(false); }}>
          <DialogContent finalFocus={field} className="flex h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
            <DialogHeader className="shrink-0 border-b border-border px-5 py-3 pr-14"><DialogTitle>Add a lookup</DialogTitle><DialogDescription className="text-xs">Its name is put into the instructions where the cursor was.{draft.changes ? "" : " To add a change as well, switch on May prepare changes first."}</DialogDescription></DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4"><LookupList changes={draft.changes} onPick={add} /></div>
          </DialogContent>
        </Dialog>}
        <ConfirmDialog open={!!leaving} onOpenChange={(next) => { if (!next) setLeaving(null); }} state={leaving} />
      </SheetContent>
    </Sheet>
  );
}

/** The lookups the instructions name, by the names people know. A name that is an ordinary word too, such as find, only counts as code. */
const lookupsIn = (skill: Skill) => [...new Set([...skill.text.matchAll(/`([a-z_]+)`|\b([a-z]+(?:_[a-z]+)+)\b/g)].flatMap(([, marked, plain]) => { const name = marked ?? plain; return isAiToolName(name) ? [TOOL_TITLES[name]] : []; }))];

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return <div className="min-w-0 space-y-0.5"><dt className="text-xs font-medium text-muted-foreground">{name}</dt><dd className="text-[13px]">{children}</dd></div>;
}

/** One skill: run it, what it does and looks at, and the instructions as they are read. */
function SkillDetails({ skill, onRun, onSwitch, switching, actions }: { skill: Skill; onRun: (added: string) => void; onSwitch: (on: boolean) => void; switching: boolean; actions: React.ReactNode }) {
  const [added, setAdded] = useState("");
  const looks = lookupsIn(skill), missing = !!skill.input?.needed && !added.trim();
  return (
    <article aria-label={skill.title} className="@container min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="min-w-0 flex-1 text-lg leading-tight font-semibold">{skill.title}</h2>
        <label className="flex items-center gap-2 text-xs"><Switch checked={skill.on} disabled={switching} aria-label={`Use ${skill.title}`} onCheckedChange={onSwitch} />{skill.on ? "On" : "Off"}</label>
        <div className="flex flex-wrap items-center gap-0.5">{actions}</div>
      </div>
      <p className="max-w-[76ch] pt-1.5 text-[13px] text-muted-foreground">{skill.description}</p>
      <form className="mt-4 flex max-w-3xl flex-wrap items-end gap-2 rounded-xl border border-border bg-muted/40 p-3" onSubmit={(e) => { e.preventDefault(); if (skill.on && !missing) onRun(added); }}>
        {skill.input && <FormField label={skill.input.label} htmlFor="skill-run" required={skill.input.needed} className="flex-[1_1_18rem]"><Input id="skill-run" className="bg-background" value={added} maxLength={MAX_SKILL_INPUT} placeholder={skill.input.needed ? undefined : "Optional"} onChange={(e) => setAdded(e.target.value)} /></FormField>}
        {!skill.input && <p className="flex-[1_1_18rem] self-center text-xs text-muted-foreground">{skill.on ? "Starts in a new conversation." : "Switch it on to run it."}</p>}
        <Button type="submit" disabled={!skill.on || missing}><Play />Run</Button>
      </form>
      <div className="grid gap-x-10 gap-y-6 pt-6 @3xl:grid-cols-[minmax(0,1fr)_16rem]">
        <section aria-labelledby="skill-told" className="min-w-0"><h3 id="skill-told" className="pb-2 text-sm font-semibold">What the assistant is told</h3><Answer text={skill.text} names={NAMES} /></section>
        <dl className="order-first grid content-start gap-4 @lg:grid-cols-2 @3xl:order-none @3xl:grid-cols-1 @3xl:border-l @3xl:border-border @3xl:pl-6">
          <Fact name="Lookups it names">{looks.length ? <ul className="space-y-0.5">{looks.map((l) => <li key={l}>{l}</li>)}</ul> : "None. The assistant chooses."}</Fact>
          <Fact name="Changes">{skill.changes ? "May prepare some. You check them and press Apply." : "None. It only looks things up."}</Fact>
          <Fact name="Runs">{skill.auto ? "When you choose it, or by itself when your question asks for it." : "Only when you choose it."}</Fact>
          <Fact name="Command"><code className="font-mono text-xs">/{skill.name}</code></Fact>
          {skill.group && <Fact name="Group">{skill.group}</Fact>}
          <Fact name="Written by">{skill.builtIn ? "Bench" : `You${skill.updatedAt ? `, last changed ${changeTime(skill.updatedAt)}` : ""}`}</Fact>
        </dl>
      </div>
    </article>
  );
}

const NAMES: Readonly<Record<string, string>> = { ...TOOL_TITLES, [PREPARE_TOOL]: "Prepare a change" };

/** The skills of this budget: Bench's own and the user's, to run, switch, write, copy and exchange as files. */
export function Skills({ connection }: { connection: ConnectionInstance }) {
  const router = useRouter(), picker = useRef<HTMLInputElement>(null);
  const { data, error } = useAiSkills(connection.budgetSyncId), save = useChangeAiSkills(connection.budgetSyncId), flip = useChangeAiSkills(connection.budgetSyncId);
  const [open, setOpen] = useState<Open | null>(null), [search, setSearch] = useState(""), [confirm, setConfirm] = useState<ConfirmState | null>(null), [picked, setPicked] = useState<string | null>(null);
  const split = useSplit("skills", 36, 24, 60);
  const skills = data?.skills ?? [], wanted = search.trim().toLowerCase();
  const list = skills.filter((s) => !wanted || [s.title, s.name, s.description].some((t) => t.toLowerCase().includes(wanted)));
  // The user's own headings come first, then Bench's. A heading typed in other letters is the same one.
  const isBench = (label: string) => SKILL_GROUPS.some((g) => g.toLowerCase() === label.toLowerCase());
  const isOwn = (label: string | undefined) => !label || label.toLowerCase() === OWN.toLowerCase();
  const typed = new Map(skills.flatMap((s) => (s.group && !isBench(s.group) && !isOwn(s.group) ? [[s.group.toLowerCase(), s.group] as const] : [])));
  const labels = [...[...typed.values()].sort((a, b) => a.localeCompare(b)), ...SKILL_GROUPS];
  const groups = [{ id: "own", label: OWN, skills: list.filter((s) => isOwn(s.group)) }, ...labels.map((label) => ({ id: `group ${label}`, label, skills: list.filter((s) => s.group?.toLowerCase() === label.toLowerCase()) }))];
  const [read, setRead] = useState<ReadSkill[] | null>(null);
  const mine = skills.filter((s) => !s.builtIn);
  const shown = list.find((s) => s.name === picked) ?? groups.flatMap((g) => g.skills)[0];
  const full = mine.length >= MAX_SKILLS, fullText = full ? `Bench keeps up to ${MAX_SKILLS} of your own skills for a budget` : undefined;
  const show = (next: Open | null) => { save.reset(); setOpen(next); };
  const failed = (problem: Error) => toast.error(problem.message);
  const run = (skill: Skill, added: string) => {
    const typed = `/${skill.name} ${added.trim()}`, { session, setDraft, setToRun } = useAssistantStore.getState();
    // An answer still being worked on stays on the page, so there the skill waits in the question box.
    if (session?.isWorking()) { setDraft(typed); toast.info("The assistant is still answering. Your skill is in the question box."); } else setToRun(typed);
    router.push(ASSISTANT_HREF);
  };
  async function exportAll() {
    try { download(`skills-${localToday()}.zip`, new Blob([(await skillArchive(mine)).buffer as ArrayBuffer], { type: "application/zip" })); } catch { toast.error("Your skills could not be exported. Try again."); }
  }
  async function take(files: File[]) {
    const found = await readSkillFiles(files);
    // One is checked in the editor, where what is missing can be added. With no room for another it can still replace one, and the list offers that.
    if (found.length > 1 || (full && found[0]?.skill)) { save.reset(); setRead(found); } else if (found[0]?.skill) show({ skill: found[0].skill, from: "file" }); else toast.error(`${found[0]?.problem ?? "Nothing was read"}.`);
  }
  // With the skills there already, an open editor stays, and so does what was written in it.
  if (error && !data) return <p role="alert" className="p-4 text-xs text-destructive">{error.message}</p>;
  if (!data) return <p className="p-4 text-xs text-muted-foreground">Loading…</p>;
  const creator = skills.find((s) => s.on && s.name === "skill-creator");
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex max-h-[45%] min-h-0 shrink-0 flex-col border-b border-border lg:max-h-none lg:w-(--list) lg:border-r lg:border-b-0 xl:min-w-[27.5rem]" style={{ "--list": `${split.value}%` } as React.CSSProperties}>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <SearchInput size="default" className="min-w-40 flex-1" aria-label="Search skills" placeholder="Search skills" value={search} onValueChange={setSearch} />
          <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" title="Read SKILL.md files, or a zip with several. You see their text before anything is saved." onClick={() => picker.current?.click()}><Upload />Import</Button>
          <input ref={picker} type="file" hidden aria-hidden tabIndex={-1} multiple aria-label="Skill files" accept=".md,.markdown,.txt,.zip" onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) void take(files); }} />
          <Button variant="outline" disabled={!mine.length} title={mine.length ? "Save your own skills in one zip, with a SKILL.md file for each" : "You have no skills of your own yet"} onClick={() => void exportAll()}><FolderDown />Export all</Button>
          <Button disabled={full} title={fullText} onClick={() => show({ skill: EMPTY })}><Plus />New skill</Button>
          </div>
        </div>
        <div className="@container min-h-0 flex-1 overflow-y-auto pb-3">
          {error && <p role="alert" className="px-3 pt-3 text-xs text-destructive">These skills could not be read again, so they can be out of date. {error.message}</p>}
          {groups.map((g) => (g.skills.length > 0 || (g.id === "own" && !wanted && !mine.length)) && (
            <section key={g.id} aria-label={g.label}>
              <h2 className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">{g.label}</h2>
              {g.skills.length ? <ul>{g.skills.map((s) => (
                <li key={s.name}>
                  <button type="button" aria-current={s === shown ? "true" : undefined} onClick={() => setPicked(s.name)} className={cn("flex h-9 w-full items-center gap-3 border-l-3 pr-3 pl-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", s === shown ? "border-l-blue-600 bg-accent dark:border-l-blue-400" : "border-l-transparent hover:bg-accent/50")}>
                    <span className={cn("min-w-0 flex-1 truncate text-[13px] @xl:w-60 @xl:flex-none", s === shown && "font-medium", !s.on && "text-muted-foreground")} title={s.title}>{s.title}</span>
                    <span className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground @xl:block" title={s.description}>{s.description}</span>
                    {!s.builtIn && isBench(g.label) && <span className="shrink-0 text-xs text-muted-foreground">Yours</span>}
                    {!s.on && <span className="shrink-0 text-xs text-muted-foreground">Off</span>}
                  </button>
                </li>
              ))}</ul> : (
                <div className="mx-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                  <p className="min-w-0 flex-[1_1_14rem]">None yet. Copy one of the skills below, or tell the assistant what you want and it writes one with you.</p>
                  {creator && <Button variant="outline" size="sm" onClick={() => run(creator, "")}><Sparkles />Let the assistant write one</Button>}
                </div>
              )}
            </section>
          ))}
          {!list.length && <p className="p-4 text-xs text-muted-foreground">No skill matches. Clear the search to see all.</p>}
        </div>
      </div>
      <SplitHandle split={split} sizes="left" label="Resize the list" className="hidden lg:block" />
      {shown && <SkillDetails key={shown.name} skill={shown} onRun={(added) => run(shown, added)} switching={flip.isPending} onSwitch={(on) => { setPicked(shown.name); flip.mutate({ do: "switch", name: shown.name, on }, { onError: failed }); }} actions={<>
        {!shown.builtIn && <Button variant="ghost" size="sm" onClick={() => show({ skill: inputOfSkill(shown), was: shown.name })}><Pencil />Edit</Button>}
        <Button variant="ghost" size="sm" disabled={full} title={fullText ?? "Copy it, to make a version of your own"} onClick={() => show({ skill: copyOf(shown, skills) })}><Copy />{shown.builtIn ? "Copy and edit" : "Copy"}</Button>
        <Button variant="ghost" size="sm" title="Save it as a SKILL.md file, which other AI apps read too" onClick={() => downloadText(`${shown.name}.SKILL.md`, skillFile(shown))}><Download />Export</Button>
        {!shown.builtIn && <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => setConfirm({ title: `Delete ${shown.title}?`, message: "Conversations in which it ran stay as they are. Connected apps no longer list it.", onConfirm: () => save.mutate({ do: "remove", name: shown.name, expected: inputOfSkill(shown) }, { onSuccess: () => setPicked(null), onError: failed }) })}><Trash2 />Delete</Button>}
      </>} />}
      {open && <SkillEditor key={open.was === undefined ? `new ${open.skill.name}` : `edit ${open.was}`} open={open} groups={labels} pending={save.isPending} error={save.error?.message ?? null} onClose={() => show(null)} onSave={(skill, was) => save.mutate({ do: "save", skill, ...(was === undefined ? {} : { was, expected: open.skill }) }, { onSuccess: () => { setOpen(null); setSearch(""); setPicked(skill.name); toast.success(`${skill.title.trim()} is saved`); } })} />}
      {read && <SkillImport read={read} skills={skills} pending={save.isPending} error={save.error?.message ?? null} onClose={() => { save.reset(); setRead(null); }} onSave={(chosen) => save.mutate({ do: "import", skills: chosen }, { onSuccess: () => { setRead(null); setSearch(""); setPicked(chosen[0].skill.name); toast.success(chosen.length === 1 ? `${chosen[0].skill.title} is saved` : `${chosen.length} skills are saved`); } })} />}
      <ConfirmDialog open={!!confirm} onOpenChange={(next) => { if (!next) setConfirm(null); }} state={confirm} />
    </div>
  );
}
