import { begun, notSaved, saved } from "./drafts";
import { testEntry } from "./testing";

const row = testEntry("t"), category = { categoryId: "fun" }, notes = { notes: "x" };

it("keeps a cell that failed when another one of the entry is saved after it", () => {
  const both = begun(begun(undefined, row, category), row, notes);
  expect(both).toEqual({ row, state: "saving", patch: { ...category, ...notes } });
  const one = notSaved(both, row, category, "It was changed.", false);
  expect(one.state).toBe("saving");
  expect(saved(one, notes, true)).toEqual({ row, state: "failed", patch: category, reason: "It was changed." });
});

it("keeps it too when the other cell is typed only later, and lets go of it once it is typed again", () => {
  const failed = notSaved(begun(undefined, row, category), row, category, "Offline.", true);
  expect(saved(begun(failed, row, notes), notes, true)).toMatchObject({ state: "failed", patch: category, reason: "Offline." });
  expect(saved(begun(failed, row, category), category, true)).toBeNull();
  const payee = notSaved(begun(undefined, row, { newPayee: "Baker" }), row, { newPayee: "Baker" }, "Offline.", true);
  expect(saved(begun(payee, row, { payeeId: "shop" }), { payeeId: "shop" }, true)).toBeNull();
});

it("holds everything that failed, to be tried again together", () => {
  const first = notSaved(begun(begun(undefined, row, category), row, notes), row, category, "A", false);
  expect(notSaved(first, row, notes, "B", true)).toEqual({ row, state: "failed", patch: { ...category, ...notes }, reason: "B" });
});
