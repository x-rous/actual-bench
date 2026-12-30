import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_PINS } from "@/lib/ai/pins";
import { sumUsage, type ModelUse } from "@/lib/ai/usage";
import { addAiPin, listAiPins, removeAiPin } from "./aiPinRepository";
import { addAiUsage, listAiUsage } from "./aiUsageRepository";
import { getAppDb, resetAppDbForTests } from "./connection";
import type { SqliteDatabase } from "./types";

let root: string, db: SqliteDatabase;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "actual-bench-usage-")); db = getAppDb(join(root, "metadata.sqlite")); });
afterEach(() => { resetAppDbForTests(); rmSync(root, { recursive: true, force: true }); });

const modelUse = (more: Partial<ModelUse> = {}): ModelUse => ({ inputTokens: 100, outputTokens: 20, cachedTokens: 40, cost: 0.25, tookMs: 1500, ...more });
const add = (month: string, model: string, more: Partial<ModelUse> = {}, question = true, provider = { id: "p", label: "OpenRouter" }) => addAiUsage(db, { month, provider, model, question, use: modelUse(more) });

describe("usage", () => {
  it("adds up requests by month, provider and model, and tells a missing cost from none", () => {
    add("2026-05", "a"); add("2026-06", "a"); add("2026-06", "a", { cost: null }, false); add("2026-06", "b", { inputTokens: 900 }); add("2026-06", "a", {}, true, { id: "q", label: "Own server" });
    const all = listAiUsage(db);
    expect(all.map((u) => [u.month, u.model, u.provider])).toEqual([["2026-06", "b", "OpenRouter"], ["2026-06", "a", "OpenRouter"], ["2026-06", "a", "Own server"], ["2026-05", "a", "OpenRouter"]]);
    expect(all[1]).toMatchObject({ questions: 1, requests: 2, inputTokens: 200, outputTokens: 40, cachedTokens: 80, cost: 0.25, costedRequests: 1, tookMs: 3000 });
    expect(sumUsage(all)).toMatchObject({ questions: 4, requests: 5, cost: 1, costedRequests: 4 });
  });

  it("takes no figure that makes no sense, and the newest name of a provider", () => {
    add("2026-06", "a", { inputTokens: Number.NaN, outputTokens: -5, cost: Number.NaN }); add("2026-06", "a", { inputTokens: 1.4 }, true, { id: "p", label: "Renamed" });
    expect(listAiUsage(db)).toEqual([expect.objectContaining({ provider: "Renamed", inputTokens: 1, outputTokens: 20, cost: 0.25, costedRequests: 1 })]);
  });
});

describe("pins", () => {
  const pin = (input: object = { period: "last-month" }, tool = "get_spending") => ({ title: "Spending", tool, input });

  it("keeps what is looked up for one budget, the same once", () => {
    addAiPin(db, "b1", pin()); addAiPin(db, "b1", pin()); addAiPin(db, "b1", pin({ period: "2026-05", show: "table" })); addAiPin(db, "b2", pin());
    const pins = listAiPins(db, "b1");
    expect(pins.map((p) => p.input.period).sort()).toEqual(["2026-05", "last-month"]);
    expect(removeAiPin(db, "b1", pins[0].id)).toHaveLength(1);
    expect(removeAiPin(db, "b1", listAiPins(db, "b2")[0].id)).toHaveLength(1); expect(listAiPins(db, "b2")).toHaveLength(1);
  });

  it("refuses what cannot be looked up again, and more than there is room for", () => {
    for (const wrong of [pin({}, "change_budget"), pin({}, "read_guide"), pin({ nonsense: 1 }), { tool: "get_spending" }, null]) expect(() => addAiPin(db, "b1", wrong)).toThrow("cannot be pinned");
    expect(() => addAiPin(db, " ", pin())).toThrow("budgetSyncId");
    for (let i = 0; i < MAX_PINS; i += 1) addAiPin(db, "b1", pin({ limit: i + 1 }));
    expect(() => addAiPin(db, "b1", pin({ limit: 50 }))).toThrow("Remove one there first");
    expect(addAiPin(db, "b1", pin({ limit: 1 }))).toHaveLength(MAX_PINS);
  });

  it("leaves out one that a later version cannot read", () => {
    addAiPin(db, "b1", pin());
    db.prepare("INSERT INTO ai_pins (id, budget_sync_id, title, tool, input, created_at) VALUES ('x', 'b1', 'Old', 'gone', '{}', '2020'), ('y', 'b1', 'Broken', 'get_spending', '{', '2020')").run();
    expect(listAiPins(db, "b1")).toHaveLength(1);
  });
});
