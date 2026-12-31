"use client";
import { memo, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type Ref } from "react";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { fetchTagNames } from "@/components/transactions/transactionPickerQuery";
import { tagStyle } from "@/lib/tagColor";
import { cn } from "@/lib/utils";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import type { Budget } from "../hooks/useLedger";

/** Tags as Actual finds them, and addresses. An address keeps the # in it. */
const PIECE = /(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)])|(?<!#)#([^#\s]+)/g;
export const hasPieces = (notes: string | null): notes is string => !!notes && (notes.includes("#") || notes.includes("://"));

function Tag({ name, color, onRemove }: { name: string; color?: string; onRemove?: () => void }) {
  return <span className="group/tag relative inline-block rounded px-1" style={tagStyle(color)}>#{name}
    {onRemove && <button type="button" tabIndex={-1} aria-label={`Remove the tag ${name}`} title={`Remove #${name}`} onClick={(e) => { e.stopPropagation(); onRemove(); }} onDoubleClick={(e) => e.stopPropagation()} className="absolute inset-y-0 right-0 hidden w-4 items-center justify-center rounded-r bg-inherit group-hover/tag:inline-flex"><X className="size-3" aria-hidden /></button>}</span>;
}
/** The notes without the tag that stands at one place. Every other word stays, also the same tag elsewhere. */
export function withoutPiece(notes: string, from: number, length: number): string | null {
  const before = notes.slice(0, from), after = notes.slice(from + length);
  return ((!after || /^\s/.test(after) ? before.replace(/ $/, "") : before) + (before ? after : after.replace(/^ /, ""))) || null;
}
/** Notes with their tags in the colours of the Tags page, and addresses that open. */
export const NoteText = memo(function NoteText({ notes, colors, onRemove, className }: { notes: string; colors: Budget["tagColors"]; /** Takes the notes as they are without the tag. */ onRemove?: (notes: string | null) => void; className?: string }) {
  const parts: React.ReactNode[] = []; let from = 0;
  for (const m of notes.matchAll(PIECE)) {
    if (m.index > from) parts.push(notes.slice(from, m.index));
    parts.push(m[1] ? <a key={m.index} href={m[1]} target="_blank" rel="noreferrer noopener" /* In the list the arrow keys move, and Tab leaves it. The details have the same link. */ tabIndex={onRemove ? -1 : undefined} onClick={(e) => e.stopPropagation()} className="underline underline-offset-2 hover:text-foreground">{m[1]}</a>
      : <Tag key={m.index} name={m[2]} color={colors.get(m[2])} onRemove={onRemove && (() => onRemove(withoutPiece(notes, m.index, m[0].length)))} />);
    from = m.index + m[0].length;
  }
  if (from < notes.length) parts.push(notes.slice(from));
  return <span className={className ?? "truncate"} title={notes}>{parts}</span>;
});

const MOST = 8;
/** The tags of the Tags page, and those that are only written in notes. */
function useTagNames(budget: Budget, wanted: boolean): string[] {
  const connection = useConnectionStore(selectActiveInstance);
  const used = useQuery({ queryKey: ["transactionTagNames", connection?.id], queryFn: () => fetchTagNames(connection!), enabled: wanted && !!connection }), all = new Map(budget.tags.map((t) => { const name = t.name.replace(/^#/, ""); return [name.toLocaleLowerCase(), name]; }));
  for (const name of used.data ?? []) if (!all.has(name.toLocaleLowerCase())) all.set(name.toLocaleLowerCase(), name);
  return [...all.values()].sort((a, b) => a.localeCompare(b));
}
export function fitting(names: readonly string[], typed: string): string[] {
  const low = typed.toLocaleLowerCase(), starts = names.filter((n) => n.toLocaleLowerCase().startsWith(low)), others = low ? names.filter((n) => !starts.includes(n) && n.toLocaleLowerCase().includes(low)) : [];
  return [...starts, ...others].slice(0, MOST);
}

/** A field for notes that offers the tags there are, once # is typed. */
export function NotesInput({ value, onValueChange, budget, bare = false, onKeyDown, onBlur, ref, ...props }: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "ref"> & { value: string; onValueChange: (text: string) => void; budget: Budget; /** Every word is a tag, with # or without. */ bare?: boolean; ref?: Ref<HTMLInputElement> }) {
  const listId = useId(), own = useRef<HTMLInputElement | null>(null), caret = useRef<number | null>(null), [typing, setTyping] = useState<{ from: number; to: number; word: string } | null>(null), [at, setAt] = useState(0), names = useTagNames(budget, !!typing || bare);
  const typed = typing?.word ?? "", list = typing ? fitting(names, typed) : [], open = list.length > 0 && !(list.length === 1 && list[0] === typed);
  useLayoutEffect(() => { if (caret.current === null) return; own.current?.setSelectionRange(caret.current, caret.current); caret.current = null; });
  const look = (text: string, to: number) => { const m = (bare ? /(?:^|[\s,])#?([^#\s,]+)$|#()$/ : /(?<!#)#([^#\s]*)$/).exec(text.slice(0, to)), word = m ? m[1] ?? "" : null; setTyping(word === null ? null : { from: to - word.length - (text[to - word.length - 1] === "#" ? 1 : 0), to, word }); setAt(0); };
  const take = (name: string) => { if (!typing) return; const { from, to } = typing, after = value.slice(to).replace(/^\s/, ""); caret.current = from + name.length + 2; setTyping(null); onValueChange(`${value.slice(0, from)}#${name} ${after}`); };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (open && !e.nativeEvent.isComposing) {
      const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (by) { e.preventDefault(); e.stopPropagation(); setAt((at + by + list.length) % list.length); return; }
      // A tag that is there as it was typed is kept, not swapped for a longer one.
      if ((e.key === "Enter" || e.key === "Tab") && !e.ctrlKey && !e.metaKey && !e.shiftKey && typed && !(at === 0 && list.includes(typed))) { e.preventDefault(); e.stopPropagation(); take(list[at]); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setTyping(null); return; }
    }
    onKeyDown?.(e);
  };
  return <><Input {...props} ref={(el) => { own.current = el; if (typeof ref === "function") ref(el); else if (ref) ref.current = el; }} role="combobox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-activedescendant={open ? `${listId}-${at}` : undefined} aria-autocomplete="list" autoComplete="off" value={value}
    onChange={(e) => { onValueChange(e.target.value); look(e.target.value, e.target.selectionStart ?? e.target.value.length); }} onKeyDown={keys} onBlur={(e) => { setTyping(null); onBlur?.(e); }} />
    <Popover open={open} onOpenChange={(o) => { if (!o) setTyping(null); }}><PopoverContent anchor={own} align="start" sideOffset={4} initialFocus={false} finalFocus={false} className="w-56 p-1 text-xs" positionerClassName="z-[90]">
      <ul id={listId} role="listbox" aria-label="Tags">{list.map((name, i) => <li key={name} id={`${listId}-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} /* The field keeps the keyboard. */ onMouseDown={(e) => { e.preventDefault(); take(name); }} className={cn("flex cursor-default items-center gap-2 rounded px-2 py-1", i === at && "bg-accent")}><span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: tagStyle(budget.tagColors.get(name)).backgroundColor }} aria-hidden /><span className="truncate">{name}</span></li>)}</ul>
    </PopoverContent></Popover></>;
}
