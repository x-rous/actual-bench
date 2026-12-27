import type { ChangeItem, Step } from "@/lib/ai/changes/types";
import { changeFigures } from "./changeFigures";

const line = (now: string | null, next: string | null, ...steps: object[]): ChangeItem => ({ what: "x", now, next, steps: steps as Step[] });
const budget = (before: number, after: number) => ({ do: "budget", before, after }), entry = (amount: number) => ({ do: "addEntry", values: { amount } });

it("adds up only lines that are the same kind of amount", () => {
  expect(changeFigures([line("100.00", "150.00", budget(10_000, 15_000)), line("1,020.00", "1,000.00", budget(102_000, 100_000))])).toEqual({ differences: ["+50.00", "-20.00"], total: { label: "Total difference", value: "+30.00" } });
  expect(changeFigures([line(null, "Shop, Food", { do: "create" }, entry(-1_250)), line(null, "Cafe", entry(-750))])).toEqual({ differences: null, total: { label: "Total", value: "-20.00" } });
  expect(changeFigures([line("0.00", "60.00 (usual 59.30)", budget(0, 6_000))]).differences).toEqual(["+60.00"]);
  // A budget and an entry in one change have no total, and only the line that is an amount has a difference.
  expect(changeFigures([line("100.00", "150.00", budget(10_000, 15_000)), line("0.00", "5.00", entry(500))])).toEqual({ differences: ["+50.00", "+5.00"], total: null });
  expect(changeFigures([line("5.1%", "4.5%", { do: "bench" }), line("100.00", "150.00", budget(10_000, 15_000))])).toEqual({ differences: [null, "+50.00"], total: null });
  expect(changeFigures([line("5.1%", "4.5%", { do: "bench" })]).differences).toBeNull();
  expect(changeFigures([line("100.00", "150.00", budget(10_000, 15_000))]).total).toBeNull();
});
