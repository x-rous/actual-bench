import { overdueNote, type OverdueFigures } from "./overdueNote";

const base: OverdueFigures = {
  count: 1, firstNo: 5, missing: 1, amountMinor: 8_378_91, interestMinor: 5_753_62, sinceDate: "2026-11-27", daysOverdue: 8,
  assumedPaidOn: "2026-12-27", with: "next-installment", nextInstallmentNo: 6, withNextMinor: 8_378_91, restAssumedPaidOn: "2026-12-27",
};

describe("overdueNote", () => {
  it("one Missing installment, paid with the next one", () => {
    expect(overdueNote(base, 2, "2026-12-05")).toBe("Installment 5 (27 Nov 2026) is overdue by 8 days: 8,378.91. The schedule assumes you pay it with installment 6 on 27 Dec 2026.");
  });

  it("one Missing and one within the grace days: says what is paid today and what with the next installment", () => {
    const mixed = { ...base, count: 2, amountMinor: 16_757_82, daysOverdue: 33, assumedPaidOn: "2027-01-27", nextInstallmentNo: 7, restAssumedPaidOn: "2026-12-30" };
    expect(overdueNote(mixed, 2, "2026-12-30")).toBe(
      "2 installments, from installment 5 (27 Nov 2026), are overdue by 33 days: 16,757.82. The schedule assumes you pay 8,378.91 today and 8,378.91 with installment 7 on 27 Jan 2027."
    );
  });

  it("names the day the rest is assumed paid when the restart is after today", () => {
    const mixed = { ...base, count: 2, amountMinor: 16_757_82, daysOverdue: 33, assumedPaidOn: "2027-01-27", nextInstallmentNo: 7, restAssumedPaidOn: "2027-01-02" };
    expect(overdueNote(mixed, 2, "2026-12-30")).toContain("you pay 8,378.91 on 2 Jan 2027 and 8,378.91 with installment 7 on 27 Jan 2027.");
  });
});
