import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAiProviderKey } from "@/lib/credentials/aiProviderSecrets";
import { conversationOfChange, deleteAiConversation, deleteAllAiConversations, getAiConversation, listAiConversations, saveAiConversation, searchAiConversations, updateAiConversation } from "./aiConversationRepository";
import { claimAiChange, clearAiChanges, countPendingChanges, countWaitingChanges, endAiChange, finishAiChange as finishRun, getAiChange, getAppChange, isAiChangeRunning, listAiChanges, reportAiChange, saveAiChange } from "./aiChangeRepository";
import { changeAiSkills, listAiSkills } from "./aiSkillRepository";
import { createAiProvider, deleteAiProvider, listAiProviders, updateAiProvider } from "./aiProviderRepository";
import { getAppDb, resetAppDbForTests } from "./connection";
import type { SqliteDatabase } from "./types";

const saved = process.env.ACTUAL_BENCH_VAULT_KEY;
let db: SqliteDatabase;
beforeEach(() => {
  process.env.ACTUAL_BENCH_VAULT_KEY = "test-operator-key";
  db = getAppDb(join(mkdtempSync(join(tmpdir(), "actual-bench-ai-db-")), "metadata.sqlite"));
});
afterEach(() => {
  resetAppDbForTests();
  if (saved === undefined) delete process.env.ACTUAL_BENCH_VAULT_KEY; else process.env.ACTUAL_BENCH_VAULT_KEY = saved;
});

describe("skills", () => {
  const skill = { name: "groceries", title: "Check my groceries", description: "By shop", text: "Look at groceries.", input: { label: "Which month", needed: false }, changes: false, auto: true };
  const own = (budget = "b1") => listAiSkills(db, budget).filter((s) => !s.builtIn).map((s) => { const kept = { ...s }; delete kept.updatedAt; return kept; });

  it("keeps the user's own for one budget, and a renamed one stays switched off", () => {
    changeAiSkills(db, "b1", { do: "save", skill });
    expect(own()).toEqual([{ ...skill, builtIn: false, on: true }]); expect(own("b2")).toEqual([]);
    changeAiSkills(db, "b1", { do: "switch", name: "groceries", on: false });
    changeAiSkills(db, "b1", { do: "save", skill: { ...skill, name: "food", input: undefined }, was: "groceries" });
    expect(own()).toEqual([{ name: "food", title: skill.title, description: skill.description, text: skill.text, changes: false, auto: true, builtIn: false, on: false }]);
    // Deleted and written again, it is on.
    changeAiSkills(db, "b1", { do: "remove", name: "food" }); expect(own()).toEqual([]);
    changeAiSkills(db, "b1", { do: "save", skill: { ...skill, name: "food" } }); expect(own()[0].on).toBe(true);
  });

  it("leaves a skill that was changed after a prepared change was checked", () => {
    changeAiSkills(db, "b1", { do: "save", skill }); changeAiSkills(db, "b1", { do: "save", skill: { ...skill, text: "By hand" }, was: "groceries" });
    const next = { ...skill, text: "Prepared" };
    expect(() => changeAiSkills(db, "b1", { do: "save", skill: next, was: "groceries", expected: skill })).toThrow("changed meanwhile");
    expect(() => changeAiSkills(db, "b1", { do: "remove", name: "groceries", expected: skill })).toThrow("changed meanwhile");
    expect(own()).toMatchObject([{ text: "By hand" }]);
    changeAiSkills(db, "b1", { do: "save", skill: next, was: "groceries", expected: { ...skill, text: "By hand" } }); expect(own()).toMatchObject([{ text: "Prepared" }]);
    changeAiSkills(db, "b1", { do: "remove", name: "groceries", expected: next }); expect(own()).toEqual([]);
  });

  it("keeps the group of a skill, and takes in several at once or none", () => {
    changeAiSkills(db, "b1", { do: "save", skill: { ...skill, group: "  Every   week " } }); expect(own()).toMatchObject([{ group: "Every week" }]);
    const before = { ...skill, group: "Every week" }, two = { ...skill, name: "two" }, three = { ...skill, name: "three", group: "Look back" };
    // The second cannot be saved, so the first is not either.
    expect(() => changeAiSkills(db, "b1", { do: "import", skills: [{ skill: two }, { skill }] })).toThrow("/groceries already"); expect(own()).toHaveLength(1);
    expect(() => changeAiSkills(db, "b1", { do: "import", skills: [{ skill: two }, { skill, was: "groceries", expected: skill }] })).toThrow("changed meanwhile"); expect(own()).toHaveLength(1);
    changeAiSkills(db, "b1", { do: "import", skills: [{ skill: two }, { skill: three }, { skill: { ...skill, text: "New" }, was: "groceries", expected: before }] });
    expect(own().map((s) => [s.name, s.text, s.group]).sort()).toEqual([["groceries", "New", undefined], ["three", skill.text, "Look back"], ["two", skill.text, undefined]]);
  });

  it("never writes one skill over another, and cannot delete one of Bench's", () => {
    changeAiSkills(db, "b1", { do: "save", skill }); changeAiSkills(db, "b1", { do: "save", skill: { ...skill, name: "other" } });
    expect(() => changeAiSkills(db, "b1", { do: "save", skill })).toThrow("/groceries already");
    expect(() => changeAiSkills(db, "b1", { do: "save", skill, was: "other" })).toThrow("/groceries already");
    expect(() => changeAiSkills(db, "b1", { do: "save", skill: { ...skill, name: "debt-check" } })).toThrow("/debt-check already");
    expect(() => changeAiSkills(db, "b1", { do: "save", skill, was: "gone" })).toThrow("deleted in another tab");
    expect(() => changeAiSkills(db, "b1", { do: "save", skill: { ...skill, name: "Not This" } })).toThrow("Command");
    const all = listAiSkills(db, "b1").length;
    expect(changeAiSkills(db, "b1", { do: "remove", name: "debt-check" })).toHaveLength(all);
    expect(changeAiSkills(db, "b1", { do: "switch", name: "debt-check", on: false }).find((s) => s.name === "debt-check")).toMatchObject({ builtIn: true, on: false });
  });
});

