import { chooseSelectOption } from "@/components/ui/select.testing";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BUILT_IN_SKILLS } from "@/lib/ai/skills/builtIn";
import type { Skill } from "@/lib/ai/skills/skill";
import type { ConnectionInstance } from "@/store/connection";
import type { AssistantSession } from "../lib/session";
import { useAssistantStore } from "../store";
import { Conversation } from "./Conversation";
import { Skills } from "./Skills";

const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
window.matchMedia ??= (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never;
jest.mock("ai", () => ({}));
jest.mock("@ai-sdk/react", () => ({ useChat: () => ({ messages: [], status: "ready", error: undefined }), Chat: class {} }));

const all: Skill[] = [{ name: "groceries", title: "Check my groceries", description: "By shop", text: "Look.", changes: false, auto: true, builtIn: false, on: true }, ...BUILT_IN_SKILLS.map((s) => ({ ...s, builtIn: true, on: true }))];
beforeEach(() => { useAssistantStore.setState({ draft: "", file: null }); push.mockClear(); });

function box() {
  const ask = jest.fn();
  render(<Conversation session={{ chat: {}, ask, wasStopped: () => false, isRunning: () => false } as unknown as AssistantSession} blocked={null} starts={[]} skills={all} />);
  const field = screen.getByLabelText("Your question"), type = (value: string) => fireEvent.change(field, { target: { value } }), key = (name: string) => fireEvent.keyDown(field, { key: name });
  return { ask, field, type, key };
}

it("runs a skill from the question box with the keyboard, and waits for what it needs", () => {
  const { ask, field, type, key } = box();
  type("/gro"); expect(screen.getAllByRole("option")).toHaveLength(1);
  key("Enter"); expect(ask).toHaveBeenCalledWith("Check my groceries", null, expect.objectContaining({ name: "groceries", changes: false })); expect(field).toHaveValue("");
  ask.mockClear();
  type("/can"); key("Enter"); expect(field).toHaveValue("/can-i-afford "); expect(screen.queryByRole("listbox")).toBeNull();
  // Nothing was named yet, so there is nothing to ask.
  key("Enter"); expect(ask).not.toHaveBeenCalled(); expect(field).toHaveValue("/can-i-afford ");
  type("/can-i-afford a laptop"); key("Enter");
  expect(ask).toHaveBeenCalledWith("Can I afford it? a laptop", null, expect.objectContaining({ request: expect.stringContaining("about this: a laptop.") }));
});

it("moves through the list, puts it away with Escape and leaves other questions alone", () => {
  const { ask, field, type, key } = box();
  type("/"); const options = screen.getAllByRole("option"); expect(options).toHaveLength(all.length);
  key("ArrowUp"); expect(field).toHaveAttribute("aria-activedescendant", options.at(-1)!.id); key("ArrowDown"); key("ArrowDown"); expect(field).toHaveAttribute("aria-activedescendant", options[1].id);
  key("Escape"); expect(screen.queryByRole("listbox")).toBeNull();
  type("/usr/local is what?"); key("Enter"); expect(ask).toHaveBeenCalledWith("/usr/local is what?", null, undefined);
});

it("shows a skill, runs it with what was added, and copies one of Bench's to edit it", async () => {
  const sent: unknown[] = [];
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => { if (init?.method === "PATCH") sent.push(JSON.parse(init.body as string)); return { ok: true, json: async () => ({ skills: all }) } as Response; }) as typeof fetch;
  render(<QueryClientProvider client={new QueryClient()}><Skills connection={{ budgetSyncId: "b1" } as ConnectionInstance} /></QueryClientProvider>);
  // The user's own is first, and open.
  expect(await screen.findByRole("article", { name: "Check my groceries" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  fireEvent.click(screen.getByText("Can I afford it?"));
  const open = within(screen.getByRole("article", { name: "Can I afford it?" }));
  expect(open.queryByRole("button", { name: "Delete" })).toBeNull(); expect(open.getAllByText("Cash buffer").length).toBeGreaterThan(1); expect(open.queryByText("get_cash_buffer")).toBeNull();
  expect(open.getByRole("button", { name: "Run" })).toBeDisabled();
  fireEvent.change(open.getByLabelText(/What it is and what it costs/), { target: { value: "a laptop" } }); fireEvent.click(open.getByRole("button", { name: "Run" }));
  expect(useAssistantStore.getState().toRun).toBe("/can-i-afford a laptop"); expect(push).toHaveBeenCalledWith("/assistant");
  fireEvent.click(open.getByRole("button", { name: "Copy and edit" }));
  expect(await screen.findByLabelText("Command")).toHaveValue("my-can-i-afford");
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Only my cash." } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent).toEqual([{ do: "save", skill: expect.objectContaining({ name: "my-can-i-afford", text: "Only my cash." }) }]));
});

it("keeps a switch as it was saved when an older read ends later, and holds the editor still while it saves", async () => {
  const held: ((skills: Skill[]) => void)[] = [], reads: ((skills: Skill[]) => void)[] = [], answer = (skills: Skill[]) => ({ ok: true, json: async () => ({ skills }) }) as Response;
  global.fetch = jest.fn((_url: string, init?: RequestInit) => new Promise<Response>((done) => { (init?.method === "PATCH" ? held : reads).push((skills) => done(answer(skills))); })) as unknown as typeof fetch;
  const client = new QueryClient(); client.setQueryData(["aiSkills", "b1"], { skills: all }, { updatedAt: 1 });
  render(<QueryClientProvider client={client}><Skills connection={{ budgetSyncId: "b1" } as ConnectionInstance} /></QueryClientProvider>);
  await waitFor(() => expect(reads).toHaveLength(1));
  const own = all.find((s) => !s.builtIn)!, name = `Use ${own.title}`;
  fireEvent.click(screen.getByRole("switch", { name })); await waitFor(() => expect(held).toHaveLength(1));
  await act(async () => { held[0](all.map((s) => (s === own ? { ...s, on: false } : s))); });
  await waitFor(() => expect(screen.getByRole("switch", { name })).not.toBeChecked());
  // Long enough for the older answer to be read and shown, if it were kept.
  await act(async () => { reads[0](all); await new Promise((done) => setTimeout(done, 50)); });
  expect(screen.getByRole("switch", { name })).not.toBeChecked();

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(await screen.findByLabelText("Instructions"), { target: { value: "New" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(held).toHaveLength(2));
  expect(screen.getByLabelText("Instructions").closest("form")).toHaveAttribute("inert"); expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await act(async () => { held[1](all); });
  await waitFor(() => expect(screen.queryByLabelText("Instructions")).toBeNull());
});

it("does not save over a skill that another tab changed, and keeps what was written", async () => {
  const own = all.find((s) => !s.builtIn)!, newer = all.map((s) => (s === own ? { ...s, text: "From the other tab" } : s)), sent: unknown[] = [];
  let now = all;
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return { ok: true, json: async () => ({ skills: now }) } as Response;
    sent.push(JSON.parse(init.body as string)); now = newer;
    return { ok: false, status: 409, json: async () => ({ error: "This skill was changed meanwhile" }) } as Response;
  }) as typeof fetch;
  render(<QueryClientProvider client={new QueryClient()}><Skills connection={{ budgetSyncId: "b1" } as ConnectionInstance} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(await screen.findByLabelText("Instructions"), { target: { value: "Mine" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("changed meanwhile");
  expect(sent).toEqual([{ do: "save", skill: expect.objectContaining({ text: "Mine" }), was: own.name, expected: expect.objectContaining({ text: own.text }) }]);
  expect(screen.getByLabelText("Instructions")).toHaveValue("Mine"); expect(await screen.findByText("From the other tab")).toBeInTheDocument();
});

it("keeps what was written when neither the save nor the refresh after it works", async () => {
  let works = true;
  global.fetch = jest.fn(async () => (works ? { ok: true, json: async () => ({ skills: all }) } : { ok: false, status: 500, json: async () => ({ error: "Bench could not be reached" }) }) as Response) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Skills connection={{ budgetSyncId: "b1" } as ConnectionInstance} /></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.change(await screen.findByLabelText("Instructions"), { target: { value: "Mine" } });
  works = false; fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/could not be read again/)).toBeInTheDocument(); expect(screen.getByLabelText("Instructions")).toHaveValue("Mine");
  works = true; await act(async () => { await client.refetchQueries(); });
  await waitFor(() => expect(screen.queryByText(/could not be read again/)).toBeNull()); expect(screen.getByLabelText("Instructions")).toHaveValue("Mine");
});

it("runs what was chosen on the page of skills once, in a new conversation", async () => {
  useAssistantStore.setState({ toRun: "/groceries " });
  const ask = jest.fn();
  render(<Conversation onPage session={{ chat: {}, ask, wasStopped: () => false, isRunning: () => false } as unknown as AssistantSession} blocked={null} starts={[]} skills={all} />);
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1)); expect(useAssistantStore.getState().toRun).toBe("");
});

/** The page over a server that keeps what is sent to it in `sent`. */
async function page(skills: Skill[]) {
  const sent: { do: string; skill?: Skill; skills?: { skill: Skill; was?: string }[] }[] = [];
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => { if (init?.method === "PATCH") sent.push(JSON.parse(init.body as string)); return { ok: true, json: async () => ({ skills }) } as Response; }) as typeof fetch;
  render(<QueryClientProvider client={new QueryClient()}><Skills connection={{ budgetSyncId: "b1" } as ConnectionInstance} /></QueryClientProvider>);
  await screen.findAllByRole("article");
  return sent;
}

it("lists skills under their group, the user's own groups first and beside Bench's where the name is the same", async () => {
  const mine = all[0];
  await page([mine, { ...mine, name: "b", title: "In a new one", group: "Every week" }, { ...mine, name: "c", title: "With Bench's", group: "look back" }, { ...mine, name: "d", title: "Typed by hand", group: "your own" }, ...all.slice(1)]);
  const groups = screen.getAllByRole("region").map((g) => g.getAttribute("aria-label")).filter((l) => l && !/told/.test(l));
  expect(groups).toEqual(["Your own", "Every week", "Look back", "Decide and plan", "Keep it in order", "Create"]);
  expect(within(screen.getByRole("region", { name: "Look back" })).getByRole("button", { name: /With Bench's/ })).toHaveTextContent("Yours");
  expect(screen.getByText("None. The assistant chooses.")).toBeInTheDocument();
});

it("puts the name of a lookup where the cursor was, and offers changes only to a skill that may prepare them", async () => {
  const sent = await page(all);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const field = await screen.findByLabelText<HTMLTextAreaElement>("Instructions");
  fireEvent.change(field, { target: { value: "First then answer." } }); field.setSelectionRange(5, 5); fireEvent.blur(field);
  fireEvent.click(screen.getByRole("button", { name: "Add a lookup" })); expect(screen.queryByText("Changes it can prepare")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Add Check payments" }));
  expect(field).toHaveValue("First `check_payments` then answer."); expect(field.selectionStart).toBe("First `check_payments`".length);
  fireEvent.change(screen.getByLabelText("Group"), { target: { value: "Every week" } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent[0]?.skill).toMatchObject({ text: "First `check_payments` then answer.", group: "Every week" }));
});

it("shows several files before anything is saved, and saves those that were chosen", async () => {
  const sent = await page(all), given = (name: string, content: string) => ({ name, size: content.length, text: async () => content }) as unknown as File;
  const text = (name: string, says: string) => `---\nname: ${name}\ndescription: About ${name}\n---\n${says}`;
  fireEvent.change(screen.getByLabelText("Skill files"), { target: { files: [given("a.md", text("groceries", "Look newer.")), given("b.md", text("rent", "Look at rent.")), given("c.md", "Only words")] } });
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("/groceries-2")).toBeInTheDocument(); expect(dialog.getByText("Look newer.")).toBeInTheDocument(); expect(dialog.getByText("Cannot be added")).toBeInTheDocument(); expect(sent).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Rent" })); expect(dialog.getByText("Look at rent.")).toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Save 2 skills" }));
  await waitFor(() => expect(sent).toEqual([{ do: "import", skills: [{ skill: expect.objectContaining({ name: "groceries-2" }) }, { skill: expect.objectContaining({ name: "rent" }) }] }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("lists the helpers a skill names as code, but not the same words in a sentence", async () => {
  await page([{ ...all[0], text: "Use `calculate` and `read_guide`. Then find what changed." }, ...all.slice(1)]);
  const facts = within(screen.getByText("Lookups it names").parentElement!);
  expect(facts.getAllByRole("listitem").map((l) => l.textContent)).toEqual(["Calculate", "Read the guide"]);
});

it("can replace a skill when there is no room for another, and is refused again when it changed meanwhile", async () => {
  const mine = Array.from({ length: 50 }, (_, i): Skill => ({ ...all[0], name: `s${i}`, title: `Skill ${i}` })), sent: { skills: { was?: string; expected?: Skill }[] }[] = [];
  let now = mine;
  global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") return { ok: true, json: async () => ({ skills: now }) } as Response;
    sent.push(JSON.parse(init.body as string)); now = mine.map((s) => (s.name === "s1" ? { ...s, text: "From the other tab" } : s));
    return { ok: false, status: 409, json: async () => ({ error: "This skill was changed meanwhile" }) } as Response;
  }) as typeof fetch;
  render(<QueryClientProvider client={new QueryClient()}><Skills connection={{ budgetSyncId: "b1" } as ConnectionInstance} /></QueryClientProvider>);
  await screen.findAllByRole("article"); expect(screen.getByRole("button", { name: "New skill" })).toBeDisabled(); expect(screen.getByRole("button", { name: "Import" })).toBeEnabled();
  const content = "---\nname: s1\ndescription: Newer\n---\nFrom the file";
  fireEvent.change(screen.getByLabelText("Skill files"), { target: { files: [{ name: "s1.md", size: content.length, text: async () => content }] } });
  const dialog = within(await screen.findByRole("dialog")); expect(dialog.getByRole("alert")).toHaveTextContent("room for 0 more");
  await chooseSelectOption(dialog.getByRole("combobox"), "Replace yours");
  for (const n of [1, 2]) { fireEvent.click(dialog.getByRole("button", { name: "Save 1 skill" })); await waitFor(() => expect(sent).toHaveLength(n)); expect(await dialog.findByText("This skill was changed meanwhile")).toBeInTheDocument(); await waitFor(() => expect(dialog.getByRole("button", { name: "Save 1 skill" })).toBeEnabled()); }
  // The second time too it is compared with what was there when the list opened.
  expect(sent.map((s) => [s.skills[0].was, s.skills[0].expected?.text])).toEqual([["s1", "Look."], ["s1", "Look."]]);
});
