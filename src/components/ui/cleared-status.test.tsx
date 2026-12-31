import { render, screen } from "@testing-library/react";
import { ClearedStatus } from "./cleared-status";

it("says and draws each state, and a reconciled entry is a lock whatever else it is", () => {
  const { rerender, container } = render(<ClearedStatus cleared />), drawn = () => container.querySelector("svg")!.getAttribute("class");
  expect(screen.getByRole("img", { name: "Cleared" })).toHaveAttribute("title", "Cleared"); expect(drawn()).toContain("fill-green");
  rerender(<ClearedStatus cleared={false} />); expect(screen.getByRole("img", { name: "Not cleared" })).toBeInTheDocument(); expect(drawn()).toContain("circle-check"); expect(drawn()).not.toContain("fill-green");
  rerender(<ClearedStatus cleared={null} />); expect(screen.getByRole("img", { name: "Clearing unknown" })).toBeInTheDocument();
  rerender(<ClearedStatus cleared reconciled title="Stays" />); expect(screen.getByRole("img", { name: "Reconciled" })).toHaveAttribute("title", "Stays"); expect(drawn()).toContain("lock");
});
