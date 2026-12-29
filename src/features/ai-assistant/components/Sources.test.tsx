import { fireEvent, render, screen } from "@testing-library/react";
import { resultText } from "@/lib/ai/tools/readable";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import { queryOpened, waitingQuery } from "@/features/query/lib/queryHandover";
import { Source } from "./Sources";

jest.mock("../lib/session", () => ({ lookupName: (part: { type: string }) => part.type.replace("tool-", "") }));

const query = { table: "payees", select: ["name"], limit: 50 };
const result: ToolResult = { title: "Query on payees", columns: ["name"], rows: [["Shop"]], query };
const open = (name: string, output: ToolResult) => {
  render(<Source part={{ type: `tool-${name}`, toolCallId: "a", state: "output-available", output }} active={false} corrected={false} />);
  fireEvent.click(screen.getByRole("button", { name: output.title }));
};

it("opens the query of an answer in ActualQL Queries, and never tells a model of it", () => {
  open("run_query", result);
  const link = screen.getByRole("link", { name: "Open this query in ActualQL Queries" });
  expect(link).toHaveAttribute("href", "/query");
  link.addEventListener("click", (e) => e.preventDefault());
  fireEvent.click(link);
  expect(JSON.parse(waitingQuery()!)).toEqual({ ActualQLquery: query });
  expect(resultText(result)).toBe("Query on payees\nName\nShop");
});

it("says when the page shows the data and not the statistics", () => {
  open("run_query", { ...result, queryIsData: true });
  expect(screen.getByRole("link", { name: "Open the data behind this in ActualQL Queries" })).toBeInTheDocument();
  expect(resultText({ ...result, queryIsData: true })).toBe(resultText(result));
});

it("hands nothing over for a click that opens another tab", () => {
  queryOpened(); open("run_query", result);
  const link = screen.getByRole("link", { name: "Open this query in ActualQL Queries" });
  link.addEventListener("click", (e) => e.preventDefault());
  fireEvent.click(link, { ctrlKey: true }); fireEvent.click(link, { metaKey: true });
  expect(waitingQuery()).toBeNull();
});

it("only names the page for a lookup without a query", () => {
  open("list_accounts", { title: "Accounts", columns: ["name"], rows: [["Bank"]] });
  expect(screen.getByRole("link", { name: "Open Accounts" })).toBeInTheDocument();
});