describe("AI providers", () => {
  it("seals the key and never returns it", () => {
    const provider = createAiProvider(db, { kind: "openrouter", label: "OpenRouter", apiKey: "sk-secret-1", baseUrl: "https://elsewhere.example/v1" });
    expect(provider).toMatchObject({ hasKey: true, isDefault: true, baseUrl: "https://openrouter.ai/api/v1", privacy: "no-collection" });
    expect(JSON.stringify(listAiProviders(db))).not.toContain("sk-secret-1");
    expect(JSON.stringify(db.prepare("SELECT * FROM ai_providers").all())).not.toContain("sk-secret-1");
    expect(getAiProviderKey(db, provider.id)).toBe("sk-secret-1");
  });

  it("drops the key when the address changes, so it cannot be sent to another server", () => {
    const { id } = createAiProvider(db, { kind: "custom", label: "Mine", baseUrl: "http://one.lan/v1/", apiKey: "k1" });
    expect(updateAiProvider(db, id, { label: "Renamed" })).toMatchObject({ hasKey: true, baseUrl: "http://one.lan/v1" });
    expect(updateAiProvider(db, id, { baseUrl: "http://two.lan/v1" })).toMatchObject({ hasKey: false });
    expect(updateAiProvider(db, id, { baseUrl: "http://three.lan/v1", apiKey: "k2" })).toMatchObject({ hasKey: true });
  });

  it("takes a key over plain HTTP only for a server at home", () => {
    expect(() => createAiProvider(db, { kind: "custom", label: "A", baseUrl: "http://models.example/v1", apiKey: "k" })).toThrow("https://");
    const { id } = createAiProvider(db, { kind: "custom", label: "A", baseUrl: "http://models.example/v1" });
    expect(() => updateAiProvider(db, id, { apiKey: "k" })).toThrow("https://");
    expect(updateAiProvider(db, id, { baseUrl: "http://192.168.1.5:8000/v1", apiKey: "k" })).toMatchObject({ hasKey: true });
  });

  it("removes the key with the provider and always leaves one default", () => {
    const first = createAiProvider(db, { kind: "anthropic", label: "A", apiKey: "k" });
    const second = createAiProvider(db, { kind: "ollama", label: "B" });
    expect(second.isDefault).toBe(false);
    deleteAiProvider(db, first.id);
    expect(getAiProviderKey(db, first.id)).toBeNull();
    expect(listAiProviders(db)).toMatchObject([{ id: second.id, isDefault: true }]);
  });

  it("switches a provider off without losing its key, default place or favourites", () => {
    const { id } = createAiProvider(db, { kind: "openrouter", label: "A", apiKey: "k" });
    updateAiProvider(db, id, { favourites: ["m1", "m2", "m1"] });
    expect(updateAiProvider(db, id, { enabled: false })).toMatchObject({ enabled: false, hasKey: true, isDefault: true, favourites: ["m1", "m2"] });
    expect(updateAiProvider(db, id, { enabled: true })).toMatchObject({ enabled: true, favourites: ["m1", "m2"] });
  });

  it("asks for a key where one is needed, and refuses a password in an address", () => {
    expect(() => createAiProvider(db, { kind: "anthropic", label: "A" })).toThrow("needs an API key");
    expect(() => createAiProvider(db, { kind: "custom", label: "A", baseUrl: "http://user:pass@host/v1" })).toThrow("address");
  });
});

