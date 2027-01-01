import { KEPT_ENTRIES, markOf } from "@/lib/period-close/model";
import { readChanges, readMonthMarks } from "./reads";

const runQuery = jest.fn();
jest.mock("@/lib/api/query", () => ({ runQuery: (...a: unknown[]) => runQuery(...a) }));
jest.mock("@/lib/actual", () => ({ ...jest.requireActual("@/lib/actual"), getTransport: () => ({ getAccounts: async () => [], getCategoryGroups: async () => ({ groups: [], categories: [] }) }) }));
const connection = { id: "c", mode: "http-api" } as never, before = { entries: [["x", "2026-10-03", -500, "a", null]], balances: [["a", 1_000]] } as never;
/** Answers with the amount of the one entry as it is at each read, and a balance that includes it. */
const answer = (amounts: number[]) => { let at = 0; const now = () => amounts[Math.min(at++, amounts.length - 1)]; runQuery.mockImplementation(async (_c: unknown, { ActualQLquery: q }: { ActualQLquery: { groupBy?: unknown } }) => ({ data: q.groupBy ? [{ account: "a", total: 1_500 + now() }] : [{ id: "x", date: "2026-10-03", amount: now(), account: "a", category: null }] })); };

it("takes the entries and the balances of a closed month from one moment", async () => {
  answer([-500, -600]); const { changes, older, now } = await readChanges(connection, "2026-10", before);
  expect(now).toEqual({ entries: [["x", "2026-10-03", -600, "a", null]], balances: [["a", 900]] }); expect(changes).toHaveLength(1); expect(older).toEqual([]);
});
it("compares nothing while the month keeps changing", async () => {
  answer(Array.from({ length: 30 }, (_, i) => -i)); await expect(readChanges(connection, "2026-10", before)).rejects.toThrow(/being changed in Actual/);
});
it("leaves out a month with more entries than a close keeps, as its page compares only balances", async () => {
  const entry = (id: string, date: string) => ({ id, date, amount: 1, account: "a", category: null });
  runQuery.mockResolvedValue({ data: [entry("x", "2026-09-03"), ...Array.from({ length: KEPT_ENTRIES + 1 }, (_, i) => entry(`e${i}`, "2026-10-03"))] });
  expect(await readMonthMarks(connection, ["2026-09", "2026-10"])).toEqual({ "2026-09": markOf([["x", "2026-09-03", 1, "a", null]]) });
});
