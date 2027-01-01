import { fireEvent, render, screen } from "@testing-library/react";
import { DataTable, type Column } from "./DataTable";

it("draws only the rows that changed when one is ticked, opened or a total changes", () => {
  const cell = jest.fn((row: { id: string }, ticked: boolean) => `${row.id}${ticked ? " ticked" : ""}`);
  const rows = ["a", "b", "c", "d"].map((id) => ({ id })), base: Column<{ id: string }> = { key: "id", header: "Id", width: 80, cell };
  const table = (selected: string[], active: string | null, footer: string) => <DataTable label="Rows" columns={[{ ...base, footer }]} rows={rows}
    rowKey={(row) => row.id} rowLabel={(row) => row.id} selectedKeys={new Set(selected)} activeKey={active} onOpen={() => {}} />;
  const drawn = (run: () => void) => { cell.mockClear(); run(); return cell.mock.calls.map(([row]) => row.id); };
  const { rerender } = render(table([], null, "1"));
  expect(drawn(() => rerender(table(["b"], null, "1")))).toEqual(["b"]);
  expect(screen.getByRole("row", { name: "b" })).toHaveTextContent("b ticked");
  expect(drawn(() => rerender(table(["b"], "c", "1")))).toEqual(expect.arrayContaining(["c"]));
  expect(drawn(() => rerender(table(["b"], "c", "2")))).toEqual([]);
  expect(drawn(() => fireEvent.keyDown(screen.getByRole("row", { name: "c" }), { key: "ArrowDown" }))).not.toContain("b");
});