it("does not bring a deleted conversation back", () => {
  const body = (isNew: boolean) => ({ title: "T", providerId: null, model: "m", isNew, messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "Q" }] }] });
  expect(saveAiConversation(db, "b", "c", body(true))).not.toBeNull();
  deleteAiConversation(db, "b", "c");
  expect(saveAiConversation(db, "b", "c", body(false))).toBeNull();
  // The page may still call it new, when it never heard that the first save arrived.
  expect(saveAiConversation(db, "b", "c", body(true))).toBeNull();
  // However long the page was left open, and whatever was deleted since.
  db.prepare("UPDATE ai_conversation_deletions SET deleted_at = '2020-01-01T00:00:00.000Z'").run();
  saveAiConversation(db, "b", "other", body(true)); deleteAiConversation(db, "b", "other");
  expect(saveAiConversation(db, "b", "c", body(true))).toBeNull();
  expect(listAiConversations(db, "b")).toEqual([]);
});

it("keeps each budget's conversations apart", () => {
  const body = (text: string) => ({ title: text, providerId: null, model: "m", isNew: true, messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }] });
  saveAiConversation(db, "budget-1", "c1", body("one"));
  saveAiConversation(db, "budget-2", "c1", body("two"));
  expect(getAiConversation(db, "budget-1", "c1")?.title).toBe("one");
  expect(deleteAllAiConversations(db, "budget-1")).toBe(1);
  expect(listAiConversations(db, "budget-1")).toEqual([]);
  expect(listAiConversations(db, "budget-2")).toHaveLength(1);
});

it("keeps a typed title and a pin when the conversation goes on", () => {
  const body = { title: "First question", providerId: null, model: "m", isNew: true, messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "Q" }] }] };
  saveAiConversation(db, "b", "c1", body);
  updateAiConversation(db, "b", "c1", { title: "Card spending" });
  updateAiConversation(db, "b", "c1", { pinned: true });
  expect(saveAiConversation(db, "b", "c1", body)).toMatchObject({ title: "Card spending", pinned: true });
  for (let i = 0; i < 201; i += 1) saveAiConversation(db, "b", `n${i}`, body);
  const all = listAiConversations(db, "b");
  expect(all).toHaveLength(201);
  expect(all.find((c) => c.id === "c1")).toMatchObject({ title: "Card spending", pinned: true });
  expect(() => updateAiConversation(db, "b", "c1", { title: " " })).toThrow("title");
  expect(updateAiConversation(db, "other", "c1", { pinned: false })).toBeNull();
});

it("does not let one tab write over what another added to the same conversation", () => {
  const body = (text: string, basedOn?: string) => ({ title: "T", providerId: null, model: "m", isNew: true, basedOn, messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }] });
  const first = saveAiConversation(db, "b", "c1", body("asked"))!.updatedAt, second = saveAiConversation(db, "b", "c1", body("answered", first))!.updatedAt;
  expect(second > first).toBe(true);
  expect(() => saveAiConversation(db, "b", "c1", body("from the other tab", first))).toThrow("continued somewhere else");
  expect(JSON.stringify(getAiConversation(db, "b", "c1")!.messages)).toContain("answered");
  // A new title or a pin is no other version.
  updateAiConversation(db, "b", "c1", { title: "Mine", pinned: true });
  expect(saveAiConversation(db, "b", "c1", body("more", second))).toMatchObject({ title: "Mine" });
});

