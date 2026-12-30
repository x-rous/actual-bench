"use client";

import { useEffect, useRef } from "react";
import { SquareSlash } from "lucide-react";
import type { Skill, SkillRun } from "@/lib/ai/skills/skill";
import { cn } from "@/lib/utils";

export const SKILL_MENU = "assistant-skill-menu";
export const skillOptionId = (name: string) => `${SKILL_MENU}-${name}`;

/** The skills a command being typed can mean. The question box keeps the focus and moves through them. */
export function SkillMenu({ skills, active, onPick, onPoint }: { skills: Skill[]; active: number; onPick: (skill: Skill) => void; /** The pointer is over one. */ onPoint: (index: number) => void }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.children[active]?.scrollIntoView?.({ block: "nearest" }); }, [active]);
  if (!skills.length) return <p role="status" className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">No skill has this command. Your question is sent as you typed it.</p>;
  return (
    <ul ref={list} id={SKILL_MENU} role="listbox" aria-label="Skills" className="max-h-64 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-left text-popover-foreground shadow-sm">
      {skills.map((skill, i) => (
        // The pointer must not take the focus out of the question box.
        <li key={skill.name} id={skillOptionId(skill.name)} role="option" aria-selected={i === active} onPointerDown={(e) => e.preventDefault()} onPointerMove={() => { if (i !== active) onPoint(i); }} onClick={() => onPick(skill)}
          className={cn("flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px]", i === active && "bg-accent text-accent-foreground")}>
          <span className="shrink-0 font-medium">{skill.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">/{skill.name}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={skill.description}>{skill.description}</span>
        </li>
      ))}
    </ul>
  );
}

/** A question that ran a skill, with the instructions it sent. */
export function SkillQuestion({ text, skill, large }: { text: string; skill: SkillRun; large?: boolean }) {
  return (
    <div className={cn("w-fit max-w-[85%] rounded-2xl bg-muted px-3.5 py-2 break-words", large ? "text-sm" : "text-[13px]")}>
      <p className="flex items-start gap-1.5 whitespace-pre-wrap"><SquareSlash className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />{text}</p>
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded-sm py-0.5 focus-visible:outline-2 focus-visible:outline-ring">What this skill asks</summary>
        <p className="pt-1 whitespace-pre-wrap">{skill.request}</p>
      </details>
    </div>
  );
}
