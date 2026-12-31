import { fireEvent, render, screen } from "@testing-library/react";
import { NoteText, withoutPiece } from "./Notes";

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
