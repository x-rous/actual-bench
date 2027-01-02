import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DEFAULT_SETTINGS, newTask, snapshotSchema, taskSchema, type CloseCommand, type PeriodCloseState } from "@/lib/period-close/model";
import { useConnectionStore } from "@/store/connection";
import { useTransactionsLink } from "@/lib/transactions/link";
import { RunReadError } from "@/features/automations/lib/runPolling";
import { lastLook } from "../lib/lastLook";
import { readBalance } from "./AccountBalances";
import { PeriodCloseView } from "./PeriodCloseView";

const userEvent = { click: (on: HTMLElement) => act(async () => { fireEvent.click(on); }), type: (on: HTMLElement, value: string) => act(async () => { fireEvent.change(on, { target: { value } }); }) };
const push = jest.fn(), replace = jest.fn(), reads = { readAccountBalances: jest.fn(), readUnreconciled: jest.fn(), readQuality: jest.fn(), readSchedules: jest.fn(), readBudget: jest.fn(), readCreditCards: jest.fn(), readLoans: jest.fn(), readFigures: jest.fn(), readTaskEntries: jest.fn(), readTagged: jest.fn(), readKeptEntries: jest.fn(), readMonthMarks: jest.fn(), readChanges: jest.fn() };
let mockMonth = "2026-01";
jest.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: (...a: unknown[]) => replace(...a) }), useSearchParams: () => new URLSearchParams(`month=${mockMonth}`) }));
jest.mock("../lib/reads", () => ({ ...jest.requireActual("../lib/reads"), ...Object.fromEntries(["readAccountBalances", "readUnreconciled", "readQuality", "readSchedules", "readBudget", "readCreditCards", "readLoans", "readFigures", "readTaskEntries", "readTagged", "readKeptEntries", "readMonthMarks", "readChanges"].map((name) => [name, (...args: unknown[]) => reads[name as keyof typeof reads](...args)])) }));
jest.mock("@/features/transactions/hooks/useLedger", () => ({ useSettled: <T,>(value: T) => value, checkedEntriesQuery: jest.fn(), CHECKED_MOST: 1 }));
const runPolicyNow = jest.fn(), rule = { id: "p", name: "Nightly", enabled: true, contents: "budget", scheduleKind: "cron", destinationIds: ["d"], sourceRef: { data: { connectionFingerprint: "x" } } };
jest.mock("@/features/backups/lib/runPolicy", () => ({ runPolicyNow: (...args: unknown[]) => runPolicyNow(...args) }));
const center = jest.fn();
// The two dialogs are Budget Cockpit's own. Here it is only what they are opened on that matters.
let mockBudgetState: unknown;
const opened = { transactions: jest.fn(), variance: jest.fn() };
jest.mock("@/features/budget-management/hooks/useMonthData", () => ({ useMonthData: (month: string | null) => ({ data: month ? mockBudgetState : undefined }) }));
jest.mock("@/features/budget-management/components/details/BudgetTransactionsDialog", () => ({ BudgetTransactionsDialog: (props: { target: { title: string }; onClose: () => void; varianceLink?: unknown }) => { opened.transactions(props.target, props.varianceLink); return <button type="button" onClick={props.onClose}>Close transactions of {props.target.title}</button>; } }));
jest.mock("@/features/budget-management/components/details/TopVarianceDriversDialog", () => ({ TopVarianceDriversDialog: (props: { target: { title: string }; onClose: () => void }) => { opened.variance(props.target); return <button type="button" onClick={props.onClose}>Close variance of {props.target.title}</button>; } }));
jest.mock("@/features/backups/lib/backupsApi", () => ({ ...jest.requireActual("@/features/backups/lib/backupsApi"), fetchRecoveryCenter: () => center() }));

