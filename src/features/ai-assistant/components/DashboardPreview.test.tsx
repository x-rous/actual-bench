import { render, screen } from "@testing-library/react";
import type { ChangeItem } from "@/lib/ai/changes/types";
import { DashboardPreview } from "./DashboardPreview";

const card = (name: string, box: { x: number; y: number; width: number; height: number }): ChangeItem => ({ what: `Card "${name}"`, now: null, next: "total, this month, 6 of 12 columns wide", steps: [{ do: "create", kind: "dashboardCard", ref: name, values: { ...box, type: "summary-card", meta: null } }] });

it("draws new cards where they will stand, counted from the first new row", () => {
  render(<DashboardPreview items={[card("In", { x: 0, y: 7, width: 6, height: 2 }), card("Out", { x: 6, y: 7, width: 6, height: 2 }), card("Trend", { x: 0, y: 9, width: 12, height: 3 })]} />);
  const at = (name: string) => screen.getByText(name).closest("li")!.style;
  expect([at("Out").gridColumn, at("Out").gridRow, at("Trend").gridRow]).toEqual(["7 / span 6", "1 / span 2", "3 / span 3"]);
  expect(screen.getAllByText("total, this month")).toHaveLength(3);
});

it("draws nothing for a single card or another change", () => {
  const { container } = render(<DashboardPreview items={[card("In", { x: 0, y: 0, width: 6, height: 2 }), { what: "Tag", now: null, next: "new", steps: [{ do: "create", kind: "tag", ref: "t", values: { name: "x" } }] }]} />);
  expect(container).toBeEmptyDOMElement();
});
