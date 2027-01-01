import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DEFAULT_SETTINGS, newTask, taskSchema, type CloseCommand, type PeriodCloseState } from "@/lib/period-close/model";
import { useConnectionStore } from "@/store/connection";
import { useTransactionsLink } from "@/lib/transactions/link";
import { RunReadError } from "@/features/automations/lib/runPolling";
import { readBalance } from "./AccountBalances";
import { PeriodCloseView } from "./PeriodCloseView";

const userEvent = { click: (on: HTMLElement) => act(async () => { fireEvent.click(on); }), type: (on: HTMLElement, value: string) => act(async () => { fireEvent.change(on, { target: { value } }); }) };
const push = jest.fn(), reads = { readAccountBalances: jest.fn(), readUnreconciled: jest.fn(), readQuality: jest.fn(), readSchedules: jest.fn(), readBudget: jest.fn(), readCreditCards: jest.fn(), readLoans: jest.fn(), readFigures: jest.fn(), readTaskEntries: jest.fn(), readTagged: jest.fn() };
jest.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: jest.fn() }), useSearchParams: () => new URLSearchParams("month=2026-01") }));
jest.mock("../lib/reads", () => ({ ...jest.requireActual("../lib/reads"), ...Object.fromEntries(["readAccountBalances", "readUnreconciled", "readQuality", "readSchedules", "readBudget", "readCreditCards", "readLoans", "readFigures", "readTaskEntries", "readTagged"].map((name) => [name, (...args: unknown[]) => reads[name as keyof typeof reads](...args)])) }));
jest.mock("@/features/transactions/hooks/useLedger", () => ({ useSettled: <T,>(value: T) => value, checkedEntriesQuery: jest.fn(), CHECKED_MOST: 1 }));
const runPolicyNow = jest.fn(), rule = { id: "p", name: "Nightly", enabled: true, contents: "budget", scheduleKind: "cron", destinationIds: ["d"], sourceRef: { data: { connectionFingerprint: "x" } } };
jest.mock("@/features/backups/lib/runPolicy", () => ({ runPolicyNow: (...args: unknown[]) => runPolicyNow(...args) }));
const center = jest.fn();
jest.mock("@/features/backups/lib/backupsApi", () => ({ ...jest.requireActual("@/features/backups/lib/backupsApi"), fetchRecoveryCenter: () => center() }));

let state: PeriodCloseState, sent: CloseCommand[];
beforeEach(() => {
  jest.clearAllMocks(); sent = [];
  state = { month: "2026-01", settings: { ...DEFAULT_SETTINGS, tasks: [newTask("t", "Check receipts", null)] }, revision: 1, done: ["t"], proofs: [{ accountId: "a", amountMinor: 5_000, actualMinor: 5_000, checkedAt: "" }], choices: {}, claims: [], close: null, reopened: null, months: {} };
  reads.readAccountBalances.mockResolvedValue({ accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }], balances: new Map([["a", 5_000]]), active: new Set(["a"]), statements: new Map() });
  reads.readUnreconciled.mockResolvedValue(new Map()); reads.readQuality.mockResolvedValue({ uncategorized: 0, duplicates: [], transfers: [], inReview: true }); reads.readSchedules.mockResolvedValue({ schedules: [], linked: [], loose: [], payees: new Map() });
  reads.readBudget.mockResolvedValue({ mode: "envelope", state: { categoriesById: {}, groupsById: {}, groupOrder: [], summary: { month: "2026-01", incomeAvailable: 0, lastMonthOverspent: 0, forNextMonth: 0, totalBudgeted: 0, toBudget: 0, fromLastMonth: 0, totalIncome: 0, totalSpent: 0, totalBalance: 0 } } });
  reads.readCreditCards.mockResolvedValue({ workspace: { cards: [] }, entries: [], unsupported: 0 }); reads.readLoans.mockResolvedValue([]); reads.readFigures.mockResolvedValue({ receivedMinor: 900, spentMinor: 400, netMinor: 500, netNote: null });
  center.mockResolvedValue({ policies: [rule], sources: [{ connectionFingerprint: "x", budgetSyncId: "b1" }] });
  runPolicyNow.mockResolvedValue({ stored: true, verified: true, message: null });
  const instance = { id: "c", mode: "http-api", label: "B", baseUrl: "http://x", apiKey: "k", budgetSyncId: "b1" } as never;
  useConnectionStore.setState({ instances: [instance], activeInstanceId: "c" });
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    const command = init?.body ? (JSON.parse(String(init.body)) as CloseCommand) : null;
    if (command && "action" in command) {
      sent.push(command);
      if (command.action === "close") state = { ...state, months: { "2026-01": "closed" }, close: { id: command.id, month: command.month, closedAt: "2026-02-01T00:00:00Z", snapshot: command.snapshot as never, backup: command.backup && { ...command.backup, state: "wanted", attempt: null, runId: null, startedAt: null, finishedAt: null, message: null } } };
      if (command.action === "settings") state = { ...state, settings: command.settings as never, revision: state.revision + 1 };
      if (command.action === "choice") state = { ...state, choices: command.choice ? { ...state.choices, [command.taskId]: command.choice as never } : {} };
      if (command.action === "backup-start") state = { ...state, close: { ...state.close!, backup: { ...state.close!.backup!, state: "running", attempt: command.attempt, startedAt: new Date().toISOString() } } };
      if (command.action === "backup-run") state = { ...state, close: { ...state.close!, backup: { ...state.close!.backup!, runId: command.runId } } };
      if (command.action === "backup-end") state = { ...state, close: { ...state.close!, backup: { ...state.close!.backup!, state: command.verified ? "verified" : "failed", finishedAt: new Date().toISOString(), message: command.message } } };
    }
    return { ok: true, json: async () => state };
  }) as never;
});
let client: QueryClient;
const show = () => render(<QueryClientProvider client={(client = new QueryClient())}><PeriodCloseView /></QueryClientProvider>);
const openDialog = async () => { const button = await screen.findByRole("button", { name: "Close month" }); await waitFor(() => expect(button).toBeEnabled()); await userEvent.click(button); return screen.findByRole("dialog"); };

