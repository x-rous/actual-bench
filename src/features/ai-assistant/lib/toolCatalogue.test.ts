import { CHANGE_SUBJECTS } from "@/lib/ai/changes/types";
import { AI_TOOLS } from "@/lib/ai/tools/definitions";
import { CATALOGUE, catalogueFor } from "./toolCatalogue";

it("lists every lookup and every kind of change once, each with words of its own", () => {
  const lookups = CATALOGUE.filter((g) => !g.change).flatMap((g) => g.entries), changes = CATALOGUE.filter((g) => g.change).flatMap((g) => g.entries);
  expect(lookups.map((e) => e.id).sort()).toEqual(Object.keys(AI_TOOLS).sort());
  expect(changes.map((e) => e.named.split(" ").at(-1)).sort()).toEqual([...CHANGE_SUBJECTS].sort());
  for (const field of ["title", "about", "example"] as const) { const said = [...lookups, ...changes].map((e) => e[field]); expect(said.every(Boolean)).toBe(true); if (field !== "title") expect(new Set(said).size).toBe(said.length); }
});

it("finds a lookup by its name, with or without underscores, and by what it is about", () => {
  const found = (search: string, changes = true) => catalogueFor(search, changes).flatMap((g) => g.entries.map((e) => e.id));
  expect(found("check_payments")).toEqual(["check_payments"]); expect(found("Check Payments")).toContain("check_payments"); expect(found("subscriptions")).toContain("list_schedules");
  expect(found("loan")).toContain("change_loans"); expect(found("loan", false)).not.toContain("change_loans"); expect(found("zzz")).toEqual([]);
});
