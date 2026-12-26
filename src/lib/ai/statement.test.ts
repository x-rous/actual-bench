import type { ActualTransactionSnapshot } from "@/lib/reconciliation/types";
import { compareStatement, readStatement } from "./statement";
import { messagesToSend } from "./window";

const there = (id: string, date: string, amount: number, payeeName: string): ActualTransactionSnapshot => ({ id, accountId: "a", date, amount, payeeId: null, payeeName, importedPayee: payeeName, categoryId: null, categoryName: null, notes: null, cleared: true, reconciled: false, importedId: null, transferId: null, scheduleId: null, isParent: false, isChild: false, parentId: null, splitLines: [] });
const CSV = "Date,Description,Amount\n2026-06-02,COSTCO WHSE 12,-45.10\n2026-06-03,CITY GYM,-30.00\n2026-06-05,SALARY,2500.00\n";
const actual = [there("1", "2026-06-02", -4510, "COSTCO WHSE 12"), there("2", "2026-06-06", 250000, "SALARY"), there("3", "2026-06-04", -999, "Kiosk")];

it("finds what is missing in the account, and what is not in the file", async () => {
  const found = await compareStatement(readStatement("june.csv", CSV), async () => actual);
  expect(found.inActual).toBe(2);
  expect(found.missing).toEqual([expect.objectContaining({ date: "2026-06-03", minor: -3000, text: "CITY GYM" })]);
  expect(found.notInFile.map((t) => t.id)).toEqual(["3"]);
});

it("turns a card's signs around, and picks the reading of the dates that fits", async () => {
  const card = readStatement("card.csv", "Date,Description,Amount\n03/06/2026,COSTCO WHSE 12,45.10\n04/06/2026,CITY GYM,30.00\n05/06/2026,KIOSK,9.99\n");
  expect(card.eitherWay).toBe(true);
  for (const [a, b] of [["2026-06-03", "2026-06-05"], ["2026-03-06", "2026-05-06"]]) {
    const found = await compareStatement(card, async () => [there("1", a, -4510, "COSTCO WHSE 12"), there("2", b, -999, "KIOSK")]);
    expect([found.turned, found.inActual, found.missing.map((m) => m.minor)]).toEqual([true, 2, [-3000]]);
  }
});

it("refuses what is no statement, in words for the user", () => {
  expect(() => readStatement("a.pdf", "%PDF-1.7")).toThrow("Bank Reconciliation");
  expect(() => readStatement("a.csv", "hello")).toThrow("No entries");
});

it("tells the model that a file is there, and never sends its entries", () => {
  const sent = messagesToSend([{ role: "user", parts: [{ type: "text", text: "What is missing?" }, { type: "data-statement", data: readStatement("june.csv", CSV) } as never] }]);
  const text = JSON.stringify(sent);
  expect(text).toContain("3 entries from 2026-06-02 to 2026-06-05");
  expect(text).not.toContain("COSTCO");
});
