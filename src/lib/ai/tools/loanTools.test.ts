import { runTerms, type LoanTrial } from "@/features/assets-debt/lib/loanTrial";
import { newSimulation, openingRate, type SimulationState } from "@/features/assets-debt/lib/simulatorModel";
import { runAiTool } from "./run";
import type { LoanFact, ToolSource } from "./source";

/** Trying changes on a loan. Made-up figures; the plain ones are checked against sums done here, not against the engine. */

const TODAY = "2026-06-15";
const terms = (more: Partial<SimulationState> = {}): SimulationState => ({ ...newSimulation({ currency: "USD", minorDigits: 2, today: "2026-01-01" }), principalMinor: 1_200_000, termMonths: 12, startDate: "2026-01-01", rates: [{ ...openingRate("2026-01-01"), annualRateDecimal: "0" }], ...more });
const trialOf = (simulation: SimulationState): LoanTrial => ({ simulation, tracked: false, changesFrom: "2026-06-16", run: (sim) => runTerms(sim) });
const fact = (more: Partial<LoanFact> = {}) => ({ id: "l", name: "Car", state: "active", lent: false, schedule: null, ...more }) as LoanFact;
const ask = (input: unknown, sim = terms(), more: Partial<LoanFact> = {}) => runAiTool({ today: TODAY, loans: async () => [fact(more)], loanTrial: async () => trialOf(sim) } as unknown as ToolSource, "simulate_loan", input);
const run = async (...args: Parameters<typeof ask>) => { const a = await ask(...args); if (!a.ok) throw new Error(a.error); return { ...a.result, said: a.result.notes!.join(" ") }; };
const refused = async (...args: Parameters<typeof ask>) => { const a = await ask(...args); if (a.ok) throw new Error("not refused"); return a.error; };
const cents = (cell: unknown) => Math.round(Number(String(cell).replace(/,/g, "")) * 100);
const NEW = { amount: "200000", rate_percent: "6", term_months: 240, start_date: "2026-07-01" };

describe("a new loan", () => {
  it("has the repayment of the annuity formula, and pays the amount and its interest", async () => {
    const r = await run(NEW), i = 0.06 / 12, annuity = (20_000_000 * i) / (1 - (1 + i) ** -240);
    // Interest counted by the day is not exactly a twelfth of a year.
    expect(Math.abs(cents(r.totals!.repayment) - annuity)).toBeLessThan(annuity * 0.005);
    expect(cents(r.totals!["paid in all"])).toBe(20_000_000 + cents(r.totals!["total interest"]));
    expect(r.totals!["paid off on"]).toBe("2046-07-01"); expect(r.columns).toEqual(["year end", "balance"]); expect(r.rows![0][0]).toBe("2026-12-31"); expect(r.rows!.at(-1)).toEqual(["2046-12-31", "0.00"]);
    expect(r.chart).toEqual({ type: "line", columns: ["balance"] });
  });
  it("without interest is the amount by the months", async () => {
    const r = await run({ amount: "1200", rate_percent: "0", term_months: 12, start_date: "2026-07-01", versions: [{ changes: [{ do: "extra", amount: "100", every: "month" }] }] });
    // 100.00 on 1 August, then 200.00 a month, the extra one always the day after.
    expect(r.totals).toMatchObject({ "as it is: repayment": "100.00", "as it is: paid off on": "2027-07-01", "with changes: repayment": "100.00", "with changes: paid off on": "2027-01-02", "with changes: paid off": "6 months sooner", "with changes: paid in all": "1,200.00", "with changes: interest saved": "0.00" });
  });
  it("says that an extra payment before the first repayment lowers it", async () => {
    const r = await run({ amount: "1200", rate_percent: "0", term_months: 12, start_date: "2026-07-01", versions: [{ changes: [{ do: "extra", amount: "600", date: "2026-07-10" }] }] });
    expect(r.totals).toMatchObject({ "with changes: repayment": "50.00", "with changes: paid off on": "2027-07-01" }); expect(r.said).toContain("lowers the regular repayment instead");
  });
  it("pays the repayment that is chosen from the first one on", async () => {
    const r = await run({ amount: "1200", rate_percent: "0", term_months: 12, start_date: "2026-07-01", versions: [{ changes: [{ do: "repayment", amount: "200" }] }] });
    expect(r.totals).toMatchObject({ "with changes: repayment": "200.00", "with changes: paid off on": "2027-01-01" });
  });
  it("puts two terms side by side", async () => {
    const r = await run({ ...NEW, versions: [{ name: "15 years", term_months: 180 }, { name: "25 years", term_months: 300 }] });
    expect(r.columns).toEqual(["year end", "balance, as it is", "balance, 15 years", "balance, 25 years"]);
    expect(r.totals).toMatchObject({ "15 years: paid off": "5 years sooner", "25 years: paid off": "5 years later" }); expect(cents(r.totals!["25 years: more interest"])).toBeGreaterThan(0);
    expect(cents(r.totals!["15 years: interest saved"])).toBe(cents(r.totals!["as it is: total interest"]) - cents(r.totals!["15 years: total interest"]));
  });
  it("asks for what is missing", async () => {
    expect(await refused({ amount: "1000" })).toContain("amount, rate_percent and term_months"); expect(await refused({ ...NEW, first_payment: "2026-07-01" })).toContain("after 2026-07-01"); expect(await refused({ ...NEW, start_date: "2026-02-30" })).toContain("a date that exists");
  });
});

