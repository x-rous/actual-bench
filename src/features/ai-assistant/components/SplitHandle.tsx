"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

export type Split = { value: number; min: number; max: number; set: (value: number) => void };

/** How much of the width one of two panes takes, in percent. Kept in this browser. */
export function useSplit(name: string, normal: number, min: number, max: number): Split {
  const key = `actual-bench:ai-split-${name}`;
  const fitting = (value: number) => Math.round(Math.min(max, Math.max(min, value)) * 10) / 10;
  const [value, setValue] = useState(() => { try { return fitting(Number(localStorage.getItem(key)) || normal); } catch { return normal; } });
  return { value, min, max, set: (next) => { setValue(fitting(next)); try { localStorage.setItem(key, String(fitting(next))); } catch { /* Storage is off: it lasts until the page is left. */ } } };
}

/** The edge between two panes: dragged with the mouse, or moved with the arrow keys. `sizes` is the pane it makes larger or smaller. */
export function SplitHandle({ split, sizes, label, className }: { split: Split; sizes: "left" | "right"; label: string; className?: string }) {
  const step = sizes === "left" ? 2 : -2;
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuemin={split.min} aria-valuemax={split.max} aria-valuenow={split.value} tabIndex={0} title="Drag to resize"
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => {
        const box = e.currentTarget.hasPointerCapture(e.pointerId) ? e.currentTarget.parentElement?.getBoundingClientRect() : null;
        if (box?.width) split.set(((sizes === "left" ? e.clientX - box.left : box.right - e.clientX) / box.width) * 100);
      }}
      onKeyDown={(e) => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault(); split.set(split.value + (e.key === "ArrowRight" ? step : -step)); }}
      className={cn("relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none outline-none hover:bg-primary/20 focus-visible:bg-primary/30", className)} />
  );
}
