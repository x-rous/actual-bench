"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, X } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { CategoryPicker, PayeePicker } from "@/components/ui/entity-picker";
import { money } from "@/features/financial-insights/format";
import { plural } from "@/lib/ai/changes/directory";
import { entryLineOf, type EntryKind, type EntryLine } from "@/lib/ai/changes/entries";
import type { ChangeItem, ChangeOutcome, ChangePlan, EntryValues } from "@/lib/ai/changes/types";
import { formatDay } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import type { Entities, EntryNames, Picked } from "../lib/entryLines";

type Choosing = { left: ReadonlySet<number>; setLeft: (left: ReadonlySet<number>) => void; picked: ReadonlyMap<number, Picked>; setPicked: (picked: ReadonlyMap<number, Picked>) => void };
type Key = keyof Picked;
type Row = { at: number; item: ChangeItem; line: EntryLine; /** Left out when the change was applied. */ gone?: true };

const KINDS: { kind: EntryKind; title: string }[] = [{ kind: "add", title: "Add" }, { kind: "edit", title: "Edit" }, { kind: "delete", title: "Delete" }];
const cell = "px-3 py-1.5 align-top";
const None = ({ children }: { children: string }) => <span className="text-muted-foreground italic">{children}</span>;

/** A value, or what it is now and what it will be. */
function Change({ from, to, changed }: { from: React.ReactNode; to: React.ReactNode; changed: boolean }) {
  if (!changed) return <>{from}</>;
  return <><span className="sr-only">Now </span><span className="text-muted-foreground line-through">{from}</span><ArrowRight className="mx-1 inline h-3 w-3 align-[-0.1em] text-muted-foreground" aria-hidden /><span className="sr-only">, will be </span><span className="font-medium">{to}</span></>;
}

