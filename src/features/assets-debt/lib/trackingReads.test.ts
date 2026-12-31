import { readTracking, ruleAccounts } from "./trackingReads";

const rule = (...accounts: string[]) => ({ conditions: accounts.map((value) => ({ field: "account", operator: "equals", value })) }) as never;

describe("the accounts a payment rule can find payments in", () => {
  it("is every open account when a rule names none", () => {
    expect(ruleAccounts([rule()], ["a", "b", "loan"], "loan").sort()).toEqual(["a", "b"]);
  });

  it("keeps the accounts other rules name, even when they are not open, next to the open ones", () => {
    expect(ruleAccounts([rule(), rule("closed")], ["a", "loan"], "loan").sort()).toEqual(["a", "closed"]);
  });

  it("is only the named accounts when every rule names some, never the loan's own account, and none without rules", () => {
    expect(ruleAccounts([rule("x"), rule("y", "loan")], ["a"], "loan").sort()).toEqual(["x", "y"]);
    expect(ruleAccounts([], ["a"], "loan")).toEqual([]);
  });
});

describe("a loan as it stood on an earlier day", () => {
  const row = (id: string, date: string, amount: number) => ({ id, date, amount, isChild: false, isParent: false, accountId: "loan", transferId: null, payeeId: null });
  const rows = [row("start", "2026-08-01", -100000), row("oct", "2026-10-28", 1000), row("nov", "2026-11-28", 1000), row("ahead", "2027-01-28", 1000)];
  const read = (mode: string, balance: number, dates: { today: string; balancesOn?: string }) => readTracking({
    mode, getPayees: async () => [], listTransactionsForSync: async () => rows, getAccountBalances: async () => new Map([["loan", balance]]),
  } as never, { loanAccountId: "loan", from: "2026-08-01", ruleAccountIds: [], sync: false, ...dates });

  it("compares the balance of now with the entries of now, in both modes, and leaves out what came later", async () => {
    for (const [mode, balance] of [["browser-api", -980], ["http-api", -970]] as const) {
      const past = await read(mode, balance, { today: "2026-10-31", balancesOn: "2026-12-31" });
      expect(past.complete).toBe(true);
      expect(past.loanRows.map((r) => r.id)).toEqual(["start", "oct"]);
    }
  });

  it("still notices entries that are missing", async () => {
    expect((await read("browser-api", -950, { today: "2026-10-31", balancesOn: "2026-12-31" })).complete).toBe(false);
  });

  it("keeps entries dated ahead when it is read as of today", async () => {
    const now = await read("browser-api", -980, { today: "2026-12-31" });
    expect(now.complete).toBe(true);
    expect(now.loanRows).toHaveLength(4);
  });
});