describe("a loan on the Loans page", () => {
  it("counts what is still to come, and an extra payment once", async () => {
    // 1,000.00 a month from February: five are paid by the middle of June, so 7,000.00 is left.
    const r = await run({ loan: "car", versions: [{ changes: [{ do: "extra", amount: "2000" }] }] });
    expect(r.totals).toMatchObject({ "as it is: still to pay in all": "7,000.00", "as it is: paid off on": "2027-01-01", "with changes: still to pay in all": "7,000.00", "with changes: paid off on": "2026-11-01", "with changes: paid off": "2 months sooner" });
    expect(r.rows).toEqual([["2026-12-31", "1,000.00", "0.00"], ["2027-12-31", "0.00", "0.00"]]);
  });
  const real = terms({ principalMinor: 20_000_000, termMonths: 240, rates: [{ ...openingRate("2026-01-01"), annualRateDecimal: "0.06" }] });
  it("takes an offset as money that lowers the interest and stays there", async () => {
    const r = await run({ loan: "Car", versions: [{ name: "offset", changes: [{ do: "offset", amount: "10000" }, { do: "offset", amount: "100", every: "month", date: "2026-07-15", until: "2026-12-15" }] }, { name: "extra", changes: [{ do: "extra", amount: "10000" }] }] }, real);
    expect(r.columns).toEqual(["year end", "balance, as it is", "balance, offset", "balance, extra", "in offset, offset"]); expect(r.rows![0][4]).toBe("10,600.00");
    expect(cents(r.totals!["offset: interest saved"])).toBeGreaterThan(cents(r.totals!["extra: interest saved"])); expect(r.said).toContain("still belongs to the user");
    expect(r.chart!.columns).toEqual(["balance, as it is", "balance, offset", "balance, extra"]);
  });
  it("adds to the offset a loan has, with the share that counts there", async () => {
    const half = { ...real, offsets: [{ key: "o", placeholderAccountId: "o", effectiveFrom: "2026-01-01", effectiveTo: null, percentageBps: 5_000, basis: "total" as const, capMinor: null, fundScheduledRepayments: false, fundScheduledRepaymentsFrom: null, useActualBalance: false }] };
    const saved = async (sim: SimulationState) => cents((await run({ loan: "Car", versions: [{ changes: [{ do: "offset", amount: "10000" }] }] }, sim)).totals!["with changes: interest saved"]), whole = await saved(real), part = await saved(half);
    expect(part).toBeGreaterThan(0); expect(part).toBeLessThan(whole * 0.7);
  });
  it("shows a new rate in the repayment, and keeps the one chosen for the same day", async () => {
    const on = "2027-01-01", r = await run({ loan: "Car", versions: [{ name: "rate", changes: [{ do: "rate", rate_percent: "5", date: on }] }, { name: "both", changes: [{ do: "rate", rate_percent: "5", date: on }, { do: "repayment", amount: "2000", date: on }] }] }, real);
    expect(r.totals!["rate: repayment"]).toMatch(/^1,4\d\d\.\d\d, then 1,3\d\d\.\d\d from \d+ (Jan|Feb) 2027$/); expect(r.totals!["both: repayment"]).toContain("then 2,000.00 from 01 Jan 2027");
    // Also where the loan is counted by whole periods.
    const whole = await run({ loan: "Car", versions: [{ name: "both", changes: [{ do: "rate", rate_percent: "5", date: on }, { do: "repayment", amount: "2000", date: on }] }] }, { ...real, profile: { ...real.profile, accrual: "per-period" } });
    expect(whole.totals!["both: repayment"]).toContain("then 2,000.00 from 01 Jan 2027");
  });
  it("refuses a chosen repayment that the loan's own terms replace before it is paid", async () => {
    const choose = (date: string) => ({ loan: "Car", versions: [{ name: "more", changes: [{ do: "repayment", amount: "2000", date }] }] });
    const yearly = { ...real, profile: { ...real.profile, recast: "annual" as const } }, dated = { ...real, profile: { ...real.profile, recast: "on-contract-date" as const }, paymentRecasts: [{ key: "r", date: "2027-01-01", note: null }] };
    for (const sim of [yearly, dated]) for (const accrual of [real.profile.accrual, "per-period" as const]) {
      const day = sim === yearly ? "2027-02-01" : "2027-01-01", loan = { ...sim, profile: { ...sim.profile, accrual } } as SimulationState;
      expect(await refused(choose(day), loan)).toContain("before the chosen one is ever paid");
      // The day after it holds.
      const held = await run(choose(day.replace(/01$/, "02")), loan);
      if (sim === dated) expect(held.totals!["more: repayment"]).toContain("then 2,000.00 from 01 Feb 2027");
      else expect(held.said).toContain("paid only until then");
    }
  });
  it("does not take what is paid while only interest is due for the chosen repayment", async () => {
    const phases = [{ from: "2026-01-01", to: "2026-09-30", recastAtEnd: true }] as unknown as SimulationState["phases"];
    for (const accrual of [real.profile.accrual, "per-period" as const]) {
      const loan = { ...real, interestOnly: true, phases, profile: { ...real.profile, accrual } } as SimulationState;
      const choose = (date: string) => ({ loan: "Car", versions: [{ name: "more", changes: [{ do: "repayment", amount: "2000", date }] }] });
      expect(await refused(choose("2026-08-01"), loan)).toContain("before the chosen one is ever paid");
      expect((await run(choose("2026-11-01"), loan)).totals!["more: repayment"]).toContain("2,000.00 from 01 Nov 2026");
    }
  });
  it("tells how long a chosen repayment holds only for the one still in force", async () => {
    const changes = [["2000", "2026-08-01"], ["2100", "2026-10-01"], ["2000", "2026-12-01"]].map(([amount, date]) => ({ do: "repayment", amount, date }));
    const off = { key: "off", kind: "payment-change" as const, effectiveFrom: "2027-01-15", recurrence: null, amountMinor: 300_000, feeTreatment: null, offsetAccountId: null, note: null, enabled: false };
    for (const accrual of [real.profile.accrual, "per-period" as const]) {
      const yearly = { ...real, assumptions: [...real.assumptions, off], profile: { ...real.profile, recast: "annual" as const, accrual } } as SimulationState;
      const r = await run({ loan: "Car", versions: [{ name: "more", changes }] }, yearly);
      // Three are given and one is worked out again; one that is switched off ends nothing.
      expect(r.notes!.filter((n) => n.includes("paid only until then"))).toHaveLength(1);
    }
  });
  it("tries a repayment in place of one saved for the same day, however many are saved", async () => {
    const saved = (key: string, kind: "payment-change" | "extra-repayment", effectiveFrom: string, amountMinor: number) => ({ key, kind, effectiveFrom, recurrence: null, amountMinor, feeTreatment: null, offsetAccountId: null, note: null });
    const many = [...Array.from({ length: 9 }, (_, i) => saved(`x${i}`, "extra-repayment", `2026-0${7 + (i % 3)}-1${i}`, 1_000)), saved("p", "payment-change", "2026-11-01", 300_000)];
    const r = await run({ loan: "Car", versions: [{ name: "more", changes: [{ do: "repayment", amount: "2000", date: "2026-11-01" }] }] }, { ...real, assumptions: [...many.slice(0, 2), many[9], ...many.slice(2, 9)] });
    expect(r.totals!["more: repayment"]).toContain("then 2,000.00 from 01 Nov 2026");
  });
  it("counts a fee that is paid by itself, and not one that is added to the loan", async () => {
    const fee = (feeTreatment: "cash-paid" | "capitalized") => ({ ...terms(), assumptions: [{ key: "f", kind: "fee" as const, effectiveFrom: "2026-08-10", recurrence: null, amountMinor: 5_000, feeTreatment, offsetAccountId: null, note: null }] });
    expect((await run({ loan: "Car" }, fee("cash-paid"))).totals).toMatchObject({ "still to pay in all": "7,050.00", "fees in it": "50.00" });
    // Added to the loan it is paid with the repayments: once.
    expect((await run({ loan: "Car" }, fee("capitalized"))).totals).toMatchObject({ "still to pay in all": "7,050.00", "fees in it": "50.00" });
  });
  it("keeps versions with the same name apart", async () => {
    const extra = (name: string, amount: string) => ({ name, changes: [{ do: "extra", amount }] });
    const r = await run({ loan: "Car", versions: [extra("X", "1000"), extra("X (3)", "2000"), extra("X", "3000")] });
    expect(r.columns).toEqual(["year end", "balance, as it is", "balance, X", "balance, X (3)", "balance, X (4)"]);
    expect(r.totals).toMatchObject({ "X: paid off on": "2026-12-01", "X (3): paid off on": "2026-11-01", "X (4): paid off on": "2026-10-01" });
  });
  it("says so when the payments could not be read for the trial, though the list of loans had them", async () => {
    const source = { today: TODAY, loans: async () => [fact({ tracked: true })], loanTrial: async () => ({ ...trialOf(terms()), unread: "The loan account did not read completely" }) } as unknown as ToolSource;
    const a = await runAiTool(source, "simulate_loan", { loan: "Car" });
    expect(a.ok && a.result.notes!.join(" ")).toContain("could not be read now");
  });
  it("names a last payment that is far above the others", async () => {
    const r = await run({ loan: "Car", versions: [{ changes: [{ do: "repayment", amount: "1200" }] }] }, real);
    expect(r.said).toMatch(/with changes: the last payment is [\d,.]+ on 01 Jan 2046, far above/); expect(cents(r.totals!["with changes: more interest"])).toBeGreaterThan(0);
  });
  it("says why, where a loan is counted by whole periods and a change falls inside one", async () => {
    const r = await run({ loan: "Car", versions: [{ changes: [{ do: "offset", amount: "500", date: "2026-07-10" }] }] }, { ...real, profile: { ...real.profile, accrual: "per-period" } });
    expect(r.said).toContain("all versions count interest by the day"); expect(cents(r.totals!["with changes: interest saved"])).toBeGreaterThan(0);
  });
  it("says when the list of loans has another figure", async () => {
    const schedule = { interestLeftMinor: 1_00, payoffDate: "2030-01-01" } as LoanFact["schedule"];
    expect((await run({ loan: "Car" }, real, { schedule })).said).toContain("The list of loans shows 1.00"); expect((await run({ loan: "Car" }, real)).said).not.toContain("The list of loans");
  });
  it("refuses what cannot be meant", async () => {
    const v = (...changes: object[]) => ({ loan: "Car", versions: [{ changes }] });
    expect(await refused(v({ do: "extra", amount: "1", date: "2026-01-05" }))).toContain("count from 2026-06-15 on"); expect(await refused(v({ do: "extra" }))).toContain("amount above zero"); expect(await refused(v({ do: "rate" }))).toContain("needs rate_percent");
    expect(await refused(v({ do: "rate", rate_percent: "4", every: "year" }))).toContain("stays from its date on"); expect(await refused(v({ do: "extra", amount: "1", until: "2027-01-01" }))).toContain("until goes with every"); expect(await refused(v())).toContain("changes nothing");
    expect(await refused({ loan: "Car", amount: "5" })).toContain("describes a new loan"); expect(await refused({ loan: "Car", versions: [{ term_months: 5 }] })).toContain("has its amount and term already"); expect(await refused({ loan: "Car" }, real, { state: "paid off" })).toContain("is paid off");
    expect(await refused({ loan: "Car" }, terms({ shape: "revolving-credit" }))).toContain("line of credit");
    expect(await refused({ loan: "Car", versions: [{ changes: [{ do: "repayment", amount: "100" }] }] }, real)).toContain("cannot be calculated");
  });
});
