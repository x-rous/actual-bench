import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { testBudget } from "../lib/testing";
import { NotesInput, NoteText, withoutPiece } from "./Notes";

jest.mock("@/components/transactions/transactionPickerQuery", () => ({ fetchTagNames: jest.fn() }));

it("takes away only the tag that was pointed at", () => {
  const notes = "lunch #work with Sam#work #work.trip", remove = jest.fn();
  render(<NoteText notes={notes} colors={new Map()} onRemove={remove} />);
  const all = screen.getAllByRole("button", { name: "Remove the tag work", hidden: true });
  fireEvent.click(all[0]); expect(remove).toHaveBeenLastCalledWith("lunch with Sam#work #work.trip");
  fireEvent.click(all[1]); expect(remove).toHaveBeenLastCalledWith("lunch #work with Sam #work.trip");
});
it("leaves no empty note, and keeps lines apart", () => {
  expect(withoutPiece("#work", 0, 5)).toBeNull(); expect(withoutPiece("#work lunch", 0, 5)).toBe("lunch"); expect(withoutPiece("lunch #work", 6, 5)).toBe("lunch"); expect(withoutPiece("a\n#work\nb", 2, 5)).toBe("a\n\nb");
});
it("shows a tag without a colour as the Tags page does", () => {
  render(<NoteText notes="#plain #blue" colors={new Map([["blue", "#2563eb"]])} />);
  expect(screen.getByText("#plain")).toHaveStyle({ backgroundColor: "#E4D4FF" }); expect(screen.getByText("#blue")).toHaveStyle({ backgroundColor: "#2563eb", color: "#ffffff" });
});
it("lets the keyboard reach an address, except in the list, which has its own keys", () => {
  const { rerender } = render(<NoteText notes="see https://example.com/a" colors={new Map()} />); expect(screen.getByRole("link")).not.toHaveAttribute("tabindex");
  rerender(<NoteText notes="see https://example.com/a" colors={new Map()} onRemove={jest.fn()} />); expect(screen.getByRole("link")).toHaveAttribute("tabindex", "-1");
});
it("tells which of the offered tags is the one Enter takes", async () => {
  function Field() { const [value, setValue] = useState(""); return <NotesInput aria-label="Notes" budget={{ ...testBudget, tags: ["work", "world"].map((name) => ({ id: name, name })) }} value={value} onValueChange={setValue} />; }
  render(<QueryClientProvider client={new QueryClient()}><Field /></QueryClientProvider>); const field = screen.getByRole("combobox"); fireEvent.change(field, { target: { value: "#wor" } });
  const list = await screen.findByRole("listbox"); expect(field).toHaveAttribute("aria-controls", list.id); fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(field).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { selected: true }).id); expect(screen.getByRole("option", { selected: true })).toHaveTextContent("world");
});
