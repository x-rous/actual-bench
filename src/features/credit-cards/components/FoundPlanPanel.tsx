"use client";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ClearedHeader, ClearedStatus } from "@/components/ui/cleared-status";
import type { ActivitySnapshot } from "../lib/activity";
import { peerOf, rowIndex } from "../lib/derive/planAccounts";
import type { PlanCandidate } from "../lib/derive/planDiscovery";
import { HEADER_ROW_HEIGHT, Notes } from "./primitives/DataTable";
import { PanelRow, PanelSection, SidePanel } from "./primitives/SidePanel";
import { MISSING, money, plural, shortDate } from "./primitives/format";

/** What is odd about a found plan, in words; null when nothing is. */
export function foundPlanProblem(candidate: PlanCandidate) {
  if (!candidate.bookings) return "No booking was found: only amounts moved back to the card.";
  return candidate.excessMinor ? `${money(candidate.excessMinor)} more came back to the card than was booked. Look for a missing booking or a wrong tag.` : null;
}

/** The transfers behind a plan that was found, before it is added: what was booked, what came back, and what that leaves. */
export function FoundPlanPanel({ candidate, snapshot, today, canAdd, onAdd, onClose }: {
  candidate: PlanCandidate; snapshot: ActivitySnapshot; today: string; canAdd: boolean; onAdd: () => void; onClose: () => void;
}) {
  const rows = candidate.rowIds.flatMap((id) => rowIndex(snapshot).rows.get(id) ?? []);
  const lines = rows.map((row, index) => ({ row, card: peerOf(row, snapshot), left: -rows.slice(0, index + 1).reduce((sum, entry) => sum + entry.amountMinor, 0) }));
  const problem = foundPlanProblem(candidate);
  return <SidePanel title={candidate.name} description={`${candidate.tag ?? "Whole account"} · ${candidate.accountName}`} onClose={onClose} headerHeight={HEADER_ROW_HEIGHT} className="w-[580px] max-w-[60%]"
    footer={<Button size="sm" disabled={!canAdd} onClick={onAdd}><Plus className="size-3.5" aria-hidden />Add this plan</Button>}
    hint="Nothing is saved until you add the plan, and nothing changes in Actual.">
    <PanelSection title="What the transfers come to">
      <dl>
        <PanelRow label={`Booked${candidate.bookings > 1 ? ` in ${candidate.bookings} transfers` : ""}`} value={money(candidate.originalMinor)} />
        <PanelRow label="Moved back to the card" value={money(candidate.movedBackMinor)} />
        <PanelRow strong label={candidate.excessMinor ? "Moved back too much" : "Remaining"} value={money(candidate.excessMinor || candidate.remainingMinor)} />
      </dl>
      {problem && <p role="status" className="mt-2 text-xs text-amber-800 dark:text-amber-300">{problem}</p>}
    </PanelSection>
    <section aria-label="Transactions of this plan">
      <h3 className="px-4 pt-3 pb-2 text-xs font-semibold text-muted-foreground">{plural(lines.length, "transfer")}</h3>
      <table className="w-full table-fixed text-xs">
        <thead className="border-y bg-muted/40 text-muted-foreground"><tr>
          <th scope="col" className="w-24 py-1.5 pl-4 text-left font-medium">Date</th>
          <th scope="col" className="w-28 px-2 text-left font-medium">What it did</th>
          <th scope="col" className="w-24 px-2 text-right font-medium">Amount</th>
          <th scope="col" className="w-24 px-2 text-right font-medium">Left after it</th>
          <th scope="col" className="px-2 text-left font-medium">Notes</th>
          <th scope="col" className="w-10 pr-4 text-center font-medium"><ClearedHeader /></th>
        </tr></thead>
        <tbody>{lines.map(({ row, card, left }) => <tr key={row.id} className="border-b border-border/60">
          <td className="py-1.5 pl-4 whitespace-nowrap tabular-nums">{shortDate(row.date, today)}</td>
          <td className="px-2">{row.amountMinor < 0 ? "Booked" : "Moved back"}</td>
          <td className="px-2 text-right tabular-nums">{money(Math.abs(row.amountMinor))}</td>
          <td className="px-2 text-right tabular-nums">{money(left)}</td>
          <td className="min-w-0 px-2"><Notes notes={row.notes || card?.notes || null} /></td>
          <td className="pr-4 text-center">{card ? <ClearedStatus cleared={card.cleared} /> : MISSING}</td>
        </tr>)}</tbody>
      </table>
    </section>
  </SidePanel>;
}