it("finds the conversation a change was prepared in", async () => {
  const body = (change: string) => ({ title: `Made ${change}`, providerId: null, model: "m", isNew: true, messages: [{ id: "1", role: "assistant", parts: [{ type: "tool-change_budget", state: "output-available", output: { title: "T", change } }] }] });
  saveAiConversation(db, "b", "c1", body("x1")); saveAiConversation(db, "b", "c2", body("x2"));
  // A newer one that only has the same words somewhere is not where it was prepared.
  saveAiConversation(db, "b", "c3", { ...body("x3"), messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "x", change: "x1" }] }] });
  expect(await conversationOfChange(db, "b", "x1")).toEqual({ id: "c1", title: "Made x1" });
  expect(await conversationOfChange(db, "b", "x")).toBeNull(); expect(await conversationOfChange(db, "other", "x1")).toBeNull();
});

describe("prepared changes", () => {
  /** For the run that is going on, unless another is named. */
  const finishAiChange = (d: typeof db, budget: string, id: string, outcome: unknown, run = (() => { const now = getAiChange(d, budget, id); return now && ["applying", "undoing"].includes(now.state) ? now.decidedAt! : "none"; })()) => finishRun(d, budget, id, outcome, run);
  const item = (what: string) => ({ what, now: "1", next: "2", steps: [{ do: "budget", month: "2026-01", categoryId: what, before: 1, after: 2 }] });
  const plan = { title: "Two lines", items: [item("a"), item("b")], warnings: [] };
  const ok = { ok: true }, all = { items: [ok, ok], undo: [item("b"), item("a")], wrote: true, notes: [] };
  const longAgo = (id: string) => { const at = "2020-01-01T00:00:00.000Z", kept = JSON.parse(db.prepare("SELECT outcome FROM ai_changes WHERE id = ?").get<{ outcome: string }>(id)!.outcome ?? "null"); if (kept?.running) kept.running.at = at; if (kept?.alive) kept.alive = at; db.prepare("UPDATE ai_changes SET decided_at = ?, outcome = ? WHERE id = ?").run(at, kept && JSON.stringify(kept), id); return at; };
  const no = { ok: false, reason: "It was changed since this was prepared." };

  it("is taken up once only, whoever asks", () => {
    const { id } = saveAiChange(db, "b1", plan, null);
    expect(claimAiChange(db, "b2", id, "apply")).toBeNull();
    expect(claimAiChange(db, "b1", id, "apply")).toMatchObject({ state: "applying" });
    expect(() => claimAiChange(db, "b1", id, "apply")).toThrow("being applied already");
    expect(() => claimAiChange(db, "b1", id, "decline")).toThrow("being applied already");
    expect(finishAiChange(db, "b1", id, { items: [{ ok: true }, { ok: true }], undo: [item("b"), item("a")], wrote: true, notes: [] })).toMatchObject({ state: "applied" });
    expect(() => finishAiChange(db, "b1", id, { items: [], undo: [], wrote: false, notes: [] })).toThrow("not being worked on");
  });

  const entry = (amount: number, categoryId: string | null = null) => ({ what: `${amount}`, now: null, next: "x", steps: [{ do: "addEntry", ref: `new:${amount}`, accountId: "bank", values: { date: "2026-01-05", amount, payeeId: null, categoryId, notes: null, cleared: false } }] });
  const three = { title: "Add 3 transactions", items: [entry(-1), entry(-2), entry(-3)], warnings: [] };

  it("applies only what was chosen, and offers all of it again when nothing was begun", () => {
    const { id } = saveAiChange(db, "b1", three, null);
    expect(() => claimAiChange(db, "b1", id, "apply", undefined, { left: [0, 1, 2] })).toThrow(); expect(getAiChange(db, "b1", id)!.state).toBe("waiting");
    const taken = claimAiChange(db, "b1", id, "apply", undefined, { left: [1], picks: [{ at: 2, categoryId: "food", what: "w", now: null, next: "n" }] })!;
    expect(taken.plan).toMatchObject({ title: "Add 2 transactions", items: [{ what: "-1" }, { what: "w", steps: [{ values: { categoryId: "food" } }] }], left: { items: [{ at: 1 }] } });
    longAgo(id);
    expect(getAiChange(db, "b1", id)!.plan.items.map((i) => i.next)).toHaveLength(3); expect(getAiChange(db, "b1", id)).toMatchObject({ state: "waiting", plan: { title: "Add 3 transactions" } });
  });

  it("lets a later version take the place of the one before, in the same conversation only", () => {
    const first = saveAiChange(db, "b1", three, null).id, app = saveAiChange(db, "b1", three, { id: "app1", label: "Desk app" }).id, two = { ...three, items: three.items.slice(1) };
    saveAiChange(db, "b1", two, null); expect(getAiChange(db, "b1", first)!.state).toBe("waiting");
    const last = saveAiChange(db, "b1", { ...three, items: [entry(-1, "food"), entry(-2, "food"), entry(-3)] }, null, [first, app, "gone"]);
    expect(getAiChange(db, "b1", first)!.state).toBe("replaced"); expect(getAiChange(db, "b1", app)!.state).toBe("waiting"); expect(last.plan.warnings).toEqual([]);
    expect(() => claimAiChange(db, "b1", first, "apply")).toThrow("replaced by a later one");
    // What it shares with one that stays is said.
    expect(saveAiChange(db, "b1", { ...three, items: [entry(-3), entry(-8), entry(-9)] }, null, [last.id]).plan.warnings).toHaveLength(1); expect(getAiChange(db, "b1", last.id)!.state).toBe("waiting");
  });

  it("keeps what could not be undone, to try again", () => {
    const { id } = saveAiChange(db, "b1", plan, null);
    claimAiChange(db, "b1", id, "apply");
    finishAiChange(db, "b1", id, { items: [{ ok: true }, { ok: true }], undo: [item("b"), item("a")], wrote: true, notes: [] });
    claimAiChange(db, "b1", id, "undo");
    expect(finishAiChange(db, "b1", id, { items: [{ ok: true }, no], undo: [], wrote: true, notes: [] })).toMatchObject({ state: "partly", outcome: { undo: [{ what: "a" }] } });
    claimAiChange(db, "b1", id, "undo");
    expect(finishAiChange(db, "b1", id, { items: [{ ok: true }], undo: [], wrote: true, notes: [] })).toMatchObject({ state: "undone" });
  });

  it("shows an app only its own, and limits how many may wait", () => {
    const app = { id: "app1", label: "Desk app" };
    const own = saveAiChange(db, "b1", plan, app), other = saveAiChange(db, "b1", plan, null);
    expect(getAppChange(db, "app1", own.id)).toMatchObject({ app: "Desk app" });
    expect(getAppChange(db, "app1", other.id)).toBeNull();
    for (let i = 1; i < 25; i++) saveAiChange(db, "b1", plan, app);
    expect(countWaitingChanges(db, "b1")).toBe(25); expect(countPendingChanges(db, "b1")).toBe(26);
    expect(() => saveAiChange(db, "b1", plan, app)).toThrow("25 changes");
  });

  it("clears what is over or was lost, never what waits or may still run", () => {
    const [waiting, declined, running, lost, unbegun] = [0, 1, 2, 3, 4].map(() => saveAiChange(db, "b1", plan, null).id);
    claimAiChange(db, "b1", declined, "decline"); claimAiChange(db, "b1", running, "apply"); claimAiChange(db, "b1", unbegun, "apply");
    reportAiChange(db, "b1", lost, claimAiChange(db, "b1", lost, "apply")!.decidedAt!, { items: [ok], undo: [item("a")] });
    longAgo(lost); longAgo(unbegun);
    // Counted as waiting again, without anybody reading it first.
    expect(countPendingChanges(db, "b1")).toBe(2);
    // Nothing is written before the first progress is kept, so one without any can be applied again.
    expect(getAiChange(db, "b1", unbegun)).toMatchObject({ state: "waiting", decidedAt: null });
    expect(clearAiChanges(db, "b1")).toBe(2);
    expect(listAiChanges(db, "b1").map((c) => c.id).sort()).toEqual([waiting, running, unbegun].sort());
  });


  it("keeps what was done when nothing comes after it, and still takes a late report", () => {
    const { id } = saveAiChange(db, "b1", plan, null), run = claimAiChange(db, "b1", id, "apply")!.decidedAt!;
    expect(reportAiChange(db, "b1", id, run, { items: [ok], undo: [item("a")] })).toBe(true);
    reportAiChange(db, "b1", id, run, { items: [], undo: [] });
    expect(getAiChange(db, "b1", id)).toMatchObject({ state: "applying", outcome: null });
    const at = longAgo(id);
    expect(getAiChange(db, "b1", id)).toMatchObject({ state: "partly", outcome: { items: [ok, { ok: false, reason: expect.stringContaining("interrupted") }], undo: [{ what: "a" }] } });
    expect(finishAiChange(db, "b1", id, all, at)).toMatchObject({ state: "applied", outcome: { undo: [{ what: "b" }, { what: "a" }] } });
    // The same report again, because its answer got lost.
    expect(finishAiChange(db, "b1", id, all, at)).toMatchObject({ state: "applied" });

    // An undo that stopped after its first line leaves the rest to undo.
    const undo = claimAiChange(db, "b1", id, "undo")!.decidedAt!;
    reportAiChange(db, "b1", id, undo, { items: [ok], undo: [] });
    expect(endAiChange(db, "b1", id, undo)).toMatchObject({ state: "partly", outcome: { undo: [{ what: "a" }] } });
    expect(() => finishAiChange(db, "b1", id, all, at)).toThrow("not being worked on");
  });

  it("does not call a change undone while a line that cannot be undone is still there", () => {
    const merge = { ...item("m"), steps: [{ do: "merge", into: "p1", ids: ["p2"] }] }, { id } = saveAiChange(db, "b1", { ...plan, items: [item("a"), merge] }, null);
    finishAiChange(db, "b1", id, { items: [ok, ok], undo: [item("a")], wrote: true, notes: [] }, claimAiChange(db, "b1", id, "apply")!.decidedAt!);
    expect(finishAiChange(db, "b1", id, { items: [ok], undo: [], wrote: true, notes: [] }, claimAiChange(db, "b1", id, "undo")!.decidedAt!)).toMatchObject({ state: "partly", outcome: { undo: [], notes: [expect.stringContaining("One line cannot be")] } });
  });

  it("goes back to waiting when its work never began", () => {
    const { id } = saveAiChange(db, "b1", plan, null);
    expect(endAiChange(db, "b1", id, claimAiChange(db, "b1", id, "apply")!.decidedAt!)).toMatchObject({ state: "waiting", decidedAt: null });
    expect(claimAiChange(db, "b1", id, "apply")).toMatchObject({ state: "applying" });
  });

  it("takes a way back that is longer than the change, and never drops one that is running", () => {
    const { id } = saveAiChange(db, "b1", plan, null), undo = Array.from({ length: 201 }, (_, i) => item(String(i)));
    claimAiChange(db, "b1", id, "apply"); finishAiChange(db, "b1", id, { ...all, undo });
    claimAiChange(db, "b1", id, "undo");
    for (let i = 0; i < 501; i++) saveAiChange(db, "b1", plan, null);
    expect(finishAiChange(db, "b1", id, { items: undo.map(() => ok), undo: [], wrote: true, notes: [] })).toMatchObject({ state: "undone" });
    expect(listAiChanges(db, "b1")).toHaveLength(100); expect(listAiChanges(db, "b1", 500)).toHaveLength(500);
  });

  it("does not give up on a change that waits its turn, and stops a run that was given up on", () => {
    const { id } = saveAiChange(db, "b1", plan, null), run = claimAiChange(db, "b1", id, "apply")!.decidedAt!;
    db.prepare("UPDATE ai_changes SET decided_at = ?").run("2020-01-01T00:00:00.000Z");
    const old = "2020-01-01T00:00:00.000Z";
    expect(reportAiChange(db, "b1", id, run)).toBe(false);
    expect(reportAiChange(db, "b1", id, old)).toBe(true);
    expect(getAiChange(db, "b1", id)).toMatchObject({ state: "applying", outcome: null });
    expect(isAiChangeRunning(db, "b1", id, old)).toBe(true);
    // It only waited, so it goes back as it was.
    expect(endAiChange(db, "b1", id, old)).toMatchObject({ state: "waiting", outcome: null, decidedAt: null });
    expect([isAiChangeRunning(db, "b1", id, old), reportAiChange(db, "b1", id, old, { items: [ok], undo: [] })]).toEqual([false, false]);
  });

  it("does not count a line as done that the server had not confirmed", () => {
    const { id } = saveAiChange(db, "b1", plan, null), run = claimAiChange(db, "b1", id, "apply")!.decidedAt!;
    reportAiChange(db, "b1", id, run, { items: [ok, ok], undo: [item("b"), item("a")], unsent: true });
    expect(endAiChange(db, "b1", id, run)).toMatchObject({ state: "partly", outcome: { items: [{ ok: false }, { ok: false, reason: expect.stringContaining("not confirmed") }], undo: [{ what: "b" }, { what: "a" }] } });
  });

  it("keeps a line that was stored between the reading and the writing of a heartbeat", () => {
    const { id } = saveAiChange(db, "b1", plan, null), run = claimAiChange(db, "b1", id, "apply")!.decidedAt!;
    let raced = false;
    const slow = new Proxy(db, { get: (target, key) => key === "prepare" ? (sql: string) => { if (sql.startsWith("UPDATE") && !raced) { raced = true; reportAiChange(db, "b1", id, run, { items: [ok], undo: [item("a")] }); } return target.prepare(sql); } : Reflect.get(target, key).bind?.(target) ?? Reflect.get(target, key) });
    expect(reportAiChange(slow, "b1", id, run)).toBe(true);
    expect(raced).toBe(true);
    expect(endAiChange(db, "b1", id, run)).toMatchObject({ outcome: { undo: [{ what: "a" }] } });
  });

  it("never removes somebody else's way back to make room for an app", () => {
    const mine = saveAiChange(db, "b1", plan, null).id; claimAiChange(db, "b1", mine, "apply"); finishAiChange(db, "b1", mine, all);
    for (let i = 0; i < 501; i++) { const { id } = saveAiChange(db, "b1", plan, { id: "app", label: "App" }); claimAiChange(db, "b1", id, "decline"); }
    expect(getAiChange(db, "b1", mine)).toMatchObject({ state: "applied" });
    // It can still be found behind all of theirs.
    expect(listAiChanges(db, "b1", 600).some((c) => c.id === mine)).toBe(true);
  });
});

