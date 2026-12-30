"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { MAX_SKILLS, type Skill, type SkillInput } from "@/lib/ai/skills/skill";
import { cn } from "@/lib/utils";
import { incoming, toSave, type ReadSkill } from "../lib/skillFiles";

type Choice = "leave" | "add" | "replace";
const CHOICES: Record<Choice, string> = { add: "Add", replace: "Replace yours", leave: "Leave out" };
const numbered = (n: number) => `${n} ${n === 1 ? "skill" : "skills"}`;

/** Several skills from files: what is in each, and what becomes of it, before anything is saved. */
export function SkillImport({ read, skills, pending, error, onSave, onClose }: { read: ReadSkill[]; skills: readonly Skill[]; pending: boolean; error: string | null; onSave: (saved: { skill: SkillInput; was?: string; expected?: SkillInput }[]) => void; onClose: () => void }) {
  const [chosen, setChosen] = useState<Record<number, Choice>>({}), [at, setAt] = useState(0);
  // As they were when this opened: one that is changed elsewhere meanwhile is refused, also when saving is tried again.
  const [seen] = useState(skills);
  const rows = incoming(read, seen);
  // One that is there already, word for word, is left out unless the user wants a second one.
  const choice = (row: number): Choice => { const { own, same, problem } = rows[row], picked = chosen[row]; return problem ? "leave" : picked === "replace" && !own ? "add" : picked ?? (same ? "leave" : "add"); };
  const saved = toSave(rows, choice, skills), added = [...saved.values()].filter((s) => s.was === undefined).length;
  const room = MAX_SKILLS - skills.filter((s) => !s.builtIn).length, tooMany = added > room;
  const open = rows[at], shown = saved.get(at)?.skill ?? open?.skill;
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent className="flex h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[73.6rem]">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-3 pr-14">
          <DialogTitle>Import skills</DialogTitle>
          <DialogDescription className="text-xs">Read the instructions before you save: the assistant follows them. Only this text is used. Scripts and other files that came with a skill are never run.</DialogDescription>
        </DialogHeader>
        <div inert={pending} className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="max-h-[45%] min-h-0 shrink-0 overflow-auto border-b border-border lg:max-h-none lg:w-[56%] lg:border-r lg:border-b-0">
            <table className="w-full table-fixed text-left text-xs">
              <thead className="sticky top-0 z-10 bg-background text-muted-foreground"><tr className="border-b border-border">
                <th scope="col" className="px-4 py-2 font-medium">Skill</th><th scope="col" className="w-[34%] px-2 py-2 font-medium">Command</th><th scope="col" className="w-52 px-4 py-2 font-medium">What to do</th>
              </tr></thead>
              <tbody>{rows.map((row, i) => {
                const command = saved.get(i)?.skill.name ?? row.skill?.name;
                return (
                  <tr key={i} className={cn("h-10 border-b border-border/60", i === at && "bg-accent")}>
                    <td className="px-2"><button type="button" aria-current={i === at ? "true" : undefined} onClick={() => setAt(i)} title={row.from} className="block w-full truncate rounded-sm px-2 py-1 text-left text-[13px] font-medium focus-visible:outline-2 focus-visible:outline-ring">{row.skill?.title || row.from}</button></td>
                    <td className="truncate px-2 text-muted-foreground" title={row.problem ?? undefined}>{row.problem ? <span className="text-destructive">{row.problem}</span> : <code className="font-mono" title={`/${command}`}>/{command}</code>}</td>
                    <td className="px-4">{row.problem ? "Cannot be added" : <Select size="sm" className="w-full" aria-label={`What to do with ${row.skill!.title}`} value={choice(i)} onValueChange={(next) => { setChosen((now) => ({ ...now, [i]: next as Choice })); setAt(i); }}
                      options={(["add", ...(row.own ? ["replace"] : []), "leave"] as Choice[]).map((c) => ({ value: c, label: c === "leave" && row.same ? "You have this one" : c === "add" && row.own ? "Add beside yours" : CHOICES[c] }))} />}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <section aria-label="What it says" className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
            {open?.problem && <p className="text-xs text-destructive">{open.problem}. To correct it, import this file by itself.</p>}
            {shown && <>
              <h3 className="text-[15px] font-semibold">{shown.title}</h3>
              <p className="text-xs text-muted-foreground">{shown.description}</p>
              <p className="text-xs">{shown.changes ? "May prepare changes for you to check and apply." : "Only looks things up."} {shown.auto ? "The assistant may use it by itself." : "Runs only when you choose it."}{shown.group ? ` Group: ${shown.group}.` : ""}{shown.input ? ` Asks for: ${shown.input.label}.` : ""}</p>
              <p className="rounded-lg border border-border bg-muted/30 p-3 text-[13px] break-words whitespace-pre-wrap">{shown.text}</p>
            </>}
          </section>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          <div className="mr-auto min-w-0 text-xs text-muted-foreground">
            {error ? <p role="alert" className="text-destructive">{error}</p> : tooMany ? <p role="alert" className="text-destructive">There is room for {room} more. Bench keeps up to {MAX_SKILLS} of your own skills for a budget, so leave some out.</p> : <p>{numbered(added)} to add{saved.size > added ? `, ${numbered(saved.size - added)} to replace` : ""}. Nothing is saved yet.</p>}
          </div>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={!saved.size || tooMany || pending} onClick={() => onSave([...saved.values()])}>{pending && <Loader2 className="animate-spin" />}Save {numbered(saved.size)}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
