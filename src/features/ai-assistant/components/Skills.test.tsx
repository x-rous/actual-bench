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
  render(<Conversation session={{ chat: {}, ask, wasStopped: () => false, isRunning: () => false } as unknown as AssistantSession} blocked={null} ideas={[]} skills={all} />);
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
  render(<Conversation onPage session={{ chat: {}, ask, wasStopped: () => false, isRunning: () => false } as unknown as AssistantSession} blocked={null} ideas={[]} skills={all} />);
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(1)); expect(useAssistantStore.getState().toRun).toBe("");
});
