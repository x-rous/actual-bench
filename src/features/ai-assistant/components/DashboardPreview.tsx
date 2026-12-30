import { COLUMNS, type Box } from "@/lib/ai/dashboard";
import type { ChangeItem } from "@/lib/ai/changes/types";

/** The new cards of a prepared dashboard where they will stand, so its shape can be judged before it is made. */
export function DashboardPreview({ items }: { items: readonly ChangeItem[] }) {
  const cards = items.flatMap(({ what, next, steps }) => steps.flatMap((s) => (s.do === "create" && s.kind === "dashboardCard" ? [{ ...(s.values as unknown as Box), name: /^Card "(.*)"$/.exec(what)?.[1] ?? what, shows: (next ?? "").replace(/, [^,]+ wide$|, full width$/, "") }] : [])));
  if (cards.length < 2) return null;
  const top = Math.min(...cards.map((c) => c.y));
  return (
    <figure className="shrink-0 border-b border-border px-3 py-2">
      <figcaption className="mb-1.5 text-muted-foreground">Layout in Actual</figcaption>
      <div className="max-h-80 overflow-y-auto" tabIndex={0} role="group" aria-label="Layout of the new cards">
      <ul className="grid gap-1" style={{ gridTemplateColumns: `repeat(${COLUMNS}, minmax(0, 1fr))`, gridAutoRows: "1.25rem" }}>
        {cards.map((c, i) => (
          <li key={i} title={`${c.name}: ${c.shows}`} style={{ gridColumn: `${c.x + 1} / span ${c.width}`, gridRow: `${c.y - top + 1} / span ${c.height}` }} className="min-w-0 overflow-hidden rounded border border-border bg-muted/40 px-1.5 py-0.5 leading-4">
            <span className="block truncate font-medium">{c.name}</span>
            {c.height > 1 && <span className="block truncate text-[11px] text-muted-foreground">{c.shows}</span>}
          </li>
        ))}
      </ul>
      </div>
    </figure>
  );
}