it("shows what applies, hides what the budget does not use, and never passes a read that failed", async () => {
  reads.readQuality.mockRejectedValue({ message: "Server is away" });
  show();
  expect(await screen.findByText(/checks passed/)).toHaveTextContent("2 of 3 checks passed"); expect(screen.getByText("1 couldn't be checked")).toBeInTheDocument();
  expect(screen.getByText("Server is away")).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Transaction quality" })).toHaveTextContent("Couldn't check");
  expect(screen.queryByRole("region", { name: "Credit cards" })).not.toBeInTheDocument(); expect(screen.queryByRole("region", { name: "Loans" })).not.toBeInTheDocument();
  reads.readQuality.mockResolvedValue({ uncategorized: 0, duplicates: [], transfers: [], inReview: true });
  await userEvent.click(screen.getByRole("button", { name: "Try again: Transaction quality" }));
  expect(await screen.findByText("Ready to close")).toBeInTheDocument(); expect(reads.readSchedules).toHaveBeenCalledTimes(1);
});

it("closes a clean month without a reason and without a backup unless it is asked for", async () => {
  show();
  const dialog = await openDialog(), confirm = within(dialog).getByRole("button", { name: "Confirm close" });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
  await userEvent.click(confirm);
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
  show();
  const dialog = await openDialog(), box = within(dialog).getByRole("checkbox", { name: /Create a backup/ });
  await waitFor(() => expect(box).toBeEnabled()); expect(box).not.toBeChecked();
  await userEvent.click(box);
  const confirm = within(dialog).getByRole("button", { name: "Confirm close" });
  await waitFor(() => expect(confirm).toBeEnabled());
  await userEvent.click(confirm);
  expect(await screen.findByText(/could not be verified/)).toHaveTextContent("The month stays closed.");
  expect(sent.map((c) => c.action)).toEqual(["close", "backup-start", "backup-end"]); expect(runPolicyNow).toHaveBeenCalledTimes(1);
  runPolicyNow.mockResolvedValue({ stored: true, verified: true, message: null });
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Verified")).toBeInTheDocument();
  expect(sent.filter((c) => c.action === "close")).toHaveLength(1);
});

it("keeps the lines closed until they are opened, and takes the user to what was found with the way back", async () => {
  reads.readQuality.mockResolvedValue({ uncategorized: 0, duplicates: [{ key: "duplicate:x+y", ids: ["x", "y"] }], transfers: [], inReview: true });
  show();
  const line = await screen.findByRole("button", { name: "Transaction quality" });
  expect(line).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(line); expect(line).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(screen.getByRole("button", { name: "Review: Transaction quality" }));
  expect(push).toHaveBeenCalledWith("/transactions?view=review");
  expect(useTransactionsLink.getState().asked).toMatchObject({ budgetSyncId: "b1", review: ["duplicate:x+y"], origin: { back: "/period-close?month=2026-01", to: "January 2026 close" } });
});

