"use client";

import { cn } from "@/lib/utils";
import { useBudgetEditsStore } from "@/store/budgetEdits";
import { currentMonth, formatMonthLabel, monthElapsedFraction } from "@/lib/budget/monthMath";

/**
 * Sticky column header for a single month: full-name label plus a status dot.
 *
 *   transparent — month loaded, no staged edits
 *   amber  — month has unsaved staged changes
 *   gray   — month not yet created on the server
 *
 * Subscribes to the edits map only enough to know whether *any* key starts
 * with `${month}:`, so re-renders are scoped to changes for this column.
 *
 * Available months are clickable: selecting the header picks the whole month so
 * the details panel shows a month overview and the editable month note.
 */
export function MonthColumnHeader({
  month,
  availableMonths,
  isSelected,
  onSelect,
  onContextMenuRequest,
  /** Current date, passed daily-refreshed from the grid so the marker doesn't
   *  go stale on a long-lived page. Defaults to now for standalone/test use. */
  today,
  inCrosshair,
}: {
  month: string;
  availableMonths: string[];
  isSelected?: boolean;
  onSelect?: (month: string) => void;
  /** Right-click the header to act on every category in this month. */
  onContextMenuRequest?: (month: string, x: number, y: number) => void;
  today?: Date;
  /** F-083: this is the focused cell's column (crosshair axis tint). */
  inCrosshair?: boolean;
}) {
  const hasStagedEdits = useBudgetEditsStore((s) =>
    Object.keys(s.edits).some((k) => k.startsWith(`${month}:`))
  );
  const isAvailable = availableMonths.includes(month);

  // RD-067: how far through the current month "today" is, for a subtle marker on
  // the current-month column (so a spending bar reads as fair — 80% spent on the
  // 5th ≠ on the 25th). Derived from the same `today` used for the current-month
  // check so both stay in sync across a midnight/month boundary.
  const now = today ?? new Date();
  const nowMonth = Number.isFinite(now.getTime())
    ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
    : currentMonth();
  const isCurrentMonth = month === nowMonth;
  const elapsedFraction = isCurrentMonth ? monthElapsedFraction(month, now) : null;
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const elapsedText = isCurrentMonth ? `, day ${now.getDate()} of ${daysInMonth}` : "";

  const label = formatMonthLabel(month, "long");

  const dotColor = !isAvailable
    ? "bg-muted-foreground/40"
    : hasStagedEdits
    ? "bg-amber-400 dark:bg-amber-500"
    : "bg-transparent";

  const dotTitle = !isAvailable
    ? "Month not yet created on server"
    : hasStagedEdits
    ? "Has unsaved staged changes"
    : "Loaded, no staged changes";

  const selectable = isAvailable && onSelect != null;

  // Hit-testable tooltip on the whole header (the 1px marker itself can't reliably
  // receive hover): surfaces "today, day X of Y" for the current month, plus the
  // select hint when selectable.
  const headerTitle = isCurrentMonth
    ? `Today${elapsedText}${selectable ? ` - select ${label}` : ""}`
    : selectable
    ? `Select ${label}`
    : undefined;

  return (
    <div
      className={cn(
        "relative h-7 px-2 flex items-center justify-end gap-1.5 border-b-2 text-xs sticky top-0 z-20",
        isCurrentMonth ? "font-bold" : "font-semibold",
        // Every state needs an OPAQUE background: the header is sticky, so a
        // translucent one lets the cells scroll visibly behind it. The
        // current-month tint is painted as an overlay below instead.
        isSelected
          ? "border-primary/70 bg-muted text-foreground"
          : isCurrentMonth
          ? "border-primary bg-muted text-foreground"
          : "border-border bg-muted text-foreground",
        // Hover has to stay opaque for the same reason the base does: this
        // header is sticky, and a translucent hover let the rows scroll
        // through it. Brightness shifts the solid colour instead.
        selectable && "cursor-pointer hover:brightness-95 dark:hover:brightness-125"
      )}
      aria-label={`Month: ${label}${isCurrentMonth ? ` (current month${elapsedText})` : ""}`}
      {...(headerTitle ? { title: headerTitle } : {})}
      // To scroll to it. `data-month-header` says that it can be selected.
      data-month-column={month}
      // Always present on the current-month header (even when the month is not
      // yet available/selectable) so orientation can reliably scroll to it.
      {...(isCurrentMonth ? { "aria-current": "date" as const, "data-current-month-header": "" } : {})}
      {...(selectable
        ? {
            role: "button",
            tabIndex: 0,
            "data-month-header": month,
            "aria-pressed": isSelected ?? false,
            onClick: () => onSelect(month),
            onContextMenu: (e: React.MouseEvent) => {
              if (!onContextMenuRequest) return;
              e.preventDefault();
              onSelect(month);
              onContextMenuRequest(month, e.clientX, e.clientY);
            },
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(month);
              }
            },
          }
        : {})}
    >
      {isCurrentMonth && !isSelected && (
        <span
          className="pointer-events-none absolute inset-0 bg-primary/5"
          aria-hidden="true"
        />
      )}
      {inCrosshair && !isSelected && (
        <span className="pointer-events-none absolute inset-0 bg-primary/[0.08]" aria-hidden="true" />
      )}
      <span
        className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotColor}`}
        title={dotTitle}
        aria-hidden="true"
      />
      <span className="truncate">{label}</span>

      {elapsedFraction !== null && (
        <span
          className="pointer-events-none absolute bottom-0 w-px h-2 bg-primary/70 rounded-t"
          style={{ left: `${elapsedFraction * 100}%` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
