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

it("never turns signs around on amounts alone, nor in a format that states them", async () => {
  const others = [there("1", "2026-06-03", -1000, "Bakery"), there("2", "2026-06-04", -2000, "Pharmacy")];
  const csv = await compareStatement(readStatement("in.csv", "Date,Description,Amount\n2026-06-03,REFUND ALPHA,10.00\n2026-06-04,GIFT BETA,20.00\n2026-06-05,BONUS GAMMA,30.00\n"), async () => others);
  expect([csv.turned, csv.signsUnclear, csv.missing.map((m) => m.minor)]).toEqual([false, true, [1000, 2000, 3000]]);
  const line = (id: number, day: string, amount: string, name: string) => `<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>${day}<TRNAMT>${amount}<FITID>${id}<NAME>${name}</STMTTRN>`;
  const ofx = readStatement("in.ofx", `OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>${line(1, "20260603", "10.00", "Bakery")}${line(2, "20260604", "20.00", "Pharmacy")}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`);
  expect(await compareStatement(ofx, async () => others)).toMatchObject({ turned: false, signsUnclear: false, missing: [{ minor: 1000, id: "1" }, { minor: 2000 }] });
});

it("does not call it the same payment when only the bank's reference is the same", async () => {
  const file = readStatement("a.csv", "Date,Description,Reference,Amount\n2026-06-03,Groceries,1234,-10.00\n");
  const found = await compareStatement(file, async () => [{ ...there("1", "2026-06-03", -10000, "Rent"), importedId: "1234" }]);
  expect(found.unsure).toHaveLength(1); expect(found.unsure[0].amountDiffers).toBeUndefined();
});

it("does not take the order of two columns without a heading for a direction", async () => {
  const text = (a: string, b: string) => `Date,Description,${a},${b}\n2026-06-03,Bakery,10.00,0.00\n2026-06-04,Employer,0.00,20.00\n2026-06-05,Kiosk,3.00,0.00\n`;
  const at = (found: Awaited<ReturnType<typeof compareStatement>>) => [found.signsUnclear, found.inActual];
  expect(readStatement("a.csv", text("Debit", "Credit"))).toMatchObject({ signed: true });
  const plain = readStatement("a.csv", text("Sum 1", "Sum 2"));
  expect([plain.signed, plain.guessed]).toEqual([undefined, true]);
  expect(at(await compareStatement(plain, async () => []))).toEqual([true, 0]);
  // One of the same amount and day can be there by chance, either way round.
  expect(at(await compareStatement(plain, async () => [there("1", "2026-06-03", -1000, "Garage")]))[0]).toBe(true);
  expect(at(await compareStatement(plain, async () => [there("1", "2026-06-03", 1000, "Garage")]))[0]).toBe(true);
  // Two with the same texts say which it is.
  const two = (sign: number) => compareStatement(plain, async () => [there("1", "2026-06-03", -1000 * sign, "Bakery"), there("2", "2026-06-05", -300 * sign, "Kiosk")]);
  expect([await two(1), await two(-1)].map((f) => [f.signsUnclear, f.turned, f.inActual])).toEqual([[false, false, 2], [false, true, 2]]);
});

it("keeps a reference apart from the bank's own number, and what was paid in another currency", async () => {
  const file = readStatement("ref.csv", "Date,Description,Reference,Amount\n2026-06-03,CHEQUE,1234,-10.00\n2026-06-10,CORNER HOTEL USD100.00,88,-367.00\n");
  expect(file.entries).toMatchObject([{ ref: "1234" }, { original: { minor: -10000, currency: "USD" } }]);
  const found = await compareStatement(file, async () => [{ ...there("1", "2026-06-20", 5000, "Salary"), importedId: "1234" }, there("2", "2026-06-13", -10000, "CORNER HOTEL USD100.00")]);
  expect(found.missing.map((m) => m.minor)).toEqual([-1000]);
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