const balanceField = async () => { const line = await screen.findByRole("button", { name: "Account balances" }); /* It stays open from one visit to the next. */ if (line.getAttribute("aria-expanded") === "false") await userEvent.click(line); return screen.getByRole("textbox", { name: "Bank closing balance, Everyday" }); };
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
  expect(screen.getByText("Not entered")).toBeInTheDocument();
  answer.mockImplementation(async (url: string, init?: RequestInit) => (init?.body && String(init.body).includes('"proof"') ? { ok: false, json: async () => ({ error: "Disk is full" }) } : before(url, init)));
  await userEvent.type(field, "50.00"); expect(screen.queryByText("Verified")).not.toBeInTheDocument();
  await act(async () => { fireEvent.blur(field); });
  expect(await screen.findByText(/Disk is full/)).toBeInTheDocument(); expect(field).toHaveValue("50.00");
  const dialog = await openDialog();
  expect(await within(dialog).findByText(/balance you typed is not saved/)).toBeInTheDocument(); expect(within(dialog).getByRole("button", { name: "Confirm close" })).toBeDisabled();
});

it("says when a stored backup did not reach every place", async () => {
  runPolicyNow.mockResolvedValue({ stored: true, verified: true, message: "Stored, but 1 destination failed: no answer" });
  show();
  const dialog = await openDialog(), box = within(dialog).getByRole("checkbox", { name: /Create a backup/ }), confirm = within(dialog).getByRole("button", { name: "Confirm close" });
  await waitFor(() => expect(box).toBeEnabled()); await userEvent.click(box); await waitFor(() => expect(confirm).toBeEnabled()); await userEvent.click(confirm);
  expect(await screen.findByText("Verified, incomplete")).toBeInTheDocument(); expect(screen.getByText(/1 destination failed/)).toBeInTheDocument();
});

it("has nothing to close before the first entry", async () => {
  reads.readAccountBalances.mockResolvedValue({ accounts: [], balances: new Map(), active: new Set(), statements: new Map() });
  show();
  expect(await screen.findByText("Nothing to check in January 2026")).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Close month" })).toBeDisabled();
});

it("finds an account in the settings, keeps the two choices apart, and asks before it drops them", async () => {
  reads.readAccountBalances.mockResolvedValue({ accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }, { id: "g", name: "Gold card", closed: false, accountClass: null }, { id: "o", name: "Old savings", closed: true, accountClass: "savings" }], balances: new Map([["a", 5_000]]), active: new Set(["a"]), statements: new Map() });
  show(); await screen.findByText(/checks passed/);
  await userEvent.click(screen.getByRole("button", { name: "Settings" }));
  const sheet = await screen.findByRole("dialog"); await userEvent.click(within(sheet).getByRole("tab", { name: "Accounts" })); const save = within(sheet).getByRole("button", { name: "Save settings" });
  expect(within(sheet).queryByText("Old savings")).not.toBeInTheDocument(); expect(within(sheet).getByText("Unclassified")).toBeInTheDocument(); expect(save).toBeDisabled();
  await userEvent.type(within(sheet).getByRole("textbox", { name: "Search accounts" }), "gold");
  expect(within(sheet).queryByText("Everyday")).not.toBeInTheDocument();
  await userEvent.click(within(sheet).getByRole("checkbox", { name: "Fully reconciled: Gold card" }));
  expect(within(sheet).getByRole("checkbox", { name: "Verify balance: Gold card" })).not.toBeChecked();
  await userEvent.click(within(sheet).getByRole("button", { name: "Cancel" })); expect(within(sheet).getByText(/without saving/)).toBeInTheDocument();
  await userEvent.click(within(sheet).getByRole("button", { name: "Keep editing" })); await userEvent.click(within(sheet).getByRole("button", { name: "Save settings" }));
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
const card = () => within(screen.getByRole("region", { name: "My tasks" }));