/** The transactions a change adds, edits or deletes: each value in its own column, and what the user may choose. */
export function EntryTable({ plan, lines, names, entities, outcome, choosing, left, picked }: { plan: ChangePlan; lines: readonly (EntryLine | null)[]; names: EntryNames | null; entities: Entities | null; outcome: ChangeOutcome | null; /** Null when nothing can be chosen any more. */ choosing: Choosing | null; left: ReadonlySet<number>; picked: ReadonlyMap<number, Picked> }) {
  const [open, setOpen] = useState<{ at: number; key: Key } | null>(null);
  // The list that had the focus is gone when it closes: give it back to its cell, or to the tick of a line that was left out by it.
  const body = useRef<HTMLTableSectionElement>(null), last = useRef<{ at: number; key: Key } | null>(null);
  useEffect(() => {
    const was = last.current; last.current = open;
    if (!was || open || (document.activeElement && document.activeElement !== document.body)) return;
    (body.current?.querySelector<HTMLElement>(`[data-cell="${was.at}:${was.key}"]`) ?? body.current?.querySelector<HTMLElement>(`[data-tick="${was.at}"]`))?.focus();
  }, [open]);
  const rows = plan.items.flatMap((item, at): Row[] => { const line = lines[at]; return line ? [{ at, item, line }] : []; });
  const out = (plan.left?.items ?? []).flatMap(({ at, item }): Row[] => { const line = entryLineOf(item); return line ? [{ at, item, line, gone: true }] : []; }), all = [...rows, ...out];
  const taken = rows.filter((r) => !left.has(r.at)), accounts = new Set(all.map((r) => r.line.accountId)), one = accounts.size === 1 ? names?.account([...accounts][0]) : null;
  const remarks = (r: Row) => {
    const { line } = r, payeeId = nextOf(r).payeeId, transfer = line.kind === "delete" && !!names?.transfer(line.values.payeeId);
    return [names?.isNewPayee(payeeId) && "New payee", transfer && "Deleted in both accounts", line.imported && "Came from a bank or a file", line.forGood && "Cannot be undone", line.bank && line.bank !== names?.payee(payeeId) && `Bank: ${line.bank}`, line.note].filter(Boolean).join(" · ");
  };
  const showsAccount = accounts.size > 1, showsRemarks = all.some(remarks), showsCleared = rows.some((r) => r.line.after.cleared !== undefined), ticks = !!choosing, decided = !!outcome || !!plan.left;
  const kinds = KINDS.filter(({ kind }) => rows.some((r) => r.line.kind === kind)), width = 5 + [ticks || decided, showsAccount, showsCleared, showsRemarks].filter(Boolean).length;
  const setTicks = (ats: number[], on: boolean) => { const next = new Set(left); for (const at of ats) if (on) next.delete(at); else next.add(at); choosing?.setLeft(next); };
  const pick = (ats: number[], key: Key, value: string | null) => {
    const next = new Map(picked), out = new Set(left);
    for (const at of ats) {
      const { line } = rows.find((r) => r.at === at)!, was = { ...line.values, ...line.after }[key], now: Picked = { ...next.get(at), [key]: value };
      if (value === was) delete now[key];
      // An edit back to what is there already changes nothing, so its line is left out.
      const after = { ...line.after, ...now };
      if (line.kind === "edit" && (Object.keys(after) as (keyof EntryValues)[]).every((k) => after[k] === line.values[k])) { out.add(at); next.delete(at); continue; }
      if (Object.keys(now).length) next.set(at, now); else next.delete(at);
    }
    choosing?.setPicked(next); if (out.size > left.size) choosing?.setLeft(out); setOpen(null);
  };
  /** The transaction as it will be. */
  function nextOf({ at, line, gone }: Row): EntryValues {
    const next = { ...line.values, ...line.after, ...(gone ? {} : picked.get(at)) };
    // Becoming a transfer between two accounts on budget takes the category away.
    return line.transferWith && names && !names.takesCategory(line.accountId, next.payeeId) ? { ...next, categoryId: null } : next;
  }
  const without = (key: Key) => taken.filter((r) => r.line.kind === "add" && !nextOf(r)[key] && (key === "payeeId" || (names?.takesCategory(r.line.accountId, nextOf(r).payeeId) && (r.line.lines?.some((l) => !l.categoryId) ?? true)))).length;
  const bare = names ? [without("payeeId") && `${without("payeeId")} without payee`, without("categoryId") && `${without("categoryId")} without category`].filter(Boolean) : [];
  const changeable = taken.filter((r) => names?.canPick(r.item, "categoryId")).map((r) => r.at);

  const named = (r: Row, key: Key) => {
    const label = key === "payeeId" ? "payee" : "category", word = key === "payeeId" ? "No payee" : "No category", called = (id: string | null) => (!names ? "…" : (key === "payeeId" ? names.payee(id) : names.category(id)) ?? (key === "categoryId" && !names.takesCategory(r.line.accountId, nextOf(r).payeeId) ? "-" : <None>{word}</None>));
    if (key === "categoryId" && r.line.lines) return r.line.splits ? <Change from={called(r.line.values.categoryId)} to="Split" changed /> : "Split";
    const now = r.line.values[key], next = nextOf(r)[key], edits = r.line.kind === "edit", value = <Change from={called(edits ? now : next)} to={called(next)} changed={edits && now !== next} />;
    if (!choosing || !entities || left.has(r.at) || !names?.canPick(r.item, key)) return value;
    const about = `${label} of ${formatDay(r.line.values.date)}, ${money(r.line.values.amount)}`;
    if (open?.at === r.at && open.key === key) {
      const shared = { size: "sm" as const, autoFocus: true, value: next ?? "", onChange: (id: string) => pick([r.at], key, id || null), ariaLabel: `Choose the ${about}`, allowNone: true, noneLabel: word, onOpenChange: (shown: boolean) => { if (!shown) setOpen(null); }, className: "w-52" };
      return key === "payeeId" ? <PayeePicker {...shared} payees={entities.payees} transfers="exclude" /> : <CategoryPicker {...shared} categories={entities.categories} groups={entities.groups} />;
    }
    return <button type="button" data-cell={`${r.at}:${key}`} onClick={() => setOpen({ at: r.at, key })} aria-label={`Change the ${about}`} className="group -mx-1 rounded px-1 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">{value}<ChevronDown className="ml-1 inline h-3 w-3 text-muted-foreground" aria-hidden /></button>;
  };

  const row = (r: Row) => {
    const { at, line, gone } = r, { values, after, kind } = line, off = gone || left.has(at), result = gone ? undefined : outcome?.items[at], day = formatDay(values.date), next = nextOf(r), said = remarks(r);
    return [
      <tr key={gone ? `left:${at}` : at} className={cn("border-t border-border/60", kind === "delete" && !off && "bg-destructive/5", off && "text-muted-foreground")}>
        {(ticks || decided) && <td className={cn(cell, "w-9 pr-0")}>{ticks
          ? <Checkbox data-tick={at} checked={!off} onCheckedChange={(on) => setTicks([at], on)} aria-label={`${kind === "add" ? "Add" : kind === "edit" ? "Edit" : "Delete"} ${names?.payee(next.payeeId) ?? "transaction"}, ${day}, ${money(values.amount)}`} />
          : gone ? <span className="sr-only">Left out</span> : result?.ok ? <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-label="Done" /> : result ? <X className="h-3.5 w-3.5 text-destructive" aria-label="Not done" /> : null}</td>}
        <td className={cn(cell, "whitespace-nowrap tabular-nums")}><Change from={day} to={after.date ? formatDay(after.date) : day} changed={!!after.date && after.date !== values.date} /></td>
        {showsAccount && <td className={cell}>{names?.account(line.accountId) ?? "…"}</td>}
        <td className={cn(cell, "whitespace-nowrap")}>{named(r, "payeeId")}</td>
        <td className={cn(cell, "whitespace-nowrap")}>{named(r, "categoryId")}</td>
        <td className={cn(cell, "min-w-40 break-words whitespace-pre-line")}><Change from={values.notes || "-"} to={after.notes || <None>No notes</None>} changed={"notes" in after && after.notes !== values.notes} /></td>
        {showsCleared && <td className={cn(cell, "whitespace-nowrap")}><Change from={values.cleared ? "Cleared" : "Not cleared"} to={after.cleared ? "Cleared" : "Not cleared"} changed={after.cleared !== undefined && after.cleared !== values.cleared} /></td>}
        {showsRemarks && <td className={cn(cell, "min-w-24 break-words text-muted-foreground")}>{said || "-"}</td>}
        <td className={cn(cell, "text-right whitespace-nowrap tabular-nums", !off && "font-medium")}><Change from={money(values.amount)} to={money(after.amount ?? values.amount)} changed={after.amount !== undefined && after.amount !== values.amount} /></td>
      </tr>,
      ...(line.lines ?? []).map((part, n) => (
        <tr key={`${gone ? "left:" : ""}${at}:${n}`} className={cn("text-muted-foreground", kind === "delete" && !off && "bg-destructive/5")}>
          {(ticks || decided) && <td />}<td className="px-3 pb-1.5 pl-6">Part {n + 1}</td>{showsAccount && <td />}
          <td className="px-3 pb-1.5">{part.payeeId ? names?.payee(part.payeeId) : null}</td><td className="px-3 pb-1.5">{names ? names.category(part.categoryId) ?? <None>No category</None> : "…"}</td><td className="px-3 pb-1.5 break-words">{part.notes || "-"}</td>
          {showsCleared && <td />}{showsRemarks && <td />}<td className="px-3 pb-1.5 text-right whitespace-nowrap tabular-nums">{money(part.amount)}</td>
        </tr>
      )),
      ...(result && !result.ok ? [<tr key={`${at}:why`}><td colSpan={width} className="px-3 pb-1.5 text-destructive">Not done: {result.reason}</td></tr>] : []),
    ];
  };
  const heading = (title: string, count: number) => <tr key={title} className="border-t border-border bg-muted/40"><th scope="colgroup" colSpan={width} className="px-3 py-1 text-left font-medium">{title} {count}</th></tr>;
  const head = "px-3 py-1.5 font-medium", summary = [one && `All in ${one}`, ...bare].filter(Boolean).join(" · "), bulk = !!choosing && !!entities && changeable.length > 1;

  return (
    <>
      {(summary || bulk) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/60 px-3 py-1.5">
          <span className="mr-auto min-w-0">{summary}</span>
          {bulk && <div className="flex items-center gap-2"><span className="text-muted-foreground">Category of {plural(changeable.length, "ticked line")}</span><CategoryPicker size="sm" className="w-48" value={sameCategory(taken.filter((r) => changeable.includes(r.at)).map((r) => nextOf(r).categoryId))} onChange={(id) => pick(changeable, "categoryId", id || null)} ariaLabel="Category of all ticked lines" allowNone noneLabel="No category" placeholder="Set for all…" categories={entities.categories} groups={entities.groups} /></div>}
        </div>
      )}
      <table className="w-full min-w-[40rem] border-collapse">
        <thead className="sticky top-0 z-10 bg-muted"><tr className="text-left text-muted-foreground">
          {(ticks || decided) && <th scope="col" className="w-9 py-1.5 pl-3">{ticks ? <Checkbox checked={taken.length === rows.length} indeterminate={taken.length > 0 && taken.length < rows.length} onCheckedChange={(on) => setTicks(rows.map((r) => r.at), on)} aria-label="All transactions" /> : <span className="sr-only">Result</span>}</th>}
          <th scope="col" className={head}>Date</th>{showsAccount && <th scope="col" className={head}>Account</th>}<th scope="col" className={head}>Payee</th><th scope="col" className={head}>Category</th><th scope="col" className={head}>Notes</th>{showsCleared && <th scope="col" className={head}>Status</th>}{showsRemarks && <th scope="col" className={cn(head, "whitespace-nowrap")}>Good to know</th>}<th scope="col" className={cn(head, "text-right")}>Amount</th>
        </tr></thead>
        <tbody ref={body}>
          {kinds.map(({ kind, title }) => { const own = rows.filter((r) => r.line.kind === kind); return [...(kinds.length > 1 ? [heading(title, own.length)] : []), ...own.flatMap(row)]; })}
          {out.length > 0 && [heading("Left out", out.length), ...out.flatMap(row)]}
        </tbody>
      </table>
    </>
  );
}

/** The category all of them have; nothing where they differ or have none. */
const sameCategory = (ids: (string | null)[]): string => (ids.length && ids.every((id) => id === ids[0]) ? ids[0] ?? "" : "");
