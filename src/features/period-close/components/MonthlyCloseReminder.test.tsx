import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { addMonths } from "@/lib/financial-insights/period";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useConnectionStore } from "@/store/connection";
import { keepLook } from "../lib/lastLook";
import { monthName } from "../lib/months";
import { MonthlyCloseReminder } from "./MonthlyCloseReminder";

const readMonthMarks = jest.fn();
jest.mock("../lib/reads", () => ({ readMonthMarks: (...a: unknown[]) => readMonthMarks(...a) }));
const month = addMonths(localToday().slice(0, 7), -1), name = monthName(month);
let answer: object;
beforeEach(() => {
  localStorage.clear(); answer = { months: {}, watched: {} }; readMonthMarks.mockReset();
  useConnectionStore.setState({ instances: [{ id: "c", mode: "http-api", label: "B", baseUrl: "http://x", apiKey: "k", budgetSyncId: "b1" } as never], activeInstanceId: "c" });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => answer })) as never;
});
const show = (firstMonth: string | null = "2020-01") => render(<QueryClientProvider client={new QueryClient()}><MonthlyCloseReminder firstMonth={firstMonth} /></QueryClientProvider>);

it("leads to the month that is over, with what was left at the last look", async () => {
  keepLook("b1", { month, left: 3, at: Date.now() }); show();
  expect(await screen.findByText(`${name} is ready to check`)).toBeInTheDocument(); expect(screen.getByText(/^3 things left when you looked on/)).toBeInTheDocument(); expect(screen.getByRole("link", { name: "Open Monthly Close" })).toHaveAttribute("href", `/monthly-close?month=${month}`);
});
it("is not shown again for a month that was put off", async () => {
  const { unmount } = show(); fireEvent.click(await screen.findByRole("button", { name: `Not now: ${name}` })); expect(screen.queryByText(`${name} is ready to check`)).not.toBeInTheDocument(); unmount();
  show(); await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2)); expect(screen.queryByText(`${name} is ready to check`)).not.toBeInTheDocument();
});
it("says nothing about a closed month, unless it changed since", async () => {
  const held = "1:was"; answer = { months: { [month]: "closed" }, watched: { [month]: held } }; readMonthMarks.mockResolvedValue({ [month]: held });
  const { container, unmount } = show(); await waitFor(() => expect(readMonthMarks).toHaveBeenCalled()); expect(container).toBeEmptyDOMElement(); unmount();
  readMonthMarks.mockResolvedValue({ [month]: "0:now" }); show(); expect(await screen.findByText(`${name} changed since you closed it`)).toBeInTheDocument(); expect(screen.queryByText(`${name} is ready to check`)).not.toBeInTheDocument();
});
it("warns about a closed month that lost all its entries, also in a budget without any", async () => {
  answer = { months: { "2026-01": "closed" }, watched: { "2026-01": "1:was" } }; readMonthMarks.mockResolvedValue({ "2026-01": "0:now" });
  show(null); expect(await screen.findByText("January 2026 changed since you closed it")).toBeInTheDocument(); expect(screen.queryByText(/is ready to check/)).not.toBeInTheDocument();
});
it("starts again with the next month while the page stays open", async () => {
  jest.useFakeTimers({ doNotFake: ["setTimeout", "setInterval", "queueMicrotask", "setImmediate", "nextTick"], now: new Date("2026-11-30T12:00:00") });
  try {
    const client = new QueryClient(), page = (first: string | null) => <QueryClientProvider client={client}><MonthlyCloseReminder firstMonth={first} /></QueryClientProvider>, { rerender } = render(page("2020-01"));
    fireEvent.click(await screen.findByRole("button", { name: "Not now: October 2026" })); expect(screen.queryByText(/is ready to check/)).not.toBeInTheDocument();
    jest.setSystemTime(new Date("2026-12-01T12:00:00")); rerender(page(null)); rerender(page("2020-01")); expect(screen.getByText("November 2026 is ready to check")).toBeInTheDocument();
  } finally { jest.useRealTimers(); }
});
it("does not ask for a month from before the first entry", async () => {
  const { container } = show(localToday().slice(0, 7)); await waitFor(() => expect(global.fetch).toHaveBeenCalled()); await new Promise((r) => setTimeout(r, 20)); expect(container).toBeEmptyDOMElement();
});
