import type { Category } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import { transactionsFilter } from "./UsageInspectorDrawer";

jest.mock("next/navigation", () => ({ useRouter: jest.fn() }));
const entry = (id: string, groupId: string, more = {}) => ({ entity: { id, name: id, groupId }, isNew: false, isDeleted: false, ...more }), categories = { a: entry("a", "g"), b: entry("b", "g", { isNew: true }), c: entry("c", "other") } as unknown as StagedMap<Category>;
it("opens what was counted: also in closed accounts, and a group as its saved categories", () => {
  expect(transactionsFilter("account", "x", "Bank", categories)).toMatchObject({ closed: true, base: { accounts: { ids: ["x"], not: false } } });
  expect(transactionsFilter("categoryGroup", "g", "Food", categories)?.base?.categories.ids).toEqual(["a"]);
  expect(transactionsFilter("tag", "x", "Trip", categories)?.base?.tags).toEqual({ names: ["#trip"], match: "any", none: false, not: false });
  expect(transactionsFilter("schedule", "x", "Rent", categories)).toBeNull();
});