it("ticks a task by the entry that is there, and leads to it", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26")));
  show();
  expect(await screen.findByText("Matched")).toBeInTheDocument(); expect(card().getByText("1 of 1 done")).toBeInTheDocument(); expect(card().queryByRole("checkbox")).not.toBeInTheDocument();
  await userEvent.click(card().getByRole("button", { name: "Send money home" }));
  await userEvent.click(card().getByRole("button", { name: /View transaction/ }));
  expect(useTransactionsLink.getState()).toMatchObject({ link: { constraints: { namedIds: ["x"] }, origin: { back: "/period-close?month=2026-01" } } });
});

it("lets the user choose between two entries, take it back, and skip with a reason", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26"), entry("y", "2026-01-28")));
  show();
  expect(await screen.findByText("2 entries could be it")).toBeInTheDocument();
  await userEvent.click(card().getByRole("button", { name: "Send money home" }));
  await userEvent.click(card().getByRole("button", { name: "Choose the entry of 28 Jan 2026" }));
  expect(await card().findByText("Matched")).toBeInTheDocument(); expect(sent.at(-1)).toMatchObject({ action: "choice", choice: { kind: "evidence", id: "y" } });
  await userEvent.click(card().getByRole("button", { name: "Reset decision" })); expect(await card().findByText("Needs review")).toBeInTheDocument();
  await userEvent.click(card().getByRole("button", { name: "Skip this month" }));
  await userEvent.type(card().getByRole("textbox"), "On holiday"); await userEvent.click(card().getByRole("button", { name: "Skip this month" }));
  expect(await card().findByText("Skipped")).toBeInTheDocument(); expect(screen.getByText("Ready to close")).toBeInTheDocument();
});

it("closes with a task that is still open only once it is accepted, and records how it stood", async () => {
  state = { ...state, settings: { ...state.settings, closing: { kind: "day", day: 7 }, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found());
  show(); expect(await screen.findByText(/Target was 07 Feb 2026/)).toBeInTheDocument();
  const dialog = await openDialog(); expect(await within(dialog).findByText("Not found")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("checkbox", { name: "Accept what is still open" })); await userEvent.type(within(dialog).getByRole("textbox"), "Paid late"); await userEvent.click(within(dialog).getByRole("button", { name: "Confirm close" }));
  expect(await screen.findByText("Accepted · Not found")).toBeInTheDocument();
  expect(sent.at(-1)).toMatchObject({ snapshot: { target: "2026-02-07", planning: null, accepted: { tasks: ["m"], checks: [] }, tasks: [{ id: "m", done: false, state: "missing", due: "2026-01-27", evidence: null }] } });
});

it("asks again when the entry of a task is gone at the last look", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26")));
  show(); await screen.findByText("Matched"); reads.readTaskEntries.mockResolvedValue(found());
  const dialog = await openDialog(); expect(await within(dialog).findByText(/results changed since you looked/)).toBeInTheDocument(); expect(within(dialog).getByRole("button", { name: "Confirm close" })).toBeDisabled();
});

it("does not call a task done when its entries could not be read", async () => {
  state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockRejectedValue(new Error("Server is away"));
  show(); await screen.findByText("Server is away"); expect(card().getByText("Couldn't check")).toBeInTheDocument(); expect(card().getByText("0 of 1 done")).toBeInTheDocument();
});

