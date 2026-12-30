import { doublePayments, repeatedPayments, unusualPayments, type Payment } from "./patterns";

let n = 0;
const paid = (payee: string, date: string, minor: number): Payment => ({ id: `t${(n += 1)}`, date, minor, payeeId: payee, payee, account: "Card" });
const monthly = (payee: string, amounts: number[], day = 5) => amounts.map((a, i) => paid(payee, `2026-${String(i + 1).padStart(2, "0")}-${String(day + (i % 3)).padStart(2, "0")}`, a));

it("finds what repeats and what it costs a year, says when the amount changed, and tells what has ended apart", () => {
  const found = repeatedPayments([
    ...monthly("Stream", [1000, 1000, 1000, 1000, 1200, 1200]), ...monthly("Power", [9000, 10100, 8700, 9900, 9100, 10400]), ...monthly("Gym", [5000, 5000, 5000]),
    paid("Domain", "2025-05-02", 3000), paid("Domain", "2026-05-01", 3000),
  ], "2026-06-15");
  expect(found.map((r) => [r.payee, r.every, r.yearMinor, r.nextDate !== null, r.changed?.fromMinor ?? null])).toEqual([["Power", "month", 114_400, true, null], ["Gym", "month", 60_000, false, null], ["Stream", "month", 14_400, true, 1000], ["Domain", "year", 3000, true, null]]);
  expect(found[2].changed!.date).toBe("2026-05-06");
});

it("takes a year from the price, or from the payments of a year where there is no price", () => {
  const bills = (amounts: number[], day = 5) => amounts.map((a, i) => paid("Power", new Date(Date.UTC(2025, i, day + (i % 4))).toISOString().slice(0, 10), a));
  const yearOf = (payments: Payment[], today = "2026-06-30") => repeatedPayments(payments, today).map((r) => [r.yearMinor, r.yearFrom]);
  const varying = [10100, 16000, 12000, 13500, 11000, 15000, 14200, 10500, 12600, 13100, 11900, 15500, 10900, 14100, 12200, 13300, 11100, 14900], year = varying.slice(-12).reduce((a, b) => a + b, 0);
  expect(yearOf(bills(varying))).toEqual([[year, "year"]]);
  // The last bill, high or low, moves the year by no more than itself.
  expect(yearOf(bills([...varying.slice(0, -1), 10_100]))).toEqual([[year - 14_900 + 10_100, "year"]]);
  expect(yearOf(bills(varying.slice(0, 5)), "2025-06-01")).toEqual([[(10100 + 16000 + 12000 + 13500 + 11000) / 5 * 12, "average"]]);
  // A price that went up counts from the first time, and one that went up twice as well.
  expect(yearOf(bills([1000, 1000, 1000, 1000, 1200]), "2025-06-01")).toEqual([[14_400, "price"]]);
  expect(yearOf(bills([1000, 1000, 1000, 1100, 1100, 1100, 1200]), "2025-08-01")).toEqual([[14_400, "price"]]);
  expect(yearOf([paid("Domain", "2025-05-02", 3000), paid("Domain", "2026-05-01", 3300)])).toEqual([[3300, "price"]]);
});

it("finds a subscription among purchases, and takes no shop for one", () => {
  const purchases = [310, 4720, 1830, 9900, 2510, 640, 7350, 3120].map((a, i) => paid("Market", `2026-0${(i >> 1) + 1}-${i % 2 ? "19" : "03"}`, a));
  expect(repeatedPayments(purchases, "2026-04-25")).toEqual([]);
  expect(repeatedPayments([...purchases, ...monthly("Market", [1499, 1499, 1499, 1499], 11)], "2026-04-25")).toMatchObject([{ lastMinor: 1499, times: 4 }]);
});

it("does not take a budget that was not kept up for bills that ended, nor two purchases for a subscription", () => {
  expect(repeatedPayments(monthly("Gym", [5000, 5000, 5000]), "2026-08-01")[0].nextDate).toBe("2026-04-06");
  expect(repeatedPayments([paid("Shop", "2025-05-02", 9000), paid("Shop", "2025-08-01", 300), paid("Shop", "2025-09-15", 800), paid("Shop", "2026-05-01", 9000)], "2026-06-01")).toEqual([]);
});

it("finds a payment made twice, but not a daily habit", () => {
  const twice = [paid("Hotel", "2026-06-01", 40_000), paid("Hotel", "2026-06-02", 40_000)], bus = ["01", "02", "03", "04", "05"].map((d) => paid("Bus", `2026-06-${d}`, 300));
  expect(doublePayments([...twice, ...bus, paid("Rent", "2026-05-01", 100), paid("Rent", "2026-06-01", 100)], "2026-05-01").map((d) => d.second.id)).toEqual([twice[1].id]);
  expect(doublePayments(twice, "2026-06-10")).toEqual([]);
});

it("finds a payment far above what the payee usually gets", () => {
  const list = [...monthly("Vet", [2000, 2500, 2200, 2100, 9000]), ...monthly("Kiosk", [100, 120, 110, 100, 600])];
  expect(unusualPayments(list, "2026-05-01", 5000)).toMatchObject([{ payment: { payee: "Vet", minor: 9000 }, usualMinor: 2150 }]);
});
