import { closingAfter, cycleDates, hasNoStatement } from "./cycles";
import { deriveCardView } from "./derive/cardView";
import { statementDrafts, statementReview } from "./statements";
import { facts, row, setup, snapshot } from "./fixtures/testKit";

const change = { effectiveDate: "2026-06-01", closingDay: 25, dueRule: { kind: "day-of-month" as const, value: 18 }, closingDaysBeforeDue: null };

it("keeps the old billing days before a change and makes one longer cycle at it", () => {
  const { card } = setup({ closingDay: 10, billingChanges: [change] });
  const closes: string[] = [];
  for (let day = "2026-03-31"; closes.length < 4; day = closes.at(-1)!) closes.push(closingAfter(card(), day)!);
  expect(closes).toEqual(["2026-04-10", "2026-05-10", "2026-06-25", "2026-07-25"]);
  expect(cycleDates(card(), "2026-05-10")).toMatchObject({ dueDate: "2026-06-03" });
  expect(cycleDates(card(), "2026-06-25")).toEqual({ periodStart: "2026-05-11", closingDate: "2026-06-25", dueDate: "2026-07-18" });
});

it("keeps every cycle when changed billing days close twice in one month", () => {
  const rule = { dueRule: { kind: "day-of-month" as const, value: 5 }, closingDaysBeforeDue: null };
  const { card } = setup({ closingDay: 1, firstTrackedStatementDate: "2026-01-01", billingChanges: [{ effectiveDate: "2026-01-02", closingDay: 16, ...rule }, { effectiveDate: "2026-03-17", closingDay: 31, ...rule }] });
  const closes = statementDrafts(card(), "2026-03-31", undefined, snapshot([row({ id: "a", date: "2025-12-20", amount: -100 })], { from: "2025-11-01", to: "2026-04-30" }), -100).map((draft) => draft.closingDate);
  expect(closes).toEqual(expect.arrayContaining(["2026-01-16", "2026-02-16", "2026-03-16", "2026-03-31"]));
});

it("tells apart a missing statement, a carried balance, no activity and one the bank did not issue", async () => {
  const view = (test: ReturnType<typeof setup>, rows: Parameters<typeof snapshot>[0], owed: number) => deriveCardView({ card: test.card(), workspace: test.workspace(), snapshot: snapshot(rows), rawSignedBalanceMinor: -owed, today: "2026-05-20" });
  const states = (v: ReturnType<typeof view>) => Object.fromEntries([...v.rows, ...v.otherCycles].map((r) => [r.statement.closingDate, r.cycle]));
  const quiet = setup({}, [facts("2026-02-10", 0, { previousBalanceMinor: 0 })]);
  expect(states(view(quiet, [], 0))).toMatchObject({ "2026-02-10": "recorded", "2026-03-10": "no-activity", "2026-04-10": "no-activity", "2026-06-10": "upcoming" });
  const owing = setup({}, [facts("2026-02-10", 50000, { previousBalanceMinor: 50000 })]);
  expect(states(view(owing, [], 50000))).toMatchObject({ "2026-03-10": "carried" });
  expect(states(view(quiet, [row({ id: "a", date: "2026-03-01", amount: -700 })], 700))).toMatchObject({ "2026-03-10": "missing" });

  // On the closing day its cycle is an estimate, and the open one is the next.
  const closing = deriveCardView({ card: quiet.card(), workspace: quiet.workspace(), snapshot: snapshot([]), rawSignedBalanceMinor: 0, today: "2026-05-10" });
  expect([...closing.rows, ...closing.otherCycles].map((r) => r.statement.closingDate).filter((day) => day >= "2026-05")).toEqual(expect.arrayContaining(["2026-05-10", "2026-06-10"]));
  expect(closing.otherCycles.filter((r) => r.cycle === "upcoming").map((r) => r.statement.closingDate)).toEqual(["2026-06-10"]);

  await quiet.store.getState().setNoStatement("budget", quiet.cardId, quiet.card().revision, ["2026-03-10", "2026-04-10"], true);
  expect(quiet.workspace().statements).toHaveLength(1);
  expect(states(view(quiet, [], 0))).toMatchObject({ "2026-03-10": "not-issued", "2026-04-10": "not-issued", "2026-05-10": "no-activity" });
  // A statement entered for the cycle after all takes the mark back.
  await quiet.store.getState().recordStatement("budget", quiet.cardId, facts("2026-04-10", 0));
  expect([hasNoStatement(quiet.card(), "2026-03-10"), hasNoStatement(quiet.card(), "2026-04-10")]).toEqual([true, false]);
  await quiet.store.getState().undo("budget");
  expect(hasNoStatement(quiet.card(), "2026-04-10")).toBe(true);
});

it("puts a mark on one cycle, also when two closes are near the date given", async () => {
  const rule = { dueRule: { kind: "day-of-month" as const, value: 5 }, closingDaysBeforeDue: null };
  const { card, cardId, store } = setup({ closingDay: 16, billingChanges: [{ effectiveDate: "2026-01-17", closingDay: 31, ...rule }] });
  await store.getState().setNoStatement("budget", cardId, card().revision, ["2026-01-18"], true);
  expect(card().noStatementDates).toEqual(["2026-01-16"]);
  expect([hasNoStatement(card(), "2026-01-16"), hasNoStatement(card(), "2026-01-31")]).toEqual([true, false]);
});

it("carries the balance to a statement whose printed days hold a predicted close", () => {
  const { workspace } = setup({ closingDay: 10, noStatementDates: ["2026-02-10"] }, [
    facts("2026-01-10", 50000, { previousBalanceMinor: 0 }), facts("2026-03-31", 50700, { periodStart: "2026-03-01", previousBalanceMinor: null }),
  ]);
  const last = workspace().statements.find((entry) => entry.closingDate === "2026-03-31")!;
  const read = snapshot([row({ id: "a", date: "2026-01-20", amount: -700 })], { from: "2025-12-01", to: "2026-04-30" });
  expect(statementReview(last, workspace(), read).carriedFrom).toBe("2026-01-10");
});

it("replaces an empty statement that the bank closed some days before the predicted close", async () => {
  jest.useFakeTimers({ now: new Date("2027-01-09T12:00:00Z"), doNotFake: ["setTimeout", "setImmediate", "queueMicrotask", "nextTick"] });
  const { card, cardId, store, workspace } = setup({ closingDay: 10 }, [facts("2026-12-10", 50000), facts("2027-01-08", 0, { minimumDueMinor: 0 })]);
  const empty = workspace().statements.find((entry) => entry.closingDate === "2027-01-08")!;
  await expect((async () => store.getState().setNoStatement("budget", cardId, card().revision, ["2027-01-10"], true))()).rejects.toThrow("has not closed yet");
  await store.getState().setNoStatement("budget", cardId, card().revision, ["2027-01-08"], true, { id: empty.id, revision: empty.revision });
  expect(card().noStatementDates).toEqual(["2027-01-10"]);
  jest.useRealTimers();
});