it("adds a task from the page that begins with its month, and refuses a rule that says nothing", async () => {
  show(); await screen.findByText(/checks passed/);
  await userEvent.click(screen.getByRole("button", { name: "Add task" }));
  const sheet = await screen.findByRole("dialog"); await userEvent.type(within(sheet).getByRole("textbox", { name: "Task" }), "Look at investments");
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
  show(); expect(await screen.findByText("1 entry assigned in, 1 assigned out")).toBeInTheDocument();
  const dialog = await openDialog(), confirm = within(dialog).getByRole("button", { name: "Confirm close" }); await waitFor(() => expect(confirm).toBeEnabled()); await userEvent.click(confirm);
  await screen.findByText(/as recorded at close/); expect(sent.at(-1)).toMatchObject({ snapshot: { receivedMinor: 900, planning: { in: 1, out: 1, conflicts: 0, details: [expect.stringContaining("January 2026"), expect.stringContaining("February 2026")] } } });
});
it("still shows a month that was closed before tasks had more than a tick", async () => {
  state = { ...state, months: { "2026-01": "closed-with-exceptions" }, close: { id: "old", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", backup: null, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [], tasks: [{ id: "t", name: "Check receipts", done: true }, { id: "u", name: "Call bank", done: false }], accepted: { reason: "Later", checks: [], tasks: ["u"] } } } };
  show(); expect(await screen.findByText("Accepted · Not done")).toBeInTheDocument(); expect(screen.getByText("Done")).toBeInTheDocument(); expect(screen.getByText(/Closed with 1 exception .*1 of 2 tasks done/)).toBeInTheDocument();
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
  await userEvent.click(card().getByRole("button", { name: "Check receipts" })); await userEvent.click(card().getByRole("button", { name: /^Edit/ }));
  const sheet = await screen.findByRole("dialog"); await userEvent.type(within(sheet).getByRole("textbox", { name: "Note (optional)" }), "Paper ones too");
  state = { ...state, revision: 2, settings: { ...state.settings, tasks: [{ ...state.settings.tasks[0], name: "Check all receipts" }] } };
  await act(async () => { await client.invalidateQueries({ queryKey: ["periodClose", "state"] }); });
  await screen.findByText("Check all receipts");
  await userEvent.click(within(sheet).getByRole("button", { name: "Save task" }));
  expect(await within(sheet).findByText(/changed in another tab/)).toBeInTheDocument(); expect(sent).toEqual([]);
});
it("shows nothing of a test when the rule was changed meanwhile", async () => {
  let answer: (value: unknown) => void = () => {}; state = { ...state, settings: { ...state.settings, tasks: [parents] } }; reads.readTaskEntries.mockResolvedValue(found(entry("x", "2026-01-26")));
  show(); await screen.findByText("Matched");
  await userEvent.click(card().getByRole("button", { name: "Send money home" })); await userEvent.click(card().getByRole("button", { name: /^Edit/ }));
  const sheet = await screen.findByRole("dialog"); reads.readTaskEntries.mockReturnValue(new Promise((r) => { answer = r; }));
  await userEvent.click(within(sheet).getByRole("button", { name: "Test rule" }));
  await userEvent.type(within(sheet).getByRole("textbox", { name: "Note (optional)" }), "Changed");
  await act(async () => { answer(found(entry("x", "2026-01-26"))); });
  await waitFor(() => expect(within(sheet).getByRole("button", { name: "Test rule" })).toBeEnabled()); expect(within(sheet).queryByText("Match found")).not.toBeInTheDocument();
});
it("says when a backup cannot be followed any more, and starts no other one by itself", async () => {
  state = { ...state, months: { "2026-01": "closed" }, close: { id: "old", month: "2026-01", closedAt: "2026-02-01T00:00:00Z", backup: { policyId: "p", policyName: "Nightly", holdsBench: false, state: "running", attempt: "elsewhere", runId: "r", startedAt: "2026-02-01T00:00:00Z", finishedAt: null, message: null }, snapshot: { version: 1, month: "2026-01", periodEnd: "2026-01-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 1, spentMinor: 1, netMinor: 0, netNote: null, plannedMinor: null, checks: [], tasks: [], accepted: null } } };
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
  show();
  const dialog = await openDialog(), box = within(dialog).getByRole("checkbox", { name: /Create a backup/ }), confirm = within(dialog).getByRole("button", { name: "Confirm close" });
  await waitFor(() => expect(box).toBeEnabled()); await userEvent.click(box); await waitFor(() => expect(confirm).toBeEnabled()); await userEvent.click(confirm);
  expect(await screen.findByText("Verified")).toBeInTheDocument(); expect(sent.filter((c) => c.action === "backup-end")).toMatchObject([{ verified: true }]); expect(runPolicyNow).toHaveBeenCalledTimes(1);
});
it("asks again when another tab left an account out, although all checks still pass", async () => {
  const two = { accounts: [{ id: "a", name: "Everyday", closed: false, accountClass: "bank" }, { id: "b", name: "Spare", closed: false, accountClass: "bank" }], balances: new Map([["a", 5_000], ["b", 5_000]]), active: new Set(["a", "b"]), statements: new Map() };
  reads.readAccountBalances.mockResolvedValue(two); state = { ...state, proofs: ["a", "b"].map((accountId) => ({ accountId, amountMinor: 5_000, actualMinor: 5_000, checkedAt: "" })) };
  show(); await screen.findByText("2 of 2 accounts verified");
  state = { ...state, settings: { ...state.settings, exclude: ["b"] } };
  expect(await within(await openDialog()).findByText(/results changed since you looked/)).toBeInTheDocument();
});