it("keeps a copy of a conversation, unless what it is a copy of was deleted", () => {
  const save = (id: string, more: object = {}) => saveAiConversation(db, "b", id, { title: "T", providerId: null, model: "m", isNew: true, messages: [{ id: "1", role: "user", parts: [{ type: "text", text: "Hi" }] }], ...more });
  save("a");
  expect(save("copy", { copyOf: "a" })?.id).toBe("copy");
  deleteAiConversation(db, "b", "a");
  expect(save("late", { copyOf: "a" })).toBeNull();
  // The copy made before is a conversation of its own.
  expect(save("copy", { copyOf: "a", isNew: false })?.id).toBe("copy");
});

it("finds what was said in the conversations of one budget, and nothing that was only looked up", async () => {
  const save = (budget: string, id: string, ...parts: object[]) => saveAiConversation(db, budget, id, { title: "T", providerId: null, model: "m", isNew: true, messages: [{ id: "1", role: "assistant", parts }] });
  save("b", "said", { type: "text", text: "You spent most on **School fees**, \"twice\" as much." });
  save("b", "looked-up", { type: "tool-find", output: { rows: [["School fees"]] } }, { type: "text", text: "Done." });
  save("other", "theirs", { type: "text", text: "School fees" });
  expect(await searchAiConversations(db, "b", "SCHOOL fees, \"tw")).toEqual([{ id: "said", snippet: 'You spent most on School fees, "twice" as much.' }]);
  expect(await searchAiConversations(db, "b", "s")).toEqual([]);
  save("b", "tags", { type: "text", text: "Compare #holiday with my_trips" });
  expect((await Promise.all(["#holiday", "my_trips"].map((t) => searchAiConversations(db, "b", t)))).map((f) => f[0]?.id)).toEqual(["tags", "tags"]);
});
