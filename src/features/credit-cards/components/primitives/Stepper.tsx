"use client";
import type { KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

type Steps = {
  /** Missing when there is none. */
  older?: () => void;
  newer?: () => void;
};

/** ‹ › in time order, on every screen that shows one of a series of statements or payments. */
export function Stepper({ noun, older, newer }: Steps & { noun: string }) {
  // At either end a button keeps the focus, so the keys go on working: `disabled` would drop it.
  const end = (step: (() => void) | undefined) => ({ "aria-disabled": !step, onClick: step, className: "aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent" });
  return <span role="group" aria-label={`Other ${noun}s`} className="inline-flex shrink-0 items-center">
    <Button size="icon-sm" variant="ghost" aria-label={`Older ${noun}`} title={`Older ${noun} ( [ )`} {...end(older)}><ChevronLeft className="size-4" aria-hidden /></Button>
    <Button size="icon-sm" variant="ghost" aria-label={`Newer ${noun}`} title={`Newer ${noun} ( ] )`} {...end(newer)}><ChevronRight className="size-4" aria-hidden /></Button>
  </span>;
}

/** The keys of the stepper, [ and ]; true when one was pressed outside a field, menu or dialog. */
export function stepKeys(event: KeyboardEvent<HTMLElement>, { older, newer }: Steps) {
  if (event.key !== "[" && event.key !== "]") return false;
  if (event.defaultPrevented || (event.target as HTMLElement).closest("input, textarea, [role=menu], [role=dialog], [role=alertdialog], [role=listbox]")) return false;
  event.preventDefault();
  (event.key === "[" ? older : newer)?.();
  return true;
}
