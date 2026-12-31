import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { findFindings } from "@/lib/transactions/findings";
import { testBudget, testEntry, testSplit } from "../lib/testing";
import { ReviewPanel } from "./ReviewPanel";

jest.mock("@/hooks/useBudgetDateFormat", () => ({ useBudgetDateFormat: () => "yyyy-MM-dd" }));
const actions = { show: jest.fn(), merge: jest.fn(), link: jest.fn(), clear: jest.fn(), split: jest.fn() }, decide = jest.fn(), reopen = jest.fn();
beforeEach(() => jest.clearAllMocks());
const entries = [
  testEntry("a", { imported: true }), testEntry("b", { date: "2026-11-05" }),
  testEntry("old", { date: "2026-09-01", amountMinor: -777, payeeName: "Old shop", payeeId: "old" }), testEntry("later", { cleared: true, date: "2026-11-20", amountMinor: -10, payeeId: "x" }),
  testSplit("s", { amountMinor: -12_000, cleared: true, payeeId: "y", payeeName: "Market" }),
];
const findings = findFindings({ entries, accounts: testBudget.names.accounts, schedules: [], payeeName: () => "", today: "2026-11-25" });
const show = (more: Partial<React.ComponentProps<typeof ReviewPanel>> = {}) => render(<QueryClientProvider client={new QueryClient()}><ReviewPanel findings={findings} open={findings} decisions={[]} entries={new Map(entries.map((e) => [e.id, e]))} budget={testBudget} today="2026-11-25" more={false} most={500} pending={false} error={null} onRetry={jest.fn()} onDecide={decide} onReopen={reopen} deciding={false} decideError={null} actions={actions} {...more} /></QueryClientProvider>);

describe("Review", () => {
  it("draws each kind, and a tile shows only its own", () => {
    show(); expect(screen.getByText("2 days")).toBeInTheDocument(); expect(screen.getByText("4 checks found nothing")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Splits that do not add up/ })); expect(screen.queryByText("2 days")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Correct the split" })); expect(actions.split).toHaveBeenCalledWith(expect.objectContaining({ id: "s" }));
  });
  it("merges, keeps both and puts off", () => {
    show(); const card = within(screen.getByText("2 days").closest("li")!);
    fireEvent.click(card.getByRole("button", { name: "Merge" })); expect(actions.merge).toHaveBeenCalledWith(["a", "b"]);
    fireEvent.click(card.getByRole("button", { name: "Keep both" })); expect(decide).toHaveBeenLastCalledWith([expect.objectContaining({ key: "duplicate:a+b", state: "dismissed", until: null })]);
    fireEvent.click(card.getByRole("button", { name: /Remind me/ })); expect(decide).toHaveBeenLastCalledWith([expect.objectContaining({ state: "deferred", until: "2026-12-09" })]);
  });
  it("clears what waits in an account together", () => {
    show(); const all = findings.filter((f) => f.detector === "uncleared").flatMap((f) => f.entryIds); expect(all).toEqual(["old"]);
    fireEvent.click(screen.getByRole("button", { name: "Mark as cleared" })); expect(actions.clear).toHaveBeenCalledWith(["old"]);
  });
  it("draws a part of a very long list, and says how many follow", () => {
    const [f] = findings.filter((x) => x.detector === "uncleared"), many = Array.from({ length: 700 }, (_, i) => ({ ...f, key: `uncleared:${i}`, entryIds: [`e${i}`] }));
    show({ findings: many, open: many }); expect(screen.getAllByTitle("Mark as cleared")).toHaveLength(50); expect(screen.getByText(/And 650 more/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mark the first 500 as cleared" })); expect(actions.clear.mock.calls[0][0]).toHaveLength(500);
  });
  it("says when nothing is left, and puts back what was put away", () => {
    const [f] = findings; show({ open: [], decisions: [{ key: f.key, fingerprint: f.fingerprint, state: "deferred", until: "2026-12-09" }] });
    expect(screen.getByText("Nothing to look at")).toBeInTheDocument(); fireEvent.click(screen.getByRole("button", { name: /put away/ }));
    expect(screen.getByText("Until 2026-12-09")).toBeInTheDocument(); fireEvent.click(screen.getAllByRole("button", { name: "Put back" })[0]); expect(reopen).toHaveBeenCalledWith([f.key]);
  });
});
