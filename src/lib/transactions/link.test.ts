import { useTransactionsLink, type TransactionsLink } from "./link";

const link = { budgetSyncId: "b", title: "A figure" } as TransactionsLink, store = () => useTransactionsLink.getState();
it("keeps only the last thing another page asked for, and gives it once", () => {
  store().hand(link); store().ask({ budgetSyncId: "b", filter: { closed: true } }); expect(store().link).toBeNull(); expect(store().asked?.filter).toEqual({ closed: true });
  store().hand(link); expect(store().asked).toBeNull(); expect(store().take("b")).toBe(link); expect(store().take("b")).toBeNull();
  store().ask({ budgetSyncId: "b", filter: {} }); store().take("b"); expect(store().asked).toBeNull();
});
