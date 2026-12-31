import { fireEvent, render, screen } from "@testing-library/react";
import { buildAccountOptions } from "@/components/ui/entity-options";
import { FacetList } from "./FacetList";

const account = (id: string, offBudget: boolean) => ({ id, name: `Account ${id}`, offBudget, closed: false, groupId: "g" });

it("lists a group with accounts on both sides of the budget twice, each time with its own accounts", () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {}), change = jest.fn();
  const options = buildAccountOptions([account("a", false), account("b", false), account("c", true), account("d", true)], [{ id: "g", name: "Family" }], {});
  render(<FacetList options={options} selected={[]} onChange={change} ariaLabel="Accounts" />);
  const groups = screen.getAllByRole("checkbox", { name: "All of Family" }); expect(groups).toHaveLength(2);
  fireEvent.click(groups[1]); expect(change).toHaveBeenCalledWith(["c", "d"]);
  expect(error).not.toHaveBeenCalled(); error.mockRestore();
});

describe("choosing with few clicks", () => {
  const options = [{ id: "1", name: "Coffee House" }, { id: "2", name: "Coffee Corner" }, { id: "3", name: "Bakery" }];
  const search = (value: string) => { const field = screen.getByRole("textbox"); fireEvent.change(field, { target: { value } }); return field; };
  it("takes the first one found with Enter", () => {
    const change = jest.fn(); render(<FacetList options={options} selected={["3"]} onChange={change} ariaLabel="Payees" />);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" }); expect(change).not.toHaveBeenCalled();
    fireEvent.keyDown(search("coffee"), { key: "Enter" }); expect(change).toHaveBeenCalledWith(["3", "1"]);
  });
  it("takes all that were found, keeps what was chosen, and lets go of them again", () => {
    const change = jest.fn(), { rerender } = render(<FacetList options={options} selected={["3"]} onChange={change} ariaLabel="Payees" />);
    expect(screen.queryByRole("button", { name: /found$/ })).toBeNull(); search("coffee");
    fireEvent.click(screen.getByRole("button", { name: "Select all 2 found" })); expect(change).toHaveBeenCalledWith(["3", "1", "2"]);
    rerender(<FacetList options={options} selected={["3", "1", "2"]} onChange={change} ariaLabel="Payees" />);
    fireEvent.click(screen.getByRole("button", { name: "Clear the 2 found" })); expect(change).toHaveBeenLastCalledWith(["3"]);
  });
  it("finds a group by its name, and Enter takes all of it unless a member has the name itself", () => {
    const list = [{ id: "g1", name: "Food & Dining", isGroupHeader: true as const }, { id: "1", name: "Groceries" }, { id: "2", name: "Restaurants" }, { id: "g2", name: "Housing", isGroupHeader: true as const }, { id: "3", name: "Rent" }, { id: "4", name: "Dining table" }];
    const change = jest.fn(); render(<FacetList options={list} selected={[]} onChange={change} ariaLabel="Categories" />);
    const field = search("food"); expect(screen.getByRole("checkbox", { name: "Restaurants" })).toBeInTheDocument(); expect(screen.queryByRole("checkbox", { name: "Rent" })).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" }); expect(change).toHaveBeenLastCalledWith(["1", "2"]);
    fireEvent.keyDown(search("dining"), { key: "Enter" }); expect(change).toHaveBeenLastCalledWith(["4"]);
  });
  it("chooses only one", () => {
    const change = jest.fn(); render(<FacetList options={options} selected={["1", "3"]} onChange={change} ariaLabel="Payees" />);
    fireEvent.click(screen.getByRole("button", { name: "Only Coffee Corner" })); expect(change).toHaveBeenCalledWith(["2"]);
  });
});