let tests = 0;
let state: PeriodCloseState, sent: CloseCommand[];
beforeEach(() => {
  jest.clearAllMocks(); sent = []; mockMonth = "2026-01"; mockBudgetState = undefined;
  state = { month: "2026-01", settings: { ...DEFAULT_SETTINGS, tasks: [newTask("t", "Check receipts", null)] }, revision: 1, done: ["t"], proofs: [{ accountId: "a", amountMinor: 5_000, actualMinor: 5_000, checkedAt: "" }], choices: {}, claims: [], closedAt: {}, reviews: {}, recorded: [], bills: { from: "2026-01-08", through: "2026-02-07" }, close: null, reopened: null, months: {} };
  reads.readAccountBalances.mockResolvedValue({ accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }], balances: new Map([["a", 5_000]]), cleared: new Map([["a", 4_000]]), active: new Set(["a"]), statements: new Map() });
  reads.readUnreconciled.mockResolvedValue(new Map()); reads.readQuality.mockResolvedValue({ uncategorized: 0, duplicates: [], transfers: [], inReview: true }); reads.readSchedules.mockResolvedValue({ schedules: [], linked: [], loose: [], payees: new Map() });
  reads.readBudget.mockResolvedValue({ mode: "envelope", state: { categoriesById: {}, groupsById: {}, groupOrder: [], summary: { month: "2026-01", incomeAvailable: 0, lastMonthOverspent: 0, forNextMonth: 0, totalBudgeted: 0, toBudget: 0, fromLastMonth: 0, totalIncome: 0, totalSpent: 0, totalBalance: 0 } } });
  reads.readCreditCards.mockResolvedValue({ workspace: { cards: [] }, entries: [], unsupported: 0 }); reads.readLoans.mockResolvedValue([]); reads.readFigures.mockResolvedValue({ receivedMinor: 900, spentMinor: 400, netMinor: 500, netNote: null });
  reads.readKeptEntries.mockResolvedValue([["e1", "2026-01-05", -400, "a", "food"]]); reads.readMonthMarks.mockResolvedValue({}); reads.readChanges.mockResolvedValue({ changes: [], older: [], now: { entries: [], balances: [] }, byEntry: true, names: new Map(), payees: new Map() });
  center.mockResolvedValue({ policies: [rule], sources: [{ connectionFingerprint: "x", budgetSyncId: "b1" }] });
  runPolicyNow.mockResolvedValue({ stored: true, verified: true, message: null });
  // The page remembers what was chosen with a connection, so each test has its own.
  const id = `c${(tests += 1)}`, instance = { id, mode: "http-api", label: "B", baseUrl: "http://x", apiKey: "k", budgetSyncId: "b1" } as never;
  useConnectionStore.setState({ instances: [instance], activeInstanceId: id });
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    const command = init?.body ? (JSON.parse(String(init.body)) as CloseCommand) : null;
    if (command && "action" in command) {
      sent.push(command);
      if (command.action === "close") state = { ...state, months: { "2026-01": "closed" }, close: { id: command.id, month: command.month, closedAt: "2026-02-01T00:00:00Z", accepts: [], baseline: null, snapshot: command.snapshot as never, backup: command.backup && { ...command.backup, state: "wanted", attempt: null, runId: null, startedAt: null, finishedAt: null, message: null } } };
      if (command.action === "settings") state = { ...state, settings: command.settings as never, revision: state.revision + 1 };
      if (command.action === "choice") state = { ...state, choices: command.choice ? { ...state.choices, [command.taskId]: command.choice as never } : {} };
      if (command.action === "review") state = { ...state, reviews: command.sign ? { ...state.reviews, [command.check]: { sign: command.sign, at: "2026-02-01T00:00:00Z" } } : {} };
      if (command.action === "backup-start") state = { ...state, close: { ...state.close!, backup: { ...state.close!.backup!, state: "running", attempt: command.attempt, startedAt: new Date().toISOString() } } };
      if (command.action === "backup-run") state = { ...state, close: { ...state.close!, backup: { ...state.close!.backup!, runId: command.runId } } };
      if (command.action === "backup-end") state = { ...state, close: { ...state.close!, backup: { ...state.close!.backup!, state: command.verified ? "verified" : "failed", finishedAt: new Date().toISOString(), message: command.message } } };
    }
    return { ok: true, json: async () => state };
  }) as never;
});
let client: QueryClient;
const show = () => { client = new QueryClient(); const page = () => <QueryClientProvider client={client}><PeriodCloseView /></QueryClientProvider>, { rerender } = render(page()); return { again: () => rerender(page()) }; };
/** The line of the list, by its name alone: how it stands is in it too. */
const line = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}( |$)`) }), list = () => within(screen.getByRole("navigation", { name: "Monthly checklist" })), /** The section in view, by the name a screen reader gives it. */
  details = () => { const title = [...document.querySelectorAll<HTMLElement>("section[aria-labelledby] > div > h2")].filter((h) => !h.closest("[hidden]")).at(-1)!.textContent!; return within(screen.getByRole("region", { name: title })); };
/** With nothing left open, Close month is the one click. */
const closeNow = async () => { const button = await screen.findByRole("button", { name: "Close month" }); await waitFor(() => expect(button).toBeEnabled(), { timeout: 5_000 }); await userEvent.click(button); };
const withBackup = () => { state = { ...state, settings: { ...state.settings, backup: { ...state.settings.backup, after: true } } }; };
const openDialog = async () => { const button = await screen.findByRole("button", { name: "Close month" }); await waitFor(() => expect(button).toBeEnabled(), { timeout: 5_000 }); await userEvent.click(button); return screen.findByRole("dialog"); };

it("lists every check with how it stands, opens at the overview, and never passes a read that failed", async () => {
  reads.readQuality.mockRejectedValue({ message: "Server is away" });
  show();
  expect(await screen.findByText("2 of 3 checks passed")).toBeInTheDocument(); expect(screen.getByText("1 couldn't be checked")).toBeInTheDocument();
  expect(line("Transaction quality")).toHaveTextContent("Couldn't check"); expect(line("Overview")).toHaveAttribute("aria-current", "true"); expect(within(details().getByRole("region", { name: "1 thing is left" })).getByText("Server is away")).toBeInTheDocument(); expect(within(details().getByRole("region", { name: "Nothing to check" })).getByText("Loans")).toBeInTheDocument();
  await userEvent.click(details().getByRole("button", { name: "Review entries: Transaction quality" })); expect(line("Transaction quality")).toHaveAttribute("aria-current", "true"); expect(details().getByText("Server is away")).toBeInTheDocument();
  expect(line("Credit cards")).toHaveTextContent("Not set up"); expect(line("Loans")).toHaveTextContent("Not set up"); expect(line("Schedules")).toHaveTextContent("Not applicable");
  expect(list().getAllByRole("heading").map((h) => h.textContent)).toEqual(["Is my data accurate?", "Are my obligations met?", "Monthly review"]);
  reads.readQuality.mockResolvedValue({ uncategorized: 0, duplicates: [], transfers: [], inReview: true });
  await userEvent.click(screen.getByRole("button", { name: "Try again: Transaction quality" }));
  expect(await screen.findByText("Ready to close")).toBeInTheDocument(); expect(reads.readSchedules).toHaveBeenCalledTimes(1);
  // It was put right, and the page stays there.
  expect(line("Transaction quality")).toHaveAttribute("aria-current", "true");
});

it("closes a clean month without a reason and without a backup unless it is asked for", async () => {
  show();
  await closeNow();
  expect(await screen.findByText(/as recorded at close/)).toBeInTheDocument();
  expect(sent).toMatchObject([{ action: "close", backup: null, snapshot: { receivedMinor: 900, spentMinor: 400, netMinor: 500, accepted: null, accounts: [{ balanceMinor: 5_000, proof: { source: "manual" } }], tasks: [{ done: true }] } }]);
  expect(runPolicyNow).not.toHaveBeenCalled(); expect(screen.getByText("Not requested")).toBeInTheDocument(); expect(screen.getByRole("heading", { name: "January 2026 closed" })).toBeInTheDocument();
});

it("asks again when the results changed, and needs a reason for what is open", async () => {
  show();
  await screen.findByText(/checks passed/);
  reads.readQuality.mockResolvedValue({ uncategorized: 4, duplicates: [], transfers: [], inReview: true });
  const dialog = await openDialog(), confirm = within(dialog).getByRole("button", { name: "Confirm close" });
  expect(await within(dialog).findByText(/results changed since you looked/)).toBeInTheDocument();
  expect(confirm).toBeDisabled();
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Accept what is still open" }));
  expect(confirm).toBeDisabled();
  await userEvent.type(within(dialog).getByRole("textbox", { name: "Reason for closing with exceptions" }), "Sorted next week");
  await userEvent.click(confirm);
  await screen.findByText(/as recorded at close/);
  expect(sent[0]).toMatchObject({ snapshot: { accepted: { reason: "Sorted next week", checks: ["quality"], tasks: [] } } });
});

it("does not close without the figures of the month", async () => {
  reads.readFigures.mockRejectedValue(new Error("No answer"));
  show();
  const dialog = await openDialog();
  expect(await within(dialog).findByText(/Income and spending could not be read: No answer/)).toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: "Confirm close" })).toBeDisabled();
});

it("runs the chosen backup once after the close, and keeps the month closed when it fails", async () => {
  runPolicyNow.mockResolvedValue({ stored: true, verified: false, message: null });
  withBackup(); show(); await closeNow();
  expect(await screen.findByText(/could not be verified/)).toHaveTextContent("The month stays closed.");
  expect(sent.map((c) => c.action)).toEqual(["close", "backup-start", "backup-end"]); expect(runPolicyNow).toHaveBeenCalledTimes(1);
  runPolicyNow.mockResolvedValue({ stored: true, verified: true, message: null });
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Verified")).toBeInTheDocument();
  expect(sent.filter((c) => c.action === "close")).toHaveLength(1);
});

it("shows the chosen check beside the list, and takes the user to what was found with the way back", async () => {
  reads.readQuality.mockResolvedValue({ uncategorized: 0, duplicates: [{ key: "duplicate:x+y", ids: ["x", "y"] }], transfers: [], inReview: true });
  show(); await screen.findByText("2 of 3 checks passed");
  await userEvent.click(line("Budget review")); expect(details().getByRole("heading", { name: "Budget review" })).toBeInTheDocument(); expect(details().queryByText("1 possible duplicate")).not.toBeInTheDocument();
  await userEvent.click(line("Transaction quality"));
  await userEvent.click(details().getByRole("button", { name: /^Review: Transaction quality/ }));
  expect(push).toHaveBeenCalledWith("/transactions?view=review");
  expect(useTransactionsLink.getState().asked).toMatchObject({ budgetSyncId: "b1", review: ["duplicate:x+y"], origin: { back: "/monthly-close?month=2026-01", to: "January 2026 close" } });
});

it("lets the user be content with what was found, counts it apart from passed, and asks again when it changes", async () => {
  reads.readQuality.mockResolvedValue({ uncategorized: 3, duplicates: [], transfers: [], inReview: true });
  show(); await screen.findByText("2 of 3 checks passed"); await userEvent.click(line("Transaction quality"));
  await userEvent.click(details().getByRole("button", { name: "Mark as reviewed" }));
  expect(await screen.findByText("1 reviewed")).toBeInTheDocument(); expect(screen.getByText("2 of 3 checks passed")).toBeInTheDocument(); expect(screen.getByText("Ready to close")).toBeInTheDocument(); expect(line("Transaction quality")).toHaveTextContent("Reviewed");
  expect(sent).toMatchObject([{ action: "review", check: "quality" }]);
  reads.readQuality.mockResolvedValue({ uncategorized: 4, duplicates: [], transfers: [], inReview: true });
  const dialog = await openDialog(); expect(await within(dialog).findByText(/results changed since you looked/)).toBeInTheDocument(); expect(within(dialog).getByText("1 needs review")).toBeInTheDocument();
});
it("closes with a reviewed check without a reason, and records it as reviewed", async () => {
  reads.readQuality.mockResolvedValue({ uncategorized: 3, duplicates: [], transfers: [], inReview: true });
  show(); await screen.findByText("2 of 3 checks passed"); await userEvent.click(line("Transaction quality")); await userEvent.click(details().getByRole("button", { name: "Mark as reviewed" })); await screen.findByText("1 reviewed");
  await closeNow();
  await screen.findByText(/as recorded at close/); const last = sent.at(-1) as Extract<CloseCommand, { action: "close" }>;
  expect(last.snapshot).toMatchObject({ accepted: null, bills: { from: "2026-01-08", through: "2026-02-07" } }); expect(last.snapshot.checks.find((c) => c.id === "quality")?.status).toBe("reviewed");
});
it("does not offer that for a balance that differs", async () => {
  state = { ...state, proofs: [] }; show(); await screen.findByText("2 of 3 checks passed"); await userEvent.click(line("Account balances"));
  expect(line("Account balances")).toHaveTextContent("1 left"); expect(details().getByText("Needs review")).toBeInTheDocument(); expect(screen.queryByRole("button", { name: "Mark as reviewed" })).not.toBeInTheDocument();
});
it("shows the planned close of every month, and the day a closed one was closed", async () => {
  state = { ...state, settings: { ...state.settings, closing: { kind: "day", day: 7 } }, months: { "2026-03": "closed" }, closedAt: { "2026-03": "2026-04-05T12:00:00Z" } }; show(); await screen.findByText(/checks passed/);
  expect(screen.getByRole("button", { name: /^Mar.*closed 05 Apr 2026/ })).toHaveTextContent("Closed 5 Apr"); expect(screen.getByRole("button", { name: /^Jan.*target 07 Feb 2026/ })).toHaveTextContent("Target 7 Feb");
  const line = details().getByText("Planned close").closest("p")!; expect(line).toHaveTextContent(/Saturday,? 7 February 2026/);
  await userEvent.click(details().getByRole("button", { name: "Change the planned close" })); expect(screen.getByRole("region", { name: "General" })).toBeInTheDocument();
});
it("says nothing of a planned close to who chose none", async () => {
  show(); await screen.findByText(/checks passed/); expect(screen.queryByText("Planned close")).not.toBeInTheDocument(); expect(screen.getByRole("button", { name: /^Jan/ })).not.toHaveTextContent("Target");
});
it("goes to a month from the strip, and not to one that has not begun", async () => {
  jest.useFakeTimers({ now: new Date("2026-03-10T12:00:00Z"), doNotFake: ["setTimeout", "setInterval", "queueMicrotask", "nextTick", "setImmediate", "requestAnimationFrame"] });
  try {
    state = { ...state, months: { "2026-02": "closed-with-exceptions" } }; show(); await screen.findByText(/checks passed/);
    await userEvent.click(screen.getByRole("button", { name: /^Feb.*Closed with exceptions/ })); expect(replace).toHaveBeenCalledWith("/monthly-close?month=2026-02", { scroll: false });
    expect(screen.getByRole("button", { name: /^Apr.*not begun/ })).toBeDisabled(); expect(screen.getByRole("button", { name: /^Mar.*Not started/ })).toBeEnabled();
  } finally { jest.useRealTimers(); }
});

const everyday = () => within(screen.getByRole("row", { name: /^Everyday/ }));
const balanceField = async () => { await screen.findByText(/checks? passed/); await userEvent.click(line("Account balances")); return screen.getByRole("textbox", { name: "Bank closing balance, Everyday" }); };
it("puts a balance that is still being saved into the record", async () => {
  show();
  const field = await balanceField(), answer = global.fetch as jest.Mock, slow = answer.getMockImplementation()!;
  await waitFor(() => expect(screen.getByRole("button", { name: "Close month" })).toBeEnabled());
  // Saving takes a while, and the dialog is opened meanwhile.
  answer.mockImplementation(async (url: string, init?: RequestInit) => { const body = init?.body ? (JSON.parse(String(init.body)) as CloseCommand) : null; if (body?.action === "proof") { await new Promise((r) => setTimeout(r, 200)); state = { ...state, proofs: [{ accountId: "a", amountMinor: body.proof!.amountMinor, actualMinor: 0, checkedAt: "" }] }; } return slow(url, init); });
  fireEvent.change(field, { target: { value: "60" } }); fireEvent.blur(field);
  await userEvent.click(screen.getByRole("button", { name: "Close month" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText(/0 of 1 account verified/)).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Accept what is still open" }));
  await userEvent.type(within(dialog).getByRole("textbox"), "Known");
  await userEvent.click(within(dialog).getByRole("button", { name: "Confirm close" }));
  await screen.findByText(/as recorded at close/);
  expect(sent.at(-1)).toMatchObject({ action: "close", snapshot: { accounts: [{ proof: { amountMinor: 6_000 } }] } });
});

it("does not call a balance verified before it is kept, says when it was not, and does not close with it", async () => {
  state = { ...state, proofs: [] }; show();
  const field = await balanceField(), answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  expect(everyday().getByText("Not entered")).toBeInTheDocument();
  answer.mockImplementation(async (url: string, init?: RequestInit) => (init?.body && String(init.body).includes('"proof"') ? { ok: false, json: async () => ({ error: "Disk is full" }) } : before(url, init)));
  await userEvent.type(field, "50.00"); expect(everyday().queryByText("Verified")).not.toBeInTheDocument();
  await act(async () => { fireEvent.blur(field); });
  expect(await screen.findByText(/Disk is full/)).toBeInTheDocument(); expect(field).toHaveValue("50.00");
  const dialog = await openDialog();
  expect(await within(dialog).findByText(/balance you typed is not saved/)).toBeInTheDocument(); expect(within(dialog).getByRole("button", { name: "Confirm close" })).toBeDisabled();
});

it("says when a stored backup did not reach every place", async () => {
  runPolicyNow.mockResolvedValue({ stored: true, verified: true, message: "Stored, but 1 destination failed: no answer" });
  withBackup(); show(); await closeNow();
  expect(await screen.findByText("Verified, incomplete")).toBeInTheDocument(); expect(screen.getByText(/1 destination failed/)).toBeInTheDocument();
});

it("has nothing to close before the first entry", async () => {
  reads.readAccountBalances.mockResolvedValue({ accounts: [], balances: new Map(), cleared: new Map(), active: new Set(), statements: new Map() });
  show();
  expect(await screen.findByText("Nothing to check in January 2026")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Close month" })).toBeDisabled();
});

it("finds an account in the settings, keeps the two choices apart, and asks before it drops them", async () => {
  reads.readAccountBalances.mockResolvedValue({ accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }, { id: "g", name: "Gold card", closed: false, accountClass: null }, { id: "o", name: "Old savings", closed: true, accountClass: "savings" }], balances: new Map([["a", 5_000]]), cleared: new Map(), active: new Set(["a"]), statements: new Map() });
  show(); await screen.findByText(/checks passed/);
  await userEvent.click(screen.getByRole("button", { name: "Settings" }));
  await userEvent.click(within(screen.getByRole("navigation", { name: "Settings" })).getByRole("button", { name: /^Accounts/ })); const sheet = screen.getByRole("region", { name: "Accounts" }), save = within(sheet).getByRole("button", { name: "Save settings" });
  expect(within(sheet).queryByText("Old savings")).not.toBeInTheDocument(); expect(within(sheet).getByText("Unclassified")).toBeInTheDocument(); expect(save).toBeDisabled();
  await userEvent.type(within(sheet).getByRole("textbox", { name: "Search accounts" }), "gold");
  expect(within(sheet).queryByText("Everyday")).not.toBeInTheDocument();
  await userEvent.click(within(sheet).getByRole("checkbox", { name: "Fully reconciled: Gold card" }));
  expect(within(sheet).getByRole("checkbox", { name: "Verify balance: Gold card" })).not.toBeChecked();
  await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" })); expect(await screen.findByText("Discard unsaved changes?")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Keep editing" })); await userEvent.click(within(sheet).getByRole("button", { name: "Save settings" }));
  expect(sent).toMatchObject([{ action: "settings", revision: 1, settings: { include: [], exclude: [], reconcile: ["g"] } }]);
});

it("reads a typed balance in Actual's sign", () => {
  expect(readBalance("1,234.50", false)).toEqual({ ok: true, value: 123_450 }); expect(readBalance("-20", false)).toEqual({ ok: true, value: -2_000 });
  expect(readBalance("20", true)).toEqual({ ok: true, value: -2_000 }); expect(readBalance("(5.00)", true)).toEqual({ ok: true, value: 500 });
  expect(readBalance("0", true)).toEqual({ ok: true, value: 0 }); expect(readBalance("", false)).toEqual({ ok: true, value: null }); expect(readBalance("abc", false).ok).toBe(false);
});

const entry = (id: string, date: string, more: object = {}) => ({ id, date, amountMinor: -30_000, accountId: "a", accountName: "Everyday", payeeId: "p", payeeName: "Parents", categoryId: null, categoryName: null, notes: null, transferId: null, cleared: true, isParent: false, lines: [], ...more });
const found = (...entries: object[]) => ({ entries, known: { payee: new Set(["p"]), category: new Set(), account: new Set(["a"]) }, accountOf: new Map() });
const parents = taskSchema.parse({ ...newTask("m", "Send money home", "2026-01"), schedule: { frequency: "monthly", first: "2026-01", due: { offset: 0, day: 27 } }, completion: { kind: "transaction", match: "all", conditions: [{ field: "payee", operator: "equals", value: "p" }], other: null, direction: "out", amount: { kind: "any" }, evidence: "recorded", scope: { kind: "due", before: 7, after: 7 } } });
const card = () => within(screen.getByRole("list", { name: "Custom tasks" })), openTasks = async () => { await screen.findByText(/checks? passed/); await userEvent.click(line("Custom tasks")); },
  openTask = async (name: string) => { await openTasks(); const row = card().getByRole("button", { name }); if (row.getAttribute("aria-expanded") === "false") await userEvent.click(row); };

it("ticks a task by the entry that is there, and leads to it", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26")));
  show(); await openTasks();
  expect(await card().findByText("Matched")).toBeInTheDocument(); expect(line("Custom tasks")).toHaveTextContent("1 of 1"); expect(card().getByRole("checkbox")).toBeChecked(); expect(card().getByRole("checkbox")).toBeDisabled();
  await openTask("Send money home");
  await userEvent.click(details().getByRole("button", { name: /View transaction/ }));
  expect(useTransactionsLink.getState()).toMatchObject({ link: { constraints: { namedIds: ["x"] }, origin: { back: "/monthly-close?month=2026-01" } } });
});

it("lets the user choose between two entries, take it back, and skip with a reason", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26"), entry("y", "2026-01-28")));
  show();
  await openTask("Send money home"); expect(details().getByText("2 entries could be it")).toBeInTheDocument();
  await userEvent.click(details().getByRole("button", { name: "Choose the entry of 28 Jan 2026" }));
  expect(await card().findByText("Matched")).toBeInTheDocument(); expect(sent.at(-1)).toMatchObject({ action: "choice", choice: { kind: "evidence", id: "y" } });
  await userEvent.click(details().getByRole("button", { name: "Reset decision" })); expect(await card().findByText("Needs review")).toBeInTheDocument();
  await userEvent.click(details().getByRole("button", { name: "Skip this month" }));
  await userEvent.type(details().getByRole("textbox"), "On holiday"); await userEvent.click(details().getByRole("button", { name: "Skip it" }));
  expect(await card().findByText("Skipped")).toBeInTheDocument(); expect(screen.getByText("Ready to close")).toBeInTheDocument();
});

it("closes with a task that is still open only once it is accepted, and records how it stood", async () => {
  state = { ...state, settings: { ...state.settings, closing: { kind: "day", day: 7 }, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found());
  show(); expect(await screen.findByText(/Target was 07 Feb 2026/)).toBeInTheDocument();
  const dialog = await openDialog(); expect(await within(dialog).findByText("Not found")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Accept what is still open" })); await userEvent.type(within(dialog).getByRole("textbox"), "Paid late"); await userEvent.click(within(dialog).getByRole("button", { name: "Confirm close" }));
  expect(await screen.findByText("Send money home (not found)")).toBeInTheDocument(); await userEvent.click(line("Custom tasks")); expect(details().getByText("Accepted · Not found")).toBeInTheDocument();
  expect(sent.at(-1)).toMatchObject({ snapshot: { target: "2026-02-07", planning: null, accepted: { tasks: ["m"], checks: [] }, tasks: [{ id: "m", done: false, state: "missing", due: "2026-01-27", evidence: null }] } });
});

it("asks again when the entry of a task is gone at the last look", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26")));
  show(); await openTasks(); await screen.findAllByText("Matched"); reads.readTaskEntries.mockResolvedValue(found());
  const dialog = await openDialog(); expect(await within(dialog).findByText(/results changed since you looked/)).toBeInTheDocument(); expect(within(dialog).getByRole("button", { name: "Confirm close" })).toBeDisabled();
});

it("does not call a task done when its entries could not be read", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockRejectedValue(new Error("Server is away"));
  show(); await openTask("Send money home"); expect(details().getByText("Server is away")).toBeInTheDocument(); expect(card().getByText("Couldn't check")).toBeInTheDocument(); expect(details().getByText("0 of 1 task done")).toBeInTheDocument();
});

it("adds a task from the page that begins with its month, and refuses a rule that says nothing", async () => {
  show(); await openTasks();
  await userEvent.click(screen.getByRole("button", { name: "Add task" }));
  const sheet = document.body; await userEvent.type(within(sheet).getByRole("textbox", { name: "Name" }), "Look at investments");
  await userEvent.click(within(sheet).getByRole("radio", { name: /Match a transaction/ })); await userEvent.click(within(sheet).getByRole("button", { name: "Save task" }));
  expect(within(sheet).getByRole("alert")).toHaveTextContent("Say what to look for"); expect(sent).toEqual([]);
  await userEvent.click(within(sheet).getByRole("radio", { name: /I tick it/ })); await userEvent.click(within(sheet).getByRole("button", { name: "Save task" }));
  await waitFor(() => expect(sent).toMatchObject([{ action: "settings", settings: { tasks: [{ id: "t" }, { name: "Look at investments", schedule: { frequency: "monthly", first: "2026-01" }, completion: { kind: "manual" } }] } }]));
  expect(await card().findByText("Look at investments")).toBeInTheDocument();
});

it("shows entries meant for another month only where month tags are used", async () => {
  show(); await screen.findByText(/checks passed/); expect(screen.queryByText("Planning review")).not.toBeInTheDocument(); expect(reads.readTagged).not.toHaveBeenCalled();
});
it("lists what a month tag moves, and keeps it with the close", async () => {
  state = { ...state, settings: { ...state.settings, planningTags: true } }; reads.readTagged.mockResolvedValue({ entries: [entry("e", "2026-02-02", { notes: "#2026-01 Electricity" }), entry("o", "2026-01-28", { notes: "#2026-02" })], accountOf: new Map() });
  show(); await screen.findByText(/checks? passed/); expect(line("Planning review")).toHaveTextContent("2 entries"); await userEvent.click(line("Planning review")); expect(details().getByText("1 entry assigned in, 1 assigned out")).toBeInTheDocument();
  await closeNow();
  await screen.findByText(/as recorded at close/); expect(sent.at(-1)).toMatchObject({ snapshot: { receivedMinor: 900, planning: { in: 1, out: 1, conflicts: 0, details: [expect.stringContaining("January 2026"), expect.stringContaining("February 2026")] } } });
});
it("still shows a month that was closed before tasks had more than a tick", async () => {
  state = { ...state, months: { "2026-01": "closed-with-exceptions" }, close: { id: "old", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", accepts: [], baseline: null, backup: null, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [], tasks: [{ id: "t", name: "Check receipts", done: true }, { id: "u", name: "Call bank", done: false }], accepted: { reason: "Later", checks: [], tasks: ["u"] } } } };
  show(); expect(await screen.findByText("Call bank (not done)")).toBeInTheDocument(); expect(screen.getByText(/with 1 exception/)).toBeInTheDocument(); expect(screen.getByText("1 of 2 tasks done")).toBeInTheDocument();
  await userEvent.click(line("Custom tasks")); expect(details().getByRole("row", { name: /^Check receipts .* Done$/ })).toBeInTheDocument(); expect(details().getByRole("row", { name: /^Call bank .* Accepted · Not done$/ })).toBeInTheDocument();
});

it("tries again to clear a balance when that could not be saved", async () => {
  show(); await balanceField();
  const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!; let proofs = 0;
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.body && String(init.body).includes('"proof"')) { proofs += 1; expect(JSON.parse(String(init.body))).toMatchObject({ proof: null }); return { ok: false, json: async () => ({ error: "Disk is full" }) }; } return before(url, init); });
  await userEvent.click(screen.getByRole("button", { name: "Clear the balance entered for Everyday" })); await screen.findByText(/Disk is full/);
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(proofs).toBe(2));
});
it("does not write an old task over one that another tab changed", async () => {
  show(); await screen.findByText(/checks passed/);
  await openTask("Check receipts"); await userEvent.click(details().getByRole("button", { name: "Edit task" }));
  const sheet = document.body; await userEvent.type(within(sheet).getByRole("textbox", { name: "Note (optional)" }), "Paper ones too");
  state = { ...state, revision: 2, settings: { ...state.settings, tasks: [{ ...state.settings.tasks[0], name: "Check all receipts" }] } };
  await act(async () => { await client.invalidateQueries({ queryKey: ["periodClose", "state"] }); await new Promise((r) => setTimeout(r, 20)); });
  await userEvent.click(within(sheet).getByRole("button", { name: "Save task" }));
  expect(await within(sheet).findByText(/changed in another tab/)).toBeInTheDocument(); expect(sent).toEqual([]);
});
it("shows nothing of a test when the rule was changed meanwhile", async () => {
  let answer: (value: unknown) => void = () => {}; state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26")));
  show();
  await openTask("Send money home"); await userEvent.click(details().getByRole("button", { name: "Edit task" }));
  const sheet = document.body; reads.readTaskEntries.mockReturnValue(new Promise((r) => { answer = r; }));
  await userEvent.click(within(sheet).getByRole("button", { name: "Test rule" }));
  await userEvent.type(within(sheet).getByRole("textbox", { name: "Note (optional)" }), "Changed");
  await act(async () => { answer(found(entry("x", "2026-01-26"))); });
  await waitFor(() => expect(within(sheet).getByRole("button", { name: "Test rule" })).toBeEnabled()); expect(within(sheet).queryByText("Match found")).not.toBeInTheDocument();
});
it("says when a backup cannot be followed any more, and starts no other one by itself", async () => {
  state = { ...state, months: { "2026-01": "closed" }, close: { id: "old", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", accepts: [], baseline: null, backup: { policyId: "p", policyName: "Nightly", holdsBench: false, state: "running", attempt: "elsewhere", runId: "r", startedAt: "2026-02-01T00:00:00Z", finishedAt: null, message: null }, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [], tasks: [], accepted: null } } };
  const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  answer.mockImplementation(async (url: string, init?: RequestInit) => (String(url).includes("/runs/") ? { ok: false, status: 404, json: async () => ({ error: "Run not found" }) } : before(url, init)));
  show();
  expect(await screen.findByText("Not known")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Start another" })).toBeInTheDocument(); expect(runPolicyNow).not.toHaveBeenCalled();
});

it("saves the newer balance when an earlier one could not be saved", async () => {
  show(); const field = await balanceField(), answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!, amounts: number[] = [];
  let fail: () => void = () => {};
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.body && String(init.body).includes('"proof"')) { amounts.push(JSON.parse(String(init.body)).proof.amountMinor); if (amounts.length === 1) { await new Promise<void>((r) => { fail = r; }); return { ok: false, json: async () => ({ error: "Disk is full" }) }; } } return before(url, init); });
  await userEvent.type(field, "60"); await act(async () => { fireEvent.blur(field); });
  await userEvent.type(field, "70"); await act(async () => { fireEvent.blur(field); fail(); });
  await screen.findByText(/Disk is full/); await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(amounts).toEqual([6_000, 7_000]));
});
it("does not call a backup failed when only its state could not be read", async () => {
  runPolicyNow.mockImplementation(async (_rule, _all, onStarted: (id: string) => void) => { onStarted("r1"); await new Promise((r) => setTimeout(r, 20)); throw new RunReadError("Busy", 503); });
  const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  answer.mockImplementation(async (url: string, init?: RequestInit) => (String(url).includes("/runs/") ? { ok: true, json: async () => ({ run: { id: "r1", status: "succeeded", result: { data: { stored: true, verified: true } } } }) } : before(url, init)));
  withBackup(); show(); await closeNow();
  expect(await screen.findByText("Verified")).toBeInTheDocument(); expect(sent.filter((c) => c.action === "backup-end")).toMatchObject([{ verified: true }]); expect(runPolicyNow).toHaveBeenCalledTimes(1);
});
it("asks again when another tab left an account out, although all checks still pass", async () => {
  const two = { accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }, { id: "b", name: "Spare", closed: false, accountClass: "bank" }], balances: new Map([["a", 5_000], ["b", 5_000]]), cleared: new Map(), active: new Set(["a", "b"]), statements: new Map() };
  reads.readAccountBalances.mockResolvedValue(two); state = { ...state, proofs: ["a", "b"].map((accountId) => ({ accountId, amountMinor: 5_000, actualMinor: 5_000, checkedAt: "" })) };
  show(); await screen.findAllByText("2 of 2 accounts verified");
  state = { ...state, settings: { ...state.settings, exclude: ["b"] } };
  expect(await within(await openDialog()).findByText(/results changed since you looked/)).toBeInTheDocument();
});

it("never clears a saved balance because another one could not be saved", async () => {
  show(); const field = await balanceField(), answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!, proofs: unknown[] = [];
  let fail: () => void = () => {};
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.body && String(init.body).includes('"proof"')) { proofs.push(JSON.parse(String(init.body)).proof); await new Promise<void>((r) => { fail = r; }); return { ok: false, json: async () => ({ error: "Disk is full" }) }; } return before(url, init); });
  await userEvent.type(field, "60"); await act(async () => { fireEvent.blur(field); });
  // Back to what is saved while the other one is under way: nothing is left to try.
  await userEvent.type(field, "50.00"); await act(async () => { fail(); await new Promise((r) => setTimeout(r, 20)); });
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument(); expect(proofs).toEqual([{ amountMinor: 6_000, actualMinor: 5_000 }]); expect(field).toHaveValue("50.00");
});
it("does not end a backup twice when the answer to its end was lost", async () => {
  runPolicyNow.mockImplementation(async (_rule, _all, onStarted: (id: string) => void) => { onStarted("r1"); return { stored: true, verified: true, message: null }; });
  const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  answer.mockImplementation(async (url: string, init?: RequestInit) => { const result = await before(url, init); if (init?.body && String(init.body).includes('"backup-end"')) throw new Error("Connection lost"); return result; });
  withBackup(); show(); await closeNow();
  expect(await screen.findByText("Verified")).toBeInTheDocument(); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(sent.filter((c) => c.action === "backup-end")).toHaveLength(1); expect(answer.mock.calls.some(([url]) => String(url).includes("/runs/"))).toBe(false);
});
it("keeps a balance that is typed and not saved while another check is looked at", async () => {
  show(); const field = await balanceField(); await userEvent.type(field, "12"); await userEvent.click(line("Budget review")); await userEvent.click(line("Account balances"));
  expect(screen.getByRole("textbox", { name: "Bank closing balance, Everyday" })).toHaveValue("12");
});
it("ticks a task on the screen of the tasks", async () => {
  show(); await openTasks(); await userEvent.click(card().getByRole("checkbox", { name: "Done: Check receipts" }));
  await waitFor(() => expect(sent).toMatchObject([{ action: "task", taskId: "t", done: false }]));
});

it("says where a difference comes from, and leads to each way to put it right", async () => {
  state = { ...state, proofs: [{ accountId: "a", amountMinor: 4_000, actualMinor: 5_000, checkedAt: "" }] };
  show(); await screen.findByText(/checks passed/); await userEvent.click(line("Account balances"));
  const box = within(screen.getByRole("region", { name: "Resolve the difference: Everyday" }));
  expect(box.getByText(/The bank agrees with what is cleared/)).toBeInTheDocument(); expect(box.getByText(/Entries through 31 Jan 2026, by their status now/)).toBeInTheDocument();
  await userEvent.click(box.getByRole("button", { name: "Reconcile statement: Everyday" })); expect(push).toHaveBeenLastCalledWith("/reconciliation?account=a&tag=January%202026");
  await userEvent.click(box.getByRole("button", { name: "Not cleared: Everyday" })); expect(useTransactionsLink.getState().asked).toMatchObject({ filter: { bank: "uncleared", base: { date: { to: "2026-01-31" }, accounts: { ids: ["a"] } } } });
  await userEvent.click(box.getByRole("button", { name: "Earlier transactions: Everyday" })); expect(useTransactionsLink.getState().asked).toMatchObject({ filter: { base: { date: { to: "2025-12-31" } } } });
  box.getByRole("button", { name: "Correct the bank balance: Everyday" }).click(); expect(screen.getByRole("textbox", { name: "Bank closing balance, Everyday" })).toHaveFocus();
});

it("takes Actual's balance as the bank's in one step, and filters the accounts without dropping what is typed", async () => {
  state = { ...state, proofs: [] };
  reads.readAccountBalances.mockResolvedValue({ accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }, { id: "b", name: "Joint", closed: false, accountClass: "bank" }], balances: new Map([["a", 5_000], ["b", 700]]), cleared: new Map(), active: new Set(["a", "b"]), statements: new Map() });
  show(); await userEvent.type(await balanceField(), "12"); const pill = (name: RegExp) => userEvent.click(details().getByRole("button", { name }));
  await pill(/^Verified 0/); expect(screen.queryByRole("textbox", { name: "Bank closing balance, Everyday" })).not.toBeInTheDocument();
  await pill(/^All 2/); expect(screen.getByRole("textbox", { name: "Bank closing balance, Everyday" })).toHaveValue("12");
  // What is typed is not thrown away by the button beside it.
  expect(screen.getByRole("button", { name: "Same as Actual: Everyday" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Same as Actual: Joint" }));
  await waitFor(() => expect(sent).toMatchObject([{ action: "proof", accountId: "b", proof: { amountMinor: 700, actualMinor: 700 } }]));
});

it("says when Actual's balance could not be taken, and tries the same again", async () => {
  state = { ...state, proofs: [] }; show(); await balanceField(); const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  answer.mockImplementation(async (...args: unknown[]) => { if ((args[1] as RequestInit | undefined)?.body) throw new Error("No connection"); return before(...args); });
  await userEvent.click(screen.getByRole("button", { name: "Same as Actual: Everyday" })); const alert = await screen.findByText(/^Not saved:/);
  answer.mockImplementation(before); await userEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(sent).toMatchObject([{ action: "proof", accountId: "a", proof: { amountMinor: 5_000, actualMinor: 5_000 } }])); await waitFor(() => expect(screen.queryByText(/^Not saved:/)).not.toBeInTheDocument());
});
it("does not say that the month can be closed while a balance is not saved", async () => {
  show(); const field = await balanceField(); await userEvent.click(line("Overview")); expect(details().getByText("You can close the month.")).toBeInTheDocument();
  await userEvent.click(line("Account balances")); await userEvent.type(field, "x"); await userEvent.click(line("Overview"));
  expect(details().queryByText("You can close the month.")).not.toBeInTheDocument(); expect(within(details().getByRole("region", { name: "1 thing is left" })).getByText("1 balance you typed is not saved yet")).toBeInTheDocument();
});

const TRACKING = { mode: "tracking", state: { groupsById: {}, groupOrder: [], summary: { month: "2026-01", incomeAvailable: 0, lastMonthOverspent: 0, forNextMonth: 0, totalBudgeted: -25_000, toBudget: 0, fromLastMonth: 0, totalIncome: 50_000, totalSpent: -25_000, totalBalance: 0 },
  categoriesById: Object.fromEntries([["food", "Food", 20_000, -23_000], ["fun", "Fun", 0, -1_500], ["rent", "Rent", 5_000, -500]].map(([id, name, budgeted, actuals]) => [id, { id, name, groupId: "g", groupName: "Living", isIncome: false, hidden: false, budgeted, actuals, balance: 0, carryover: false }])) } };
it("reviews the budget as a whole, by what made the difference, and by category", async () => {
  reads.readBudget.mockResolvedValue(TRACKING); show(); await screen.findByText(/need[s]? review/); await userEvent.click(line("Budget review"));
  // The result of the month is the budget's own, and not the sum of the overruns.
  expect(details().getByText(/^Planned 250.00/)).toHaveTextContent("Planned 250.00, 0.00"); expect(details().getByText(/2 categories, 45.00 together: 30.00 over a plan, 15.00 without one/)).toBeInTheDocument();
  // Each step begins where the one before it ended, and together they lead to the actual result.
  const steps = [...details().getByRole("region", { name: "From the planned to the actual result" }).querySelectorAll("svg text")].map((t) => t.textContent ?? "");
  // Each column is its amount and then its name, in the order of the steps.
  const amounts = steps.filter((t) => /^[+-]?[\d,]+\.\d\d$/.test(t)).map((t) => Number(t.replace(/[+,]/g, "")));
  expect(steps.join(" ")).toMatch(/Planned net.*Extra income.*Overspent.*Saved.*Actual net/); expect(amounts).toHaveLength(5); expect(amounts[2]).toBe(-45); expect(amounts.slice(0, 4).reduce((n, v) => n + v, 0)).toBeCloseTo(amounts[4]);
  expect(within(details().getByRole("region", { name: "Spending by group" })).getByRole("listitem")).toHaveAttribute("title", "Living: spent 250.00, plan 250.00");
  const table = () => within(details().getByRole("region", { name: "Categories" }));
  // A figure that can be opened is named for a screen reader, so a line is found by what it shows.
  const lines = () => table().getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent).join(" | ")), shows = (start: string) => expect(lines().some((l) => l.startsWith(start))).toBe(true);
  shows("Living | 250.00 | 250.00 | 0.00 | 2 to review, 45.00 over"); shows("Food | 200.00 | 230.00 | -30.00 | Over plan"); expect(table().queryByText("Rent")).not.toBeInTheDocument();
  await userEvent.click(table().getByRole("button", { name: "Collapse all" })); expect(table().queryByText("Food")).not.toBeInTheDocument(); await userEvent.click(table().getByRole("button", { name: "Living" }));
  await userEvent.click(table().getByRole("button", { name: /^All 3/ })); shows("Rent | 50.00 | 5.00 | +45.00 | Under plan");
  // The categories come as the budget has them, until the most over is asked for first.
  const names = () => lines().map((l) => l.split(" | ")[0]);
  expect(names()).toEqual(["Living", "Food", "Fun", "Rent"]); await userEvent.click(table().getByRole("button", { name: "Largest first" })); expect(names()).toEqual(["Living", "Food", "Fun", "Rent"]);
});
it("opens the transactions or the variance behind a figure of the budget", async () => {
  reads.readBudget.mockResolvedValue(TRACKING); mockBudgetState = { ...TRACKING.state, groupsById: { g: { id: "g", name: "Living", isIncome: false, hidden: false } } };
  show(); await screen.findByText(/need[s]? review/); await userEvent.click(line("Budget review"));
  const opens = async (name: RegExp | string, dialog: "transactions" | "variance") => { await userEvent.click(details().getByRole("button", { name })); const close = await screen.findByRole("button", { name: new RegExp(`^Close ${dialog} of`) }); const target = opened[dialog].mock.lastCall![0]; await userEvent.click(close); return target; };
  expect(await opens("Food, 230.00. Show the transactions", "transactions")).toMatchObject({ entity: "category", categoryIds: ["food"], monthStart: "2026-01", monthEnd: "2026-01" });
  expect(await opens("Food, -30.00. Show the variance", "variance")).toMatchObject({ entity: "category", categoryIds: ["food"] });
  expect(details().queryByRole("button", { name: "Living, 0.00. Show the variance" })).not.toBeInTheDocument();
  // The group's bar and its line in the table open the same thing.
  for (const region of ["Spending by group", "Categories"]) {
    await userEvent.click(within(details().getByRole("region", { name: region })).getByRole("button", { name: "Living, 250.00. Show the transactions" }));
    const close = await screen.findByRole("button", { name: "Close transactions of Living" }); expect(opened.transactions.mock.lastCall![0]).toMatchObject({ id: "g", entity: "group", categoryIds: ["food", "fun", "rent"] }); await userEvent.click(close);
  }
  expect(await opens("Overspent: -45.00. Show the variance", "variance")).toMatchObject({ entity: "category", categoryIds: ["food", "fun"] });
  expect(await opens("Saved: +45.00. Show the variance", "variance")).toMatchObject({ categoryIds: ["rent"] });
  expect(await opens("spending, 250.00. Show the transactions", "transactions")).toMatchObject({ id: "__month_expenses__", categoryIds: ["food", "fun", "rent"] });
  // Nothing was planned to be opened: it has no transactions.
  expect(details().queryByRole("button", { name: /^Food, 200\.00/ })).not.toBeInTheDocument();
});

it("keeps signed Tracking differences visible without opening a magnitude-based variance", async () => {
  const food = { ...TRACKING.state.categoriesById.food, budgeted: -10_000, actuals: -8_000 };
  mockBudgetState = {
    ...TRACKING.state,
    categoriesById: { food },
    groupsById: { g: { id: "g", name: "Living", isIncome: false, hidden: false } },
    summary: { ...TRACKING.state.summary, totalBudgeted: -10_000, totalSpent: -8_000 },
  };
  reads.readBudget.mockResolvedValue({ mode: "tracking", state: mockBudgetState });
  show();
  await screen.findByText(/need[s]? review/);
  await userEvent.click(line("Budget review"));
  const categories = within(details().getByRole("region", { name: "Categories" }));
  expect(categories.getAllByRole("cell", { name: "-180.00" })).toHaveLength(2);
  expect(categories.queryByRole("button", { name: /Show the variance/ })).not.toBeInTheDocument();
  expect(details().queryByRole("button", { name: /^Overspent:|^spending difference,/ })).not.toBeInTheDocument();
  expect(categories.getByRole("button", { name: "Food, 80.00. Show the transactions" })).toBeInTheDocument();
});

it("shows what a passed check went by, and the same from the record once the month is closed", async () => {
  reads.readLoans.mockResolvedValue([{ id: "car", name: "Car loan", installments: [{ no: 7, dueDate: "2026-01-20", status: "recorded", scheduledMinor: 1_950, note: null, payment: { id: "pay", date: "2026-01-19", amountMinor: 1_950 } }] }]); state = { ...state, settings: { ...state.settings, reconcile: ["a"] } };
  show(); await screen.findByText(/checks passed/); await userEvent.click(line("Loans"));
  const row = /^No. 7 20 Jan 2026 19.50 19.50 19 Jan 2026 0.00 Paid/; expect(details().getByRole("row", { name: row })).toBeInTheDocument(); expect(details().getByRole("button", { name: /^View payment: Car loan/ })).toBeInTheDocument();
  await userEvent.click(line("Unreconciled entries")); expect(details().getByRole("row", { name: /^Everyday 0 - - - Reconciled/ })).toBeInTheDocument();
  await closeNow(); await screen.findByText(/as recorded at close/);
  const kept = (sent.at(-1) as Extract<CloseCommand, { action: "close" }>).snapshot; expect(snapshotSchema.safeParse(kept).error).toBeUndefined(); expect(kept).toMatchObject({ accounts: [{ clearedMinor: 4_000 }], evidence: { loans: [{ payment: { id: "pay" } }], quality: { uncategorized: 0 } } });
  // Nothing is read for it again, and it leads nowhere.
  const before = reads.readLoans.mock.calls.length; await userEvent.click(line("Loans")); expect(details().getByRole("row", { name: row })).toBeInTheDocument(); expect(details().queryByRole("button", { name: /^View payment/ })).not.toBeInTheDocument(); expect(reads.readLoans).toHaveBeenCalledTimes(before);
});
it("counts a payment once when it paid two repayments", async () => {
  const both = { id: "pay", date: "2026-01-19", amountMinor: 4_000 }, one = { status: "recorded", scheduledMinor: 2_000, note: null };
  reads.readLoans.mockResolvedValue([{ id: "car", name: "Car loan", installments: [{ ...one, no: 7, dueDate: "2026-01-12", payment: null, settledBy: both }, { ...one, no: 8, dueDate: "2026-01-20", payment: both }] }]);
  show(); await screen.findByText(/checks passed/); await userEvent.click(line("Loans"));
  expect(details().getByText("2 of 2 paid", { selector: "dd *, dd" })).toBeInTheDocument();
  const paid = details().getAllByText("Paid", { selector: "dt" })[0]; expect(paid.parentElement).toHaveTextContent(/^Paid40\.00/);
});
it("keeps counting a balance as not saved when the one before it was saved meanwhile", async () => {
  show(); const field = await balanceField(), answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  let go: () => void = () => {};
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.body && String(init.body).includes('"proof"')) { await new Promise<void>((r) => { go = r; }); state = { ...state, proofs: [{ accountId: "a", amountMinor: 6_000, actualMinor: 5_000, checkedAt: "" }] }; } return before(url, init); });
  await userEvent.type(field, "60"); await act(async () => { fireEvent.blur(field); });
  fireEvent.change(field, { target: { value: "50.00" } }); expect(field).toHaveValue("50.00"); await act(async () => { go(); await new Promise((r) => setTimeout(r, 20)); });
  expect(field).toHaveValue("50.00"); expect(await within(await openDialog()).findByText(/not saved/i)).toBeInTheDocument();
});
it("does not count a balance of the month before as not saved after the user went on", async () => {
  const page = show(), field = await balanceField(), answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  let go: () => void = () => {};
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.body && String(init.body).includes('"action":"proof"')) await new Promise<void>((r) => { go = r; }); return before(url, init); });
  await userEvent.type(field, "60"); await act(async () => { fireEvent.blur(field); }); fireEvent.change(field, { target: { value: "50.00" } });
  await userEvent.click(screen.getByRole("button", { name: /^Feb/ })); mockMonth = "2026-02"; page.again(); await act(async () => { go(); await new Promise((r) => setTimeout(r, 20)); });
  await closeNow(); await waitFor(() => expect(sent.at(-1)).toMatchObject({ action: "close", month: "2026-02" }));
});
it("is not ready to close while a balance is typed and not saved", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [] } }; show(); await screen.findByText("Ready to close"); await userEvent.type(await balanceField(), "x"); expect(screen.queryByText("Ready to close")).not.toBeInTheDocument();
});
/** Closes with a backup, whose end or whose state afterwards can be lost. */
const closeWithBackup = async () => { withBackup(); show(); await closeNow(); };
it("does not follow a backup by what it was before, when Bench could not be read again", async () => {
  runPolicyNow.mockImplementation(async (_rule, _all, onStarted: (id: string) => void) => { onStarted("r1"); return { stored: true, verified: true, message: null }; });
  const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!; let away = false;
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (away) throw new Error("Connection lost"); const result = await before(url, init); if (init?.body && String(init.body).includes('"backup-end"')) { away = true; throw new Error("Connection lost"); } return result; });
  await closeWithBackup(); const retry = await screen.findByRole("button", { name: "Retry" }); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(answer.mock.calls.some(([url]) => String(url).includes("/runs/"))).toBe(false); away = false; await userEvent.click(retry);
  expect(await screen.findByText("Verified")).toBeInTheDocument(); expect(sent.filter((c) => c.action === "backup-end")).toHaveLength(1); expect(answer.mock.calls.some(([url]) => String(url).includes("/runs/"))).toBe(false);
});
it("ends a backup only once Bench knows its run, so a late answer does not say that it is still running", async () => {
  runPolicyNow.mockImplementation(async (_rule, _all, onStarted: (id: string) => void) => { onStarted("r1"); return { stored: true, verified: true, message: null }; });
  const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!;
  answer.mockImplementation(async (url: string, init?: RequestInit) => { const result = await before(url, init); if (init?.body && String(init.body).includes('"backup-run"')) { const then = state; await new Promise((r) => setTimeout(r, 40)); return { ok: true, json: async () => then }; } return result; });
  await closeWithBackup(); expect(await screen.findByText("Verified")).toBeInTheDocument(); await act(async () => { await new Promise((r) => setTimeout(r, 60)); }); expect(screen.getByText("Verified")).toBeInTheDocument(); expect(sent.map((c) => c.action).slice(-2)).toEqual(["backup-run", "backup-end"]);
});
it("keeps the editor and the reason of a task as they are while they are being saved", async () => {
  state = { ...state, done: [] }; show(); await openTask("Check receipts"); const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!; let go: () => void = () => {};
  answer.mockImplementation(async (url: string, init?: RequestInit) => { if (init?.body && /"(choice|settings)"/.test(String(init.body))) await new Promise<void>((r) => { go = r; }); return before(url, init); });
  await userEvent.click(screen.getByRole("button", { name: "Skip this month" })); const why = screen.getByRole("textbox", { name: /Reason for skipping/ }); await userEvent.type(why, "Travel"); await userEvent.click(screen.getByRole("button", { name: "Skip it" }));
  expect(why).toHaveAttribute("readonly"); expect(why).toHaveValue("Travel"); await act(async () => { go(); }); expect(await screen.findByText(/Left out this month · Travel/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Edit Check receipts" })); await userEvent.type(screen.getByRole("textbox", { name: "Name" }), " now"); await userEvent.click(screen.getByRole("button", { name: "Save task" }));
  await userEvent.click(line("Budget review")); expect(screen.getByRole("heading", { name: "Edit task" })).toBeInTheDocument(); expect(screen.queryByText("Discard unsaved changes?")).not.toBeInTheDocument(); await act(async () => { go(); }); await waitFor(() => expect(screen.queryByRole("heading", { name: "Edit task" })).not.toBeInTheDocument());
});
it("tests a rule in another month by what the task took there", async () => {
  const later = { ...parents, schedule: { ...parents.schedule, first: "2026-02" } }, here = global.fetch as jest.Mock, before = here.getMockImplementation()!;
  here.mockImplementation(async (url: string, init?: RequestInit) => (String(url).includes("month=2026-02") ? { ok: true, json: async () => ({ ...state, month: "2026-02", claims: [{ taskId: parents.id, id: "x", month: "2026-01" }] }) } : before(url, init)));
  state = { ...state, settings: { ...state.settings, tasks: [later] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-02-24"))); show(); await openTasks();
  await userEvent.click(screen.getByRole("button", { name: "Manage" })); await userEvent.click(await screen.findByRole("button", { name: /^Edit/ })); await userEvent.click(screen.getByRole("button", { name: "Test rule" }));
  await waitFor(() => expect(here.mock.calls.some(([url]) => String(url).includes("month=2026-02"))).toBe(true)); await waitFor(() => expect(screen.getByRole("button", { name: "Test rule" })).toBeEnabled()); expect(screen.queryByText(/Match found/)).not.toBeInTheDocument();
});

describe("settings", () => {
  const open = async (part: string) => { show(); await screen.findByText(/checks? passed/); await userEvent.click(screen.getByRole("button", { name: "Settings" })); if (part !== "General") await userEvent.click(within(screen.getByRole("navigation", { name: "Settings" })).getByRole("button", { name: new RegExp(`^${part}`) })); return within(document.body); };
  const save = async (sheet: Awaited<ReturnType<typeof open>>) => { await userEvent.click(sheet.getByRole("button", { name: "Save settings" })); await waitFor(() => expect(sent.at(-1)).toMatchObject({ action: "settings" })); return (sent.at(-1) as Extract<CloseCommand, { action: "settings" }>).settings; };
  it("say the whole day of the target, and up to when card bills count", async () => {
    const sheet = await open("General"); expect(sheet.getByText("Target for January 2026").nextSibling).toHaveTextContent("None"); expect(sheet.getByText("Card bills and loan repayments counted").nextSibling).toHaveTextContent("Up to Saturday, 7 February 2026");
    await userEvent.click(sheet.getByRole("radio", { name: "On a specific day of the week after a date" })); expect(sheet.getByText("Target for January 2026").nextSibling).toHaveTextContent("Sunday, 8 February 2026");
  });
  it("keep the days a month was closed with, whatever the target", async () => {
    state = { ...state, recorded: [{ month: "2026-01", from: "2026-01-08", through: "2026-02-07" }], settings: { ...state.settings, closing: { kind: "day", day: 20 } } };
    const sheet = await open("General"); expect(sheet.getByText("Target for January 2026").nextSibling).toHaveTextContent("20 February 2026"); expect(sheet.getByText("Card bills and loan repayments counted").nextSibling).toHaveTextContent("Up to Saturday, 7 February 2026");
  });
  it("keep an account that was added by hand when the listed ones are chosen together", async () => {
    const account = (id: string, name: string, accountClass: string | null) => ({ id, name, closed: false, accountClass });
    reads.readAccountBalances.mockResolvedValue({ accounts: [account("a", "Everyday", "bank"), account("c", "Broker", "investment")], balances: new Map([["a", 5_000]]), cleared: new Map(), active: new Set(["a"]), statements: new Map() });
    state = { ...state, settings: { ...state.settings, include: ["a"] } }; const sheet = await open("Accounts");
    await userEvent.click(sheet.getByRole("button", { name: "Verify balance: select all listed" })); expect([...((await save(sheet)).include ?? [])].sort()).toEqual(["a", "c"]);
  });
  it("tell chosen accounts from suggested ones, why some are left out, and change the listed ones together", async () => {
    const account = (id: string, name: string, accountClass: string | null) => ({ id, name, closed: false, accountClass });
    reads.readAccountBalances.mockResolvedValue({ accounts: [account("a", "Everyday", "bank"), account("b", "Empty", "bank"), account("c", "Broker", "investment"), account("d", "Box", null)], balances: new Map([["a", 5_000]]), cleared: new Map(), active: new Set(["a"]), statements: new Map() });
    state = { ...state, settings: { ...state.settings, reconcile: ["a"] } }; const sheet = await open("Accounts");
    expect(sheet.getByRole("region", { name: "Chosen by you" })).toHaveTextContent("Everyday"); expect(sheet.getByRole("region", { name: "Suggested by type" })).toHaveTextContent("Empty"); expect(sheet.getByRole("region", { name: "Other accounts" })).toHaveTextContent("Broker");
    expect(sheet.getByText("2 to verify · 1 to be fully reconciled")).toBeInTheDocument(); expect(sheet.getByText(/In January 2026 it is 1: 1 account had no balance/)).toBeInTheDocument(); expect(sheet.getByText(/1 account has no type/)).toBeInTheDocument();
    await userEvent.type(sheet.getByRole("textbox", { name: "Search accounts" }), "Br"); await userEvent.click(sheet.getByRole("button", { name: "Verify balance: select all listed" })); await userEvent.click(sheet.getByRole("button", { name: "Require reconciliation for all bank accounts" }));
    expect(await save(sheet)).toMatchObject({ include: ["c"], exclude: [], reconcile: ["a", "b"] });
  });
  it("add the year-end tasks for the month the year ends in, once", async () => {
    const sheet = await open("Custom tasks"); await userEvent.click(sheet.getByRole("button", { name: "Add year-end tasks" })); expect(sheet.getByRole("combobox", { name: "My year ends in" })).toHaveTextContent("December 2026");
    await userEvent.click(sheet.getByRole("button", { name: "Add 4 tasks" })); expect(sheet.getAllByText("Every December")).toHaveLength(4); expect(sheet.getByRole("button", { name: "Add year-end tasks" })).toBeDisabled(); expect(sent).toEqual([]);
    expect((await save(sheet)).tasks).toMatchObject([{ id: "t" }, ...Array.from({ length: 4 }, () => ({ enabled: true, schedule: { frequency: "yearly", first: "2026-12" }, completion: { kind: "manual" } }))]);
  });
  it("ask before a task is deleted", async () => {
    const sheet = await open("Custom tasks"); await userEvent.click(sheet.getByRole("button", { name: "Delete Check receipts" })); await userEvent.click(sheet.getByRole("button", { name: "Keep it" })); expect(sheet.getByRole("button", { name: "Edit Check receipts" })).toBeInTheDocument();
    await userEvent.click(sheet.getByRole("button", { name: "Delete Check receipts" })); await userEvent.click(sheet.getByRole("button", { name: "Delete task" })); expect((await save(sheet)).tasks).toEqual([]);
  });
  it("warn when the backup rule is gone, and only while a backup is wanted", async () => {
    state = { ...state, settings: { ...state.settings, backup: { after: true, policyId: "old" } } }; const sheet = await open("Backup"); expect(await sheet.findByRole("alert")).toHaveTextContent("The rule you chose is gone"); await userEvent.click(sheet.getByRole("checkbox", { name: /Create a backup/ }));
    expect(sheet.queryByRole("alert")).not.toBeInTheDocument(); expect(sheet.getByRole("combobox", { name: "Backup rule" })).toBeDisabled();
  });
});
it("keeps what is outstanding, awaited, reviewed and passed apart before closing, and leads back to a line", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [{ ...newTask("u", "Call the bank", null), schedule: { frequency: "monthly", first: null, due: { offset: 1, day: 5 } } }] }, done: [] };
  reads.readQuality.mockResolvedValue({ uncategorized: 2, duplicates: [], transfers: [], inReview: true }); show(); const dialog = within(await openDialog()), out = within(await dialog.findByRole("region", { name: "Outstanding" }));
  expect(out.getByText("Transaction quality")).toBeInTheDocument(); expect(dialog.getByText("Passed").nextSibling).toHaveTextContent("Account balances"); expect(dialog.getByText("Passed").nextSibling).not.toHaveTextContent("Transaction quality");
  await userEvent.click(out.getByRole("button", { name: "Review Transaction quality" })); await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument()); expect(details().getByRole("heading", { name: "Transaction quality" })).toBeInTheDocument(); expect(sent).toEqual([]);
});
it("says when what was read is a while ago", async () => {
  const clock = jest.spyOn(Date, "now"), at = Date.now(); show(); await screen.findByText(/^Checked /); expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument();
  clock.mockReturnValue(at - 20 * 60_000); await userEvent.click(screen.getByRole("button", { name: "Check again" })); await waitFor(() => expect(screen.queryByText("Checking again…")).not.toBeInTheDocument()); clock.mockRestore();
  expect(await screen.findByText(/may be out of date/)).toBeInTheDocument();
});
it("keeps saying what could not be read of the cards once the month is closed", async () => {
  state = { ...state, months: { "2026-01": "closed-with-exceptions" }, close: { id: "x", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", accepts: [], baseline: null, backup: null, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [{ id: "cards", status: "unavailable", summary: "1 item could not be checked", checkedAt: "2026-02-01T00:00:00Z", findings: 1, details: ["Credit Cards: 1 saved record cannot be read by this version"] }], tasks: [], accepted: { reason: "Later", checks: ["cards"], tasks: [] }, evidence: { cards: [] } } } };
  show(); await screen.findByRole("heading", { name: "January 2026 closed" }); await userEvent.click(line("Credit cards")); expect(details().getByText(/1 saved record cannot be read/)).toBeInTheDocument();
});
it("keeps what could not be read beside the cards that could", async () => {
  state = { ...state, months: { "2026-01": "closed-with-exceptions" }, close: { id: "x", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", accepts: [], baseline: null, backup: null, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [{ id: "cards", status: "unavailable", summary: "1 item could not be checked", checkedAt: "2026-02-01T00:00:00Z", findings: 1, details: ["Credit Cards: 1 saved record cannot be read by this version"], unread: ["Credit Cards: 1 saved record cannot be read by this version"] }], tasks: [], accepted: { reason: "Later", checks: ["cards"], tasks: [] }, bills: { from: "2026-01-08", through: "2026-02-07" }, evidence: { cut: ["cards"], cards: [{ id: "v", name: "Visa", note: null, statements: [], bills: [{ key: "b", dueDate: "2026-01-20", dueMinor: 500, paidMinor: 500, leftMinor: 0, label: "Paid in full", detail: "", tone: "good", carried: false, statement: null }] }] } } } };
  show(); await screen.findByRole("button", { name: /^Closing record/ }); await userEvent.click(line("Credit cards")); expect(details().getByText(/1 saved record cannot be read/)).toBeInTheDocument();
  expect(details().getByText("Paid in full")).toBeInTheDocument(); expect(details().getByText(/more lines than a record keeps/)).toBeInTheDocument();
});
it("still says which bills an older record looked at", async () => {
  state = { ...state, months: { "2026-01": "closed-with-exceptions" }, close: { id: "x", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", accepts: [], baseline: null, backup: null, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [{ id: "cards", status: "unavailable", summary: "1 item could not be checked", checkedAt: "2026-02-01T00:00:00Z", findings: 1, details: ["Credit Cards: 1 saved record cannot be read by this version"], unread: ["Credit Cards: 1 saved record cannot be read by this version"] }], tasks: [], accepted: { reason: "Later", checks: ["cards"], tasks: [] }, bills: { from: "2026-01-08", through: "2026-02-07" } } } };
  show(); await screen.findByRole("button", { name: /^Closing record/ }); await userEvent.click(line("Credit cards")); expect(details().getByText(/1 saved record cannot be read/)).toBeInTheDocument();
  expect(details().getByText("Bills due from 08 Jan 2026 to 07 Feb 2026")).toBeInTheDocument();
});

describe("after a month was closed", () => {
  const closed = (more: object = {}) => { state = { ...state, months: { "2026-01": "closed" }, closedAt: { "2026-01": "2026-02-01T00:00:00Z" }, close: { id: "c", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", backup: null, accepts: [], baseline: null, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [{ id: "a", name: "Everyday", balanceMinor: 5_000, proof: null }], excluded: [], receivedMinor: 900, spentMinor: 400, netMinor: 500, netNote: null, plannedMinor: null, checks: [], tasks: [], accepted: null, entries: [["e1", "2026-01-05", -400, "a", "food"]], ...more } } } as never; };
  const now = { entries: [["e1", "2026-01-05", -450, "a", "food"], ["e2", "2026-01-09", -100, "a", null]], balances: [["a", 4_850]] };
  const changes = { changes: [{ id: "e2", kind: "added", was: null, now: now.entries[1] }, { id: "e1", kind: "changed", was: ["e1", "2026-01-05", -400, "a", "food"], now: now.entries[0] }], older: [], now, byEntry: true, names: new Map([["a", "Everyday"], ["food", "Food"]]), payees: new Map([["e2", "Late shop"]]) };
  const watched = () => { const answer = global.fetch as jest.Mock, before = answer.getMockImplementation()!; answer.mockImplementation(async (url: string, init?: RequestInit) => (String(url).includes("part=watch") ? { ok: true, json: async () => ({ months: state.months, watched: { "2026-01": "1:was" } }) } : before(url, init))); };

  it("marks the month, lists what changed, and accepts it", async () => {
    closed(); watched(); reads.readMonthMarks.mockResolvedValue({ "2026-01": "2:now" }); reads.readChanges.mockResolvedValue(changes);
    show(); const part = within(await screen.findByRole("region", { name: "Changed since you closed" }));
    expect(await screen.findByRole("button", { name: /^Jan 2026, Changed since you closed it/ })).toBeInTheDocument(); expect(line("Closing record")).toHaveTextContent("Changed");
    expect(part.getByText("1 added, 1 changed")).toBeInTheDocument(); expect(part.getByRole("row", { name: /^Added Late shop 09 Jan 2026 Everyday No category -1.00/ })).toBeInTheDocument(); expect(part.getByRole("row", { name: /^Changed - 05 Jan 2026 Everyday Food -4.50 was -4.00/ })).toBeInTheDocument();
    await userEvent.click(part.getByRole("button", { name: "Accept changes" }));
    expect(sent).toEqual([{ action: "accept", month: "2026-01", id: "c", seen: 0, ...now, changes: { added: 1, removed: 0, changed: 1, netMinor: -150 } }]);
  });
  it("says that nothing changed, and when that could not be found out", async () => {
    closed(); watched(); reads.readMonthMarks.mockResolvedValue({ "2026-01": "1:was" });
    show(); const part = within(await screen.findByRole("region", { name: "Since you closed" })); expect(await screen.findByText("Nothing changed")).toBeInTheDocument(); expect(part.queryByRole("button", { name: "Accept changes" })).not.toBeInTheDocument(); expect(screen.queryByText("Changed since you closed it")).not.toBeInTheDocument();
  });
  it("does not say that nothing changed when Actual could not be read", async () => {
    closed(); reads.readChanges.mockRejectedValue(new Error("Server is away")); show(); expect(await screen.findByText("Couldn't compare")).toBeInTheDocument(); expect(screen.getByText("Server is away")).toBeInTheDocument(); expect(screen.queryByText("Nothing changed")).not.toBeInTheDocument();
  });
  it("lists every change on request, and blames no older entry where only balances are compared", async () => {
    closed(); const gone = Array.from({ length: 101 }, (_, i) => ({ id: `g${i}`, kind: "removed", was: [`g${i}`, "2026-01-05", -100, "a", "food"], now: null })); reads.readChanges.mockResolvedValue({ ...changes, changes: gone, older: [{ account: "a", minor: -300 }] });
    show(); const part = within(await screen.findByRole("region", { name: "Changed since you closed" })); expect(part.getAllByRole("row")).toHaveLength(101); expect(part.getByText("In Everyday, the entries from before January 2026 come to 3.00 less than when you closed it.")).toBeInTheDocument();
    state = { ...state, close: { ...state.close!, accepts: [{ at: "2026-02-03T00:00:00Z", added: 0, removed: 0, changed: 0, netMinor: 0 }] } }; await act(async () => { await client.refetchQueries({ queryKey: ["periodClose"] }); }); expect(await screen.findByText(/come to 3.00 less than when you last accepted changes/)).toBeInTheDocument();
    await userEvent.click(part.getByRole("button", { name: "Show more" })); expect(part.getAllByRole("row")).toHaveLength(102); expect(part.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
    reads.readChanges.mockResolvedValue({ ...changes, changes: [], older: [{ account: "a", minor: -300 }], byEntry: false }); await act(async () => { await client.refetchQueries({ queryKey: ["periodClose", "changes"] }); });
    expect(await screen.findByText(/^The closing balance of Everyday changed by -3.00/)).toBeInTheDocument();
  });
  it("reopens without a reason", async () => {
    closed(); show(); await userEvent.click(await screen.findByRole("button", { name: "Reopen month" })); await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Reopen month" })); expect(sent).toEqual([{ action: "reopen", month: "2026-01", id: "c", reason: "" }]);
  });
});
it("compares the month with the one before it, and keeps that and its entries with the close", async () => {
  reads.readFigures.mockImplementation(async (_c: unknown, span: { month: string }) => (span.month === "2026-01" ? { receivedMinor: 900, spentMinor: 400, netMinor: 500, netNote: null } : { receivedMinor: 800, spentMinor: 700, netMinor: 100, netNote: null }));
  show(); const part = within(await screen.findByRole("region", { name: "Compared with December 2025" })); expect(part.getByRole("row", { name: "Spending 7.00 4.00 -3.00" })).toBeInTheDocument();
  // The month before was corrected meanwhile, so the close reads it again.
  reads.readFigures.mockImplementation(async (_c: unknown, span: { month: string }) => (span.month === "2026-01" ? { receivedMinor: 900, spentMinor: 400, netMinor: 500, netNote: null } : { receivedMinor: 800, spentMinor: 750, netMinor: 50, netNote: null }));
  await closeNow(); await screen.findByText(/as recorded at close/); const { snapshot } = sent.at(-1) as Extract<CloseCommand, { action: "close" }>;
  expect(snapshotSchema.safeParse(snapshot).error).toBeUndefined(); expect(snapshot).toMatchObject({ entries: [["e1", "2026-01-05", -400, "a", "food"]], summary: { before: { month: "2025-12", spentMinor: 750 } } });
  expect(screen.getByRole("region", { name: "Compared with December 2025" })).toBeInTheDocument();
});
it("closes also when its entries could not be kept", async () => {
  reads.readKeptEntries.mockRejectedValue(new Error("Server is away")); show(); await closeNow(); await screen.findByText(/as recorded at close/); expect((sent.at(-1) as Extract<CloseCommand, { action: "close" }>).snapshot.entries).toBeUndefined();
});
it("does not close by itself when a backup is wanted and no rule can make it", async () => {
  center.mockResolvedValue({ policies: [], sources: [] }); withBackup(); show(); const dialog = within(await openDialog()); expect(await dialog.findByText(/No backup rule covers this budget/)).toBeInTheDocument(); await waitFor(() => expect(dialog.getByRole("button", { name: "Confirm close" })).toBeEnabled()); expect(sent).toEqual([]);
});
it("does not tell the home page that a month without entries can be closed", async () => {
  jest.useFakeTimers({ doNotFake: ["setTimeout", "setInterval", "queueMicrotask", "setImmediate", "nextTick"], now: new Date("2026-02-10T12:00:00") });
  try {
    localStorage.clear(); const { unmount } = render(<QueryClientProvider client={new QueryClient()}><PeriodCloseView /></QueryClientProvider>); await waitFor(() => expect(lastLook("b1", "2026-01")).toMatchObject({ left: 0 })); unmount();
    reads.readAccountBalances.mockResolvedValue({ accounts: [], balances: new Map(), cleared: new Map(), active: new Set(), statements: new Map() }); show(); await waitFor(() => expect(lastLook("b1", "2026-01")).toBeNull());
  } finally { jest.useRealTimers(); }
});
it("reads everything once more when an entry changed while the month is closed", async () => {
  const at = (amount: number) => [["e1", "2026-01-05", amount, "a", "food"]];
  reads.readKeptEntries.mockResolvedValueOnce(at(-400)).mockResolvedValue(at(-500)); show(); await closeNow(); await screen.findByText(/as recorded at close/); expect(sent.at(-1)).toMatchObject({ snapshot: { entries: at(-500) } }); expect(reads.readKeptEntries).toHaveBeenCalledTimes(4);
});
it("closes without the entries when they do not stay the same", async () => {
  let amount = 0; reads.readKeptEntries.mockImplementation(async () => [["e1", "2026-01-05", (amount -= 1), "a", "food"]]); show(); await closeNow(); await screen.findByText(/as recorded at close/); expect((sent.at(-1) as { snapshot: { entries: unknown } }).snapshot.entries ?? null).toBeNull();
});
