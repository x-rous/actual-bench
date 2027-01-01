import { evidenceSchema, KEPT_OF_CARD, KEPT_ROWS } from "@/lib/period-close/model";
import type { CheckResult } from "./checks";
import { buildSnapshot, type Look } from "./snapshot";

const passed: CheckResult = { status: "passed", summary: "", findings: [], fixes: [] };
const record = (more: Partial<Look["results"]>) => buildSnapshot({ reason: "", span: { month: "2026-12", start: "2026-12-01", end: "2026-12-31", cutoff: "2026-12-31", today: "2027-01-05" }, look: {
  results: { balances: passed, unreconciled: passed, quality: passed, schedules: passed, budget: passed, cards: passed, loans: passed, ...more }, at: "2027-01-05T00:00:00Z", balances: { read: { accounts: [] }, rows: [] }, figures: {}, figuresError: null, budget: null, tasks: [], planning: null,
  kept: { settings: { exclude: [], closing: { kind: "manual" } }, bills: { from: "2026-12-08", through: "2027-01-07" } },
} as unknown as Look });

it("says where there were more lines than it keeps, and never holds more than can be saved", () => {
  const schedule = { key: "s", name: "Rent", due: "2026-12-01", expectedMinor: 1, upToMinor: null, entry: null, similar: null, state: "recorded" as const, note: null };
  const bill = { key: "b", dueDate: "2026-12-10", dueMinor: 1, paidMinor: 1, leftMinor: 0, label: "Paid in full", detail: "", tone: "good" as const, carried: false, statement: null };
  const { evidence } = record({ schedules: { ...passed, evidence: { schedules: Array(KEPT_ROWS + 1).fill(schedule) } }, cards: { ...passed, evidence: { cards: [{ id: "c", name: "Visa", note: null, statements: [], bills: Array(KEPT_OF_CARD + 2).fill(bill) }] } } });
  expect(evidence!.cut).toEqual(["cards", "schedules"]); expect(evidence!.schedules).toHaveLength(KEPT_ROWS); expect(evidence!.cards![0]!.bills).toHaveLength(KEPT_OF_CARD);
  expect(evidenceSchema.safeParse(evidence).success).toBe(true);
  expect(record({ schedules: { ...passed, evidence: { schedules: [schedule] } } }).evidence).not.toHaveProperty("cut");
});
it("keeps apart what could not be read at all", () => {
  const findings = [{ key: "unsupported", text: "Credit Cards", detail: "1 saved record cannot be read by this version", unknown: true as const }, { key: "bill:1", text: "Visa", detail: "To be paid" }];
  expect(record({ cards: { ...passed, findings } }).checks.find((c) => c.id === "cards")!.unread).toEqual(["Credit Cards: 1 saved record cannot be read by this version"]);
});
