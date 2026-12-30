import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import type { AiPin } from "@/lib/ai/pins";
import { DrawnResult } from "./DrawnResult";
import { PinnedSection } from "./PinnedSection";
import { UsageSettings } from "./UsageSettings";

const connection = { id: "c1", label: "Budget", budgetSyncId: "b1" } as never;
jest.mock("@/store/connection", () => ({ selectActiveInstance: (s: unknown) => s, useConnectionStore: () => connection }));
jest.mock("../lib/session", () => ({ lookupName: () => "", lookupsOf: () => [] }));
jest.mock("../lib/budgetSource", () => ({ createBudgetSource: () => ({}) }));
const run = jest.fn();
jest.mock("@/lib/ai/tools/run", () => ({ runAiTool: (...given: unknown[]) => run(...given.slice(1)) }));
const pins = jest.fn(), changePins = jest.fn(), usage = jest.fn();
jest.mock("../api", () => {
  const { useMutation, useQuery } = jest.requireActual("@tanstack/react-query");
  return { useAiPins: () => useQuery({ queryKey: ["pins"], queryFn: () => pins() }), useChangeAiPins: () => useMutation({ mutationFn: (change: unknown) => changePins(change) }), useAiUsage: () => useQuery({ queryKey: ["usage"], queryFn: () => usage() }) };
});

const show = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const spending: ToolResult = { title: "Spending by category, May 2026", period: { from: "2026-05-01", to: "2026-05-31" }, columns: ["category", "amount", "share", "group"], rows: [["Food", "120.00", "60%", "Daily"], ["All 4 others", "80.00", "40%", null]], display: "table" };
const listOf = (dates: string[], count = dates.length): ToolResult => ({ title: "Transactions", columns: ["date", "payee", "amount"], rows: dates.map((d) => [d, "Shop", "-60.00"]), totals: { matching_transactions: count, total_of_all_matches: "-120.00" } });

beforeEach(() => { jest.clearAllMocks(); pins.mockResolvedValue({ pins: [] }); changePins.mockResolvedValue({ pins: [] }); });

it("opens the transactions of a row, a page at a time, without a model", async () => {
  run.mockResolvedValueOnce({ ok: true, result: listOf(["2026-05-03"], 2) }).mockResolvedValueOnce({ ok: true, result: listOf(["2026-05-02"], 2) });
  show(<DrawnResult tool="get_spending" input={{ period: "last-month" }} result={spending} withTotals withKept />);
  expect(screen.queryByRole("button", { name: "All 4 others" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Food" }));
  expect(await screen.findByText("1 of 2 listed.")).toBeInTheDocument();
  expect(run).toHaveBeenCalledWith("search_transactions", { category: "Daily > Food", period: "2026-05-01 to 2026-05-31", limit: 50 });
  expect(screen.queryByText(/It can differ/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  await waitFor(() => expect(run).toHaveBeenLastCalledWith("search_transactions", expect.objectContaining({ skip: 1 })));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Show more" })).toBeNull());
});

it("says when the list and the figure differ, and when nothing could be read", async () => {
  run.mockResolvedValueOnce({ ok: true, result: { ...listOf(["2026-05-03"]), totals: { matching_transactions: 1, total_of_all_matches: "-500.00" } } });
  const first = show(<DrawnResult tool="get_spending" input={{}} result={spending} withTotals withKept />);
  fireEvent.click(screen.getByRole("button", { name: "Food" }));
  expect(await screen.findByText(/It can differ/)).toBeInTheDocument();
  first.unmount();
  run.mockResolvedValueOnce({ ok: false, error: "No category is called that" });
  show(<DrawnResult tool="get_spending" input={{}} result={spending} withTotals withKept />);
  fireEvent.click(screen.getByRole("button", { name: "Food" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("could not be listed");
});

it("pins what is drawn, as it is drawn", async () => {
  show(<DrawnResult tool="get_spending" input={{ period: "last-month" }} result={spending} withTotals withKept />);
  fireEvent.click(await screen.findByRole("button", { name: /^Pin to Overview/ }));
  await waitFor(() => expect(changePins).toHaveBeenCalledWith({ add: { title: spending.title, tool: "get_spending", input: expect.objectContaining({ period: "last-month", show: "table" }) } }));
});

it("looks up every pin again on Overview, and says which one could not be", async () => {
  const pin = (id: string, title: string): AiPin => ({ id, title, tool: "get_spending", input: {}, createdAt: "" });
  run.mockResolvedValueOnce({ ok: true, result: spending }).mockResolvedValueOnce({ ok: false, error: "x" });
  show(<PinnedSection connection={connection} pins={[pin("1", "One"), pin("2", "Two")]} />);
  expect(await screen.findByText("01 May 2026 to 31 May 2026")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("could not be looked up");
  fireEvent.click(screen.getByRole("button", { name: "Remove from Overview: Two" }));
  await waitFor(() => expect(changePins).toHaveBeenCalledWith({ remove: "2" }));
});

it("shows what was used by month and model, and does not call an unknown cost nothing", async () => {
  const row = { month: "2026-06", providerId: "p", provider: "OpenRouter", model: "a", questions: 2, requests: 5, inputTokens: 9000, outputTokens: 1000, cachedTokens: 4000, cost: 0.5, costedRequests: 5, tookMs: 20_000 };
  usage.mockResolvedValue({ usage: [row, { ...row, provider: "Anthropic", providerId: "q", model: "b", questions: 0, cost: 0, costedRequests: 0 }, { ...row, month: "2026-05" }] });
  show(<UsageSettings />);
  expect(await screen.findByRole("region", { name: "Usage by model, June 2026" })).toHaveTextContent("Not reported");
  expect(screen.getByText("$0.50 or more", { selector: "dd" })).toBeInTheDocument();
  expect(screen.getByText("20.0 s", { selector: "dd" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Usage by month" })).toHaveTextContent("May 2026");
});
